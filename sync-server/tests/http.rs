use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode},
};
use serde_json::{Value, json};
use tower::ServiceExt as _;
use writeback_sync_server::open;

async fn response(app: &Router, method: &str, uri: &str, body: Value) -> (StatusCode, Value) {
    let body = if body.is_null() {
        Body::empty()
    } else {
        Body::from(body.to_string())
    };
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(method)
                .uri(uri)
                .header("content-type", "application/json")
                .body(body)
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    let bytes = to_bytes(response.into_body(), 512 * 1024).await.unwrap();
    (
        status,
        serde_json::from_slice(&bytes)
            .unwrap_or_else(|_| Value::String(String::from_utf8_lossy(&bytes).into_owned())),
    )
}

async fn request(
    app: &Router,
    method: &str,
    uri: &str,
    body: Value,
    expected: StatusCode,
) -> Value {
    let (status, data) = response(app, method, uri, body).await;
    assert_eq!(status, expected, "{method} {uri}: {data}");
    data
}

async fn get(app: &Router, uri: &str) -> Value {
    request(app, "GET", uri, Value::Null, StatusCode::OK).await
}

async fn create(app: &Router, method: &str, uri: &str, body: Value) -> Value {
    request(app, method, uri, body, StatusCode::CREATED).await
}

#[tokio::test]
async fn history_preserves_paths_and_allows_cas_recreation() {
    let app = open(":memory:").unwrap();
    assert_eq!(get(&app, "/health").await, json!({"status":"ok"}));
    assert_eq!(
        get(&app, "/v1/usage").await,
        json!({"live_bytes":0,"history_bytes":0})
    );
    let note = "/v1/documents/opaque_id";
    let liveness = |expected_head| json!({"expected_head": expected_head});
    let first = create(
        &app,
        "PUT",
        note,
        json!({"expected_head":null,"content_base64":"AP8=","path":"Notes/旧.md"}),
    )
    .await;
    assert_eq!(first["document_id"], "opaque_id");
    assert_eq!(first["kind"], "put");
    assert!(first["timestamp"].as_i64().unwrap() >= 1_000_000_000_000);
    create(
        &app,
        "PUT",
        "/v1/documents/unrelated",
        json!({"expected_head":null,"content_base64":"YQ=="}),
    )
    .await;
    let second = create(
        &app,
        "PUT",
        note,
        json!({"expected_head":first["revision"],"content_base64":"YWJj","path":"Notes/New.md"}),
    )
    .await;
    assert_eq!(
        get(&app, "/v1/usage").await,
        json!({"live_bytes":4,"history_bytes":2})
    );
    let tombstone = create(
        &app,
        "POST",
        &format!("{note}/delete"),
        liveness(&second["revision"]),
    )
    .await;
    assert_eq!(tombstone["path"], "Notes/New.md");
    assert_eq!(tombstone["kind"], "delete");
    assert_eq!(get(&app, note).await["content_base64"], Value::Null);
    assert_eq!(get(&app, "/v1/deleted").await["items"], json!([tombstone]));
    assert_eq!(
        get(&app, "/v1/usage").await,
        json!({"live_bytes":1,"history_bytes":5})
    );
    let restored = create(
        &app,
        "POST",
        &format!("{note}/restore"),
        json!({"expected_head":tombstone["revision"],"source_revision":first["revision"]}),
    )
    .await;
    assert_eq!(restored["path"], "Notes/New.md");
    assert_eq!(restored["source_revision"], first["revision"]);
    assert_eq!(get(&app, note).await["content_base64"], "AP8=");
    let original = get(&app, &format!("{note}/revisions/{}", first["revision"])).await;
    assert_eq!(original["path"], "Notes/旧.md");
    assert_eq!(original["timestamp"], first["timestamp"]);
    let tombstone = create(
        &app,
        "POST",
        &format!("{note}/delete"),
        liveness(&restored["revision"]),
    )
    .await;
    for wrong_head in [Value::Null, restored["revision"].clone()] {
        let error = request(
            &app,
            "PUT",
            note,
            json!({"expected_head":wrong_head,"content_base64":"ZnJlc2g="}),
            StatusCode::CONFLICT,
        )
        .await;
        assert_eq!(
            error,
            json!({"error":"stale_head","current_head":tombstone["revision"]})
        );
    }
    let recreated = create(
        &app,
        "PUT",
        note,
        json!({"expected_head":tombstone["revision"],"content_base64":"ZnJlc2g="}),
    )
    .await;
    assert_eq!(recreated["path"], "Notes/New.md");
    assert_eq!(recreated["kind"], "put");
    assert_eq!(
        get(&app, "/v1/deleted").await,
        json!({"items":[],"next_after":null,"has_more":false})
    );
    assert_eq!(get(&app, note).await["content_base64"], "ZnJlc2g=");
    assert_eq!(
        get(&app, "/v1/usage").await,
        json!({"live_bytes":6,"history_bytes":7})
    );
    let first_page = get(&app, &format!("{note}/revisions?limit=1")).await;
    assert_eq!(
        first_page,
        json!({"items":[first],"next_after":first["revision"],"has_more":true})
    );
    let next = get(
        &app,
        &format!("{note}/revisions?after={}&limit=1", first["revision"]),
    )
    .await;
    assert_eq!(next["items"], json!([second]));
    let changes = get(&app, "/v1/changes?after=1&limit=2").await;
    assert_eq!(changes["items"][0]["document_id"], "unrelated");
    assert_eq!(changes["items"][1], second);
    assert_eq!(changes["next_after"], second["revision"]);
}

#[tokio::test]
async fn checkpoints_are_paginated_and_capture_a_fixed_sequence() {
    let app = open(":memory:").unwrap();
    let path = "/v1/checkpoints";
    assert_eq!(
        get(&app, path).await,
        json!({"items":[],"next_after":null,"has_more":false})
    );
    let zero = create(&app, "POST", path, json!({"name":"zero"})).await;
    assert_eq!(zero, json!({"name":"zero","sequence":0}));
    let change = create(
        &app,
        "PUT",
        "/v1/documents/empty",
        json!({"expected_head":null,"content_base64":""}),
    )
    .await;
    let current = create(&app, "POST", path, json!({"name":"current"})).await;
    assert_eq!(
        current,
        json!({"name":"current","sequence":change["revision"]})
    );
    request(
        &app,
        "POST",
        path,
        json!({"name":"zero"}),
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(get(&app, "/v1/checkpoints/zero").await, zero);
    assert_eq!(
        get(&app, "/v1/checkpoints?limit=1").await,
        json!({"items":[current],"next_after":"current","has_more":true})
    );
    assert_eq!(
        get(&app, "/v1/checkpoints?after=current&limit=1").await,
        json!({"items":[zero],"next_after":"zero","has_more":false})
    );
}

#[tokio::test]
async fn validates_input_before_writing() {
    let app = open(":memory:").unwrap();
    let note = "/v1/documents/note";
    request(
        &app,
        "PUT",
        note,
        json!({"content_base64":""}),
        StatusCode::UNPROCESSABLE_ENTITY,
    )
    .await;
    for path in [
        "",
        "/abs",
        "C:/abs",
        "a/../b",
        "a//b",
        "a\\b",
        "notes\u{0}.md",
    ] {
        request(
            &app,
            "PUT",
            note,
            json!({"expected_head":null,"content_base64":"","path":path}),
            StatusCode::BAD_REQUEST,
        )
        .await;
    }
    request(
        &app,
        "GET",
        &format!("{note}/revisions"),
        Value::Null,
        StatusCode::NOT_FOUND,
    )
    .await;
    request(
        &app,
        "GET",
        "/v1/changes?after=-1",
        Value::Null,
        StatusCode::BAD_REQUEST,
    )
    .await;
    request(
        &app,
        "GET",
        "/v1/checkpoints?limit=101",
        Value::Null,
        StatusCode::BAD_REQUEST,
    )
    .await;
    assert_eq!(get(&app, "/v1/changes").await["items"], json!([]));
}

#[tokio::test]
async fn opens_legacy_database_and_persists_new_metadata() {
    let dir = tempfile::tempdir_in(".").unwrap();
    let file = dir.path().join("legacy.sqlite3");
    {
        let conn = rusqlite::Connection::open(&file).unwrap();
        conn.execute_batch(
            "CREATE TABLE revisions (
                revision INTEGER PRIMARY KEY AUTOINCREMENT, document_id TEXT NOT NULL,
                kind TEXT NOT NULL, content BLOB, source_revision INTEGER,
                UNIQUE (document_id, revision)
            );
            INSERT INTO revisions (document_id, kind, content) VALUES ('old', 'put', X'61');",
        )
        .unwrap();
    }
    let note = "/v1/documents/old";
    let app = open(&file).unwrap();
    let legacy = get(&app, note).await;
    assert_eq!(
        legacy,
        json!({"document_id":"old","revision":1,"kind":"put","source_revision":null,"path":null,"timestamp":null,"content_base64":"YQ=="})
    );
    let change = create(
        &app,
        "PUT",
        note,
        json!({"expected_head":1,"content_base64":"Yg==","path":"Old.md"}),
    )
    .await;
    drop(app);
    let reopened = open(&file).unwrap();
    let head = get(&reopened, note).await;
    assert_eq!(head["timestamp"], change["timestamp"]);
    assert_eq!(head["path"], "Old.md");
    assert_eq!(get(&reopened, &format!("{note}/revisions/1")).await, legacy);
}

#[tokio::test]
async fn concurrent_puts_with_the_same_expected_head_have_one_winner() {
    let app = open(":memory:").unwrap();
    let note = "/v1/documents/race";
    let body = json!({"expected_head":null,"content_base64":""});
    let (first, second) = tokio::join!(
        response(&app, "PUT", note, body.clone()),
        response(&app, "PUT", note, body)
    );
    let (winner, loser) = if first.0 == StatusCode::CREATED {
        (first, second)
    } else {
        (second, first)
    };
    assert_eq!(winner.0, StatusCode::CREATED);
    assert_eq!(loser.0, StatusCode::CONFLICT);
    assert_eq!(loser.1["current_head"], winner.1["revision"]);
    assert_eq!(get(&app, "/v1/changes").await["items"], json!([winner.1]));
}
