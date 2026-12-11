use serde::Deserialize;
use tauri::{Manager, WebviewWindow};

#[derive(Clone, Copy, Deserialize)]
#[cfg_attr(
    not(any(target_os = "macos", target_os = "linux", target_os = "windows")),
    allow(dead_code)
)]
pub(crate) struct Bounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

fn player_url(video: &str, start: u32) -> Option<String> {
    if video.len() != 11
        || !video
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        || start > 604_800
    {
        return None;
    }
    Some(format!(
        "https://www.youtube.com/embed/{video}?playsinline=1&autoplay=0&start={start}"
    ))
}

#[tauri::command]
pub(crate) fn youtube_available(window: WebviewWindow) -> bool {
    cfg!(any(
        target_os = "macos",
        target_os = "linux",
        target_os = "windows"
    )) && window.label() == "main"
}

#[tauri::command]
pub(crate) async fn show_youtube(
    window: WebviewWindow,
    token: u32,
    video: String,
    start: u32,
    bounds: Bounds,
) -> Result<(), String> {
    if !youtube_available(window.clone()) {
        return Err("Inline YouTube is unavailable on this platform.".into());
    }
    let url = player_url(&video, start).ok_or("Invalid YouTube video or start time.")?;
    let identity = window.config().identifier.to_ascii_lowercase();
    #[cfg(target_os = "macos")]
    {
        let (send, mut receive) = tauri::async_runtime::channel(1);
        window
            .with_webview(move |webview| {
                let _ = send.try_send(mac::show(webview.inner(), token, bounds, &url, &identity));
            })
            .map_err(|error| error.to_string())?;
        receive
            .recv()
            .await
            .ok_or_else(|| "Could not open the YouTube player.".to_owned())?
    }
    #[cfg(any(target_os = "linux", target_os = "windows"))]
    {
        let (send, mut receive) = tauri::async_runtime::channel(1);
        let parent = window.clone();
        window
            .with_webview(move |webview| {
                let _ = send.try_send(desktop::show(
                    &parent, webview, token, bounds, &url, &identity,
                ));
            })
            .map_err(|error| error.to_string())?;
        receive
            .recv()
            .await
            .ok_or_else(|| "Could not open the YouTube player.".to_owned())?
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        let _ = (token, bounds, url, identity);
        Err("Inline YouTube is unavailable on this platform.".into())
    }
}

#[tauri::command]
pub(crate) fn position_youtube(
    window: WebviewWindow,
    token: u32,
    bounds: Option<Bounds>,
) -> Result<(), String> {
    if !youtube_available(window.clone()) {
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    window
        .with_webview(move |webview| mac::position(webview.inner(), token, bounds))
        .map_err(|error| error.to_string())?;
    #[cfg(any(target_os = "linux", target_os = "windows"))]
    {
        let parent = window.clone();
        window
            .with_webview(move |webview| desktop::position(&parent, webview, token, bounds))
            .map_err(|error| error.to_string())?;
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    let _ = (token, bounds);
    Ok(())
}

#[tauri::command]
pub(crate) fn close_youtube(window: WebviewWindow, token: u32) -> Result<(), String> {
    if !youtube_available(window.clone()) {
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    window
        .with_webview(move |_| mac::close(Some(token)))
        .map_err(|error| error.to_string())?;
    #[cfg(any(target_os = "linux", target_os = "windows"))]
    window
        .with_webview(move |_| desktop::close(Some(token)))
        .map_err(|error| error.to_string())?;
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    let _ = token;
    Ok(())
}

#[cfg(target_os = "macos")]
pub(crate) fn close_on_hide(window: &tauri::Window) {
    let _ = window.run_on_main_thread(|| mac::close(None));
}

#[cfg(any(target_os = "linux", target_os = "windows"))]
#[path = "youtube_desktop.rs"]
mod desktop;

#[cfg(target_os = "macos")]
mod mac {
    use super::Bounds;
    use block2::DynBlock;
    use objc2::{
        define_class,
        rc::Retained,
        runtime::{NSObjectProtocol, ProtocolObject},
        MainThreadMarker, MainThreadOnly,
    };
    use objc2_foundation::{
        NSMutableURLRequest, NSObject, NSPoint, NSRect, NSSize, NSString, NSURL,
    };
    use objc2_web_kit::{
        WKAudiovisualMediaTypes, WKNavigationAction, WKNavigationActionPolicy,
        WKNavigationDelegate, WKWebView, WKWebViewConfiguration, WKWebsiteDataStore,
    };
    use std::{cell::RefCell, ffi::c_void};

    define_class!(
        #[unsafe(super(NSObject))]
        #[thread_kind = objc2::MainThreadOnly]
        #[name = "WritebackYouTubeNavigation"]
        struct Navigation;

        unsafe impl NSObjectProtocol for Navigation {}
        unsafe impl WKNavigationDelegate for Navigation {
            #[unsafe(method(webView:decidePolicyForNavigationAction:decisionHandler:))]
            fn decide(
                &self,
                _: &WKWebView,
                action: &WKNavigationAction,
                decision: &DynBlock<dyn Fn(WKNavigationActionPolicy)>,
            ) {
                // Reject new windows and restrict navigations to the official player.
                let allowed = unsafe {
                    action.targetFrame().is_some_and(|frame| {
                        action
                            .request()
                            .URL()
                            .and_then(|url| url.absoluteString())
                            .is_some_and(|url| {
                                let url = url.to_string();
                                if frame.isMainFrame() {
                                    url.starts_with("https://www.youtube.com/embed/")
                                } else {
                                    url == "about:blank" || url.starts_with("https://")
                                }
                            })
                    })
                };
                decision.call((if allowed {
                    WKNavigationActionPolicy::Allow
                } else {
                    WKNavigationActionPolicy::Cancel
                },));
            }
        }
    );

    struct Player {
        token: u32,
        view: Retained<WKWebView>,
        _delegate: Retained<Navigation>,
    }

    thread_local! {
        static PLAYER: RefCell<Option<Player>> = const { RefCell::new(None) };
    }

    // CSS viewport coordinates are AppKit points in the unzoomed main WebView.
    fn frame(parent: &WKWebView, bounds: Bounds) -> Option<NSRect> {
        let visible = parent.bounds();
        let Bounds {
            x,
            y,
            width,
            height,
        } = bounds;
        if ![x, y, width, height].iter().all(|value| value.is_finite())
            || width < 200.0
            || height < 200.0
            || x < 0.0
            || y < 0.0
            || x + width > visible.size.width + 0.5
            || y + height > visible.size.height + 0.5
        {
            return None;
        }
        let top = if parent.isFlipped() {
            y
        } else {
            visible.size.height - y - height
        };
        let container = unsafe { parent.superview() }?;
        Some(parent.convertRect_toView(
            NSRect::new(NSPoint::new(x, top), NSSize::new(width, height)),
            Some(&container),
        ))
    }

    pub(super) fn show(
        parent: *mut c_void,
        token: u32,
        bounds: Bounds,
        url: &str,
        identity: &str,
    ) -> Result<(), String> {
        let mtm = MainThreadMarker::new().ok_or("YouTube must open on the UI thread.")?;
        // Tauri passes its live WKWebView on the main thread. The new view is
        // plain WebKit: no Tauri initialization scripts, IPC or app storage.
        let parent = unsafe { &*parent.cast::<WKWebView>() };
        let rect =
            frame(parent, bounds).ok_or("Scroll the full player into view before loading it.")?;
        let url = NSURL::URLWithString(&NSString::from_str(url)).ok_or("Invalid player URL.")?;
        let request = NSMutableURLRequest::requestWithURL(&url);
        request.setValue_forHTTPHeaderField(
            Some(&NSString::from_str(&format!("https://{identity}/"))),
            &NSString::from_str("Referer"),
        );
        close(None);
        let delegate: Retained<Navigation> =
            unsafe { objc2::msg_send![Navigation::alloc(mtm), init] };
        let view = unsafe {
            let config = WKWebViewConfiguration::new(mtm);
            config.setWebsiteDataStore(&WKWebsiteDataStore::nonPersistentDataStore(mtm));
            config.setMediaTypesRequiringUserActionForPlayback(WKAudiovisualMediaTypes::All);
            let view = WKWebView::initWithFrame_configuration(WKWebView::alloc(mtm), rect, &config);
            view.setNavigationDelegate(Some(ProtocolObject::from_ref(&*delegate)));
            // Sibling placement keeps the player in AppKit's accessibility
            // tree instead of burying it in the editor WebView's DOM tree.
            parent
                .superview()
                .ok_or("Player container unavailable.")?
                .addSubview_positioned_relativeTo(
                    &view,
                    objc2_app_kit::NSWindowOrderingMode::Above,
                    Some(parent),
                );
            view.loadRequest(&request);
            view
        };
        PLAYER.with_borrow_mut(|current| {
            *current = Some(Player {
                token,
                view,
                _delegate: delegate,
            })
        });
        Ok(())
    }

    pub(super) fn position(parent: *mut c_void, token: u32, bounds: Option<Bounds>) {
        let parent = unsafe { &*parent.cast::<WKWebView>() };
        PLAYER.with_borrow(|current| {
            let Some(player) = current.as_ref().filter(|player| player.token == token) else {
                return;
            };
            let rect = bounds.and_then(|bounds| frame(parent, bounds));
            player.view.setHidden(rect.is_none());
            if let Some(rect) = rect {
                player.view.setFrame(rect);
            }
            unsafe {
                player
                    .view
                    .setAllMediaPlaybackSuspended_completionHandler(rect.is_none(), None)
            };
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
            unsafe {
                player.view.setNavigationDelegate(None);
                player
                    .view
                    .setAllMediaPlaybackSuspended_completionHandler(true, None);
                player.view.stopLoading();
            }
            player.view.removeFromSuperview();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_only_canonical_embed_requests() {
        assert_eq!(
            player_url("M7lc1UVf-VE", 72).as_deref(),
            Some("https://www.youtube.com/embed/M7lc1UVf-VE?playsinline=1&autoplay=0&start=72")
        );
        for id in ["M7lc1UVf-VE?", "example.com", "日本語abc", "../abcdefghi"] {
            assert!(player_url(id, 0).is_none());
        }
        assert!(player_url("M7lc1UVf-VE", 604_801).is_none());
    }
}
