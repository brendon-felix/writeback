//! Per-file reconciliation, selective sync policy, and durable local application.

#[cfg(any(target_os = "linux", target_os = "macos"))]
pub mod apply;
mod selective_sync;

pub use selective_sync::{fold_name, same_name, validate_path, validate_sync_path, Exclusions};

use std::borrow::Cow;

/// The result of reconciling one file. No outcome changes the input revisions.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome<'a> {
    /// Keep these bytes. An empty file is still present.
    Present(Cow<'a, [u8]>),
    /// The reconciled file is absent.
    Deleted,
    /// No automatic resolution; both input revisions are preserved verbatim.
    Conflict {
        kind: ConflictKind,
        local: Option<&'a [u8]>,
        remote: Option<&'a [u8]>,
    },
}

/// Why two divergent changes could not be reconciled automatically.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConflictKind {
    IndependentCreation,
    DeleteVsEdit,
    Binary,
    OverlappingEdits,
}

/// Reconcile the last common `base` against current `local` and `remote` bytes.
/// `None` means absence, not an empty file. Identical revisions and one-sided
/// changes resolve by exact byte equality, even for binary data. When both sides
/// edited an existing file, line-based diff3 is attempted only if all three
/// inputs are UTF-8 without NUL bytes. A conflict never returns marker text.
/// Apply [`Exclusions`] first: an excluded path is skipped, not reconciled
/// with a synthetic `None`.
pub fn reconcile<'a>(
    base: Option<&[u8]>,
    local: Option<&'a [u8]>,
    remote: Option<&'a [u8]>,
) -> Outcome<'a> {
    let use_revision = |revision: Option<&'a [u8]>| match revision {
        Some(bytes) => Outcome::Present(Cow::Borrowed(bytes)),
        None => Outcome::Deleted,
    };
    if local == remote || remote == base {
        return use_revision(local);
    }
    if local == base {
        return use_revision(remote);
    }

    let conflict = |kind| Outcome::Conflict {
        kind,
        local,
        remote,
    };
    let (Some(base), Some(local), Some(remote)) = (base, local, remote) else {
        return conflict(if base.is_none() {
            ConflictKind::IndependentCreation
        } else {
            ConflictKind::DeleteVsEdit
        });
    };
    let (Some(base), Some(local), Some(remote)) = (
        mergeable_text(base),
        mergeable_text(local),
        mergeable_text(remote),
    ) else {
        return conflict(ConflictKind::Binary);
    };
    match diffy::merge(base, local, remote) {
        Ok(merged) => Outcome::Present(Cow::Owned(merged.into_bytes())),
        Err(_) => conflict(ConflictKind::OverlappingEdits),
    }
}

fn mergeable_text(bytes: &[u8]) -> Option<&str> {
    if bytes.contains(&0) {
        return None;
    }
    std::str::from_utf8(bytes).ok()
}
