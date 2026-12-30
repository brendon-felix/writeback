mod ai_consent;
mod ai_copilot;
mod ai_http;
mod ai_keys;
mod aliases;
#[cfg(target_os = "macos")]
mod chrome;
mod desktop_files;
mod known_vaults;
mod local_files;
#[cfg(any(target_os = "macos", target_os = "linux"))]
mod pen;
mod rename_links;
mod search;
mod search_query;
mod sync_account;
mod sync_desktop;
mod sync_download;
mod sync_encrypted_desktop;
mod sync_encrypted_enrollment;
#[cfg(any(target_os = "linux", target_os = "macos"))]
mod sync_encrypted_enrollment_disk;
mod sync_encrypted_history;
#[cfg(any(target_os = "linux", target_os = "macos"))]
mod sync_encrypted_replica;
#[allow(dead_code)] // Not wired into enrollment or sync yet.
mod sync_encrypted_transport;
mod sync_key_store;
mod sync_preview;
mod sync_recovery;
#[cfg(target_os = "macos")]
mod sync_recovery_dialog;
#[cfg(target_os = "linux")]
mod sync_recovery_dialog_linux;
mod sync_remote;
#[cfg(any(target_os = "linux", target_os = "macos"))]
mod sync_replica;
mod sync_snapshot;
mod sync_transfer;
mod tags;
mod text_encoding;
mod vault;
mod vault_watch;
mod workspace;
mod youtube;

use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex,
};
use std::{collections::HashMap, path::PathBuf};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
use workspace::{Note, Summary, Workspace};

struct Desktop {
    workspace: Mutex<Workspace>,
    // One vault scan at a time. Never wait for it while holding the workspace.
    vault_scan: Mutex<()>,
    // Account replication takes the exclusive side; local writers take the
    // shared side before obtaining the workspace mutex.
    vault_writes: tokio::sync::RwLock<()>,
    vault_watcher: Mutex<Option<notify::RecommendedWatcher>>,
    workspace_ready: AtomicBool,
    attachment_drop: Mutex<Option<AttachmentDrop>>,
}

struct AttachmentDrop {
    token: String,
    paths: Vec<PathBuf>,
    seen: std::time::Instant,
}

struct PendingFiles(Mutex<Vec<PathBuf>>);

type Result<T> = std::result::Result<T, String>;

fn with_workspace<T>(desktop: &Desktop, f: impl FnOnce(&Workspace) -> Result<T>) -> Result<T> {
    let workspace = desktop
        .workspace
        .lock()
        .map_err(|_| "The workspace is busy.".to_string())?;
    f(&workspace)
}

/// Scan the vault without holding the workspace, so notes and attachments still open meanwhile.
fn scan_vault<T>(
    desktop: &Desktop,
    describe: impl Fn(&Workspace, Vec<String>) -> Result<T>,
) -> Result<T> {
    let _scan = desktop
        .vault_scan
        .lock()
        .map_err(|error| error.to_string())?;
    let lock = || desktop.workspace.lock().map_err(|error| error.to_string());
    for _ in 0..3 {
        let mut copy = lock()?.clone();
        let since = copy.generation();
        let folders = copy.refresh_vault();
        let result = describe(&copy, folders)?;
        if lock()?.adopt_index(copy, since) {
            return Ok(result);
        }
    }
    let mut workspace = lock()?;
    let folders = workspace.refresh_vault();
    describe(&workspace, folders)
}

fn start_vault_watch(
    app: &AppHandle,
    root: Option<&std::path::Path>,
) -> Option<notify::RecommendedWatcher> {
    let root = root?;
    let source = root.to_string_lossy().into_owned();
    let app = app.clone();
    match vault_watch::watch(root, move || {
        let _ = app.emit_to("main", "vault-files-changed", &source);
    }) {
        Ok(watcher) => Some(watcher),
        Err(error) => {
            eprintln!("Could not watch the active vault: {error}");
            None
        }
    }
}

fn select_workspace(
    window: &tauri::WebviewWindow,
    desktop: &Desktop,
    selection: vault::Selection,
) -> Result<vault::Info> {
    let _writer = desktop
        .vault_writes
        .try_read()
        .map_err(|_| "A sync operation is finishing. Try opening the vault again shortly.")?;
    let mut workspace = desktop
        .workspace
        .lock()
        .map_err(|error| error.to_string())?;
    let info = workspace.select(selection)?;
    let mut watcher = desktop
        .vault_watcher
        .lock()
        .map_err(|error| error.to_string())?;
    *watcher = start_vault_watch(window.app_handle(), workspace.folder());
    Ok(info)
}

fn verify_ai_credential_scope(window: &tauri::WebviewWindow, expected: &str) -> Result<()> {
    main_window(window)?;
    with_workspace(&window.state::<Desktop>(), |workspace| {
        if workspace.ai_credential_scope() != expected {
            return Err("The workspace changed. Try again in AI Completion settings.".into());
        }
        Ok(())
    })
}

#[tauri::command]
async fn list_notes(app: AppHandle) -> Result<Vec<Summary>> {
    tauri::async_runtime::spawn_blocking(move || {
        scan_vault(&app.state::<Desktop>(), |workspace, _| workspace.list())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn get_workspace(
    window: tauri::WebviewWindow,
    desktop: State<'_, Desktop>,
) -> Result<vault::Info> {
    main_window(&window)?;
    with_workspace(&desktop, |workspace| Ok(workspace.info()))
}

#[tauri::command]
async fn choose_workspace(
    window: tauri::WebviewWindow,
    desktop: State<'_, Desktop>,
) -> Result<Option<vault::Info>> {
    main_window(&window)?;
    let (_, directory, _) = file_roots(window.app_handle(), &desktop, None)?;
    let dialog = window
        .dialog()
        .file()
        .set_parent(&window)
        .set_directory(directory)
        .set_title("Open Folder as Vault");
    let choice = tauri::async_runtime::spawn_blocking(move || dialog.blocking_pick_folder())
        .await
        .map_err(|error| error.to_string())?;
    let Some(choice) = choice else {
        return Ok(None);
    };
    let path = choice.into_path().map_err(|error| error.to_string())?;
    let selection = vault::Selection::folder(&path)?;
    select_workspace(&window, &desktop, selection).map(Some)
}

#[tauri::command]
async fn open_enrolled_workspace(
    window: tauri::WebviewWindow,
    desktop: State<'_, Desktop>,
    root: std::path::PathBuf,
) -> Result<vault::Info> {
    main_window(&window)?;
    if !sync_desktop::pilot_enabled() && !sync_encrypted_desktop::enabled() {
        return Err("Account replication is not enabled in this build.".into());
    }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        let selection = vault::Selection::folder(&root)?;
        let enrolled = if sync_encrypted_desktop::enabled() {
            use sync_encrypted_enrollment::LocalStatus;
            sync_encrypted_enrollment_disk::existing(&root)
                .map_err(|_| "Could not inspect encrypted sync state.")?
                .is_some_and(|record| matches!(record.local_status(), Ok(LocalStatus::Initialized)))
        } else {
            sync_replica::existing_binding(&root)?.is_some()
        };
        if !enrolled {
            return Err("The downloaded folder is no longer enrolled. Check its location.".into());
        }
        select_workspace(&window, &desktop, selection)
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = (desktop, root);
        Err("Account replication is not available on this platform.".into())
    }
}

#[tauri::command]
async fn known_vaults(window: tauri::WebviewWindow) -> Result<Vec<known_vaults::KnownVault>> {
    main_window(&window)?;
    let data = window
        .path()
        .app_local_data_dir()
        .map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || known_vaults::describe(&data))
        .await
        .map_err(|error| error.to_string())
}

/// Open a folder this device has opened before. Other paths need the picker.
#[tauri::command]
async fn open_known_workspace(
    window: tauri::WebviewWindow,
    desktop: State<'_, Desktop>,
    root: PathBuf,
) -> Result<vault::Info> {
    main_window(&window)?;
    let data = window
        .path()
        .app_local_data_dir()
        .map_err(|error| error.to_string())?;
    if !known_vaults::list(&data).contains(&root) {
        return Err("Choose this vault’s folder with Open Folder as Vault.".into());
    }
    if !known_vaults::available(&root) {
        return Err("This vault’s folder was moved or isn’t connected.".into());
    }
    select_workspace(&window, &desktop, vault::Selection::folder(&root)?)
}

#[tauri::command]
async fn use_preview_workspace(
    window: tauri::WebviewWindow,
    desktop: State<'_, Desktop>,
) -> Result<vault::Info> {
    main_window(&window)?;
    select_workspace(&window, &desktop, vault::Selection::Preview)
}

#[tauri::command]
async fn search_notes(
    query: String,
    drafts: HashMap<String, String>,
    window: tauri::WebviewWindow,
    desktop: State<'_, Desktop>,
) -> Result<search::Results> {
    main_window(&window)?;
    if query.trim().is_empty() || query.len() > 1024 {
        return Ok(search::Results::default());
    }
    let workspace = with_workspace(&desktop, |workspace| Ok(workspace.clone()))?;
    tauri::async_runtime::spawn_blocking(move || workspace.search(&query, &drafts))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn query_notes(
    query: String,
    drafts: HashMap<String, String>,
    match_case: bool,
    sort: search_query::Sort,
    window: tauri::WebviewWindow,
    desktop: State<'_, Desktop>,
) -> Result<search_query::Results> {
    main_window(&window)?;
    let workspace = with_workspace(&desktop, |workspace| Ok(workspace.clone()))?;
    tauri::async_runtime::spawn_blocking(move || workspace.query(&query, &drafts, match_case, sort))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn list_tags(
    drafts: HashMap<String, String>,
    window: tauri::WebviewWindow,
    desktop: State<'_, Desktop>,
) -> Result<Vec<tags::Count>> {
    main_window(&window)?;
    let workspace = with_workspace(&desktop, |workspace| Ok(workspace.clone()))?;
    tauri::async_runtime::spawn_blocking(move || {
        Ok(tags::catalog(workspace.search_documents(&drafts)?))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn list_aliases(
    window: tauri::WebviewWindow,
    desktop: State<'_, Desktop>,
) -> Result<Vec<aliases::Entry>> {
    main_window(&window)?;
    let workspace = with_workspace(&desktop, |workspace| Ok(workspace.clone()))?;
    tauri::async_runtime::spawn_blocking(move || workspace.alias_catalog())
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn alias_mentions(
    id: String,
    drafts: HashMap<String, String>,
    window: tauri::WebviewWindow,
    desktop: State<'_, Desktop>,
) -> Result<aliases::Mentions> {
    main_window(&window)?;
    let workspace = with_workspace(&desktop, |workspace| Ok(workspace.clone()))?;
    tauri::async_runtime::spawn_blocking(move || {
        let note = workspace.read(&id)?;
        let aliases = aliases::read(drafts.get(&id).unwrap_or(&note.text));
        if aliases.is_empty() {
            return Ok(aliases::Mentions::default());
        }
        Ok(aliases::mentions(
            &aliases,
            &id,
            workspace.search_documents(&drafts)?,
        ))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn read_note(id: String, desktop: State<'_, Desktop>) -> Result<Note> {
    with_workspace(&desktop, |ws| ws.read(&id))
}

#[tauri::command]
async fn save_note(
    id: String,
    text: String,
    revision: String,
    desktop: State<'_, Desktop>,
) -> Result<Note> {
    let _writer = desktop.vault_writes.read().await;
    with_workspace(&desktop, |ws| ws.save(&id, &text, &revision))
}

fn main_window(window: &tauri::WebviewWindow) -> Result<()> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("Open files from the workspace window.".into())
    }
}

const CONTEXT_ITEM_PREFIX: &str = "writeback-context-";

#[derive(Clone, serde::Serialize)]
struct ContextMenuChoice {
    request: u32,
    index: usize,
}

fn context_menu_choice(id: &str) -> Option<ContextMenuChoice> {
    let (request, index) = id.strip_prefix(CONTEXT_ITEM_PREFIX)?.split_once(':')?;
    Some(ContextMenuChoice {
        request: request.parse().ok()?,
        index: index.parse().ok()?,
    })
}

#[tauri::command]
async fn popup_context_menu(
    window: tauri::WebviewWindow,
    request: u32,
    items: Vec<Option<String>>,
    x: f64,
    y: f64,
    checked_index: Option<usize>,
) -> Result<()> {
    use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};

    main_window(&window)?;
    if !(0.0..=32768.0).contains(&x)
        || !(0.0..=32768.0).contains(&y)
        || items.len() > 24
        || !items.iter().any(Option::is_some)
        || checked_index.is_some_and(|index| !items.get(index).is_some_and(Option::is_some))
        || items.iter().flatten().any(|label| {
            label.trim().is_empty() || label.len() > 128 || label.chars().any(char::is_control)
        })
    {
        return Err("Invalid context menu.".into());
    }
    tauri::async_runtime::spawn_blocking(move || -> tauri::Result<()> {
        let menu = Menu::new(&window)?;
        for (index, label) in items.into_iter().enumerate() {
            if let Some(label) = label {
                let id = format!("{CONTEXT_ITEM_PREFIX}{request}:{index}");
                if checked_index == Some(index) {
                    menu.append(&CheckMenuItem::with_id(
                        &window,
                        id,
                        label,
                        true,
                        true,
                        None::<&str>,
                    )?)?;
                } else {
                    menu.append(&MenuItem::with_id(&window, id, label, true, None::<&str>)?)?;
                }
            } else {
                menu.append(&PredefinedMenuItem::separator(&window)?)?;
            }
        }
        window.popup_menu_at(&menu, tauri::LogicalPosition::new(x, y))
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())
}

#[tauri::command]
async fn read_vault_image(
    window: tauri::WebviewWindow,
    desktop: State<'_, Desktop>,
    note_id: String,
    path: String,
    wiki: Option<bool>,
) -> Result<tauri::ipc::Response> {
    main_window(&window)?;
    let (root, current, indexed_match) = with_workspace(&desktop, |workspace| {
        let root = workspace
            .folder()
            .ok_or("Open a vault to preview attachments.")?;
        let note = workspace.path(&note_id)?;
        if !note_id.starts_with("vault-") || !note.starts_with(root) {
            return Err("Open this note from the vault to preview its attachments.".into());
        }
        let indexed_match = if wiki.unwrap_or(false) && !path.contains('/') {
            workspace.vault_image_match(&path)
        } else {
            None
        };
        Ok((
            root.to_owned(),
            note.parent().unwrap_or(root).to_owned(),
            indexed_match,
        ))
    })?;
    tauri::async_runtime::spawn_blocking(move || {
        vault::read_image(&root, &current, &path, indexed_match).map(tauri::ipc::Response::new)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn open_web_link(window: tauri::WebviewWindow, url: String) -> Result<()> {
    main_window(&window)?;
    if url.len() > 4096 {
        return Err("The link is too long.".into());
    }
    let url = tauri::Url::parse(&url).map_err(|error| error.to_string())?;
    if !matches!(url.scheme(), "https" | "http")
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("Only HTTP and HTTPS links can be opened.".into());
    }
    // Launch a single validated URL through the platform browser handler,
    // without loading remote content into the privileged editor WebView.
    #[cfg(target_os = "macos")]
    let mut opener = std::process::Command::new("/usr/bin/open");
    #[cfg(target_os = "linux")]
    let mut opener = std::process::Command::new("xdg-open");
    #[cfg(target_os = "windows")]
    let mut opener = {
        let system = std::env::var_os("SystemRoot").ok_or("Windows system folder not found.")?;
        let mut command =
            std::process::Command::new(PathBuf::from(system).join("System32/rundll32.exe"));
        command.arg("url.dll,FileProtocolHandler");
        command
    };
    tauri::async_runtime::spawn_blocking(move || {
        let status = opener
            .arg(url.as_str())
            .status()
            .map_err(|error| error.to_string())?;
        if status.success() {
            Ok(())
        } else {
            Err("The default browser could not open the link.".into())
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

async fn desktop_file_action(
    window: tauri::WebviewWindow,
    resolve: impl FnOnce(&Workspace) -> Result<PathBuf> + Send + 'static,
    action: fn(&std::path::Path) -> Result<()>,
) -> Result<()> {
    main_window(&window)?;
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let path = with_workspace(&app.state::<Desktop>(), resolve)?;
        action(&path)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn open_file_in_default_app(window: tauri::WebviewWindow, id: String) -> Result<()> {
    desktop_file_action(window, move |ws| ws.desktop_file(&id), desktop_files::open).await
}

#[tauri::command]
async fn reveal_file_in_manager(window: tauri::WebviewWindow, id: String) -> Result<()> {
    desktop_file_action(
        window,
        move |ws| ws.desktop_file(&id),
        desktop_files::reveal,
    )
    .await
}

#[tauri::command]
async fn show_vault_trash(window: tauri::WebviewWindow, root: PathBuf) -> Result<()> {
    desktop_file_action(
        window,
        move |ws| ws.desktop_trash(&root),
        desktop_files::open,
    )
    .await
}

fn file_roots(
    app: &AppHandle,
    desktop: &Desktop,
    relative_to: Option<&str>,
) -> Result<(PathBuf, PathBuf, PathBuf)> {
    let home = app.path().home_dir().map_err(|e| e.to_string())?;
    let documents = app
        .path()
        .document_dir()
        .ok()
        .filter(|p| p.is_dir())
        .unwrap_or_else(|| home.clone());
    let ws = desktop.workspace.lock().map_err(|e| e.to_string())?;
    let current = relative_to
        .filter(|id| id.starts_with("file-") || id.starts_with("vault-"))
        .and_then(|id| ws.path(id).ok())
        .and_then(|path| path.parent().map(PathBuf::from));
    // Typed paths stay relative to the vault, whichever file is active.
    let base = ws
        .folder()
        .map(PathBuf::from)
        .or_else(|| current.clone())
        .unwrap_or(documents);
    let start = current.unwrap_or_else(|| base.clone());
    Ok((base, start, home))
}

#[tauri::command]
async fn open_local_file(
    window: tauri::WebviewWindow,
    desktop: State<'_, Desktop>,
    path: String,
    relative_to: Option<String>,
) -> Result<Note> {
    main_window(&window)?;
    let (base, _, home) = file_roots(window.app_handle(), &desktop, relative_to.as_deref())?;
    let path = local_files::resolve(&path, &base, &home);
    desktop
        .workspace
        .lock()
        .map_err(|e| e.to_string())?
        .open_file(&path)
}

#[tauri::command]
async fn list_local_folder(
    window: tauri::WebviewWindow,
    desktop: State<'_, Desktop>,
    path: String,
    relative_to: Option<String>,
) -> Result<local_files::Listing> {
    main_window(&window)?;
    let (base, _, home) = file_roots(window.app_handle(), &desktop, relative_to.as_deref())?;
    tauri::async_runtime::spawn_blocking(move || {
        let folder = local_files::resolve(&path, &base, &home);
        Ok(local_files::Listing {
            base: local_files::display(&base, &home),
            entries: local_files::list(&folder).map_err(|error| match error.kind() {
                std::io::ErrorKind::NotFound => "This folder does not exist.".to_owned(),
                _ => format!("Could not read this folder: {error}"),
            })?,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn browse_local_file(
    window: tauri::WebviewWindow,
    desktop: State<'_, Desktop>,
    relative_to: Option<String>,
) -> Result<Option<Note>> {
    main_window(&window)?;
    let (_, start, _) = file_roots(window.app_handle(), &desktop, relative_to.as_deref())?;
    let dialog = window
        .dialog()
        .file()
        .set_parent(&window)
        .set_directory(start);
    // An extension filter would hide supported names like Dockerfile.
    let choice = tauri::async_runtime::spawn_blocking(move || {
        dialog
            .set_title("Open Text or Source File")
            .blocking_pick_file()
    })
    .await
    .map_err(|e| e.to_string())?;
    let Some(choice) = choice else {
        return Ok(None);
    };
    let path = choice.into_path().map_err(|e| e.to_string())?;
    let mut ws = desktop.workspace.lock().map_err(|e| e.to_string())?;
    ws.open_file(&path).map(Some)
}

#[derive(serde::Serialize)]
struct OpenedFiles {
    notes: Vec<Note>,
    errors: Vec<String>,
}

#[tauri::command]
async fn pending_local_files(
    window: tauri::WebviewWindow,
    desktop: State<'_, Desktop>,
    pending: State<'_, PendingFiles>,
) -> Result<OpenedFiles> {
    main_window(&window)?;
    let paths = std::mem::take(&mut *pending.0.lock().map_err(|e| e.to_string())?);
    let mut ws = desktop.workspace.lock().map_err(|e| e.to_string())?;
    let mut result = OpenedFiles {
        notes: Vec::new(),
        errors: Vec::new(),
    };
    for path in paths {
        match ws.open_file(&path) {
            Ok(note) => result.notes.push(note),
            Err(error) => result.errors.push(format!("{}: {error}", path.display())),
        }
    }
    Ok(result)
}

fn receive_files(app: &AppHandle, paths: Vec<PathBuf>) {
    if let Some(queue) = app.try_state::<PendingFiles>() {
        if let Ok(mut pending) = queue.0.lock() {
            pending.extend(paths);
        }
    }
    show_workspace(app);
    let _ = app.emit_to("main", "local-files-opened", ());
}

fn show_workspace(app: &AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        if main.is_focused().unwrap_or(false) {
            return;
        }
        let _ = main.show();
        let _ = main.unminimize();
        let _ = main.set_focus();
    }
}

#[cfg(any(target_os = "windows", target_os = "linux"))]
fn argument_paths(
    args: impl IntoIterator<Item = std::ffi::OsString>,
    cwd: PathBuf,
) -> Vec<PathBuf> {
    args.into_iter()
        .skip(1)
        .filter(|a| !a.to_string_lossy().starts_with('-'))
        .filter_map(|arg| {
            if arg.to_string_lossy().starts_with("file:") {
                tauri::Url::parse(&arg.to_string_lossy())
                    .ok()?
                    .to_file_path()
                    .ok()
            } else {
                Some(cwd.join(arg))
            }
        })
        .collect()
}

#[tauri::command]
fn workspace_ready(window: tauri::WebviewWindow, desktop: State<'_, Desktop>) {
    if window.label() == "main" {
        desktop.workspace_ready.store(true, Ordering::Release);
    }
}

const QUIT_MENU_ITEM: &str = "writeback-quit";
const OPEN_MENU_ITEM: &str = "writeback-open-file";

#[cfg(target_os = "macos")]
fn workspace_menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem, MenuItemKind, PredefinedMenuItem};

    // The platform's predefined Quit can terminate outside the Tauri exit
    // callback (notably AppKit's terminate:). Replace stock Close Window too,
    // so Cmd+W routes through the workspace before AppKit can close it.
    let menu = Menu::default(app)?;
    let menus = menu.items()?;
    let action = |id: &str, title: &str, key: &str| {
        MenuItem::with_id(
            app,
            format!("writeback-action-{id}"),
            title,
            true,
            Some(key),
        )
    };
    if let Some(MenuItemKind::Submenu(submenu)) = menus.first() {
        submenu.insert(&action("settings", "Settings…", "CmdOrCtrl+Comma")?, 1)?;
        let items = submenu.items()?;
        if let Some(predefined_quit) = items.last() {
            submenu.remove(predefined_quit)?;
        }
        let quit = MenuItem::with_id(
            app,
            QUIT_MENU_ITEM,
            format!("Quit {}", app.package_info().name),
            true,
            Some("CmdOrCtrl+Q"),
        )?;
        submenu.append(&quit)?;
    }
    if let Some(MenuItemKind::Submenu(file)) = menus.get(1) {
        if let Some(close) = file.items()?.first() {
            file.remove(close)?;
        }
        file.append(&action("new-note", "New Note", "CmdOrCtrl+N")?)?;
        file.append(&action("new-board", "New Whiteboard", "CmdOrCtrl+Shift+N")?)?;
        file.append(&action("new-tab", "New Tab", "CmdOrCtrl+T")?)?;
        let open = MenuItem::with_id(
            app,
            OPEN_MENU_ITEM,
            "Open File…",
            true,
            Some("CmdOrCtrl+Shift+O"),
        )?;
        file.append(&action("open-file", "Find File…", "CmdOrCtrl+O")?)?;
        file.append(&open)?;
        file.append(&action(
            "open-vault",
            "Open Folder as Vault…",
            "CmdOrCtrl+Alt+O",
        )?)?;
        file.append(&action("quick-open", "Quick Open…", "CmdOrCtrl+P")?)?;
        file.append(&action("save", "Save Note", "CmdOrCtrl+S")?)?;
        file.append(&action("refresh", "Refresh Note", "CmdOrCtrl+R")?)?;
        file.append(&PredefinedMenuItem::separator(app)?)?;
        file.append(&action("close-tab", "Close Tab or Window", "CmdOrCtrl+W")?)?;
    }
    if let Some(MenuItemKind::Submenu(edit)) = menus.get(2) {
        edit.append(&PredefinedMenuItem::separator(app)?)?;
        edit.append(&action("find", "Find in Note…", "CmdOrCtrl+F")?)?;
        edit.append(&action(
            "search-all",
            "Search All Notes…",
            "CmdOrCtrl+Shift+F",
        )?)?;
        edit.append(&action("find-next", "Find Next", "CmdOrCtrl+G")?)?;
        edit.append(&action(
            "find-previous",
            "Find Previous",
            "CmdOrCtrl+Shift+G",
        )?)?;
    }
    if let Some(MenuItemKind::Submenu(view)) = menus.get(3) {
        view.append(&action("sidebar", "Toggle Sidebar", "CmdOrCtrl+B")?)?;
        view.append(&action(
            "file-tree",
            "Focus File Tree",
            "CmdOrCtrl+Shift+E",
        )?)?;
        view.append(&action(
            "focus-mode",
            "Toggle Focus Mode",
            "CmdOrCtrl+Alt+F",
        )?)?;
    }
    if let Some(MenuItemKind::Submenu(window)) = menus.get(4) {
        let items = window.items()?;
        // Tauri's default Window menu also ends in a separator and Close Window.
        for item in items.iter().rev().take(2) {
            window.remove(item)?;
        }
    }
    Ok(menu)
}

fn request_workspace_exit(app: &AppHandle) -> bool {
    app.state::<Desktop>()
        .workspace_ready
        .load(Ordering::Acquire)
        && app.emit_to("main", "workspace-exit-requested", ()).is_ok()
}

#[tauri::command]
fn finish_workspace_exit(window: tauri::WebviewWindow) {
    if window.label() == "main" {
        window.app_handle().exit(0);
    }
}

#[tauri::command]
async fn create_note(
    window: tauri::WebviewWindow,
    text: Option<String>,
    folder: Option<String>,
    name: Option<String>,
    default_folder: Option<String>,
    desktop: State<'_, Desktop>,
) -> Result<Note> {
    main_window(&window)?;
    let _writer = desktop.vault_writes.read().await;
    desktop
        .workspace
        .lock()
        .map_err(|error| error.to_string())?
        .create_note_in(
            text.as_deref().unwrap_or_default(),
            folder.as_deref(),
            name.as_deref(),
            default_folder.as_deref(),
        )
}

#[derive(serde::Deserialize)]
struct AttachmentPayload {
    root: PathBuf,
    name: String,
    #[serde(default)]
    folder: String,
}

fn attachment_root<'a>(
    workspace: &'a Workspace,
    expected: &std::path::Path,
) -> Result<&'a std::path::Path> {
    workspace
        .folder()
        .filter(|root| *root == expected)
        .ok_or_else(|| "The active vault changed before importing the attachment.".into())
}

fn unpack_file<T: serde::de::DeserializeOwned>(
    request: tauri::ipc::Request<'_>,
    limit: usize,
) -> Result<(T, Vec<u8>)> {
    // Raw IPC keeps file contents out of JSON. A small UTF-8 envelope precedes the bytes.
    let tauri::ipc::InvokeBody::Raw(body) = request.body() else {
        return Err("Missing attachment bytes.".into());
    };
    let Some(header) = body.get(..4) else {
        return Err("Missing attachment details.".into());
    };
    let size = u32::from_le_bytes(header.try_into().expect("four header bytes")) as usize;
    if size > 16 * 1024 || body.len() < 4 + size || body.len() - 4 - size > limit {
        return Err("The attachment is too large or invalid.".into());
    }
    let details = serde_json::from_slice(&body[4..4 + size]).map_err(|error| error.to_string())?;
    Ok((details, body[4 + size..].to_vec()))
}

#[derive(serde::Deserialize)]
struct EditablePayload {
    root: PathBuf,
    path: String,
    revision: String,
}

#[tauri::command]
async fn read_editable_file(
    window: tauri::WebviewWindow,
    root: PathBuf,
    path: String,
) -> Result<tauri::ipc::Response> {
    main_window(&window)?;
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let root = with_workspace(&app.state::<Desktop>(), |workspace| {
            Ok(attachment_root(workspace, &root)?.to_owned())
        })?;
        let (bytes, revision) = vault::read_editable_file(&root, &path)?;
        // Binary envelope: 64 ASCII hex characters followed by the file.
        let mut response = revision.into_bytes();
        response.extend_from_slice(&bytes);
        Ok(tauri::ipc::Response::new(response))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn save_editable_file(
    window: tauri::WebviewWindow,
    request: tauri::ipc::Request<'_>,
) -> Result<String> {
    main_window(&window)?;
    let (details, bytes) = unpack_file::<EditablePayload>(request, 8 * 1024 * 1024)?;
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let desktop = app.state::<Desktop>();
        let _writer = desktop.vault_writes.blocking_read();
        with_workspace(&desktop, |workspace| {
            vault::save_editable_file(
                attachment_root(workspace, &details.root)?,
                &details.path,
                &details.revision,
                &bytes,
            )
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn import_attachment(
    window: tauri::WebviewWindow,
    request: tauri::ipc::Request<'_>,
) -> Result<String> {
    main_window(&window)?;
    let (details, bytes) = unpack_file::<AttachmentPayload>(request, 32 * 1024 * 1024)?;
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let desktop = app.state::<Desktop>();
        let _writer = desktop.vault_writes.blocking_read();
        with_workspace(&desktop, |workspace| {
            vault::import_attachment(
                attachment_root(workspace, &details.root)?,
                &details.name,
                &bytes,
                &details.folder,
            )
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[derive(Default, serde::Serialize)]
struct ImportedAttachments {
    paths: Vec<String>,
    errors: Vec<String>,
}

async fn import_attachment_paths(
    window: tauri::WebviewWindow,
    root: PathBuf,
    paths: Vec<PathBuf>,
    names: Vec<String>,
    folder: Option<String>,
) -> Result<ImportedAttachments> {
    if names.len() != paths.len().min(16) {
        return Err("Provide a name for each attachment.".into());
    }
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let desktop = app.state::<Desktop>();
        let _writer = desktop.vault_writes.blocking_read();
        with_workspace(&desktop, |workspace| {
            let root = attachment_root(workspace, &root)?;
            let mut result = ImportedAttachments::default();
            if paths.len() > 16 {
                result
                    .errors
                    .push("Only the first 16 attachments were imported.".into());
            }
            for (path, name) in paths.into_iter().zip(names) {
                match vault::import_named_attachment_path(
                    root,
                    &path,
                    Some(&name),
                    folder.as_deref().unwrap_or_default(),
                ) {
                    Ok(path) => result.paths.push(path),
                    Err(error) => result.errors.push(format!(
                        "{}: {error}",
                        path.file_name().unwrap_or_default().to_string_lossy()
                    )),
                }
            }
            Ok(result)
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn import_dropped_attachments(
    window: tauri::WebviewWindow,
    root: PathBuf,
    token: String,
    names: Vec<String>,
    folder: Option<String>,
    desktop: State<'_, Desktop>,
) -> Result<ImportedAttachments> {
    main_window(&window)?;
    let paths = {
        let mut drop = desktop
            .attachment_drop
            .lock()
            .map_err(|error| error.to_string())?;
        if !drop
            .as_ref()
            .is_some_and(|drop| drop.token == token && drop.seen.elapsed().as_secs() < 600)
        {
            return Err("The file drop is no longer available.".into());
        }
        drop.take().expect("validated drop").paths
    };
    import_attachment_paths(window, root, paths, names, folder).await
}

#[derive(serde::Serialize)]
struct AttachmentSelection {
    token: String,
    names: Vec<String>,
}

fn attachment_names(paths: &[PathBuf]) -> Vec<String> {
    paths
        .iter()
        .take(16)
        .map(|path| {
            path.file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned()
        })
        .collect()
}

#[tauri::command]
async fn prepare_clipboard_attachments(
    window: tauri::WebviewWindow,
    desktop: State<'_, Desktop>,
) -> Result<Option<AttachmentSelection>> {
    main_window(&window)?;
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::{NSPasteboard, NSPasteboardTypeFileURL};
        if !window.is_focused().unwrap_or(false) {
            return Ok(None);
        }
        let (send, mut receive) = tauri::async_runtime::channel::<Vec<PathBuf>>(1);
        window
            .run_on_main_thread(move || {
                let paths = NSPasteboard::generalPasteboard()
                    .pasteboardItems()
                    .map(|items| {
                        (0..items.count().min(17))
                            .filter_map(|index| {
                                let value = items
                                    .objectAtIndex(index)
                                    .stringForType(unsafe { NSPasteboardTypeFileURL })?;
                                tauri::Url::parse(&value.to_string())
                                    .ok()?
                                    .to_file_path()
                                    .ok()
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                let _ = send.try_send(paths);
            })
            .map_err(|error| error.to_string())?;
        let paths = receive.recv().await.unwrap_or_default();
        if paths.is_empty() {
            return Ok(None);
        }
        let names = attachment_names(&paths);
        let token = uuid::Uuid::new_v4().to_string();
        *desktop
            .attachment_drop
            .lock()
            .map_err(|error| error.to_string())? = Some(AttachmentDrop {
            token: token.clone(),
            paths,
            seen: std::time::Instant::now(),
        });
        Ok(Some(AttachmentSelection { token, names }))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = desktop;
        Ok(None)
    }
}

#[tauri::command]
async fn list_vault_attachments(
    window: tauri::WebviewWindow,
    root: PathBuf,
    desktop: State<'_, Desktop>,
) -> Result<Vec<String>> {
    main_window(&window)?;
    let root = with_workspace(&desktop, |workspace| {
        Ok(attachment_root(workspace, &root)?.to_owned())
    })?;
    tauri::async_runtime::spawn_blocking(move || Ok(vault::index(&root, 0).attachments))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn read_vault_attachment(
    window: tauri::WebviewWindow,
    root: PathBuf,
    path: String,
    desktop: State<'_, Desktop>,
) -> Result<tauri::ipc::Response> {
    main_window(&window)?;
    let root = with_workspace(&desktop, |workspace| {
        Ok(attachment_root(workspace, &root)?.to_owned())
    })?;
    tauri::async_runtime::spawn_blocking(move || {
        vault::read_image(&root, &root, &format!("/{path}"), None).map(tauri::ipc::Response::new)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[derive(serde::Serialize)]
struct VaultCatalog {
    notes: Vec<Summary>,
    folders: Vec<String>,
    attachments: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    files: Vec<String>,
    #[serde(
        rename = "attachmentTimes",
        skip_serializing_if = "std::collections::HashMap::is_empty"
    )]
    attachment_times: std::collections::HashMap<String, vault::AttachmentTimes>,
    recovery: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    link_updates: Vec<workspace::LinkUpdate>,
    #[serde(skip_serializing_if = "Option::is_none")]
    link_warnings: Option<usize>,
}

#[derive(Default, serde::Deserialize)]
#[serde(rename_all = "kebab-case")]
enum TrashDestination {
    #[default]
    System,
    Vault,
}

#[derive(serde::Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
enum VaultAction {
    NewFolder {
        parent: String,
        name: String,
    },
    Relocate {
        path: String,
        parent: String,
        name: String,
        folder: bool,
        #[serde(default, rename = "updateLinks")]
        update_links: bool,
    },
    Archive {
        root: PathBuf,
        path: String,
        parent: String,
    },
    Remove {
        path: String,
        folder: bool,
        #[serde(default)]
        destination: TrashDestination,
    },
}

#[tauri::command]
async fn vault_catalog(window: tauri::WebviewWindow) -> Result<VaultCatalog> {
    main_window(&window)?;
    vault_catalog_after(window.app_handle().clone(), None).await
}

#[tauri::command]
async fn change_vault_tree(
    window: tauri::WebviewWindow,
    action: VaultAction,
) -> Result<VaultCatalog> {
    main_window(&window)?;
    vault_catalog_after(window.app_handle().clone(), Some(action)).await
}

async fn vault_catalog_after(app: AppHandle, action: Option<VaultAction>) -> Result<VaultCatalog> {
    tauri::async_runtime::spawn_blocking(move || {
        let desktop = app.state::<Desktop>();
        let _writer = action
            .is_some()
            .then(|| desktop.vault_writes.blocking_read());
        let mut workspace = desktop
            .workspace
            .lock()
            .map_err(|error| error.to_string())?;
        let root = workspace
            .folder()
            .ok_or("Open a vault folder first.")?
            .to_owned();
        vault::directory(&root, "")?;
        workspace.index_changed();
        let mut link_updates = Vec::new();
        let mut link_warnings = None;
        let recovery = match action {
            Some(VaultAction::NewFolder { parent, name }) => {
                vault::create_folder(&root, &parent, &name)?;
                None
            }
            Some(VaultAction::Relocate {
                path,
                parent,
                name,
                folder,
                update_links,
            }) => {
                let (updates, skipped) = workspace.relocate_vault_entry(
                    &root,
                    &path,
                    &parent,
                    &name,
                    folder,
                    update_links,
                )?;
                link_updates = updates;
                link_warnings = (skipped > 0).then_some(skipped);
                None
            }
            Some(VaultAction::Archive {
                root: expected,
                path,
                parent,
            }) => {
                if root != expected {
                    return Err("The active vault changed before archiving this file.".into());
                }
                let (updates, skipped) = workspace.archive_vault_file(&root, &path, &parent)?;
                link_updates = updates;
                link_warnings = (skipped > 0).then_some(skipped);
                None
            }
            Some(VaultAction::Remove {
                path,
                folder,
                destination,
            }) => match destination {
                TrashDestination::Vault => Some(vault::trash(&root, &path, folder)?),
                TrashDestination::System => {
                    vault::trash_system(&root, &path, folder)?;
                    None
                }
            },
            None => None,
        };
        drop(workspace);
        let mut catalog = scan_vault(&desktop, |workspace, folders| {
            if workspace.folder() != Some(root.as_path()) {
                return Err("The active vault changed.".into());
            }
            Ok(VaultCatalog {
                notes: workspace.list()?,
                folders,
                attachments: workspace.vault_attachments.clone(),
                files: workspace.vault_other_files.clone(),
                attachment_times: (*workspace.vault_attachment_times).clone(),
                recovery: None,
                link_updates: Vec::new(),
                link_warnings: None,
            })
        })?;
        catalog.recovery = recovery;
        catalog.link_updates = link_updates;
        catalog.link_warnings = link_warnings;
        Ok(catalog)
    })
    .await
    .map_err(|error| error.to_string())?
}

pub fn run() {
    #[cfg(any(target_os = "windows", target_os = "linux"))]
    let startup_files = argument_paths(
        std::env::args_os(),
        std::env::current_dir().unwrap_or_default(),
    );
    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
    let startup_files = Vec::new();
    // Launch Services can deliver documents before Tauri's setup callback.
    let builder = tauri::Builder::default()
        .manage(PendingFiles(Mutex::new(startup_files)))
        .manage(ai_copilot::CopilotState::default())
        .manage(sync_account::SyncAccount::default())
        .manage(sync_recovery::RecoveryGate::default())
        .manage(sync_remote::DownloadGate::default())
        .manage(sync_preview::SyncGate::default());
    #[cfg(target_os = "macos")]
    let builder = builder.menu(workspace_menu);
    #[cfg(any(target_os = "windows", target_os = "linux"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
        receive_files(
            app,
            argument_paths(args.into_iter().map(Into::into), cwd.into()),
        );
    }));
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .on_menu_event(|app, event| {
            if let Some(choice) = context_menu_choice(event.id().as_ref()) {
                let _ = app.emit_to("main", "context-menu-choice", choice);
            } else if event.id() == QUIT_MENU_ITEM && !request_workspace_exit(app) {
                app.exit(0);
            } else if event.id() == OPEN_MENU_ITEM {
                show_workspace(app);
                let _ = app.emit_to("main", "browse-file-requested", ());
            } else if let Some(command) = event.id().as_ref().strip_prefix("writeback-action-") {
                show_workspace(app);
                let _ = app.emit_to("main", "workspace-shortcut", command);
            }
        })
        .setup(move |app| {
            #[cfg(target_os = "macos")]
            if let Some(main) = app.get_webview_window("main") {
                chrome::apply(&main)?;
            }
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            if let Some(main) = app.get_webview_window("main") {
                pen::watch(&main)?;
            }
            let data = app.path().app_local_data_dir()?;
            let workspace = Workspace::load(&data).map_err(std::io::Error::other)?;
            let vault_watcher = start_vault_watch(app.handle(), workspace.folder());
            app.manage(Desktop {
                vault_writes: tokio::sync::RwLock::new(()),
                workspace: Mutex::new(workspace),
                vault_scan: Mutex::new(()),
                vault_watcher: Mutex::new(vault_watcher),
                workspace_ready: AtomicBool::new(false),
                attachment_drop: Mutex::new(None),
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop {
                    paths,
                    position,
                }) = event
                {
                    let token = uuid::Uuid::new_v4().to_string();
                    let desktop = window.state::<Desktop>();
                    if let Ok(mut drop) = desktop.attachment_drop.lock() {
                        *drop = Some(AttachmentDrop {
                            token: token.clone(),
                            paths: paths.iter().take(17).cloned().collect(),
                            seen: std::time::Instant::now(),
                        });
                    }
                    // Wry hands through NSView points and GTK widget coordinates,
                    // which are already logical pixels. Windows uses DOM drops.
                    let _ = window.emit(
                        "attachment-drop",
                        serde_json::json!({"token": token, "x": position.x, "y": position.y, "names": attachment_names(paths)}),
                    );
                }
                #[cfg(target_os = "macos")]
                if matches!(
                    event,
                    tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Focused(true)
                ) {
                    if let Some(main) = window.app_handle().get_webview_window("main") {
                        let _ = chrome::realign(&main);
                    }
                }
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    if cfg!(target_os = "macos") {
                        #[cfg(target_os = "macos")]
                        youtube::close_on_hide(window);
                        let _ = window.hide();
                    } else if !request_workspace_exit(window.app_handle()) {
                        window.app_handle().exit(0);
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            sync_preview::sync_control,
            sync_account::sync_account_status,
            sync_account::sync_account_sign_in,
            sync_account::sync_account_cancel,
            sync_account::sync_account_sign_out,
            sync_remote::sync_list_vaults,
            sync_remote::sync_pick_download_parent,
            sync_remote::sync_download_copy,
            sync_remote::sync_cancel_download,
            sync_desktop::account_replication_supported,
            sync_desktop::account_sync_enrolled,
            sync_desktop::account_sync_tick,
            sync_desktop::account_sync_enroll_upload,
            sync_encrypted_desktop::encrypted_sync_expected,
            sync_encrypted_desktop::encrypted_sync_supported,
            sync_encrypted_desktop::encrypted_sync_status,
            sync_encrypted_desktop::encrypted_sync_vaults,
            sync_encrypted_desktop::encrypted_sync_create_or_resume,
            sync_encrypted_desktop::encrypted_sync_recover,
            sync_encrypted_desktop::encrypted_sync_reveal_recovery_code,
            sync_encrypted_desktop::encrypted_sync_resolve_note_conflict,
            sync_recovery::account_sync_recovery_deleted,
            sync_recovery::account_sync_recovery_history,
            sync_recovery::account_sync_recovery_preview,
            sync_recovery::account_sync_recovery_restore,
            ai_consent::ai_configure,
            ai_consent::ai_allow_test,
            ai_http::ai_http_complete,
            ai_keys::ai_key_status,
            ai_keys::ai_key_save,
            ai_keys::ai_key_remove,
            ai_copilot::copilot_status,
            ai_copilot::copilot_resume,
            ai_copilot::copilot_reconnect,
            ai_copilot::copilot_sign_in_start,
            ai_copilot::copilot_sign_in_finish,
            ai_copilot::copilot_sign_out,
            ai_copilot::copilot_stop,
            ai_copilot::copilot_complete,
            list_notes,
            vault_catalog,
            change_vault_tree,
            get_workspace,
            choose_workspace,
            open_enrolled_workspace,
            known_vaults,
            open_known_workspace,
            use_preview_workspace,
            search_notes,
            query_notes,
            list_tags,
            list_aliases,
            alias_mentions,
            read_note,
            save_note,
            open_local_file,
            open_web_link,
            open_file_in_default_app,
            reveal_file_in_manager,
            show_vault_trash,
            read_vault_image,
            popup_context_menu,
            youtube::youtube_available,
            youtube::show_youtube,
            youtube::position_youtube,
            youtube::close_youtube,
            import_attachment,
            import_dropped_attachments,
            prepare_clipboard_attachments,
            read_vault_attachment,
            read_editable_file,
            save_editable_file,
            list_vault_attachments,
            list_local_folder,
            browse_local_file,
            pending_local_files,
            workspace_ready,
            finish_workspace_exit,
            create_note
        ])
        .build(tauri::generate_context!())
        .expect("failed to launch Writeback")
        .run(|app, event| match event {
            tauri::RunEvent::Exit => app.state::<ai_copilot::CopilotState>().shutdown(),
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Opened { urls } => {
                let paths: Vec<_> = urls
                    .into_iter()
                    .filter_map(|url| url.to_file_path().ok())
                    .collect();
                if !paths.is_empty() {
                    receive_files(app, paths);
                }
            }
            // Native quit gestures have no explicit exit code. The bridge's
            // successful save-and-exit command uses code 0 and is not intercepted.
            tauri::RunEvent::ExitRequested {
                code: None, api, ..
            } => {
                if request_workspace_exit(app) {
                    api.prevent_exit();
                }
            }
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
            _ => {}
        });
}
