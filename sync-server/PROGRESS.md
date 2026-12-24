# Progress: authenticated v2 journal

## Goal
Implement an isolated AuthKit-authenticated multi-vault server on `feeaa9c`, touching only `sync-server/`. No commits, pushes, deployment, or live-provider calls.

## Done
- Added a separate loopback v2 mode, issuer-bound database and WorkOS AuthKit session JWT validation with an explicit subject allowlist. Preview stays separate.
- Added catalog, per-vault journals with snapshot pagination, idempotent CAS mutations, tombstone recovery, and account-scoped session revocation.
- Documented API, configuration, security verification and limitations in `V2.md`.
- Added verified account identity (`GET /v2/me`) and durable opt-in idempotency for vault enrollment (`POST /v2/vaults`). Existing no-header clients still work.
- On fermi from `sync-server/`: `cargo test --offline --locked` (10 pass), `cargo clippy --offline --locked --all-targets -- -D warnings`, and `git diff --check -- .` pass.

## Next
- Lead integration: verify AuthKit token issuance in a non-production environment, desktop sign-in/refresh and client pagination, and TLS proxy. Neither provider settings nor production were changed.
- Before real vaults, complete operational limits and backup/restore review; see `V2.md`. This is not E2EE or production maturity.
