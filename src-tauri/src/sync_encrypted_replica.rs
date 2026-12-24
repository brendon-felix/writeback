//! Bounded encrypted replica ticks. The native caller must also hold the
//! workspace writer guard; ApplyJournal serializes sync across processes, not
//! Writeback editors. No provisioning or plaintext API.
#![allow(dead_code)] // Integration is separately gated.

use std::{
    collections::{BTreeMap, BTreeSet},
    fs::File,
    io::{Read, Write},
    path::Path,
    sync::{Mutex, MutexGuard, PoisonError},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use rustix::{
    fs::{self, AtFlags, Dir, FileType, Mode, OFlags, Stat},
    io::Errno,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use writeback_sync_core::apply::{
    ApplyJournal, ApplyPoint, ApplyStatus, PendingApply, JOURNAL_DIR,
};
use writeback_sync_crypto::{
    ChunkId, CommitId, Manifest, Mutation, ObjectId, ReceivedRevision, SealedRevision, Vault,
    VaultCheck, VaultId, CHUNK_BYTES, MAX_ENVELOPE_BYTES, MAX_FILE_BYTES,
};

use crate::{
    sync_account::AuthenticatedRun,
    sync_encrypted_enrollment::{self as enrollment, EnrollmentAccount, EnrollmentKeyStore},
    sync_encrypted_enrollment_disk::DiskEnrollment,
    sync_encrypted_history::{self as history, Apply, Checkpoint, Outbox, Verified},
    sync_encrypted_transport::{ChangesPage, EncryptedTransport, RevisionEntry, TransportError},
};

const STATE: &str = "encrypted-replica-v1.json";
const TEMP: &str = "encrypted-replica-v1.tmp";
const CONFLICT_TEMP: &str = "encrypted-replica-conflict-copy.tmp";
const VERSION: u8 = 1;
const PAGE: u32 = 8;
const MAX_STATE: usize = 32 * 1024 * 1024;
const MAX_ENTRIES: usize = 50_000;
const MAX_SCAN_BYTES: usize = 2 * 1024 * 1024 * 1024;
const MAX_FILE: usize = MAX_FILE_BYTES;
/// Larger files are uploaded as separately sealed chunks.
const MAX_INLINE: usize = MAX_ENVELOPE_BYTES - 2048;
const PRIVATE_FILE: Mode = Mode::RUSR.union(Mode::WUSR);
const PRIVATE_DIR: Mode = PRIVATE_FILE.union(Mode::XUSR);
const DIR: OFlags = OFlags::RDONLY
    .union(OFlags::DIRECTORY)
    .union(OFlags::NOFOLLOW)
    .union(OFlags::CLOEXEC);
const READ: OFlags = OFlags::RDONLY
    .union(OFlags::NONBLOCK)
    .union(OFlags::NOFOLLOW)
    .union(OFlags::CLOEXEC);
const NEW: OFlags = OFlags::WRONLY
    .union(OFlags::CREATE)
    .union(OFlags::EXCL)
    .union(OFlags::NOFOLLOW)
    .union(OFlags::CLOEXEC);

/// One tick holds the workspace writer lock, so start no more work after this.
const BUDGET: Duration = Duration::from_secs(1);
/// A file changed this recently could change again within one timestamp step.
const SETTLED: Duration = Duration::from_secs(2);
/// Reread everything this often, in case a change left no trace in metadata.
const FULL_SCAN: Duration = Duration::from_secs(15 * 60);
/// Ask before sending this many deletions, or half of a small vault.
const MANY_DELETIONS: usize = 25;
const FEW_DELETIONS: usize = 5;

type Hash = [u8; 32];
type Result<T> = std::result::Result<T, Error>;

/// Variants deliberately omit paths, credentials, ciphertext, and plaintext.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Error {
    Enrollment(enrollment::EnrollmentError),
    Transport(TransportError),
    History(history::Error),
    NotInitialized,
    InvalidState,
    PinChanged,
    ReceiptMismatch,
    Filesystem,
    Conflict,
    RenameBlocked,
    OutboxPending,
    DeletionsPaused,
    Limit,
}

impl From<history::Error> for Error {
    fn from(error: history::Error) -> Self {
        match error {
            history::Error::LocalConflict | history::Error::PathConflict => Self::Conflict,
            other => Self::History(other),
        }
    }
}

impl From<TransportError> for Error {
    fn from(error: TransportError) -> Self {
        Self::Transport(error)
    }
}

#[derive(Debug)]
pub(crate) struct Tick {
    pub(crate) cursor: i64,
    pub(crate) through: i64,
    pub(crate) uploaded: bool,
    /// Files here may have changed.
    pub(crate) received: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct State {
    version: u8,
    account: EnrollmentAccount,
    vault: String,
    pin: Hash,
    checkpoint: Checkpoint,
    outbox: Option<Outbox>,
    // Omit empty fields to keep v1 apply-marker hashes valid on upgrade.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    observed: BTreeMap<String, Observed>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    incoming_move: Option<IncomingMove>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    outgoing_move: Option<OutgoingMove>,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Inode {
    device: u64,
    inode: u64,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Observed {
    file: Inode,
    created: SystemTime,
    parent: Inode,
}

impl Observed {
    fn same_file(self, other: Self) -> bool {
        self.file == other.file && self.created == other.created
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct OutgoingMove {
    from: String,
    to: String,
    destination: Observed,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct IncomingMove {
    revision: i64,
    object: String,
    commit: String,
    envelope: Hash,
    after_state: Hash,
    from: String,
    to: String,
    source: Observed,
    destination_parent: Inode,
}

impl IncomingMove {
    fn entry(&self) -> Result<RevisionEntry> {
        Ok(RevisionEntry {
            revision: self.revision,
            object_id: self.object.parse().map_err(|_| Error::InvalidState)?,
            commit_id: self.commit.parse().map_err(|_| Error::InvalidState)?,
        })
    }
}

/// Small enough for ApplyJournal. Binds an independently authenticated
/// revision to both sides of the replica state transaction.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ApplyMarker {
    encrypted_replica_v1: bool,
    before_state: Hash,
    after_state: Hash,
    revision: i64,
    object: String,
    commit: String,
    envelope: Hash,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    keep_both: Option<ConflictCopy>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ConflictCopy {
    path: String,
    parent: Inode,
    digest: Hash,
}

/// Opaque, in-memory consent target; do not log or persist it. The caller must
/// ask for fresh consent if a recheck fails. It contains no note bytes.
#[derive(PartialEq, Eq)]
pub(crate) struct NoteConflict {
    root: Inode,
    state: Hash,
    entry: RevisionEntry,
    envelope: Hash,
    path: String,
    parent: Inode,
    local: Hash,
}

impl NoteConflict {
    pub(crate) fn path(&self) -> &str {
        &self.path
    }
}

impl ApplyMarker {
    fn entry(&self) -> Result<RevisionEntry> {
        Ok(RevisionEntry {
            revision: self.revision,
            object_id: self.object.parse().map_err(|_| Error::InvalidState)?,
            commit_id: self.commit.parse().map_err(|_| Error::InvalidState)?,
        })
    }
}

struct Disk {
    root: File,
    dir: File,
    apply: ApplyJournal,
}

struct Unlocked {
    disk: Disk,
    account: EnrollmentAccount,
    id: VaultId,
    key: Vault,
    check: VaultCheck,
    budget: Duration,
}

// Private remote seam so tests can model ambiguous responses and immutable
// history using only synthetic files and no external network.
trait Remote {
    async fn get_check(&self) -> Result<VaultCheck>;
    async fn page(&self, cursor: i64, through: Option<i64>) -> Result<ChangesPage>;
    async fn read(&self, entry: RevisionEntry) -> Result<ReceivedRevision>;
    async fn append(
        &self,
        sealed: &SealedRevision,
        parent: Option<CommitId>,
        cursor: i64,
        chunks: &[ChunkId],
    ) -> Result<RevisionEntry>;
    async fn put_chunk(&self, id: ChunkId, wire: Vec<u8>) -> Result<()>;
    async fn get_chunk(&self, id: ChunkId) -> Result<Vec<u8>>;
}

impl Remote for EncryptedTransport<'_> {
    async fn get_check(&self) -> Result<VaultCheck> {
        Ok(self.get_vault().await?)
    }

    async fn page(&self, cursor: i64, through: Option<i64>) -> Result<ChangesPage> {
        Ok(self.changes(cursor, through, PAGE).await?)
    }

    async fn read(&self, entry: RevisionEntry) -> Result<ReceivedRevision> {
        Ok(self.get_revision(entry).await?)
    }

    async fn append(
        &self,
        sealed: &SealedRevision,
        parent: Option<CommitId>,
        cursor: i64,
        chunks: &[ChunkId],
    ) -> Result<RevisionEntry> {
        Ok(EncryptedTransport::append(self, sealed, parent, cursor, chunks).await?)
    }

    async fn put_chunk(&self, id: ChunkId, wire: Vec<u8>) -> Result<()> {
        Ok(EncryptedTransport::put_chunk(self, id, wire).await?)
    }

    async fn get_chunk(&self, id: ChunkId) -> Result<Vec<u8>> {
        Ok(EncryptedTransport::get_chunk(self, id).await?)
    }
}

fn fs_err<T, E>(result: std::result::Result<T, E>) -> Result<T> {
    result.map_err(|_| Error::Filesystem)
}

fn hash(bytes: &[u8]) -> Hash {
    Sha256::digest(bytes).into()
}

fn stat(dir: &File, name: &str) -> Result<Option<Stat>> {
    match fs::statat(dir, name, AtFlags::SYMLINK_NOFOLLOW) {
        Err(Errno::NOENT) => Ok(None),
        rest => fs_err(rest).map(Some),
    }
}

fn same_inode(a: &Stat, b: &Stat) -> bool {
    (a.st_dev, a.st_ino) == (b.st_dev, b.st_ino)
}

fn directory(dir: &File, name: &str, expected: &Stat) -> Result<File> {
    let next = File::from(fs_err(fs::openat(dir, name, DIR, Mode::empty()))?);
    if !same_inode(expected, &fs_err(fs::fstat(&next))?) {
        return Err(Error::Conflict);
    }
    Ok(next)
}

fn regular(stat: &Stat) -> bool {
    FileType::from_raw_mode(stat.st_mode) == FileType::RegularFile && stat.st_nlink == 1
}

fn open_regular(dir: &File, name: &str, expected: &Stat) -> Result<File> {
    if !regular(expected) {
        return Err(Error::Conflict);
    }
    let file = File::from(fs_err(fs::openat(dir, name, READ, Mode::empty()))?);
    let actual = fs_err(fs::fstat(&file))?;
    if !regular(&actual) || !same_inode(expected, &actual) {
        return Err(Error::Conflict);
    }
    Ok(file)
}

fn bounded_read(file: &File, max: usize) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    fs_err(file.take((max + 1) as u64).read_to_end(&mut bytes))?;
    if bytes.len() > max {
        return Err(Error::Limit);
    }
    Ok(bytes)
}

impl Disk {
    fn load(&self) -> Result<Option<State>> {
        let Some(info) = stat(&self.dir, STATE)? else {
            return Ok(None);
        };
        if !regular(&info) || info.st_mode & 0o077 != 0 || info.st_size <= 0 {
            return Err(Error::InvalidState);
        }
        let file = open_regular(&self.dir, STATE, &info)?;
        let state = serde_json::from_slice(&bounded_read(&file, MAX_STATE)?)
            .map_err(|_| Error::InvalidState)?;
        // Resolve uncertain visibility after a failed fsync on the last save.
        fs_err(file.sync_all())?;
        fs_err(self.dir.sync_all())?;
        Ok(Some(state))
    }

    fn save(&self, state: &State) -> Result<()> {
        let bytes = state_bytes(state)?;
        match fs::unlinkat(&self.dir, TEMP, AtFlags::empty()) {
            Ok(()) | Err(Errno::NOENT) => (),
            Err(_) => return Err(Error::Filesystem),
        }
        let mut file = File::from(fs_err(fs::openat(&self.dir, TEMP, NEW, PRIVATE_FILE))?);
        fs_err(file.write_all(&bytes))?;
        fs_err(file.sync_all())?;
        fs_err(fs::renameat(&self.dir, TEMP, &self.dir, STATE))?;
        fs_err(self.dir.sync_all())
    }
}

fn state_bytes(state: &State) -> Result<Vec<u8>> {
    let bytes = serde_json::to_vec(state).map_err(|_| Error::InvalidState)?;
    if bytes.len() > MAX_STATE {
        return Err(Error::Limit);
    }
    Ok(bytes)
}

fn state_hash(state: &State) -> Result<Hash> {
    Ok(hash(&state_bytes(state)?))
}

impl Unlocked {
    fn open<K: EnrollmentKeyStore>(
        root: &Path,
        account: EnrollmentAccount,
        keys: &K,
        initialized: bool,
    ) -> Result<Self> {
        let mut enrollment = DiskEnrollment::open(root, account.clone())
            .map_err(|error| Error::Enrollment(error.into()))?;
        let is_initialized = enrollment
            .replica_is_initialized()
            .map_err(|error| Error::Enrollment(error.into()))?;
        if is_initialized != initialized {
            return Err(if initialized {
                Error::NotInitialized
            } else {
                Error::InvalidState
            });
        }
        let (enrolled, check) =
            enrollment::unlock_ready(&mut enrollment, keys).map_err(Error::Enrollment)?;
        let (root, dir, apply) = enrollment.into_parts();
        if !fs_err(apply.holds(&root, &dir))? {
            return Err(Error::Filesystem);
        }
        Ok(Self {
            disk: Disk { root, dir, apply },
            account,
            id: enrolled.id,
            key: enrolled.vault,
            check,
            budget: BUDGET,
        })
    }

    fn load(&self) -> Result<Option<State>> {
        let Some(state) = self.disk.load()? else {
            return Ok(None);
        };
        if state.version != VERSION
            || state.account != self.account
            || state.vault != self.id.to_string()
            || state.pin != hash(self.check.as_wire())
        {
            return Err(Error::InvalidState);
        }
        state.checkpoint.validate()?;
        Ok(Some(state))
    }
}

/// Call only for a new locally authorized enrollment, or a retry authorized by
/// an explicit initialization intent. Ordinary ready ticks never infer genesis.
pub(crate) fn initialize<K: EnrollmentKeyStore>(
    root: &Path,
    account: EnrollmentAccount,
    keys: &K,
) -> Result<()> {
    let ready = Unlocked::open(root, account, keys, false)?;
    initialize_unlocked(&ready)
}

fn initialize_unlocked(ready: &Unlocked) -> Result<()> {
    if fs_err(ready.disk.apply.pending())?.is_some() {
        return Err(Error::InvalidState);
    }
    if let Some(state) = ready.load()? {
        return if state.checkpoint.cursor() == 0 && state.outbox.is_none() {
            Ok(())
        } else {
            Err(Error::InvalidState)
        };
    }
    ready.disk.save(&State {
        version: VERSION,
        account: ready.account.clone(),
        vault: ready.id.to_string(),
        pin: hash(ready.check.as_wire()),
        checkpoint: Checkpoint::default(),
        outbox: None,
        observed: BTreeMap::new(),
        incoming_move: None,
        outgoing_move: None,
    })
}

/// `issuer` and `subject` must come from `/v2/me` on this exact authenticated
/// run. No replica requests (including pin fetch) are made without the key.
pub(crate) async fn replicate<K: EnrollmentKeyStore + Sync>(
    root: &Path,
    run: &AuthenticatedRun,
    issuer: &str,
    subject: &str,
    keys: &K,
) -> Result<Tick> {
    tick(root, run, issuer, subject, keys, ModeOfTick::Replicate).await
}

/// Download one bounded page only. Feed `Tick::through` back on subsequent
/// calls and publish staging only when its verified cursor equals that bound.
pub(crate) async fn pull_only<K: EnrollmentKeyStore + Sync>(
    root: &Path,
    run: &AuthenticatedRun,
    issuer: &str,
    subject: &str,
    keys: &K,
    through: Option<i64>,
) -> Result<Tick> {
    tick(root, run, issuer, subject, keys, ModeOfTick::Pull(through)).await
}

/// Inspect only the next authenticated incoming revision. No file or cursor is
/// changed. The native caller must hold the workspace writer guard during each
/// call (not across the time spent asking the user for consent).
pub(crate) async fn inspect_note_conflict<K: EnrollmentKeyStore + Sync>(
    root: &Path,
    run: &AuthenticatedRun,
    issuer: &str,
    subject: &str,
    keys: &K,
) -> Result<Option<NoteConflict>> {
    let account =
        EnrollmentAccount::from_verified(run, issuer, subject).map_err(Error::Enrollment)?;
    let ready = Unlocked::open(root, account, keys, true)?;
    let remote = EncryptedTransport::new(run, ready.id);
    let state = conflict_state(&ready)?;
    Ok(probe_conflict(&ready, &remote, &state)
        .await?
        .map(|found| found.token))
}

/// Explicitly preserve the inspected local bytes in a new sibling Markdown
/// note, then accept the selected remote revision at the original path. No
/// outbound request is staged or sent; normal replication can publish the copy.
/// If interrupted before journal publication, a completed sibling may remain;
/// retry must not silently reuse, remove, or replace it.
pub(crate) async fn keep_both_note_conflict<K: EnrollmentKeyStore + Sync>(
    root: &Path,
    run: &AuthenticatedRun,
    issuer: &str,
    subject: &str,
    keys: &K,
    consent: &NoteConflict,
    copy_path: &str,
) -> Result<()> {
    let account =
        EnrollmentAccount::from_verified(run, issuer, subject).map_err(Error::Enrollment)?;
    let ready = Unlocked::open(root, account, keys, true)?;
    let remote = EncryptedTransport::new(run, ready.id);
    keep_both_unlocked(ready, &remote, consent, copy_path, |_| Ok(())).await
}

fn conflict_state(ready: &Unlocked) -> Result<State> {
    let state = ready.load()?.ok_or(Error::NotInitialized)?;
    if state.outbox.is_some() {
        return Err(Error::OutboxPending);
    }
    if state.incoming_move.is_some()
        || state.outgoing_move.is_some()
        || fs_err(ready.disk.apply.pending())?.is_some()
    {
        return Err(Error::InvalidState);
    }
    Ok(state)
}

struct FoundConflict {
    token: NoteConflict,
    packet: ReceivedRevision,
    verified: Verified,
    dir: File,
    local: Vec<u8>,
}

async fn probe_conflict(
    ready: &Unlocked,
    remote: &impl Remote,
    state: &State,
) -> Result<Option<FoundConflict>> {
    if remote.get_check().await?.as_wire() != ready.check.as_wire() {
        return Err(Error::PinChanged);
    }
    let after = state.checkpoint.cursor();
    let page = remote.page(after, None).await?;
    validate_page(&page, after, None)?;
    let Some(&entry) = page.changes.first() else {
        return Ok(None);
    };
    let packet = remote.read(entry).await?;
    let mut verified = state.checkpoint.verify(&ready.key, entry, &packet)?;
    fetch_chunks(ready, remote, entry.object_id, &mut verified).await?;
    let Mutation::Put { path, bytes } = verified.mutation() else {
        return Ok(None);
    };
    if bytes.len() > MAX_FILE {
        return Err(Error::Limit);
    }
    if !markdown(path) || state.checkpoint.is_move(&verified) {
        return Ok(None);
    }
    let Some(dir) = parent(&ready.disk.root, path, false)? else {
        return Ok(None);
    };
    let Some((local, _)) = observe_at(&dir, leaf(path))? else {
        return Ok(None);
    };
    let digest = hash(&local);
    if !divergent_note(&state.checkpoint, &verified, entry.object_id, digest)? {
        return Ok(None);
    }
    let token = NoteConflict {
        root: inode(&ready.disk.root)?,
        state: state_hash(state)?,
        entry,
        envelope: hash(packet.as_wire()),
        path: path.into(),
        parent: inode(&dir)?,
        local: digest,
    };
    Ok(Some(FoundConflict {
        token,
        packet,
        verified,
        dir,
        local,
    }))
}

fn markdown(path: &str) -> bool {
    Path::new(path)
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
}

fn live_note(checkpoint: &Checkpoint, object: ObjectId, path: &str) -> Result<bool> {
    for head in checkpoint.live_paths() {
        let (live_path, id, _) = head?;
        if id == object {
            return Ok(live_path == path);
        }
    }
    Ok(false)
}

fn divergent_note(
    checkpoint: &Checkpoint,
    verified: &Verified,
    object: ObjectId,
    local: Hash,
) -> Result<bool> {
    let Mutation::Put { path, bytes } = verified.mutation() else {
        return Ok(false);
    };
    if bytes.len() > MAX_FILE || !markdown(path) || !live_note(checkpoint, object, path)? {
        return Ok(false);
    }
    match checkpoint.plan(verified, Some(local), None) {
        Err(history::Error::LocalConflict) => Ok(true),
        Err(error) => Err(error.into()),
        Ok(_) => Ok(false),
    }
}

fn parent_path(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(parent, _)| parent)
}

fn validate_sibling(path: &str, copy: &str) -> Result<()> {
    supported(copy)?;
    if !markdown(path)
        || !markdown(copy)
        || parent_path(path) != parent_path(copy)
        || writeback_sync_core::same_name(leaf(path), leaf(copy))
    {
        return Err(Error::Conflict);
    }
    Ok(())
}

fn validate_copy_path(checkpoint: &Checkpoint, path: &str, copy: &str) -> Result<()> {
    validate_sibling(path, copy)?;
    for head in checkpoint.live_paths() {
        let (tracked, _, _) = head?;
        // Never put local bytes at a tracked path, even if its file (or an
        // entire tracked subtree) is currently missing on disk.
        if tracked
            .split('/')
            .zip(copy.split('/'))
            .all(|(a, b)| writeback_sync_core::same_name(a, b))
        {
            return Err(Error::Conflict);
        }
    }
    Ok(())
}

fn check_conflict_copy(root: &File, copy: &ConflictCopy) -> Result<()> {
    let dir = parent(root, &copy.path, false)?.ok_or(Error::Conflict)?;
    if inode(&dir)? != copy.parent
        || !observe_at(&dir, leaf(&copy.path))?
            .is_some_and(|(bytes, _)| hash(&bytes) == copy.digest)
    {
        return Err(Error::Conflict);
    }
    Ok(())
}

fn persist_conflict_copy(disk: &Disk, dir: &File, dest: &str, bytes: &[u8]) -> Result<()> {
    if exact_stat(dir, dest)?.is_some() {
        return Err(Error::Conflict);
    }
    // This private fixed slot is used only while holding the same sync lease.
    // A previous interrupted write cannot be mistaken for a published note.
    match fs::unlinkat(&disk.dir, CONFLICT_TEMP, AtFlags::empty()) {
        Ok(()) | Err(Errno::NOENT) => (),
        Err(_) => return Err(Error::Filesystem),
    }
    let mut file = File::from(fs_err(fs::openat(
        &disk.dir,
        CONFLICT_TEMP,
        NEW,
        PRIVATE_FILE,
    ))?);
    fs_err(file.write_all(bytes))?;
    fs_err(file.sync_all())?;
    match fs::renameat_with(
        &disk.dir,
        CONFLICT_TEMP,
        dir,
        dest,
        fs::RenameFlags::NOREPLACE,
    ) {
        Ok(()) => (),
        Err(Errno::EXIST) => return Err(Error::Conflict),
        Err(_) => return Err(Error::Filesystem),
    }
    fs_err(dir.sync_all())?;
    fs_err(disk.dir.sync_all())
}

async fn keep_both_unlocked(
    mut ready: Unlocked,
    remote: &impl Remote,
    consent: &NoteConflict,
    copy_path: &str,
    mut hook: impl FnMut(ApplyPoint) -> std::io::Result<()>,
) -> Result<()> {
    let mut state = conflict_state(&ready)?;
    let found = probe_conflict(&ready, remote, &state)
        .await?
        .ok_or(Error::Conflict)?;
    if found.token != *consent {
        return Err(Error::Conflict);
    }
    let (path, Some(bytes)) = mutation_parts(found.verified.mutation())? else {
        return Err(Error::InvalidState);
    };
    validate_copy_path(&state.checkpoint, path, copy_path)?;
    if inode(&ready.disk.dir)?.device != consent.parent.device {
        return Err(Error::Filesystem);
    }
    let copy = ConflictCopy {
        path: copy_path.into(),
        parent: consent.parent,
        digest: consent.local,
    };
    let next = next_state(&state, &found.verified)?;
    let marker = apply_marker(&state, &next, consent.entry, &found.packet, Some(copy))?;
    let copy = marker.keep_both.as_ref().ok_or(Error::InvalidState)?;
    let wire = serde_json::to_vec(&marker).map_err(|_| Error::InvalidState)?;
    persist_conflict_copy(&ready.disk, &found.dir, leaf(copy_path), &found.local)?;
    check_conflict_copy(&ready.disk.root, copy)?;
    let dir = parent(&ready.disk.root, path, false)?.ok_or(Error::Conflict)?;
    if inode(&dir)? != consent.parent
        || !observe_at(&dir, leaf(path))?.is_some_and(|(live, _)| live == found.local)
    {
        return Err(Error::Conflict);
    }
    fs_err(
        ready
            .disk
            .apply
            .prepare_with(path, Some(&found.local), Some(bytes), &wire, &mut hook),
    )?;
    finish_apply(
        &mut ready.disk,
        &mut state,
        next,
        path,
        &wire,
        Some(copy),
        hook,
    )?;
    remember_matching(&ready, &mut state, &found.verified)
}

#[derive(Clone, Copy)]
enum ModeOfTick {
    Replicate,
    Pull(Option<i64>),
}

async fn tick<K: EnrollmentKeyStore + Sync>(
    root: &Path,
    run: &AuthenticatedRun,
    issuer: &str,
    subject: &str,
    keys: &K,
    mode: ModeOfTick,
) -> Result<Tick> {
    let account =
        EnrollmentAccount::from_verified(run, issuer, subject).map_err(Error::Enrollment)?;
    let ready = Unlocked::open(root, account, keys, true)?;
    let remote = EncryptedTransport::new(run, ready.id);
    tick_unlocked(ready, &remote, mode).await
}

async fn tick_unlocked(
    mut ready: Unlocked,
    remote: &impl Remote,
    mode: ModeOfTick,
) -> Result<Tick> {
    let started = Instant::now();
    let mut state = ready.load()?.ok_or(Error::NotInitialized)?;
    let pending = fs_err(ready.disk.apply.pending())?;
    let mut received = pending.is_some() || state.incoming_move.is_some();
    let through = match mode {
        ModeOfTick::Replicate => None,
        ModeOfTick::Pull(through) => through,
    };
    if state.incoming_move.is_some() && (pending.is_some() || state.outbox.is_some())
        || state.outgoing_move.is_some() && state.outbox.is_none()
    {
        return Err(Error::InvalidState);
    }
    if state.outbox.is_some() && (pending.is_some() || matches!(mode, ModeOfTick::Pull(_))) {
        return Err(Error::OutboxPending);
    }
    if through.is_some_and(|end| end < state.checkpoint.cursor()) {
        return Err(Error::InvalidState);
    }
    if remote.get_check().await?.as_wire() != ready.check.as_wire() {
        return Err(Error::PinChanged);
    }
    if let Some(pending) = pending {
        recover(&mut ready, remote, &mut state, pending, through).await?;
    }
    if let Some(intent) = &state.incoming_move {
        let entry = intent.entry()?;
        if through.is_some_and(|end| entry.revision > end) {
            return Err(Error::InvalidState);
        }
        let packet = remote.read(entry).await?;
        finish_move(&ready, &mut state, entry, &packet, || Ok(()))?;
    }
    // Retry an exact durable request before advancing the checkpoint it binds.
    if state.outbox.is_some() {
        match publish(&ready, remote, &mut state).await {
            Err(Error::Transport(TransportError::StaleCursor)) => {
                supersede(&ready, remote, &mut state).await?;
            }
            result => {
                result?;
                return Ok(Tick {
                    cursor: state.checkpoint.cursor(),
                    through: state.checkpoint.cursor(),
                    uploaded: true,
                    received,
                });
            }
        }
    }
    let mut result = loop {
        let after = state.checkpoint.cursor();
        let page = remote.page(after, through).await?;
        validate_page(&page, after, through)?;
        for entry in page.changes {
            received = true;
            let packet = remote.read(entry).await?;
            let mut verified = state.checkpoint.verify(&ready.key, entry, &packet)?;
            if !state.checkpoint.is_move(&verified) {
                fetch_chunks(&ready, remote, entry.object_id, &mut verified).await?;
            }
            receive(&mut ready, &mut state, entry, &packet, verified)?;
        }
        let result = Tick {
            cursor: state.checkpoint.cursor(),
            through: page.through,
            uploaded: false,
            received,
        };
        if matches!(mode, ModeOfTick::Pull(_)) {
            return Ok(result);
        }
        if !page.has_more {
            break result;
        }
        if started.elapsed() >= ready.budget {
            return Ok(result);
        }
    };
    while let Some(outbox) = outgoing(&ready, remote, &mut state).await? {
        state.outbox = Some(outbox);
        ready.disk.save(&state)?;
        match publish(&ready, remote, &mut state).await {
            Err(Error::Transport(TransportError::StaleCursor)) => {
                // Another device won the race. Pull its change next tick.
                result.through = supersede(&ready, remote, &mut state).await?;
                return Ok(result);
            }
            published => published?,
        }
        result.cursor = state.checkpoint.cursor();
        result.through = result.cursor;
        result.uploaded = true;
        if started.elapsed() >= ready.budget {
            break;
        }
    }
    Ok(result)
}

fn validate_page(page: &ChangesPage, after: i64, through: Option<i64>) -> Result<()> {
    // Independently validate the high-water response before taking action.
    if page.through < after
        || through.is_some_and(|end| page.through != end)
        || page.changes.len() > PAGE as usize
        || after.checked_add(page.changes.len() as i64) != Some(page.next_after)
        || page.next_after > page.through
        || page.has_more != (page.next_after < page.through)
        || (page.has_more && page.changes.is_empty())
    {
        return Err(Error::InvalidState);
    }
    for (offset, entry) in page.changes.iter().enumerate() {
        if entry.revision != after + offset as i64 + 1 {
            return Err(Error::InvalidState);
        }
    }
    Ok(())
}

/// Retire an attempt the service definitively rejected with `StaleCursor`. It
/// checks for an accepted commit before the cursor, so this one never landed.
/// The attempt only mirrors bytes still in the vault: a later scan stages them
/// again, and pulling cannot replace a divergent local file. Returns the new
/// journal end, which must be ahead of the cursor the attempt was bound to.
async fn supersede(ready: &Unlocked, remote: &impl Remote, state: &mut State) -> Result<i64> {
    let after = state.checkpoint.cursor();
    let page = remote.page(after, None).await?;
    validate_page(&page, after, None)?;
    let outbox = state.outbox.as_ref().ok_or(Error::InvalidState)?;
    let (sealed, _, _) = state.checkpoint.resume(&ready.key, outbox)?;
    if page.through <= after
        || page
            .changes
            .iter()
            .any(|entry| entry.commit_id == sealed.commit())
    {
        // The history contradicts the rejection. Keep the exact attempt.
        return Err(Error::ReceiptMismatch);
    }
    state.outbox = None;
    state.outgoing_move = None;
    ready.disk.save(state)?;
    Ok(page.through)
}

async fn publish(ready: &Unlocked, remote: &impl Remote, state: &mut State) -> Result<()> {
    let outbox = state.outbox.as_ref().ok_or(Error::InvalidState)?;
    let (sealed, parent, cursor) = state.checkpoint.resume(&ready.key, outbox)?;
    let expected = RevisionEntry {
        revision: cursor.checked_add(1).ok_or(Error::Limit)?,
        object_id: sealed.object(),
        commit_id: sealed.commit(),
    };
    let candidate = state
        .checkpoint
        .verify(&ready.key, expected, sealed.as_received())?;
    match (
        &state.outgoing_move,
        move_base(&state.checkpoint, &candidate, expected.object_id)?,
    ) {
        (None, None) => (),
        (Some(intent), Some((from, to, digest)))
            if intent.from == from
                && intent.to == to
                && candidate.digest() == Some(digest)
                && state
                    .observed
                    .get(from)
                    .is_some_and(|old| old.same_file(intent.destination)) =>
        {
            ()
        }
        _ => return Err(Error::RenameBlocked),
    }
    let receipt = match remote
        .append(&sealed, parent, cursor, &candidate.chunks())
        .await
    {
        Err(Error::Transport(TransportError::MissingChunks)) => {
            // The service checks for an accepted commit first, so this attempt
            // never landed. Its chunks expired: seal and upload them again.
            state.outbox = None;
            state.outgoing_move = None;
            ready.disk.save(state)?;
            return Err(TransportError::MissingChunks.into());
        }
        result => result?,
    };
    if receipt != expected {
        return Err(Error::ReceiptMismatch);
    }
    let immutable = remote.read(expected).await?;
    if immutable.as_wire() != sealed.as_wire()
        || immutable.object() != expected.object_id
        || immutable.commit() != expected.commit_id
    {
        return Err(Error::ReceiptMismatch);
    }
    let verified = state.checkpoint.verify(&ready.key, expected, &immutable)?;
    // An exact own acknowledgement advances its base but never rewrites local
    // bytes: the editor may have already created a newer save or recreation.
    let is_move = state.outgoing_move.is_some();
    let mut next = next_state(state, &verified)?;
    if let Some(intent) = &state.outgoing_move {
        next.observed.remove(&intent.from);
        next.observed.insert(intent.to.clone(), intent.destination);
    }
    ready.disk.save(&next)?;
    *state = next;
    if !is_move {
        remember_matching(ready, state, &verified)?;
    }
    Ok(())
}

fn next_state(state: &State, verified: &Verified) -> Result<State> {
    let mut observed = state.observed.clone();
    observed.remove(verified.path());
    Ok(State {
        version: VERSION,
        account: state.account.clone(),
        vault: state.vault.clone(),
        pin: state.pin,
        checkpoint: state.checkpoint.next(verified)?,
        outbox: None,
        observed,
        incoming_move: None,
        outgoing_move: None,
    })
}

fn move_base<'a>(
    checkpoint: &'a Checkpoint,
    verified: &'a Verified,
    object: ObjectId,
) -> Result<Option<(&'a str, &'a str, Hash)>> {
    if !checkpoint.is_move(verified) {
        return Ok(None);
    }
    let to = verified.path();
    for head in checkpoint.live_paths() {
        let (from, id, digest) = head?;
        if id == object {
            if verified.digest() != Some(digest)
                || !matches!(
                    checkpoint.plan(verified, None, Some(digest)),
                    Ok(Apply::Move { .. })
                )
            {
                return Err(Error::RenameBlocked);
            }
            return Ok(Some((from, to, digest)));
        }
    }
    Err(Error::InvalidState)
}

fn remember_matching(ready: &Unlocked, state: &mut State, verified: &Verified) -> Result<()> {
    let (path, Some(digest)) = (verified.path(), verified.digest()) else {
        return Ok(());
    };
    let Some(dir) = parent(&ready.disk.root, path, false)? else {
        return Ok(());
    };
    if let Some((live, Some(identity))) = observe_at(&dir, leaf(path))? {
        if hash(&live) == digest && state.observed.get(path) != Some(&identity) {
            state.observed.insert(path.into(), identity);
            ready.disk.save(state)?;
        }
    }
    Ok(())
}

fn prepare_move(
    ready: &Unlocked,
    state: &mut State,
    entry: RevisionEntry,
    packet: &ReceivedRevision,
    verified: &Verified,
) -> Result<()> {
    let (from, to, digest) =
        move_base(&state.checkpoint, verified, entry.object_id)?.ok_or(Error::InvalidState)?;
    let from_dir = parent(&ready.disk.root, from, false)?.ok_or(Error::Conflict)?;
    let (bytes, Some(source)) = observe_at(&from_dir, leaf(from))?.ok_or(Error::Conflict)? else {
        return Err(Error::RenameBlocked);
    };
    if hash(&bytes) != digest {
        return Err(Error::Conflict);
    }
    let to_dir = parent(&ready.disk.root, to, true)?.ok_or(Error::Conflict)?;
    if exact_stat(&to_dir, leaf(to))?.is_some() {
        return Err(Error::Conflict);
    }
    let destination_parent = inode(&to_dir)?;
    if source.file.device != destination_parent.device {
        return Err(Error::RenameBlocked);
    }
    let next = move_state(state, verified, from, to, source, destination_parent)?;
    state.incoming_move = Some(IncomingMove {
        after_state: state_hash(&next)?,
        revision: entry.revision,
        object: entry.object_id.to_string(),
        commit: entry.commit_id.to_string(),
        envelope: hash(packet.as_wire()),
        from: from.into(),
        to: to.into(),
        source,
        destination_parent,
    });
    ready.disk.save(state)
}

fn move_state(
    state: &State,
    verified: &Verified,
    from: &str,
    to: &str,
    mut identity: Observed,
    parent: Inode,
) -> Result<State> {
    let mut next = next_state(state, verified)?;
    next.observed.remove(from);
    identity.parent = parent;
    next.observed.insert(to.into(), identity);
    Ok(next)
}

fn finish_move(
    ready: &Unlocked,
    state: &mut State,
    entry: RevisionEntry,
    packet: &ReceivedRevision,
    after_move: impl FnOnce() -> Result<()>,
) -> Result<()> {
    let intent = state.incoming_move.as_ref().ok_or(Error::InvalidState)?;
    if intent.entry()? != entry || intent.envelope != hash(packet.as_wire()) {
        return Err(Error::ReceiptMismatch);
    }
    let verified = state.checkpoint.verify(&ready.key, entry, packet)?;
    let (from, to, digest) =
        move_base(&state.checkpoint, &verified, entry.object_id)?.ok_or(Error::InvalidState)?;
    if from != intent.from || to != intent.to {
        return Err(Error::InvalidState);
    }
    let next = move_state(
        state,
        &verified,
        from,
        to,
        intent.source,
        intent.destination_parent,
    )?;
    if state_hash(&next)? != intent.after_state {
        return Err(Error::InvalidState);
    }
    let from_dir = parent(&ready.disk.root, from, false)?.ok_or(Error::Conflict)?;
    let to_dir = parent(&ready.disk.root, to, false)?.ok_or(Error::Conflict)?;
    if inode(&from_dir)? != intent.source.parent || inode(&to_dir)? != intent.destination_parent {
        return Err(Error::Conflict);
    }
    if let Some((bytes, identity)) = observe_at(&from_dir, leaf(from))? {
        if identity != Some(intent.source)
            || hash(&bytes) != digest
            || exact_stat(&to_dir, leaf(to))?.is_some()
        {
            return Err(Error::Conflict);
        }
        // Never replace a concurrent destination. In the last syscall race an
        // external writer can change the source, so check the inode AND bytes
        // afterward. On mismatch leave all entries and the intent intact.
        match fs::renameat_with(
            &from_dir,
            leaf(from),
            &to_dir,
            leaf(to),
            fs::RenameFlags::NOREPLACE,
        ) {
            Ok(()) => after_move()?,
            Err(Errno::EXIST | Errno::NOENT) => return Err(Error::Conflict),
            Err(_) => return Err(Error::Filesystem),
        }
    }
    let confirmed_from = parent(&ready.disk.root, from, false)?.ok_or(Error::Conflict)?;
    let confirmed_to = parent(&ready.disk.root, to, false)?.ok_or(Error::Conflict)?;
    if inode(&confirmed_from)? != intent.source.parent
        || inode(&confirmed_to)? != intent.destination_parent
        || exact_stat(&confirmed_from, leaf(from))?.is_some()
    {
        return Err(Error::Conflict);
    }
    let (bytes, identity) = observe_at(&confirmed_to, leaf(to))?.ok_or(Error::Conflict)?;
    if !identity.is_some_and(|id| id.same_file(intent.source)) || hash(&bytes) != digest {
        return Err(Error::Conflict);
    }
    fs_err(confirmed_from.sync_all())?;
    ready.disk.save(&next)?;
    *state = next;
    Ok(())
}

/// Never report an unfetched large file as a deletion.
fn mutation_parts(mutation: Mutation<'_>) -> Result<(&str, Option<&[u8]>)> {
    match mutation {
        Mutation::Put { path, bytes } => Ok((path, Some(bytes))),
        Mutation::Delete { path } => Ok((path, None)),
        Mutation::PutChunked { .. } => Err(Error::InvalidState),
    }
}

/// Download, authenticate and join the chunks of a large incoming file.
async fn fetch_chunks(
    ready: &Unlocked,
    remote: &impl Remote,
    object: ObjectId,
    verified: &mut Verified,
) -> Result<()> {
    let chunks = verified.chunks();
    if chunks.is_empty() {
        return Ok(());
    }
    let mut bytes = zeroize::Zeroizing::new(Vec::with_capacity(chunks.len() * CHUNK_BYTES));
    for id in chunks {
        let wire = remote.get_chunk(id).await?;
        let part = ready
            .key
            .open_chunk(object, id, &wire)
            .map_err(|_| Error::ReceiptMismatch)?;
        if part.len() > CHUNK_BYTES {
            return Err(Error::Limit);
        }
        bytes.extend_from_slice(&part);
    }
    Ok(verified.assemble(bytes)?)
}

/// Seal a file, uploading its chunks before any revision can name them.
async fn stage_put(
    ready: &Unlocked,
    remote: &impl Remote,
    checkpoint: &Checkpoint,
    object: ObjectId,
    path: &str,
    bytes: &[u8],
) -> Result<Outbox> {
    if bytes.len() <= MAX_INLINE {
        return Ok(checkpoint.stage(&ready.key, object, Mutation::Put { path, bytes })?);
    }
    let mut chunks = Vec::new();
    for part in bytes.chunks(CHUNK_BYTES) {
        let (id, wire) = ready
            .key
            .seal_chunk(object, part)
            .map_err(|_| Error::InvalidState)?;
        remote.put_chunk(id, wire).await?;
        chunks.push(id);
    }
    let manifest = &Manifest::new(bytes, chunks).map_err(|_| Error::Limit)?;
    Ok(checkpoint.stage(&ready.key, object, Mutation::PutChunked { path, manifest })?)
}

fn receive(
    ready: &mut Unlocked,
    state: &mut State,
    entry: RevisionEntry,
    packet: &ReceivedRevision,
    verified: Verified,
) -> Result<()> {
    if state.checkpoint.is_move(&verified) {
        prepare_move(ready, state, entry, packet, &verified)?;
        return finish_move(ready, state, entry, packet, || Ok(()));
    }
    let (path, remote) = mutation_parts(verified.mutation())?;
    if remote.is_some_and(|bytes| bytes.len() > MAX_FILE) {
        return Err(Error::Limit);
    }
    let local = observe(&ready.disk.root, path)?;
    let plan = state
        .checkpoint
        .plan(&verified, local.as_deref().map(hash), None)?;
    let next = next_state(state, &verified)?;
    let marker = apply_marker(state, &next, entry, packet, None)?;
    let parent = match plan {
        Apply::AlreadyMatches | Apply::Remove { .. } => parent(&ready.disk.root, path, false)?,
        Apply::Put { .. } => parent(&ready.disk.root, path, true)?,
        Apply::Move { .. } => return Err(Error::RenameBlocked),
    };
    if parent.is_none() {
        // A missing ancestor was synced by observe(). No rename call is
        // involved, and any later creation remains a newer local edit.
        if plan != Apply::AlreadyMatches || remote.is_some() {
            return Err(Error::Conflict);
        }
        ready.disk.save(&next)?;
        *state = next;
        return Ok(());
    }
    let marker = serde_json::to_vec(&marker).map_err(|_| Error::InvalidState)?;
    fs_err(
        ready
            .disk
            .apply
            .prepare(path, local.as_deref(), remote, &marker),
    )?;
    finish_apply(
        &mut ready.disk,
        state,
        next,
        path,
        &marker,
        None,
        |_| Ok(()),
    )?;
    remember_matching(ready, state, &verified)
}

fn apply_marker(
    state: &State,
    next: &State,
    entry: RevisionEntry,
    packet: &ReceivedRevision,
    keep_both: Option<ConflictCopy>,
) -> Result<ApplyMarker> {
    Ok(ApplyMarker {
        encrypted_replica_v1: true,
        before_state: state_hash(state)?,
        after_state: state_hash(next)?,
        revision: entry.revision,
        object: entry.object_id.to_string(),
        commit: entry.commit_id.to_string(),
        envelope: hash(packet.as_wire()),
        keep_both,
    })
}

fn finish_apply(
    disk: &mut Disk,
    state: &mut State,
    next: State,
    path: &str,
    marker: &[u8],
    copy: Option<&ConflictCopy>,
    mut hook: impl FnMut(ApplyPoint) -> std::io::Result<()>,
) -> Result<()> {
    if let Some(copy) = copy {
        check_conflict_copy(&disk.root, copy)?;
    }
    let mut copy_error = None;
    let report = disk.apply.recover_with(|point| {
        hook(point)?;
        if let Some(copy) = copy.filter(|_| point == ApplyPoint::AfterFinalCheck) {
            if let Err(error) = check_conflict_copy(&disk.root, copy) {
                copy_error = Some(error);
                return Err(std::io::Error::other("conflict copy changed"));
            }
        }
        Ok(())
    });
    if let Some(error) = copy_error {
        return Err(error);
    }
    let report = fs_err(report)?.ok_or(Error::InvalidState)?;
    if report.path != path || report.checkpoint != marker {
        return Err(Error::InvalidState);
    }
    if report.status != ApplyStatus::Applied {
        return Err(Error::Conflict); // Leave intent and any displaced edit intact.
    }
    if let Some(copy) = copy {
        // If a non-cooperating editor changed the copy after our precheck,
        // leave the original local bytes in the journal's displaced entry.
        check_conflict_copy(&disk.root, copy)?;
    }
    disk.save(&next)?;
    if let Some(copy) = copy {
        check_conflict_copy(&disk.root, copy)?;
    }
    fs_err(disk.apply.acknowledge_with(hook))?;
    *state = next;
    Ok(())
}

async fn recover(
    ready: &mut Unlocked,
    remote: &impl Remote,
    state: &mut State,
    pending: PendingApply,
    through: Option<i64>,
) -> Result<()> {
    let marker: ApplyMarker =
        serde_json::from_slice(&pending.checkpoint).map_err(|_| Error::InvalidState)?;
    if !marker.encrypted_replica_v1 || through.is_some_and(|end| marker.revision > end) {
        return Err(Error::InvalidState);
    }
    let current = state_hash(state)?;
    let entry = marker.entry()?;
    if current == marker.after_state && entry.revision == state.checkpoint.cursor() {
        // The apply was already durably accepted. Do not recover/replay it
        // against a potentially newer user edit after that transaction.
        if let Some(copy) = &marker.keep_both {
            validate_sibling(&pending.path, &copy.path)?;
            if pending.before != Some(copy.digest) || pending.after == pending.before {
                return Err(Error::InvalidState);
            }
            check_conflict_copy(&ready.disk.root, copy)?;
        }
        return fs_err(ready.disk.apply.acknowledge());
    }
    if current != marker.before_state
        || state.checkpoint.cursor().checked_add(1) != Some(entry.revision)
    {
        return Err(Error::InvalidState);
    }
    let packet = remote.read(entry).await?;
    if hash(packet.as_wire()) != marker.envelope {
        return Err(Error::ReceiptMismatch);
    }
    let mut verified = state.checkpoint.verify(&ready.key, entry, &packet)?;
    if state.checkpoint.is_move(&verified) {
        return Err(Error::RenameBlocked);
    }
    fetch_chunks(ready, remote, entry.object_id, &mut verified).await?;
    let (path, bytes) = mutation_parts(verified.mutation())?;
    if path != pending.path || bytes.map(hash) != pending.after {
        return Err(Error::InvalidState);
    }
    if let Some(copy) = &marker.keep_both {
        validate_copy_path(&state.checkpoint, path, &copy.path)?;
        if pending.before != Some(copy.digest)
            || !divergent_note(&state.checkpoint, &verified, entry.object_id, copy.digest)?
        {
            return Err(Error::InvalidState);
        }
    } else {
        // The default journal may replay only the old base or the after bytes
        // in the AlreadyMatches no-op case. Never authorize a local conflict.
        state.checkpoint.plan(&verified, pending.before, None)?;
    }
    let next = next_state(state, &verified)?;
    if state_hash(&next)? != marker.after_state {
        return Err(Error::InvalidState);
    }
    finish_apply(
        &mut ready.disk,
        state,
        next,
        path,
        &pending.checkpoint,
        marker.keep_both.as_ref(),
        |_| Ok(()),
    )?;
    remember_matching(ready, state, &verified)
}

fn supported(path: &str) -> Result<()> {
    writeback_sync_core::validate_sync_path(path).map_err(|_| Error::Conflict)
}

fn exact_stat(dir: &File, name: &str) -> Result<Option<Stat>> {
    let mut exact = false;
    for (index, entry) in fs_err(Dir::read_from(dir))?.enumerate() {
        if index > MAX_ENTRIES + 2 {
            return Err(Error::Limit);
        }
        let entry = fs_err(entry)?;
        let bytes = entry.file_name().to_bytes();
        if bytes == name.as_bytes() {
            exact = true;
        } else if std::str::from_utf8(bytes)
            .is_ok_and(|other| writeback_sync_core::same_name(other, name))
        {
            return Err(Error::Conflict);
        }
    }
    let found = stat(dir, name)?;
    if found.is_some() != exact {
        return Err(Error::Conflict);
    }
    Ok(found)
}

fn parent(root: &File, path: &str, create: bool) -> Result<Option<File>> {
    supported(path)?;
    let mut dir = fs_err(root.try_clone())?;
    let Some((parents, _)) = path.rsplit_once('/') else {
        return Ok(Some(dir));
    };
    for name in parents.split('/') {
        let found = match exact_stat(&dir, name)? {
            Some(found) => found,
            None if create => {
                fs_err(fs::mkdirat(&dir, name, PRIVATE_DIR))?;
                exact_stat(&dir, name)?.ok_or(Error::Conflict)?
            }
            None => {
                fs_err(dir.sync_all())?;
                return Ok(None);
            }
        };
        fs_err(dir.sync_all())?;
        dir = directory(&dir, name, &found)?;
    }
    Ok(Some(dir))
}

fn inode(file: &File) -> Result<Inode> {
    use std::os::unix::fs::MetadataExt;
    let metadata = fs_err(file.metadata())?;
    Ok(Inode {
        device: metadata.dev(),
        inode: metadata.ino(),
    })
}

fn leaf(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

fn observe(root: &File, path: &str) -> Result<Option<Vec<u8>>> {
    let Some(dir) = parent(root, path, false)? else {
        return Ok(None);
    };
    Ok(observe_at(&dir, leaf(path))?.map(|(bytes, _)| bytes))
}

fn observe_at(dir: &File, leaf: &str) -> Result<Option<(Vec<u8>, Option<Observed>)>> {
    let Some(before) = exact_stat(dir, leaf)? else {
        fs_err(dir.sync_all())?;
        return Ok(None);
    };
    let file = open_regular(dir, leaf, &before)?;
    let bytes = bounded_read(&file, MAX_FILE)?;
    fs_err(file.sync_all())?;
    fs_err(dir.sync_all())?;
    let after = exact_stat(dir, leaf)?.ok_or(Error::Conflict)?;
    if !regular(&after)
        || !same_inode(&before, &after)
        || before.st_size != after.st_size
        || (before.st_mtime, before.st_mtime_nsec) != (after.st_mtime, after.st_mtime_nsec)
        || (before.st_ctime, before.st_ctime_nsec) != (after.st_ctime, after.st_ctime_nsec)
        || usize::try_from(after.st_size).ok() != Some(bytes.len())
    {
        return Err(Error::Conflict);
    }
    let identity = match fs_err(file.metadata())?.created() {
        Ok(created) => Some(Observed {
            file: inode(&file)?,
            created,
            parent: inode(dir)?,
        }),
        Err(_) => None, // This filesystem cannot prove rename identity.
    };
    Ok(Some((bytes, identity)))
}

/// Metadata that changes whenever a file's bytes or folder do.
#[derive(Clone, Copy, PartialEq, Eq)]
struct Fingerprint {
    file: (u64, u64),
    parent: Inode,
    size: i64,
    modified: (i64, i64),
    changed: (i64, i64),
}

impl Fingerprint {
    #[allow(clippy::unnecessary_cast)] // Field types differ between platforms.
    fn new(stat: &Stat, parent: Inode) -> Self {
        Self {
            file: (stat.st_dev as u64, stat.st_ino as u64),
            parent,
            size: stat.st_size as i64,
            modified: (stat.st_mtime as i64, stat.st_mtime_nsec as i64),
            changed: (stat.st_ctime as i64, stat.st_ctime_nsec as i64),
        }
    }

    /// Whether the file last changed well before `now`. Unlike the
    /// modification time, programs cannot set the change time.
    fn settled(&self, now: SystemTime) -> bool {
        let changed = u64::try_from(self.changed.0).map(|s| UNIX_EPOCH + Duration::from_secs(s));
        changed.is_ok_and(|at| now.duration_since(at).is_ok_and(|age| age > SETTLED))
    }
}

#[derive(Clone, Copy)]
struct Seen {
    fingerprint: Fingerprint,
    digest: Hash,
    identity: Option<Observed>,
}

/// What this process remembers about an open vault. Losing it costs one full
/// scan and, during a large deletion, one more confirmation.
#[derive(Default)]
struct Memory {
    files: BTreeMap<String, Seen>,
    full_scan: Option<Instant>,
    /// Objects whose deletion the user confirmed.
    approved: BTreeSet<String>,
}

static MEMORY: Mutex<BTreeMap<(u64, u64), Memory>> = Mutex::new(BTreeMap::new());

fn memory() -> MutexGuard<'static, BTreeMap<(u64, u64), Memory>> {
    MEMORY.lock().unwrap_or_else(PoisonError::into_inner)
}

#[derive(Default)]
struct Scan {
    paths: BTreeSet<String>,
    visited: usize,
    bytes: usize,
    /// Contents by path, if asked for. Files being written are left out.
    files: Option<BTreeMap<String, Seen>>,
    known: BTreeMap<String, Seen>,
}

/// Hash a file without forcing it to disk; whatever is sent is read again by
/// `observe_at`. `None` if the file is changing underneath.
fn glance(dir: &File, name: &str, before: &Stat, parent: Inode) -> Result<Option<Seen>> {
    let fingerprint = Fingerprint::new(before, parent);
    let file = open_regular(dir, name, before)?;
    let bytes = zeroize::Zeroizing::new(bounded_read(&file, MAX_FILE)?);
    let after = fs_err(fs::fstat(&file))?;
    if Fingerprint::new(&after, parent) != fingerprint || after.st_size as usize != bytes.len() {
        return Ok(None);
    }
    let identity = match fs_err(file.metadata())?.created() {
        Ok(created) => Some(Observed {
            file: inode(&file)?,
            created,
            parent,
        }),
        Err(_) => None, // This filesystem cannot prove rename identity.
    };
    Ok(Some(Seen {
        fingerprint,
        digest: hash(&bytes),
        identity,
    }))
}

/// Scan with contents, rereading only files whose metadata changed.
fn scan_contents(root: &File) -> Result<Scan> {
    let id = inode(root)?;
    let key = (id.device, id.inode);
    let mut scan = Scan {
        files: Some(BTreeMap::new()),
        ..Scan::default()
    };
    let mut full_scan = None;
    if let Some(memory) = memory().get(&key) {
        full_scan = memory.full_scan.filter(|at| at.elapsed() < FULL_SCAN);
        if full_scan.is_some() {
            scan.known = memory.files.clone();
        }
    }
    // Judge age from before any read: a later write must get a newer time.
    let now = SystemTime::now();
    scan.walk(root, "")?;
    let files = scan.files.iter().flatten();
    let settled = files
        .filter(|(_, seen)| seen.fingerprint.settled(now))
        .map(|(path, seen)| (path.clone(), *seen))
        .collect();
    let mut all = memory();
    let memory = all.entry(key).or_default();
    memory.files = settled;
    memory.full_scan = full_scan.or_else(|| Some(Instant::now()));
    drop(all);
    Ok(scan)
}

/// Check a candidate upload tree without modifying it or contacting a service.
/// The workspace writer guard belongs to the caller. The real tick independently
/// validates the tree again, since unrelated processes can change it.
pub(crate) fn preflight(root: &Path) -> Result<()> {
    if root.parent().is_none() || fs_err(root.canonicalize())? != root {
        return Err(Error::Filesystem);
    }
    let fd = File::from(fs_err(fs::open(root, DIR, Mode::empty()))?);
    let mut scan = Scan::default();
    scan.walk(&fd, "")
}

impl Scan {
    fn walk(&mut self, dir: &File, prefix: &str) -> Result<()> {
        let mut folded = BTreeSet::new();
        let here = inode(dir)?;
        for entry in fs_err(Dir::read_from(dir))? {
            let entry = fs_err(entry)?;
            let bytes = entry.file_name().to_bytes();
            if [b".".as_slice(), b"..".as_slice()].contains(&bytes)
                || (prefix.is_empty() && bytes == JOURNAL_DIR.as_bytes())
            {
                continue;
            }
            self.visited += 1;
            if self.visited > MAX_ENTRIES {
                return Err(Error::Limit);
            }
            if bytes.starts_with(b".") {
                continue;
            }
            let name = std::str::from_utf8(bytes).map_err(|_| Error::Conflict)?;
            let path = if prefix.is_empty() {
                name.to_owned()
            } else {
                format!("{prefix}/{name}")
            };
            supported(&path)?;
            if !folded.insert(writeback_sync_core::fold_name(name)) {
                return Err(Error::Conflict);
            }
            let found = stat(dir, name)?.ok_or(Error::Conflict)?;
            match FileType::from_raw_mode(found.st_mode) {
                FileType::Directory => self.walk(&directory(dir, name, &found)?, &path)?,
                FileType::RegularFile if regular(&found) => {
                    let size = usize::try_from(found.st_size).map_err(|_| Error::Limit)?;
                    if size > MAX_FILE || self.bytes + size > MAX_SCAN_BYTES {
                        return Err(Error::Limit);
                    }
                    self.bytes += size;
                    if let Some(files) = &mut self.files {
                        let fingerprint = Fingerprint::new(&found, here);
                        let known = self.known.get(&path);
                        let seen = match known.filter(|seen| seen.fingerprint == fingerprint) {
                            Some(seen) => Some(*seen),
                            None => glance(dir, name, &found, here)?,
                        };
                        if let Some(seen) = seen {
                            files.insert(path.clone(), seen);
                        }
                    }
                    self.paths.insert(path);
                }
                _ => return Err(Error::Conflict),
            }
        }
        Ok(())
    }
}

/// Find the missing tracked file this new path was provably renamed from.
fn move_source<'a>(
    ready: &Unlocked,
    state: &State,
    missing: &[(&'a str, ObjectId, Hash)],
    to: &str,
    digest: Hash,
    identity: Observed,
) -> Result<Option<(&'a str, ObjectId)>> {
    for (from, object, old_digest) in missing {
        let Some(old) = state.observed.get(*from) else {
            continue;
        };
        if *old_digest != digest || !old.same_file(identity) || history::collides(from, to) {
            continue;
        }
        // The replica protocol only moves files between surviving folders.
        return match parent(&ready.disk.root, from, false) {
            Ok(Some(dir)) if inode(&dir)? == old.parent => Ok(Some((from, *object))),
            Ok(_) | Err(Error::Conflict) => Ok(None),
            Err(error) => Err(error),
        };
    }
    Ok(None)
}

type Present<'a> = BTreeMap<&'a str, (ObjectId, Hash)>;
type Missing<'a> = Vec<(&'a str, ObjectId, Hash)>;

fn present(checkpoint: &Checkpoint) -> Result<Present<'_>> {
    Ok(checkpoint
        .live_paths()
        .map(|item| item.map(|(path, object, digest)| (path, (object, digest))))
        .collect::<std::result::Result<_, _>>()?)
}

/// Hidden entries are never synced, so moving a file into one is a deletion.
fn missing<'a>(present: &Present<'a>, scan: &Scan) -> Missing<'a> {
    present
        .iter()
        .filter(|(path, _)| !scan.paths.contains(**path))
        .map(|(path, (object, digest))| (*path, *object, *digest))
        .collect()
}

/// Large losses the user has not confirmed. A file whose bytes are still in the
/// vault, or whose name only changed spelling, is not a loss.
fn unconfirmed<'a>(
    root: &File,
    missing: &Missing<'a>,
    scan: &Scan,
    tracked: usize,
) -> Result<Missing<'a>> {
    let id = inode(root)?;
    let mut all = memory();
    let approved = &mut all.entry((id.device, id.inode)).or_default().approved;
    if !approved.is_empty() {
        // Consent ends once a file is deleted or comes back.
        let gone: BTreeSet<_> = missing.iter().map(|(_, id, _)| id.to_string()).collect();
        approved.retain(|object| gone.contains(object));
    }
    if missing.len() < FEW_DELETIONS {
        return Ok(Vec::new());
    }
    let names: BTreeSet<_> = scan
        .paths
        .iter()
        .map(|path| writeback_sync_core::fold_name(path))
        .collect();
    let kept: BTreeSet<_> = scan.files.iter().flatten().map(|(_, s)| s.digest).collect();
    let lost: Missing<'a> = missing
        .iter()
        .filter(|(path, object, digest)| {
            !kept.contains(digest)
                && !names.contains(&writeback_sync_core::fold_name(path))
                && !approved.contains(&object.to_string())
        })
        .copied()
        .collect();
    let many =
        lost.len() >= MANY_DELETIONS || lost.len() >= FEW_DELETIONS && lost.len() * 2 >= tracked;
    Ok(if many { lost } else { Vec::new() })
}

/// Deletions held back until the user confirms them. In memory only: do not
/// log or persist the paths.
pub(crate) struct HeldDeletions {
    root: (u64, u64),
    objects: BTreeSet<String>,
    paths: Vec<String>,
}

impl HeldDeletions {
    pub(crate) fn paths(&self) -> &[String] {
        &self.paths
    }

    /// Let exactly these files be deleted on every device by the next ticks.
    pub(crate) fn approve(self) {
        let mut all = memory();
        let memory = all.entry(self.root).or_default();
        memory.approved.extend(self.objects);
    }
}

/// Local only. The caller holds the workspace writer guard during the call.
pub(crate) fn held_deletions<K: EnrollmentKeyStore>(
    root: &Path,
    account: EnrollmentAccount,
    keys: &K,
) -> Result<Option<HeldDeletions>> {
    held_unlocked(&Unlocked::open(root, account, keys, true)?)
}

fn held_unlocked(ready: &Unlocked) -> Result<Option<HeldDeletions>> {
    let state = ready.load()?.ok_or(Error::NotInitialized)?;
    let present = present(&state.checkpoint)?;
    let scan = scan_contents(&ready.disk.root)?;
    let missing = missing(&present, &scan);
    let held = unconfirmed(&ready.disk.root, &missing, &scan, present.len())?;
    if held.is_empty() {
        return Ok(None);
    }
    let id = inode(&ready.disk.root)?;
    Ok(Some(HeldDeletions {
        root: (id.device, id.inode),
        objects: held.iter().map(|(_, id, _)| id.to_string()).collect(),
        paths: held.iter().map(|(path, _, _)| (*path).into()).collect(),
    }))
}

async fn outgoing(
    ready: &Unlocked,
    remote: &impl Remote,
    state: &mut State,
) -> Result<Option<Outbox>> {
    let checkpoint = &state.checkpoint;
    let present = present(checkpoint)?;
    let scan = scan_contents(&ready.disk.root)?;
    let missing = missing(&present, &scan);
    let mut put = None;
    let mut rename = None;
    let mut observed = state.observed.clone();
    for (path, seen) in scan.files.iter().flatten() {
        let base = present.get(path.as_str());
        if base.is_some_and(|(_, digest)| *digest == seen.digest) {
            if let Some(identity) = seen.identity {
                observed.insert(path.clone(), identity);
            }
            continue;
        }
        // A proven move keeps its object. Anything else is an independent put,
        // uploaded before the old path is deleted so no bytes go missing.
        let source = match seen.identity {
            Some(identity) if base.is_none() && rename.is_none() => {
                move_source(ready, state, &missing, path, seen.digest, identity)?
                    .map(|(from, object)| (from, object, identity))
            }
            _ => None,
        };
        if let Some((from, object, identity)) = source {
            rename = Some((from, object, path, seen.digest, identity));
        } else if put.is_none() {
            put = Some((path, base.map(|(object, _)| *object)));
        }
    }
    if let Some((from, object, to, digest, identity)) = rename {
        // Require the original parent, durable source absence, and the same
        // destination inode and bytes immediately before staging the intent.
        let old_parent = parent(&ready.disk.root, from, false)?.ok_or(Error::RenameBlocked)?;
        let new_parent = parent(&ready.disk.root, to, false)?.ok_or(Error::RenameBlocked)?;
        let old = state.observed.get(from).ok_or(Error::RenameBlocked)?;
        let (bytes, live) = observe_at(&new_parent, leaf(to))?.ok_or(Error::RenameBlocked)?;
        if inode(&old_parent)? != old.parent
            || exact_stat(&old_parent, leaf(from))?.is_some()
            || live != Some(identity)
            || hash(&bytes) != digest
        {
            return Err(Error::RenameBlocked);
        }
        fs_err(old_parent.sync_all())?;
        let outbox = stage_put(ready, remote, checkpoint, object, to, &bytes).await?;
        let (sealed, _, cursor) = checkpoint.resume(&ready.key, &outbox)?;
        let entry = RevisionEntry {
            revision: cursor.checked_add(1).ok_or(Error::Limit)?,
            object_id: object,
            commit_id: sealed.commit(),
        };
        let verified = checkpoint.verify(&ready.key, entry, sealed.as_received())?;
        move_base(checkpoint, &verified, object)?.ok_or(Error::RenameBlocked)?;
        state.outgoing_move = Some(OutgoingMove {
            from: from.into(),
            to: to.clone(),
            destination: identity,
        });
        return Ok(Some(outbox));
    }
    // A path can only be reused once the tracked file it replaces is deleted.
    let blocking = put.as_ref().and_then(|(path, _)| {
        missing
            .iter()
            .find(|(old, _, _)| history::collides(old, path))
    });
    if let (Some((path, object)), None) = (put, blocking) {
        // Read again, durably: the bytes sent must survive a crash here too.
        let bytes = observe(&ready.disk.root, path)?.ok_or(Error::Conflict)?;
        let object = match object {
            Some(object) => object,
            None => ObjectId::generate().map_err(|_| Error::InvalidState)?,
        };
        let outbox = stage_put(ready, remote, checkpoint, object, path, &bytes).await?;
        state.observed = observed;
        return Ok(Some(outbox));
    }
    let held = unconfirmed(&ready.disk.root, &missing, &scan, present.len())?;
    let is_held = |object: &ObjectId| held.iter().any(|(_, id, _)| id == object);
    let next = match blocking {
        Some(blocking) => Some(blocking).filter(|(_, object, _)| !is_held(object)),
        None => missing.iter().find(|(_, object, _)| !is_held(object)),
    };
    if next.is_none() && !held.is_empty() {
        return Err(Error::DeletionsPaused);
    }
    if let Some((path, object, _)) = next {
        match observe(&ready.disk.root, path) {
            Ok(None) => (),
            // Only another spelling of this path is present.
            Err(Error::Conflict) if scan.paths.iter().any(|live| history::collides(live, path)) => {
            }
            Ok(Some(_)) => return Err(Error::Conflict),
            Err(error) => return Err(error),
        }
        return Ok(Some(checkpoint.stage(
            &ready.key,
            *object,
            Mutation::Delete { path },
        )?));
    }
    if observed != state.observed {
        state.observed = observed;
        ready.disk.save(state)?;
    }
    Ok(None)
}

#[cfg(test)]
#[path = "sync_encrypted_replica_tests.rs"]
mod tests;
