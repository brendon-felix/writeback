use super::tests::{app, call, config, token};
use axum::{
    Router,
    body::{Body, Bytes, to_bytes},
    http::{Request, StatusCode},
    response::Response,
};
use serde_json::json;
use tower::ServiceExt;

const CHUNK: usize = 256 * 1024;
const MAX_CONTENT: usize = 8 * 1024 * 1024;

type Code = StatusCode;

async fn setup(server: &Router, auth: &str) -> String {
    let (status, data) = call(
        server,
        "POST",
        "/v2/vaults",
        Some(auth),
        Some(("", json!({"name":"Fixtures"}))),
    )
    .await;
    assert_eq!(status, Code::CREATED);
    format!("/v2/vaults/{}", data["id"].as_str().unwrap())
}

async fn raw(
    server: &Router,
    method: &str,
    path: &str,
    auth: &str,
    body: impl Into<Body>,
) -> Response {
    server
        .clone()
        .oneshot(
            Request::builder()
                .method(method)
                .uri(path)
                .header("authorization", format!("Bearer {auth}"))
                .header("content-type", "application/octet-stream")
                .body(body.into())
                .unwrap(),
        )
        .await
        .unwrap()
}

#[tokio::test]
async fn attachment_resumes_and_replays_across_restarts() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("v2.db");
    let cfg = config();
    let mut server = app(&db, &cfg);
    let owner = token("user_alice", "session_a");
    let other = token("user_bob", "session_b");
    let root = setup(&server, &owner).await;
    let upload = format!("{root}/uploads/photo_key");
    let complete = format!("{upload}/complete");
    let doc = format!("{root}/documents/photo");
    let bytes = (0..MAX_CONTENT)
        .map(|i| (i / 133 % 251) as u8)
        .collect::<Vec<_>>();
    let metadata = json!({"document_id":"photo","expected_head":null,"path":"Test/photo.bin","content_length":bytes.len()});
    assert_eq!(
        call(
            &server,
            "PUT",
            &upload,
            Some(&owner),
            Some(("", metadata.clone()))
        )
        .await,
        (
            Code::OK,
            json!({"next_offset":0,"content_length":MAX_CONTENT})
        )
    );
    assert_eq!(
        call(&server, "GET", &upload, Some(&other), None).await.0,
        Code::NOT_FOUND
    );
    assert_eq!(
        call(&server, "POST", &complete, Some(&owner), None).await.0,
        Code::CONFLICT
    );
    let first = format!("{upload}/chunks/0");
    let second = format!("{upload}/chunks/{CHUNK}");
    assert_eq!(
        raw(
            &server,
            "PUT",
            &second,
            &owner,
            bytes[CHUNK..2 * CHUNK].to_vec()
        )
        .await
        .status(),
        Code::CONFLICT
    );
    assert_eq!(
        raw(&server, "PUT", &first, &owner, vec![0; CHUNK + 1])
            .await
            .status(),
        Code::PAYLOAD_TOO_LARGE
    );
    assert_eq!(
        raw(&server, "PUT", &first, &owner, bytes[..CHUNK].to_vec())
            .await
            .status(),
        Code::OK
    );
    drop(server);
    server = app(&db, &cfg);
    assert_eq!(
        call(&server, "GET", &upload, Some(&owner), None).await,
        (
            Code::OK,
            json!({"next_offset":CHUNK,"content_length":MAX_CONTENT})
        )
    );
    assert_eq!(
        call(&server, "PUT", &upload, Some(&owner), Some(("", metadata)))
            .await
            .1["next_offset"],
        CHUNK
    );
    assert_eq!(
        raw(&server, "PUT", &first, &owner, bytes[..CHUNK].to_vec())
            .await
            .status(),
        Code::OK
    );
    assert_eq!(
        raw(&server, "PUT", &first, &owner, vec![0; CHUNK])
            .await
            .status(),
        Code::CONFLICT
    );
    assert_eq!(
        call(
            &server,
            "GET",
            &format!("{root}/changes"),
            Some(&owner),
            None
        )
        .await
        .1["items"],
        json!([])
    );
    for (i, chunk) in bytes.chunks(CHUNK).enumerate().skip(1) {
        let res = raw(
            &server,
            "PUT",
            &format!("{upload}/chunks/{}", i * CHUNK),
            &owner,
            chunk.to_vec(),
        )
        .await;
        assert_eq!(res.status(), Code::OK);
    }
    let (created, change) = call(&server, "POST", &complete, Some(&owner), None).await;
    assert_eq!(created, Code::CREATED);
    assert_eq!(change["revision"], 1);
    assert_eq!(change["path"], "Test/photo.bin");
    drop(server);
    server = app(&db, &cfg);
    assert_eq!(
        call(&server, "POST", &complete, Some(&owner), None).await,
        (Code::CREATED, change)
    );
    assert_eq!(
        call(&server, "GET", &doc, Some(&owner), None).await.0,
        Code::PAYLOAD_TOO_LARGE
    );
    assert_eq!(
        call(
            &server,
            "GET",
            &format!("{doc}/revisions/1"),
            Some(&owner),
            None
        )
        .await
        .0,
        Code::PAYLOAD_TOO_LARGE
    );
    let mut downloaded = Vec::new();
    for offset in (0..bytes.len()).step_by(CHUNK) {
        let res = raw(
            &server,
            "GET",
            &format!("{doc}/revisions/1/chunks/{offset}"),
            &owner,
            Body::empty(),
        )
        .await;
        assert_eq!(res.status(), Code::OK);
        assert_eq!(
            res.headers()["writeback-content-length"],
            MAX_CONTENT.to_string().as_str()
        );
        assert_eq!(res.headers()["cache-control"], "no-store");
        downloaded.extend(to_bytes(res.into_body(), CHUNK).await.unwrap());
    }
    assert_eq!(downloaded, bytes);
    assert_eq!(
        raw(
            &server,
            "GET",
            &format!("{doc}/revisions/1/chunks/0"),
            &other,
            Body::empty()
        )
        .await
        .status(),
        Code::NOT_FOUND
    );
    assert_eq!(
        call(
            &server,
            "POST",
            &format!("{doc}/delete"),
            Some(&owner),
            Some(("delete_key", json!({"expected_head":1})))
        )
        .await
        .0,
        Code::CREATED
    );
    assert_eq!(
        call(
            &server,
            "POST",
            &format!("{doc}/restore"),
            Some(&owner),
            Some((
                "restore_key",
                json!({"expected_head":2,"source_revision":1})
            ))
        )
        .await
        .0,
        Code::CREATED
    );
    let offset = MAX_CONTENT - CHUNK;
    let res = raw(
        &server,
        "GET",
        &format!("{doc}/revisions/3/chunks/{offset}"),
        &owner,
        Body::empty(),
    )
    .await;
    assert_eq!(res.status(), Code::OK);
    assert_eq!(
        to_bytes(res.into_body(), CHUNK).await.unwrap(),
        &bytes[offset..]
    );
}

#[tokio::test]
async fn attachment_preserves_cas_legacy_limits_and_staging_quota() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("v2.db");
    let server = app(&db, &config());
    let owner = token("user_alice", "session_a");
    let root = setup(&server, &owner).await;
    let upload = format!("{root}/uploads/a");
    let doc = format!("{root}/documents/item");
    let metadata = |length| json!({"document_id":"item","expected_head":null,"path":null,"content_length":length});
    assert_eq!(
        call(
            &server,
            "PUT",
            &upload,
            Some(&owner),
            Some(("", metadata(MAX_CONTENT + 1)))
        )
        .await
        .0,
        Code::PAYLOAD_TOO_LARGE
    );
    assert_eq!(
        call(
            &server,
            "PUT",
            &upload,
            Some(&owner),
            Some(("", metadata(1)))
        )
        .await
        .0,
        Code::OK
    );
    assert_eq!(
        raw(
            &server,
            "PUT",
            &format!("{upload}/chunks/0"),
            &owner,
            vec![7]
        )
        .await
        .status(),
        Code::OK
    );
    let inline = json!({"expected_head":null,"content_base64":"eA=="});
    assert_eq!(
        call(
            &server,
            "PUT",
            &doc,
            Some(&owner),
            Some(("a", inline.clone()))
        )
        .await
        .0,
        Code::CONFLICT
    );
    assert_eq!(
        call(&server, "PUT", &doc, Some(&owner), Some(("inline", inline)))
            .await
            .0,
        Code::CREATED
    );
    assert_eq!(
        call(
            &server,
            "POST",
            &format!("{upload}/complete"),
            Some(&owner),
            None
        )
        .await,
        (
            Code::CONFLICT,
            json!({"error":"stale_head","current_head":1})
        )
    );
    assert_eq!(
        call(&server, "GET", &doc, Some(&owner), None).await.1["content_base64"],
        "eA=="
    );
    for key in ["b", "c", "d"] {
        assert_eq!(
            call(
                &server,
                "PUT",
                &format!("{root}/uploads/{key}"),
                Some(&owner),
                Some(("", metadata(1)))
            )
            .await
            .0,
            Code::OK
        );
    }
    let fifth = format!("{root}/uploads/e");
    assert_eq!(
        call(
            &server,
            "PUT",
            &fifth,
            Some(&owner),
            Some(("", metadata(1)))
        )
        .await
        .0,
        Code::TOO_MANY_REQUESTS
    );
    assert_eq!(
        call(&server, "DELETE", &upload, Some(&owner), None).await.0,
        Code::NO_CONTENT
    );
    assert_eq!(
        call(&server, "GET", &upload, Some(&owner), None).await.0,
        Code::NOT_FOUND
    );
    assert_eq!(
        call(
            &server,
            "PUT",
            &fifth,
            Some(&owner),
            Some(("", metadata(1)))
        )
        .await
        .0,
        Code::OK
    );
    let conn = rusqlite::Connection::open(&db).unwrap();
    conn.execute("UPDATE v2_uploads SET touched = 0", [])
        .unwrap();
    assert_eq!(
        call(&server, "GET", &fifth, Some(&owner), None).await.0,
        Code::NOT_FOUND
    );
    assert_eq!(
        call(
            &server,
            "PUT",
            &upload,
            Some(&owner),
            Some(("", metadata(1)))
        )
        .await
        .0,
        Code::OK
    );
    assert_eq!(
        conn.query_row("SELECT COUNT(*) FROM v2_uploads", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
}

#[tokio::test]
async fn attachment_completion_claims_path_without_reserving_during_staging() {
    let dir = tempfile::tempdir().unwrap();
    let server = app(&dir.path().join("v2.db"), &config());
    let owner = token("user_alice", "session_a");
    let root = setup(&server, &owner).await;
    let upload = format!("{root}/uploads/photo_key");
    let complete = format!("{upload}/complete");
    let blocker = format!("{root}/documents/blocker");
    let photo = format!("{root}/documents/photo");
    assert_eq!(call(&server, "PUT", &upload, Some(&owner), Some(("", json!({
        "document_id":"photo","expected_head":null,"path":"Notes/Photo.bin","content_length":1
    })))).await.0, Code::OK);
    assert_eq!(
        raw(
            &server,
            "PUT",
            &format!("{upload}/chunks/0"),
            &owner,
            vec![b'x']
        )
        .await
        .status(),
        Code::OK
    );
    assert_eq!(
        call(
            &server,
            "PUT",
            &blocker,
            Some(&owner),
            Some((
                "put",
                json!({
                    "expected_head":null,"path":"notes/README.md","content_base64":"eA=="
                })
            ))
        )
        .await
        .0,
        Code::CREATED
    );
    let blocked = call(&server, "POST", &complete, Some(&owner), None).await;
    assert_eq!(blocked.0, Code::CONFLICT);
    assert_eq!(blocked.1["error"], "path_conflict");
    assert_eq!(
        call(&server, "GET", &upload, Some(&owner), None).await.1["next_offset"],
        1
    );
    assert_eq!(
        call(&server, "GET", &photo, Some(&owner), None).await.0,
        Code::NOT_FOUND
    );
    assert_eq!(
        call(
            &server,
            "POST",
            &format!("{blocker}/delete"),
            Some(&owner),
            Some((
                "delete",
                json!({
                    "expected_head":1
                })
            ))
        )
        .await
        .0,
        Code::CREATED
    );
    let posted = call(&server, "POST", &complete, Some(&owner), None).await;
    assert_eq!(posted.0, Code::CREATED);
    assert_eq!(posted.1["revision"], 3);
    assert_eq!(posted.1["path"], "Notes/Photo.bin");
    assert_eq!(
        call(&server, "GET", &photo, Some(&owner), None).await.1["content_base64"],
        "eA=="
    );
    assert_eq!(
        call(&server, "POST", &complete, Some(&owner), None).await,
        posted
    );
}

#[tokio::test]
async fn attachment_slots_survive_until_response_bytes_drop() {
    let dir = tempfile::tempdir().unwrap();
    let server = app(&dir.path().join("v2.db"), &config());
    let owner = token("user_alice", "session_a");
    let root = setup(&server, &owner).await;
    let doc = format!("{root}/documents/doc");
    assert_eq!(
        call(
            &server,
            "PUT",
            &doc,
            Some(&owner),
            Some((
                "inline",
                json!({"expected_head":null,"content_base64":"eA=="})
            ))
        )
        .await
        .0,
        Code::CREATED
    );
    let url = format!("{doc}/revisions/1/chunks/0");
    let mut held = Vec::<Bytes>::new();
    for _ in 0..4 {
        let res = raw(&server, "GET", &url, &owner, Body::empty()).await;
        assert_eq!(res.status(), Code::OK);
        held.push(to_bytes(res.into_body(), CHUNK).await.unwrap());
    }
    assert_eq!(
        raw(&server, "GET", &url, &owner, Body::empty())
            .await
            .status(),
        Code::TOO_MANY_REQUESTS
    );
    assert_eq!(
        call(&server, "GET", &doc, Some(&owner), None).await.0,
        Code::OK
    );
    drop(held.pop());
    assert_eq!(
        raw(&server, "GET", &url, &owner, Body::empty())
            .await
            .status(),
        Code::OK
    );
}
