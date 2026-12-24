use std::{env, error::Error, net::Ipv4Addr, path::PathBuf};

#[tokio::main]
async fn main() -> Result<(), Box<dyn Error>> {
    let app = match env::var("SYNC_MODE").as_deref() {
        Ok("v2") => {
            let path =
                PathBuf::from(env::var_os("SYNC_DB").ok_or("SYNC_DB is required in v2 mode")?);
            writeback_sync_server::open_v2(
                path,
                writeback_sync_server::OidcConfig {
                    issuer: env::var("SYNC_OIDC_ISSUER")?,
                    audience: env::var("SYNC_OIDC_AUDIENCE")?,
                    jwks_url: env::var("SYNC_OIDC_JWKS_URL")?,
                    client_id: env::var("SYNC_OIDC_CLIENT_ID")?,
                    required_scope: match env::var("SYNC_OIDC_REQUIRED_SCOPE") {
                        Ok(scope) => Some(scope),
                        Err(env::VarError::NotPresent) => None,
                        Err(error) => return Err(error.into()),
                    },
                    allowed_subjects: match env::var("SYNC_OIDC_ALLOWED_SUBJECTS")?.as_str() {
                        "*" => None,
                        subjects => Some(
                            subjects
                                .split(',')
                                .map(str::trim)
                                .map(str::to_owned)
                                .collect(),
                        ),
                    },
                },
            )?
        }
        Ok("preview") | Err(env::VarError::NotPresent) => {
            let path = env::var_os("SYNC_DB")
                .map_or_else(|| PathBuf::from("sync-dev.sqlite3"), Into::into);
            writeback_sync_server::open(path)?
        }
        _ => return Err("SYNC_MODE must be preview or v2".into()),
    };
    let port = env::var("SYNC_PORT").map_or(Ok(3091), |value| value.parse::<u16>())?;
    let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await?;
    eprintln!(
        "Writeback sync backend listening on http://{}",
        listener.local_addr()?
    );
    axum::serve(listener, app).await?;
    Ok(())
}
