use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
};
use walkdir::WalkDir;

#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Selection {
    #[default]
    None,
    Preview,
    Folder {
        root: PathBuf,
    },
}

#[derive(Serialize)]
pub struct Info {
    #[serde(flatten)]
    selection: Selection,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
}

impl Selection {
    pub fn folder(path: &Path) -> Result<Self, String> {
        let root = path.canonicalize().map_err(|error| error.to_string())?;
        if !root.is_dir() {
            return Err("Choose an existing folder for the vault.".into());
        }
        if root.to_str().is_none() {
            return Err("Choose a folder with a Unicode path.".into());
        }
        std::fs::read_dir(&root).map_err(|error| error.to_string())?;
        Ok(Self::Folder { root })
    }

    pub fn root(&self) -> Option<&Path> {
        match self {
            Self::Folder { root } => Some(root),
            _ => None,
        }
    }

    pub fn info(&self) -> Info {
        Info {
            selection: self.clone(),
            name: self.root().map(|root| {
                root.file_name()
                    .unwrap_or(root.as_os_str())
                    .to_string_lossy()
                    .into_owned()
            }),
        }
    }
}

pub fn markdown_path(root: &Path, path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ["md", "markdown"].iter().any(|known| ext.eq_ignore_ascii_case(known)))
        && path.strip_prefix(root).is_ok_and(|relative| {
            relative.components().all(|part| matches!(part, std::path::Component::Normal(name) if name.to_str().is_some_and(|name| !name.starts_with('.'))))
        })
}

pub fn id(path: &Path) -> String {
    format!(
        "vault-{:x}",
        Sha256::digest(path.as_os_str().as_encoded_bytes())
    )
}

pub fn index(root: &Path, max_bytes: u64) -> HashMap<String, PathBuf> {
    if !root.is_dir() || root.canonicalize().ok().as_deref() != Some(root) {
        return HashMap::new();
    }
    WalkDir::new(root)
        .follow_root_links(false)
        .max_depth(32)
        .sort_by_file_name()
        .into_iter()
        .filter_entry(|entry| {
            entry.depth() == 0
                || entry
                    .file_name()
                    .to_str()
                    .is_some_and(|name| !name.starts_with('.'))
        })
        .take(40_000)
        .filter_map(Result::ok)
        .filter(|entry| {
            entry.file_type().is_file()
                && markdown_path(root, entry.path())
                && entry.metadata().is_ok_and(|meta| meta.len() <= max_bytes)
        })
        .map(|entry| (id(entry.path()), entry.into_path()))
        .collect()
}
