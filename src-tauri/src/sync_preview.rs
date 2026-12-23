//! Opt-in, localhost-only sync for disposable test vaults.
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{ErrorKind, Read},
    path::{Path, PathBuf},
    time::Duration,
};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use reqwest::{Client, Method, StatusCode};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::{Manager, WebviewWindow};
use walkdir::WalkDir;
use writeback_sync_core::{reconcile, validate_path, Exclusions, Outcome};

use crate::{main_window, workspace::write_bytes, Desktop, Result};

const LIMIT: usize = 256 * 1024;
const MAX_EVENTS: usize = 10_000;

#[derive(Clone, Debug, Deserialize, Serialize)]
struct Change {
    document_id: String,
    revision: i64,
    kind: String,
    path: Option<String>,
    #[serde(alias = "timestamp")]
    created_at: Option<i64>,
    source_revision: Option<i64>,
}

#[derive(Deserialize)]
struct Version {
    #[serde(flatten)]
    change: Change,
    content_base64: Option<String>,
}

#[derive(Deserialize)]
struct Page<T, C> {
    items: Vec<T>,
    next_after: C,
    has_more: bool,
}

#[derive(Default, Deserialize, Serialize)]
struct LocalState {
    enabled: bool,
    paused: bool,
    exclusions: String,
    bases: BTreeMap<String, Base>,
    #[serde(default)]
    conflicts: Vec<Change>,
    #[serde(default)]
    last_scan: Option<ScanStatus>,
}

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
struct ScanStatus {
    clean: bool,
    offline: bool,
    message: Option<String>,
}

#[derive(Deserialize, Serialize)]
struct Base {
    revision: i64,
    fingerprint: Option<String>,
}

#[derive(Serialize)]
struct Snapshot {
    available: bool,
    phase: &'static str,
    exclusions: Vec<String>,
    activity: Vec<Change>,
    deleted: Vec<Change>,
    checkpoints: Vec<Value>,
    usage: Option<Value>,
    message: Option<String>,
    has_more_activity: bool,
    has_more_deleted: bool,
}

impl Snapshot {
    fn new(state: &LocalState, phase: &'static str) -> Self {
        Self {
            available: true,
            phase,
            exclusions: state.exclusions.lines().map(str::to_owned).collect(),
            activity: state.conflicts.clone(),
            deleted: vec![],
            checkpoints: vec![],
            usage: None,
            message: None,
            has_more_activity: false,
            has_more_deleted: false,
        }
    }
}

pub(crate) struct SyncGate(tauri::async_runtime::Mutex<()>);

impl Default for SyncGate {
    fn default() -> Self {
        Self(tauri::async_runtime::Mutex::new(()))
    }
}

struct Remote(Client, String);

impl Remote {
    fn new() -> Result<Self> {
        let port = std::env::var("WRITEBACK_SYNC_PORT")
            .unwrap_or_else(|_| "3091".into())
            .parse::<u16>()
            .map_err(err)?;
        let client = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(3))
            .build()
            .map_err(err)?;
        Ok(Self(client, format!("http://127.0.0.1:{port}/v1")))
    }

    async fn request<T: DeserializeOwned>(
        &self,
        method: Method,
        route: &str,
        body: Option<Value>,
    ) -> Result<T> {
        let mut request = self.0.request(method, format!("{}{route}", self.1));
        if let Some(body) = body {
            request = request.json(&body);
        }
        let response = request
            .send()
            .await
            .map_err(|_| "Could not reach the local sync service.".to_string())?;
        match response.status() {
            StatusCode::CONFLICT => {
                return Err("The remote revision changed. Sync will retry.".into())
            }
            status if !status.is_success() => {
                return Err(format!("Sync service returned {status}."))
            }
            _ => {}
        }
        response
            .json()
            .await
            .map_err(|_| "Invalid response from the local sync service.".into())
    }

    async fn get<T: DeserializeOwned>(&self, route: &str) -> Result<T> {
        self.request(Method::GET, route, None).await
    }

    async fn feed(&self, route: &str) -> Result<Vec<Change>> {
        let mut after = 0;
        let mut result = Vec::new();
        loop {
            let page: Page<Change, i64> = self
                .get(&format!("{route}?after={after}&limit=100"))
                .await?;
            result.extend(page.items);
            if !page.has_more {
                return Ok(result);
            }
            if result.len() >= MAX_EVENTS || page.next_after <= after {
                return Err("Preview journal exceeds its supported size.".into());
            }
            after = page.next_after;
        }
    }

    async fn version(&self, path: &str, revision: i64) -> Result<Option<Vec<u8>>> {
        let id = document_id(path);
        let data: Version = self
            .get(&format!("/documents/{id}/revisions/{revision}"))
            .await?;
        if data.change.revision != revision
            || data.change.document_id != id
            || data.change.path.as_deref() != Some(path)
        {
            return Err("The service returned a revision for another path.".into());
        }
        let bytes = data
            .content_base64
            .map(|encoded| STANDARD.decode(encoded))
            .transpose()
            .map_err(err)?;
        if bytes.as_ref().is_some_and(|bytes| bytes.len() > LIMIT)
            || (data.change.kind == "delete") != bytes.is_none()
        {
            return Err("The service returned invalid file content.".into());
        }
        Ok(bytes)
    }

    async fn push(&self, path: &str, bytes: Option<&[u8]>, expected: Option<i64>) -> Result<i64> {
        let route = format!("/documents/{}", document_id(path));
        let change: Change = match bytes {
            Some(bytes) => self.request(Method::PUT, &route, Some(json!({"path":path,"content_base64":STANDARD.encode(bytes),"expected_head":expected}))).await?,
            None => self.request(Method::POST, &format!("{route}/delete"), Some(json!({"expected_head":expected}))).await?,
        };
        Ok(change.revision)
    }
}

fn err(error: impl std::fmt::Display) -> String {
    error.to_string()
}
fn fingerprint(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
fn document_id(path: &str) -> String {
    fingerprint(path.as_bytes())
}

fn preview_root(root: &Path) -> bool {
    let Some(sandbox) = std::env::var_os("WRITEBACK_SYNC_SANDBOX").map(PathBuf::from) else {
        return false;
    };
    root.parent() == Some(sandbox.as_path())
        && root.canonicalize().ok().as_deref() == Some(root)
        && fs::symlink_metadata(root.join(".writeback-sync-preview")).is_ok_and(|m| m.is_file())
}

fn local_path(root: &Path, path: &str, create_parents: bool) -> Result<PathBuf> {
    validate_path(path)?;
    if root.canonicalize().ok().as_deref() != Some(root) {
        return Err("The preview vault moved or is no longer available.".into());
    }
    let mut resolved = root.to_path_buf();
    let mut parts = path.split('/').peekable();
    while let Some(part) = parts.next() {
        if resolved.is_dir() {
            for entry in fs::read_dir(&resolved).map_err(err)? {
                let name = entry.map_err(err)?.file_name();
                // Catch the platform's normalization as well as common case collisions.
                if name != part && name.to_string_lossy().to_lowercase() == part.to_lowercase() {
                    return Err(format!("Name collision at {path}."));
                }
            }
        }
        resolved.push(part);
        match fs::symlink_metadata(&resolved) {
            Ok(m)
                if m.file_type().is_symlink()
                    || (parts.peek().is_some() && !m.is_dir())
                    || (parts.peek().is_none() && !m.is_file()) =>
            {
                return Err(format!("Skipped unsafe or obstructed path: {path}."))
            }
            Ok(_) => {}
            Err(e) if e.kind() == ErrorKind::NotFound => {
                if create_parents && parts.peek().is_some() {
                    fs::create_dir(&resolved).map_err(err)?;
                }
            }
            Err(e) => return Err(err(e)),
        }
    }
    // Reject even a path this filesystem can resolve if its exact spelling differs.
    if let Ok(actual) = resolved.canonicalize() {
        if !actual.starts_with(root)
            || actual
                .strip_prefix(root)
                .ok()
                .is_none_or(|relative| relative != Path::new(path))
        {
            return Err(format!("Path does not match the stored spelling: {path}."));
        }
    }
    Ok(resolved)
}

fn read_local(root: &Path, path: &str) -> Result<Option<Vec<u8>>> {
    let file = match fs::File::open(local_path(root, path, false)?) {
        Ok(file) => file,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(err(e)),
    };
    let mut bytes = Vec::new();
    file.take((LIMIT + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(err)?;
    if bytes.len() > LIMIT {
        return Err(format!(
            "Skipped {path}: preview files are limited to 256 KiB."
        ));
    }
    Ok(Some(bytes))
}

fn apply(root: &Path, path: &str, before: Option<&[u8]>, after: Option<&[u8]>) -> Result<()> {
    if before == after {
        return Ok(());
    }
    if read_local(root, path)?.as_deref() != before {
        return Err(format!("{path} changed locally; sync will retry."));
    }
    let file = local_path(root, path, after.is_some())?;
    match after {
        Some(bytes) => write_bytes(&file, bytes, before.is_some()),
        None => fs::remove_file(file).map_err(err),
    }
}

fn scan(root: &Path, excludes: &Exclusions) -> Result<BTreeSet<String>> {
    let entries = WalkDir::new(root)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| {
            e.depth() == 0
                || (!e.file_name().to_string_lossy().starts_with('.')
                    && e.path()
                        .strip_prefix(root)
                        .ok()
                        .and_then(relative_name)
                        .is_none_or(|p| !excludes.contains(&p)))
        });
    let mut paths = BTreeSet::new();
    for entry in entries {
        let entry = entry.map_err(err)?;
        if !entry.file_type().is_file() {
            continue;
        }
        let path = relative_name(entry.path().strip_prefix(root).map_err(err)?)
            .ok_or("Skipped a path that is not UTF-8.")?;
        validate_path(&path)?;
        paths.insert(path);
        if paths.len() > 2000 {
            return Err("Preview is limited to 2,000 files.".into());
        }
    }
    Ok(paths)
}

fn relative_name(path: &Path) -> Option<String> {
    Some(
        path.iter()
            .map(|p| p.to_str())
            .collect::<Option<Vec<_>>>()?
            .join("/"),
    )
}

fn save_state(file: &Path, state: &LocalState) -> Result<()> {
    fs::create_dir_all(file.parent().ok_or("Missing sync state directory.")?).map_err(err)?;
    write_bytes(
        file,
        &serde_json::to_vec(state).map_err(err)?,
        file.exists(),
    )
}

fn load_state(file: &Path) -> Result<LocalState> {
    match fs::read(file) {
        Ok(data) => serde_json::from_slice(&data).map_err(err),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(LocalState::default()),
        Err(e) => Err(err(e)),
    }
}

fn safe_path(change: &Change) -> Option<&str> {
    change
        .path
        .as_deref()
        .filter(|p| validate_path(p).is_ok() && document_id(p) == change.document_id)
}

fn protect_conflict(root: &Path, path: &str, bytes: &[u8]) -> Result<String> {
    let id = fingerprint(bytes);
    let path_id = document_id(path);
    let parent = path.rsplit_once('/').map_or("", |(p, _)| p);
    let extension = Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .filter(|e| e.len() <= 16)
        .unwrap_or("bin");
    let name = format!("Sync conflict {}-{}.{extension}", &path_id[..16], &id[..16]);
    let copy = if parent.is_empty() {
        name
    } else {
        format!("{parent}/{name}")
    };
    let existing = read_local(root, &copy)?;
    if let Some(existing) = existing {
        if existing != bytes {
            return Err(format!(
                "A different conflict copy already exists for {path}."
            ));
        }
    } else {
        apply(root, &copy, None, Some(bytes))?;
    }
    Ok(copy)
}

async fn synchronize(
    remote: &Remote,
    root: &Path,
    file: &Path,
    state: &mut LocalState,
    protected: &[String],
) -> Result<Option<String>> {
    let excludes = Exclusions::new(&state.exclusions)?;
    let mut paths = scan(root, &excludes)?;
    let mut heads = BTreeMap::new();
    for change in remote.feed("/changes").await? {
        let Some(path) = safe_path(&change) else {
            continue;
        };
        if !excludes.contains(path) {
            heads.insert(path.to_owned(), change);
        }
    }
    paths.extend(heads.keys().cloned());
    // Also examine prior paths when the current service has lost its journal.
    paths.extend(
        state
            .bases
            .keys()
            .filter(|path| !excludes.contains(path))
            .cloned(),
    );
    let mut names = BTreeMap::<String, &str>::new();
    for path in &paths {
        if let Some(previous) = names.insert(path.to_lowercase(), path) {
            return Err(format!("Names differ only by case: {previous} and {path}."));
        }
    }
    let mut issue = None;
    for path in paths {
        if protected.contains(&path) {
            issue.get_or_insert_with(|| "Waiting for open edits to save.".into());
            continue;
        }
        if let Err(error) = sync_path(remote, root, file, state, &path, heads.get(&path)).await {
            if error == "Could not reach the local sync service." {
                return Err(error);
            }
            issue.get_or_insert(error);
        }
    }
    Ok(issue)
}

async fn sync_path(
    remote: &Remote,
    root: &Path,
    file: &Path,
    state: &mut LocalState,
    path: &str,
    head: Option<&Change>,
) -> Result<()> {
    let local = read_local(root, path)?;
    let base_state = state.bases.get(path);
    let head_revision = head.map(|h| h.revision);
    if let Some(base) = base_state {
        if head_revision.is_none_or(|r| r < base.revision) {
            return Err(
                "The service journal changed. Use a fresh preview vault, not this replica.".into(),
            );
        }
        if head_revision == Some(base.revision)
            && base.fingerprint == local.as_deref().map(fingerprint)
        {
            return Ok(());
        }
    }
    let base = match base_state {
        Some(b) => {
            let content = remote.version(path, b.revision).await?;
            if content.as_deref().map(fingerprint) != b.fingerprint {
                return Err("The stored base revision differs from this service.".into());
            }
            content
        }
        None => None,
    };
    let incoming = match head_revision {
        Some(r) if base_state.is_some_and(|b| b.revision == r) => base.clone(),
        Some(r) => remote.version(path, r).await?,
        None => None,
    };
    let (b, l, r) = (base.as_deref(), local.as_deref(), incoming.as_deref());
    let markdown = Path::new(path)
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("md") || ext.eq_ignore_ascii_case("markdown"));
    let outcome = if !markdown && l != r && b != l && b != r {
        Outcome::Conflict {
            kind: writeback_sync_core::ConflictKind::Binary,
            local: l,
            remote: r,
        }
    } else {
        reconcile(b, l, r)
    };
    let mut event = None;
    let result = match outcome {
        Outcome::Present(ref bytes) => {
            if matches!(bytes, std::borrow::Cow::Owned(_)) {
                event = Some("merge");
            }
            Some(bytes.as_ref())
        }
        Outcome::Deleted => None,
        Outcome::Conflict { .. } => {
            if let Some(bytes) = l {
                protect_conflict(root, path, bytes)?;
            }
            event = Some("conflict");
            r
        }
    };
    if result.is_some_and(|bytes| bytes.len() > LIMIT) {
        return Err(format!("Merged file exceeds the preview limit: {path}."));
    }
    if read_local(root, path)?.as_deref() != l {
        return Err(format!("{path} changed locally; sync will retry."));
    }
    let revision = if result != r {
        Some(remote.push(path, result, head_revision).await?)
    } else {
        head_revision
    };
    apply(root, path, l, result)?;
    if let Some(revision) = revision {
        if let Some(kind) = event {
            state.conflicts.insert(
                0,
                Change {
                    document_id: document_id(path),
                    path: Some(path.into()),
                    revision,
                    kind: kind.into(),
                    created_at: Some(
                        std::time::SystemTime::now()
                            .duration_since(std::time::UNIX_EPOCH)
                            .unwrap_or_default()
                            .as_secs() as i64,
                    ),
                    source_revision: None,
                },
            );
            state.conflicts.truncate(100);
        }
        if result == r && l != r && event.is_none() && r.is_some() {
            if let Some(change) = head {
                let mut event = change.clone();
                event.kind = "download".into();
                state.conflicts.insert(0, event);
                state.conflicts.truncate(100);
            }
        }
        state.bases.insert(
            path.into(),
            Base {
                revision,
                fingerprint: result.map(fingerprint),
            },
        );
        save_state(file, state)?;
    }
    Ok(())
}

#[derive(Default)]
struct Request {
    action: String,
    value: Option<String>,
    document_id: Option<String>,
    revision: Option<i64>,
    expected_head: Option<i64>,
    protected_paths: Option<Vec<String>>,
}

fn document_token(id: &str) -> bool {
    id.len() == 64
        && id
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

async fn inspect(remote: &Remote, snapshot: &mut Snapshot) -> Result<()> {
    let feed = remote.feed("/changes").await?;
    snapshot.has_more_activity = feed.len() + snapshot.activity.len() > 200;
    snapshot.activity.extend(
        feed.into_iter()
            .rev()
            .take(200)
            .filter(|row| safe_path(row).is_some()),
    );
    snapshot
        .activity
        .sort_by_key(|row| std::cmp::Reverse(row.revision));
    snapshot.activity.truncate(200);
    let deleted: Page<Change, Option<String>> = remote.get("/deleted?limit=100").await?;
    snapshot.deleted = deleted
        .items
        .into_iter()
        .filter(|row| safe_path(row).is_some())
        .collect();
    snapshot
        .deleted
        .sort_by_key(|row| std::cmp::Reverse(row.revision));
    snapshot.has_more_deleted = deleted.has_more;
    let checkpoints: Page<Value, Option<String>> = remote.get("/checkpoints?limit=100").await?;
    snapshot.checkpoints = checkpoints.items;
    snapshot.usage = Some(remote.get("/usage").await?);
    Ok(())
}

async fn execute(root: &Path, file: &Path, req: Request) -> Result<Value> {
    let mut state = load_state(file)?;
    match req.action.as_str() {
        "enable" => {
            state.enabled = true;
            state.paused = false;
        }
        "disable" => {
            state.enabled = false;
        }
        "pause" if state.enabled => state.paused = true,
        "resume" if state.enabled => state.paused = false,
        "exclusions" => {
            let value = req.value.as_deref().unwrap_or_default();
            if value.len() > 16_384 {
                return Err("The exclusions list is too long.".into());
            }
            Exclusions::new(value)?;
            state.exclusions = value.into();
            state.last_scan = None;
        }
        "status" | "sync" | "history" | "checkpoint" | "restore" => (),
        _ => return Err("Unknown sync action.".into()),
    }
    if matches!(
        req.action.as_str(),
        "enable" | "disable" | "pause" | "resume" | "exclusions"
    ) {
        save_state(file, &state)?;
    }
    if !state.enabled {
        return serde_json::to_value(Snapshot::new(&state, "disabled")).map_err(err);
    }
    let remote = Remote::new()?;
    if req.action == "history" {
        let id = match (req.document_id, req.value) {
            (Some(id), _) if document_token(&id) => id,
            (None, Some(path)) => {
                validate_path(&path)?;
                document_id(&path)
            }
            _ => return Err("Choose a synced file to inspect.".into()),
        };
        return serde_json::to_value(remote.feed(&format!("/documents/{id}/revisions")).await?)
            .map_err(err);
    }
    if req.action == "restore" {
        let id = req
            .document_id
            .filter(|id| document_token(id))
            .ok_or("Missing document ID.")?;
        let expected = req
            .expected_head
            .filter(|r| *r > 0)
            .ok_or("Missing expected revision.")?;
        let revision = req
            .revision
            .filter(|r| *r > 0 && *r < expected)
            .ok_or("Missing restore revision.")?;
        let head: Version = remote.get(&format!("/documents/{id}")).await?;
        let path = safe_path(&head.change).ok_or("The service returned an unknown path.")?;
        if head.change.revision != expected || head.change.kind != "delete" {
            return Err("This file is no longer deleted at that revision.".into());
        }
        if Exclusions::new(&state.exclusions)?.contains(path) || read_local(root, path)?.is_some() {
            return Err(
                "Restore would affect an excluded path or collide with a local file.".into(),
            );
        }
        // Record the observed absence before restoring. In particular a
        // paused replica may still have the old, live revision as its base.
        if req
            .protected_paths
            .as_ref()
            .is_some_and(|paths| paths.iter().any(|entry| entry == path))
        {
            return Err("Save or close the open editor before restoring this file.".into());
        }
        state.bases.insert(
            path.to_owned(),
            Base {
                revision: expected,
                fingerprint: None,
            },
        );
        save_state(file, &state)?;
        let _: Change = remote
            .request(
                Method::POST,
                &format!("/documents/{id}/restore"),
                Some(json!({"expected_head": expected, "source_revision": revision})),
            )
            .await?;
    }
    let mut snapshot = Snapshot::new(&state, "attention");
    if state.paused {
        snapshot.phase = "paused";
    } else if let Some(scan) = &state.last_scan {
        snapshot.phase = if scan.offline {
            "offline"
        } else if scan.clean {
            "synced"
        } else {
            "attention"
        };
        snapshot.message = scan.message.clone();
    }
    if !state.paused
        && matches!(
            req.action.as_str(),
            "sync" | "enable" | "resume" | "exclusions" | "restore" | "checkpoint"
        )
    {
        let outcome = synchronize(
            &remote,
            root,
            file,
            &mut state,
            req.protected_paths.as_deref().unwrap_or_default(),
        )
        .await;
        snapshot = Snapshot::new(&state, "synced");
        match outcome {
            Ok(None) => (),
            Ok(Some(issue)) => {
                snapshot.phase = "attention";
                snapshot.message = Some(issue);
            }
            Err(error) => {
                snapshot.phase = if error == "Could not reach the local sync service." {
                    "offline"
                } else {
                    "attention"
                };
                snapshot.message = Some(error);
            }
        }
        let current = ScanStatus {
            clean: snapshot.phase == "synced",
            offline: snapshot.phase == "offline",
            message: snapshot.message.clone(),
        };
        if state.last_scan.as_ref() != Some(&current) {
            state.last_scan = Some(current);
            save_state(file, &state)?;
        }
    }
    if req.action == "checkpoint" {
        if snapshot.phase != "synced" {
            return Err("Resume and finish syncing before creating a checkpoint.".into());
        }
        let name = req.value.as_deref().unwrap_or_default();
        if name.is_empty()
            || name.len() > 128
            || !name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        {
            return Err(
                "Use a checkpoint name with letters, digits, hyphens or underscores.".into(),
            );
        }
        let _: Value = remote
            .request(Method::POST, "/checkpoints", Some(json!({"name":name})))
            .await?;
    }
    if snapshot.phase != "offline" {
        if let Err(error) = inspect(&remote, &mut snapshot).await {
            if !state.paused {
                snapshot.phase = "offline";
            }
            snapshot.message = Some(error);
        }
    }
    serde_json::to_value(snapshot).map_err(err)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn sync_control(
    window: WebviewWindow,
    action: String,
    root: String,
    value: Option<String>,
    document_id: Option<String>,
    revision: Option<i64>,
    expected_head: Option<i64>,
    protected_paths: Option<Vec<String>>,
) -> Result<Value> {
    main_window(&window)?;
    let root = PathBuf::from(root);
    if !preview_root(&root) {
        if action == "status" {
            let mut snapshot = Snapshot::new(&LocalState::default(), "disabled");
            snapshot.available = false;
            return serde_json::to_value(snapshot).map_err(err);
        }
        return Err("Sync preview is only available in a marked synthetic vault under WRITEBACK_SYNC_SANDBOX.".into());
    }
    let app = window.app_handle();
    let desktop = app.state::<Desktop>();
    let gate = app.state::<SyncGate>();
    let _job = gate.0.lock().await;
    if desktop.workspace.lock().map_err(err)?.folder() != Some(&root) {
        return Err("The active vault changed.".into());
    }
    let file = app
        .path()
        .app_local_data_dir()
        .map_err(err)?
        .join("sync-preview-v1")
        .join(format!("{}.json", document_id_for_root(&root)));
    let req = Request {
        action,
        value,
        document_id,
        revision,
        expected_head,
        protected_paths,
    };
    execute(&root, &file, req).await
}

fn document_id_for_root(root: &Path) -> String {
    fingerprint(root.as_os_str().as_encoded_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn run(
        root: &Path,
        state: &Path,
        remote: &Remote,
        protected: &[String],
    ) -> Option<String> {
        let mut local = load_state(state).unwrap();
        synchronize(remote, root, state, &mut local, protected)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn two_replicas_merge_preserve_conflicts_and_recover_deletions() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().canonicalize().unwrap();
        let a = dir.join("a");
        let b = dir.join("b");
        fs::create_dir_all(a.join("Private")).unwrap();
        fs::create_dir(&b).unwrap();
        let state_a = dir.join("a.json");
        let state_b = dir.join("b.json");
        for state in [&state_a, &state_b] {
            save_state(
                state,
                &LocalState {
                    enabled: true,
                    exclusions: "Private".into(),
                    ..Default::default()
                },
            )
            .unwrap();
        }
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = writeback_sync_server::open(dir.join("journal.sqlite3")).unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let remote = Remote(
            Client::builder()
                .no_proxy()
                .timeout(Duration::from_secs(3))
                .build()
                .unwrap(),
            format!("http://{addr}/v1"),
        );
        fs::write(a.join("Private/Secret.md"), "not uploaded").unwrap();
        fs::write(a.join("Note.md"), "one\n\ntwo\n\nthree\n").unwrap();
        assert_eq!(run(&a, &state_a, &remote, &[]).await, None);
        assert_eq!(run(&b, &state_b, &remote, &[]).await, None);
        assert!(!b.join("Private").exists());
        fs::write(a.join("Note.md"), "ONE\n\ntwo\n\nthree\n").unwrap();
        fs::write(b.join("Note.md"), "one\n\ntwo\n\nTHREE\n").unwrap();
        assert_eq!(run(&a, &state_a, &remote, &[]).await, None);
        assert!(run(&b, &state_b, &remote, &["Note.md".into()])
            .await
            .is_some());
        assert_eq!(
            fs::read_to_string(b.join("Note.md")).unwrap(),
            "one\n\ntwo\n\nTHREE\n"
        );
        assert_eq!(run(&b, &state_b, &remote, &[]).await, None);
        assert_eq!(run(&a, &state_a, &remote, &[]).await, None);
        assert_eq!(
            fs::read_to_string(a.join("Note.md")).unwrap(),
            "ONE\n\ntwo\n\nTHREE\n"
        );
        fs::write(a.join("Note.md"), "overlap A\n").unwrap();
        fs::write(b.join("Note.md"), "overlap B\n").unwrap();
        assert_eq!(run(&a, &state_a, &remote, &[]).await, None);
        assert_eq!(run(&b, &state_b, &remote, &[]).await, None);
        let copies: Vec<_> = fs::read_dir(&b)
            .unwrap()
            .filter_map(|e| {
                let e = e.unwrap();
                e.file_name()
                    .to_string_lossy()
                    .starts_with("Sync conflict ")
                    .then(|| fs::read_to_string(e.path()).unwrap())
            })
            .collect();
        assert_eq!(copies, ["overlap B\n"]);
        fs::remove_file(a.join("Note.md")).unwrap();
        assert_eq!(run(&a, &state_a, &remote, &[]).await, None);
        assert_eq!(run(&b, &state_b, &remote, &[]).await, None);
        assert!(!b.join("Note.md").exists());
        let deleted: Page<Change, Option<String>> = remote.get("/deleted").await.unwrap();
        let head = deleted
            .items
            .iter()
            .find(|c| c.path.as_deref() == Some("Note.md"))
            .unwrap();
        let route = format!("/documents/{}/revisions", head.document_id);
        let history = remote.feed(&route).await.unwrap();
        let source = history.iter().rev().find(|c| c.kind == "put").unwrap();
        let _: Change = remote
            .request(
                Method::POST,
                &format!("/documents/{}/restore", head.document_id),
                Some(json!({"expected_head":head.revision,"source_revision":source.revision})),
            )
            .await
            .unwrap();
        assert_eq!(run(&b, &state_b, &remote, &[]).await, None);
        assert_eq!(
            fs::read_to_string(b.join("Note.md")).unwrap(),
            "overlap A\n"
        );
        let usage: Value = remote.get("/usage").await.unwrap();
        assert!(usage["live_bytes"].as_i64().unwrap() > 0);
        assert!(usage["history_bytes"].as_i64().unwrap() > 0);
        server.abort();
    }

    #[test]
    fn replacement_checks_revision_and_never_treats_an_obstruction_as_a_delete() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        fs::write(root.join("Note.md"), "new").unwrap();
        assert!(apply(&root, "Note.md", Some(b"old"), None).is_err());
        assert!(apply(&root, "Note.md", None, Some(b"never")).is_err());
        assert!(read_local(&root, "Note.md/nested.md").is_err());
        assert_eq!(fs::read(root.join("Note.md")).unwrap(), b"new");
    }
}
