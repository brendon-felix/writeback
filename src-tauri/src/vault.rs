use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::Read,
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

const MAX_IMAGE_BYTES: u64 = 8 * 1024 * 1024;

pub fn read_image(root: &Path, current: &Path, requested: &str) -> Result<Vec<u8>, String> {
    if !current.starts_with(root) || root.canonicalize().ok().as_deref() != Some(root) {
        return Err("The vault folder is no longer available.".into());
    }
    if requested.len() > 4096
        || requested.contains(['\\', ':', '\0'])
        || requested.starts_with("//")
    {
        return Err("Choose an image inside this vault.".into());
    }
    let mut resolved = None;
    for base in [current, root] {
        let mut path = if requested.starts_with('/') {
            root.to_owned()
        } else {
            base.to_owned()
        };
        for part in requested.split('/') {
            match part {
                "" | "." => {}
                ".." if path != root => {
                    path.pop();
                }
                part if !part.starts_with('.') => path.push(part),
                _ => return Err("Choose an image inside this vault.".into()),
            }
        }
        if path.starts_with(root) && path.canonicalize().ok().as_deref() == Some(path.as_path()) {
            resolved = Some(path);
            break;
        }
    }
    let path = resolved.ok_or("This image was not found inside the vault.")?;
    let metadata = fs::symlink_metadata(&path).map_err(|error| error.to_string())?;
    if !metadata.is_file() || metadata.len() > MAX_IMAGE_BYTES {
        return Err("Choose a raster image smaller than 8 MiB.".into());
    }
    let extension = path
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if !matches!(extension.as_str(), "png" | "jpg" | "jpeg" | "gif" | "webp") {
        return Err("Preview supports PNG, JPEG, GIF, and WebP images.".into());
    }
    let mut bytes = Vec::new();
    fs::File::open(&path)
        .map_err(|error| error.to_string())?
        .take(MAX_IMAGE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    let signature = match extension.as_str() {
        "png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "jpg" | "jpeg" => bytes.starts_with(b"\xff\xd8\xff"),
        "gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        "webp" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
        _ => false,
    };
    if !signature || bytes.len() as u64 > MAX_IMAGE_BYTES {
        return Err("The image is invalid or too large to preview.".into());
    }
    Ok(bytes)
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_reads_recognized_raster_attachments_under_the_vault_root() {
        let parent = tempfile::tempdir().unwrap();
        let root = parent.path().canonicalize().unwrap().join("vault");
        let notes = root.join("notes");
        fs::create_dir_all(&notes).unwrap();
        let image = b"\x89PNG\r\n\x1a\nfixture";
        fs::write(root.join("art.png"), image).unwrap();
        fs::write(root.join("bad.png"), b"Not an image").unwrap();
        fs::write(parent.path().join("outside.png"), image).unwrap();
        for path in ["art.png", "../art.png", "/art.png"] {
            assert_eq!(read_image(&root, &notes, path).unwrap(), image);
        }
        for path in [
            "../../outside.png",
            "../bad.png",
            "/bad.png",
            "//host/share.png",
            "C:/outside.png",
        ] {
            assert!(read_image(&root, &notes, path).is_err());
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(parent.path().join("outside.png"), root.join("link.png"))
                .unwrap();
            assert!(read_image(&root, &notes, "link.png").is_err());
        }
    }
}
