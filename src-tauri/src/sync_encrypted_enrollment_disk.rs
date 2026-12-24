//! Descriptor-relative encrypted enrollment journal. The caller must pass the
//! canonical folder and hold Writeback's workspace writer lease as well.
#![allow(dead_code)] // Not wired into the workspace yet.

use std::{
    fs::File,
    io::{Read, Write},
    path::Path,
};

use rustix::{
    fs::{self, AtFlags, FileType, Mode, OFlags},
    io::Errno,
};
use writeback_sync_core::apply::{ApplyJournal, JOURNAL_DIR};

use crate::sync_encrypted_enrollment::{
    EnrollmentAccount, EnrollmentJournal, EnrollmentRecord, JournalError,
};

const STATE: &str = "encrypted-enrollment-v1.json";
const TEMP: &str = "encrypted-enrollment-v1.tmp";
const PLAIN: &str = "v2-replica.json";
const ENCRYPTED_REPLICA: &str = "encrypted-replica-v1.json";
const LIMIT: usize = 16 * 1024;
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
type Result<T> = std::result::Result<T, JournalError>;

pub(crate) struct DiskEnrollment {
    account: EnrollmentAccount,
    root: File,
    dir: File,
    lease: ApplyJournal,
}

fn map<T, E>(result: std::result::Result<T, E>) -> Result<T> {
    result.map_err(|_| JournalError::Unavailable)
}

impl DiskEnrollment {
    pub(crate) fn open(root: &Path, account: EnrollmentAccount) -> Result<Self> {
        if root.parent().is_none() || map(root.canonicalize())? != root {
            return Err(JournalError::Unavailable);
        }
        let pinned = File::from(map(fs::open(root, DIR, Mode::empty()))?);
        let lease = map(ApplyJournal::open(root))?;
        let reopened = map(fs::open(root, DIR, Mode::empty()))?;
        let a = map(fs::fstat(&pinned))?;
        let b = map(fs::fstat(&reopened))?;
        if (a.st_dev, a.st_ino) != (b.st_dev, b.st_ino) {
            return Err(JournalError::Unavailable);
        }
        let dir = File::from(map(fs::openat(&pinned, JOURNAL_DIR, DIR, Mode::empty()))?);
        if !map(lease.holds(&pinned, &dir))? {
            return Err(JournalError::Unavailable);
        }
        if !matches!(
            fs::statat(&dir, PLAIN, AtFlags::SYMLINK_NOFOLLOW),
            Err(Errno::NOENT)
        ) {
            return Err(JournalError::InvalidRecord);
        }
        Ok(Self {
            account,
            root: pinned,
            dir,
            lease,
        })
    }

    pub(crate) fn replica_is_initialized(&mut self) -> Result<bool> {
        let record = self.read()?.ok_or(JournalError::InvalidRecord)?;
        if !record.account_matches(&self.account) {
            return Err(JournalError::InvalidRecord);
        }
        Ok(matches!(
            map(record.local_status())?,
            crate::sync_encrypted_enrollment::LocalStatus::Initialized
        ))
    }

    pub(crate) fn finish_genesis(&mut self) -> Result<()> {
        let mut record = self.read()?.ok_or(JournalError::InvalidRecord)?;
        if !record.account_matches(&self.account) {
            return Err(JournalError::InvalidRecord);
        }
        map(record.finish_genesis())?;
        self.commit(&record)
    }

    pub(crate) fn into_parts(self) -> (File, File, ApplyJournal) {
        (self.root, self.dir, self.lease)
    }
}

impl EnrollmentJournal for DiskEnrollment {
    fn account(&self) -> &EnrollmentAccount {
        &self.account
    }

    fn read(&mut self) -> Result<Option<EnrollmentRecord>> {
        let record = read_record(&self.dir)?;
        if record.is_none()
            && !matches!(
                fs::statat(&self.dir, ENCRYPTED_REPLICA, AtFlags::SYMLINK_NOFOLLOW),
                Err(Errno::NOENT)
            )
        {
            return Err(JournalError::InvalidRecord);
        }
        Ok(record)
    }

    fn commit(&mut self, record: &EnrollmentRecord) -> Result<()> {
        commit_record(&self.dir, record)
    }
}

/// Observe encrypted mode without creating a journal, unlocking a key, or making a request.
pub(crate) fn existing(root: &Path) -> Result<Option<EnrollmentRecord>> {
    if root.parent().is_none() || map(root.canonicalize())? != root {
        return Err(JournalError::Unavailable);
    }
    let root = map(fs::open(root, DIR, Mode::empty()))?;
    let dir = match fs::openat(&root, JOURNAL_DIR, DIR, Mode::empty()) {
        Ok(dir) => File::from(dir),
        Err(Errno::NOENT) => return Ok(None),
        Err(_) => return Err(JournalError::Unavailable),
    };
    let record = read_record(&dir)?;
    if record.is_none()
        && !matches!(
            fs::statat(&dir, ENCRYPTED_REPLICA, AtFlags::SYMLINK_NOFOLLOW),
            Err(Errno::NOENT)
        )
    {
        return Err(JournalError::InvalidRecord);
    }
    if record.is_some()
        && !matches!(
            fs::statat(&dir, PLAIN, AtFlags::SYMLINK_NOFOLLOW),
            Err(Errno::NOENT)
        )
    {
        return Err(JournalError::InvalidRecord);
    }
    Ok(record)
}

fn read_record(dir: &File) -> Result<Option<EnrollmentRecord>> {
    let file = match fs::openat(dir, STATE, READ, Mode::empty()) {
        Ok(fd) => File::from(fd),
        Err(Errno::NOENT) => return Ok(None),
        Err(_) => return Err(JournalError::Unavailable),
    };
    let stat = map(fs::fstat(&file))?;
    if FileType::from_raw_mode(stat.st_mode) != FileType::RegularFile
        || stat.st_mode & 0o077 != 0
        || stat.st_nlink != 1
        || stat.st_size <= 0
        || stat.st_size as usize > LIMIT
    {
        return Err(JournalError::InvalidRecord);
    }
    let mut bytes = Vec::new();
    map((&file).take((LIMIT + 1) as u64).read_to_end(&mut bytes))?;
    if bytes.len() > LIMIT {
        return Err(JournalError::InvalidRecord);
    }
    let record = serde_json::from_slice(&bytes).map_err(|_| JournalError::InvalidRecord)?;
    map(file.sync_all())?;
    map(dir.sync_all())?;
    Ok(Some(record))
}

fn commit_record(dir: &File, record: &EnrollmentRecord) -> Result<()> {
    let bytes = serde_json::to_vec(record).map_err(|_| JournalError::InvalidRecord)?;
    if bytes.len() > LIMIT {
        return Err(JournalError::InvalidRecord);
    }
    match fs::unlinkat(dir, TEMP, AtFlags::empty()) {
        Ok(()) | Err(Errno::NOENT) => {}
        Err(_) => return Err(JournalError::Unavailable),
    }
    let mut file = File::from(map(fs::openat(dir, TEMP, NEW, Mode::RUSR | Mode::WUSR))?);
    map(file.write_all(&bytes))?;
    map(file.sync_all())?;
    map(fs::renameat(dir, TEMP, dir, STATE))?;
    map(dir.sync_all())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn journal_lease_and_mode_markers_exclude_other_enrollment() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().canonicalize().unwrap();
        let account = EnrollmentAccount::new("https://sync.example", "issuer", "subject").unwrap();
        let mut disk = DiskEnrollment::open(&path, account.clone()).unwrap();
        assert!(disk.read().unwrap().is_none());
        assert!(DiskEnrollment::open(&path, account.clone()).is_err());
        let (root, _, lease) = disk.into_parts();
        assert!(refuse_encrypted_enrollment(&root).is_ok());
        let journal = path.join(JOURNAL_DIR);
        std::os::unix::fs::symlink("missing", journal.join(STATE)).unwrap();
        assert!(refuse_encrypted_enrollment(&root).is_err());
        drop(lease);
        let mut disk = DiskEnrollment::open(&path, account.clone()).unwrap();
        assert!(disk.read().is_err());
        drop(disk);
        std::fs::remove_file(journal.join(STATE)).unwrap();
        std::fs::write(journal.join(ENCRYPTED_REPLICA), b"orphaned state").unwrap();
        assert!(refuse_encrypted_enrollment(&root).is_err());
        assert!(existing(&path).is_err());
        assert!(DiskEnrollment::open(&path, account.clone())
            .unwrap()
            .read()
            .is_err());
        std::fs::remove_file(journal.join(ENCRYPTED_REPLICA)).unwrap();
        std::fs::write(journal.join(PLAIN), b"corrupt unlike absent").unwrap();
        assert!(matches!(
            DiskEnrollment::open(&path, account),
            Err(JournalError::InvalidRecord)
        ));
    }
}

// A dangling symlink or an unreadable marker must not permit alternate mode.
pub(crate) fn refuse_encrypted_enrollment(root: &File) -> std::result::Result<(), String> {
    let dir = match fs::openat(root, JOURNAL_DIR, DIR, Mode::empty()) {
        Ok(dir) => dir,
        Err(Errno::NOENT) => return Ok(()),
        Err(_) => return Err("Could not inspect the sync mode of this folder.".into()),
    };
    if [STATE, ENCRYPTED_REPLICA].into_iter().all(|entry| {
        matches!(
            fs::statat(&dir, entry, AtFlags::SYMLINK_NOFOLLOW),
            Err(Errno::NOENT)
        )
    }) {
        Ok(())
    } else {
        Err("This folder has encrypted sync state; plaintext enrollment is blocked.".into())
    }
}
