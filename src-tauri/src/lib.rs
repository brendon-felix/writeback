#[cfg(target_os = "macos")]
mod chrome;
mod focus;
mod workspace;

use focus::ExternalFocus;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex,
};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
use workspace::{Note, Summary, Workspace};

struct Desktop {
    workspace: Mutex<Workspace>,
    capture_return: Mutex<FocusReturn>,
    shortcut_registered: AtomicBool,
    workspace_ready: AtomicBool,
}

#[derive(Default)]
struct FocusReturn {
    main: bool,
    external: ExternalFocus,
}

type Result<T> = std::result::Result<T, String>;

fn with_workspace<T>(
    desktop: State<'_, Desktop>,
    f: impl FnOnce(&Workspace) -> Result<T>,
) -> Result<T> {
    let workspace = desktop
        .workspace
        .lock()
        .map_err(|_| "The workspace is busy.".to_string())?;
    f(&workspace)
}

#[tauri::command]
async fn list_notes(desktop: State<'_, Desktop>) -> Result<Vec<Summary>> {
    with_workspace(desktop, Workspace::list)
}

#[tauri::command]
async fn read_note(id: String, desktop: State<'_, Desktop>) -> Result<Note> {
    with_workspace(desktop, |ws| ws.read(&id))
}

#[tauri::command]
async fn save_note(
    id: String,
    text: String,
    revision: String,
    desktop: State<'_, Desktop>,
) -> Result<Note> {
    with_workspace(desktop, |ws| ws.save(&id, &text, &revision))
}

#[tauri::command]
fn workspace_ready(window: tauri::WebviewWindow, desktop: State<'_, Desktop>) {
    if window.label() == "main" {
        desktop.workspace_ready.store(true, Ordering::Release);
    }
}

const QUIT_MENU_ITEM: &str = "writeback-quit";

#[cfg(target_os = "macos")]
fn workspace_menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem, MenuItemKind};

    // The platform's predefined Quit can terminate outside the Tauri exit
    // callback (notably AppKit's terminate:). Keep the other stock items.
    let menu = Menu::default(app)?;
    if let Some(MenuItemKind::Submenu(submenu)) = menu.items()?.first() {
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
fn has_capture_shortcut(desktop: State<'_, Desktop>) -> bool {
    desktop.shortcut_registered.load(Ordering::Relaxed)
}

fn show_capture(app: &AppHandle) -> Result<()> {
    let window = app
        .get_webview_window("capture")
        .ok_or_else(|| "Capture window is unavailable.".to_string())?;
    if !window.is_visible().unwrap_or(false) {
        let desktop = app.state::<Desktop>();
        let mut restore = desktop.capture_return.lock().map_err(|e| e.to_string())?;
        *restore = FocusReturn {
            main: app
                .get_webview_window("main")
                .is_some_and(|w| w.is_focused().unwrap_or(false)),
            external: ExternalFocus::remember(),
        };
    }
    window.show().map_err(|e| e.to_string())?;
    window.set_focus().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn open_capture(app: AppHandle) -> Result<()> {
    show_capture(&app)
}

fn dismiss_capture(app: &AppHandle) -> Result<()> {
    let window = app
        .get_webview_window("capture")
        .ok_or_else(|| "Capture window is unavailable.".to_string())?;
    let desktop = app.state::<Desktop>();
    let restore = {
        let mut restore = desktop.capture_return.lock().map_err(|e| e.to_string())?;
        std::mem::take(&mut *restore)
    };
    let was_focused = window.is_focused().unwrap_or(false);
    window.hide().map_err(|e| e.to_string())?;
    if was_focused {
        if restore.main {
            if let Some(main) = app.get_webview_window("main") {
                let _ = main.set_focus();
            }
        } else {
            restore.external.restore();
        }
    }
    Ok(())
}

#[tauri::command]
fn close_capture(app: AppHandle) -> Result<()> {
    dismiss_capture(&app)
}

#[tauri::command]
async fn save_capture(text: String, desktop: State<'_, Desktop>, app: AppHandle) -> Result<Note> {
    let note = with_workspace(desktop, |ws| ws.capture(&text))?;
    // Saving succeeded; a UI refresh failure must not prompt a duplicate capture.
    let _ = app.emit_to("main", "capture-saved", &note.summary);
    Ok(note)
}

pub fn run() {
    let modifiers = if cfg!(target_os = "macos") {
        Modifiers::SUPER
    } else {
        Modifiers::CONTROL
    };
    let capture_shortcut = Shortcut::new(Some(modifiers | Modifiers::SHIFT), Code::Space);
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.menu(workspace_menu);
    builder
        .on_menu_event(|app, event| {
            if event.id() == QUIT_MENU_ITEM && !request_workspace_exit(app) {
                app.exit(0);
            }
        })
        .setup(move |app| {
            #[cfg(target_os = "macos")]
            if let Some(main) = app.get_webview_window("main") {
                chrome::apply(&main, 29.0)?;
            }
            let root = app.path().app_local_data_dir()?.join("Preview workspace");
            let workspace = Workspace::open(root).map_err(std::io::Error::other)?;
            let window =
                WebviewWindowBuilder::new(app, "capture", WebviewUrl::App("index.html".into()))
                    .title("Catch a thought — Writeback")
                    .inner_size(520.0, 318.0)
                    .min_inner_size(420.0, 270.0)
                    .center()
                    .visible(false)
                    .focused(false)
                    .always_on_top(true)
                    .skip_taskbar(true)
                    .build()?;
            app.manage(Desktop {
                workspace: Mutex::new(workspace),
                capture_return: Mutex::new(FocusReturn::default()),
                shortcut_registered: AtomicBool::new(false),
                workspace_ready: AtomicBool::new(false),
            });
            let x11_or_other = !cfg!(target_os = "linux")
                || (std::env::var_os("DISPLAY").is_some()
                    && std::env::var("XDG_SESSION_TYPE").as_deref() != Ok("wayland")
                    && std::env::var_os("WAYLAND_DISPLAY").is_none());
            if x11_or_other
                && app
                    .handle()
                    .plugin(tauri_plugin_global_shortcut::Builder::new().build())
                    .is_ok()
            {
                let registered = app
                    .global_shortcut()
                    .on_shortcut(capture_shortcut, |app, _, event| {
                        if event.state() == ShortcutState::Pressed {
                            let on_main = app.clone();
                            let _ = app.run_on_main_thread(move || {
                                let _ = show_capture(&on_main);
                            });
                        }
                    })
                    .is_ok();
                app.state::<Desktop>()
                    .shortcut_registered
                    .store(registered, Ordering::Relaxed);
            }
            let app = app.handle().clone();
            window.on_window_event(move |event| {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = dismiss_capture(&app);
                }
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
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
                        let _ = window.hide();
                    } else if !request_workspace_exit(window.app_handle()) {
                        window.app_handle().exit(0);
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            list_notes,
            read_note,
            save_note,
            workspace_ready,
            finish_workspace_exit,
            has_capture_shortcut,
            open_capture,
            close_capture,
            save_capture
        ])
        .build(tauri::generate_context!())
        .expect("failed to launch Writeback")
        .run(|app, event| match event {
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
