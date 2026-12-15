//! OS-backed credentials for HTTP completion providers. Secrets are never returned over IPC.

use serde::Deserialize;
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

const MAX_WORKSPACE_BYTES: usize = 32 * 1024;
const MAX_PROVIDER_BYTES: usize = 64;
const MAX_ENDPOINT_BYTES: usize = 4096;
// Windows Credential Manager accepts a blob of at most 5 * 512 bytes.
const MAX_KEY_BYTES: usize = 2560;
const INVALID_BINDING: &str =
    "Select a workspace and a valid AI provider endpoint before managing its key.";
const INVALID_KEY: &str = "Enter a valid API key (up to 2560 printable ASCII bytes).";
const UNAVAILABLE: &str = "Secure credential storage is unavailable. Unlock your system credential store or use a key for this session.";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AiKeyBinding {
    pub(crate) workspace: String,
    pub(crate) provider: String,
    pub(crate) endpoint: String,
}

impl AiKeyBinding {
    fn account(&self) -> Result<String, String> {
        if self.workspace.len() > MAX_WORKSPACE_BYTES
            || self.provider.len() > MAX_PROVIDER_BYTES
            || self.endpoint.len() > MAX_ENDPOINT_BYTES
            || self.workspace.trim().is_empty()
            || self.provider.trim().is_empty()
            || [&self.workspace, &self.provider, &self.endpoint]
                .into_iter()
                .any(|field| field.chars().any(char::is_control))
        {
            return Err(INVALID_BINDING.into());
        }

        // Use the exact binding passed by settings and completion, including an
        // empty endpoint for provider defaults. Length prefixes prevent boundary
        // collisions without including paths, endpoints or provider IDs in metadata.
        let mut hash = Sha256::new();
        hash.update(b"dev.felixb.writeback/ai-key/v1\0");
        for field in [&self.workspace, &self.provider, &self.endpoint] {
            hash.update((field.len() as u64).to_be_bytes());
            hash.update(field.as_bytes());
        }
        Ok(format!("{:x}", hash.finalize()))
    }
}

fn valid_key(key: &str) -> bool {
    key.len() <= MAX_KEY_BYTES
        && !key.trim().is_empty()
        && key.bytes().all(|byte| matches!(byte, b' '..=b'~'))
}

enum Operation {
    Get,
    Save(Zeroizing<String>),
    Remove,
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
mod vault {
    use super::{valid_key, Operation, UNAVAILABLE};
    use std::sync::Mutex;
    use zeroize::Zeroize;

    const SERVICE: &str = "dev.felixb.writeback.ai-key";
    const INVALID_SAVED_KEY: &str = "The saved API key is invalid. Replace it in AI settings.";
    const AMBIGUOUS_KEY: &str = "The system credential store has duplicate entries for this AI key. Remove them there before saving a replacement, or use a key for this session.";
    // Avoid racing edits and requests to OS services that do not serialize calls reliably.
    static VAULT: Mutex<()> = Mutex::new(());

    fn entry(account: &str) -> keyring::Result<keyring::Entry> {
        // Construct a specific native credential instead of letting keyring
        // select a backend (its default can be a nonpersistent mock).
        #[cfg(target_os = "macos")]
        let credential = keyring::macos::MacCredential::new_with_target(None, SERVICE, account)?;
        #[cfg(target_os = "windows")]
        let credential = keyring::windows::WinCredential::new_with_target(None, SERVICE, account)?;
        #[cfg(target_os = "linux")]
        let credential = {
            let mut item =
                keyring::secret_service::SsCredential::new_with_target(None, SERVICE, account)?;
            item.label = format!("Writeback AI provider key ({})", &account[..12]);
            item
        };
        Ok(keyring::Entry::new_with_credential(Box::new(credential)))
    }

    fn storage_error(error: keyring::Error) -> String {
        // Do not display or log platform errors: those may include raw values.
        match error {
            keyring::Error::Ambiguous(_) => AMBIGUOUS_KEY,
            _ => UNAVAILABLE,
        }
        .into()
    }

    fn optional<T>(result: keyring::Result<T>) -> Result<Option<T>, String> {
        match result {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(storage_error(error)),
        }
    }

    fn decode_key(bytes: Vec<u8>) -> Result<String, String> {
        match String::from_utf8(bytes) {
            Ok(key) if valid_key(&key) => Ok(key),
            Ok(mut key) => {
                key.zeroize();
                Err(INVALID_SAVED_KEY.into())
            }
            Err(error) => {
                error.into_bytes().zeroize();
                Err(INVALID_SAVED_KEY.into())
            }
        }
    }

    fn execute(entry: &keyring::Entry, op: Operation) -> Result<Option<String>, String> {
        match op {
            Operation::Get => optional(entry.get_secret())?.map(decode_key).transpose(),
            Operation::Save(key) => {
                entry.set_secret(key.as_bytes()).map_err(storage_error)?;
                Ok(None)
            }
            Operation::Remove => {
                optional(entry.delete_credential())?;
                Ok(None)
            }
        }
    }

    pub(super) async fn run(account: String, op: Operation) -> Result<Option<String>, String> {
        tauri::async_runtime::spawn_blocking(move || {
            let _guard = VAULT.lock().map_err(|_| UNAVAILABLE.to_owned())?;
            let entry = entry(&account).map_err(storage_error)?;
            execute(&entry, op)
        })
        .await
        .map_err(|_| UNAVAILABLE.to_owned())?
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use zeroize::Zeroizing;

        #[test]
        fn missing_key_is_distinct_from_unavailable_storage() {
            assert_eq!(optional::<()>(Err(keyring::Error::NoEntry)), Ok(None));
            let error = std::io::Error::other("private raw platform diagnostics");
            assert_eq!(
                optional::<()>(Err(keyring::Error::NoStorageAccess(Box::new(error)))),
                Err(UNAVAILABLE.into())
            );
            assert_eq!(
                optional::<()>(Err(keyring::Error::Ambiguous(Vec::new()))),
                Err(AMBIGUOUS_KEY.into())
            );
        }

        #[test]
        fn corrupt_saved_key_returns_only_repair_message() {
            assert_eq!(decode_key(vec![255]), Err(INVALID_SAVED_KEY.into()));
            assert_eq!(
                decode_key(b"fake\nkey".to_vec()),
                Err(INVALID_SAVED_KEY.into())
            );
        }

        #[test]
        fn mock_entry_can_save_replace_read_and_remove() {
            let entry = keyring::Entry::new_with_credential(Box::new(
                keyring::mock::MockCredential::default(),
            ));
            assert_eq!(execute(&entry, Operation::Get), Ok(None));
            for fake_key in ["first fake key", "second fake key"] {
                assert_eq!(
                    execute(&entry, Operation::Save(Zeroizing::new(fake_key.into()))),
                    Ok(None)
                );
                assert_eq!(execute(&entry, Operation::Get), Ok(Some(fake_key.into())));
            }
            assert_eq!(execute(&entry, Operation::Remove), Ok(None));
            assert_eq!(execute(&entry, Operation::Remove), Ok(None));
            assert_eq!(execute(&entry, Operation::Get), Ok(None));
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
mod vault {
    use super::{Operation, UNAVAILABLE};

    pub(super) async fn run(_account: String, op: Operation) -> Result<Option<String>, String> {
        if let Operation::Save(key) = op {
            drop(key);
        }
        Err(UNAVAILABLE.into())
    }
}

/// Native-only lookup for the HTTP completion request. No saved key is `Ok(None)`.
pub(crate) async fn get(binding: AiKeyBinding) -> Result<Option<String>, String> {
    vault::run(binding.account()?, Operation::Get).await
}

#[tauri::command]
pub(crate) async fn ai_key_status(
    window: tauri::WebviewWindow,
    binding: AiKeyBinding,
) -> Result<bool, String> {
    crate::verify_ai_credential_scope(&window, &binding.workspace)?;
    Ok(get(binding).await?.map(Zeroizing::new).is_some())
}

#[tauri::command]
pub(crate) async fn ai_key_save(
    window: tauri::WebviewWindow,
    binding: AiKeyBinding,
    api_key: String,
) -> Result<(), String> {
    let key = Zeroizing::new(api_key);
    crate::verify_ai_credential_scope(&window, &binding.workspace)?;
    if !valid_key(&key) {
        return Err(INVALID_KEY.into());
    }
    vault::run(binding.account()?, Operation::Save(key))
        .await
        .map(drop)
}

#[tauri::command]
pub(crate) async fn ai_key_remove(
    window: tauri::WebviewWindow,
    binding: AiKeyBinding,
) -> Result<(), String> {
    crate::verify_ai_credential_scope(&window, &binding.workspace)?;
    vault::run(binding.account()?, Operation::Remove)
        .await
        .map(drop)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn binding(workspace: &str, provider: &str, endpoint: &str) -> AiKeyBinding {
        AiKeyBinding {
            workspace: workspace.into(),
            provider: provider.into(),
            endpoint: endpoint.into(),
        }
    }

    #[test]
    fn account_id_is_stable_and_scoped_to_each_field() {
        let base = binding("/private/vault", "openai", "https://example.test/api");
        let id = base.account().unwrap();
        assert_eq!(
            id,
            "c42436c41e7d0c916cc628bdbf9e5c8eb9bde97029f4d4f9e315f4d1b9b6c813"
        );
        for changed in [
            binding("/private/other", "openai", "https://example.test/api"),
            binding("/private/vault", "llama", "https://example.test/api"),
            binding("/private/vault", "openai", "https://example.test/api/"),
            binding("/private/vault", "openai", ""),
        ] {
            assert_ne!(id, changed.account().unwrap());
        }
        assert_ne!(
            binding("/abc", "de", "f").account().unwrap(),
            binding("/ab", "cd", "ef").account().unwrap()
        );
    }

    #[test]
    fn rejects_bad_bindings_and_keys_without_contacting_vault() {
        assert!(binding("/vault", "openai", "").account().is_ok());
        for bad in [
            binding("", "openai", ""),
            binding("/vault", "", ""),
            binding("/vault\0", "openai", ""),
            binding(&"x".repeat(MAX_WORKSPACE_BYTES + 1), "openai", ""),
            binding("/vault", &"x".repeat(MAX_PROVIDER_BYTES + 1), ""),
            binding("/vault", "openai", &"x".repeat(MAX_ENDPOINT_BYTES + 1)),
        ] {
            assert_eq!(bad.account(), Err(INVALID_BINDING.into()));
        }
        assert!(valid_key(&"x".repeat(MAX_KEY_BYTES)));
        assert!(!valid_key(&"x".repeat(MAX_KEY_BYTES + 1)));
        for bad in ["", " ", "fake\nkey", "fake\0key", "fake-key-é"] {
            assert!(!valid_key(bad));
        }
    }
}
