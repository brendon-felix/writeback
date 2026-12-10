use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};
use uuid::Uuid;

const MAX_BYTES: usize = 2 * 1024 * 1024;
const FIXTURES: &[(&str, &str)] = &[
    ("welcome", include_str!("../../fixtures/welcome.md")),
    ("course", include_str!("../../fixtures/course.md")),
    ("concurrency", include_str!("../../fixtures/concurrency.md")),
    ("project", include_str!("../../fixtures/project.md")),
];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    id: String,
    title: String,
    group: &'static str,
    modified_ms: u64,
}

#[derive(Debug, Serialize)]
pub struct Note {
    pub summary: Summary,
    pub text: String,
    pub revision: String,
}

pub struct Workspace {
    root: PathBuf,
}

type Result<T> = std::result::Result<T, String>;

fn io(error: impl std::fmt::Display) -> String {
    error.to_string()
}

impl Workspace {
    pub fn open(root: PathBuf) -> Result<Self> {
        fs::create_dir_all(root.join("Capture")).map_err(io)?;
        fs::create_dir_all(root.join("Workspace")).map_err(io)?;
        let ws = Self { root };
        for &(id, text) in FIXTURES {
            let path = ws.path(id)?;
            if !path.exists() {
                write_file(&path, text, false)?;
            }
        }
        Ok(ws)
    }

    fn path(&self, id: &str) -> Result<PathBuf> {
        if FIXTURES.iter().any(|(name, _)| *name == id) {
            return Ok(self.root.join("Workspace").join(format!("{id}.md")));
        }
        if let Some(token) = id.strip_prefix("capture-") {
            if Uuid::parse_str(token).is_ok_and(|u| u.hyphenated().to_string() == token) {
                return Ok(self.root.join("Capture").join(format!("{id}.md")));
            }
        }
        Err("Unknown note ID.".into())
    }

    pub fn list(&self) -> Result<Vec<Summary>> {
        let mut cards = Vec::new();
        for &(id, _) in FIXTURES {
            cards.push(self.read(id)?.summary);
        }
        let mut captures = Vec::new();
        for entry in fs::read_dir(self.root.join("Capture")).map_err(io)? {
            let entry = entry.map_err(io)?;
            if !entry.file_type().map_err(io)?.is_file()
                || entry.path().extension().is_none_or(|e| e != "md")
            {
                continue;
            }
            if let Some(id) = entry.path().file_stem().and_then(|name| name.to_str()) {
                if id.starts_with("capture-") && self.path(id).is_ok() {
                    captures.push(self.read(id)?.summary);
                }
            }
        }
        captures.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms).then(a.id.cmp(&b.id)));
        cards.extend(captures);
        Ok(cards)
    }

    pub fn read(&self, id: &str) -> Result<Note> {
        let path = self.path(id)?;
        let metadata = fs::symlink_metadata(&path).map_err(io)?;
        if !metadata.is_file() || metadata.len() > MAX_BYTES as u64 {
            return Err("This note is not a regular Markdown file or exceeds 2 MiB.".into());
        }
        let text = fs::read_to_string(path).map_err(io)?;
        let capture = id.starts_with("capture-");
        let title = text
            .lines()
            .find_map(|line| {
                let line = line.trim();
                if capture {
                    let line = line.trim_start_matches('#').trim_start();
                    (!line.is_empty()).then_some(line)
                } else {
                    line.strip_prefix("# ").filter(|s| !s.is_empty())
                }
            })
            .unwrap_or(if capture { "Untitled capture" } else { id });
        let modified_ms = metadata
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |duration| duration.as_millis() as u64);
        Ok(Note {
            summary: Summary {
                id: id.into(),
                title: title.chars().take(82).collect(),
                group: if capture { "Capture" } else { "Workspace" },
                modified_ms,
            },
            revision: revision(&text),
            text,
        })
    }

    pub fn save(&self, id: &str, text: &str, expected: &str) -> Result<Note> {
        let current = self.read(id)?;
        if current.revision != expected {
            return Err("This note changed on disk. Your edits have not replaced it.".into());
        }
        if current.text != text {
            write_file(&self.path(id)?, text, true)?;
        }
        self.read(id)
    }

    pub fn capture(&self, text: &str) -> Result<Note> {
        if text.trim().is_empty() {
            return Err("Write something to capture first.".into());
        }
        let id = format!("capture-{}", Uuid::new_v4());
        write_file(&self.path(&id)?, text, false)?;
        self.read(&id)
    }
}

fn revision(text: &str) -> String {
    format!("{:x}", Sha256::digest(text.as_bytes()))
}

fn write_file(path: &Path, text: &str, replace: bool) -> Result<()> {
    if text.len() > MAX_BYTES {
        return Err("A note cannot exceed 2 MiB in this preview.".into());
    }
    let dir = path
        .parent()
        .ok_or_else(|| "Missing note directory.".to_string())?;
    let mut temporary = tempfile::NamedTempFile::new_in(dir).map_err(io)?;
    temporary.write_all(text.as_bytes()).map_err(io)?;
    temporary.as_file().sync_all().map_err(io)?;
    if replace {
        temporary.persist(path).map_err(io)?;
    } else {
        temporary.persist_noclobber(path).map_err(io)?;
    }
    // Sync the renamed directory entry where supported. The rename is already
    // committed, so a filesystem that rejects directory fsync must not prompt a retry.
    #[cfg(unix)]
    let _ = fs::File::open(dir).and_then(|file| file.sync_all());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capture_persists_exact_bytes_and_reopens() {
        let root = tempfile::tempdir().unwrap();
        let ws = Workspace::open(root.path().into()).unwrap();
        let content = "Quick thought 👋\r\n\r\n**keep bytes**  ";
        let note = ws.capture(content).unwrap();
        let id = note.summary.id;
        let reopened = Workspace::open(root.path().into()).unwrap();
        assert_eq!(reopened.read(&id).unwrap().text, content);
        assert_eq!(
            reopened.list().unwrap().last().unwrap().title,
            "Quick thought 👋"
        );
        assert!(reopened.capture(" \n").is_err());
    }

    #[test]
    fn rejects_stale_saves_and_unknown_paths() {
        let root = tempfile::tempdir().unwrap();
        let ws = Workspace::open(root.path().into()).unwrap();
        let original = ws.read("project").unwrap();
        let updated = ws
            .save("project", "# New title", &original.revision)
            .unwrap();
        assert_ne!(original.revision, updated.revision);
        assert!(ws
            .save("project", "overwritten", &original.revision)
            .is_err());
        assert_eq!(ws.read("project").unwrap().text, "# New title");
        for id in ["../project", "capture-../other", "/tmp/note", "unknown"] {
            assert!(ws.read(id).is_err());
        }
    }
}
