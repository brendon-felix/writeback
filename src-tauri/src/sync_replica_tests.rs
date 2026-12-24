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
        pending_rename: None,
        observed_files: BTreeMap::new(),
    };
    save(&directory, &state).unwrap();
    Replica {
        root,
        directory,
        journal,
        state,
    }
}

fn stage_scan(replica: &mut Replica, scan: &Scan) -> Result<bool> {
    let mut observed = BTreeMap::new();
    let intent = replica.outgoing(scan, None, &mut observed)?;
    replica.stage_outgoing(intent, observed)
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
fn pulls_nested_binary_and_tombstones_but_refuses_divergence() {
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

fn rename_fixture(root: &Path) -> (Replica, Checkpoint) {
    let mut replica = setup(root);
    replica
        .consume(
            change("doc", "From/note.md", 1, Kind::Put),
            Some(b"base".to_vec()),
            1,
        )
        .unwrap();
    let next = Checkpoint {
        generation: replica.state.generation.clone(),
        change: change("doc", "To/note.md", 2, Kind::Put),
        base: Base {
            path: "To/note.md".into(),
            revision: 2,
            digest: Some(digest(b"base")),
        },
    };
    (replica, next)
}

#[test]
fn remote_rename_moves_one_file_without_copying_and_checkpoints_new_path() {
    let vault = tempdir().unwrap();
    let root = vault.path().canonicalize().unwrap();
    let (mut replica, next) = rename_fixture(&root);
    let from = root.join("From/note.md");
    let to = root.join("To/note.md");
    let old_inode = fs::metadata(&from).unwrap().ino();
    replica
        .consume(next.change.clone(), Some(b"base".to_vec()), 2)
        .unwrap();
    assert!(!from.exists());
    assert_eq!(fs::read(&to).unwrap(), b"base");
    assert_eq!(fs::metadata(&to).unwrap().ino(), old_inode);
    assert_eq!(replica.state.anchor, Some(next));
    assert!(replica.state.pending_rename.is_none());
    let mut scan = Scan::default();
    scan.walk(&replica.root, "").unwrap();
    assert!(!stage_scan(&mut replica, &scan).unwrap());
}

#[test]
fn remote_rename_refuses_local_edit_collision_alias_and_content_change() {
    let vault = tempdir().unwrap();
    let root = vault.path().canonicalize().unwrap();
    let (mut replica, next) = rename_fixture(&root);
    let from = root.join("From/note.md");
    let to = root.join("To/note.md");
    fs::create_dir(root.join("To")).unwrap();
    // Even identical bytes do not prove that the destination belongs to this document.
    fs::write(&to, b"base").unwrap();
    assert!(replica
        .consume(next.change.clone(), Some(b"base".to_vec()), 2)
        .is_err());
    assert_eq!(fs::read(&from).unwrap(), b"base");
    assert_eq!(fs::read(&to).unwrap(), b"base");
    fs::remove_file(&to).unwrap();
    fs::write(&from, b"unsynced").unwrap();
    assert!(replica
        .consume(next.change.clone(), Some(b"base".to_vec()), 2)
        .is_err());
    assert_eq!(fs::read(&from).unwrap(), b"unsynced");
    fs::write(&from, b"base").unwrap();
    assert!(replica
        .consume(next.change.clone(), Some(b"changed on server".to_vec()), 2)
        .is_err());
    for aliased in ["From/Note.md", "from/new.md", "From", "From/note.md/nested"] {
        let mut change = next.change.clone();
        change.path = Some(aliased.into());
        assert!(replica.consume(change, Some(b"base".to_vec()), 2).is_err());
    }
    fs::write(root.join("To/NOTE.md"), b"case obstruction").unwrap();
    assert!(replica
        .consume(next.change, Some(b"base".to_vec()), 2)
        .is_err());
    assert_eq!(fs::read(&from).unwrap(), b"base");
    assert_eq!(
        fs::read(root.join("To/NOTE.md")).unwrap(),
        b"case obstruction"
    );
    assert_eq!(replica.state.cursor, 1);
    assert!(replica.state.pending_rename.is_none());
}

#[test]
fn remote_rename_cannot_claim_another_documents_tombstone() {
    let vault = tempdir().unwrap();
    let root = vault.path().canonicalize().unwrap();
    let (mut replica, next) = rename_fixture(&root);
    replica
        .consume(
            change("other", "To/note.md", 2, Kind::Put),
            Some(b"other".to_vec()),
            3,
        )
        .unwrap();
    replica
        .consume(change("other", "To/note.md", 3, Kind::Delete), None, 3)
        .unwrap();
    let mut renamed = next.change;
    renamed.revision = 4;
    assert!(replica
        .consume(renamed, Some(b"base".to_vec()), 4)
        .unwrap_err()
        .contains("conflicting remote path"));
    assert_eq!(fs::read(root.join("From/note.md")).unwrap(), b"base");
    assert!(!root.join("To/note.md").exists());
    assert_eq!(replica.state.cursor, 3);
}

#[test]
fn pending_remote_rename_rechecks_paths_after_restart_and_keeps_colliding_bytes() {
    let vault = tempdir().unwrap();
    let root = vault.path().canonicalize().unwrap();
    let (mut replica, next) = rename_fixture(&root);
    replica.prepare_rename(next.clone(), 2, b"base").unwrap();
    drop(replica);
    let mut replica = Replica::open(&root, &binding()).unwrap();
    let from = root.join("From/note.md");
    let to = root.join("To/note.md");
    fs::write(&to, b"unrelated").unwrap();
    assert!(replica
        .consume(next.change.clone(), Some(b"base".to_vec()), 2)
        .is_err());
    assert_eq!(fs::read(&from).unwrap(), b"base");
    assert_eq!(fs::read(&to).unwrap(), b"unrelated");
    assert_eq!(replica.state.cursor, 1);
    assert!(replica.state.pending_rename.is_some());
    fs::remove_file(&to).unwrap();
    replica
        .consume(next.change, Some(b"base".to_vec()), 2)
        .unwrap();
    assert_eq!(fs::read(&to).unwrap(), b"base");
}

#[test]
fn edited_destination_after_rename_is_not_checkpointed_and_is_preserved() {
    let vault = tempdir().unwrap();
    let root = vault.path().canonicalize().unwrap();
    let (mut replica, next) = rename_fixture(&root);
    let to = root.join("To/note.md");
    replica.prepare_rename(next.clone(), 2, b"base").unwrap();
    assert!(replica
        .resume_rename(next.clone(), 2, || {
            fs::write(&to, b"concurrent edit").unwrap();
            Ok(())
        })
        .is_err());
    drop(replica);
    let mut replica = Replica::open(&root, &binding()).unwrap();
    assert!(replica
        .consume(next.change, Some(b"base".to_vec()), 2)
        .is_err());
    assert_eq!(fs::read(&to).unwrap(), b"concurrent edit");
    assert!(replica.state.pending_rename.is_some());
    assert_eq!(replica.state.cursor, 1);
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
    assert!(stage_scan(&mut replica, &scan)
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
    assert!(stage_scan(&mut replica, &scan)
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
    staged: BTreeMap<String, (Value, Vec<u8>)>,
    transfer_calls: Vec<(String, String, usize)>,
    lose_chunk: bool,
    bad_chunk: bool,
    path_reservations: Option<u32>,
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
    if change.kind != Kind::Delete && STANDARD.decode(data).unwrap().len() > INLINE_FILE {
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(json!({"error":"content_too_large"})),
        )
            .into_response();
    }
    let mut version = serde_json::to_value(change).unwrap();
    version["content_base64"] = if change.kind == Kind::Delete {
        Value::Null
    } else {
        json!(data)
    };
    Json(version).into_response()
}

async fn begin_upload(
    AxumState(server): AxumState<TestServer>,
    Parts(key): Parts<String>,
    Json(body): Json<Value>,
) -> AxumResponse {
    let mut server = server.lock().unwrap();
    server.transfer_calls.push(("begin".into(), key.clone(), 0));
    assert!(!server.receipts.contains_key(&key));
    let entry = server
        .staged
        .entry(key)
        .or_insert_with(|| (body.clone(), Vec::new()));
    assert_eq!(entry.0, body);
    Json(json!({"next_offset":entry.1.len(),"content_length":body["content_length"]}))
        .into_response()
}

async fn upload_chunk(
    AxumState(server): AxumState<TestServer>,
    Parts((key, offset)): Parts<(String, usize)>,
    headers: HeaderMap,
    bytes: axum::body::Bytes,
) -> AxumResponse {
    assert_eq!(headers["content-type"], "application/octet-stream");
    let mut server = server.lock().unwrap();
    server
        .transfer_calls
        .push(("chunk".into(), key.clone(), offset));
    let (begin, staged) = server.staged.get_mut(&key).unwrap();
    let length = begin["content_length"].as_u64().unwrap() as usize;
    assert_eq!(bytes.len(), (length - offset).min(INLINE_FILE));
    if offset < staged.len() {
        assert_eq!(&staged[offset..offset + bytes.len()], bytes.as_ref());
    } else {
        assert_eq!(offset, staged.len());
        staged.extend_from_slice(&bytes);
    }
    let response = json!({"next_offset":staged.len(),"content_length":length});
    if std::mem::take(&mut server.lose_chunk) {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    Json(response).into_response()
}

async fn complete_upload(
    AxumState(server): AxumState<TestServer>,
    Parts(key): Parts<String>,
) -> AxumResponse {
    let mut server = server.lock().unwrap();
    server
        .transfer_calls
        .push(("complete".into(), key.clone(), 0));
    if let Some(receipt) = server.receipts.get(&key) {
        return (StatusCode::CREATED, Json(receipt.clone())).into_response();
    }
    let Some((begin, data)) = server.staged.get(&key) else {
        return (StatusCode::NOT_FOUND, Json(json!({"error":"not_found"}))).into_response();
    };
    assert_eq!(
        data.len(),
        begin["content_length"].as_u64().unwrap() as usize
    );
    let id = begin["document_id"].as_str().unwrap();
    let head = server
        .revisions
        .iter()
        .rfind(|(change, _)| change.document_id == id)
        .map(|(change, _)| change.revision);
    if server.reject || head != begin["expected_head"].as_u64() {
        return (StatusCode::CONFLICT, Json(json!({"error":"stale_head"}))).into_response();
    }
    let path = begin["path"].as_str().unwrap();
    if server.path_reservations == Some(1)
        && server.revisions.iter().any(|(change, _)| {
            change.document_id != id
                && change
                    .path
                    .as_deref()
                    .is_some_and(|p| path_collision(p, path))
        })
    {
        return (StatusCode::CONFLICT, Json(json!({"error":"path_conflict"}))).into_response();
    }
    let receipt = change(id, path, server.revisions.len() as u64 + 1, Kind::Put);
    let data = STANDARD.encode(data);
    server.revisions.push((receipt.clone(), data));
    server.receipts.insert(key.clone(), receipt.clone());
    server.staged.remove(&key);
    if std::mem::take(&mut server.lose_response) {
        return (StatusCode::CREATED, "truncated").into_response();
    }
    (StatusCode::CREATED, Json(receipt)).into_response()
}

async fn download_chunk(
    AxumState(server): AxumState<TestServer>,
    Parts((id, revision, offset)): Parts<(String, u64, usize)>,
) -> AxumResponse {
    let server = server.lock().unwrap();
    let Some((_, data)) = server
        .revisions
        .get((revision - 1) as usize)
        .filter(|(change, _)| change.document_id == id && change.kind != Kind::Delete)
    else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let data = STANDARD.decode(data).unwrap();
    assert_eq!(offset % INLINE_FILE, 0);
    let end = (offset + INLINE_FILE).min(data.len());
    let advertised = data.len() - usize::from(server.bad_chunk && offset != 0);
    (
        [
            ("content-type", "application/octet-stream".to_owned()),
            ("writeback-content-length", advertised.to_string()),
        ],
        data[offset..end].to_vec(),
    )
        .into_response()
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
    if server.path_reservations == Some(1) && kind == Kind::Put {
        let mut seen = BTreeSet::new();
        if server.revisions.iter().rev().any(|(change, _)| {
            seen.insert(&change.document_id)
                && change.document_id != id
                && change
                    .path
                    .as_deref()
                    .is_some_and(|p| path_collision(p, path))
        }) {
            return (StatusCode::CONFLICT, Json(json!({"error":"path_conflict"}))).into_response();
        }
    }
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
        .route(
            "/v2/capabilities",
            route_get(|AxumState(server): AxumState<TestServer>| async move {
                match server.lock().unwrap().path_reservations {
                    Some(version) => Json(json!({"path_reservations":version})).into_response(),
                    None => StatusCode::NOT_FOUND.into_response(),
                }
            }),
        )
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
        .route(
            "/v2/vaults/synthetic_vault/uploads/{key}",
            axum::routing::put(begin_upload),
        )
        .route(
            "/v2/vaults/synthetic_vault/uploads/{key}/chunks/{offset}",
            axum::routing::put(upload_chunk),
        )
        .route(
            "/v2/vaults/synthetic_vault/uploads/{key}/complete",
            axum::routing::post(complete_upload),
        )
        .route(
            "/v2/vaults/synthetic_vault/documents/{id}/revisions/{revision}/chunks/{offset}",
            route_get(download_chunk),
        )
        .with_state(server);
    (
        origin,
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() }),
    )
}

fn install_rename_source(root: &Path, server: &TestServer) {
    let mut replica = setup(root);
    let first = change("stable_doc", "Source.md", 1, Kind::Put);
    replica
        .consume(first.clone(), Some(b"old bytes".to_vec()), 1)
        .unwrap();
    let mut scan = Scan::default();
    scan.walk(&replica.root, "").unwrap();
    assert!(!stage_scan(&mut replica, &scan).unwrap());
    assert!(
        replica.state.observed_files.contains_key("stable_doc"),
        "test requires creation-time support"
    );
    server
        .lock()
        .unwrap()
        .revisions
        .push((first, STANDARD.encode(b"old bytes")));
}

#[tokio::test]
async fn outgoing_rename_reuses_exact_cas_after_lost_receipt_and_keeps_reedit() {
    let vault = tempdir().unwrap();
    let root = vault.path().canonicalize().unwrap();
    let server = TestServer::default();
    install_rename_source(&root, &server);
    let from = root.join("Source.md");
    let to = root.join("Target.md");
    fs::rename(&from, &to).unwrap();
    let (origin, task) = serve(server.clone()).await;
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let request =
        |method, path| std::future::ready(Ok(client.request(method, format!("{origin}{path}"))));
    // Older servers authorize neither staging nor replay.
    let error = replicate(&root, &binding(), request).await.unwrap_err();
    assert!(error.contains("path reservations"));
    assert!(Replica::open(&root, &binding())
        .unwrap()
        .state
        .pending
        .is_none());
    server.lock().unwrap().path_reservations = Some(1);
    assert!(replicate(&root, &binding(), request).await.unwrap().more);
    let pending = || {
        Replica::open(&root, &binding())
            .unwrap()
            .state
            .pending
            .unwrap()
    };
    let original = pending();
    assert_eq!(original.rename_from.as_deref(), Some("Source.md"));
    assert_eq!(original.document_id, "stable_doc");
    assert_eq!(original.expected_head, Some(1));
    assert_eq!(original.path, "Target.md");
    server.lock().unwrap().path_reservations = Some(2);
    assert!(replicate(&root, &binding(), request)
        .await
        .unwrap_err()
        .contains("path reservations"));
    assert!(server.lock().unwrap().calls.is_empty());
    assert_eq!(pending().key, original.key);
    {
        let mut server = server.lock().unwrap();
        server.path_reservations = Some(1);
        server.lose_response = true;
    }
    assert!(replicate(&root, &binding(), request).await.is_err());
    fs::write(&to, b"new local bytes").unwrap();
    assert_eq!(
        replicate(&root, &binding(), request).await.unwrap().cursor,
        2
    );
    assert!(!from.exists());
    assert_eq!(fs::read(&to).unwrap(), b"new local bytes");
    let newer = pending();
    assert!(newer.rename_from.is_none());
    assert_eq!(newer.expected_head, Some(2));
    let server = server.lock().unwrap();
    assert_eq!(server.revisions.len(), 2);
    assert_eq!(server.calls.len(), 2);
    assert_eq!(server.calls[0], server.calls[1]);
    assert_eq!(server.calls[0].1, original.key);
    assert_eq!(
        server.calls[0].2,
        json!({"path":"Target.md","expected_head":1,"content_base64":STANDARD.encode(b"old bytes")})
    );
    task.abort();
}

#[tokio::test]
async fn outgoing_rename_path_claim_conflict_keeps_bytes_and_original_intent() {
    let vault = tempdir().unwrap();
    let root = vault.path().canonicalize().unwrap();
    let server = TestServer::default();
    install_rename_source(&root, &server);
    server.lock().unwrap().path_reservations = Some(1);
    fs::rename(root.join("Source.md"), root.join("Target.md")).unwrap();
    let (origin, task) = serve(server.clone()).await;
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let request =
        |method, path| std::future::ready(Ok(client.request(method, format!("{origin}{path}"))));
    assert!(replicate(&root, &binding(), request).await.unwrap().more);
    let replica = Replica::open(&root, &binding()).unwrap();
    let key = replica.state.pending.as_ref().unwrap().key.clone();
    drop(replica);
    server.lock().unwrap().revisions.push((
        change("competitor", "target.md", 2, Kind::Put),
        STANDARD.encode(b"remote competitor"),
    ));
    assert!(replicate(&root, &binding(), request)
        .await
        .unwrap_err()
        .contains("destination is reserved remotely"));
    let replica = Replica::open(&root, &binding()).unwrap();
    assert_eq!(replica.state.cursor, 1);
    assert_eq!(replica.state.pending.as_ref().unwrap().key, key);
    assert_eq!(fs::read(root.join("Target.md")).unwrap(), b"old bytes");
    assert!(!root.join("Source.md").exists());
    let server = server.lock().unwrap();
    assert_eq!(server.revisions.len(), 2);
    assert_eq!(server.calls[0].1, key);
    assert_eq!(
        STANDARD.decode(&server.revisions[1].1).unwrap(),
        b"remote competitor"
    );
    task.abort();
}

#[tokio::test]
async fn attachment_rename_reports_path_conflict_and_keeps_staged_intent() {
    let vault = tempdir().unwrap();
    let root = vault.path().canonicalize().unwrap();
    let mut replica = setup(&root);
    let data = vec![0xA6; INLINE_FILE + 1];
    let first = change("stable_doc", "Source.bin", 1, Kind::Put);
    replica
        .consume(first.clone(), Some(data.clone()), 1)
        .unwrap();
    let mut scan = Scan::default();
    scan.walk(&replica.root, "").unwrap();
    assert!(!stage_scan(&mut replica, &scan).unwrap());
    drop(replica);
    fs::rename(root.join("Source.bin"), root.join("Target.bin")).unwrap();
    let server = TestServer::default();
    {
        let mut server = server.lock().unwrap();
        server.path_reservations = Some(1);
        server.revisions.push((first, STANDARD.encode(&data)));
    }
    let (origin, task) = serve(server.clone()).await;
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let request =
        |method, path| std::future::ready(Ok(client.request(method, format!("{origin}{path}"))));
    assert!(replicate(&root, &binding(), request).await.unwrap().more);
    let key = Replica::open(&root, &binding())
        .unwrap()
        .state
        .pending
        .unwrap()
        .key;
    server.lock().unwrap().revisions.push((
        change("competitor", "target.bin", 2, Kind::Put),
        STANDARD.encode(b"remote competitor"),
    ));
    for _ in 0..2 {
        assert!(replicate(&root, &binding(), request)
            .await
            .unwrap_err()
            .contains("attachment destination is reserved remotely"));
        let replica = Replica::open(&root, &binding()).unwrap();
        assert_eq!(replica.state.cursor, 1);
        let pending = replica.state.pending.unwrap();
        assert_eq!(pending.key, key);
        assert!(pending.completion_attempted);
    }
    assert_eq!(fs::read(root.join("Target.bin")).unwrap(), data);
    let server = server.lock().unwrap();
    assert_eq!(server.revisions.len(), 2);
    assert_eq!(server.staged[&key].1, data);
    assert_eq!(
        server
            .transfer_calls
            .iter()
            .filter(|(op, _, _)| op == "begin")
            .count(),
        1
    );
    task.abort();
}

#[test]
fn moving_onto_another_tracked_file_with_identical_bytes_is_not_a_delete() {
    let vault = tempdir().unwrap();
    let root = vault.path().canonicalize().unwrap();
    install_rename_source(&root, &TestServer::default());
    let mut replica = Replica::open(&root, &binding()).unwrap();
    replica
        .consume(
            change("other", "Target.md", 2, Kind::Put),
            Some(b"old bytes".to_vec()),
            2,
        )
        .unwrap();
    fs::rename(root.join("Source.md"), root.join("Target.md")).unwrap();
    let mut scan = Scan::default();
    scan.walk(&replica.root, "").unwrap();
    assert!(stage_scan(&mut replica, &scan)
        .unwrap_err()
        .contains("may have been moved"));
    assert!(replica.state.pending.is_none());
}

#[test]
fn duplicate_live_bytes_block_delete_without_a_saved_observation() {
    let vault = tempdir().unwrap();
    let root = vault.path().canonicalize().unwrap();
    let mut replica = setup(&root);
    for (rev, id, path) in [(1, "source", "Source.md"), (2, "target", "Target.md")] {
        replica
            .consume(
                change(id, path, rev, Kind::Put),
                Some(b"duplicate".to_vec()),
                2,
            )
            .unwrap();
    }
    fs::rename(root.join("Source.md"), root.join("Target.md")).unwrap();
    assert!(replica.state.observed_files.is_empty());
    let mut scan = Scan::default();
    scan.walk(&replica.root, "").unwrap();
    assert!(stage_scan(&mut replica, &scan)
        .unwrap_err()
        .contains("may have been moved"));
    assert!(replica.state.pending.is_none());
}

#[test]
fn second_missing_identity_blocks_retry_of_an_ordinary_delete() {
    let vault = tempdir().unwrap();
    let root = vault.path().canonicalize().unwrap();
    let mut replica = setup(&root);
    for (rev, id, path, bytes) in [
        (1, "a_first", "First.md", b"first".as_slice()),
        (2, "b_second", "Second.md", b"second".as_slice()),
        (3, "target", "Target.md", b"target".as_slice()),
    ] {
        replica
            .consume(change(id, path, rev, Kind::Put), Some(bytes.to_vec()), 3)
            .unwrap();
    }
    let scan = |replica: &Replica| {
        let mut scan = Scan::default();
        scan.walk(&replica.root, "").unwrap();
        scan
    };
    let clean = scan(&replica);
    assert!(!stage_scan(&mut replica, &clean).unwrap());
    fs::remove_file(root.join("First.md")).unwrap();
    let mut observed = BTreeMap::new();
    let pending = replica
        .outgoing(&scan(&replica), None, &mut observed)
        .unwrap()
        .unwrap();
    assert!(pending.kind == IntentKind::Delete);
    assert_eq!(pending.document_id, "a_first");
    // The old digest for Second is different, so only its saved identity
    // (not the duplicate-content guard) can detect the overwrite.
    fs::write(root.join("Second.md"), b"target").unwrap();
    fs::rename(root.join("Second.md"), root.join("Target.md")).unwrap();
    let error = replica
        .outgoing(&scan(&replica), None, &mut BTreeMap::new())
        .err()
        .unwrap();
    assert!(error.contains("Second.md"), "{error}");
    assert!(replica.stage_outgoing(Some(pending), observed).unwrap());
    drop(replica);
    let replica = Replica::open(&root, &binding()).unwrap();
    let error = replica
        .outgoing(
            &scan(&replica),
            replica.state.pending.as_ref(),
            &mut BTreeMap::new(),
        )
        .err()
        .unwrap();
    assert!(error.contains("Second.md"), "{error}");
    assert_eq!(fs::read(root.join("Target.md")).unwrap(), b"target");
}

#[test]
fn outgoing_rename_does_not_infer_identity_from_identical_bytes() {
    let vault = tempdir().unwrap();
    let root = vault.path().canonicalize().unwrap();
    install_rename_source(&root, &TestServer::default());
    fs::copy(root.join("Source.md"), root.join("Target.md")).unwrap();
    fs::remove_file(root.join("Source.md")).unwrap();
    let mut replica = Replica::open(&root, &binding()).unwrap();
    let mut scan = Scan::default();
    scan.walk(&replica.root, "").unwrap();
    assert!(stage_scan(&mut replica, &scan)
        .unwrap_err()
        .contains("may have been moved"));
    assert!(replica.state.pending.is_none());
    assert_eq!(fs::read(root.join("Target.md")).unwrap(), b"old bytes");
}

#[tokio::test]
async fn attachment_replays_exact_bytes_after_lost_chunk_and_completion() {
    let vault = tempdir().unwrap();
    let root = vault.path().canonicalize().unwrap();
    let file = root.join("attachment.bin");
    let data: Vec<u8> = (0..(2 * INLINE_FILE + 19))
        .map(|i| (i % 251) as u8)
        .collect();
    fs::write(&file, &data).unwrap();
    drop(setup(&root));
    let server = TestServer::default();
    let (origin, task) = serve(server.clone()).await;
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let request =
        |method, path| std::future::ready(Ok(client.request(method, format!("{origin}{path}"))));
    assert!(replicate(&root, &binding(), request).await.unwrap().more);
    {
        let mut server = server.lock().unwrap();
        assert!(server.transfer_calls.is_empty());
        server.lose_chunk = true;
        server.lose_response = true;
    }
    let pending = |root: &Path| {
        Replica::open(root, &binding())
            .unwrap()
            .state
            .pending
            .unwrap()
    };
    let original = pending(&root);
    assert!(original.kind == IntentKind::Attachment);
    assert_eq!(original.bytes().unwrap().as_deref(), Some(data.as_slice()));
    assert!(replicate(&root, &binding(), request).await.is_err());
    assert!(!pending(&root).completion_attempted);
    assert!(server.lock().unwrap().revisions.is_empty());
    fs::write(&file, b"new local bytes").unwrap();
    assert!(replicate(&root, &binding(), request).await.is_err());
    assert!(pending(&root).completion_attempted);
    assert_eq!(pending(&root).key, original.key);
    let report = replicate(&root, &binding(), request).await.unwrap();
    assert_eq!(report.cursor, 1);
    assert_eq!(fs::read(&file).unwrap(), b"new local bytes");
    let newer = pending(&root);
    assert_ne!(newer.key, original.key);
    assert!(newer.kind == IntentKind::Put);
    assert_eq!(newer.expected_head, Some(1));
    let server = server.lock().unwrap();
    assert!(server.calls.is_empty());
    assert!(server.staged.is_empty());
    assert_eq!(server.revisions.len(), 1);
    assert_eq!(STANDARD.decode(&server.revisions[0].1).unwrap(), data);
    let calls: Vec<_> = server
        .transfer_calls
        .iter()
        .map(|(op, key, offset)| {
            assert_eq!(key, &original.key);
            (op.as_str(), *offset)
        })
        .collect();
    assert_eq!(
        calls,
        [
            ("begin", 0),
            ("chunk", 0),
            ("begin", 0),
            ("chunk", 0),
            ("chunk", INLINE_FILE),
            ("chunk", 2 * INLINE_FILE),
            ("complete", 0),
            ("complete", 0)
        ]
    );
    task.abort();
}

#[tokio::test]
async fn attachment_pull_rejects_malformed_chunks_before_any_checkpoint_or_apply() {
    let vault = tempdir().unwrap();
    let root = vault.path().canonicalize().unwrap();
    drop(setup(&root));
    let file = root.join("attachment.bin");
    let server = TestServer::default();
    let data = vec![0xA6; MAX_FILE];
    {
        let mut server = server.lock().unwrap();
        server.revisions.push((
            change("doc", "attachment.bin", 1, Kind::Put),
            STANDARD.encode(&data),
        ));
        server.bad_chunk = true;
    }
    let (origin, task) = serve(server.clone()).await;
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let request =
        |method, path| std::future::ready(Ok(client.request(method, format!("{origin}{path}"))));
    let error = replicate(&root, &binding(), request).await.unwrap_err();
    assert!(
        error.contains("Inconsistent attachment chunk headers"),
        "{error}"
    );
    assert!(!file.exists());
    assert_eq!(Replica::open(&root, &binding()).unwrap().state.cursor, 0);
    server.lock().unwrap().bad_chunk = false;
    assert_eq!(
        replicate(&root, &binding(), request).await.unwrap().cursor,
        1
    );
    assert_eq!(fs::read(&file).unwrap(), data);
    server.lock().unwrap().revisions[0].0.timestamp += 1;
    assert!(replicate(&root, &binding(), request)
        .await
        .unwrap_err()
        .contains("metadata did not match"));
    assert_eq!(fs::read(&file).unwrap(), data);
    task.abort();
}

#[tokio::test]
async fn interrupted_rename_recovers_at_its_original_boundary_without_a_remote_write() {
    let vault = tempdir().unwrap();
    let root = vault.path().canonicalize().unwrap();
    let (mut replica, next) = rename_fixture(&root);
    let original = replica.state.anchor.as_ref().unwrap().change.clone();
    replica.prepare_rename(next.clone(), 2, b"base").unwrap();
    assert!(replica
        .resume_rename(next.clone(), 2, || Err("simulated interruption".into()))
        .is_err());
    assert_eq!(replica.state.cursor, 1);
    assert!(!root.join("From/note.md").exists());
    assert_eq!(fs::read(root.join("To/note.md")).unwrap(), b"base");
    drop(replica);
    let server = TestServer::default();
    server.lock().unwrap().revisions.extend([
        (original, STANDARD.encode(b"base")),
        (next.change.clone(), STANDARD.encode(b"base")),
        (
            change("other", "extra.md", 3, Kind::Put),
            STANDARD.encode(b"next page"),
        ),
    ]);
    let (origin, task) = serve(server.clone()).await;
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let request =
        |method, path| std::future::ready(Ok(client.request(method, format!("{origin}{path}"))));
    let report = replicate(&root, &binding(), request).await.unwrap();
    assert_eq!(report.cursor, 2);
    assert!(report.more);
    let replica = Replica::open(&root, &binding()).unwrap();
    assert_eq!(replica.state.anchor, Some(next));
    assert!(replica.state.pending_rename.is_none());
    assert!(!root.join("extra.md").exists());
    assert_eq!(server.lock().unwrap().throughs, vec![Some(2)]);
    assert!(server.lock().unwrap().calls.is_empty());
    drop(replica);
    assert_eq!(
        replicate(&root, &binding(), request).await.unwrap().cursor,
        3
    );
    assert_eq!(fs::read(root.join("extra.md")).unwrap(), b"next page");
    task.abort();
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
