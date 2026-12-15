//! Desktop adapter for GitHub's official Copilot language server, over stdio.
//! No installation, workspace discovery, or HTTP/OAuth implementation here.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    env,
    ffi::{OsStr, OsString},
    io::{self, BufRead, BufReader, Write},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, RecvTimeoutError, SyncSender, TryRecvError},
        Mutex, TryLockError,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{Manager, WebviewWindow};

const DEVICE_URL: &str = "https://github.com/login/device";
const FINISH_DEVICE_FLOW: &str = "github.copilot.finishDeviceFlow";
// An unopened, synthetic file URI. No vault name, root, filename, or path is
// transferred, and the synthetic document is never written to disk.
const DOCUMENT_URI: &str = if cfg!(windows) {
    "file:///C:/__writeback_copilot__/context.md"
} else {
    "file:///__writeback_copilot__/context.md"
};
const PREFIX_MAX: usize = 8 * 1024;
const SUFFIX_MAX: usize = 2 * 1024;
const INSERTION_MAX: usize = 4 * 1024;
const FRAME_MAX: usize = 1024 * 1024;
const QUEUE_SIZE: usize = 16;
const RESPONSE_TIMEOUT: Duration = Duration::from_secs(8);
const COMPLETION_TIMEOUT: Duration = Duration::from_secs(5);
const DEVICE_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const SHUTDOWN_TIMEOUT: Duration = Duration::from_millis(250);
const SHUTDOWN_CHECK: Duration = Duration::from_millis(50);

#[derive(Default)]
pub(crate) struct CopilotState {
    session: Mutex<Option<Session>>,
    exiting: AtomicBool,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
enum Status {
    Stopped,
    SignedOut,
    Pending,
    Authorized,
    NotAuthorized,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StatusReply {
    state: Status,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SignInReply {
    state: Status,
    #[serde(skip_serializing_if = "Option::is_none")]
    verification_uri: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    user_code: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
enum Error {
    MissingExecutable,
    Start,
    Disconnected,
    Timeout,
    Protocol,
    Rejected,
    SignIn,
    Closed,
    Busy,
    Consent(String),
}

impl Error {
    fn message(self) -> String {
        // Never echo server errors, diagnostics, subprocess stderr, device-flow
        // arguments, or snippets of the user's document to logs or the UI.
        match self {
            Self::MissingExecutable => "Install GitHub's official copilot-language-server and put it on PATH, or set WRITEBACK_COPILOT_LANGUAGE_SERVER to its absolute executable path before launching Writeback.",
            Self::Start => "Writeback could not start the GitHub Copilot language server.",
            Self::Disconnected => "The GitHub Copilot language server stopped. Connect it again in settings.",
            Self::Timeout => "The GitHub Copilot language server did not respond in time.",
            Self::Protocol => "The GitHub Copilot language server returned an unexpected response. Check that the official server is up to date.",
            Self::Rejected => "The GitHub Copilot language server could not complete the request.",
            Self::SignIn => "GitHub Copilot sign-in did not finish. Start sign-in again.",
            Self::Closed => "The GitHub Copilot session has stopped.",
            Self::Busy => "The GitHub Copilot session is busy.",
            Self::Consent(message) => return message,
        }
        .into()
    }

    fn reset_session(&self) -> bool {
        matches!(
            self,
            Self::Disconnected | Self::Timeout | Self::Protocol | Self::Closed
        )
    }
}

type Result<T> = std::result::Result<T, Error>;

async fn in_settings<T: Send + 'static>(
    window: WebviewWindow,
    f: impl FnOnce(&CopilotState) -> Result<T> + Send + 'static,
) -> std::result::Result<T, String> {
    crate::main_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || f(&window.state::<CopilotState>()))
        .await
        .map_err(|_| Error::Busy.message())?
        .map_err(Error::message)
}

#[tauri::command]
pub(crate) async fn copilot_status(
    window: WebviewWindow,
) -> std::result::Result<StatusReply, String> {
    in_settings(window, |state| {
        state.with_session(|session, exiting| {
            let state = match session {
                Some(session) => session.status(exiting)?,
                None => Status::Stopped,
            };
            Ok(StatusReply { state })
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn copilot_resume(
    window: WebviewWindow,
) -> std::result::Result<StatusReply, String> {
    in_settings(window, |state| state.connect(false)).await
}

#[tauri::command]
pub(crate) async fn copilot_reconnect(
    window: WebviewWindow,
) -> std::result::Result<StatusReply, String> {
    in_settings(window, |state| state.connect(true)).await
}

#[tauri::command]
pub(crate) async fn copilot_sign_in_start(
    window: WebviewWindow,
) -> std::result::Result<SignInReply, String> {
    in_settings(window, |state| {
        state.with_session(|session, exiting| {
            if session.is_none() {
                *session = Some(Session::start(exiting)?);
            }
            session.as_mut().expect("session started").sign_in(exiting)
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn copilot_sign_in_finish(
    window: WebviewWindow,
) -> std::result::Result<StatusReply, String> {
    in_settings(window, |state| {
        state.with_session(|session, exiting| {
            let session = session.as_mut().ok_or(Error::Closed)?;
            session.finish_sign_in(exiting)?;
            Ok(StatusReply {
                state: session.state(),
            })
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn copilot_sign_out(
    window: WebviewWindow,
) -> std::result::Result<StatusReply, String> {
    in_settings(window, |state| {
        state.with_session(|session, exiting| {
            let mut active = match session.take() {
                Some(active) => active,
                None => Session::start(exiting)?,
            };
            active.cancel_flow()?;
            active.request("signOut", json!({}), RESPONSE_TIMEOUT, exiting)?;
            active.stop();
            Ok(StatusReply {
                state: Status::SignedOut,
            })
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn copilot_stop(
    window: WebviewWindow,
) -> std::result::Result<StatusReply, String> {
    in_settings(window, |state| {
        state.with_session(|session, _| {
            if let Some(mut session) = session.take() {
                session.stop();
            }
            Ok(StatusReply {
                state: Status::Stopped,
            })
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn copilot_complete(
    window: WebviewWindow,
    prefix: String,
    suffix: String,
    workspace: String,
    sample: bool,
) -> std::result::Result<Option<String>, String> {
    let source = window.clone();
    in_settings(window, move |state| {
        // Never queue a backlog of old snippets for the provider. The frontend
        // still needs to discard late results and verify the original caret.
        let mut session = match state.session.try_lock() {
            Ok(session) => session,
            Err(TryLockError::WouldBlock) => return Ok(None),
            Err(TryLockError::Poisoned(_)) => return Err(Error::Busy),
        };
        let Some(active) = session.as_mut() else {
            return Ok(None);
        };
        let (prefix, suffix) = if sample {
            crate::ai_consent::verify_test(&source, &workspace, "copilot", "")
                .map_err(Error::Consent)?;
            (crate::ai_http::SAMPLE_PREFIX, "")
        } else {
            crate::ai_consent::verify_note(&source, &workspace, "copilot", "")
                .map_err(Error::Consent)?;
            (prefix.as_str(), suffix.as_str())
        };
        let result = active.complete(prefix, suffix, &state.exiting);
        if result.as_ref().is_err_and(Error::reset_session) {
            session.take();
        }
        result
    })
    .await
}

impl CopilotState {
    fn connect(&self, reconnect: bool) -> Result<StatusReply> {
        self.with_session(|session, exiting| {
            if let Some(mut old_session) = session.take_if(|_| reconnect) {
                old_session.stop();
            }
            let state = if let Some(active) = session {
                active.status(exiting)?
            } else {
                // Initialization includes checkStatus but not signIn/signOut.
                let active = Session::start(exiting)?;
                let state = active.state();
                *session = Some(active);
                state
            };
            Ok(StatusReply { state })
        })
    }

    fn with_session<T>(
        &self,
        f: impl FnOnce(&mut Option<Session>, &AtomicBool) -> Result<T>,
    ) -> Result<T> {
        let mut session = self.session.lock().map_err(|_| Error::Busy)?;
        if self.exiting.load(Ordering::Acquire) {
            return Err(Error::Closed);
        }
        let result = f(&mut session, &self.exiting);
        if result.as_ref().is_err_and(Error::reset_session) {
            session.take();
        }
        result
    }

    /// Call on Tauri's RunEvent::Exit: child processes must not outlive the app.
    pub(crate) fn shutdown(&self) {
        self.exiting.store(true, Ordering::Release);
        let mut session = self.session.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(mut session) = session.take() {
            session.stop();
        }
    }
}

struct DeviceFlow {
    code: String,
    arguments: Vec<Value>,
    request: Option<u64>,
    expires: Instant,
}

struct Session {
    lsp: Transport,
    next_id: u64,
    version: u64,
    auth: Status,
    auth_dirty: bool,
    flow: Option<DeviceFlow>,
    flow_failed: bool,
}

impl Session {
    fn start(exiting: &AtomicBool) -> Result<Self> {
        if exiting.load(Ordering::Acquire) {
            return Err(Error::Closed);
        }
        let mut session = Self::new(Transport::spawn()?);
        session.initialize(exiting)?;
        Ok(session)
    }

    fn new(lsp: Transport) -> Self {
        Self {
            lsp,
            next_id: 0,
            version: 0,
            auth: Status::SignedOut,
            auth_dirty: false,
            flow: None,
            flow_failed: false,
        }
    }

    fn initialize(&mut self, exiting: &AtomicBool) -> Result<()> {
        let initialized = self.request(
            "initialize",
            json!({
                "processId": std::process::id(),
                "rootUri": null,
                "workspaceFolders": [],
                "capabilities": {
                    "general": { "positionEncodings": ["utf-16"] },
                    "window": { "showDocument": { "support": true } },
                    "workspace": { "configuration": true },
                    "textDocument": { "inlineCompletion": { "dynamicRegistration": false } },
                },
                "initializationOptions": {
                    "editorInfo": { "name": "Writeback", "version": env!("CARGO_PKG_VERSION") },
                    "editorPluginInfo": { "name": "Writeback Copilot", "version": env!("CARGO_PKG_VERSION") },
                },
            }),
            RESPONSE_TIMEOUT,
            exiting,
        )?;
        if initialized
            .pointer("/capabilities/positionEncoding")
            .is_some_and(|x| x != "utf-16")
        {
            return Err(Error::Protocol);
        }
        self.notify("initialized", json!({}))?;
        self.notify(
            "workspace/didChangeConfiguration",
            json!({ "settings": settings() }),
        )?;
        self.check_auth(exiting)
    }

    fn state(&self) -> Status {
        if self.flow.is_some() {
            Status::Pending
        } else {
            self.auth
        }
    }

    fn check_auth(&mut self, exiting: &AtomicBool) -> Result<()> {
        self.auth_dirty = false;
        let result = self
            .request(
                "checkStatus",
                json!({ "localChecksOnly": false }),
                RESPONSE_TIMEOUT,
                exiting,
            )
            .inspect_err(|_| self.auth_dirty = true)?;
        self.auth = auth_status(&result).ok_or(Error::Protocol)?;
        if self.auth == Status::Authorized {
            self.flow = None;
            self.flow_failed = false;
        }
        Ok(())
    }

    fn status(&mut self, exiting: &AtomicBool) -> Result<Status> {
        self.drain()?;
        if self
            .flow
            .as_ref()
            .is_some_and(|flow| Instant::now() >= flow.expires)
        {
            self.cancel_flow()?;
            self.flow_failed = true;
        }
        if self.auth_dirty {
            self.check_auth(exiting)?;
        }
        if std::mem::take(&mut self.flow_failed) {
            return Err(Error::SignIn);
        }
        Ok(self.state())
    }

    fn sign_in(&mut self, exiting: &AtomicBool) -> Result<SignInReply> {
        self.flow_failed = false;
        match self.status(exiting) {
            Ok(_) | Err(Error::SignIn) => (),
            Err(error) => return Err(error),
        }
        if self.auth != Status::Authorized && self.flow.is_none() {
            let result = self.request("signIn", json!({}), RESPONSE_TIMEOUT, exiting)?;
            if let Some(status) = auth_status(&result) {
                if status == Status::Authorized {
                    // A stored sign-in may not have an active Copilot entitlement.
                    self.check_auth(exiting)?;
                } else {
                    self.auth = status;
                }
            } else {
                let code = result
                    .get("userCode")
                    .and_then(Value::as_str)
                    .filter(|code| {
                        !code.is_empty()
                            && code.len() <= 32
                            && code.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                    })
                    .ok_or(Error::Protocol)?;
                if result.pointer("/command/command").and_then(Value::as_str)
                    != Some(FINISH_DEVICE_FLOW)
                {
                    return Err(Error::Protocol);
                }
                let arguments = match result.pointer("/command/arguments") {
                    None | Some(Value::Null) => vec![],
                    Some(Value::Array(arguments)) => arguments.clone(),
                    _ => return Err(Error::Protocol),
                };
                self.flow = Some(DeviceFlow {
                    code: code.into(),
                    arguments,
                    request: None,
                    expires: Instant::now() + DEVICE_TIMEOUT,
                });
            }
        }
        Ok(SignInReply {
            state: self.state(),
            verification_uri: self.flow.as_ref().map(|_| DEVICE_URL),
            user_code: self.flow.as_ref().map(|flow| flow.code.clone()),
        })
    }

    fn finish_sign_in(&mut self, exiting: &AtomicBool) -> Result<()> {
        self.status(exiting)?;
        // The UI opens DEVICE_URL in the system browser when the user clicks
        // Continue. The server owns polling; subsequent status calls pump LSP.
        if let Some(flow) = self.flow.as_ref().filter(|flow| flow.request.is_none()) {
            let params = json!({ "command": FINISH_DEVICE_FLOW, "arguments": flow.arguments });
            let id = self.send_request("workspace/executeCommand", params)?;
            if let Some(flow) = self.flow.as_mut() {
                flow.request = Some(id);
            }
        }
        Ok(())
    }

    fn cancel_flow(&mut self) -> Result<()> {
        if let Some(id) = self.flow.take().and_then(|flow| flow.request) {
            self.notify("$/cancelRequest", json!({ "id": id }))?;
        }
        Ok(())
    }

    fn complete(
        &mut self,
        prefix: &str,
        suffix: &str,
        exiting: &AtomicBool,
    ) -> Result<Option<String>> {
        if self.status(exiting)? != Status::Authorized {
            return Ok(None);
        }
        let context = Context::new(prefix, suffix);
        if context.caret == 0 || (prefix.ends_with('\r') && suffix.starts_with('\n')) {
            return Ok(None);
        }
        self.version += 1;
        // Each call is a short-lived, complete LSP document. No open document
        // is ever modified, so incremental didChange is not needed.
        self.notify("textDocument/didOpen", json!({ "textDocument": {
            "uri": DOCUMENT_URI, "languageId": "markdown", "version": self.version, "text": context.text,
        }}))?;
        let completion = self.request(
            "textDocument/inlineCompletion",
            json!({
                "textDocument": { "uri": DOCUMENT_URI, "version": self.version },
                "position": context.position,
                "context": { "triggerKind": 2 },
                "formattingOptions": { "tabSize": 4, "insertSpaces": true },
            }),
            COMPLETION_TIMEOUT,
            exiting,
        );
        let closed = self.notify(
            "textDocument/didClose",
            json!({ "textDocument": { "uri": DOCUMENT_URI } }),
        );
        closed?;
        candidate(&context, completion?)
    }

    fn stop(&mut self) {
        let _ = self.cancel_flow();
        let _ = self.request(
            "shutdown",
            Value::Null,
            SHUTDOWN_TIMEOUT,
            &AtomicBool::new(false),
        );
        let _ = self.notify("exit", Value::Null);
        let deadline = Instant::now() + SHUTDOWN_TIMEOUT;
        while !self.lsp.has_exited() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(10));
        }
        self.lsp.kill();
    }

    fn request(
        &mut self,
        method: &str,
        params: Value,
        timeout: Duration,
        exiting: &AtomicBool,
    ) -> Result<Value> {
        if exiting.load(Ordering::Acquire) {
            return Err(Error::Closed);
        }
        let id = self.send_request(method, params)?;
        let deadline = Instant::now() + timeout;
        loop {
            if exiting.load(Ordering::Acquire) {
                return Err(Error::Closed);
            }
            let remain = deadline.saturating_duration_since(Instant::now());
            if remain.is_zero() {
                let _ = self.notify("$/cancelRequest", json!({ "id": id }));
                return Err(Error::Timeout);
            }
            match self.lsp.incoming.recv_timeout(remain.min(SHUTDOWN_CHECK)) {
                Ok(message) => {
                    if message.get("method").is_none()
                        && message.get("id").and_then(Value::as_u64) == Some(id)
                    {
                        return rpc_result(message);
                    }
                    self.handle(message)?;
                }
                Err(RecvTimeoutError::Timeout) => continue,
                Err(RecvTimeoutError::Disconnected) => return Err(Error::Disconnected),
            }
        }
    }

    fn send_request(&mut self, method: &str, params: Value) -> Result<u64> {
        self.next_id += 1;
        let id = self.next_id;
        let mut message = json!({ "jsonrpc": "2.0", "id": id, "method": method });
        if !params.is_null() {
            message["params"] = params;
        }
        self.lsp.send(message)?;
        Ok(id)
    }

    fn notify(&self, method: &str, params: Value) -> Result<()> {
        let mut message = json!({ "jsonrpc": "2.0", "method": method });
        if !params.is_null() {
            message["params"] = params;
        }
        self.lsp.send(message)
    }

    fn drain(&mut self) -> Result<()> {
        // Bound time under the session lock even with a noisy server.
        for _ in 0..QUEUE_SIZE * 2 {
            match self.lsp.incoming.try_recv() {
                Ok(message) => self.handle(message)?,
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => return Err(Error::Disconnected),
            }
        }
        Ok(())
    }

    fn handle(&mut self, message: Value) -> Result<()> {
        match (
            message.get("method").and_then(Value::as_str),
            message.get("id"),
        ) {
            (Some("window/showDocument"), Some(id)) => {
                // The renderer owns the explicit browser launch for exactly
                // this URL. Do not execute arbitrary URLs or file paths.
                let success = self
                    .flow
                    .as_ref()
                    .is_some_and(|flow| flow.request.is_some())
                    && message.pointer("/params/uri").and_then(Value::as_str) == Some(DEVICE_URL)
                    && message.pointer("/params/external").and_then(Value::as_bool) == Some(true);
                self.lsp
                    .send(json!({"jsonrpc": "2.0", "id": id, "result": { "success": success }}))?;
            }
            (Some("workspace/configuration"), Some(id)) => {
                let config = settings();
                let result = message
                    .pointer("/params/items")
                    .and_then(Value::as_array)
                    .map(|items| {
                        items
                            .iter()
                            .map(|item| match item.get("section").and_then(Value::as_str) {
                                Some("telemetry") => config["telemetry"].clone(),
                                Some("telemetry.telemetryLevel") => {
                                    config["telemetry"]["telemetryLevel"].clone()
                                }
                                Some("") | None => config.clone(),
                                _ => Value::Null,
                            })
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default();
                self.lsp
                    .send(json!({"jsonrpc": "2.0", "id": id, "result": result }))?;
            }
            (Some(_), Some(id)) => {
                self.lsp.send(json!({"jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": "Method not supported" }}))?;
            }
            (Some("didChangeStatus"), None) => {
                match message.pointer("/params/kind").and_then(Value::as_str) {
                    Some("Normal")
                        if self
                            .flow
                            .as_ref()
                            .is_some_and(|flow| flow.request.is_some()) =>
                    {
                        self.auth_dirty = true
                    }
                    Some("Error") if self.auth == Status::Authorized => self.auth_dirty = true,
                    _ => (),
                }
            }
            (None, Some(id))
                if self.flow.as_ref().and_then(|flow| flow.request) == id.as_u64()
                    && id.is_u64() =>
            {
                self.flow = None;
                match rpc_result(message) {
                    Ok(result) => {
                        if let Some(status) = auth_status(&result) {
                            self.auth = status;
                        } else {
                            // Some versions signal success via didChangeStatus
                            // rather than returning an authorization result.
                            self.auth_dirty = true;
                        }
                    }
                    Err(_) => {
                        self.auth_dirty = true;
                        self.flow_failed = true;
                    }
                }
            }
            _ => (),
        }
        Ok(())
    }
}

fn settings() -> Value {
    json!({ "telemetry": { "telemetryLevel": "off" } })
}

fn auth_status(value: &Value) -> Option<Status> {
    Some(match value.get("status")?.as_str()? {
        // Like Zed, permit the server's tentative status for an identified
        // account. GitHub still checks entitlement when serving predictions.
        "OK" | "AlreadySignedIn" | "MaybeOk"
            if value
                .get("user")
                .and_then(Value::as_str)
                .is_some_and(|user| !user.is_empty()) =>
        {
            Status::Authorized
        }
        "MaybeOk" | "NotAuthorized" => Status::NotAuthorized,
        "OK" | "NotSignedIn" | "AlreadySignedIn" => Status::SignedOut,
        _ => return None,
    })
}

fn rpc_result(mut value: Value) -> Result<Value> {
    if value.get("error").is_some() {
        return Err(Error::Rejected);
    }
    value
        .as_object_mut()
        .and_then(|value| value.remove("result"))
        .ok_or(Error::Protocol)
}

struct Transport {
    process: Option<Process>,
    incoming: Receiver<Value>,
    outgoing: SyncSender<Value>,
}

struct Process {
    child: Child,
    _working_dir: tempfile::TempDir,
}

impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Transport {
    fn spawn() -> Result<Self> {
        let fallback: &[&str] = if cfg!(target_os = "macos") {
            &["/opt/homebrew/bin", "/usr/local/bin"]
        } else {
            &[]
        };
        let path = copilot_path(env::var_os("PATH"), fallback)?;
        let executable = resolve_executable(path.as_deref().unwrap_or_default())?;
        let working_dir = tempfile::tempdir().map_err(|_| Error::Start)?;
        let mut command = Command::new(executable);
        command
            .arg("--stdio")
            .current_dir(working_dir.path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .env_clear();
        // npm launchers use /usr/bin/env node, so the child needs the same
        // macOS fallback directories that we used to locate the executable.
        if let Some(path) = path {
            command.env("PATH", path);
        }
        // Do not hand over unrelated parent-process credentials (e.g. GH_TOKEN,
        // API keys or NODE_OPTIONS). Retain only runtime and config locations.
        for key in [
            "HOME",
            "USERPROFILE",
            "SYSTEMROOT",
            "WINDIR",
            "APPDATA",
            "LOCALAPPDATA",
            "XDG_CONFIG_HOME",
            "XDG_CACHE_HOME",
            "XDG_DATA_HOME",
            "TMPDIR",
            "TMP",
            "TEMP",
            "LANG",
            "LC_ALL",
        ] {
            if let Some(value) = env::var_os(key) {
                command.env(key, value);
            }
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let child = command.spawn().map_err(|_| Error::Start)?;
        let mut process = Process {
            child,
            _working_dir: working_dir,
        };
        let stdin = process.child.stdin.take().ok_or(Error::Start)?;
        let stdout = process.child.stdout.take().ok_or(Error::Start)?;
        let (incoming_tx, incoming) = mpsc::sync_channel(QUEUE_SIZE);
        let (outgoing, outgoing_rx) = mpsc::sync_channel(QUEUE_SIZE);
        thread::Builder::new()
            .name("copilot-stdout".into())
            .spawn(move || {
                let mut reader = BufReader::new(stdout);
                while let Ok(message) = read_frame(&mut reader) {
                    if incoming_tx.send(message).is_err() {
                        break;
                    }
                }
            })
            .map_err(|_| Error::Start)?;
        thread::Builder::new()
            .name("copilot-stdin".into())
            .spawn(move || {
                let mut writer = stdin;
                while let Ok(message) = outgoing_rx.recv() {
                    if write_frame(&mut writer, &message).is_err() {
                        break;
                    }
                }
            })
            .map_err(|_| Error::Start)?;
        Ok(Self {
            process: Some(process),
            incoming,
            outgoing,
        })
    }

    fn send(&self, message: Value) -> Result<()> {
        self.outgoing
            .try_send(message)
            .map_err(|_| Error::Disconnected)
    }

    fn has_exited(&mut self) -> bool {
        self.process
            .as_mut()
            .is_none_or(|process| process.child.try_wait().ok().flatten().is_some())
    }

    fn kill(&mut self) {
        self.process.take();
    }
}

fn copilot_path(parent: Option<OsString>, fallback: &[&str]) -> Result<Option<OsString>> {
    if fallback.is_empty() {
        return Ok(parent);
    }
    let mut directories: Vec<_> = env::split_paths(parent.as_deref().unwrap_or_default())
        .filter(|directory| directory.is_absolute())
        .collect();
    for directory in fallback.iter().map(PathBuf::from) {
        if !directories.contains(&directory) {
            directories.push(directory);
        }
    }
    env::join_paths(directories)
        .map(Some)
        .map_err(|_| Error::Start)
}

fn resolve_executable(path: &OsStr) -> Result<PathBuf> {
    let name = if cfg!(windows) {
        "copilot-language-server.exe"
    } else {
        "copilot-language-server"
    };
    if let Some(path) = env::var_os("WRITEBACK_COPILOT_LANGUAGE_SERVER").map(PathBuf::from) {
        return if path.is_absolute() && executable_file(&path) {
            Ok(path)
        } else {
            Err(Error::MissingExecutable)
        };
    }
    env::split_paths(path)
        .filter(|directory| directory.is_absolute())
        .map(|directory| directory.join(name))
        .find(|path| executable_file(path))
        .ok_or(Error::MissingExecutable)
}

fn executable_file(path: &std::path::Path) -> bool {
    path.metadata().is_ok_and(|metadata| {
        if !metadata.is_file() {
            return false;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            metadata.permissions().mode() & 0o111 != 0
        }
        #[cfg(not(unix))]
        {
            path.extension()
                .is_some_and(|extension| extension.eq_ignore_ascii_case("exe"))
        }
    })
}

fn read_frame(reader: &mut impl BufRead) -> io::Result<Value> {
    let invalid = || io::Error::new(io::ErrorKind::InvalidData, "Invalid Copilot LSP frame");
    let mut remaining = 8 * 1024;
    let mut length = None;
    loop {
        let mut header = Vec::new();
        // `read_until` alone could allocate without bound on an unterminated header.
        let read =
            std::io::Read::take(&mut *reader, remaining as u64).read_until(b'\n', &mut header)?;
        if read == 0 || !header.ends_with(b"\r\n") {
            return Err(invalid());
        }
        remaining -= read;
        if header == b"\r\n" {
            break;
        }
        let header = std::str::from_utf8(&header[..header.len() - 2]).map_err(|_| invalid())?;
        let (name, value) = header.split_once(':').ok_or_else(invalid)?;
        if name.eq_ignore_ascii_case("Content-Length") {
            let parsed = value.trim().parse::<usize>().map_err(|_| invalid())?;
            if length.is_some() || parsed == 0 || parsed > FRAME_MAX {
                return Err(invalid());
            }
            length = Some(parsed);
        }
    }
    let mut payload = vec![0; length.ok_or_else(invalid)?];
    reader.read_exact(&mut payload)?;
    let value: Value = serde_json::from_slice(&payload).map_err(|_| invalid())?;
    if value.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
        return Err(invalid());
    }
    Ok(value)
}

fn write_frame(writer: &mut impl Write, message: &Value) -> io::Result<()> {
    let payload = serde_json::to_vec(message)?;
    write!(writer, "Content-Length: {}\r\n\r\n", payload.len())?;
    writer.write_all(&payload)?;
    writer.flush()
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
struct Position {
    line: usize,
    character: usize,
}

#[derive(Deserialize)]
struct Range {
    start: Position,
    end: Position,
}

struct Context {
    text: String,
    caret: usize,
    position: Position,
}

impl Context {
    fn new(prefix: &str, suffix: &str) -> Self {
        let mut start = prefix.len().saturating_sub(PREFIX_MAX);
        while !prefix.is_char_boundary(start) {
            start += 1;
        }
        let mut end = suffix.len().min(SUFFIX_MAX);
        while !suffix.is_char_boundary(end) {
            end -= 1;
        }
        let prefix = normalize_line_endings(&prefix[start..]);
        let suffix = &suffix[..end];
        let position = Position {
            line: prefix.bytes().filter(|byte| *byte == b'\n').count(),
            character: prefix
                .rsplit('\n')
                .next()
                .unwrap_or_default()
                .encode_utf16()
                .count(),
        };
        let caret = prefix.len();
        let text = prefix + &normalize_line_endings(suffix);
        Self {
            text,
            caret,
            position,
        }
    }

    // UTF-16 LSP offsets must be exact: never clamp an invalid offset, split
    // a surrogate pair, or interpret a position outside the synthetic buffer.
    fn offset(&self, position: Position) -> Option<usize> {
        let mut offset = 0;
        for (index, line) in self.text.split('\n').enumerate() {
            if index == position.line {
                let mut units = 0;
                for (index, ch) in line.char_indices() {
                    if units == position.character {
                        return Some(offset + index);
                    }
                    units += ch.len_utf16();
                    if units > position.character {
                        return None;
                    }
                }
                return (units == position.character).then_some(offset + line.len());
            }
            offset += line.len() + 1;
        }
        None
    }
}

fn normalize_line_endings(text: &str) -> String {
    text.replace("\r\n", "\n").replace('\r', "\n")
}

fn candidate(context: &Context, value: Value) -> Result<Option<String>> {
    let items = match &value {
        Value::Null => return Ok(None),
        Value::Array(items) => items, // Both LSP result shapes are valid.
        result => result
            .get("items")
            .and_then(Value::as_array)
            .ok_or(Error::Protocol)?,
    };
    Ok(items.iter().find_map(|item| insertion_only(context, item)))
}

fn insertion_only(context: &Context, item: &Value) -> Option<String> {
    let proposed = normalize_line_endings(item.get("insertText")?.as_str()?);
    // Require an explicit replacement range. A missing range has no
    // unambiguous insertion semantics across editor integrations.
    let range = Range::deserialize(item.get("range")?).ok()?;
    if range.start.line != range.end.line {
        return None;
    }
    let (start, end) = (context.offset(range.start)?, context.offset(range.end)?);
    if !(start <= context.caret && context.caret <= end) {
        return None;
    }
    // range is a *replacement*, not a span to delete blindly. An insertion
    // at the caret is equivalent iff both covered sides survive verbatim.
    let prefix = &context.text[start..context.caret];
    let suffix = &context.text[context.caret..end];
    let insertion = proposed.strip_prefix(prefix)?.strip_suffix(suffix)?;
    if insertion.trim().is_empty()
        || insertion.len() > INSERTION_MAX
        || insertion
            .chars()
            .any(|ch| ch.is_control() && ch != '\n' && ch != '\t')
    {
        return None;
    }
    Some(insertion.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(text: &str, start: (usize, usize), end: (usize, usize)) -> Value {
        json!({
            "insertText": text,
            "range": {
                "start": { "line": start.0, "character": start.1 },
                "end": { "line": end.0, "character": end.1 },
            },
        })
    }

    #[cfg(unix)]
    #[test]
    fn copilot_child_path_includes_gui_fallbacks_for_node() {
        let fallback = ["/opt/homebrew/bin", "/usr/local/bin"];
        let finder_path = "/usr/bin:/bin:/usr/sbin:/sbin";
        assert_eq!(
            copilot_path(Some(finder_path.into()), &fallback).unwrap(),
            Some(format!("{finder_path}:/opt/homebrew/bin:/usr/local/bin").into())
        );
        assert_eq!(
            copilot_path(Some("/usr/local/bin::relative:/usr/bin".into()), &fallback).unwrap(),
            Some("/usr/local/bin:/usr/bin:/opt/homebrew/bin".into())
        );
        assert_eq!(
            copilot_path(None, &fallback).unwrap(),
            Some("/opt/homebrew/bin:/usr/local/bin".into())
        );
        assert_eq!(copilot_path(None, &[]).unwrap(), None);
    }

    #[test]
    fn context_preserves_nearest_text_and_utf16_caret() {
        let prefix = format!("secret-{}\r\n🦀ab", "é".repeat(PREFIX_MAX));
        let suffix = format!("suffix-{}-secret", "🦀".repeat(SUFFIX_MAX));
        let ctx = Context::new(&prefix, &suffix);
        assert!(ctx.caret <= PREFIX_MAX);
        assert!(ctx.text.len() - ctx.caret <= SUFFIX_MAX);
        assert!(!ctx.text.contains("secret"));
        assert!(ctx.text[..ctx.caret].ends_with("\n🦀ab"));
        assert!(ctx.text[ctx.caret..].starts_with("suffix-🦀"));
        assert_eq!(
            ctx.position,
            Position {
                line: 1,
                character: 4
            }
        );
        assert_eq!(ctx.offset(ctx.position), Some(ctx.caret));
        assert_eq!(
            ctx.offset(Position {
                line: 1,
                character: 1
            }),
            None
        );
    }

    #[test]
    fn extracts_only_exact_equivalent_insertions() {
        let ctx = Context::new("hello\n🦀ab", "cd\nworld");
        assert_eq!(
            insertion_only(&ctx, &item("🦀ab…cd", (1, 0), (1, 6))).as_deref(),
            Some("…")
        );
        assert_eq!(
            insertion_only(&ctx, &item("ab\r\nnew", (1, 2), (1, 4))).as_deref(),
            Some("\nnew")
        );
        assert_eq!(
            insertion_only(&ctx, &item("!", (1, 4), (1, 4))).as_deref(),
            Some("!")
        );
        for invalid in [
            item("🦀xx…cd", (1, 0), (1, 6)),
            item("🦀ab…zz", (1, 0), (1, 6)),
            item("🦀abcd", (1, 0), (1, 6)),
            item("…", (1, 1), (1, 4)), // Inside surrogate pair.
            item("…", (1, 4), (1, 7)), // Beyond line.
            item("…", (1, 5), (1, 6)), // To the right of caret.
            item("…", (1, 0), (1, 2)), // To the left of caret.
            item("…", (0, 0), (1, 4)), // Multiline replacement.
            item("\u{0000}x", (1, 4), (1, 4)),
            json!({"insertText": "no range"}),
            json!({"insertText": {"kind": "snippet", "value": "$1"}}),
        ] {
            assert_eq!(insertion_only(&ctx, &invalid), None, "{invalid}");
        }
        let fallback = item("!", (1, 4), (1, 4));
        assert_eq!(
            candidate(&ctx, json!({"items": [null, fallback]}))
                .unwrap()
                .as_deref(),
            Some("!")
        );
        assert_eq!(candidate(&ctx, Value::Null).unwrap(), None);
    }

    #[test]
    fn parses_bounded_byte_framing() {
        let one = json!({ "jsonrpc": "2.0", "id": 1, "result": "🦀" });
        let two = json!({ "jsonrpc": "2.0", "id": 2, "result": null });
        let mut bytes = vec![];
        write_frame(&mut bytes, &one).unwrap();
        write_frame(&mut bytes, &two).unwrap();
        let mut reader = BufReader::with_capacity(3, bytes.as_slice());
        assert_eq!(read_frame(&mut reader).unwrap(), one);
        assert_eq!(read_frame(&mut reader).unwrap(), two);
        assert!(read_frame(&mut reader).is_err());
        for mut malformed in [
            b"Content-Length: 65536000\r\n\r\n".as_slice(),
            b"Content-Length: 1\r\nContent-Length: 1\r\n\r\n1",
            b"Content-Length: 30\r\n\r\n{}",
            b"Content-Type: application/json\r\n\r\n{}",
            &vec![b'x'; 10000],
        ] {
            assert!(read_frame(&mut malformed).is_err());
        }
    }

    fn mock() -> (Session, SyncSender<Value>, Receiver<Value>) {
        let (send_to_client, incoming) = mpsc::sync_channel(QUEUE_SIZE);
        let (outgoing, receive_from_client) = mpsc::sync_channel(QUEUE_SIZE);
        (
            Session::new(Transport {
                process: None,
                incoming,
                outgoing,
            }),
            send_to_client,
            receive_from_client,
        )
    }

    fn recv(receiver: &Receiver<Value>) -> Value {
        receiver.recv_timeout(Duration::from_secs(2)).unwrap()
    }

    fn response(tx: &SyncSender<Value>, request: &Value, result: Value) {
        tx.send(json!({ "jsonrpc": "2.0", "id": request["id"], "result": result }))
            .unwrap();
    }

    #[test]
    fn mock_device_flow_and_completion_lifecycle() {
        let (mut client, tx, rx) = mock();
        let exiting = AtomicBool::new(false);
        let server = thread::spawn(move || {
            let init = recv(&rx);
            assert_eq!(init["method"], "initialize");
            assert!(init["params"]["rootUri"].is_null());
            assert_eq!(init["params"]["workspaceFolders"], json!([]));
            response(
                &tx,
                &init,
                json!({ "capabilities": { "positionEncoding": "utf-16" } }),
            );
            assert_eq!(recv(&rx)["method"], "initialized");
            let config = recv(&rx);
            assert_eq!(config["method"], "workspace/didChangeConfiguration");
            assert_eq!(
                config
                    .pointer("/params/settings/telemetry/telemetryLevel")
                    .unwrap(),
                "off"
            );
            let status = recv(&rx);
            assert_eq!(status["method"], "checkStatus");
            response(&tx, &status, json!({ "status": "NotSignedIn" }));
            let begin = recv(&rx);
            assert_eq!(begin["method"], "signIn");
            response(
                &tx,
                &begin,
                json!({ "userCode": "TEST-CODE", "command": { "command": FINISH_DEVICE_FLOW, "arguments": ["mock-opaque"] } }),
            );
            let finish = recv(&rx);
            assert_eq!(finish["method"], "workspace/executeCommand");
            assert_eq!(finish["params"]["command"], FINISH_DEVICE_FLOW);
            assert_eq!(finish["params"]["arguments"], json!(["mock-opaque"]));
            for (url, expected) in [
                ("https://github.com.evil.example/login/device", false),
                (DEVICE_URL, true),
            ] {
                tx.send(json!({ "jsonrpc": "2.0", "id": "open-device-link", "method": "window/showDocument", "params": { "uri": url, "external": true } })).unwrap();
                assert_eq!(recv(&rx)["result"]["success"], expected);
            }
            response(&tx, &finish, json!({ "status": "OK", "user": "test" }));
            let opened = recv(&rx);
            assert_eq!(opened["method"], "textDocument/didOpen");
            let document = &opened["params"]["textDocument"];
            assert_eq!(document["uri"], DOCUMENT_URI);
            assert_eq!(document["languageId"], "markdown");
            assert_eq!(document["text"], "🦀ab.");
            let request = recv(&rx);
            assert_eq!(request["method"], "textDocument/inlineCompletion");
            assert_eq!(
                request["params"]["position"],
                json!({ "line": 0, "character": 4 })
            );
            assert_eq!(
                request["params"]["textDocument"]["version"],
                document["version"]
            );
            response(
                &tx,
                &request,
                json!({"items": [item("abXYZ.", (0, 2), (0, 5))]}),
            );
            let close = recv(&rx);
            assert_eq!(close["method"], "textDocument/didClose");
            assert_eq!(close["params"]["textDocument"]["uri"], DOCUMENT_URI);
            let shutdown = recv(&rx);
            assert_eq!(shutdown["method"], "shutdown");
            response(&tx, &shutdown, Value::Null);
            assert_eq!(recv(&rx)["method"], "exit");
        });
        client.initialize(&exiting).unwrap();
        assert_eq!(client.complete("DO NOT SEND", "", &exiting).unwrap(), None);
        let prompt = client.sign_in(&exiting).unwrap();
        assert_eq!(prompt.state, Status::Pending);
        assert_eq!(prompt.verification_uri, Some(DEVICE_URL));
        assert_eq!(prompt.user_code.as_deref(), Some("TEST-CODE"));
        assert_eq!(
            client.complete("STILL DO NOT SEND", "", &exiting).unwrap(),
            None
        );
        client.finish_sign_in(&exiting).unwrap();
        let deadline = Instant::now() + Duration::from_secs(2);
        loop {
            let status = client.status(&exiting).unwrap();
            if status == Status::Authorized {
                break;
            }
            assert_eq!(status, Status::Pending);
            assert!(Instant::now() < deadline);
            thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(
            client.complete("🦀ab", ".", &exiting).unwrap().as_deref(),
            Some("XYZ")
        );
        client.stop();
        server.join().unwrap();
    }

    #[test]
    fn resume_preserves_pending_flow_without_new_requests() {
        let (mut client, _tx, rx) = mock();
        client.flow = Some(DeviceFlow {
            code: "TEST-CODE".into(),
            arguments: vec![],
            request: Some(12),
            expires: Instant::now() + DEVICE_TIMEOUT,
        });
        let state = CopilotState {
            session: Mutex::new(Some(client)),
            exiting: AtomicBool::new(false),
        };
        let reply = state.connect(false).unwrap();
        assert_eq!(
            serde_json::to_value(reply).unwrap(),
            json!({"state": "pending"})
        );
        let session = state.session.lock().unwrap();
        assert_eq!(
            session.as_ref().unwrap().flow.as_ref().unwrap().request,
            Some(12)
        );
        assert!(matches!(rx.try_recv(), Err(TryRecvError::Empty)));
    }

    #[test]
    fn request_timeout_is_bounded_and_cancels() {
        let (mut client, _tx, rx) = mock();
        assert_eq!(
            client.request(
                "test",
                json!({}),
                Duration::from_millis(10),
                &AtomicBool::new(false)
            ),
            Err(Error::Timeout)
        );
        let request = recv(&rx);
        let cancel = recv(&rx);
        assert_eq!(cancel["method"], "$/cancelRequest");
        assert_eq!(cancel["params"]["id"], request["id"]);
    }

    #[cfg(unix)]
    #[test]
    fn process_drop_kills_child_and_cleans_working_dir() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().to_owned();
        let child = Command::new("/bin/sleep")
            .arg("30")
            .current_dir(&path)
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut process = Process {
            child,
            _working_dir: temp,
        };
        let stdout = process.child.stdout.take().unwrap();
        let (tx, rx) = mpsc::channel();
        let reader = thread::spawn(move || {
            let result = std::io::Read::read_to_end(&mut BufReader::new(stdout), &mut Vec::new());
            tx.send(result).unwrap();
        });
        drop(process);
        assert_eq!(rx.recv_timeout(Duration::from_secs(1)).unwrap().unwrap(), 0);
        assert!(!path.exists());
        reader.join().unwrap();
    }
}
