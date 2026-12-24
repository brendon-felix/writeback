use super::*;
use std::{
    cell::{Cell, RefCell},
    fs as diskfs,
    path::PathBuf,
};
use tempfile::TempDir;
use writeback_sync_core::apply::ApplyPoint;

struct Fake<'a> {
    root: Cell<&'a Path>,
    pin: VaultCheck,
    entries: RefCell<Vec<(RevisionEntry, Vec<u8>)>>,
    attempts: RefCell<Vec<Vec<u8>>>,
    chunks: RefCell<BTreeMap<String, Vec<u8>>>,
    replacement: Cell<Option<&'static [u8]>>,
    lose_response: Cell<bool>,
    wrong_immutable: Cell<bool>,
    pin_fetches: Cell<usize>,
}

impl Fake<'_> {
    fn add(&self, sealed: &SealedRevision) -> RevisionEntry {
        let mut entries = self.entries.borrow_mut();
        let entry = RevisionEntry {
            revision: entries.len() as i64 + 1,
            object_id: sealed.object(),
            commit_id: sealed.commit(),
        };
        entries.push((entry, sealed.as_wire().to_vec()));
        entry
    }
}

impl Remote for Fake<'_> {
    async fn get_check(&self) -> Result<VaultCheck> {
        self.pin_fetches.set(self.pin_fetches.get() + 1);
        Ok(VaultCheck::from_wire(self.pin.as_wire().to_vec()).unwrap())
    }
    async fn page(&self, cursor: i64, through: Option<i64>) -> Result<ChangesPage> {
        let entries = self.entries.borrow();
        let through = through.unwrap_or(entries.len() as i64);
        let next_after = (cursor + PAGE as i64).min(through);
        Ok(ChangesPage {
            changes: entries[cursor as usize..next_after as usize]
                .iter()
                .map(|(entry, _)| *entry)
                .collect(),
            next_after,
            through,
            has_more: next_after < through,
        })
    }
    async fn read(&self, expected: RevisionEntry) -> Result<ReceivedRevision> {
        let entries = self.entries.borrow();
        let (entry, bytes) = &entries[expected.revision as usize - 1];
        assert_eq!(*entry, expected);
        let mut bytes = bytes.clone();
        if self.wrong_immutable.get() {
            *bytes.last_mut().unwrap() ^= 1;
        }
        Ok(ReceivedRevision::from_wire(entry.object_id, entry.commit_id, bytes).unwrap())
    }
    async fn append(
        &self,
        sealed: &SealedRevision,
        parent: Option<CommitId>,
        cursor: i64,
        chunks: &[ChunkId],
    ) -> Result<RevisionEntry> {
        let durable = diskfs::read(self.root.get().join(JOURNAL_DIR).join(STATE)).unwrap();
        let state: State = serde_json::from_slice(&durable).unwrap();
        assert_eq!(state.checkpoint.cursor(), cursor);
        assert!(state.outbox.is_some());
        let entries = self.entries.borrow();
        let mut attempts = self.attempts.borrow_mut();
        attempts.push(sealed.as_wire().to_vec());
        if let Some((entry, bytes)) = entries
            .iter()
            .find(|(entry, _)| entry.commit_id == sealed.commit())
        {
            assert_eq!(bytes, sealed.as_wire());
            assert_eq!(entry.revision, cursor + 1);
            return Ok(*entry);
        }
        if cursor != entries.len() as i64 {
            return Err(TransportError::StaleCursor.into());
        }
        assert_eq!(
            parent,
            entries
                .iter()
                .rev()
                .find(|(entry, _)| entry.object_id == sealed.object())
                .map(|(entry, _)| entry.commit_id)
        );
        drop(entries);
        let stored = self.chunks.borrow();
        if chunks
            .iter()
            .any(|id| !stored.contains_key(&id.to_string()))
        {
            return Err(TransportError::MissingChunks.into());
        }
        drop(stored);
        let entry = self.add(sealed);
        if let Some(newer) = self.replacement.take() {
            diskfs::write(self.root.get().join("Note.md"), newer).unwrap();
        }
        if self.lose_response.replace(false) {
            return Err(TransportError::RequestFailed.into());
        }
        Ok(entry)
    }
    async fn put_chunk(&self, id: ChunkId, wire: Vec<u8>) -> Result<()> {
        self.chunks.borrow_mut().insert(id.to_string(), wire);
        Ok(())
    }
    async fn get_chunk(&self, id: ChunkId) -> Result<Vec<u8>> {
        let chunk = self.chunks.borrow().get(&id.to_string()).cloned();
        chunk.ok_or(TransportError::RequestFailed.into())
    }
}

struct Fixture {
    _dir: TempDir,
    root: PathBuf,
    id: VaultId,
    keys: Keys,
    check: VaultCheck,
}

struct Keys {
    account: EnrollmentAccount,
    root: RefCell<Option<zeroize::Zeroizing<[u8; 32]>>>,
}

impl writeback_sync_crypto::NativeKeyStore for Keys {
    fn store_new(
        &self,
        _: VaultId,
        root: &[u8; 32],
    ) -> std::result::Result<(), writeback_sync_crypto::Error> {
        let mut slot = self.root.borrow_mut();
        assert!(slot.is_none());
        *slot = Some(zeroize::Zeroizing::new(*root));
        Ok(())
    }
    fn load(
        &self,
        _: VaultId,
    ) -> std::result::Result<zeroize::Zeroizing<[u8; 32]>, writeback_sync_crypto::Error> {
        self.root
            .borrow()
            .clone()
            .ok_or(writeback_sync_crypto::Error::KeyStoreUnavailable)
    }
}

impl EnrollmentKeyStore for Keys {
    fn account(&self) -> &EnrollmentAccount {
        &self.account
    }
    fn presence(
        &self,
        _: VaultId,
    ) -> std::result::Result<enrollment::KeyPresence, writeback_sync_crypto::Error> {
        Ok(if self.root.borrow().is_some() {
            enrollment::KeyPresence::Present
        } else {
            enrollment::KeyPresence::Absent
        })
    }
}

impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let id = "baadf00d-0000-4000-8000-000000000001".parse().unwrap();
        let keys = Keys {
            account: EnrollmentAccount::new("https://sync.example", "issuer", "subject").unwrap(),
            root: RefCell::new(None),
        };
        let (key, check) = Vault::create(id).unwrap();
        key.store_new(&keys).unwrap();
        Self {
            root: dir.path().canonicalize().unwrap(),
            _dir: dir,
            id,
            keys,
            check,
        }
    }

    fn unlock(&self) -> Unlocked {
        let apply = ApplyJournal::open(&self.root).unwrap();
        let root = File::open(&self.root).unwrap();
        let dir = File::open(self.root.join(JOURNAL_DIR)).unwrap();
        Unlocked {
            disk: Disk { root, dir, apply },
            account: self.keys.account.clone(),
            id: self.id,
            key: Vault::unlock(self.id, &self.keys, &self.check).unwrap(),
            check: VaultCheck::from_wire(self.check.as_wire().to_vec()).unwrap(),
            budget: Duration::ZERO, // One page or upload per tick.
        }
    }

    fn remote(&self) -> Fake<'_> {
        Fake {
            root: Cell::new(&self.root),
            pin: VaultCheck::from_wire(self.check.as_wire().to_vec()).unwrap(),
            entries: RefCell::default(),
            attempts: RefCell::default(),
            chunks: RefCell::default(),
            replacement: Cell::new(None),
            lose_response: Cell::new(false),
            wrong_immutable: Cell::new(false),
            pin_fetches: Cell::new(0),
        }
    }
}

fn initialize_fixture() -> Fixture {
    let fixture = Fixture::new();
    initialize_unlocked(&fixture.unlock()).unwrap();
    fixture
}

fn put(
    ready: &Unlocked,
    remote: &Fake<'_>,
    object: ObjectId,
    parent: Option<CommitId>,
    path: &str,
    bytes: &[u8],
) -> RevisionEntry {
    remote.add(
        &ready
            .key
            .seal(object, parent, Mutation::Put { path, bytes })
            .unwrap(),
    )
}

#[tokio::test]
async fn retry_uses_same_durable_envelope_and_keeps_newer_edits_and_recreations() {
    let fixture = initialize_fixture();
    let remote = fixture.remote();
    let note = fixture.root.join("Note.md");
    diskfs::write(fixture.root.join(".writeback-sync-encrypted-pilot"), b"").unwrap();
    diskfs::write(&note, b"old sent text").unwrap();
    remote.lose_response.set(true);
    remote.replacement.set(Some(b"newer live edit"));
    assert!(matches!(
        tick_unlocked(fixture.unlock(), &remote, ModeOfTick::Replicate).await,
        Err(Error::Transport(TransportError::RequestFailed))
    ));
    let ready = fixture.unlock();
    let state = ready.load().unwrap().unwrap();
    assert_eq!(state.checkpoint.cursor(), 0);
    assert!(state.outbox.is_some());
    let durable = diskfs::read(fixture.root.join(JOURNAL_DIR).join(STATE)).unwrap();
    assert!(!durable
        .windows(b"old sent text".len())
        .any(|x| x == b"old sent text"));
    drop(ready);
    remote.wrong_immutable.set(true);
    assert!(matches!(
        tick_unlocked(fixture.unlock(), &remote, ModeOfTick::Replicate).await,
        Err(Error::ReceiptMismatch)
    ));
    assert!(fixture.unlock().load().unwrap().unwrap().outbox.is_some());
    remote.wrong_immutable.set(false);
    assert_eq!(
        tick_unlocked(fixture.unlock(), &remote, ModeOfTick::Replicate)
            .await
            .unwrap()
            .cursor,
        1
    );
    assert_eq!(diskfs::read(&note).unwrap(), b"newer live edit");
    assert!(remote
        .attempts
        .borrow()
        .windows(2)
        .all(|pair| pair[0] == pair[1]));
    assert_eq!(
        tick_unlocked(fixture.unlock(), &remote, ModeOfTick::Replicate)
            .await
            .unwrap()
            .cursor,
        2
    );
    diskfs::remove_file(&note).unwrap();
    remote.replacement.set(Some(b"recreated"));
    assert_eq!(
        tick_unlocked(fixture.unlock(), &remote, ModeOfTick::Replicate)
            .await
            .unwrap()
            .cursor,
        3
    );
    assert_eq!(diskfs::read(&note).unwrap(), b"recreated");
}

#[tokio::test]
async fn pull_pins_one_window_and_never_uploads() {
    let fixture = initialize_fixture();
    let remote = fixture.remote();
    diskfs::write(fixture.root.join("local.md"), b"not uploaded").unwrap();
    let ready = fixture.unlock();
    let object = ObjectId::generate().unwrap();
    let first = put(&ready, &remote, object, None, "Nested/Note.md", b"initial");
    let mut head = first;
    for _ in 0..PAGE {
        head = put(
            &ready,
            &remote,
            object,
            Some(head.commit_id),
            "Nested/Note.md",
            b"updated",
        );
    }
    drop(ready);
    let first = tick_unlocked(fixture.unlock(), &remote, ModeOfTick::Pull(None))
        .await
        .unwrap();
    assert_eq!(
        (first.cursor, first.through),
        (PAGE as i64, PAGE as i64 + 1)
    );
    let ready = fixture.unlock();
    remote.add(
        &ready
            .key
            .seal(
                object,
                Some(head.commit_id),
                Mutation::Delete {
                    path: "Nested/Note.md",
                },
            )
            .unwrap(),
    );
    drop(ready);
    let second = tick_unlocked(
        fixture.unlock(),
        &remote,
        ModeOfTick::Pull(Some(first.through)),
    )
    .await
    .unwrap();
    assert_eq!(second.cursor, first.through);
    assert_eq!(
        diskfs::read(fixture.root.join("Nested/Note.md")).unwrap(),
        b"updated"
    );
    let last = tick_unlocked(fixture.unlock(), &remote, ModeOfTick::Pull(None))
        .await
        .unwrap();
    assert_eq!(last.cursor, first.through + 1);
    assert!(!fixture.root.join("Nested/Note.md").exists());
    assert!(remote.attempts.borrow().is_empty());
}

#[tokio::test]
async fn missing_genesis_foreign_apply_conflicts_and_renames_do_not_mutate() {
    let fixture = Fixture::new();
    let remote = fixture.remote();
    assert!(matches!(
        tick_unlocked(fixture.unlock(), &remote, ModeOfTick::Replicate).await,
        Err(Error::NotInitialized)
    ));
    assert_eq!(remote.pin_fetches.get(), 0);
    let mut ready = fixture.unlock();
    initialize_unlocked(&ready).unwrap();
    ready
        .disk
        .apply
        .prepare("foreign.md", None, Some(b"foreign"), b"other-mode")
        .unwrap();
    assert!(matches!(
        tick_unlocked(ready, &remote, ModeOfTick::Replicate).await,
        Err(Error::InvalidState)
    ));
    assert!(!fixture.root.join("foreign.md").exists());
    let mut ready = fixture.unlock();
    ready.disk.apply.acknowledge().unwrap(); // synthetic cleanup only
    let object = ObjectId::generate().unwrap();
    let first = put(&ready, &remote, object, None, "Note.md", b"remote");
    let note = fixture.root.join("Note.md");
    diskfs::write(&note, b"local edit").unwrap();
    assert!(matches!(
        tick_unlocked(ready, &remote, ModeOfTick::Replicate).await,
        Err(Error::Conflict)
    ));
    assert_eq!(diskfs::read(&note).unwrap(), b"local edit");
    diskfs::remove_file(&note).unwrap();
    tick_unlocked(fixture.unlock(), &remote, ModeOfTick::Replicate)
        .await
        .unwrap();
    let moved = fixture.root.join("Moved.md");
    let ready = fixture.unlock();
    put(
        &ready,
        &remote,
        object,
        Some(first.commit_id),
        "Moved.md",
        b"edited rename",
    );
    assert!(matches!(
        tick_unlocked(ready, &remote, ModeOfTick::Replicate).await,
        Err(Error::RenameBlocked)
    ));
    assert!(!moved.exists());
    assert_eq!(diskfs::read(&note).unwrap(), b"remote");
}

#[tokio::test]
async fn disposable_cutover_and_rollback_preserve_content_and_local_settings() {
    // These are independent folders: the legacy source and backup never get
    // enrolled, the import and recovered replica never get legacy sync state.
    let legacy = TempDir::new().unwrap();
    let backup = TempDir::new().unwrap();
    let rollback = TempDir::new().unwrap();
    let contents: [(&str, &[u8]); 4] = [
        ("Welcome.md", b"base note"),
        ("Rename.md", b"unchanged rename contents"),
        ("Remove.md", b"retired note"),
        ("Attachment.bin", &[0, 1, 200, 255]),
    ];
    let settings = b"synthetic local settings";
    for folder in [&legacy, &backup, &rollback] {
        diskfs::create_dir(folder.path().join(".obsidian")).unwrap();
        diskfs::write(folder.path().join(".obsidian/app.json"), settings).unwrap();
        for (path, bytes) in contents {
            diskfs::write(folder.path().join(path), bytes).unwrap();
        }
    }

    let source = initialize_fixture();
    let mut second = Fixture::new();
    second.id = source.id;
    second.keys.root.replace(source.keys.root.borrow().clone());
    second.check = VaultCheck::from_wire(source.check.as_wire().to_vec()).unwrap();
    initialize_unlocked(&second.unlock()).unwrap();
    let remote = source.remote();
    for (path, _) in contents {
        diskfs::copy(backup.path().join(path), source.root.join(path)).unwrap();
    }
    for _ in contents {
        assert!(
            tick_unlocked(source.unlock(), &remote, ModeOfTick::Replicate)
                .await
                .unwrap()
                .uploaded
        );
    }
    let recovered = tick_unlocked(second.unlock(), &remote, ModeOfTick::Pull(None))
        .await
        .unwrap();
    assert_eq!(recovered.cursor, recovered.through);
    assert!(!recovered.uploaded);
    for (path, bytes) in contents {
        assert_eq!(diskfs::read(second.root.join(path)).unwrap(), bytes);
    }
    assert!(!second.root.join(".obsidian").exists());

    remote.root.set(&second.root);
    diskfs::write(second.root.join("Welcome.md"), b"new edit").unwrap();
    tick_unlocked(second.unlock(), &remote, ModeOfTick::Replicate)
        .await
        .unwrap();
    diskfs::rename(
        second.root.join("Rename.md"),
        second.root.join("Renamed.md"),
    )
    .unwrap();
    tick_unlocked(second.unlock(), &remote, ModeOfTick::Replicate)
        .await
        .unwrap();
    diskfs::remove_file(second.root.join("Remove.md")).unwrap();
    tick_unlocked(second.unlock(), &remote, ModeOfTick::Replicate)
        .await
        .unwrap();
    tick_unlocked(source.unlock(), &remote, ModeOfTick::Pull(None))
        .await
        .unwrap();

    // Reconcile into an independent rollback folder after writes have stopped.
    // Apply just the reviewed content delta, not replica metadata or settings.
    for (path, bytes) in [
        ("Welcome.md", b"new edit".as_slice()),
        ("Renamed.md", b"unchanged rename contents".as_slice()),
        ("Attachment.bin", &[0, 1, 200, 255]),
    ] {
        assert_eq!(diskfs::read(source.root.join(path)).unwrap(), bytes);
        assert_eq!(diskfs::read(second.root.join(path)).unwrap(), bytes);
        diskfs::copy(second.root.join(path), rollback.path().join(path)).unwrap();
        assert_eq!(diskfs::read(rollback.path().join(path)).unwrap(), bytes);
    }
    for path in ["Rename.md", "Remove.md"] {
        assert!(!source.root.join(path).exists());
        assert!(!second.root.join(path).exists());
        diskfs::remove_file(rollback.path().join(path)).unwrap();
    }
    for folder in [&legacy, &backup] {
        for (path, bytes) in contents {
            assert_eq!(diskfs::read(folder.path().join(path)).unwrap(), bytes);
        }
    }
    for folder in [&legacy, &backup, &rollback] {
        assert_eq!(
            diskfs::read(folder.path().join(".obsidian/app.json")).unwrap(),
            settings
        );
        assert!(!folder.path().join(JOURNAL_DIR).exists());
    }
}

#[tokio::test]
async fn divergent_edits_can_be_preserved_and_reconciled_without_resetting_state() {
    let left = initialize_fixture();
    let mut right = Fixture::new();
    right.id = left.id;
    right.keys.root.replace(left.keys.root.borrow().clone());
    right.check = VaultCheck::from_wire(left.check.as_wire().to_vec()).unwrap();
    initialize_unlocked(&right.unlock()).unwrap();
    let remote = left.remote();
    let first = left.root.join("Note.md");
    let second = right.root.join("Note.md");
    diskfs::write(&first, b"common base").unwrap();
    tick_unlocked(left.unlock(), &remote, ModeOfTick::Replicate)
        .await
        .unwrap();
    tick_unlocked(right.unlock(), &remote, ModeOfTick::Pull(None))
        .await
        .unwrap();

    diskfs::write(&first, b"left edit").unwrap();
    diskfs::write(&second, b"right edit").unwrap();
    tick_unlocked(left.unlock(), &remote, ModeOfTick::Replicate)
        .await
        .unwrap();
    assert!(matches!(
        tick_unlocked(right.unlock(), &remote, ModeOfTick::Replicate).await,
        Err(Error::Conflict)
    ));
    assert_eq!(diskfs::read(&first).unwrap(), b"left edit");
    assert_eq!(diskfs::read(&second).unwrap(), b"right edit");
    assert_eq!(
        right.unlock().load().unwrap().unwrap().checkpoint.cursor(),
        1
    );
    assert_eq!(remote.entries.borrow().len(), 2);

    let consent = conflict_token(&right, &remote).await;
    assert_eq!(consent.path(), "Note.md");
    let copy = "Note (right edit).md";
    keep_both_unlocked(right.unlock(), &remote, &consent, copy, |point| {
        if point == ApplyPoint::JournalDurable {
            assert_eq!(diskfs::read(&second).unwrap(), b"right edit");
            assert_eq!(diskfs::read(right.root.join(copy)).unwrap(), b"right edit");
        }
        Ok(())
    })
    .await
    .unwrap();
    assert_eq!(diskfs::read(&second).unwrap(), b"left edit");
    assert_eq!(remote.entries.borrow().len(), 2);
    {
        let ready = right.unlock();
        let state = ready.load().unwrap().unwrap();
        assert_eq!(state.checkpoint.cursor(), 2);
        assert!(state.outbox.is_none());
        assert!(ready.disk.apply.pending().unwrap().is_none());
    }
    remote.root.set(&right.root);
    tick_unlocked(right.unlock(), &remote, ModeOfTick::Replicate)
        .await
        .unwrap();
    tick_unlocked(left.unlock(), &remote, ModeOfTick::Pull(None))
        .await
        .unwrap();
    for root in [&left.root, &right.root] {
        assert_eq!(diskfs::read(root.join("Note.md")).unwrap(), b"left edit");
        assert_eq!(diskfs::read(root.join(copy)).unwrap(), b"right edit");
    }
}

async fn conflict_token(fixture: &Fixture, remote: &Fake<'_>) -> NoteConflict {
    let ready = fixture.unlock();
    let state = conflict_state(&ready).unwrap();
    probe_conflict(&ready, remote, &state)
        .await
        .unwrap()
        .unwrap()
        .token
}

async fn divergent_fixture() -> (Fixture, ObjectId, Vec<(RevisionEntry, Vec<u8>)>) {
    let fixture = initialize_fixture();
    let remote = fixture.remote();
    let object = ObjectId::generate().unwrap();
    let base = put(
        &fixture.unlock(),
        &remote,
        object,
        None,
        "notes/Note.md",
        b"base",
    );
    tick_unlocked(fixture.unlock(), &remote, ModeOfTick::Pull(None))
        .await
        .unwrap();
    diskfs::write(fixture.root.join("notes/Note.md"), b"local edit").unwrap();
    put(
        &fixture.unlock(),
        &remote,
        object,
        Some(base.commit_id),
        "notes/Note.md",
        b"remote edit",
    );
    let entries = remote.entries.into_inner();
    (fixture, object, entries)
}

#[tokio::test]
async fn keep_both_rejects_stale_bytes_unauthenticated_revision_and_occupied_paths() {
    let (fixture, _, entries) = divergent_fixture().await;
    let remote = fixture.remote();
    remote.entries.replace(entries);
    let note = fixture.root.join("notes/Note.md");
    let copy = "notes/Recovered.md";
    let consent = conflict_token(&fixture, &remote).await;
    for (candidate, existing) in [
        ("notes/Note.md", None),
        ("Recovered.md", None),
        (copy, Some(copy)),
        (copy, Some("notes/recovered.md")),
    ] {
        if let Some(existing) = existing {
            diskfs::write(fixture.root.join(existing), b"unrelated").unwrap();
        }
        assert_eq!(
            keep_both_unlocked(fixture.unlock(), &remote, &consent, candidate, |_| Ok(())).await,
            Err(Error::Conflict)
        );
        if let Some(existing) = existing {
            assert_eq!(
                diskfs::read(fixture.root.join(existing)).unwrap(),
                b"unrelated"
            );
            diskfs::remove_file(fixture.root.join(existing)).unwrap();
        }
    }
    remote.wrong_immutable.set(true);
    assert_eq!(
        keep_both_unlocked(fixture.unlock(), &remote, &consent, copy, |_| Ok(())).await,
        Err(Error::History(history::Error::Authentication))
    );
    remote.wrong_immutable.set(false);
    diskfs::write(&note, b"newer local edit").unwrap();
    assert_eq!(
        keep_both_unlocked(fixture.unlock(), &remote, &consent, copy, |_| Ok(())).await,
        Err(Error::Conflict)
    );
    assert!(!fixture.root.join(copy).exists());
    assert_eq!(diskfs::read(&note).unwrap(), b"newer local edit");
    let ready = fixture.unlock();
    assert_eq!(ready.load().unwrap().unwrap().checkpoint.cursor(), 1);
    assert!(ready.disk.apply.pending().unwrap().is_none());
    assert!(remote.attempts.borrow().is_empty());
}

#[tokio::test]
async fn probe_only_offers_existing_same_path_put_with_divergent_local_file() {
    for (incoming, local) in [
        ("create", Some(b"local edit".as_slice())),
        ("move", Some(b"local edit".as_slice())),
        ("delete", Some(b"local edit".as_slice())),
        ("edit", None),
        ("edit", Some(b"base".as_slice())),
        ("edit", Some(b"remote edit".as_slice())),
    ] {
        let (fixture, object, mut entries) = divergent_fixture().await;
        let remote = fixture.remote();
        let r1 = entries[0].0;
        if incoming == "edit" {
            remote.entries.replace(entries);
        } else {
            entries.pop();
            remote.entries.replace(entries);
            let (id, parent, mutation) = match incoming {
                "move" => (
                    object,
                    Some(r1.commit_id),
                    Mutation::Put {
                        path: "notes/Moved.md",
                        bytes: b"base",
                    },
                ),
                "create" => (
                    ObjectId::generate().unwrap(),
                    None,
                    Mutation::Put {
                        path: "notes/Local-only.md",
                        bytes: b"remote edit",
                    },
                ),
                "delete" => (
                    object,
                    Some(r1.commit_id),
                    Mutation::Delete {
                        path: "notes/Note.md",
                    },
                ),
                _ => unreachable!(),
            };
            remote.add(&fixture.unlock().key.seal(id, parent, mutation).unwrap());
        }
        let note = if incoming == "create" {
            "notes/Local-only.md"
        } else {
            "notes/Note.md"
        };
        if let Some(local) = local {
            diskfs::write(fixture.root.join(note), local).unwrap();
        } else {
            diskfs::remove_file(fixture.root.join(note)).unwrap();
        }
        let ready = fixture.unlock();
        let state = conflict_state(&ready).unwrap();
        assert!(
            probe_conflict(&ready, &remote, &state)
                .await
                .unwrap()
                .is_none(),
            "{incoming}"
        );
        assert_eq!(ready.load().unwrap().unwrap().checkpoint.cursor(), 1);
        assert!(ready.disk.apply.pending().unwrap().is_none());
    }
}

#[tokio::test]
async fn keep_both_rechecks_copy_before_first_replacement() {
    let (fixture, _, entries) = divergent_fixture().await;
    let remote = fixture.remote();
    remote.entries.replace(entries);
    let consent = conflict_token(&fixture, &remote).await;
    let copy = "notes/Recovered.md";
    assert_eq!(
        keep_both_unlocked(fixture.unlock(), &remote, &consent, copy, |point| {
            if point == ApplyPoint::AfterFinalCheck {
                diskfs::remove_file(fixture.root.join(copy))?;
            }
            Ok(())
        })
        .await,
        Err(Error::Conflict)
    );
    assert_eq!(
        diskfs::read(fixture.root.join("notes/Note.md")).unwrap(),
        b"local edit"
    );
    assert!(matches!(
        tick_unlocked(fixture.unlock(), &remote, ModeOfTick::Pull(None)).await,
        Err(Error::Conflict)
    ));
    assert_eq!(
        diskfs::read(fixture.root.join("notes/Note.md")).unwrap(),
        b"local edit"
    );
}

#[tokio::test]
async fn keep_both_reauthenticates_durable_intent_and_preserves_copy_across_crashes() {
    for stop in [
        ApplyPoint::JournalDurable,
        ApplyPoint::AfterMutation,
        ApplyPoint::Acknowledged,
    ] {
        let (fixture, _, entries) = divergent_fixture().await;
        let remote = fixture.remote();
        remote.entries.replace(entries);
        let consent = conflict_token(&fixture, &remote).await;
        let note = fixture.root.join("notes/Note.md");
        let copy = "notes/Recovered.md";
        assert_eq!(
            keep_both_unlocked(fixture.unlock(), &remote, &consent, copy, |point| {
                if point == stop {
                    return Err(std::io::Error::other("interrupted"));
                }
                Ok(())
            })
            .await,
            Err(Error::Filesystem)
        );
        assert_eq!(
            diskfs::read(fixture.root.join(copy)).unwrap(),
            b"local edit"
        );
        if stop == ApplyPoint::JournalDurable {
            assert_eq!(diskfs::read(&note).unwrap(), b"local edit");
        } else {
            assert_eq!(diskfs::read(&note).unwrap(), b"remote edit");
        }
        if stop != ApplyPoint::Acknowledged {
            assert!(fixture.unlock().disk.apply.pending().unwrap().is_some());
            remote.wrong_immutable.set(true);
            assert!(matches!(
                tick_unlocked(fixture.unlock(), &remote, ModeOfTick::Pull(None)).await,
                Err(Error::ReceiptMismatch)
            ));
            remote.wrong_immutable.set(false);
        } else {
            diskfs::write(&note, b"edited after commit").unwrap();
        }
        assert_eq!(
            tick_unlocked(fixture.unlock(), &remote, ModeOfTick::Pull(None))
                .await
                .unwrap()
                .cursor,
            2
        );
        assert!(fixture.unlock().disk.apply.pending().unwrap().is_none());
        assert_eq!(
            diskfs::read(&note).unwrap(),
            if stop == ApplyPoint::Acknowledged {
                b"edited after commit".as_slice()
            } else {
                b"remote edit"
            }
        );
        assert_eq!(
            diskfs::read(fixture.root.join(copy)).unwrap(),
            b"local edit"
        );
        assert!(remote.attempts.borrow().is_empty());
    }
}

#[tokio::test]
async fn keep_both_leaves_intervening_edits_and_missing_copy_unacknowledged() {
    for replace_target in [false, true] {
        let (fixture, _, entries) = divergent_fixture().await;
        let remote = fixture.remote();
        remote.entries.replace(entries);
        let consent = conflict_token(&fixture, &remote).await;
        let note = fixture.root.join("notes/Note.md");
        let copy = "notes/Recovered.md";
        let copy_file = fixture.root.join(copy);
        assert_eq!(
            keep_both_unlocked(fixture.unlock(), &remote, &consent, copy, |point| {
                if (!replace_target && point == ApplyPoint::AfterMutation)
                    || (replace_target && point == ApplyPoint::AfterFinalCheck)
                {
                    diskfs::write(
                        if replace_target { &note } else { &copy_file },
                        b"intervening edit",
                    )?;
                }
                Ok(())
            })
            .await,
            Err(Error::Conflict)
        );
        assert_eq!(diskfs::read(&note).unwrap(), b"remote edit");
        let ready = fixture.unlock();
        assert_eq!(ready.load().unwrap().unwrap().checkpoint.cursor(), 1);
        assert!(ready.disk.apply.pending().unwrap().is_some());
        let stage = fixture
            .root
            .join(JOURNAL_DIR)
            .join(writeback_sync_core::apply::DISPLACED_ENTRY);
        assert_eq!(
            diskfs::read(stage).unwrap(),
            if replace_target {
                b"intervening edit".as_slice()
            } else {
                b"local edit"
            }
        );
        drop(ready);
        assert!(matches!(
            tick_unlocked(fixture.unlock(), &remote, ModeOfTick::Pull(None)).await,
            Err(Error::Conflict)
        ));
        assert!(fixture.unlock().disk.apply.pending().unwrap().is_some());
    }
}

#[tokio::test]
async fn keep_both_does_not_read_or_change_pending_outbox() {
    let (fixture, object, entries) = divergent_fixture().await;
    let remote = fixture.remote();
    remote.entries.replace(entries);
    let consent = conflict_token(&fixture, &remote).await;
    let ready = fixture.unlock();
    let mut state = ready.load().unwrap().unwrap();
    state.outbox = Some(
        state
            .checkpoint
            .stage(
                &ready.key,
                object,
                Mutation::Put {
                    path: "notes/Note.md",
                    bytes: b"chosen outgoing bytes",
                },
            )
            .unwrap(),
    );
    ready.disk.save(&state).unwrap();
    let path = fixture.root.join(JOURNAL_DIR).join(STATE);
    let before = diskfs::read(&path).unwrap();
    drop(ready);
    let fetches = remote.pin_fetches.get();
    assert_eq!(
        keep_both_unlocked(
            fixture.unlock(),
            &remote,
            &consent,
            "notes/Recovered.md",
            |_| Ok(())
        )
        .await,
        Err(Error::OutboxPending)
    );
    assert_eq!(remote.pin_fetches.get(), fetches);
    assert_eq!(diskfs::read(path).unwrap(), before);
    assert!(!fixture.root.join("notes/Recovered.md").exists());
    assert!(remote.attempts.borrow().is_empty());
}

#[tokio::test]
async fn two_replicas_send_and_receive_the_same_object_move() {
    let left = initialize_fixture();
    let mut right = Fixture::new();
    right.id = left.id;
    right.keys.root.replace(left.keys.root.borrow().clone());
    right.check = VaultCheck::from_wire(left.check.as_wire().to_vec()).unwrap();
    initialize_unlocked(&right.unlock()).unwrap();
    let remote = left.remote();
    diskfs::write(left.root.join("Note.md"), b"same bytes").unwrap();
    let first = tick_unlocked(left.unlock(), &remote, ModeOfTick::Replicate)
        .await
        .unwrap();
    assert!(first.uploaded);
    tick_unlocked(right.unlock(), &remote, ModeOfTick::Pull(None))
        .await
        .unwrap();
    diskfs::create_dir(left.root.join("Archive")).unwrap();
    diskfs::rename(
        left.root.join("Note.md"),
        left.root.join("Archive/Moved.md"),
    )
    .unwrap();
    remote.lose_response.set(true);
    assert!(matches!(
        tick_unlocked(left.unlock(), &remote, ModeOfTick::Replicate).await,
        Err(Error::Transport(TransportError::RequestFailed))
    ));
    assert!(left
        .unlock()
        .load()
        .unwrap()
        .unwrap()
        .outgoing_move
        .is_some());
    let retry = tick_unlocked(left.unlock(), &remote, ModeOfTick::Replicate)
        .await
        .unwrap();
    assert!(retry.uploaded);
    assert_eq!(remote.attempts.borrow()[1], remote.attempts.borrow()[2]);
    tick_unlocked(right.unlock(), &remote, ModeOfTick::Pull(None))
        .await
        .unwrap();
    assert_eq!(
        diskfs::read(right.root.join("Archive/Moved.md")).unwrap(),
        b"same bytes"
    );
    assert!(!right.root.join("Note.md").exists());
    diskfs::rename(
        right.root.join("Archive/Moved.md"),
        right.root.join("Back.md"),
    )
    .unwrap();
    remote.root.set(&right.root);
    assert!(
        tick_unlocked(right.unlock(), &remote, ModeOfTick::Replicate)
            .await
            .unwrap()
            .uploaded
    );
    tick_unlocked(left.unlock(), &remote, ModeOfTick::Pull(None))
        .await
        .unwrap();
    assert_eq!(
        diskfs::read(left.root.join("Back.md")).unwrap(),
        b"same bytes"
    );
    assert!(!left.root.join("Archive/Moved.md").exists());
    let entries = remote.entries.borrow();
    assert_eq!(entries.len(), 3);
    assert!(entries
        .iter()
        .all(|(entry, _)| entry.object_id == entries[0].0.object_id));
}

#[tokio::test]
async fn incoming_move_does_not_replace_destination_and_resumes_after_syscall() {
    for collision in [false, true] {
        let fixture = initialize_fixture();
        let remote = fixture.remote();
        let ready = fixture.unlock();
        let object = ObjectId::generate().unwrap();
        let first = put(&ready, &remote, object, None, "Note.md", b"base");
        let second = put(
            &ready,
            &remote,
            object,
            Some(first.commit_id),
            "Moved.md",
            b"base",
        );
        let mut state = ready.load().unwrap().unwrap();
        drop(ready);
        let mut ready = fixture.unlock();
        let packet = remote.read(first).await.unwrap();
        let verified = state.checkpoint.verify(&ready.key, first, &packet).unwrap();
        receive(&mut ready, &mut state, first, &packet, verified).unwrap();
        let packet = remote.read(second).await.unwrap();
        let verified = state
            .checkpoint
            .verify(&ready.key, second, &packet)
            .unwrap();
        prepare_move(&ready, &mut state, second, &packet, &verified).unwrap();
        let source = fixture.root.join("Note.md");
        let destination = fixture.root.join("Moved.md");
        if collision {
            // Equality does not authorize consuming a different inode.
            diskfs::write(&destination, b"base").unwrap();
            assert_eq!(
                finish_move(&ready, &mut state, second, &packet, || panic!(
                    "must not move"
                )),
                Err(Error::Conflict)
            );
            assert!(source.exists());
            assert_eq!(diskfs::read(&destination).unwrap(), b"base");
            diskfs::remove_file(&destination).unwrap();
        }
        assert_eq!(
            finish_move(&ready, &mut state, second, &packet, || Err(
                Error::Filesystem
            )),
            Err(Error::Filesystem)
        );
        assert!(!source.exists());
        assert_eq!(diskfs::read(&destination).unwrap(), b"base");
        drop(ready);
        let tick = tick_unlocked(fixture.unlock(), &remote, ModeOfTick::Pull(None))
            .await
            .unwrap();
        assert_eq!(tick.cursor, 2);
        assert!(fixture
            .unlock()
            .load()
            .unwrap()
            .unwrap()
            .incoming_move
            .is_none());
    }
}

#[tokio::test]
async fn stale_cursor_retires_the_attempt_then_pulls_and_uploads_the_same_bytes() {
    let fixture = initialize_fixture();
    let remote = fixture.remote();
    let ready = fixture.unlock();
    let mut state = ready.load().unwrap().unwrap();
    let local = fixture.root.join("Note.md");
    diskfs::write(&local, b"my queued save").unwrap();
    state.outbox = outgoing(&ready, &remote, &mut state).await.unwrap();
    ready.disk.save(&state).unwrap();
    put(
        &ready,
        &remote,
        ObjectId::generate().unwrap(),
        None,
        "Other.md",
        b"won CAS",
    );
    drop(ready);
    assert!(matches!(
        tick_unlocked(fixture.unlock(), &remote, ModeOfTick::Pull(None)).await,
        Err(Error::OutboxPending)
    ));
    let tick = tick_unlocked(fixture.unlock(), &remote, ModeOfTick::Replicate)
        .await
        .unwrap();
    assert!(tick.uploaded);
    assert_eq!(tick.cursor, 2);
    assert_eq!(remote.attempts.borrow().len(), 2);
    assert_ne!(remote.attempts.borrow()[0], remote.attempts.borrow()[1]);
    assert_eq!(diskfs::read(local).unwrap(), b"my queued save");
    assert_eq!(
        diskfs::read(fixture.root.join("Other.md")).unwrap(),
        b"won CAS"
    );
    assert!(fixture.unlock().load().unwrap().unwrap().outbox.is_none());
}

#[tokio::test]
async fn stale_edit_of_the_same_note_becomes_a_resolvable_conflict() {
    let (fixture, _, entries) = divergent_fixture().await;
    let remote = fixture.remote();
    let ready = fixture.unlock();
    let mut state = ready.load().unwrap().unwrap();
    state.outbox = outgoing(&ready, &remote, &mut state).await.unwrap();
    assert!(state.outbox.is_some());
    ready.disk.save(&state).unwrap();
    drop(ready);
    // A rejection without newer history must not discard the attempt.
    remote.entries.replace(entries[..1].to_vec());
    let ready = fixture.unlock();
    assert_eq!(
        supersede(&ready, &remote, &mut state).await,
        Err(Error::ReceiptMismatch)
    );
    assert!(ready.load().unwrap().unwrap().outbox.is_some());
    drop(ready);
    remote.entries.replace(entries);
    assert!(matches!(
        tick_unlocked(fixture.unlock(), &remote, ModeOfTick::Replicate).await,
        Err(Error::Conflict)
    ));
    assert_eq!(
        diskfs::read(fixture.root.join("notes/Note.md")).unwrap(),
        b"local edit"
    );
    assert_eq!(
        conflict_token(&fixture, &remote).await.path(),
        "notes/Note.md"
    );
}

#[test]
fn actual_disk_enrollment_gates_missing_key_and_reinitialization() {
    use enrollment::{EnrollmentJournal, EnrollmentRecord};

    let fixture = Fixture::new();
    let account = fixture.keys.account.clone();
    let mut disk = DiskEnrollment::open(&fixture.root, account.clone()).unwrap();
    let record: EnrollmentRecord = serde_json::from_value(serde_json::json!({
        "version": 1,
        "account": &account,
        "vault": fixture.id.to_string(),
        "check": fixture.check.as_wire(),
        "phase": "ready",
        "replica_initialized": false
    }))
    .unwrap();
    disk.commit(&record).unwrap();
    drop(disk);
    assert!(matches!(
        Unlocked::open(&fixture.root, account.clone(), &fixture.keys, true),
        Err(Error::NotInitialized)
    ));
    initialize(&fixture.root, account.clone(), &fixture.keys).unwrap();
    initialize(&fixture.root, account.clone(), &fixture.keys).unwrap();
    let mut disk = DiskEnrollment::open(&fixture.root, account.clone()).unwrap();
    disk.finish_genesis().unwrap();
    drop(disk);
    assert!(matches!(
        initialize(&fixture.root, account.clone(), &fixture.keys),
        Err(Error::InvalidState)
    ));
    assert!(Unlocked::open(&fixture.root, account.clone(), &fixture.keys, true).is_ok());
    let saved_key = fixture.keys.root.replace(None);
    assert!(matches!(
        Unlocked::open(&fixture.root, account.clone(), &fixture.keys, true),
        Err(Error::Enrollment(enrollment::EnrollmentError::Crypto(
            writeback_sync_crypto::Error::KeyStoreUnavailable
        )))
    ));
    fixture.keys.root.replace(saved_key);
    diskfs::remove_file(fixture.root.join(JOURNAL_DIR).join(STATE)).unwrap();
    assert!(matches!(
        initialize(&fixture.root, account, &fixture.keys),
        Err(Error::InvalidState)
    ));
}

#[test]
fn preflight_is_read_only_and_rejects_files_over_the_envelope_limit() {
    let fixture = Fixture::new();
    let note = fixture.root.join("Note.md");
    diskfs::write(&note, b"small").unwrap();
    preflight(&fixture.root).unwrap();
    assert!(!fixture.root.join(JOURNAL_DIR).exists());
    diskfs::OpenOptions::new()
        .write(true)
        .open(note)
        .unwrap()
        .set_len(MAX_FILE as u64 + 1)
        .unwrap();
    assert_eq!(preflight(&fixture.root), Err(Error::Limit));
    assert!(!fixture.root.join(JOURNAL_DIR).exists());
}

#[tokio::test]
async fn authenticated_apply_recovers_before_and_after_checkpoint() {
    for durable_checkpoint in [false, true] {
        let fixture = initialize_fixture();
        let remote = fixture.remote();
        let mut ready = fixture.unlock();
        let state = ready.load().unwrap().unwrap();
        let object = ObjectId::generate().unwrap();
        let entry = put(&ready, &remote, object, None, "Note.md", b"remote");
        let packet = remote.read(entry).await.unwrap();
        let verified = state.checkpoint.verify(&ready.key, entry, &packet).unwrap();
        let next = next_state(&state, &verified).unwrap();
        let marker = ApplyMarker {
            encrypted_replica_v1: true,
            before_state: state_hash(&state).unwrap(),
            after_state: state_hash(&next).unwrap(),
            revision: entry.revision,
            object: entry.object_id.to_string(),
            commit: entry.commit_id.to_string(),
            envelope: hash(packet.as_wire()),
            keep_both: None,
        };
        ready
            .disk
            .apply
            .prepare(
                "Note.md",
                None,
                Some(b"remote"),
                &serde_json::to_vec(&marker).unwrap(),
            )
            .unwrap();
        if durable_checkpoint {
            assert_eq!(
                ready.disk.apply.recover().unwrap().unwrap().status,
                ApplyStatus::Applied
            );
            ready.disk.save(&next).unwrap();
            diskfs::write(fixture.root.join("Note.md"), b"edited after commit").unwrap();
        } else {
            let interrupted = ready.disk.apply.recover_with(|point| {
                if point == ApplyPoint::AfterMutation {
                    Err(std::io::Error::other("interrupted"))
                } else {
                    Ok(())
                }
            });
            assert!(interrupted.is_err());
        }
        drop(ready);
        remote.wrong_immutable.set(true);
        if !durable_checkpoint {
            assert!(matches!(
                tick_unlocked(fixture.unlock(), &remote, ModeOfTick::Pull(None)).await,
                Err(Error::ReceiptMismatch)
            ));
            assert_eq!(
                fixture
                    .unlock()
                    .load()
                    .unwrap()
                    .unwrap()
                    .checkpoint
                    .cursor(),
                0
            );
            remote.wrong_immutable.set(false);
        }
        let tick = tick_unlocked(fixture.unlock(), &remote, ModeOfTick::Pull(None))
            .await
            .unwrap();
        assert_eq!(tick.cursor, 1);
        assert!(fixture.unlock().disk.apply.pending().unwrap().is_none());
        assert_eq!(
            diskfs::read(fixture.root.join("Note.md")).unwrap(),
            if durable_checkpoint {
                b"edited after commit".as_slice()
            } else {
                b"remote"
            }
        );
    }
}

#[tokio::test]
async fn ordinary_vault_changes_converge_beside_hidden_entries_and_unicode_names() {
    let left = initialize_fixture();
    let mut right = Fixture::new();
    right.id = left.id;
    right.keys.root.replace(left.keys.root.borrow().clone());
    right.check = VaultCheck::from_wire(left.check.as_wire().to_vec()).unwrap();
    initialize_unlocked(&right.unlock()).unwrap();
    let remote = left.remote();
    diskfs::create_dir(left.root.join(".obsidian")).unwrap();
    diskfs::write(left.root.join(".obsidian/app.json"), b"local").unwrap();
    diskfs::write(left.root.join("._Files"), b"local").unwrap();
    diskfs::create_dir(left.root.join("Old")).unwrap();
    for name in ["Old/A.md", "Old/B.md", "Caf\u{e9}.md", "Gone.md", "case.md"] {
        diskfs::write(left.root.join(name), name).unwrap();
    }
    settle(&left, &right, &remote).await;
    // Everything at once: folder rename, delete, edit and case-only rename.
    diskfs::rename(left.root.join("Old"), left.root.join("New")).unwrap();
    diskfs::remove_file(left.root.join("Gone.md")).unwrap();
    diskfs::write(left.root.join("Caf\u{e9}.md"), b"edited").unwrap();
    diskfs::rename(left.root.join("case.md"), left.root.join("Case.md")).unwrap();
    settle(&left, &right, &remote).await;
    let mut scan = Scan::default();
    scan.walk(&File::open(&right.root).unwrap(), "").unwrap();
    assert_eq!(
        scan.paths.iter().map(String::as_str).collect::<Vec<_>>(),
        ["Caf\u{e9}.md", "Case.md", "New/A.md", "New/B.md"]
    );
    for path in &scan.paths {
        assert_eq!(
            diskfs::read(left.root.join(path)).unwrap(),
            diskfs::read(right.root.join(path)).unwrap()
        );
    }
    assert!(!right.root.join(".obsidian").exists());
}

fn paired() -> (Fixture, Fixture) {
    let left = initialize_fixture();
    let mut right = Fixture::new();
    right.id = left.id;
    right.keys.root.replace(left.keys.root.borrow().clone());
    right.check = VaultCheck::from_wire(left.check.as_wire().to_vec()).unwrap();
    initialize_unlocked(&right.unlock()).unwrap();
    (left, right)
}

#[tokio::test]
async fn large_files_edit_rename_and_recover_from_lost_or_damaged_chunks() {
    let (left, right) = paired();
    let remote = left.remote();
    let mut bytes: Vec<u8> = (0..MAX_INLINE * 3).map(|n| (n % 253) as u8).collect();
    diskfs::write(left.root.join("Big.pdf"), &bytes).unwrap();
    // Chunks that expired before the revision was accepted are sent again.
    let ready = left.unlock();
    let mut state = ready.load().unwrap().unwrap();
    state.outbox = outgoing(&ready, &remote, &mut state).await.unwrap();
    ready.disk.save(&state).unwrap();
    drop(ready);
    remote.chunks.borrow_mut().clear();
    assert!(matches!(
        tick_unlocked(left.unlock(), &remote, ModeOfTick::Replicate).await,
        Err(Error::Transport(TransportError::MissingChunks))
    ));
    settle(&left, &right, &remote).await;
    assert_eq!(diskfs::read(right.root.join("Big.pdf")).unwrap(), bytes);

    diskfs::rename(left.root.join("Big.pdf"), left.root.join("Moved.pdf")).unwrap();
    settle(&left, &right, &remote).await;
    assert!(!right.root.join("Big.pdf").exists());
    assert_eq!(remote.entries.borrow().len(), 2);

    // A damaged chunk must neither change the file nor advance the cursor.
    let old = bytes.clone();
    bytes[MAX_INLINE + 9] ^= 1;
    diskfs::write(left.root.join("Moved.pdf"), &bytes).unwrap();
    let known: BTreeSet<String> = remote.chunks.borrow().keys().cloned().collect();
    tick_unlocked(left.unlock(), &remote, ModeOfTick::Replicate)
        .await
        .unwrap();
    let flip = || {
        for (id, wire) in remote.chunks.borrow_mut().iter_mut() {
            if !known.contains(id) {
                *wire.last_mut().unwrap() ^= 1;
            }
        }
    };
    flip();
    assert!(
        tick_unlocked(right.unlock(), &remote, ModeOfTick::Pull(None))
            .await
            .is_err()
    );
    assert_eq!(diskfs::read(right.root.join("Moved.pdf")).unwrap(), old);
    flip();
    settle(&left, &right, &remote).await;
    assert_eq!(diskfs::read(right.root.join("Moved.pdf")).unwrap(), bytes);
}

async fn settle(from: &Fixture, to: &Fixture, remote: &Fake<'_>) {
    for (fixture, mode) in [(from, ModeOfTick::Replicate), (to, ModeOfTick::Pull(None))] {
        for _ in 0..200 {
            let tick = tick_unlocked(fixture.unlock(), remote, mode).await.unwrap();
            if !tick.uploaded && tick.cursor == tick.through {
                break;
            }
        }
    }
}

#[tokio::test]
async fn many_deletions_wait_for_consent_while_other_changes_sync() {
    let (left, right) = paired();
    let remote = left.remote();
    diskfs::create_dir(left.root.join("Old")).unwrap();
    for n in 0..MANY_DELETIONS {
        diskfs::write(left.root.join(format!("Old/{n}.md")), format!("note {n}")).unwrap();
    }
    settle(&left, &right, &remote).await;
    // Moving a whole folder loses nothing, so it needs no consent.
    diskfs::rename(left.root.join("Old"), left.root.join("New")).unwrap();
    settle(&left, &right, &remote).await;
    assert_eq!(
        diskfs::read(right.root.join("New/3.md")).unwrap(),
        b"note 3"
    );
    assert!(!right.root.join("Old/3.md").exists());
    assert!(held_unlocked(&left.unlock()).unwrap().is_none());

    diskfs::remove_dir_all(left.root.join("New")).unwrap();
    diskfs::write(left.root.join("Fresh.md"), b"still uploads").unwrap();
    let sent = remote.entries.borrow().len();
    assert!(
        tick_unlocked(left.unlock(), &remote, ModeOfTick::Replicate)
            .await
            .unwrap()
            .uploaded
    );
    for _ in 0..2 {
        assert_eq!(
            tick_unlocked(left.unlock(), &remote, ModeOfTick::Replicate)
                .await
                .err(),
            Some(Error::DeletionsPaused)
        );
    }
    assert_eq!(remote.entries.borrow().len(), sent + 1);
    // Incoming changes are still applied while deletions wait.
    diskfs::write(right.root.join("Other.md"), b"from right").unwrap();
    remote.root.set(&right.root);
    for _ in 0..2 {
        tick_unlocked(right.unlock(), &remote, ModeOfTick::Replicate)
            .await
            .unwrap();
    }
    remote.root.set(&left.root);
    assert_eq!(
        tick_unlocked(left.unlock(), &remote, ModeOfTick::Replicate)
            .await
            .err(),
        Some(Error::DeletionsPaused)
    );
    assert!(left.root.join("Other.md").exists());

    let held = held_unlocked(&left.unlock()).unwrap().unwrap();
    assert_eq!(held.paths().len(), MANY_DELETIONS);
    held.approve();
    settle(&left, &right, &remote).await;
    assert!(!right.root.join("New/3.md").exists());
    assert!(right.root.join("Fresh.md").exists());
}

#[tokio::test]
async fn one_tick_uploads_and_pulls_many_files_within_its_budget() {
    let (left, right) = paired();
    let remote = left.remote();
    for n in 0..PAGE * 2 + 3 {
        diskfs::write(left.root.join(format!("{n}.md")), format!("{n}")).unwrap();
    }
    for (fixture, uploaded) in [(&left, true), (&right, false)] {
        let mut ready = fixture.unlock();
        ready.budget = Duration::from_secs(600);
        let tick = tick_unlocked(ready, &remote, ModeOfTick::Replicate)
            .await
            .unwrap();
        assert_eq!((tick.uploaded, tick.received), (uploaded, !uploaded));
        assert_eq!(
            (tick.cursor, tick.through),
            (PAGE as i64 * 2 + 3, PAGE as i64 * 2 + 3)
        );
    }
    assert!(right.root.join("18.md").exists());
}

#[test]
fn scans_reuse_unchanged_files_but_notice_edits_that_keep_size_and_time() {
    let fixture = Fixture::new();
    let note = fixture.root.join("Note.md");
    diskfs::write(&note, b"one").unwrap();
    let root = File::open(&fixture.root).unwrap();
    let digest = |scan: Scan| scan.files.unwrap()["Note.md"].digest;
    let id = inode(&root).unwrap();
    let key = (id.device, id.inode);
    assert_eq!(digest(scan_contents(&root).unwrap()), hash(b"one"));
    // Too recent to trust.
    assert!(memory()[&key].files.is_empty());
    std::thread::sleep(SETTLED + Duration::from_secs(1));
    scan_contents(&root).unwrap();
    // Prove the remembered digest is used, then that an edit replaces it.
    let planted = [7; 32];
    memory()
        .get_mut(&key)
        .unwrap()
        .files
        .get_mut("Note.md")
        .unwrap()
        .digest = planted;
    assert_eq!(digest(scan_contents(&root).unwrap()), planted);
    let modified = diskfs::metadata(&note).unwrap().modified().unwrap();
    diskfs::write(&note, b"two").unwrap();
    File::options()
        .write(true)
        .open(&note)
        .unwrap()
        .set_modified(modified)
        .unwrap();
    assert_eq!(digest(scan_contents(&root).unwrap()), hash(b"two"));
}

struct Server {
    origin: String,
    token: String,
    client: reqwest::Client,
    task: tokio::task::JoinHandle<()>,
    _dir: TempDir,
}

impl Server {
    async fn start() -> Self {
        let dir = TempDir::new().unwrap();
        let (router, token) =
            writeback_sync_server::test_support::open(&dir.path().join("journal.sqlite3"));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let task = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        Self {
            origin,
            token,
            client,
            task,
            _dir: dir,
        }
    }

    fn request(&self, method: reqwest::Method, path: &str) -> reqwest::RequestBuilder {
        self.client
            .request(method, format!("{}{path}", self.origin))
            .bearer_auth(&self.token)
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// Tick with the production budget until nothing is left; return the ticks.
async fn drain(fixture: &Fixture, remote: &EncryptedTransport<'_>) -> usize {
    for ticks in 1..5000 {
        let mut ready = fixture.unlock();
        ready.budget = BUDGET;
        let tick = tick_unlocked(ready, remote, ModeOfTick::Replicate)
            .await
            .unwrap();
        if !tick.uploaded && tick.cursor == tick.through {
            return ticks;
        }
    }
    panic!("did not converge");
}

fn contents(root: &Path) -> BTreeMap<String, Hash> {
    let mut scan = Scan {
        files: Some(BTreeMap::new()),
        ..Scan::default()
    };
    scan.walk(&File::open(root).unwrap(), "").unwrap();
    let files = scan.files.unwrap().into_iter();
    files.map(|(path, seen)| (path, seen.digest)).collect()
}

#[tokio::test]
async fn replicas_converge_through_the_real_server_over_http() {
    let (left, right) = paired();
    let server = Server::start().await;
    let request = |method, path: &str| server.request(method, path);
    let remote = EncryptedTransport::loopback(&request, left.id);
    remote.put_vault(&left.check).await.unwrap();

    let big: Vec<u8> = (0..MAX_INLINE * 3).map(|n| (n % 251) as u8).collect();
    diskfs::create_dir(left.root.join("Old")).unwrap();
    diskfs::write(left.root.join("Old/A.md"), b"one").unwrap();
    diskfs::write(left.root.join("Old/B.md"), b"two").unwrap();
    diskfs::write(left.root.join("Edge.bin"), &big[..MAX_INLINE]).unwrap();
    diskfs::write(left.root.join("Big.pdf"), &big).unwrap();
    diskfs::write(left.root.join("Caf\u{e9}.md"), b"unicode").unwrap();
    drain(&left, &remote).await;
    drain(&right, &remote).await;
    assert_eq!(contents(&left.root).len(), 5);
    assert_eq!(contents(&left.root), contents(&right.root));

    // Changes from both devices, including an edited large file and a move.
    diskfs::rename(right.root.join("Old"), right.root.join("New")).unwrap();
    diskfs::write(right.root.join("Big.pdf"), &big[9..]).unwrap();
    diskfs::remove_file(left.root.join("Edge.bin")).unwrap();
    diskfs::write(left.root.join("Fresh.md"), b"fresh").unwrap();
    drain(&right, &remote).await;
    drain(&left, &remote).await;
    drain(&right, &remote).await;
    let files = contents(&left.root);
    assert_eq!(files, contents(&right.root));
    assert_eq!(files["Big.pdf"], hash(&big[9..]));
    assert_eq!(
        files.keys().map(String::as_str).collect::<Vec<_>>(),
        [
            "Big.pdf",
            "Caf\u{e9}.md",
            "Fresh.md",
            "New/A.md",
            "New/B.md"
        ]
    );
}

/// Timings for a vault shaped like a real one. Run with `--ignored --nocapture`.
#[tokio::test]
#[ignore]
async fn large_vault_timing_over_http() {
    let (left, right) = paired();
    let server = Server::start().await;
    let request = |method, path: &str| server.request(method, path);
    let remote = EncryptedTransport::loopback(&request, left.id);
    remote.put_vault(&left.check).await.unwrap();
    for n in 0..1856_usize {
        let folder = left.root.join(format!("Folder {}", n % 22));
        diskfs::create_dir_all(&folder).unwrap();
        let size = if n % 25 == 0 { 1_000_000 } else { 9_000 };
        let bytes: Vec<u8> = (0..size).map(|i| (i * 31 + n) as u8).collect();
        diskfs::write(folder.join(format!("Note {n}.md")), bytes).unwrap();
    }
    for (name, fixture) in [("upload", &left), ("download", &right), ("idle", &left)] {
        let started = Instant::now();
        let ticks = drain(fixture, &remote).await;
        println!("{name}: {ticks} ticks in {:?}", started.elapsed());
    }
    assert_eq!(contents(&left.root), contents(&right.root));
}
