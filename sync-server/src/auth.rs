use std::{
    collections::HashMap,
    sync::Arc,
    time::{Duration, Instant},
};

use axum::{
    extract::{Request, State},
    http::{HeaderMap, header},
    middleware::Next,
    response::Response,
};
use jsonwebtoken::{
    Algorithm, DecodingKey, Validation, decode, decode_header, get_current_timestamp,
    jwk::{AlgorithmParameters, JwkSet, KeyAlgorithm, KeyOperations, PublicKeyUse},
};
use reqwest::{Client, Url, redirect::Policy};
use serde::Deserialize;
use tokio::sync::Mutex;

use crate::{ApiError, Result};

const MAX_JWKS_BYTES: usize = 128 * 1024;
const MAX_TOKEN_BYTES: usize = 16 * 1024;
const KEY_TTL: Duration = Duration::from_secs(300);
const MIN_FETCH_INTERVAL: Duration = Duration::from_secs(15);

/// Explicit configuration from a trusted source, never from token headers.
#[derive(Clone)]
pub struct OidcConfig {
    pub issuer: String,
    pub audience: String,
    pub jwks_url: String,
    pub client_id: String,
    pub required_scope: Option<String>,
    /// `None` explicitly permits any subject accepted by the issuer/audience.
    pub allowed_subjects: Option<Vec<String>>,
}

#[derive(Clone)]
pub(crate) struct Identity {
    pub(crate) sub: String,
    pub(crate) sid: String,
    exp: u64,
}

#[derive(Deserialize)]
struct Claims {
    sub: String,
    sid: String,
    exp: u64,
    client_id: String,
    // Documented on AuthKit session tokens, not part of the Connect token profile.
    #[serde(rename = "auth_time")]
    _auth_time: u64,
    scope: Option<String>,
    sub_profile: Option<String>,
}

impl Identity {
    pub(crate) fn is_expired(&self) -> bool {
        self.exp <= get_current_timestamp()
    }
}

#[derive(Clone)]
pub(crate) struct Oidc(Arc<Verifier>);

struct Verifier {
    validation: Validation,
    allowed_subjects: Option<std::collections::HashSet<String>>,
    client_id: String,
    required_scope: Option<String>,
    keys: Keys,
}

type KeySet = HashMap<String, Arc<DecodingKey>>;

enum Keys {
    Remote {
        url: Url,
        client: Client,
        cache: Mutex<Cache>,
    },
    #[cfg(any(test, feature = "test-support"))]
    Fixed(KeySet),
}

#[derive(Default)]
struct Cache {
    keys: KeySet,
    loaded: Option<Instant>,
    attempted: Option<Instant>,
}

fn https_url(value: &str) -> std::result::Result<Url, &'static str> {
    let url = Url::parse(value).map_err(|_| "invalid OIDC URL")?;
    if url.scheme() != "https"
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err("OIDC URLs must use HTTPS without credentials or fragments");
    }
    Ok(url)
}

pub(crate) fn valid_identifier(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 255
        && !value.chars().any(|c| c.is_whitespace() || c.is_control())
}

fn valid_subject(value: &str) -> bool {
    valid_identifier(value)
        && value.strip_prefix("user_").is_some_and(|id| {
            !id.is_empty()
                && id
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
        })
}

impl OidcConfig {
    pub(crate) fn validate(&self) -> std::result::Result<(), &'static str> {
        if !self.issuer.starts_with("https://")
            || https_url(&self.issuer)?.query().is_some()
            || !valid_identifier(&self.audience)
        {
            return Err(
                "OIDC requires an HTTPS issuer without a query and a dedicated API audience",
            );
        }
        https_url(&self.jwks_url)?;
        https_url(&self.audience)
            .map_err(|_| "OIDC audience must be the dedicated HTTPS resource URL")?;
        if !valid_identifier(&self.client_id)
            || self.required_scope.as_deref().is_some_and(|scope| {
                !valid_identifier(scope)
                    || !scope
                        .bytes()
                        .all(|c| matches!(c, 0x21 | 0x23..=0x5b | 0x5d..=0x7e))
                    || matches!(scope, "openid" | "profile" | "email" | "offline_access")
            })
        {
            return Err(
                "OIDC requires an exact desktop client ID and, if configured, a dedicated API scope",
            );
        }
        if self.allowed_subjects.as_ref().is_some_and(|subjects| {
            subjects.is_empty() || subjects.iter().any(|subject| !valid_subject(subject))
        }) {
            return Err("OIDC subject allowlist must contain nonempty exact subject identifiers");
        }
        Ok(())
    }
}

impl Oidc {
    pub(crate) fn new(
        config: &OidcConfig,
    ) -> std::result::Result<Self, Box<dyn std::error::Error>> {
        config.validate()?;
        let client = Client::builder()
            .https_only(true)
            .redirect(Policy::none())
            .no_proxy()
            .timeout(Duration::from_secs(5))
            .build()?;
        Ok(Self::with_keys(
            config,
            Keys::Remote {
                url: https_url(&config.jwks_url)?,
                client,
                cache: Mutex::new(Cache::default()),
            },
        ))
    }

    fn with_keys(config: &OidcConfig, keys: Keys) -> Self {
        let mut validation = Validation::new(Algorithm::RS256);
        validation.set_audience(&[&config.audience]);
        validation.set_issuer(&[&config.issuer]);
        validation.set_required_spec_claims(&["iss", "aud", "sub", "exp"]);
        validation.leeway = 0;
        validation.validate_nbf = true;
        let allowed_subjects = config
            .allowed_subjects
            .as_ref()
            .map(|subjects| subjects.iter().cloned().collect());
        Self(Arc::new(Verifier {
            validation,
            allowed_subjects,
            client_id: config.client_id.clone(),
            required_scope: config.required_scope.clone(),
            keys,
        }))
    }

    #[cfg(any(test, feature = "test-support"))]
    pub(crate) fn for_test(config: &OidcConfig, jwks: &[u8]) -> Self {
        Self::with_keys(config, Keys::Fixed(parse_keys(jwks).unwrap()))
    }

    async fn authenticate(&self, headers: &HeaderMap) -> Result<Identity> {
        let mut values = headers.get_all(header::AUTHORIZATION).iter();
        let raw = values
            .next()
            .and_then(|v| v.to_str().ok())
            .ok_or(ApiError::Unauthorized)?;
        if values.next().is_some() || raw.len() > MAX_TOKEN_BYTES {
            return Err(ApiError::Unauthorized);
        }
        let (scheme, token) = raw.split_once(' ').ok_or(ApiError::Unauthorized)?;
        if !scheme.eq_ignore_ascii_case("bearer")
            || token.is_empty()
            || token.bytes().any(|c| c.is_ascii_whitespace())
        {
            return Err(ApiError::Unauthorized);
        }
        let header = decode_header(token).map_err(|_| ApiError::Unauthorized)?;
        // AuthKit session tokens do not promise an access-specific typ. Use the
        // dedicated issuer/resource and signed application and session claims.
        if header.alg != Algorithm::RS256
            || header.typ.as_deref().is_some_and(|t| {
                !["at+jwt", "application/at+jwt", "JWT"]
                    .iter()
                    .any(|allowed| t.eq_ignore_ascii_case(allowed))
            })
        {
            return Err(ApiError::Unauthorized);
        }
        let kid = header
            .kid
            .filter(|kid| valid_identifier(kid))
            .ok_or(ApiError::Unauthorized)?;
        let key = self.0.keys.get(&kid).await?;
        let claims = decode::<Claims>(token, &key, &self.0.validation)
            .map_err(|_| ApiError::Unauthorized)?
            .claims;
        if claims.client_id != self.0.client_id
            || claims.sub_profile.as_deref() == Some("ai_agent")
            || !valid_subject(&claims.sub)
        {
            return Err(ApiError::Unauthorized);
        }
        let identity = Identity {
            sub: claims.sub,
            sid: claims.sid,
            exp: claims.exp,
        };
        if identity.is_expired() || !valid_identifier(&identity.sid) {
            return Err(ApiError::Unauthorized);
        }
        if self.0.required_scope.as_deref().is_some_and(|required| {
            !claims
                .scope
                .as_deref()
                .is_some_and(|scopes| scopes.split(' ').any(|scope| scope == required))
        }) {
            return Err(ApiError::Forbidden("missing required sync scope"));
        }
        if self
            .0
            .allowed_subjects
            .as_ref()
            .is_some_and(|subjects| !subjects.contains(&identity.sub))
        {
            return Err(ApiError::Forbidden("subject is not provisioned for sync"));
        }
        Ok(identity)
    }
}

impl Keys {
    async fn get(&self, kid: &str) -> Result<Arc<DecodingKey>> {
        match self {
            Self::Remote { url, client, cache } => {
                let mut cache = cache.lock().await;
                if cache.loaded.is_some_and(|t| t.elapsed() < KEY_TTL)
                    && let Some(key) = cache.keys.get(kid)
                {
                    return Ok(key.clone());
                }
                if !cache
                    .attempted
                    .is_some_and(|t| t.elapsed() < MIN_FETCH_INTERVAL)
                {
                    cache.attempted = Some(Instant::now());
                    if let Ok(keys) = fetch_keys(client, url).await {
                        cache.keys = keys;
                        cache.loaded = Some(Instant::now());
                    } else {
                        // Retain still-fresh keys on an unsuccessful early refresh.
                        eprintln!("OIDC signing keys could not be refreshed");
                    }
                }
                if !cache.loaded.is_some_and(|t| t.elapsed() < KEY_TTL) {
                    return Err(ApiError::AuthUnavailable);
                }
                cache.keys.get(kid).cloned().ok_or(ApiError::Unauthorized)
            }
            #[cfg(any(test, feature = "test-support"))]
            Self::Fixed(keys) => keys.get(kid).cloned().ok_or(ApiError::Unauthorized),
        }
    }
}

async fn fetch_keys(client: &Client, url: &Url) -> std::result::Result<KeySet, ()> {
    let mut response = client.get(url.clone()).send().await.map_err(|_| ())?;
    if !response.status().is_success()
        || response
            .content_length()
            .is_some_and(|len| len > MAX_JWKS_BYTES as u64)
    {
        return Err(());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| ())? {
        if bytes.len() + chunk.len() > MAX_JWKS_BYTES {
            return Err(());
        }
        bytes.extend_from_slice(&chunk);
    }
    parse_keys(&bytes)
}

fn parse_keys(bytes: &[u8]) -> std::result::Result<KeySet, ()> {
    let set: JwkSet = serde_json::from_slice(bytes).map_err(|_| ())?;
    let mut keys = KeySet::new();
    for key in set.keys {
        let common = &key.common;
        if !matches!(key.algorithm, AlgorithmParameters::RSA(_))
            || common
                .public_key_use
                .as_ref()
                .is_some_and(|usage| *usage != PublicKeyUse::Signature)
            || common
                .key_algorithm
                .is_some_and(|alg| alg != KeyAlgorithm::RS256)
            || common
                .key_operations
                .as_ref()
                .is_some_and(|ops| !ops.contains(&KeyOperations::Verify))
        {
            continue;
        }
        let Some(kid) = common.key_id.as_ref().filter(|kid| valid_identifier(kid)) else {
            continue;
        };
        let decoding = DecodingKey::from_jwk(&key).map_err(|_| ())?;
        if keys.insert(kid.clone(), Arc::new(decoding)).is_some() {
            return Err(());
        }
    }
    if keys.is_empty() {
        return Err(());
    }
    Ok(keys)
}

pub(crate) async fn require_bearer(
    State(oidc): State<Oidc>,
    mut req: Request,
    next: Next,
) -> Result<Response> {
    let identity = oidc.authenticate(req.headers()).await?;
    req.extensions_mut().insert(identity);
    Ok(next.run(req).await)
}

pub(crate) async fn no_store(req: Request, next: Next) -> Response {
    let mut response = next.run(req).await;
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    response
}

#[cfg(test)]
mod attachment_tests;
#[cfg(test)]
mod backup_restore_tests;
#[cfg(test)]
mod path_tests;
#[cfg(test)]
mod tests;
