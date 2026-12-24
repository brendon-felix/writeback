#![cfg(any(target_os = "linux", target_os = "macos"))]

use std::{fs, io, os::unix::fs::symlink};
use tempfile::tempdir;
use writeback_sync_core::apply::{
    ApplyJournal, ApplyPoint, ApplyStatus, DISPLACED_ENTRY, JOURNAL_DIR,
};
use writeback_sync_core::{reconcile, Outcome};

fn interrupt(at: ApplyPoint) -> impl FnMut(ApplyPoint) -> io::Result<()> {
    move |point| {
        if point == at {
            Err(io::Error::other("interrupted"))
        } else {
            Ok(())
        }
    }
}

fn snapshot(path: &std::path::Path) -> Option<Vec<u8>> {
    match fs::read(path) {
        Ok(data) => Some(data),
        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
        Err(e) => panic!("{e}"),
    }
}

#[test]
fn restart_at_each_boundary_for_create_replace_and_delete() {
    type Bytes<'a> = Option<&'a [u8]>;
    let operations: [(Bytes<'_>, Bytes<'_>); 3] = [
        (None, Some(b"")),
        (Some(b""), Some(b"new")),
        (Some(b"old"), None),
    ];
    for (before, after) in operations {
        for point in [
            ApplyPoint::JournalDurable,
            ApplyPoint::BeforeMutation,
            ApplyPoint::AfterFinalCheck,
            ApplyPoint::AfterMutation,
            ApplyPoint::DiskDurable,
        ] {
            let vault = tempdir().unwrap();
            let folder = vault.path().join("Folder");
            fs::create_dir(&folder).unwrap();
            let note = folder.join("Note.md");
            if let Some(bytes) = before {
                fs::write(&note, bytes).unwrap();
            }
            {
                let mut journal = ApplyJournal::open(vault.path()).unwrap();
                let result = if point == ApplyPoint::JournalDurable {
                    journal.prepare_with(
                        "Folder/Note.md",
                        before,
                        after,
                        b"base:7",
                        interrupt(point),
                    )
                } else {
                    journal
                        .prepare("Folder/Note.md", before, after, b"base:7")
                        .unwrap();
                    journal.recover_with(interrupt(point)).map(|_| ())
                };
                assert_eq!(result.unwrap_err().to_string(), "interrupted");
                let expected =
                    if matches!(point, ApplyPoint::AfterMutation | ApplyPoint::DiskDurable) {
                        after
                    } else {
                        before
                    };
                assert_eq!(snapshot(&note).as_deref(), expected, "{point:?}");
            }
            for _ in 0..2 {
                let mut journal = ApplyJournal::open(vault.path()).unwrap();
                let report = journal.recover().unwrap().unwrap();
                assert_eq!(report.path, "Folder/Note.md");
                assert_eq!(report.checkpoint, b"base:7");
                assert_eq!(report.status, ApplyStatus::Applied);
                assert_eq!(snapshot(&note).as_deref(), after);
            }
            let mut journal = ApplyJournal::open(vault.path()).unwrap();
            assert!(journal
                .acknowledge_with(interrupt(ApplyPoint::Acknowledged))
                .is_err());
            drop(journal);
            let mut journal = ApplyJournal::open(vault.path()).unwrap();
            assert!(journal.recover().unwrap().is_none());
            journal.acknowledge().unwrap();
            assert!(!vault
                .path()
                .join(JOURNAL_DIR)
                .join(DISPLACED_ENTRY)
                .exists());
            assert_eq!(snapshot(&note).as_deref(), after);
        }
    }
}

#[test]
fn pending_peek_does_not_apply_and_lease_matches_both_descriptors() {
    let vault = tempdir().unwrap();
    let other = tempdir().unwrap();
    let root = fs::File::open(vault.path()).unwrap();
    let wrong = fs::File::open(other.path()).unwrap();
    let mut journal = ApplyJournal::open(vault.path()).unwrap();
    let dir = fs::File::open(vault.path().join(JOURNAL_DIR)).unwrap();
    assert!(journal.holds(&root, &dir).unwrap());
    assert!(!journal.holds(&wrong, &dir).unwrap());
    assert!(!journal.holds(&root, &wrong).unwrap());
    assert!(journal.pending().unwrap().is_none());
    let path = "Note.md";
    journal
        .prepare(path, None, Some(b"new"), b"encrypted caller marker")
        .unwrap();
    let pending = journal.pending().unwrap().unwrap();
    assert_eq!(pending.path, path);
    assert_eq!(pending.checkpoint, b"encrypted caller marker");
    assert!(pending.before.is_none());
    assert!(pending.after.is_some());
    assert!(!vault.path().join(path).exists());
    assert_eq!(
        journal.recover().unwrap().unwrap().status,
        ApplyStatus::Applied
    );
}

#[test]
fn intervening_edits_before_mutation_stay_at_the_original_path() {
    for after in [Some(b"remote".as_slice()), None] {
        let vault = tempdir().unwrap();
        let note = vault.path().join("Note.md");
        fs::write(&note, b"old").unwrap();
        let mut journal = ApplyJournal::open(vault.path()).unwrap();
        journal
            .prepare("Note.md", Some(b"old"), after, b"8")
            .unwrap();
        drop(journal);
        fs::write(&note, b"local edit offline").unwrap();
        let mut journal = ApplyJournal::open(vault.path()).unwrap();
        for _ in 0..2 {
            assert_eq!(
                journal.recover().unwrap().unwrap().status,
                ApplyStatus::InterveningEdit {
                    disk_mutated: false,
                    displaced_edit: false
                }
            );
            assert_eq!(fs::read(&note).unwrap(), b"local edit offline");
        }
        journal.acknowledge().unwrap();
    }
}

#[test]
fn rechecks_after_hook_and_does_not_replace_a_concurrent_creation() {
    for point in [ApplyPoint::BeforeMutation, ApplyPoint::AfterFinalCheck] {
        let vault = tempdir().unwrap();
        let note = vault.path().join("Note.md");
        let mut journal = ApplyJournal::open(vault.path()).unwrap();
        journal
            .prepare("Note.md", None, Some(b"remote"), b"8")
            .unwrap();
        let report = journal
            .recover_with(|p| {
                if p == point {
                    fs::write(&note, b"local creation")?;
                }
                Ok(())
            })
            .unwrap()
            .unwrap();
        assert_eq!(
            report.status,
            ApplyStatus::InterveningEdit {
                disk_mutated: false,
                displaced_edit: false
            }
        );
        assert_eq!(fs::read(&note).unwrap(), b"local creation");
    }
}

#[test]
fn replace_and_delete_capture_edits_in_the_final_race_even_after_restart() {
    for after in [Some(b"new".as_slice()), None] {
        let vault = tempdir().unwrap();
        let note = vault.path().join("Note.md");
        fs::write(&note, b"old").unwrap();
        let mut journal = ApplyJournal::open(vault.path()).unwrap();
        journal
            .prepare("Note.md", Some(b"old"), after, b"8")
            .unwrap();
        assert!(journal
            .recover_with(|p| match p {
                ApplyPoint::AfterFinalCheck => fs::write(&note, b"local edit in final gap"),
                ApplyPoint::AfterMutation => Err(io::Error::other("interrupted")),
                _ => Ok(()),
            })
            .is_err());
        assert_eq!(snapshot(&note).as_deref(), after);
        drop(journal);
        let mut journal = ApplyJournal::open(vault.path()).unwrap();
        for _ in 0..2 {
            assert_eq!(
                journal.recover().unwrap().unwrap().status,
                ApplyStatus::InterveningEdit {
                    disk_mutated: true,
                    displaced_edit: true
                }
            );
            assert_eq!(
                fs::read(vault.path().join(JOURNAL_DIR).join(DISPLACED_ENTRY)).unwrap(),
                b"local edit in final gap"
            );
        }
    }
}

#[test]
fn post_mutation_edit_is_not_replayed_even_if_it_returns_to_the_old_bytes() {
    for (before, after) in [
        (Some(b"old".as_slice()), None),
        (Some(b"old".as_slice()), Some(b"new".as_slice())),
        (None, Some(b"new".as_slice())),
    ] {
        let vault = tempdir().unwrap();
        let note = vault.path().join("Note.md");
        if let Some(bytes) = before {
            fs::write(&note, bytes).unwrap();
        }
        let mut journal = ApplyJournal::open(vault.path()).unwrap();
        journal.prepare("Note.md", before, after, b"8").unwrap();
        assert!(journal
            .recover_with(interrupt(ApplyPoint::AfterMutation))
            .is_err());
        drop(journal);
        match before {
            Some(bytes) => fs::write(&note, bytes).unwrap(),
            None => fs::remove_file(&note).unwrap(),
        }
        let mut journal = ApplyJournal::open(vault.path()).unwrap();
        assert_eq!(
            journal.recover().unwrap().unwrap().status,
            ApplyStatus::InterveningEdit {
                disk_mutated: true,
                displaced_edit: false
            }
        );
        assert_eq!(snapshot(&note).as_deref(), before);
    }
}

#[test]
fn rejects_unsafe_or_obstructed_paths_and_never_deletes_directories() {
    let vault = tempdir().unwrap();
    let outside = tempdir().unwrap();
    let source = outside.path().join("Outside.md");
    fs::write(&source, b"outside").unwrap();
    symlink(outside.path(), vault.path().join("ParentLink")).unwrap();
    symlink(&source, vault.path().join("LeafLink")).unwrap();
    fs::create_dir(vault.path().join("Folder")).unwrap();
    fs::write(vault.path().join("Folder/Child"), b"child").unwrap();
    fs::write(vault.path().join("Exact.md"), b"exact").unwrap();
    let mut journal = ApplyJournal::open(vault.path()).unwrap();
    for path in [
        "../Outside.md",
        "/Outside.md",
        "./Exact.md",
        JOURNAL_DIR,
        "ParentLink/Outside.md",
        "LeafLink",
        "Folder",
        "Missing/Note",
        "exact.md",
    ] {
        assert!(
            journal.prepare(path, Some(b"outside"), None, b"8").is_err(),
            "{path}"
        );
        assert!(journal.recover().unwrap().is_none());
    }
    assert_eq!(fs::read(source).unwrap(), b"outside");
    assert_eq!(
        fs::read(vault.path().join("Folder/Child")).unwrap(),
        b"child"
    );
    assert_eq!(fs::read(vault.path().join("Exact.md")).unwrap(), b"exact");
}

#[test]
fn swapped_parent_or_leaf_is_not_followed_during_replay() {
    for swap_parent in [true, false] {
        let vault = tempdir().unwrap();
        let outside = tempdir().unwrap();
        fs::write(outside.path().join("Note.md"), b"base").unwrap();
        fs::create_dir(vault.path().join("Folder")).unwrap();
        fs::write(vault.path().join("Folder/Note.md"), b"base").unwrap();
        let mut journal = ApplyJournal::open(vault.path()).unwrap();
        journal
            .prepare("Folder/Note.md", Some(b"base"), None, b"8")
            .unwrap();
        let result = journal.recover_with(|p| {
            if p == ApplyPoint::BeforeMutation {
                if swap_parent {
                    fs::rename(vault.path().join("Folder"), vault.path().join("Moved"))?;
                    symlink(outside.path(), vault.path().join("Folder"))?;
                } else {
                    fs::remove_file(vault.path().join("Folder/Note.md"))?;
                    symlink(
                        outside.path().join("Note.md"),
                        vault.path().join("Folder/Note.md"),
                    )?;
                }
            }
            Ok(())
        });
        assert!(result.is_err());
        assert_eq!(fs::read(outside.path().join("Note.md")).unwrap(), b"base");
        assert!(journal.recover().is_err());
        assert!(vault.path().join(JOURNAL_DIR).join("intent").exists());
    }
}

#[test]
fn rejects_symlinked_journal_and_exclusive_open_or_pending_collision() {
    let vault = tempdir().unwrap();
    let outside = tempdir().unwrap();
    let path = vault.path().join(JOURNAL_DIR);
    symlink(outside.path(), &path).unwrap();
    assert!(ApplyJournal::open(vault.path()).is_err());
    fs::remove_file(path).unwrap();
    let mut journal = ApplyJournal::open(vault.path()).unwrap();
    assert!(ApplyJournal::open(vault.path()).is_err());
    journal.prepare("Note.md", None, None, b"8").unwrap();
    assert!(journal.prepare("Other.md", None, None, b"9").is_err());
    assert_eq!(
        journal.recover().unwrap().unwrap().status,
        ApplyStatus::Applied
    );
}

#[test]
fn accepts_exact_reconciler_output_and_rejects_tampered_staging() {
    let vault = tempdir().unwrap();
    let note = vault.path().join("Note.md");
    let before = b"A\nkeep\nb\n";
    fs::write(&note, before).unwrap();
    let Outcome::Present(result) =
        reconcile(Some(b"a\nkeep\nb\n"), Some(before), Some(b"a\nkeep\nB\n"))
    else {
        panic!("expected merge");
    };
    assert_eq!(result.as_ref(), b"A\nkeep\nB\n");
    let mut journal = ApplyJournal::open(vault.path()).unwrap();
    journal
        .prepare("Note.md", Some(before), Some(&result), b"8")
        .unwrap();
    let stage = vault.path().join(JOURNAL_DIR).join(DISPLACED_ENTRY);
    fs::write(&stage, b"tampered").unwrap();
    assert!(journal.recover().is_err());
    assert_eq!(fs::read(&note).unwrap(), before);
    fs::write(stage, &result).unwrap();
    assert_eq!(
        journal.recover().unwrap().unwrap().status,
        ApplyStatus::Applied
    );
    assert_eq!(fs::read(note).unwrap(), result.as_ref());
}
