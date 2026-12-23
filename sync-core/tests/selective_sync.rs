use writeback_sync_core::{validate_path, Exclusions};

#[test]
fn exclusions_match_only_exact_paths_and_descendants() {
    let exclusions = Exclusions::new("Private\r\n\r\nDrafts/Archive\r\nPrivate\r\nRésumé.md\r\n")
        .expect("valid exclusions");
    for path in [
        "Private",
        "Private/note.md",
        "Private/subfolder/image.png",
        "Drafts/Archive",
        "Drafts/Archive/old.md",
        "Résumé.md",
    ] {
        assert!(exclusions.contains(path), "should exclude {path:?}");
    }
    for path in [
        "Private Notes/note.md",
        "private/note.md",
        "Other/Private/note.md",
        "Drafts",
        "Drafts/Archive.md",
        "Drafts/New.md",
        "Re\u{301}sume\u{301}.md",
        "Private/../note.md",
    ] {
        assert!(!exclusions.contains(path), "should not match {path:?}");
    }
    assert!(!Exclusions::new("\n\r\n").unwrap().contains("Note.md"));
}

#[test]
fn exclusions_preserve_spaces_and_reject_invalid_entries() {
    let exclusions = Exclusions::new(" Private\nTwo Words").unwrap();
    assert!(exclusions.contains(" Private/note.md"));
    assert!(exclusions.contains("Two Words/note.md"));
    assert!(!exclusions.contains("Private/note.md"));

    for path in ["../escape", ".hidden", "Folder/", "Folder ", "aux.txt"] {
        let error = Exclusions::new(&format!("Good\r\n\r\n{path}")).unwrap_err();
        assert!(error.starts_with("exclusion line 3:"), "{error}");
    }
}

#[test]
fn validates_portable_paths_without_transforming_them() {
    for path in [
        "README.md",
        "Project Notes/2026.12.22.md",
        "Café/朝の記録.md",
        "note..draft.md",
        "com10.txt",
        "Auxiliary/note.md",
    ] {
        assert!(validate_path(path).is_ok(), "should accept {path:?}");
    }
    assert!(validate_path(&"x".repeat(255)).is_ok());
}

#[test]
fn rejects_ambiguous_and_nonportable_paths() {
    for path in [
        "",
        "/absolute.md",
        "C:/absolute.md",
        "C:drive-relative.md",
        "//network/share",
        "folder/",
        "folder//note.md",
        "folder/./note.md",
        "folder/../note.md",
        ".git/config",
        "folder/.hidden.md",
        "folder\\note.md",
        "file:stream",
        "question?.md",
        "star*.md",
        "pipe|.md",
        "quote\".md",
        "less<.md",
        "greater>.md",
        "null\0.md",
        "tab\t.md",
        "line\n.md",
        "return\r.md",
        "ctrl\u{7f}.md",
        "trailing-space /note.md",
        "trailing-dot./note.md",
        "CON",
        "dir/prn.md",
        "NUL.tar.gz",
        "aux .md",
        "COM1/note.md",
        "lPt9.txt",
        "COM¹.txt",
        "LPT²",
        "CONOUT$.md",
    ] {
        assert!(validate_path(path).is_err(), "should reject {path:?}");
    }
    assert!(validate_path(&"x".repeat(256)).is_err());
}
