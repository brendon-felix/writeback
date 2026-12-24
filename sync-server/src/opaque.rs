//! Encrypted-only storage. Route handlers run inside the v2 account transaction;
//! the server interprets no part of the vault check or revision envelope.

use axum::{
    Extension, Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Path, Query, State, rejection::JsonRejection},
    http::{StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post, put},
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Deserializer, Serialize};
use uuid::Uuid;

use crate::{ApiError, Db, MAX_BYTES, MAX_JSON, Result, auth::Identity, v2::account};

// Applied in the v2 schema migration transaction, after vaults exists. The
// insert guards prohibit a UUID from naming both a plaintext and opaque vault.
pub(crate) const SCHEMA: &str = "
    CREATE TABLE opaque_vaults (
        id TEXT PRIMARY KEY NOT NULL,
        owner TEXT NOT NULL,
        vault_check BLOB NOT NULL CHECK (length(vault_check) BETWEEN 1 AND 262144)
    );
    CREATE TRIGGER opaque_vault_id_not_plain BEFORE INSERT ON opaque_vaults
    WHEN EXISTS (SELECT 1 FROM vaults WHERE id = NEW.id)
    BEGIN SELECT RAISE(ABORT, 'vault UUID already in use'); END;
    CREATE TRIGGER plain_vault_id_not_opaque BEFORE INSERT ON vaults
    WHEN EXISTS (SELECT 1 FROM opaque_vaults WHERE id = NEW.id)
    BEGIN SELECT RAISE(ABORT, 'vault UUID already in use'); END;
    CREATE TABLE opaque_revisions (
        vault_id TEXT NOT NULL REFERENCES opaque_vaults (id),
        revision INTEGER NOT NULL CHECK (revision > 0),
        object_id TEXT NOT NULL CHECK (length(object_id) = 22),
        commit_id TEXT NOT NULL CHECK (length(commit_id) = 22),
        expected_parent TEXT,
        envelope BLOB NOT NULL CHECK (length(envelope) BETWEEN 1 AND 262144),
        PRIMARY KEY (vault_id, revision),
        UNIQUE (vault_id, commit_id),
        UNIQUE (vault_id, object_id, commit_id),
        FOREIGN KEY (vault_id, object_id, expected_parent)
            REFERENCES opaque_revisions (vault_id, object_id, commit_id)
    );
    CREATE INDEX opaque_object_head ON opaque_revisions (vault_id, object_id, revision DESC);
";

// v6: legacy rows had no cursor in their request, so NULL is deliberately
// never an exact match for a new client's mandatory cursor.
pub(crate) const CURSOR_SCHEMA: &str = "
    ALTER TABLE opaque_revisions ADD COLUMN expected_cursor INTEGER
        CHECK (expected_cursor IS NULL OR (expected_cursor >= 0 AND expected_cursor = revision - 1));
";

// v7: pieces of large files. A chunk belongs to history once a revision claims
// it; unclaimed uploads expire.
pub(crate) const CHUNK_SCHEMA: &str = "
    CREATE TABLE opaque_chunks (
        vault_id TEXT NOT NULL REFERENCES opaque_vaults (id),
        chunk_id TEXT NOT NULL CHECK (length(chunk_id) = 22),
        claimed INTEGER,
        touched INTEGER NOT NULL,
        envelope BLOB NOT NULL CHECK (length(envelope) BETWEEN 1 AND 262144),
        PRIMARY KEY (vault_id, chunk_id),
        FOREIGN KEY (vault_id, claimed) REFERENCES opaque_revisions (vault_id, revision)
    );
    CREATE INDEX opaque_unclaimed_chunks ON opaque_chunks (touched) WHERE claimed IS NULL;
";

// v8: the one readable label, so an account can recognize its vaults on a new
// device. Vaults from before this have neither value.
pub(crate) const NAME_SCHEMA: &str = "
    ALTER TABLE opaque_vaults ADD COLUMN name TEXT;
    ALTER TABLE opaque_vaults ADD COLUMN created INTEGER;
    CREATE INDEX opaque_vault_owner ON opaque_vaults (owner);
";

const MAX_NAME_BYTES: usize = 128;
const CHUNK_EXPIRY: i64 = 24 * 60 * 60;
const MAX_UNCLAIMED: i64 = 1024;
const MAX_REVISION_CHUNKS: usize = 256;
const MAX_PAGE: u32 = 100;
const MAX_ENCODED_BYTES: usize = (MAX_BYTES * 4).div_ceil(3);

pub(crate) fn routes() -> Router<Db> {
    Router::new()
        .route("/encrypted-vaults", get(list_vaults))
        .route("/encrypted-vaults/{vault}", get(get_vault).put(put_vault))
        .route("/encrypted-vaults/{vault}/name", put(put_name))
        .route("/encrypted-vaults/{vault}/revisions", post(append))
        .route(
            "/encrypted-vaults/{vault}/revisions/{revision}",
            get(get_revision),
        )
        .route("/encrypted-vaults/{vault}/changes", get(changes))
        .route(
            "/encrypted-vaults/{vault}/chunks/{chunk}",
            get(get_chunk).put(put_chunk),
        )
        .layer(DefaultBodyLimit::max(MAX_JSON))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PutVault {
    check: String,
}

#[derive(Serialize)]
struct VaultCheck {
    vault_id: String,
    check: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PutName {
    name: String,
}

#[derive(Serialize)]
struct ListedVault {
    vault_id: String,
    name: Option<String>,
    created: Option<i64>,
    revisions: i64,
}

#[derive(Serialize)]
struct VaultList {
    vaults: Vec<ListedVault>,
}

// Option alone would accept a missing field. Require either explicit null or an ID.
fn parent<'de, D: Deserializer<'de>>(de: D) -> std::result::Result<Option<String>, D::Error> {
    Option::deserialize(de)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AppendRequest {
    object_id: String,
    commit_id: String,
    #[serde(deserialize_with = "parent")]
    expected_parent: Option<String>,
    expected_cursor: i64,
    envelope: String,
    #[serde(default)]
    chunks: Vec<String>,
}

struct Write {
    object_id: String,
    commit_id: String,
    expected_parent: Option<String>,
    expected_cursor: i64,
    envelope: Vec<u8>,
    chunks: Vec<String>,
}

impl TryFrom<AppendRequest> for Write {
    type Error = ApiError;

    fn try_from(body: AppendRequest) -> Result<Self> {
        validate_id(&body.object_id)?;
        validate_id(&body.commit_id)?;
        if let Some(parent) = &body.expected_parent {
            validate_id(parent)?;
        }
        if !(0..i64::MAX).contains(&body.expected_cursor) {
            return Err(ApiError::Invalid(
                "expected cursor must allow a positive next revision",
            ));
        }
        if body.chunks.len() > MAX_REVISION_CHUNKS {
            return Err(ApiError::TooLarge);
        }
        for chunk in &body.chunks {
            validate_id(chunk)?;
        }
        Ok(Self {
            object_id: body.object_id,
            commit_id: body.commit_id,
            expected_parent: body.expected_parent,
            expected_cursor: body.expected_cursor,
            envelope: decode_packet(&body.envelope)?,
            chunks: body.chunks,
        })
    }
}

#[derive(Debug, PartialEq, Eq, Serialize)]
struct Entry {
    revision: i64,
    object_id: String,
    commit_id: String,
}

#[derive(Debug, PartialEq, Eq)]
enum Append {
    Accepted(Entry),
    CommitReused,
    StaleCursor,
    CursorAhead,
    StaleHead,
    MissingChunks,
}

#[derive(Serialize)]
struct WireRevision {
    #[serde(flatten)]
    entry: Entry,
    envelope: String,
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct ChangesQuery {
    #[serde(default)]
    after: i64,
    through: Option<i64>,
    limit: Option<u32>,
}

#[derive(Debug, Serialize)]
struct Page {
    changes: Vec<Entry>,
    next_after: i64,
    through: i64,
    has_more: bool,
}

fn validate_id(value: &str) -> Result<()> {
    if value.len() != 22
        || URL_SAFE_NO_PAD
            .decode(value)
            .map_or(true, |v| v.len() != 16)
    {
        return Err(ApiError::Invalid(
            "expected a canonical 16-byte base64url ID",
        ));
    }
    Ok(())
}

fn validate_vault(value: &str) -> Result<()> {
    if value.len() != 36
        || Uuid::parse_str(value).map_or(true, |id| id.is_nil() || id.to_string() != value)
    {
        return Err(ApiError::Invalid("expected a canonical non-nil vault UUID"));
    }
    Ok(())
}

fn decode_packet(value: &str) -> Result<Vec<u8>> {
    if value.len() > MAX_ENCODED_BYTES {
        return Err(ApiError::TooLarge);
    }
    let decoded = URL_SAFE_NO_PAD
        .decode(value)
        .map_err(|_| ApiError::Invalid("expected canonical unpadded base64url bytes"))?;
    if decoded.len() > MAX_BYTES {
        return Err(ApiError::TooLarge);
    }
    if decoded.is_empty() {
        return Err(ApiError::Invalid("opaque packet must not be empty"));
    }
    Ok(decoded)
}

// Do not echo attacker-supplied JSON fields or bodies in rejection responses.
fn json<T>(body: std::result::Result<Json<T>, JsonRejection>) -> Result<T> {
    body.map(|Json(value)| value).map_err(|error| {
        if error.status() == StatusCode::PAYLOAD_TOO_LARGE {
            ApiError::TooLarge
        } else {
            ApiError::Invalid("invalid encrypted request JSON")
        }
    })
}

async fn put_vault(
    State(db): State<Db>,
    Extension(identity): Extension<Identity>,
    Path(vault): Path<String>,
    body: std::result::Result<Json<PutVault>, JsonRejection>,
) -> Result<(StatusCode, Json<VaultCheck>)> {
    validate_vault(&vault)?;
    let bytes = decode_packet(&json(body)?.check)?;
    let (created, vault, bytes) = account(db, identity, true, move |account| {
        let created = account.opaque().put_vault(&vault, &bytes)?;
        Ok((created, vault, bytes))
    })
    .await?;
    Ok((
        if created {
            StatusCode::CREATED
        } else {
            StatusCode::OK
        },
        Json(VaultCheck {
            vault_id: vault,
            check: URL_SAFE_NO_PAD.encode(bytes),
        }),
    ))
}

async fn list_vaults(
    State(db): State<Db>,
    Extension(identity): Extension<Identity>,
) -> Result<Json<VaultList>> {
    account(db, identity, false, |account| {
        let vaults = account.opaque().list()?;
        Ok(Json(VaultList { vaults }))
    })
    .await
}

async fn put_name(
    State(db): State<Db>,
    Extension(identity): Extension<Identity>,
    Path(vault): Path<String>,
    body: std::result::Result<Json<PutName>, JsonRejection>,
) -> Result<StatusCode> {
    validate_vault(&vault)?;
    let name = json(body)?.name.trim().to_owned();
    if !(1..=MAX_NAME_BYTES).contains(&name.len()) || name.chars().any(char::is_control) {
        return Err(ApiError::Invalid(
            "name must contain 1–128 UTF-8 bytes without control characters",
        ));
    }
    account(db, identity, true, move |account| {
        account.opaque().rename(&vault, &name)
    })
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn get_vault(
    State(db): State<Db>,
    Extension(identity): Extension<Identity>,
    Path(vault): Path<String>,
) -> Result<Json<VaultCheck>> {
    validate_vault(&vault)?;
    account(db, identity, false, move |account| {
        let check = account.opaque().check(&vault)?;
        Ok(Json(VaultCheck {
            vault_id: vault,
            check: URL_SAFE_NO_PAD.encode(check),
        }))
    })
    .await
}

async fn append(
    State(db): State<Db>,
    Extension(identity): Extension<Identity>,
    Path(vault): Path<String>,
    body: std::result::Result<Json<AppendRequest>, JsonRejection>,
) -> Result<Response> {
    validate_vault(&vault)?;
    let write = Write::try_from(json(body)?)?;
    let outcome = account(db, identity, true, move |account| {
        account.opaque().append(&vault, write)
    })
    .await?;
    let (error, message) = match outcome {
        Append::Accepted(entry) => return Ok(Json(entry).into_response()),
        Append::CommitReused => (
            "commit_reused",
            "commit ID already used for a different append",
        ),
        Append::StaleCursor => (
            "stale_cursor",
            "expected cursor is behind the vault journal",
        ),
        Append::CursorAhead => (
            "cursor_ahead",
            "expected cursor is ahead of the vault journal",
        ),
        Append::StaleHead => (
            "stale_head",
            "expected parent does not match the object head",
        ),
        Append::MissingChunks => (
            "missing_chunks",
            "revision names chunks that are not stored",
        ),
    };
    Ok((
        StatusCode::CONFLICT,
        Json(crate::Problem { error, message }),
    )
        .into_response())
}

async fn get_revision(
    State(db): State<Db>,
    Extension(identity): Extension<Identity>,
    Path((vault, revision)): Path<(String, i64)>,
) -> Result<Json<WireRevision>> {
    validate_vault(&vault)?;
    crate::validate_revision(revision)?;
    account(db, identity, false, move |account| {
        let (entry, envelope) = account.opaque().revision(&vault, revision)?;
        Ok(Json(WireRevision {
            entry,
            envelope: URL_SAFE_NO_PAD.encode(envelope),
        }))
    })
    .await
}

async fn put_chunk(
    State(db): State<Db>,
    Extension(identity): Extension<Identity>,
    Path((vault, chunk)): Path<(String, String)>,
    body: Bytes,
) -> Result<StatusCode> {
    validate_vault(&vault)?;
    validate_id(&chunk)?;
    if body.len() > MAX_BYTES {
        return Err(ApiError::TooLarge);
    }
    if body.is_empty() {
        return Err(ApiError::Invalid("opaque chunk must not be empty"));
    }
    account(db, identity, true, move |account| {
        account.opaque().put_chunk(&vault, &chunk, &body)
    })
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn get_chunk(
    State(db): State<Db>,
    Extension(identity): Extension<Identity>,
    Path((vault, chunk)): Path<(String, String)>,
) -> Result<Response> {
    validate_vault(&vault)?;
    validate_id(&chunk)?;
    let bytes = account(db, identity, false, move |account| {
        account.opaque().chunk(&vault, &chunk)
    })
    .await?;
    Ok(([(header::CONTENT_TYPE, "application/octet-stream")], bytes).into_response())
}

async fn changes(
    State(db): State<Db>,
    Extension(identity): Extension<Identity>,
    Path(vault): Path<String>,
    Query(query): Query<ChangesQuery>,
) -> Result<Json<Page>> {
    validate_vault(&vault)?;
    account(db, identity, false, move |account| {
        account.opaque().changes(&vault, query).map(Json)
    })
    .await
}

/// Construct only after account authorization, inside the caller's transaction.
/// Writes require an IMMEDIATE transaction, including all replay and CAS reads.
pub(crate) struct Journal<'a> {
    conn: &'a Connection,
    owner: &'a str,
}

impl<'a> Journal<'a> {
    pub(crate) fn new(conn: &'a Connection, owner: &'a str) -> Self {
        Self { conn, owner }
    }

    fn put_vault(&self, vault: &str, check: &[u8]) -> Result<bool> {
        if let Some((owner, original)) = self
            .conn
            .query_row(
                "SELECT owner, vault_check FROM opaque_vaults WHERE id = ?1",
                [vault],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, Vec<u8>>(1)?)),
            )
            .optional()?
        {
            if owner != self.owner {
                return Err(ApiError::NotFound("encrypted vault not found"));
            }
            if original != check {
                return Err(ApiError::InvalidState("vault check is immutable"));
            }
            return Ok(false);
        }
        if self.conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM vaults WHERE id = ?1)",
            [vault],
            |row| row.get::<_, bool>(0),
        )? {
            return Err(ApiError::NotFound("encrypted vault not found"));
        }
        self.conn.execute(
            "INSERT INTO opaque_vaults (id, owner, vault_check, created) VALUES (?1, ?2, ?3, unixepoch())",
            params![vault, self.owner, check],
        )?;
        Ok(true)
    }

    fn list(&self) -> Result<Vec<ListedVault>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, name, created,
                    (SELECT coalesce(max(revision), 0) FROM opaque_revisions WHERE vault_id = id)
             FROM opaque_vaults WHERE owner = ?1 ORDER BY name IS NULL, name, id",
        )?;
        let vaults = stmt
            .query_map([self.owner], |row| {
                Ok(ListedVault {
                    vault_id: row.get(0)?,
                    name: row.get(1)?,
                    created: row.get(2)?,
                    revisions: row.get(3)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(vaults)
    }

    fn rename(&self, vault: &str, name: &str) -> Result<()> {
        self.require_vault(vault)?;
        self.conn.execute(
            "UPDATE opaque_vaults SET name = ?3 WHERE id = ?1 AND owner = ?2",
            params![vault, self.owner, name],
        )?;
        Ok(())
    }

    fn check(&self, vault: &str) -> Result<Vec<u8>> {
        self.conn
            .query_row(
                "SELECT vault_check FROM opaque_vaults WHERE id = ?1 AND owner = ?2",
                params![vault, self.owner],
                |row| row.get(0),
            )
            .optional()?
            .ok_or(ApiError::NotFound("encrypted vault not found"))
    }

    fn require_vault(&self, vault: &str) -> Result<()> {
        if !self.conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM opaque_vaults WHERE id = ?1 AND owner = ?2)",
            params![vault, self.owner],
            |row| row.get::<_, bool>(0),
        )? {
            return Err(ApiError::NotFound("encrypted vault not found"));
        }
        Ok(())
    }

    fn append(&self, vault: &str, write: Write) -> Result<Append> {
        self.require_vault(vault)?;
        // The committed row is the durable receipt. Compare the full request,
        // not a digest, before either CAS; the cursor and head can both advance.
        if let Some((revision, exact)) = self
            .conn
            .query_row(
                "SELECT revision, object_id = ?3 AND expected_parent IS ?4 AND envelope = ?5
                                  AND expected_cursor IS ?6
             FROM opaque_revisions WHERE vault_id = ?1 AND commit_id = ?2",
                params![
                    vault,
                    write.commit_id,
                    write.object_id,
                    write.expected_parent,
                    write.envelope,
                    write.expected_cursor
                ],
                |row| Ok((row.get(0)?, row.get::<_, bool>(1)?)),
            )
            .optional()?
        {
            return Ok(if exact {
                Append::Accepted(Entry {
                    revision,
                    object_id: write.object_id,
                    commit_id: write.commit_id,
                })
            } else {
                Append::CommitReused
            });
        }
        let cursor = self.high_water(vault)?;
        match write.expected_cursor.cmp(&cursor) {
            std::cmp::Ordering::Less => return Ok(Append::StaleCursor),
            std::cmp::Ordering::Greater => return Ok(Append::CursorAhead),
            std::cmp::Ordering::Equal => {}
        }
        let head: Option<String> = self
            .conn
            .query_row(
                "SELECT commit_id FROM opaque_revisions WHERE vault_id = ?1 AND object_id = ?2
             ORDER BY revision DESC LIMIT 1",
                params![vault, write.object_id],
                |row| row.get(0),
            )
            .optional()?;
        if head != write.expected_parent {
            return Ok(Append::StaleHead);
        }
        for chunk in &write.chunks {
            let stored: bool = self.conn.query_row(
                "SELECT EXISTS (SELECT 1 FROM opaque_chunks WHERE vault_id = ?1 AND chunk_id = ?2)",
                params![vault, chunk],
                |row| row.get(0),
            )?;
            if !stored {
                return Ok(Append::MissingChunks);
            }
        }
        let revision = cursor.checked_add(1).ok_or(ApiError::Internal)?;
        self.conn.execute(
            "INSERT INTO opaque_revisions (vault_id, revision, object_id, commit_id, expected_parent, envelope, expected_cursor)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![vault, revision, write.object_id, write.commit_id, write.expected_parent, write.envelope, cursor],
        )?;
        for chunk in &write.chunks {
            // A rename names chunks an earlier revision already claimed.
            self.conn.execute(
                "UPDATE opaque_chunks SET claimed = ?3
                 WHERE vault_id = ?1 AND chunk_id = ?2 AND claimed IS NULL",
                params![vault, chunk, revision],
            )?;
        }
        Ok(Append::Accepted(Entry {
            revision,
            object_id: write.object_id,
            commit_id: write.commit_id,
        }))
    }

    fn put_chunk(&self, vault: &str, chunk: &str, bytes: &[u8]) -> Result<()> {
        self.require_vault(vault)?;
        self.conn.execute(
            "DELETE FROM opaque_chunks WHERE claimed IS NULL AND touched <= unixepoch() - ?1",
            [CHUNK_EXPIRY],
        )?;
        let existing: Option<bool> = self
            .conn
            .query_row(
                "SELECT envelope = ?3 FROM opaque_chunks WHERE vault_id = ?1 AND chunk_id = ?2",
                params![vault, chunk, bytes],
                |row| row.get(0),
            )
            .optional()?;
        match existing {
            Some(true) => {
                self.conn.execute(
                    "UPDATE opaque_chunks SET touched = unixepoch() WHERE vault_id = ?1 AND chunk_id = ?2",
                    params![vault, chunk],
                )?;
                return Ok(());
            }
            Some(false) => return Err(ApiError::InvalidState("chunk is immutable")),
            None => {}
        }
        let unclaimed: i64 = self.conn.query_row(
            "SELECT count(*) FROM opaque_chunks WHERE vault_id = ?1 AND claimed IS NULL",
            [vault],
            |row| row.get(0),
        )?;
        if unclaimed >= MAX_UNCLAIMED {
            return Err(ApiError::UploadQuota);
        }
        self.conn.execute(
            "INSERT INTO opaque_chunks (vault_id, chunk_id, touched, envelope)
             VALUES (?1, ?2, unixepoch(), ?3)",
            params![vault, chunk, bytes],
        )?;
        Ok(())
    }

    fn chunk(&self, vault: &str, chunk: &str) -> Result<Vec<u8>> {
        self.require_vault(vault)?;
        self.conn
            .query_row(
                "SELECT envelope FROM opaque_chunks WHERE vault_id = ?1 AND chunk_id = ?2",
                params![vault, chunk],
                |row| row.get(0),
            )
            .optional()?
            .ok_or(ApiError::NotFound("encrypted chunk not found"))
    }

    fn high_water(&self, vault: &str) -> Result<i64> {
        Ok(self.conn.query_row(
            "SELECT coalesce(max(revision), 0) FROM opaque_revisions WHERE vault_id = ?1",
            [vault],
            |row| row.get(0),
        )?)
    }

    fn revision(&self, vault: &str, revision: i64) -> Result<(Entry, Vec<u8>)> {
        self.require_vault(vault)?;
        self.conn
            .query_row(
                "SELECT revision, object_id, commit_id, envelope FROM opaque_revisions
             WHERE vault_id = ?1 AND revision = ?2",
                params![vault, revision],
                |row| Ok((entry(row)?, row.get(3)?)),
            )
            .optional()?
            .ok_or(ApiError::NotFound("encrypted revision not found"))
    }

    fn changes(&self, vault: &str, query: ChangesQuery) -> Result<Page> {
        self.require_vault(vault)?;
        let high_water = self.high_water(vault)?;
        let through = query.through.unwrap_or(high_water);
        let limit = query.limit.unwrap_or(MAX_PAGE);
        if query.after < 0 || query.after > through || through > high_water {
            return Err(ApiError::Invalid("invalid encrypted journal window"));
        }
        if !(1..=MAX_PAGE).contains(&limit) {
            return Err(ApiError::Invalid("encrypted page limit must be in 1..=100"));
        }
        let mut stmt = self.conn.prepare(
            "SELECT revision, object_id, commit_id FROM opaque_revisions
             WHERE vault_id = ?1 AND revision > ?2 AND revision <= ?3
             ORDER BY revision LIMIT ?4",
        )?;
        let mut changes = stmt
            .query_map(params![vault, query.after, through, limit + 1], entry)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let has_more = changes.len() > limit as usize;
        if has_more {
            changes.pop();
        }
        let next_after = changes.last().map_or(query.after, |entry| entry.revision);
        Ok(Page {
            changes,
            next_after,
            through,
            has_more,
        })
    }
}

fn entry(row: &rusqlite::Row<'_>) -> rusqlite::Result<Entry> {
    Ok(Entry {
        revision: row.get(0)?,
        object_id: row.get(1)?,
        commit_id: row.get(2)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::TransactionBehavior;
    use serde_json::json;

    #[tokio::test]
    async fn encrypted_http_contract_is_authenticated_and_opaque() {
        use axum::{
            body::{Body, to_bytes},
            http::Request,
        };
        use base64::engine::general_purpose::STANDARD;
        use jsonwebtoken::{Algorithm, EncodingKey, Header, encode, get_current_timestamp};
        use serde_json::Value;
        use tower::ServiceExt;

        let cfg = crate::OidcConfig {
            issuer: "https://identity.invalid/user_management/client_example".into(),
            audience: "https://sync.invalid".into(),
            jwks_url: "https://identity.invalid/jwks".into(),
            client_id: "client_desktop".into(),
            required_scope: None,
            allowed_subjects: None,
        };
        let make_token = |sub: &str, sid: &str| {
            let now = get_current_timestamp();
            let claims = json!({"iss":cfg.issuer,"aud":cfg.audience,"exp":now+300,"sub":sub,"sid":sid,"client_id":cfg.client_id,"auth_time":now});
            let mut header = Header::new(Algorithm::RS256);
            header.kid = Some("fixture".into());
            let key = STANDARD
                .decode(include_str!("auth/test_signing_key.b64").trim())
                .unwrap();
            encode(&header, &claims, &EncodingKey::from_rsa_der(&key)).unwrap()
        };
        let owner = make_token("user_alice", "session_a");
        let other = make_token("user_bob", "session_b");
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("v2.db");
        let oidc = crate::auth::Oidc::for_test(&cfg, include_bytes!("auth/test_jwks.json"));
        let router = crate::v2::open_with_oidc(&path, &cfg.issuer, oidc.clone()).unwrap();
        let peer = crate::v2::open_with_oidc(&path, &cfg.issuer, oidc).unwrap();

        async fn call(
            app: &Router,
            method: &str,
            uri: &str,
            token: Option<&str>,
            body: Option<Value>,
        ) -> (StatusCode, Value) {
            let mut request = Request::builder().method(method).uri(uri);
            if let Some(token) = token {
                request = request.header("authorization", format!("Bearer {token}"));
            }
            let body = if let Some(body) = body {
                request = request.header("content-type", "application/json");
                Body::from(body.to_string())
            } else {
                Body::empty()
            };
            let response = app
                .clone()
                .oneshot(request.body(body).unwrap())
                .await
                .unwrap();
            let status = response.status();
            if status != StatusCode::METHOD_NOT_ALLOWED {
                assert_eq!(response.headers()["cache-control"], "no-store");
            }
            let bytes = to_bytes(response.into_body(), MAX_JSON).await.unwrap();
            (
                status,
                serde_json::from_slice(&bytes).unwrap_or(Value::Null),
            )
        }

        let vault = format!("/v2/encrypted-vaults/{A}");
        let revisions = format!("{vault}/revisions");
        let changes = format!("{vault}/changes");
        let enrollment = json!({"check":"-P8"});
        assert_eq!(
            call(&router, "PUT", &vault, None, Some(enrollment.clone()))
                .await
                .0,
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            call(
                &router,
                "PUT",
                &vault,
                Some(&owner),
                Some(json!({"check":"-P8","name":"private"}))
            )
            .await
            .0,
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            call(
                &router,
                "PUT",
                &vault,
                Some(&owner),
                Some(enrollment.clone())
            )
            .await,
            (StatusCode::CREATED, json!({"vault_id":A,"check":"-P8"}))
        );
        assert_eq!(
            call(&peer, "PUT", &vault, Some(&owner), Some(enrollment))
                .await
                .0,
            StatusCode::OK
        );
        assert_eq!(
            call(&router, "GET", "/v2/vaults", Some(&owner), None).await,
            (StatusCode::OK, json!({"items":[]}))
        );
        // Names are listed for their owner only, and only the owner can set one.
        let name = format!("{vault}/name");
        let list = "/v2/encrypted-vaults";
        assert_eq!(
            call(&router, "GET", list, None, None).await.0,
            StatusCode::UNAUTHORIZED
        );
        for (token, value, status) in [
            (&other, "Stolen", StatusCode::NOT_FOUND),
            (&owner, " \n ", StatusCode::BAD_REQUEST),
            (&owner, "a\u{7}b", StatusCode::BAD_REQUEST),
            (&owner, " Arrowhead ", StatusCode::NO_CONTENT),
        ] {
            let body = Some(json!({ "name": value }));
            assert_eq!(
                call(&router, "PUT", &name, Some(token), body).await.0,
                status
            );
        }
        let (status, listed) = call(&router, "GET", list, Some(&owner), None).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(listed["vaults"].as_array().unwrap().len(), 1);
        assert_eq!(listed["vaults"][0]["vault_id"], A);
        assert_eq!(listed["vaults"][0]["name"], "Arrowhead");
        assert_eq!(listed["vaults"][0]["revisions"], 0);
        assert!(listed["vaults"][0]["created"].as_i64().unwrap() > 0);
        assert_eq!(
            call(&router, "GET", list, Some(&other), None).await,
            (StatusCode::OK, json!({"vaults":[]}))
        );
        for uri in [&vault, &changes, &format!("{revisions}/1")] {
            assert_eq!(
                call(&router, "GET", uri, Some(&other), None).await.0,
                StatusCode::NOT_FOUND
            );
        }

        let body = |object, commit, parent: Option<u8>, cursor, packet: &[u8]| json!({"object_id":id(object),"commit_id":id(commit),"expected_parent":parent.map(id),"expected_cursor":cursor,"envelope":URL_SAFE_NO_PAD.encode(packet)});
        let first = body(1, 2, None, 0, &[0xf8, 0xff]);
        let second = body(2, 3, None, 0, &[0xfe, 0xff]);
        assert_eq!(
            call(
                &router,
                "POST",
                &revisions,
                Some(&other),
                Some(first.clone())
            )
            .await
            .0,
            StatusCode::NOT_FOUND
        );
        for field in ["path", "kind", "source_revision", "content_base64"] {
            let mut bad = first.clone();
            bad[field] = json!("private");
            assert_eq!(
                call(&router, "POST", &revisions, Some(&owner), Some(bad))
                    .await
                    .0,
                StatusCode::BAD_REQUEST
            );
        }
        for size in [MAX_BYTES + 1, MAX_JSON] {
            let oversized = body(1, 9, None, 0, &vec![0; size]);
            assert_eq!(
                call(&router, "POST", &revisions, Some(&owner), Some(oversized))
                    .await
                    .0,
                StatusCode::PAYLOAD_TOO_LARGE
            );
        }
        // Independent clients both observed cursor zero and chose distinct
        // object IDs; the server cannot see whether the enclosed paths collide.
        let (one, two) = tokio::join!(
            call(
                &router,
                "POST",
                &revisions,
                Some(&owner),
                Some(first.clone())
            ),
            call(
                &peer,
                "POST",
                &revisions,
                Some(&owner),
                Some(second.clone())
            ),
        );
        let (object, winner, won, lost, exact) = if one.0 == StatusCode::OK {
            (1, 2, one, two, first)
        } else {
            (2, 3, two, one, second)
        };
        assert_eq!(
            won,
            (
                StatusCode::OK,
                json!({"revision":1,"object_id":id(object),"commit_id":id(winner)})
            )
        );
        assert_eq!(lost.0, StatusCode::CONFLICT);
        assert_eq!(lost.1["error"], "stale_cursor");
        // Bytes fixture for an edit, rename, tombstone and restore: the server
        // must never distinguish these forms or require a legacy field.
        let mut parent = winner;
        for (index, packet) in [&[1, 0xff][..], &[2, 0xff], &[3, 0xff], &[4, 0xff]]
            .into_iter()
            .enumerate()
        {
            let commit = 10 + index as u8;
            let revision = 2 + index;
            let sealed = body(object, commit, Some(parent), revision - 1, packet);
            assert_eq!(
                call(
                    &router,
                    "POST",
                    &revisions,
                    Some(&owner),
                    Some(sealed.clone())
                )
                .await,
                (
                    StatusCode::OK,
                    json!({"revision":revision,"object_id":id(object),"commit_id":id(commit)})
                )
            );
            assert_eq!(
                call(
                    &peer,
                    "GET",
                    &format!("{revisions}/{revision}"),
                    Some(&owner),
                    None
                )
                .await,
                (
                    StatusCode::OK,
                    json!({"revision":revision,"object_id":id(object),"commit_id":id(commit),"envelope":sealed["envelope"]})
                )
            );
            parent = commit;
        }
        assert_eq!(
            call(&peer, "POST", &revisions, Some(&owner), Some(exact)).await,
            won
        );
        assert_eq!(
            call(
                &router,
                "GET",
                &format!("{changes}?after=4"),
                Some(&owner),
                None
            )
            .await,
            (
                StatusCode::OK,
                json!({"changes":[{"revision":5,"object_id":id(object),"commit_id":id(parent)}],"next_after":5,"through":5,"has_more":false})
            )
        );
        assert_eq!(
            call(
                &peer,
                "POST",
                "/v2/sessions/session_a/revoke",
                Some(&owner),
                None
            )
            .await
            .0,
            StatusCode::NO_CONTENT
        );
        assert_eq!(
            call(&router, "GET", &vault, Some(&owner), None).await.0,
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            call(
                &router,
                "POST",
                &revisions,
                Some(&owner),
                Some(body(object, 99, Some(parent), 5, &[0xfe]))
            )
            .await
            .0,
            StatusCode::UNAUTHORIZED
        );
    }

    const A: &str = "523eae9c-9f12-4630-a48c-ff311bf6012a";
    const B: &str = "523eae9c-9f12-4630-a48c-ff311bf6012b";

    fn v5_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "PRAGMA foreign_keys=ON; CREATE TABLE vaults (id TEXT PRIMARY KEY NOT NULL);",
        )
        .unwrap();
        conn.execute_batch(SCHEMA).unwrap();
        conn
    }

    fn db() -> Connection {
        let conn = v5_db();
        conn.execute_batch(CURSOR_SCHEMA).unwrap();
        conn.execute_batch(CHUNK_SCHEMA).unwrap();
        conn.execute_batch(NAME_SCHEMA).unwrap();
        conn
    }

    fn id(value: u8) -> String {
        URL_SAFE_NO_PAD.encode([value; 16])
    }

    fn write(object: u8, commit: u8, before: Option<u8>, cursor: i64, packet: u8) -> Write {
        Write {
            object_id: id(object),
            commit_id: id(commit),
            expected_parent: before.map(id),
            expected_cursor: cursor,
            envelope: vec![packet, 0, 0xff],
            chunks: Vec::new(),
        }
    }

    fn accepted(revision: i64, object: u8, commit: u8) -> Append {
        Append::Accepted(Entry {
            revision,
            object_id: id(object),
            commit_id: id(commit),
        })
    }

    #[test]
    fn immutable_enrollment_owner_scope_and_distinct_mode() {
        let mut conn = db();
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .unwrap();
        let alice = Journal::new(&tx, "alice");
        let bob = Journal::new(&tx, "bob");
        assert!(alice.put_vault(A, &[5, 0xff]).unwrap());
        assert!(!alice.put_vault(A, &[5, 0xff]).unwrap());
        assert!(matches!(
            alice.put_vault(A, &[5]),
            Err(ApiError::InvalidState(_))
        ));
        assert_eq!(alice.check(A).unwrap(), [5, 0xff]);
        assert!(matches!(bob.check(A), Err(ApiError::NotFound(_))));
        assert!(matches!(
            bob.put_vault(A, &[5, 0xff]),
            Err(ApiError::NotFound(_))
        ));
        assert!(matches!(
            bob.append(A, write(1, 2, None, 0, 3)),
            Err(ApiError::NotFound(_))
        ));
        assert!(matches!(bob.revision(A, 1), Err(ApiError::NotFound(_))));
        assert!(matches!(
            bob.changes(A, ChangesQuery::default()),
            Err(ApiError::NotFound(_))
        ));
        assert!(
            tx.execute("INSERT INTO vaults (id) VALUES (?1)", [A])
                .is_err()
        );
        tx.execute("INSERT INTO vaults (id) VALUES (?1)", [B])
            .unwrap();
        assert!(matches!(
            alice.put_vault(B, &[5]),
            Err(ApiError::NotFound(_))
        ));
        assert!(matches!(alice.check(B), Err(ApiError::NotFound(_))));
        tx.commit().unwrap();
    }

    #[test]
    fn exact_replay_precedes_cas_and_commits_are_unique_per_vault() {
        let mut conn = db();
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .unwrap();
        let journal = Journal::new(&tx, "alice");
        journal.put_vault(A, &[1]).unwrap();
        journal.put_vault(B, &[1]).unwrap();
        assert_eq!(
            journal.append(A, write(1, 2, None, 0, 3)).unwrap(),
            accepted(1, 1, 2)
        );
        assert_eq!(
            journal.append(A, write(1, 3, Some(2), 1, 4)).unwrap(),
            accepted(2, 1, 3)
        );
        tx.commit().unwrap();

        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .unwrap();
        let journal = Journal::new(&tx, "alice");
        assert_eq!(
            journal.append(A, write(1, 2, None, 0, 3)).unwrap(),
            accepted(1, 1, 2)
        );
        for changed in [
            write(5, 2, None, 0, 3),
            write(1, 2, Some(3), 0, 3),
            write(1, 2, None, 0, 4),
            write(1, 2, None, 1, 3),
        ] {
            assert_eq!(journal.append(A, changed).unwrap(), Append::CommitReused);
        }
        for stale in [
            write(1, 4, Some(2), 2, 4),
            write(1, 4, None, 2, 4),
            write(5, 4, Some(3), 2, 4),
        ] {
            assert_eq!(journal.append(A, stale).unwrap(), Append::StaleHead);
        }
        for (cursor, error) in [(1, Append::StaleCursor), (3, Append::CursorAhead)] {
            assert_eq!(
                journal.append(A, write(5, 4, None, cursor, 4)).unwrap(),
                error
            );
        }
        assert_eq!(
            journal.append(A, write(5, 4, None, 2, 4)).unwrap(),
            accepted(3, 5, 4)
        );
        assert_eq!(
            journal.append(B, write(1, 2, None, 0, 3)).unwrap(),
            accepted(1, 1, 2)
        );
        let (entry, envelope) = journal.revision(A, 1).unwrap();
        assert_eq!(Append::Accepted(entry), accepted(1, 1, 2));
        assert_eq!(envelope, [3, 0, 0xff]);
        assert!(matches!(journal.revision(A, 4), Err(ApiError::NotFound(_))));
        tx.rollback().unwrap();

        let journal = Journal::new(&conn, "alice");
        assert_eq!(journal.high_water(A).unwrap(), 2);
        assert_eq!(journal.high_water(B).unwrap(), 0);
    }

    #[test]
    fn chunks_are_claimed_atomically_reused_and_expire_only_when_unclaimed() {
        let conn = db();
        let alice = Journal::new(&conn, "alice");
        alice.put_vault(A, &[1]).unwrap();
        alice.put_chunk(A, &id(50), &[7, 8]).unwrap();
        alice.put_chunk(A, &id(50), &[7, 8]).unwrap();
        assert!(matches!(
            alice.put_chunk(A, &id(50), &[9]),
            Err(ApiError::InvalidState(_))
        ));
        let bob = Journal::new(&conn, "bob");
        assert!(matches!(bob.chunk(A, &id(50)), Err(ApiError::NotFound(_))));
        assert!(matches!(
            bob.put_chunk(A, &id(51), &[1]),
            Err(ApiError::NotFound(_))
        ));
        let mut first = write(1, 2, None, 0, 3);
        first.chunks = vec![id(50), id(51)];
        assert_eq!(alice.append(A, first).unwrap(), Append::MissingChunks);
        assert_eq!(alice.high_water(A).unwrap(), 0);
        let mut first = write(1, 2, None, 0, 3);
        first.chunks = vec![id(50)];
        assert_eq!(alice.append(A, first).unwrap(), accepted(1, 1, 2));
        alice.put_chunk(A, &id(51), &[1]).unwrap();
        conn.execute("UPDATE opaque_chunks SET touched = 0", [])
            .unwrap();
        alice.put_chunk(A, &id(52), &[2]).unwrap();
        assert!(matches!(
            alice.chunk(A, &id(51)),
            Err(ApiError::NotFound(_))
        ));
        assert_eq!(alice.chunk(A, &id(50)).unwrap(), [7, 8]);
        let mut renamed = write(1, 3, Some(2), 1, 4);
        renamed.chunks = vec![id(50)];
        assert_eq!(alice.append(A, renamed).unwrap(), accepted(2, 1, 3));
    }

    #[test]
    fn v6_migration_preserves_history_without_inventing_legacy_receipts() {
        let mut conn = v5_db();
        conn.execute(
            "INSERT INTO opaque_vaults (id, owner, vault_check) VALUES (?1, 'alice', x'01')",
            [A],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO opaque_revisions (vault_id, revision, object_id, commit_id, envelope)
             VALUES (?1, 1, ?2, ?3, ?4)",
            params![A, id(1), id(2), [3u8, 0, 0xff].as_slice()],
        )
        .unwrap();
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .unwrap();
        for schema in [CURSOR_SCHEMA, CHUNK_SCHEMA, NAME_SCHEMA] {
            tx.execute_batch(schema).unwrap();
        }
        let journal = Journal::new(&tx, "alice");
        // A vault from before names is still listed, so it can be recognized.
        let listed = journal.list().unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!((&listed[0].name, listed[0].created), (&None, None));
        assert_eq!(listed[0].revisions, 1);
        let (entry, envelope) = journal.revision(A, 1).unwrap();
        assert_eq!(Append::Accepted(entry), accepted(1, 1, 2));
        assert_eq!(envelope, [3, 0, 0xff]);
        assert_eq!(
            journal.append(A, write(1, 2, None, 0, 3)).unwrap(),
            Append::CommitReused
        );
        assert_eq!(
            journal.append(A, write(1, 3, Some(2), 1, 4)).unwrap(),
            accepted(2, 1, 3)
        );
        tx.commit().unwrap();
    }

    #[test]
    fn ordered_pages_hold_snapshot_and_reject_bad_bounds() {
        let mut conn = db();
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .unwrap();
        let journal = Journal::new(&tx, "alice");
        journal.put_vault(A, &[1]).unwrap();
        let empty = journal.changes(A, ChangesQuery::default()).unwrap();
        assert_eq!(
            (empty.next_after, empty.through, empty.has_more),
            (0, 0, false)
        );
        for c in 1..=2 {
            assert_eq!(
                journal
                    .append(A, write(c, c, None, i64::from(c - 1), c))
                    .unwrap(),
                accepted(i64::from(c), c, c)
            );
        }
        tx.commit().unwrap();

        let journal = Journal::new(&conn, "alice");
        let first = journal
            .changes(
                A,
                ChangesQuery {
                    limit: Some(1),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (first.next_after, first.through, first.has_more),
            (1, 2, true)
        );
        assert_eq!(first.changes[0].revision, 1);

        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .unwrap();
        Journal::new(&tx, "alice")
            .append(A, write(3, 3, None, 2, 3))
            .unwrap();
        tx.commit().unwrap();
        let journal = Journal::new(&conn, "alice");
        let last = journal
            .changes(
                A,
                ChangesQuery {
                    after: first.next_after,
                    through: Some(first.through),
                    limit: Some(1),
                },
            )
            .unwrap();
        assert_eq!(
            (last.next_after, last.through, last.has_more),
            (2, 2, false)
        );
        assert_eq!(last.changes[0].revision, 2);
        let catchup = journal
            .changes(
                A,
                ChangesQuery {
                    after: last.next_after,
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (catchup.next_after, catchup.through, catchup.has_more),
            (3, 3, false)
        );
        assert_eq!(catchup.changes[0].revision, 3);
        for (after, through, limit) in [
            (-1, None, None),
            (0, Some(-1), None),
            (0, Some(4), None),
            (2, Some(1), None),
            (0, None, Some(0)),
            (0, None, Some(101)),
        ] {
            assert!(matches!(
                journal.changes(
                    A,
                    ChangesQuery {
                        after,
                        through,
                        limit
                    }
                ),
                Err(ApiError::Invalid(_))
            ));
        }
    }

    #[test]
    fn transport_is_strict_and_bounded() {
        let canonical = json!({"object_id":id(1),"commit_id":id(2),"expected_parent":null,"expected_cursor":0,"envelope":"-P8"});
        let parse = |value| serde_json::from_value::<AppendRequest>(value);
        let decoded = Write::try_from(parse(canonical.clone()).unwrap()).unwrap();
        assert_eq!(decoded.envelope, [0xf8, 0xff]);
        for field in [
            "path",
            "title",
            "name",
            "kind",
            "content",
            "content_hash",
            "source_revision",
        ] {
            let mut input = canonical.clone();
            input[field] = json!("must never be accepted");
            assert!(parse(input).is_err());
        }
        for field in ["expected_parent", "expected_cursor"] {
            let mut absent = canonical.clone();
            absent.as_object_mut().unwrap().remove(field);
            assert!(parse(absent).is_err());
        }
        for cursor in [json!(null), json!("0"), json!(0.5), json!(u64::MAX)] {
            let mut bad = canonical.clone();
            bad["expected_cursor"] = cursor;
            assert!(parse(bad).is_err());
        }
        for cursor in [-1, i64::MAX] {
            let mut bad = canonical.clone();
            bad["expected_cursor"] = json!(cursor);
            assert!(matches!(
                Write::try_from(parse(bad).unwrap()),
                Err(ApiError::Invalid(_))
            ));
        }
        let mut bad_id = id(1);
        bad_id.pop();
        bad_id.push('R'); // nonzero discarded bits
        assert!(validate_id(&bad_id).is_err());
        assert!(validate_vault(&A.to_uppercase()).is_err());
        assert!(validate_vault("00000000-0000-0000-0000-000000000000").is_err());
        assert_eq!(
            decode_packet(&URL_SAFE_NO_PAD.encode(vec![0; MAX_BYTES]))
                .unwrap()
                .len(),
            MAX_BYTES
        );
        assert!(matches!(
            decode_packet(&URL_SAFE_NO_PAD.encode(vec![0; MAX_BYTES + 1])),
            Err(ApiError::TooLarge)
        ));
        for invalid in ["", "-P8=", "-P9", "++//", "a b"] {
            assert!(matches!(decode_packet(invalid), Err(ApiError::Invalid(_))));
        }
    }
}
