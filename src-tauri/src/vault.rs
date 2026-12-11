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

pub fn relative_path(path: &Path) -> String {
    path.iter()
        .map(|part| part.to_string_lossy())
        .collect::<Vec<_>>()
        .join("/")
}

pub fn name(value: &str) -> Result<&str, String> {
    part(value)?;
    if value.trim() != value
        || value.ends_with('.')
        || value.contains(['<', '>', '"', '|', '?', '*'])
    {
        return Err("Choose a name without leading or trailing spaces, a trailing dot, or reserved punctuation.".into());
    }
    let stem = value
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    let device = ["COM", "LPT"].into_iter().any(|prefix| {
        stem.strip_prefix(prefix).is_some_and(|suffix| {
            let mut chars = suffix.chars();
            chars
                .next()
                .is_some_and(|c| c.is_ascii_digit() || matches!(c, '¹' | '²' | '³'))
                && chars.next().is_none()
        })
    });
    if device
        || matches!(
            stem.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        )
    {
        return Err("That name is reserved by the operating system.".into());
    }
    Ok(value)
}

fn part(value: &str) -> Result<(), String> {
    if value.is_empty()
        || value.starts_with('.')
        || value.contains(['/', '\\', ':'])
        || value.chars().any(char::is_control)
    {
        return Err("Choose a visible file or folder inside the vault.".into());
    }
    Ok(())
}

fn exact_entry(path: &Path) -> Result<fs::Metadata, String> {
    let metadata = fs::symlink_metadata(path).map_err(|error| error.to_string())?;
    if metadata.file_type().is_symlink() || path.canonicalize().ok().as_deref() != Some(path) {
        return Err(
            "Symbolic links and redirected paths cannot be managed inside the vault.".into(),
        );
    }
    Ok(metadata)
}

fn entry(root: &Path, relative: &str) -> Result<(PathBuf, fs::Metadata), String> {
    let mut path = root.to_owned();
    let mut metadata = exact_entry(root)?;
    if !relative.is_empty() {
        for component in relative.split('/') {
            part(component)?;
            if !metadata.is_dir() {
                return Err("A parent is not a folder.".into());
            }
            path.push(component);
            metadata = exact_entry(&path)?;
        }
    }
    Ok((path, metadata))
}

pub fn directory(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let (path, metadata) = entry(root, relative)?;
    if !metadata.is_dir() {
        return Err("Choose a folder inside this vault.".into());
    }
    Ok(path)
}

pub fn create_folder(root: &Path, parent: &str, value: &str) -> Result<(), String> {
    let destination = directory(root, parent)?.join(name(value)?);
    fs::create_dir(destination).map_err(|error| error.to_string())
}

fn managed_entry(root: &Path, relative: &str, folder: bool) -> Result<PathBuf, String> {
    if relative.is_empty() {
        return Err("The vault root cannot be changed here.".into());
    }
    let (source, metadata) = entry(root, relative)?;
    if (folder && metadata.is_dir())
        || (!folder && metadata.is_file() && markdown_path(root, &source))
    {
        Ok(source)
    } else {
        Err("Choose an existing folder or Markdown note.".into())
    }
}

pub fn relocate(
    root: &Path,
    relative: &str,
    parent: &str,
    value: &str,
    folder: bool,
) -> Result<(), String> {
    let source = managed_entry(root, relative, folder)?;
    let destination = directory(root, parent)?.join(name(value)?);
    if destination == source {
        return Ok(());
    }
    if folder && destination.starts_with(&source) {
        return Err("A folder cannot be moved into itself or one of its subfolders.".into());
    }
    if !folder && !markdown_path(root, &destination) {
        return Err("A note name must end in .md or .markdown.".into());
    }
    rename_new(&source, &destination)
}

pub fn trash(root: &Path, relative: &str, folder: bool) -> Result<String, String> {
    let source = managed_entry(root, relative, folder)?;
    let recovery = root.join(".writeback-trash");
    match fs::create_dir(&recovery) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error.to_string()),
    }
    if !exact_entry(&recovery)?.is_dir() {
        return Err("The recovery folder is unavailable.".into());
    }
    let slot = recovery.join(uuid::Uuid::new_v4().to_string());
    fs::create_dir(&slot).map_err(|error| error.to_string())?;
    let destination = slot.join(source.file_name().ok_or("Missing entry name.")?);
    if let Err(error) = rename_new(&source, &destination) {
        let _ = fs::remove_dir(slot);
        return Err(error);
    }
    Ok(relative_path(
        destination.strip_prefix(root).unwrap_or(&destination),
    ))
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn rename_new(source: &Path, destination: &Path) -> Result<(), String> {
    use rustix::fs::{renameat_with, RenameFlags, CWD};
    renameat_with(CWD, source, CWD, destination, RenameFlags::NOREPLACE)
        .map_err(|error| error.to_string())
}

#[cfg(target_os = "windows")]
fn rename_new(source: &Path, destination: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn MoveFileW(source: *const u16, destination: *const u16) -> i32;
    }
    let wide = |path: &Path| {
        path.as_os_str()
            .encode_wide()
            .chain([0])
            .collect::<Vec<_>>()
    };
    let (source, destination) = (wide(source), wide(destination));
    // Both pointers refer to NUL-terminated buffers that remain live for the call.
    if unsafe { MoveFileW(source.as_ptr(), destination.as_ptr()) } != 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error().to_string())
    }
}

pub struct Index {
    pub notes: HashMap<String, PathBuf>,
    pub folders: Vec<String>,
}

pub fn index(root: &Path, max_bytes: u64) -> Index {
    let mut index = Index {
        notes: HashMap::new(),
        folders: Vec::new(),
    };
    if directory(root, "").is_err() {
        return index;
    }
    let entries = WalkDir::new(root)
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
        .filter_map(Result::ok);
    for entry in entries {
        if entry.file_type().is_dir() && entry.depth() != 0 {
            if let Ok(path) = entry.path().strip_prefix(root) {
                index.folders.push(relative_path(path));
            }
        } else if entry.file_type().is_file()
            && markdown_path(root, entry.path())
            && entry.metadata().is_ok_and(|meta| meta.len() <= max_bytes)
        {
            index.notes.insert(id(entry.path()), entry.into_path());
        }
    }
    index
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manages_real_folders_and_keeps_removed_contents_recoverable() {
        let parent = tempfile::tempdir().unwrap();
        let root = parent.path().canonicalize().unwrap();
        create_folder(&root, "", "Notes").unwrap();
        create_folder(&root, "Notes", "Empty").unwrap();
        create_folder(&root, "", "Archive").unwrap();
        fs::create_dir(root.join(".obsidian")).unwrap();
        assert_eq!(
            index(&root, 1024).folders,
            ["Archive", "Notes", "Notes/Empty"]
        );
        assert!(create_folder(&root, "", "Notes").is_err());
        assert!(relocate(&root, "Notes", "Notes/Empty", "Notes", true).is_err());
        assert!(relocate(&root, "Notes", "", "Archive", true).is_err());
        fs::write(root.join("Scratch.md"), b"Exact\r\nMarkdown\n").unwrap();
        fs::write(root.join("Notes/Scratch.md"), b"Existing").unwrap();
        assert!(relocate(&root, "Scratch.md", "Notes", "Scratch.md", false).is_err());
        assert_eq!(
            fs::read(root.join("Notes/Scratch.md")).unwrap(),
            b"Existing"
        );
        relocate(&root, "Scratch.md", "Notes", "Draft.md", false).unwrap();
        relocate(&root, "Notes", "Archive", "Notes", true).unwrap();
        assert!(!root.join("Notes").exists());
        let id = id(&root.join("Archive/Notes/Draft.md"));
        assert!(index(&root, 1024).notes.contains_key(&id));
        let removed = trash(&root, "Archive/Notes", true).unwrap();
        assert!(removed.starts_with(".writeback-trash/"));
        let removed = root.join(removed);
        assert_eq!(
            fs::read(removed.join("Draft.md")).unwrap(),
            b"Exact\r\nMarkdown\n"
        );
        assert!(removed.join("Empty").is_dir());
        let catalog = index(&root, 1024);
        assert_eq!(catalog.folders, ["Archive"]);
        assert!(catalog.notes.is_empty());
        assert!(root.join(".obsidian").is_dir());
    }

    #[test]
    fn rejects_paths_outside_the_visible_vault() {
        let parent = tempfile::tempdir().unwrap();
        let root = parent.path().canonicalize().unwrap().join("vault");
        fs::create_dir(&root).unwrap();
        fs::write(root.join("Note.md"), b"Inside").unwrap();
        for path in ["../escape", "/absolute", "./alias", "C:/drive", ".obsidian"] {
            assert!(create_folder(&root, path, "No").is_err());
        }
        for invalid in ["..", "a/b", "a\\b", "CON.txt", "NUL", "D:", "path."] {
            assert!(create_folder(&root, "", invalid).is_err());
        }
        assert!(trash(&root, "", true).is_err());
        assert!(relocate(&root, "Note.md", "", "Note.png", false).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(parent.path(), root.join("redirect")).unwrap();
            std::os::unix::fs::symlink(parent.path(), root.join(".writeback-trash")).unwrap();
            assert!(create_folder(&root, "redirect", "outside").is_err());
            assert!(relocate(&root, "redirect", "", "Moved", true).is_err());
            assert!(trash(&root, "Note.md", false).is_err());
        }
        assert_eq!(fs::read(root.join("Note.md")).unwrap(), b"Inside");
    }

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
