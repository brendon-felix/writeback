use std::{sync::Arc, time::Duration};

use axum::{
    Extension, Json, Router,
    body::{Bytes, HttpBody, to_bytes},
    extract::{FromRequest, Path, Request, State},
    http::{HeaderValue, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post, put},
};
use rusqlite::{OptionalExtension, blob::ZeroBlob, params};
use serde::{Deserialize, Serialize};
use tokio::sync::Semaphore;

use crate::{
    ApiError, Db, Result,
    auth::Identity,
    store::{self, Change},
    v2::vault,
    v2_store::{CHANGE_COLUMNS, Vault},
    validate_path, validate_revision, validate_token,
};

const CHUNK: usize = 256 * 1024;
const MAX_CONTENT: usize = 8 * 1024 * 1024;
const MAX_IN_FLIGHT: usize = 4;
const PER_VAULT_UPLOADS: i64 = 4;
const GLOBAL_UPLOADS: i64 = 16;
const EXPIRY: i64 = 24 * 60 * 60;
const TOTAL_HEADER: &str = "writeback-content-length";

pub(crate) const SCHEMA: &str = "
    CREATE TABLE v2_uploads (
        vault_id TEXT NOT NULL REFERENCES vaults (id),
        upload_key TEXT NOT NULL,
        document_id TEXT NOT NULL,
        expected_head INTEGER,
        path TEXT,
        next_offset INTEGER NOT NULL DEFAULT 0,
        touched INTEGER NOT NULL,
        content BLOB NOT NULL,
        PRIMARY KEY (vault_id, upload_key),
        CHECK (next_offset BETWEEN 0 AND length(content))
    );
    CREATE TABLE v2_upload_receipts (
        vault_id TEXT NOT NULL,
        upload_key TEXT NOT NULL,
        revision INTEGER NOT NULL,
        PRIMARY KEY (vault_id, upload_key),
        FOREIGN KEY (vault_id, revision) REFERENCES v2_revisions (vault_id, revision)
    );
";

pub(crate) fn routes() -> Router<Db> {
    Router::new()
        .route(
            "/vaults/{vault}/uploads/{key}",
            get(status).put(begin).delete(cancel),
        )
        .route(
            "/vaults/{vault}/uploads/{key}/chunks/{offset}",
            put(write_chunk),
        )
        .route("/vaults/{vault}/uploads/{key}/complete", post(complete))
        .route(
            "/vaults/{vault}/documents/{id}/revisions/{revision}/chunks/{offset}",
            get(read_chunk),
        )
        .route_layer(middleware::from_fn_with_state(
            Arc::new(Semaphore::new(MAX_IN_FLIGHT)),
            admit,
        ))
}

// Keep the slot even when a client disconnects while a blocking DB operation
// still owns its request bytes, or while Hyper still owns a response chunk.
#[derive(Clone)]
struct Slot {
    _permit: Arc<tokio::sync::OwnedSemaphorePermit>,
}

async fn admit(
    State(limits): State<Arc<Semaphore>>,
    mut req: Request,
    next: Next,
) -> Result<Response> {
    let permit = limits
        .try_acquire_owned()
        .map_err(|_| ApiError::TransferBusy)?;
    req.extensions_mut().insert(Slot {
        _permit: Arc::new(permit),
    });
    Ok(next.run(req).await)
}

#[derive(Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Begin {
    document_id: String,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    expected_head: Option<i64>,
    path: Option<String>,
    content_length: usize,
}

#[derive(Serialize)]
struct Progress {
    next_offset: usize,
    content_length: usize,
}

struct Upload {
    rowid: i64,
    begin: Begin,
    next_offset: usize,
}

impl Upload {
    fn progress(&self) -> Progress {
        Progress {
            next_offset: self.next_offset,
            content_length: self.begin.content_length,
        }
    }
}

async fn begin(
    State(db): State<Db>,
    Extension(identity): Extension<Identity>,
    Extension(slot): Extension<Slot>,
    Path((vault_id, key)): Path<(String, String)>,
    req: Request,
) -> std::result::Result<Json<Progress>, Response> {
    validate_token(&key).map_err(IntoResponse::into_response)?;
    validate_token(&vault_id).map_err(IntoResponse::into_response)?;
    let Json(body) = tokio::time::timeout(
        Duration::from_secs(30),
        Json::<Begin>::from_request(req, &db),
    )
    .await
    .map_err(|_| ApiError::TransferTimeout.into_response())?
    .map_err(IntoResponse::into_response)?;
    begin_checked(db, identity, slot, vault_id, key, body)
        .await
        .map_err(IntoResponse::into_response)
}

async fn begin_checked(
    db: Db,
    identity: Identity,
    slot: Slot,
    vault_id: String,
    key: String,
    body: Begin,
) -> Result<Json<Progress>> {
    validate_token(&body.document_id)?;
    if let Some(head) = body.expected_head {
        validate_revision(head)?;
    }
    if let Some(path) = &body.path {
        validate_path(path)?;
    }
    if body.content_length == 0 {
        return Err(ApiError::Invalid("upload cannot be empty; use inline PUT"));
    }
    if body.content_length > MAX_CONTENT {
        return Err(ApiError::AttachmentTooLarge);
    }
    let progress = vault(db, identity, vault_id, true, move |vault| {
        let _slot = slot;
        vault.begin_upload(&key, body)
    })
    .await?;
    Ok(Json(progress))
}

async fn status(
    State(db): State<Db>,
    Extension(identity): Extension<Identity>,
    Extension(slot): Extension<Slot>,
    Path((vault_id, key)): Path<(String, String)>,
) -> Result<Json<Progress>> {
    validate_token(&key)?;
    Ok(Json(
        vault(db, identity, vault_id, false, move |vault| {
            let _slot = slot;
            Ok(vault.upload(&key)?.progress())
        })
        .await?,
    ))
}

async fn cancel(
    State(db): State<Db>,
    Extension(identity): Extension<Identity>,
    Extension(slot): Extension<Slot>,
    Path((vault_id, key)): Path<(String, String)>,
) -> Result<StatusCode> {
    validate_token(&key)?;
    vault(db, identity, vault_id, true, move |vault| {
        let _slot = slot;
        vault.remove_upload(&key)
    })
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn write_chunk(
    State(db): State<Db>,
    Extension(identity): Extension<Identity>,
    Extension(slot): Extension<Slot>,
    Path((vault_id, key, offset)): Path<(String, String, usize)>,
    req: Request,
) -> Result<Json<Progress>> {
    validate_token(&key)?;
    validate_token(&vault_id)?;
    validate_offset(offset)?;
    if req
        .headers()
        .get(header::CONTENT_TYPE)
        .is_none_or(|value| value != "application/octet-stream")
    {
        return Err(ApiError::Invalid(
            "chunk Content-Type must be application/octet-stream",
        ));
    }
    let body = req.into_body();
    if body.size_hint().lower() > CHUNK as u64 {
        return Err(ApiError::ChunkTooLarge);
    }
    let bytes = tokio::time::timeout(Duration::from_secs(30), to_bytes(body, CHUNK))
        .await
        .map_err(|_| ApiError::TransferTimeout)?
        .map_err(|error| {
            if std::error::Error::source(&error)
                .is_some_and(|source| source.is::<http_body_util::LengthLimitError>())
            {
                ApiError::ChunkTooLarge
            } else {
                ApiError::Invalid("could not read chunk body")
            }
        })?;
    Ok(Json(
        vault(db, identity, vault_id, true, move |vault| {
            let _slot = slot;
            vault.write_chunk(&key, offset, &bytes)
        })
        .await?,
    ))
}

async fn complete(
    State(db): State<Db>,
    Extension(identity): Extension<Identity>,
    Extension(slot): Extension<Slot>,
    Path((vault_id, key)): Path<(String, String)>,
) -> Result<(StatusCode, Json<Change>)> {
    validate_token(&key)?;
    let change = vault(db, identity, vault_id, true, move |vault| {
        let _slot = slot;
        vault.complete_upload(&key)
    })
    .await?;
    Ok((StatusCode::CREATED, Json(change)))
}

struct ResponseChunk {
    bytes: Vec<u8>,
    _slot: Slot,
}

impl AsRef<[u8]> for ResponseChunk {
    fn as_ref(&self) -> &[u8] {
        &self.bytes
    }
}

async fn read_chunk(
    State(db): State<Db>,
    Extension(identity): Extension<Identity>,
    Extension(slot): Extension<Slot>,
    Path((vault_id, id, revision, offset)): Path<(String, String, i64, usize)>,
) -> Result<Response> {
    validate_token(&id)?;
    validate_revision(revision)?;
    validate_offset(offset)?;
    let (total, bytes) = vault(db, identity, vault_id, false, move |vault| {
        let (total, bytes) = vault.read_chunk(&id, revision, offset)?;
        Ok((
            total,
            Bytes::from_owner(ResponseChunk { bytes, _slot: slot }),
        ))
    })
    .await?;
    Ok((
        [
            (
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/octet-stream"),
            ),
            (
                header::HeaderName::from_static(TOTAL_HEADER),
                HeaderValue::from(total),
            ),
        ],
        bytes,
    )
        .into_response())
}

fn validate_offset(offset: usize) -> Result<()> {
    if offset >= MAX_CONTENT || !offset.is_multiple_of(CHUNK) {
        return Err(ApiError::Invalid(
            "offset must be aligned to a 256 KiB chunk within 8 MiB",
        ));
    }
    Ok(())
}

impl Vault<'_> {
    fn upload(&self, key: &str) -> Result<Upload> {
        self.conn.query_row(
            "SELECT rowid, document_id, expected_head, path, length(content), next_offset
             FROM v2_uploads WHERE vault_id = ?1 AND upload_key = ?2 AND touched > unixepoch() - ?3",
            params![self.id, key, EXPIRY], |row| Ok(Upload {
                rowid: row.get(0)?,
                begin: Begin { document_id: row.get(1)?, expected_head: row.get(2)?, path: row.get(3)?, content_length: row.get(4)? },
                next_offset: row.get(5)?,
            }),
        ).optional()?.ok_or(ApiError::NotFound("upload not found or expired"))
    }

    fn upload_receipt(&self, key: &str) -> Result<Option<Change>> {
        Ok(self.conn.query_row(&format!(
            "SELECT {CHANGE_COLUMNS} FROM v2_revisions
             WHERE vault_id = ?1 AND revision = (SELECT revision FROM v2_upload_receipts WHERE vault_id = ?1 AND upload_key = ?2)"
        ), params![self.id, key], store::change_row).optional()?)
    }

    pub(crate) fn uses_upload_key(&self, key: &str) -> Result<bool> {
        Ok(self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM v2_upload_receipts WHERE vault_id = ?1 AND upload_key = ?2)
                 OR EXISTS(SELECT 1 FROM v2_uploads WHERE vault_id = ?1 AND upload_key = ?2 AND touched > unixepoch() - ?3)",
            params![self.id, key, EXPIRY], |row| row.get(0),
        )?)
    }

    fn begin_upload(&self, key: &str, body: Begin) -> Result<Progress> {
        let used: bool = self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM v2_upload_receipts WHERE vault_id = ?1 AND upload_key = ?2)
                 OR EXISTS(SELECT 1 FROM v2_mutation_receipts WHERE vault_id = ?1 AND mutation_key = ?2)",
            params![self.id, key], |row| row.get(0),
        )?;
        if used {
            return Err(ApiError::InvalidState(
                "mutation key already completed; retry completion if this was an upload",
            ));
        }
        match self.upload(key) {
            Ok(existing) if existing.begin == body => return Ok(existing.progress()),
            Ok(_) => {
                return Err(ApiError::InvalidState(
                    "upload key already used with different metadata",
                ));
            }
            Err(ApiError::NotFound(_)) => {}
            Err(error) => return Err(error),
        }
        self.conn.execute(
            "DELETE FROM v2_uploads WHERE touched <= unixepoch() - ?1",
            [EXPIRY],
        )?;
        let (global, vault): (i64, i64) = self.conn.query_row(
            "SELECT COUNT(*), COUNT(*) FILTER (WHERE vault_id = ?1) FROM v2_uploads",
            [self.id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        if global >= GLOBAL_UPLOADS || vault >= PER_VAULT_UPLOADS {
            return Err(ApiError::UploadQuota);
        }
        self.conn.execute(
            "INSERT INTO v2_uploads (vault_id, upload_key, document_id, expected_head, path, touched, content)
             VALUES (?1, ?2, ?3, ?4, ?5, unixepoch(), ?6)",
            params![self.id, key, body.document_id, body.expected_head, body.path, ZeroBlob(body.content_length as i32)],
        )?;
        Ok(Progress {
            next_offset: 0,
            content_length: body.content_length,
        })
    }

    fn remove_upload(&self, key: &str) -> Result<()> {
        self.conn.execute(
            "DELETE FROM v2_uploads WHERE vault_id = ?1 AND upload_key = ?2",
            params![self.id, key],
        )?;
        Ok(())
    }

    fn write_chunk(&self, key: &str, offset: usize, bytes: &[u8]) -> Result<Progress> {
        let mut upload = self.upload(key)?;
        let length = upload.begin.content_length;
        if offset >= length || bytes.len() != (length - offset).min(CHUNK) {
            return Err(ApiError::Invalid(
                "chunk body does not match the declared content length",
            ));
        }
        if offset > upload.next_offset {
            return Err(ApiError::InvalidState("chunk is ahead of the next offset"));
        }
        let duplicate = offset < upload.next_offset;
        {
            let mut blob =
                self.conn
                    .blob_open("main", "v2_uploads", "content", upload.rowid, duplicate)?;
            if duplicate {
                let mut existing = vec![0; bytes.len()];
                blob.read_at_exact(&mut existing, offset)?;
                if existing != bytes {
                    return Err(ApiError::InvalidState(
                        "chunk retry does not match stored bytes",
                    ));
                }
            } else {
                blob.write_all_at(bytes, offset)?;
            }
            blob.close()?;
        }
        if !duplicate {
            upload.next_offset += bytes.len();
            self.conn.execute(
                "UPDATE v2_uploads SET next_offset = ?1, touched = unixepoch() WHERE rowid = ?2",
                params![upload.next_offset, upload.rowid],
            )?;
        }
        Ok(upload.progress())
    }

    fn complete_upload(&self, key: &str) -> Result<Change> {
        if let Some(change) = self.upload_receipt(key)? {
            return Ok(change);
        }
        let upload = self.upload(key)?;
        if upload.next_offset != upload.begin.content_length {
            return Err(ApiError::InvalidState("upload is incomplete"));
        }
        let id = upload.begin.document_id;
        let current: Option<(i64, Option<String>)> = self.conn.query_row(
            "SELECT revision, path FROM v2_revisions WHERE vault_id = ?1 AND document_id = ?2 ORDER BY revision DESC LIMIT 1",
            params![self.id, id], |row| Ok((row.get(0)?, row.get(1)?)),
        ).optional()?;
        let head = current.as_ref().map(|(head, _)| *head);
        if head != upload.begin.expected_head {
            return Err(ApiError::Stale(head));
        }
        let path = upload
            .begin
            .path
            .or_else(|| current.and_then(|(_, path)| path));
        let change = self.conn.query_row(&format!(
            "INSERT INTO v2_revisions (vault_id, revision, document_id, kind, content, path, timestamp)
             VALUES (?1, (SELECT COALESCE(MAX(revision), 0) + 1 FROM v2_revisions WHERE vault_id = ?1), ?2, 'put',
                (SELECT content FROM v2_uploads WHERE rowid = ?3), ?4, CAST(ROUND(unixepoch('subsec') * 1000) AS INTEGER))
             RETURNING {CHANGE_COLUMNS}"
        ), params![self.id, id, upload.rowid, path], store::change_row)?;
        self.conn.execute(
            "INSERT INTO v2_upload_receipts (vault_id, upload_key, revision) VALUES (?1, ?2, ?3)",
            params![self.id, key, change.revision],
        )?;
        self.remove_upload(key)?;
        Ok(change)
    }

    fn read_chunk(&self, id: &str, revision: i64, offset: usize) -> Result<(usize, Vec<u8>)> {
        let (rowid, length): (i64, Option<usize>) = self.conn.query_row(
            "SELECT rowid, length(content) FROM v2_revisions WHERE vault_id = ?1 AND document_id = ?2 AND revision = ?3",
            params![self.id, id, revision], |row| Ok((row.get(0)?, row.get(1)?)),
        ).optional()?.ok_or(ApiError::NotFound("revision not found"))?;
        let length = length.ok_or(ApiError::NotFound("tombstone has no chunks"))?;
        if offset == 0 && length == 0 {
            return Ok((0, Vec::new()));
        }
        if offset >= length {
            return Err(ApiError::NotFound("chunk not found"));
        }
        let blob = self
            .conn
            .blob_open("main", "v2_revisions", "content", rowid, true)?;
        let mut bytes = vec![0; (length - offset).min(CHUNK)];
        blob.read_at_exact(&mut bytes, offset)?;
        Ok((length, bytes))
    }
}
