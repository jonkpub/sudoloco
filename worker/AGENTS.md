# `worker/` Agent Guide (`sudoloco-hub` & `worker/mesh/`)

Covers the production control/history Worker (`worker/`, name `sudoloco-hub`) and the separate Mesh coordinator preview (`worker/mesh/`, name `sudoloco-mesh-preview`, plus `worker/mesh/volumes/`).

## `sudoloco-hub` (`worker/`) — Non-Negotiable Invariants & Commands

- **Zero-auth-route invariant (`src/index.ts`, `test/hub.test.ts:182-212`):** `sudoloco-hub` MUST NEVER add `/api/approve`, `/api/deny`, `/api/auth/*`, or `/api/vault/*` routes, WebAuthn/Deadbolt/assertion handling, or R2 screenshot bindings. All forbidden routes must return HTTP `404` (`not_found`) on every method (verified by both runtime requests and a source-level regex test).
- **Relay auth boundary (`src/index.ts:42-73`):** `SUDOLOCO_HOST_TOKEN` and `SUDOLOCO_PHONE_TOKEN` authorize relay/sync only (never `sudo` decisions), and caller-supplied `?hub=` query parameters must be rejected (`401`).
- **Run all four Hub checks** (`typecheck`, `cf build`, and `environment-check.mjs` are currently omitted from CI!):
  ```bash
  (cd worker && npx vitest run -t "<name>")          # targeted real Miniflare/workerd test
  (cd worker && npm run typecheck && npm test && npx cf build)
  node --test worker/test/environment-check.mjs      # Node 24+ SQLite environments suite
  ```
- **Unbound provider note:** `UNKERNEL_SANDBOX_URL` and `UNKERNEL_ENVIRONMENTS` (`src/environments.ts`) are currently unbound in `worker/cloudflare.config.ts`. Never document them as live-wired.

## `worker/mesh/` — Critical `workerd` vs. Pure-Node Mock Trap

```bash
# Ensure volumes/ has psychoscript VM installed first (matches CI)
(cd worker/mesh/volumes && npm ci)
(cd worker/mesh && npm test)                       # full suite (mostly pure-Node mocks)
(cd worker/mesh && node --test test/worker.test.mjs test/machine-grant.test.mjs)  # real workerd
```

- **CRITICAL TRAP (Sync DO Mocks Mask Async `workerd` Bugs):** Most `worker/mesh/test/*.test.mjs` files (including `router-integration.test.mjs`, `nodes.test.mjs`, `handover.test.mjs`, `dispatch-clock.test.mjs`) stub `cloudflare:workers` with `registerHooks` and call DO methods **synchronously** in pure Node. Real Cloudflare DO RPC calls are ALWAYS async Promises in `workerd`.
  - This exact blind spot let `worker/mesh/src/index.mjs:1169` omit `await` on `registry(env).attestChallenge(...)`, passing pure-Node tests while returning `503` in real `workerd`.
- **Mandatory rule:** whenever you add or edit a route or DO RPC method in `worker/mesh/src/`, verify it in **real `workerd`** (`worker.test.mjs` / `machine-grant.test.mjs` / `npx wrangler dev --local`), never pure-Node sync mocks alone.
- **Known remaining gaps (tracked in `docs/IMPROVEMENTS.md` — do not extend):**
  - Wave 2–4 enforcement libraries remain unwired on dispatch.
  - `worker/mesh/volumes/index.mjs`: use timing-safe secret comparisons (not `===`) and enforce streaming body caps rather than trusting `Content-Length`.
- Enrolled Ed25519 nodes authenticate `/claim`, `/complete`, `/cancel-ack`, `/transfer/*`, and attestation with `X-Sudoloco-Node-Auth` (method, path, timestamp, nonce, body digest) over HTTPS. Coordinator grants for enrolled nodes use a server-side HMAC derived from `MESH_OWNER`. Hardware attestation requires `MESH_HARDWARE_KEYS` object entries with both a trusted key and approved measurements.

## Interactive HTTP diagnostics

Use the optional, credential-free [Transfuse local collection](TRANSFUSE.md) for human-readable status and body inspection of the disposable loopback Hub only. Never send live relay credentials or expose authority/mesh operations through it; preserve the real-workerd CI gates and keep privileged traffic on Iroh.
