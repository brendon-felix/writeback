//! Native orchestration for the disposable encrypted pilot. No code or key is sent to IPC.
use std::path::PathBuf;
use tauri::{State, WebviewWindow};

use crate::{main_window, sync_account::SyncAccount, Desktop, Result};

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Status {
    NotEnrolled,
    Pending,
    Enrolled,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Setup {
    Completed,
    Cancelled,
}

#[derive(serde::Serialize)]
#[serde(untagged)]
pub(crate) enum Recovery {
    Cancelled(Setup),
    Published {
        #[serde(rename = "openedRoot")]
        opened_root: String,
    },
}

const DISABLED: &str = "Encrypted sync is not enabled in this build.";

pub(crate) fn expected() -> bool {
    option_env!("WRITEBACK_SYNC_ENCRYPTED_PILOT") == Some("1")
}

pub(crate) fn enabled() -> bool {
    cfg!(any(target_os = "macos", target_os = "linux"))
        && expected()
        && option_env!("WRITEBACK_SYNC_API_ORIGIN").is_some()
        && option_env!("WRITEBACK_SYNC_OAUTH_CLIENT_ID").is_some()
}

fn require(window: &WebviewWindow) -> Result<()> {
    main_window(window)?;
    if !enabled() {
        return Err(DISABLED.into());
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn encrypted_sync_expected(window: WebviewWindow) -> Result<bool> {
    main_window(&window)?;
    Ok(expected())
}

#[tauri::command]
pub(crate) fn encrypted_sync_supported(window: WebviewWindow) -> Result<bool> {
    main_window(&window)?;
    Ok(enabled())
}

#[tauri::command]
pub(crate) async fn encrypted_sync_status(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
    root: PathBuf,
) -> Result<Status> {
    require(&window)?;
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    return native::status(&desktop, root).await;
    #[allow(unreachable_code)]
    {
        let _ = (desktop, root);
        Err(DISABLED.into())
    }
}

#[tauri::command]
pub(crate) async fn encrypted_sync_create_or_resume(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
    account: State<'_, SyncAccount>,
    root: PathBuf,
) -> Result<Setup> {
    require(&window)?;
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    return native::create(window, &desktop, &account, root).await;
    #[allow(unreachable_code)]
    {
        let _ = (desktop, account, root);
        Err(DISABLED.into())
    }
}

#[tauri::command]
pub(crate) async fn encrypted_sync_recover(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
    account: State<'_, SyncAccount>,
    root: Option<PathBuf>,
) -> Result<Recovery> {
    require(&window)?;
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    return native::recover(window, &desktop, &account, root).await;
    #[allow(unreachable_code)]
    {
        let _ = (desktop, account, root);
        Err(DISABLED.into())
    }
}

#[tauri::command]
pub(crate) async fn encrypted_sync_reveal_recovery_code(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
    account: State<'_, SyncAccount>,
    root: PathBuf,
) -> Result<()> {
    require(&window)?;
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    return native::reveal(window, &desktop, &account, root).await;
    #[allow(unreachable_code)]
    {
        let _ = (desktop, account, root);
        Err(DISABLED.into())
    }
}

#[tauri::command]
pub(crate) async fn encrypted_sync_resolve_note_conflict(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
    account: State<'_, SyncAccount>,
    root: PathBuf,
) -> Result<bool> {
    require(&window)?;
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    return native::resolve_note_conflict(window, &desktop, &account, root).await;
    #[allow(unreachable_code)]
    {
        let _ = (desktop, account, root);
        Err(DISABLED.into())
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(crate) use native::tick;

#[cfg(any(target_os = "macos", target_os = "linux"))]
mod native {
    use super::*;
    use crate::{
        sync_account::AuthenticatedRun,
        sync_desktop::active_root,
        sync_download::StagedVault,
        sync_encrypted_enrollment::{
            unlock_ready, Enrollment, EnrollmentAccount, EnrollmentJournal, LocalStatus,
            RunEnrollmentRemote,
        },
        sync_encrypted_enrollment_disk::{self as disk, DiskEnrollment},
        sync_encrypted_replica as replica,
        sync_encrypted_transport::EncryptedTransport,
        sync_key_store::EnrollmentOsKeys,
        sync_remote::{principal, Principal},
    };
    use std::{fs, path::Path};
    use tauri::{Emitter, Manager};
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
    use writeback_sync_crypto::{Vault, VaultId};
    use zeroize::Zeroizing;

    const FAILED: &str = "Encrypted sync could not complete. Check the signed-in account, secure storage, and local vault before retrying.";
    const BUSY: &str = "Another encrypted sync setup is open.";
    static SETUP: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    fn safe<T, E>(result: std::result::Result<T, E>) -> Result<T> {
        result.map_err(|_| FAILED.into())
    }

    async fn off_thread<T: Send + 'static>(
        f: impl FnOnce() -> Result<T> + Send + 'static,
    ) -> Result<T> {
        safe(tauri::async_runtime::spawn_blocking(f).await)?
    }

    async fn on_main<T: Send + 'static>(
        window: &WebviewWindow,
        f: impl FnOnce() -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let (send, receive) = tokio::sync::oneshot::channel();
        safe(window.run_on_main_thread(move || {
            let _ = send.send(f());
        }))?;
        safe(receive.await)?
    }

    async fn verified(
        account: &SyncAccount,
    ) -> Result<(AuthenticatedRun, Principal, EnrollmentAccount)> {
        let run = account.authenticated_run().await?;
        let who = principal(&run).await?;
        let identity = safe(EnrollmentAccount::from_verified(
            &run,
            &who.issuer,
            &who.subject,
        ))?;
        Ok((run, who, identity))
    }

    fn is_ready(root: &Path) -> Result<Status> {
        let Some(record) = safe(disk::existing(root))? else {
            return Ok(Status::NotEnrolled);
        };
        Ok(match safe(record.local_status())? {
            LocalStatus::Initialized => Status::Enrolled,
            LocalStatus::Creating | LocalStatus::NeedsGenesis => Status::Pending,
        })
    }

    pub(super) async fn status(desktop: &Desktop, root: PathBuf) -> Result<Status> {
        active_root(desktop, &root)?;
        off_thread(move || is_ready(&root)).await
    }

    fn is_absent(path: &Path) -> bool {
        matches!(fs::symlink_metadata(path), Err(error) if error.kind() == std::io::ErrorKind::NotFound)
    }

    fn create_preflight(root: &Path) -> Result<()> {
        if !fs::symlink_metadata(root.join(".writeback-sync-encrypted-pilot"))
            .is_ok_and(|m| m.is_file() && m.len() == 0)
            || !is_absent(&root.join(".writeback-sync-preview"))
            || !is_absent(&root.join(".writeback-sync-pilot"))
        {
            return Err("Use a disposable folder marked .writeback-sync-encrypted-pilot, not an existing sync or preview vault.".into());
        }
        safe(replica::preflight(root))
    }

    fn genesis(root: &Path, identity: EnrollmentAccount, keys: &EnrollmentOsKeys) -> Result<()> {
        safe(replica::initialize(root, identity.clone(), keys))?;
        safe(DiskEnrollment::open(root, identity))?
            .finish_genesis()
            .map_err(|_| FAILED.into())
    }

    pub(super) async fn create(
        window: WebviewWindow,
        desktop: &Desktop,
        account: &SyncAccount,
        root: PathBuf,
    ) -> Result<Setup> {
        let _setup = SETUP.try_lock().map_err(|_| BUSY)?;
        active_root(desktop, &root)?;
        let (run, original, _) = verified(account).await?;
        drop(run);
        let dialog = window.dialog().message("Start or resume encrypted sync for this disposable test folder? Supported files will be uploaded as encrypted revisions. Do not use this pilot for personal or irreplaceable files.")
            .title("Encrypted sync pilot").parent(&window)
            .buttons(MessageDialogButtons::OkCancelCustom("Continue".into(), "Cancel".into()));
        if !off_thread(move || Ok(dialog.blocking_show())).await? {
            return Ok(Setup::Cancelled);
        }
        let _writer = desktop
            .vault_writes
            .try_write()
            .map_err(|_| "The vault is busy.")?;
        active_root(desktop, &root)?;
        let (run, who, identity) = verified(account).await?;
        if who != original {
            return Err("The sign-in session changed. Try again.".into());
        }
        let runtime = tokio::runtime::Handle::current();
        off_thread(move || {
            create_preflight(&root)?;
            let keys = safe(EnrollmentOsKeys::new(identity.clone()))?;
            let mut slot = safe(DiskEnrollment::open(&root, identity.clone()))?;
            let existing = safe(slot.read())?;
            if existing.is_none() {
                safe(disk::existing(&root))?;
            }
            let remote = safe(RunEnrollmentRemote::from_verified(
                &run,
                &who.issuer,
                &who.subject,
            ))?;
            if let Some(record) = &existing {
                if !record.account_matches(&identity)
                    || safe(record.local_status())? == LocalStatus::Initialized
                {
                    return Err(FAILED.into());
                }
            }
            let mut enrollment = safe(Enrollment::new(&mut slot, &keys, &remote))?;
            if existing.is_some() {
                safe(runtime.block_on(enrollment.resume()))?;
            } else {
                safe(runtime.block_on(enrollment.create()))?;
            }
            drop(slot);
            genesis(&root, identity, &keys)
        })
        .await?;
        Ok(Setup::Completed)
    }

    fn vault_from_code(code: &str) -> Result<VaultId> {
        if code.len() != 84 {
            return Err("Enter a complete Writeback recovery code.".into());
        }
        let mut parts = code.split('.');
        match (parts.next(), parts.next(), parts.next(), parts.next()) {
            (Some("wb1"), Some(id), Some(_), None) => id
                .parse()
                .map_err(|_| "Enter a complete Writeback recovery code.".into()),
            _ => Err("Enter a complete Writeback recovery code.".into()),
        }
    }

    fn prompt_code() -> Result<Option<Zeroizing<String>>> {
        #[cfg(target_os = "macos")]
        {
            let mtm = objc2::MainThreadMarker::new().ok_or(FAILED)?;
            safe(crate::sync_recovery_dialog::prompt_for_recovery_code(
                mtm, None,
            ))
            .map(|code| code.map(|code| code.into_secret()))
        }
        #[cfg(target_os = "linux")]
        {
            safe(crate::sync_recovery_dialog_linux::prompt_for_recovery_code())
        }
    }

    fn display_code(vault: &Vault) -> Result<()> {
        #[cfg(target_os = "macos")]
        {
            let mtm = objc2::MainThreadMarker::new().ok_or(FAILED)?;
            safe(crate::sync_recovery_dialog::prompt_to_reveal_recovery_code(
                mtm, vault,
            ))
            .map(|_| ())
        }
        #[cfg(target_os = "linux")]
        {
            safe(crate::sync_recovery_dialog_linux::prompt_to_reveal_recovery_code(vault))
                .map(|_| ())
        }
    }

    fn recovery_scope(desktop: &Desktop, root: Option<&Path>) -> Result<()> {
        crate::with_workspace(desktop, |workspace| {
            if workspace.folder() != root {
                return Err("The active workspace changed. Try recovery again.".into());
            }
            Ok(())
        })
    }

    pub(super) async fn recover(
        window: WebviewWindow,
        desktop: &Desktop,
        account: &SyncAccount,
        root: Option<PathBuf>,
    ) -> Result<Recovery> {
        let _setup = SETUP.try_lock().map_err(|_| BUSY)?;
        recovery_scope(desktop, root.as_deref())?;
        let (run, original, _) = verified(account).await?;
        drop(run);
        let picker = window
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("Choose a parent folder for a new recovered test vault");
        let Some(parent) = off_thread(move || Ok(picker.blocking_pick_folder())).await? else {
            return Ok(Recovery::Cancelled(Setup::Cancelled));
        };
        let parent = safe(safe(parent.into_path())?.canonicalize())?;
        if root.as_ref().is_some_and(|root| parent.starts_with(root)) {
            return Err("Choose a location outside the active vault.".into());
        }
        recovery_scope(desktop, root.as_deref())?;
        let Some(code) = on_main(&window, prompt_code).await? else {
            return Ok(Recovery::Cancelled(Setup::Cancelled));
        };
        let id = vault_from_code(code.as_str())?;
        let _writer = desktop
            .vault_writes
            .try_write()
            .map_err(|_| "The vault is busy.")?;
        recovery_scope(desktop, root.as_deref())?;
        let (run, who, identity) = verified(account).await?;
        if who != original {
            return Err("The sign-in session changed. Try again.".into());
        }
        let runtime = tokio::runtime::Handle::current();
        off_thread(move || {
            let name = format!("Writeback Recovered {}", uuid::Uuid::new_v4());
            let staged = StagedVault::new(&parent, &name)?;
            let folder = safe(staged.staging_path().canonicalize())?;
            let keys = safe(EnrollmentOsKeys::new(identity.clone()))?;
            let mut slot = safe(DiskEnrollment::open(&folder, identity.clone()))?;
            let remote = safe(RunEnrollmentRemote::from_verified(
                &run,
                &who.issuer,
                &who.subject,
            ))?;
            let mut enrollment = safe(Enrollment::new(&mut slot, &keys, &remote))?;
            safe(runtime.block_on(enrollment.restore(id, code)))?;
            drop(slot);
            genesis(&folder, identity, &keys)?;
            let mut through = None;
            let mut cursor = 0;
            loop {
                let tick = safe(runtime.block_on(replica::pull_only(
                    &folder,
                    &run,
                    &who.issuer,
                    &who.subject,
                    &keys,
                    through,
                )))?;
                if tick.uploaded
                    || tick.cursor > tick.through
                    || through.is_some_and(|pin| pin != tick.through)
                {
                    return Err(FAILED.into());
                }
                if tick.cursor == tick.through {
                    break;
                }
                if tick.cursor <= cursor {
                    return Err(FAILED.into());
                }
                cursor = tick.cursor;
                through = Some(tick.through);
            }
            let opened_root = staged
                .publish()?
                .into_os_string()
                .into_string()
                .map_err(|_| FAILED)?;
            Ok(Recovery::Published { opened_root })
        })
        .await
    }

    pub(super) async fn reveal(
        window: WebviewWindow,
        desktop: &Desktop,
        account: &SyncAccount,
        root: PathBuf,
    ) -> Result<()> {
        let _setup = SETUP.try_lock().map_err(|_| BUSY)?;
        active_root(desktop, &root)?;
        let (run, _, identity) = verified(account).await?;
        let folder = root.clone();
        let (run, vault, id, check) = off_thread(move || {
            let keys = safe(EnrollmentOsKeys::new(identity.clone()))?;
            let mut slot = safe(DiskEnrollment::open(&folder, identity))?;
            if !safe(slot.replica_is_initialized())? {
                return Err(FAILED.into());
            }
            let (enrolled, check) = safe(unlock_ready(&mut slot, &keys))?;
            Ok((run, enrolled.vault, enrolled.id, check))
        })
        .await?;
        let remote = EncryptedTransport::new(&run, id);
        if safe(remote.get_vault().await)?.as_wire() != check.as_wire() {
            return Err(FAILED.into());
        }
        let owner = window.clone();
        on_main(&window, move || {
            // No workspace or disk lock while AppKit/GTK handles its modal loop.
            // Keep the auth read permit so sign-out cannot switch the identity.
            let _run = run;
            active_root(&owner.state::<Desktop>(), &root)?;
            display_code(&vault)
        })
        .await
    }

    enum Issue {
        Note(replica::NoteConflict),
        Deletions(replica::HeldDeletions),
    }

    /// Consent covers only the listed files. A file that comes back before it
    /// is deleted elsewhere is no longer missing, so it is kept.
    async fn confirm_deletions(
        window: &WebviewWindow,
        desktop: &Desktop,
        root: PathBuf,
        held: replica::HeldDeletions,
    ) -> Result<bool> {
        const SHOWN: usize = 10;
        let paths = held.paths();
        let mut list = paths
            .iter()
            .take(SHOWN)
            .map(|path| format!("• {path}"))
            .collect::<Vec<_>>()
            .join("\n");
        if paths.len() > SHOWN {
            list.push_str(&format!("\n…and {} more", paths.len() - SHOWN));
        }
        let dialog = window.dialog().message(format!(
            "{} synced files are missing from this vault. Delete them from your other devices too?\n\n{list}\n\nIf you did not delete them, choose Cancel and put the files back. Nothing is deleted elsewhere until you confirm.", paths.len(),
        )).title("Review deletions").parent(window)
            .buttons(MessageDialogButtons::OkCancelCustom("Delete Everywhere".into(), "Cancel".into()));
        if !off_thread(move || Ok(dialog.blocking_show())).await? {
            return Ok(false);
        }
        active_root(desktop, &root)?;
        held.approve();
        Ok(true)
    }

    pub(super) async fn resolve_note_conflict(
        window: WebviewWindow,
        desktop: &Desktop,
        account: &SyncAccount,
        root: PathBuf,
    ) -> Result<bool> {
        let _setup = SETUP.try_lock().map_err(|_| BUSY)?;
        let (original, issue) = {
            let _writer = desktop
                .vault_writes
                .try_write()
                .map_err(|_| "The vault is busy.")?;
            active_root(desktop, &root)?;
            let (run, who, identity) = verified(account).await?;
            let folder = root.clone();
            let issuer = who.issuer.clone();
            let subject = who.subject.clone();
            let runtime = tokio::runtime::Handle::current();
            let issue = off_thread(move || {
                let keys = safe(EnrollmentOsKeys::new(identity.clone()))?;
                let conflict = runtime
                    .block_on(replica::inspect_note_conflict(
                        &folder, &run, &issuer, &subject, &keys,
                    ))
                    .map_err(replica_message)?;
                if let Some(conflict) = conflict {
                    return Ok(Some(Issue::Note(conflict)));
                }
                Ok(replica::held_deletions(&folder, identity, &keys)
                    .map_err(replica_message)?
                    .map(Issue::Deletions))
            })
            .await?
            .ok_or(
                "There is no conflicting note or held deletion to review. No files were changed.",
            )?;
            (who, issue)
        };
        let conflict = match issue {
            Issue::Note(conflict) => conflict,
            Issue::Deletions(held) => return confirm_deletions(&window, desktop, root, held).await,
        };
        let filename = format!("Conflict {}.md", uuid::Uuid::new_v4());
        let copy = conflict.path().rsplit_once('/').map_or_else(
            || filename.clone(),
            |(parent, _)| format!("{parent}/{filename}"),
        );
        if copy.len() > 1024 {
            return Err(
                "The conflict folder path is too long to save a safe copy. No files were changed."
                    .into(),
            );
        }
        let dialog = window.dialog().message(format!(
            "Keep both versions of {}? Your local version will be saved as {}. The synced version will take the original name. If the note changes before confirmation, Writeback will stop.", conflict.path(), filename,
        )).title("Resolve encrypted sync conflict").parent(&window)
            .buttons(MessageDialogButtons::OkCancelCustom("Keep Both".into(), "Cancel".into()));
        if !off_thread(move || Ok(dialog.blocking_show())).await? {
            return Ok(false);
        }
        let _writer = desktop
            .vault_writes
            .try_write()
            .map_err(|_| "The vault is busy.")?;
        active_root(desktop, &root)?;
        let (run, who, identity) = verified(account).await?;
        if who != original {
            return Err("The sign-in session changed. Try again.".into());
        }
        let folder = root.clone();
        let runtime = tokio::runtime::Handle::current();
        let result = off_thread(move || {
            let keys = safe(EnrollmentOsKeys::new(identity))?;
            runtime
                .block_on(replica::keep_both_note_conflict(
                    &folder,
                    &run,
                    &who.issuer,
                    &who.subject,
                    &keys,
                    &conflict,
                    &copy,
                ))
                .map_err(replica_message)
                .map_err(str::to_owned)
        })
        .await;
        let _ = window.emit("vault-files-changed", root.to_string_lossy());
        result.map(|()| true)
    }

    fn replica_message(error: replica::Error) -> &'static str {
        use crate::sync_encrypted_transport::TransportError;
        use replica::Error;
        match error {
            Error::Conflict | Error::Transport(TransportError::StaleHead | TransportError::StaleCursor) =>
                "Encrypted sync is blocked by conflicting changes. Keep both devices’ files; don’t remove sync state or enroll this folder again.",
            Error::RenameBlocked =>
                "Encrypted sync could not safely identify a rename or deletion. Keep a backup of this folder before moving or restoring any files.",
            Error::DeletionsPaused =>
                "Many files are missing from this vault, so Writeback has not deleted them from your other devices. Choose Resolve sync issue… to review them, or put the files back.",
            Error::Limit | Error::Transport(TransportError::TooLarge) =>
                "This vault exceeds an encrypted sync size limit. Your files remain local; keep a backup.",
            Error::Transport(TransportError::RequestFailed | TransportError::RunUnavailable) =>
                "Could not reach encrypted sync or the session expired. Check your connection and sign-in; Writeback will retry.",
            _ => FAILED,
        }
    }

    pub(crate) async fn tick(
        window: &WebviewWindow,
        account: &SyncAccount,
        root: PathBuf,
    ) -> Result<bool> {
        let (run, who, identity) = verified(account).await?;
        let folder = root.clone();
        let runtime = tokio::runtime::Handle::current();
        let result = off_thread(move || {
            let keys = safe(EnrollmentOsKeys::new(identity))?;
            let tick = runtime
                .block_on(replica::replicate(
                    &folder,
                    &run,
                    &who.issuer,
                    &who.subject,
                    &keys,
                ))
                .map_err(replica_message)?;
            Ok((tick.cursor < tick.through || tick.uploaded, tick.received))
        })
        .await;
        // A failed tick can apply a revision before reporting its error.
        if !matches!(result, Ok((_, false))) {
            let _ = window.emit("vault-files-changed", root.to_string_lossy());
        }
        result.map(|(more, _)| more)
    }
}
