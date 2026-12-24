//! Account recovery reads remote history and appends a restore to the remote journal.
//! It does not apply the journal or write files, replica state, or cursors locally.
#![cfg_attr(not(any(target_os = "macos", target_os = "linux")), allow(dead_code))]

use std::{path::PathBuf, sync::Mutex};

use serde::{Deserialize, Serialize};
use tauri::{State, WebviewWindow};

use crate::{main_window, sync_account::SyncAccount, sync_desktop::pilot_enabled, Desktop};

#[derive(Default)]
pub(crate) struct RecoveryGate {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    pending: Mutex<Option<platform::PendingRestore>>,
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    _unused: Mutex<()>,
}

type Result<T> = std::result::Result<T, RecoveryError>;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RecoveryError {
    kind: &'static str,
    message: String,
}

impl From<String> for RecoveryError {
    fn from(message: String) -> Self {
        Self {
            kind: "error",
            message,
        }
    }
}

impl From<&str> for RecoveryError {
    fn from(message: &str) -> Self {
        message.to_owned().into()
    }
}

fn check_window(window: &WebviewWindow) -> Result<()> {
    main_window(window)?;
    if !pilot_enabled() {
        return Err("Account recovery is not available in this build.".into());
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RecoveryItem {
    document_id: String,
    // Encode revisions as decimal strings; the server's i64 is wider than JS's safe integers.
    revision: String,
    kind: &'static str,
    path: Option<String>,
    timestamp: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RecoveryPage {
    items: Vec<RecoveryItem>,
    next_after: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DeletedItem {
    document_id: String,
    expected_head: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RecoveryPreview {
    source: RecoveryItem,
    tombstone: RecoveryItem,
    byte_length: usize,
    text: Option<String>,
    restore_token: String,
}

#[tauri::command]
pub(crate) async fn account_sync_recovery_deleted(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
    account: State<'_, SyncAccount>,
    root: PathBuf,
    after: Option<String>,
) -> Result<RecoveryPage> {
    check_window(&window)?;
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    return platform::deleted(&desktop, &account, &root, after).await;
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = (desktop, account, root, after);
        Err("Account recovery is not available on this platform.".into())
    }
}

#[tauri::command]
pub(crate) async fn account_sync_recovery_history(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
    account: State<'_, SyncAccount>,
    root: PathBuf,
    item: DeletedItem,
    after: Option<String>,
) -> Result<RecoveryPage> {
    check_window(&window)?;
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    return platform::history(&desktop, &account, &root, item, after).await;
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = (desktop, account, root, item, after);
        Err("Account recovery is not available on this platform.".into())
    }
}

#[tauri::command]
pub(crate) async fn account_sync_recovery_preview(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
    account: State<'_, SyncAccount>,
    gate: State<'_, RecoveryGate>,
    root: PathBuf,
    item: DeletedItem,
    source_revision: String,
) -> Result<RecoveryPreview> {
    check_window(&window)?;
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    return platform::preview(&desktop, &account, &gate, root, item, source_revision).await;
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = (desktop, account, gate, root, item, source_revision);
        Err("Account recovery is not available on this platform.".into())
    }
}

#[tauri::command]
pub(crate) async fn account_sync_recovery_restore(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
    account: State<'_, SyncAccount>,
    gate: State<'_, RecoveryGate>,
    root: PathBuf,
    restore_token: String,
) -> Result<RecoveryItem> {
    check_window(&window)?;
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    return platform::restore(&desktop, &account, &gate, &root, &restore_token).await;
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = (desktop, account, gate, root, restore_token);
        Err("Account recovery is not available on this platform.".into())
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
mod platform {
    use std::{
        path::Path,
        time::{Duration, Instant},
    };

    use base64::{engine::general_purpose::STANDARD, Engine as _};
    use reqwest::{Method, StatusCode};
    use serde::de::DeserializeOwned;
    use sha2::{Digest, Sha256};
    use uuid::Uuid;
    use writeback_sync_core::validate_path;

    use super::*;
    use crate::{
        sync_account::AuthenticatedRun,
        sync_remote::{read_json, verified_binding},
        sync_replica::{existing_binding, Change, Kind, ReplicaBinding},
        sync_snapshot::valid_id,
        with_workspace,
    };

    const LIMIT: usize = 25;
    const MAX_PAGE: usize = 1024 * 1024;
    const MAX_FILE: usize = 256 * 1024;
    const MAX_VERSION: usize = 512 * 1024;
    const MAX_RECEIPT: usize = 32 * 1024;
    const INVALID: &str = "Writeback Sync returned an inconsistent recovery response.";

    #[derive(Deserialize)]
    struct Page<C> {
        items: Vec<Change>,
        next_after: C,
        has_more: bool,
    }

    #[derive(Deserialize)]
    struct Version {
        #[serde(flatten)]
        change: Change,
        content_base64: Option<String>,
    }

    #[derive(Clone)]
    pub(super) struct PendingRestore {
        token: String,
        root: PathBuf,
        binding: ReplicaBinding,
        tombstone: Change,
        source_revision: u64,
        created: Instant,
    }

    fn stale() -> RecoveryError {
        RecoveryError {
            kind: "stale",
            message: "The remote item changed. Reload Deleted items and preview a revision again."
                .into(),
        }
    }

    fn ambiguous() -> RecoveryError {
        RecoveryError {
            kind: "retry",
            message: "Writeback could not confirm the remote restore. Retry the same restore to check its result without adding a duplicate revision.".into(),
        }
    }

    fn active(desktop: &Desktop, root: &Path) -> Result<()> {
        with_workspace(desktop, |workspace| {
            if workspace.folder() != Some(root) {
                return Err("The active vault changed.".into());
            }
            Ok(())
        })?;
        Ok(())
    }

    async fn start(
        desktop: &Desktop,
        account: &SyncAccount,
        root: &Path,
    ) -> Result<(AuthenticatedRun, ReplicaBinding)> {
        active(desktop, root)?;
        let folder = root.to_owned();
        let expected = tauri::async_runtime::spawn_blocking(move || existing_binding(&folder))
            .await
            .map_err(|_| "Could not inspect local sync state.")??
            .ok_or("This folder is not enrolled in Writeback Sync.")?;
        if !valid_id(&expected.vault_id) {
            return Err("The vault has an invalid sync enrollment.".into());
        }
        let run = account.authenticated_run().await?;
        if verified_binding(&run, &expected.vault_id).await? != expected {
            return Err("Sign in with the account that enrolled this vault.".into());
        }
        active(desktop, root)?;
        Ok((run, expected))
    }

    async fn get<T: DeserializeOwned>(run: &AuthenticatedRun, path: &str, cap: usize) -> Result<T> {
        Ok(read_json(run.request(Method::GET, path)?, cap).await?)
    }

    fn revision(value: &str) -> Result<u64> {
        if value.len() > 19 || !value.bytes().all(|b| b.is_ascii_digit()) {
            return Err("Choose a valid remote revision.".into());
        }
        value
            .parse::<i64>()
            .ok()
            .filter(|n| *n > 0)
            .map(|n| n as u64)
            .ok_or_else(|| "Choose a valid remote revision.".into())
    }

    fn document(vault: &str, item: DeletedItem) -> Result<(String, String, u64)> {
        if !valid_id(&item.document_id) {
            return Err("Choose a valid remote item.".into());
        }
        Ok((
            format!("/v2/vaults/{vault}/documents/{}", item.document_id),
            item.document_id,
            revision(&item.expected_head)?,
        ))
    }

    fn valid_change(change: &Change) -> bool {
        valid_id(&change.document_id)
            && (1..=i64::MAX as u64).contains(&change.revision)
            && match change.kind {
                Kind::Put | Kind::Delete => change.source_revision.is_none(),
                Kind::Restore => change
                    .source_revision
                    .is_some_and(|source| (1..change.revision).contains(&source)),
            }
            && change.path.as_ref().is_none_or(|path| {
                path.len() <= 4096
                    && validate_path(path).is_ok()
                    && !path.chars().any(|c| {
                        c.is_control()
                            || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
                    })
            })
    }

    impl From<Change> for RecoveryItem {
        fn from(change: Change) -> Self {
            Self {
                document_id: change.document_id,
                revision: change.revision.to_string(),
                kind: match change.kind {
                    Kind::Put => "put",
                    Kind::Delete => "delete",
                    Kind::Restore => "restore",
                },
                path: change.path,
                timestamp: change.timestamp,
            }
        }
    }

    fn deleted_page(page: Page<Option<String>>, after: Option<String>) -> Result<RecoveryPage> {
        let mut last = after.as_deref();
        if page.items.len() > LIMIT {
            return Err(INVALID.into());
        }
        for item in &page.items {
            if !valid_change(item)
                || item.kind != Kind::Delete
                || last.is_some_and(|last| item.document_id.as_str() <= last)
            {
                return Err(INVALID.into());
            }
            last = Some(&item.document_id);
        }
        if last != page.next_after.as_deref() || (page.has_more && page.items.len() != LIMIT) {
            return Err(INVALID.into());
        }
        Ok(RecoveryPage {
            items: page.items.into_iter().map(Into::into).collect(),
            next_after: page.next_after.filter(|_| page.has_more),
        })
    }

    pub(super) async fn deleted(
        desktop: &Desktop,
        account: &SyncAccount,
        root: &Path,
        after: Option<String>,
    ) -> Result<RecoveryPage> {
        if after.as_deref().is_some_and(|id| !valid_id(id)) {
            return Err("Invalid deleted-items page cursor.".into());
        }
        let (run, binding) = start(desktop, account, root).await?;
        let mut path = format!("/v2/vaults/{}/deleted?limit={LIMIT}", binding.vault_id);
        if let Some(after) = &after {
            path.push_str("&after=");
            path.push_str(after);
        }
        let page = get(&run, &path, MAX_PAGE).await?;
        active(desktop, root)?;
        deleted_page(page, after)
    }

    async fn tombstone(
        run: &AuthenticatedRun,
        path: &str,
        document_id: &str,
        expected_head: u64,
    ) -> Result<Change> {
        let head: Version = get(run, path, MAX_VERSION).await?;
        if head.change.document_id != document_id || !valid_change(&head.change) {
            return Err(INVALID.into());
        }
        if head.change.revision != expected_head || head.change.kind != Kind::Delete {
            return Err(stale());
        }
        if head.content_base64.is_some() {
            return Err(INVALID.into());
        }
        Ok(head.change)
    }

    fn history_page(page: Page<u64>, after: u64, head: &Change) -> Result<RecoveryPage> {
        if page.items.len() > LIMIT || after >= head.revision {
            return Err(INVALID.into());
        }
        let mut last = after;
        let mut items = Vec::new();
        for item in page.items {
            if !valid_change(&item) || item.document_id != head.document_id || item.revision <= last
            {
                return Err(INVALID.into());
            }
            last = item.revision;
            if last <= head.revision {
                if last == head.revision && &item != head {
                    return Err(INVALID.into());
                }
                items.push(item.into());
            }
        }
        if last != page.next_after
            || (!page.has_more && last < head.revision)
            || (page.has_more && last == after)
        {
            return Err(INVALID.into());
        }
        Ok(RecoveryPage {
            items,
            next_after: (page.has_more && last < head.revision).then(|| last.to_string()),
        })
    }

    pub(super) async fn history(
        desktop: &Desktop,
        account: &SyncAccount,
        root: &Path,
        item: DeletedItem,
        after: Option<String>,
    ) -> Result<RecoveryPage> {
        let after = after.as_deref().map(revision).transpose()?.unwrap_or(0);
        let (run, binding) = start(desktop, account, root).await?;
        let (path, id, expected_head) = document(&binding.vault_id, item)?;
        let head = tombstone(&run, &path, &id, expected_head).await?;
        let page = get(
            &run,
            &format!("{path}/revisions?after={after}&limit={LIMIT}"),
            MAX_PAGE,
        )
        .await?;
        active(desktop, root)?;
        history_page(page, after, &head)
    }

    fn preview_contents(content: &str) -> Result<(usize, Option<String>)> {
        let bytes = STANDARD.decode(content).map_err(|_| INVALID)?;
        let len = bytes.len();
        if len > MAX_FILE {
            return Err(INVALID.into());
        }
        let text = String::from_utf8(bytes).ok().filter(|text| {
            !text
                .chars()
                .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
        });
        Ok((len, text))
    }

    pub(super) async fn preview(
        desktop: &Desktop,
        account: &SyncAccount,
        gate: &RecoveryGate,
        root: PathBuf,
        item: DeletedItem,
        source_revision: String,
    ) -> Result<RecoveryPreview> {
        let source_revision = revision(&source_revision)?;
        let (run, binding) = start(desktop, account, &root).await?;
        let (path, id, expected_head) = document(&binding.vault_id, item)?;
        if source_revision >= expected_head {
            return Err("Choose a version from before the item was deleted.".into());
        }
        let head = tombstone(&run, &path, &id, expected_head).await?;
        let (change, byte_length, text) = preview_revision(&path, &id, source_revision, |path| {
            run.request(Method::GET, path).map_err(str::to_owned)
        })
        .await?;
        active(desktop, &root)?;
        let token = Uuid::new_v4().to_string();
        let pending = PendingRestore {
            token: token.clone(),
            root,
            binding,
            tombstone: head.clone(),
            source_revision,
            created: Instant::now(),
        };
        *gate
            .pending
            .lock()
            .map_err(|_| "Account recovery is busy.")? = Some(pending);
        Ok(RecoveryPreview {
            source: change.into(),
            tombstone: head.into(),
            byte_length,
            text,
            restore_token: token,
        })
    }

    async fn preview_revision(
        path: &str,
        id: &str,
        source_revision: u64,
        request: impl Fn(&str) -> std::result::Result<reqwest::RequestBuilder, String>,
    ) -> Result<(Change, usize, Option<String>)> {
        let revision_path = format!("{path}/revisions/{source_revision}");
        let response = request(&revision_path)?
            .send()
            .await
            .map_err(|_| "Could not reach the Writeback Sync service.")?;
        let (change, inline) = if response.status() == StatusCode::PAYLOAD_TOO_LARGE {
            drop(response);
            let page: Page<u64> = read_json(
                request(&format!(
                    "{path}/revisions?after={}&limit=1",
                    source_revision - 1
                ))?,
                MAX_PAGE,
            )
            .await?;
            if page.next_after != source_revision || page.items.len() != 1 {
                return Err(INVALID.into());
            }
            (page.items.into_iter().next().ok_or(INVALID)?, None)
        } else {
            let version: Version =
                crate::sync_remote::read_json_response(response, MAX_VERSION).await?;
            (version.change, Some(version.content_base64.ok_or(INVALID)?))
        };
        if !valid_change(&change)
            || change.document_id != id
            || change.revision != source_revision
            || change.kind == Kind::Delete
        {
            return Err(INVALID.into());
        }
        let (byte_length, text) = if let Some(inline) = inline {
            preview_contents(&inline)?
        } else {
            let body = crate::sync_transfer::download(&revision_path, &mut |_, path| {
                std::future::ready(request(&path))
            })
            .await?;
            (body.len(), None)
        };
        Ok((change, byte_length, text))
    }

    fn restore_key(pending: &PendingRestore) -> Result<String> {
        // Reconstruct the same key for the same intent even after a new preview
        // or process restart, without writing a pending file into the vault.
        let identity = serde_json::to_vec(&(
            "writeback-recovery-restore-v1",
            &pending.binding,
            &pending.tombstone.document_id,
            pending.tombstone.revision,
            pending.source_revision,
        ))
        .map_err(|_| "Could not identify the restore request.")?;
        Ok(format!("{:x}", Sha256::digest(identity)))
    }

    async fn send_restore(run: &AuthenticatedRun, pending: &PendingRestore) -> Result<Change> {
        let head = &pending.tombstone;
        // CAS uses the tombstone the user previewed; do not GET a fresh head or
        // replace it on retry. The exact same key/body also replays a lost receipt
        // after another device has advanced the head again.
        let path = format!(
            "/v2/vaults/{}/documents/{}/restore",
            pending.binding.vault_id, head.document_id
        );
        post_restore(run.request(Method::POST, &path)?, pending).await
    }

    async fn post_restore(
        request: reqwest::RequestBuilder,
        pending: &PendingRestore,
    ) -> Result<Change> {
        let head = &pending.tombstone;
        let mut response = request
            .header("Idempotency-Key", restore_key(pending)?)
            .json(&serde_json::json!({
                "expected_head": head.revision,
                "source_revision": pending.source_revision,
            }))
            .send()
            .await
            .map_err(|_| ambiguous())?;
        match response.status() {
            StatusCode::CREATED => {}
            StatusCode::CONFLICT => return Err(stale()),
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
                return Err(
                    "This account or session does not have access to restore this item.".into(),
                )
            }
            StatusCode::NOT_FOUND => {
                return Err("The remote vault or file is no longer available.".into())
            }
            status if status.is_server_error() || status == StatusCode::TOO_MANY_REQUESTS => {
                return Err(ambiguous())
            }
            _ => return Err(
                "Writeback Sync rejected the restore. Reload Deleted items before trying again."
                    .into(),
            ),
        }
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| ambiguous())? {
            if chunk.len() > MAX_RECEIPT.saturating_sub(body.len()) {
                return Err(ambiguous());
            }
            body.extend_from_slice(&chunk);
        }
        let change: Change = serde_json::from_slice(&body).map_err(|_| ambiguous())?;
        if !valid_change(&change)
            || change.document_id != head.document_id
            || change.revision <= head.revision
            || change.kind != Kind::Restore
            || change.source_revision != Some(pending.source_revision)
            || change.path != head.path
        {
            return Err(ambiguous());
        }
        Ok(change)
    }

    pub(super) async fn restore(
        desktop: &Desktop,
        account: &SyncAccount,
        gate: &RecoveryGate,
        root: &Path,
        token: &str,
    ) -> Result<RecoveryItem> {
        if !valid_id(token) {
            return Err("Preview the remote revision before restoring it.".into());
        }
        // Prevent workspace switches/enrollment/replication in this process
        // until the in-flight write to the service is resolved.
        let _writer = desktop
            .vault_writes
            .try_write()
            .map_err(|_| RecoveryError {
                kind: "retry",
                message: "The vault is busy. Try the same restore again shortly.".into(),
            })?;
        let pending = gate
            .pending
            .lock()
            .map_err(|_| "Account recovery is busy.")?
            .as_ref()
            .filter(|pending| {
                pending.root == root
                    && pending.token == token
                    && pending.created.elapsed() < Duration::from_secs(15 * 60)
            })
            .cloned()
            .ok_or("This recovery preview is no longer available. Preview the revision again.")?;
        let (run, binding) = start(desktop, account, root).await?;
        if pending.binding != binding {
            return Err("The vault's account sync enrollment changed. Open recovery again.".into());
        }
        let result = send_restore(&run, &pending).await;
        if !matches!(&result, Err(error) if error.kind == "retry") {
            if let Ok(mut entry) = gate.pending.lock() {
                if entry.as_ref().is_some_and(|pending| pending.token == token) {
                    *entry = None;
                }
            }
        }
        result.map(Into::into)
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        fn change(id: &str, rev: u64, kind: Kind) -> Change {
            Change {
                document_id: id.into(),
                revision: rev,
                kind,
                source_revision: None,
                path: Some("Notes/readme.md".into()),
                timestamp: 0,
            }
        }

        #[test]
        fn recovery_requires_monotonic_pagination_and_tombstones() {
            let good = change("item_2", 4, Kind::Delete);
            let page = |item: Change, has_more| Page {
                items: vec![item],
                next_after: Some("item_2".into()),
                has_more,
            };
            assert!(deleted_page(page(good.clone(), false), Some("item_1".into())).is_ok());
            assert!(deleted_page(page(good.clone(), false), Some("item_2".into())).is_err());
            assert!(deleted_page(page(good, true), None).is_err());
            assert!(deleted_page(page(change("item_2", 4, Kind::Put), false), None).is_err());
        }

        #[test]
        fn recovery_history_stops_at_the_verified_tombstone() {
            let head = change("note", 8, Kind::Delete);
            let good = Page {
                items: vec![
                    change("note", 1, Kind::Put),
                    head.clone(),
                    change("note", 9, Kind::Put),
                ],
                next_after: 9,
                has_more: false,
            };
            let shown = history_page(good, 0, &head).unwrap();
            assert_eq!(shown.items.len(), 2);
            assert_eq!(shown.items[1].revision, "8");
            assert_eq!(shown.next_after, None);
            let wrong = Page {
                items: vec![change("elsewhere", 8, Kind::Delete)],
                next_after: 8,
                has_more: false,
            };
            assert!(history_page(wrong, 0, &head).is_err());
        }

        #[test]
        fn recovery_preview_never_passes_binary_as_text() {
            assert_eq!(preview_contents("IA==").unwrap(), (1, Some(" ".into())));
            assert_eq!(preview_contents("").unwrap(), (0, Some(String::new())));
            assert_eq!(preview_contents("/w==").unwrap(), (1, None));
            assert_eq!(preview_contents("AA==").unwrap(), (1, None));
            assert!(preview_contents("not base64!").is_err());
            assert!(preview_contents(&STANDARD.encode(vec![0; MAX_FILE + 1])).is_err());
            assert_eq!(revision("9223372036854775807").unwrap(), i64::MAX as u64);
            assert!(revision("9223372036854775808").is_err());
        }

        #[tokio::test]
        async fn large_recovery_preview_validates_revision_and_complete_chunks() {
            use std::sync::atomic::{AtomicUsize, Ordering};
            use std::sync::Arc;

            use axum::{extract::Path, routing::get, Json, Router};
            use serde_json::json;

            let calls = Arc::new(AtomicUsize::new(0));
            let seen = calls.clone();
            let app = Router::new()
                .route(
                    "/{doc}/revisions/3",
                    get(|| async { StatusCode::PAYLOAD_TOO_LARGE }),
                )
                .route(
                    "/{doc}/revisions",
                    get(|Path(doc): Path<String>| async move {
                        Json(json!({"next_after": 3, "has_more": true, "items": [{
                            "document_id": if doc == "wrong" { "other" } else { doc.as_str() },
                            "revision": 3, "kind": "put", "path": "Notes/large.txt", "timestamp": 0,
                        }]}))
                    }),
                )
                .route(
                    "/{doc}/revisions/3/chunks/{offset}",
                    get(move |Path((doc, offset)): Path<(String, usize)>| {
                        let seen = seen.clone();
                        async move {
                            seen.fetch_add(1, Ordering::SeqCst);
                            let len = match offset {
                                0 => MAX_FILE,
                                MAX_FILE if doc == "truncated" => 0,
                                MAX_FILE => 1,
                                _ => panic!("unexpected chunk offset"),
                            };
                            (
                                [
                                    ("content-type", "application/octet-stream".to_owned()),
                                    ("writeback-content-length", (MAX_FILE + 1).to_string()),
                                ],
                                vec![b'x'; len],
                            )
                        }
                    }),
                );
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let origin = format!("http://{}", listener.local_addr().unwrap());
            let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
            let client = reqwest::Client::builder()
                .no_proxy()
                .timeout(Duration::from_secs(3))
                .build()
                .unwrap();
            let request = |path: &str| Ok(client.get(format!("{origin}{path}")));
            let (change, bytes, text) =
                preview_revision("/note", "note", 3, request).await.unwrap();
            assert_eq!(change.revision, 3);
            assert_eq!(bytes, MAX_FILE + 1);
            assert_eq!(text, None);
            assert_eq!(calls.load(Ordering::SeqCst), 2);
            assert!(preview_revision("/wrong", "wrong", 3, request)
                .await
                .is_err());
            assert_eq!(calls.load(Ordering::SeqCst), 2);
            assert!(preview_revision("/truncated", "truncated", 3, request)
                .await
                .is_err());
            assert_eq!(calls.load(Ordering::SeqCst), 4);
            server.abort();
        }

        fn pending() -> PendingRestore {
            PendingRestore {
                token: "preview-1".into(),
                root: PathBuf::from("vault"),
                binding: ReplicaBinding {
                    service: "https://sync.example".into(),
                    issuer: "https://identity.example".into(),
                    subject: "user_example".into(),
                    vault_id: "remote".into(),
                },
                tombstone: change("note", 9, Kind::Delete),
                source_revision: 3,
                created: Instant::now(),
            }
        }

        #[test]
        fn recovery_retry_key_is_stable_and_bound_to_the_exact_intent() {
            let pending = pending();
            let key = restore_key(&pending).unwrap();
            assert!(valid_id(&key));
            let mut other = pending.clone();
            other.token = "preview-2".into();
            assert_eq!(restore_key(&other).unwrap(), key);
            other.source_revision += 1;
            assert_ne!(restore_key(&other).unwrap(), key);
            other = pending.clone();
            other.tombstone.revision += 1;
            assert_ne!(restore_key(&other).unwrap(), key);
            other = pending;
            other.binding.vault_id = "other".into();
            assert_ne!(restore_key(&other).unwrap(), key);
        }

        #[tokio::test]
        async fn recovery_replays_the_same_cas_after_an_ambiguous_receipt() {
            use std::sync::Arc;

            use axum::{http::HeaderMap, routing::post, Json, Router};
            use serde_json::{json, Value};

            let observed = Arc::new(Mutex::new(Vec::new()));
            let seen = observed.clone();
            let app = Router::new().route(
                "/restore",
                post(
                    move |headers: HeaderMap, Json(body): Json<Value>| async move {
                        let mut seen = seen.lock().unwrap();
                        seen.push((
                            headers["idempotency-key"].to_str().unwrap().to_owned(),
                            body,
                        ));
                        match seen.len() {
                            1 => (StatusCode::SERVICE_UNAVAILABLE, Json(Value::Null)),
                            2 => (
                                StatusCode::CREATED,
                                Json(json!({
                                    "document_id": "note", "revision": 10, "kind": "restore",
                                    "source_revision": 3, "path": "Notes/readme.md", "timestamp": 0,
                                })),
                            ),
                            _ => (StatusCode::CONFLICT, Json(json!({"error": "stale_head"}))),
                        }
                    },
                ),
            );
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let endpoint = format!("http://{}/restore", listener.local_addr().unwrap());
            let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
            let client = reqwest::Client::builder()
                .no_proxy()
                .timeout(Duration::from_secs(3))
                .build()
                .unwrap();
            let pending = pending();
            let result = post_restore(client.post(&endpoint), &pending).await;
            assert_eq!(result.unwrap_err().kind, "retry");
            let receipt = post_restore(client.post(&endpoint), &pending)
                .await
                .unwrap();
            assert_eq!(receipt.revision, 10);
            let stale = post_restore(client.post(&endpoint), &pending).await;
            assert_eq!(stale.unwrap_err().kind, "stale");
            let seen = observed.lock().unwrap();
            assert_eq!(seen[0], seen[1]);
            assert_eq!(seen[0].1, json!({"expected_head": 9, "source_revision": 3}));
            server.abort();
        }
    }
}
