use std::{cell::RefCell, str::FromStr};
use writeback_sync_crypto::{
    CommitId, Error, Mutation, NativeKeyStore, ObjectId, ReceivedRevision, Vault, VaultCheck,
    VaultId, MAX_ENVELOPE_BYTES,
};
use zeroize::Zeroizing;

fn id() -> VaultId {
    "11111111-2222-4333-8444-555555555555".parse().unwrap()
}

fn other_id() -> VaultId {
    "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee".parse().unwrap()
}

fn put<'a>(path: &'a str, bytes: &'a [u8]) -> Mutation<'a> {
    Mutation::Put { path, bytes }
}

fn hex(text: &str) -> Vec<u8> {
    let (pairs, remainder) = text.as_bytes().as_chunks::<2>();
    assert!(remainder.is_empty());
    pairs
        .iter()
        .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
        .collect()
}

#[test]
fn independent_cbor_hkdf_aes_gcm_siv_fixture() {
    // Inputs and outputs produced by Python cryptography.AESGCMSIV + cbor2.
    // This recovery code is synthetic, intentionally public fixture material.
    let check = VaultCheck::from_wire(hex(
        "83014c000102030405060708090a0b503725d14aa97e0f265fa382e4de66ee7e",
    ))
    .unwrap();
    let code =
        "wb1.11111111-2222-4333-8444-555555555555.AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";
    let vault = Vault::recover(id(), code, &check).unwrap();
    assert!(vault.recovery_code().as_str() == code);
    let revision = ReceivedRevision::from_wire(
        "b29vb29vb29vb29vb29vbw".parse().unwrap(),
        "Y2NjY2NjY2NjY2NjY2NjYw".parse().unwrap(),
        hex(concat!(
            "83014c0c0d0e0f1011121314151617583afddef5302973a0cd33688b5ee5f5244f2db9e1",
            "7d7fae312f0136f5d61b437cfc48178681c763d474497e542146ed4a692e90f2d9d8765657bb51"
        )),
    )
    .unwrap();
    let parent = "cHBwcHBwcHBwcHBwcHBwcA".parse().unwrap();
    let opened = vault.open_next(&revision, Some(parent)).unwrap();
    assert!(matches!(
        opened.mutation(),
        Mutation::Put {
            path: "Notes/Example.md",
            bytes: b"test\0\xff"
        }
    ));
}

#[test]
fn cross_device_chain_rename_delete_and_fresh_restore() {
    let (writer, check) = Vault::create(id()).unwrap();
    let remote_check = VaultCheck::from_wire(check.as_wire().to_vec()).unwrap();
    let reader = Vault::recover(id(), &writer.recovery_code(), &remote_check).unwrap();
    let object = ObjectId::generate().unwrap();
    let data = b"synthetic example bytes";
    let first = writer
        .seal(object, None, put("folder/alpha.md", data))
        .unwrap();
    let exact = first.as_wire();
    assert!(!exact.windows(data.len()).any(|w| w == data));
    assert!(!exact.windows(15).any(|w| w == b"folder/alpha.md"));
    let received = ReceivedRevision::from_wire(
        first.object().to_string().parse().unwrap(),
        first.commit().to_string().parse().unwrap(),
        exact.to_vec(),
    )
    .unwrap();
    let historical = reader.open_next(&received, None).unwrap();
    assert!(
        matches!(historical.mutation(), Mutation::Put { path: "folder/alpha.md", bytes } if bytes == data)
    );

    let renamed = writer
        .seal(object, Some(first.commit()), put("renamed.md", data))
        .unwrap();
    assert_eq!(renamed.object(), first.object());
    let opened = reader
        .open_next(renamed.as_received(), Some(first.commit()))
        .unwrap();
    assert!(
        matches!(opened.mutation(), Mutation::Put { path: "renamed.md", bytes } if bytes == data)
    );

    let deleted = writer
        .seal(
            object,
            Some(renamed.commit()),
            Mutation::Delete { path: "renamed.md" },
        )
        .unwrap();
    let opened = reader
        .open_next(deleted.as_received(), Some(renamed.commit()))
        .unwrap();
    assert!(matches!(
        opened.mutation(),
        Mutation::Delete { path: "renamed.md" }
    ));

    let restored = reader
        .seal(object, Some(deleted.commit()), historical.mutation())
        .unwrap();
    assert_ne!(restored.commit(), first.commit());
    assert_ne!(restored.as_wire(), first.as_wire());
    assert!(writer
        .open_next(restored.as_received(), Some(deleted.commit()))
        .is_ok());
    assert!(matches!(
        reader.open_next(first.as_received(), Some(deleted.commit())),
        Err(Error::UnexpectedParent)
    ));
    assert!(matches!(
        reader.open_next(restored.as_received(), Some(first.commit())),
        Err(Error::UnexpectedParent)
    ));
    assert!(matches!(
        reader.open_next(restored.as_received(), None),
        Err(Error::UnexpectedParent)
    ));
}

#[test]
fn rejects_modified_or_misrouted_packet() {
    let (vault, _) = Vault::create(id()).unwrap();
    let (wrong_key, _) = Vault::create(id()).unwrap();
    let (wrong_vault, _) = Vault::create(other_id()).unwrap();
    let object = ObjectId::generate().unwrap();
    let first = vault.seal(object, None, put("a", b"")).unwrap();
    let other = vault.seal(object, None, put("a", b"")).unwrap();
    assert_ne!(first.commit(), other.commit());
    assert_ne!(first.as_wire(), other.as_wire());
    for reader in [&wrong_key, &wrong_vault] {
        assert!(matches!(
            reader.open_next(first.as_received(), None),
            Err(Error::AuthenticationFailed)
        ));
    }
    for (object, commit) in [
        (ObjectId::generate().unwrap(), first.commit()),
        (object, other.commit()),
    ] {
        let mislabeled =
            ReceivedRevision::from_wire(object, commit, first.as_wire().to_vec()).unwrap();
        assert!(matches!(
            vault.open_next(&mislabeled, None),
            Err(Error::AuthenticationFailed)
        ));
    }
    for index in [3, first.as_wire().len() - 17, first.as_wire().len() - 1] {
        let mut wire = first.as_wire().to_vec();
        wire[index] ^= 1;
        let modified = ReceivedRevision::from_wire(object, first.commit(), wire).unwrap();
        assert!(matches!(
            vault.open_next(&modified, None),
            Err(Error::AuthenticationFailed)
        ));
    }
    let opened = vault.open_next(first.as_received(), None).unwrap();
    assert!(matches!(
        opened.mutation(),
        Mutation::Put {
            path: "a",
            bytes: b""
        }
    ));
}

#[test]
fn rejects_invalid_formats_and_oversize() {
    let (vault, check) = Vault::create(id()).unwrap();
    let object = ObjectId::generate().unwrap();
    assert!(ObjectId::from_str("b29vb29vb29vb29vb29vbw=").is_err());
    assert!(ObjectId::from_str("b29vb29vb29vb29vb29vbx").is_err());
    assert!(VaultId::from_str("AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE").is_err());
    assert!(matches!(
        Vault::recover(other_id(), &vault.recovery_code(), &check),
        Err(Error::InvalidRecoveryCode)
    ));
    assert!(matches!(
        Vault::recover(id(), "a password", &check),
        Err(Error::InvalidRecoveryCode)
    ));
    let (wrong_key, _) = Vault::create(id()).unwrap();
    assert!(matches!(
        Vault::recover(id(), &wrong_key.recovery_code(), &check),
        Err(Error::AuthenticationFailed)
    ));
    for path in [
        "", "/a", "a/", "a//b", "a/../b", "./a", "a\\b", "C:a", "nul\0",
    ] {
        assert!(matches!(
            vault.seal(object, None, put(path, b"")),
            Err(Error::InvalidPath)
        ));
    }
    assert!(matches!(
        vault.seal(object, None, put("a", &vec![0; MAX_ENVELOPE_BYTES])),
        Err(Error::TooLarge)
    ));
    let content = vec![3; MAX_ENVELOPE_BYTES - 45];
    // 36 bytes envelope overhead + 9 bytes for this payload's CBOR framing/path.
    let last = vault.seal(object, None, put("a", &content)).unwrap();
    assert_eq!(last.as_wire().len(), MAX_ENVELOPE_BYTES);
    assert!(vault.open_next(last.as_received(), None).is_ok());
    let first = vault.seal(object, None, put("a", b"")).unwrap();
    let mut wire = first.as_wire().to_vec();
    wire[1] = 2;
    assert!(matches!(
        ReceivedRevision::from_wire(object, first.commit(), wire),
        Err(Error::UnsupportedVersion)
    ));
    let mut wire = first.as_wire().to_vec();
    wire.push(0);
    assert!(matches!(
        ReceivedRevision::from_wire(object, first.commit(), wire),
        Err(Error::InvalidEnvelope)
    ));
    for len in 0..first.as_wire().len() {
        assert!(ReceivedRevision::from_wire(
            object,
            first.commit(),
            first.as_wire()[..len].to_vec()
        )
        .is_err());
    }
    assert!(matches!(
        ReceivedRevision::from_wire(object, first.commit(), vec![0; MAX_ENVELOPE_BYTES + 1]),
        Err(Error::TooLarge)
    ));
    assert!(VaultCheck::from_wire(first.as_wire().to_vec()).is_err());
    let wrong_purpose =
        ReceivedRevision::from_wire(object, first.commit(), check.as_wire().to_vec()).unwrap();
    assert!(matches!(
        vault.open_next(&wrong_purpose, None),
        Err(Error::AuthenticationFailed)
    ));
}

// Memory-only test double, never a production implementation.
#[derive(Default)]
struct Store(RefCell<Option<(VaultId, Zeroizing<[u8; 32]>)>>);

impl NativeKeyStore for Store {
    fn store_new(&self, id: VaultId, root: &[u8; 32]) -> Result<(), Error> {
        let mut slot = self.0.borrow_mut();
        if slot.is_some() {
            return Err(Error::KeyStoreUnavailable);
        }
        *slot = Some((id, Zeroizing::new(*root)));
        Ok(())
    }

    fn load(&self, id: VaultId) -> Result<Zeroizing<[u8; 32]>, Error> {
        match self.0.borrow().as_ref() {
            Some((stored_id, root)) if *stored_id == id => Ok(root.clone()),
            _ => Err(Error::KeyStoreUnavailable),
        }
    }
}

#[test]
fn native_key_storage_contract_fails_closed() {
    let (vault, check) = Vault::create(id()).unwrap();
    let (_, wrong_check) = Vault::create(id()).unwrap();
    let store = Store::default();
    assert!(matches!(
        Vault::unlock(id(), &store, &check),
        Err(Error::KeyStoreUnavailable)
    ));
    vault.store_new(&store).unwrap();
    assert!(Vault::unlock(id(), &store, &check).is_ok());
    assert!(matches!(
        vault.store_new(&store),
        Err(Error::KeyStoreUnavailable)
    ));
    assert!(matches!(
        Vault::unlock(id(), &store, &wrong_check),
        Err(Error::AuthenticationFailed)
    ));
    assert!(matches!(
        Vault::unlock(other_id(), &store, &check),
        Err(Error::KeyStoreUnavailable)
    ));
}

#[test]
fn durable_outbox_resumes_exact_bytes_only_after_verification() {
    let (vault, _) = Vault::create(id()).unwrap();
    let object = ObjectId::generate().unwrap();
    let genesis = vault.seal(object, None, put("a", b"base")).unwrap();
    let pending = vault
        .seal(object, Some(genesis.commit()), put("a", b"modified"))
        .unwrap();
    let read = || {
        ReceivedRevision::from_wire(object, pending.commit(), pending.as_wire().to_vec()).unwrap()
    };
    assert!(matches!(
        vault.resume_outbox(read(), None),
        Err(Error::UnexpectedParent)
    ));
    let resumed = vault.resume_outbox(read(), Some(genesis.commit())).unwrap();
    assert_eq!(resumed.vault(), id());
    assert_eq!(resumed.object(), object);
    assert_eq!(resumed.commit(), pending.commit());
    assert_eq!(resumed.as_wire(), pending.as_wire());
}

#[test]
fn opaque_ids_parse_only_canonical_base64url() {
    for _ in 0..32 {
        let id = ObjectId::generate().unwrap();
        let text = id.to_string();
        assert_eq!(text.len(), 22);
        assert_eq!(text.parse(), Ok(id));
    }
    assert!(CommitId::from_str("short").is_err());
}
