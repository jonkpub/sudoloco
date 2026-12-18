# Remote Unkernel Interface Access

> **Maturity:** 🟢 **Hardened & `workerd`-Tested** (Grant & Scope Enforcement) · 🟡 **Real-Guest Verification Local-Only**
> - **Verified in CI (`mesh-worker`):** [`src/machine-grant.mjs`](src/machine-grant.mjs) and [`volumes/pairing.mjs`](volumes/pairing.mjs) are verified against real `workerd` / Miniflare in [`test/machine-grant.test.mjs`](test/machine-grant.test.mjs) (using an intentionally over-sharing synthetic guest to verify outbound filtering), alongside unit tests in [`test/device.test.mjs`](test/device.test.mjs) and [`test/handover.test.mjs`](test/handover.test.mjs).
> - **Disclosures & Remaining Gaps:**
>   - `POST /v1/passkeys/machine-control` is verified in unit tests ([`test/device.test.mjs`](test/device.test.mjs)) and **needs an HTTP router `workerd` integration test** (tracked in [`docs/IMPROVEMENTS.md`](../../docs/IMPROVEMENTS.md)).
>   - Real Unkernel Linux guest verification (`REAL_GUEST=1 node --test test/machine-grant.test.mjs`) is **local-only** (not run in CI).
>   - Guest runs as **root** inside a **64 MiB no-network BusyBox** VM whose ephemeral RAM resets after **90 seconds** with no viewers or on Durable Object eviction.

The preview allocates one temporary Linux guest per device enrollment. Up to four browser WebSockets can attach simultaneously (for example, one viewer observing the terminal while another lists files under `/root`). Neither needs a graphical desktop.

## What the Owner Grants

An owner can restrict a new device invitation by sending a `scopes` array to `POST /v1/passkeys/device-invite` (for example `{"scopes":["filesystem.list","filesystem.read"]}` for a read-only file browser). An empty object `{}` issues the full device invitation used by the private pairing page. Activity-only reviewer invitations have no machine access. The registry persists the scope ceiling against the one-use invitation and then against the credential's assigned machine; missing policy records fail closed.

| Scope | What the Linux Host Accepts |
| :--- | :--- |
| `terminal.read` | Subscribe to a PTY, including replay and shell metadata |
| `terminal.spawn` | Start the initial shell when none exists |
| `terminal.input` | Type while holding the current writer lease and release it |
| `terminal.resize` | Resize a PTY while holding its writer lease |
| `terminal.control` | Acquire an available writer lease or start another shell |
| `filesystem.list` | List directories under `/root` |
| `filesystem.read` | Read bounded file contents under `/root` (up to `32 KiB`) |

Every terminal scope requires `terminal.read`. `terminal.control` also requires `terminal.input`. Starting an additional shell requires both `terminal.spawn` and `terminal.control`. Neither enrollment nor login activates `terminal.control` automatically. Older device records retain their six baseline scopes and can request control; invitations whose ceiling excludes `terminal.control` cannot elevate to it.

> [!CAUTION]
> **Grant `terminal.input` only to a trusted operator.** The shell runs as **root** inside the disposable Linux guest. A writer can read or modify any guest file via shell commands even if structured `filesystem.*` scopes are omitted. These scopes govern RPC/WebSocket interfaces — confining untrusted workloads requires guest/OS isolation. The guest has no network adapter enabled.

## From Session to Socket

1. A passkey session lasts up to ten minutes. `POST` `{}` (or a narrower `scopes` array) to `/v1/passkeys/machine`. Any attempted scope expansion fails, and the browser cannot select another credential or machine.
2. To enable `terminal.control`, request a challenge with the registered credential, exact path `/v1/passkeys/machine-control`, and body `{ machine, operation: "terminal.control", expiresAt }` (matching the active session deadline). Submit that body, the challenge, and a fresh user-verified WebAuthn assertion to `/v1/passkeys/machine-control`. One assertion covers only that session, machine, operation, and deadline. Reconnect to obtain a socket with the elevated scope; already open sockets retain their previous scopes.
3. The coordinator signs an HMAC-SHA256 grant ([`src/machine-grant.mjs`](src/machine-grant.mjs)) over the private `MACHINE_HOST` service binding (`DeviceService` in [`volumes/pairing.mjs`](volumes/pairing.mjs)), covering host audience, policy version, machine ID, action, credential and session digests, exact scopes, issue time, expiry, and nonce. The `Machine` DO verifies its own ID, checks the MAC, and atomically consumes the nonce in SQLite, issuing a one-use bearer socket ticket valid for at most 15 seconds. Keep tickets and sessions private: a copied unused ticket can be raced within that 15-second window.
4. Each attached peer carries its own expiry. Incoming commands and outgoing events are allowlist-filtered in [`volumes/pairing.mjs`](volumes/pairing.mjs), and [`volumes/session.mjs`](volumes/session.mjs) runs a bounded PsychoScript policy check before protected work and rechecks liveness after async boundaries. A newer lease cannot extend an older socket; closing a peer cuts off input and output immediately at the host.
5. Signing out (`logout`), removing the credential (`remove`), or workspace revocation (`revoke`) requests closure of all sockets and pending tickets on the machine. Even if that RPC fails during a rolling upgrade, the host enforces its own expiry. The guest shuts down automatically **90 seconds** after the last viewer disconnects (or earlier on DO eviction); a stable machine ID does not promise persistent guest RAM or files.

## Reproduce the Checks

### Automated `workerd` & Unit Suite (Runs in CI Job `mesh-worker`)

```sh
cd worker/mesh
(cd volumes && npm ci)
npm ci
npm test
```

Relevant test files:
- [`test/machine-grant.test.mjs`](test/machine-grant.test.mjs) — Runs [`volumes/pairing.mjs`](volumes/pairing.mjs) (`Machine` DO + `DeviceService`) inside local Miniflare / `workerd` with an intentionally over-sharing synthetic guest to prove inbound/outbound scope filtering, ticket replay rejection, expiry, and revocation.
- [`test/device.test.mjs`](test/device.test.mjs) — Unit tests for device invitation ceilings, scope narrowing, and `machine-control` elevation.
- [`test/handover.test.mjs`](test/handover.test.mjs) — Unit tests for single-writer lease handover and observer isolation.
- [`test/worker.test.mjs`](test/worker.test.mjs) -> [`test/passkeys.mjs`](test/passkeys.mjs) — Real `workerd` checks for `/v1/passkeys/*` (including unavailable-host `503`; HTTP router `workerd` coverage for `/v1/passkeys/machine-control` is still pending).

### Real Unkernel Linux Guest Check (Local Only — Not in CI)

Install pinned dependencies inside [`volumes/`](volumes/README.md), copy `node_modules/unkernel/dist/unkernel.wasm` to `volumes/unkernel.wasm`, build `vm-bundle.mjs` via `bash bundle`, and run from `worker/mesh/`:

```sh
(cd volumes && npm ci && cp node_modules/unkernel/dist/unkernel.wasm unkernel.wasm && bash bundle)
REAL_GUEST=1 node --test test/machine-grant.test.mjs
```

This verifies simultaneous shell input, a read-only observer, structured `/root` file access on a single 64 MiB Unkernel boot, denied actions, ticket replay, expiry, and revocation. All fixtures are synthetic and local; physical iPhone and hosted checks are separate.
