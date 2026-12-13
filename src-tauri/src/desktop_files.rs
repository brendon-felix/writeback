use std::path::Path;

// Callers must resolve paths through the current workspace before dispatch.
pub fn open(path: &Path) -> Result<(), String> {
    platform::open(path, false)
}

pub fn reveal(path: &Path) -> Result<(), String> {
    platform::open(path, true)
}

#[cfg(target_os = "macos")]
mod platform {
    use super::Path;
    use std::process::Command;

    pub fn open(path: &Path, reveal: bool) -> Result<(), String> {
        let mut opener = Command::new("/usr/bin/open");
        let error = if reveal {
            opener.arg("-R");
            "Finder could not reveal the file."
        } else {
            "The default app could not open this item."
        };
        let status = opener
            .arg(path)
            .status()
            .map_err(|detail| format!("{error} {detail}"))?;
        if status.success() {
            Ok(())
        } else {
            Err(error.into())
        }
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use super::Path;
    use gtk::{gio, gio::prelude::FileExt, glib::variant::ToVariant};

    pub fn open(path: &Path, reveal: bool) -> Result<(), String> {
        let uri = gio::File::for_path(path).uri();
        if reveal {
            if let Ok(bus) = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE) {
                let items = (vec![uri.as_str()], "").to_variant();
                if bus
                    .call_sync(
                        Some("org.freedesktop.FileManager1"),
                        "/org/freedesktop/FileManager1",
                        "org.freedesktop.FileManager1",
                        "ShowItems",
                        Some(&items),
                        None,
                        gio::DBusCallFlags::NONE,
                        3000,
                        gio::Cancellable::NONE,
                    )
                    .is_ok()
                {
                    return Ok(());
                }
            }
            // Not all Linux file managers implement selection through D-Bus.
            let parent = path.parent().ok_or("The file has no parent folder.")?;
            let uri = gio::File::for_path(parent).uri();
            return gio::AppInfo::launch_default_for_uri(&uri, gio::AppLaunchContext::NONE)
                .map_err(|error| {
                    format!("The file manager could not open the containing folder. {error}")
                });
        }
        gio::AppInfo::launch_default_for_uri(&uri, gio::AppLaunchContext::NONE)
            .map_err(|error| format!("The default app could not open this item. {error}"))
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use super::Path;
    use std::ptr;
    use windows::{
        core::{w, PCWSTR},
        Win32::{
            System::Com::{
                CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_APARTMENTTHREADED,
            },
            UI::{
                Shell::{SHOpenFolderAndSelectItems, SHParseDisplayName, ShellExecuteW},
                WindowsAndMessaging::SW_SHOWNORMAL,
            },
        },
    };

    struct Com;

    impl Drop for Com {
        fn drop(&mut self) {
            // This guard is only created on the thread that initialized COM.
            unsafe { CoUninitialize() };
        }
    }

    pub fn open(path: &Path, reveal: bool) -> Result<(), String> {
        // Win32 filesystem APIs canonicalize to extended-length paths. Shell
        // APIs expect DOS/UNC paths; only use one if it resolves to the same entry.
        let text = path
            .to_str()
            .ok_or("The Windows shell path is not Unicode.")?;
        let shell = if let Some(unc) = text.strip_prefix(r"\\?\UNC\") {
            format!(r"\\{unc}")
        } else {
            text.strip_prefix(r"\\?\").unwrap_or(text).to_owned()
        };
        let shell_path = Path::new(&shell);
        if !shell_path.is_absolute() || shell_path.canonicalize().ok().as_deref() != Some(path) {
            return Err("The Windows shell cannot open this path safely.".into());
        }
        let wide: Vec<u16> = shell.encode_utf16().chain([0]).collect();
        let file = PCWSTR(wide.as_ptr());
        // Shell APIs may invoke COM extensions and require an initialized apartment.
        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok() }
            .map_err(|error| error.to_string())?;
        let _com = Com;
        if reveal {
            let mut item = ptr::null_mut();
            // The PIDL is allocated by the shell and freed on either outcome.
            unsafe {
                SHParseDisplayName(file, None, &mut item, 0, None)
                    .map_err(|error| error.to_string())?;
                let selected = SHOpenFolderAndSelectItems(item, None, 0);
                CoTaskMemFree(Some(item.cast()));
                selected
                    .map_err(|error| format!("File Explorer could not reveal the file. {error}"))
            }
        } else {
            let status = unsafe {
                ShellExecuteW(
                    None,
                    w!("open"),
                    file,
                    PCWSTR::null(),
                    PCWSTR::null(),
                    SW_SHOWNORMAL,
                )
            };
            if status.0 as isize > 32 {
                Ok(())
            } else {
                Err(format!(
                    "The default app could not open this item (Windows shell error {}).",
                    status.0 as isize
                ))
            }
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
mod platform {
    use super::Path;

    pub fn open(_: &Path, _: bool) -> Result<(), String> {
        Err("Native file actions are not supported on this operating system.".into())
    }
}
