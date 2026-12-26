use crate::{
    local_files, text_encoding,
    vault::{self, Selection},
};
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

pub(crate) const MAX_BYTES: usize = 2 * 1024 * 1024;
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
    created_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    path: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Note {
    pub summary: Summary,
    pub text: String,
    pub revision: String,
}

#[derive(Serialize)]
pub(crate) struct LinkUpdate {
    pub id: String,
    pub previous: String,
    pub revision: String,
    pub changes: Vec<LinkChange>,
}

#[derive(Serialize)]
pub(crate) struct LinkChange {
    pub from: usize,
    pub to: usize,
    pub insert: String,
}

#[derive(Clone)]
pub struct Workspace {
    root: PathBuf,
    settings: Option<PathBuf>,
    selection: Selection,
    vault_files: HashMap<String, PathBuf>,
    vault_images: std::sync::Arc<HashMap<String, vault::ImageMatch>>,
    pub(crate) vault_attachments: Vec<String>,
    pub(crate) vault_other_files: Vec<String>,
    pub(crate) vault_attachment_times: std::sync::Arc<HashMap<String, vault::AttachmentTimes>>,
    external: HashMap<String, PathBuf>,
    text_files: vault::TextFiles,
    /// Changes whenever the index might, so a scan made without the lock knows if it is out of date.
    generation: u64,
    /// Encodings of files as last saved here. An edit can change what detection would guess.
    saved_formats:
        std::sync::Arc<std::sync::Mutex<HashMap<PathBuf, (String, text_encoding::Format)>>>,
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
    fn empty(root: PathBuf, settings: Option<PathBuf>) -> Self {
        Self {
            root,
            settings,
            selection: Selection::None,
            vault_files: HashMap::new(),
            vault_images: Default::default(),
            vault_attachments: Vec::new(),
            vault_other_files: Vec::new(),
            vault_attachment_times: Default::default(),
            external: HashMap::new(),
            text_files: Default::default(),
            generation: 0,
            saved_formats: Default::default(),
        }
    }

    #[cfg(test)]
    pub fn open(root: PathBuf) -> Result<Self> {
        let mut ws = Self::empty(root, None);
        ws.select(Selection::Preview)?;
        Ok(ws)
    }

    pub fn load(data: &Path) -> Result<Self> {
        let settings = data.join("workspace.json");
        let mut ws = Self::empty(data.join("Preview workspace"), Some(settings.clone()));
        let selection = fs::read(&settings)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Selection>(&bytes).ok())
            .unwrap_or_default();
        if matches!(selection, Selection::Preview) {
            ws.prepare_preview()?;
            ws.selection = selection;
        } else if let Some(root) = selection.root() {
            // Never create a missing vault or silently follow a replacement symlink.
            if root.is_dir() && root.canonicalize().ok().as_deref() == Some(root) {
                let _ = crate::known_vaults::remember(data, root);
                ws.selection = selection;
            }
        }
        Ok(ws)
    }

    pub fn select(&mut self, selection: Selection) -> Result<vault::Info> {
        if self.selection != selection {
            if matches!(selection, Selection::Preview) {
                self.prepare_preview()?;
            }
            if let Some(settings) = &self.settings {
                fs::create_dir_all(settings.parent().ok_or("Missing settings directory.")?)
                    .map_err(io)?;
                let text = serde_json::to_string(&selection).map_err(io)?;
                write_file(settings, &text, settings.exists())?;
                if let (Some(data), Some(root)) = (settings.parent(), selection.root()) {
                    // Only the switcher needs this; opening must still succeed.
                    let _ = crate::known_vaults::remember(data, root);
                }
            }
            self.selection = selection;
            self.index_changed();
            self.vault_files.clear();
            self.vault_images = Default::default();
            self.vault_attachments.clear();
            self.vault_other_files.clear();
            self.vault_attachment_times = Default::default();
            self.external.clear();
        }
        Ok(self.info())
    }

    fn prepare_preview(&self) -> Result<()> {
        fs::create_dir_all(self.root.join("Capture")).map_err(io)?;
        fs::create_dir_all(self.root.join("Workspace")).map_err(io)?;
        for &(id, text) in FIXTURES {
            let path = self.root.join("Workspace").join(format!("{id}.md"));
            if !path.exists() {
                write_file(&path, text, false)?;
            }
        }
        Ok(())
    }

    pub fn info(&self) -> vault::Info {
        self.selection.info()
    }

    pub fn ai_credential_scope(&self) -> String {
        match &self.selection {
            vault::Selection::Folder { root } => format!("folder:{}", root.to_string_lossy()),
            vault::Selection::Preview => "preview".into(),
            vault::Selection::None => "none".into(),
        }
    }

    pub fn folder(&self) -> Option<&Path> {
        self.selection.root()
    }

    /// Call after changing files in the vault, or the index itself.
    pub fn index_changed(&mut self) {
        self.generation += 1;
    }

    /// Take the index a copy of this workspace scanned, unless something changed meanwhile.
    pub fn adopt_index(&mut self, scanned: Self, since: u64) -> bool {
        if self.generation != since {
            return false;
        }
        self.vault_files = scanned.vault_files;
        self.vault_images = scanned.vault_images;
        self.vault_attachments = scanned.vault_attachments;
        self.vault_other_files = scanned.vault_other_files;
        self.vault_attachment_times = scanned.vault_attachment_times;
        self.text_files = scanned.text_files;
        self.index_changed();
        true
    }

    pub fn generation(&self) -> u64 {
        self.generation
    }

    pub fn refresh_vault(&mut self) -> Vec<String> {
        self.index_changed();
        let Some(root) = self.folder().map(Path::to_owned) else {
            return Vec::new();
        };
        let index = vault::index_with(&root, MAX_BYTES as u64, &mut self.text_files);
        self.vault_files = index.notes;
        self.vault_images = index.images.into();
        self.vault_attachments = index.attachment_paths;
        self.vault_other_files = index.other_files;
        self.vault_attachment_times = index.attachment_times.into();
        index.folders
    }

    pub fn vault_image_match(&self, name: &str) -> Option<vault::ImageMatch> {
        self.vault_images.get(name).cloned()
    }

    pub fn path(&self, id: &str) -> Result<PathBuf> {
        if let Some(path) = self.external.get(id) {
            return Ok(path.clone());
        }
        if let Some(path) = self.vault_files.get(id) {
            if path.canonicalize().ok().as_deref() == Some(path.as_path()) {
                return Ok(path.clone());
            }
            return Err("This vault note moved, disappeared, or is now a symbolic link.".into());
        }
        if !matches!(self.selection, Selection::Preview) {
            return Err("Unknown note ID.".into());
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

    pub fn desktop_file(&self, id: &str) -> Result<PathBuf> {
        // Loose files are deliberately excluded: registering a path through
        // open_local_file must not grant access to native OS open actions.
        let (root, path) = if let Some(root) = self.folder() {
            if let Some(relative) = id.strip_prefix("attachment:") {
                if self
                    .vault_attachments
                    .iter()
                    .chain(&self.vault_other_files)
                    .any(|path| path == relative)
                {
                    return vault::regular_file(root, relative);
                }
                return Err("Unknown vault file.".into());
            }
            let path = self.vault_files.get(id).ok_or("Unknown vault note ID.")?;
            (root.to_owned(), path.clone())
        } else if matches!(self.selection, Selection::Preview) && !self.external.contains_key(id) {
            let path = self.path(id)?;
            // Canonicalize the app-data parent (which may have system aliases),
            // but never resolve a symlink replacing the preview directory itself.
            let parent = self.root.parent().ok_or("Missing preview workspace.")?;
            let name = self.root.file_name().ok_or("Missing preview workspace.")?;
            let root = parent.canonicalize().map_err(io)?.join(name);
            let relative = path.strip_prefix(&self.root).map_err(io)?;
            let path = root.join(relative);
            (root, path)
        } else {
            return Err("Choose a managed note in the current workspace.".into());
        };
        if !vault::visible_path(&root, &path) || !vault::exact_entry(&path)?.is_file() {
            return Err("Choose an existing text file in the current workspace.".into());
        }
        Ok(path)
    }

    pub fn desktop_trash(&self, expected: &Path) -> Result<PathBuf> {
        let root = self
            .folder()
            .filter(|root| *root == expected)
            .ok_or("The active vault changed before opening its trash.")?;
        vault::trash_directory(root)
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
        if matches!(self.selection, Selection::Preview) {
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
        } else if let Some(root) = self.folder() {
            cards.extend(self.vault_files.iter().filter_map(|(id, path)| {
                let metadata = fs::symlink_metadata(path).ok()?;
                (metadata.is_file() && metadata.len() <= MAX_BYTES as u64)
                    .then(|| vault_summary(root, id, path, &metadata))
            }));
            cards.sort_by(|a, b| a.path.cmp(&b.path));
        }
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
        Ok(crate::search::matches(
            query,
            self.search_documents(drafts)?,
        ))
    }

    pub(crate) fn query(
        &self,
        query: &str,
        drafts: &HashMap<String, String>,
        match_case: bool,
        sort: crate::search_query::Sort,
    ) -> Result<crate::search_query::Results> {
        crate::search_query::run(query, match_case, sort, self.search_documents(drafts)?)
    }

    fn search_ids(&self) -> Result<Vec<String>> {
        let mut ids: Vec<_> = Vec::new();
        if matches!(self.selection, Selection::Preview) {
            ids.extend(FIXTURES.iter().map(|(id, _)| id.to_string()));
            let mut managed = self.note_ids()?;
            managed.extend(self.capture_ids()?);
            managed.sort();
            ids.extend(managed);
        } else {
            ids.extend(self.vault_files.keys().cloned());
            ids.sort_by_key(|id| self.vault_files.get(id));
        }
        let mut external: Vec<_> = self.external.keys().cloned().collect();
        external.sort();
        ids.extend(external);
        Ok(ids)
    }

    pub(crate) fn archive_vault_file(
        &mut self,
        root: &Path,
        path: &str,
        parent: &str,
    ) -> Result<(Vec<LinkUpdate>, usize)> {
        let name = vault::prepare_archive(root, path, parent)?;
        self.relocate_vault_entry(root, path, parent, name, false, true)
    }

    pub(crate) fn relocate_vault_entry(
        &mut self,
        root: &Path,
        old: &str,
        parent: &str,
        name: &str,
        folder: bool,
        update: bool,
    ) -> Result<(Vec<LinkUpdate>, usize)> {
        let destination = if parent.is_empty() {
            name.to_owned()
        } else {
            format!("{parent}/{name}")
        };
        let renaming_attachment = !folder
            && old.rsplit('/').next() != Some(name)
            && vault::attachment_file(root, old).is_ok();
        let update = (update || renaming_attachment) && !folder && old != destination;
        if update {
            self.refresh_vault();
        }
        let before: Vec<_> = if update {
            self.list()?
                .into_iter()
                .filter(|note| note.group == "Workspace")
                .filter_map(|note| note.path)
                .chain(self.vault_attachments.iter().cloned())
                .chain(self.vault_other_files.iter().cloned())
                .collect::<std::collections::BTreeSet<_>>()
                .into_iter()
                .collect()
        } else {
            Vec::new()
        };
        vault::relocate(root, old, parent, name, folder)?;
        if !update {
            return Ok((Vec::new(), 0));
        }
        self.refresh_vault();
        let after: Vec<_> = before
            .iter()
            .map(|path| {
                if path == old {
                    destination.clone()
                } else {
                    path.clone()
                }
            })
            .collect();
        let original = crate::rename_links::Catalog::new(&before);
        let renamed = crate::rename_links::Catalog::new(&after);
        let mut updates = Vec::new();
        let mut skipped = 0;
        for id in self.vault_files.keys() {
            let Ok(note) = self.read(id) else {
                skipped += 1;
                continue;
            };
            if !note.text.contains('[') {
                continue;
            }
            let Some(path) = note.summary.path.as_deref() else {
                continue;
            };
            if local_files::format(Path::new(path)) != Some("markdown") {
                continue;
            }
            let source = if path == destination { old } else { path };
            let changes = crate::rename_links::changes(
                &note.text,
                source,
                &original,
                &renamed,
                old,
                &destination,
            );
            if changes.is_empty() {
                continue;
            }
            let mut bytes = 0;
            let mut utf16 = 0;
            let mut offset = |end: usize| {
                let part = &note.text[bytes..end];
                bytes = end;
                utf16 += part.encode_utf16().count() - part.matches("\r\n").count();
                utf16
            };
            let mut text = note.text.clone();
            for (range, insert) in changes.iter().rev() {
                text.replace_range(range.clone(), insert);
            }
            match self.save(id, &text, &note.revision) {
                Ok(saved) => updates.push(LinkUpdate {
                    id: id.clone(),
                    previous: note.revision,
                    revision: saved.revision,
                    changes: changes
                        .into_iter()
                        .map(|(range, insert)| LinkChange {
                            from: offset(range.start),
                            to: offset(range.end),
                            insert,
                        })
                        .collect(),
                }),
                Err(_) => skipped += 1,
            }
        }
        for path in self
            .vault_attachments
            .iter()
            .filter(|path| vault::is_board(path))
        {
            let Ok((bytes, previous)) = vault::read_editable_file(root, path) else {
                skipped += 1;
                continue;
            };
            let source = if *path == destination { old } else { path };
            let Some(updated) = std::str::from_utf8(&bytes).ok().and_then(|svg| {
                crate::rename_links::board_changes(
                    svg,
                    source,
                    &original,
                    &renamed,
                    old,
                    &destination,
                )
            }) else {
                continue;
            };
            match vault::save_editable_file(root, path, &previous, updated.as_bytes()) {
                // Open whiteboards reload themselves, so there are no editor offsets to report.
                Ok(revision) => updates.push(LinkUpdate {
                    id: format!("attachment:{path}"),
                    previous,
                    revision,
                    changes: Vec::new(),
                }),
                Err(_) => skipped += 1,
            }
        }
        Ok((updates, skipped))
    }

    pub(crate) fn alias_catalog(&self) -> Result<Vec<crate::aliases::Entry>> {
        let mut remaining = 20_000usize;
        Ok(self
            .search_ids()?
            .into_iter()
            .filter_map(|id| {
                if remaining == 0 || self.external.contains_key(&id) {
                    return None;
                }
                let path = self.path(&id).ok()?;
                if local_files::format(&path) != Some("markdown") {
                    return None;
                }
                let metadata = fs::symlink_metadata(&path).ok()?;
                if !metadata.is_file() || metadata.len() > MAX_BYTES as u64 {
                    return None;
                }
                let mut reader = std::io::BufReader::new(
                    fs::File::open(path)
                        .ok()?
                        .take(crate::aliases::MAX_HEADER as u64 + 1),
                );
                // Avoid reading note bodies when they have no property block.
                let mut header = String::new();
                std::io::BufRead::read_line(&mut reader, &mut header).ok()?;
                if header.trim_start_matches('\u{feff}').trim_end() != "---" {
                    return None;
                }
                loop {
                    let offset = header.len();
                    if std::io::BufRead::read_line(&mut reader, &mut header).ok()? == 0 {
                        return None;
                    }
                    if matches!(header[offset..].trim_end(), "---" | "...") {
                        break;
                    }
                }
                let mut aliases = crate::aliases::read(&header);
                aliases.truncate(remaining);
                remaining -= aliases.len();
                (!aliases.is_empty()).then_some(crate::aliases::Entry { id, aliases })
            })
            .collect())
    }

    pub(crate) fn search_documents<'a>(
        &'a self,
        drafts: &'a HashMap<String, String>,
    ) -> Result<impl Iterator<Item = crate::search::Document> + 'a> {
        Ok(self.search_ids()?.into_iter().filter_map(move |id| {
            let note = self.read(&id).ok()?;
            let Summary {
                id,
                title,
                group,
                path,
                modified_ms,
                created_ms,
                ..
            } = note.summary;
            let markdown = path
                .as_deref()
                .is_none_or(|path| local_files::format(Path::new(path)) == Some("markdown"));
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
                markdown,
                path,
                modified_ms,
                created_ms,
            })
        }))
    }

    pub fn open_file(&mut self, path: &Path) -> Result<Note> {
        self.index_changed();
        let path = path.canonicalize().map_err(io)?;
        if vault::previewable(&path) {
            return Err(
                "Choose a text file. Open images, documents and media from a vault.".into(),
            );
        }
        if self
            .folder()
            .is_some_and(|root| vault::visible_path(root, &path))
        {
            let id = vault::id(&path);
            self.vault_files.insert(id.clone(), path);
            let note = self.read(&id);
            if note.is_err() {
                self.vault_files.remove(&id);
            }
            return note;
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

    fn read_text(&self, path: &Path) -> Result<(String, text_encoding::Format)> {
        let mut bytes = Vec::new();
        fs::File::open(path)
            .map_err(io)?
            .take(MAX_BYTES as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(io)?;
        let saved = self
            .saved_formats
            .lock()
            .map_err(io)?
            .get(path)
            .filter(|(hash, _)| *hash == digest(&bytes))
            .map(|(_, format)| *format);
        saved
            .and_then(|format| Some((text_encoding::decode_as(&bytes, format)?, format)))
            .or_else(|| text_encoding::decode(&bytes))
            .filter(|(text, _)| bytes.len() <= MAX_BYTES && text.len() <= MAX_BYTES)
            .ok_or_else(|| "Choose a text file smaller than 2 MiB. This file is binary, too large, or in an unrecognized encoding.".into())
    }

    pub fn read(&self, id: &str) -> Result<Note> {
        let path = self.path(id)?;
        let metadata = fs::symlink_metadata(&path).map_err(io)?;
        if !metadata.is_file() || metadata.len() > MAX_BYTES as u64 {
            return Err("This is not a regular text file or exceeds 2 MiB.".into());
        }
        let (text, _) = self.read_text(&path)?;
        if let Some(root) = self.folder().filter(|_| self.vault_files.contains_key(id)) {
            return Ok(Note {
                summary: vault_summary(root, id, &path, &metadata),
                revision: revision(&text),
                text,
            });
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
                created_ms: created_ms(&metadata),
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
            if self.external.contains_key(id) || self.vault_files.contains_key(id) {
                // Don't replace a file the user cannot open for writing.
                fs::OpenOptions::new()
                    .write(true)
                    .open(self.path(id)?)
                    .map_err(io)?;
            }
            let path = self.path(id)?;
            let (previous, format) = self.read_text(&path)?;
            if previous != current.text {
                return Err("This note changed on disk. Your edits have not replaced it.".into());
            }
            if text.contains('\0') {
                return Err("A note cannot contain NUL characters.".into());
            }
            let bytes = text_encoding::encode(text, format)?;
            if text.len() > MAX_BYTES || bytes.len() > MAX_BYTES {
                return Err("A note cannot exceed 2 MiB.".into());
            }
            write_bytes(&path, &bytes, true)?;
            self.saved_formats
                .lock()
                .map_err(io)?
                .insert(path, (digest(&bytes), format));
        }
        self.read(id)
    }

    #[cfg(test)]
    pub fn create_note(&mut self, text: &str) -> Result<Note> {
        self.create_note_in(text, None, None, None)
    }

    pub fn create_note_in(
        &mut self,
        text: &str,
        folder: Option<&str>,
        name: Option<&str>,
        default_folder: Option<&str>,
    ) -> Result<Note> {
        if text.contains('\0') {
            return Err("A note cannot contain NUL characters.".into());
        }
        if let Some(root) = self.folder() {
            let directory = match (folder, default_folder) {
                (Some(explicit), _) => vault::directory(root, explicit)?,
                (None, Some(configured)) => vault::ensure_directory(root, configured)?,
                (None, None) => vault::directory(root, "")?,
            };
            if let Some(name) = name {
                let path = directory.join(vault::name(name)?);
                if !vault::markdown_path(root, &path) {
                    return Err("A note name must end in .md or .markdown.".into());
                }
                write_file(&path, text, false)?;
                return self.open_file(&path);
            }
            for number in 1..=100_000 {
                let name = if number == 1 {
                    "Untitled.md".into()
                } else {
                    format!("Untitled {number}.md")
                };
                let path = directory.join(name);
                match fs::symlink_metadata(&path) {
                    Ok(_) => continue,
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                    Err(error) => return Err(io(error)),
                }
                write_file(&path, text, false)?;
                return self.open_file(&path);
            }
            return Err("No unused Untitled note name is available.".into());
        }
        if folder.is_some() || name.is_some() || !matches!(self.selection, Selection::Preview) {
            return Err("Open a vault folder before creating a note here.".into());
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

fn created_ms(metadata: &fs::Metadata) -> Option<u64> {
    let duration = metadata.created().ok()?.duration_since(UNIX_EPOCH).ok()?;
    Some(duration.as_millis() as u64)
}

fn vault_summary(root: &Path, id: &str, path: &Path, metadata: &fs::Metadata) -> Summary {
    let relative = path.strip_prefix(root).unwrap_or(path);
    Summary {
        id: id.into(),
        title: if local_files::format(path) == Some("markdown") {
            path.file_stem()
        } else {
            path.file_name()
        }
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned(),
        group: "Workspace",
        path: Some(vault::relative_path(relative)),
        created_ms: created_ms(metadata),
        modified_ms: metadata
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |duration| duration.as_millis() as u64),
    }
}

pub(crate) fn revision(text: &str) -> String {
    digest(text.as_bytes())
}

fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn write_file(path: &Path, text: &str, replace: bool) -> Result<()> {
    if text.len() > MAX_BYTES {
        return Err("A note cannot exceed 2 MiB.".into());
    }
    write_bytes(path, text.as_bytes(), replace)
}

pub(crate) fn write_bytes(path: &Path, bytes: &[u8], replace: bool) -> Result<()> {
    let dir = path
        .parent()
        .ok_or_else(|| "Missing parent directory.".to_string())?;
    let mut temporary = tempfile::NamedTempFile::new_in(dir).map_err(io)?;
    if replace {
        let metadata = fs::metadata(path).map_err(io)?;
        // Atomic replacement creates a new file. Carry over the creation time
        // on platforms that let us set it without changing modification time.
        #[cfg(any(target_vendor = "apple", windows))]
        if let Ok(created) = metadata.created() {
            #[cfg(target_vendor = "apple")]
            use std::os::darwin::fs::FileTimesExt;
            #[cfg(windows)]
            use std::os::windows::fs::FileTimesExt;
            let _ = temporary
                .as_file()
                .set_times(fs::FileTimes::new().set_created(created));
        }
        temporary
            .as_file()
            .set_permissions(metadata.permissions())
            .map_err(io)?;
    }
    temporary.write_all(bytes).map_err(io)?;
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
    fn vault_summaries_expose_the_filesystem_creation_time_when_available() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("Note.md");
        fs::write(&path, "# Note").unwrap();
        let metadata = fs::metadata(&path).unwrap();
        let summary = vault_summary(root.path(), "note", &path, &metadata);
        let json = serde_json::to_value(summary).unwrap();
        assert_eq!(
            json.get("createdMs").and_then(|value| value.as_u64()),
            created_ms(&metadata)
        );
    }

    #[cfg(any(target_vendor = "apple", windows))]
    #[test]
    fn atomic_saves_preserve_the_original_creation_time() {
        #[cfg(target_vendor = "apple")]
        use std::os::darwin::fs::FileTimesExt;
        #[cfg(windows)]
        use std::os::windows::fs::FileTimesExt;
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("Note.md");
        let original = UNIX_EPOCH + std::time::Duration::from_secs(1_600_000_000);
        fs::File::create(&path)
            .unwrap()
            .set_times(fs::FileTimes::new().set_created(original))
            .unwrap();
        write_file(&path, "updated", true).unwrap();
        assert_eq!(fs::metadata(&path).unwrap().created().unwrap(), original);
    }

    #[test]
    fn desktop_actions_require_indexed_items_in_the_current_workspace() {
        let data = tempfile::tempdir().unwrap();
        let root = data.path().canonicalize().unwrap().join("vault");
        fs::create_dir(&root).unwrap();
        let note = root.join("Note.md");
        let attachment = root.join("Image.png");
        let loose = data.path().join("Loose.md");
        fs::write(&note, "# Note").unwrap();
        fs::write(&attachment, "image").unwrap();
        fs::write(&loose, "# Loose").unwrap();
        let mut ws = Workspace::load(data.path()).unwrap();
        ws.select(Selection::folder(&root).unwrap()).unwrap();
        let note_id = vault::id(&note);
        assert!(ws.desktop_file(&note_id).is_err());
        ws.refresh_vault();
        assert_eq!(ws.desktop_file(&note_id).unwrap(), note);
        assert_eq!(ws.desktop_file("attachment:Image.png").unwrap(), attachment);
        assert!(ws.desktop_file(note.to_str().unwrap()).is_err());
        assert!(ws.desktop_file("attachment:../Loose.md").is_err());
        assert!(ws.desktop_file("attachment:Note.md").is_err());
        let loose_id = ws.open_file(&loose).unwrap().summary.id;
        assert!(ws.desktop_file(&loose_id).is_err());

        fs::remove_file(&note).unwrap();
        fs::create_dir(&note).unwrap();
        assert!(ws.desktop_file(&note_id).is_err());
        assert!(ws.desktop_trash(&root).is_err());
        assert!(!root.join(".writeback-trash").exists());
        fs::write(root.join(".writeback-trash"), "not a directory").unwrap();
        assert!(ws.desktop_trash(&root).is_err());
        fs::remove_file(root.join(".writeback-trash")).unwrap();
        fs::create_dir(root.join(".writeback-trash")).unwrap();
        assert_eq!(
            ws.desktop_trash(&root).unwrap(),
            root.join(".writeback-trash")
        );
        assert!(ws.desktop_trash(data.path()).is_err());

        ws.select(Selection::Preview).unwrap();
        assert!(ws.desktop_file(&note_id).is_err());
        assert!(ws.desktop_file("attachment:Image.png").is_err());
        assert!(ws.desktop_trash(&root).is_err());
        assert_eq!(
            ws.desktop_file("welcome").unwrap().file_name().unwrap(),
            "welcome.md"
        );
    }

    #[test]
    #[cfg(unix)]
    fn desktop_actions_reject_symlink_replacements() {
        use std::os::unix::fs::symlink;

        let data = tempfile::tempdir().unwrap();
        let root = data.path().canonicalize().unwrap().join("vault");
        let nested = root.join("Nested");
        fs::create_dir_all(&nested).unwrap();
        let note = nested.join("Note.md");
        fs::write(&note, "# Note").unwrap();
        fs::write(nested.join("Image.png"), "image").unwrap();
        let mut ws = Workspace::load(data.path()).unwrap();
        ws.select(Selection::folder(&root).unwrap()).unwrap();
        ws.refresh_vault();

        let outside = data.path().join("Outside");
        fs::rename(&nested, &outside).unwrap();
        symlink(&outside, &nested).unwrap();
        symlink(&outside, root.join(".writeback-trash")).unwrap();
        assert!(ws.desktop_file(&vault::id(&note)).is_err());
        assert!(ws.desktop_file("attachment:Nested/Image.png").is_err());
        assert!(ws.desktop_trash(&root).is_err());

        ws.select(Selection::Preview).unwrap();
        let welcome = ws.desktop_file("welcome").unwrap();
        fs::remove_file(&welcome).unwrap();
        symlink(outside.join("Note.md"), &welcome).unwrap();
        assert!(ws.desktop_file("welcome").is_err());
    }

    #[test]
    fn selecting_a_vault_keeps_files_in_place_and_restores_the_catalog() {
        let data = tempfile::tempdir().unwrap();
        let folder = tempfile::tempdir().unwrap();
        let nested = folder.path().join("Study");
        fs::create_dir(&nested).unwrap();
        fs::write(nested.join("Course.md"), "Read about quaternions.").unwrap();
        fs::write(folder.path().join("Untitled.md"), "Already here").unwrap();
        fs::write(folder.path().join(".hidden.md"), "quaternions").unwrap();
        let plain = folder.path().join("Plain.txt");
        fs::write(&plain, "quaternions").unwrap();
        fs::create_dir(folder.path().join(".obsidian")).unwrap();
        fs::write(folder.path().join(".obsidian/state.md"), "quaternions").unwrap();

        let mut ws = Workspace::load(data.path()).unwrap();
        assert!(ws.list().unwrap().is_empty());
        assert!(ws.create_note("").is_err());
        assert!(!data.path().join("Preview workspace").exists());
        ws.select(Selection::folder(folder.path()).unwrap())
            .unwrap();
        ws.refresh_vault();
        let cards = ws.list().unwrap();
        assert_eq!(cards.len(), 3);
        let course = cards.iter().find(|note| note.title == "Course").unwrap();
        let text = cards
            .iter()
            .find(|note| note.path.as_deref() == Some("Plain.txt"))
            .unwrap();
        assert_eq!(ws.open_file(&plain).unwrap().summary.id, text.id);
        assert_eq!(course.path.as_deref(), Some("Study/Course.md"));
        assert_eq!(
            ws.open_file(&nested.join("Course.md")).unwrap().summary.id,
            course.id
        );
        let results = ws.search("quaternions", &HashMap::new()).unwrap();
        let results = serde_json::to_value(results).unwrap();
        let hits = results["hits"].as_array().unwrap();
        assert_eq!(hits.len(), 2);
        assert!(hits.iter().any(|hit| hit["id"] == course.id));
        assert!(hits.iter().any(|hit| hit["id"] == text.id));
        let root = ws.folder().unwrap().to_owned();
        assert!(vault::relocate(&root, "Plain.txt", "Study", "Plain.md", false).is_err());
        vault::relocate(&root, "Plain.txt", "Study", "Renamed.txt", false).unwrap();
        assert_eq!(
            fs::read(nested.join("Renamed.txt")).unwrap(),
            b"quaternions"
        );
        let note = ws.create_note("").unwrap();
        assert_eq!(note.summary.path.as_deref(), Some("Untitled 2.md"));
        ws.save(&note.summary.id, "# Saved\r\n", &note.revision)
            .unwrap();
        assert_eq!(
            fs::read(folder.path().join("Untitled.md")).unwrap(),
            b"Already here"
        );
        assert_eq!(
            fs::read(folder.path().join("Untitled 2.md")).unwrap(),
            b"# Saved\r\n"
        );

        let mut reopened = Workspace::load(data.path()).unwrap();
        reopened.refresh_vault();
        assert_eq!(
            reopened.read(&course.id).unwrap().text,
            "Read about quaternions."
        );
        assert_eq!(reopened.read(&note.summary.id).unwrap().text, "# Saved\r\n");
        fs::remove_dir_all(folder.path()).unwrap();
        let missing = Workspace::load(data.path()).unwrap();
        assert!(missing.folder().is_none());
        assert!(missing.list().unwrap().is_empty());
        assert!(!folder.path().exists());
    }

    #[test]
    fn indexes_and_edits_source_files_without_rewriting_them_as_markdown() {
        let data = tempfile::tempdir().unwrap();
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("Example.TS");
        let original = "// [[Target]]\r\nexport const value = 1;\r\n";
        fs::write(&path, original).unwrap();
        fs::write(root.path().join("Target.md"), "# Target").unwrap();
        fs::write(root.path().join("Dockerfile"), "FROM scratch\n").unwrap();
        fs::write(root.path().join("Bad.py"), [0, 159]).unwrap();
        fs::write(root.path().join("Raw.bin"), [0, 1, 2, 255]).unwrap();
        let mut ws = Workspace::load(data.path()).unwrap();
        ws.select(Selection::folder(root.path()).unwrap()).unwrap();
        ws.refresh_vault();
        let files = ws.list().unwrap();
        assert!(files.iter().any(|entry| entry.title == "Example.TS"));
        assert!(files.iter().any(|entry| entry.title == "Dockerfile"));
        assert!(!files.iter().any(|entry| entry.title == "Raw.bin"));
        assert!(ws.open_file(&root.path().join("Bad.py")).is_err());
        let note = ws.open_file(&path).unwrap();
        let changed = original.replace("= 1", "= 2");
        ws.save(&note.summary.id, &changed, &note.revision).unwrap();
        let vault_root = ws.folder().unwrap().to_owned();
        ws.relocate_vault_entry(&vault_root, "Target.md", "", "Renamed.md", false, true)
            .unwrap();
        assert_eq!(fs::read(&path).unwrap(), changed.as_bytes());
        assert!(vault::relocate(&vault_root, "Example.TS", "", "Wrong.md", false).is_err());
        vault::relocate(&vault_root, "Example.TS", "", "New.ts", false).unwrap();
        assert_eq!(
            fs::read(root.path().join("New.ts")).unwrap(),
            changed.as_bytes()
        );
    }

    #[test]
    fn a_scan_made_without_the_lock_cannot_undo_later_changes() {
        let data = tempfile::tempdir().unwrap();
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join("Old.md"), "old").unwrap();
        for i in 0..100 {
            fs::write(root.path().join(format!("{i}.custom")), "text").unwrap();
            fs::write(root.path().join(format!("{i}.blob")), [0, 1, 255]).unwrap();
        }
        let mut ws = Workspace::load(data.path()).unwrap();
        ws.select(Selection::folder(root.path()).unwrap()).unwrap();
        let mut scan = ws.clone();
        let since = ws.generation();
        scan.refresh_vault();
        let created = ws
            .create_note_in("new", None, Some("New.md"), None)
            .unwrap();
        assert!(!ws.adopt_index(scan, since));
        assert!(ws.read(&created.summary.id).is_ok());
        let mut scan = ws.clone();
        let since = ws.generation();
        scan.refresh_vault();
        assert!(ws.adopt_index(scan, since));
        assert_eq!(ws.list().unwrap().len(), 102);
        assert_eq!(ws.vault_other_files.len(), 100);
    }

    #[test]
    fn edits_unknown_text_files_in_their_original_encoding() {
        let data = tempfile::tempdir().unwrap();
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("Menu.custom");
        let latin = |text: &str| text.chars().map(|c| c as u8).collect::<Vec<_>>();
        let original = "Le café était fermé, mais la crêperie était ouverte.\r\n";
        fs::write(&path, latin(original)).unwrap();
        fs::write(root.path().join("Payload"), "no extension").unwrap();
        fs::write(root.path().join("Data.custom"), [0, 1, 2, 255]).unwrap();
        let mut ws = Workspace::load(data.path()).unwrap();
        ws.select(Selection::folder(root.path()).unwrap()).unwrap();
        for _ in 0..2 {
            ws.refresh_vault();
            let titles: Vec<_> = ws.list().unwrap().into_iter().map(|n| n.title).collect();
            assert_eq!(titles, ["Menu.custom", "Payload"]);
            assert_eq!(ws.vault_other_files, ["Data.custom"]);
        }
        let note = ws.open_file(&path).unwrap();
        assert_eq!(note.text, original);
        let id = &note.summary.id;
        assert!(ws.save(id, "Le café 🎉", &note.revision).is_err());
        assert_eq!(fs::read(&path).unwrap(), latin(original));
        // Too little text to detect, then none at all: the encoding must still hold.
        let mut revision = note.revision.clone();
        for text in ["é", "e", "Ü é"] {
            let saved = ws.save(id, text, &revision).unwrap();
            assert_eq!(saved.text, text);
            assert_eq!(fs::read(&path).unwrap(), latin(text));
            revision = saved.revision;
        }
        fs::write(&path, [0, 1, 2]).unwrap();
        ws.refresh_vault();
        assert_eq!(ws.vault_other_files, ["Data.custom", "Menu.custom"]);
        assert!(ws.open_file(&root.path().join("Data.custom")).is_err());
    }

    #[test]
    fn creates_named_and_untitled_notes_in_the_requested_folder_without_clobbering() {
        let data = tempfile::tempdir().unwrap();
        let folder = tempfile::tempdir().unwrap();
        let nested = folder.path().join("Study");
        fs::create_dir(&nested).unwrap();
        let mut ws = Workspace::load(data.path()).unwrap();
        ws.select(Selection::folder(folder.path()).unwrap())
            .unwrap();
        let note = ws
            .create_note_in(
                "Draft\r\n",
                Some("Study"),
                Some("Draft.markdown"),
                Some("Unused"),
            )
            .unwrap();
        assert_eq!(note.summary.path.as_deref(), Some("Study/Draft.markdown"));
        assert!(ws
            .create_note_in("Clobber", Some("Study"), Some("Draft.markdown"), None)
            .is_err());
        assert!(ws.create_note_in("", Some("../"), None, None).is_err());
        assert!(!folder.path().join("Unused").exists());
        assert_eq!(
            fs::read(nested.join("Draft.markdown")).unwrap(),
            b"Draft\r\n"
        );
        let note = ws.create_note_in("", Some("Study"), None, None).unwrap();
        assert_eq!(note.summary.path.as_deref(), Some("Study/Untitled.md"));
        assert!(!folder.path().join("Untitled.md").exists());
        for name in ["Untitled.md", "Untitled 2.md"] {
            let note = ws
                .create_note_in("", None, None, Some("Inbox/New"))
                .unwrap();
            assert_eq!(note.summary.path, Some(format!("Inbox/New/{name}")));
        }
        assert!(ws
            .create_note_in("", None, None, Some("../Outside"))
            .is_err());
    }

    #[test]
    fn case_only_rename_keeps_the_file_and_updates_the_link() {
        let data = tempfile::tempdir().unwrap();
        let vault = tempfile::tempdir().unwrap();
        let root = vault.path().canonicalize().unwrap();
        fs::write(root.join("Note.md"), "# Note\n").unwrap();
        fs::write(root.join("Source.md"), "[[Note]]\n").unwrap();
        let mut ws = Workspace::load(data.path()).unwrap();
        ws.select(Selection::folder(&root).unwrap()).unwrap();
        let (updates, skipped) = ws
            .relocate_vault_entry(&root, "Note.md", "", "NOTE.md", false, true)
            .unwrap();
        assert_eq!((updates.len(), skipped), (1, 0));
        assert!(fs::read_dir(&root)
            .unwrap()
            .any(|entry| entry.unwrap().file_name() == "NOTE.md"));
        assert_eq!(
            fs::read_to_string(root.join("Source.md")).unwrap(),
            "[[NOTE]]\n"
        );
    }

    #[test]
    fn quick_archive_moves_arbitrary_files_without_clobbering_and_updates_links() {
        let data = tempfile::tempdir().unwrap();
        let vault = tempfile::tempdir().unwrap();
        let root = vault.path().canonicalize().unwrap();
        fs::create_dir(root.join("Inbox")).unwrap();
        let source = "Inbox/Dump #[1].zst";
        let archive = "Storage/Archive";
        let target = "Storage/Archive/Dump #[1].zst";
        let bytes = b"\x00\xff\xf0binary fixture";
        fs::write(root.join(source), bytes).unwrap();
        fs::write(
            root.join("Inbox/photo #[1].png"),
            b"\x89PNG\r\n\x1a\nfixture",
        )
        .unwrap();
        fs::write(root.join("Inbox/Payload"), b"extensionless").unwrap();
        fs::write(
            root.join("Index.md"),
            "[dump](/Inbox/Dump%20%23%5B1%5D.zst)\n",
        )
        .unwrap();
        let mut ws = Workspace::load(data.path()).unwrap();
        ws.select(Selection::folder(&root).unwrap()).unwrap();
        ws.refresh_vault();
        assert_eq!(ws.vault_other_files, [source]);
        assert!(vault::index(&root, 1)
            .other_files
            .iter()
            .any(|path| path == "Index.md"));
        assert_eq!(
            ws.desktop_file(&format!("attachment:{source}")).unwrap(),
            root.join(source)
        );
        assert!(vault::attachment_file(&root, source).is_err());
        assert!(ws.archive_vault_file(&root, source, "").is_err());
        assert!(ws.archive_vault_file(&root, source, "Inbox").is_err());
        assert!(ws.archive_vault_file(&root, source, "../Outside").is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(data.path(), root.join("Redirect")).unwrap();
            assert!(ws
                .archive_vault_file(&root, source, "Redirect/Subfolder")
                .is_err());
            assert!(!data.path().join("Subfolder").exists());
        }
        let (updates, skipped) = ws.archive_vault_file(&root, source, archive).unwrap();
        assert_eq!((updates.len(), skipped), (1, 0));
        assert_eq!(ws.vault_other_files, [target]);
        assert!(!root.join(source).exists());
        assert_eq!(fs::read(root.join(target)).unwrap(), bytes);
        assert_eq!(
            fs::read_to_string(root.join("Index.md")).unwrap(),
            "[dump](/Storage/Archive/Dump%20%23%5B1%5D.zst)\n"
        );
        fs::write(root.join(source), b"another file").unwrap();
        assert!(ws.archive_vault_file(&root, source, archive).is_err());
        assert_eq!(fs::read(root.join(source)).unwrap(), b"another file");
        assert_eq!(fs::read(root.join(target)).unwrap(), bytes);
        for file in ["Payload", "photo #[1].png"] {
            ws.archive_vault_file(&root, &format!("Inbox/{file}"), archive)
                .unwrap();
            assert!(root.join(archive).join(file).is_file());
        }
    }

    #[test]
    fn renaming_an_attachment_rewrites_each_note_without_touching_same_name_files() {
        let data = tempfile::tempdir().unwrap();
        let vault = tempfile::tempdir().unwrap();
        let root = vault.path().canonicalize().unwrap();
        fs::create_dir(root.join("Assets")).unwrap();
        fs::create_dir(root.join("Other")).unwrap();
        fs::write(root.join("Assets/Report.pdf"), b"%PDF-1.4").unwrap();
        fs::write(root.join("Other/Report.pdf"), b"%PDF-1.7").unwrap();
        fs::write(root.join("Index.md"), "![[Assets/Report.pdf#page=2|Report]]\r\n`[[Assets/Report.pdf]]`\r\n[[Report.pdf]]\r\n[PDF][report]\r\n\r\n[report]: /Assets/Report.pdf#page=4 \"Title\"\r\n").unwrap();
        fs::write(
            root.join("Other/Index.md"),
            "[[Report.pdf]]\n![Page](../Assets/Report.pdf#page=2)\n",
        )
        .unwrap();
        fs::write(
            root.join("Assets/Index.md"),
            "![[Report.pdf#page=3]]\n[Report](Report.pdf)\n",
        )
        .unwrap();
        let mut ws = Workspace::load(data.path()).unwrap();
        ws.select(Selection::folder(&root).unwrap()).unwrap();
        let (updates, skipped) = ws
            .relocate_vault_entry(
                &root,
                "Assets/Report.pdf",
                "Assets",
                "Final Report.pdf",
                false,
                false,
            )
            .unwrap();
        assert_eq!((updates.len(), skipped), (3, 0));
        assert!(!root.join("Assets/Report.pdf").exists());
        assert_eq!(
            fs::read(root.join("Assets/Final Report.pdf")).unwrap(),
            b"%PDF-1.4"
        );
        assert_eq!(
            fs::read(root.join("Other/Report.pdf")).unwrap(),
            b"%PDF-1.7"
        );
        assert_eq!(fs::read_to_string(root.join("Index.md")).unwrap(), "![[Assets/Final Report.pdf#page=2|Report]]\r\n`[[Assets/Report.pdf]]`\r\n[[Report.pdf]]\r\n[PDF][report]\r\n\r\n[report]: /Assets/Final%20Report.pdf#page=4 \"Title\"\r\n");
        assert_eq!(
            fs::read_to_string(root.join("Other/Index.md")).unwrap(),
            "[[Report.pdf]]\n![Page](../Assets/Final%20Report.pdf#page=2)\n"
        );
        assert_eq!(
            fs::read_to_string(root.join("Assets/Index.md")).unwrap(),
            "![[Final Report.pdf#page=3]]\n[Report](Final%20Report.pdf)\n"
        );
    }

    #[test]
    fn renaming_a_file_updates_embeds_on_whiteboards() {
        let data = tempfile::tempdir().unwrap();
        let vault = tempfile::tempdir().unwrap();
        let root = vault.path().canonicalize().unwrap();
        fs::write(root.join("Old.png"), b"\x89PNG\r\n\x1a\nfixture").unwrap();
        let board = |name: &str, link: &str| {
            format!("<svg><metadata id=\"writeback-board\">{{\"embeds\":[{{\"source\":\"![[{name}|300]]\"}}],\"items\":[{{\"size\":4.5,\"text\":\"a &lt; b &amp; c\\n![[{name}|300]]\\n![x]({link})\"}}],\"version\":1}}</metadata><text>Old.png</text></svg>")
        };
        fs::write(root.join("Plan.board.svg"), board("Old.png", "Old.png")).unwrap();
        fs::write(root.join("Other.board.svg"), "<svg>Old.png</svg>").unwrap();
        let mut ws = Workspace::load(data.path()).unwrap();
        ws.select(Selection::folder(&root).unwrap()).unwrap();
        let (updates, skipped) = ws
            .relocate_vault_entry(&root, "Old.png", "", "New one.png", false, false)
            .unwrap();
        assert_eq!((updates.len(), skipped), (1, 0));
        assert_eq!(
            fs::read_to_string(root.join("Plan.board.svg")).unwrap(),
            board("New one.png", "New%20one.png")
        );
    }

    #[test]
    fn renaming_updates_saved_links_and_reports_editor_offsets() {
        let data = tempfile::tempdir().unwrap();
        let vault = tempfile::tempdir().unwrap();
        let root = vault.path().canonicalize().unwrap();
        fs::write(root.join("Old.markdown"), "# Heading\r\n").unwrap();
        let original = "# Source\r\n\r\n🎉 [[Old#Heading|label]]\r\n";
        fs::write(root.join("Source.md"), original).unwrap();
        let mut ws = Workspace::load(data.path()).unwrap();
        ws.select(Selection::folder(&root).unwrap()).unwrap();
        let (updates, skipped) = ws
            .relocate_vault_entry(&root, "Old.markdown", "", "New name.markdown", false, true)
            .unwrap();
        assert_eq!(skipped, 0);
        assert_eq!(updates.len(), 1);
        assert_eq!(updates[0].previous, revision(original));
        assert_eq!(updates[0].changes[0].from, 15);
        assert_eq!(updates[0].changes[0].to, 18);
        let updated = "# Source\r\n\r\n🎉 [[New name#Heading|label]]\r\n";
        assert_eq!(fs::read_to_string(root.join("Source.md")).unwrap(), updated);
        assert_eq!(updates[0].revision, revision(updated));
        assert!(!root.join("Old.markdown").exists());
        assert_eq!(
            fs::read(root.join("New name.markdown")).unwrap(),
            b"# Heading\r\n"
        );
        assert!(ws
            .relocate_vault_entry(&root, "New name.markdown", "", "Source.md", false, true)
            .is_err());
        assert_eq!(fs::read_to_string(root.join("Source.md")).unwrap(), updated);
    }

    #[test]
    fn alias_catalog_only_reads_notes_in_the_active_workspace() {
        let data = tempfile::tempdir().unwrap();
        let vault = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let file = outside.path().join("Outside.md");
        fs::write(&file, "---\naliases: [Outside]\n---\n").unwrap();
        fs::write(vault.path().join("Dog.md"), "---\naliases: [Doggo]\n---\n").unwrap();
        let mut ws = Workspace::load(data.path()).unwrap();
        ws.select(Selection::folder(vault.path()).unwrap()).unwrap();
        ws.refresh_vault();
        ws.open_file(&file).unwrap();
        let aliases = ws.alias_catalog().unwrap();
        assert_eq!(aliases.len(), 1);
        assert_eq!(aliases[0].aliases, ["Doggo"]);
        assert_eq!(ws.read(&aliases[0].id).unwrap().summary.title, "Dog");
    }

    #[test]
    fn preview_remains_separate_from_a_selected_vault() {
        let data = tempfile::tempdir().unwrap();
        let folder = tempfile::tempdir().unwrap();
        let mut workspace = Workspace::load(data.path()).unwrap();
        workspace.select(Selection::Preview).unwrap();
        let private = workspace.create_note("# Preview edits").unwrap();
        workspace
            .select(Selection::folder(folder.path()).unwrap())
            .unwrap();
        assert!(workspace.read(&private.summary.id).is_err());
        assert!(workspace.list().unwrap().is_empty());
        workspace.select(Selection::Preview).unwrap();
        assert_eq!(
            workspace.read(&private.summary.id).unwrap().text,
            "# Preview edits"
        );
    }

    #[cfg(unix)]
    #[test]
    fn vault_skips_symlinks_and_rejects_replaced_note_paths() {
        use std::os::unix::fs::symlink;
        let data = tempfile::tempdir().unwrap();
        let vault = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let outside_note = outside.path().join("Outside.md");
        fs::write(&outside_note, "protected").unwrap();
        let path = vault.path().join("Inside.md");
        fs::write(&path, "inside").unwrap();
        symlink(outside.path(), vault.path().join("Linked folder")).unwrap();
        symlink(&outside_note, vault.path().join("Linked.md")).unwrap();
        let mut ws = Workspace::load(data.path()).unwrap();
        ws.select(Selection::folder(vault.path()).unwrap()).unwrap();
        ws.refresh_vault();
        let listed = ws.list().unwrap();
        assert_eq!(listed.len(), 1);
        let note = ws.read(&listed[0].id).unwrap();
        fs::remove_file(&path).unwrap();
        symlink(&outside_note, &path).unwrap();
        assert!(ws.read(&listed[0].id).is_err());
        assert!(ws.save(&listed[0].id, "no", &note.revision).is_err());
        assert_eq!(fs::read_to_string(outside_note).unwrap(), "protected");
    }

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
        let mut ws = Workspace::open(root.path().into()).unwrap();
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
