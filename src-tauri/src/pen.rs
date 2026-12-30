//! WebKit reports a tablet pen as a mouse without pressure, on macOS and Linux
//! alike. Read the pen from the same native events, before the webview gets
//! them, and send it alongside. WebView2 reports pens properly by itself.
use serde::Serialize;
use tauri::{Emitter, WebviewWindow};

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
enum Phase {
    Down,
    Move,
    Up,
}

/// A pen reading in CSS pixels and milliseconds.
#[derive(Clone, Copy, Serialize)]
struct Sample {
    phase: Phase,
    x: f64,
    y: f64,
    pressure: f64,
    time: f64,
    eraser: bool,
}

fn send(window: &WebviewWindow, sample: Sample) {
    let _ = window.emit_to(window.label(), "pen-sample", sample);
}

#[cfg(target_os = "macos")]
pub fn watch(window: &WebviewWindow) -> tauri::Result<()> {
    let window = window.clone();
    window
        .clone()
        .run_on_main_thread(move || mac::watch(window))
}

#[cfg(target_os = "macos")]
mod mac {
    use super::{send, Phase, Sample};
    use block2::RcBlock;
    use objc2::MainThreadMarker;
    use objc2_app_kit::{
        NSEvent, NSEventMask, NSEventSubtype, NSEventType, NSPointingDeviceType, NSWindow,
    };
    use std::{cell::Cell, ptr::NonNull};
    use tauri::WebviewWindow;

    pub fn watch(window: WebviewWindow) {
        let (down, eraser) = (Cell::new(false), Cell::new(false));
        let handler = RcBlock::new(move |event: NonNull<NSEvent>| {
            // SAFETY: AppKit passes a live NSEvent for the duration of this callback.
            read(&window, unsafe { event.as_ref() }, &down, &eraser);
            event.as_ptr()
        });
        let mask = NSEventMask::LeftMouseDown
            | NSEventMask::LeftMouseDragged
            | NSEventMask::LeftMouseUp
            | NSEventMask::MouseMoved
            | NSEventMask::TabletPoint
            | NSEventMask::TabletProximity;
        // SAFETY: The block returns the original live event. AppKit copies the
        // block and owns the event monitor for the lifetime of the app.
        let _ = unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(mask, &handler) };
    }

    fn read(window: &WebviewWindow, event: &NSEvent, down: &Cell<bool>, eraser: &Cell<bool>) {
        let kind = event.r#type();
        // Drivers send tablet events either on their own or inside mouse events.
        // Only mouse events have a subtype: asking the others for one raises an
        // exception, which ends the app.
        let (point, proximity) = match kind {
            NSEventType::TabletPoint => (true, false),
            NSEventType::TabletProximity => (false, true),
            _ => {
                let subtype = event.subtype();
                (
                    subtype == NSEventSubtype::TabletPoint,
                    subtype == NSEventSubtype::TabletProximity,
                )
            }
        };
        if proximity {
            eraser.set(
                event.isEnteringProximity()
                    && event.pointingDeviceType() == NSPointingDeviceType::Eraser,
            );
            return;
        }
        let phase = match kind {
            NSEventType::LeftMouseDown if point => Phase::Down,
            NSEventType::LeftMouseDragged | NSEventType::TabletPoint if point && down.get() => {
                Phase::Move
            }
            NSEventType::LeftMouseUp if down.get() => Phase::Up,
            _ => return,
        };
        let Some((x, y)) = position(window, event) else {
            return;
        };
        match phase {
            Phase::Down => {
                down.set(true);
                // Keep every reading of a stroke, not just one per frame.
                NSEvent::setMouseCoalescingEnabled(false);
            }
            Phase::Up => {
                down.set(false);
                NSEvent::setMouseCoalescingEnabled(true);
            }
            Phase::Move => {}
        }
        let sample = Sample {
            phase,
            x,
            y,
            pressure: f64::from(event.pressure()),
            time: event.timestamp() * 1000.0,
            eraser: eraser.get(),
        };
        send(window, sample);
    }

    /// Where an event is in the main window's content, from the top left.
    fn position(window: &WebviewWindow, event: &NSEvent) -> Option<(f64, f64)> {
        let mtm = MainThreadMarker::new()?;
        let main = window.ns_window().ok()?.cast::<NSWindow>();
        // SAFETY: Tauri owns the NSWindow; this runs on the UI thread.
        let main = unsafe { &*main };
        if !std::ptr::eq(&*event.window(mtm)?, main) {
            return None;
        }
        let content = main.contentView()?;
        let point = content.convertPoint_fromView(event.locationInWindow(), None);
        let y = if content.isFlipped() {
            point.y
        } else {
            content.bounds().size.height - point.y
        };
        Some((point.x, y))
    }
}

#[cfg(target_os = "linux")]
pub fn watch(window: &WebviewWindow) -> tauri::Result<()> {
    use gtk::{gdk, glib, prelude::*};
    let target = window.clone();
    window.with_webview(move |webview| {
        let down = std::cell::Cell::new(false);
        webview.inner().connect_event(move |_, event| {
            let source = event.source_device().map(|device| device.source());
            let eraser = source == Some(gdk::InputSource::Eraser);
            let pen = eraser || source == Some(gdk::InputSource::Pen);
            let phase = match event.event_type() {
                gdk::EventType::ButtonPress if pen && event.button() == Some(1) => Phase::Down,
                gdk::EventType::MotionNotify if pen && down.get() => Phase::Move,
                gdk::EventType::ButtonRelease if down.get() && event.button() == Some(1) => {
                    Phase::Up
                }
                _ => return glib::Propagation::Proceed,
            };
            down.set(!matches!(phase, Phase::Up));
            if let Some((x, y)) = event.coords() {
                let sample = Sample {
                    phase,
                    x,
                    y,
                    // The page takes exactly half as "no pressure", as browsers do.
                    pressure: event.axis(gdk::AxisUse::Pressure).unwrap_or(0.5),
                    time: f64::from(event.time()),
                    eraser,
                };
                send(&target, sample);
            }
            glib::Propagation::Proceed
        });
    })
}
