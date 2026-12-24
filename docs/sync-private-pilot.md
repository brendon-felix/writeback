# Private Writeback Sync pilot on fermi

**Status: development only.** Keep Obsidian Sync running on your personal vault. The account flow in this milestone lists remote vaults and downloads a one-time copy. It does not enroll the copy, upload a local vault, or run two-way replication. Do not send personal data to either preview. The v2 service is not end-to-end encrypted and its database and backups contain plaintext file history.

## Identity: Google through WorkOS AuthKit

Use a dedicated WorkOS environment for Writeback. Google is the upstream sign-in method; the sync backend accepts only WorkOS AuthKit session **access tokens**, not Google tokens, ID tokens, or WorkOS Connect tokens. A dedicated environment matters because the JWT template can apply across the environment.

1. In WorkOS, configure [Google social login](https://workos.com/docs/authkit/social-login) in the dedicated environment. Google credentials, if required by the provider setup, belong in the dashboards, not in this repo or app. Do not add Drive scopes. Disable other login and open enrollment routes where possible; the server's own allowlist is still required.
2. Register the exact desktop [loopback callback](https://workos.com/docs/reference/authkit/authentication/get-authorization-url/redirect-uri) `http://127.0.0.1:53187/oauth/callback` in the desktop application's redirect settings. The staging environment did not match dynamic-port redirects. Writeback binds only to IPv4 loopback and uses PKCE and state validation. Do not embed a client secret or WorkOS API key in desktop builds.
3. Set a dedicated HTTPS Writeback audience in the AuthKit JWT template, and take the exact issuer and JWKS URL from trusted WorkOS metadata. Provision the owner and record their immutable WorkOS user ID. Never authorize by email alone.
4. Configure the v2 service with the exact issuer, JWKS endpoint, audience, desktop client ID and owner ID. Keep `SYNC_OIDC_ALLOWED_SUBJECTS` narrow and do not use `*`. See the [v2 contract](../sync-server/V2.md) for precise server variables.
5. Set the public build-time variables `WRITEBACK_SYNC_OAUTH_CLIENT_ID` (the desktop `client_…`) and `WRITEBACK_SYNC_API_ORIGIN` (HTTPS origin with no path). Finder/Spotlight launches need no shell variables. Build without these variables to keep account sync unavailable.
6. Test browser sign-in, restart/keychain restoration, token refresh, wrong-account rejection, revocation from another session, and expiry on a disposable account/vault before testing with wider access. Local sign-out must not be mistaken for revoking a remote device.

## Host and rollout gates

- Run the v2 process on `fermi` with a dedicated service identity, protected state directory and v2 SQLite database. Keep it on loopback. Use a separate TLS-only hostname or private-network HTTPS route. Do not reuse the unauthenticated v1 listener, or modify the existing Obsidian/hey services. Forward authorization and idempotency headers without logging them; disable response caching. Do not configure a public route until the private allowlist and negative authorization tests pass.
- Test initial upload and second-device enrollment with complete synthetic copies first. Confirm no writes to an existing destination, including when a folder appears during transfer. An existing folder should require deliberate migration, not automatic attachment to a remote.
- Test a two-device offline round trip, app/process interruptions during local apply and server writes, restoration from a backup, simultaneous edits and deletes, and external edits while Writeback has an open buffer. Verify a representative attachment set, reporting anything skipped or unsupported. The current snapshot downloads files up to 256 KiB; that is not sufficient for general vault migration.
- Before switching a personal vault: finish client-side encryption and key recovery, verify restores from version history and independent backups, test both advertised devices, and preserve a separate backup of the original vault. Do not run Writeback and Obsidian Sync as concurrent sync engines for the same live folder during cutover.
