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
    dir: File,
    _lease: ApplyJournal,
}

fn map<T, E>(result: std::result::Result<T, E>) -> Result<T> {
    result.map_err(|_| JournalError::Unavailable)
}

impl DiskEnrollment {
    pub(crate) fn open(root: &Path, account: EnrollmentAccount) -> Result<Self> {
        if root.parent().is_none() || map(root.canonicalize())? != root {
            return Err(JournalError::Unavailable);
        }
        let pinned = map(fs::open(root, DIR, Mode::empty()))?;
        let lease = map(ApplyJournal::open(root))?;
        let reopened = map(fs::open(root, DIR, Mode::empty()))?;
        let a = map(fs::fstat(&pinned))?;
        let b = map(fs::fstat(&reopened))?;
        if (a.st_dev, a.st_ino) != (b.st_dev, b.st_ino) {
            return Err(JournalError::Unavailable);
        }
        let dir = File::from(map(fs::openat(&pinned, JOURNAL_DIR, DIR, Mode::empty()))?);
        if !matches!(
            fs::statat(&dir, PLAIN, AtFlags::SYMLINK_NOFOLLOW),
            Err(Errno::NOENT)
        ) {
            return Err(JournalError::InvalidRecord);
        }
        Ok(Self {
            account,
            dir,
            _lease: lease,
        })
    }
}

impl EnrollmentJournal for DiskEnrollment {
    fn account(&self) -> &EnrollmentAccount {
        &self.account
    }

    fn read(&mut self) -> Result<Option<EnrollmentRecord>> {
        let file = match fs::openat(&self.dir, STATE, READ, Mode::empty()) {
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
        map(self.dir.sync_all())?;
        Ok(Some(record))
    }

    fn commit(&mut self, record: &EnrollmentRecord) -> Result<()> {
        let bytes = serde_json::to_vec(record).map_err(|_| JournalError::InvalidRecord)?;
        if bytes.len() > LIMIT {
            return Err(JournalError::InvalidRecord);
        }
        match fs::unlinkat(&self.dir, TEMP, AtFlags::empty()) {
            Ok(()) | Err(Errno::NOENT) => {}
            Err(_) => return Err(JournalError::Unavailable),
        }
        let mut file = File::from(map(fs::openat(
            &self.dir,
            TEMP,
            NEW,
            Mode::RUSR | Mode::WUSR,
        ))?);
        map(file.write_all(&bytes))?;
        map(file.sync_all())?;
        map(fs::renameat(&self.dir, TEMP, &self.dir, STATE))?;
        map(self.dir.sync_all())
    }
}

// A dangling symlink or an unreadable marker must not permit alternate mode.
pub(crate) fn refuse_encrypted_enrollment(root: &File) -> std::result::Result<(), String> {
    let dir = match fs::openat(root, JOURNAL_DIR, DIR, Mode::empty()) {
        Ok(dir) => dir,
        Err(Errno::NOENT) => return Ok(()),
        Err(_) => return Err("Could not inspect the sync mode of this folder.".into()),
    };
    if matches!(
        fs::statat(&dir, STATE, AtFlags::SYMLINK_NOFOLLOW),
        Err(Errno::NOENT)
    ) {
        Ok(())
    } else {
        Err("This folder has encrypted sync state; plaintext enrollment is blocked.".into())
    }
}
