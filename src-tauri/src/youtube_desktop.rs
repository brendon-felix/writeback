use super::Bounds;
#[cfg(target_os = "linux")]
use gtk::prelude::*;
use std::cell::RefCell;
use tauri::{webview::PlatformWebview, WebviewWindow};
use wry::{
    dpi::{LogicalPosition, LogicalSize},
    NewWindowResponse, PermissionResponse, Rect, WebView, WebViewBuilder,
};

struct Player {
    token: u32,
    view: WebView,
    visible: bool,
    #[cfg(target_os = "windows")]
    _profile: tempfile::TempDir,
    #[cfg(target_os = "linux")]
    layer: gtk::Fixed,
}

thread_local! {
    static PLAYER: RefCell<Option<Player>> = const { RefCell::new(None) };
}

fn rect(window: &WebviewWindow, parent: &PlatformWebview, bounds: Bounds) -> Option<Rect> {
    #[cfg(target_os = "linux")]
    let (width, height) = {
        let _ = window;
        let editor = parent.inner();
        (
            f64::from(editor.allocated_width()),
            f64::from(editor.allocated_height()),
        )
    };
    #[cfg(target_os = "windows")]
    let (width, height) = {
        let _ = parent;
        let size = window
            .inner_size()
            .ok()?
            .to_logical::<f64>(window.scale_factor().ok()?);
        (size.width, size.height)
    };
    let Bounds {
        x,
        y,
        width: w,
        height: h,
    } = bounds;
    if ![x, y, w, h].iter().all(|value| value.is_finite())
        || x < 0.0
        || y < 0.0
        || w < 200.0
        || h < 200.0
        || x + w > width + 0.5
        || y + h > height + 0.5
    {
        return None;
    }
    Some(Rect {
        position: LogicalPosition::new(x, y).into(),
        size: LogicalSize::new(w, h).into(),
    })
}

pub(super) fn show(
    window: &WebviewWindow,
    parent: PlatformWebview,
    token: u32,
    bounds: Bounds,
    url: &str,
    identity: &str,
) -> Result<(), String> {
    let bounds = rect(window, &parent, bounds)
        .ok_or("Scroll the full player into view before loading it.")?;
    let referrer = format!("https://{identity}/");
    close(None);
    // Build directly with Wry, not a Tauri WebviewBuilder: no IPC bridge,
    // application protocol handlers, editor cookies, or initialization scripts.
    // WebView2 can reject different browser options when environments
    // share a user data folder. Give this incognito controller its own.
    #[cfg(target_os = "windows")]
    let profile = tempfile::Builder::new()
        .prefix("writeback-youtube-")
        .tempdir()
        .map_err(|error| error.to_string())?;
    #[cfg(target_os = "windows")]
    let mut context = wry::WebContext::new(Some(profile.path().to_owned()));
    #[cfg(target_os = "windows")]
    let builder = WebViewBuilder::new_with_web_context(&mut context);
    #[cfg(target_os = "linux")]
    let builder = WebViewBuilder::new();
    let builder = builder
        .with_incognito(true)
        .with_devtools(false)
        .with_focused(false)
        .with_hotkeys_zoom(false)
        .with_autoplay(false)
        .with_bounds(bounds)
        .with_navigation_handler(|url| url.starts_with("https://www.youtube.com/embed/"))
        .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
        .with_permission_handler(|_| PermissionResponse::Deny)
        .with_download_started_handler(|_, _| false);
    #[cfg(target_os = "windows")]
    let player = {
        use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
        use windows::{
            core::{w, HSTRING},
            Win32::UI::WindowsAndMessaging::{
                SetWindowPos, HWND_TOP, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
            },
        };
        use wry::{WebViewBuilderExtWindows, WebViewExtWindows};
        let view = builder
            .with_browser_accelerator_keys(false)
            .build_as_child(window)
            .map_err(|error| error.to_string())?;
        // Put the child above the editor sibling without taking keyboard focus.
        unsafe {
            SetWindowPos(
                view.hwnd(),
                Some(HWND_TOP),
                0,
                0,
                0,
                0,
                SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE,
            )
        }
        .map_err(|error| error.to_string())?;
        // WebView2's custom request headers do not establish the Chromium
        // document referrer; YouTube rejects that navigation with Error 153.
        // Set the actual navigation referrer via the native COM API. This
        // does not activate a debugging port or expose anything to the page.
        let navigation = HSTRING::from(
            serde_json::json!({
                "url": url,
                "referrer": referrer,
                "referrerPolicy": "strictOriginWhenCrossOrigin",
            })
            .to_string(),
        );
        unsafe {
            view.webview().CallDevToolsProtocolMethod(
                w!("Page.navigate"),
                &navigation,
                &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(()))),
            )
        }
        .map_err(|error| error.to_string())?;
        Player {
            token,
            view,
            visible: true,
            _profile: profile,
        }
    };
    #[cfg(target_os = "linux")]
    let player = {
        use wry::{
            http::{header::REFERER, HeaderMap, HeaderValue},
            WebViewBuilderExtUnix,
        };
        let mut headers = HeaderMap::new();
        headers.insert(
            REFERER,
            HeaderValue::from_str(&referrer).map_err(|error| error.to_string())?,
        );
        let builder = builder.with_url_and_headers(url, headers);
        let editor = parent.inner();
        let previous = editor.parent().ok_or("Editor container unavailable.")?;
        let overlay = if let Some(overlay) = previous.downcast_ref::<gtk::Overlay>() {
            overlay.clone()
        } else {
            let container = previous
                .downcast::<gtk::Box>()
                .map_err(|_| "Unexpected editor container.")?;
            let overlay = gtk::Overlay::new();
            container.remove(&editor);
            overlay.add(&editor);
            container.pack_start(&overlay, true, true, 0);
            overlay.show();
            overlay
        };
        let layer = gtk::Fixed::new();
        overlay.add_overlay(&layer);
        // Forward events outside the child WebView to the editor below.
        overlay.set_overlay_pass_through(&layer, true);
        let view = match builder.build_gtk(&layer) {
            Ok(view) => view,
            Err(error) => {
                overlay.remove(&layer);
                return Err(error.to_string());
            }
        };
        layer.show();
        Player {
            token,
            view,
            layer,
            visible: true,
        }
    };
    PLAYER.with_borrow_mut(|current| *current = Some(player));
    Ok(())
}

pub(super) fn position(
    window: &WebviewWindow,
    parent: PlatformWebview,
    token: u32,
    bounds: Option<Bounds>,
) {
    let bounds = bounds.and_then(|bounds| rect(window, &parent, bounds));
    PLAYER.with_borrow_mut(|current| {
        let Some(player) = current.as_mut().filter(|player| player.token == token) else {
            return;
        };
        let visible = bounds.is_some_and(|bounds| player.view.set_bounds(bounds).is_ok());
        if visible != player.visible {
            if !visible {
                let _ = player.view.evaluate_script(
                    "document.querySelectorAll('video,audio').forEach(media => media.pause())",
                );
            }
            let _ = player.view.set_visible(visible);
            player.visible = visible;
        }
    });
}

pub(super) fn close(token: Option<u32>) {
    let old = PLAYER.with_borrow_mut(|current| {
        if token.is_none()
            || current
                .as_ref()
                .is_some_and(|player| Some(player.token) == token)
        {
            current.take()
        } else {
            None
        }
    });
    if let Some(player) = old {
        drop(player.view);
        #[cfg(target_os = "linux")]
        if let Some(overlay) = player.layer.parent().and_downcast::<gtk::Overlay>() {
            overlay.remove(&player.layer);
        }
    }
}
