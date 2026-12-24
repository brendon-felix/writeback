# Writeback Sync v2: private fermi pilot

**Prepared only; not installed, enabled, or exposed. Synthetic data only.** See the [v2 server contract](../../sync-server/V2.md), [client pilot gates](../../docs/sync-private-pilot.md), and [backup/restore runbook](BACKUP-RESTORE.md). The service can read note contents, paths, and history; transport and backup encryption are not end-to-end encryption.

## User service for the encrypted staging journal

`user/` holds the systemd user units for the encrypted service on fermi (loopback `3198`, Tailscale Serve `9444`). They replace the transient `writeback-sync-encrypted-candidate.service`. The binary and `backup.sh` live in `~/.local/share/writeback-sync/bin`, OIDC settings in `~/.config/writeback-sync/oidc.env` (mode `0600`), and the journal and daily snapshots in `~/.local/state/writeback-sync`. Snapshots stay on the same disk, so they are not a substitute for the off-host backups in the runbook. This does not approve personal vaults. The system-service plan below remains separate and is not installed.

## Route preflight (fermi, 2026-12-23)

Read-only checks on fermi found Tailscale running and online, with MagicDNS and a node DNS name, but **no certificate domain advertised**. HTTPS Serve is therefore **not confirmed available now**; do not activate the route until the tailnet owner explicitly approves and verifies HTTPS certificate support. No certificate request, account access, or route/permission change was made. Ports `3091`, `3092`, and `8444` had no observed TCP listeners; Serve/Funnel showed no entry for `8444`. Ports `443` and `8443` are occupied; leave them alone. These are point-in-time observations, not port reservations or proof of client reachability.

Proposed route: `https://<fermi-tailnet-name>:8444` → private Tailscale **Serve**, TLS terminates on fermi → `127.0.0.1:3092` (a dedicated nginx process with request limits) → `127.0.0.1:3091` (Writeback v2). Use a dedicated port to allow an origin-only desktop setting and a narrow tailnet grant. Verify policy permits only the intended pilot clients to reach fermi on TCP `8444`; existing broad rules and node shares must not inadvertently grant access. The WorkOS subject allowlist remains mandatory even on a private tailnet. HTTPS certificate issuance can publish the node DNS name to certificate transparency logs. If HTTPS support, the narrow grant, or valid TLS cannot be confirmed, **stay loopback-only**. Any alternative needs separate approval as a dedicated private, valid HTTPS origin with equivalent controls. No Funnel, public listener, plain HTTP to clients, or reuse/modification of unrelated services.

Before approval to expose, recheck only these facts locally (do not capture/dump full Tailscale config or status):

```sh
tailscale status --json | jq -e '
  (.Self.DNSName // "" | rtrimstr(".")) as $name |
  .BackendState == "Running" and .Self.Online and .CurrentTailnet.MagicDNSEnabled and
  $name != "" and any(.CertDomains[]?; . == $name)'
tailscale serve status --json | jq -e '
  ((.TCP // {}) | has("8444") | not) and
  ([(.Web // {} | keys[]) | endswith(":8444")] | any | not) and
  ([(.AllowFunnel // {} | to_entries[]) | select(.value == true) |
      .key | endswith(":8444")] | any | not)'
ss -H -ltn '( sport = :3091 or sport = :3092 or sport = :8444 )'
```

Run the socket check before starting the units; expect no output. Treat a failed command or an unexpected route as a stop, not approval to override it.

## Install plan (only after separate authorization)

1. Build on a trusted host for fermi from the exact reviewed revision: `cargo test --locked --manifest-path sync-server/Cargo.toml` and `cargo build --release --locked --manifest-path sync-server/Cargo.toml`. Record the release commit and binary digest. Confirm the installed nginx supports the standalone config and that the binary, config and service names/paths below do not collide. Verify host state/backup volumes are encrypted and have space; do not point at the v1 DB, or at a different issuer's v2 DB.
2. Use the existing chosen **Writeback WorkOS AuthKit application/environment with Google sign-in**. Google is upstream only. Confirm a dedicated AuthKit JWT `aud` for Writeback, exact issuer and JWKS URL from trusted metadata, the exact desktop AuthKit client ID, and the provisioned pilot WorkOS `user_…` ID(s). Do not use a Google token, client secret, API key, or `*`; the desktop/AuthKit integration must issue a supported session access token. Review potentially environment-wide JWT template changes separately; do not change another application's auth configuration under this plan. Keep optional scope unset unless the chosen AuthKit tokens explicitly carry the configured scope. Treat retention and existing issuer/subject identity as part of the rollout. A change of issuer is not a restore or a migration.
3. Install these new artifacts only (commands are for the approved initial install, not updates). Put the populated OIDC file in place privately; edit it as root without exposing values to shell history or copies, and never start with the example values. Check file access and expected SELinux labeling; don't change SELinux policy or disable enforcement as a workaround.

   ```sh
   sudo install -d -m 0755 /opt/writeback-sync/bin /etc/writeback-sync
   sudo install -o root -g root -m 0755 sync-server/target/release/writeback-sync-server /opt/writeback-sync/bin/writeback-sync-server
   sudo install -o root -g root -m 0644 deploy/writeback-sync/writeback-sync.sysusers.conf /etc/sysusers.d/writeback-sync.conf
   sudo systemd-sysusers /etc/sysusers.d/writeback-sync.conf
   sudo install -o root -g root -m 0600 deploy/writeback-sync/oidc.env.example /etc/writeback-sync/oidc.env
   sudo install -o root -g root -m 0644 deploy/writeback-sync/nginx.conf /etc/writeback-sync/nginx.conf
   sudo install -o root -g root -m 0644 deploy/writeback-sync/writeback-sync.service deploy/writeback-sync/writeback-sync-proxy.service /etc/systemd/system/
   # Complete the OIDC file and preflight checks before continuing.
   sudo systemctl daemon-reload
   sudo systemctl start writeback-sync-proxy.service  # also starts dedicated backend
   ```

   `StateDirectory=` creates `/var/lib/writeback-sync` mode `0700`. Backend mode/DB/port are pinned by the unit; nginx cannot read the OIDC file or DB. nginx config is standalone (not included by the shared nginx), sets an aggregate 30 req/s limit (burst 60), 16 concurrent in-flight requests, 400 KiB body limit and timeouts; keep it private and tune only after a synthetic load test. Access/error logging and backend stdout/stderr are disabled for the pilot to keep detailed request and SQL errors out of logs. Monitor service state/restarts, liveness/status codes, encrypted storage free space and backup age via payload-free signals. `/health` says nothing about WorkOS reachability or backup readiness. Do not enable HTTP/Tailscale tracing or other collection capturing request headers, paths, or bodies.
4. Check loopback acceptance first. If the private route gates are approved and pass, create **only** the new Serve route:

   ```sh
   sudo tailscale serve --bg --https=8444 http://127.0.0.1:3092
   ```

   Verify valid TLS with normal trust (never `-k`), policy and private-only status. Use the exact HTTPS origin including the port as `WRITEBACK_SYNC_API_ORIGIN`; `WRITEBACK_SYNC_OAUTH_CLIENT_ID` must match the service's configured client ID. The AuthKit audience is the separately agreed exact claim value, not inferred from the request URI. Enable the two units persistently only after the pilot checks pass and persistence is approved. Serve `--bg` already persists its route.

## Acceptance and scoped shutdown

- `systemctl is-active writeback-sync.service writeback-sync-proxy.service` reports both active; `ss` shows `127.0.0.1:3091` and `127.0.0.1:3092` only, not LAN/wildcard addresses. Restarts reuse the same v2 DB. Check owner/mode for the state directory and DB; neither the proxy nor other unprivileged services should be able to read the DB. Neither loopback port should be reachable remotely.
- At loopback proxy and then from an approved tailnet client over HTTPS: `/health` returns 200, `/v1/changes` returns 404, and no token / wrong token on `/v2/me` returns 401. Check `Cache-Control: no-store`; a blocked tailnet client and a non-tailnet client must not reach the service. Check there is no Funnel entry for `8444`. Do not test unrelated ports or routes.
- With disposable AuthKit sessions, `GET /v2/me` and `/v2/vaults` succeed for the provisioned account and a valid unlisted subject gets 403, assuming keys are available. Confirm refresh and restart work and a session revoked from a second session receives 401 after refresh/restart. Tests should assert results without printing access/refresh tokens, response identities, note bodies, or session URLs; keep tokens out of argv and shell history and avoid verbose HTTP tooling.
- Create a synthetic vault and document through the proxy, replay identical enrollment/write keys and verify the same IDs/revisions, verify a changed request with the same key returns 409 and a mutation with repeated key headers is rejected. Test tombstone/restore, immutable history, bounded change paging, and isolation between provisioned pilot subjects (if more than one test subject is temporarily approved). Verify a body above 400 KiB returns 413 and scoped synthetic burst/concurrency tests hit 429 without disturbing another service. Inspect only sanitized operational metrics; no request details should be present in service logs.
- Complete and record the isolated encrypted backup/restore rehearsal, including preserved idempotency receipts and revoked sessions. Until acceptance and the separate client gates are met, keep real vaults and the existing sync setup untouched.

On abort, remove only the route this plan actually created (`sudo tailscale serve --https=8444 off`, after confirming ownership), then stop only `writeback-sync-proxy.service` and `writeback-sync.service`. If previously enabled, disable those units only. Keep the database and backups protected for recovery. Never use Serve `reset`, restart tailscaled or shared nginx, or undo other services' settings.
