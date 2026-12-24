//! Native-only macOS recovery UI. Call from an explicit user action on the UI
//! thread. AppKit's modal loop can dispatch events: don't hold locks across
//! either prompt, and re-check the selected account/vault after it returns.
//! No command, event, or other webview/IPC surface belongs in this module.
#![cfg(target_os = "macos")]
#![allow(dead_code)] // Not wired into enrollment yet.

use objc2::rc::{autoreleasepool, Retained};
use objc2::runtime::AnyObject;
use objc2::{extern_class, extern_methods, msg_send, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
    NSAlert, NSAlertFirstButtonReturn, NSAlertSecondButtonReturn, NSControl, NSResponder,
    NSTextField, NSView,
};
use objc2_foundation::{NSObject, NSPoint, NSRange, NSRect, NSSize, NSString};
use std::cell::Cell;
use std::ptr::NonNull;
use writeback_sync_crypto::{Vault, VaultId};
use zeroize::Zeroizing;

// The current AppKit feature list does not expose NSSecureTextField. Bind the
// native subclass, not a regular NSTextField with masking added in Rust.
extern_class!(
    #[unsafe(super(NSTextField, NSControl, NSView, NSResponder, NSObject))]
    struct NSSecureTextField;
);

impl NSSecureTextField {
    extern_methods!(
        #[unsafe(method(initWithFrame:))]
        #[unsafe(method_family = init)]
        fn init_with_frame(this: objc2::rc::Allocated<Self>, frame: NSRect) -> Retained<Self>;
    );
}

/// The UI only returns this to native recovery code. Intentionally not
/// Debug, Clone, or serializable. Drop it promptly after `Vault::recover`.
pub(crate) struct RecoveryCode(Zeroizing<String>);

impl RecoveryCode {
    #[cfg(test)]
    pub(crate) fn as_str(&self) -> &str {
        self.0.as_str()
    }

    pub(crate) fn into_secret(self) -> Zeroizing<String> {
        self.0
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum RecoveryDialogError {
    AlreadyOpen,
    InvalidInput,
}

impl std::fmt::Display for RecoveryDialogError {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        out.write_str(match self {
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

/// Ask for the code in an AppKit secure field. `Ok(None)` means cancelled;
/// `Ok(Some(_))` is not authentication. The caller must pass the code to
/// `Vault::recover` with the expected UUID and trusted check before using it.
pub(crate) fn prompt_for_recovery_code(
    mtm: MainThreadMarker,
    expected_vault: Option<VaultId>,
) -> Result<Option<RecoveryCode>, RecoveryDialogError> {
    let _guard = DialogGuard::acquire()?;
    autoreleasepool(|_| {
        let detail = match expected_vault {
            Some(id) => format!("Enter the recovery code for encrypted vault {id}."),
            None => "Enter the full code saved for the encrypted vault you want to recover.".into(),
        };
        let prompt = alert(mtm, "Enter Writeback recovery code", &detail);
        prompt.addButtonWithTitle(&NSString::from_str("Continue"));
        cancel_button(&prompt);
        let field =
            NSSecureTextField::init_with_frame(NSSecureTextField::alloc(mtm), frame(360.0, 24.0));
        field.setPlaceholderString(Some(&NSString::from_str("Recovery code")));
        let field = ClearField(&field);
        configure_field(&field, false);
        prompt.setAccessoryView(Some(field.0));
        prompt.layout();
        prompt.window().setInitialFirstResponder(Some(field.0));
        if prompt.runModal() != NSAlertFirstButtonReturn {
            return Ok(None);
        }
        field.0.validateEditing();
        read_code(&field.0.stringValue()).map(Some)
    })
}

/// Warn, then explicitly reveal a selectable code only after the user opts in.
/// `Ok(true)` means the code was displayed, not that it was saved. No file or
/// clipboard write is performed by Writeback; AppKit permits user-initiated
/// selection/copy. Never treat this as proof of backup.
pub(crate) fn prompt_to_reveal_recovery_code(
    mtm: MainThreadMarker,
    vault: &Vault,
) -> Result<bool, RecoveryDialogError> {
    let _guard = DialogGuard::acquire()?;
    autoreleasepool(|_| {
        let warning = alert(
            mtm,
            "Reveal Writeback recovery code?",
            "Anyone with this code can decrypt this vault. Reveal it only in private. Save it in a trusted password manager, not in this vault or a shared document. Writeback cannot recover your data if you lose all enrolled devices and this code.",
        );
        // Leave Cancel as the default. Reveal requires choosing the
        // non-default button instead of pressing Return on the warning.
        warning.addButtonWithTitle(&NSString::from_str("Cancel"));
        let reveal = warning.addButtonWithTitle(&NSString::from_str("Reveal Code"));
        reveal.setKeyEquivalent(&NSString::from_str(""));
        if warning.runModal() != NSAlertSecondButtonReturn {
            return Ok(false);
        }

        let prompt = alert(
            mtm,
            "Save your Writeback recovery code",
            "Save the complete code in a trusted password manager before closing. If you choose to copy it, your clipboard or clipboard history may retain it.",
        );
        prompt.addButtonWithTitle(&NSString::from_str("Close"));
        let field = NSTextField::initWithFrame(NSTextField::alloc(mtm), frame(520.0, 54.0));
        let field = ClearField(&field);
        field.0.setEditable(false);
        field.0.setSelectable(true);
        field.0.setMaximumNumberOfLines(0);
        configure_field(&field, true);
        prompt.setAccessoryView(Some(field.0));
        let code = vault.recovery_code();
        field.0.setStringValue(&NSString::from_str(code.as_str()));
        drop(code);
        prompt.runModal();
        Ok(true)
    })
}

fn alert(mtm: MainThreadMarker, title: &str, detail: &str) -> Retained<NSAlert> {
    let alert = NSAlert::new(mtm);
    alert.setMessageText(&NSString::from_str(title));
    alert.setInformativeText(&NSString::from_str(detail));
    alert
}

fn cancel_button(alert: &NSAlert) {
    let cancel = alert.addButtonWithTitle(&NSString::from_str("Cancel"));
    cancel.setKeyEquivalent(&NSString::from_str("\u{1b}"));
}

fn frame(width: f64, height: f64) -> NSRect {
    NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(width, height))
}

fn configure_field(field: &ClearField<'_>, wraps: bool) {
    if let Some(cell) = field.0.cell() {
        cell.setAllowsUndo(false);
        cell.setUsesSingleLineMode(!wraps);
        cell.setWraps(wraps);
        if wraps {
            // SAFETY: NSCell's setLineBreakMode: takes NSLineBreakMode, an
            // NSUInteger. 1 is NSLineBreakByCharWrapping; wrap the unbroken
            // code visually without adding characters to the copied value.
            unsafe { msg_send![&*cell, setLineBreakMode: 1usize] }
        } else {
            cell.setScrollable(true);
        }
    }
}

// Clear the live field editor (when still attached) and field on all exit
// paths. AppKit/Foundation may have internal copies we cannot zeroize.
struct ClearField<'a>(&'a NSTextField);

impl Drop for ClearField<'_> {
    fn drop(&mut self) {
        let empty = NSString::from_str("");
        // SAFETY: NSControl's currentEditor returns an optional NSText. The
        // retained live editor responds to setString: with an NSString.
        unsafe {
            let editor: Option<Retained<AnyObject>> = msg_send![self.0, currentEditor];
            if let Some(editor) = editor {
                let _: () = msg_send![&*editor, setString: &*empty];
            }
        }
        self.0.abortEditing();
        self.0.setStringValue(&empty);
    }
}

// v1 codes are 84 ASCII characters. Leave headroom for surrounding whitespace
// (e.g. from a password manager) without allocating from arbitrary pasted text.
const MAX_INPUT_UNITS: usize = 128;

fn read_code(input: &NSString) -> Result<RecoveryCode, RecoveryDialogError> {
    let len = input.length();
    if len == 0 || len > MAX_INPUT_UNITS {
        return Err(RecoveryDialogError::InvalidInput);
    }
    let mut units = Zeroizing::new([0u16; MAX_INPUT_UNITS]);
    // SAFETY: NSString length and ranges are measured in UTF-16 code units;
    // this buffer holds at least `len` units and is writable for the call.
    unsafe { input.getCharacters_range(NonNull::from(&mut units[0]), NSRange::new(0, len)) };
    code_from_units(&units[..len])
}

fn code_from_units(units: &[u16]) -> Result<RecoveryCode, RecoveryDialogError> {
    let whitespace = |unit: &u16| u8::try_from(*unit).is_ok_and(|byte| byte.is_ascii_whitespace());
    let invalid = RecoveryDialogError::InvalidInput;
    let first = units.iter().position(|u| !whitespace(u)).ok_or(invalid)?;
    let last = units.iter().rposition(|u| !whitespace(u)).ok_or(invalid)?;
    let units = &units[first..=last];
    let mut text = Zeroizing::new(String::with_capacity(units.len()));
    for &unit in units {
        let byte = u8::try_from(unit).map_err(|_| invalid)?;
        if !byte.is_ascii_graphic() {
            return Err(invalid);
        }
        text.push(char::from(byte));
    }
    Ok(RecoveryCode(text))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn synthetic_input_accepts_ascii_and_trims_only_the_edges() {
        let input = NSString::from_str("  synthetic-code_0\r\n");
        assert!(read_code(&input).is_ok_and(|code| code.as_str() == "synthetic-code_0"));
    }

    #[test]
    fn synthetic_input_rejects_empty_oversize_or_non_graphic_values() {
        for input in ["", " \t", "some code", "invalid\0code", "synthetic-é"] {
            assert!(matches!(
                read_code(&NSString::from_str(input)),
                Err(RecoveryDialogError::InvalidInput)
            ));
        }
        let long = NSString::from_str(&"x".repeat(MAX_INPUT_UNITS + 1));
        assert!(matches!(
            read_code(&long),
            Err(RecoveryDialogError::InvalidInput)
        ));
    }

    #[test]
    fn a_reentrant_prompt_is_rejected_until_the_first_closes() {
        let first = DialogGuard::acquire().unwrap();
        assert!(matches!(
            DialogGuard::acquire(),
            Err(RecoveryDialogError::AlreadyOpen)
        ));
        drop(first);
        assert!(DialogGuard::acquire().is_ok());
    }
}
