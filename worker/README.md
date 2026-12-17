# sudo-touch worker — control & history plane

Cloudflare Worker + SQLite Durable Object for `sudo-touch-v2`. This is the
**control & history plane** only: it stores and fans out end-to-end encrypted
envelopes so the PWA stays live even when the host is asleep. All `sudo`
approvals, Face ID WebAuthn assertions, and Deadbolt vault access transit the
separate iroh P2P plane between paired NodeIDs — **never** this Worker.

## Security invariant

This plane has, by design, **no** `/api/approve`, `/api/deny`, `/api/auth/*`,
or `/api/vault/*` endpoints, and it never receives or stores plaintext
commands, WebAuthn assertions, or Deadbolt secrets. Everything persisted is an
opaque AES-256-GCM `EncryptedEnvelope` produced by the host. A test asserts
both the 404s and the absence of the routes in source.

Every `/api/*` HTTP request and WebSocket upgrade requires an
`Authorization: Bearer v1.<tenant>.<signature>` credential. The signature is
HMAC-SHA-256 under the Worker's `CONTROL_PLANE_AUTH_SECRET`; the authenticated
tenant, never the caller's `hub` query, selects the `UserHubDO`. The daemon
receives its tenant token during provisioning and sends it to a paired PWA only
inside the authenticated iroh `PairAck`.

P2P file transfers are coordinated here by **signaling only**: `POST
/api/transfers/offer` broadcasts offer metadata (`transfer_id`, host ids,
`from_iroh_node_id`, `filename` ≤ 256, `size_bytes`, `sha256`), and its
strict field allowlist rejects any byte-bearing field (`data`, `bytes`,
`content`, …) with `400` — the file itself travels directly over iroh.

## Layout

- `src/index.ts` — Worker: static PWA assets + the API router.
- `src/hub_do.ts` — `UserHubDO`: SQLite tables (`hosts`, `audit_log`,
  `notifications`, `rules`, `push_subscriptions`, `screenshots_meta`),
  WebSocket hibernation fanout, R2 screenshot TTL sweeper (`alarm()`).
- `src/webpush.ts` — blind Web Push: pure-WebCrypto VAPID (RFC 8292) +
  `aes128gcm` payload encryption (RFC 8291). Zero Node dependencies.
- `src/http.ts` — strict JSON body parsing with field allowlists.
- `cloudflare.config.ts` — typed `cf/config` configuration.
- `vite.config.ts` — serves the PWA built into `../dist/web` as static assets.
- `test/hub.test.ts` — Vitest suite run inside the Workers runtime.

## HTTP & WebSocket API

Routes may include `?hub=<tenant>` as a compatibility assertion. A missing or
different tenant is never selected from the query: the signed bearer token is
the sole source of the Durable Object name.

| Route | Description |
| --- | --- |
| `GET /` | static PWA from `../dist/web` (served by the `ASSETS` binding) |
| `GET /api/ws?role=host\|client&hostId=…` | WebSocket upgrade into `UserHubDO` (Hibernation API). Host frames are relayed to watching clients; client frames are never relayed. |
| `POST /api/host/register` | host registration / re-registration (`host_id`, `hostname`, `iroh_node_id`, `pubkey`) |
| `POST /api/host/heartbeat` | refresh `last_seen_at` |
| `GET /api/hosts?limit=…` | list registered hosts (`host_id`, `hostname`, `iroh_node_id`, `pubkey`, `last_seen_at`) |
| `POST /api/transfers/offer` | Brain-coordinated transfer **signaling**: broadcast a strictly validated, metadata-only `transfer_offer` frame to the target host's daemon and its watchers; the file bytes move over the iroh P2P plane — never this Worker, DO, or R2 |
| `POST /api/host/audit` | append a hash-chained encrypted audit row (+ optional `screenshot_key`, `push`); broadcasts to clients, optional blind push wake |
| `GET /api/audit?hostId=…&limit=…&before_seq=…` | paginated audit rows (also a global feed via `before=`) |
| `POST /api/host/notifications` | append encrypted notification; broadcast + blind push wake |
| `GET /api/notifications?limit=…&before_id=…` | paginated notifications |
| `POST /api/notifications/:id/read` | mark one notification read |
| `PUT /api/rules` / `GET /api/rules` | store / fetch the opaque E2EE `NotificationRules` blob; `PUT` nudges hosts over WS |
| `PUT /api/screenshots/:hostId/:id?ttl=…` | store opaque encrypted bytes in tenant-namespaced R2 (`tenants/<tenant>/screenshots/<hostId>/<id>.enc`) |
| `GET /api/screenshots/:hostId/:id` | fetch screenshot bytes (404 once TTL-expired; `alarm()` purges R2 + SQLite) |
| `POST /api/push/subscribe` | store a Web Push subscription |
| `POST /api/push/wake` | fire a blind wake: `{ type: "wake", kind, id }` |
| `GET /api/push/vapid` | the VAPID public key for `PushManager.subscribe` |

The DO enforces audit-chain contiguity at rest: appends must continue the
per-host `seq`/`prev_hash` chain or the append is rejected with `409` and the
expected head, so a host can resync before retrying.

## Setup

```sh
cd worker
npm install        # installs cf, vite, vitest, and the Cloudflare plugins
npm run typecheck  # tsc over src + configs, then over the test project
npm test           # 57 tests inside the Workers runtime (workerd)
```

Local dev:

```sh
npm run dev        # cf dev -> vite dev server (assets from ../dist/web)
```

Copy `.dev.vars.example` to `.dev.vars`, replace the VAPID values, and generate
at least 32 random bytes for `CONTROL_PLANE_AUTH_SECRET`. Keep real values out
of git and deploy them as secrets.

Issue a tenant token with the same secret, then configure the daemon with the
result as `SUDO_TOUCH_WORKER_TOKEN` (the token is a credential; do not put it in
the pairing URL):

```sh
CONTROL_PLANE_AUTH_SECRET='<same Worker secret>' TENANT='primary' node -e '
const {createHmac}=require("crypto");
const tenant=process.env.TENANT;
if (!/^[A-Za-z0-9_-]{1,64}$/.test(tenant)) throw new Error("invalid tenant");
const body=`sudo-touch-worker-auth:v1:${tenant}`;
const sig=createHmac("sha256",process.env.CONTROL_PLANE_AUTH_SECRET).update(body).digest("base64url");
console.log(`v1.${tenant}.${sig}`);'
```

Deploy:

```sh
npm run deploy     # cf deploy (reads cloudflare.config.ts)
```

The Worker name is `sudo-touch-hub`; it expects the R2 bucket
`sudo-touch-screenshots` (create it via `cf r2 bucket create …` or let your
provisioning tool), and the declared secrets `VAPID_PUBLIC_KEY`,
`VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, and `CONTROL_PLANE_AUTH_SECRET`.

Generate a VAPID keypair:

```sh
node -e "const {generateKeyPairSync}=require('crypto');const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});console.log('VAPID_PRIVATE_KEY='+privateKey.export({type:'pkcs8',format:'der'}).toString('base64'));const spki=publicKey.export({type:'spki',format:'der'});console.log('VAPID_PUBLIC_KEY='+spki.subarray(spki.length-65).toString('base64url'))"
```
