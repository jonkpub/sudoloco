# SudoLoco Hub Worker (`sudoloco-hub`) — Control & History Plane

> **Maturity:**
> - 🟢 **Hardened & `workerd`-Tested:** `UserHubDO`, `PushRateLimitDO`, blind Web Push (RFC 8291/8292), metadata-only transfer signaling, and static PWA `ASSETS` serving (`../dist/web`). Verified in real `workerd` via `npm test` (`test/hub.test.ts`, CI job `worker`).
> - 🔴 **Incomplete / Unbound:** `POST /api/environments` and `POST /api/sandbox/check` route scaffolding is implemented, **but** `UNKERNEL_ENVIRONMENTS` and `UNKERNEL_SANDBOX_URL` are not bound in [`cloudflare.config.ts`](cloudflare.config.ts) (no backing provider Worker is wired yet).
> - **Verification Caveats:** `test/environment-check.mjs` (Node 24+ `node:sqlite` with a synthetic provider stub), `npm run typecheck`, and `npx cf build` are currently **local-only** (not yet wired into `.github/workflows/ci.yml`; tracked in [`docs/IMPROVEMENTS.md`](../docs/IMPROVEMENTS.md)).

Cloudflare Worker + SQLite Durable Objects for SudoLoco. This is the **control & history plane** only: it stores and fans out end-to-end encrypted envelopes for replay when the host reconnects, coordinates metadata-only P2P transfer offers, and delivers blind Web Push wakes. See [account configuration](../README.md#activity-sync-and-multiple-users), [trust boundaries](../docs/trust-boundary.md), and [worker agent guidelines](AGENTS.md).

All `sudo` approvals, Face ID/Touch ID WebAuthn assertions, Deadbolt vault access, and screenshots travel strictly over the separate direct **iroh P2P plane** between paired NodeIDs — **never** this Worker. This Worker has no `/api/screenshots/*` routes, no screenshot table, no R2 bucket binding, and no TTL sweeper.

## Security Invariant

By design, this plane exposes **no** `/api/approve`, `/api/deny`, `/api/auth/*`, `/api/vault/*`, or `/api/screenshots/*` endpoints, and it never receives or stores plaintext commands, WebAuthn assertions, or Deadbolt secrets. Everything persisted for history, notifications, and rules is an opaque AES-256-GCM `EncryptedEnvelope` produced by the host. [`test/hub.test.ts`](test/hub.test.ts) asserts both the `404` responses and the absence of those routes in source.

P2P file transfers are coordinated here by **signaling only**: `POST /api/transfers/offer` validates and broadcasts offer metadata (`transfer_id`, `from_host_id`, `to_host_id`, `from_iroh_node_id`, `filename` <= 256, `size_bytes`, `sha256`), and its strict field allowlist rejects any byte-bearing field (`data`, `bytes`, `content`, ...) with `400` — file bytes move directly over iroh.

See [`docs/trust-boundary.md`](../docs/trust-boundary.md) for the complete cross-plane trust contract.

## Layout

- [`src/index.ts`](src/index.ts) — Worker entrypoint: static PWA assets (`ASSETS`) + authenticated `/api/*` router + constant-time `accountFor` relay auth.
- [`src/hub_do.ts`](src/hub_do.ts) — `UserHubDO`: SQLite tables (`hosts`, `audit_start`, `audit_log`, `notifications`, `rules`, `push_subscriptions`, plus `environments` and `environment_grants` initialized via `initEnvironments`) and WebSocket Hibernation fanout.
- [`src/push_rate_limit_do.ts`](src/push_rate_limit_do.ts) — `PushRateLimitDO`: single deployment-wide SQLite push-wake budget (`30` wakes per `60s` window) preventing callers from evading per-hub limits across hubs.
- [`src/webpush.ts`](src/webpush.ts) — Blind Web Push: pure-WebCrypto VAPID (RFC 8292) + `aes128gcm` payload encryption (RFC 8291) + SSRF endpoint host allowlist. Zero Node dependencies.
- [`src/environments.ts`](src/environments.ts) — Account-scoped disposable Linux environment ledger (`POST /api/environments`); requires unbound `UNKERNEL_ENVIRONMENTS` Fetcher (see [`ENVIRONMENTS.md`](ENVIRONMENTS.md)).
- [`src/sandbox.ts`](src/sandbox.ts) — Isolated Spore / Unkernel edge check (`POST /api/sandbox/check`, zero `UserHubDO` access); requires unbound `UNKERNEL_SANDBOX_URL` (returns `engine: "edge-stub"` when unset).
- [`src/http.ts`](src/http.ts), [`src/env.ts`](src/env.ts), [`src/wire.ts`](src/wire.ts) — Strict JSON body parsing with field allowlists, Worker binding interface, and wire types.
- [`cloudflare.config.ts`](cloudflare.config.ts) — Typed `cf/config` declaring `sudoloco-hub`, `USER_HUB`, `PUSH_RATE_LIMIT`, `ASSETS` (`runWorkerFirst: ["/api/*"]`), and the five relay/VAPID secrets.
- [`vite.config.ts`](vite.config.ts) — Serves the prebuilt Rune PWA from `../dist/web` via `ASSETS`.
- [`test/hub.test.ts`](test/hub.test.ts) — Vitest suite executing inside real `workerd` (CI job `worker`).
- [`test/environment-check.mjs`](test/environment-check.mjs) — Node 24+ `node:sqlite` tests with a synthetic service binding (local-only; not yet in CI).

## HTTP & WebSocket API

The authenticated relay credential (`SUDOLOCO_HOST_TOKEN` or `SUDOLOCO_PHONE_TOKEN`, supporting either a single token pair or parallel JSON account maps) selects the account's `UserHubDO`. Requests carrying a `?hub=` query parameter are rejected with `401`. Phone relay tokens are restricted to `GET /api/push/vapid`, `GET /api/notifications`, `GET /api/audit`, `POST /api/push/subscribe`, `POST /api/push/wake`, and `POST /api/sandbox/check`.

| Route | Auth | Status | Description |
| :--- | :--- | :---: | :--- |
| `GET /` | Public | 🟢 | Static Rune PWA from `../dist/web` (served by the `ASSETS` binding) |
| `GET /api/ws?role=host\|client&hostId=…` | Host | 🟢 | WebSocket upgrade into `UserHubDO` (Hibernation API). Host frames fan out to watching clients; client frames are never relayed. |
| `POST /api/host/register` | Host | 🟢 | Host registration / re-registration (`host_id`, `hostname`, `iroh_node_id`, `pubkey`, optional `audit_seq` + `audit_hash` anchor) |
| `POST /api/host/heartbeat` | Host | 🟢 | Refresh `last_seen_at` (`404` for unknown host) |
| `GET /api/hosts?limit=…` | Host | 🟢 | List registered hosts (`host_id`, `hostname`, `iroh_node_id`, `pubkey`, `last_seen_at`) |
| `POST /api/transfers/offer` | Host | 🟢 | Metadata-only P2P transfer signaling; broadcasts `transfer_offer` to the target host and watchers (file bytes travel over iroh only) |
| `POST /api/host/audit` | Host | 🟢 | Append hash-chained encrypted audit row (+ optional `push`); enforces `seq`/`prev_hash` contiguity (`409` with expected head on mismatch) |
| `GET /api/audit?hostId=…&limit=…&before_seq=…` | Host or Phone | 🟢 | Paginated audit rows per host (`before_seq`) or globally (`before=`). **Known bug:** see note below. |
| `POST /api/host/notifications` | Host | 🟢 | Append encrypted notification; WS broadcast + optional blind push wake |
| `GET /api/notifications?hostId=…&limit=…&before_id=…` | Host or Phone | 🟢 | Paginated notifications |
| `POST /api/notifications/:id/read` | Host | 🟢 | Mark one notification read |
| `PUT /api/rules`, `POST /api/rules`, `GET /api/rules` | Host | 🟢 | Store / fetch opaque E2EE `NotificationRules` blob; writes nudge hosts over WS |
| `POST /api/push/subscribe` | Host or Phone | 🟢 | Store a validated Web Push subscription (max 8 per hub) |
| `POST /api/push/wake` | Host or Phone | 🟢 | Fire a blind wake (`{ type: "wake", kind, id }`), rate-limited per hub and globally via `PushRateLimitDO` |
| `GET /api/push/vapid` | Host or Phone | 🟢 | Return `VAPID_PUBLIC_KEY` for `PushManager.subscribe` |
| `POST /api/environments` | Host only | 🔴 | Account-scoped disposable Linux lifecycle & metadata grant ledger. **Requires unbound `UNKERNEL_ENVIRONMENTS` Fetcher** (returns `503` / `403` when unbound). See [`ENVIRONMENTS.md`](ENVIRONMENTS.md). |
| `POST /api/sandbox/check` | Host or Phone | 🔴 | Isolated command check with zero `UserHubDO` access. **Requires unbound `UNKERNEL_SANDBOX_URL`**; returns `engine: "edge-stub"` (`ok: false, executed: false`) when unbound. |

> [!WARNING]
> **Known minor bug — global `GET /api/audit?before=` pagination:** [`UserHubDO.getAudit`](src/hub_do.ts#L367-L413) filters global queries with `WHERE gid < ? ORDER BY gid DESC`, but [`toAuditRow`](src/hub_do.ts#L355-L365) omits `gid` from serialized `AuditRow` responses. Per-host `?hostId=…&before_seq=…` pagination works, while global `?before=` callers receive no `gid` cursor. Tracked in [`docs/IMPROVEMENTS.md`](../docs/IMPROVEMENTS.md).

`/api/screenshots/*`, `/api/approve`, `/api/deny`, `/api/auth/*`, and `/api/vault/*` are intentionally absent and return `404`.

## Verification & Setup

| Command (from `worker/`) | Runtime | CI Status | Scope |
| :--- | :--- | :--- | :--- |
| `npm test` (`vitest run`) | Real `workerd` (`@cloudflare/vitest-plugin`) | **In CI** (`.github/workflows/ci.yml` job `worker`) & `scripts/verify.sh` | [`test/hub.test.ts`](test/hub.test.ts) — `UserHubDO`, `PushRateLimitDO`, Web Push, route invariants |
| `node --test test/environment-check.mjs` | Node 24+ (`node:sqlite` + synthetic service binding) | **Local-only** (not in CI or `scripts/verify.sh`) | [`test/environment-check.mjs`](test/environment-check.mjs) — `environments.ts` ledger & grant rules |
| `npm run typecheck` | TypeScript (`tsc --noEmit`) | **Local-only** (`scripts/verify.sh`; not in CI) | `tsconfig.json` and `test/tsconfig.json` |
| `npx cf build` (`npm run build`) | `cf` + Vite (`@cloudflare/vite-plugin`) | **Local-only** (`scripts/verify.sh`; not in CI) | Production Worker + `ASSETS` bundle check |

```sh
cd worker
npm ci
npm run typecheck
npm test
node --test test/environment-check.mjs
npx cf build
```

Local dev (serves static assets from `../dist/web`):

```sh
cd worker
npm run dev
```

Vitest reads ephemeral VAPID keys generated for the test pool (`.dev.vars.test` in CI; no production push credentials required). Supply separate development values in an untracked `.dev.vars` (based on [`.dev.vars.example`](.dev.vars.example)) for local push delivery, and keep deployment keys in Worker secrets.

## Deployment

```sh
cd worker
npm run deploy     # cf deploy (reads cloudflare.config.ts)
```

The Worker name is `sudoloco-hub` (deployed to `https://<hub>.workers.dev` or a custom domain). It needs no R2 bucket. Declared secrets in [`cloudflare.config.ts`](cloudflare.config.ts) are `SUDOLOCO_HOST_TOKEN`, `SUDOLOCO_PHONE_TOKEN`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT`.

Generate a VAPID keypair:

```sh
node -e "const {generateKeyPairSync}=require('crypto');const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});console.log('VAPID_PRIVATE_KEY='+privateKey.export({type:'pkcs8',format:'der'}).toString('base64'));const spki=publicKey.export({type:'spki',format:'der'});console.log('VAPID_PUBLIC_KEY='+spki.subarray(spki.length-65).toString('base64url'))"
```
