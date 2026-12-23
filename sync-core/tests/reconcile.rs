use std::borrow::Cow;
use writeback_sync_core::{reconcile, ConflictKind, Outcome};

fn present(bytes: &[u8]) -> Outcome<'_> {
    Outcome::Present(Cow::Borrowed(bytes))
}

fn conflict<'a>(
    kind: ConflictKind,
    local: Option<&'a [u8]>,
    remote: Option<&'a [u8]>,
) -> Outcome<'a> {
    Outcome::Conflict {
        kind,
        local,
        remote,
    }
}

#[test]
fn merges_disjoint_markdown_edits_without_normalizing_bytes() {
    let base = "# Café\r\n\r\nFirst\r\n\r\nLast";
    let local = "# Café\r\n\r\n**First**\r\n\r\nLast";
    let remote = "# Café\r\n\r\nFirst\r\n\r\n_Last_";
    let expected = "# Café\r\n\r\n**First**\r\n\r\n_Last_";
    for (local, remote) in [(local, remote), (remote, local)] {
        assert_eq!(
            reconcile(
                Some(base.as_bytes()),
                Some(local.as_bytes()),
                Some(remote.as_bytes()),
            ),
            present(expected.as_bytes()),
        );
    }
}

#[test]
fn resolves_unchanged_equal_and_one_sided_edits() {
    let base = Some(b"base".as_slice());
    let edit = Some(b"edit".as_slice());
    assert_eq!(reconcile(base, base, base), present(b"base"));
    assert_eq!(reconcile(base, base, edit), present(b"edit"));
    assert_eq!(reconcile(base, edit, base), present(b"edit"));
    assert_eq!(reconcile(base, edit, edit), present(b"edit"));
}

#[test]
fn absent_and_empty_have_distinct_outcomes() {
    let base = Some(b"base".as_slice());
    let empty = Some(b"".as_slice());
    assert_eq!(reconcile(None, None, None), Outcome::Deleted);
    assert_eq!(reconcile(base, None, None), Outcome::Deleted);
    assert_eq!(reconcile(base, base, None), Outcome::Deleted);
    assert_eq!(reconcile(base, None, base), Outcome::Deleted);
    assert_eq!(reconcile(base, base, empty), present(b""));
    assert_eq!(reconcile(empty, None, empty), Outcome::Deleted);
    assert_eq!(reconcile(None, None, empty), present(b""));
    assert_eq!(reconcile(None, empty, None), present(b""));
    assert_eq!(reconcile(None, empty, empty), present(b""));
}

#[test]
fn preserves_both_independent_creations_even_if_one_is_empty() {
    let local = Some(b"".as_slice());
    let remote = Some(b"created".as_slice());
    assert_eq!(reconcile(None, remote, remote), present(b"created"));
    assert_eq!(
        reconcile(None, local, remote),
        conflict(ConflictKind::IndependentCreation, local, remote),
    );
}

#[test]
fn preserves_deletion_and_edit_in_both_directions() {
    let base = Some(b"base".as_slice());
    let edit = Some(b"".as_slice());
    for (local, remote) in [(None, edit), (edit, None)] {
        assert_eq!(
            reconcile(base, local, remote),
            conflict(ConflictKind::DeleteVsEdit, local, remote),
        );
    }
}

#[test]
fn overlapping_edits_return_original_revisions_not_conflict_markers() {
    let base = Some(b"# Title\n\nOriginal\n".as_slice());
    let local = Some(b"# Title\n\n**Local**\n".as_slice());
    let remote = Some(b"# Title\n\n*Remote*\n".as_slice());
    assert_eq!(
        reconcile(base, local, remote),
        conflict(ConflictKind::OverlappingEdits, local, remote),
    );
}

#[test]
fn binary_changes_resolve_only_when_not_divergent() {
    let binary = Some(b"\xff".as_slice());
    let text = Some(b"text".as_slice());
    assert_eq!(reconcile(text, binary, text), present(b"\xff"));
    assert_eq!(reconcile(text, binary, binary), present(b"\xff"));
    for bytes in [b"\xff".as_slice(), b"valid UTF-8 with \0"] {
        let binary = Some(bytes);
        let other_text = Some(b"other".as_slice());
        for (base, local, remote) in [
            (binary, text, other_text),
            (text, binary, other_text),
            (text, other_text, binary),
        ] {
            assert_eq!(
                reconcile(base, local, remote),
                conflict(ConflictKind::Binary, local, remote),
            );
        }
    }
}
