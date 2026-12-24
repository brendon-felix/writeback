//! Bounded encrypted replica ticks. The native caller must also hold the
//! workspace writer guard; ApplyJournal serializes sync across processes, not
//! Writeback editors. No provisioning, conflict resolution or plaintext API.
#![allow(dead_code)] // Integration is separately gated.

use std::{
    collections::{BTreeMap, BTreeSet},
    fs::File,
    io::{Read, Write},
    path::Path,
};

use rustix::{
    fs::{self, AtFlags, Dir, FileType, Mode, OFlags, Stat},
    io::Errno,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use writeback_sync_core::apply::{ApplyJournal, ApplyStatus, PendingApply, JOURNAL_DIR};
use writeback_sync_crypto::{
    CommitId, Mutation, ObjectId, ReceivedRevision, SealedRevision, Vault, VaultCheck, VaultId,
    MAX_ENVELOPE_BYTES,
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
const VERSION: u8 = 1;
const PAGE: u32 = 8;
const MAX_STATE: usize = 8 * 1024 * 1024;
const MAX_ENTRIES: usize = 4096;
const MAX_SCAN_BYTES: usize = 64 * 1024 * 1024;
const MAX_FILE: usize = MAX_ENVELOPE_BYTES - 2048;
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
    ) -> Result<RevisionEntry>;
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
    ) -> Result<RevisionEntry> {
        Ok(EncryptedTransport::append(self, sealed, parent, cursor).await?)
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
    let mut state = ready.load()?.ok_or(Error::NotInitialized)?;
    let pending = fs_err(ready.disk.apply.pending())?;
    let through = match mode {
        ModeOfTick::Replicate => None,
        ModeOfTick::Pull(through) => through,
    };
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
    // Retry an exact durable request before advancing the checkpoint it binds.
    if state.outbox.is_some() {
        publish(&ready, remote, &mut state).await?;
        return Ok(Tick {
            cursor: state.checkpoint.cursor(),
            through: state.checkpoint.cursor(),
            uploaded: true,
        });
    }
    let after = state.checkpoint.cursor();
    let page = remote.page(after, through).await?;
    // The transport checks this too; do not rely on an unchecked high-water
    // response to enable outgoing writes or bootstrap publication.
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
    for entry in page.changes {
        let packet = remote.read(entry).await?;
        receive(&mut ready, &mut state, entry, &packet)?;
    }
    let mut result = Tick {
        cursor: state.checkpoint.cursor(),
        through: page.through,
        uploaded: false,
    };
    if page.has_more || matches!(mode, ModeOfTick::Pull(_)) {
        return Ok(result);
    }
    if let Some(outbox) = outgoing(&ready, &state.checkpoint)? {
        state.outbox = Some(outbox);
        ready.disk.save(&state)?;
        publish(&ready, remote, &mut state).await?;
        result.cursor = state.checkpoint.cursor();
        result.through = result.cursor;
        result.uploaded = true;
    }
    Ok(result)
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
    if state.checkpoint.is_move(&candidate) {
        return Err(Error::RenameBlocked);
    }
    let receipt = remote.append(&sealed, parent, cursor).await?;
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
    let next = next_state(state, &verified)?;
    ready.disk.save(&next)?;
    *state = next;
    Ok(())
}

fn next_state(state: &State, verified: &Verified) -> Result<State> {
    Ok(State {
        version: VERSION,
        account: state.account.clone(),
        vault: state.vault.clone(),
        pin: state.pin,
        checkpoint: state.checkpoint.next(verified)?,
        outbox: None,
    })
}

fn mutation_parts(mutation: Mutation<'_>) -> (&str, Option<&[u8]>) {
    match mutation {
        Mutation::Put { path, bytes } => (path, Some(bytes)),
        Mutation::Delete { path } => (path, None),
    }
}

fn receive(
    ready: &mut Unlocked,
    state: &mut State,
    entry: RevisionEntry,
    packet: &ReceivedRevision,
) -> Result<()> {
    let verified = state.checkpoint.verify(&ready.key, entry, packet)?;
    if state.checkpoint.is_move(&verified) {
        return Err(Error::RenameBlocked);
    }
    let (path, remote) = mutation_parts(verified.mutation());
    if remote.is_some_and(|bytes| bytes.len() > MAX_FILE) {
        return Err(Error::Limit);
    }
    let local = observe(&ready.disk.root, path)?;
    let plan = state
        .checkpoint
        .plan(&verified, local.as_deref().map(hash), None)?;
    let next = next_state(state, &verified)?;
    let marker = ApplyMarker {
        encrypted_replica_v1: true,
        before_state: state_hash(state)?,
        after_state: state_hash(&next)?,
        revision: entry.revision,
        object: entry.object_id.to_string(),
        commit: entry.commit_id.to_string(),
        envelope: hash(packet.as_wire()),
    };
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
    finish_apply(&mut ready.disk, state, next, path, &marker)
}

fn finish_apply(
    disk: &mut Disk,
    state: &mut State,
    next: State,
    path: &str,
    marker: &[u8],
) -> Result<()> {
    let report = fs_err(disk.apply.recover())?.ok_or(Error::InvalidState)?;
    if report.path != path || report.checkpoint != marker {
        return Err(Error::InvalidState);
    }
    if report.status != ApplyStatus::Applied {
        return Err(Error::Conflict); // Leave intent and any displaced edit intact.
    }
    disk.save(&next)?;
    fs_err(disk.apply.acknowledge())?;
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
    let verified = state.checkpoint.verify(&ready.key, entry, &packet)?;
    if state.checkpoint.is_move(&verified) {
        return Err(Error::RenameBlocked);
    }
    let (path, bytes) = mutation_parts(verified.mutation());
    if path != pending.path || bytes.map(hash) != pending.after {
        return Err(Error::InvalidState);
    }
    // The original compare operand must be either the old base, or the after
    // bytes in the AlreadyMatches no-op case. Never authorize a local conflict.
    state.checkpoint.plan(&verified, pending.before, None)?;
    let next = next_state(state, &verified)?;
    if state_hash(&next)? != marker.after_state {
        return Err(Error::InvalidState);
    }
    finish_apply(&mut ready.disk, state, next, path, &pending.checkpoint)
}

fn supported(path: &str) -> Result<()> {
    if path.len() > 1024
        || path.split('/').count() > 24
        || !path.is_ascii()
        || writeback_sync_core::validate_path(path).is_err()
    {
        return Err(Error::Conflict);
    }
    Ok(())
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
            .is_ok_and(|other| other.to_lowercase() == name.to_ascii_lowercase())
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

fn observe(root: &File, path: &str) -> Result<Option<Vec<u8>>> {
    let Some(dir) = parent(root, path, false)? else {
        return Ok(None);
    };
    let leaf = path.rsplit('/').next().ok_or(Error::Conflict)?;
    let Some(before) = exact_stat(&dir, leaf)? else {
        fs_err(dir.sync_all())?;
        return Ok(None);
    };
    let file = open_regular(&dir, leaf, &before)?;
    let bytes = bounded_read(&file, MAX_FILE)?;
    fs_err(file.sync_all())?;
    fs_err(dir.sync_all())?;
    let after = exact_stat(&dir, leaf)?.ok_or(Error::Conflict)?;
    if !regular(&after)
        || !same_inode(&before, &after)
        || before.st_size != after.st_size
        || (before.st_mtime, before.st_mtime_nsec) != (after.st_mtime, after.st_mtime_nsec)
        || (before.st_ctime, before.st_ctime_nsec) != (after.st_ctime, after.st_ctime_nsec)
        || usize::try_from(after.st_size).ok() != Some(bytes.len())
    {
        return Err(Error::Conflict);
    }
    Ok(Some(bytes))
}

#[derive(Default)]
struct Scan {
    paths: BTreeSet<String>,
    unknown_hidden: bool,
    visited: usize,
    bytes: usize,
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
                let trash = prefix.is_empty()
                    && matches!(bytes, b".trash" | b".writeback-trash")
                    && std::str::from_utf8(bytes).ok().is_some_and(|name| {
                        matches!(stat(dir, name), Ok(Some(s)) if FileType::from_raw_mode(s.st_mode) == FileType::Directory)
                    });
                // This exact root marker is required by the pilot and cannot
                // be a rename destination containing a tracked file tree.
                let pilot_marker = prefix.is_empty()
                    && bytes == b".writeback-sync-encrypted-pilot"
                    && matches!(stat(dir, ".writeback-sync-encrypted-pilot"), Ok(Some(s)) if regular(&s) && s.st_size == 0);
                self.unknown_hidden |= !(trash || pilot_marker);
                continue;
            }
            let name = std::str::from_utf8(bytes).map_err(|_| Error::Conflict)?;
            let path = if prefix.is_empty() {
                name.to_owned()
            } else {
                format!("{prefix}/{name}")
            };
            supported(&path)?;
            if !folded.insert(name.to_ascii_lowercase()) {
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
                    self.paths.insert(path);
                }
                _ => return Err(Error::Conflict),
            }
        }
        Ok(())
    }
}

fn outgoing(ready: &Unlocked, checkpoint: &Checkpoint) -> Result<Option<Outbox>> {
    let present = checkpoint
        .live_paths()
        .map(|item| item.map(|(path, object, digest)| (path, (object, digest))))
        .collect::<std::result::Result<BTreeMap<_, _>, _>>()?;
    let mut scan = Scan::default();
    scan.walk(&ready.disk.root, "")?;
    let missing = present
        .iter()
        .find(|(path, _)| !scan.paths.contains(**path));
    if missing.is_some() && scan.unknown_hidden {
        return Err(Error::RenameBlocked);
    }
    let mut total = 0;
    let mut put = None;
    for path in &scan.paths {
        let bytes = observe(&ready.disk.root, path)?.ok_or(Error::Conflict)?;
        total += bytes.len();
        if total > MAX_SCAN_BYTES {
            return Err(Error::Limit);
        }
        let base = present.get(path.as_str());
        if base.is_some_and(|(_, digest)| *digest == hash(&bytes)) {
            continue;
        }
        // Simultaneous disappearance plus a new/changed path could be an
        // edited or overwrite rename. Do not upload either half.
        if missing.is_some() {
            return Err(Error::RenameBlocked);
        }
        if put.is_none() {
            put = Some((path, bytes, base.map(|(object, _)| *object)));
        }
    }
    if let Some((path, bytes, object)) = put {
        let object = match object {
            Some(object) => object,
            None => ObjectId::generate().map_err(|_| Error::InvalidState)?,
        };
        return Ok(Some(checkpoint.stage(
            &ready.key,
            object,
            Mutation::Put {
                path,
                bytes: &bytes,
            },
        )?));
    }
    if let Some((path, (object, _))) = missing {
        if observe(&ready.disk.root, path)?.is_some() {
            return Err(Error::Conflict);
        }
        return Ok(Some(checkpoint.stage(
            &ready.key,
            *object,
            Mutation::Delete { path },
        )?));
    }
    Ok(None)
}

#[cfg(test)]
#[path = "sync_encrypted_replica_tests.rs"]
mod tests;
