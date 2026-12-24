use std::{fs, path::Path, process::Command};

use axum::{Router, http::StatusCode as Code};
use serde_json::{Value, json};

use super::tests::{app, call, config, token};

fn sqlite(dir: &Path, db: &str, commands: &[&str]) -> String {
    // All SQLite paths are fixed under a fresh synthetic directory. Don't load ~/.sqliterc.
    fs::write(dir.join("empty.sqliteinit"), []).unwrap();
    let output = Command::new("sqlite3")
        .current_dir(dir)
        .args([
            "-batch",
            "-bail",
            "-init",
            "empty.sqliteinit",
            "-readonly",
            db,
        ])
        .args(commands)
        .output()
        .expect("install the sqlite3 CLI to run the backup/restore rehearsal");
    assert!(
        output.status.success(),
        "sqlite3 {db}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap().trim_end().into()
}

async fn request(
    router: &Router,
    method: &str,
    uri: &str,
    auth: &str,
    body: Option<(&str, Value)>,
    expected: Code,
) -> Value {
    let (status, data) = call(router, method, uri, Some(auth), body).await;
    assert_eq!(status, expected, "{method} {uri}: {data}");
    data
}

#[tokio::test]
#[ignore = "requires the sqlite3 CLI; run explicitly for the backup/restore rehearsal"]
async fn sqlite_backup_restore_preserves_v2_state() {
    let scratch = tempfile::tempdir().unwrap();
    let source = scratch.path().join("source");
    let snapshot = scratch.path().join("snapshot");
    let restored = scratch.path().join("restored");
    for dir in [&source, &snapshot, &restored] {
        fs::create_dir(dir).unwrap();
    }
    let db = source.join("source.db");
    let mut cfg = config();
    cfg.allowed_subjects = Some(vec!["user_alice".into(), "user_bob".into()]);
    let original = app(&db, &cfg);
    // Keep an idle connection alive so the online backup has real WAL data to copy.
    // WAL is explicitly enabled here as a test condition, not a deployment default.
    let wal = rusqlite::Connection::open(&db).unwrap();
    assert_eq!(
        wal.query_row("PRAGMA journal_mode=WAL", [], |row| row.get::<_, String>(0))
            .unwrap(),
        "wal"
    );

    let owner = token("user_alice", "session_owner");
    let other = token("user_bob", "session_other");
    let early = token("user_alice", "session_early");
    let late = token("user_alice", "session_late");
    let catalog = "/v2/vaults";
    let create = || Some(("vault_key", json!({"name":"Synthetic Backup"})));
    let vault = request(&original, "POST", catalog, &owner, create(), Code::CREATED).await;
    let root = format!("{catalog}/{}", vault["id"].as_str().unwrap());
    let doc = format!("{root}/documents/note");
    let changes = format!("{root}/changes");
    let deleted = format!("{root}/deleted");
    let put = || {
        Some((
            "first_key",
            json!({"expected_head":null,"content_base64":"AP8=","path":"Test/Original.md"}),
        ))
    };
    let first = request(&original, "PUT", &doc, &owner, put(), Code::CREATED).await;
    let second = request(
        &original,
        "PUT",
        &doc,
        &owner,
        Some((
            "update_key",
            json!({"expected_head":first["revision"],"content_base64":"YWJj","path":"Test/Renamed.md"}),
        )),
        Code::CREATED,
    )
    .await;
    let tombstone = request(
        &original,
        "POST",
        &format!("{doc}/delete"),
        &owner,
        Some(("delete_key", json!({"expected_head":second["revision"]}))),
        Code::CREATED,
    )
    .await;
    let early_revoke = "/v2/sessions/session_early/revoke";
    let late_revoke = "/v2/sessions/session_late/revoke";
    let me = "/v2/me";
    request(&original, "GET", me, &early, None, Code::OK).await;
    request(
        &original,
        "POST",
        early_revoke,
        &owner,
        None,
        Code::NO_CONTENT,
    )
    .await;
    request(&original, "GET", me, &early, None, Code::UNAUTHORIZED).await;
    request(&original, "GET", me, &late, None, Code::OK).await;

    let journal = request(&original, "GET", &changes, &owner, None, Code::OK).await;
    assert_eq!(journal["items"], json!([first, second, tombstone]));
    assert_eq!(journal["snapshot_revision"], tombstone["revision"]);
    let history_uri = format!("{doc}/revisions/{}", first["revision"]);
    let history = request(&original, "GET", &history_uri, &owner, None, Code::OK).await;
    assert_eq!(history["content_base64"], "AP8=");
    assert_eq!(history["path"], "Test/Original.md");
    let head = request(&original, "GET", &doc, &owner, None, Code::OK).await;
    assert_eq!(head["kind"], "delete");
    assert_eq!(head["content_base64"], Value::Null);
    let trash = request(&original, "GET", &deleted, &owner, None, Code::OK).await;
    assert_eq!(trash["items"], json!([tombstone]));
    assert!(fs::metadata(source.join("source.db-wal")).unwrap().len() > 32);

    // Opaque packets are synthetic byte fixtures, not a client encryption test.
    let opaque = "/v2/encrypted-vaults/01234567-89ab-4cde-8123-456789abcdef";
    let opaque_revisions = format!("{opaque}/revisions");
    let opaque_changes = format!("{opaque}/changes");
    let opaque_first = format!("{opaque_revisions}/1");
    let opaque_second = format!("{opaque_revisions}/2");
    let enroll = || Some(("", json!({"check":"AP8"})));
    let packet = |commit, parent, cursor, envelope| {
        Some((
            "",
            json!({"object_id":"AAAAAAAAAAAAAAAAAAAAAQ", "commit_id":commit,
            "expected_parent":parent, "expected_cursor":cursor, "envelope":envelope}),
        ))
    };
    let a = "AAAAAAAAAAAAAAAAAAAAAg";
    let b = "AAAAAAAAAAAAAAAAAAAAAw";
    let c = "AAAAAAAAAAAAAAAAAAAABA";
    let enrollment = request(&original, "PUT", opaque, &owner, enroll(), Code::CREATED).await;
    let receipt = request(
        &original,
        "POST",
        &opaque_revisions,
        &owner,
        packet(a, None, 0, "-P8"),
        Code::OK,
    )
    .await;
    let opaque_cut = request(&original, "GET", &opaque_changes, &owner, None, Code::OK).await;
    assert_eq!(opaque_cut["through"], 1);
    assert_eq!(opaque_cut["changes"], json!([receipt]));

    // Run the same online backup command as the runbook against the still-open DB.
    let format = "PRAGMA application_id; PRAGMA user_version;";
    let expected_format = sqlite(&source, "source.db", &[format]);
    assert!(expected_format.starts_with("1463964466\n"));
    sqlite(
        &source,
        "source.db",
        &[".timeout 5000", ".backup '../snapshot/snapshot.db'"],
    );

    let missed_uri = format!("{root}/documents/after_snapshot");
    let after_body = || {
        Some((
            "after_key",
            json!({"expected_head":null,"content_base64":"eg=="}),
        ))
    };
    let missed = request(
        &original,
        "PUT",
        &missed_uri,
        &owner,
        after_body(),
        Code::CREATED,
    )
    .await;
    request(
        &original,
        "POST",
        late_revoke,
        &owner,
        None,
        Code::NO_CONTENT,
    )
    .await;
    request(&original, "GET", me, &late, None, Code::UNAUTHORIZED).await;
    assert_eq!(
        request(&original, "GET", &changes, &owner, None, Code::OK).await["snapshot_revision"],
        missed["revision"],
    );

    request(
        &original,
        "POST",
        &opaque_revisions,
        &owner,
        packet(b, Some(a), 1, "Aw"),
        Code::OK,
    )
    .await;
    assert_eq!(
        request(&original, "GET", &opaque_second, &owner, None, Code::OK).await["commit_id"],
        b
    );

    // Materialize the backup artifact into a fresh recovery location, never over the source.
    let recovered_db = restored.join("recovered.db");
    assert!(fs::copy(snapshot.join("snapshot.db"), &recovered_db).unwrap() > 0);
    assert_eq!(
        sqlite(&restored, "recovered.db", &[format]),
        expected_format
    );
    assert_eq!(
        sqlite(&restored, "recovered.db", &["PRAGMA integrity_check;"]),
        "ok"
    );
    assert_eq!(
        sqlite(&restored, "recovered.db", &["PRAGMA foreign_key_check;"]),
        ""
    );
    assert_eq!(
        sqlite(
            &restored,
            "recovered.db",
            &["SELECT issuer FROM v2_config;"]
        ),
        cfg.issuer
    );
    let mut wrong_issuer = cfg.clone();
    wrong_issuer.issuer = "https://different-issuer.invalid".into();
    let error = crate::open_v2(&recovered_db, wrong_issuer).unwrap_err();
    assert_eq!(
        error.to_string(),
        "database is bound to a different OIDC issuer"
    );
    let recovered = app(&recovered_db, &cfg);
    request(&recovered, "GET", "/health", &owner, None, Code::OK).await;
    assert_eq!(
        request(&recovered, "GET", me, &owner, None, Code::OK).await,
        json!({"issuer":cfg.issuer,"subject":"user_alice","session_id":"session_owner"}),
    );
    assert_eq!(
        request(&recovered, "GET", catalog, &owner, None, Code::OK).await["items"],
        json!([vault])
    );
    assert_eq!(
        request(&recovered, "GET", catalog, &other, None, Code::OK).await["items"],
        json!([])
    );
    request(&recovered, "GET", &doc, &other, None, Code::NOT_FOUND).await;
    assert_eq!(
        request(&recovered, "GET", &history_uri, &owner, None, Code::OK).await,
        history
    );
    assert_eq!(
        request(&recovered, "GET", &doc, &owner, None, Code::OK).await,
        head
    );
    assert_eq!(
        request(&recovered, "GET", &deleted, &owner, None, Code::OK).await,
        trash
    );
    assert_eq!(
        request(&recovered, "POST", catalog, &owner, create(), Code::CREATED).await,
        vault
    );
    // The old PUT expected no head; a successful replay against a tombstone needs its receipt.
    assert_eq!(
        request(&recovered, "PUT", &doc, &owner, put(), Code::CREATED).await,
        first
    );
    assert_eq!(
        request(&recovered, "GET", catalog, &owner, None, Code::OK).await["items"],
        json!([vault])
    );
    assert_eq!(
        request(&recovered, "GET", &changes, &owner, None, Code::OK).await,
        journal
    );
    request(
        &recovered,
        "GET",
        &missed_uri,
        &owner,
        None,
        Code::NOT_FOUND,
    )
    .await;
    request(&recovered, "GET", me, &early, None, Code::UNAUTHORIZED).await;
    // A post-snapshot revocation is absent; the recovered origin must stay gated.
    request(&recovered, "GET", me, &late, None, Code::OK).await;
    request(
        &recovered,
        "POST",
        late_revoke,
        &owner,
        None,
        Code::NO_CONTENT,
    )
    .await;
    request(&recovered, "GET", me, &late, None, Code::UNAUTHORIZED).await;

    let revive = || {
        Some((
            "restore_key",
            json!({"expected_head":tombstone["revision"],"source_revision":first["revision"]}),
        ))
    };
    let restore_uri = format!("{doc}/restore");
    let revived = request(
        &recovered,
        "POST",
        &restore_uri,
        &owner,
        revive(),
        Code::CREATED,
    )
    .await;
    // Revision numbers can be reused after a rollback: don't reconnect a client with stale cursors.
    assert_eq!(revived["revision"], missed["revision"]);
    assert_eq!(revived["source_revision"], first["revision"]);
    assert_eq!(
        request(&recovered, "GET", &doc, &owner, None, Code::OK).await["content_base64"],
        "AP8="
    );
    assert_eq!(
        request(&recovered, "GET", &deleted, &owner, None, Code::OK).await["items"],
        json!([])
    );
    assert_eq!(
        request(&recovered, "GET", opaque, &owner, None, Code::OK).await,
        enrollment
    );
    assert_eq!(
        request(&recovered, "PUT", opaque, &owner, enroll(), Code::OK).await,
        enrollment
    );
    request(&recovered, "GET", opaque, &other, None, Code::NOT_FOUND).await;
    request(&recovered, "GET", opaque, &late, None, Code::UNAUTHORIZED).await;
    assert_eq!(
        request(&recovered, "GET", &opaque_first, &owner, None, Code::OK).await["envelope"],
        "-P8"
    );
    request(
        &recovered,
        "GET",
        &opaque_second,
        &owner,
        None,
        Code::NOT_FOUND,
    )
    .await;
    assert_eq!(
        request(
            &recovered,
            "POST",
            &opaque_revisions,
            &owner,
            packet(a, None, 0, "-P8"),
            Code::OK
        )
        .await,
        receipt
    );
    assert_eq!(
        request(
            &recovered,
            "POST",
            &opaque_revisions,
            &owner,
            packet(a, None, 0, "AQ"),
            Code::CONFLICT
        )
        .await["error"],
        "commit_reused"
    );
    assert_eq!(
        request(&recovered, "GET", &opaque_changes, &owner, None, Code::OK).await,
        opaque_cut
    );
    assert_eq!(
        request(
            &recovered,
            "POST",
            &opaque_revisions,
            &owner,
            packet(c, Some(b), 2, "BA"),
            Code::CONFLICT
        )
        .await["error"],
        "cursor_ahead"
    );
    let replacement = request(
        &recovered,
        "POST",
        &opaque_revisions,
        &owner,
        packet(c, Some(a), 1, "BA"),
        Code::OK,
    )
    .await;
    assert_eq!(replacement["revision"], 2);
    drop(recovered);
    let reopened = app(&recovered_db, &cfg);
    assert_eq!(
        request(&reopened, "GET", &opaque_second, &owner, None, Code::OK).await,
        json!({"revision": 2, "object_id":"AAAAAAAAAAAAAAAAAAAAAQ", "commit_id":c, "envelope":"BA"})
    );
    request(&reopened, "GET", me, &late, None, Code::UNAUTHORIZED).await;
    assert_eq!(
        request(
            &reopened,
            "POST",
            &restore_uri,
            &owner,
            revive(),
            Code::CREATED
        )
        .await,
        revived
    );
    assert_eq!(
        request(&reopened, "GET", &changes, &owner, None, Code::OK).await["items"],
        json!([first, second, tombstone, revived])
    );
}
