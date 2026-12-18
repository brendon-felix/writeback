use block2::RcBlock;
use objc2::MainThreadMarker;
use objc2_app_kit::{
    NSApplication, NSEvent, NSEventMask, NSEventModifierFlags, NSWindow, NSWindowButton,
    NSWindowStyleMask,
};
use std::ptr::NonNull;
use tauri::WebviewWindow;

// Coordinates are button centers in window points, not button frame origins.
// Keep the vertical center in sync with the 52pt macOS titlebar in styles.css.
const TRAFFIC_LIGHT_FIRST_CENTER_X: f64 = 26.0;
const TRAFFIC_LIGHT_CENTER_Y: f64 = 26.0;
const TRAFFIC_LIGHT_SPACING: f64 = 23.0;

// Tauri's decorated Overlay window leaves the frame, corners and shadow to AppKit.
pub fn apply(window: &WebviewWindow) -> tauri::Result<()> {
    let window = window.clone();
    window.clone().run_on_main_thread(move || {
        let Ok(pointer) = window.ns_window() else {
            return;
        };
        // SAFETY: Tauri owns the NSWindow; this runs on the UI thread.
        align_traffic_lights(unsafe { &*pointer.cast::<NSWindow>() });
        route_window_shortcuts();
        if !window.is_visible().unwrap_or(true) {
            let _ = window.show();
            let _ = window.set_focus();
        }
    })
}

// A focused WebKit editor can claim the key-down before AppKit's Window menu
// handles it. Give the native menu first refusal on Globe-Control chords.
fn route_window_shortcuts() {
    let handler = RcBlock::new(|event: NonNull<NSEvent>| {
        let Some(mtm) = MainThreadMarker::new() else {
            return event.as_ptr();
        };
        // SAFETY: AppKit passes a live NSEvent for the duration of this callback.
        let key = unsafe { event.as_ref() };
        let flags = key.modifierFlags();
        let chord = NSEventModifierFlags::Function | NSEventModifierFlags::Control;
        if flags.contains(chord)
            && !flags.contains(NSEventModifierFlags::Command)
            && NSApplication::sharedApplication(mtm)
                .windowsMenu()
                .is_some_and(|menu| {
                    // Restore is only enabled after a successful tile or fill.
                    menu.update();
                    menu.performKeyEquivalent(key)
                })
        {
            return std::ptr::null_mut();
        }
        event.as_ptr()
    });
    // SAFETY: The block returns the original live event or null. AppKit copies
    // the block and owns the event monitor for the lifetime of the app.
    let _ = unsafe {
        NSEvent::addLocalMonitorForEventsMatchingMask_handler(NSEventMask::KeyDown, &handler)
    };
}

// AppKit lays out the titlebar again when the window changes size. Reapply
// only the light positions, without touching the window style or focus.
pub fn realign(window: &WebviewWindow) -> tauri::Result<()> {
    let window = window.clone();
    window.clone().run_on_main_thread(move || {
        if let Ok(pointer) = window.ns_window() {
            // SAFETY: Tauri owns the NSWindow; this runs on the UI thread.
            align_traffic_lights(unsafe { &*pointer.cast::<NSWindow>() });
        }
    })
}

fn align_traffic_lights(window: &NSWindow) {
    if window.styleMask().contains(NSWindowStyleMask::FullScreen) {
        return;
    }
    let Some(content) = window.contentView() else {
        return;
    };
    let bounds = content.bounds();
    let mut center = bounds.origin;
    center.x += TRAFFIC_LIGHT_FIRST_CENTER_X;
    center.y += if content.isFlipped() {
        TRAFFIC_LIGHT_CENTER_Y
    } else {
        bounds.size.height - TRAFFIC_LIGHT_CENTER_Y
    };
    for button in [
        NSWindowButton::CloseButton,
        NSWindowButton::MiniaturizeButton,
        NSWindowButton::ZoomButton,
    ] {
        if let Some(control) = window.standardWindowButton(button) {
            // SAFETY: AppKit's attached titlebar view is accessed on the UI thread.
            if let Some(parent) = unsafe { control.superview() } {
                let size = control.frame().size;
                let mut origin = parent.convertPoint_fromView(center, Some(&content));
                origin.x -= size.width / 2.0;
                origin.y -= size.height / 2.0;
                control.setFrameOrigin(origin);
            }
        }
        center.x += TRAFFIC_LIGHT_SPACING;
    }
}
