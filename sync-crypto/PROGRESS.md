# Progress: standalone Writeback E2EE building block

## Goal
Implement and verify the native envelope API and integration contract only. No app/server changes, commit, push or deploy. Synthetic fixtures only.

## Done
- [x] Implement fixed-version CBOR envelopes, OS random vault/opaque identifiers, AEAD context binding, parent validation, recovery and protected-store adapter interface in `src/lib.rs`.
- [x] Document fail-closed routing, durable retry, onboarding and validation in `README.md`, including service-visible metadata and limits of rollback/fork detection.
- [x] Verify `cargo test --locked`, `cargo fmt --check`, and `cargo clippy --locked --all-targets -- -D warnings` on fermi. Includes fixed interoperability fixture generated with independent Python `cryptography`/`cbor2` implementations.
- [x] Send API/wire and verification handoff to lead conversation.

## Next
- [ ] Integration only (outside crate scope): native protected-store adapter, key recovery UI, encrypted-only endpoint and replica wiring; then verify on two native clients. Do not enable for real data before this work and protocol review.

## Decisions
- Encrypt the parent and path; authenticate the application-assigned object/commit IDs plus vault UUID and version. Do not authenticate a server-assigned counter or claim global freshness.
- Separate structurally parsed `ReceivedRevision` from outbound-only `SealedRevision`; a durable resend reuses exact bytes after authentication.
- AES-256-GCM-SIV + HKDF-SHA-256 and CBOR, bounded to 256 KiB whole envelopes. Large-file chunking and device-key rotation are separate work.
