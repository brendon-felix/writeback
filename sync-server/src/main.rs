use std::{env, error::Error, net::Ipv4Addr, path::PathBuf};

#[tokio::main]
async fn main() -> Result<(), Box<dyn Error>> {
    let path = env::var_os("SYNC_DB").map_or_else(|| PathBuf::from("sync-dev.sqlite3"), Into::into);
    let port = env::var("SYNC_PORT").map_or(Ok(3091), |value| value.parse::<u16>())?;
    let app = writeback_sync_server::open(path)?;
    let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await?;
    eprintln!(
        "Synthetic sync server listening on http://{}",
        listener.local_addr()?
    );
    axum::serve(listener, app).await?;
    Ok(())
}
