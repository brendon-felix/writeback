//! Native consent for sending note context, kept separate from connection tests.

use crate::Result;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read};
use std::net::IpAddr;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{Manager, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use uuid::Uuid;

const STORE_ERROR: &str = "Could not read or update native AI permissions.";
const NOTE_REQUIRED: &str =
    "Allow this destination in AI Completion settings before sending note text.";
const TEST_REQUIRED: &str = "Allow this destination before running a connection test.";
const TEST_LIFETIME: Duration = Duration::from_secs(60);
const MAX_RECORD_BYTES: u64 = 8192;

// A prompt cannot take the store lock: Off must be able to revoke consent even
// while a confirmation is open. The record revision detects concurrent changes.
static PROMPT: Mutex<()> = Mutex::new(());
static TEST_GRANT: Mutex<Option<TestGrant>> = Mutex::new(None);

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
struct Destination {
    provider: String,
    endpoint: String,
}

impl Destination {
    fn parse(provider: &str, endpoint: &str) -> Result<Self> {
        if provider == "copilot" {
            if !endpoint.is_empty() {
                return Err("GitHub Copilot does not accept a custom AI endpoint.".into());
            }
            return Ok(Self {
                provider: provider.into(),
                endpoint: String::new(),
            });
        }
        let default = match provider {
            "openai" => "https://api.openai.com",
            "anthropic" => "https://api.anthropic.com",
            "google" => "https://generativelanguage.googleapis.com",
            "ollama" => "http://127.0.0.1:11434",
            "llama" => "http://127.0.0.1:8080",
            _ => return Err("Unsupported AI completion provider.".into()),
        };
        let invalid = "Use a valid HTTPS AI endpoint, or HTTP on localhost, without credentials, a query, or a fragment.";
        if endpoint.len() > 1024 || endpoint.chars().any(|c| c.is_control() || c == '\\') {
            return Err(invalid.into());
        }
        let endpoint = endpoint.trim();
        let url = Url::parse(if endpoint.is_empty() {
            default
        } else {
            endpoint
        })
        .map_err(|_| invalid.to_string())?;
        let host = url.host_str().ok_or(invalid)?;
        let loopback = host == "localhost"
            || host
                .trim_matches(['[', ']'])
                .parse::<IpAddr>()
                .is_ok_and(|addr| addr.is_loopback());
        if !(url.scheme() == "https" || url.scheme() == "http" && loopback)
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || url.as_str().len() > 1024
            || !url.as_str().bytes().all(|byte| byte.is_ascii_graphic())
        {
            return Err(invalid.into());
        }
        Ok(Self {
            provider: provider.into(),
            endpoint: url.into(),
        })
    }
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Record {
    scope: String,
    revision: [u8; 16],
    note: Option<Destination>,
}

#[derive(PartialEq, Eq)]
struct Scope {
    dir: PathBuf,
    key: String,
}

impl Scope {
    fn checked(window: &WebviewWindow, workspace: &str) -> Result<Self> {
        crate::verify_ai_credential_scope(window, workspace)?;
        let key = crate::with_workspace(&window.state::<crate::Desktop>(), |current| {
            if current.ai_credential_scope() != workspace {
                return Err("The workspace changed. Try again in AI Completion settings.".into());
            }
            // Folder selections already hold canonical paths. Use their exact
            // bytes rather than the lossy path string passed over IPC.
            let mut hash = Sha256::new();
            if let Some(root) = current.folder() {
                hash.update(b"folder:");
                hash.update(root.as_os_str().as_encoded_bytes());
            } else {
                match workspace {
                    "preview" => hash.update(b"preview"),
                    "none" => hash.update(b"local-files"),
                    _ => return Err("Unknown AI workspace scope.".into()),
                }
            }
            Ok(format!("{:x}", hash.finalize()))
        })?;
        let dir = window
            .path()
            .app_local_data_dir()
            .map_err(|_| STORE_ERROR)?
            .join("ai-consent-v1");
        Ok(Self { dir, key })
    }

    fn path(&self) -> PathBuf {
        self.dir.join(format!("{}.json", self.key))
    }

    fn read(&self) -> Result<Option<Record>> {
        let path = self.path();
        match fs::symlink_metadata(&path) {
            Ok(metadata) if metadata.is_file() => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            _ => return Err(STORE_ERROR.into()),
        }
        let mut bytes = Vec::new();
        File::open(path)
            .and_then(|file| file.take(MAX_RECORD_BYTES + 1).read_to_end(&mut bytes))
            .map_err(|_| STORE_ERROR)?;
        if bytes.len() as u64 > MAX_RECORD_BYTES {
            return Err(STORE_ERROR.into());
        }
        let record: Record = serde_json::from_slice(&bytes).map_err(|_| STORE_ERROR)?;
        if record.scope != self.key
            || record.note.as_ref().is_some_and(|note| {
                Destination::parse(&note.provider, &note.endpoint).as_ref() != Ok(note)
            })
        {
            return Err(STORE_ERROR.into());
        }
        Ok(Some(record))
    }

    fn note_allowed(&self, destination: &Destination) -> Result<bool> {
        Ok(self.read()?.and_then(|record| record.note).as_ref() == Some(destination))
    }

    fn write_note(
        &self,
        note: Option<Destination>,
        expected: Option<[u8; 16]>,
        recheck_scope: impl FnOnce() -> Result<()>,
    ) -> Result<()> {
        fs::create_dir_all(&self.dir).map_err(|_| STORE_ERROR)?;
        // A separate stable lock file serializes changes across processes; the
        // record itself is atomically replaced, never edited in place.
        let lock = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(self.dir.join("write.lock"))
            .map_err(|_| STORE_ERROR)?;
        lock.lock().map_err(|_| STORE_ERROR)?;
        recheck_scope()?;
        if note.is_some() && self.read()?.map(|record| record.revision) != expected {
            return Err("AI permissions changed. Try again in AI Completion settings.".into());
        }
        let mut temp = tempfile::NamedTempFile::new_in(&self.dir).map_err(|_| STORE_ERROR)?;
        serde_json::to_writer(
            temp.as_file_mut(),
            &Record {
                scope: self.key.clone(),
                revision: *Uuid::new_v4().as_bytes(),
                note,
            },
        )
        .map_err(|_| STORE_ERROR)?;
        temp.as_file().sync_all().map_err(|_| STORE_ERROR)?;
        temp.persist(self.path()).map_err(|_| STORE_ERROR)?;
        #[cfg(unix)]
        File::open(&self.dir)
            .and_then(|dir| dir.sync_all())
            .map_err(|_| STORE_ERROR)?;
        Ok(())
    }

    fn recheck(&self, window: &WebviewWindow, workspace: &str) -> Result<()> {
        if *self != Self::checked(window, workspace)? {
            return Err("The workspace changed. Try again in AI Completion settings.".into());
        }
        Ok(())
    }
}

struct TestGrant {
    scope: Scope,
    destination: Destination,
    issued: Instant,
}

fn consume_test_grant(
    slot: &mut Option<TestGrant>,
    scope: &Scope,
    destination: &Destination,
    now: Instant,
) -> bool {
    if slot.as_ref().is_some_and(|grant| {
        now.checked_duration_since(grant.issued)
            .is_some_and(|age| age < TEST_LIFETIME)
            && grant.scope == *scope
            && grant.destination == *destination
    }) {
        slot.take();
        true
    } else {
        false
    }
}

fn confirm(window: &WebviewWindow, destination: &Destination, note: bool) -> Result<()> {
    let (title, message) = if note {
        (
            "Allow AI Completion?",
            "Allow Writeback to send text near your cursor in this workspace to the following AI destination when generating suggestions?",
        )
    } else {
        (
            "Allow AI connection test?",
            "Connect to the following AI destination once using a fixed test message and any configured API key? This does not allow sending note text.",
        )
    };
    let destination = if destination.provider == "copilot" {
        "GitHub Copilot (official language server)".into()
    } else {
        format!("{}\n{}", destination.provider, destination.endpoint)
    };
    let dialog = window
        .dialog()
        .message(format!("{message}\n\n{destination}"))
        .title(title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::YesNo);
    #[cfg(desktop)]
    let dialog = dialog.parent(window);
    if !dialog.blocking_show() {
        return Err("AI permission was not granted.".into());
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn ai_configure(
    window: WebviewWindow,
    workspace: String,
    provider: String,
    endpoint: String,
    enabled: bool,
) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let scope = Scope::checked(&window, &workspace)?;
        let recheck = || scope.recheck(&window, &workspace);
        if !enabled {
            return scope.write_note(None, None, recheck);
        }
        let destination = Destination::parse(&provider, &endpoint)?;
        if scope.note_allowed(&destination)? {
            return recheck();
        }
        let _prompt = PROMPT
            .try_lock()
            .map_err(|_| "An AI confirmation is already open.")?;
        let current = scope.read()?;
        if current.as_ref().and_then(|r| r.note.as_ref()) == Some(&destination) {
            return recheck();
        }
        recheck()?;
        confirm(&window, &destination, true)?;
        scope.write_note(Some(destination), current.map(|r| r.revision), recheck)
    })
    .await
    .map_err(|_| STORE_ERROR)?
}

#[tauri::command]
pub(crate) async fn ai_allow_test(
    window: WebviewWindow,
    workspace: String,
    provider: String,
    endpoint: String,
) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let scope = Scope::checked(&window, &workspace)?;
        let destination = Destination::parse(&provider, &endpoint)?;
        if scope.note_allowed(&destination)? {
            return scope.recheck(&window, &workspace);
        }
        let _prompt = PROMPT
            .try_lock()
            .map_err(|_| "An AI confirmation is already open.")?;
        if scope.note_allowed(&destination)? {
            return scope.recheck(&window, &workspace);
        }
        scope.recheck(&window, &workspace)?;
        confirm(&window, &destination, false)?;
        scope.recheck(&window, &workspace)?;
        *TEST_GRANT.lock().map_err(|_| STORE_ERROR)? = Some(TestGrant {
            scope,
            destination,
            issued: Instant::now(),
        });
        Ok(())
    })
    .await
    .map_err(|_| STORE_ERROR)?
}

pub(crate) fn verify_note(
    window: &WebviewWindow,
    workspace: &str,
    provider: &str,
    endpoint: &str,
) -> Result<()> {
    let scope = Scope::checked(window, workspace)?;
    let destination = Destination::parse(provider, endpoint)?;
    if !scope.note_allowed(&destination)? {
        return Err(NOTE_REQUIRED.into());
    }
    scope.recheck(window, workspace)
}

pub(crate) fn verify_test(
    window: &WebviewWindow,
    workspace: &str,
    provider: &str,
    endpoint: &str,
) -> Result<()> {
    let scope = Scope::checked(window, workspace)?;
    let destination = Destination::parse(provider, endpoint)?;
    let mut slot = TEST_GRANT.lock().map_err(|_| STORE_ERROR)?;
    scope.recheck(window, workspace)?;
    if consume_test_grant(&mut slot, &scope, &destination, Instant::now())
        || scope.note_allowed(&destination)?
    {
        return Ok(());
    }
    Err(TEST_REQUIRED.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scope(dir: &tempfile::TempDir, key: &str) -> Scope {
        Scope {
            dir: dir.path().to_owned(),
            key: key.into(),
        }
    }

    #[test]
    fn endpoint_is_canonical_and_safe_to_display() {
        let default = Destination::parse("openai", "").unwrap();
        assert_eq!(
            default,
            Destination::parse("openai", "https://API.OPENAI.COM:443").unwrap()
        );
        assert_ne!(
            default,
            Destination::parse("openai", "https://api.openai.com/proxy").unwrap()
        );
        assert_ne!(
            default,
            Destination::parse("anthropic", &default.endpoint).unwrap()
        );
        assert!(Destination::parse("copilot", "").is_ok());
        assert!(Destination::parse("copilot", "https://example.com").is_err());
        assert!(Destination::parse("ollama", "http://[::1]:11434").is_ok());
        for endpoint in [
            "https://good.example\n.evil.example",
            "https://good.example\\@evil.example",
            "https://good.example@evil.example",
            "https://good.example/?secret=1",
            "https://good.example/#hidden",
            "http://good.example/",
            "file:///etc/hosts",
        ] {
            assert!(
                Destination::parse("openai", endpoint).is_err(),
                "{endpoint:?}"
            );
        }
    }

    #[test]
    fn only_current_destination_is_persisted_per_workspace() {
        let dir = tempfile::tempdir().unwrap();
        let one = scope(&dir, "one");
        let two = scope(&dir, "two");
        let a = Destination::parse("openai", "").unwrap();
        let b = Destination::parse("openai", "https://example.com/v1").unwrap();
        assert!(!one.note_allowed(&a).unwrap());
        one.write_note(Some(a.clone()), None, || Ok(())).unwrap();
        let reloaded = scope(&dir, "one");
        assert!(reloaded.note_allowed(&a).unwrap());
        assert!(!two.note_allowed(&a).unwrap());
        let revision = reloaded.read().unwrap().map(|record| record.revision);
        reloaded
            .write_note(Some(b.clone()), revision, || Ok(()))
            .unwrap();
        assert!(!one.note_allowed(&a).unwrap());
        assert!(one.note_allowed(&b).unwrap());
        one.write_note(None, None, || Ok(())).unwrap();
        assert!(!reloaded.note_allowed(&b).unwrap());
    }

    #[test]
    fn off_invalidates_a_pending_first_approval() {
        let dir = tempfile::tempdir().unwrap();
        let scope = scope(&dir, "one");
        let approved_later = Destination::parse("openai", "").unwrap();
        assert!(scope.read().unwrap().is_none());
        scope.write_note(None, None, || Ok(())).unwrap();
        assert!(scope
            .write_note(Some(approved_later.clone()), None, || Ok(()))
            .is_err());
        assert!(!scope.note_allowed(&approved_later).unwrap());
    }

    #[test]
    fn concurrent_approvals_cannot_both_replace_the_same_revision() {
        let dir = tempfile::tempdir().unwrap();
        let scope = scope(&dir, "one");
        let a = Destination::parse("openai", "").unwrap();
        let b = Destination::parse("openai", "https://example.com").unwrap();
        let barrier = std::sync::Barrier::new(2);
        let approve = |destination: &Destination| {
            barrier.wait();
            scope.write_note(Some(destination.clone()), None, || Ok(()))
        };
        std::thread::scope(|thread| {
            let first = thread.spawn(|| approve(&a));
            let second = thread.spawn(|| approve(&b));
            assert_ne!(
                first.join().unwrap().is_ok(),
                second.join().unwrap().is_ok()
            );
        });
        assert_ne!(
            scope.note_allowed(&a).unwrap(),
            scope.note_allowed(&b).unwrap()
        );
    }

    #[test]
    fn a_record_for_the_wrong_scope_fails_closed() {
        let dir = tempfile::tempdir().unwrap();
        let one = scope(&dir, "one");
        let two = scope(&dir, "two");
        let a = Destination::parse("openai", "").unwrap();
        one.write_note(Some(a.clone()), None, || Ok(())).unwrap();
        fs::copy(one.path(), two.path()).unwrap();
        assert!(two.note_allowed(&a).is_err());
        two.write_note(None, None, || Ok(())).unwrap();
        assert!(!two.note_allowed(&a).unwrap());
    }

    #[test]
    fn test_permission_is_scoped_single_use_and_never_grants_note_access() {
        let dir = tempfile::tempdir().unwrap();
        let one = scope(&dir, "one");
        let two = scope(&dir, "two");
        let a = Destination::parse("openai", "").unwrap();
        let b = Destination::parse("openai", "https://example.com").unwrap();
        let now = Instant::now();
        let mut slot = Some(TestGrant {
            scope: scope(&dir, "one"),
            destination: a.clone(),
            issued: now,
        });
        assert!(!one.note_allowed(&a).unwrap());
        assert!(!consume_test_grant(&mut slot, &two, &a, now));
        assert!(!consume_test_grant(&mut slot, &one, &b, now));
        assert!(!consume_test_grant(
            &mut slot,
            &one,
            &a,
            now + TEST_LIFETIME
        ));
        assert!(consume_test_grant(&mut slot, &one, &a, now));
        assert!(!consume_test_grant(&mut slot, &one, &a, now));
        assert!(!one.note_allowed(&a).unwrap());
    }
}
