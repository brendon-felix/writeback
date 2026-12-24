//! Native GTK recovery UI. Call on the GTK thread after Tauri initialization.
//! `Dialog::run` dispatches GTK events: hold no app locks across these calls,
//! and re-check the relevant account/vault after the dialog closes. The
//! reentrancy guard covers both entry and reveal. Never send a code over IPC.

use gtk::glib::translate::ToGlibPtr;
use gtk::prelude::*;
use std::{cell::Cell, ffi::CStr, rc::Rc};
use writeback_sync_crypto::Vault;
use zeroize::Zeroizing;

// v1 codes are 84 ASCII bytes. Allow room for surrounding whitespace.
const MAX_INPUT_BYTES: usize = 128;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum RecoveryDialogError {
    GtkUnavailable,
    AlreadyOpen,
    InvalidInput,
}

impl std::fmt::Display for RecoveryDialogError {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        out.write_str(match self {
            Self::GtkUnavailable => "The Writeback recovery dialog requires the GTK UI thread.",
            Self::AlreadyOpen => "A Writeback recovery dialog is already open.",
            Self::InvalidInput => "Enter a complete Writeback recovery code.",
        })
    }
}

impl std::error::Error for RecoveryDialogError {}

thread_local! {
    static DIALOG_OPEN: Cell<bool> = const { Cell::new(false) };
}

struct DialogGuard;

impl DialogGuard {
    fn enter() -> Result<Self, RecoveryDialogError> {
        if !gtk::is_initialized_main_thread() {
            return Err(RecoveryDialogError::GtkUnavailable);
        }
        Self::acquire()
    }

    fn acquire() -> Result<Self, RecoveryDialogError> {
        if DIALOG_OPEN.with(|open| open.replace(true)) {
            return Err(RecoveryDialogError::AlreadyOpen);
        }
        Ok(Self)
    }
}

impl Drop for DialogGuard {
    fn drop(&mut self) {
        DIALOG_OPEN.with(|open| open.set(false));
    }
}

/// Returns the submitted code to native code only; `None` means cancelled.
/// The caller must parse the vault ID and authenticate the code via recovery.
pub(crate) fn prompt_for_recovery_code() -> Result<Option<Zeroizing<String>>, RecoveryDialogError> {
    let _guard = DialogGuard::enter()?;
    let prompt = Prompt::new(
        "Enter Writeback recovery code",
        "Paste or type the recovery code you saved for this vault.",
        active_window().as_ref(),
    );
    let dialog = &prompt.dialog;
    dialog.add_button("Cancel", gtk::ResponseType::Cancel);
    dialog.add_button("Continue", gtk::ResponseType::Accept);
    dialog.set_default_response(gtk::ResponseType::Accept);

    let entry = masked_entry();
    let buffer = ClearEntry(entry.buffer());
    dialog.content_area().add(&entry);
    // GTK3 controls briefly echoing the most recent character through a
    // per-screen GtkSettings property. Disable it for this dialog's lifetime.
    let _no_echo = NoPasswordEcho::new(
        entry
            .settings()
            .ok_or(RecoveryDialogError::GtkUnavailable)?,
    );
    entry.grab_focus();
    if prompt.run() != gtk::ResponseType::Accept {
        return Ok(None);
    }

    // SAFETY: GTK owns this NUL-terminated pointer while `buffer` is alive
    // and unchanged. No GTK calls or event dispatch occur while borrowing it.
    // Unlike the gtk-rs getter, this doesn't allocate an unzeroized Rust copy.
    let bytes = unsafe {
        CStr::from_ptr(gtk::ffi::gtk_entry_buffer_get_text(
            buffer.0.to_glib_none().0,
        ))
        .to_bytes()
    };
    read_code(bytes).map(Some)
}

/// Warn first and reveal only after the user deliberately chooses Reveal Code.
/// `true` means it was displayed, not that it was copied or backed up.
pub(crate) fn prompt_to_reveal_recovery_code(vault: &Vault) -> Result<bool, RecoveryDialogError> {
    let _guard = DialogGuard::enter()?;
    let parent = active_window().map(|window| window.downgrade());
    let warning = Prompt::new(
        "Reveal Writeback recovery code?",
        "Anyone with this code can decrypt this vault. Reveal it only in private. Save it in a trusted password manager, not in this vault or a shared document. Writeback cannot recover your data if you lose all enrolled devices and this code.",
        parent.as_ref().and_then(|window| window.upgrade()).as_ref(),
    );
    warning
        .dialog
        .add_button("Reveal Code", gtk::ResponseType::Accept);
    let cancel = warning
        .dialog
        .add_button("Cancel", gtk::ResponseType::Cancel);
    warning
        .dialog
        .set_default_response(gtk::ResponseType::Cancel);
    cancel.grab_focus();
    if warning.run() != gtk::ResponseType::Accept {
        return Ok(false);
    }
    drop(warning);

    let prompt = Prompt::new(
        "Save your Writeback recovery code",
        "Save the complete code in a trusted password manager. If you choose to copy it, your clipboard or clipboard history may retain it.",
        parent.as_ref().and_then(|window| window.upgrade()).as_ref(),
    );
    let view = reveal_view();
    let buffer = ClearText(view.buffer().ok_or(RecoveryDialogError::GtkUnavailable)?);
    prompt.dialog.content_area().add(&view);
    let close = prompt.dialog.add_button("Close", gtk::ResponseType::Close);
    prompt.dialog.set_default_response(gtk::ResponseType::Close);
    close.grab_focus();

    let code = vault.recovery_code();
    // SAFETY: GTK copies the UTF-8 bytes synchronously and respects the
    // explicit byte length. This avoids creating a temporary CString.
    unsafe {
        gtk::ffi::gtk_text_buffer_set_text(
            buffer.0.to_glib_none().0,
            code.as_ptr().cast(),
            i32::try_from(code.len()).map_err(|_| RecoveryDialogError::InvalidInput)?,
        );
    }
    drop(code);
    prompt.run();
    Ok(true)
}

fn masked_entry() -> gtk::Entry {
    let entry = gtk::Entry::builder()
        .visibility(false)
        .input_purpose(gtk::InputPurpose::Password)
        .input_hints(gtk::InputHints::NO_SPELLCHECK | gtk::InputHints::NO_EMOJI)
        .im_module("gtk-im-context-simple")
        .placeholder_text("Recovery code")
        .max_length(MAX_INPUT_BYTES as i32)
        .activates_default(true)
        .build();
    entry.set_direction(gtk::TextDirection::Ltr);
    // Leave paste available, but don't export even a masked drag payload.
    entry.connect_drag_data_get(|entry, _, _, _, _| {
        entry.stop_signal_emission_by_name("drag-data-get");
    });
    entry
}

fn reveal_view() -> gtk::TextView {
    let view = gtk::TextView::builder()
        .editable(false)
        .monospace(true)
        .wrap_mode(gtk::WrapMode::Char)
        .accepts_tab(false)
        .height_request(56)
        .build();
    view.set_direction(gtk::TextDirection::Ltr);
    view.connect_drag_data_get(|view, _, _, _, _| {
        view.stop_signal_emission_by_name("drag-data-get");
    });

    // GtkTextView normally exports any selection to PRIMARY immediately on
    // X11 (and on Wayland where supported). Keep selection and deliberate
    // Copy, but detach automatic clipboard export after GTK's realize handler.
    // Restore the registration against an empty buffer before the GTK class
    // handles destroy/unrealize, so its matching removal stays balanced.
    let detached = Rc::new(Cell::new(false));
    let state = detached.clone();
    view.connect_realize(move |view| {
        if let Some(buffer) = view.buffer() {
            buffer.remove_selection_clipboard(&view.clipboard(&gtk::gdk::SELECTION_PRIMARY));
            state.set(true);
        }
    });
    let state = detached.clone();
    view.connect_unrealize(move |view| restore_primary(view, &state));
    view.connect_destroy(move |view| restore_primary(view, &detached));
    view
}

fn restore_primary(view: &gtk::TextView, detached: &Cell<bool>) {
    if detached.replace(false) {
        if let Some(buffer) = view.buffer() {
            buffer.set_text("");
            buffer.add_selection_clipboard(&view.clipboard(&gtk::gdk::SELECTION_PRIMARY));
        }
    }
}

fn active_window() -> Option<gtk::Window> {
    gtk::Window::list_toplevels()
        .into_iter()
        .filter_map(|widget| widget.downcast::<gtk::Window>().ok())
        .find(|window| window.is_active())
}

struct Prompt {
    dialog: gtk::Dialog,
    destroyed: Rc<Cell<bool>>,
}

impl Prompt {
    fn new(title: &str, detail: &str, parent: Option<&gtk::Window>) -> Self {
        let dialog = gtk::Dialog::builder()
            .title(title)
            .modal(true)
            .resizable(false)
            .default_width(440)
            .build();
        if let Some(parent) = parent {
            dialog.set_transient_for(Some(parent));
            dialog.set_destroy_with_parent(true);
        }
        let content = dialog.content_area();
        content.set_border_width(16);
        content.set_spacing(12);
        let detail = gtk::Label::builder()
            .label(detail)
            .wrap(true)
            .max_width_chars(55)
            .xalign(0.0)
            .build();
        content.add(&detail);
        let destroyed = Rc::new(Cell::new(false));
        let flag = destroyed.clone();
        dialog.connect_destroy(move |_| flag.set(true));
        Self { dialog, destroyed }
    }

    fn run(&self) -> gtk::ResponseType {
        self.dialog.show_all();
        self.dialog.run()
    }
}

impl Drop for Prompt {
    fn drop(&mut self) {
        if !self.destroyed.get() {
            // SAFETY: No one accesses the dialog or its children afterward.
            // The input/reveal cleanup retains only the buffers, not widgets.
            unsafe { self.dialog.destroy() };
        }
    }
}

struct NoPasswordEcho(gtk::Settings, u32);

impl NoPasswordEcho {
    fn new(settings: gtk::Settings) -> Self {
        let previous = settings.gtk_entry_password_hint_timeout();
        if previous != 0 {
            settings.set_gtk_entry_password_hint_timeout(0);
        }
        Self(settings, previous)
    }
}

impl Drop for NoPasswordEcho {
    fn drop(&mut self) {
        if self.1 != 0 {
            self.0.set_gtk_entry_password_hint_timeout(self.1);
        }
    }
}

// Clear live buffers on every exit. GTK and the desktop may keep internal
// copies we cannot zeroize; explicit clipboard copying is user-owned.
struct ClearEntry(gtk::EntryBuffer);

impl Drop for ClearEntry {
    fn drop(&mut self) {
        self.0.set_text("");
    }
}

struct ClearText(gtk::TextBuffer);

impl Drop for ClearText {
    fn drop(&mut self) {
        self.0.set_text("");
    }
}

fn read_code(bytes: &[u8]) -> Result<Zeroizing<String>, RecoveryDialogError> {
    let invalid = RecoveryDialogError::InvalidInput;
    if bytes.len() > MAX_INPUT_BYTES {
        return Err(invalid);
    }
    let code = bytes.trim_ascii();
    if code.is_empty() || !code.iter().all(u8::is_ascii_graphic) {
        return Err(invalid);
    }
    let code = std::str::from_utf8(code).map_err(|_| invalid)?;
    Ok(Zeroizing::new(code.to_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn input_trims_only_the_edges() {
        assert!(read_code(b" \tsynthetic-code_0\r\n")
            .is_ok_and(|code| code.as_str() == "synthetic-code_0"));
    }

    #[test]
    fn input_rejects_empty_oversize_or_non_graphic_values() {
        for input in ["", " \t", "some code", "invalid\0code", "synthetic-é"] {
            assert!(matches!(
                read_code(input.as_bytes()),
                Err(RecoveryDialogError::InvalidInput)
            ));
        }
        assert!(matches!(
            read_code(&[b'x'; MAX_INPUT_BYTES + 1]),
            Err(RecoveryDialogError::InvalidInput)
        ));
    }

    #[test]
    fn reentrant_dialog_is_rejected_until_first_closes() {
        let guard = DialogGuard::acquire().unwrap();
        assert!(matches!(
            DialogGuard::acquire(),
            Err(RecoveryDialogError::AlreadyOpen)
        ));
        drop(guard);
        assert!(DialogGuard::acquire().is_ok());
    }

    #[test]
    #[ignore = "requires an isolated X11 display; run under xvfb-run"]
    fn gtk_selection_does_not_export_synthetic_code() {
        gtk::init().unwrap();
        let prompt = Prompt::new("Synthetic test", "Synthetic test", None);
        let view = reveal_view();
        let buffer = view.buffer().unwrap();
        let entry = masked_entry();
        let _no_echo = NoPasswordEcho::new(entry.settings().unwrap());
        prompt.dialog.content_area().add(&entry);
        prompt.dialog.content_area().add(&view);
        prompt.dialog.show_all();

        let clipboard = view.clipboard(&gtk::gdk::SELECTION_CLIPBOARD);
        let primary = view.clipboard(&gtk::gdk::SELECTION_PRIMARY);
        clipboard.set_text("synthetic-clipboard-sentinel");
        primary.set_text("synthetic-primary-sentinel");
        buffer.set_text("synthetic-view-code");
        buffer.select_range(&buffer.start_iter(), &buffer.end_iter());
        assert!(buffer.has_selection());
        assert!(primary
            .wait_for_text()
            .is_some_and(|text| text == "synthetic-primary-sentinel"));
        assert!(clipboard
            .wait_for_text()
            .is_some_and(|text| text == "synthetic-clipboard-sentinel"));

        entry.set_text("synthetic-entry-code");
        assert_eq!(entry.input_purpose(), gtk::InputPurpose::Password);
        assert!(!entry.property::<bool>("visibility"));
        entry.select_region(0, -1);
        entry.emit_by_name::<()>("copy-clipboard", &[]);
        assert!(clipboard
            .wait_for_text()
            .is_some_and(|text| text == "synthetic-clipboard-sentinel"));
        assert!(primary
            .wait_for_text()
            .is_none_or(|text| !text.contains("synthetic-entry-code")));
        // Copy from the reveal view works, but only on the explicit action.
        view.emit_by_name::<()>("copy-clipboard", &[]);
        assert!(clipboard
            .wait_for_text()
            .is_some_and(|text| text == "synthetic-view-code"));
        drop(prompt);
        assert_eq!(buffer.char_count(), 0);

        gtk::glib::idle_add_local_once(|| {
            assert!(matches!(
                prompt_for_recovery_code(),
                Err(RecoveryDialogError::AlreadyOpen)
            ));
            let dialog = gtk::Window::list_toplevels()
                .into_iter()
                .filter_map(|widget| widget.downcast::<gtk::Dialog>().ok())
                .find(|dialog| dialog.is_visible())
                .unwrap();
            let entry = dialog
                .content_area()
                .children()
                .into_iter()
                .find_map(|widget| widget.downcast::<gtk::Entry>().ok())
                .unwrap();
            entry.set_text("synthetic-entry-code");
            dialog.response(gtk::ResponseType::Accept);
        });
        assert!(prompt_for_recovery_code()
            .is_ok_and(|code| code.is_some_and(|code| code.as_str() == "synthetic-entry-code")));
    }
}
