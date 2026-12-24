//! Native client-side envelopes for Writeback Sync. See `README.md` for the
//! protocol and mandatory transport, key storage, and replay checks.
#![forbid(unsafe_code)]

use aes_gcm_siv::aead::{AeadInOut, KeyInit};
use aes_gcm_siv::{Aes256GcmSiv, Nonce, Tag};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use hkdf::Hkdf;
use minicbor::{Decoder, Encoder};
use sha2::{Digest, Sha256};
use std::{fmt, str::FromStr};
use uuid::Uuid;
use zeroize::Zeroizing;

const VERSION: u8 = 1;
const TAG_BYTES: usize = 16;
const NONCE_BYTES: usize = 12;
const RECOVERY_PREFIX: &str = "wb1.";
const MAX_PATH_BYTES: usize = 1024;
/// Maximum decoded envelope size, including all framing and crypto overhead.
pub const MAX_ENVELOPE_BYTES: usize = 256 * 1024;
/// Plaintext bytes in every chunk of a large file except the last.
pub const CHUNK_BYTES: usize = 255 * 1024;
/// Largest file a manifest may describe.
pub const MAX_FILE_BYTES: usize = 32 * 1024 * 1024;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Error {
    RandomUnavailable,
    InvalidId,
    InvalidRecoveryCode,
    InvalidEnvelope,
    UnsupportedVersion,
    TooLarge,
    InvalidPath,
    AuthenticationFailed,
    UnexpectedParent,
    KeyStoreUnavailable,
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::RandomUnavailable => "system randomness unavailable",
            Self::InvalidId => "invalid sync identifier",
            Self::InvalidRecoveryCode => "invalid recovery code for this vault",
            Self::InvalidEnvelope => "invalid encrypted sync envelope",
            Self::UnsupportedVersion => "unsupported encrypted sync envelope version",
            Self::TooLarge => "encrypted sync envelope exceeds size limit",
            Self::InvalidPath => "invalid sync path",
            Self::AuthenticationFailed => "encrypted sync authentication failed",
            Self::UnexpectedParent => "unexpected encrypted commit parent",
            Self::KeyStoreUnavailable => "native key store unavailable",
        })
    }
}

impl std::error::Error for Error {}

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub struct VaultId(Uuid);

impl FromStr for VaultId {
    type Err = Error;

    fn from_str(text: &str) -> Result<Self, Error> {
        let uuid = Uuid::parse_str(text).map_err(|_| Error::InvalidId)?;
        if uuid.is_nil() || uuid.hyphenated().encode_lower(&mut Uuid::encode_buffer()) != text {
            return Err(Error::InvalidId);
        }
        Ok(Self(uuid))
    }
}

impl fmt::Display for VaultId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.hyphenated().fmt(f)
    }
}

macro_rules! opaque_id {
    ($name:ident) => {
        #[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
        pub struct $name([u8; 16]);

        impl FromStr for $name {
            type Err = Error;

            fn from_str(text: &str) -> Result<Self, Error> {
                let mut bytes = [0; 16];
                if text.len() != 22 || URL_SAFE_NO_PAD.decode_slice(text, &mut bytes) != Ok(16) {
                    return Err(Error::InvalidId);
                }
                Ok(Self(bytes))
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(&URL_SAFE_NO_PAD.encode(self.0))
            }
        }
    };
}
opaque_id!(ObjectId);
opaque_id!(CommitId);
opaque_id!(ChunkId);

impl ObjectId {
    /// Assign once at creation and persist through revisions and renames.
    pub fn generate() -> Result<Self, Error> {
        Ok(Self(random_bytes()?))
    }
}

/// Implement only with the platform's protected native credential storage.
/// Scope the adapter to a trusted service origin/account, and index by vault UUID.
/// `store_new` must reject replacement; failure must not trigger a fallback.
pub trait NativeKeyStore {
    fn store_new(&self, vault: VaultId, root: &[u8; 32]) -> Result<(), Error>;
    fn load(&self, vault: VaultId) -> Result<Zeroizing<[u8; 32]>, Error>;
}

/// Root secret + vault identity. Not cloneable, serializable, or debug-printable.
pub struct Vault {
    id: VaultId,
    root: Zeroizing<[u8; 32]>,
}

/// Opaque authenticated onboarding check. May be stored on the server.
pub struct VaultCheck(Vec<u8>);

impl VaultCheck {
    pub fn from_wire(bytes: Vec<u8>) -> Result<Self, Error> {
        let (_, sealed) = parse_packet(&bytes)?;
        if sealed.len() != TAG_BYTES {
            return Err(Error::InvalidEnvelope);
        }
        Ok(Self(bytes))
    }

    pub fn as_wire(&self) -> &[u8] {
        &self.0
    }
}

/// An outbound envelope produced by sealing or authenticating a durable retry.
pub struct SealedRevision {
    vault: VaultId,
    received: ReceivedRevision,
}

impl SealedRevision {
    pub fn vault(&self) -> VaultId {
        self.vault
    }

    pub fn as_received(&self) -> &ReceivedRevision {
        &self.received
    }

    pub fn object(&self) -> ObjectId {
        self.received.object()
    }

    pub fn commit(&self) -> CommitId {
        self.received.commit()
    }

    pub fn as_wire(&self) -> &[u8] {
        self.received.as_wire()
    }
}

/// Untrusted, structurally parsed envelope. Never accepted by the uploader.
pub struct ReceivedRevision {
    object: ObjectId,
    commit: CommitId,
    wire: Vec<u8>,
}

impl ReceivedRevision {
    pub fn from_wire(object: ObjectId, commit: CommitId, wire: Vec<u8>) -> Result<Self, Error> {
        parse_packet(&wire)?;
        Ok(Self {
            object,
            commit,
            wire,
        })
    }

    pub fn object(&self) -> ObjectId {
        self.object
    }

    pub fn commit(&self) -> CommitId {
        self.commit
    }

    pub fn as_wire(&self) -> &[u8] {
        &self.wire
    }
}

/// Inputs to the sealer; no transport serialization.
pub enum Mutation<'a> {
    Put {
        path: &'a str,
        bytes: &'a [u8],
    },
    /// A large file whose chunks were sealed for this object beforehand.
    PutChunked {
        path: &'a str,
        manifest: &'a Manifest,
    },
    Delete {
        path: &'a str,
    },
}

/// Ordered chunks of one large file. Authenticated by the sealed revision, so
/// the service cannot reorder, drop, or substitute chunks.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Manifest {
    length: usize,
    digest: [u8; 32],
    chunks: Vec<ChunkId>,
}

impl Manifest {
    /// Describe `bytes`, whose [`CHUNK_BYTES`] pieces were sealed as `chunks`.
    pub fn new(bytes: &[u8], chunks: Vec<ChunkId>) -> Result<Self, Error> {
        Self::checked(bytes.len(), Sha256::digest(bytes).into(), chunks)
    }

    fn checked(length: usize, digest: [u8; 32], chunks: Vec<ChunkId>) -> Result<Self, Error> {
        if length > MAX_FILE_BYTES {
            return Err(Error::TooLarge);
        }
        let unique: std::collections::HashSet<_> = chunks.iter().collect();
        if length == 0
            || chunks.len() != length.div_ceil(CHUNK_BYTES)
            || unique.len() != chunks.len()
        {
            return Err(Error::InvalidEnvelope);
        }
        Ok(Self {
            length,
            digest,
            chunks,
        })
    }

    pub fn digest(&self) -> [u8; 32] {
        self.digest
    }

    pub fn chunks(&self) -> &[ChunkId] {
        &self.chunks
    }
}

enum Content {
    Deleted,
    Inline(std::ops::Range<usize>),
    Chunked(Manifest),
    Assembled(Zeroizing<Vec<u8>>),
}

/// Authenticated and parent-checked plaintext. Kept in a zeroizing buffer.
pub struct OpenedRevision {
    plaintext: Zeroizing<Vec<u8>>,
    path: std::ops::Range<usize>,
    content: Content,
}

impl OpenedRevision {
    pub fn mutation(&self) -> Mutation<'_> {
        let path = std::str::from_utf8(&self.plaintext[self.path.clone()])
            .expect("CBOR text checked as UTF-8");
        match &self.content {
            Content::Inline(range) => Mutation::Put {
                path,
                bytes: &self.plaintext[range.clone()],
            },
            Content::Assembled(bytes) => Mutation::Put { path, bytes },
            Content::Chunked(manifest) => Mutation::PutChunked { path, manifest },
            Content::Deleted => Mutation::Delete { path },
        }
    }

    /// Supply the concatenated, opened chunks. Afterwards [`Self::mutation`]
    /// is an ordinary put of the whole file.
    pub fn assemble(&mut self, bytes: Zeroizing<Vec<u8>>) -> Result<(), Error> {
        let Content::Chunked(manifest) = &self.content else {
            return Err(Error::InvalidEnvelope);
        };
        if bytes.len() != manifest.length
            || <[u8; 32]>::from(Sha256::digest(bytes.as_slice())) != manifest.digest
        {
            return Err(Error::AuthenticationFailed);
        }
        self.content = Content::Assembled(bytes);
        Ok(())
    }
}

impl Vault {
    /// Start a new, empty E2EE vault. Never use to repair a missing key.
    pub fn create(id: VaultId) -> Result<(Self, VaultCheck), Error> {
        let mut root = Zeroizing::new([0; 32]);
        fill_random(root.as_mut())?;
        let vault = Self { id, root };
        let check = VaultCheck(vault.seal_packet(Purpose::Check, Zeroizing::new(Vec::new()))?);
        Ok((vault, check))
    }

    /// Display only in an explicit native recovery flow. No network, clipboard,
    /// webview bridge, log, app configuration, or command-line transport.
    pub fn recovery_code(&self) -> Zeroizing<String> {
        let mut encoded = Zeroizing::new([0; 43]);
        let n = URL_SAFE_NO_PAD
            .encode_slice(self.root.as_ref(), encoded.as_mut())
            .expect("43 characters for 32 unpadded base64url bytes");
        let mut code = Zeroizing::new(String::with_capacity(RECOVERY_PREFIX.len() + 36 + 1 + n));
        code.push_str(RECOVERY_PREFIX);
        code.push_str(
            self.id
                .0
                .hyphenated()
                .encode_lower(&mut Uuid::encode_buffer()),
        );
        code.push('.');
        code.push_str(std::str::from_utf8(&encoded[..n]).expect("base64 is ASCII"));
        code
    }

    /// Confirm the selected vault and verify its immutable onboarding check
    /// before returning a vault that can be used or saved.
    pub fn recover(id: VaultId, code: &str, check: &VaultCheck) -> Result<Self, Error> {
        let (vault_id, encoded) = code
            .strip_prefix(RECOVERY_PREFIX)
            .and_then(|code| code.split_once('.'))
            .ok_or(Error::InvalidRecoveryCode)?;
        if vault_id.parse() != Ok(id) || encoded.len() != 43 {
            return Err(Error::InvalidRecoveryCode);
        }
        let mut root = Zeroizing::new([0; 32]);
        if URL_SAFE_NO_PAD.decode_slice(encoded, root.as_mut()) != Ok(32) {
            return Err(Error::InvalidRecoveryCode);
        }
        Self::verify(id, root, check)
    }

    pub fn store_new(&self, store: &impl NativeKeyStore) -> Result<(), Error> {
        store.store_new(self.id, &self.root)
    }

    pub fn unlock(
        id: VaultId,
        store: &impl NativeKeyStore,
        check: &VaultCheck,
    ) -> Result<Self, Error> {
        Self::verify(id, store.load(id)?, check)
    }

    fn verify(id: VaultId, root: Zeroizing<[u8; 32]>, check: &VaultCheck) -> Result<Self, Error> {
        let vault = Self { id, root };
        vault.open_packet(Purpose::Check, check.as_wire())?;
        Ok(vault)
    }

    /// Seal one new commit. Persist its IDs and exact envelope before submitting;
    /// retransmission must not call `seal` again.
    pub fn seal(
        &self,
        object: ObjectId,
        parent: Option<CommitId>,
        mutation: Mutation<'_>,
    ) -> Result<SealedRevision, Error> {
        let (path, bytes, manifest) = match mutation {
            Mutation::Put { path, bytes } => (path, Some(bytes), None),
            Mutation::PutChunked { path, manifest } => (path, None, Some(manifest)),
            Mutation::Delete { path } => (path, None, None),
        };
        validate_path(path)?;
        let content_len = bytes.map_or(0, <[u8]>::len);
        if content_len > MAX_ENVELOPE_BYTES {
            return Err(Error::TooLarge);
        }
        let commit = CommitId(random_bytes()?);
        if parent == Some(commit) {
            return Err(Error::UnexpectedParent);
        }
        // Preallocate enough for CBOR framing and the tag to avoid reallocating
        // a buffer containing plaintext. The exact wire limit is checked below.
        let mut plaintext = Zeroizing::new(Vec::with_capacity(content_len + path.len() + 64));
        let mut e = Encoder::new(&mut *plaintext);
        e.array(3).expect("Vec writer is infallible");
        if let Some(parent) = parent {
            e.bytes(&parent.0).expect("Vec writer is infallible");
        } else {
            e.null().expect("Vec writer is infallible");
        }
        e.str(path).expect("Vec writer is infallible");
        if let Some(bytes) = bytes {
            e.bytes(bytes).expect("Vec writer is infallible");
        } else if let Some(manifest) = manifest {
            let ids: Vec<u8> = manifest.chunks.iter().flat_map(|id| id.0).collect();
            e.array(3)
                .and_then(|e| e.u64(manifest.length as u64))
                .and_then(|e| e.bytes(&manifest.digest))
                .and_then(|e| e.bytes(&ids))
                .expect("Vec writer is infallible");
        } else {
            e.null().expect("Vec writer is infallible");
        }
        let wire = self.seal_packet(Purpose::Revision(object, commit), plaintext)?;
        Ok(SealedRevision {
            vault: self.id,
            received: ReceivedRevision {
                object,
                commit,
                wire,
            },
        })
    }

    /// Authenticate bytes reloaded from a trusted local outbox before retrying.
    /// Never use this to promote messages received over the network. The caller
    /// must keep the original pending intent, parent, CAS and idempotency key.
    pub fn resume_outbox(
        &self,
        revision: ReceivedRevision,
        original_parent: Option<CommitId>,
    ) -> Result<SealedRevision, Error> {
        self.open_next(&revision, original_parent)?;
        Ok(SealedRevision {
            vault: self.id,
            received: revision,
        })
    }

    /// Authenticate routing IDs and require an independently known predecessor.
    /// `None` means the first revision of a previously unseen object, never
    /// "skip parent checking". The caller must enforce replay and ordering.
    pub fn open_next(
        &self,
        revision: &ReceivedRevision,
        expected_parent: Option<CommitId>,
    ) -> Result<OpenedRevision, Error> {
        let plaintext = self.open_packet(
            Purpose::Revision(revision.object, revision.commit),
            &revision.wire,
        )?;
        let mut d = Decoder::new(&plaintext);
        if decode(d.array())? != Some(3) {
            return Err(Error::InvalidEnvelope);
        }
        let parent = read_nullable(&mut d, |d| {
            let id = decode(d.bytes())?
                .try_into()
                .map_err(|_| Error::InvalidEnvelope)?;
            Ok(CommitId(id))
        })?;
        if parent != expected_parent || parent == Some(revision.commit) {
            return Err(Error::UnexpectedParent);
        }
        let path = decode(d.str())?;
        validate_path(path)?;
        let path = d.position() - path.len()..d.position();
        let content = read_nullable(&mut d, |d| {
            if decode(d.datatype())? == minicbor::data::Type::Array {
                return read_manifest(d).map(Content::Chunked);
            }
            let len = decode(d.bytes())?.len();
            Ok(Content::Inline(d.position() - len..d.position()))
        })?
        .unwrap_or(Content::Deleted);
        if d.position() != plaintext.len() {
            return Err(Error::InvalidEnvelope);
        }
        Ok(OpenedRevision {
            plaintext,
            path,
            content,
        })
    }

    /// Seal one piece of a large file. Upload it before the revision naming it.
    pub fn seal_chunk(&self, object: ObjectId, bytes: &[u8]) -> Result<(ChunkId, Vec<u8>), Error> {
        if bytes.is_empty() || bytes.len() > CHUNK_BYTES {
            return Err(Error::TooLarge);
        }
        let id = ChunkId(random_bytes()?);
        // Reserve the tag so plaintext is never left in a reallocated buffer.
        let mut plaintext = Zeroizing::new(Vec::with_capacity(bytes.len() + TAG_BYTES));
        plaintext.extend_from_slice(bytes);
        Ok((id, self.seal_packet(Purpose::Chunk(object, id), plaintext)?))
    }

    pub fn open_chunk(
        &self,
        object: ObjectId,
        id: ChunkId,
        wire: &[u8],
    ) -> Result<Zeroizing<Vec<u8>>, Error> {
        self.open_packet(Purpose::Chunk(object, id), wire)
    }

    fn aead(&self, purpose: Purpose) -> Aes256GcmSiv {
        let hkdf = Hkdf::<Sha256>::new(Some(self.id.0.as_bytes()), self.root.as_ref());
        let mut key = Zeroizing::new([0; 32]);
        hkdf.expand(purpose.info(), key.as_mut())
            .expect("fixed HKDF output length");
        Aes256GcmSiv::new((&*key).into())
    }

    fn seal_packet(
        &self,
        purpose: Purpose,
        mut plaintext: Zeroizing<Vec<u8>>,
    ) -> Result<Vec<u8>, Error> {
        let nonce = random_bytes::<NONCE_BYTES>()?;
        let tag = self
            .aead(purpose)
            .encrypt_inout_detached(
                &Nonce::from(nonce),
                &purpose.aad(self.id),
                plaintext.as_mut_slice().into(),
            )
            .map_err(|_| Error::TooLarge)?;
        plaintext.extend_from_slice(&tag);
        let mut packet = Vec::with_capacity(plaintext.len() + 20);
        Encoder::new(&mut packet)
            .array(3)
            .and_then(|e| e.u8(VERSION))
            .and_then(|e| e.bytes(&nonce))
            .and_then(|e| e.bytes(&plaintext))
            .expect("Vec writer is infallible");
        if packet.len() > MAX_ENVELOPE_BYTES {
            return Err(Error::TooLarge);
        }
        Ok(packet)
    }

    fn open_packet(&self, purpose: Purpose, packet: &[u8]) -> Result<Zeroizing<Vec<u8>>, Error> {
        let (nonce, sealed) = parse_packet(packet)?;
        let (ciphertext, tag) = sealed.split_at(sealed.len() - TAG_BYTES);
        let mut plaintext = Zeroizing::new(ciphertext.to_vec());
        self.aead(purpose)
            .decrypt_inout_detached(
                &Nonce::from(nonce),
                &purpose.aad(self.id),
                plaintext.as_mut_slice().into(),
                Tag::try_from(tag).expect("fixed tag length").as_ref(),
            )
            .map_err(|_| Error::AuthenticationFailed)?;
        Ok(plaintext)
    }
}

#[derive(Clone, Copy)]
enum Purpose {
    Check,
    Revision(ObjectId, CommitId),
    Chunk(ObjectId, ChunkId),
}

impl Purpose {
    fn info(self) -> &'static [u8] {
        match self {
            Self::Check => b"writeback-sync/v1/vault-check",
            Self::Revision(..) => b"writeback-sync/v1/revision",
            Self::Chunk(..) => b"writeback-sync/v1/chunk",
        }
    }

    fn aad(self, vault: VaultId) -> Vec<u8> {
        let mut aad = Vec::with_capacity(96);
        let mut e = Encoder::new(&mut aad);
        e.array(5)
            .and_then(|e| e.u8(VERSION))
            .and_then(|e| e.bytes(self.info()))
            .and_then(|e| e.bytes(vault.0.as_bytes()))
            .expect("Vec writer is infallible");
        match self {
            Self::Check => e.null().and_then(|e| e.null()),
            Self::Revision(object, commit) => e.bytes(&object.0).and_then(|e| e.bytes(&commit.0)),
            Self::Chunk(object, chunk) => e.bytes(&object.0).and_then(|e| e.bytes(&chunk.0)),
        }
        .expect("Vec writer is infallible");
        aad
    }
}

fn parse_packet(packet: &[u8]) -> Result<([u8; NONCE_BYTES], &[u8]), Error> {
    if packet.len() > MAX_ENVELOPE_BYTES {
        return Err(Error::TooLarge);
    }
    let mut d = Decoder::new(packet);
    if decode(d.array())? != Some(3) {
        return Err(Error::InvalidEnvelope);
    }
    if decode(d.u64())? != u64::from(VERSION) {
        return Err(Error::UnsupportedVersion);
    }
    let nonce = decode(d.bytes())?
        .try_into()
        .map_err(|_| Error::InvalidEnvelope)?;
    let sealed = decode(d.bytes())?;
    if sealed.len() < TAG_BYTES || d.position() != packet.len() {
        return Err(Error::InvalidEnvelope);
    }
    Ok((nonce, sealed))
}

fn decode<T>(item: Result<T, minicbor::decode::Error>) -> Result<T, Error> {
    item.map_err(|_| Error::InvalidEnvelope)
}

fn read_nullable<'a, T>(
    d: &mut Decoder<'a>,
    read: impl FnOnce(&mut Decoder<'a>) -> Result<T, Error>,
) -> Result<Option<T>, Error> {
    if decode(d.datatype())? == minicbor::data::Type::Null {
        decode(d.null())?;
        Ok(None)
    } else {
        read(d).map(Some)
    }
}

fn read_manifest(d: &mut Decoder<'_>) -> Result<Manifest, Error> {
    if decode(d.array())? != Some(3) {
        return Err(Error::InvalidEnvelope);
    }
    let length = usize::try_from(decode(d.u64())?).map_err(|_| Error::TooLarge)?;
    let digest = decode(d.bytes())?
        .try_into()
        .map_err(|_| Error::InvalidEnvelope)?;
    let ids = decode(d.bytes())?;
    if ids.len() % 16 != 0 {
        return Err(Error::InvalidEnvelope);
    }
    let chunks = ids
        .chunks(16)
        .map(|id| ChunkId(id.try_into().expect("16-byte chunks")))
        .collect();
    Manifest::checked(length, digest, chunks)
}

fn fill_random(out: &mut [u8]) -> Result<(), Error> {
    getrandom::fill(out).map_err(|_| Error::RandomUnavailable)
}

fn random_bytes<const N: usize>() -> Result<[u8; N], Error> {
    let mut bytes = [0; N];
    fill_random(&mut bytes)?;
    Ok(bytes)
}

// Only a baseline syntax check. The native filesystem layer owns safe traversal,
// platform-specific restrictions, collisions, and protection of reserved paths.
fn validate_path(path: &str) -> Result<(), Error> {
    if path.len() > MAX_PATH_BYTES
        || path.contains(['\\', ':'])
        || path.chars().any(char::is_control)
        || path.split('/').any(|part| matches!(part, "" | "." | ".."))
    {
        return Err(Error::InvalidPath);
    }
    Ok(())
}
