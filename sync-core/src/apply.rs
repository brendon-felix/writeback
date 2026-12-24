//! Durable application of one reconciled file revision. See `DURABLE-APPLY.md`.

use crate::validate_path;
use rustix::fs::{
    flock, fstat, mkdirat, open, openat, renameat_with, statat, unlinkat, AtFlags, Dir, FileType,
    FlockOperation, Mode, OFlags, RenameFlags, Stat,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{self, ErrorKind, Read, Write},
    path::Path,
};

/// Private vault-root directory; exclude it from scans, watches and uploads.
pub const JOURNAL_DIR: &str = ".writeback-sync-apply-v1";
const INTENT: &str = "intent";
const INTENT_TMP: &str = "intent.tmp";
const DONE: &str = "done";
/// Entry inside [`JOURNAL_DIR`] that holds a displaced revision when reported.
pub const DISPLACED_ENTRY: &str = "stage";
const STAGE: &str = DISPLACED_ENTRY;
const MAX_INTENT: usize = 256 * 1024;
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

/// Hooks run with the replica's journal lock held. An injected error simulates
/// abrupt interruption: the pending operation is not rolled back or cleared.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApplyPoint {
    JournalDurable,
    BeforeMutation,
    /// Inject an external edit in the unavoidable compare-to-rename gap.
    AfterFinalCheck,
    AfterMutation,
    DiskDurable,
    Acknowledged,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApplyStatus {
    /// Target has the intended bytes/absence and no differing file was captured.
    Applied,
    /// The caller must reconcile again or explicitly resolve the conflict.
    InterveningEdit {
        /// The namespace operation already happened; do not replay it.
        disk_mutated: bool,
        /// The journal's `stage` now retains the displaced entry. It differs
        /// from the expected revision. Preserve it before acknowledging.
        displaced_edit: bool,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApplyReport {
    pub path: String,
    /// Opaque caller metadata, e.g. vault generation and remote base revision.
    pub checkpoint: Vec<u8>,
    pub status: ApplyStatus,
}

/// Read-only view for validating pending intent provenance before replay.
pub struct PendingApply {
    pub path: String,
    pub checkpoint: Vec<u8>,
    pub before: Option<[u8; 32]>,
    pub after: Option<[u8; 32]>,
}

/// One pending operation per vault. Keep this locked through recovery, caller
/// checkpoint persistence and acknowledgement. Other editors do not take this lock.
pub struct ApplyJournal {
    root: File,
    journal: File,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
struct Identity {
    device: u64,
    inode: u64,
}

#[derive(Debug, Deserialize, Eq, PartialEq, Serialize)]
struct Revision {
    length: u64,
    digest: [u8; 32],
}

impl Revision {
    fn of(bytes: &[u8]) -> Self {
        Self {
            length: bytes.len() as u64,
            digest: Sha256::digest(bytes).into(),
        }
    }
}

#[derive(Debug, Deserialize, Serialize)]
struct Intent {
    path: String,
    checkpoint: Vec<u8>,
    before: Option<Revision>,
    after: Option<Revision>,
    parent: Identity,
    staged: Option<Identity>,
}

impl ApplyJournal {
    /// `root` is the caller's trusted vault path, not a path from the wire.
    /// The final root entry may not be a symlink. Concurrent opens fail busy.
    pub fn open(root: &Path) -> io::Result<Self> {
        let root = File::from(open(root, DIR, Mode::empty())?);
        match mkdirat(&root, JOURNAL_DIR, PRIVATE_DIR) {
            Ok(()) | Err(rustix::io::Errno::EXIST) => (),
            Err(e) => return Err(e.into()),
        }
        let journal = File::from(openat(&root, JOURNAL_DIR, DIR, Mode::empty())?);
        let metadata = fstat(&journal)?;
        if metadata.st_uid != rustix::process::geteuid().as_raw() || metadata.st_mode & 0o077 != 0 {
            return Err(io::Error::new(
                ErrorKind::PermissionDenied,
                "apply journal must be private and user-owned",
            ));
        }
        flock(&journal, FlockOperation::NonBlockingLockExclusive)?;
        root.sync_all()?;
        let this = Self { root, journal };
        this.clear_orphans()?;
        Ok(this)
    }

    /// Persist the compare-and-apply intent without modifying the target.
    /// `before` is the exact local snapshot passed to reconciliation; `after`
    /// is the selected result. `None` means absent, not an empty file. The
    /// parent must already exist and be on the journal's filesystem.
    pub fn prepare(
        &mut self,
        path: &str,
        before: Option<&[u8]>,
        after: Option<&[u8]>,
        checkpoint: &[u8],
    ) -> io::Result<()> {
        self.prepare_with(path, before, after, checkpoint, |_| Ok(()))
    }

    pub fn prepare_with(
        &mut self,
        path: &str,
        before: Option<&[u8]>,
        after: Option<&[u8]>,
        checkpoint: &[u8],
        mut hook: impl FnMut(ApplyPoint) -> io::Result<()>,
    ) -> io::Result<()> {
        self.clear_orphans()?;
        if stat(&self.journal, INTENT)?.is_some() {
            return Err(io::Error::new(
                ErrorKind::AlreadyExists,
                "apply intent already pending",
            ));
        }
        if path.len() > MAX_INTENT || checkpoint.len() > MAX_INTENT {
            return Err(invalid("apply intent is too large"));
        }
        let (parent, leaf) = self.parent(path)?;
        let parent_id = identity(&fstat(&parent)?);
        if parent_id.device != identity(&fstat(&self.journal)?).device {
            return Err(invalid("apply target is not on the journal filesystem"));
        }
        // Preflight obstructions even when preparing a no-op or a delete.
        exact_stat(&parent, leaf)?;
        regular(&parent, leaf)?;
        let mut intent = Intent {
            path: path.into(),
            checkpoint: checkpoint.into(),
            before: before.map(Revision::of),
            after: after.map(Revision::of),
            parent: parent_id,
            staged: None,
        };
        if let Some(bytes) = after.filter(|_| intent.before != intent.after) {
            let mut file = new_file(&self.journal, STAGE)?;
            file.write_all(bytes)?;
            file.sync_all()?;
            intent.staged = Some(identity(&fstat(&file)?));
        }
        let bytes = serde_json::to_vec(&intent)?;
        if bytes.len() > MAX_INTENT {
            return Err(invalid("apply intent is too large"));
        }
        // Make stage data AND its directory entry durable before publishing intent.
        self.journal.sync_all()?;
        let mut file = new_file(&self.journal, INTENT_TMP)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        renameat_with(
            &self.journal,
            INTENT_TMP,
            &self.journal,
            INTENT,
            RenameFlags::NOREPLACE,
        )?;
        self.journal.sync_all()?;
        hook(ApplyPoint::JournalDurable)
    }

    /// Check that separately opened descriptors refer to this lease's root
    /// and journal; compare descriptors rather than re-resolving pathnames.
    pub fn holds(&self, root: &File, journal: &File) -> io::Result<bool> {
        Ok(identity(&fstat(&self.root)?) == identity(&fstat(root)?)
            && identity(&fstat(&self.journal)?) == identity(&fstat(journal)?))
    }

    /// Inspect a pending operation without applying it. A caller sharing the
    /// lease across sync modes must validate ownership before calling recover.
    pub fn pending(&self) -> io::Result<Option<PendingApply>> {
        Ok(self.intent()?.map(|intent| PendingApply {
            path: intent.path,
            checkpoint: intent.checkpoint,
            before: intent.before.map(|revision| revision.digest),
            after: intent.after.map(|revision| revision.digest),
        }))
    }

    pub fn recover(&mut self) -> io::Result<Option<ApplyReport>> {
        self.recover_with(|_| Ok(()))
    }

    /// Apply or inspect the pending operation. Never clears the journal.
    pub fn recover_with(
        &mut self,
        mut hook: impl FnMut(ApplyPoint) -> io::Result<()>,
    ) -> io::Result<Option<ApplyReport>> {
        self.clear_orphans()?;
        let Some(intent) = self.intent()? else {
            return Ok(None);
        };
        // A previous attempt may have returned an error on the intent fsync.
        self.journal.sync_all()?;
        let (parent, leaf) = self.parent(&intent.path)?;
        if identity(&fstat(&parent)?) != intent.parent {
            return Err(invalid(
                "apply target parent changed; leave the journal pending",
            ));
        }
        let stage = stat(&self.journal, STAGE)?;
        let mut mutated = match (&intent.before, &intent.after, intent.staged, stage.as_ref()) {
            (before, after, None, None) if before == after => false,
            (Some(_), None, None, entry) => entry.is_some(),
            (None, Some(_), Some(_), None) => true,
            (_, Some(_), Some(staged), Some(entry)) if identity(entry) == staged => false,
            (Some(_), Some(_), Some(_), Some(_)) => true,
            _ => return Err(invalid("unexpected apply staging state")),
        };
        if !mutated {
            if !matches_revision(&parent, leaf, intent.before.as_ref(), true)? {
                return Ok(Some(report(intent, false, false, false)));
            }
            if intent.before != intent.after {
                if intent.after.is_some()
                    && !matches_revision(&self.journal, STAGE, intent.after.as_ref(), false)?
                {
                    return Err(invalid("staged apply data no longer matches intent"));
                }
                hook(ApplyPoint::BeforeMutation)?;
                let (confirmed, _) = self.parent(&intent.path)?;
                if identity(&fstat(&confirmed)?) != intent.parent {
                    return Err(invalid(
                        "apply target parent changed; leave the journal pending",
                    ));
                }
                // Recheck after the hook; exchange/move preserves the displaced
                // entry even if an external editor wins the final syscall race.
                if !matches_revision(&confirmed, leaf, intent.before.as_ref(), false)? {
                    return Ok(Some(report(intent, false, false, false)));
                }
                hook(ApplyPoint::AfterFinalCheck)?;
                let result = match (&intent.before, &intent.after) {
                    (None, Some(_)) => renameat_with(
                        &self.journal,
                        STAGE,
                        &confirmed,
                        leaf,
                        RenameFlags::NOREPLACE,
                    ),
                    (Some(_), Some(_)) => renameat_with(
                        &self.journal,
                        STAGE,
                        &confirmed,
                        leaf,
                        RenameFlags::EXCHANGE,
                    ),
                    (Some(_), None) => renameat_with(
                        &confirmed,
                        leaf,
                        &self.journal,
                        STAGE,
                        RenameFlags::NOREPLACE,
                    ),
                    (None, None) => unreachable!(),
                };
                match result {
                    Ok(()) => mutated = true,
                    Err(rustix::io::Errno::EXIST) if intent.before.is_none() => {
                        return Ok(Some(report(intent, false, false, false)));
                    }
                    Err(e) => return Err(e.into()),
                }
                hook(ApplyPoint::AfterMutation)?;
            }
        }
        // Sync both directories even on replay after an earlier fsync failure.
        self.journal.sync_all()?;
        parent.sync_all()?;
        hook(ApplyPoint::DiskDurable)?;
        let (confirmed, _) = self.parent(&intent.path)?;
        if identity(&fstat(&confirmed)?) != intent.parent {
            return Err(invalid(
                "apply target parent changed; leave the journal pending",
            ));
        }
        let matches = matches_revision(&confirmed, leaf, intent.after.as_ref(), true)?;
        let displaced = mutated
            && intent.before.is_some()
            && !matches_revision(&self.journal, STAGE, intent.before.as_ref(), true)?;
        Ok(Some(report(intent, matches, mutated, displaced)))
    }

    /// Remove the pending operation after the caller has durably saved its base
    /// (Applied), or durably handled the conflict (InterveningEdit). On a
    /// displaced edit, first preserve the entry at `<vault>/<JOURNAL_DIR>/stage`.
    /// This is irreversible: acknowledging authorizes discarding the stage.
    pub fn acknowledge(&mut self) -> io::Result<()> {
        self.acknowledge_with(|_| Ok(()))
    }

    pub fn acknowledge_with(
        &mut self,
        mut hook: impl FnMut(ApplyPoint) -> io::Result<()>,
    ) -> io::Result<()> {
        if self.intent()?.is_none() {
            return self.clear_orphans();
        }
        renameat_with(
            &self.journal,
            INTENT,
            &self.journal,
            DONE,
            RenameFlags::NOREPLACE,
        )?;
        self.journal.sync_all()?;
        hook(ApplyPoint::Acknowledged)?;
        self.clear_orphans()
    }

    fn clear_orphans(&self) -> io::Result<()> {
        if stat(&self.journal, INTENT)?.is_some() {
            return Ok(());
        }
        // Acknowledge rename must be durable before removing the evidence of
        // mutation. In particular, its previous fsync may have returned error.
        self.journal.sync_all()?;
        for entry in [STAGE, INTENT_TMP, DONE] {
            match unlinkat(&self.journal, entry, AtFlags::empty()) {
                Ok(()) | Err(rustix::io::Errno::NOENT) => (),
                Err(e) => return Err(e.into()),
            }
        }
        self.journal.sync_all()
    }

    fn intent(&self) -> io::Result<Option<Intent>> {
        let Some(file) = regular(&self.journal, INTENT)? else {
            return Ok(None);
        };
        let mut bytes = Vec::new();
        file.take((MAX_INTENT + 1) as u64).read_to_end(&mut bytes)?;
        if bytes.len() > MAX_INTENT {
            return Err(invalid("oversized apply intent"));
        }
        Ok(Some(serde_json::from_slice(&bytes)?))
    }

    fn parent<'p>(&self, path: &'p str) -> io::Result<(File, &'p str)> {
        validate_path(path).map_err(invalid)?;
        let mut dir = self.root.try_clone()?;
        let (parents, leaf) = path.rsplit_once('/').unwrap_or(("", path));
        for name in parents.split('/').filter(|p| !p.is_empty()) {
            exact_stat(&dir, name)?;
            dir = File::from(openat(&dir, name, DIR, Mode::empty())?);
        }
        Ok((dir, leaf))
    }
}

fn report(intent: Intent, matches: bool, disk_mutated: bool, displaced_edit: bool) -> ApplyReport {
    ApplyReport {
        path: intent.path,
        checkpoint: intent.checkpoint,
        status: if matches && !displaced_edit {
            ApplyStatus::Applied
        } else {
            ApplyStatus::InterveningEdit {
                disk_mutated,
                displaced_edit,
            }
        },
    }
}

fn invalid(msg: impl Into<String>) -> io::Error {
    io::Error::new(ErrorKind::InvalidData, msg.into())
}

#[allow(clippy::unnecessary_cast)] // The platform stat types differ.
fn identity(s: &Stat) -> Identity {
    Identity {
        device: s.st_dev as u64,
        inode: s.st_ino as u64,
    }
}

fn new_file(dir: &File, name: &str) -> io::Result<File> {
    Ok(File::from(openat(dir, name, NEW, PRIVATE_FILE)?))
}

fn stat(dir: &File, name: &str) -> io::Result<Option<Stat>> {
    match statat(dir, name, AtFlags::SYMLINK_NOFOLLOW) {
        Ok(metadata) => Ok(Some(metadata)),
        Err(rustix::io::Errno::NOENT) => Ok(None),
        Err(e) => Err(e.into()),
    }
}

fn exact_stat(dir: &File, name: &str) -> io::Result<Option<Stat>> {
    let mut exact = false;
    let folded = name.to_lowercase();
    for entry in Dir::read_from(dir)? {
        let entry = entry?;
        let bytes = entry.file_name().to_bytes();
        if bytes == name.as_bytes() {
            exact = true;
        } else if std::str::from_utf8(bytes).is_ok_and(|s| s.to_lowercase() == folded) {
            return Err(invalid("apply path has a case collision"));
        }
    }
    let metadata = stat(dir, name)?;
    if metadata.is_some() && !exact {
        return Err(invalid("apply path is an alias of another spelling"));
    }
    Ok(metadata)
}

fn regular(dir: &File, name: &str) -> io::Result<Option<File>> {
    let Some(metadata) = stat(dir, name)? else {
        return Ok(None);
    };
    if FileType::from_raw_mode(metadata.st_mode) != FileType::RegularFile || metadata.st_nlink != 1
    {
        return Err(invalid("apply entry is not a singly-linked regular file"));
    }
    let file = File::from(openat(dir, name, READ, Mode::empty())?);
    let opened = fstat(&file)?;
    if FileType::from_raw_mode(opened.st_mode) != FileType::RegularFile
        || opened.st_nlink != 1
        || identity(&opened) != identity(&metadata)
    {
        return Err(invalid("apply entry changed while being opened"));
    }
    Ok(Some(file))
}

fn matches_revision(
    dir: &File,
    name: &str,
    expected: Option<&Revision>,
    sync: bool,
) -> io::Result<bool> {
    exact_stat(dir, name)?;
    let (Some(mut file), Some(expected)) = (regular(dir, name)?, expected) else {
        return Ok(stat(dir, name)?.is_none() && expected.is_none());
    };
    if sync {
        // A differing displaced file is valuable too. Flush before returning
        // any result, including a quick length mismatch.
        file.sync_all()?;
    }
    let mut digest = Sha256::new();
    let mut count = 0;
    let mut buf = [0; 8192];
    loop {
        let limit = (expected.length - count)
            .saturating_add(1)
            .min(buf.len() as u64) as usize;
        let size = file.read(&mut buf[..limit])?;
        if size == 0 {
            break;
        }
        count += size as u64;
        if count > expected.length {
            return Ok(false);
        }
        digest.update(&buf[..size]);
    }
    Ok(count == expected.length && <[u8; 32]>::from(digest.finalize()) == expected.digest)
}
