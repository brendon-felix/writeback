use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use jsonwebtoken::{EncodingKey, Header, encode};
use serde_json::{Value, json};
use tower::ServiceExt;

use super::*;

const JWKS: &[u8] = include_bytes!("test_jwks.json");

pub(super) fn config() -> OidcConfig {
    OidcConfig {
        issuer: "https://identity.invalid/user_management/client_example".into(),
        audience: "https://sync.invalid".into(),
        jwks_url: "https://identity.invalid/jwks".into(),
        client_id: "client_desktop".into(),
        required_scope: None,
        allowed_subjects: None,
    }
}

fn claims(sub: &str, sid: &str) -> Value {
    let c = config();
    let now = get_current_timestamp();
    json!({"iss":c.issuer,"aud":c.audience,"exp":now+300,"sub":sub,"sid":sid,"client_id":c.client_id,"auth_time":now})
}

fn sign(claims: &Value, mut header: Header) -> String {
    header.kid.get_or_insert_with(|| "fixture".into());
    let bytes = STANDARD
        .decode(include_str!("test_signing_key.b64").trim())
        .unwrap();
    let key = if header.alg == Algorithm::HS256 {
        EncodingKey::from_secret(b"synthetic wrong algorithm")
    } else {
        EncodingKey::from_rsa_der(&bytes)
    };
    encode(&header, claims, &key).unwrap()
}

pub(super) fn token(sub: &str, sid: &str) -> String {
    sign(&claims(sub, sid), Header::new(Algorithm::RS256))
}

pub(super) fn app(path: &std::path::Path, cfg: &OidcConfig) -> Router {
    crate::v2::open_with_oidc(path, &cfg.issuer, Oidc::for_test(cfg, JWKS)).unwrap()
}

pub(super) async fn call(
    app: &Router,
    method: &str,
    path: &str,
    token: Option<&str>,
    mutation: Option<(&str, Value)>,
) -> (StatusCode, Value) {
    let mut req = Request::builder().method(method).uri(path);
    if let Some(token) = token {
        req = req.header("authorization", format!("Bearer {token}"));
    }
    let body = if let Some((key, body)) = mutation {
        req = req.header("content-type", "application/json");
        if !key.is_empty() {
            req = req.header("idempotency-key", key);
        }
        Body::from(body.to_string())
    } else {
        Body::empty()
    };
    let res = app.clone().oneshot(req.body(body).unwrap()).await.unwrap();
    if res.status() == StatusCode::UNAUTHORIZED {
        assert_eq!(res.headers()["www-authenticate"], "Bearer");
        assert_eq!(res.headers()["cache-control"], "no-store");
    }
    let status = res.status();
    let bytes = to_bytes(res.into_body(), usize::MAX).await.unwrap();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

#[tokio::test]
async fn verifies_authkit_profile_and_private_gate() {
    let mut cfg = config();
    cfg.allowed_subjects = Some(vec!["user_alice".into()]);
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v2.db");
    let app = app(&path, &cfg);
    let url = "/v2/vaults";
    let valid = token("user_alice", "session_a");
    assert_eq!(
        call(&app, "GET", url, Some(&valid), None).await,
        (StatusCode::OK, json!({"items":[]}))
    );
    for (field, value) in [
        ("iss", json!("https://other.invalid")),
        ("aud", json!("client_desktop")),
        ("exp", json!(1)),
        ("nbf", json!(get_current_timestamp() + 600)),
        ("client_id", json!("client_other")),
        ("sid", Value::Null),
        ("sub", json!("client_machine")),
        ("sub_profile", json!("ai_agent")),
        ("auth_time", Value::Null),
        ("aud", Value::Null),
        ("sub", Value::Null),
    ] {
        let mut payload = claims("user_alice", "session_a");
        if value.is_null() {
            payload.as_object_mut().unwrap().remove(field);
        } else {
            payload[field] = value;
        }
        assert_eq!(
            call(
                &app,
                "GET",
                url,
                Some(&sign(&payload, Header::new(Algorithm::RS256))),
                None
            )
            .await
            .0,
            StatusCode::UNAUTHORIZED,
            "{field}"
        );
    }
    let mut wrong_typ = Header::new(Algorithm::RS256);
    wrong_typ.typ = Some("id+jwt".into());
    let mut unknown_key = Header::new(Algorithm::RS256);
    unknown_key.kid = Some("unknown".into());
    for header in [wrong_typ, unknown_key, Header::new(Algorithm::HS256)] {
        let token = sign(&claims("user_alice", "session_a"), header);
        assert_eq!(
            call(&app, "GET", url, Some(&token), None).await.0,
            StatusCode::UNAUTHORIZED
        );
    }
    let (body, signature) = valid.rsplit_once('.').unwrap();
    let first = if signature.starts_with('A') { 'B' } else { 'A' };
    let tampered = format!("{body}.{first}{}", &signature[1..]);
    assert_eq!(
        call(&app, "GET", url, Some(&tampered), None).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        call(&app, "GET", url, None, None).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        call(
            &app,
            "GET",
            url,
            Some(&token("user_bob", "session_b")),
            None
        )
        .await
        .0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        call(&app, "GET", "/v1/changes", None, None).await.0,
        StatusCode::NOT_FOUND
    );
    assert!(crate::open(&path).is_err());
    assert!(crate::v2_store::connect(&path, "https://wrong.invalid").is_err());
    let preview_path = dir.path().join("preview.db");
    let preview = crate::open(&preview_path).unwrap();
    assert_eq!(
        call(&preview, "GET", url, None, None).await.0,
        StatusCode::NOT_FOUND
    );
    assert!(crate::open_v2(preview_path, cfg).is_err());
}

#[tokio::test]
async fn me_returns_only_verified_identity_for_an_active_provisioned_session() {
    let mut cfg = config();
    cfg.allowed_subjects = Some(vec!["user_alice".into()]);
    let dir = tempfile::tempdir().unwrap();
    let app = app(&dir.path().join("v2.db"), &cfg);
    let uri = "/v2/me";
    let alice = token("user_alice", "session_a");
    let request = Request::builder()
        .uri(uri)
        .header("authorization", format!("Bearer {alice}"))
        .body(Body::empty())
        .unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["cache-control"], "no-store");
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&bytes).unwrap(),
        json!({
            "issuer": cfg.issuer, "subject": "user_alice", "session_id": "session_a"
        })
    );
    for credential in [None, Some("not-a-jwt")] {
        assert_eq!(
            call(&app, "GET", uri, credential, None).await.0,
            StatusCode::UNAUTHORIZED
        );
    }
    let bob = token("user_bob", "session_b");
    assert_eq!(
        call(&app, "GET", uri, Some(&bob), None).await.0,
        StatusCode::FORBIDDEN
    );
    let second_session = token("user_alice", "session_other");
    assert_eq!(
        call(
            &app,
            "POST",
            "/v2/sessions/session_a/revoke",
            Some(&second_session),
            None
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        call(&app, "GET", uri, Some(&alice), None).await.0,
        StatusCode::UNAUTHORIZED
    );
    let (status, body) = call(&app, "GET", uri, Some(&second_session), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["session_id"], "session_other");
}

#[tokio::test]
async fn validates_scope_only_when_configured() {
    let mut cfg = config();
    cfg.allowed_subjects = Some(vec!["owner@example.invalid".into()]);
    assert!(cfg.validate().is_err());
    cfg.allowed_subjects = Some(vec!["user_alice".into()]);
    cfg.required_scope = Some("sync:replicate".into());
    assert!(cfg.validate().is_ok());
    let dir = tempfile::tempdir().unwrap();
    let app = app(&dir.path().join("v2.db"), &cfg);
    let mut payload = claims("user_alice", "session_a");
    for (scope, expected) in [
        ("sync:replication", StatusCode::FORBIDDEN),
        ("other sync:replicate", StatusCode::OK),
    ] {
        payload["scope"] = json!(scope);
        let token = sign(&payload, Header::new(Algorithm::RS256));
        assert_eq!(
            call(&app, "GET", "/v2/vaults", Some(&token), None).await.0,
            expected
        );
    }
}

#[tokio::test]
async fn vault_creation_replays_per_subject_across_sessions_and_restarts() {
    let cfg = config();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v2.db");
    let alice = token("user_alice", "session_a");
    let alice_other = token("user_alice", "session_other");
    let bob = token("user_bob", "session_b");
    let uri = "/v2/vaults";
    let service = app(&path, &cfg);
    let legacy_id = create(&service, &alice, "Existing").await;
    drop(service);
    // Recreate the prior schema version, retaining the existing account data.
    let conn = rusqlite::Connection::open(&path).unwrap();
    conn.execute_batch("DROP TRIGGER plain_vault_id_not_opaque; DROP TABLE opaque_chunks; DROP TABLE opaque_revisions; DROP TABLE opaque_vaults; DROP TABLE v2_live_directories; DROP TABLE v2_head_paths; DROP TABLE v2_upload_receipts; DROP TABLE v2_uploads; DROP TABLE v2_vault_create_receipts; PRAGMA user_version=1;")
        .unwrap();
    drop(conn);

    let service = app(&path, &cfg);
    let body = json!({"name":" Notes "});
    let invalid = call(
        &service,
        "POST",
        uri,
        Some(&alice),
        Some(("bad key", body.clone())),
    )
    .await;
    assert_eq!(invalid.0, StatusCode::BAD_REQUEST);
    let (a, b) = tokio::join!(
        call(
            &service,
            "POST",
            uri,
            Some(&alice),
            Some(("enroll", body.clone()))
        ),
        call(
            &service,
            "POST",
            uri,
            Some(&alice_other),
            Some(("enroll", body.clone()))
        )
    );
    assert_eq!(a.0, StatusCode::CREATED);
    assert_eq!(a.1["name"], "Notes");
    assert_eq!(a, b);
    drop(service);
    let service = app(&path, &cfg);
    assert_eq!(
        call(
            &service,
            "POST",
            uri,
            Some(&alice_other),
            Some(("enroll", body.clone()))
        )
        .await,
        a
    );
    let changed = call(
        &service,
        "POST",
        uri,
        Some(&alice),
        Some(("enroll", json!({"name":"Other"}))),
    )
    .await;
    assert_eq!(changed.0, StatusCode::CONFLICT);
    assert_eq!(changed.1["error"], "invalid_state");
    let bob_result = call(&service, "POST", uri, Some(&bob), Some(("enroll", body))).await;
    assert_eq!(bob_result.0, StatusCode::CREATED);
    assert_ne!(bob_result.1["id"], a.1["id"]);
    let (_, catalog) = call(&service, "GET", uri, Some(&alice), None).await;
    let items = catalog["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert!(items.iter().any(|item| item["id"] == legacy_id));
    assert_ne!(create(&service, &alice, "Existing").await, legacy_id);
}

pub(super) async fn create(app: &Router, bearer: &str, name: &str) -> String {
    let (status, body) = call(
        app,
        "POST",
        "/v2/vaults",
        Some(bearer),
        Some(("", json!({"name": name}))),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(body["name"], name);
    body["id"].as_str().unwrap().to_owned()
}

#[tokio::test]
async fn scopes_journal_and_revocation_and_persists_idempotency() {
    let cfg = config();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("db");
    let alice = token("user_alice", "shared_label");
    let new_alice = token("user_alice", "other_session");
    let bob = token("user_bob", "shared_label");
    let service = app(&path, &cfg);
    let a = create(&service, &alice, "A").await;
    let b = create(&service, &alice, "B").await;
    assert_eq!(
        call(&service, "GET", "/v2/vaults", Some(&new_alice), None)
            .await
            .1["items"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        call(&service, "GET", "/v2/vaults", Some(&bob), None)
            .await
            .1,
        json!({"items":[]})
    );
    let prefix = format!("/v2/vaults/{a}");
    let doc = format!("{prefix}/documents/note");
    let feed = format!("{prefix}/changes");
    let put = json!({"expected_head":null,"content_base64":"YQ==","path":"Today.md"});
    assert_eq!(
        call(&service, "PUT", &doc, Some(&alice), Some(("", put.clone())))
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
    let first = call(
        &service,
        "PUT",
        &doc,
        Some(&alice),
        Some(("key1", put.clone())),
    )
    .await;
    assert_eq!(first.0, StatusCode::CREATED);
    assert_eq!(first.1["revision"], 1);
    let b_doc = format!("/v2/vaults/{b}/documents/note");
    let second_put = json!({"expected_head":null,"content_base64":"Yg=="});
    assert_eq!(
        call(
            &service,
            "PUT",
            &b_doc,
            Some(&alice),
            Some(("key1", second_put))
        )
        .await
        .1["revision"],
        1
    );
    let stale = call(
        &service,
        "PUT",
        &doc,
        Some(&alice),
        Some(("stale", put.clone())),
    )
    .await;
    assert_eq!(
        stale,
        (
            StatusCode::CONFLICT,
            json!({"error":"stale_head","current_head":1})
        )
    );
    for route in [
        feed.clone(),
        doc.clone(),
        format!("{doc}/revisions/1"),
        format!("{prefix}/deleted"),
    ] {
        assert_eq!(
            call(&service, "GET", &route, Some(&bob), None).await.0,
            StatusCode::NOT_FOUND
        );
    }
    assert_eq!(
        call(
            &service,
            "PUT",
            &doc,
            Some(&bob),
            Some(("key1", put.clone()))
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );
    let deletion = call(
        &service,
        "POST",
        &format!("{doc}/delete"),
        Some(&alice),
        Some(("d", json!({"expected_head":1}))),
    )
    .await;
    assert_eq!(deletion.1["revision"], 2);
    assert_eq!(
        call(
            &service,
            "GET",
            &format!("{prefix}/deleted"),
            Some(&alice),
            None
        )
        .await
        .1["items"][0]["document_id"],
        "note"
    );
    let page1 = call(
        &service,
        "GET",
        &format!("{feed}?limit=1"),
        Some(&alice),
        None,
    )
    .await
    .1;
    assert_eq!(page1["snapshot_revision"], 2);
    assert_eq!(page1["next_after"], 1);
    assert_eq!(page1["has_more"], true);
    let restored = call(
        &service,
        "POST",
        &format!("{doc}/restore"),
        Some(&alice),
        Some(("r", json!({"expected_head":2,"source_revision":1}))),
    )
    .await;
    assert_eq!(restored.1["revision"], 3);
    let page2 = call(
        &service,
        "GET",
        &format!("{feed}?after=1&through=2"),
        Some(&alice),
        None,
    )
    .await
    .1;
    assert_eq!(page2["snapshot_revision"], 2);
    assert_eq!(page2["next_after"], 2);
    assert_eq!(page2["has_more"], false);
    assert_eq!(page2["items"].as_array().unwrap().len(), 1);
    assert_eq!(
        call(
            &service,
            "GET",
            &format!("{feed}?through=0"),
            Some(&alice),
            None
        )
        .await
        .1,
        json!({"snapshot_revision":0,"items":[],"next_after":0,"has_more":false})
    );
    assert_eq!(
        call(
            &service,
            "GET",
            &format!("{feed}?through=4"),
            Some(&alice),
            None
        )
        .await
        .0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        call(&service, "GET", &doc, Some(&alice), None).await.1["content_base64"],
        "YQ=="
    );
    assert_eq!(
        call(
            &service,
            "POST",
            "/v2/sessions/shared_label/revoke",
            Some(&new_alice),
            None
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
    drop(service);
    let service = app(&path, &cfg);
    assert_eq!(
        call(&service, "GET", &feed, Some(&alice), None).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        call(&service, "GET", "/v2/vaults", Some(&bob), None)
            .await
            .0,
        StatusCode::OK
    );
    assert_eq!(
        call(&service, "PUT", &doc, Some(&new_alice), Some(("key1", put))).await,
        first
    );
    assert_eq!(
        call(
            &service,
            "POST",
            &format!("{doc}/delete"),
            Some(&new_alice),
            Some(("key1", json!({"expected_head":3})))
        )
        .await
        .1["error"],
        "invalid_state"
    );
}
