use std::{
    path::Path as FsPath,
    sync::{Arc, Mutex},
};

use axum::{
    Extension, Json, Router,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{HeaderMap, StatusCode},
    middleware,
    routing::{get, post},
};
use serde::{Deserialize, Serialize};

use crate::{
    ApiError, BytesVersion, Db, DeleteRequest, MAX_JSON, OidcConfig, Page, PutRequest,
    RestoreRequest, Result, SequenceQuery, TokenQuery,
    auth::{self, Identity, Oidc},
    decode_content, health, page,
    store::{Change, Mutation},
    v2_store::{self, Account, AccountIdentity, Vault, VaultItem},
    validate_path, validate_revision, validate_token,
};

/// Construct the authenticated router. Serve it on loopback behind an HTTPS reverse proxy.
/// The v2 database cannot be opened in preview mode, and is bound to the configured issuer.
pub fn open_v2(
    path: impl AsRef<FsPath>,
    config: OidcConfig,
) -> std::result::Result<Router, Box<dyn std::error::Error>> {
    let oidc = Oidc::new(&config)?;
    open_with_oidc(path.as_ref(), &config.issuer, oidc)
}

pub(crate) fn open_with_oidc(
    path: &FsPath,
    issuer: &str,
    oidc: Oidc,
) -> std::result::Result<Router, Box<dyn std::error::Error>> {
    let db = Db(Arc::new(Mutex::new(v2_store::connect(path, issuer)?)));
    let v2 = Router::new()
        .route("/me", get(me))
        .route("/capabilities", get(capabilities))
        .route("/vaults", get(list_vaults).post(create_vault))
        .route("/sessions/{sid}/revoke", post(revoke_session))
        .route("/vaults/{vault}/documents/{id}", get(head).put(put))
        .route("/vaults/{vault}/documents/{id}/revisions", get(revisions))
        .route(
            "/vaults/{vault}/documents/{id}/revisions/{revision}",
            get(version),
        )
        .route("/vaults/{vault}/documents/{id}/delete", post(delete))
        .route("/vaults/{vault}/documents/{id}/restore", post(restore))
        .route("/vaults/{vault}/changes", get(changes))
        .route("/vaults/{vault}/deleted", get(deleted))
        .merge(crate::attachments::routes())
        .merge(crate::opaque::routes())
        .layer(DefaultBodyLimit::max(MAX_JSON))
        .route_layer(middleware::from_fn_with_state(oidc, auth::require_bearer))
        .layer(middleware::from_fn(auth::no_store))
        .with_state(db);
    Ok(Router::new().route("/health", get(health)).nest("/v2", v2))
}

pub(crate) async fn account<T: Send + 'static>(
    db: Db,
    identity: Identity,
    write: bool,
    op: impl FnOnce(Account<'_>) -> Result<T> + Send + 'static,
) -> Result<T> {
    db.run(move |conn| v2_store::account_transaction(conn, &identity, write, op))
        .await
}

pub(crate) async fn vault<T: Send + 'static>(
    db: Db,
    identity: Identity,
    id: String,
    write: bool,
    op: impl FnOnce(Vault<'_>) -> Result<T> + Send + 'static,
) -> Result<T> {
    validate_token(&id)?;
    account(db, identity, write, move |account| op(account.vault(&id)?)).await
}

async fn me(
    State(db): State<Db>,
    Extension(identity): Extension<Identity>,
) -> Result<Json<AccountIdentity>> {
    Ok(Json(
        account(db, identity, false, |account| account.me()).await?,
    ))
}

#[derive(Serialize)]
struct Capabilities {
    path_reservations: u32,
}

async fn capabilities(
    State(db): State<Db>,
    Extension(identity): Extension<Identity>,
) -> Result<Json<Capabilities>> {
    account(db, identity, false, |_| Ok(())).await?;
    Ok(Json(Capabilities {
        path_reservations: 1,
    }))
}

#[derive(Serialize)]
struct Catalog {
    items: Vec<VaultItem>,
}

async fn list_vaults(
    State(db): State<Db>,
    Extension(identity): Extension<Identity>,
) -> Result<Json<Catalog>> {
    let items = account(db, identity, false, |account| account.list()).await?;
    Ok(Json(Catalog { items }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateVault {
    name: String,
}

async fn create_vault(
    State(db): State<Db>,
    Extension(identity): Extension<Identity>,
    headers: HeaderMap,
    Json(body): Json<CreateVault>,
) -> Result<(StatusCode, Json<VaultItem>)> {
    let name = body.name.trim();
    if !(1..=128).contains(&name.len()) || name.chars().any(char::is_control) {
        return Err(ApiError::Invalid(
            "name must contain 1–128 UTF-8 bytes without control characters",
        ));
    }
    let key = optional_idempotency_key(&headers)?;
    let item = account(db, identity, true, move |account| {
        account.create(&body.name, key.as_deref())
    })
    .await?;
    Ok((StatusCode::CREATED, Json(item)))
}

async fn revoke_session(
    State(db): State<Db>,
    Extension(identity): Extension<Identity>,
    Path(sid): Path<String>,
) -> Result<StatusCode> {
    if !auth::valid_identifier(&sid) {
        return Err(ApiError::Invalid("invalid session identifier"));
    }
    account(db, identity, true, move |account| account.revoke(&sid)).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn head(
    State(db): State<Db>,
    Extension(identity): Extension<Identity>,
    Path((vault_id, id)): Path<(String, String)>,
) -> Result<Json<BytesVersion>> {
    validate_token(&id)?;
    let result = vault(db, identity, vault_id, false, move |vault| vault.head(&id)).await?;
    Ok(Json(result.into()))
}

async fn version(
    State(db): State<Db>,
    Extension(identity): Extension<Identity>,
    Path((vault_id, id, revision)): Path<(String, String, i64)>,
) -> Result<Json<BytesVersion>> {
    validate_token(&id)?;
    validate_revision(revision)?;
    let result = vault(db, identity, vault_id, false, move |vault| {
        vault.version(&id, revision)
    })
    .await?;
    Ok(Json(result.into()))
}

async fn revisions(
    State(db): State<Db>,
    Extension(identity): Extension<Identity>,
    Path((vault_id, id)): Path<(String, String)>,
    Query(q): Query<SequenceQuery>,
) -> Result<Json<Page<Change, i64>>> {
    validate_token(&id)?;
    let limit = q.validate()?;
    let items = vault(db, identity, vault_id, false, move |vault| {
        vault.revisions(&id, q.after, limit + 1)
    })
    .await?;
    Ok(page(items, limit, q.after, |item| item.revision))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ChangesQuery {
    #[serde(default)]
    after: i64,
    through: Option<i64>,
    limit: Option<u32>,
}

#[derive(Serialize)]
struct ChangesPage {
    #[serde(flatten)]
    page: Page<Change, i64>,
    snapshot_revision: i64,
}

async fn changes(
    State(db): State<Db>,
    Extension(identity): Extension<Identity>,
    Path(vault_id): Path<String>,
    Query(q): Query<ChangesQuery>,
) -> Result<Json<ChangesPage>> {
    let limit = crate::page_limit(q.limit)?;
    let (snapshot_revision, items) = vault(db, identity, vault_id, false, move |vault| {
        vault.changes(q.after, q.through, limit + 1)
    })
    .await?;
    let Json(page) = page(items, limit, q.after, |item| item.revision);
    Ok(Json(ChangesPage {
        page,
        snapshot_revision,
    }))
}

async fn deleted(
    State(db): State<Db>,
    Extension(identity): Extension<Identity>,
    Path(vault_id): Path<String>,
    Query(q): Query<TokenQuery>,
) -> Result<Json<Page<Change, Option<String>>>> {
    let limit = q.validate()?;
    let after = q.after.clone().unwrap_or_default();
    let items = vault(db, identity, vault_id, false, move |vault| {
        vault.deleted(&after, limit + 1)
    })
    .await?;
    Ok(page(items, limit, q.after, |item| {
        Some(item.document_id.clone())
    }))
}

fn optional_idempotency_key(headers: &HeaderMap) -> Result<Option<String>> {
    let mut keys = headers.get_all("idempotency-key").iter();
    let Some(key) = keys.next() else {
        return Ok(None);
    };
    let key = key
        .to_str()
        .ok()
        .filter(|_| keys.next().is_none())
        .ok_or(ApiError::Invalid(
            "expected a single valid Idempotency-Key header",
        ))?;
    validate_token(key)?;
    Ok(Some(key.to_owned()))
}

fn mutation_key(headers: &HeaderMap) -> Result<String> {
    optional_idempotency_key(headers)?
        .ok_or(ApiError::Invalid("Idempotency-Key header is required"))
}

async fn put(
    State(db): State<Db>,
    Extension(identity): Extension<Identity>,
    Path((vault_id, id)): Path<(String, String)>,
    headers: HeaderMap,
    Json(body): Json<PutRequest>,
) -> Result<(StatusCode, Json<Change>)> {
    validate_token(&id)?;
    let key = mutation_key(&headers)?;
    if let Some(expected) = body.expected_head {
        validate_revision(expected)?;
    }
    if let Some(path) = &body.path {
        validate_path(path)?;
    }
    let bytes = decode_content(&body.content_base64)?;
    let mutation = Mutation::Put {
        bytes,
        path: body.path,
    };
    let change = vault(db, identity, vault_id, true, move |vault| {
        vault.mutate(&id, body.expected_head, mutation, &key)
    })
    .await?;
    Ok((StatusCode::CREATED, Json(change)))
}

async fn delete(
    State(db): State<Db>,
    Extension(identity): Extension<Identity>,
    Path((vault_id, id)): Path<(String, String)>,
    headers: HeaderMap,
    Json(body): Json<DeleteRequest>,
) -> Result<(StatusCode, Json<Change>)> {
    validate_token(&id)?;
    let key = mutation_key(&headers)?;
    validate_revision(body.expected_head)?;
    let change = vault(db, identity, vault_id, true, move |vault| {
        vault.mutate(&id, Some(body.expected_head), Mutation::Delete, &key)
    })
    .await?;
    Ok((StatusCode::CREATED, Json(change)))
}

async fn restore(
    State(db): State<Db>,
    Extension(identity): Extension<Identity>,
    Path((vault_id, id)): Path<(String, String)>,
    headers: HeaderMap,
    Json(body): Json<RestoreRequest>,
) -> Result<(StatusCode, Json<Change>)> {
    validate_token(&id)?;
    let key = mutation_key(&headers)?;
    validate_revision(body.expected_head)?;
    validate_revision(body.source_revision)?;
    let change = vault(db, identity, vault_id, true, move |vault| {
        vault.mutate(
            &id,
            Some(body.expected_head),
            Mutation::Restore(body.source_revision),
            &key,
        )
    })
    .await?;
    Ok((StatusCode::CREATED, Json(change)))
}
