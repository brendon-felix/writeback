use super::*;
use axum::{
    body::Body,
    extract::{Path as Parts, Query, State as AxumState},
    http::HeaderMap,
    response::{IntoResponse, Response as AxumResponse},
    routing::get as route_get,
    Json, Router,
};
use serde_json::{json, Value};
use std::{
    fs,
    os::unix::fs::PermissionsExt,
    sync::{Arc, Mutex},
};
use tempfile::tempdir;
use writeback_sync_core::apply::{ApplyPoint, DISPLACED_ENTRY};

fn binding() -> ReplicaBinding {
    ReplicaBinding {
        service: "https://synthetic.invalid".into(),
        issuer: "https://issuer.invalid".into(),
        subject: "user_synthetic".into(),
        vault_id: "synthetic_vault".into(),
    }
}

fn change(document_id: &str, path: &str, revision: u64, kind: Kind) -> Change {
    Change {
        document_id: document_id.into(),
        path: Some(path.into()),
        revision,
        kind,
        source_revision: None,
        timestamp: revision as i64,
    }
}

fn setup(path: &Path) -> Replica {
    let (root, directory, journal) = lock(path).unwrap();
    let state = State {
        version: 1,
        binding: binding(),
        generation: Uuid::new_v4().simple().to_string(),
        cursor: 0,
        through: None,
        anchor: None,
        bases: BTreeMap::new(),
        pending: None,
    };
    save(&directory, &state).unwrap();
    Replica {
        root,
        directory,
        journal,
        state,
    }
}

fn private_stage(parent: &Path) -> tempfile::TempDir {
    tempfile::Builder::new()
        .prefix(".stage-")
        .permissions(fs::Permissions::from_mode(0o700))
        .tempdir_in(parent)
        .unwrap()
}

fn download_base(change: &Change, bytes: Option<&[u8]>) -> DownloadBase {
    DownloadBase::new(
        change.document_id.clone(),
        change.revision,
        change.path.clone().unwrap(),
        bytes,
    )
    .unwrap()
}

#[test]
fn refuses_inconsistent_download_without_writing_state() {
    let parent = tempdir().unwrap();
    let parent = parent.path().canonicalize().unwrap();
    let stage = private_stage(&parent);
    let path = stage.path();
    fs::write(path.join("A.md"), b"altered staged bytes").unwrap();
    let head = change("primary", "A.md", 3, Kind::Put);
    let base = || download_base(&head, Some(b"verified bytes"));
    for (cursor, anchor, bases, error) in [
        (2, Some(head.clone()), vec![base()], "revisions"),
        (4, Some(head.clone()), vec![base()], "cursor"),
        (3, None, vec![base()], "cursor"),
        (
            3,
            Some(change("other", "A.md", 3, Kind::Put)),
            vec![base()],
            "anchor",
        ),
        (
            3,
            Some(head.clone()),
            vec![
                base(),
                download_base(&change("other", "a.md", 2, Kind::Delete), None),
            ],
            "conflicting remote path",
        ),
        (3, Some(head.clone()), vec![base()], "does not match"),
    ] {
        assert!(enroll_download(path, &binding(), cursor, anchor, bases)
            .unwrap_err()
            .contains(error));
        assert!(!path.join(JOURNAL_DIR).exists());
    }
    fs::write(path.join("A.md"), b"verified bytes").unwrap();
    fs::write(path.join(".unexpected"), b"not in the snapshot").unwrap();
    assert!(enroll_download(path, &binding(), 3, Some(head.clone()), vec![base()]).is_err());
    assert!(!path.join(JOURNAL_DIR).exists());
    assert!(!parent.join("Vault").exists());
}

#[test]
fn download_enrollment_requires_a_fresh_private_stage_and_supports_empty_vaults() {
    let parent = tempdir().unwrap();
    let parent = parent.path().canonicalize().unwrap();
    let stage = private_stage(&parent);
    let root = stage.path();
    fs::set_permissions(root, fs::Permissions::from_mode(0o755)).unwrap();
    assert!(enroll_download(root, &binding(), 0, None, vec![])
        .unwrap_err()
        .contains("private"));
    assert!(!root.join(JOURNAL_DIR).exists());
    fs::set_permissions(root, fs::Permissions::from_mode(0o700)).unwrap();
    enroll_download(root, &binding(), 0, None, vec![]).unwrap();
    let state_path = root.join(JOURNAL_DIR).join(STATE);
    let original = fs::read(&state_path).unwrap();
    assert!(enroll_download(root, &binding(), 0, None, vec![]).is_err());
    assert_eq!(fs::read(state_path).unwrap(), original);
    let replica = Replica::open(root, &binding()).unwrap();
    assert_eq!(replica.state.cursor, 0);
    assert!(replica.state.anchor.is_none());
}

#[test]
fn requires_enrollment_and_immutable_binding() {
    let vault = tempdir().unwrap();
    let path = vault.path().canonicalize().unwrap();
    assert!(Replica::open(&path, &binding())
        .err()
        .unwrap()
        .contains("not enrolled"));
    let replica = setup(&path);
    assert!(
        Replica::open(&path, &binding()).is_err(),
        "lock held across operation"
    );
    drop(replica);
    for different in [
        ReplicaBinding {
            subject: "user_other".into(),
            ..binding()
        },
        ReplicaBinding {
            service: "https://alternate.invalid".into(),
            ..binding()
        },
        ReplicaBinding {
            issuer: "https://other.invalid".into(),
            ..binding()
        },
        ReplicaBinding {
            vault_id: "another_vault".into(),
            ..binding()
        },
    ] {
        assert!(Replica::open(&path, &different)
            .err()
            .unwrap()
            .contains("another sync service"));
    }
    assert!(Replica::open(&path, &binding()).is_ok());
}

#[test]
fn pulls_nested_binary_and_tombstones_but_refuses_divergence_and_renames() {
    let vault = tempdir().unwrap();
    let path = vault.path().canonicalize().unwrap();
    let mut replica = setup(&path);
    replica
        .consume(
            change("doc", "Folder/media.bin", 1, Kind::Put),
            Some(vec![0, 0xff]),
            3,
        )
        .unwrap();
    let media = path.join("Folder/media.bin");
    assert_eq!(fs::read(&media).unwrap(), [0, 0xff]);
    assert_eq!(replica.state.through, Some(3));
    fs::write(&media, b"my edit").unwrap();
    assert!(replica
        .consume(change("doc", "Folder/media.bin", 2, Kind::Delete), None, 3)
        .unwrap_err()
        .contains("both changed"));
    let destination = path.join("Moved.bin");
    fs::write(&destination, b"unrelated destination bytes").unwrap();
    assert!(replica
        .consume(change("doc", "Moved.bin", 2, Kind::Put), Some(vec![]), 3)
        .unwrap_err()
        .contains("rename"));
    assert!(replica
        .consume(
            change("other", "folder/other.bin", 2, Kind::Put),
            Some(vec![]),
            3
        )
        .unwrap_err()
        .contains("conflicting remote path"));
    assert_eq!(fs::read(&media).unwrap(), b"my edit");
    assert_eq!(
        fs::read(destination).unwrap(),
        b"unrelated destination bytes"
    );
    assert_eq!(replica.state.cursor, 1);
    fs::write(&media, [0, 0xff]).unwrap();
    replica
        .consume(change("doc", "Folder/media.bin", 2, Kind::Delete), None, 3)
        .unwrap();
    assert!(!media.exists());
    let mut restored = change("doc", "Folder/media.bin", 3, Kind::Restore);
    restored.source_revision = Some(1);
    replica.consume(restored, Some(vec![]), 3).unwrap();
    assert_eq!(fs::read(media).unwrap(), b"");
    assert_eq!(replica.state.through, None);
}

#[test]
fn apply_recovery_reuses_saved_cursor_and_keeps_raced_bytes() {
    let vault = tempdir().unwrap();
    let path = vault.path().canonicalize().unwrap();
    let mut replica = setup(&path);
    let one = Checkpoint {
        generation: replica.state.generation.clone(),
        change: change("doc", "note.md", 1, Kind::Put),
        base: Base {
            path: "note.md".into(),
            revision: 1,
            digest: Some(digest(b"first")),
        },
    };
    replica
        .journal
        .prepare(
            "note.md",
            None,
            Some(b"first"),
            &serde_json::to_vec(&(one.clone(), 2_u64)).unwrap(),
        )
        .unwrap();
    assert!(replica
        .journal
        .recover_with(|p| if p == ApplyPoint::AfterMutation {
            Err(std::io::Error::other("synthetic interruption"))
        } else {
            Ok(())
        })
        .is_err());
    drop(replica);
    let mut replica = Replica::open(&path, &binding()).unwrap();
    // Simulate crash after checkpoint fsync, before journal acknowledgement.
    assert_eq!(
        replica.journal.recover().unwrap().unwrap().status,
        ApplyStatus::Applied
    );
    replica.checkpoint(one, 2).unwrap();
    drop(replica);
    let mut replica = Replica::open(&path, &binding()).unwrap();
    replica.recover().unwrap();
    assert_eq!(replica.state.cursor, 1);
    assert!(replica.journal.recover().unwrap().is_none());

    let two = Checkpoint {
        generation: replica.state.generation.clone(),
        change: change("doc", "note.md", 2, Kind::Put),
        base: Base {
            path: "note.md".into(),
            revision: 2,
            digest: Some(digest(b"second")),
        },
    };
    replica
        .journal
        .prepare(
            "note.md",
            Some(b"first"),
            Some(b"second"),
            &serde_json::to_vec(&(two, 2_u64)).unwrap(),
        )
        .unwrap();
    let report = replica
        .journal
        .recover_with(|point| {
            if point == ApplyPoint::AfterFinalCheck {
                fs::write(path.join("note.md"), b"outside edit")?;
            }
            Ok(())
        })
        .unwrap()
        .unwrap();
    assert_eq!(
        report.status,
        ApplyStatus::InterveningEdit {
            disk_mutated: true,
            displaced_edit: true
        }
    );
    drop(replica);
    let mut replica = Replica::open(&path, &binding()).unwrap();
    assert!(replica.recover().unwrap_err().contains("raced with apply"));
    assert_eq!(replica.state.cursor, 1);
    assert_eq!(
        fs::read(path.join(JOURNAL_DIR).join(DISPLACED_ENTRY)).unwrap(),
        b"outside edit"
    );
    assert_eq!(fs::read(path.join("note.md")).unwrap(), b"second");
}

#[test]
fn local_scan_reports_exclusions_and_never_treats_unsupported_or_moved_data_as_a_mutation() {
    let vault = tempdir().unwrap();
    let path = vault.path().canonicalize().unwrap();
    let mut replica = setup(&path);
    fs::write(path.join(".hidden"), b"excluded").unwrap();
    fs::write(path.join("B.bin"), vec![0; MAX_FILE + 1]).unwrap();
    assert!(Scan::default()
        .walk(&replica.root, "")
        .unwrap_err()
        .contains("oversized"));
    std::os::unix::fs::symlink("B.bin", path.join("Link")).unwrap();
    fs::remove_file(path.join("B.bin")).unwrap();
    assert!(Scan::default()
        .walk(&replica.root, "")
        .unwrap_err()
        .contains("unsupported"));
    fs::remove_file(path.join("Link")).unwrap();
    replica
        .consume(
            change("doc", "note.md", 1, Kind::Put),
            Some(b"test".to_vec()),
            1,
        )
        .unwrap();
    fs::rename(path.join("note.md"), path.join("Moved.md")).unwrap();
    let mut scan = Scan::default();
    scan.walk(&replica.root, "").unwrap();
    assert_eq!(scan.hidden, 1);
    assert!(replica
        .stage_outgoing(&scan)
        .unwrap_err()
        .contains("may have been moved"));
    assert_eq!(fs::read(path.join("Moved.md")).unwrap(), b"test");
    assert!(replica.state.pending.is_none());
}

#[test]
fn a_move_over_a_tracked_destination_is_not_split_into_a_delete_and_upload() {
    let vault = tempdir().unwrap();
    let root = vault.path().canonicalize().unwrap();
    let mut replica = setup(&root);
    for (revision, id, path, bytes) in [
        (1, "source", "Source.md", b"old source".as_slice()),
        (2, "target", "Target.md", b"old target".as_slice()),
    ] {
        replica
            .consume(
                change(id, path, revision, Kind::Put),
                Some(bytes.to_vec()),
                2,
            )
            .unwrap();
    }
    fs::rename(root.join("Source.md"), root.join("Target.md")).unwrap();
    let mut scan = Scan::default();
    scan.walk(&replica.root, "").unwrap();
    assert!(replica
        .stage_outgoing(&scan)
        .unwrap_err()
        .contains("may have been moved"));
    assert!(replica.state.pending.is_none());
    assert_eq!(fs::read(root.join("Target.md")).unwrap(), b"old source");
    assert_eq!(
        replica.state.bases["target"].digest,
        Some(digest(b"old target"))
    );
}

#[test]
fn legacy_intent_never_interprets_missing_content_as_a_delete() {
    let mut legacy = json!({
        "key": "legacy_key", "document_id": "doc", "expected_head": 1,
        "content_base64": "", "path": "Note.md", "receipt": null,
    });
    let intent: Intent = serde_json::from_value(legacy.clone()).unwrap();
    assert!(intent.kind == IntentKind::Put);
    assert_eq!(intent.bytes().unwrap(), Some(vec![]));
    legacy.as_object_mut().unwrap().remove("content_base64");
    let missing: Intent = serde_json::from_value(legacy).unwrap();
    assert!(missing.bytes().is_err());
}

#[derive(Default)]
struct Server {
    revisions: Vec<(Change, String)>,
    calls: Vec<(String, String, Value)>,
    lose_response: bool,
    reject: bool,
    fail_feed: bool,
    receipts: BTreeMap<String, Change>,
    throughs: Vec<Option<u64>>,
}

type TestServer = Arc<Mutex<Server>>;

async fn changes(
    AxumState(server): AxumState<TestServer>,
    Query(query): Query<BTreeMap<String, u64>>,
) -> AxumResponse {
    let mut server = server.lock().unwrap();
    let after = query["after"];
    let through = query.get("through").copied();
    server.throughs.push(through);
    if server.fail_feed {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    let last = server.revisions.len() as u64;
    let boundary = through.unwrap_or(last);
    if !(after <= boundary && boundary <= last) {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let items = server
        .revisions
        .iter()
        .skip(after as usize)
        .take((boundary - after).min(query["limit"]) as usize)
        .map(|(change, _)| change)
        .collect::<Vec<_>>();
    let next = after + items.len() as u64;
    Json(json!({"items":items, "next_after":next, "snapshot_revision":boundary, "has_more":next < boundary})).into_response()
}

async fn revision(
    AxumState(server): AxumState<TestServer>,
    Parts((id, revision)): Parts<(String, u64)>,
) -> AxumResponse {
    let server = server.lock().unwrap();
    let Some((change, data)) = server
        .revisions
        .get((revision - 1) as usize)
        .filter(|(change, _)| change.document_id == id)
    else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let mut version = serde_json::to_value(change).unwrap();
    version["content_base64"] = if change.kind == Kind::Delete {
        Value::Null
    } else {
        json!(data)
    };
    Json(version).into_response()
}

async fn put(
    AxumState(server): AxumState<TestServer>,
    Parts(id): Parts<String>,
    headers: HeaderMap,
    Json(request): Json<Value>,
) -> AxumResponse {
    mutate(&server, id, headers, request, Kind::Put)
}

async fn delete(
    AxumState(server): AxumState<TestServer>,
    Parts(id): Parts<String>,
    headers: HeaderMap,
    Json(request): Json<Value>,
) -> AxumResponse {
    assert_eq!(
        request,
        json!({"expected_head": request["expected_head"].as_u64().unwrap()})
    );
    mutate(&server, id, headers, request, Kind::Delete)
}

fn mutate(
    server: &TestServer,
    id: String,
    headers: HeaderMap,
    request: Value,
    kind: Kind,
) -> AxumResponse {
    let mut server = server.lock().unwrap();
    let key = headers["idempotency-key"].to_str().unwrap().to_owned();
    let call = (id.clone(), key.clone(), request.clone());
    if server.calls.iter().any(|c| c.1 == key) {
        assert!(server.calls.contains(&call));
    }
    server.calls.push(call);
    if let Some(receipt) = server.receipts.get(&key) {
        return (StatusCode::CREATED, Json(receipt.clone())).into_response();
    }
    let head = server
        .revisions
        .iter()
        .rev()
        .find(|(change, _)| change.document_id == id)
        .map(|(change, _)| change);
    if server.reject || head.map(|change| change.revision) != request["expected_head"].as_u64() {
        return (
            StatusCode::CONFLICT,
            Json(json!({"error":"stale_head","current_head":1})),
        )
            .into_response();
    }
    let (path, data) = if kind == Kind::Delete {
        let head = head.unwrap();
        assert_ne!(head.kind, Kind::Delete);
        (head.path.as_deref().unwrap(), "")
    } else {
        (
            request["path"].as_str().unwrap(),
            request["content_base64"].as_str().unwrap(),
        )
    };
    let revision = server.revisions.len() as u64 + 1;
    let c = change(&id, path, revision, kind);
    server.revisions.push((c.clone(), data.to_owned()));
    server.receipts.insert(key, c.clone());
    if std::mem::take(&mut server.lose_response) {
        return AxumResponse::builder()
            .status(StatusCode::CREATED)
            .body(Body::from("{truncated"))
            .unwrap();
    }
    (StatusCode::CREATED, Json(c)).into_response()
}

async fn serve(server: TestServer) -> (String, tokio::task::JoinHandle<()>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let app = Router::new()
        .route("/v2/vaults/synthetic_vault/changes", route_get(changes))
        .route(
            "/v2/vaults/synthetic_vault/documents/{id}/revisions/{revision}",
            route_get(revision),
        )
        .route(
            "/v2/vaults/synthetic_vault/documents/{id}",
            axum::routing::put(put),
        )
        .route(
            "/v2/vaults/synthetic_vault/documents/{id}/delete",
            axum::routing::post(delete),
        )
        .with_state(server);
    (
        origin,
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() }),
    )
}

#[tokio::test]
async fn published_download_restarts_at_its_snapshot_without_reuploading_downloaded_files() {
    let server = TestServer::default();
    let deleted = change("deleted", "Gone.md", 1, Kind::Put);
    let live = change("remote_existing_id", "Folder/Live.bin", 2, Kind::Put);
    let anchor = change("deleted", "Gone.md", 3, Kind::Delete);
    let bytes = [0xff, 0, 0x0d, 0x0a];
    server.lock().unwrap().revisions.extend([
        (deleted, STANDARD.encode(b"old bytes")),
        (live.clone(), STANDARD.encode(bytes)),
        (anchor.clone(), String::new()),
    ]);
    let (origin, task) = serve(server.clone()).await;
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let request =
        |method, path| std::future::ready(Ok(client.request(method, format!("{origin}{path}"))));
    let parent = tempdir().unwrap();
    let parent = parent.path().canonicalize().unwrap();
    let stage = private_stage(&parent);
    fs::create_dir(stage.path().join("Folder")).unwrap();
    fs::write(stage.path().join("Folder/Live.bin"), bytes).unwrap();
    enroll_download(
        stage.path(),
        &binding(),
        3,
        Some(anchor.clone()),
        vec![
            download_base(&live, Some(&bytes)),
            download_base(&anchor, None),
        ],
    )
    .unwrap();
    assert!(stage.path().join(JOURNAL_DIR).join(STATE).exists());
    let published = parent.join("Vault");
    assert!(!published.exists());
    fs::rename(stage.path(), &published).unwrap();
    let replica = Replica::open(&published, &binding()).unwrap();
    assert_eq!(replica.state.cursor, 3);
    assert_eq!(replica.state.anchor.as_ref().unwrap().change, anchor);
    assert_eq!(replica.state.bases["deleted"].digest, None);
    drop(replica);
    let first = replicate(&published, &binding(), request).await.unwrap();
    assert_eq!(first.cursor, 3);
    assert!(!first.more);
    assert!(server.lock().unwrap().calls.is_empty());

    server.lock().unwrap().revisions[2].0.timestamp += 1;
    assert!(replicate(&published, &binding(), request).await.is_err());
    server.lock().unwrap().revisions[2].0 = anchor;
    let mut restore = change("deleted", "Gone.md", 4, Kind::Restore);
    restore.source_revision = Some(1);
    server
        .lock()
        .unwrap()
        .revisions
        .push((restore, STANDARD.encode(b"old bytes")));
    fs::write(published.join("Folder/Live.bin"), b"local edit").unwrap();
    let next = replicate(&published, &binding(), request).await.unwrap();
    assert_eq!(next.cursor, 4);
    assert!(next.more);
    assert_eq!(fs::read(published.join("Gone.md")).unwrap(), b"old bytes");
    let replica = Replica::open(&published, &binding()).unwrap();
    let intent = replica.state.pending.unwrap();
    assert_eq!(intent.document_id, "remote_existing_id");
    assert_eq!(intent.expected_head, Some(2));
    assert_eq!(intent.bytes().unwrap().unwrap(), b"local edit");
    assert!(server.lock().unwrap().calls.is_empty());
    task.abort();
}

#[tokio::test]
async fn lost_receipt_reuses_identical_cas_and_does_not_overwrite_newer_local_bytes() {
    let server = TestServer::default();
    server.lock().unwrap().lose_response = true;
    let (origin, task) = serve(server.clone()).await;
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let request =
        |method, path| std::future::ready(Ok(client.request(method, format!("{origin}{path}"))));
    let vault = tempdir().unwrap();
    let root = vault.path().canonicalize().unwrap();
    let path = root.join("note.md");
    fs::write(&path, b"original").unwrap();
    enroll_upload(&root, &binding(), request).await.unwrap();
    let initial = replicate(&root, &binding(), request).await.unwrap();
    assert_eq!(initial.cursor, 0);
    assert!(initial.more);
    assert!(replicate(&root, &binding(), request).await.is_err());
    fs::write(&path, b"newer edit saved after lost response").unwrap();
    let retried = replicate(&root, &binding(), request).await.unwrap();
    assert_eq!(retried.cursor, 1);
    let server = server.lock().unwrap();
    assert_eq!(server.revisions.len(), 1);
    assert_eq!(server.calls.len(), 2);
    assert_eq!(server.calls[0], server.calls[1]);
    assert_eq!(server.calls[0].2["expected_head"], Value::Null);
    assert_eq!(
        server.calls[0].2["content_base64"],
        STANDARD.encode(b"original")
    );
    assert_eq!(
        fs::read(&path).unwrap(),
        b"newer edit saved after lost response"
    );
    let replica = Replica::open(&root, &binding()).unwrap();
    let pending = replica.state.pending.unwrap();
    assert_eq!(pending.expected_head, Some(1));
    assert_ne!(pending.key, server.calls[0].1);
    task.abort();
}

#[tokio::test]
async fn offline_delete_replays_after_lost_response_and_confirms_only_in_journal_order() {
    let server = TestServer::default();
    let (origin, task) = serve(server.clone()).await;
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let request =
        |method, path| std::future::ready(Ok(client.request(method, format!("{origin}{path}"))));
    let vault = tempdir().unwrap();
    let root = vault.path().canonicalize().unwrap();
    enroll_upload(&root, &binding(), request).await.unwrap();
    let original = change("known", "Folder/note.md", 1, Kind::Put);
    server
        .lock()
        .unwrap()
        .revisions
        .push((original, STANDARD.encode(b"original")));
    assert_eq!(
        replicate(&root, &binding(), request).await.unwrap().cursor,
        1
    );
    let note = root.join("Folder/note.md");
    let trash = crate::vault::trash(&root, "Folder", true).unwrap();
    let trashed_note = root.join(trash).join("note.md");
    assert_eq!(fs::read(&trashed_note).unwrap(), b"original");
    assert!(replicate(&root, &binding(), |_, _| std::future::ready(Err(
        "synthetic offline".into()
    )))
    .await
    .unwrap_err()
    .contains("offline"));
    let staged = replicate(&root, &binding(), request).await.unwrap();
    assert_eq!(staged.cursor, 1);
    assert!(staged.more);
    let key = {
        let replica = Replica::open(&root, &binding()).unwrap();
        let intent = replica.state.pending.unwrap();
        assert!(intent.kind == IntentKind::Delete);
        assert_eq!(intent.expected_head, Some(1));
        assert!(intent.receipt.is_none());
        intent.key
    };
    assert!(server.lock().unwrap().calls.is_empty());
    {
        let mut server = server.lock().unwrap();
        server.revisions.push((
            change("other", "Other.md", 2, Kind::Put),
            STANDARD.encode(b"independent remote edit"),
        ));
        server.lose_response = true;
    }
    assert!(replicate(&root, &binding(), request)
        .await
        .unwrap_err()
        .contains("invalid JSON"));
    assert!(!note.exists());
    server.lock().unwrap().fail_feed = true;
    assert!(replicate(&root, &binding(), request)
        .await
        .unwrap_err()
        .contains("503"));
    {
        let replica = Replica::open(&root, &binding()).unwrap();
        assert_eq!(replica.state.cursor, 1);
        let intent = replica.state.pending.unwrap();
        assert_eq!(intent.key, key);
        assert_eq!(
            intent.receipt,
            Some(change("known", "Folder/note.md", 3, Kind::Delete))
        );
    }
    // The own receipt must never remove a file recreated during a later tick.
    fs::create_dir(root.join("Folder")).unwrap();
    fs::write(&note, b"new local bytes").unwrap();
    server.lock().unwrap().fail_feed = false;
    assert!(replicate(&root, &binding(), request)
        .await
        .unwrap_err()
        .contains("recreated locally"));
    assert_eq!(fs::read(&note).unwrap(), b"new local bytes");
    assert_eq!(fs::read(&trashed_note).unwrap(), b"original");
    assert_eq!(
        fs::read(root.join("Other.md")).unwrap(),
        b"independent remote edit"
    );
    let replica = Replica::open(&root, &binding()).unwrap();
    assert_eq!(replica.state.cursor, 3);
    assert_eq!(replica.state.bases["known"].digest, None);
    assert!(replica.state.pending.is_none());
    let server = server.lock().unwrap();
    assert_eq!(server.revisions.len(), 3);
    let expected = ("known".to_owned(), key, json!({"expected_head": 1}));
    assert_eq!(server.calls, [expected.clone(), expected]);
    task.abort();
}

#[tokio::test]
async fn delete_conflict_and_late_rename_preserve_local_bytes_and_the_original_request() {
    let server = TestServer::default();
    let (origin, task) = serve(server.clone()).await;
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let request =
        |method, path| std::future::ready(Ok(client.request(method, format!("{origin}{path}"))));
    let vault = tempdir().unwrap();
    let root = vault.path().canonicalize().unwrap();
    enroll_upload(&root, &binding(), request).await.unwrap();
    server.lock().unwrap().revisions.push((
        change("doc", "Note.md", 1, Kind::Put),
        STANDARD.encode(b"before"),
    ));
    replicate(&root, &binding(), request).await.unwrap();
    let note = root.join("Note.md");
    let moved = root.join("Moved.md");
    fs::rename(&note, &moved).unwrap();
    fs::write(&moved, b"edited while offline").unwrap();
    assert!(replicate(&root, &binding(), request)
        .await
        .unwrap_err()
        .contains("may have been moved"));
    assert!(Replica::open(&root, &binding())
        .unwrap()
        .state
        .pending
        .is_none());
    fs::remove_file(&moved).unwrap();
    assert!(replicate(&root, &binding(), request).await.unwrap().more);
    let key = Replica::open(&root, &binding())
        .unwrap()
        .state
        .pending
        .unwrap()
        .key;
    // A move interrupted between removing the source and publishing its
    // destination must not let an already staged delete through either.
    fs::write(&moved, b"edited while offline").unwrap();
    assert!(replicate(&root, &binding(), request)
        .await
        .unwrap_err()
        .contains("may have been moved"));
    assert_eq!(fs::read(&moved).unwrap(), b"edited while offline");
    assert!(server.lock().unwrap().calls.is_empty());
    fs::rename(&moved, root.join(".preserved-outside-scope")).unwrap();
    assert!(replicate(&root, &binding(), request)
        .await
        .unwrap_err()
        .contains("may have been moved"));
    assert!(server.lock().unwrap().calls.is_empty());
    // Preserve the copy outside the managed root before resuming the delete.
    let preserved = tempdir().unwrap();
    fs::rename(
        root.join(".preserved-outside-scope"),
        preserved.path().join("Moved.md"),
    )
    .unwrap();
    server.lock().unwrap().revisions.push((
        change("doc", "Note.md", 2, Kind::Put),
        STANDARD.encode(b"concurrent remote edit"),
    ));
    for _ in 0..2 {
        assert!(replicate(&root, &binding(), request)
            .await
            .unwrap_err()
            .contains("delete conflict"));
    }
    assert_eq!(
        fs::read(preserved.path().join("Moved.md")).unwrap(),
        b"edited while offline"
    );
    let replica = Replica::open(&root, &binding()).unwrap();
    assert_eq!(replica.state.cursor, 1);
    let pending = replica.state.pending.unwrap();
    assert_eq!(pending.key, key);
    assert!(pending.receipt.is_none());
    let server = server.lock().unwrap();
    let expected = ("doc".to_owned(), key, json!({"expected_head": 1}));
    assert_eq!(server.calls, [expected.clone(), expected]);
    assert_eq!(server.revisions.len(), 2);
    assert_eq!(
        server.revisions[1].1,
        STANDARD.encode(b"concurrent remote edit")
    );
    task.abort();
}

#[tokio::test]
async fn incremental_pull_pins_boundary_and_rejects_replaced_anchor() {
    let server = TestServer::default();
    let (origin, task) = serve(server.clone()).await;
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let request =
        |method, path| std::future::ready(Ok(client.request(method, format!("{origin}{path}"))));
    let vault = tempdir().unwrap();
    let root = vault.path().canonicalize().unwrap();
    enroll_upload(&root, &binding(), request).await.unwrap();
    for revision in 1..=PAGE as u64 + 1 {
        server.lock().unwrap().revisions.push((
            change("doc", "note.md", revision, Kind::Put),
            STANDARD.encode(revision.to_string()),
        ));
    }
    let first = replicate(&root, &binding(), request).await.unwrap();
    assert_eq!(first.cursor, PAGE as u64);
    assert!(first.more);
    server.lock().unwrap().revisions.push((
        change("doc", "note.md", PAGE as u64 + 2, Kind::Put),
        STANDARD.encode("late"),
    ));
    let second = replicate(&root, &binding(), request).await.unwrap();
    assert_eq!(second.cursor, PAGE as u64 + 1);
    assert!(second.more);
    assert_eq!(
        server.lock().unwrap().throughs,
        [None, None, Some(PAGE as u64 + 1)]
    );
    server.lock().unwrap().revisions[PAGE].1 = STANDARD.encode("changed history");
    assert!(replicate(&root, &binding(), request)
        .await
        .unwrap_err()
        .contains("anchor changed"));
    assert_eq!(
        fs::read_to_string(root.join("note.md")).unwrap(),
        (PAGE + 1).to_string()
    );
    task.abort();
}

#[tokio::test]
async fn stale_head_retains_intent_and_refuses_to_replace_remote() {
    let server = TestServer::default();
    let (origin, task) = serve(server.clone()).await;
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let request =
        |method, path| std::future::ready(Ok(client.request(method, format!("{origin}{path}"))));
    let vault = tempdir().unwrap();
    let root = vault.path().canonicalize().unwrap();
    fs::write(root.join("note.md"), b"local").unwrap();
    enroll_upload(&root, &binding(), request).await.unwrap();
    replicate(&root, &binding(), request).await.unwrap();
    server.lock().unwrap().reject = true;
    for _ in 0..2 {
        assert!(replicate(&root, &binding(), request)
            .await
            .unwrap_err()
            .contains("upload conflict"));
    }
    let replica = Replica::open(&root, &binding()).unwrap();
    assert_eq!(replica.state.cursor, 0);
    let server = server.lock().unwrap();
    assert_eq!(server.calls[0], server.calls[1]);
    assert_eq!(replica.state.pending.unwrap().key, server.calls[0].1);
    assert!(server.revisions.is_empty());
    assert_eq!(fs::read(root.join("note.md")).unwrap(), b"local");
    task.abort();
}
