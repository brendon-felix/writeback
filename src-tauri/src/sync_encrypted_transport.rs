//! Native transport for the explicitly encrypted vault mode only.
//!
//! The caller must verify the account and origin against enrollment using the
//! same authenticated run, pin the vault check, and authenticate all received
//! revisions against trusted local predecessors before applying anything.
//! Server positions and receipts are transport metadata, not proof of freshness.

use std::collections::HashSet;

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use reqwest::{header, Method, RequestBuilder, Response, StatusCode};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use writeback_sync_crypto::{
    ChunkId, CommitId, ObjectId, ReceivedRevision, SealedRevision, VaultCheck, VaultId,
    MAX_ENVELOPE_BYTES,
};

use crate::sync_account::AuthenticatedRun;

const MAX_PAGE: u32 = 100;
const MAX_ENCODED: usize = (MAX_ENVELOPE_BYTES * 4).div_ceil(3);
const MAX_PACKET_JSON: usize = MAX_ENCODED + 1024;
const MAX_PAGE_JSON: usize = 16 * 1024;
const MAX_SMALL_JSON: usize = 1024;
const MAX_LIST_JSON: usize = 1024 * 1024;

type Result<T> = std::result::Result<T, TransportError>;

/// Redacted: no response body, URL, auth credential, or envelope in errors.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum TransportError {
    RunUnavailable,
    RequestFailed,
    UnexpectedStatus(StatusCode),
    StaleHead,
    StaleCursor,
    CursorAhead,
    CommitReused,
    MissingChunks,
    TooLarge,
    InvalidResponse,
    InvalidRequest,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum VaultPut {
    Created,
    Replayed,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct RevisionEntry {
    pub(crate) revision: i64,
    pub(crate) object_id: ObjectId,
    pub(crate) commit_id: CommitId,
}

#[derive(Debug)]
pub(crate) struct ChangesPage {
    pub(crate) changes: Vec<RevisionEntry>,
    pub(crate) next_after: i64,
    pub(crate) through: i64,
    pub(crate) has_more: bool,
}

enum Requests<'a> {
    Run(&'a AuthenticatedRun),
    #[cfg(test)]
    Loopback(&'a (dyn Fn(Method, &str) -> RequestBuilder + Sync)),
}

pub(crate) struct EncryptedTransport<'a> {
    requests: Requests<'a>,
    vault: VaultId,
}

impl<'a> EncryptedTransport<'a> {
    pub(crate) fn new(run: &'a AuthenticatedRun, vault: VaultId) -> Self {
        Self {
            requests: Requests::Run(run),
            vault,
        }
    }

    #[cfg(test)]
    pub(crate) fn loopback(
        request: &'a (dyn Fn(Method, &str) -> RequestBuilder + Sync),
        vault: VaultId,
    ) -> Self {
        Self {
            requests: Requests::Loopback(request),
            vault,
        }
    }

    fn request(&self, method: Method, suffix: &str) -> Result<RequestBuilder> {
        let path = format!("/v2/encrypted-vaults/{}{suffix}", self.vault);
        let builder = match self.requests {
            Requests::Run(run) => run
                .request(method, &path)
                .map_err(|_| TransportError::RunUnavailable)?,
            #[cfg(test)]
            Requests::Loopback(request) => request(method, &path),
        };
        Ok(builder.header(header::ACCEPT, "application/json"))
    }

    /// Publish only the exact check staged by encryption enrollment; a retry
    /// must keep the original check. Validate the server's receipt in both cases.
    pub(crate) async fn put_vault(&self, check: &VaultCheck) -> Result<VaultPut> {
        let response = send(self.request(Method::PUT, "")?.json(&PutVault {
            check: URL_SAFE_NO_PAD.encode(check.as_wire()),
        }))
        .await?;
        let result = match response.status() {
            StatusCode::CREATED => VaultPut::Created,
            StatusCode::OK => VaultPut::Replayed,
            other => return Err(TransportError::UnexpectedStatus(other)),
        };
        let echoed = self.read_check(response).await?;
        if echoed.as_wire() != check.as_wire() {
            return Err(TransportError::InvalidResponse);
        }
        Ok(result)
    }

    /// Set the label the account sees in its vault list. The service can read it.
    pub(crate) async fn put_name(&self, name: &str) -> Result<()> {
        let request = self.request(Method::PUT, "/name")?;
        let response = send(request.json(&PutName { name })).await?;
        require_status(&response, StatusCode::NO_CONTENT)
    }

    /// The caller must compare against its pinned check or authenticate the
    /// returned check during explicit recovery. Framing alone is not trust.
    pub(crate) async fn get_vault(&self) -> Result<VaultCheck> {
        let response = send(self.request(Method::GET, "")?).await?;
        require_status(&response, StatusCode::OK)?;
        self.read_check(response).await
    }

    async fn read_check(&self, response: Response) -> Result<VaultCheck> {
        let wire: CheckWire = read_json(response, MAX_PACKET_JSON).await?;
        if wire.vault_id.parse::<VaultId>().ok() != Some(self.vault) {
            return Err(TransportError::InvalidResponse);
        }
        VaultCheck::from_wire(decode_packet(&wire.check)?)
            .map_err(|_| TransportError::InvalidResponse)
    }

    /// `expected_parent` must be the same parent used to seal/resume this
    /// revision. `expected_cursor` comes from the authenticated local journal
    /// history used to check the destination path, not an unchecked high-water
    /// response. Persist both with the original sealed bytes for exact retries.
    /// A definitive `StaleCursor` does not authorize replacing an attempt until
    /// missing history has been verified and the mutation reconciled.
    /// `chunks` are the already uploaded pieces the sealed manifest names.
    pub(crate) async fn append(
        &self,
        sealed: &SealedRevision,
        expected_parent: Option<CommitId>,
        expected_cursor: i64,
        chunks: &[ChunkId],
    ) -> Result<RevisionEntry> {
        let revision = expected_cursor
            .checked_add(1)
            .filter(|rev| *rev > 0)
            .ok_or(TransportError::InvalidRequest)?;
        if sealed.vault() != self.vault || expected_parent == Some(sealed.commit()) {
            return Err(TransportError::InvalidRequest);
        }
        let response = send(self.request(Method::POST, "/revisions")?.json(&Append {
            object_id: sealed.object().to_string(),
            commit_id: sealed.commit().to_string(),
            expected_parent: expected_parent.map(|id| id.to_string()),
            expected_cursor,
            envelope: URL_SAFE_NO_PAD.encode(sealed.as_wire()),
            chunks: chunks.iter().map(ChunkId::to_string).collect(),
        }))
        .await?;
        if response.status() == StatusCode::CONFLICT {
            let conflict: Problem = read_json(response, MAX_SMALL_JSON).await?;
            return Err(match conflict.error.as_str() {
                "stale_head" => TransportError::StaleHead,
                "stale_cursor" => TransportError::StaleCursor,
                "cursor_ahead" => TransportError::CursorAhead,
                "commit_reused" => TransportError::CommitReused,
                "missing_chunks" => TransportError::MissingChunks,
                _ => TransportError::UnexpectedStatus(StatusCode::CONFLICT),
            });
        }
        require_status(&response, StatusCode::OK)?;
        let entry = read_json::<EntryWire>(response, MAX_SMALL_JSON)
            .await?
            .try_into_typed()?;
        if entry.revision != revision
            || entry.object_id != sealed.object()
            || entry.commit_id != sealed.commit()
        {
            return Err(TransportError::InvalidResponse);
        }
        Ok(entry)
    }

    /// Store one sealed chunk. Retrying the same bytes is a no-op.
    pub(crate) async fn put_chunk(&self, id: ChunkId, wire: Vec<u8>) -> Result<()> {
        let response = send(
            self.request(Method::PUT, &format!("/chunks/{id}"))?
                .header(header::CONTENT_TYPE, "application/octet-stream")
                .body(wire),
        )
        .await?;
        require_status(&response, StatusCode::NO_CONTENT)
    }

    /// The returned envelope is untrusted until opened under its chunk ID.
    pub(crate) async fn get_chunk(&self, id: ChunkId) -> Result<Vec<u8>> {
        let mut response = send(self.request(Method::GET, &format!("/chunks/{id}"))?).await?;
        require_status(&response, StatusCode::OK)?;
        read_body(&mut response, MAX_ENVELOPE_BYTES).await
    }

    /// Use `through: None` to capture a snapshot bound; pin the returned bound
    /// on later pages of that snapshot. Do not advance durable state here.
    pub(crate) async fn changes(
        &self,
        after: i64,
        through: Option<i64>,
        limit: u32,
    ) -> Result<ChangesPage> {
        if after < 0 || through.is_some_and(|end| end < after) || !(1..=MAX_PAGE).contains(&limit) {
            return Err(TransportError::InvalidRequest);
        }
        let response = send(self.request(Method::GET, "/changes")?.query(&ChangesQuery {
            after,
            through,
            limit,
        }))
        .await?;
        require_status(&response, StatusCode::OK)?;
        let page: PageWire = read_json(response, MAX_PAGE_JSON).await?;
        page.validate(after, through, limit as usize)
    }

    /// Require the fetched position and routing IDs to match the selected
    /// journal entry. The returned envelope is still untrusted.
    pub(crate) async fn get_revision(&self, expected: RevisionEntry) -> Result<ReceivedRevision> {
        if expected.revision <= 0 {
            return Err(TransportError::InvalidRequest);
        }
        let response =
            send(self.request(Method::GET, &format!("/revisions/{}", expected.revision))?).await?;
        require_status(&response, StatusCode::OK)?;
        let wire: RevisionWire = read_json(response, MAX_PACKET_JSON).await?;
        let entry = EntryWire {
            revision: wire.revision,
            object_id: wire.object_id,
            commit_id: wire.commit_id,
        }
        .try_into_typed()?;
        if entry != expected {
            return Err(TransportError::InvalidResponse);
        }
        ReceivedRevision::from_wire(
            entry.object_id,
            entry.commit_id,
            decode_packet(&wire.envelope)?,
        )
        .map_err(|_| TransportError::InvalidResponse)
    }
}

/// One of the account's vaults. The name is unauthenticated display text:
/// validate it before using it as a folder name.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ListedVault {
    pub(crate) vault_id: String,
    pub(crate) name: Option<String>,
    pub(crate) created: Option<i64>,
    pub(crate) revisions: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct VaultList {
    vaults: Vec<ListedVault>,
}

/// List the vaults owned by the account behind this run.
pub(crate) async fn list_vaults(run: &AuthenticatedRun) -> Result<Vec<ListedVault>> {
    let request = run
        .request(Method::GET, "/v2/encrypted-vaults")
        .map_err(|_| TransportError::RunUnavailable)?;
    read_vault_list(request).await
}

async fn read_vault_list(request: RequestBuilder) -> Result<Vec<ListedVault>> {
    let response = send(request.header(header::ACCEPT, "application/json")).await?;
    require_status(&response, StatusCode::OK)?;
    let list: VaultList = read_json(response, MAX_LIST_JSON).await?;
    let mut seen = HashSet::new();
    if list.vaults.iter().any(|vault| {
        vault.vault_id.parse::<VaultId>().is_err()
            || vault.revisions < 0
            || !seen.insert(vault.vault_id.as_str())
    }) {
        return Err(TransportError::InvalidResponse);
    }
    Ok(list.vaults)
}

#[derive(Serialize)]
struct PutName<'a> {
    name: &'a str,
}

#[derive(Serialize)]
struct PutVault {
    check: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CheckWire {
    vault_id: String,
    check: String,
}

#[derive(Serialize)]
struct Append {
    object_id: String,
    commit_id: String,
    expected_parent: Option<String>, // Serialized as explicit null for genesis.
    expected_cursor: i64,
    envelope: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    chunks: Vec<String>,
}

#[derive(Serialize)]
struct ChangesQuery {
    after: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    through: Option<i64>,
    limit: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EntryWire {
    revision: i64,
    object_id: String,
    commit_id: String,
}

impl EntryWire {
    fn try_into_typed(self) -> Result<RevisionEntry> {
        if self.revision <= 0 {
            return Err(TransportError::InvalidResponse);
        }
        Ok(RevisionEntry {
            revision: self.revision,
            object_id: self
                .object_id
                .parse()
                .map_err(|_| TransportError::InvalidResponse)?,
            commit_id: self
                .commit_id
                .parse()
                .map_err(|_| TransportError::InvalidResponse)?,
        })
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RevisionWire {
    revision: i64,
    object_id: String,
    commit_id: String,
    envelope: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Problem {
    error: String,
    #[serde(rename = "message")]
    _message: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PageWire {
    changes: Vec<EntryWire>,
    next_after: i64,
    through: i64,
    has_more: bool,
}

impl PageWire {
    fn validate(self, after: i64, through: Option<i64>, limit: usize) -> Result<ChangesPage> {
        if self.through < after
            || through.is_some_and(|end| end != self.through)
            || self.changes.len() > limit
        {
            return Err(TransportError::InvalidResponse);
        }
        let mut position = after;
        let mut seen = HashSet::new();
        let mut changes = Vec::with_capacity(self.changes.len());
        for wire in self.changes {
            let entry = wire.try_into_typed()?;
            if position.checked_add(1) != Some(entry.revision)
                || entry.revision > self.through
                || !seen.insert(entry.commit_id)
            {
                return Err(TransportError::InvalidResponse);
            }
            position = entry.revision;
            changes.push(entry);
        }
        if position != self.next_after
            || self.has_more != (position < self.through)
            || (self.has_more && changes.len() != limit)
        {
            return Err(TransportError::InvalidResponse);
        }
        Ok(ChangesPage {
            changes,
            next_after: self.next_after,
            through: self.through,
            has_more: self.has_more,
        })
    }
}

fn decode_packet(encoded: &str) -> Result<Vec<u8>> {
    if encoded.len() > MAX_ENCODED {
        return Err(TransportError::TooLarge);
    }
    // URL_SAFE_NO_PAD rejects padding, non-alphabet characters and nonzero
    // trailing bits, so distinct spellings cannot decode to the same packet.
    let decoded = URL_SAFE_NO_PAD
        .decode(encoded)
        .map_err(|_| TransportError::InvalidResponse)?;
    if decoded.is_empty() {
        return Err(TransportError::InvalidResponse);
    }
    if decoded.len() > MAX_ENVELOPE_BYTES {
        return Err(TransportError::TooLarge);
    }
    Ok(decoded)
}

async fn send(request: RequestBuilder) -> Result<Response> {
    request
        .send()
        .await
        .map_err(|_| TransportError::RequestFailed)
}

fn require_status(response: &Response, expected: StatusCode) -> Result<()> {
    if response.status() != expected {
        return Err(TransportError::UnexpectedStatus(response.status()));
    }
    Ok(())
}

async fn read_json<T: DeserializeOwned>(mut response: Response, limit: usize) -> Result<T> {
    if !response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .is_some_and(|mime| mime.trim().eq_ignore_ascii_case("application/json"))
    {
        return Err(TransportError::InvalidResponse);
    }
    let body = read_body(&mut response, limit).await?;
    serde_json::from_slice(&body).map_err(|_| TransportError::InvalidResponse)
}

async fn read_body(response: &mut Response, limit: usize) -> Result<Vec<u8>> {
    if response.content_length().is_some_and(|n| n > limit as u64) {
        return Err(TransportError::TooLarge);
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| TransportError::RequestFailed)?
    {
        if chunk.len() > limit - body.len() {
            return Err(TransportError::TooLarge);
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{body::Bytes, extract::Request, response::IntoResponse, Json, Router};
    use serde_json::{json, Value};
    use std::{
        collections::VecDeque,
        sync::{Arc, Mutex},
        time::Duration,
    };
    use writeback_sync_crypto::{Mutation, Vault};

    const VAULT: &str = "88ae64ad-2558-4e06-90d1-b13610c27a34";
    const OTHER_VAULT: &str = "f7029dbb-65ca-4bfc-a0ef-53ff3133334a";
    const ROUTE: &str = "/v2/encrypted-vaults/88ae64ad-2558-4e06-90d1-b13610c27a34";
    const TEST_TOKEN: &str = "synthetic-test-token";

    struct Exchange {
        method: Method,
        uri: String,
        request: Value,
        status: StatusCode,
        response: Value,
    }

    impl Exchange {
        fn new(
            method: Method,
            suffix: &str,
            request: Value,
            status: StatusCode,
            response: Value,
        ) -> Self {
            Self {
                method,
                uri: format!("{ROUTE}{suffix}"),
                request,
                status,
                response,
            }
        }

        fn get(suffix: &str, response: Value) -> Self {
            Self::new(Method::GET, suffix, Value::Null, StatusCode::OK, response)
        }
    }

    struct Fixture {
        origin: String,
        client: reqwest::Client,
        script: Arc<Mutex<VecDeque<Exchange>>>,
        task: tokio::task::JoinHandle<std::io::Result<()>>,
    }

    impl Fixture {
        async fn start(script: impl Into<VecDeque<Exchange>>) -> Self {
            let script = Arc::new(Mutex::new(script.into()));
            let queue = Arc::clone(&script);
            let router = Router::new().fallback(move |request: Request| {
                let expected = queue.lock().unwrap().pop_front();
                async move {
                    let expected = expected.expect("unexpected request");
                    let (parts, body) = request.into_parts();
                    assert_eq!(parts.method, expected.method);
                    // Query ordering is an encoder detail; still require the exact fields.
                    let split = |uri: &str| {
                        let (path, query) = uri.split_once('?').unwrap_or((uri, ""));
                        let mut fields: Vec<_> = query.split('&').map(str::to_owned).collect();
                        fields.sort();
                        (path.to_owned(), fields)
                    };
                    assert_eq!(split(parts.uri.to_string().as_str()), split(&expected.uri));
                    assert_eq!(
                        parts.headers[header::AUTHORIZATION],
                        format!("Bearer {TEST_TOKEN}")
                    );
                    assert_eq!(parts.headers[header::ACCEPT], "application/json");
                    let body: Bytes = axum::body::to_bytes(body, MAX_PACKET_JSON).await.unwrap();
                    if expected.request.is_null() {
                        assert!(body.is_empty());
                    } else {
                        assert_eq!(parts.headers[header::CONTENT_TYPE], "application/json");
                        assert_eq!(
                            serde_json::from_slice::<Value>(&body).unwrap(),
                            expected.request
                        );
                    }
                    (expected.status, Json(expected.response)).into_response()
                }
            });
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let origin = format!("http://{}", listener.local_addr().unwrap());
            let task = tokio::spawn(async move { axum::serve(listener, router).await });
            Self {
                origin,
                client: loopback_client(),
                script,
                task,
            }
        }

        fn request(&self, method: Method, path: &str) -> RequestBuilder {
            self.client
                .request(method, format!("{}{path}", self.origin))
                .bearer_auth(TEST_TOKEN)
        }

        fn done(&self) {
            assert!(self.script.lock().unwrap().is_empty());
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            self.task.abort();
        }
    }

    fn loopback_client() -> reqwest::Client {
        reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap()
    }

    fn transport<'a>(
        request: &'a (dyn Fn(Method, &str) -> RequestBuilder + Sync),
    ) -> EncryptedTransport<'a> {
        EncryptedTransport {
            requests: Requests::Loopback(request),
            vault: VAULT.parse().unwrap(),
        }
    }

    fn entry(revision: i64, sealed: &SealedRevision) -> Value {
        json!({"revision": revision, "object_id": sealed.object().to_string(), "commit_id": sealed.commit().to_string()})
    }

    fn append(sealed: &SealedRevision, parent: Option<CommitId>, cursor: i64) -> Value {
        json!({"object_id": sealed.object().to_string(), "commit_id": sealed.commit().to_string(),
               "expected_parent": parent.map(|id| id.to_string()), "expected_cursor": cursor, "envelope": URL_SAFE_NO_PAD.encode(sealed.as_wire())})
    }

    #[tokio::test]
    async fn encrypted_routes_round_trip_and_exact_replay() {
        let (vault, check) = Vault::create(VAULT.parse().unwrap()).unwrap();
        let object = ObjectId::generate().unwrap();
        let genesis = vault
            .seal(
                object,
                None,
                Mutation::Put {
                    path: "test-note.md",
                    bytes: b"synthetic content",
                },
            )
            .unwrap();
        let parent = Some(genesis.commit());
        let deletion = vault
            .seal(object, parent, Mutation::Delete { path: "renamed.md" })
            .unwrap();
        let encoded_check = URL_SAFE_NO_PAD.encode(check.as_wire());
        let check_wire = json!({"vault_id": VAULT, "check": encoded_check});
        let mut fetched = entry(2, &deletion);
        fetched["envelope"] = json!(URL_SAFE_NO_PAD.encode(deletion.as_wire()));
        let server = Fixture::start([
            Exchange::new(Method::PUT, "", json!({"check": encoded_check}), StatusCode::CREATED, check_wire.clone()),
            Exchange::new(Method::PUT, "", json!({"check": encoded_check}), StatusCode::OK, check_wire.clone()),
            Exchange::get("", check_wire),
            Exchange::new(Method::POST, "/revisions", append(&genesis, None, 0), StatusCode::OK, entry(1, &genesis)),
            Exchange::new(Method::POST, "/revisions", append(&deletion, parent, 1), StatusCode::OK, entry(2, &deletion)),
            Exchange::new(Method::POST, "/revisions", append(&genesis, None, 0), StatusCode::OK, entry(1, &genesis)),
            Exchange::get("/changes?after=0&limit=1", json!({"changes": [entry(1, &genesis)], "next_after": 1, "through": 2, "has_more": true})),
            Exchange::get("/changes?after=1&through=2&limit=1", json!({"changes": [entry(2, &deletion)], "next_after": 2, "through": 2, "has_more": false})),
            Exchange::get("/revisions/2", fetched),
        ]).await;
        let request = |method, path: &str| server.request(method, path);
        let api = transport(&request);

        assert_eq!(api.put_vault(&check).await, Ok(VaultPut::Created));
        assert_eq!(api.put_vault(&check).await, Ok(VaultPut::Replayed));
        assert_eq!(api.get_vault().await.unwrap().as_wire(), check.as_wire());
        let first = api.append(&genesis, None, 0, &[]).await.unwrap();
        let second = api.append(&deletion, parent, 1, &[]).await.unwrap();
        assert_eq!(api.append(&genesis, None, 0, &[]).await.unwrap(), first);
        let page = api.changes(0, None, 1).await.unwrap();
        assert_eq!(page.changes, [first]);
        assert!(page.has_more);
        let page = api
            .changes(page.next_after, Some(page.through), 1)
            .await
            .unwrap();
        assert_eq!(page.changes, [second]);
        assert!(!page.has_more);
        let received = api.get_revision(page.changes[0]).await.unwrap();
        assert_eq!(received.as_wire(), deletion.as_wire());
        assert!(matches!(
            vault.open_next(&received, parent).unwrap().mutation(),
            Mutation::Delete { path: "renamed.md" }
        ));
        server.done();
    }

    #[tokio::test]
    async fn lists_and_names_vaults_and_rejects_malformed_lists() {
        let item = |id: &str, name: Value| json!({"vault_id": id, "name": name, "created": null, "revisions": 4});
        let list = |items: Vec<Value>| Exchange {
            method: Method::GET,
            uri: "/v2/encrypted-vaults".into(),
            request: Value::Null,
            status: StatusCode::OK,
            response: json!({ "vaults": items }),
        };
        let server = Fixture::start([
            Exchange::new(
                Method::PUT,
                "/name",
                json!({"name": "Arrowhead"}),
                StatusCode::NO_CONTENT,
                Value::Null,
            ),
            list(vec![
                item(VAULT, json!("Arrowhead")),
                item(OTHER_VAULT, Value::Null),
            ]),
            list(vec![item(VAULT, Value::Null), item(VAULT, Value::Null)]),
            list(vec![item("../escape", Value::Null)]),
        ])
        .await;
        let request = |method, path: &str| server.request(method, path);
        transport(&request).put_name("Arrowhead").await.unwrap();
        let get = || read_vault_list(server.request(Method::GET, "/v2/encrypted-vaults"));
        let vaults = get().await.unwrap();
        assert_eq!(vaults[0].name.as_deref(), Some("Arrowhead"));
        assert_eq!((&vaults[1].name, vaults[1].revisions), (&None, 4));
        for _ in 0..2 {
            assert_eq!(get().await.err(), Some(TransportError::InvalidResponse));
        }
        server.done();
    }

    #[tokio::test]
    async fn rejects_invalid_scope_receipts_and_unrecognized_status() {
        let (vault, check) = Vault::create(VAULT.parse().unwrap()).unwrap();
        let (other, other_check) = Vault::create(OTHER_VAULT.parse().unwrap()).unwrap();
        let sealed = vault
            .seal(
                ObjectId::generate().unwrap(),
                None,
                Mutation::Delete { path: "one.md" },
            )
            .unwrap();
        let wrong_vault = other
            .seal(sealed.object(), None, Mutation::Delete { path: "one.md" })
            .unwrap();
        let outbox = append(&sealed, None, 0);
        let mut wrong_receipt = entry(1, &sealed);
        wrong_receipt["object_id"] = json!(ObjectId::generate().unwrap().to_string());
        let mut wrong_fetch = wrong_receipt.clone();
        wrong_fetch["envelope"] = json!(URL_SAFE_NO_PAD.encode(sealed.as_wire()));
        let server = Fixture::start([
            Exchange::get(
                "",
                json!({"vault_id": OTHER_VAULT, "check": URL_SAFE_NO_PAD.encode(check.as_wire())}),
            ),
            Exchange::new(
                Method::PUT,
                "",
                json!({"check": URL_SAFE_NO_PAD.encode(check.as_wire())}),
                StatusCode::OK,
                json!({"vault_id": VAULT, "check": URL_SAFE_NO_PAD.encode(other_check.as_wire())}),
            ),
            Exchange::new(
                Method::GET,
                "",
                Value::Null,
                StatusCode::UNAUTHORIZED,
                json!({"ignored": "not returned"}),
            ),
            Exchange::new(
                Method::POST,
                "/revisions",
                outbox.clone(),
                StatusCode::CONFLICT,
                json!({"error": "stale_head", "message": "ignored"}),
            ),
            Exchange::new(
                Method::POST,
                "/revisions",
                outbox.clone(),
                StatusCode::CONFLICT,
                json!({"error": "commit_reused", "message": "ignored"}),
            ),
            Exchange::new(
                Method::POST,
                "/revisions",
                outbox.clone(),
                StatusCode::CONFLICT,
                json!({"error": "stale_cursor", "message": "ignored"}),
            ),
            Exchange::new(
                Method::POST,
                "/revisions",
                outbox.clone(),
                StatusCode::CONFLICT,
                json!({"error": "cursor_ahead", "message": "ignored"}),
            ),
            Exchange::new(
                Method::POST,
                "/revisions",
                outbox.clone(),
                StatusCode::OK,
                entry(2, &sealed),
            ),
            Exchange::new(
                Method::POST,
                "/revisions",
                outbox,
                StatusCode::OK,
                wrong_receipt,
            ),
            Exchange::get("/revisions/1", wrong_fetch),
        ])
        .await;
        let request = |method, path: &str| server.request(method, path);
        let api = transport(&request);
        assert_eq!(
            api.append(&wrong_vault, None, 0, &[]).await,
            Err(TransportError::InvalidRequest)
        );
        assert_eq!(
            api.append(&sealed, Some(sealed.commit()), 0, &[]).await,
            Err(TransportError::InvalidRequest)
        );
        for cursor in [-1, i64::MAX] {
            assert_eq!(
                api.append(&sealed, None, cursor, &[]).await,
                Err(TransportError::InvalidRequest)
            );
        }
        assert!(matches!(
            api.changes(-1, None, 1).await,
            Err(TransportError::InvalidRequest)
        ));
        assert!(matches!(
            api.changes(0, None, 101).await,
            Err(TransportError::InvalidRequest)
        ));
        assert!(matches!(
            api.get_vault().await,
            Err(TransportError::InvalidResponse)
        ));
        assert_eq!(
            api.put_vault(&check).await,
            Err(TransportError::InvalidResponse)
        );
        assert!(matches!(
            api.get_vault().await,
            Err(TransportError::UnexpectedStatus(StatusCode::UNAUTHORIZED))
        ));
        assert_eq!(
            api.append(&sealed, None, 0, &[]).await,
            Err(TransportError::StaleHead)
        );
        assert_eq!(
            api.append(&sealed, None, 0, &[]).await,
            Err(TransportError::CommitReused)
        );
        for error in [
            TransportError::StaleCursor,
            TransportError::CursorAhead,
            TransportError::InvalidResponse,
            TransportError::InvalidResponse,
        ] {
            assert_eq!(api.append(&sealed, None, 0, &[]).await, Err(error));
        }
        let expected = RevisionEntry {
            revision: 1,
            object_id: sealed.object(),
            commit_id: sealed.commit(),
        };
        assert!(matches!(
            api.get_revision(expected).await,
            Err(TransportError::InvalidResponse)
        ));
        server.done();
    }

    #[tokio::test]
    async fn rejects_bad_pages_and_noncanonical_packets() {
        let (vault, _) = Vault::create(VAULT.parse().unwrap()).unwrap();
        let sealed = vault
            .seal(
                ObjectId::generate().unwrap(),
                None,
                Mutation::Delete { path: "one.md" },
            )
            .unwrap();
        let server = Fixture::start([
            Exchange::get("/changes?after=0&limit=2", json!({"changes": [entry(2, &sealed)], "next_after": 2, "through": 2, "has_more": false})),
            Exchange::get("/changes?after=0&limit=2", json!({"changes": [entry(1, &sealed), entry(2, &sealed)], "next_after": 2, "through": 2, "has_more": false})),
            Exchange::get("/changes?after=0&limit=2", json!({"changes": [], "next_after": 0, "through": 1, "has_more": true})),
            Exchange::get("/changes?after=0&through=0&limit=2", json!({"changes": [], "next_after": 0, "through": 1, "has_more": true})),
            Exchange::get("", json!({"vault_id": VAULT, "check": "AB"})), // nonzero unused bits
            Exchange::get("", json!({"vault_id": VAULT, "check": "AA=="})),
            Exchange::get("", json!({"vault_id": VAULT, "check": "A".repeat(MAX_ENCODED + 1)})),
            Exchange::get("", json!({"vault_id": VAULT, "check": "A".repeat(MAX_PACKET_JSON)})),
            Exchange::get("", json!({"vault_id": VAULT, "check": "AA", "name": "legacy/not allowed"})),
        ]).await;
        let request = |method, path: &str| server.request(method, path);
        let api = transport(&request);
        for through in [None, None, None, Some(0)] {
            assert!(matches!(
                api.changes(0, through, 2).await,
                Err(TransportError::InvalidResponse)
            ));
        }
        for error in [
            TransportError::InvalidResponse,
            TransportError::InvalidResponse,
            TransportError::TooLarge,
            TransportError::TooLarge,
            TransportError::InvalidResponse,
        ] {
            assert_eq!(api.get_vault().await.err(), Some(error));
        }
        server.done();
    }

    #[tokio::test]
    async fn response_limit_applies_without_content_length() {
        use tokio::io::AsyncWriteExt as _;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let task = tokio::spawn(async move {
            let (mut client, _) = listener.accept().await.unwrap();
            let mut reader = tokio::io::BufReader::new(&mut client);
            use tokio::io::AsyncBufReadExt as _;
            let mut line = String::new();
            loop {
                line.clear();
                assert_ne!(reader.read_line(&mut line).await.unwrap(), 0);
                if line == "\r\n" {
                    break;
                }
            }
            client.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n").await.unwrap();
            for _ in 0..2 {
                let chunk = format!("{:x}\r\n{}\r\n", MAX_PAGE_JSON, " ".repeat(MAX_PAGE_JSON));
                client.write_all(chunk.as_bytes()).await.unwrap();
            }
            // No final chunk: the reader must reject the bytes above before EOF.
            client.shutdown().await.unwrap();
        });
        let client = loopback_client();
        let request = |method, path: &str| client.request(method, format!("{origin}{path}"));
        assert!(matches!(
            transport(&request).changes(0, None, 1).await,
            Err(TransportError::TooLarge)
        ));
        task.await.unwrap();
    }
}
