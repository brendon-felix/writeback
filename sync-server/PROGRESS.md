# Progress: authenticated v2 journal

## Larger attachments (a0ffd1b)
- Existing v1/v2 use 256 KiB raw / 400 KiB JSON; the desktop repeats those limits, and sync-core has no shared transport limit.
- Implemented additive staged v2 transfers: 256 KiB chunks, 8 MiB stored-byte cap, durable upload progress, atomic CAS completion and immutable revision reads. Authenticated requests share four transfer slots, with staged-count quotas and expiry. Inline and nginx limits remain unchanged; old clients cannot replay >256 KiB revisions. See `V2.md` for the contract and budgets.
- Server verification: `cargo test --offline --locked` (13 passed); format, Clippy (`--all-targets -- -D warnings`) and diff checks pass. No personal vault, commit, push or deployment.
- Next: wire and test desktop upload/download/recovery and end-to-end budgets; upgrade all replicas before writing larger revisions.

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
