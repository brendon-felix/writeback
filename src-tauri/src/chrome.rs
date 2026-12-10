use objc2_app_kit::{
    NSColor, NSWindow, NSWindowButton, NSWindowStyleMask, NSWindowTitleVisibility,
};
use objc2_quartz_core::kCACornerCurveContinuous;
use tauri::WebviewWindow;

// Same shell geometry as Subthread: a clear native frame, continuous 29pt
// content corners, and real AppKit traffic lights (not drawn in CSS).
pub fn apply(window: &WebviewWindow, radius: f64) -> tauri::Result<()> {
    let window = window.clone();
    window.clone().run_on_main_thread(move || {
        let Ok(pointer) = window.ns_window() else {
            return;
        };
        // SAFETY: Tauri owns this NSWindow while the WebviewWindow handle is
        // live. AppKit and its layer hierarchy are accessed on the UI thread.
        let native = unsafe { &*pointer.cast::<NSWindow>() };
        let desired = native.styleMask()
            | NSWindowStyleMask::FullSizeContentView
            | NSWindowStyleMask::Titled
            | NSWindowStyleMask::Closable
            | NSWindowStyleMask::Miniaturizable
            | NSWindowStyleMask::Resizable;
        if desired != native.styleMask() {
            native.setStyleMask(desired);
        }
        native.setTitlebarAppearsTransparent(true);
        native.setTitleVisibility(NSWindowTitleVisibility::Hidden);
        native.setOpaque(false);
        native.setBackgroundColor(Some(&NSColor::clearColor()));
        native.setHasShadow(true);
        if let Some(content) = native.contentView() {
            content.setWantsLayer(true);
            if let Some(layer) = content.layer() {
                layer.setCornerRadius(radius);
                // SAFETY: This is the public, immutable QuartzCore constant.
                layer.setCornerCurve(unsafe { kCACornerCurveContinuous });
                layer.setMasksToBounds(true);
            }
        }
        if !desired.contains(NSWindowStyleMask::FullScreen) {
            for (button, x) in [
                (NSWindowButton::CloseButton, 20.0),
                (NSWindowButton::MiniaturizeButton, 40.0),
                (NSWindowButton::ZoomButton, 60.0),
            ] {
                if let Some(control) = native.standardWindowButton(button) {
                    let mut point = control.frame().origin;
                    point.x = x;
                    point.y = -2.0;
                    control.setFrameOrigin(point);
                }
            }
        }
        native.invalidateShadow();
        if !window.is_visible().unwrap_or(true) {
            let _ = window.show();
            let _ = window.set_focus();
        }
    })
}
