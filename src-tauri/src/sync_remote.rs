use std::{path::Path, sync::Mutex};
use tokio::sync::oneshot;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use reqwest::{Method, StatusCode};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use tauri::{State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

use crate::{
    main_window,
    sync_account::{AuthenticatedRun, SyncAccount},
    sync_download::StagedVault,
    sync_snapshot::{valid_id, Page, Snapshot},
};

const MAX_CATALOG: usize = 1024 * 1024;
const MAX_PAGE: usize = 5 * 1024 * 1024;
const MAX_VERSION: usize = 512 * 1024;
const MAX_FILE: usize = 256 * 1024;
const MAX_DOWNLOAD: u64 = 10 * 1024 * 1024 * 1024;
const CANCELLED: &str = "Vault download cancelled.";

#[derive(Default)]
pub(crate) struct DownloadGate(Mutex<Option<(String, Option<oneshot::Sender<()>>)>>);

struct DownloadPermit<'a>(&'a DownloadGate);
impl Drop for DownloadPermit<'_> {
    fn drop(&mut self) {
        if let Ok(mut active) = (self.0).0.lock() {
            active.take();
        }
    }
}

#[tauri::command]
pub(crate) fn sync_cancel_download(
    window: WebviewWindow,
    gate: State<'_, DownloadGate>,
    operation_id: String,
) -> Result<(), String> {
    main_window(&window)?;
    let mut active = gate
        .0
        .lock()
        .map_err(|_| "Download control is unavailable.")?;
    if let Some((id, sender)) = active.as_mut() {
        if *id == operation_id {
            if let Some(sender) = sender.take() {
                let _ = sender.send(());
            }
        }
    }
    Ok(())
}

#[derive(Deserialize, Serialize)]
pub(crate) struct VaultItem {
    pub(crate) id: String,
    name: String,
}

#[derive(Deserialize, PartialEq, Eq)]
pub(crate) struct Principal {
    pub(crate) issuer: String,
    pub(crate) subject: String,
    session_id: String,
}

pub(crate) async fn principal(run: &AuthenticatedRun) -> Result<Principal, String> {
    read_json(run.request(Method::GET, "/v2/me")?, 8 * 1024).await
}

#[derive(Deserialize)]
struct Catalog {
    items: Vec<VaultItem>,
}

#[derive(Deserialize)]
struct Version {
    document_id: String,
    revision: i64,
    path: Option<String>,
    content_base64: Option<String>,
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(crate) async fn verified_binding(
    run: &AuthenticatedRun,
    vault_id: &str,
) -> Result<crate::sync_replica::ReplicaBinding, String> {
    let principal = principal(run).await?;
    Ok(crate::sync_replica::ReplicaBinding {
        service: run.api_origin().into(),
        issuer: principal.issuer,
        subject: principal.subject,
        vault_id: vault_id.into(),
    })
}

pub(crate) async fn read_json<T: DeserializeOwned>(
    request: reqwest::RequestBuilder,
    limit: usize,
) -> Result<T, String> {
    let response = request
        .send()
        .await
        .map_err(|_| "Could not reach the Writeback Sync service.")?;
    read_json_response(response, limit).await
}

pub(crate) async fn read_json_response<T: DeserializeOwned>(
    mut response: reqwest::Response,
    limit: usize,
) -> Result<T, String> {
    if !response.status().is_success() {
        return Err(match response.status() {
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => "This account or session does not have access to Writeback Sync. Sign out and check the account before trying again.",
            StatusCode::NOT_FOUND => "The remote vault or file is no longer available.",
            _ => "The Writeback Sync service could not complete this request.",
        }.into());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "The sync response was interrupted.")?
    {
        if chunk.len() > limit.saturating_sub(body.len()) {
            return Err("The sync response exceeded its size limit.".into());
        }
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body).map_err(|_| "The sync service sent an invalid response.".into())
}

#[tauri::command]
pub(crate) async fn sync_list_vaults(
    window: WebviewWindow,
    account: State<'_, SyncAccount>,
) -> Result<Vec<VaultItem>, String> {
    main_window(&window)?;
    if crate::sync_encrypted_desktop::expected() {
        return Err("The plaintext sync catalog is disabled in this build.".into());
    }
    let request = account
        .authenticated_request(Method::GET, "/v2/vaults")
        .await?;
    let catalog: Catalog = read_json(request, MAX_CATALOG).await?;
    if catalog.items.iter().any(|entry| {
        !valid_id(&entry.id)
            || entry.name.is_empty()
            || entry.name.len() > 128
            || entry.name.chars().any(char::is_control)
    }) {
        return Err("The sync service sent an invalid vault catalog.".into());
    }
    Ok(catalog.items)
}

#[tauri::command]
pub(crate) async fn sync_pick_download_parent(
    window: WebviewWindow,
) -> Result<Option<String>, String> {
    main_window(&window)?;
    let dialog = window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("Choose where to download the vault");
    let choice = tauri::async_runtime::spawn_blocking(move || dialog.blocking_pick_folder())
        .await
        .map_err(|_| "Could not open the folder picker.")?;
    choice
        .map(|item| {
            let path = item.into_path().map_err(|_| "Choose a local folder.")?;
            path.into_os_string()
                .into_string()
                .map_err(|_| "Choose a folder with a supported path.".into())
        })
        .transpose()
}

/// Download into a new local folder, optionally preparing an enrolled replica.
/// The workspace is not switched by this command.
#[tauri::command]
pub(crate) async fn sync_download_copy(
    window: WebviewWindow,
    account: State<'_, SyncAccount>,
    gate: State<'_, DownloadGate>,
    operation_id: String,
    vault_id: String,
    parent: String,
    folder_name: String,
    enroll: Option<bool>,
) -> Result<String, String> {
    main_window(&window)?;
    if crate::sync_encrypted_desktop::expected() {
        return Err("Plaintext sync downloads are disabled in this build.".into());
    }
    let enroll = enroll.unwrap_or(false);
    if enroll && !crate::sync_desktop::pilot_enabled() {
        return Err("Account replication is not available on this platform.".into());
    }
    if !valid_id(&vault_id) || !valid_id(&operation_id) {
        return Err("Choose a vault from your account.".into());
    }
    let (sender, mut cancelled) = oneshot::channel();
    let _permit = {
        let mut active = gate
            .0
            .lock()
            .map_err(|_| "Download control is unavailable.")?;
        if active.is_some() {
            return Err("A vault download is already running.".into());
        }
        *active = Some((operation_id, Some(sender)));
        DownloadPermit(&gate)
    };
    let (staged, _run) = tokio::select! {
        biased;
        _ = &mut cancelled => return Err(CANCELLED.into()),
        result = async {
            let run = account.authenticated_run().await?;
            let expected = principal(&run).await?;
            drop(run);
            let staged = prepare_copy(&account, &expected, vault_id, parent, folder_name, enroll).await?;
            let run = account.authenticated_run().await?;
            check_principal(&run, &expected).await?;
            Ok::<_, String>((staged, run))
        } => result?,
    };
    // Publication is the commit boundary; report its real outcome.
    tauri::async_runtime::spawn_blocking(move || staged.publish())
        .await
        .map_err(|_| "Could not finish the staged download.")??
        .into_os_string()
        .into_string()
        .map_err(|_| "The vault was downloaded but its local path could not be displayed.".into())
}

async fn check_principal(run: &AuthenticatedRun, expected: &Principal) -> Result<(), String> {
    if principal(run).await? != *expected {
        return Err(
            "The sign-in session changed during the download. Start again from the vault list."
                .into(),
        );
    }
    Ok(())
}

async fn prepare_copy(
    account: &SyncAccount,
    expected: &Principal,
    vault_id: String,
    parent: String,
    folder_name: String,
    enroll: bool,
) -> Result<StagedVault, String> {
    let mut staged = tauri::async_runtime::spawn_blocking(move || {
        StagedVault::new(Path::new(&parent), &folder_name)
    })
    .await
    .map_err(|_| "Could not stage a download in the chosen folder.")??;
    let prefix = format!("/v2/vaults/{vault_id}");
    let changes_path = format!("{prefix}/changes");
    let mut snapshot = Snapshot::default();
    loop {
        let run = account.authenticated_run().await?;
        check_principal(&run, expected).await?;
        let mut request = run
            .request(Method::GET, &changes_path)?
            .query(&[("after", snapshot.after), ("limit", 100)]);
        if let Some(through) = snapshot.through {
            request = request.query(&[("through", through)]);
        }
        let page: Page = read_json(request, MAX_PAGE).await?;
        if !snapshot.append(page)? {
            break;
        }
    }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    let heads = if enroll {
        snapshot.replica_heads()?
    } else {
        Vec::new()
    };
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    let mut bases = Vec::new();
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    let _ = enroll;
    let (_cursor, files) = snapshot.finish()?;
    let mut total = 0u64;
    for file in files {
        let path = format!(
            "{prefix}/documents/{}/revisions/{}",
            file.document_id, file.revision
        );
        let run = account.authenticated_run().await?;
        check_principal(&run, expected).await?;
        let response = run
            .request(Method::GET, &path)?
            .send()
            .await
            .map_err(|_| "Could not reach the Writeback Sync service.")?;
        let body = if response.status() == StatusCode::PAYLOAD_TOO_LARGE {
            drop(response);
            crate::sync_transfer::download(&path, &mut |method, path| {
                std::future::ready(run.request(method, &path).map_err(str::to_owned))
            })
            .await?
        } else {
            let version: Version = read_json_response(response, MAX_VERSION).await?;
            if version.document_id != file.document_id
                || version.revision != file.revision
                || version.path.as_deref() != Some(file.path.as_str())
            {
                return Err("A file revision did not match the remote vault snapshot.".into());
            }
            version
                .content_base64
                .and_then(|payload| STANDARD.decode(payload).ok())
                .filter(|data| data.len() <= MAX_FILE)
                .ok_or("The sync service sent invalid file data.")?
        };
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        if enroll {
            bases.push(crate::sync_replica::DownloadBase::new(
                file.document_id.clone(),
                file.revision as u64,
                file.path.clone(),
                Some(&body),
            )?);
        }
        total += body.len() as u64;
        if total > MAX_DOWNLOAD {
            return Err("The vault exceeds the download size limit.".into());
        }
        staged = tauri::async_runtime::spawn_blocking(move || {
            staged.write(&file.path, &body)?;
            Ok::<_, String>(staged)
        })
        .await
        .map_err(|_| "The staged download was interrupted.")??;
    }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    if enroll {
        use crate::sync_replica::{self, DownloadBase, Kind, ReplicaBinding};
        let cursor = _cursor as u64;
        let anchor = heads.iter().find(|head| head.revision == cursor).cloned();
        for head in heads.into_iter().filter(|head| head.kind == Kind::Delete) {
            bases.push(DownloadBase::new(
                head.document_id,
                head.revision,
                head.path.ok_or("A deleted document has no path.")?,
                None,
            )?);
        }
        let run = account.authenticated_run().await?;
        check_principal(&run, expected).await?;
        let binding = ReplicaBinding {
            service: run.api_origin().into(),
            issuer: expected.issuer.clone(),
            subject: expected.subject.clone(),
            vault_id,
        };
        staged = tauri::async_runtime::spawn_blocking(move || {
            sync_replica::enroll_download(staged.staging_path(), &binding, cursor, anchor, bases)?;
            Ok::<_, String>(staged)
        })
        .await
        .map_err(|_| "Could not prepare the downloaded vault for sync.")??;
    }
    Ok(staged)
}
