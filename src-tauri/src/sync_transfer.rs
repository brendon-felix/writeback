//! Bounded transport for the v2 immutable chunk and staged upload endpoints.
use reqwest::{header, Method, RequestBuilder, Response, StatusCode};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::{future::Future, time::Duration};

pub(crate) const MAX_FILE: usize = 8 * 1024 * 1024;
pub(crate) const INLINE_FILE: usize = 256 * 1024;
const CHUNK: usize = 256 * 1024;
const TOTAL_HEADER: &str = "writeback-content-length";
const OCTETS: &str = "application/octet-stream";
const MAX_CONTROL: usize = 16 * 1024;

type Result<T> = std::result::Result<T, String>;

pub(crate) async fn download<F, Fut>(version_path: &str, request: &mut F) -> Result<Vec<u8>>
where
    F: FnMut(Method, String) -> Fut,
    Fut: Future<Output = Result<RequestBuilder>>,
{
    let mut total = None;
    let mut bytes = Vec::new();
    loop {
        let offset = bytes.len();
        let response =
            send(request(Method::GET, format!("{version_path}/chunks/{offset}")).await?).await?;
        require_status(&response, StatusCode::OK)?;
        let headers = response.headers();
        let mut lengths = headers.get_all(TOTAL_HEADER).iter();
        let length = lengths
            .next()
            .and_then(|value| value.to_str().ok())
            .filter(|value| !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit()))
            .and_then(|value| value.parse::<usize>().ok())
            .filter(|value| (INLINE_FILE + 1..=MAX_FILE).contains(value))
            .ok_or("Invalid attachment length in sync response.")?;
        if lengths.next().is_some()
            || total.is_some_and(|total| total != length)
            || headers
                .get(header::CONTENT_TYPE)
                .is_none_or(|value| value != OCTETS)
        {
            return Err("Inconsistent attachment chunk headers; sync paused.".into());
        }
        if total.is_none() {
            bytes.reserve_exact(length);
            total = Some(length);
        }
        let expected = (length - offset).min(CHUNK);
        let chunk = read_body(response, expected).await?;
        if chunk.len() != expected {
            return Err("Incomplete attachment chunk; sync paused.".into());
        }
        bytes.extend_from_slice(&chunk);
        if bytes.len() == length {
            return Ok(bytes);
        }
    }
}

#[derive(Serialize)]
pub(crate) struct Begin<'a> {
    pub(crate) document_id: &'a str,
    pub(crate) expected_head: Option<u64>,
    pub(crate) path: &'a str,
    pub(crate) content_length: usize,
}

#[derive(Deserialize)]
struct Progress {
    next_offset: usize,
    content_length: usize,
}

async fn progress(response: Response, length: usize, minimum: usize) -> Result<usize> {
    require_status(&response, StatusCode::OK)?;
    let p: Progress = read_control(response).await?;
    if p.content_length != length
        || !(minimum..=length).contains(&p.next_offset)
        || (p.next_offset != length && p.next_offset % CHUNK != 0)
    {
        return Err("Invalid attachment progress; the durable upload was retained.".into());
    }
    Ok(p.next_offset)
}

/// Re-send even confirmed chunks so the server validates their exact bytes.
/// Requests and responses are independently bounded to one chunk.
pub(crate) async fn stage<F, Fut>(
    upload: &str,
    begin: Begin<'_>,
    bytes: &[u8],
    request: &mut F,
) -> Result<()>
where
    F: FnMut(Method, String) -> Fut,
    Fut: Future<Output = Result<RequestBuilder>>,
{
    let length = bytes.len();
    if begin.content_length != length || !(INLINE_FILE + 1..=MAX_FILE).contains(&length) {
        return Err("Invalid durable attachment length.".into());
    }
    let start = send(request(Method::PUT, upload.to_owned()).await?.json(&begin)).await?;
    let mut minimum = progress(start, length, 0).await?;
    for (index, chunk) in bytes.chunks(CHUNK).enumerate() {
        let offset = index * CHUNK;
        let response = send(
            request(Method::PUT, format!("{upload}/chunks/{offset}"))
                .await?
                .header(header::CONTENT_TYPE, OCTETS)
                .body(chunk.to_vec()),
        )
        .await?;
        minimum = progress(response, length, minimum.max(offset + chunk.len())).await?;
    }
    Ok(())
}

/// `None` means the server has neither this staging entry nor its receipt.
pub(crate) async fn complete<T, F, Fut>(upload: &str, request: &mut F) -> Result<Option<T>>
where
    T: DeserializeOwned,
    F: FnMut(Method, String) -> Fut,
    Fut: Future<Output = Result<RequestBuilder>>,
{
    let response = send(request(Method::POST, format!("{upload}/complete")).await?).await?;
    #[derive(Deserialize)]
    struct Problem {
        error: String,
    }
    if response.status() == StatusCode::CONFLICT {
        if read_control::<Problem>(response)
            .await
            .is_ok_and(|problem| problem.error == "path_conflict")
        {
            return Err("Sync paused: attachment destination is reserved remotely; the durable upload was retained.".into());
        }
        return Err("Sync attachment request was not confirmed (HTTP 409); any pending intent was retained.".into());
    }
    if response.status() == StatusCode::NOT_FOUND {
        // Do not mistake a proxy's plain 404 for a definitive missing reservation.
        let problem: Problem = read_control(response).await?;
        if problem.error == "not_found" {
            return Ok(None);
        }
        return Err(
            "Attachment completion returned an unexpected error; the durable upload was retained."
                .into(),
        );
    }
    require_status(&response, StatusCode::CREATED)?;
    read_control(response).await.map(Some)
}

async fn send(request: RequestBuilder) -> Result<Response> {
    request
        .timeout(Duration::from_secs(30))
        .send()
        .await
        .map_err(|_| "Could not reach the sync attachment service; retry sync.".into())
}

fn require_status(response: &Response, expected: StatusCode) -> Result<()> {
    if response.status() == expected {
        return Ok(());
    }
    Err(format!(
        "Sync attachment request was not confirmed (HTTP {}); any pending intent was retained.",
        response.status().as_u16()
    ))
}

async fn read_control<T: DeserializeOwned>(response: Response) -> Result<T> {
    serde_json::from_slice(&read_body(response, MAX_CONTROL).await?)
        .map_err(|_| "Sync attachment service returned invalid JSON.".into())
}

async fn read_body(mut response: Response, limit: usize) -> Result<Vec<u8>> {
    if response
        .content_length()
        .is_some_and(|length| length > limit as u64)
    {
        return Err("Sync attachment response exceeds its size limit.".into());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Could not read the sync attachment response.")?
    {
        if chunk.len() > limit - body.len() {
            return Err("Sync attachment response exceeds its size limit.".into());
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}
