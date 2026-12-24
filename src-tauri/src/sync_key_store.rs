//! Native-only storage for encrypted sync vault roots. No IPC and no fallback.
//! Keychain I/O is blocking; run it off the main/async executor thread and
//! within the authenticated operation that supplied the account identity.
#![allow(dead_code)] // Not wired into enrollment or sync yet.

use reqwest::Url;
use sha2::{Digest, Sha256};
use writeback_sync_crypto::{Error, NativeKeyStore, VaultId};
use zeroize::Zeroizing;

type Result<T> = std::result::Result<T, Error>;
const UNAVAILABLE: Error = Error::KeyStoreUnavailable;

pub(crate) struct OsVaultKeyStore {
    account_scope: Sha256,
    backend: Box<dyn CredentialStore + Send + Sync>,
}

impl OsVaultKeyStore {
    /// `origin` must be the authenticated run's service origin. Use the exact
    /// issuer and subject returned by its verified `/v2/me` response, not JWT
    /// claims parsed locally, vault metadata, or input from the webview.
    pub(crate) fn for_account(origin: &str, issuer: &str, subject: &str) -> Result<Self> {
        Self::scoped(
            option_env!("WRITEBACK_SYNC_API_ORIGIN").ok_or(UNAVAILABLE)?,
            origin,
            issuer,
            subject,
            Box::new(OsCredentials),
        )
    }

    fn scoped(
        trusted_origin: &str,
        origin: &str,
        issuer: &str,
        subject: &str,
        backend: Box<dyn CredentialStore + Send + Sync>,
    ) -> Result<Self> {
        let origin = https_origin(origin).ok_or(UNAVAILABLE)?;
        if https_origin(trusted_origin).as_ref() != Some(&origin)
            || [issuer, subject].iter().any(|id| {
                id.trim().is_empty() || id.len() > 1024 || id.chars().any(char::is_control)
            })
        {
            return Err(UNAVAILABLE);
        }
        let mut account_scope = Sha256::new();
        account_scope.update(b"dev.felixb.writeback/vault-root/e2ee/v1\0");
        for field in [origin.as_str(), issuer, subject] {
            account_scope.update((field.len() as u64).to_be_bytes());
            account_scope.update(field.as_bytes());
        }
        Ok(Self {
            account_scope,
            backend,
        })
    }

    fn entry(&self, vault: VaultId) -> String {
        let mut hash = self.account_scope.clone();
        // VaultId's canonical UUID representation has fixed length.
        hash.update(vault.to_string());
        format!("{:x}", hash.finalize())
    }
}

fn https_origin(value: &str) -> Option<Url> {
    // Reject non-origin syntax before parsing (some paths normalize to `/`).
    let authority = value.strip_prefix("https://")?;
    let authority = authority.strip_suffix('/').unwrap_or(authority);
    if authority.is_empty()
        || authority.bytes().any(|b| {
            matches!(b, b'/' | b'\\' | b'@' | b'?' | b'#')
                || b.is_ascii_control()
                || b.is_ascii_whitespace()
        })
    {
        return None;
    }
    let url = Url::parse(value).ok()?;
    (url.scheme() == "https" && url.has_host() && url.path() == "/").then_some(url)
}

impl NativeKeyStore for OsVaultKeyStore {
    fn store_new(&self, vault: VaultId, root: &[u8; 32]) -> Result<()> {
        self.backend.create(&self.entry(vault), root)
    }

    fn load(&self, vault: VaultId) -> Result<Zeroizing<[u8; 32]>> {
        let bytes = self.backend.read(&self.entry(vault))?;
        if bytes.len() != 32 {
            return Err(UNAVAILABLE);
        }
        let mut root = Zeroizing::new([0; 32]);
        root.copy_from_slice(bytes.as_slice());
        Ok(root)
    }
}

trait CredentialStore {
    /// Atomic create-only write, including across cooperating app processes.
    fn create(&self, entry: &str, root: &[u8; 32]) -> Result<()>;
    fn read(&self, entry: &str) -> Result<Zeroizing<Vec<u8>>>;
}

struct OsCredentials;

#[cfg(target_os = "macos")]
mod macos {
    use super::*;
    use security_framework::os::macos::keychain::{SecKeychain, SecPreferencesDomain};

    // Separate from the account sign-in service. Scope both add and find to
    // the local user-domain keychain, not the general search list or iCloud.
    const SERVICE: &str = "dev.felixb.writeback.sync-vault-root.v1";

    fn keychain() -> Result<SecKeychain> {
        SecKeychain::default_for_domain(SecPreferencesDomain::User).map_err(|_| UNAVAILABLE)
    }

    impl CredentialStore for OsCredentials {
        fn create(&self, entry: &str, root: &[u8; 32]) -> Result<()> {
            // Same native backend library as keyring, but set_secret is an
            // upsert. Keychain itself rejects duplicate generic passwords.
            keychain()?
                .add_generic_password(SERVICE, entry, root)
                .map_err(|_| UNAVAILABLE)
        }

        fn read(&self, entry: &str) -> Result<Zeroizing<Vec<u8>>> {
            let (secret, _) = keychain()?
                .find_generic_password(SERVICE, entry)
                .map_err(|_| UNAVAILABLE)?;
            Ok(Zeroizing::new(secret.to_vec()))
        }
    }
}

// Secret Service's non-replacing writes can make duplicate items, and keyring
// on Windows writes roaming credentials. Leave both disabled until the native
// persistence and create-only contracts can be met and verified.
#[cfg(not(target_os = "macos"))]
impl CredentialStore for OsCredentials {
    fn create(&self, _: &str, _: &[u8; 32]) -> Result<()> {
        Err(UNAVAILABLE)
    }

    fn read(&self, _: &str) -> Result<Zeroizing<Vec<u8>>> {
        Err(UNAVAILABLE)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        collections::{hash_map::Entry, HashMap},
        sync::{Arc, Barrier, Mutex},
        thread,
    };
    use writeback_sync_crypto::Vault;

    const ORIGIN: &str = "https://sync.example";
    const ISSUER: &str = "https://issuer.example";
    const SUBJECT: &str = "user_123";
    type Items = HashMap<String, Zeroizing<Vec<u8>>>;

    #[derive(Clone, Default)]
    struct Mock(Arc<Mutex<Items>>);

    impl CredentialStore for Mock {
        fn create(&self, entry: &str, root: &[u8; 32]) -> Result<()> {
            match self.0.lock().unwrap().entry(entry.to_owned()) {
                Entry::Vacant(slot) => {
                    slot.insert(Zeroizing::new(root.to_vec()));
                    Ok(())
                }
                Entry::Occupied(_) => Err(UNAVAILABLE),
            }
        }

        fn read(&self, entry: &str) -> Result<Zeroizing<Vec<u8>>> {
            self.0
                .lock()
                .unwrap()
                .get(entry)
                .cloned()
                .ok_or(UNAVAILABLE)
        }
    }

    fn vault_id() -> VaultId {
        "deafbeef-0000-4000-8000-000000000001".parse().unwrap()
    }

    fn store(mock: &Mock) -> OsVaultKeyStore {
        OsVaultKeyStore::scoped(ORIGIN, ORIGIN, ISSUER, SUBJECT, Box::new(mock.clone())).unwrap()
    }

    #[test]
    fn origin_is_canonical_and_allowlisted() {
        let mock = Mock::default();
        let scoped = |origin| {
            OsVaultKeyStore::scoped(ORIGIN, origin, ISSUER, SUBJECT, Box::new(mock.clone()))
        };
        assert_eq!(
            scoped("https://SYNC.example:443/")
                .unwrap()
                .entry(vault_id()),
            store(&mock).entry(vault_id()),
        );
        for bad in [
            "http://sync.example",
            "https://other.example",
            "https://sync.example:444",
            "https://sync.example/note",
            "https://sync.example/x/..",
            "https://sync.example//",
            "https://@sync.example",
            "https://sync.example/?",
            "https://sync.example#",
            "https:\\sync.example",
        ] {
            assert!(matches!(scoped(bad), Err(UNAVAILABLE)), "accepted {bad}");
        }
    }

    #[test]
    fn credential_is_scoped_to_origin_issuer_subject_and_vault() {
        let mock = Mock::default();
        let id = vault_id();
        let original = store(&mock);
        original.store_new(id, &[31; 32]).unwrap();
        for (origin, issuer, subject) in [
            ("https://other.example", ISSUER, SUBJECT),
            (ORIGIN, "https://other-issuer.example", SUBJECT),
            (ORIGIN, ISSUER, "user_456"),
        ] {
            let other =
                OsVaultKeyStore::scoped(origin, origin, issuer, subject, Box::new(mock.clone()))
                    .unwrap();
            assert!(matches!(other.load(id), Err(UNAVAILABLE)));
        }
        let other_id = "deafbeef-0000-4000-8000-000000000002".parse().unwrap();
        assert!(matches!(original.load(other_id), Err(UNAVAILABLE)));
    }

    #[test]
    fn missing_and_malformed_roots_fail_closed() {
        let mock = Mock::default();
        let store = store(&mock);
        let id = vault_id();
        assert!(matches!(store.load(id), Err(UNAVAILABLE)));
        for len in [0, 31, 33] {
            mock.0
                .lock()
                .unwrap()
                .insert(store.entry(id), Zeroizing::new(vec![42; len]));
            assert!(matches!(store.load(id), Err(UNAVAILABLE)));
            assert!(matches!(store.store_new(id, &[31; 32]), Err(UNAVAILABLE)));
        }
    }

    #[test]
    fn racing_vault_stores_have_one_winner_and_unlock_only_it() {
        let mock = Mock::default();
        let gate = Barrier::new(2);
        let id = vault_id();
        let (first, second) = thread::scope(|scope| {
            let write = || {
                let (vault, check) = Vault::create(id).unwrap();
                let key_store = store(&mock);
                gate.wait();
                (vault.store_new(&key_store), check)
            };
            let first = scope.spawn(write);
            let second = scope.spawn(write);
            (first.join().unwrap(), second.join().unwrap())
        });
        assert_ne!(first.0.is_ok(), second.0.is_ok());
        let key_store = store(&mock);
        for (result, check) in [first, second] {
            assert_eq!(
                Vault::unlock(id, &key_store, &check).is_ok(),
                result.is_ok()
            );
        }
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn unsupported_platform_has_no_storage_fallback() {
        let store =
            OsVaultKeyStore::scoped(ORIGIN, ORIGIN, ISSUER, SUBJECT, Box::new(OsCredentials))
                .unwrap();
        assert!(matches!(store.load(vault_id()), Err(UNAVAILABLE)));
        assert!(matches!(
            store.store_new(vault_id(), &[31; 32]),
            Err(UNAVAILABLE)
        ));
    }
}
