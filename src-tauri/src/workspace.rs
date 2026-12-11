use crate::local_files;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::{Read, Write},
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
    #[serde(skip_serializing_if = "Option::is_none")]
    path: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Note {
    pub summary: Summary,
    pub text: String,
    pub revision: String,
}

#[derive(Clone)]
pub struct Workspace {
    root: PathBuf,
    external: HashMap<String, PathBuf>,
    pub search_folder: Option<PathBuf>,
}

type Result<T> = std::result::Result<T, String>;

fn io(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn canonical_uuid(token: &str) -> bool {
    Uuid::parse_str(token).is_ok_and(|uuid| uuid.hyphenated().to_string() == token)
}

fn note_number(id: &str) -> Option<u64> {
    let (number, token) = id.strip_prefix("note-")?.split_once('-')?;
    let parsed: u64 = number.parse().ok()?;
    (parsed > 0 && parsed.to_string() == number && canonical_uuid(token)).then_some(parsed)
}

impl Workspace {
    pub fn open(root: PathBuf) -> Result<Self> {
        fs::create_dir_all(root.join("Capture")).map_err(io)?;
        fs::create_dir_all(root.join("Workspace")).map_err(io)?;
        let ws = Self {
            root,
            external: HashMap::new(),
            search_folder: None,
        };
        for &(id, text) in FIXTURES {
            let path = ws.path(id)?;
            if !path.exists() {
                write_file(&path, text, false)?;
            }
        }
        Ok(ws)
    }

    pub fn path(&self, id: &str) -> Result<PathBuf> {
        if let Some(path) = self.external.get(id) {
            return Ok(path.clone());
        }
        if FIXTURES.iter().any(|(name, _)| *name == id) || note_number(id).is_some() {
            return Ok(self.root.join("Workspace").join(format!("{id}.md")));
        }
        if let Some(token) = id.strip_prefix("capture-") {
            if canonical_uuid(token) {
                return Ok(self.root.join("Capture").join(format!("{id}.md")));
            }
        }
        Err("Unknown note ID.".into())
    }

    fn managed_ids(&self, directory: &str, accept: impl Fn(&str) -> bool) -> Result<Vec<String>> {
        let mut ids = Vec::new();
        for entry in fs::read_dir(self.root.join(directory)).map_err(io)? {
            let entry = entry.map_err(io)?;
            if !entry.file_type().map_err(io)?.is_file()
                || entry.path().extension().is_none_or(|e| e != "md")
            {
                continue;
            }
            if let Some(id) = entry.path().file_stem().and_then(|name| name.to_str()) {
                if accept(id) {
                    ids.push(id.to_owned());
                }
            }
        }
        Ok(ids)
    }

    fn note_ids(&self) -> Result<Vec<String>> {
        self.managed_ids("Workspace", |id| note_number(id).is_some())
    }

    fn capture_ids(&self) -> Result<Vec<String>> {
        self.managed_ids("Capture", |id| {
            id.strip_prefix("capture-").is_some_and(canonical_uuid)
        })
    }

    pub fn list(&self) -> Result<Vec<Summary>> {
        let mut cards = Vec::new();
        for &(id, _) in FIXTURES {
            cards.push(self.read(id)?.summary);
        }
        let mut new_notes = self.note_ids()?;
        new_notes.extend(self.capture_ids()?);
        let mut notes = new_notes
            .iter()
            .map(|id| self.read(id).map(|note| note.summary))
            .collect::<Result<Vec<_>>>()?;
        notes.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms).then(a.id.cmp(&b.id)));
        cards.extend(notes);
        cards.extend(
            self.external
                .keys()
                .filter_map(|id| self.read(id).ok().map(|n| n.summary)),
        );
        Ok(cards)
    }

    pub(crate) fn search(
        &self,
        query: &str,
        drafts: &HashMap<String, String>,
    ) -> Result<crate::search::Results> {
        let mut ids: Vec<_> = FIXTURES.iter().map(|(id, _)| id.to_string()).collect();
        let mut managed = self.note_ids()?;
        managed.extend(self.capture_ids()?);
        managed.sort();
        ids.extend(managed);
        let mut external: Vec<_> = self.external.keys().cloned().collect();
        external.sort();
        ids.extend(external);
        Ok(crate::search::matches(
            query,
            ids.into_iter().filter_map(|id| {
                let note = self.read(&id).ok()?;
                let Summary {
                    id, title, group, ..
                } = note.summary;
                let text = drafts
                    .get(&id)
                    .filter(|text| text.len() <= MAX_BYTES)
                    .cloned()
                    .unwrap_or(note.text);
                Some(crate::search::Document {
                    id,
                    title,
                    group,
                    text,
                })
            }),
        ))
    }

    pub fn open_file(&mut self, path: &Path) -> Result<Note> {
        let path = path.canonicalize().map_err(io)?;
        if !local_files::supported(&path) {
            return Err("Choose a Markdown (.md, .markdown) or plain text (.txt) file.".into());
        }
        if let Some(id) = self
            .external
            .iter()
            .find_map(|(id, p)| (p == &path).then_some(id))
        {
            return self.read(id);
        }
        // If a file is already a managed note, use its existing tab and revision.
        if let Ok(root) = self.root.canonicalize() {
            if let Some(id) = path.file_stem().and_then(|name| name.to_str()) {
                if path.starts_with(root)
                    && self
                        .path(id)
                        .ok()
                        .and_then(|p| p.canonicalize().ok())
                        .as_ref()
                        == Some(&path)
                {
                    return self.read(id);
                }
            }
        }
        let id = format!("file-{}", Uuid::new_v4());
        self.external.insert(id.clone(), path);
        let note = self.read(&id);
        if note.is_err() {
            self.external.remove(&id);
        }
        note
    }

    pub fn read(&self, id: &str) -> Result<Note> {
        let path = self.path(id)?;
        let metadata = fs::symlink_metadata(&path).map_err(io)?;
        if !metadata.is_file() || metadata.len() > MAX_BYTES as u64 {
            return Err("This note is not a regular Markdown file or exceeds 2 MiB.".into());
        }
        let mut text = String::new();
        fs::File::open(&path)
            .map_err(io)?
            .take(MAX_BYTES as u64 + 1)
            .read_to_string(&mut text)
            .map_err(io)?;
        if text.len() > MAX_BYTES || text.contains('\0') {
            return Err("Choose a UTF-8 text file smaller than 2 MiB.".into());
        }
        let external = self.external.contains_key(id);
        let capture = id.starts_with("capture-");
        let number = note_number(id);
        let heading = || {
            text.lines()
                .find_map(|line| line.trim().strip_prefix("# ").filter(|s| !s.is_empty()))
        };
        let first_line = || {
            text.lines()
                .map(|line| line.trim().trim_start_matches('#').trim_start())
                .find(|line| !line.is_empty())
        };
        let title: String = if capture {
            first_line()
                .unwrap_or("Untitled capture")
                .chars()
                .take(82)
                .collect()
        } else if let Some(title) = heading().or_else(|| number.and_then(|_| first_line())) {
            title.chars().take(82).collect()
        } else {
            match number {
                Some(1) => "Untitled".into(),
                Some(number) => format!("Untitled {number}"),
                None => id.into(),
            }
        };
        let modified_ms = metadata
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |duration| duration.as_millis() as u64);
        Ok(Note {
            summary: Summary {
                id: id.into(),
                title: if external {
                    path.file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .into_owned()
                } else {
                    title
                },
                group: if external {
                    "Files"
                } else if capture {
                    "Capture"
                } else {
                    "Workspace"
                },
                path: external.then(|| path.to_string_lossy().into_owned()),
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
            if self.external.contains_key(id) {
                // Don't replace a file the user cannot open for writing.
                fs::OpenOptions::new()
                    .write(true)
                    .open(self.path(id)?)
                    .map_err(io)?;
            }
            write_file(&self.path(id)?, text, true)?;
        }
        self.read(id)
    }

    pub fn create_note(&self, text: &str) -> Result<Note> {
        if text.contains('\0') {
            return Err("A note cannot contain NUL characters.".into());
        }
        let number = self
            .note_ids()?
            .iter()
            .filter_map(|id| note_number(id))
            .max()
            .unwrap_or(0)
            .checked_add(1)
            .ok_or("No more note numbers are available.")?;
        let id = format!("note-{number}-{}", Uuid::new_v4());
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
    if replace {
        temporary
            .as_file()
            .set_permissions(fs::metadata(path).map_err(io)?.permissions())
            .map_err(io)?;
    }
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
    fn legacy_captures_remain_readable_without_the_capture_feature() {
        let root = tempfile::tempdir().unwrap();
        let ws = Workspace::open(root.path().into()).unwrap();
        let content = "Quick thought 👋\r\n\r\n**keep bytes**  ";
        let id = format!("capture-{}", Uuid::new_v4());
        fs::write(ws.path(&id).unwrap(), content).unwrap();
        let reopened = Workspace::open(root.path().into()).unwrap();
        assert_eq!(reopened.read(&id).unwrap().text, content);
        assert_eq!(
            reopened.list().unwrap().last().unwrap().title,
            "Quick thought 👋"
        );
    }

    #[test]
    fn creates_distinct_blank_notes_and_reopens_their_saved_markdown() {
        let root = tempfile::tempdir().unwrap();
        let ws = Workspace::open(root.path().into()).unwrap();
        let first = ws.create_note("").unwrap();
        let second = ws.create_note("").unwrap();
        assert_eq!(first.summary.title, "Untitled");
        assert_eq!(second.summary.title, "Untitled 2");
        assert_eq!(first.summary.group, "Workspace");
        assert_eq!(fs::read(ws.path(&first.summary.id).unwrap()).unwrap(), b"");
        assert_ne!(first.summary.id, second.summary.id);
        let body = "# A new note\n\nSome work.\n";
        ws.save(&first.summary.id, body, &first.revision).unwrap();
        let reopened = Workspace::open(root.path().into()).unwrap();
        assert_eq!(reopened.read(&first.summary.id).unwrap().text, body);
        let notes = reopened.list().unwrap();
        assert!(notes
            .iter()
            .any(|note| note.id == first.summary.id && note.title == "A new note"));
        assert!(notes.iter().any(|note| note.id == second.summary.id));
    }

    #[test]
    fn local_files_open_in_place_and_share_revisions() {
        let root = tempfile::tempdir().unwrap();
        let mut ws = Workspace::open(root.path().join("preview")).unwrap();
        let file = root.path().join("Notes.txt");
        fs::write(&file, "Original").unwrap();
        let note = ws.open_file(&file).unwrap();
        let id = note.summary.id;
        assert_eq!(
            ws.open_file(&root.path().join("./Notes.txt"))
                .unwrap()
                .summary
                .id,
            id
        );
        assert_eq!(note.summary.group, "Files");
        ws.save(&id, "Changed", &note.revision).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "Changed");
        assert!(ws.save(&id, "Stale", &note.revision).is_err());
        assert!(ws.open_file(root.path()).is_err());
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
