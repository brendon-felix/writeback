//! Vault folders opened on this device, most recent first. Only paths are kept.
use std::{
    fs,
    path::{Path, PathBuf},
};

const FILE: &str = "vaults.json";
const MAX: usize = 50;

#[derive(serde::Serialize)]
pub(crate) struct KnownVault {
    root: PathBuf,
    name: String,
    /// False while the folder is missing, such as on an unplugged drive.
    available: bool,
}

pub(crate) fn name(root: &Path) -> String {
    let name = root.file_name().unwrap_or(root.as_os_str());
    name.to_string_lossy().into_owned()
}

/// Whether this is still the same real folder, not a replacement symlink.
pub(crate) fn available(root: &Path) -> bool {
    root.is_dir() && root.canonicalize().is_ok_and(|real| real == root)
}

pub(crate) fn list(data: &Path) -> Vec<PathBuf> {
    fs::read(data.join(FILE))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

pub(crate) fn describe(data: &Path) -> Vec<KnownVault> {
    let roots = list(data).into_iter();
    roots
        .map(|root| KnownVault {
            name: name(&root),
            available: available(&root),
            root,
        })
        .collect()
}

pub(crate) fn remember(data: &Path, root: &Path) -> Result<(), String> {
    let mut roots = list(data);
    if roots.first().is_some_and(|first| first == root) {
        return Ok(());
    }
    roots.retain(|known| known != root);
    roots.insert(0, root.to_owned());
    roots.truncate(MAX);
    let bytes = serde_json::to_vec(&roots).map_err(|error| error.to_string())?;
    let path = data.join(FILE);
    crate::workspace::write_bytes(&path, &bytes, path.exists())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_recent_order_and_missing_folders_without_following_symlinks() {
        let data = tempfile::tempdir().unwrap();
        let vaults = tempfile::tempdir().unwrap();
        let base = vaults.path().canonicalize().unwrap();
        let (a, b) = (base.join("A"), base.join("B"));
        for root in [&a, &b] {
            fs::create_dir(root).unwrap();
            remember(data.path(), root).unwrap();
        }
        remember(data.path(), &a).unwrap();
        assert_eq!(list(data.path()), [a.clone(), b.clone()]);
        fs::remove_dir(&b).unwrap();
        let known = describe(data.path());
        assert_eq!((known[1].name.as_str(), known[1].available), ("B", false));
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&a, &b).unwrap();
            assert!(!available(&b));
        }
        assert!(available(&a));
    }
}
