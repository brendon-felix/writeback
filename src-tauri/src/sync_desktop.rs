//! Native coordination for explicitly enrolled account-sync folders.
use std::path::PathBuf;
use tauri::{Emitter, State, WebviewWindow};

use crate::{main_window, sync_account::SyncAccount, Desktop, Result};

#[cfg(any(target_os = "macos", target_os = "linux"))]
use crate::{sync_remote::verified_binding, sync_replica, with_workspace};

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SyncTick {
    more: bool,
    excluded_hidden_entries: usize,
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(crate) fn active_root(desktop: &Desktop, root: &std::path::Path) -> Result<()> {
    with_workspace(desktop, |workspace| {
        if workspace.folder() != Some(root) {
            return Err("The active vault changed.".into());
        }
        Ok(())
    })
}

pub(crate) fn pilot_enabled() -> bool {
    cfg!(any(target_os = "macos", target_os = "linux"))
        && option_env!("WRITEBACK_SYNC_PILOT") == Some("1")
        && option_env!("WRITEBACK_SYNC_ENCRYPTED_PILOT") != Some("1")
}

#[tauri::command]
pub(crate) fn account_replication_supported(window: WebviewWindow) -> Result<bool> {
    main_window(&window)?;
    Ok(pilot_enabled())
}

#[tauri::command]
pub(crate) async fn account_sync_enrolled(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
    root: PathBuf,
) -> Result<bool> {
    main_window(&window)?;
    if !pilot_enabled() {
        return Ok(false);
    }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        active_root(&desktop, &root)?;
        return tauri::async_runtime::spawn_blocking(move || {
            sync_replica::existing_binding(&root).map(|bound| bound.is_some())
        })
        .await
        .map_err(|_| "Could not inspect local sync state.")?;
    }
    #[allow(unreachable_code)]
    {
        let _ = (desktop, root);
        Ok(false)
    }
}

#[tauri::command]
pub(crate) async fn account_sync_tick(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
    account: State<'_, SyncAccount>,
    root: PathBuf,
) -> Result<SyncTick> {
    main_window(&window)?;
    let encrypted = crate::sync_encrypted_desktop::enabled();
    if !pilot_enabled() && !encrypted {
        return Err("Account replication is not enabled in this build.".into());
    }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        let _writer = desktop
            .vault_writes
            .try_write()
            .map_err(|_| "Vault is busy. Try again shortly.")?;
        active_root(&desktop, &root)?;
        if encrypted {
            let more = crate::sync_encrypted_desktop::tick(&window, &account, root).await?;
            return Ok(SyncTick {
                more,
                excluded_hidden_entries: 0,
            });
        }
        let folder = root.clone();
        let expected =
            tauri::async_runtime::spawn_blocking(move || sync_replica::existing_binding(&folder))
                .await
                .map_err(|_| "Could not inspect local sync state.")??
                .ok_or("This folder is not enrolled in Writeback Sync.")?;
        let run = account.authenticated_run().await?;
        let binding = verified_binding(&run, &expected.vault_id).await?;
        if binding != expected {
            return Err("Sign in with the account that enrolled this vault.".into());
        }
        let result = sync_replica::replicate(&root, &binding, |method, path| {
            std::future::ready(run.request(method, &path).map_err(str::to_owned))
        })
        .await;
        // A tick can apply a revision before reporting an error on a later one.
        let _ = window.emit("vault-files-changed", root.to_string_lossy());
        let report = result?;
        return Ok(SyncTick {
            more: report.more,
            excluded_hidden_entries: report.excluded_hidden_entries,
        });
    }
    #[allow(unreachable_code)]
    {
        let _ = (desktop, account, root);
        Err("Account replication is not available on this platform.".into())
    }
}

#[tauri::command]
pub(crate) async fn account_sync_enroll_upload(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
    account: State<'_, SyncAccount>,
    root: PathBuf,
    name: String,
) -> Result<()> {
    main_window(&window)?;
    if !pilot_enabled() {
        return Err("Account replication is not enabled in this build.".into());
    }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        use reqwest::Method;
        use sha2::{Digest, Sha256};
        let name = name.trim().to_owned();
        if name.is_empty() || name.len() > 128 || name.chars().any(char::is_control) {
            return Err("Choose a vault name up to 128 UTF-8 bytes.".into());
        }
        let _writer = desktop
            .vault_writes
            .try_write()
            .map_err(|_| "Vault is busy. Try again shortly.")?;
        active_root(&desktop, &root)?;
        if root
            .join(".writeback-sync-preview")
            .symlink_metadata()
            .is_ok()
        {
            return Err("Preview vaults cannot use account sync.".into());
        }
        let folder = root.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let marker = folder.join(".writeback-sync-pilot");
            if !marker.symlink_metadata().is_ok_and(|entry| entry.is_file()) {
                return Err(
                    "This pilot only accepts disposable vaults marked with .writeback-sync-pilot."
                        .into(),
                );
            }
            sync_replica::preflight_upload(&folder)
        })
        .await
        .map_err(|_| "Could not inspect this vault for sync.")??;
        let run = account.authenticated_run().await?;
        let mut binding = verified_binding(&run, "").await?;
        // Stable across retries after a lost response. Never use an existing
        // named vault as a substitute for the returned idempotent result.
        let key = format!(
            "{:x}",
            Sha256::digest(
                serde_json::to_vec(&(&binding, &root, &name))
                    .map_err(|_| "Could not identify vault setup.")?
            )
        );
        let remote: crate::sync_remote::VaultItem = crate::sync_remote::read_json(
            run.request(Method::POST, "/v2/vaults")?
                .header("Idempotency-Key", key)
                .json(&serde_json::json!({"name":name})),
            8192,
        )
        .await?;
        binding.vault_id = remote.id;
        return sync_replica::enroll_upload(&root, &binding, |method, path| {
            std::future::ready(run.request(method, &path).map_err(str::to_owned))
        })
        .await;
    }
    #[allow(unreachable_code)]
    {
        let _ = (desktop, account, root, name);
        Err("Account replication is not available on this platform.".into())
    }
}
