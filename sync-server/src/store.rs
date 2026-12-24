use std::path::Path;

use rusqlite::{Connection, OptionalExtension, Row, TransactionBehavior, params};
use serde::Serialize;

use crate::{ApiError, Result};

const SCHEMA: &str = "
    CREATE TABLE IF NOT EXISTS revisions (
        revision INTEGER PRIMARY KEY AUTOINCREMENT,
        document_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        content BLOB,
        source_revision INTEGER,
        path TEXT,
        timestamp INTEGER,
        CHECK (
            (kind = 'put' AND content IS NOT NULL AND source_revision IS NULL) OR
            (kind = 'delete' AND content IS NULL AND source_revision IS NULL) OR
            (kind = 'restore' AND content IS NOT NULL AND source_revision IS NOT NULL)
        ),
        UNIQUE (document_id, revision),
        FOREIGN KEY (document_id, source_revision) REFERENCES revisions (document_id, revision)
    );
    CREATE TABLE IF NOT EXISTS checkpoints (
        name TEXT PRIMARY KEY NOT NULL,
        sequence INTEGER NOT NULL CHECK (sequence >= 0)
    );
";

#[derive(Serialize)]
pub(crate) struct Change {
    pub(crate) document_id: String,
    pub(crate) revision: i64,
    pub(crate) kind: String,
    pub(crate) source_revision: Option<i64>,
    pub(crate) path: Option<String>,
    pub(crate) timestamp: Option<i64>,
}

pub(crate) struct Version {
    pub(crate) change: Change,
    pub(crate) content: Option<Vec<u8>>,
}

#[derive(Serialize)]
pub(crate) struct Checkpoint {
    pub(crate) name: String,
    pub(crate) sequence: i64,
}

#[derive(Serialize)]
pub(crate) struct Usage {
    pub(crate) live_bytes: i64,
    pub(crate) history_bytes: i64,
}

pub(crate) enum Mutation {
    Put {
        bytes: Vec<u8>,
        path: Option<String>,
    },
    Delete,
    Restore(i64),
}

pub(crate) fn connect(path: &Path) -> rusqlite::Result<Connection> {
    let mut conn = Connection::open(path)?;
    conn.pragma_update(None, "foreign_keys", true)?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let app_id: i32 = tx.pragma_query_value(None, "application_id", |row| row.get(0))?;
    if app_id != 0 {
        return Err(rusqlite::Error::InvalidQuery);
    }
    tx.execute_batch(SCHEMA)?;
    // Older databases did not record path or time. Leave historical values
    // unknown rather than inventing metadata for those revisions.
    let (has_path, has_timestamp) = tx.query_row(
        "SELECT COUNT(*) FILTER (WHERE name = 'path') != 0,
                COUNT(*) FILTER (WHERE name = 'timestamp') != 0
         FROM pragma_table_info('revisions')",
        [],
        |row| Ok((row.get::<_, bool>(0)?, row.get::<_, bool>(1)?)),
    )?;
    if !has_path {
        tx.execute_batch("ALTER TABLE revisions ADD COLUMN path TEXT")?;
    }
    if !has_timestamp {
        tx.execute_batch("ALTER TABLE revisions ADD COLUMN timestamp INTEGER")?;
    }
    tx.commit()?;
    Ok(conn)
}

pub(crate) fn change_row(row: &Row<'_>) -> rusqlite::Result<Change> {
    Ok(Change {
        document_id: row.get(0)?,
        revision: row.get(1)?,
        kind: row.get(2)?,
        source_revision: row.get(3)?,
        path: row.get(4)?,
        timestamp: row.get(5)?,
    })
}

pub(crate) fn version_row(row: &Row<'_>) -> rusqlite::Result<Version> {
    Ok(Version {
        change: change_row(row)?,
        content: row.get(6)?,
    })
}

pub(crate) fn head(conn: &Connection, id: &str) -> Result<Version> {
    conn.query_row(
        "SELECT document_id, revision, kind, source_revision, path, timestamp, content
         FROM revisions
         WHERE document_id = ?1 ORDER BY revision DESC LIMIT 1",
        [id],
        version_row,
    )
    .optional()?
    .ok_or(ApiError::NotFound("document not found"))
}

pub(crate) fn version(conn: &Connection, id: &str, revision: i64) -> Result<Version> {
    conn.query_row(
        "SELECT document_id, revision, kind, source_revision, path, timestamp, content
         FROM revisions
         WHERE document_id = ?1 AND revision = ?2",
        params![id, revision],
        version_row,
    )
    .optional()?
    .ok_or(ApiError::NotFound("revision not found"))
}

pub(crate) fn mutate(
    conn: &mut Connection,
    id: String,
    expected: Option<i64>,
    mutation: Mutation,
) -> Result<Change> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let current = tx
        .query_row(
            "SELECT document_id, revision, kind, source_revision, path, timestamp FROM revisions
             WHERE document_id = ?1 ORDER BY revision DESC LIMIT 1",
            [&id],
            change_row,
        )
        .optional()?;
    let current_head = current.as_ref().map(|head| head.revision);
    if current_head != expected {
        return Err(ApiError::Stale(current_head));
    }
    let tombstoned = current.as_ref().is_some_and(|head| head.kind == "delete");
    let current_path = current.and_then(|head| head.path);
    let (kind, content, source_revision, path) = match mutation {
        Mutation::Put { bytes, path } => ("put", Some(bytes), None, path.or(current_path)),
        Mutation::Delete => {
            if current_head.is_none() {
                return Err(ApiError::NotFound("document not found"));
            }
            if tombstoned {
                return Err(ApiError::InvalidState("document already deleted"));
            }
            ("delete", None, None, current_path)
        }
        Mutation::Restore(source) => {
            if !tombstoned {
                return Err(ApiError::InvalidState("restore requires a tombstone head"));
            }
            let bytes = version(&tx, &id, source)?
                .content
                .ok_or(ApiError::InvalidState("restore source must contain bytes"))?;
            ("restore", Some(bytes), Some(source), current_path)
        }
    };
    // One immutable row is both the revision and the change-feed entry. The
    // greatest revision for a document is its head, including tombstones.
    let change = tx.query_row(
        "INSERT INTO revisions (document_id, kind, content, source_revision, path, timestamp)
         VALUES (?1, ?2, ?3, ?4, ?5, CAST(ROUND(unixepoch('subsec') * 1000) AS INTEGER))
         RETURNING document_id, revision, kind, source_revision, path, timestamp",
        params![id, kind, content, source_revision, path],
        change_row,
    )?;
    tx.commit()?;
    Ok(change)
}

pub(crate) fn changes(conn: &Connection, after: i64, limit: u32) -> Result<Vec<Change>> {
    let mut stmt = conn.prepare(
        "SELECT document_id, revision, kind, source_revision, path, timestamp FROM revisions
         WHERE revision > ?1 ORDER BY revision LIMIT ?2",
    )?;
    Ok(stmt
        .query_map(params![after, limit], change_row)?
        .collect::<rusqlite::Result<_>>()?)
}

pub(crate) fn revisions(
    conn: &Connection,
    id: &str,
    after: i64,
    limit: u32,
) -> Result<Vec<Change>> {
    let mut stmt = conn.prepare(
        "SELECT document_id, revision, kind, source_revision, path, timestamp FROM revisions
         WHERE document_id = ?1 AND revision > ?2 ORDER BY revision LIMIT ?3",
    )?;
    let items = stmt
        .query_map(params![id, after, limit], change_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if items.is_empty()
        && !conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM revisions WHERE document_id = ?1)",
            [id],
            |row| row.get::<_, bool>(0),
        )?
    {
        return Err(ApiError::NotFound("document not found"));
    }
    Ok(items)
}

pub(crate) fn deleted(conn: &Connection, after: &str, limit: u32) -> Result<Vec<Change>> {
    let mut stmt = conn.prepare(
        "SELECT document_id, revision, kind, source_revision, path, timestamp FROM revisions AS tombstone
         WHERE document_id > ?1 AND kind = 'delete' AND NOT EXISTS (
            SELECT 1 FROM revisions AS newer WHERE newer.document_id = tombstone.document_id
            AND newer.revision > tombstone.revision
         ) ORDER BY document_id LIMIT ?2",
    )?;
    Ok(stmt
        .query_map(params![after, limit], change_row)?
        .collect::<rusqlite::Result<_>>()?)
}

pub(crate) fn checkpoint(conn: &mut Connection, name: String) -> Result<Checkpoint> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let sequence = tx.query_row(
        "SELECT COALESCE(MAX(revision), 0) FROM revisions",
        [],
        |row| row.get(0),
    )?;
    let inserted = tx.execute(
        "INSERT INTO checkpoints (name, sequence) VALUES (?1, ?2) ON CONFLICT(name) DO NOTHING",
        params![name, sequence],
    )?;
    if inserted == 0 {
        return Err(ApiError::InvalidState("checkpoint already exists"));
    }
    tx.commit()?;
    Ok(Checkpoint { name, sequence })
}

pub(crate) fn read_checkpoint(conn: &Connection, name: String) -> Result<Checkpoint> {
    let sequence = conn
        .query_row(
            "SELECT sequence FROM checkpoints WHERE name = ?1",
            [&name],
            |row| row.get(0),
        )
        .optional()?
        .ok_or(ApiError::NotFound("checkpoint not found"))?;
    Ok(Checkpoint { name, sequence })
}

pub(crate) fn checkpoints(conn: &Connection, after: &str, limit: u32) -> Result<Vec<Checkpoint>> {
    let mut stmt = conn
        .prepare("SELECT name, sequence FROM checkpoints WHERE name > ?1 ORDER BY name LIMIT ?2")?;
    Ok(stmt
        .query_map(params![after, limit], |row| {
            Ok(Checkpoint {
                name: row.get(0)?,
                sequence: row.get(1)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?)
}

pub(crate) fn usage(conn: &Connection) -> Result<Usage> {
    Ok(conn.query_row(
        "WITH heads AS (
            SELECT MAX(revision) AS revision FROM revisions GROUP BY document_id
         )
         SELECT COALESCE(SUM(length(r.content)) FILTER (WHERE h.revision IS NOT NULL), 0),
                COALESCE(SUM(length(r.content)) FILTER (WHERE h.revision IS NULL), 0)
         FROM revisions AS r LEFT JOIN heads AS h ON r.revision = h.revision",
        [],
        |row| {
            Ok(Usage {
                live_bytes: row.get(0)?,
                history_bytes: row.get(1)?,
            })
        },
    )?)
}
