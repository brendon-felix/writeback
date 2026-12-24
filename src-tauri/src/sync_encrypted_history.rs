//! Authenticated encrypted replica bookkeeping. This module does not apply or
//! publish files. Persist `Checkpoint` atomically with the corresponding local
//! apply record, and persist the exact `Outbox` before sending it.
#![allow(dead_code)] // Not yet called by encrypted workspace enrollment.

use std::collections::{BTreeMap, BTreeSet};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use writeback_sync_crypto::{
    ChunkId, CommitId, Mutation, ObjectId, OpenedRevision, ReceivedRevision, SealedRevision, Vault,
    MAX_ENVELOPE_BYTES,
};

use crate::sync_encrypted_transport::RevisionEntry;

// Stop without silently pruning the accepted commit index. Operational limits
// and retention need explicit policy before making encrypted sync available.
const MAX_COMMITS: i64 = 100_000;

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Error {
    InvalidCheckpoint,
    InvalidPosition,
    Replay,
    Authentication,
    UnsafePath,
    PathConflict,
    UnexpectedDelete,
    OutboxMismatch,
    LocalConflict,
    Limit,
}

type Result<T> = std::result::Result<T, Error>;

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Checkpoint {
    cursor: i64,
    // Index across all objects, not just current heads, since a commit ID is
    // unique throughout the vault. Positions are retrieval hints only.
    accepted: BTreeMap<String, i64>,
    heads: BTreeMap<String, Head>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Head {
    commit: String,
    path: String,
    digest: Option<[u8; 32]>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Outbox {
    object: String,
    commit: String,
    parent: Option<String>,
    expected_cursor: i64,
    envelope: String,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Apply<'a> {
    AlreadyMatches,
    Put { path: &'a str, bytes: &'a [u8] },
    Remove { path: &'a str },
    Move { from: &'a str, to: &'a str },
}

pub(crate) struct Verified {
    entry: RevisionEntry,
    opened: OpenedRevision,
    parent: Option<CommitId>,
    head: Head,
}

impl Checkpoint {
    pub(crate) fn cursor(&self) -> i64 {
        self.cursor
    }

    pub(crate) fn validate(&self) -> Result<()> {
        if !(0..=MAX_COMMITS).contains(&self.cursor)
            || self.accepted.len() != self.cursor as usize
            || self.heads.len() > self.accepted.len()
            || (!self.accepted.is_empty() && self.heads.is_empty())
        {
            return Err(Error::InvalidCheckpoint);
        }
        let mut positions = BTreeSet::new();
        for (commit, pos) in &self.accepted {
            if commit.parse::<CommitId>().is_err()
                || !(1..=self.cursor).contains(pos)
                || !positions.insert(*pos)
            {
                return Err(Error::InvalidCheckpoint);
            }
        }
        let mut heads = BTreeSet::new();
        // Folded path prefix -> exact spelling, and whether it is a file.
        let mut names = BTreeMap::new();
        for (object, head) in &self.heads {
            if object.parse::<ObjectId>().is_err()
                || !self.accepted.contains_key(&head.commit)
                || !heads.insert(&head.commit)
            {
                return Err(Error::InvalidCheckpoint);
            }
            supported(&head.path)?;
            if head.digest.is_some() {
                let ends = head.path.match_indices('/').map(|(end, _)| end);
                for end in ends.chain([head.path.len()]) {
                    let entry = (&head.path[..end], end == head.path.len());
                    let old = names.insert(writeback_sync_core::fold_name(entry.0), entry);
                    if old.is_some_and(|old| old != entry || entry.1) {
                        return Err(Error::PathConflict);
                    }
                }
            }
        }
        Ok(())
    }

    pub(crate) fn live_paths(
        &self,
    ) -> impl Iterator<Item = Result<(&str, ObjectId, [u8; 32])>> + '_ {
        self.heads.iter().filter_map(|(id, head)| {
            head.digest.map(|digest| {
                id.parse()
                    .map(|object| (head.path.as_str(), object, digest))
                    .map_err(|_| Error::InvalidCheckpoint)
            })
        })
    }

    pub(crate) fn is_move(&self, verified: &Verified) -> bool {
        self.heads
            .get(&verified.entry.object_id.to_string())
            .is_some_and(|head| head.digest.is_some() && head.path != verified.head.path)
    }

    fn predecessor(&self, object: ObjectId) -> Result<Option<CommitId>> {
        self.heads
            .get(&object.to_string())
            .map(|head| head.commit.parse().map_err(|_| Error::InvalidCheckpoint))
            .transpose()
    }

    /// Check the next journal entry without mutating state. A caller must use
    /// the authenticated bytes for conflict-aware, no-replace local apply.
    pub(crate) fn verify(
        &self,
        key: &Vault,
        entry: RevisionEntry,
        packet: &ReceivedRevision,
    ) -> Result<Verified> {
        if entry.revision > MAX_COMMITS {
            return Err(Error::Limit);
        }
        if self.cursor.checked_add(1) != Some(entry.revision)
            || entry.object_id != packet.object()
            || entry.commit_id != packet.commit()
        {
            return Err(Error::InvalidPosition);
        }
        let commit = entry.commit_id.to_string();
        if self.accepted.contains_key(&commit) {
            return Err(Error::Replay);
        }
        let parent = self.predecessor(entry.object_id)?;
        let opened = key
            .open_next(packet, parent)
            .map_err(|_| Error::Authentication)?;
        let object = entry.object_id.to_string();
        let (path, digest) = match opened.mutation() {
            Mutation::Put { path, bytes } => {
                supported(path)?;
                self.check_path(&object, path)?;
                (path, Some(Sha256::digest(bytes).into()))
            }
            Mutation::PutChunked { path, manifest } => {
                supported(path)?;
                self.check_path(&object, path)?;
                (path, Some(manifest.digest()))
            }
            Mutation::Delete { path } => {
                supported(path)?;
                if !self
                    .heads
                    .get(&object)
                    .is_some_and(|head| head.path == path && head.digest.is_some())
                {
                    return Err(Error::UnexpectedDelete);
                }
                (path, None)
            }
        };
        let head = Head {
            commit,
            path: path.to_owned(),
            digest,
        };
        Ok(Verified {
            entry,
            opened,
            parent,
            head,
        })
    }

    /// Plan only from descriptor-relative, revalidated observations held by
    /// the local apply layer. `at_target` is the current destination digest;
    /// `at_source` is separately observed only for moves. ApplyJournal must
    /// independently check exact expected bytes before mutating the filesystem.
    pub(crate) fn plan<'a>(
        &'a self,
        verified: &'a Verified,
        at_target: Option<[u8; 32]>,
        at_source: Option<[u8; 32]>,
    ) -> Result<Apply<'a>> {
        let object = verified.entry.object_id.to_string();
        let old = self.heads.get(&object);
        if self.predecessor(verified.entry.object_id)? != verified.parent {
            return Err(Error::InvalidCheckpoint);
        }
        if let Some(old) =
            old.filter(|head| head.digest.is_some() && head.path != verified.head.path)
        {
            if old.digest != verified.head.digest || collides(&old.path, &verified.head.path) {
                return Err(Error::LocalConflict);
            }
            return match (at_source, at_target) {
                (Some(source), None) if Some(source) == old.digest => Ok(Apply::Move {
                    from: &old.path,
                    to: &verified.head.path,
                }),
                // Destination bytes alone do not prove this was our move.
                // Exact own receipts and interrupted moves need their own
                // durable identity proof rather than this generic planner.
                _ => Err(Error::LocalConflict),
            };
        }
        if at_source.is_some() {
            return Err(Error::LocalConflict);
        }
        if at_target == verified.head.digest {
            return Ok(Apply::AlreadyMatches);
        }
        if at_target != old.and_then(|head| head.digest) {
            return Err(Error::LocalConflict);
        }
        Ok(match verified.mutation() {
            Mutation::Put { path, bytes } => Apply::Put { path, bytes },
            Mutation::Delete { path } => Apply::Remove { path },
            // The caller must fetch and assemble the chunks first.
            Mutation::PutChunked { .. } => return Err(Error::InvalidPosition),
        })
    }

    fn check_path(&self, object: &str, path: &str) -> Result<()> {
        if self
            .heads
            .iter()
            .any(|(id, head)| id != object && head.digest.is_some() && collides(&head.path, path))
        {
            return Err(Error::PathConflict);
        }
        Ok(())
    }

    /// Use the same checkpoint that verified this record while holding the
    /// workspace write lease. The result is a candidate, not an apply receipt.
    pub(crate) fn next(&self, verified: &Verified) -> Result<Self> {
        let mut next = self.clone();
        if next.cursor.checked_add(1) != Some(verified.entry.revision)
            || next.accepted.contains_key(&verified.head.commit)
            || next.predecessor(verified.entry.object_id)? != verified.parent
        {
            return Err(Error::InvalidPosition);
        }
        if verified.head.digest.is_some() {
            next.check_path(&verified.entry.object_id.to_string(), &verified.head.path)?;
        }
        next.cursor = verified.entry.revision;
        next.accepted
            .insert(verified.head.commit.clone(), next.cursor);
        next.heads
            .insert(verified.entry.object_id.to_string(), verified.head.clone());
        Ok(next)
    }

    pub(crate) fn stage(
        &self,
        key: &Vault,
        object: ObjectId,
        mutation: Mutation<'_>,
    ) -> Result<Outbox> {
        let parent = self.predecessor(object)?;
        let sealed = key
            .seal(object, parent, mutation)
            .map_err(|_| Error::Authentication)?;
        self.verify(
            key,
            RevisionEntry {
                revision: self.cursor.checked_add(1).ok_or(Error::Limit)?,
                object_id: sealed.object(),
                commit_id: sealed.commit(),
            },
            sealed.as_received(),
        )?;
        Ok(Outbox {
            object: object.to_string(),
            commit: sealed.commit().to_string(),
            parent: parent.map(|id| id.to_string()),
            expected_cursor: self.cursor,
            envelope: URL_SAFE_NO_PAD.encode(sealed.as_wire()),
        })
    }

    /// Resume only an exact, durable local intent. Do not use this API for
    /// network packets, or after advancing the corresponding object head.
    pub(crate) fn resume(
        &self,
        key: &Vault,
        outbox: &Outbox,
    ) -> Result<(SealedRevision, Option<CommitId>, i64)> {
        let object = outbox.object.parse().map_err(|_| Error::OutboxMismatch)?;
        let commit = outbox.commit.parse().map_err(|_| Error::OutboxMismatch)?;
        let parent = outbox
            .parent
            .as_deref()
            .map(str::parse)
            .transpose()
            .map_err(|_| Error::OutboxMismatch)?;
        if outbox.expected_cursor != self.cursor
            || parent != self.predecessor(object)?
            || self.accepted.contains_key(&outbox.commit)
            || outbox.envelope.len() > (MAX_ENVELOPE_BYTES * 4).div_ceil(3)
        {
            return Err(Error::OutboxMismatch);
        }
        let bytes = URL_SAFE_NO_PAD
            .decode(&outbox.envelope)
            .map_err(|_| Error::OutboxMismatch)?;
        let packet = ReceivedRevision::from_wire(object, commit, bytes)
            .map_err(|_| Error::OutboxMismatch)?;
        let revision = key
            .resume_outbox(packet, parent)
            .map_err(|_| Error::Authentication)?;
        Ok((revision, parent, outbox.expected_cursor))
    }
}

impl Verified {
    pub(crate) fn mutation(&self) -> Mutation<'_> {
        self.opened.mutation()
    }

    pub(crate) fn path(&self) -> &str {
        &self.head.path
    }

    /// Digest of the whole live file, or `None` for a deletion.
    pub(crate) fn digest(&self) -> Option<[u8; 32]> {
        self.head.digest
    }

    /// Chunks still to be fetched before a large file can be applied.
    pub(crate) fn chunks(&self) -> Vec<ChunkId> {
        match self.opened.mutation() {
            Mutation::PutChunked { manifest, .. } => manifest.chunks().to_vec(),
            _ => Vec::new(),
        }
    }

    pub(crate) fn assemble(&mut self, bytes: zeroize::Zeroizing<Vec<u8>>) -> Result<()> {
        self.opened
            .assemble(bytes)
            .map_err(|_| Error::Authentication)
    }
}

fn supported(path: &str) -> Result<()> {
    writeback_sync_core::validate_sync_path(path).map_err(|_| Error::UnsafePath)
}

pub(crate) fn collides(a: &str, b: &str) -> bool {
    for (a, b) in a.split('/').zip(b.split('/')) {
        if !writeback_sync_core::same_name(a, b) {
            return false;
        }
        if a != b {
            return true;
        }
    }
    // Shared entire path, or one is an ancestor of the other.
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key() -> Vault {
        Vault::create("deafbeef-0000-4000-8000-000000000001".parse().unwrap())
            .unwrap()
            .0
    }

    fn entry(pos: i64, rev: &SealedRevision) -> RevisionEntry {
        RevisionEntry {
            revision: pos,
            object_id: rev.object(),
            commit_id: rev.commit(),
        }
    }

    #[test]
    fn retry_survives_reload_then_rename_delete_and_restore_advance() {
        let key = key();
        let object = ObjectId::generate().unwrap();
        let mut state = Checkpoint::default();
        for (pos, mutation) in [
            Mutation::Put {
                path: "Notes/A.md",
                bytes: b"text",
            },
            Mutation::Put {
                path: "Notes/B.md",
                bytes: b"text",
            },
            Mutation::Delete { path: "Notes/B.md" },
            Mutation::Put {
                path: "Notes/B.md",
                bytes: b"text",
            },
        ]
        .into_iter()
        .enumerate()
        {
            let outbox = state.stage(&key, object, mutation).unwrap();
            let (before, before_parent, before_cursor) = state.resume(&key, &outbox).unwrap();
            let reloaded = serde_json::from_slice(&serde_json::to_vec(&outbox).unwrap()).unwrap();
            let (after, after_parent, after_cursor) = state.resume(&key, &reloaded).unwrap();
            assert_eq!(before_parent, after_parent);
            assert_eq!(before_cursor, pos as i64);
            assert_eq!(before_cursor, after_cursor);
            assert_eq!(before.commit(), after.commit());
            assert_eq!(before.as_wire(), after.as_wire());
            let verified = state
                .verify(&key, entry(pos as i64 + 1, &after), after.as_received())
                .unwrap();
            state = serde_json::from_slice(
                &serde_json::to_vec(&state.next(&verified).unwrap()).unwrap(),
            )
            .unwrap();
            state.validate().unwrap();
            assert!(matches!(
                state.resume(&key, &outbox),
                Err(Error::OutboxMismatch)
            ));
        }
        assert_eq!(state.cursor(), 4);
    }

    #[test]
    fn apply_plan_preserves_divergent_edits_and_never_replaces_move_destination() {
        let key = key();
        let id = ObjectId::generate().unwrap();
        let hash = |bytes: &[u8]| Some(Sha256::digest(bytes).into());
        let initial = key
            .seal(
                id,
                None,
                Mutation::Put {
                    path: "A.md",
                    bytes: b"v1",
                },
            )
            .unwrap();
        let state = Checkpoint::default();
        let first = state
            .verify(&key, entry(1, &initial), initial.as_received())
            .unwrap();
        assert_eq!(
            state.plan(&first, None, None),
            Ok(Apply::Put {
                path: "A.md",
                bytes: b"v1"
            })
        );
        assert_eq!(
            state.plan(&first, hash(b"edit"), None),
            Err(Error::LocalConflict)
        );
        let state = state.next(&first).unwrap();
        let moved = key
            .seal(
                id,
                Some(initial.commit()),
                Mutation::Put {
                    path: "B.md",
                    bytes: b"v1",
                },
            )
            .unwrap();
        let update = state
            .verify(&key, entry(2, &moved), moved.as_received())
            .unwrap();
        assert_eq!(
            state.plan(&update, None, hash(b"v1")),
            Ok(Apply::Move {
                from: "A.md",
                to: "B.md"
            })
        );
        assert_eq!(
            state.plan(&update, hash(b"v1"), hash(b"v1")),
            Err(Error::LocalConflict)
        );
        assert_eq!(
            state.plan(&update, None, hash(b"edit")),
            Err(Error::LocalConflict)
        );
        assert_eq!(state.cursor(), 1);
    }

    #[test]
    fn remote_gaps_replays_forks_and_unsafe_paths_cannot_advance() {
        let key = key();
        let id = ObjectId::generate().unwrap();
        let put = || Mutation::Put {
            path: "Notes/A.md",
            bytes: b"v1",
        };
        let initial = key.seal(id, None, put()).unwrap();
        let state = Checkpoint::default();
        assert!(matches!(
            state.verify(&key, entry(2, &initial), initial.as_received()),
            Err(Error::InvalidPosition)
        ));
        let verified = state
            .verify(&key, entry(1, &initial), initial.as_received())
            .unwrap();
        let state = state.next(&verified).unwrap();
        assert!(matches!(
            state.verify(&key, entry(2, &initial), initial.as_received()),
            Err(Error::Replay)
        ));
        let fork = key.seal(id, None, put()).unwrap();
        assert!(matches!(
            state.verify(&key, entry(2, &fork), fork.as_received()),
            Err(Error::Authentication)
        ));
        let other = ObjectId::generate().unwrap();
        for (path, expected) in [
            (".obsidian/a", Error::UnsafePath),
            ("notes/B.md", Error::PathConflict),
            ("Notes", Error::PathConflict),
        ] {
            let candidate = key
                .seal(
                    other,
                    None,
                    Mutation::Put {
                        path,
                        bytes: b"other",
                    },
                )
                .unwrap();
            assert_eq!(
                state
                    .verify(&key, entry(2, &candidate), candidate.as_received())
                    .err(),
                Some(expected)
            );
        }
        assert_eq!(state.cursor(), 1);
    }
}
