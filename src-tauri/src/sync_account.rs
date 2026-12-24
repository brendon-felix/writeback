//! Desktop public-client sign-in with hosted WorkOS AuthKit (not Connect).
//! The sync API validates bearer tokens and decides identity and access. This
//! module never trusts client-side JWT claims or exposes credentials over IPC.
//!
//! Build-time settings: `WRITEBACK_SYNC_OAUTH_CLIENT_ID` (public WorkOS client
//! ID) and `WRITEBACK_SYNC_API_ORIGIN` (HTTPS origin only). The hosted WorkOS
//! endpoints are pinned in source. Register `http://127.0.0.1:0/oauth/callback`
//! for an ephemeral loopback port. Set the API audience in the AuthKit session
//! JWT template and in the sync server, not in this client's requests. No API
//! key, client secret, or Connect application is used.

use std::{
    sync::{Arc, Mutex as StdMutex},
    time::{Duration, Instant},
};

use oauth2::{
    basic::BasicClient, AuthUrl, AuthorizationCode, ClientId, CsrfToken, EndpointSet,
    PkceCodeChallenge, PkceCodeVerifier, RedirectUrl,
};
use reqwest::{Client, Method, RequestBuilder, StatusCode, Url};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::{oneshot, Mutex, OwnedRwLockReadGuard, RwLock},
    time::timeout,
};
use zeroize::{Zeroize, Zeroizing};

const WORKOS_AUTHORIZE: &str = "https://api.workos.com/user_management/authorize";
const WORKOS_AUTHENTICATE: &str = "https://api.workos.com/user_management/authenticate";
const CALLBACK_PATH: &str = "/oauth/callback";
// WorkOS AuthKit staging requires the registered exact loopback URI.
const CALLBACK_PORT: u16 = 53187;
// AuthKit does not document expires_in on its session response. This is a
// conservative local reuse limit, not a claim about the JWT's actual expiry.
const ACCESS_CACHE_LIMIT: Duration = Duration::from_secs(60);
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(180);
const CALLBACK_IO_TIMEOUT: Duration = Duration::from_secs(2);
const MAX_CALLBACK_BYTES: usize = 8192;
const MAX_TOKEN_RESPONSE_BYTES: usize = 64 * 1024;
const CONFIG_REQUIRED: &str = "Writeback Sync sign-in is not configured in this build.";
const SIGN_IN_REQUIRED: &str = "Sign in to Writeback Sync first.";
const SIGN_IN_CANCELLED: &str = "Writeback Sync sign-in was cancelled.";
const SIGN_IN_PENDING: &str = "Writeback Sync sign-in is already in progress.";
const RUN_EXPIRED: &str =
    "The Writeback Sync credential expired during this operation. Start a new operation.";
const TOKEN_UNAVAILABLE: &str =
    "The Writeback Sync sign-in service did not return usable credentials. Try again.";
const STORAGE_UNAVAILABLE: &str = "Secure storage is unavailable. Unlock your system credential store to restore or forget a saved Writeback Sync sign-in.";
const STORAGE_NOT_SAVED: &str = "This Writeback Sync sign-in is available only in the current app session; secure storage could not save it.";
const NO_REFRESH_TOKEN: &str = "The sign-in service did not issue a refresh token. This sign-in is available only in the current app session.";

type Result<T> = std::result::Result<T, &'static str>;
struct Deployment {
    oauth: BasicClient<EndpointSet>,
    client_id: &'static str,
    http: Client,
    api_origin: Url,
    key: String,
}

// AuthKit's public-client JSON contract. Unlike the Connect token endpoint,
// the code exchange does not include redirect_uri, and neither grant sends
// a client secret. The authorization request still uses the exact redirect.
#[derive(Serialize)]
#[serde(tag = "grant_type", rename_all = "snake_case")]
enum AuthKitGrant<'a> {
    AuthorizationCode {
        client_id: &'a str,
        code: &'a str,
        code_verifier: &'a str,
    },
    RefreshToken {
        client_id: &'a str,
        refresh_token: &'a str,
    },
}

#[derive(Deserialize)]
struct AuthKitResponse {
    access_token: String,
    refresh_token: Option<String>,
    token_type: Option<String>,
    expires_in: Option<u64>,
}

impl Drop for AuthKitResponse {
    fn drop(&mut self) {
        self.access_token.zeroize();
        self.refresh_token.zeroize();
    }
}

#[derive(Deserialize)]
struct AuthKitError<'a> {
    error: &'a str,
}

fn https_url(value: &str) -> Option<Url> {
    let url = Url::parse(value).ok()?;
    (value.starts_with("https://")
        && !value
            .bytes()
            .any(|byte| byte.is_ascii_whitespace() || byte.is_ascii_control() || byte == b'\\')
        && url.scheme() == "https"
        && url.has_host()
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none())
    .then_some(url)
}

fn valid_client_id(value: &str) -> bool {
    value.strip_prefix("client_").is_some_and(|id| {
        !id.is_empty() && id.len() <= 128 && id.bytes().all(|byte| byte.is_ascii_alphanumeric())
    })
}

impl Deployment {
    fn from_build() -> Option<Self> {
        if !cfg!(any(
            target_os = "macos",
            target_os = "windows",
            target_os = "linux"
        )) {
            return None;
        }
        Self::new(
            option_env!("WRITEBACK_SYNC_OAUTH_CLIENT_ID")?,
            option_env!("WRITEBACK_SYNC_API_ORIGIN")?,
        )
    }

    fn new(client_id: &'static str, api_origin: &str) -> Option<Self> {
        let api_origin = https_url(api_origin)?;
        if !valid_client_id(client_id) || api_origin.path() != "/" {
            return None;
        }
        let mut hash = Sha256::new();
        hash.update(b"dev.felixb.writeback/sync-account/authkit/v1\0");
        for field in [client_id, WORKOS_AUTHENTICATE, api_origin.as_str()] {
            hash.update((field.len() as u64).to_be_bytes());
            hash.update(field.as_bytes());
        }
        Some(Self {
            oauth: BasicClient::new(ClientId::new(client_id.to_owned()))
                .set_auth_uri(AuthUrl::new(WORKOS_AUTHORIZE.into()).ok()?),
            client_id,
            http: Client::builder()
                .https_only(true)
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .retry(reqwest::retry::never())
                .connect_timeout(Duration::from_secs(5))
                .timeout(Duration::from_secs(15))
                .build()
                .ok()?,
            api_origin,
            key: format!("{:x}", hash.finalize()),
        })
    }

    async fn authenticate(
        &self,
        grant: AuthKitGrant<'_>,
    ) -> std::result::Result<TokenSet, RefreshFailure> {
        let mut response = self
            .http
            .post(WORKOS_AUTHENTICATE)
            .header(reqwest::header::ACCEPT, "application/json")
            .json(&grant)
            .send()
            .await
            .map_err(|_| RefreshFailure::Unavailable)?;
        let status = response.status();
        let mut body = Zeroizing::new(Vec::new());
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| RefreshFailure::Unavailable)?
        {
            if chunk.len() > MAX_TOKEN_RESPONSE_BYTES - body.len() {
                return Err(RefreshFailure::Unavailable);
            }
            body.extend_from_slice(&chunk);
        }
        parse_authkit_response(status, &body)
    }

    // Do not call a token exchange a successful sign-in unless the configured
    // service actually accepts the access token. This probe cannot create a vault.
    async fn confirm_access(&self, access: &Access) -> Result<()> {
        let url = api_url(&self.api_origin, "/v2/vaults")?;
        let response = self
            .http
            .get(url)
            .bearer_auth(access.value.as_str())
            .send()
            .await
            .map_err(|_| "Could not reach the Writeback Sync service to confirm sign-in.")?;
        let json = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .is_some_and(|value| {
                value.split(';').next().is_some_and(|media_type| {
                    media_type.trim().eq_ignore_ascii_case("application/json")
                })
            });
        match response.status() {
            reqwest::StatusCode::OK if json => Ok(()),
            reqwest::StatusCode::UNAUTHORIZED | reqwest::StatusCode::FORBIDDEN => {
                Err("The Writeback Sync service did not accept this sign-in.")
            }
            _ => Err("The Writeback Sync service could not confirm sign-in. Try again."),
        }
    }

    async fn authorize(&self) -> Result<TokenSet> {
        let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, CALLBACK_PORT))
            .await
            .map_err(|_| {
                "Could not start browser sign-in. Close other Writeback windows and try again."
            })?;
        let authority = listener
            .local_addr()
            .map_err(|_| "Could not get the Writeback Sync callback address.")?
            .to_string();
        let (url, state, verifier) = authorization_url(&self.oauth, &authority)?;
        launch_browser(url).await?;
        let code = wait_for_callback(&listener, authority, &state).await?;
        drop(listener);
        let tokens = self
            .authenticate(AuthKitGrant::AuthorizationCode {
                client_id: self.client_id,
                code: code.secret(),
                code_verifier: verifier.secret(),
            })
            .await
            .map_err(|_| TOKEN_UNAVAILABLE)?;
        self.confirm_access(&tokens.access).await?;
        Ok(tokens)
    }
}

fn authorization_url(
    oauth: &BasicClient<EndpointSet>,
    authority: &str,
) -> Result<(Url, CsrfToken, PkceCodeVerifier)> {
    let redirect = RedirectUrl::new(format!("http://{authority}{CALLBACK_PATH}"))
        .map_err(|_| "Could not create the Writeback Sync callback URL.")?;
    let (challenge, verifier) = PkceCodeChallenge::new_random_sha256();
    let (url, state) = oauth
        .authorize_url(CsrfToken::new_random)
        .set_redirect_uri(std::borrow::Cow::Owned(redirect))
        .set_pkce_challenge(challenge)
        .add_extra_param("provider", "authkit")
        .url();
    Ok((url, state, verifier))
}

fn parse_authkit_response(
    status: StatusCode,
    body: &[u8],
) -> std::result::Result<TokenSet, RefreshFailure> {
    if matches!(status, StatusCode::BAD_REQUEST | StatusCode::UNAUTHORIZED)
        && serde_json::from_slice::<AuthKitError<'_>>(body)
            .is_ok_and(|error| error.error == "invalid_grant")
    {
        return Err(RefreshFailure::Expired);
    }
    if status != StatusCode::OK {
        return Err(RefreshFailure::Unavailable);
    }
    let response = serde_json::from_slice(body).map_err(|_| RefreshFailure::Unavailable)?;
    TokenSet::from_response(response).map_err(|_| RefreshFailure::Unavailable)
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
async fn launch_browser(url: Url) -> Result<()> {
    const OPEN_FAILED: &str = "Could not open the default browser for Writeback Sync sign-in.";
    tauri::async_runtime::spawn_blocking(move || open::that_detached(url.as_str()))
        .await
        .map_err(|_| OPEN_FAILED)?
        .map_err(|_| OPEN_FAILED)
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
async fn launch_browser(_: Url) -> Result<()> {
    Err(CONFIG_REQUIRED)
}

fn api_url(origin: &Url, path: &str) -> Result<Url> {
    const INVALID_PATH: &str = "Invalid Writeback Sync API path.";
    if !path.starts_with("/v2/")
        || path
            .bytes()
            .any(|byte| byte.is_ascii_control() || byte == b'\\')
    {
        return Err(INVALID_PATH);
    }
    let url = origin.join(path).map_err(|_| INVALID_PATH)?;
    if url.origin() != origin.origin()
        || !url.path().starts_with("/v2/")
        || url.fragment().is_some()
    {
        return Err(INVALID_PATH);
    }
    Ok(url)
}

enum Callback {
    Code(AuthorizationCode),
    Denied,
}

fn parse_callback(bytes: &[u8], authority: &str, state: &CsrfToken) -> Option<Callback> {
    let mut headers = [httparse::EMPTY_HEADER; 32];
    let mut request = httparse::Request::new(&mut headers);
    let end = match request.parse(bytes).ok()? {
        httparse::Status::Complete(end) => end,
        httparse::Status::Partial => return None,
    };
    if end != bytes.len() || request.method != Some("GET") || request.version != Some(1) {
        return None;
    }
    let mut hosts = request
        .headers
        .iter()
        .filter(|header| header.name.eq_ignore_ascii_case("host"));
    if hosts.next()?.value != authority.as_bytes() || hosts.next().is_some() {
        return None;
    }
    if request.headers.iter().any(|header| {
        ["content-length", "transfer-encoding"]
            .iter()
            .any(|name| header.name.eq_ignore_ascii_case(name))
    }) {
        return None;
    }
    let (path, query) = request.path?.split_once('?')?;
    if path != CALLBACK_PATH || query.contains('#') {
        return None;
    }
    let mut url = Url::parse("http://127.0.0.1/").ok()?;
    url.set_query(Some(query));
    let (mut returned_state, mut code, mut error) = (None, None, None);
    for (name, value) in url.query_pairs() {
        let field = match name.as_ref() {
            "state" => &mut returned_state,
            "code" => &mut code,
            "error" => &mut error,
            _ => continue,
        };
        if !value.bytes().all(|byte| (0x21..=0x7e).contains(&byte))
            || value.is_empty()
            || field.replace(value.into_owned()).is_some()
        {
            return None;
        }
    }
    if CsrfToken::new(returned_state?) != *state {
        return None;
    }
    match (code, error) {
        (Some(code), None) => Some(Callback::Code(AuthorizationCode::new(code))),
        (None, Some(_)) => Some(Callback::Denied),
        _ => None,
    }
}

async fn read_callback(
    stream: &mut TcpStream,
    authority: &str,
    state: &CsrfToken,
) -> Option<Callback> {
    let mut bytes = Zeroizing::new([0_u8; MAX_CALLBACK_BYTES]);
    let mut used = 0;
    while used < bytes.len() {
        let n = stream.read(&mut bytes[used..]).await.ok()?;
        if n == 0 {
            break;
        }
        used += n;
        if bytes[..used].windows(4).any(|window| window == b"\r\n\r\n") {
            return parse_callback(&bytes[..used], authority, state);
        }
    }
    None
}

async fn wait_for_callback(
    listener: &TcpListener,
    authority: String,
    state: &CsrfToken,
) -> Result<AuthorizationCode> {
    loop {
        let (mut stream, peer) = listener
            .accept()
            .await
            .map_err(|_| "The Writeback Sync callback listener stopped.")?;
        if !peer.ip().is_loopback() {
            continue;
        }
        let callback = timeout(
            CALLBACK_IO_TIMEOUT,
            read_callback(&mut stream, &authority, state),
        )
        .await
        .ok()
        .flatten();
        let (status, body) = match &callback {
            Some(Callback::Code(_)) => (
                "200 OK",
                "Authorization response received. Return to Writeback to finish signing in.",
            ),
            Some(Callback::Denied) => (
                "200 OK",
                "Sign-in was declined. You can close this tab and return to Writeback.",
            ),
            None => (
                "400 Bad Request",
                "This is not a valid Writeback sign-in callback.",
            ),
        };
        let reply = format!("HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Security-Policy: default-src 'none'; frame-ancestors 'none'\r\nX-Content-Type-Options: nosniff\r\n\r\n{body}", body.len());
        let _ = timeout(CALLBACK_IO_TIMEOUT, stream.write_all(reply.as_bytes())).await;
        match callback {
            Some(Callback::Code(code)) => return Ok(code),
            Some(Callback::Denied) => {
                return Err("Writeback Sync sign-in was declined in the browser.")
            }
            None => continue,
        }
    }
}

struct Access {
    value: Zeroizing<String>,
    refresh_at: Instant,
    expires: Instant,
}

struct TokenSet {
    access: Access,
    refresh: Option<Zeroizing<String>>,
}

fn valid_refresh(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= MAX_TOKEN_RESPONSE_BYTES
        && value.bytes().all(|byte| (b' '..=b'~').contains(&byte))
}

impl TokenSet {
    fn from_response(mut token: AuthKitResponse) -> Result<Self> {
        let body = token.access_token.trim_end_matches('=');
        if token
            .token_type
            .as_deref()
            .is_some_and(|kind| !kind.eq_ignore_ascii_case("bearer"))
            || body.is_empty()
            || !body.bytes().all(|byte| {
                byte.is_ascii_alphanumeric()
                    || matches!(byte, b'-' | b'.' | b'_' | b'~' | b'+' | b'/')
            })
        {
            return Err(TOKEN_UNAVAILABLE);
        }
        let lifetime = token.expires_in.map_or(ACCESS_CACHE_LIMIT, |seconds| {
            Duration::from_secs(seconds).min(ACCESS_CACHE_LIMIT)
        });
        if lifetime.is_zero() {
            return Err(TOKEN_UNAVAILABLE);
        }
        let now = Instant::now();
        let expires = now.checked_add(lifetime).ok_or(TOKEN_UNAVAILABLE)?;
        let refresh_at = expires - (lifetime / 10).min(Duration::from_secs(30));
        let refresh = token.refresh_token.take().map(Zeroizing::new);
        if refresh
            .as_deref()
            .is_some_and(|value| !valid_refresh(value))
        {
            return Err(TOKEN_UNAVAILABLE);
        }
        Ok(Self {
            access: Access {
                value: Zeroizing::new(std::mem::take(&mut token.access_token)),
                refresh_at,
                expires,
            },
            refresh,
        })
    }
}

enum RefreshFailure {
    Expired,
    Unavailable,
}

#[derive(Default)]
struct Session {
    access: Option<Access>,
    refresh: Option<Zeroizing<String>>,
    storage_checked: bool,
    persistent: bool,
    storage_warning: Option<&'static str>,
}

impl Session {
    fn live_access(&self) -> Option<&Access> {
        self.access
            .as_ref()
            .filter(|access| Instant::now() < access.expires)
    }

    async fn store(&mut self, deployment: &Deployment, tokens: TokenSet, interactive: bool) {
        // An omitted refresh token during renewal means the existing token is retained.
        if let Some(refresh) = tokens.refresh {
            let saved = storage(&deployment.key, StorageOp::Save(refresh.clone()))
                .await
                .is_ok();
            self.persistent = saved;
            self.storage_warning = (!saved).then_some(STORAGE_NOT_SAVED);
            self.refresh = Some(refresh);
            if !saved && storage(&deployment.key, StorageOp::Delete).await.is_err() {
                self.storage_warning = Some("Could not update secure storage for Writeback Sync. A previous sign-in may remain saved; unlock your credential store and sign out to remove it.");
            }
        } else if interactive {
            self.refresh = None;
            self.persistent = false;
            self.storage_warning = match storage(&deployment.key, StorageOp::Delete).await {
                Ok(_) => Some(NO_REFRESH_TOKEN),
                Err(_) => Some(STORAGE_UNAVAILABLE),
            };
        }
        self.storage_checked = true;
        self.access = Some(tokens.access);
    }

    async fn ensure_access(&mut self, deployment: &Deployment) -> Result<()> {
        if self
            .live_access()
            .is_some_and(|access| self.refresh.is_none() || Instant::now() < access.refresh_at)
        {
            return Ok(());
        }
        if !self.storage_checked {
            self.refresh = storage(&deployment.key, StorageOp::Read).await?;
            self.persistent = self.refresh.is_some();
            self.storage_checked = true;
        }
        let Some(refresh) = &self.refresh else {
            return Err(SIGN_IN_REQUIRED);
        };
        match deployment
            .authenticate(AuthKitGrant::RefreshToken {
                client_id: deployment.client_id,
                refresh_token: refresh.as_str(),
            })
            .await
        {
            Ok(tokens) => {
                // Save a rotated refresh token before contacting the API: an API
                // outage must not lose the replacement issued by the provider.
                let had_access = self.live_access().is_some();
                self.store(deployment, tokens, false).await;
                if !had_access {
                    let access = self.live_access().ok_or(TOKEN_UNAVAILABLE)?;
                    if let Err(error) = deployment.confirm_access(access).await {
                        self.access = None;
                        return Err(error);
                    }
                }
                Ok(())
            }
            Err(RefreshFailure::Expired) => {
                self.access = None;
                self.refresh = None;
                self.persistent = false;
                self.storage_warning = storage(&deployment.key, StorageOp::Delete).await.err();
                Err(SIGN_IN_REQUIRED)
            }
            Err(RefreshFailure::Unavailable) if self.live_access().is_some() => Ok(()),
            Err(RefreshFailure::Unavailable) => Err(TOKEN_UNAVAILABLE),
        }
    }
}

struct Pending {
    id: Arc<()>,
    // Dropping the sender also cancels the waiter.
    _cancel: oneshot::Sender<()>,
}

struct Attempt<'a> {
    pending: &'a StdMutex<Option<Pending>>,
    id: Arc<()>,
}

impl Attempt<'_> {
    fn finish(&self) -> bool {
        let mut pending = self
            .pending
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if pending
            .as_ref()
            .is_some_and(|pending| Arc::ptr_eq(&pending.id, &self.id))
        {
            *pending = None;
            true
        } else {
            false
        }
    }
}

impl Drop for Attempt<'_> {
    fn drop(&mut self) {
        self.finish();
    }
}

pub(crate) struct SyncAccount {
    deployment: Option<Deployment>,
    session: Mutex<Session>,
    pending: StdMutex<Option<Pending>>,
    runs: Arc<RwLock<()>>,
}

/// One operation's fixed origin and bearer credential, never serialized or
/// exposed to IPC. Keep this handle alive until all requests and local apply
/// work have completed. After local expiry it fails instead of refreshing into
/// a potentially different account/session. The API independently validates it.
pub(crate) struct AuthenticatedRun {
    http: Client,
    origin: Url,
    access: Zeroizing<String>,
    expires: Instant,
    _run_guard: OwnedRwLockReadGuard<()>,
}

impl AuthenticatedRun {
    pub(crate) fn api_origin(&self) -> &str {
        self.origin.as_str().trim_end_matches('/')
    }

    /// Construct a request for immediate use. Do not retain or send the builder
    /// after dropping this run; sign-out waits on the run, not the builder.
    pub(crate) fn request(&self, method: Method, path: &str) -> Result<RequestBuilder> {
        if Instant::now() >= self.expires {
            return Err(RUN_EXPIRED);
        }
        let url = api_url(&self.origin, path)?;
        Ok(self
            .http
            .request(method, url)
            .bearer_auth(self.access.as_str()))
    }
}

impl Default for SyncAccount {
    fn default() -> Self {
        Self {
            deployment: Deployment::from_build(),
            session: Mutex::default(),
            pending: StdMutex::default(),
            runs: Arc::default(),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SyncAccountStatus {
    configured: bool,
    signed_in: bool,
    sign_in_pending: bool,
    persistent: bool,
    error: Option<&'static str>,
}

impl SyncAccount {
    fn pending(&self) -> std::sync::MutexGuard<'_, Option<Pending>> {
        self.pending
            .lock()
            .unwrap_or_else(|error| error.into_inner())
    }

    fn snapshot(&self, session: &Session, error: Option<&'static str>) -> SyncAccountStatus {
        SyncAccountStatus {
            configured: self.deployment.is_some(),
            signed_in: session.live_access().is_some(),
            sign_in_pending: self.pending().is_some(),
            persistent: session.persistent,
            error: error.or(session.storage_warning),
        }
    }

    async fn status(&self) -> SyncAccountStatus {
        let mut session = self.session.lock().await;
        let error = match &self.deployment {
            Some(deployment) if self.pending().is_none() => session
                .ensure_access(deployment)
                .await
                .err()
                .filter(|error| *error != SIGN_IN_REQUIRED),
            Some(_) => None,
            None => Some(CONFIG_REQUIRED),
        };
        self.snapshot(&session, error)
    }

    async fn sign_in(&self) -> Result<SyncAccountStatus> {
        let deployment = self.deployment.as_ref().ok_or(CONFIG_REQUIRED)?;
        let (attempt, mut cancelled) = {
            let _guard = self.runs.read().await;
            let session = self.session.lock().await;
            let mut pending = self.pending();
            if pending.is_some() {
                return Err(SIGN_IN_PENDING);
            }
            if session.live_access().is_some() {
                drop(pending);
                return Ok(self.snapshot(&session, None));
            }
            let (cancel, cancelled) = oneshot::channel();
            let id = Arc::new(());
            *pending = Some(Pending {
                id: id.clone(),
                _cancel: cancel,
            });
            (
                Attempt {
                    pending: &self.pending,
                    id,
                },
                cancelled,
            )
        };
        let tokens = tokio::select! {
            biased;
            _ = &mut cancelled => return Err(SIGN_IN_CANCELLED),
            result = timeout(SIGN_IN_TIMEOUT, deployment.authorize()) => result
                .map_err(|_| "Writeback Sync sign-in timed out. Start again from Writeback.")??,
        };
        let _guard = self.runs.read().await;
        let mut session = self.session.lock().await;
        if !attempt.finish() {
            return Err(SIGN_IN_CANCELLED);
        }
        session.store(deployment, tokens, true).await;
        if session.live_access().is_none() {
            return Err(TOKEN_UNAVAILABLE);
        }
        Ok(self.snapshot(&session, None))
    }

    fn cancel(&self) {
        self.pending().take();
    }

    async fn sign_out(&self) -> Result<SyncAccountStatus> {
        self.cancel();
        // Take the run gate before the session mutex. Tokio's writer priority
        // stops new runs from entering while sign-out waits for existing ones.
        let _guard = self.runs.write().await;
        let mut session = self.session.lock().await;
        self.cancel();
        // Even if the credential store is locked, do not restore after local
        // sign-out until the app restarts or the user explicitly signs in.
        *session = Session {
            storage_checked: true,
            ..Session::default()
        };
        if let Some(deployment) = &self.deployment {
            if storage(&deployment.key, StorageOp::Delete).await.is_err() {
                const FORGET_FAILED: &str = "Signed out for this session, but the saved sign-in could not be removed. Unlock secure storage and sign out again before restarting Writeback.";
                session.storage_warning = Some(FORGET_FAILED);
                return Err(FORGET_FAILED);
            }
        }
        Ok(self.snapshot(&session, None))
    }

    /// For multi-request operations, verify identity (e.g. `/v2/me`) and perform
    /// the operation using this same run. Do not nest acquisition of run handles
    /// or call sign-out while holding one: a queued sign-out waits for the run.
    pub(crate) async fn authenticated_run(&self) -> Result<AuthenticatedRun> {
        let deployment = self.deployment.as_ref().ok_or(CONFIG_REQUIRED)?;
        let guard = self.runs.clone().read_owned().await;
        let mut session = self.session.lock().await;
        if self.pending().is_some() {
            return Err(SIGN_IN_PENDING);
        }
        session.ensure_access(deployment).await?;
        let access = session.live_access().ok_or(SIGN_IN_REQUIRED)?;
        Ok(AuthenticatedRun {
            http: deployment.http.clone(),
            origin: deployment.api_origin.clone(),
            access: access.value.clone(),
            expires: access.expires,
            _run_guard: guard,
        })
    }

    /// Single-request convenience only. The returned builder does not hold the
    /// sign-out gate. Use `authenticated_run` when the request must be included
    /// in a run that signs out only after completion.
    pub(crate) fn authenticated_request(
        &self,
        method: Method,
        path: &str,
    ) -> impl std::future::Future<Output = Result<RequestBuilder>> + Send + '_ {
        let path = path.to_owned();
        async move { self.authenticated_run().await?.request(method, &path) }
    }
}

enum StorageOp {
    Read,
    Save(Zeroizing<String>),
    Delete,
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
async fn storage(key: &str, operation: StorageOp) -> Result<Option<Zeroizing<String>>> {
    let key = key.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        const SERVICE: &str = "dev.felixb.writeback.sync-account";
        #[cfg(target_os = "macos")]
        let credential = keyring::macos::MacCredential::new_with_target(None, SERVICE, &key);
        #[cfg(target_os = "windows")]
        let credential = keyring::windows::WinCredential::new_with_target(None, SERVICE, &key);
        #[cfg(target_os = "linux")]
        let credential = keyring::secret_service::SsCredential::new_with_target(
            None, SERVICE, &key,
        )
        .map(|mut credential| {
            credential.label = "Writeback Sync sign-in".into();
            credential
        });
        let entry = keyring::Entry::new_with_credential(Box::new(
            credential.map_err(|_| STORAGE_UNAVAILABLE)?,
        ));
        match operation {
            StorageOp::Read => match entry.get_secret() {
                Ok(bytes) => match String::from_utf8(bytes) {
                    Ok(value) => {
                        let value = Zeroizing::new(value);
                        if valid_refresh(&value) {
                            Ok(Some(value))
                        } else {
                            Err(STORAGE_UNAVAILABLE)
                        }
                    }
                    Err(error) => {
                        error.into_bytes().zeroize();
                        Err(STORAGE_UNAVAILABLE)
                    }
                },
                Err(keyring::Error::NoEntry) => Ok(None),
                Err(_) => Err(STORAGE_UNAVAILABLE),
            },
            StorageOp::Save(value) => entry
                .set_secret(value.as_bytes())
                .map(|()| None)
                .map_err(|_| STORAGE_UNAVAILABLE),
            StorageOp::Delete => match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => Ok(None),
                Err(_) => Err(STORAGE_UNAVAILABLE),
            },
        }
    })
    .await
    .map_err(|_| STORAGE_UNAVAILABLE)?
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
async fn storage(_: &str, _: StorageOp) -> Result<Option<Zeroizing<String>>> {
    Err(STORAGE_UNAVAILABLE)
}

fn require_main(window: &tauri::WebviewWindow) -> Result<()> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("Manage Writeback Sync from the workspace window.")
    }
}

#[tauri::command]
pub(crate) async fn sync_account_status(
    window: tauri::WebviewWindow,
    account: tauri::State<'_, SyncAccount>,
) -> Result<SyncAccountStatus> {
    require_main(&window)?;
    Ok(account.status().await)
}

#[tauri::command]
pub(crate) async fn sync_account_sign_in(
    window: tauri::WebviewWindow,
    account: tauri::State<'_, SyncAccount>,
) -> Result<SyncAccountStatus> {
    require_main(&window)?;
    account.sign_in().await
}

#[tauri::command]
pub(crate) fn sync_account_cancel(
    window: tauri::WebviewWindow,
    account: tauri::State<'_, SyncAccount>,
) -> Result<()> {
    require_main(&window)?;
    account.cancel();
    Ok(())
}

#[tauri::command]
pub(crate) async fn sync_account_sign_out(
    window: tauri::WebviewWindow,
    account: tauri::State<'_, SyncAccount>,
) -> Result<SyncAccountStatus> {
    require_main(&window)?;
    account.sign_out().await
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOST: &str = "127.0.0.1:41234";

    fn payload(target: &str, host: &str) -> Vec<u8> {
        format!("GET {target} HTTP/1.1\r\nHost: {host}\r\n\r\n").into_bytes()
    }

    #[test]
    fn accepts_only_exact_loopback_path_host_and_unique_correct_state() {
        let state = CsrfToken::new("correct".into());
        for (target, host) in [
            ("/other?code=secret&state=correct", HOST),
            ("/oauth/%63allback?code=secret&state=correct", HOST),
            ("/oauth/callback?code=secret&state=wrong", HOST),
            (
                "/oauth/callback?code=secret&state=correct&state=correct",
                HOST,
            ),
            (
                "/oauth/callback?code=secret&state=correct&code=duplicate",
                HOST,
            ),
            (
                "/oauth/callback?code=secret&state=correct&error=access_denied",
                HOST,
            ),
            ("/oauth/callback?code=secret", HOST),
            (
                "/oauth/callback?code=secret&state=correct",
                "localhost:41234",
            ),
            (
                "http://127.0.0.1:41234/oauth/callback?code=secret&state=correct",
                HOST,
            ),
        ] {
            assert!(
                parse_callback(&payload(target, host), HOST, &state).is_none(),
                "{target} {host}"
            );
        }
        let good = payload("/oauth/callback?code=secret&state=correct", HOST);
        assert!(
            matches!(parse_callback(&good, HOST, &state), Some(Callback::Code(code)) if code.secret() == "secret")
        );
    }

    #[test]
    fn callback_requires_state_for_provider_denial() {
        let state = CsrfToken::new("correct".into());
        let denial = payload("/oauth/callback?error=access_denied&state=correct", HOST);
        let invalid = payload("/oauth/callback?error=access_denied&state=other", HOST);
        assert!(parse_callback(&invalid, HOST, &state).is_none());
        assert!(matches!(
            parse_callback(&denial, HOST, &state),
            Some(Callback::Denied)
        ));
    }

    #[test]
    fn api_url_cannot_switch_origin_or_escape_v2() {
        let origin = https_url("https://sync.example/").unwrap();
        let valid = api_url(&origin, "/v2/changes?after=13").unwrap();
        assert_eq!(valid.as_str(), "https://sync.example/v2/changes?after=13");
        for path in [
            "https://elsewhere.test/v2/changes",
            "//elsewhere.test/v2/changes",
            "/v2/../v1/x",
            "/v2/%2e%2e/v1/x",
            "/v2/x#fragment",
            "/v2/\\elsewhere.test",
        ] {
            assert!(api_url(&origin, path).is_err(), "{path}");
        }
        for url in [
            "http://sync.example",
            "https://user:pass@sync.example",
            "https://sync.example?x=y",
            "https://sync.example/#fragment",
        ] {
            assert!(https_url(url).is_none(), "{url}");
        }
    }

    #[tokio::test]
    async fn browser_listener_ignores_invalid_callback_then_accepts_valid_callback() {
        let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
            .await
            .unwrap();
        let addr = listener.local_addr().unwrap();
        let authority = addr.to_string();
        let state = CsrfToken::new("correct".into());
        let server = wait_for_callback(&listener, authority.clone(), &state);
        let browser = async {
            for (state, expected_status) in [("wrong", "400"), ("correct", "200")] {
                let mut stream = TcpStream::connect(addr).await.unwrap();
                let target = format!("/oauth/callback?code=example&state={state}");
                stream
                    .write_all(&payload(&target, &authority))
                    .await
                    .unwrap();
                let mut reply = String::new();
                stream.read_to_string(&mut reply).await.unwrap();
                assert!(reply.starts_with(&format!("HTTP/1.1 {expected_status} ")));
                assert!(reply.contains("Cache-Control: no-store"));
                assert!(!reply.contains("code=example"));
            }
        };
        let (code, ()) = timeout(Duration::from_secs(5), async {
            tokio::join!(server, browser)
        })
        .await
        .unwrap();
        assert_eq!(code.unwrap().secret(), "example");
    }

    #[tokio::test]
    async fn disabled_build_cannot_start_sign_in_or_build_an_authenticated_request() {
        let account = SyncAccount {
            deployment: None,
            session: Mutex::default(),
            pending: StdMutex::default(),
            runs: Arc::default(),
        };
        let status = account.status().await;
        assert!(!status.configured && !status.signed_in && !status.sign_in_pending);
        assert_eq!(status.error, Some(CONFIG_REQUIRED));
        assert!(matches!(account.sign_in().await, Err(CONFIG_REQUIRED)));
        assert!(matches!(
            account.authenticated_run().await,
            Err(CONFIG_REQUIRED)
        ));
        assert!(matches!(
            account
                .authenticated_request(Method::GET, "/v2/vaults")
                .await,
            Err(CONFIG_REQUIRED)
        ));
    }

    fn sample_access(token: &str) -> Access {
        let now = Instant::now();
        Access {
            value: Zeroizing::new(token.to_owned()),
            refresh_at: now + Duration::from_secs(30),
            expires: now + Duration::from_secs(60),
        }
    }

    #[tokio::test]
    async fn operation_pins_the_credential_and_origin_across_requests() {
        let account = SyncAccount {
            deployment: Deployment::new("client_example", "https://sync.example/"),
            session: Mutex::new(Session {
                access: Some(sample_access("first.sample.token")),
                ..Session::default()
            }),
            pending: StdMutex::default(),
            runs: Arc::default(),
        };
        let mut run = account.authenticated_run().await.unwrap();
        assert_eq!(run.api_origin(), "https://sync.example");
        let me = run.request(Method::GET, "/v2/me").unwrap().build().unwrap();
        assert_eq!(me.url().as_str(), "https://sync.example/v2/me");
        let auth = &me.headers()[reqwest::header::AUTHORIZATION];
        assert!(auth.is_sensitive());
        assert_eq!(auth, "Bearer first.sample.token");

        account.session.lock().await.access = Some(sample_access("second.sample.token"));
        let download = run
            .request(Method::GET, "/v2/vaults")
            .unwrap()
            .build()
            .unwrap();
        assert_eq!(&download.headers()[reqwest::header::AUTHORIZATION], auth);
        assert!(run
            .request(Method::GET, "https://other.example/v2/me")
            .is_err());
        run.expires = Instant::now();
        assert!(matches!(
            run.request(Method::GET, "/v2/me"),
            Err(RUN_EXPIRED)
        ));
    }

    #[tokio::test]
    async fn sign_out_waits_for_pinned_runs_and_blocks_new_ones() {
        let account = SyncAccount {
            deployment: None,
            session: Mutex::new(Session {
                access: Some(sample_access("first.sample.token")),
                ..Session::default()
            }),
            pending: StdMutex::default(),
            runs: Arc::default(),
        };
        // Acquire the exact guard held by an AuthenticatedRun, without creating
        // a real deployment or causing sign-out to contact the native keyring.
        let run_guard = account.runs.clone().read_owned().await;
        let mut sign_out = std::pin::pin!(account.sign_out());
        tokio::select! {
            biased;
            _ = &mut sign_out => panic!("sign-out finished before the run"),
            _ = std::future::ready(()) => {},
        }
        assert!(account.session.lock().await.live_access().is_some());
        assert!(account.runs.try_read().is_err());
        drop(run_guard);
        let status = timeout(Duration::from_secs(1), sign_out)
            .await
            .unwrap()
            .unwrap();
        assert!(!status.signed_in);
        assert!(account.runs.try_read().is_ok());
    }

    #[test]
    fn workos_authorize_uses_authkit_and_exact_loopback_redirect() {
        let oauth = BasicClient::new(ClientId::new("client_example".into()))
            .set_auth_uri(AuthUrl::new(WORKOS_AUTHORIZE.into()).unwrap());
        let (url, state, _) = authorization_url(&oauth, HOST).unwrap();
        assert_eq!(url.origin().ascii_serialization(), "https://api.workos.com");
        assert_eq!(url.path(), "/user_management/authorize");
        let params: std::collections::BTreeMap<_, _> = url.query_pairs().collect();
        assert_eq!(params.len(), 7);
        assert_eq!(params["provider"], "authkit");
        assert_eq!(params["client_id"], "client_example");
        assert_eq!(
            params["redirect_uri"],
            format!("http://{HOST}{CALLBACK_PATH}")
        );
        assert_eq!(params["response_type"], "code");
        assert_eq!(params["code_challenge_method"], "S256");
        assert_eq!(params["code_challenge"].len(), 43);
        assert_eq!(params["state"], state.secret().as_str());
    }

    #[test]
    fn workos_public_grants_match_the_json_contract() {
        assert_eq!(
            serde_json::to_value(AuthKitGrant::AuthorizationCode {
                client_id: "client_example",
                code: "sample-code",
                code_verifier: "sample-verifier",
            })
            .unwrap(),
            serde_json::json!({
                "grant_type": "authorization_code", "client_id": "client_example",
                "code": "sample-code", "code_verifier": "sample-verifier",
            })
        );
        assert_eq!(
            serde_json::to_value(AuthKitGrant::RefreshToken {
                client_id: "client_example",
                refresh_token: "sample-refresh",
            })
            .unwrap(),
            serde_json::json!({
                "grant_type": "refresh_token", "client_id": "client_example",
                "refresh_token": "sample-refresh",
            })
        );
    }

    #[test]
    fn workos_session_response_without_oauth_metadata_uses_bounded_expiry() {
        let before = Instant::now();
        let tokens = parse_authkit_response(
            StatusCode::OK,
            br#"{"user":{"id":"user_example"},"access_token":"a.b.c","refresh_token":"new-refresh"}"#,
        )
        .ok()
        .unwrap();
        assert_eq!(tokens.access.value.as_str(), "a.b.c");
        assert_eq!(tokens.refresh.unwrap().as_str(), "new-refresh");
        assert!(tokens.access.expires >= before + ACCESS_CACHE_LIMIT);
        assert!(tokens.access.expires <= Instant::now() + ACCESS_CACHE_LIMIT);
        let shorter = parse_authkit_response(
            StatusCode::OK,
            br#"{"access_token":"a.b.c","expires_in":15}"#,
        )
        .ok()
        .unwrap();
        assert!(shorter.access.expires <= Instant::now() + Duration::from_secs(15));
        assert!(matches!(
            parse_authkit_response(StatusCode::BAD_REQUEST, br#"{"error":"invalid_grant"}"#),
            Err(RefreshFailure::Expired)
        ));
        assert!(matches!(
            parse_authkit_response(
                StatusCode::TOO_MANY_REQUESTS,
                br#"{"error":"invalid_grant"}"#
            ),
            Err(RefreshFailure::Unavailable)
        ));
    }

    #[test]
    fn expired_or_non_bearer_token_responses_are_not_accepted() {
        for (token_type, expires_in, valid) in [
            ("bearer", 3600, true),
            ("bearer", 0, false),
            ("dpop", 3600, false),
        ] {
            let response = serde_json::from_value(serde_json::json!({
                "access_token": "a.b.c",
                "token_type": token_type,
                "expires_in": expires_in,
            }))
            .unwrap();
            assert_eq!(TokenSet::from_response(response).is_ok(), valid);
        }
    }

    #[test]
    fn stale_attempt_cannot_clear_a_new_attempt() {
        let account = SyncAccount {
            deployment: None,
            session: Mutex::default(),
            pending: StdMutex::default(),
            runs: Arc::default(),
        };
        let (cancel, mut cancelled) = oneshot::channel();
        let id = Arc::new(());
        *account.pending() = Some(Pending {
            id: id.clone(),
            _cancel: cancel,
        });
        let attempt = Attempt {
            id,
            pending: &account.pending,
        };
        account.cancel();
        assert!(matches!(
            cancelled.try_recv(),
            Err(oneshot::error::TryRecvError::Closed)
        ));
        let (cancel, _cancelled) = oneshot::channel();
        *account.pending() = Some(Pending {
            id: Arc::new(()),
            _cancel: cancel,
        });
        assert!(!attempt.finish());
        drop(attempt);
        assert!(account.pending().is_some());
    }
}
