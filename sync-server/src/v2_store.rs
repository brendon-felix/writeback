use std::path::Path;

use caseless::Caseless;
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use serde::Serialize;
use sha2::{Digest, Sha256};
use unicode_normalization::UnicodeNormalization;
use uuid::Uuid;

use crate::{
    ApiError, MAX_BYTES, Result,
    auth::Identity,
    store::{self, Change, Mutation, Version},
};

pub(crate) const APPLICATION_ID: i32 = 0x57425332; // WBS2
const SCHEMA: &str = "
    CREATE TABLE v2_config (issuer TEXT NOT NULL);
    CREATE TABLE vaults (
        id TEXT PRIMARY KEY NOT NULL,
        owner TEXT NOT NULL,
        name TEXT NOT NULL
    );
    CREATE INDEX vaults_owner_id ON vaults (owner, id);
    CREATE TABLE revoked_sessions (
        owner TEXT NOT NULL,
        sid TEXT NOT NULL,
        PRIMARY KEY (owner, sid)
    );
    CREATE TABLE v2_revisions (
        vault_id TEXT NOT NULL REFERENCES vaults (id),
        revision INTEGER NOT NULL CHECK (revision > 0),
        document_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        content BLOB,
        source_revision INTEGER,
        path TEXT,
        timestamp INTEGER NOT NULL,
        PRIMARY KEY (vault_id, revision),
        UNIQUE (vault_id, document_id, revision),
        FOREIGN KEY (vault_id, document_id, source_revision)
            REFERENCES v2_revisions (vault_id, document_id, revision),
        CHECK (
            (kind = 'put' AND content IS NOT NULL AND source_revision IS NULL) OR
            (kind = 'delete' AND content IS NULL AND source_revision IS NULL) OR
            (kind = 'restore' AND content IS NOT NULL AND source_revision IS NOT NULL)
        )
    );
    CREATE TABLE v2_mutation_receipts (
        vault_id TEXT NOT NULL,
        mutation_key TEXT NOT NULL,
        fingerprint BLOB NOT NULL CHECK (length(fingerprint) = 32),
        revision INTEGER NOT NULL,
        PRIMARY KEY (vault_id, mutation_key),
        FOREIGN KEY (vault_id, revision) REFERENCES v2_revisions (vault_id, revision)
    );
";

const VAULT_CREATE_RECEIPTS: &str = "
    CREATE TABLE v2_vault_create_receipts (
        owner TEXT NOT NULL,
        mutation_key TEXT NOT NULL,
        requested_name TEXT NOT NULL,
        vault_id TEXT NOT NULL REFERENCES vaults (id),
        PRIMARY KEY (owner, mutation_key)
    );
";

// Do not make path_key unique: the migration must preserve every legacy owner,
// including duplicate and overlapping paths, until clients repair them.
const PATH_RESERVATIONS: &str = "
    CREATE TABLE v2_head_paths (
        vault_id TEXT NOT NULL REFERENCES vaults (id),
        document_id TEXT NOT NULL,
        path_key TEXT NOT NULL COLLATE BINARY,
        live INTEGER NOT NULL CHECK (live IN (0, 1)),
        PRIMARY KEY (vault_id, document_id)
    );
    CREATE INDEX v2_head_paths_by_key ON v2_head_paths (vault_id, live, path_key, document_id);
    CREATE TABLE v2_live_directories (
        vault_id TEXT NOT NULL,
        document_id TEXT NOT NULL,
        path_key TEXT NOT NULL COLLATE BINARY,
        spelling TEXT NOT NULL COLLATE BINARY,
        PRIMARY KEY (vault_id, document_id, path_key),
        FOREIGN KEY (vault_id, document_id) REFERENCES v2_head_paths (vault_id, document_id)
    );
    CREATE INDEX v2_live_directories_by_key ON v2_live_directories (vault_id, path_key, spelling, document_id);
";

fn path_key(path: &str) -> String {
    // Canonical Unicode caseless matching, component by component. Windows
    // also aliases trailing dots/spaces; keep the original spelling in history.
    let mut key = String::new();
    for (i, part) in path.split('/').enumerate() {
        if i != 0 {
            key.push('/');
        }
        key.extend(
            part.trim_end_matches(['.', ' '])
                .nfd()
                .default_case_fold()
                .nfd(),
        );
    }
    key
}

fn directories<'a>(path: &'a str, key: &'a str) -> impl Iterator<Item = (&'a str, &'a str)> {
    // Canonical case folding preserves slash separators, but not byte offsets.
    path.match_indices('/')
        .zip(key.match_indices('/'))
        .map(|((p, _), (k, _))| (&path[..p], &key[..k]))
}

fn index_directories(
    conn: &Connection,
    vault: &str,
    id: &str,
    path: &str,
    key: &str,
) -> rusqlite::Result<()> {
    let mut insert = conn.prepare_cached(
        "INSERT INTO v2_live_directories (vault_id, document_id, path_key, spelling) VALUES (?1, ?2, ?3, ?4)",
    )?;
    for (spelling, dir) in directories(path, key) {
        insert.execute(params![vault, id, dir, spelling])?;
    }
    Ok(())
}

fn migrate_path_reservations(tx: &Transaction<'_>) -> rusqlite::Result<()> {
    tx.execute_batch(PATH_RESERVATIONS)?;
    let mut latest = tx.prepare(
        "SELECT r.vault_id, r.document_id, r.path, r.kind != 'delete'
         FROM v2_revisions AS r WHERE r.path IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM v2_revisions AS newer WHERE newer.vault_id = r.vault_id
            AND newer.document_id = r.document_id AND newer.revision > r.revision
         )",
    )?;
    let mut rows = latest.query([])?;
    let mut insert = tx.prepare(
        "INSERT INTO v2_head_paths (vault_id, document_id, path_key, live) VALUES (?1, ?2, ?3, ?4)",
    )?;
    while let Some(row) = rows.next()? {
        let vault: String = row.get(0)?;
        let id: String = row.get(1)?;
        let path: String = row.get(2)?;
        let live: bool = row.get(3)?;
        let key = path_key(&path);
        insert.execute(params![vault, id, key, live])?;
        if live {
            index_directories(tx, &vault, &id, &path, &key)?;
        }
    }
    Ok(())
}

pub(crate) fn connect(
    path: &Path,
    issuer: &str,
) -> std::result::Result<Connection, Box<dyn std::error::Error>> {
    let mut conn = Connection::open(path)?;
    conn.pragma_update(None, "foreign_keys", true)?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let application_id: i32 = tx.pragma_query_value(None, "application_id", |row| row.get(0))?;
    let user_version: i32 = tx.pragma_query_value(None, "user_version", |row| row.get(0))?;
    match (application_id, user_version) {
        (0, 0) => {
            let nonempty: bool =
                tx.query_row("SELECT EXISTS (SELECT 1 FROM sqlite_schema)", [], |row| {
                    row.get(0)
                })?;
            if nonempty {
                return Err("v2 requires its own empty or already initialized v2 database".into());
            }
            tx.execute_batch(SCHEMA)?;
            tx.execute("INSERT INTO v2_config (issuer) VALUES (?1)", [issuer])?;
            tx.pragma_update(None, "application_id", APPLICATION_ID)?;
        }
        (APPLICATION_ID, 1..=8) => {
            let stored: String =
                tx.query_row("SELECT issuer FROM v2_config", [], |row| row.get(0))?;
            if stored != issuer {
                return Err("database is bound to a different OIDC issuer".into());
            }
        }
        _ => return Err("unsupported v2 database format".into()),
    }
    if user_version < 2 {
        tx.execute_batch(VAULT_CREATE_RECEIPTS)?;
    }
    if user_version < 3 {
        tx.execute_batch(crate::attachments::SCHEMA)?;
    }
    if user_version < 4 {
        migrate_path_reservations(&tx)?;
        tx.pragma_update(None, "user_version", 4)?;
    }
    if user_version < 5 {
        tx.execute_batch(crate::opaque::SCHEMA)?;
        tx.pragma_update(None, "user_version", 5)?;
    }
    if user_version < 6 {
        tx.execute_batch(crate::opaque::CURSOR_SCHEMA)?;
        tx.pragma_update(None, "user_version", 6)?;
    }
    if user_version < 7 {
        tx.execute_batch(crate::opaque::CHUNK_SCHEMA)?;
        tx.pragma_update(None, "user_version", 7)?;
    }
    if user_version < 8 {
        tx.execute_batch(crate::opaque::NAME_SCHEMA)?;
        tx.pragma_update(None, "user_version", 8)?;
    }
    tx.commit()?;
    Ok(conn)
}

pub(crate) struct Account<'a> {
    conn: &'a Connection,
    identity: &'a Identity,
}

// Check revocation and ownership in the same DB snapshot as the operation.
// Mutations and revocations use an immediate transaction to define their order.
pub(crate) fn account_transaction<T>(
    conn: &mut Connection,
    identity: &Identity,
    write: bool,
    op: impl FnOnce(Account<'_>) -> Result<T>,
) -> Result<T> {
    let tx = conn.transaction_with_behavior(if write {
        TransactionBehavior::Immediate
    } else {
        TransactionBehavior::Deferred
    })?;
    authorize(&tx, identity)?;
    let result = op(Account {
        conn: &tx,
        identity,
    })?;
    tx.commit()?;
    Ok(result)
}

fn authorize(tx: &Transaction<'_>, identity: &Identity) -> Result<()> {
    if identity.is_expired()
        || tx.query_row(
            "SELECT EXISTS (SELECT 1 FROM revoked_sessions WHERE owner = ?1 AND sid = ?2)",
            params![identity.sub, identity.sid],
            |row| row.get::<_, bool>(0),
        )?
    {
        return Err(ApiError::Unauthorized);
    }
    Ok(())
}

#[derive(Serialize)]
pub(crate) struct VaultItem {
    id: String,
    name: String,
}

#[derive(Serialize)]
pub(crate) struct AccountIdentity {
    issuer: String,
    subject: String,
    session_id: String,
}

impl Account<'_> {
    pub(crate) fn opaque(&self) -> crate::opaque::Journal<'_> {
        crate::opaque::Journal::new(self.conn, &self.identity.sub)
    }

    pub(crate) fn me(&self) -> Result<AccountIdentity> {
        let issuer = self
            .conn
            .query_row("SELECT issuer FROM v2_config", [], |row| row.get(0))?;
        Ok(AccountIdentity {
            issuer,
            subject: self.identity.sub.clone(),
            session_id: self.identity.sid.clone(),
        })
    }

    pub(crate) fn list(&self) -> Result<Vec<VaultItem>> {
        let mut stmt = self
            .conn
            .prepare("SELECT id, name FROM vaults WHERE owner = ?1 ORDER BY id")?;
        Ok(stmt
            .query_map([&self.identity.sub], |row| {
                Ok(VaultItem {
                    id: row.get(0)?,
                    name: row.get(1)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?)
    }

    pub(crate) fn create(&self, requested_name: &str, key: Option<&str>) -> Result<VaultItem> {
        let owner = &self.identity.sub;
        // Called within the immediate account transaction: the receipt and vault commit together.
        if let Some(key) = key {
            let receipt = self
                .conn
                .query_row(
                    "SELECT receipt.requested_name, vault.id, vault.name
                 FROM v2_vault_create_receipts AS receipt
                 JOIN vaults AS vault ON vault.id = receipt.vault_id AND vault.owner = receipt.owner
                 WHERE receipt.owner = ?1 AND receipt.mutation_key = ?2",
                    params![owner, key],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            VaultItem {
                                id: row.get(1)?,
                                name: row.get(2)?,
                            },
                        ))
                    },
                )
                .optional()?;
            if let Some((original, item)) = receipt {
                if original != requested_name {
                    return Err(ApiError::InvalidState(
                        "idempotency key already used for a different vault creation",
                    ));
                }
                return Ok(item);
            }
        }
        let id = Uuid::new_v4().to_string();
        let name = requested_name.trim().to_owned();
        self.conn.execute(
            "INSERT INTO vaults (id, owner, name) VALUES (?1, ?2, ?3)",
            params![id, owner, name],
        )?;
        if let Some(key) = key {
            self.conn.execute(
                "INSERT INTO v2_vault_create_receipts (owner, mutation_key, requested_name, vault_id)
                 VALUES (?1, ?2, ?3, ?4)",
                params![owner, key, requested_name, id],
            )?;
        }
        Ok(VaultItem { id, name })
    }

    pub(crate) fn revoke(&self, sid: &str) -> Result<()> {
        self.conn.execute(
            "INSERT INTO revoked_sessions (owner, sid) VALUES (?1, ?2) ON CONFLICT DO NOTHING",
            params![self.identity.sub, sid],
        )?;
        Ok(())
    }

    pub(crate) fn vault<'a>(&'a self, id: &'a str) -> Result<Vault<'a>> {
        if !self.conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM vaults WHERE id = ?1 AND owner = ?2)",
            params![id, self.identity.sub],
            |row| row.get::<_, bool>(0),
        )? {
            return Err(ApiError::NotFound("vault not found"));
        }
        Ok(Vault {
            conn: self.conn,
            id,
        })
    }
}

pub(crate) struct Vault<'a> {
    pub(crate) conn: &'a Connection,
    pub(crate) id: &'a str,
}

pub(crate) const CHANGE_COLUMNS: &str =
    "document_id, revision, kind, source_revision, path, timestamp";

pub(crate) enum PutContent {
    Inline(Vec<u8>),
    Upload(i64),
}

enum Revision {
    Put(PutContent),
    Delete,
    Restore(i64),
}

impl Vault<'_> {
    pub(crate) fn head(&self, id: &str) -> Result<Version> {
        self.inline_version(id, None)
    }

    pub(crate) fn version(&self, id: &str, revision: i64) -> Result<Version> {
        self.inline_version(id, Some(revision))
    }

    fn inline_version(&self, id: &str, revision: Option<i64>) -> Result<Version> {
        // Never materialize content above the inline transport limit, and never
        // represent out-of-line bytes as a tombstone (which also uses SQL NULL).
        let predicate = if revision.is_some() {
            " AND revision = ?4"
        } else {
            ""
        };
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {CHANGE_COLUMNS}, CASE WHEN length(content) <= ?3 THEN content END,
                    length(content) > ?3
             FROM v2_revisions WHERE vault_id = ?1 AND document_id = ?2{predicate}
             ORDER BY revision DESC LIMIT 1"
        ))?;
        let limit = MAX_BYTES as i64;
        let mut rows = match revision {
            Some(revision) => stmt.query(params![self.id, id, limit, revision])?,
            None => stmt.query(params![self.id, id, limit])?,
        };
        let row = rows
            .next()?
            .ok_or(ApiError::NotFound(if revision.is_some() {
                "revision not found"
            } else {
                "document not found"
            }))?;
        if row.get::<_, Option<bool>>(7)? == Some(true) {
            return Err(ApiError::TooLarge);
        }
        Ok(store::version_row(row)?)
    }

    pub(crate) fn changes(
        &self,
        after: i64,
        through: Option<i64>,
        limit: u32,
    ) -> Result<(i64, Vec<Change>)> {
        let latest = self.conn.query_row(
            "SELECT COALESCE(MAX(revision), 0) FROM v2_revisions WHERE vault_id = ?1",
            [self.id],
            |row| row.get::<_, i64>(0),
        )?;
        let boundary = through.unwrap_or(latest);
        if boundary > latest || !(0..=boundary).contains(&after) {
            return Err(ApiError::Invalid(
                "expected 0 <= after <= snapshot boundary <= latest vault revision",
            ));
        }
        let mut stmt = self.conn.prepare(&format!("SELECT {CHANGE_COLUMNS} FROM v2_revisions WHERE vault_id = ?1 AND revision > ?2 AND revision <= ?3 ORDER BY revision LIMIT ?4"))?;
        let items = stmt
            .query_map(params![self.id, after, boundary, limit], store::change_row)?
            .collect::<rusqlite::Result<_>>()?;
        Ok((boundary, items))
    }

    pub(crate) fn revisions(&self, id: &str, after: i64, limit: u32) -> Result<Vec<Change>> {
        let mut stmt = self.conn.prepare(&format!("SELECT {CHANGE_COLUMNS} FROM v2_revisions WHERE vault_id = ?1 AND document_id = ?2 AND revision > ?3 ORDER BY revision LIMIT ?4"))?;
        let rows = stmt
            .query_map(params![self.id, id, after, limit], store::change_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if rows.is_empty() && !self.conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM v2_revisions WHERE vault_id = ?1 AND document_id = ?2)", params![self.id, id], |row| row.get::<_, bool>(0),
        )? {
            return Err(ApiError::NotFound("document not found"));
        }
        Ok(rows)
    }

    pub(crate) fn deleted(&self, after: &str, limit: u32) -> Result<Vec<Change>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {CHANGE_COLUMNS} FROM v2_revisions AS tombstone
             WHERE vault_id = ?1 AND document_id > ?2 AND kind = 'delete' AND NOT EXISTS (
                SELECT 1 FROM v2_revisions AS newer WHERE newer.vault_id = tombstone.vault_id
                AND newer.document_id = tombstone.document_id AND newer.revision > tombstone.revision
             ) ORDER BY document_id LIMIT ?3"))?;
        Ok(stmt
            .query_map(params![self.id, after, limit], store::change_row)?
            .collect::<rusqlite::Result<_>>()?)
    }

    pub(crate) fn mutate(
        &self,
        id: &str,
        expected: Option<i64>,
        mutation: Mutation,
        key: &str,
    ) -> Result<Change> {
        if self.uses_upload_key(key)? {
            return Err(ApiError::InvalidState(
                "mutation key already used for an attachment upload",
            ));
        }
        let fingerprint = fingerprint(id, expected, &mutation);
        let receipt = self.conn.query_row(
            "SELECT fingerprint, revision FROM v2_mutation_receipts WHERE vault_id = ?1 AND mutation_key = ?2",
            params![self.id, key], |row| Ok((row.get::<_, Vec<u8>>(0)?, row.get::<_, i64>(1)?)),
        ).optional()?;
        if let Some((original, revision)) = receipt {
            if original != fingerprint {
                return Err(ApiError::InvalidState(
                    "idempotency key already used for a different mutation",
                ));
            }
            return self.conn.query_row(
                &format!("SELECT {CHANGE_COLUMNS} FROM v2_revisions WHERE vault_id = ?1 AND revision = ?2"),
                params![self.id, revision], store::change_row,
            ).map_err(Into::into);
        }
        let change = match mutation {
            Mutation::Put { bytes, path } => {
                self.put(id, expected, path, PutContent::Inline(bytes))
            }
            Mutation::Delete | Mutation::Restore(_) => {
                let current = self.checked_head(id, expected)?;
                let (revision, path) = match (mutation, current) {
                    (Mutation::Delete, Some(head)) if head.kind != "delete" => {
                        (Revision::Delete, head.path)
                    }
                    (Mutation::Delete, _) => {
                        return Err(ApiError::InvalidState("delete requires a live head"));
                    }
                    (Mutation::Restore(source), Some(head)) if head.kind == "delete" => {
                        self.check_restore_source(id, source)?;
                        if let Some(path) = head.path.as_deref() {
                            self.claim_path(id, path, &path_key(path))?;
                        }
                        (Revision::Restore(source), head.path)
                    }
                    _ => return Err(ApiError::InvalidState("restore requires a tombstone head")),
                };
                let live = matches!(revision, Revision::Restore(_));
                let change = self.append(id, revision, path.as_deref())?;
                if let Some(path) = path.as_deref() {
                    self.index_head_path(id, path, live)?;
                }
                Ok(change)
            }
        }?;
        self.conn.execute("INSERT INTO v2_mutation_receipts (vault_id, mutation_key, fingerprint, revision) VALUES (?1, ?2, ?3, ?4)",
            params![self.id, key, fingerprint.as_slice(), change.revision])?;
        Ok(change)
    }

    fn checked_head(&self, id: &str, expected: Option<i64>) -> Result<Option<Change>> {
        let current = self.conn.query_row(
            &format!("SELECT {CHANGE_COLUMNS} FROM v2_revisions WHERE vault_id = ?1 AND document_id = ?2 ORDER BY revision DESC LIMIT 1"),
            params![self.id, id], store::change_row,
        ).optional()?;
        let current_head = current.as_ref().map(|head| head.revision);
        if current_head != expected {
            return Err(ApiError::Stale(current_head));
        }
        Ok(current)
    }

    pub(crate) fn put(
        &self,
        id: &str,
        expected: Option<i64>,
        path: Option<String>,
        content: PutContent,
    ) -> Result<Change> {
        let current = self.checked_head(id, expected)?;
        let current_path = current.as_ref().and_then(|head| head.path.as_deref());
        let path = path.as_deref().or(current_path);
        let live = current.as_ref().is_some_and(|head| head.kind != "delete");
        let unchanged_live = live && path == current_path;
        let claim = path.filter(|_| !unchanged_live);
        // Legacy conflicts are grandfathered only for exact unchanged live
        // paths. A move, a new document or resurrection must claim anew.
        if let Some(path) = claim {
            let key = path_key(path);
            self.claim_path(id, path, &key)?;
            // A rename must not replace the identity of another document's
            // deleted note. Creations and restores are not renames.
            if live
                && current_path.map(path_key).as_deref() != Some(&key)
                && self.conn.query_row(
                    "SELECT EXISTS (SELECT 1 FROM v2_head_paths WHERE vault_id = ?1
                         AND live = 0 AND path_key = ?2 AND document_id != ?3)",
                    params![self.id, key, id],
                    |row| row.get::<_, bool>(0),
                )?
            {
                return Err(ApiError::PathConflict);
            }
        }
        let change = self.append(id, Revision::Put(content), path)?;
        if let Some(path) = claim {
            self.index_head_path(id, path, true)?;
        }
        Ok(change)
    }

    fn claim_path(&self, id: &str, path: &str, key: &str) -> Result<()> {
        let mut exact = self.conn.prepare_cached(
            "SELECT EXISTS (SELECT 1 FROM v2_head_paths WHERE vault_id = ?1
             AND live = 1 AND path_key = ?2 AND document_id != ?3)",
        )?;
        for candidate in std::iter::once(key).chain(key.match_indices('/').map(|(i, _)| &key[..i]))
        {
            if exact.query_row(params![self.id, candidate, id], |row| row.get::<_, bool>(0))? {
                return Err(ApiError::PathConflict);
            }
        }
        let mut alias = self.conn.prepare_cached(
            "SELECT EXISTS (SELECT 1 FROM v2_live_directories WHERE vault_id = ?1
             AND path_key = ?2 AND spelling < ?3 AND document_id != ?4)
             OR EXISTS (SELECT 1 FROM v2_live_directories WHERE vault_id = ?1
             AND path_key = ?2 AND spelling > ?3 AND document_id != ?4)",
        )?;
        for (spelling, dir) in directories(path, key) {
            if alias.query_row(params![self.id, dir, spelling, id], |row| {
                row.get::<_, bool>(0)
            })? {
                return Err(ApiError::PathConflict);
            }
        }
        // BINARY collation: all descendants start with `key/`, and byte
        // `0` immediately follows byte `/` in the sort order.
        if self.conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM v2_head_paths WHERE vault_id = ?1
             AND live = 1 AND path_key >= ?2 AND path_key < ?3 AND document_id != ?4)",
            params![self.id, format!("{key}/"), format!("{key}0"), id],
            |row| row.get::<_, bool>(0),
        )? {
            return Err(ApiError::PathConflict);
        }
        Ok(())
    }

    fn check_restore_source(&self, id: &str, source: i64) -> Result<()> {
        let has_bytes: Option<bool> = self.conn.query_row(
                    "SELECT content IS NOT NULL FROM v2_revisions WHERE vault_id = ?1 AND document_id = ?2 AND revision = ?3",
                    params![self.id, id, source], |row| row.get(0),
                ).optional()?;
        match has_bytes {
            None => Err(ApiError::NotFound("revision not found")),
            Some(false) => Err(ApiError::InvalidState("restore source must contain bytes")),
            Some(true) => Ok(()),
        }
    }

    // Called only within the immediate write transaction. The new journal row,
    // current path index and mutation/upload receipt commit together.
    fn append(&self, id: &str, revision: Revision, path: Option<&str>) -> Result<Change> {
        let (kind, inline, upload, source) = match revision {
            Revision::Put(PutContent::Inline(bytes)) => ("put", Some(bytes), None, None),
            Revision::Put(PutContent::Upload(rowid)) => ("put", None, Some(rowid), None),
            Revision::Delete => ("delete", None, None, None),
            Revision::Restore(source) => ("restore", None, None, Some(source)),
        };
        Ok(self.conn.query_row(
            &format!("INSERT INTO v2_revisions (vault_id, revision, document_id, kind, content, source_revision, path, timestamp)
             VALUES (?1, (SELECT COALESCE(MAX(revision), 0) + 1 FROM v2_revisions WHERE vault_id = ?1), ?2, ?3,
                CASE WHEN ?5 IS NOT NULL THEN (SELECT content FROM v2_uploads WHERE vault_id = ?1 AND rowid = ?5)
                     WHEN ?6 IS NOT NULL THEN (SELECT content FROM v2_revisions WHERE vault_id = ?1 AND document_id = ?2 AND revision = ?6)
                     ELSE ?4 END,
                ?6, ?7, CAST(ROUND(unixepoch('subsec') * 1000) AS INTEGER)) RETURNING {CHANGE_COLUMNS}"),
            params![self.id, id, kind, inline, upload, source, path], store::change_row,
        )?)
    }

    fn index_head_path(&self, id: &str, path: &str, live: bool) -> Result<()> {
        let key = path_key(path);
        self.conn.execute(
            "INSERT INTO v2_head_paths (vault_id, document_id, path_key, live) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT (vault_id, document_id) DO UPDATE SET path_key = excluded.path_key, live = excluded.live",
            params![self.id, id, key, live],
        )?;
        self.conn.execute(
            "DELETE FROM v2_live_directories WHERE vault_id = ?1 AND document_id = ?2",
            params![self.id, id],
        )?;
        if live {
            index_directories(self.conn, self.id, id, path, &key)?;
        }
        Ok(())
    }
}

// Canonical framing: length-prefix variable-sized fields; 0 represents null
// expected_head (valid revision IDs are positive). Keep stable across restarts.
fn fingerprint(id: &str, expected: Option<i64>, mutation: &Mutation) -> [u8; 32] {
    fn field(hash: &mut Sha256, value: &[u8]) {
        hash.update((value.len() as u64).to_be_bytes());
        hash.update(value);
    }
    let mut hash = Sha256::new();
    field(&mut hash, id.as_bytes());
    hash.update(expected.unwrap_or(0).to_be_bytes());
    match mutation {
        Mutation::Put { bytes, path } => {
            hash.update([0]);
            field(&mut hash, bytes);
            field(&mut hash, path.as_deref().unwrap_or_default().as_bytes());
        }
        Mutation::Delete => hash.update([1]),
        Mutation::Restore(source) => {
            hash.update([2]);
            hash.update(source.to_be_bytes());
        }
    }
    hash.finalize().into()
}
