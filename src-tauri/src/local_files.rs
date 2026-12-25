use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::OnceLock,
};

#[derive(Deserialize)]
struct Format {
    extensions: Vec<String>,
    #[serde(default)]
    filenames: Vec<String>,
}

#[derive(Default)]
struct Formats {
    extensions: HashMap<String, String>,
    filenames: HashMap<String, String>,
}

pub fn format(path: &Path) -> Option<&'static str> {
    static FORMATS: OnceLock<Formats> = OnceLock::new();
    let formats = FORMATS.get_or_init(|| {
        let manifest: HashMap<String, Format> =
            serde_json::from_str(include_str!("../../src/source-formats.json"))
                .expect("valid bundled source format manifest");
        let mut formats = Formats::default();
        for (kind, format) in manifest {
            formats
                .extensions
                .extend(format.extensions.into_iter().map(|ext| (ext, kind.clone())));
            formats.filenames.extend(
                format
                    .filenames
                    .into_iter()
                    .map(|name| (name, kind.clone())),
            );
        }
        formats
    });
    let name = path.file_name()?.to_str()?.to_ascii_lowercase();
    formats
        .filenames
        .get(&name)
        .or_else(|| {
            let ext = path.extension()?.to_str()?.to_ascii_lowercase();
            formats.extensions.get(&ext)
        })
        .map(String::as_str)
}

pub fn supported(path: &Path) -> bool {
    format(path).is_some()
}

pub fn resolve(path: &str, base: &Path, home: &Path) -> PathBuf {
    let path = Path::new(path);
    if path == Path::new("~") {
        home.to_owned()
    } else if let Ok(rest) = path.strip_prefix("~") {
        home.join(rest)
    } else {
        base.join(path)
    }
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Entry {
    name: String,
    folder: bool,
    supported: bool,
}

#[derive(Serialize)]
pub struct Listing {
    /// The folder unprefixed paths are relative to, for display.
    pub base: String,
    pub entries: Vec<Entry>,
}

/// Shortens paths inside the home folder to `~`.
pub fn display(path: &Path, home: &Path) -> String {
    match path.strip_prefix(home) {
        Ok(rest) if rest.as_os_str().is_empty() => "~".into(),
        Ok(rest) => Path::new("~").join(rest).display().to_string(),
        Err(_) => path.display().to_string(),
    }
}

/// Every direct child, hidden ones included, with folders first.
pub fn list(folder: &Path) -> std::io::Result<Vec<Entry>> {
    let mut entries: Vec<_> = std::fs::read_dir(folder)?
        .filter_map(std::result::Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let kind = entry.file_type().ok()?;
            let folder = kind.is_dir() || (kind.is_symlink() && entry.path().is_dir());
            let path = entry.path();
            let supported = folder
                || supported(&path)
                || !crate::vault::previewable(&path)
                    && std::fs::metadata(&path).is_ok_and(|metadata| {
                        crate::text_encoding::is_text_file(
                            &path,
                            &metadata,
                            crate::workspace::MAX_BYTES as u64,
                        )
                    });
            Some(Entry {
                name,
                folder,
                supported,
            })
        })
        .collect();
    entries.sort_by_cached_key(|e| (!e.folder, e.name.to_lowercase(), e.name.clone()));
    Ok(entries)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn resolves_home_and_relative_paths() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let base = home.join("notes");
        fs::create_dir(&base).unwrap();
        let file = home.join("Test File.md");
        fs::write(&file, "test").unwrap();
        for path in ["../Test File.md", "~/Test File.md", file.to_str().unwrap()] {
            assert_eq!(
                resolve(path, &base, home).canonicalize().unwrap(),
                file.canonicalize().unwrap()
            );
        }
        assert_eq!(resolve("./New.md", &base, home), base.join("New.md"));
    }

    #[test]
    fn lists_direct_children_with_folders_first() {
        let tmp = tempfile::tempdir().unwrap();
        for folder in ["zeta", ".hidden", "Alpha"] {
            fs::create_dir(tmp.path().join(folder)).unwrap();
        }
        for file in ["b.md", "A.pdf", ".env", "zeta/nested.md"] {
            fs::write(tmp.path().join(file), "").unwrap();
        }
        let entries = list(tmp.path()).unwrap();
        let names: Vec<_> = entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, [".hidden", "Alpha", "zeta", ".env", "A.pdf", "b.md"]);
        assert!(entries[..3].iter().all(|e| e.folder && e.supported));
        assert!(!entries[4].supported && entries[5].supported);
        fs::write(tmp.path().join("Notes.custom"), "plain").unwrap();
        fs::write(tmp.path().join("Data.custom"), [0, 1, 2, 255]).unwrap();
        let entries = list(tmp.path()).unwrap();
        let supported = |name| entries.iter().find(|e| e.name == name).unwrap().supported;
        assert!(supported("Notes.custom") && !supported("Data.custom"));
        assert!(list(&tmp.path().join("missing")).is_err());
    }

    #[test]
    fn shortens_only_paths_inside_home() {
        let home = Path::new("/home/me");
        assert_eq!(display(home, home), "~");
        assert_eq!(
            display(&home.join("Notes"), home),
            Path::new("~").join("Notes").display().to_string()
        );
        assert_eq!(display(Path::new("/home/meg"), home), "/home/meg");
    }
}
