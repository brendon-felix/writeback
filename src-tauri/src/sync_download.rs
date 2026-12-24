//! Stage an initial vault outside the live workspace. Publish with one
//! no-replacement rename; an incomplete transfer is never opened as a vault.
use std::{
    collections::HashMap,
    fs::{self, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
};
use tempfile::TempDir;
use writeback_sync_core::validate_path;

pub(crate) struct StagedVault {
    staging: TempDir,
    parent: PathBuf,
    destination: PathBuf,
    entries: HashMap<String, (String, bool)>,
}

impl StagedVault {
    pub(crate) fn new(parent: &Path, name: &str) -> Result<Self, String> {
        if name.contains('/') || validate_path(name).is_err() {
            return Err("Choose a portable name for the new vault folder.".into());
        }
        if !parent.is_absolute() {
            return Err("Choose a parent folder using the folder picker.".into());
        }
        let parent = fs::canonicalize(parent).map_err(|_| "Could not open the chosen folder.")?;
        let destination = parent.join(name);
        match fs::symlink_metadata(&destination) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Ok(_) => {
                return Err(
                    "A file or folder with that name already exists. Choose a new name.".into(),
                )
            }
            Err(_) => return Err("Could not check the download destination.".into()),
        }
        let mut builder = tempfile::Builder::new();
        builder.prefix(".writeback-download-");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            builder.permissions(fs::Permissions::from_mode(0o700));
        }
        let staging = builder
            .tempdir_in(&parent)
            .map_err(|_| "Could not stage a download in the chosen folder.")?;
        Ok(Self {
            staging,
            parent,
            destination,
            entries: HashMap::new(),
        })
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    pub(crate) fn staging_path(&self) -> &Path {
        self.staging.path()
    }

    pub(crate) fn write(&mut self, relative: &str, body: &[u8]) -> Result<(), String> {
        validate_path(relative)
            .map_err(|_| "The remote vault contains an unsupported file path.")?;
        let mut path = self.staging.path().to_owned();
        let mut prefix = String::new();
        let mut components = relative.split('/').peekable();
        while let Some(component) = components.next() {
            path.push(component);
            if !prefix.is_empty() {
                prefix.push('/');
            }
            prefix.push_str(component);
            let is_dir = components.peek().is_some();
            let folded = prefix.to_lowercase();
            if let Some((existing, existing_dir)) = self.entries.get(&folded) {
                if is_dir && *existing_dir && existing == &prefix {
                    continue;
                }
                return Err("The remote vault contains conflicting file or folder names.".into());
            }
            if !is_dir {
                // No replacement even if the filesystem aliases two names.
                let mut file = OpenOptions::new().write(true).create_new(true).open(&path)
                    .map_err(|_| "Could not create a staged file. Check for duplicate paths and available space.")?;
                file.write_all(body)
                    .and_then(|_| file.sync_all())
                    .map_err(|_| "Could not save a staged file. Check available space.")?;
            } else {
                fs::create_dir(&path).map_err(|_| "Could not create a staged folder. Check for conflicting paths and available space.")?;
            }
            self.entries.insert(folded, (prefix.clone(), is_dir));
        }
        Ok(())
    }

    pub(crate) fn publish(self) -> Result<PathBuf, String> {
        for (relative, is_dir) in self.entries.values() {
            if *is_dir {
                sync_directory(&self.staging.path().join(relative))?;
            }
        }
        sync_directory(self.staging.path())?;
        crate::vault::rename_new(self.staging.path(), &self.destination)
            .map_err(|_| "Could not publish the download. Check permissions and choose a name that does not already exist.")?;
        let _ = self.staging.keep();
        // The rename is already visible. Do not retry or remove the published
        // folder when its parent directory cannot be flushed.
        if sync_directory(&self.parent).is_err() {
            return Err("The vault folder was downloaded, but its final location could not be flushed. Check it before retrying.".into());
        }
        Ok(self.destination)
    }
}

#[cfg(unix)]
fn sync_directory(path: &Path) -> Result<(), String> {
    fs::File::open(path)
        .and_then(|file| file.sync_all())
        .map_err(|_| "Could not flush a vault folder to disk.".into())
}

#[cfg(not(unix))]
fn sync_directory(_: &Path) -> Result<(), String> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_are_hidden_until_publish_and_keep_exact_bytes() {
        let parent = tempfile::tempdir().unwrap();
        let mut staged = StagedVault::new(parent.path(), "Notes").unwrap();
        staged.write("Journal/A.md", b"hello\r\n").unwrap();
        staged.write("Journal/empty.md", b"").unwrap();
        assert!(!parent.path().join("Notes").exists());
        let vault = staged.publish().unwrap();
        assert_eq!(fs::read(vault.join("Journal/A.md")).unwrap(), b"hello\r\n");
        assert_eq!(
            fs::metadata(vault.join("Journal/empty.md")).unwrap().len(),
            0
        );
        assert_eq!(fs::read_dir(parent.path()).unwrap().count(), 1);
    }

    #[test]
    fn refuses_an_existing_folder_even_when_created_during_transfer() {
        let parent = tempfile::tempdir().unwrap();
        let mut staged = StagedVault::new(parent.path(), "Notes").unwrap();
        staged.write("A.md", b"new").unwrap();
        let destination = parent.path().join("Notes");
        fs::create_dir(&destination).unwrap();
        fs::write(destination.join("A.md"), b"original").unwrap();
        assert!(staged.publish().is_err());
        assert_eq!(fs::read(destination.join("A.md")).unwrap(), b"original");
        assert!(StagedVault::new(parent.path(), "Notes").is_err());
        assert_eq!(fs::read_dir(parent.path()).unwrap().count(), 1);
    }

    #[test]
    fn rejects_escape_and_duplicates_and_cleans_up_unpublished_files() {
        let parent = tempfile::tempdir().unwrap();
        assert!(StagedVault::new(parent.path(), "../elsewhere").is_err());
        let mut staged = StagedVault::new(parent.path(), "Notes").unwrap();
        assert!(staged.write("../outside.md", b"bad").is_err());
        staged.write("A/Note.md", b"ok").unwrap();
        assert!(staged.write("A/Note.md", b"other").is_err());
        assert!(staged.write("a/Other.md", b"other").is_err());
        drop(staged);
        assert_eq!(fs::read_dir(parent.path()).unwrap().count(), 0);
    }
}
