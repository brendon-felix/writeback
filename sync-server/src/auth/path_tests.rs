use axum::{Router, http::StatusCode as Code};
use serde_json::{Value, json};

use super::tests::{app, call, config, create, token};

fn document(vault: &str, id: &str) -> String {
    format!("/v2/vaults/{vault}/documents/{id}")
}

fn put(head: Option<i64>, path: Option<&str>) -> Value {
    json!({"expected_head":head,"content_base64":"eA==","path":path})
}

async fn write(server: &Router, owner: &str, url: &str, key: &str, body: Value) -> (Code, Value) {
    let method = if url.ends_with("/delete") || url.ends_with("/restore") {
        "POST"
    } else {
        "PUT"
    };
    call(server, method, url, Some(owner), Some((key, body))).await
}

fn conflict(reply: (Code, Value)) {
    assert_eq!(reply.0, Code::CONFLICT, "{}", reply.1);
    assert_eq!(reply.1["error"], "path_conflict");
    assert!(reply.1.get("current_head").is_none());
}

#[tokio::test]
async fn reservations_are_vault_scoped_atomic_and_alias_aware() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("v2.db");
    let cfg = config();
    let owner = token("user_alice", "session_a");
    let server = app(&db, &cfg);
    let peer = app(&db, &cfg); // A separate SQLite connection, not just the same mutex.
    let caps = "/v2/capabilities";
    assert_eq!(
        call(&server, "GET", caps, None, None).await.0,
        Code::UNAUTHORIZED
    );
    assert_eq!(
        call(&server, "GET", caps, Some(&owner), None).await,
        (Code::OK, json!({"path_reservations":1}))
    );
    let vault = create(&server, &owner, "A").await;
    let a = document(&vault, "a");
    let b = document(&vault, "b");
    let path_a = "Café/Straße.md";
    let path_b = "CAFE\u{301}./STRASSE.MD ";
    let (a_reply, b_reply) = tokio::join!(
        write(&server, &owner, &a, "first_a", put(None, Some(path_a))),
        write(&peer, &owner, &b, "first_b", put(None, Some(path_b))),
    );
    let (winner, original, winner_key, winner_path, loser, loser_key, loser_path) =
        if a_reply.0 == Code::CREATED {
            conflict(b_reply);
            (&a, a_reply.1, "first_a", path_a, &b, "first_b", path_b)
        } else {
            conflict(a_reply);
            assert_eq!(b_reply.0, Code::CREATED);
            (&b, b_reply.1, "first_b", path_b, &a, "first_a", path_a)
        };
    assert_eq!(original["revision"], 1);
    assert_eq!(original["path"], winner_path);
    let other_vault = create(&server, &owner, "B").await;
    assert_eq!(
        write(
            &server,
            &owner,
            &document(&other_vault, "other"),
            "free",
            put(None, Some(loser_path))
        )
        .await
        .0,
        Code::CREATED
    );
    for path in ["CAFÉ", "café/strasse.md/deeper.md", "café/sibling.md"] {
        conflict(write(&server, &owner, loser, loser_key, put(None, Some(path))).await);
    }
    let stale = write(
        &server,
        &owner,
        loser,
        loser_key,
        put(Some(1), Some(loser_path)),
    )
    .await;
    assert_eq!(
        stale,
        (
            Code::CONFLICT,
            json!({"error":"stale_head","current_head":null})
        )
    );
    let moved = write(
        &server,
        &owner,
        winner,
        "moved",
        put(Some(1), Some("Archive/Else.md")),
    )
    .await;
    assert_eq!(moved.0, Code::CREATED);
    assert_eq!(moved.1["revision"], 2);
    assert_eq!(
        write(
            &server,
            &owner,
            loser,
            loser_key,
            put(None, Some(loser_path))
        )
        .await
        .1["revision"],
        3
    );
    assert_eq!(
        write(
            &server,
            &owner,
            winner,
            winner_key,
            put(None, Some(winner_path))
        )
        .await,
        (Code::CREATED, original)
    );
    assert_eq!(
        call(
            &server,
            "POST",
            "/v2/sessions/session_a/revoke",
            Some(&owner),
            None
        )
        .await
        .0,
        Code::NO_CONTENT
    );
    assert_eq!(
        call(&server, "GET", caps, Some(&owner), None).await.0,
        Code::UNAUTHORIZED
    );
}

#[tokio::test]
async fn rename_checks_tombstones_but_creation_can_reuse_a_free_path() {
    let dir = tempfile::tempdir().unwrap();
    let cfg = config();
    let server = app(&dir.path().join("v2.db"), &cfg);
    let owner = token("user_alice", "session_a");
    let vault = create(&server, &owner, "A").await;
    let a = document(&vault, "a");
    let b = document(&vault, "b");
    let c = document(&vault, "c");
    let delete_a = format!("{a}/delete");
    let restore_a = format!("{a}/restore");
    assert_eq!(
        write(&server, &owner, &a, "a", put(None, Some("old.md")))
            .await
            .0,
        Code::CREATED
    );
    assert_eq!(
        write(
            &server,
            &owner,
            &delete_a,
            "del_a",
            json!({"expected_head":1})
        )
        .await
        .0,
        Code::CREATED
    );
    assert_eq!(
        write(&server, &owner, &b, "b", put(None, Some("other.md")))
            .await
            .0,
        Code::CREATED
    );
    conflict(write(&server, &owner, &b, "ren_b", put(Some(3), Some("OLD.MD"))).await);
    assert_eq!(
        write(&server, &owner, &c, "c", put(None, Some("Old.md")))
            .await
            .1["revision"],
        4
    );
    let restore = json!({"expected_head":2,"source_revision":1});
    conflict(write(&server, &owner, &restore_a, "rest", restore.clone()).await);
    conflict(write(&server, &owner, &a, "resurrect", put(Some(2), None)).await);
    // Case-only rename is the same portable key and doesn't hit the tombstone gate.
    assert_eq!(
        write(&server, &owner, &c, "recase", put(Some(4), Some("OLD.md")))
            .await
            .1["revision"],
        5
    );
    assert_eq!(
        write(
            &server,
            &owner,
            &format!("{c}/delete"),
            "del_c",
            json!({"expected_head":5})
        )
        .await
        .0,
        Code::CREATED
    );
    let restored = write(&server, &owner, &restore_a, "rest", restore).await;
    assert_eq!(restored.0, Code::CREATED);
    assert_eq!(restored.1["revision"], 7);
    assert_eq!(restored.1["path"], "old.md");
}

#[tokio::test]
async fn migration_preserves_all_legacy_conflicts_and_old_receipts() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("v2.db");
    let cfg = config();
    let owner = token("user_alice", "session_a");
    let server = app(&db, &cfg);
    let vault = create(&server, &owner, "Legacy").await;
    let a = document(&vault, "a");
    let b = document(&vault, "b");
    let c = document(&vault, "c");
    let original = write(&server, &owner, &a, "old_key", put(None, Some("Topic"))).await;
    assert_eq!(original.0, Code::CREATED);
    drop(server);
    let conn = rusqlite::Connection::open(&db).unwrap();
    conn.execute_batch(
        "DROP TRIGGER plain_vault_id_not_opaque; DROP TABLE opaque_chunks; DROP TABLE opaque_revisions; DROP TABLE opaque_vaults; DROP TABLE v2_live_directories; DROP TABLE v2_head_paths; PRAGMA user_version=3;",
    )
    .unwrap();
    conn.execute(
        "INSERT INTO v2_revisions (vault_id, revision, document_id, kind, content, path, timestamp) VALUES (?1,2,'b','put',X'78','TOPIC',0), (?1,3,'nested','put',X'78','Topic/Child',0)",
        [&vault],
    ).unwrap();
    drop(conn);
    let server = app(&db, &cfg);
    assert_eq!(
        write(&server, &owner, &a, "old_key", put(None, Some("Topic"))).await,
        original
    );
    assert_eq!(
        write(&server, &owner, &b, "edit", put(Some(2), None))
            .await
            .1["revision"],
        4
    );
    conflict(write(&server, &owner, &b, "alias", put(Some(4), Some("topic"))).await);
    assert_eq!(
        write(
            &server,
            &owner,
            &a,
            "move_a",
            put(Some(1), Some("Elsewhere"))
        )
        .await
        .0,
        Code::CREATED
    );
    conflict(write(&server, &owner, &c, "c", put(None, Some("topic"))).await);
    assert_eq!(
        write(
            &server,
            &owner,
            &format!("{b}/delete"),
            "del_b",
            json!({"expected_head":4})
        )
        .await
        .0,
        Code::CREATED
    );
    conflict(write(&server, &owner, &c, "c", put(None, Some("topic"))).await);
    assert_eq!(
        write(
            &server,
            &owner,
            &document(&vault, "nested"),
            "move_nested",
            put(Some(3), Some("Free"))
        )
        .await
        .0,
        Code::CREATED
    );
    assert_eq!(
        write(&server, &owner, &c, "c", put(None, Some("topic")))
            .await
            .1["revision"],
        8
    );
}
