use writeback_sync_crypto::{
    ChunkId, Error, Manifest, Mutation, ObjectId, Vault, CHUNK_BYTES, MAX_ENVELOPE_BYTES,
};
use zeroize::Zeroizing;

#[test]
fn large_file_chunks_are_bound_ordered_and_complete() {
    let id = "523eae9c-9f12-4630-a48c-ff311bf6012a".parse().unwrap();
    let (vault, _) = Vault::create(id).unwrap();
    let object = ObjectId::generate().unwrap();
    let bytes: Vec<u8> = (0..CHUNK_BYTES * 2 + 7).map(|n| (n % 251) as u8).collect();
    let sealed: Vec<_> = bytes
        .chunks(CHUNK_BYTES)
        .map(|part| vault.seal_chunk(object, part).unwrap())
        .collect();
    assert!(sealed
        .iter()
        .all(|(_, wire)| wire.len() <= MAX_ENVELOPE_BYTES));
    let ids: Vec<ChunkId> = sealed.iter().map(|(id, _)| *id).collect();
    let manifest = Manifest::new(&bytes, ids.clone()).unwrap();
    assert!(Manifest::new(&bytes, ids[..2].to_vec()).is_err());
    assert!(Manifest::new(&bytes, vec![ids[0]; 3]).is_err());

    let path = "Files/big.pdf";
    let revision = vault
        .seal(
            object,
            None,
            Mutation::PutChunked {
                path,
                manifest: &manifest,
            },
        )
        .unwrap();
    let mut opened = vault.open_next(revision.as_received(), None).unwrap();
    let Mutation::PutChunked {
        path: found,
        manifest: read,
    } = opened.mutation()
    else {
        panic!("expected a manifest");
    };
    assert_eq!((found, read), (path, &manifest));

    // A chunk only opens under its own ID and object.
    let other = ObjectId::generate().unwrap();
    assert_eq!(
        vault.open_chunk(other, ids[0], &sealed[0].1),
        Err(Error::AuthenticationFailed)
    );
    assert_eq!(
        vault.open_chunk(object, ids[1], &sealed[0].1),
        Err(Error::AuthenticationFailed)
    );

    let mut swapped = bytes.clone();
    swapped.swap(0, 1);
    for bad in [swapped, bytes[..CHUNK_BYTES].to_vec()] {
        assert!(opened.assemble(Zeroizing::new(bad)).is_err());
    }
    let mut whole = Zeroizing::new(Vec::new());
    for (id, wire) in &sealed {
        whole.extend_from_slice(&vault.open_chunk(object, *id, wire).unwrap());
    }
    opened.assemble(whole).unwrap();
    assert!(matches!(opened.mutation(), Mutation::Put { bytes: read, .. } if read == bytes));
}
