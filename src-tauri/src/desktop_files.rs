use std::path::Path;

// Callers must resolve paths through the current workspace before dispatch.
pub fn open(path: &Path) -> Result<(), String> {
    platform::open(path, false)
}

pub fn reveal(path: &Path) -> Result<(), String> {
    platform::open(path, true)
}

pub fn trash(path: &Path) -> Result<(), String> {
    platform::trash(path)
}

#[cfg(target_os = "macos")]
mod platform {
    use super::Path;
    use objc2_foundation::{NSFileManager, NSURL};
    use std::process::Command;

    pub fn trash(path: &Path) -> Result<(), String> {
        use std::{ffi::CString, os::unix::ffi::OsStrExt, ptr::NonNull};

        let bytes = CString::new(path.as_os_str().as_bytes()).map_err(|error| error.to_string())?;
        objc2::rc::autoreleasepool(|_| {
            // Foundation copies the NUL-terminated filesystem path into the URL.
            let url = unsafe {
                NSURL::fileURLWithFileSystemRepresentation_isDirectory_relativeToURL(
                    NonNull::new(bytes.as_ptr().cast_mut()).expect("CString data"),
                    path.is_dir(),
                    None,
                )
            };
            NSFileManager::defaultManager()
                .trashItemAtURL_resultingItemURL_error(&url, None)
                .map_err(|error| error.localizedDescription().to_string())
        })
    }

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

    pub fn trash(path: &Path) -> Result<(), String> {
        gio::File::for_path(path)
            .trash(gio::Cancellable::NONE)
            .map_err(|error| error.to_string())
    }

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
    use std::{
        ptr,
        sync::{
            atomic::{AtomicBool, Ordering},
            Arc,
        },
    };
    use windows::{
        core::{implement, w, Error, Ref, HRESULT, PCWSTR},
        Win32::{
            Foundation::E_ABORT,
            System::Com::{
                CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize,
                CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
            },
            UI::{
                Shell::{
                    FileOperation, IFileOperation, IFileOperationProgressSink,
                    IFileOperationProgressSink_Impl, IShellItem, SHCreateItemFromParsingName,
                    SHOpenFolderAndSelectItems, SHParseDisplayName, ShellExecuteW,
                    FOFX_RECYCLEONDELETE, FOF_ALLOWUNDO, FOF_NO_CONNECTED_ELEMENTS, FOF_SILENT,
                    FOF_WANTNUKEWARNING, TSF_DELETE_RECYCLE_IF_POSSIBLE,
                },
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

    fn shell_path(path: &Path) -> Result<Vec<u16>, String> {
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
        Ok(shell.encode_utf16().chain([0]).collect())
    }

    pub fn open(path: &Path, reveal: bool) -> Result<(), String> {
        let wide = shell_path(path)?;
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

    #[implement(IFileOperationProgressSink)]
    struct RecycleOnly(Arc<AtomicBool>);

    macro_rules! ignore_callbacks {
        ($($method:ident($($arg:ident: $ty:ty),*);)*) => { $(
            fn $method(&self, $($arg: $ty),*) -> windows::core::Result<()> { Ok(()) }
        )* };
    }

    #[allow(non_snake_case)]
    impl IFileOperationProgressSink_Impl for RecycleOnly_Impl {
        fn PreDeleteItem(&self, flags: u32, _: Ref<IShellItem>) -> windows::core::Result<()> {
            if flags & TSF_DELETE_RECYCLE_IF_POSSIBLE.0 as u32 == 0 {
                return Err(Error::from_hresult(E_ABORT));
            }
            Ok(())
        }

        fn PostDeleteItem(
            &self,
            _: u32,
            _: Ref<IShellItem>,
            result: HRESULT,
            recycled: Ref<IShellItem>,
        ) -> windows::core::Result<()> {
            result.ok()?;
            self.0.store(recycled.as_ref().is_some(), Ordering::Relaxed);
            Ok(())
        }

        ignore_callbacks! {
            StartOperations();
            FinishOperations(_result: HRESULT);
            PreRenameItem(_flags: u32, _source: Ref<IShellItem>, _name: &PCWSTR);
            PostRenameItem(_flags: u32, _source: Ref<IShellItem>, _name: &PCWSTR, _result: HRESULT, _created: Ref<IShellItem>);
            PreMoveItem(_flags: u32, _source: Ref<IShellItem>, _dest: Ref<IShellItem>, _name: &PCWSTR);
            PostMoveItem(_flags: u32, _source: Ref<IShellItem>, _dest: Ref<IShellItem>, _name: &PCWSTR, _result: HRESULT, _created: Ref<IShellItem>);
            PreCopyItem(_flags: u32, _source: Ref<IShellItem>, _dest: Ref<IShellItem>, _name: &PCWSTR);
            PostCopyItem(_flags: u32, _source: Ref<IShellItem>, _dest: Ref<IShellItem>, _name: &PCWSTR, _result: HRESULT, _created: Ref<IShellItem>);
            PreNewItem(_flags: u32, _dest: Ref<IShellItem>, _name: &PCWSTR);
            PostNewItem(_flags: u32, _dest: Ref<IShellItem>, _name: &PCWSTR, _template: &PCWSTR, _attributes: u32, _result: HRESULT, _created: Ref<IShellItem>);
            UpdateProgress(_total: u32, _done: u32);
            ResetTimer();
            PauseTimer();
            ResumeTimer();
        }
    }

    pub fn trash(path: &Path) -> Result<(), String> {
        let wide = shell_path(path)?;
        let recycled = Arc::new(AtomicBool::new(false));
        // Never answer Yes automatically to a shell warning about permanent deletion.
        let result = (|| unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
            let _com = Com;
            let operation: IFileOperation =
                CoCreateInstance(&FileOperation, None, CLSCTX_INPROC_SERVER)?;
            let item: IShellItem = SHCreateItemFromParsingName(PCWSTR(wide.as_ptr()), None)?;
            let sink: IFileOperationProgressSink = RecycleOnly(recycled.clone()).into();
            operation.SetOperationFlags(
                FOFX_RECYCLEONDELETE
                    | FOF_ALLOWUNDO
                    | FOF_WANTNUKEWARNING
                    | FOF_SILENT
                    | FOF_NO_CONNECTED_ELEMENTS,
            )?;
            operation.DeleteItem(&item, &sink)?;
            operation.PerformOperations()?;
            operation.GetAnyOperationsAborted()
        })();
        match result {
            Ok(aborted) if !aborted.as_bool() && recycled.load(Ordering::Relaxed) => Ok(()),
            Ok(_) => {
                Err("The Recycle Bin did not accept the item. Try vault trash instead.".into())
            }
            Err(error) => Err(format!("The Recycle Bin did not accept the item. {error}")),
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
mod platform {
    use super::Path;

    pub fn open(_: &Path, _: bool) -> Result<(), String> {
        Err("Native file actions are not supported on this operating system.".into())
    }

    pub fn trash(_: &Path) -> Result<(), String> {
        Err("System trash is not supported on this operating system.".into())
    }
}
