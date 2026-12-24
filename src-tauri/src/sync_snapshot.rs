//! Validate and reduce a bounded v2 change feed before fetching file bodies.
use std::collections::{BTreeMap, HashMap};

use serde::Deserialize;
use writeback_sync_core::validate_path;

const MAX_FILES: usize = 100_000;
const MAX_EVENTS: usize = 1_000_000;
const INVALID: &str = "The sync service returned an inconsistent vault snapshot.";

#[derive(Deserialize)]
pub(crate) struct Page {
    items: Vec<Change>,
    next_after: i64,
    has_more: bool,
    snapshot_revision: i64,
}

#[derive(Deserialize)]
struct Change {
    document_id: String,
    revision: i64,
    kind: Kind,
    path: Option<String>,
    #[serde(default)]
    source_revision: Option<u64>,
    #[serde(default)]
    timestamp: Option<i64>,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Kind {
    Put,
    Delete,
    Restore,
}

pub(crate) struct FileRevision {
    pub(crate) document_id: String,
    pub(crate) revision: i64,
    pub(crate) path: String,
}

#[derive(Default)]
pub(crate) struct Snapshot {
    pub(crate) through: Option<i64>,
    pub(crate) after: i64,
    complete: bool,
    current: HashMap<String, Change>,
    events: usize,
}

pub(crate) fn valid_id(id: &str) -> bool {
    (1..=128).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

impl Snapshot {
    /// A rejected page invalidates the receiver; callers discard this snapshot.
    pub(crate) fn append(&mut self, page: Page) -> Result<bool, String> {
        if self.complete
            || page.snapshot_revision < self.after
            || self
                .through
                .is_some_and(|through| through != page.snapshot_revision)
            || page.items.len() > 100
        {
            return Err(INVALID.into());
        }
        self.through = Some(page.snapshot_revision);
        let mut last = self.after;
        for item in page.items {
            self.events += 1;
            if self.events > MAX_EVENTS {
                return Err("The vault history is too large for this version of Writeback.".into());
            }
            if !valid_id(&item.document_id)
                || item.revision <= last
                || item.revision > page.snapshot_revision
            {
                return Err(INVALID.into());
            }
            last = item.revision;
            if !matches!(item.kind, Kind::Delete)
                && !item
                    .path
                    .as_ref()
                    .is_some_and(|path| path.len() <= 4096 && validate_path(path).is_ok())
            {
                return Err("The remote vault contains an unsupported file path.".into());
            }
            self.current.insert(item.document_id.clone(), item);
            if self.current.len() > MAX_FILES {
                return Err(
                    "The vault contains too many files for this version of Writeback.".into(),
                );
            }
        }
        if page.next_after != last
            || (page.has_more && (last == self.after || last == page.snapshot_revision))
            || (!page.has_more && last != page.snapshot_revision)
        {
            return Err(INVALID.into());
        }
        self.after = last;
        self.complete = !page.has_more;
        Ok(page.has_more)
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    pub(crate) fn replica_heads(&self) -> Result<Vec<crate::sync_replica::Change>, String> {
        use crate::sync_replica::{Change as ReplicaChange, Kind as ReplicaKind};
        if !self.complete {
            return Err(INVALID.into());
        }
        self.current
            .values()
            .map(|item| {
                Ok(ReplicaChange {
                    document_id: item.document_id.clone(),
                    revision: u64::try_from(item.revision).map_err(|_| INVALID)?,
                    kind: match item.kind {
                        Kind::Put => ReplicaKind::Put,
                        Kind::Restore => ReplicaKind::Restore,
                        Kind::Delete => ReplicaKind::Delete,
                    },
                    path: item.path.clone(),
                    source_revision: item.source_revision,
                    timestamp: item.timestamp.ok_or(INVALID)?,
                })
            })
            .collect()
    }

    pub(crate) fn finish(self) -> Result<(i64, Vec<FileRevision>), String> {
        if !self.complete {
            return Err(INVALID.into());
        }
        let mut files = BTreeMap::new();
        for (document_id, item) in self.current {
            let revision = item.revision;
            if let Some(path) = item.path.filter(|_| !matches!(item.kind, Kind::Delete)) {
                let folded = path.to_lowercase();
                if files
                    .insert(
                        folded,
                        FileRevision {
                            document_id,
                            revision,
                            path,
                        },
                    )
                    .is_some()
                {
                    return Err("The remote vault contains conflicting file names.".into());
                }
            }
        }
        Ok((self.after, files.into_values().collect()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(text: &str) -> Page {
        serde_json::from_str(text).unwrap()
    }

    #[test]
    fn renames_deletions_and_restores_resolve_at_fixed_revision() {
        let mut snapshot = Snapshot::default();
        assert!(snapshot.append(page(r#"{"snapshot_revision":8,"next_after":3,"has_more":true,"items":[{"document_id":"a","revision":1,"kind":"put","path":"Old.md"},{"document_id":"b","revision":3,"kind":"put","path":"Delete.md"}]}"#)).unwrap());
        assert!(!snapshot.append(page(r#"{"snapshot_revision":8,"next_after":8,"has_more":false,"items":[{"document_id":"a","revision":4,"kind":"put","path":"New.md"},{"document_id":"b","revision":5,"kind":"delete"},{"document_id":"c","revision":8,"kind":"restore","path":"Restored.md"}]}"#)).unwrap());
        let (revision, files) = snapshot.finish().unwrap();
        assert_eq!(revision, 8);
        assert_eq!(
            files
                .iter()
                .map(|file| (file.path.as_str(), file.revision, file.document_id.as_str()))
                .collect::<Vec<_>>(),
            vec![("New.md", 4, "a"), ("Restored.md", 8, "c")]
        );
    }

    #[test]
    fn rejects_no_progress_and_premature_end() {
        for text in [
            r#"{"snapshot_revision":4,"next_after":0,"has_more":true,"items":[]}"#,
            r#"{"snapshot_revision":4,"next_after":0,"has_more":false,"items":[]}"#,
        ] {
            assert!(Snapshot::default().append(page(text)).is_err());
        }
        let mut snapshot = Snapshot::default();
        assert!(!snapshot
            .append(page(
                r#"{"snapshot_revision":0,"next_after":0,"has_more":false,"items":[]}"#
            ))
            .unwrap());
        assert!(snapshot.finish().unwrap().1.is_empty());
    }
}
