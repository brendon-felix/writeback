mod attachments;
mod auth;
mod opaque;
mod store;
#[cfg(feature = "test-support")]
pub mod test_support;
mod v2;
mod v2_store;

pub use auth::OidcConfig;
pub use v2::open_v2;

use std::{
    path::Path as FsPath,
    sync::{Arc, Mutex},
};

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{get, post},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use store::{Change, Checkpoint, Mutation, Usage, Version};

const MAX_BYTES: usize = 256 * 1024;
const MAX_JSON: usize = 400 * 1024;
const MAX_PATH_BYTES: usize = 4096;
const DEFAULT_PAGE: u32 = 50;
const MAX_PAGE: u32 = 100;

type Result<T> = std::result::Result<T, ApiError>;

/// Open the dedicated synthetic-vault database and construct the HTTP router.
pub fn open(path: impl AsRef<FsPath>) -> rusqlite::Result<Router> {
    let db = Db(Arc::new(Mutex::new(store::connect(path.as_ref())?)));
    Ok(Router::new()
        .route("/health", get(health))
        .route("/v1/documents/{id}", get(get_head).put(put))
        .route("/v1/documents/{id}/revisions", get(revisions))
        .route("/v1/documents/{id}/revisions/{revision}", get(get_version))
        .route("/v1/documents/{id}/delete", post(delete))
        .route("/v1/documents/{id}/restore", post(restore))
        .route("/v1/changes", get(changes))
        .route("/v1/deleted", get(deleted))
        .route("/v1/usage", get(usage))
        .route("/v1/checkpoints", get(checkpoints).post(create_checkpoint))
        .route("/v1/checkpoints/{name}", get(get_checkpoint))
        .layer(DefaultBodyLimit::max(MAX_JSON))
        .with_state(db))
}

#[derive(Clone)]
struct Db(Arc<Mutex<Connection>>);

impl Db {
    async fn run<T: Send + 'static>(
        self,
        op: impl FnOnce(&mut Connection) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        tokio::task::spawn_blocking(move || {
            let mut conn = self.0.lock().map_err(|_| ApiError::Internal)?;
            op(&mut conn)
        })
        .await
        .map_err(|_| ApiError::Internal)?
    }
}

#[derive(Debug)]
enum ApiError {
    Invalid(&'static str),
    TooLarge,
    AttachmentTooLarge,
    ChunkTooLarge,
    TransferBusy,
    UploadQuota,
    TransferTimeout,
    Unauthorized,
    Forbidden(&'static str),
    AuthUnavailable,
    NotFound(&'static str),
    Stale(Option<i64>),
    PathConflict,
    InvalidState(&'static str),
    Internal,
}

impl From<rusqlite::Error> for ApiError {
    fn from(error: rusqlite::Error) -> Self {
        eprintln!("SQLite error: {error}");
        Self::Internal
    }
}

#[derive(Serialize)]
struct Problem {
    error: &'static str,
    message: &'static str,
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let (status, error, message) = match self {
            Self::Invalid(message) => (StatusCode::BAD_REQUEST, "invalid_request", message),
            Self::Unauthorized => {
                return (
                    StatusCode::UNAUTHORIZED,
                    [(axum::http::header::WWW_AUTHENTICATE, "Bearer")],
                    Json(Problem {
                        error: "unauthorized",
                        message: "valid sync access token required",
                    }),
                )
                    .into_response();
            }
            Self::Forbidden(message) => (StatusCode::FORBIDDEN, "forbidden", message),
            Self::AuthUnavailable => (
                StatusCode::SERVICE_UNAVAILABLE,
                "auth_unavailable",
                "signing keys unavailable",
            ),
            Self::TooLarge => (
                StatusCode::PAYLOAD_TOO_LARGE,
                "content_too_large",
                "decoded content exceeds 256 KiB",
            ),
            Self::AttachmentTooLarge => (
                StatusCode::PAYLOAD_TOO_LARGE,
                "content_too_large",
                "attachment exceeds 8 MiB",
            ),
            Self::ChunkTooLarge => (
                StatusCode::PAYLOAD_TOO_LARGE,
                "content_too_large",
                "chunk exceeds 256 KiB",
            ),
            Self::TransferBusy => (
                StatusCode::TOO_MANY_REQUESTS,
                "transfer_busy",
                "too many active transfer requests; retry with backoff",
            ),
            Self::UploadQuota => (
                StatusCode::TOO_MANY_REQUESTS,
                "upload_quota",
                "too many staged uploads; finish or cancel an upload",
            ),
            Self::TransferTimeout => (
                StatusCode::REQUEST_TIMEOUT,
                "transfer_timeout",
                "upload body timed out",
            ),
            Self::NotFound(message) => (StatusCode::NOT_FOUND, "not_found", message),
            Self::Stale(current_head) => {
                return (
                    StatusCode::CONFLICT,
                    Json(StaleProblem {
                        error: "stale_head",
                        current_head,
                    }),
                )
                    .into_response();
            }
            Self::PathConflict => (
                StatusCode::CONFLICT,
                "path_conflict",
                "path conflicts with another document in this vault",
            ),
            Self::InvalidState(message) => (StatusCode::CONFLICT, "invalid_state", message),
            Self::Internal => (
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal",
                "database operation failed",
            ),
        };
        (status, Json(Problem { error, message })).into_response()
    }
}

#[derive(Serialize)]
struct StaleProblem {
    error: &'static str,
    current_head: Option<i64>,
}

fn validate_token(value: &str) -> Result<()> {
    if !(1..=128).contains(&value.len())
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        return Err(ApiError::Invalid(
            "expected a 1–128 character [A-Za-z0-9_-] token",
        ));
    }
    Ok(())
}

fn validate_revision(revision: i64) -> Result<()> {
    if revision <= 0 {
        return Err(ApiError::Invalid("revision must be positive"));
    }
    Ok(())
}

fn validate_path(path: &str) -> Result<()> {
    if path.len() > MAX_PATH_BYTES
        || path
            .chars()
            .any(|c| c.is_control() || matches!(c, '\\' | ':'))
        || path.split('/').any(|part| matches!(part, "" | "." | ".."))
    {
        return Err(ApiError::Invalid(
            "path must be a vault-relative slash-separated path",
        ));
    }
    Ok(())
}

async fn health() -> Json<Health> {
    Json(Health { status: "ok" })
}

#[derive(Serialize)]
struct Health {
    status: &'static str,
}

#[derive(Serialize)]
struct BytesVersion {
    #[serde(flatten)]
    change: Change,
    content_base64: Option<String>,
}

impl From<Version> for BytesVersion {
    fn from(version: Version) -> Self {
        Self {
            change: version.change,
            content_base64: version.content.map(|bytes| STANDARD.encode(bytes)),
        }
    }
}

async fn get_head(State(db): State<Db>, Path(id): Path<String>) -> Result<Json<BytesVersion>> {
    validate_token(&id)?;
    let version = db.run(move |conn| store::head(conn, &id)).await?;
    Ok(Json(version.into()))
}

async fn get_version(
    State(db): State<Db>,
    Path((id, revision)): Path<(String, i64)>,
) -> Result<Json<BytesVersion>> {
    validate_token(&id)?;
    validate_revision(revision)?;
    let version = db
        .run(move |conn| store::version(conn, &id, revision))
        .await?;
    Ok(Json(version.into()))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PutRequest {
    // Option permits JSON null, but the key itself must be present.
    #[serde(deserialize_with = "Deserialize::deserialize")]
    expected_head: Option<i64>,
    content_base64: String,
    path: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DeleteRequest {
    expected_head: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RestoreRequest {
    expected_head: i64,
    source_revision: i64,
}

fn decode_content(content: &str) -> Result<Vec<u8>> {
    let bytes = STANDARD
        .decode(content)
        .map_err(|_| ApiError::Invalid("content_base64 must be standard padded base64"))?;
    if bytes.len() > MAX_BYTES {
        return Err(ApiError::TooLarge);
    }
    Ok(bytes)
}

async fn put(
    State(db): State<Db>,
    Path(id): Path<String>,
    Json(body): Json<PutRequest>,
) -> Result<(StatusCode, Json<Change>)> {
    validate_token(&id)?;
    if let Some(expected) = body.expected_head {
        validate_revision(expected)?;
    }
    if let Some(path) = &body.path {
        validate_path(path)?;
    }
    let bytes = decode_content(&body.content_base64)?;
    mutate(
        db,
        id,
        body.expected_head,
        Mutation::Put {
            bytes,
            path: body.path,
        },
    )
    .await
}

async fn delete(
    State(db): State<Db>,
    Path(id): Path<String>,
    Json(body): Json<DeleteRequest>,
) -> Result<(StatusCode, Json<Change>)> {
    validate_token(&id)?;
    validate_revision(body.expected_head)?;
    mutate(db, id, Some(body.expected_head), Mutation::Delete).await
}

async fn restore(
    State(db): State<Db>,
    Path(id): Path<String>,
    Json(body): Json<RestoreRequest>,
) -> Result<(StatusCode, Json<Change>)> {
    validate_token(&id)?;
    validate_revision(body.expected_head)?;
    validate_revision(body.source_revision)?;
    mutate(
        db,
        id,
        Some(body.expected_head),
        Mutation::Restore(body.source_revision),
    )
    .await
}

async fn mutate(
    db: Db,
    id: String,
    expected: Option<i64>,
    mutation: Mutation,
) -> Result<(StatusCode, Json<Change>)> {
    let change = db
        .run(move |conn| store::mutate(conn, id, expected, mutation))
        .await?;
    Ok((StatusCode::CREATED, Json(change)))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SequenceQuery {
    #[serde(default)]
    after: i64,
    limit: Option<u32>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TokenQuery {
    after: Option<String>,
    limit: Option<u32>,
}

#[derive(Serialize)]
struct Page<Item, Cursor> {
    items: Vec<Item>,
    next_after: Cursor,
    has_more: bool,
}

fn page_limit(limit: Option<u32>) -> Result<u32> {
    let limit = limit.unwrap_or(DEFAULT_PAGE);
    if !(1..=MAX_PAGE).contains(&limit) {
        return Err(ApiError::Invalid("limit must be between 1 and 100"));
    }
    Ok(limit)
}

fn page<Item, Cursor>(
    mut items: Vec<Item>,
    limit: u32,
    after: Cursor,
    cursor: impl FnOnce(&Item) -> Cursor,
) -> Json<Page<Item, Cursor>> {
    let has_more = items.len() > limit as usize;
    items.truncate(limit as usize);
    let next_after = items.last().map_or(after, cursor);
    Json(Page {
        items,
        next_after,
        has_more,
    })
}

impl SequenceQuery {
    fn validate(&self) -> Result<u32> {
        if self.after < 0 {
            return Err(ApiError::Invalid("after must be nonnegative"));
        }
        page_limit(self.limit)
    }
}

impl TokenQuery {
    fn validate(&self) -> Result<u32> {
        if let Some(after) = &self.after {
            validate_token(after)?;
        }
        page_limit(self.limit)
    }
}

async fn changes(
    State(db): State<Db>,
    Query(q): Query<SequenceQuery>,
) -> Result<Json<Page<Change, i64>>> {
    let limit = q.validate()?;
    let items = db
        .run(move |conn| store::changes(conn, q.after, limit + 1))
        .await?;
    Ok(page(items, limit, q.after, |item| item.revision))
}

async fn revisions(
    State(db): State<Db>,
    Path(id): Path<String>,
    Query(q): Query<SequenceQuery>,
) -> Result<Json<Page<Change, i64>>> {
    validate_token(&id)?;
    let limit = q.validate()?;
    let items = db
        .run(move |conn| store::revisions(conn, &id, q.after, limit + 1))
        .await?;
    Ok(page(items, limit, q.after, |item| item.revision))
}

async fn deleted(
    State(db): State<Db>,
    Query(q): Query<TokenQuery>,
) -> Result<Json<Page<Change, Option<String>>>> {
    let limit = q.validate()?;
    let after = q.after.clone().unwrap_or_default();
    let items = db
        .run(move |conn| store::deleted(conn, &after, limit + 1))
        .await?;
    Ok(page(items, limit, q.after, |item| {
        Some(item.document_id.clone())
    }))
}

async fn checkpoints(
    State(db): State<Db>,
    Query(q): Query<TokenQuery>,
) -> Result<Json<Page<Checkpoint, Option<String>>>> {
    let limit = q.validate()?;
    let after = q.after.clone().unwrap_or_default();
    let items = db
        .run(move |conn| store::checkpoints(conn, &after, limit + 1))
        .await?;
    Ok(page(items, limit, q.after, |item| Some(item.name.clone())))
}

async fn usage(State(db): State<Db>) -> Result<Json<Usage>> {
    Ok(Json(db.run(|conn| store::usage(conn)).await?))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CheckpointRequest {
    name: String,
}

async fn create_checkpoint(
    State(db): State<Db>,
    Json(body): Json<CheckpointRequest>,
) -> Result<(StatusCode, Json<Checkpoint>)> {
    validate_token(&body.name)?;
    let checkpoint = db
        .run(move |conn| store::checkpoint(conn, body.name))
        .await?;
    Ok((StatusCode::CREATED, Json(checkpoint)))
}

async fn get_checkpoint(
    State(db): State<Db>,
    Path(name): Path<String>,
) -> Result<Json<Checkpoint>> {
    validate_token(&name)?;
    let checkpoint = db
        .run(move |conn| store::read_checkpoint(conn, name))
        .await?;
    Ok(Json(checkpoint))
}
