//! Opt-in v2 replica. App integration requirements are in `SYNC-REPLICA.md`.
//!
//! Download enrollment API: `DownloadBase::new(document_id: String,
//! revision: u64, path: String, bytes: Option<&[u8]>) -> Result<DownloadBase>`
//! captures a base from verified immutable revision bytes (`None` for a tombstone).
//! On a blocking worker, call `enroll_download(staging: &Path,
//! binding: &ReplicaBinding, cursor: u64, anchor: Option<Change>,
//! bases: Vec<DownloadBase>) -> Result<()>` before publishing a private staged
//! directory. Supply the fixed snapshot cursor, its exact last `Change` (only
//! `None` for an empty history), and every document head, including tombstones.
//! Create staging with mode 0700 on Unix (`tempfile::Builder::permissions`);
//! the default tempfile directory mode is not private. Do not publish on
//! error; leave ordinary downloads unenrolled.

use base64::{engine::general_purpose::STANDARD, Engine as _};
use reqwest::{Method, RequestBuilder, Response, StatusCode};
use rustix::fs::{
    fstat, mkdirat, open, openat, renameat, renameat_with, statat, unlinkat, AtFlags, Dir,
    FileType, Mode, OFlags, RenameFlags, Stat,
};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::File,
    future::Future,
    io::{Read, Write},
    os::unix::fs::MetadataExt,
    path::Path,
};
use uuid::Uuid;

use crate::sync_transfer::{self, INLINE_FILE, MAX_FILE};
use writeback_sync_core::{
    apply::{ApplyJournal, ApplyStatus, JOURNAL_DIR},
    validate_path,
};

const MAX_JSON: usize = 400 * 1024;
// One bounded, atomically persisted upload body plus the existing metadata budget.
const MAX_STATE: usize = 8 * 1024 * 1024 + MAX_FILE.div_ceil(3) * 4;
const MAX_ENTRIES: usize = 10_000;
const PAGE: usize = 16;
const MAX_PATH: usize = 1024;
const MAX_DEPTH: usize = 24;
const STATE: &str = "v2-replica.json";
const TEMP: &str = "v2-replica.tmp";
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
const PRIVATE_FILE: Mode = Mode::RUSR.union(Mode::WUSR);
const PRIVATE_DIR: Mode = PRIVATE_FILE.union(Mode::XUSR);

type Result<T> = std::result::Result<T, String>;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct ReplicaBinding {
    pub(crate) service: String,
    pub(crate) issuer: String,
    pub(crate) subject: String,
    pub(crate) vault_id: String,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReplicaReport {
    pub(crate) cursor: u64,
    /// A page, new mutation, or unconfirmed receipt requires another tick. This
    /// is not a guarantee that a concurrent remote writer has stopped.
    pub(crate) more: bool,
    pub(crate) excluded_hidden_entries: usize,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub(crate) struct Change {
    pub(crate) document_id: String,
    pub(crate) revision: u64,
    pub(crate) kind: Kind,
    pub(crate) source_revision: Option<u64>,
    pub(crate) path: Option<String>,
    pub(crate) timestamp: i64,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Kind {
    Put,
    Delete,
    Restore,
}

#[derive(Deserialize)]
struct Page {
    items: Vec<Change>,
    next_after: u64,
    has_more: bool,
    snapshot_revision: u64,
}

#[derive(Deserialize)]
struct Version {
    #[serde(flatten)]
    change: Change,
    content_base64: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
struct Base {
    path: String,
    revision: u64,
    digest: Option<String>,
}

/// An immutable snapshot head, derived from the verified remote bytes, never
/// from the destination after publication. `None` represents a tombstone.
pub(crate) struct DownloadBase {
    document_id: String,
    base: Base,
}

impl DownloadBase {
    pub(crate) fn new(
        document_id: String,
        revision: u64,
        path: String,
        bytes: Option<&[u8]>,
    ) -> Result<Self> {
        supported(&path)?;
        if !token(&document_id) || revision == 0 || bytes.is_some_and(|b| b.len() > MAX_FILE) {
            return Err("The remote snapshot contains an invalid document base.".into());
        }
        Ok(Self {
            document_id,
            base: Base {
                path,
                revision,
                digest: bytes.map(digest),
            },
        })
    }
}

/// The exact sent request, including bytes, survives a restart. A receipt is
/// NOT a pull checkpoint: only ordered consumption of the journal advances it.
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Intent {
    key: String,
    document_id: String,
    expected_head: Option<u64>,
    // Existing v1 intents without a kind are puts, never deletes.
    #[serde(default)]
    kind: IntentKind,
    content_base64: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    completion_attempted: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    rename_from: Option<String>,
    path: String,
    receipt: Option<Change>,
}

#[derive(Clone, Copy, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum IntentKind {
    #[default]
    Put,
    Attachment,
    Delete,
}

impl IntentKind {
    fn label(self) -> &'static str {
        match self {
            Self::Put | Self::Attachment => "upload",
            Self::Delete => "delete",
        }
    }

    fn change(self) -> Kind {
        match self {
            Self::Put | Self::Attachment => Kind::Put,
            Self::Delete => Kind::Delete,
        }
    }
}

impl Intent {
    fn bytes(&self) -> Result<Option<Vec<u8>>> {
        match (self.kind, self.content_base64.as_deref()) {
            (IntentKind::Put, Some(payload)) => decode(payload).map(Some),
            (IntentKind::Attachment, Some(payload)) => decode_bounded(payload, MAX_FILE)
                .and_then(|bytes| {
                    if bytes.len() > INLINE_FILE {
                        Ok(bytes)
                    } else {
                        Err("Replica state has invalid bytes for its pending attachment.".into())
                    }
                })
                .map(Some),
            (IntentKind::Delete, None) => Ok(None),
            _ => Err("Replica state has invalid bytes for its pending mutation.".into()),
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct State {
    version: u32,
    binding: ReplicaBinding,
    generation: String,
    cursor: u64,
    through: Option<u64>,
    anchor: Option<Checkpoint>,
    bases: BTreeMap<String, Base>,
    pending: Option<Intent>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pending_rename: Option<PullRename>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    observed_files: BTreeMap<String, ObservedFile>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
struct Checkpoint {
    generation: String,
    change: Change,
    base: Base,
}

/// An incoming move is authorized by the exact next immutable revision.
/// Retaining the source identity distinguishes a completed syscall from a
/// merely byte-identical file that appeared at the destination.
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct PullRename {
    next: Checkpoint,
    through: u64,
    source: FileIdentity,
    source_parent: FileIdentity,
    destination_parent: FileIdentity,
}

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq, PartialOrd, Ord)]
struct FileIdentity {
    device: u64,
    inode: u64,
}

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct ObservedFile {
    file: FileIdentity,
    parent: FileIdentity,
    created: std::time::SystemTime,
}

impl ObservedFile {
    fn same_file(self, other: Self) -> bool {
        self.file == other.file && self.created == other.created
    }
}

struct Replica {
    root: File,
    directory: File,
    journal: ApplyJournal,
    state: State,
}

fn context(label: &'static str) -> impl FnOnce(std::io::Error) -> String {
    move |error| format!("{label}: {error}")
}

fn sys<T>(result: rustix::io::Result<T>) -> Result<T> {
    result.map_err(|error| format!("Replica filesystem operation failed: {error}"))
}

fn token(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn supported(path: &str) -> Result<()> {
    // Limit this milestone to ASCII names so our fold exactly covers its own
    // managed namespace. Alias lookups on disk still reject a Unicode spelling.
    if !path.is_ascii()
        || path.len() > MAX_PATH
        || path.split('/').count() > MAX_DEPTH
        || validate_path(path).is_err()
    {
        return Err(format!("Sync paused: unsupported path {path:?}."));
    }
    Ok(())
}

fn binding_ok(binding: &ReplicaBinding) -> Result<()> {
    if !token(&binding.vault_id)
        || [&binding.service, &binding.issuer, &binding.subject]
            .iter()
            .any(|id| id.is_empty() || id.len() > 1024 || id.chars().any(char::is_control))
    {
        return Err("Invalid replica binding.".into());
    }
    Ok(())
}

fn stat(dir: &File, name: &str) -> Result<Option<Stat>> {
    match statat(dir, name, AtFlags::SYMLINK_NOFOLLOW) {
        Err(rustix::io::Errno::NOENT) => Ok(None),
        other => sys(other).map(Some),
    }
}

fn exact_stat(dir: &File, name: &str) -> Result<Option<Stat>> {
    let mut exact = false;
    for entry in sys(Dir::read_from(dir))? {
        let entry = sys(entry)?;
        let spelling = entry.file_name().to_bytes();
        if spelling == name.as_bytes() {
            exact = true;
        } else if std::str::from_utf8(spelling)
            .is_ok_and(|s| s.to_lowercase() == name.to_ascii_lowercase())
        {
            return Err(format!("Sync paused: case collision at {name:?}."));
        }
    }
    let found = stat(dir, name)?;
    if found.is_some() && !exact {
        return Err(format!("Sync paused: filesystem alias at {name:?}."));
    }
    Ok(found)
}

fn same_inode(a: &Stat, b: &Stat) -> bool {
    a.st_dev == b.st_dev && a.st_ino == b.st_ino
}

fn open_regular(dir: &File, name: &str, expected: &Stat) -> Result<File> {
    let regular =
        |s: &Stat| FileType::from_raw_mode(s.st_mode) == FileType::RegularFile && s.st_nlink == 1;
    if !regular(expected) {
        return Err(format!(
            "Sync paused: unsupported filesystem entry {name:?}."
        ));
    }
    let file = File::from(sys(openat(dir, name, READ, Mode::empty()))?);
    let actual = sys(fstat(&file))?;
    if !regular(&actual) || !same_inode(&actual, expected) {
        return Err(format!("Sync paused: file changed during open: {name:?}."));
    }
    Ok(file)
}

fn fsync(file: &File) -> Result<()> {
    file.sync_all()
        .map_err(context("Could not durably sync replica data"))
}

fn bounded_read(file: &File, max: usize, label: &str) -> Result<Vec<u8>> {
    let mut data = Vec::new();
    file.take((max + 1) as u64)
        .read_to_end(&mut data)
        .map_err(context("Could not read replica data"))?;
    if data.len() > max {
        return Err(format!(
            "Sync paused: {label} exceeds the local size limit."
        ));
    }
    Ok(data)
}

fn lock(root: &Path) -> Result<(File, File, ApplyJournal)> {
    if root.canonicalize().ok().as_deref() != Some(root) || root.parent().is_none() {
        return Err("Choose an existing canonical replica folder, not a filesystem root.".into());
    }
    let pinned = File::from(sys(open(root, DIR, Mode::empty()))?);
    let journal =
        ApplyJournal::open(root).map_err(context("Could not lock the replica journal"))?;
    let recheck = File::from(sys(open(root, DIR, Mode::empty()))?);
    if !same_inode(&sys(fstat(&pinned))?, &sys(fstat(&recheck))?) {
        return Err("Replica folder changed during open.".into());
    }
    let directory = File::from(sys(openat(&pinned, JOURNAL_DIR, DIR, Mode::empty()))?);
    crate::sync_encrypted_enrollment_disk::refuse_encrypted_enrollment(&pinned)?;
    Ok((pinned, directory, journal))
}

fn load(directory: &File) -> Result<Option<State>> {
    let Some(s) = stat(directory, STATE)? else {
        return Ok(None);
    };
    let file = open_regular(directory, STATE, &s)?;
    let state: State = serde_json::from_slice(&bounded_read(&file, MAX_STATE, "replica state")?)
        .map_err(|_| "Replica state is unreadable; do not reset it.".to_owned())?;
    if state.version != 1
        || state.anchor.as_ref().map_or(0, |a| a.change.revision) != state.cursor
        || state.through.is_some_and(|t| t <= state.cursor)
    {
        return Err("Replica state uses an unsupported format or inconsistent cursor.".into());
    }
    if let Some(anchor) = &state.anchor {
        if anchor.generation != state.generation
            || state.bases.get(&anchor.change.document_id) != Some(&anchor.base)
        {
            return Err("Replica state has an inconsistent journal anchor.".into());
        }
    }
    for (id, base) in &state.bases {
        supported(&base.path)?;
        if !token(id) || base.revision == 0 || base.revision > state.cursor {
            return Err("Replica state has an invalid document base.".into());
        }
    }
    if let Some(p) = &state.pending {
        supported(&p.path)?;
        let base = state.bases.get(&p.document_id);
        if !token(&p.key)
            || !token(&p.document_id)
            || p.expected_head != base.map(|b| b.revision)
            || base.is_some_and(|b| b.digest.is_none())
            || (p.rename_from.is_none() && base.is_some_and(|b| b.path != p.path))
            || (p.kind == IntentKind::Delete && base.is_none())
            || (p.kind != IntentKind::Attachment && p.completion_attempted)
            || (p.kind == IntentKind::Attachment && p.receipt.is_some() && !p.completion_attempted)
        {
            return Err("Replica state has an invalid pending mutation.".into());
        }
        let bytes = p.bytes()?;
        if let Some(from) = &p.rename_from {
            if p.kind == IntentKind::Delete
                || !base
                    .is_some_and(|b| &b.path == from && b.digest == bytes.as_deref().map(digest))
                || state
                    .bases
                    .values()
                    .any(|b| path_collision(&b.path, &p.path))
            {
                return Err("Replica state has an invalid outgoing rename.".into());
            }
        }
        if let Some(receipt) = &p.receipt {
            check_receipt(p, receipt, state.cursor)?;
        }
    }
    if state.observed_files.len() > MAX_ENTRIES
        || state.observed_files.keys().any(|id| {
            !state
                .bases
                .get(id)
                .is_some_and(|base| base.digest.is_some())
        })
    {
        return Err("Replica state has inconsistent local file observations.".into());
    }
    if let Some(rename) = &state.pending_rename {
        rename_base(&state, &rename.next, rename.through)?;
        if state
            .pending
            .as_ref()
            .is_some_and(|p| p.document_id == rename.next.change.document_id || p.receipt.is_none())
        {
            return Err("Replica contains conflicting local mutation and rename intents.".into());
        }
    }
    // If a prior rename succeeded but its directory sync returned an error,
    // make the visible checkpoint durable before it can authorize network/disk I/O.
    fsync(directory)?;
    Ok(Some(state))
}

fn save(directory: &File, state: &State) -> Result<()> {
    let bytes = serde_json::to_vec(state).map_err(|_| "Could not encode replica state.")?;
    if bytes.len() > MAX_STATE {
        return Err("Replica state exceeds its size limit; sync paused.".into());
    }
    match unlinkat(directory, TEMP, AtFlags::empty()) {
        Ok(()) | Err(rustix::io::Errno::NOENT) => (),
        result => sys(result)?,
    }
    let file = File::from(sys(openat(directory, TEMP, NEW, PRIVATE_FILE))?);
    (&file)
        .write_all(&bytes)
        .map_err(context("Could not write replica state"))?;
    fsync(&file)?;
    sys(renameat(directory, TEMP, directory, STATE))?;
    fsync(directory)
}

fn check_change(change: &Change) -> Result<&str> {
    let path = change
        .path
        .as_deref()
        .ok_or("Sync paused: a remote revision has no path.")?;
    supported(path)?;
    let valid_source = match change.kind {
        Kind::Put | Kind::Delete => change.source_revision.is_none(),
        Kind::Restore => change
            .source_revision
            .is_some_and(|r| r > 0 && r < change.revision),
    };
    if !token(&change.document_id) || change.revision == 0 || !valid_source {
        return Err("The sync service sent an invalid change.".into());
    }
    Ok(path)
}

fn decode(payload: &str) -> Result<Vec<u8>> {
    decode_bounded(payload, INLINE_FILE)
}

fn decode_bounded(payload: &str, max: usize) -> Result<Vec<u8>> {
    (payload.len() <= max.div_ceil(3) * 4)
        .then(|| STANDARD.decode(payload).ok())
        .flatten()
        .filter(|bytes| bytes.len() <= max)
        .ok_or_else(|| {
            "The sync service or local upload intent contained invalid file data.".into()
        })
}

fn version_bytes(version: Version, change: &Change) -> Result<Option<Vec<u8>>> {
    if &version.change != change {
        return Err("Remote revision did not match the journal; sync paused.".into());
    }
    match (change.kind, version.content_base64) {
        (Kind::Delete, None) => Ok(None),
        (Kind::Put | Kind::Restore, Some(payload)) => decode(&payload).map(Some),
        _ => Err("Remote revision bytes did not match its change kind; sync paused.".into()),
    }
}

fn validate_page(page: &Page, after: u64, through: Option<u64>) -> Result<()> {
    let last = after
        .checked_add(page.items.len() as u64)
        .ok_or("Invalid remote cursor.")?;
    if page.items.len() > PAGE
        || through.is_some_and(|bound| bound != page.snapshot_revision)
        || page.next_after != last
        || last > page.snapshot_revision
        || page.has_more != (last < page.snapshot_revision)
        || (page.has_more && page.items.is_empty())
        || page
            .items
            .iter()
            .enumerate()
            .any(|(i, item)| item.revision != after + i as u64 + 1)
    {
        return Err("Remote journal is inconsistent with the saved cursor; sync paused.".into());
    }
    Ok(())
}

fn check_receipt(intent: &Intent, receipt: &Change, cursor: u64) -> Result<()> {
    if receipt.revision <= cursor
        || receipt.kind != intent.kind.change()
        || receipt.document_id != intent.document_id
        || check_change(receipt)? != intent.path
    {
        return Err("Mutation receipt did not match its durable request; sync paused.".into());
    }
    Ok(())
}

/// Conflicts include file/parent conflicts and case aliases in any shared path component.
fn path_collision(left: &str, right: &str) -> bool {
    for (l, r) in left.split('/').zip(right.split('/')) {
        if !l.eq_ignore_ascii_case(r) {
            return false;
        }
        if l != r {
            return true;
        }
    }
    true
}

fn open_directory(dir: &File, name: &str, expected: &Stat) -> Result<File> {
    let child = File::from(sys(openat(dir, name, DIR, Mode::empty()))?);
    if !same_inode(expected, &sys(fstat(&child))?) || sys(fstat(dir))?.st_dev != expected.st_dev {
        return Err(format!(
            "Sync paused: directory changed or crosses filesystems: {name:?}."
        ));
    }
    Ok(child)
}

fn parent(root: &File, path: &str, create: bool) -> Result<Option<File>> {
    let mut dir = root
        .try_clone()
        .map_err(context("Could not read replica folder"))?;
    let Some((parents, _)) = path.rsplit_once('/') else {
        return Ok(Some(dir));
    };
    for part in parents.split('/') {
        let stat = match exact_stat(&dir, part)? {
            Some(s) => s,
            None if !create => return Ok(None),
            None => {
                // No fallback on a raced mkdir; re-evaluate the exact path next tick.
                sys(mkdirat(&dir, part, PRIVATE_DIR))?;
                exact_stat(&dir, part)?.ok_or("A newly created replica directory disappeared.")?
            }
        };
        // Sync an existing parent entry too: a previous mkdir could have
        // succeeded just before an interrupted/failed parent fsync.
        if create {
            fsync(&dir)?;
        }
        dir = open_directory(&dir, part, &stat)?;
    }
    Ok(Some(dir))
}

fn confirm_absent(root: &File, path: &str) -> Result<()> {
    let mut dir = root
        .try_clone()
        .map_err(context("Could not read replica folder"))?;
    let mut parts = path.split('/').peekable();
    while let Some(part) = parts.next() {
        let found = exact_stat(&dir, part)?;
        // Flush the missing entry (including a removed ancestor) before a local
        // deletion can authorize a durable remote tombstone.
        fsync(&dir)?;
        let Some(found) = found else {
            return Ok(());
        };
        if parts.peek().is_none() {
            return Err(format!(
                "Sync paused: {path:?} exists but was not scanned as a file; delete not safe to send."
            ));
        }
        dir = open_directory(&dir, part, &found)?;
    }
    Err("Invalid replica path.".into())
}

fn leaf(path: &str) -> &str {
    path.rsplit_once('/').map_or(path, |(_, leaf)| leaf)
}

fn local(root: &File, path: &str) -> Result<Option<Vec<u8>>> {
    Ok(local_entry(root, path)?.map(|(bytes, _)| bytes))
}

fn local_entry(root: &File, path: &str) -> Result<Option<(Vec<u8>, Option<ObservedFile>)>> {
    let Some(dir) = parent(root, path, false)? else {
        return Ok(None);
    };
    let Some((file, bytes)) = read_entry(&dir, leaf(path), path)? else {
        return Ok(None);
    };
    fsync(&file)?;
    fsync(&dir)?;
    let metadata = file
        .metadata()
        .map_err(context("Could not inspect local file"))?;
    let observed = match metadata.created() {
        Ok(created) => Some(ObservedFile {
            file: FileIdentity {
                device: metadata.dev(),
                inode: metadata.ino(),
            },
            parent: identity(&dir)?,
            created,
        }),
        // Inode recycling is not distinguishable without a creation time.
        Err(_) => None,
    };
    Ok(Some((bytes, observed)))
}

fn read_entry(dir: &File, leaf: &str, path: &str) -> Result<Option<(File, Vec<u8>)>> {
    let Some(found) = exact_stat(dir, leaf)? else {
        return Ok(None);
    };
    let file = open_regular(dir, leaf, &found)?;
    let bytes = bounded_read(&file, MAX_FILE, path)?;
    Ok(Some((file, bytes)))
}

fn identity(file: &File) -> Result<FileIdentity> {
    let metadata = file
        .metadata()
        .map_err(context("Could not inspect rename file"))?;
    Ok(FileIdentity {
        device: metadata.dev(),
        inode: metadata.ino(),
    })
}

fn rename_base<'a>(state: &'a State, next: &Checkpoint, through: u64) -> Result<&'a Base> {
    let path = check_change(&next.change)?;
    let old = state.bases.get(&next.change.document_id);
    let safe = next.change.kind == Kind::Put
        && state.cursor.checked_add(1) == Some(next.change.revision)
        && through >= next.change.revision
        && state.through.is_none_or(|bound| bound == through)
        && next.generation == state.generation
        && next.base.revision == next.change.revision
        && next.base.path == path
        && old.is_some_and(|b| {
            b.digest.is_some() && b.digest == next.base.digest && !path_collision(&b.path, path)
        })
        && !state
            .bases
            .iter()
            .any(|(id, b)| id != &next.change.document_id && path_collision(&b.path, path));
    old.filter(|_| safe).ok_or_else(|| {
        format!("Sync paused: remote rename to {path:?} is not a byte-identical move between non-aliasing file paths.")
    })
}

#[derive(Default)]
struct Scan {
    paths: BTreeSet<String>,
    hidden: usize,
    hidden_may_hold_move: bool,
    visited: usize,
}

impl Scan {
    fn walk(&mut self, dir: &File, prefix: &str) -> Result<()> {
        let mut folded = BTreeSet::new();
        for entry in sys(Dir::read_from(dir))? {
            let entry = sys(entry)?;
            let bytes = entry.file_name().to_bytes();
            if [b".".as_slice(), b"..".as_slice()].contains(&bytes)
                || (prefix.is_empty() && bytes == JOURNAL_DIR.as_bytes())
            {
                continue;
            }
            self.visited += 1;
            if self.visited > MAX_ENTRIES {
                return Err("Replica folder exceeds the entry limit; sync paused.".into());
            }
            if bytes.starts_with(b".") {
                self.hidden += 1;
                // The exact vault trash locations in vault.rs are recovery
                // folders: moving into them is a delete, not a synced rename.
                let trash = match (prefix, bytes) {
                    ("", b".trash") => stat(dir, ".trash")?,
                    ("", b".writeback-trash") => stat(dir, ".writeback-trash")?,
                    _ => None,
                };
                let vault_trash = trash
                    .is_some_and(|s| FileType::from_raw_mode(s.st_mode) == FileType::Directory);
                self.hidden_may_hold_move |= !vault_trash;
                continue;
            }
            let name = std::str::from_utf8(bytes)
                .map_err(|_| "Sync paused: a path is not valid UTF-8.")?;
            let path = if prefix.is_empty() {
                name.to_owned()
            } else {
                format!("{prefix}/{name}")
            };
            supported(&path)?;
            if !folded.insert(name.to_ascii_lowercase()) {
                return Err(format!("Sync paused: case collision at {path:?}."));
            }
            let s = stat(dir, name)?.ok_or("A replica entry changed during scan; retry sync.")?;
            match FileType::from_raw_mode(s.st_mode) {
                FileType::Directory => self.walk(&open_directory(dir, name, &s)?, &path)?,
                FileType::RegularFile
                    if s.st_nlink == 1 && s.st_size >= 0 && s.st_size as u64 <= MAX_FILE as u64 =>
                {
                    self.paths.insert(path);
                }
                _ => {
                    return Err(format!(
                        "Sync paused: unsupported or oversized entry {path:?}."
                    ))
                }
            }
        }
        Ok(())
    }
}

impl Replica {
    fn open(root: &Path, binding: &ReplicaBinding) -> Result<Self> {
        let (root, directory, journal) = lock(root)?;
        let state = load(&directory)?.ok_or("This folder is not enrolled for replication.")?;
        if &state.binding != binding {
            return Err(
                "This folder is bound to another sync service, account, or remote vault.".into(),
            );
        }
        Ok(Self {
            root,
            directory,
            journal,
            state,
        })
    }

    fn checkpoint(&mut self, next: Checkpoint, through: u64) -> Result<()> {
        if self.state.cursor == next.change.revision {
            return if self.state.anchor.as_ref() == Some(&next) {
                Ok(())
            } else {
                Err("Apply journal and replica state disagree; sync paused.".into())
            };
        }
        if self.state.cursor.checked_add(1) != Some(next.change.revision)
            || next.generation != self.state.generation
            || through < next.change.revision
        {
            return Err("Apply journal does not match the replica cursor; sync paused.".into());
        }
        self.state.observed_files.remove(&next.change.document_id);
        self.state
            .bases
            .insert(next.change.document_id.clone(), next.base.clone());
        self.state.cursor = next.change.revision;
        self.state.through = (through > self.state.cursor).then_some(through);
        if self.state.pending.as_ref().and_then(|p| p.receipt.as_ref()) == Some(&next.change) {
            self.state.pending = None;
        }
        self.state.anchor = Some(next);
        save(&self.directory, &self.state)
    }

    fn recover(&mut self) -> Result<()> {
        if self.state.pending_rename.is_some() && stat(&self.directory, "intent")?.is_some() {
            return Err("Replica contains conflicting local apply intents; sync paused.".into());
        }
        let Some(report) = self
            .journal
            .recover()
            .map_err(context("Replica apply recovery failed; journal retained"))?
        else {
            return Ok(());
        };
        let (next, through): (Checkpoint, u64) = serde_json::from_slice(&report.checkpoint)
            .map_err(|_| "Unexpected apply journal checkpoint; journal retained.")?;
        if next.generation != self.state.generation
            || next.base.path != report.path
            || next.change.path.as_deref() != Some(report.path.as_str())
            || next.base.revision != next.change.revision
        {
            return Err("Apply journal does not belong to this replica; journal retained.".into());
        }
        if report.status != ApplyStatus::Applied {
            return Err(format!("Sync paused: local edit raced with apply at {:?}; apply journal and any displaced data are retained.", report.path));
        }
        self.checkpoint(next, through)?;
        self.journal
            .acknowledge()
            .map_err(context("Could not acknowledge the replica apply journal"))
    }

    fn prepare_rename(&mut self, next: Checkpoint, through: u64, remote: &[u8]) -> Result<()> {
        let from = &rename_base(&self.state, &next, through)?.path;
        let to = &next.base.path;
        let conflict = || {
            format!("Sync paused: local source at {from:?} is missing or changed; remote rename to {to:?} was not applied.")
        };
        let from_dir = parent(&self.root, from, false)?.ok_or_else(conflict)?;
        let (source, bytes) = read_entry(&from_dir, leaf(from), from)?.ok_or_else(conflict)?;
        if bytes != remote {
            return Err(conflict());
        }
        let to_dir = parent(&self.root, to, true)?.ok_or("Replica rename parent is missing.")?;
        if exact_stat(&to_dir, leaf(to))?.is_some() {
            return Err(format!(
                "Sync paused: remote rename destination {to:?} already exists."
            ));
        }
        fsync(&source)?;
        fsync(&from_dir)?;
        fsync(&to_dir)?;
        self.state.pending_rename = Some(PullRename {
            source: identity(&source)?,
            source_parent: identity(&from_dir)?,
            destination_parent: identity(&to_dir)?,
            next,
            through,
        });
        save(&self.directory, &self.state)
    }

    fn resume_rename(
        &mut self,
        next: Checkpoint,
        through: u64,
        after_move: impl FnOnce() -> Result<()>,
    ) -> Result<()> {
        let rename = self
            .state
            .pending_rename
            .as_ref()
            .ok_or("Missing durable rename intent.")?;
        if rename.next != next || rename.through != through {
            return Err("Remote journal changed during a pending rename; sync paused.".into());
        }
        let from = &rename_base(&self.state, &next, through)?.path;
        let to = &next.base.path;
        let conflict = || {
            format!("Sync paused: a local edit or collision at {from:?} or {to:?} prevents remote rename recovery; the rename intent and all existing entries were retained.")
        };
        let from_dir = parent(&self.root, from, false)?.ok_or_else(conflict)?;
        let to_dir = parent(&self.root, to, false)?.ok_or_else(conflict)?;
        if identity(&from_dir)? != rename.source_parent
            || identity(&to_dir)? != rename.destination_parent
        {
            return Err(conflict());
        }
        let from_leaf = leaf(from);
        let to_leaf = leaf(to);
        if let Some((source, bytes)) = read_entry(&from_dir, from_leaf, from)? {
            if identity(&source)? != rename.source
                || Some(digest(&bytes)) != next.base.digest
                || exact_stat(&to_dir, to_leaf)?.is_some()
            {
                return Err(conflict());
            }
            // No fallback on unsupported filesystems. In the last syscall
            // race the source entry may change, but neither item is replaced
            // or deleted. Recheck the moved inode and bytes before checkpointing.
            sys(renameat_with(
                &from_dir,
                from_leaf,
                &to_dir,
                to_leaf,
                RenameFlags::NOREPLACE,
            ))?;
            after_move()?;
        }
        let (moved, bytes) = read_entry(&to_dir, to_leaf, to)?.ok_or_else(conflict)?;
        if exact_stat(&from_dir, from_leaf)?.is_some()
            || identity(&moved)? != rename.source
            || Some(digest(&bytes)) != next.base.digest
        {
            return Err(conflict());
        }
        fsync(&moved)?;
        fsync(&to_dir)?;
        fsync(&from_dir)?;
        self.state.pending_rename = None;
        self.checkpoint(next, through)
    }

    fn consume(&mut self, change: Change, remote: Option<Vec<u8>>, through: u64) -> Result<()> {
        let path = check_change(&change)?;
        let old = self.state.bases.get(&change.document_id);
        if self
            .state
            .bases
            .iter()
            .any(|(id, b)| id != &change.document_id && path_collision(&b.path, path))
        {
            return Err(format!("Sync paused: conflicting remote path {path:?}."));
        }
        let base = Base {
            path: path.into(),
            revision: change.revision,
            digest: remote.as_deref().map(digest),
        };
        if self.state.pending_rename.is_some() {
            return self.resume_rename(
                Checkpoint {
                    generation: self.state.generation.clone(),
                    change,
                    base,
                },
                through,
                || Ok(()),
            );
        }
        let own_receipt = self
            .state
            .pending
            .as_ref()
            .and_then(|p| p.receipt.as_ref().map(|r| (p, r)));
        if let Some((intent, receipt)) = own_receipt {
            if receipt.revision == change.revision {
                if receipt != &change || remote != intent.bytes()? {
                    return Err(
                        "Remote journal does not contain the accepted mutation; sync paused."
                            .into(),
                    );
                }
                // Do not touch the live path: the editor may have saved a newer
                // revision or recreated a locally removed file during the request.
                return self.checkpoint(
                    Checkpoint {
                        generation: self.state.generation.clone(),
                        change,
                        base,
                    },
                    through,
                );
            }
            if intent.document_id == change.document_id {
                return Err("The remote journal contradicts the accepted mutation's expected head; sync paused.".into());
            }
        }
        if old.is_some_and(|old| old.path != path) {
            let remote = remote
                .as_deref()
                .ok_or("Sync paused: remote rename has no live bytes.")?;
            let next = Checkpoint {
                generation: self.state.generation.clone(),
                change,
                base,
            };
            self.prepare_rename(next.clone(), through, remote)?;
            return self.resume_rename(next, through, || Ok(()));
        }
        let live = local(&self.root, path)?;
        let old_digest = old.and_then(|b| b.digest.as_deref());
        let local_digest = live.as_deref().map(digest);
        if live == remote || base.digest.as_deref() == old_digest {
            return self.checkpoint(
                Checkpoint {
                    generation: self.state.generation.clone(),
                    change,
                    base,
                },
                through,
            );
        }
        if local_digest.as_deref() != old_digest {
            return Err(format!("Sync paused: local and remote both changed at {path:?}; neither revision was overwritten."));
        }
        // Missing parents are only created when applying present content. When
        // both sides observe absence, the equality branch above checks it off.
        parent(&self.root, path, remote.is_some())?.ok_or("Replica apply parent is missing.")?;
        let path = path.to_owned();
        let next = Checkpoint {
            generation: self.state.generation.clone(),
            change,
            base,
        };
        let opaque = serde_json::to_vec(&(next, through))
            .map_err(|_| "Could not encode replica checkpoint.")?;
        self.journal
            .prepare(&path, live.as_deref(), remote.as_deref(), &opaque)
            .map_err(context("Could not prepare durable replica apply"))?;
        self.recover()
    }

    fn outgoing(
        &self,
        scan: &Scan,
        retry_delete: Option<&Intent>,
        observed: &mut BTreeMap<String, ObservedFile>,
    ) -> Result<Option<Intent>> {
        let missing_files: Vec<_> = self
            .state
            .bases
            .iter()
            .filter(|(_, b)| b.digest.is_some() && !scan.paths.contains(&b.path))
            .collect();
        let missing = missing_files
            .iter()
            .copied()
            .find(|(id, _)| retry_delete.is_none_or(|intent| &intent.document_id == *id));
        let only_one_missing = missing_files.len() == 1;
        if let Some(intent) = retry_delete.filter(|_| missing.is_none()) {
            return Err(format!("Sync paused: {:?} reappeared; the pending delete was retained and may already have reached the service.", intent.path));
        }
        // Unknown destinations, edited moves and moves onto other tracked
        // paths never authorize uploading either half.
        let ambiguous = |base: &Base| {
            format!("Sync paused: missing tracked file {:?} may have been moved; reconcile the local rename or delete before syncing. Any pending request was retained.", base.path)
        };
        if let Some((_, base)) = missing.filter(|_| scan.hidden_may_hold_move) {
            return Err(format!("Sync paused: missing tracked file {:?} may have been moved into an excluded hidden path. Any pending request was retained.", base.path));
        }
        let paths: BTreeMap<_, _> = self
            .state
            .bases
            .iter()
            .map(|(id, base)| (base.path.as_str(), (id, base)))
            .collect();
        // Index every missing file, even when revalidating just one pending
        // delete. Any ambiguity must stop the tick before the first deletion.
        let missing_hashes: BTreeMap<_, _> = missing_files
            .iter()
            .filter_map(|(_, base)| base.digest.as_deref().map(|hash| (hash, *base)))
            .collect();
        let missing_identities: BTreeMap<_, _> = missing_files
            .iter()
            .filter_map(|(id, base)| {
                self.state
                    .observed_files
                    .get(*id)
                    .map(|file| ((file.file, file.created), *base))
            })
            .collect();
        let mut candidate = None;
        for path in &scan.paths {
            let tracked = paths.get(path.as_str()).copied();
            if tracked.is_none()
                && self
                    .state
                    .bases
                    .values()
                    .any(|b| path_collision(&b.path, path))
            {
                return Err(missing.map_or_else(
                    || format!("Sync paused: local path {path:?} conflicts with a remote path."),
                    |(_, base)| ambiguous(base),
                ));
            }
            let (bytes, entry) = local_entry(&self.root, path)?
                .ok_or("A replica file disappeared during scan; retry sync.")?;
            let hash = digest(&bytes);
            if let Some((id, _)) =
                tracked.filter(|(_, b)| b.digest.as_deref() == Some(hash.as_str()))
            {
                if let Some(entry) = entry {
                    if let Some(base) = missing_identities.get(&(entry.file, entry.created)) {
                        return Err(ambiguous(base));
                    }
                    observed.insert(id.clone(), entry);
                }
                // Equal-content tracked paths may conceal an overwrite even
                // without earlier identity observations (e.g. new enrollment).
                if let Some(base) = missing_hashes.get(hash.as_str()) {
                    return Err(ambiguous(base));
                }
                continue;
            }
            let rename_from = if let Some((id, base)) = missing {
                if tracked.is_some()
                    || retry_delete.is_some()
                    || !only_one_missing
                    || candidate.is_some()
                    || base.digest.as_deref() != Some(hash.as_str())
                    || self
                        .state
                        .bases
                        .values()
                        .filter(|other| other.digest == base.digest)
                        .count()
                        != 1
                {
                    return Err(ambiguous(base));
                }
                let same_file = self
                    .state
                    .observed_files
                    .get(id)
                    .zip(entry)
                    .filter(|(old, new)| old.same_file(*new));
                let Some((old, _)) = same_file else {
                    return Err(ambiguous(base));
                };
                // A missing or replaced source parent could be a directory move.
                let from_dir =
                    parent(&self.root, &base.path, false)?.ok_or_else(|| ambiguous(base))?;
                if identity(&from_dir)? != old.parent {
                    return Err(ambiguous(base));
                }
                Some((id, base))
            } else {
                None
            };
            if tracked.is_some_and(|(_, b)| b.digest.is_none()) {
                return Err(format!("Sync paused: {path:?} was recreated locally after a remote delete; use an explicit remote restore first."));
            }
            if candidate.is_none() {
                candidate = Some(Intent {
                    key: Uuid::new_v4().simple().to_string(),
                    // Cooperating replicas creating the same path concurrently
                    // must race on the same CAS document, not create twins.
                    document_id: rename_from.or(tracked).map_or_else(
                        || digest(path.to_ascii_lowercase().as_bytes()),
                        |(id, _)| id.clone(),
                    ),
                    expected_head: rename_from.or(tracked).map(|(_, b)| b.revision),
                    kind: if bytes.len() > INLINE_FILE {
                        IntentKind::Attachment
                    } else {
                        IntentKind::Put
                    },
                    content_base64: Some(STANDARD.encode(bytes)),
                    completion_attempted: false,
                    rename_from: rename_from.map(|(_, b)| b.path.clone()),
                    path: path.clone(),
                    receipt: None,
                });
            }
        }
        if let Some((id, base)) = missing {
            confirm_absent(&self.root, &base.path)?;
            if retry_delete.is_none() && candidate.is_none() {
                candidate = Some(Intent {
                    key: Uuid::new_v4().simple().to_string(),
                    document_id: id.clone(),
                    expected_head: Some(base.revision),
                    kind: IntentKind::Delete,
                    content_base64: None,
                    completion_attempted: false,
                    rename_from: None,
                    path: base.path.clone(),
                    receipt: None,
                });
            }
        }
        // Keep evidence for missing files until their mutations checkpoint;
        // a staged delete must still detect a late move on the retry scan.
        for (id, _) in missing_files {
            if let Some(entry) = self.state.observed_files.get(id) {
                observed.insert(id.clone(), *entry);
            }
        }
        Ok(candidate)
    }

    fn stage_outgoing(
        &mut self,
        intent: Option<Intent>,
        observed: BTreeMap<String, ObservedFile>,
    ) -> Result<bool> {
        let more = intent.is_some();
        if more || self.state.observed_files != observed {
            // No server write until the exact request and key are durable.
            self.state.pending = intent;
            self.state.observed_files = observed;
            save(&self.directory, &self.state)?;
        }
        Ok(more)
    }
}

#[derive(Serialize)]
struct PutRequest<'a> {
    expected_head: Option<u64>,
    content_base64: &'a str,
    path: &'a str,
}

#[derive(Serialize)]
struct DeleteRequest {
    expected_head: u64,
}

async fn read_json<T: DeserializeOwned>(mut response: Response) -> Result<T> {
    if response
        .content_length()
        .is_some_and(|n| n > MAX_JSON as u64)
    {
        return Err("Sync response exceeds its size limit.".into());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Could not read the sync response.")?
    {
        if chunk.len() > MAX_JSON - body.len() {
            return Err("Sync response exceeds its size limit.".into());
        }
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body).map_err(|_| "Sync service returned invalid JSON.".into())
}

async fn send(request: RequestBuilder) -> Result<Response> {
    // No reqwest errors (which may display a URL), bodies or credentials in logs/UI.
    request
        .timeout(std::time::Duration::from_secs(30))
        .send()
        .await
        .map_err(|_| "Could not reach the sync service; retry sync.")
        .map_err(str::to_owned)
}

async fn get<T: DeserializeOwned>(request: RequestBuilder) -> Result<T> {
    let response = send(request).await?;
    if response.status() != StatusCode::OK {
        return Err(format!(
            "Sync service refused the request (HTTP {}).",
            response.status().as_u16()
        ));
    }
    read_json(response).await
}

fn prefix(binding: &ReplicaBinding) -> String {
    format!("/v2/vaults/{}", binding.vault_id)
}

fn version_path(prefix: &str, change: &Change) -> String {
    format!(
        "{prefix}/documents/{}/revisions/{}",
        change.document_id, change.revision
    )
}

async fn read_version<F, Fut>(
    prefix: &str,
    change: &Change,
    request: &mut F,
) -> Result<Option<Vec<u8>>>
where
    F: FnMut(Method, String) -> Fut,
    Fut: Future<Output = Result<RequestBuilder>>,
{
    check_change(change)?;
    let path = version_path(prefix, change);
    let response = send(request(Method::GET, path.clone()).await?).await?;
    match response.status() {
        StatusCode::OK => version_bytes(read_json(response).await?, change),
        StatusCode::PAYLOAD_TOO_LARGE if change.kind != Kind::Delete => {
            // Chunk responses carry no metadata. The ordered journal binds
            // document ID, kind, path and revision; anchor recovery must also
            // recheck that metadata, not just compare the chunk digest.
            let page: Page = get(request(Method::GET, format!("{prefix}/changes"))
                .await?
                .query(&[
                    ("after", change.revision - 1),
                    ("through", change.revision),
                    ("limit", 1),
                ]))
            .await?;
            validate_page(&page, change.revision - 1, Some(change.revision))?;
            if page.items.as_slice() != std::slice::from_ref(change) {
                return Err(
                    "Remote attachment metadata did not match the journal; sync paused.".into(),
                );
            }
            sync_transfer::download(&path, request).await.map(Some)
        }
        status => Err(format!(
            "Sync service refused the request (HTTP {}).",
            status.as_u16()
        )),
    }
}

async fn send_attachment<F, Fut>(
    mut replica: Replica,
    prefix: &str,
    intent: &Intent,
    request: &mut F,
) -> Result<(Replica, Change)>
where
    F: FnMut(Method, String) -> Fut,
    Fut: Future<Output = Result<RequestBuilder>>,
{
    let upload = format!("{prefix}/uploads/{}", intent.key);
    if intent.completion_attempted {
        // A lost response can mean a committed revision; always replay the
        // same completion before attempting to open a reservation again.
        if let Some(receipt) = sync_transfer::complete(&upload, request).await? {
            return Ok((replica, receipt));
        }
        // A definitive absence can mean expiry. Save the transition before
        // staging: a later retry must not complete a partially staged body.
        replica = disk(move || {
            replica
                .state
                .pending
                .as_mut()
                .ok_or("Missing durable attachment intent.")?
                .completion_attempted = false;
            save(&replica.directory, &replica.state)?;
            Ok(replica)
        })
        .await?;
    }
    let bytes = intent.bytes()?.ok_or("Missing durable attachment bytes.")?;
    sync_transfer::stage(
        &upload,
        sync_transfer::Begin {
            document_id: &intent.document_id,
            expected_head: intent.expected_head,
            path: &intent.path,
            content_length: bytes.len(),
        },
        &bytes,
        request,
    )
    .await?;
    replica = disk(move || {
        replica
            .state
            .pending
            .as_mut()
            .ok_or("Missing durable attachment intent.")?
            .completion_attempted = true;
        save(&replica.directory, &replica.state)?;
        Ok(replica)
    })
    .await?;
    let receipt = sync_transfer::complete(&upload, request)
        .await?
        .ok_or("Attachment reservation expired; the durable upload was retained for retry.")?;
    Ok((replica, receipt))
}

async fn require_path_reservations<F, Fut>(request: &mut F) -> Result<()>
where
    F: FnMut(Method, String) -> Fut,
    Fut: Future<Output = Result<RequestBuilder>>,
{
    #[derive(Deserialize)]
    struct Capabilities {
        path_reservations: u32,
    }
    let response = send(request(Method::GET, "/v2/capabilities".into()).await?).await?;
    if response.status() == StatusCode::OK {
        if let Ok(Capabilities {
            path_reservations: 1,
        }) = read_json(response).await
        {
            return Ok(());
        }
    }
    Err("Sync paused: outgoing renames require server path reservations version 1. Any pending rename was retained.".into())
}

async fn disk<T: Send + 'static>(task: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tokio::task::spawn_blocking(task)
        .await
        .map_err(|_| "Replica filesystem worker was interrupted.")?
}

/// Read an existing binding without creating a journal in ordinary vaults.
pub(crate) fn existing_binding(root: &Path) -> Result<Option<ReplicaBinding>> {
    let root = File::from(sys(open(root, DIR, Mode::empty()))?);
    crate::sync_encrypted_enrollment_disk::refuse_encrypted_enrollment(&root)?;
    let directory = match openat(&root, JOURNAL_DIR, DIR, Mode::empty()) {
        Err(rustix::io::Errno::NOENT) => return Ok(None),
        other => File::from(sys(other)?),
    };
    load(&directory).map(|state| state.map(|state| state.binding))
}

pub(crate) fn preflight_upload(root: &Path) -> Result<()> {
    if existing_binding(root)?.is_some() {
        return Err("This folder is already enrolled in Writeback Sync.".into());
    }
    let root = File::from(sys(open(root, DIR, Mode::empty()))?);
    Scan::default().walk(&root, "")
}

/// Explicit enrollment for a freshly created remote, after confirmation. The
/// authenticated request factory must guarantee the bound identity on each call.
pub(crate) async fn enroll_upload<F, Fut>(
    root: &Path,
    binding: &ReplicaBinding,
    mut request: F,
) -> Result<()>
where
    F: FnMut(Method, String) -> Fut,
    Fut: Future<Output = Result<RequestBuilder>>,
{
    binding_ok(binding)?;
    // Verify empty before writing *any* enrollment state. This is not a server
    // reservation; the caller must have exclusively created the remote vault.
    let page: Page = get(request(Method::GET, format!("{}/changes", prefix(binding)))
        .await?
        .query(&[("after", 0), ("limit", PAGE)]))
    .await?;
    validate_page(&page, 0, None)?;
    if page.snapshot_revision != 0 {
        return Err("Upload setup requires a new, empty remote vault.".into());
    }
    let (root, binding) = (root.to_owned(), binding.clone());
    disk(move || {
        let (root, directory, _journal) = lock(&root)?;
        if load(&directory)?.is_some() {
            return Err("This folder already has an enrollment; it was not changed.".into());
        }
        if stat(&directory, "intent")?.is_some() {
            return Err(
                "The local apply journal is already pending; enrollment was not changed.".into(),
            );
        }
        Scan::default().walk(&root, "")?;
        save(
            &directory,
            &State {
                version: 1,
                binding,
                generation: Uuid::new_v4().simple().to_string(),
                cursor: 0,
                through: None,
                anchor: None,
                bases: BTreeMap::new(),
                pending: None,
                pending_rename: None,
                observed_files: BTreeMap::new(),
            },
        )
    })
    .await
}

/// Write the replica checkpoint inside the caller-owned private staging folder.
/// Do not use this on an existing workspace. The caller must exclusively own
/// the stage, validate the fixed snapshot feed and immutable revision responses,
/// and publish this same folder with a no-replacement rename only on success.
/// On failure, discard the stage; do not retry enrollment in it.
pub(crate) fn enroll_download(
    staging: &Path,
    binding: &ReplicaBinding,
    cursor: u64,
    anchor: Option<Change>,
    bases: Vec<DownloadBase>,
) -> Result<()> {
    binding_ok(binding)?;
    if bases.len() > MAX_ENTRIES || (cursor == 0) != bases.is_empty() {
        return Err("The remote snapshot has an inconsistent number of document bases.".into());
    }
    let mut revisions = BTreeSet::new();
    // Reserve spellings for every file and ancestor, including tombstones.
    let mut names = BTreeMap::new();
    let mut expected = BTreeSet::new();
    let mut tracked = BTreeMap::new();
    for DownloadBase { document_id, base } in bases {
        if base.revision > cursor || !revisions.insert(base.revision) {
            return Err("The remote snapshot has inconsistent document revisions.".into());
        }
        let components = base.path.split('/').scan(0, |end, part| {
            *end += part.len();
            let prefix = &base.path[..*end];
            *end += 1;
            Some(prefix)
        });
        for prefix in components {
            use std::collections::btree_map::Entry;
            let is_file = prefix == base.path;
            match names.entry(prefix.to_ascii_lowercase()) {
                Entry::Vacant(slot) => {
                    slot.insert((prefix.to_owned(), is_file));
                }
                Entry::Occupied(slot) if !is_file && !slot.get().1 && slot.get().0 == prefix => (),
                Entry::Occupied(_) => {
                    return Err(format!(
                        "Sync paused: conflicting remote path {:?}.",
                        base.path
                    ));
                }
            }
        }
        if base.digest.is_some() {
            expected.insert(base.path.clone());
        }
        if tracked.insert(document_id, base).is_some() {
            return Err("The remote snapshot contains duplicate document bases.".into());
        }
    }
    drop(names);
    let generation = Uuid::new_v4().simple().to_string();
    let anchor = match (cursor, anchor) {
        (0, None) => None,
        (_, Some(change)) if change.revision == cursor => {
            let path = check_change(&change)?;
            let base = tracked
                .get(&change.document_id)
                .filter(|base| {
                    base.revision == cursor
                        && base.path == path
                        && base.digest.is_none() == (change.kind == Kind::Delete)
                })
                .ok_or("The remote snapshot anchor does not match its document base.")?
                .clone();
            Some(Checkpoint {
                generation: generation.clone(),
                change,
                base,
            })
        }
        _ => return Err("The remote snapshot anchor does not match its cursor.".into()),
    };
    if staging.canonicalize().ok().as_deref() != Some(staging) || staging.parent().is_none() {
        return Err("Download enrollment requires a canonical private staging folder.".into());
    }
    let pinned = File::from(sys(open(staging, DIR, Mode::empty()))?);
    let metadata = sys(fstat(&pinned))?;
    if metadata.st_mode & 0o077 != 0
        || metadata.st_uid != rustix::process::geteuid().as_raw()
        || exact_stat(&pinned, JOURNAL_DIR)?.is_some()
    {
        return Err("Download enrollment requires a fresh private staging folder.".into());
    }
    let mut scan = Scan::default();
    scan.walk(&pinned, "")?;
    if scan.paths != expected || scan.hidden != 0 {
        return Err("Staged vault files do not match the remote snapshot.".into());
    }
    for base in tracked.values() {
        let actual = local(&pinned, &base.path)?;
        if actual.as_deref().map(digest) != base.digest {
            return Err(format!(
                "Staged vault file {:?} does not match the remote snapshot.",
                base.path
            ));
        }
    }
    let (root, directory, _journal) = lock(staging)?;
    if !same_inode(&metadata, &sys(fstat(&root))?) {
        return Err("Download staging folder changed during enrollment.".into());
    }
    save(
        &directory,
        &State {
            version: 1,
            binding: binding.clone(),
            generation,
            cursor,
            through: None,
            anchor,
            bases: tracked,
            pending: None,
            pending_rename: None,
            observed_files: BTreeMap::new(),
        },
    )?;
    fsync(&root)
}

/// One bounded tick. The authenticated request factory must pin and enforce the
/// same principal and origin on every call, with redirects disabled. The caller
/// must coordinate with editor buffers and serialize sign-out, detach and writers.
pub(crate) async fn replicate<F, Fut>(
    root: &Path,
    binding: &ReplicaBinding,
    mut request: F,
) -> Result<ReplicaReport>
where
    F: FnMut(Method, String) -> Fut,
    Fut: Future<Output = Result<RequestBuilder>>,
{
    binding_ok(binding)?;
    let prefix = prefix(binding);
    let (root, binding) = (root.to_owned(), binding.clone());
    let mut replica = disk(move || Replica::open(&root, &binding)).await?;
    // Verify connectivity and the last immutable observed revision before any
    // write. A coherent rollback to an identical prefix is not detectable.
    if let Some(anchor) = &replica.state.anchor {
        if read_version(&prefix, &anchor.change, &mut request)
            .await?
            .as_deref()
            .map(digest)
            != anchor.base.digest
        {
            return Err("The remote journal anchor changed; sync paused.".into());
        }
    }
    replica = disk(move || {
        replica.recover()?;
        Ok(replica)
    })
    .await?;

    if let Some(intent) = replica
        .state
        .pending
        .as_ref()
        .filter(|intent| intent.receipt.is_none())
        .cloned()
    {
        // Validate that an in-progress snapshot still exists before replaying
        // a mutation. Confirmed rollback must stop even when the last revision
        // we consumed is still present in the service's retained prefix.
        if let Some(through) = replica.state.through {
            let page: Page = get(request(Method::GET, format!("{prefix}/changes"))
                .await?
                .query(&[
                    ("after", replica.state.cursor),
                    ("through", through),
                    ("limit", 1),
                ]))
            .await?;
            validate_page(&page, replica.state.cursor, Some(through))?;
        }
        if intent.rename_from.is_some() {
            // Never send or replay a path-changing mutation to an older server.
            require_path_reservations(&mut request).await?;
        }
        let receipt = if intent.kind == IntentKind::Attachment {
            let (updated, receipt) =
                send_attachment(replica, &prefix, &intent, &mut request).await?;
            replica = updated;
            receipt
        } else {
            let document = format!("{prefix}/documents/{}", intent.document_id);
            let request = match intent.kind {
                IntentKind::Put => request(Method::PUT, document).await?.json(&PutRequest {
                    expected_head: intent.expected_head,
                    path: &intent.path,
                    content_base64: intent
                        .content_base64
                        .as_deref()
                        .ok_or("Missing durable upload bytes.")?,
                }),
                IntentKind::Attachment => unreachable!("handled by staged upload"),
                IntentKind::Delete => {
                    let request = request(Method::POST, format!("{document}/delete")).await?;
                    let retry = intent.clone();
                    // A delete staged on an earlier tick may now look like part of
                    // a move. Pause rather than risk sending it for the first time.
                    // It may already have reached the service: retain its key.
                    replica = disk(move || {
                        let mut scan = Scan::default();
                        scan.walk(&replica.root, "")?;
                        replica.outgoing(&scan, Some(&retry), &mut BTreeMap::new())?;
                        Ok(replica)
                    })
                    .await?;
                    request.json(&DeleteRequest {
                        expected_head: intent
                            .expected_head
                            .ok_or("Missing durable delete head.")?,
                    })
                }
            };
            let response = send(request.header("Idempotency-Key", &intent.key)).await?;
            let label = if intent.rename_from.is_some() {
                "rename"
            } else {
                intent.kind.label()
            };
            if response.status() == StatusCode::CONFLICT {
                #[derive(Deserialize)]
                struct Problem {
                    error: String,
                }
                let claimed = intent.rename_from.is_some()
                    && read_json::<Problem>(response)
                        .await
                        .is_ok_and(|problem| problem.error == "path_conflict");
                let reason = if claimed {
                    ": destination is reserved remotely"
                } else {
                    ""
                };
                return Err(format!("Sync paused: {label} conflict for {:?}{reason}; the original request and idempotency key were retained.", intent.path));
            }
            if response.status() != StatusCode::CREATED {
                return Err(format!(
                    "Sync {label} was not confirmed (HTTP {}); the original request was retained.",
                    response.status().as_u16()
                ));
            }
            read_json(response).await?
        };
        check_receipt(&intent, &receipt, replica.state.cursor)?;
        replica = disk(move || {
            replica
                .state
                .pending
                .as_mut()
                .ok_or("Missing durable mutation intent.")?
                .receipt = Some(receipt);
            save(&replica.directory, &replica.state)?;
            Ok(replica)
        })
        .await?;
    }

    let after = replica.state.cursor;
    // A rename staged on the first revision of a page may not have checkpointed
    // its boundary yet. Re-verify the same ordered change and immutable bytes
    // at its original boundary before recovering the filesystem operation.
    let through = replica
        .state
        .pending_rename
        .as_ref()
        .map(|rename| rename.through)
        .or(replica.state.through);
    let mut changes = request(Method::GET, format!("{prefix}/changes"))
        .await?
        .query(&[("after", after), ("limit", PAGE as u64)]);
    if let Some(bound) = through {
        changes = changes.query(&[("through", bound)]);
    }
    let page: Page = get(changes).await?;
    validate_page(&page, after, through)?;
    let boundary = page.snapshot_revision;
    for change in page.items {
        let bytes = read_version(&prefix, &change, &mut request).await?;
        replica = disk(move || {
            replica.consume(change, bytes, boundary)?;
            Ok(replica)
        })
        .await?;
    }
    let cursor = replica.state.cursor;
    if page.has_more || replica.state.pending.is_some() || through.is_some() {
        if !page.has_more
            && replica
                .state
                .pending
                .as_ref()
                .and_then(|p| p.receipt.as_ref())
                .is_some_and(|r| r.revision > cursor)
            && through.is_none()
        {
            return Err(
                "The accepted mutation is missing from the remote journal; sync paused.".into(),
            );
        }
        return Ok(ReplicaReport {
            cursor,
            more: true,
            excluded_hidden_entries: 0,
        });
    }
    let (mut replica, intent, observed, hidden) = disk(move || {
        let mut scan = Scan::default();
        scan.walk(&replica.root, "")?;
        let mut observed = BTreeMap::new();
        let intent = replica.outgoing(&scan, None, &mut observed)?;
        Ok((replica, intent, observed, scan.hidden))
    })
    .await?;
    if intent
        .as_ref()
        .is_some_and(|intent| intent.rename_from.is_some())
    {
        require_path_reservations(&mut request).await?;
    }
    disk(move || {
        let more = replica.stage_outgoing(intent, observed)?;
        Ok(ReplicaReport {
            cursor,
            more,
            excluded_hidden_entries: hidden,
        })
    })
    .await
}

#[cfg(test)]
#[path = "sync_replica_tests.rs"]
mod tests;
