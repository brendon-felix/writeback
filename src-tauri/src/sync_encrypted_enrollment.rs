//! Native encrypted enrollment transactions. No IPC, catalog, or plaintext mode.
//!
//! The integration must keep blocking journal and native credential calls off the
//! UI and async executor threads, use one authenticated run for identity
//! verification and transport, and hold an exclusive durable journal lease.
#![allow(dead_code)] // Not wired into the app yet.

use std::future::Future;

use reqwest::Url;
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use writeback_sync_crypto::{Error as CryptoError, NativeKeyStore, Vault, VaultCheck, VaultId};
use zeroize::Zeroizing;

use crate::sync_account::AuthenticatedRun;
use crate::sync_encrypted_transport::{EncryptedTransport, TransportError, VaultPut};

const VERSION: u8 = 1;

type Result<T> = std::result::Result<T, EnrollmentError>;

/// Redacted: no origin, account, UUID, check, code, or plaintext in diagnostics.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum EnrollmentError {
    InvalidAccount,
    AccountMismatch,
    Journal(JournalError),
    NoEnrollment,
    WrongPhase,
    WrongVault,
    MissingCandidateKey,
    RecoveryCodeRequired,
    CheckChanged,
    UnsupportedVersion,
    Crypto(CryptoError),
    Transport(TransportError),
}

impl From<CryptoError> for EnrollmentError {
    fn from(error: CryptoError) -> Self {
        Self::Crypto(error)
    }
}

impl From<TransportError> for EnrollmentError {
    fn from(error: TransportError) -> Self {
        Self::Transport(error)
    }
}

impl From<JournalError> for EnrollmentError {
    fn from(error: JournalError) -> Self {
        Self::Journal(error)
    }
}

#[derive(Clone, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct EnrollmentAccount {
    origin: String,
    issuer: String,
    subject: String,
}

impl EnrollmentAccount {
    /// Call only after verifying `/v2/me` on this allowlisted HTTPS run, with
    /// exactly the issuer and subject returned by that endpoint.
    pub(crate) fn from_verified(
        run: &AuthenticatedRun,
        issuer: &str,
        subject: &str,
    ) -> Result<Self> {
        Self::new(run.api_origin(), issuer, subject)
    }

    pub(crate) fn new(origin: &str, issuer: &str, subject: &str) -> Result<Self> {
        let url = Url::parse(origin).map_err(|_| EnrollmentError::InvalidAccount)?;
        if url.scheme() != "https"
            || url.origin().ascii_serialization() != origin
            || [issuer, subject].into_iter().any(|id| {
                id.trim().is_empty() || id.len() > 1024 || id.chars().any(char::is_control)
            })
        {
            return Err(EnrollmentError::InvalidAccount);
        }
        Ok(Self {
            origin: origin.into(),
            issuer: issuer.into(),
            subject: subject.into(),
        })
    }

    pub(crate) fn origin(&self) -> &str {
        &self.origin
    }

    pub(crate) fn issuer(&self) -> &str {
        &self.issuer
    }

    pub(crate) fn subject(&self) -> &str {
        &self.subject
    }
}

/// The journal contains only identity and ciphertext, never the root or code.
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct EnrollmentRecord {
    version: u8,
    account: EnrollmentAccount,
    vault: String,
    check: Vec<u8>,
    phase: Phase,
    #[serde(default)]
    replica_initialized: bool,
}

#[derive(Clone, Copy, Eq, PartialEq)]
pub(crate) enum LocalStatus {
    Creating,
    NeedsGenesis,
    Initialized,
}

#[derive(Clone, Copy, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Phase {
    CreateStaged,
    PublishPending,
    RestoreStaged,
    Ready,
    Abandoned,
}

impl EnrollmentRecord {
    fn staged(account: &EnrollmentAccount, id: VaultId, check: &VaultCheck, phase: Phase) -> Self {
        Self {
            version: VERSION,
            account: account.clone(),
            vault: id.to_string(),
            check: check.as_wire().to_vec(),
            phase,
            replica_initialized: false,
        }
    }

    pub(crate) fn local_status(&self) -> Result<LocalStatus> {
        if self.version != VERSION {
            return Err(EnrollmentError::UnsupportedVersion);
        }
        self.pinned()?;
        match (self.phase, self.replica_initialized) {
            (Phase::Ready, true) => Ok(LocalStatus::Initialized),
            (Phase::Ready, false) => Ok(LocalStatus::NeedsGenesis),
            (Phase::CreateStaged | Phase::PublishPending, false) => Ok(LocalStatus::Creating),
            _ => Err(EnrollmentError::WrongPhase),
        }
    }

    pub(crate) fn vault_id(&self) -> &str {
        &self.vault
    }

    pub(crate) fn account_matches(&self, account: &EnrollmentAccount) -> bool {
        &self.account == account
    }

    pub(crate) fn finish_genesis(&mut self) -> Result<()> {
        if self.local_status()? != LocalStatus::NeedsGenesis {
            return Err(EnrollmentError::WrongPhase);
        }
        self.replica_initialized = true;
        Ok(())
    }

    fn pinned(&self) -> Result<(VaultId, VaultCheck)> {
        Ok((
            self.vault.parse()?,
            VaultCheck::from_wire(self.check.clone())?,
        ))
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum JournalError {
    Unavailable,
    InvalidRecord,
}

/// Exclusive lease on a single local enrollment slot, including across tasks
/// and app processes. Acquire it before loading and hold it through the entire
/// operation (including async network requests). It must not be possible to
/// alias the slot under different accounts, or bypass the lease in another flow.
/// A real adapter must read from private, trusted app data, scope the lease to
/// the verified account, and return errors for corrupt/unreadable state, never
/// interpret it as absent. `commit` must atomically replace all fields and only
/// report success once durable across process and system crashes. On error the
/// old or new record may be durable; `read` must resolve that uncertainty (e.g.
/// sync a visible replacement and its directory) before returning a snapshot.
pub(crate) trait EnrollmentJournal {
    fn account(&self) -> &EnrollmentAccount;
    fn read(&mut self) -> std::result::Result<Option<EnrollmentRecord>, JournalError>;
    fn commit(&mut self, record: &EnrollmentRecord) -> std::result::Result<(), JournalError>;
}

/// The protected store and its presence probe must use the same verified scope.
/// An adapter unable to distinguish an absent entry from a locked/inaccessible
/// backend must return an error, never assert absence. In particular, do not
/// report absence if a previous ambiguous store could still become visible.
/// `NativeKeyStore::load` alone does not distinguish those cases.
pub(crate) trait EnrollmentKeyStore: NativeKeyStore {
    fn account(&self) -> &EnrollmentAccount;
    fn presence(&self, vault: VaultId) -> std::result::Result<KeyPresence, CryptoError>;
    fn can_abandon_missing_candidate(&self) -> bool {
        false
    }
}

#[derive(Clone, Copy, Eq, PartialEq)]
pub(crate) enum KeyPresence {
    Absent,
    Present,
}

/// Transport is bound to the same run that authenticated the account. PUT must
/// validate the echoed UUID/check on creation and replay and never replace them.
pub(crate) trait EnrollmentRemote {
    fn account(&self) -> &EnrollmentAccount;
    fn get_check(
        &self,
        id: VaultId,
    ) -> impl Future<Output = std::result::Result<VaultCheck, TransportError>> + Send;
    fn put_check(
        &self,
        id: VaultId,
        check: &VaultCheck,
    ) -> impl Future<Output = std::result::Result<VaultPut, TransportError>> + Send;
}

pub(crate) struct RunEnrollmentRemote<'a> {
    run: &'a AuthenticatedRun,
    account: EnrollmentAccount,
}

impl<'a> RunEnrollmentRemote<'a> {
    /// Call with the identity verified by `/v2/me` on `run`.
    pub(crate) fn from_verified(
        run: &'a AuthenticatedRun,
        issuer: &str,
        subject: &str,
    ) -> Result<Self> {
        Ok(Self {
            run,
            account: EnrollmentAccount::from_verified(run, issuer, subject)?,
        })
    }
}

impl EnrollmentRemote for RunEnrollmentRemote<'_> {
    fn account(&self) -> &EnrollmentAccount {
        &self.account
    }

    async fn get_check(&self, id: VaultId) -> std::result::Result<VaultCheck, TransportError> {
        EncryptedTransport::new(self.run, id).get_vault().await
    }

    async fn put_check(
        &self,
        id: VaultId,
        check: &VaultCheck,
    ) -> std::result::Result<VaultPut, TransportError> {
        EncryptedTransport::new(self.run, id).put_vault(check).await
    }
}

/// The vault handle becomes available only after enrollment is durably ready.
/// Keep it in the authenticated native operation, never pass it to the webview.
pub(crate) struct EnrolledVault {
    pub(crate) id: VaultId,
    pub(crate) vault: Vault,
}

/// Unlock an already-ready enrollment without provisioning or network I/O.
pub(crate) fn unlock_ready<J: EnrollmentJournal, K: EnrollmentKeyStore>(
    journal: &mut J,
    keys: &K,
) -> Result<(EnrolledVault, VaultCheck)> {
    if journal.account() != keys.account() {
        return Err(EnrollmentError::AccountMismatch);
    }
    let record = journal.read()?.ok_or(EnrollmentError::NoEnrollment)?;
    if &record.account != keys.account() {
        return Err(EnrollmentError::AccountMismatch);
    }
    if record.version != VERSION {
        return Err(EnrollmentError::UnsupportedVersion);
    }
    if record.phase != Phase::Ready {
        return Err(EnrollmentError::WrongPhase);
    }
    let (id, check) = record.pinned()?;
    let vault = Vault::unlock(id, keys, &check)?;
    Ok((EnrolledVault { id, vault }, check))
}

pub(crate) struct Enrollment<'a, J, K, R> {
    journal: &'a mut J,
    keys: &'a K,
    remote: &'a R,
}

impl<'a, J: EnrollmentJournal, K: EnrollmentKeyStore, R: EnrollmentRemote> Enrollment<'a, J, K, R> {
    pub(crate) fn new(journal: &'a mut J, keys: &'a K, remote: &'a R) -> Result<Self> {
        if journal.account() != remote.account() || keys.account() != remote.account() {
            return Err(EnrollmentError::AccountMismatch);
        }
        Ok(Self {
            journal,
            keys,
            remote,
        })
    }

    /// Explicit new-vault action. Never generates a key for an existing UUID.
    /// After interruption, use `resume` or explicitly abandon before creating.
    pub(crate) async fn create(&mut self) -> Result<EnrolledVault> {
        let abandoned = match self.read()? {
            None => None,
            Some(record) if record.phase == Phase::Abandoned => Some(record.pinned()?.0),
            Some(_) => return Err(EnrollmentError::WrongPhase),
        };
        let id = Uuid::new_v4().to_string().parse::<VaultId>()?;
        if abandoned == Some(id) {
            return Err(EnrollmentError::WrongVault);
        }
        let (vault, check) = Vault::create(id)?;
        let record =
            EnrollmentRecord::staged(self.remote.account(), id, &check, Phase::CreateStaged);
        self.journal.commit(&record)?;
        vault.store_new(self.keys)?;
        drop(vault);
        self.resume_record(record).await
    }

    /// Explicitly retire an interrupted *unpublished* create whose native entry
    /// is definitively absent. A subsequent `create` gets an unrelated fresh UUID.
    /// Not valid once publishing could have been attempted, even if the key is lost.
    pub(crate) fn abandon_missing_candidate(&mut self) -> Result<VaultId> {
        let mut record = self.read()?.ok_or(EnrollmentError::NoEnrollment)?;
        let (id, _) = record.pinned()?;
        if record.phase != Phase::CreateStaged {
            return Err(EnrollmentError::WrongPhase);
        }
        if !self.keys.can_abandon_missing_candidate()
            || self.keys.presence(id)? != KeyPresence::Absent
        {
            return Err(EnrollmentError::WrongPhase);
        }
        record.phase = Phase::Abandoned;
        self.journal.commit(&record)?;
        Ok(id)
    }

    /// `id` is the UUID selected via the authorized encrypted-vault flow.
    /// The caller must pass the code directly from trusted native input, never IPC.
    pub(crate) async fn restore(
        &mut self,
        id: VaultId,
        code: Zeroizing<String>,
    ) -> Result<EnrolledVault> {
        let prior = self.read()?;
        if let Some(record) = &prior {
            if record.phase != Phase::RestoreStaged {
                return Err(EnrollmentError::WrongPhase);
            }
            if record.pinned()?.0 != id {
                return Err(EnrollmentError::WrongVault);
            }
        }
        let received = self.remote.get_check(id).await?;
        if prior
            .as_ref()
            .is_some_and(|r| r.check != received.as_wire())
        {
            return Err(EnrollmentError::CheckChanged);
        }
        let vault = Vault::recover(id, code.as_str(), &received);
        drop(code);
        let vault = vault?;
        let record = match prior {
            Some(record) => record,
            None => {
                let record = EnrollmentRecord::staged(
                    self.remote.account(),
                    id,
                    &received,
                    Phase::RestoreStaged,
                );
                self.journal.commit(&record)?;
                record
            }
        };
        let saved = match self.unlock_if_present(id, &received)? {
            Some(saved) => saved,
            None => {
                vault.store_new(self.keys)?;
                Vault::unlock(id, self.keys, &received)?
            }
        };
        drop(vault);
        self.ready(record, id, saved)
    }

    /// Resume interrupted enrollment or unlock a ready one. Always re-read the
    /// journal (no retry based on cached state after an ambiguous failure).
    pub(crate) async fn resume(&mut self) -> Result<EnrolledVault> {
        let record = self.read()?.ok_or(EnrollmentError::NoEnrollment)?;
        self.resume_record(record).await
    }

    fn read(&mut self) -> Result<Option<EnrollmentRecord>> {
        let record = self.journal.read()?;
        if let Some(record) = &record {
            if &record.account != self.remote.account() {
                return Err(EnrollmentError::AccountMismatch);
            }
            if record.version != VERSION {
                return Err(EnrollmentError::UnsupportedVersion);
            }
            record.pinned()?;
        }
        Ok(record)
    }

    fn unlock_if_present(&self, id: VaultId, check: &VaultCheck) -> Result<Option<Vault>> {
        match Vault::unlock(id, self.keys, check) {
            Ok(vault) => Ok(Some(vault)),
            Err(CryptoError::KeyStoreUnavailable)
                if self.keys.presence(id)? == KeyPresence::Absent =>
            {
                Ok(None)
            }
            Err(error) => Err(error.into()),
        }
    }

    async fn resume_record(&mut self, mut record: EnrollmentRecord) -> Result<EnrolledVault> {
        let (id, check) = record.pinned()?;
        match record.phase {
            Phase::CreateStaged | Phase::PublishPending => {
                let vault = if record.phase == Phase::CreateStaged {
                    let vault = self
                        .unlock_if_present(id, &check)?
                        .ok_or(EnrollmentError::MissingCandidateKey)?;
                    record.phase = Phase::PublishPending;
                    self.journal.commit(&record)?;
                    vault
                } else {
                    Vault::unlock(id, self.keys, &check)?
                };
                self.remote.put_check(id, &check).await?;
                self.ready(record, id, vault)
            }
            Phase::RestoreStaged => {
                let vault = self
                    .unlock_if_present(id, &check)?
                    .ok_or(EnrollmentError::RecoveryCodeRequired)?;
                self.verify_pin(id, &check).await?;
                self.ready(record, id, vault)
            }
            Phase::Ready => {
                let vault = Vault::unlock(id, self.keys, &check)?;
                self.verify_pin(id, &check).await?;
                Ok(EnrolledVault { id, vault })
            }
            Phase::Abandoned => Err(EnrollmentError::WrongPhase),
        }
    }

    async fn verify_pin(&self, id: VaultId, pinned: &VaultCheck) -> Result<()> {
        if self.remote.get_check(id).await?.as_wire() != pinned.as_wire() {
            return Err(EnrollmentError::CheckChanged);
        }
        Ok(())
    }

    fn ready(
        &mut self,
        mut record: EnrollmentRecord,
        id: VaultId,
        vault: Vault,
    ) -> Result<EnrolledVault> {
        record.phase = Phase::Ready;
        self.journal.commit(&record)?;
        Ok(EnrolledVault { id, vault })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        cell::{Cell, RefCell},
        collections::HashMap,
        sync::Mutex,
    };

    struct Journal {
        account: EnrollmentAccount,
        // Serialize on every commit so retries exercise the journal representation.
        durable: Option<Vec<u8>>,
        fail: Option<(Phase, bool)>,
    }

    impl EnrollmentJournal for Journal {
        fn account(&self) -> &EnrollmentAccount {
            &self.account
        }

        fn read(&mut self) -> std::result::Result<Option<EnrollmentRecord>, JournalError> {
            self.durable
                .as_deref()
                .map(serde_json::from_slice)
                .transpose()
                .map_err(|_| JournalError::InvalidRecord)
        }

        fn commit(&mut self, record: &EnrollmentRecord) -> std::result::Result<(), JournalError> {
            let failure = self.fail.filter(|(phase, _)| *phase == record.phase);
            if failure.is_some() {
                self.fail = None;
            }
            if failure != Some((record.phase, false)) {
                self.durable = Some(serde_json::to_vec(record).unwrap());
            }
            if failure.is_some() {
                Err(JournalError::Unavailable)
            } else {
                Ok(())
            }
        }
    }

    #[derive(Clone, Copy)]
    enum KeyFault {
        BeforeWrite,
        AfterWrite,
    }

    struct Keys {
        account: EnrollmentAccount,
        roots: RefCell<HashMap<VaultId, Zeroizing<[u8; 32]>>>,
        fail_store: Cell<Option<KeyFault>>,
        unavailable: Cell<bool>,
        stores: Cell<usize>,
    }

    impl NativeKeyStore for Keys {
        fn store_new(&self, id: VaultId, root: &[u8; 32]) -> std::result::Result<(), CryptoError> {
            self.stores.set(self.stores.get() + 1);
            let fault = self.fail_store.take();
            if self.unavailable.get() || matches!(fault, Some(KeyFault::BeforeWrite)) {
                return Err(CryptoError::KeyStoreUnavailable);
            }
            let mut keys = self.roots.borrow_mut();
            let std::collections::hash_map::Entry::Vacant(slot) = keys.entry(id) else {
                return Err(CryptoError::KeyStoreUnavailable);
            };
            slot.insert(Zeroizing::new(*root));
            if matches!(fault, Some(KeyFault::AfterWrite)) {
                return Err(CryptoError::KeyStoreUnavailable);
            }
            Ok(())
        }

        fn load(&self, id: VaultId) -> std::result::Result<Zeroizing<[u8; 32]>, CryptoError> {
            if self.unavailable.get() {
                return Err(CryptoError::KeyStoreUnavailable);
            }
            self.roots
                .borrow()
                .get(&id)
                .cloned()
                .ok_or(CryptoError::KeyStoreUnavailable)
        }
    }

    impl EnrollmentKeyStore for Keys {
        fn can_abandon_missing_candidate(&self) -> bool {
            true
        }

        fn account(&self) -> &EnrollmentAccount {
            &self.account
        }

        fn presence(&self, id: VaultId) -> std::result::Result<KeyPresence, CryptoError> {
            if self.unavailable.get() {
                return Err(CryptoError::KeyStoreUnavailable);
            }
            Ok(if self.roots.borrow().contains_key(&id) {
                KeyPresence::Present
            } else {
                KeyPresence::Absent
            })
        }
    }

    #[derive(Default)]
    struct Server {
        values: HashMap<VaultId, Vec<u8>>,
        puts: Vec<(VaultId, Vec<u8>)>,
        lose_receipt: bool,
    }

    struct Remote(EnrollmentAccount, Mutex<Server>);

    impl EnrollmentRemote for Remote {
        fn account(&self) -> &EnrollmentAccount {
            &self.0
        }

        async fn get_check(&self, id: VaultId) -> std::result::Result<VaultCheck, TransportError> {
            self.1
                .lock()
                .unwrap()
                .values
                .get(&id)
                .cloned()
                .and_then(|b| VaultCheck::from_wire(b).ok())
                .ok_or(TransportError::InvalidResponse)
        }

        async fn put_check(
            &self,
            id: VaultId,
            check: &VaultCheck,
        ) -> std::result::Result<VaultPut, TransportError> {
            let mut server = self.1.lock().unwrap();
            server.puts.push((id, check.as_wire().to_vec()));
            let result = match server.values.get(&id) {
                Some(old) if old == check.as_wire() => VaultPut::Replayed,
                Some(_) => return Err(TransportError::InvalidResponse),
                None => {
                    server.values.insert(id, check.as_wire().to_vec());
                    VaultPut::Created
                }
            };
            if std::mem::take(&mut server.lose_receipt) {
                return Err(TransportError::RequestFailed);
            }
            Ok(result)
        }
    }

    fn fixture() -> (Journal, Keys, Remote) {
        let account = EnrollmentAccount::new("https://sync.example", "issuer", "subject").unwrap();
        (
            Journal {
                account: account.clone(),
                durable: None,
                fail: None,
            },
            Keys {
                account: account.clone(),
                roots: RefCell::default(),
                fail_store: Cell::default(),
                unavailable: Cell::default(),
                stores: Cell::default(),
            },
            Remote(account, Mutex::default()),
        )
    }

    #[tokio::test]
    async fn staged_write_errors_never_reach_key_store_or_network() {
        for was_committed in [false, true] {
            let (mut journal, keys, remote) = fixture();
            journal.fail = Some((Phase::CreateStaged, was_committed));
            assert_eq!(
                Enrollment::new(&mut journal, &keys, &remote)
                    .unwrap()
                    .create()
                    .await
                    .err(),
                Some(JournalError::Unavailable.into())
            );
            assert_eq!(keys.stores.get(), 0);
            assert!(remote.1.lock().unwrap().puts.is_empty());
            assert_eq!(journal.read().unwrap().is_some(), was_committed);
        }
    }

    #[tokio::test]
    async fn absent_candidate_must_be_explicitly_retired_before_fresh_creation() {
        let (mut journal, keys, remote) = fixture();
        keys.fail_store.set(Some(KeyFault::BeforeWrite));
        let mut enrollment = Enrollment::new(&mut journal, &keys, &remote).unwrap();
        assert_eq!(
            enrollment.create().await.err(),
            Some(CryptoError::KeyStoreUnavailable.into())
        );
        assert_eq!(
            enrollment.resume().await.err(),
            Some(EnrollmentError::MissingCandidateKey)
        );
        assert_eq!(
            enrollment.create().await.err(),
            Some(EnrollmentError::WrongPhase)
        );
        keys.unavailable.set(true);
        assert_eq!(
            enrollment.abandon_missing_candidate().err(),
            Some(CryptoError::KeyStoreUnavailable.into())
        );
        keys.unavailable.set(false);
        let retired = enrollment.abandon_missing_candidate().unwrap();
        assert_eq!(
            enrollment.resume().await.err(),
            Some(EnrollmentError::WrongPhase)
        );
        let replacement = enrollment.create().await.unwrap();
        assert_ne!(replacement.id, retired);
        let server = remote.1.lock().unwrap();
        assert_eq!(server.puts.len(), 1);
        assert_eq!(server.puts[0].0, replacement.id);
        assert!(!keys.roots.borrow().contains_key(&retired));
    }

    #[tokio::test]
    async fn interrupted_create_replays_identical_pin_after_key_and_network_faults() {
        let (mut journal, keys, remote) = fixture();
        keys.fail_store.set(Some(KeyFault::AfterWrite));
        assert_eq!(
            Enrollment::new(&mut journal, &keys, &remote)
                .unwrap()
                .create()
                .await
                .err(),
            Some(CryptoError::KeyStoreUnavailable.into())
        );
        let staged = journal.read().unwrap().unwrap();
        let (id, _) = staged.pinned().unwrap();
        journal.fail = Some((Phase::PublishPending, true));
        assert_eq!(
            Enrollment::new(&mut journal, &keys, &remote)
                .unwrap()
                .resume()
                .await
                .err(),
            Some(JournalError::Unavailable.into())
        );
        assert!(remote.1.lock().unwrap().puts.is_empty());
        remote.1.lock().unwrap().lose_receipt = true;
        assert_eq!(
            Enrollment::new(&mut journal, &keys, &remote)
                .unwrap()
                .resume()
                .await
                .err(),
            Some(TransportError::RequestFailed.into())
        );
        journal.fail = Some((Phase::Ready, false));
        assert_eq!(
            Enrollment::new(&mut journal, &keys, &remote)
                .unwrap()
                .resume()
                .await
                .err(),
            Some(JournalError::Unavailable.into())
        );
        let mut enrollment = Enrollment::new(&mut journal, &keys, &remote).unwrap();
        assert_eq!(enrollment.resume().await.unwrap().id, id);
        assert_eq!(enrollment.resume().await.unwrap().id, id);
        assert_eq!(keys.stores.get(), 1);
        assert_eq!(remote.1.lock().unwrap().puts, vec![(id, staged.check); 3]);
    }

    #[tokio::test]
    async fn wrong_or_missing_saved_root_blocks_publish_and_replay() {
        for phase in [Phase::CreateStaged, Phase::PublishPending] {
            let (mut journal, keys, remote) = fixture();
            let id = Uuid::new_v4().to_string().parse().unwrap();
            let (_, pinned) = Vault::create(id).unwrap();
            let (wrong, _) = Vault::create(id).unwrap();
            wrong.store_new(&keys).unwrap();
            let record = EnrollmentRecord::staged(remote.account(), id, &pinned, phase);
            journal.commit(&record).unwrap();
            let mut enrollment = Enrollment::new(&mut journal, &keys, &remote).unwrap();
            assert_eq!(
                enrollment.resume().await.err(),
                Some(CryptoError::AuthenticationFailed.into())
            );
            assert_eq!(
                enrollment.abandon_missing_candidate().err(),
                Some(EnrollmentError::WrongPhase)
            );
            if phase == Phase::PublishPending {
                keys.roots.borrow_mut().clear();
                assert_eq!(
                    enrollment.resume().await.err(),
                    Some(CryptoError::KeyStoreUnavailable.into())
                );
                assert_eq!(
                    enrollment.abandon_missing_candidate().err(),
                    Some(EnrollmentError::WrongPhase)
                );
            }
            assert!(remote.1.lock().unwrap().puts.is_empty());
        }
    }

    #[tokio::test]
    async fn restore_validates_code_and_pinned_check_and_never_puts() {
        let (mut journal, keys, remote) = fixture();
        let id = Uuid::new_v4().to_string().parse().unwrap();
        let (selected, pin) = Vault::create(id).unwrap();
        let (wrong, substitute) = Vault::create(id).unwrap();
        let set_check = |check: &VaultCheck| {
            remote
                .1
                .lock()
                .unwrap()
                .values
                .insert(id, check.as_wire().to_vec());
        };
        set_check(&pin);
        let mut enrollment = Enrollment::new(&mut journal, &keys, &remote).unwrap();
        assert_eq!(
            enrollment.restore(id, wrong.recovery_code()).await.err(),
            Some(CryptoError::AuthenticationFailed.into())
        );
        assert_eq!(
            enrollment.resume().await.err(),
            Some(EnrollmentError::NoEnrollment)
        );
        assert_eq!(keys.stores.get(), 0);
        keys.fail_store.set(Some(KeyFault::BeforeWrite));
        assert_eq!(
            enrollment.restore(id, selected.recovery_code()).await.err(),
            Some(CryptoError::KeyStoreUnavailable.into())
        );
        assert_eq!(
            enrollment.resume().await.err(),
            Some(EnrollmentError::RecoveryCodeRequired)
        );
        set_check(&substitute);
        assert_eq!(
            enrollment.restore(id, wrong.recovery_code()).await.err(),
            Some(EnrollmentError::CheckChanged)
        );
        assert_eq!(keys.stores.get(), 1);
        set_check(&pin);
        keys.fail_store.set(Some(KeyFault::AfterWrite));
        assert_eq!(
            enrollment.restore(id, selected.recovery_code()).await.err(),
            Some(CryptoError::KeyStoreUnavailable.into())
        );
        set_check(&substitute);
        assert_eq!(
            enrollment.resume().await.err(),
            Some(EnrollmentError::CheckChanged)
        );
        set_check(&pin);
        assert_eq!(enrollment.resume().await.unwrap().id, id);
        set_check(&substitute);
        assert_eq!(
            enrollment.resume().await.err(),
            Some(EnrollmentError::CheckChanged)
        );
        assert_eq!(keys.stores.get(), 2);
        assert!(remote.1.lock().unwrap().puts.is_empty());
    }

    #[tokio::test]
    async fn rejects_different_account_origin_and_unknown_version() {
        let (mut journal, keys, remote) = fixture();
        let id = Uuid::new_v4().to_string().parse().unwrap();
        let (_, check) = Vault::create(id).unwrap();
        let original = journal.account.clone();
        let mut record = EnrollmentRecord::staged(&original, id, &check, Phase::CreateStaged);
        record.version += 1;
        journal.commit(&record).unwrap();
        assert_eq!(
            Enrollment::new(&mut journal, &keys, &remote)
                .unwrap()
                .resume()
                .await
                .err(),
            Some(EnrollmentError::UnsupportedVersion)
        );
        record.version = VERSION;
        for (origin, issuer, subject) in [
            ("https://other.example", "issuer", "subject"),
            ("https://sync.example", "other", "subject"),
            ("https://sync.example", "issuer", "other"),
        ] {
            let other = EnrollmentAccount::new(origin, issuer, subject).unwrap();
            journal.account = other.clone();
            assert_eq!(
                Enrollment::new(&mut journal, &keys, &remote).err(),
                Some(EnrollmentError::AccountMismatch)
            );
            journal.account = original.clone();
            record.account = other;
            journal.commit(&record).unwrap();
            assert_eq!(
                Enrollment::new(&mut journal, &keys, &remote)
                    .unwrap()
                    .resume()
                    .await
                    .err(),
                Some(EnrollmentError::AccountMismatch)
            );
        }
        assert_eq!(keys.stores.get(), 0);
        assert!(remote.1.lock().unwrap().puts.is_empty());
    }
}
