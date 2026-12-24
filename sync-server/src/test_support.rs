//! The real authenticated router with a synthetic signing key, for client tests.
use std::path::Path;

use axum::Router;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use jsonwebtoken::{Algorithm, EncodingKey, Header, encode, get_current_timestamp};

use crate::{OidcConfig, auth::Oidc, v2::open_with_oidc};

/// Open a v2 journal and return its router with a bearer token valid for an hour.
pub fn open(path: &Path) -> (Router, String) {
    let config = OidcConfig {
        issuer: "https://identity.invalid/user_management/client_example".into(),
        audience: "https://sync.invalid".into(),
        jwks_url: "https://identity.invalid/jwks".into(),
        client_id: "client_desktop".into(),
        required_scope: None,
        allowed_subjects: None,
    };
    let now = get_current_timestamp();
    let claims = serde_json::json!({
        "iss": config.issuer, "aud": config.audience, "exp": now + 3600, "sub": "user_test",
        "sid": "session_test", "client_id": config.client_id, "auth_time": now,
    });
    let mut header = Header::new(Algorithm::RS256);
    header.kid = Some("fixture".into());
    let key = STANDARD
        .decode(include_str!("auth/test_signing_key.b64").trim())
        .unwrap();
    let token = encode(&header, &claims, &EncodingKey::from_rsa_der(&key)).unwrap();
    let oidc = Oidc::for_test(&config, include_bytes!("auth/test_jwks.json"));
    (open_with_oidc(path, &config.issuer, oidc).unwrap(), token)
}
