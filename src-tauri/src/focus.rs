#[derive(Default)]
pub struct ExternalFocus {
    #[cfg(target_os = "macos")]
    pid: Option<i32>,
}

impl ExternalFocus {
    pub fn remember() -> Self {
        #[cfg(target_os = "macos")]
        {
            use objc2_app_kit::NSWorkspace;
            let owner = NSWorkspace::sharedWorkspace().frontmostApplication();
            Self {
                pid: owner
                    .map(|app| app.processIdentifier())
                    .filter(|pid| *pid > 0 && u32::try_from(*pid).ok() != Some(std::process::id())),
            }
        }
        #[cfg(not(target_os = "macos"))]
        Self {}
    }

    pub fn restore(self) {
        #[cfg(target_os = "macos")]
        {
            use objc2_app_kit::{NSApplicationActivationOptions, NSRunningApplication};
            let current = NSRunningApplication::currentApplication();
            if let Some(previous) = self
                .pid
                .and_then(NSRunningApplication::runningApplicationWithProcessIdentifier)
            {
                // Do not take focus back if the user switched somewhere else during capture.
                if current.isActive() && !previous.isTerminated() {
                    let _ = previous.activateWithOptions(NSApplicationActivationOptions::empty());
                }
            }
        }
    }
}
