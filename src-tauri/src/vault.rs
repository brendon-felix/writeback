use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, VecDeque},
    fs,
    io::{Read, Write},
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
    crate::local_files::format(path) == Some("markdown") && text_path(root, path)
}

pub fn text_path(root: &Path, path: &Path) -> bool {
    crate::local_files::supported(path) && visible_path(root, path)
}

/// Files shown by an attachment viewer, even if they contain text.
pub fn previewable(path: &Path) -> bool {
    image_extension(path).is_some()
}

pub fn visible_path(root: &Path, path: &Path) -> bool {
    path.strip_prefix(root).is_ok_and(|relative| {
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
const MAX_MEDIA_BYTES: u64 = 32 * 1024 * 1024;

fn preview_limit(extension: &str) -> Option<u64> {
    Some(match extension {
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "bmp" | "avif" | "canvas" | "xlsx" => {
            MAX_IMAGE_BYTES
        }
        "pdf" | "mp3" | "m4a" | "ogg" | "flac" | "wav" | "webm" | "3gp" | "mkv" | "mov" | "mp4"
        | "ogv" => MAX_MEDIA_BYTES,
        _ => return None,
    })
}

#[derive(Clone, Debug)]
pub enum ImageMatch {
    Unique(PathBuf),
    Ambiguous,
}

fn image_extension(path: &Path) -> Option<String> {
    let extension = path.extension()?.to_str()?.to_ascii_lowercase();
    preview_limit(&extension).map(|_| extension)
}

pub fn read_image(
    root: &Path,
    current: &Path,
    requested: &str,
    indexed_match: Option<ImageMatch>,
) -> Result<Vec<u8>, String> {
    if !current.starts_with(root) || root.canonicalize().ok().as_deref() != Some(root) {
        return Err("The vault folder is no longer available.".into());
    }
    if requested.len() > 4096
        || requested.contains(['\\', ':'])
        || requested.chars().any(char::is_control)
        || requested.starts_with("//")
    {
        return Err("Choose an image inside this vault.".into());
    }
    let extension =
        image_extension(Path::new(requested)).ok_or("This file type cannot be embedded.")?;
    let limit = preview_limit(&extension).expect("supported extension");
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
        if path.starts_with(root) && exact_entry(&path).is_ok_and(|entry| entry.is_file()) {
            resolved = Some(path);
            break;
        }
    }
    let path = match (resolved, indexed_match) {
        (Some(path), _) => path,
        (None, Some(ImageMatch::Unique(path)))
            if !requested.contains('/')
                && path.file_name().and_then(|name| name.to_str()) == Some(requested) =>
        {
            // Revalidate this snapshot: the attachment or an ancestor might
            // have changed since scanning the vault.
            let relative = path
                .strip_prefix(root)
                .map_err(|_| "Choose an image inside this vault.")?;
            entry(root, &relative_path(relative))?.0
        }
        (None, Some(ImageMatch::Ambiguous)) if !requested.contains('/') => {
            return Err(
                "More than one attachment has this name; use its vault-relative path.".into(),
            );
        }
        _ => return Err("This attachment was not found inside the vault.".into()),
    };
    let metadata = exact_entry(&path)?;
    if !metadata.is_file() || metadata.len() > limit {
        return Err(format!(
            "Choose an attachment no larger than {} MiB.",
            limit / (1024 * 1024)
        ));
    }
    let mut bytes = Vec::new();
    fs::File::open(&path)
        .map_err(|error| error.to_string())?
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    validate_attachment(&extension, &bytes)?;
    Ok(bytes)
}

fn validate_attachment(extension: &str, bytes: &[u8]) -> Result<(), String> {
    let limit = preview_limit(extension).ok_or("This file type cannot be embedded.")?;
    if bytes.len() as u64 > limit {
        return Err(format!(
            "Choose an attachment no larger than {} MiB.",
            limit / (1024 * 1024)
        ));
    }
    let signature = match extension {
        "png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "jpg" | "jpeg" => bytes.starts_with(b"\xff\xd8\xff"),
        "gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        "webp" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
        // SVGs are parsed and sanitized in the WebView before making an img blob.
        "svg" => std::str::from_utf8(bytes).is_ok_and(|text| {
            text.trim_start_matches('\u{feff}')
                .trim_start()
                .starts_with('<')
                && !text.contains("<!DOCTYPE")
                && !text.contains("<!ENTITY")
        }),
        "bmp" => bytes.starts_with(b"BM"),
        "avif" => {
            bytes.get(4..8) == Some(b"ftyp")
                && bytes
                    .get(8..bytes.len().min(64))
                    .unwrap_or_default()
                    .chunks_exact(4)
                    .any(|brand| matches!(brand, b"avif" | b"avis"))
        }
        "pdf" => bytes.starts_with(b"%PDF-"),
        "xlsx" => bytes.starts_with(b"PK\x03\x04"),
        "wav" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WAVE"),
        "flac" => bytes.starts_with(b"fLaC"),
        "ogg" | "ogv" => bytes.starts_with(b"OggS"),
        "webm" | "mkv" => bytes.starts_with(b"\x1a\x45\xdf\xa3"),
        "mp4" | "m4a" | "mov" | "3gp" => {
            matches!(bytes.get(4..8), Some(b"ftyp" | b"moov" | b"mdat" | b"wide"))
        }
        "mp3" => {
            bytes.starts_with(b"ID3")
                || bytes.first() == Some(&0xff)
                    && bytes.get(1).is_some_and(|byte| byte & 0xe0 == 0xe0)
        }
        "canvas" => std::str::from_utf8(bytes).is_ok_and(|text| {
            text.trim_start_matches('\u{feff}')
                .trim_start()
                .starts_with('{')
        }),
        _ => false,
    };
    if !signature {
        return Err("The attachment contents do not match its file type.".into());
    }
    Ok(())
}

const BOARD_SUFFIX: &str = ".board.svg";

pub(crate) fn is_board(name: &str) -> bool {
    name.to_ascii_lowercase().ends_with(BOARD_SUFFIX)
}

/// Attachments with an editor of their own. Other SVGs are pictures and stay read-only.
fn editable_extension(relative: &str) -> Result<&'static str, String> {
    if is_board(relative) {
        Ok("svg")
    } else if image_extension(Path::new(relative)).as_deref() == Some("xlsx") {
        Ok("xlsx")
    } else {
        Err("Choose a workbook or whiteboard inside the vault.".into())
    }
}

pub(crate) fn read_editable_file(root: &Path, relative: &str) -> Result<(Vec<u8>, String), String> {
    editable_extension(relative)?;
    attachment_file(root, relative)?;
    let bytes = read_image(root, root, &format!("/{relative}"), None)?;
    let revision = format!("{:x}", Sha256::digest(&bytes));
    Ok((bytes, revision))
}

pub(crate) fn save_editable_file(
    root: &Path,
    relative: &str,
    expected: &str,
    bytes: &[u8],
) -> Result<String, String> {
    validate_attachment(editable_extension(relative)?, bytes)?;
    let (_, revision) = read_editable_file(root, relative)?;
    if revision != expected {
        return Err("The file changed on disk. Your edits have not been saved.".into());
    }
    let path = attachment_file(root, relative)?;
    crate::workspace::write_bytes(&path, bytes, true)?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

pub(crate) fn import_attachment(
    root: &Path,
    filename: &str,
    bytes: &[u8],
    folder: &str,
) -> Result<String, String> {
    name(filename)?;
    let extension =
        image_extension(Path::new(filename)).ok_or("This file type cannot be embedded.")?;
    validate_attachment(&extension, bytes)?;
    let destination = ensure_directory(root, folder)?;
    // Number whiteboards before the whole suffix: "Plan 2.board.svg".
    let (stem, extension) = if is_board(filename) {
        let at = filename.len() - BOARD_SUFFIX.len();
        (&filename[..at], BOARD_SUFFIX[1..].to_owned())
    } else {
        let stem = Path::new(filename)
            .file_stem()
            .and_then(|value| value.to_str())
            .unwrap_or("Attachment");
        (stem, extension)
    };
    // Leave room for a numeric suffix on filesystems with 255-byte names.
    let stem: String = stem
        .char_indices()
        .take_while(|(at, c)| at + c.len_utf8() <= 210)
        .map(|(_, c)| c)
        .collect();
    let existing: std::collections::HashSet<_> = fs::read_dir(&destination)
        .map_err(|error| error.to_string())?
        .filter_map(Result::ok)
        .map(|entry| entry.file_name().to_string_lossy().to_lowercase())
        .collect();
    let mut pending = tempfile::Builder::new()
        .prefix(".writeback-attachment-")
        .tempfile_in(&destination)
        .map_err(|error| error.to_string())?;
    pending
        .write_all(bytes)
        .and_then(|_| pending.as_file().sync_all())
        .map_err(|error| error.to_string())?;
    for ordinal in 1..=1000 {
        let candidate = if ordinal == 1 {
            format!("{stem}.{extension}")
        } else {
            format!("{stem} {ordinal}.{extension}")
        };
        if existing.contains(&candidate.to_lowercase()) {
            continue;
        }
        let path = destination.join(candidate);
        match pending.persist_noclobber(&path) {
            Ok(_) => {
                return Ok(relative_path(
                    path.strip_prefix(root).expect("vault destination"),
                ))
            }
            Err(error) if error.error.kind() == std::io::ErrorKind::AlreadyExists => {
                pending = error.file
            }
            Err(error) => return Err(error.error.to_string()),
        }
    }
    Err("Could not find a unique attachment filename.".into())
}

#[cfg(test)]
pub(crate) fn import_attachment_path(root: &Path, source: &Path) -> Result<String, String> {
    import_named_attachment_path(root, source, None, "")
}

pub(crate) fn import_named_attachment_path(
    root: &Path,
    source: &Path,
    name: Option<&str>,
    folder: &str,
) -> Result<String, String> {
    let source = source.canonicalize().map_err(|error| error.to_string())?;
    let extension = image_extension(&source).ok_or("This file type cannot be embedded.")?;
    let limit = preview_limit(&extension).expect("supported extension");
    let metadata = exact_entry(&source)?;
    if !metadata.is_file() || metadata.len() > limit {
        return Err(format!(
            "Choose an attachment no larger than {} MiB.",
            limit / (1024 * 1024)
        ));
    }
    let mut bytes = Vec::new();
    fs::File::open(&source)
        .and_then(|file| file.take(limit + 1).read_to_end(&mut bytes))
        .map_err(|error| error.to_string())?;
    let original = source.file_name().and_then(|name| name.to_str());
    if name.is_none() || name == original {
        if let Ok(relative) = source.strip_prefix(root) {
            let path = relative_path(relative);
            entry(root, &path)?;
            validate_attachment(&extension, &bytes)?;
            return Ok(path);
        }
    }
    let filename = name
        .or(original)
        .ok_or("Choose an attachment with a Unicode name.")?;
    import_attachment(root, filename, &bytes, folder)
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

pub(crate) fn exact_entry(path: &Path) -> Result<fs::Metadata, String> {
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

/// Resolve a configured vault-relative path, creating missing components without
/// allowing symlinks or redirected paths in any existing component.
pub(crate) fn ensure_directory(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let mut path = directory(root, "")?;
    if relative.is_empty() {
        return Ok(path);
    }
    let parts: Vec<_> = relative.split('/').collect();
    for component in &parts {
        part(component)?;
    }
    for component in parts {
        path.push(component);
        match fs::symlink_metadata(&path) {
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                name(component)?;
                match fs::create_dir(&path) {
                    Ok(()) => {}
                    Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
                    Err(error) => return Err(error.to_string()),
                }
            }
            Err(error) => return Err(error.to_string()),
        }
        if !exact_entry(&path)?.is_dir() {
            return Err("Choose a folder inside this vault.".into());
        }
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
    if (folder && metadata.is_dir()) || (!folder && metadata.is_file()) {
        Ok(source)
    } else {
        Err("Choose an existing file or folder in this vault.".into())
    }
}

pub(crate) fn regular_file(root: &Path, relative: &str) -> Result<PathBuf, String> {
    managed_entry(root, relative, false)
}

/// Resolve the archive folder and retain the original file name, regardless of type.
pub(crate) fn prepare_archive<'a>(
    root: &Path,
    relative: &'a str,
    parent: &str,
) -> Result<&'a str, String> {
    let source = regular_file(root, relative)?;
    if parent.is_empty() {
        return Err("Choose an archive folder in Settings → Files and links first.".into());
    }
    let directory = ensure_directory(root, parent)?;
    if source.parent() == Some(directory.as_path()) {
        return Err("This file is already in the archive folder.".into());
    }
    Ok(relative.rsplit('/').next().expect("validated file path"))
}

pub fn attachment_file(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let (path, metadata) = entry(root, relative)?;
    if metadata.is_file() && image_extension(&path).is_some() {
        return Ok(path);
    }
    Err("Choose an existing supported vault attachment.".into())
}

pub fn relocate(
    root: &Path,
    relative: &str,
    parent: &str,
    value: &str,
    folder: bool,
) -> Result<(), String> {
    let source = managed_entry(root, relative, folder)?;
    let same_name = source.file_name().and_then(|name| name.to_str()) == Some(value);
    // Moving an existing entry does not impose new-name rules on its name.
    let destination = directory(root, parent)?.join(if same_name { value } else { name(value)? });
    if destination == source {
        return Ok(());
    }
    if folder && destination.starts_with(&source) {
        return Err("A folder cannot be moved into itself or one of its subfolders.".into());
    }
    if !folder && !same_name {
        if markdown_path(root, &source) {
            if !markdown_path(root, &destination) {
                return Err("A note name must end in .md or .markdown.".into());
            }
        } else if let Some(format) = crate::local_files::format(&source) {
            let same_extension = match (source.extension(), destination.extension()) {
                (Some(before), Some(after)) => before.eq_ignore_ascii_case(after),
                (None, None) => true,
                _ => false,
            };
            if !same_extension || crate::local_files::format(&destination) != Some(format) {
                return Err(
                    "Keep the original file extension and format when renaming a source file."
                        .into(),
                );
            }
        } else if image_extension(&source).is_some() {
            let ext = image_extension(&source);
            let next = image_extension(&destination);
            if ext != next {
                return Err(
                    "Keep the attachment’s original file extension when renaming it.".into(),
                );
            }
            if value.contains(['#', '[', ']']) {
                return Err("Choose an attachment name without # or brackets so it can be linked in Markdown.".into());
            }
        }
    }
    // A case-only rename on a case-insensitive volume may report the
    // original entry as the destination. Never overwrite another entry.
    if source.parent() == destination.parent()
        && fs::symlink_metadata(&destination).is_ok_and(|entry| !entry.is_symlink())
        && destination.canonicalize().ok().as_deref() == Some(source.as_path())
    {
        let temporary =
            source.with_file_name(format!(".writeback-rename-{}", uuid::Uuid::new_v4()));
        rename_new(&source, &temporary)?;
        if let Err(error) = rename_new(&temporary, &destination) {
            rename_new(&temporary, &source).map_err(|rollback| {
                format!(
                    "{error}; could not restore the original name ({rollback}). File is at {}",
                    temporary.display()
                )
            })?;
            return Err(error);
        }
        return Ok(());
    }
    rename_new(&source, &destination)
}

const TRASH_DIRECTORY: &str = ".trash";
const LEGACY_TRASH_DIRECTORY: &str = ".writeback-trash";

pub fn trash_directory(root: &Path) -> Result<PathBuf, String> {
    let root = directory(root, "")?;
    let recovery = root.join(TRASH_DIRECTORY);
    // Keep old recovery entries reachable until a vault starts using .trash.
    let recovery = match fs::symlink_metadata(&recovery) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            root.join(LEGACY_TRASH_DIRECTORY)
        }
        _ => recovery,
    };
    match fs::symlink_metadata(&recovery) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            Err("The vault trash is created when you first delete a vault item.".into())
        }
        Err(error) => Err(error.to_string()),
        Ok(_) if exact_entry(&recovery)?.is_dir() => Ok(recovery),
        Ok(_) => Err("The vault trash is not a folder.".into()),
    }
}

pub fn trash(root: &Path, relative: &str, folder: bool) -> Result<String, String> {
    let source = managed_entry(root, relative, folder)?;
    let recovery = root.join(TRASH_DIRECTORY);
    match fs::create_dir(&recovery) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error.to_string()),
    }
    if !exact_entry(&recovery)?.is_dir() {
        return Err("The recovery folder is unavailable.".into());
    }
    let filename = source.file_name().ok_or("Missing entry name.")?;
    let destination = recovery.join(filename);
    let destination = match fs::symlink_metadata(&destination) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            rename_new(&source, &destination)?;
            destination
        }
        Err(error) => return Err(error.to_string()),
        Ok(_) => {
            // Preserve the original name even when an older item has that name.
            let slot = recovery.join(uuid::Uuid::new_v4().to_string());
            fs::create_dir(&slot).map_err(|error| error.to_string())?;
            let destination = slot.join(filename);
            if let Err(error) = rename_new(&source, &destination) {
                let _ = fs::remove_dir(slot);
                return Err(error);
            }
            destination
        }
    };
    Ok(relative_path(
        destination.strip_prefix(root).unwrap_or(&destination),
    ))
}

pub fn trash_system(root: &Path, relative: &str, folder: bool) -> Result<(), String> {
    let source = managed_entry(root, relative, folder)?;
    crate::desktop_files::trash(&source)
        .map_err(|error| format!("Could not move this item to the system trash. {error}"))
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(crate) fn rename_new(source: &Path, destination: &Path) -> Result<(), String> {
    use rustix::fs::{renameat_with, RenameFlags, CWD};
    renameat_with(CWD, source, CWD, destination, RenameFlags::NOREPLACE)
        .map_err(|error| error.to_string())
}

#[cfg(target_os = "windows")]
pub(crate) fn rename_new(source: &Path, destination: &Path) -> Result<(), String> {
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

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AttachmentTimes {
    modified_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    created_ms: Option<u64>,
}

pub struct Index {
    pub notes: HashMap<String, PathBuf>,
    pub folders: Vec<String>,
    pub images: HashMap<String, ImageMatch>,
    pub attachments: Vec<String>,
    pub attachment_paths: Vec<String>,
    pub other_files: Vec<String>,
    pub(crate) attachment_times: HashMap<String, AttachmentTimes>,
}

/// Which files with unknown extensions hold text, kept between scans until they change.
pub type TextFiles = HashMap<PathBuf, (u64, Option<std::time::SystemTime>, bool)>;

pub fn index(root: &Path, max_bytes: u64) -> Index {
    index_with(root, max_bytes, &mut TextFiles::new())
}

pub fn index_with(root: &Path, max_bytes: u64, known: &mut TextFiles) -> Index {
    index_up_to(root, max_bytes, 40_000, known)
}

fn index_up_to(root: &Path, max_bytes: u64, limit: usize, known: &mut TextFiles) -> Index {
    let mut checked = TextFiles::new();
    let mut index = Index {
        notes: HashMap::new(),
        folders: Vec::new(),
        images: HashMap::new(),
        attachments: Vec::new(),
        attachment_paths: Vec::new(),
        other_files: Vec::new(),
        attachment_times: HashMap::new(),
    };
    if directory(root, "").is_err() {
        return index;
    }
    // Visit shallow folders first. In a tree over the limit, activity in one
    // deep folder must not push unrelated top-level files out of the index.
    let mut pending = VecDeque::from([(root.to_owned(), 1)]);
    let entries = std::iter::from_fn(|| {
        let (folder, depth) = pending.pop_front()?;
        let children: Vec<_> = WalkDir::new(folder)
            .follow_root_links(false)
            .min_depth(1)
            .max_depth(1)
            .sort_by_file_name()
            .into_iter()
            .filter_map(Result::ok)
            .filter(|entry| {
                entry
                    .file_name()
                    .to_str()
                    .is_some_and(|name| !name.starts_with('.'))
            })
            .collect();
        if depth < 32 {
            pending.extend(
                children
                    .iter()
                    .filter(|entry| entry.file_type().is_dir())
                    .map(|entry| (entry.path().to_owned(), depth + 1)),
            );
        }
        Some(children)
    })
    .flatten()
    .take(limit)
    .map(|entry| {
        let metadata = entry
            .file_type()
            .is_file()
            .then(|| entry.metadata().ok())
            .flatten();
        (entry, metadata)
    })
    .collect::<Vec<_>>();
    // Reading unknown files is the slow part of a first scan, so share it between threads.
    let unknown: Vec<_> = entries
        .iter()
        .filter_map(|(entry, metadata)| {
            let meta = metadata.as_ref()?;
            let path = entry.path();
            if meta.len() > max_bytes || previewable(path) || text_path(root, path) {
                return None;
            }
            let modified = meta.modified().ok();
            match known.get(path) {
                Some(&(len, time, text)) if len == meta.len() && time == modified => {
                    checked.insert(path.to_owned(), (len, time, text));
                    None
                }
                _ => Some((path, meta, modified)),
            }
        })
        .collect();
    let next = std::sync::atomic::AtomicUsize::new(0);
    let check = || {
        let mut found = Vec::new();
        while let Some(&(path, meta, modified)) =
            unknown.get(next.fetch_add(1, std::sync::atomic::Ordering::Relaxed))
        {
            let text = crate::text_encoding::is_text_file(path, meta, max_bytes);
            found.push((path.to_owned(), (meta.len(), modified, text)));
        }
        found
    };
    let threads = std::thread::available_parallelism().map_or(1, |n| n.get().min(8));
    if unknown.len() < 32 || threads == 1 {
        checked.extend(check());
    } else {
        std::thread::scope(|scope| {
            let workers: Vec<_> = (0..threads).map(|_| scope.spawn(check)).collect();
            for worker in workers {
                checked.extend(worker.join().unwrap_or_default());
            }
        });
    }
    drop(unknown);
    for (entry, metadata) in entries {
        if entry.file_type().is_dir() {
            if let Ok(path) = entry.path().strip_prefix(root) {
                index.folders.push(relative_path(path));
            }
        } else if entry.file_type().is_file() {
            let Ok(relative) = entry.path().strip_prefix(root) else {
                continue;
            };
            let path = relative_path(relative);
            if !path.split('/').all(|segment| part(segment).is_ok()) {
                continue;
            }
            let text = metadata
                .as_ref()
                .is_some_and(|meta| meta.len() <= max_bytes && !previewable(entry.path()))
                && (text_path(root, entry.path())
                    || checked.get(entry.path()).is_some_and(|&(_, _, text)| text));
            if text {
                index.notes.insert(id(entry.path()), entry.into_path());
                continue;
            }
            if let Some(metadata) = &metadata {
                let millis = |time: std::io::Result<std::time::SystemTime>| {
                    time.ok()?
                        .duration_since(std::time::UNIX_EPOCH)
                        .ok()
                        .map(|duration| duration.as_millis() as u64)
                };
                index.attachment_times.insert(
                    path.clone(),
                    AttachmentTimes {
                        modified_ms: millis(metadata.modified()).unwrap_or_default(),
                        created_ms: millis(metadata.created()),
                    },
                );
            }
            if let Some(extension) = image_extension(entry.path()) {
                if preview_limit(&extension)
                    .is_some_and(|limit| metadata.as_ref().is_some_and(|meta| meta.len() <= limit))
                {
                    index.attachments.push(path.clone());
                } else {
                    index.other_files.push(path.clone());
                }
                index.attachment_paths.push(path);
                if let Some(name) = entry.file_name().to_str() {
                    index
                        .images
                        .entry(name.to_owned())
                        .and_modify(|previous| *previous = ImageMatch::Ambiguous)
                        .or_insert_with(|| ImageMatch::Unique(entry.into_path()));
                }
            } else {
                index.other_files.push(path);
            }
        }
    }
    *known = checked;
    index
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workbook_saves_check_the_current_revision_and_only_replace_xlsx_files() {
        let parent = tempfile::tempdir().unwrap();
        let root = parent.path().canonicalize().unwrap();
        let path = root.join("Budget.xlsx");
        let old = b"PK\x03\x04original fixture";
        let next = b"PK\x03\x04updated fixture";
        fs::write(&path, old).unwrap();
        let revision = format!("{:x}", Sha256::digest(old));
        let index = index(&root, 0);
        assert_eq!(index.attachments, ["Budget.xlsx"]);
        assert_eq!(
            read_editable_file(&root, "Budget.xlsx").unwrap(),
            (old.to_vec(), revision.clone())
        );
        assert!(save_editable_file(&root, "Budget.xlsx", "wrong revision", next).is_err());
        assert!(save_editable_file(&root, "Budget.xlsx", &revision, b"not an xlsx").is_err());
        assert!(save_editable_file(&root, "../Budget.xlsx", &revision, next).is_err());
        assert_eq!(fs::read(&path).unwrap(), old);
        assert_eq!(
            save_editable_file(&root, "Budget.xlsx", &revision, next).unwrap(),
            format!("{:x}", Sha256::digest(next))
        );
        assert!(save_editable_file(&root, "Budget.xlsx", &revision, old).is_err());
        assert_eq!(fs::read(&path).unwrap(), next);
    }

    #[test]
    fn imports_new_copies_into_the_configured_folder_but_keeps_existing_files() {
        let parent = tempfile::tempdir().unwrap();
        let root = parent.path().canonicalize().unwrap().join("vault");
        fs::create_dir(&root).unwrap();
        let source = parent.path().join("Image.png");
        let png = b"\x89PNG\r\n\x1a\nfixture";
        fs::write(&source, png).unwrap();
        let folder = "Projects/Assets";
        assert_eq!(
            import_named_attachment_path(&root, &source, None, folder).unwrap(),
            "Projects/Assets/Image.png"
        );
        let already_in_vault = root.join("Projects/Assets/Image.png");
        assert_eq!(
            import_named_attachment_path(&root, &already_in_vault, None, "Other").unwrap(),
            "Projects/Assets/Image.png"
        );
        assert!(!root.join("Other").exists());
        assert_eq!(
            import_attachment(&root, "image.png", png, folder).unwrap(),
            "Projects/Assets/image 2.png"
        );
        assert_eq!(fs::read(&already_in_vault).unwrap(), png);
        assert!(import_attachment(&root, "image.png", png, "New/../Outside").is_err());
        assert!(!root.join("New").exists());
        assert!(import_attachment(&root, "image.png", png, "Projects/Assets/Image.png").is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(parent.path(), root.join("Redirect")).unwrap();
            assert!(import_attachment(&root, "image.png", png, "Redirect/Outside").is_err());
            assert!(!parent.path().join("Outside").exists());
        }
    }

    #[test]
    fn whiteboards_keep_their_suffix_when_numbered_and_save_like_workbooks() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let (old, next) = (b"<svg>old</svg>", b"<svg>next</svg>");
        let name = "Untitled whiteboard.board.svg";
        assert_eq!(import_attachment(&root, name, old, "").unwrap(), name);
        assert_eq!(
            import_attachment(&root, name, old, "").unwrap(),
            "Untitled whiteboard 2.board.svg"
        );
        let (_, revision) = read_editable_file(&root, name).unwrap();
        assert!(save_editable_file(&root, name, "wrong revision", next).is_err());
        assert!(save_editable_file(&root, name, &revision, b"not an svg").is_err());
        save_editable_file(&root, name, &revision, next).unwrap();
        assert_eq!(fs::read(root.join(name)).unwrap(), next);
        fs::write(root.join("Chart.svg"), old).unwrap();
        assert!(read_editable_file(&root, "Chart.svg").is_err());
    }

    #[test]
    fn imports_with_unique_names_and_lists_attachments_downloaded_directly() {
        let parent = tempfile::tempdir().unwrap();
        let root = parent.path().canonicalize().unwrap().join("vault");
        fs::create_dir_all(root.join("Downloads")).unwrap();
        fs::write(root.join("IMAGE.PNG"), b"original bytes").unwrap();
        let png = b"\x89PNG\r\n\x1a\nfixture";
        assert_eq!(
            import_attachment(&root, "image.png", png, "").unwrap(),
            "image 2.png"
        );
        assert_eq!(fs::read(root.join("IMAGE.PNG")).unwrap(), b"original bytes");
        assert!(import_attachment(&root, "../escape.png", png, "").is_err());
        assert!(import_attachment(&root, "invalid.png", b"not an image", "").is_err());
        assert!(import_attachment(&root, "unknown.exe", png, "").is_err());

        let source = parent.path().join("Report.pdf");
        fs::write(&source, b"%PDF-1.6\n").unwrap();
        assert_eq!(
            import_attachment_path(&root, &source).unwrap(),
            "Report.pdf"
        );
        assert_eq!(
            fs::read(&source).unwrap(),
            fs::read(root.join("Report.pdf")).unwrap()
        );
        let downloaded = root.join("Downloads/Chart #1.png");
        fs::write(&downloaded, png).unwrap();
        assert_eq!(
            import_attachment_path(&root, &downloaded).unwrap(),
            "Downloads/Chart #1.png"
        );
        assert!(!root.join("Chart #1.png").exists());
        let when = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_600_000_000);
        fs::File::options()
            .write(true)
            .open(&downloaded)
            .unwrap()
            .set_times(fs::FileTimes::new().set_modified(when))
            .unwrap();
        let catalog = index(&root, 0);
        assert!(catalog
            .attachments
            .iter()
            .any(|path| path == "Downloads/Chart #1.png"));
        let times = &catalog.attachment_times["Downloads/Chart #1.png"];
        assert_eq!(times.modified_ms, 1_600_000_000_000);
        assert_eq!(
            read_image(&root, &root.join("Downloads"), "/image 2.png", None).unwrap(),
            png
        );
    }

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
        assert_eq!(removed, ".trash/Notes");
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
    fn vault_trash_keeps_collisions_and_leaves_legacy_entries_untouched() {
        let parent = tempfile::tempdir().unwrap();
        let root = parent.path().canonicalize().unwrap();
        let old = root.join(".writeback-trash");
        fs::create_dir(&old).unwrap();
        fs::write(old.join("Old.md"), "previously trashed").unwrap();
        assert_eq!(trash_directory(&root).unwrap(), old);
        fs::write(root.join("Note.md"), "first").unwrap();
        let first = trash(&root, "Note.md", false).unwrap();
        fs::write(root.join("Note.md"), "second").unwrap();
        let second = trash(&root, "Note.md", false).unwrap();
        assert_eq!(first, ".trash/Note.md");
        assert!(second.starts_with(".trash/") && second.ends_with("/Note.md"));
        assert_ne!(first, second);
        assert_eq!(fs::read_to_string(root.join(first)).unwrap(), "first");
        assert_eq!(fs::read_to_string(root.join(second)).unwrap(), "second");
        assert_eq!(trash_directory(&root).unwrap(), root.join(".trash"));
        assert_eq!(
            fs::read_to_string(old.join("Old.md")).unwrap(),
            "previously trashed"
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn system_trash_moves_a_note_and_folder_to_isolated_linux_trash() {
        // GLib caches XDG_DATA_HOME. Use a separate process rather than change
        // the environment of the test runner or touch the user's trash.
        const CHILD: &str = "WRITEBACK_TEST_SYSTEM_TRASH_CHILD";
        if std::env::var_os(CHILD).is_some() {
            let data = PathBuf::from(
                std::env::var_os("XDG_DATA_HOME").expect("isolated Trash data directory"),
            );
            let scratch = tempfile::tempdir_in(&data).unwrap();
            let root = scratch.path().canonicalize().unwrap();
            fs::write(root.join("Note.md"), "note contents").unwrap();
            fs::create_dir(root.join("Folder")).unwrap();
            fs::write(root.join("Folder/Child.md"), "child contents").unwrap();
            let blocked = data.join("Trash");
            fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&blocked)
                .unwrap();
            assert!(trash_system(&root, "Note.md", false).is_err());
            assert_eq!(
                fs::read_to_string(root.join("Note.md")).unwrap(),
                "note contents"
            );
            assert!(!root.join(".trash").exists());
            fs::remove_file(blocked).unwrap();
            trash_system(&root, "Note.md", false).unwrap();
            trash_system(&root, "Folder", true).unwrap();
            assert!(!root.join("Note.md").exists());
            assert!(!root.join("Folder").exists());
            assert!(!root.join(".trash").exists());
            return;
        }
        let scratch = tempfile::tempdir().unwrap();
        let path = scratch.path().canonicalize().unwrap();
        let out = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "vault::tests::system_trash_moves_a_note_and_folder_to_isolated_linux_trash",
                "--nocapture",
            ])
            .env(CHILD, "1")
            .env("HOME", &path)
            .env("XDG_DATA_HOME", &path)
            .env("GIO_USE_VFS", "local")
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}\n{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        let trash = path.join("Trash");
        assert_eq!(
            fs::read_to_string(trash.join("files/Note.md")).unwrap(),
            "note contents"
        );
        assert_eq!(
            fs::read_to_string(trash.join("files/Folder/Child.md")).unwrap(),
            "child contents"
        );
        assert!(trash.join("info/Note.md.trashinfo").is_file());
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
        assert!(trash_system(&root, "", true).is_err());
        assert!(trash_system(&root, "../Note.md", false).is_err());
        assert!(relocate(&root, "Note.md", "", "Note.png", false).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(parent.path(), root.join("redirect")).unwrap();
            std::os::unix::fs::symlink(parent.path(), root.join(".trash")).unwrap();
            assert!(create_folder(&root, "redirect", "outside").is_err());
            assert!(relocate(&root, "redirect", "", "Moved", true).is_err());
            assert!(trash_system(&root, "redirect", true).is_err());
            assert!(trash(&root, "Note.md", false).is_err());
        }
        assert_eq!(fs::read(root.join("Note.md")).unwrap(), b"Inside");
    }

    #[test]
    fn a_growing_deep_folder_does_not_displace_shallow_files_at_the_limit() {
        let vault = tempfile::tempdir().unwrap();
        let busy = vault.path().join("Busy/Deep");
        fs::create_dir_all(&busy).unwrap();
        fs::create_dir(vault.path().join("Quiet")).unwrap();
        fs::write(vault.path().join("Quiet/Photo.png"), "image").unwrap();
        fs::write(vault.path().join("Zebra.md"), "note").unwrap();
        for i in 0..20 {
            fs::write(busy.join(format!("{i}.md")), "log").unwrap();
            let index = index_up_to(vault.path(), 1024, 8, &mut TextFiles::new());
            assert!(index
                .notes
                .contains_key(&id(&vault.path().join("Zebra.md"))));
            assert_eq!(index.attachments, ["Quiet/Photo.png"]);
        }
    }

    #[test]
    fn wiki_images_use_nearby_files_then_a_unique_visible_attachment() {
        let parent = tempfile::tempdir().unwrap();
        let root = parent.path().canonicalize().unwrap();
        let notes = root.join("Notes");
        let attachments = root.join("Attachments");
        fs::create_dir(&notes).unwrap();
        fs::create_dir(&attachments).unwrap();
        fs::create_dir(root.join(".hidden")).unwrap();
        let distant = b"\x89PNG\r\n\x1a\nattachment";
        let local = b"\x89PNG\r\n\x1a\nlocal";
        let top = b"\x89PNG\r\n\x1a\nroot";
        fs::write(attachments.join("Plan.png"), distant).unwrap();
        fs::write(root.join(".hidden/Plan.png"), local).unwrap();
        let lookup = || index(&root, 1024).images.get("Plan.png").cloned();
        assert_eq!(
            read_image(&root, &notes, "Plan.png", lookup()).unwrap(),
            distant
        );
        assert!(read_image(&root, &notes, "Plan.png", None).is_err());
        assert_eq!(
            read_image(&root, &notes, "Attachments/Plan.png", None).unwrap(),
            distant
        );
        assert!(read_image(&root, &notes, "Wrong path/Plan.png", lookup()).is_err());
        fs::write(root.join("Plan.png"), top).unwrap();
        assert_eq!(
            read_image(&root, &notes, "Plan.png", lookup()).unwrap(),
            top
        );
        fs::write(notes.join("Plan.png"), local).unwrap();
        assert_eq!(
            read_image(&root, &notes, "Plan.png", lookup()).unwrap(),
            local
        );
        fs::remove_file(root.join("Plan.png")).unwrap();
        fs::remove_file(notes.join("Plan.png")).unwrap();
        fs::create_dir(root.join("Other")).unwrap();
        fs::write(root.join("Other/Plan.png"), top).unwrap();
        assert!(read_image(&root, &notes, "Plan.png", lookup())
            .unwrap_err()
            .contains("More than one attachment"));
        let stale = Some(ImageMatch::Unique(attachments.join("Plan.png")));
        fs::remove_file(attachments.join("Plan.png")).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(root.join("Other/Plan.png"), attachments.join("Plan.png"))
            .unwrap();
        assert!(read_image(&root, &notes, "Plan.png", stale).is_err());
    }

    #[test]
    fn document_and_media_attachments_are_indexed_and_checked() {
        let parent = tempfile::tempdir().unwrap();
        let root = parent.path().canonicalize().unwrap();
        fs::create_dir(root.join("Media")).unwrap();
        let files: [(&str, &[u8]); 4] = [
            ("Book.pdf", b"%PDF-1.4\n"),
            ("Tone.wav", b"RIFF1234WAVE"),
            ("Clip.webm", b"\x1a\x45\xdf\xa3"),
            ("Map.canvas", br#"{"nodes":[]}"#),
        ];
        for (name, bytes) in files {
            fs::write(root.join("Media").join(name), bytes).unwrap();
        }
        let catalog = index(&root, 1024);
        for (name, bytes) in files {
            assert_eq!(
                read_image(&root, &root, name, catalog.images.get(name).cloned()).unwrap(),
                bytes
            );
        }
        fs::write(root.join("Bad.pdf"), b"Not a PDF").unwrap();
        fs::File::create(root.join("Huge.wav"))
            .unwrap()
            .set_len(MAX_MEDIA_BYTES + 1)
            .unwrap();
        assert!(read_image(&root, &root, "Bad.pdf", None).is_err());
        assert!(read_image(&root, &root, "Huge.wav", None).is_err());
    }

    #[test]
    fn svg_attachments_are_indexed_and_document_types_are_rejected() {
        let parent = tempfile::tempdir().unwrap();
        let root = parent.path().canonicalize().unwrap();
        fs::create_dir(root.join("Assets")).unwrap();
        let svg = br#"<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>"#;
        fs::write(root.join("Assets/Chart.svg"), svg).unwrap();
        let indexed = index(&root, 1024).images.remove("Chart.svg");
        assert_eq!(read_image(&root, &root, "Chart.svg", indexed).unwrap(), svg);
        fs::write(root.join("Unsafe.svg"), b"<!DOCTYPE svg><svg/>").unwrap();
        assert!(read_image(&root, &root, "Unsafe.svg", None).is_err());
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
            assert_eq!(read_image(&root, &notes, path, None).unwrap(), image);
        }
        for path in [
            "../../outside.png",
            "../bad.png",
            "/bad.png",
            "//host/share.png",
            "C:/outside.png",
        ] {
            assert!(read_image(&root, &notes, path, None).is_err());
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(parent.path().join("outside.png"), root.join("link.png"))
                .unwrap();
            assert!(read_image(&root, &notes, "link.png", None).is_err());
        }
    }
}
