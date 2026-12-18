# SudoLoco Mesh Coordinator (`sudoloco-mesh-preview`)

> **Maturity Split & Mandatory Disclosures:**
> - 🟢 **Hardened & `workerd`-Tested (1024-Byte SHA-256 Preview Scope):** Core `CoordinatorDO` / `TaskDO` DAG orchestration, Executor RPC (`executor/`), small-fixture one-use `transfers.mjs` (max `1,024` UTF-8 bytes task input / `32 KiB` relay cap), and WebAuthn passkey & signed agent request gates ([`src/passkeys.mjs`](src/passkeys.mjs), [`src/agents.mjs`](src/agents.mjs), [`src/machine-grant.mjs`](src/machine-grant.mjs)). Verified in real local `workerd` via `npm test` (CI job `mesh-worker`; currently omitted from `scripts/verify.sh`).
> - 🔴 **Incomplete / Critical Bugs (Tracked in [`docs/IMPROVEMENTS.md`](../../docs/IMPROVEMENTS.md)):** Wave 1–7 `/v1/*` control-plane routes (node enrollment/check-in, attestation, topology links, budgets, signed policy bundles, history/progress/cancellation reports) and Wave 2–4 libraries contain **active critical security and runtime bugs** and are tested only against **synchronous pure-Node DO mocks**, not real `workerd`.

See [Activity on iPhone](../../docs/TASKS-PWA.md), [passkey & agent request gates](PASSKEYS.md), [remote Unkernel machine access](MACHINE_ACCESS.md), [browser guest proof](browser/README.md), [Unkernel volumes preview](volumes/README.md), and [CLI planning/cloud adapters](../../scripts/mesh/README.md).

## Known Critical Bugs & Unwired Libraries (Do Not Treat as Shipped)

> [!CAUTION]
> Before exposing or relying on any Wave 1–7 `/v1/*` control-plane route beyond the core 🟢 SHA-256 / passkey / transfer preview, fix these verified defects (all tracked in [`docs/IMPROVEMENTS.md`](../../docs/IMPROVEMENTS.md)):
>
> 1. **Critical attestation trust bypass & TOCTOU nonce replay ([`src/index.mjs#L340-L398`](src/index.mjs#L340-L398), [`#L1110-L1113`](src/index.mjs#L1110-L1113)):** `NodeRegistryDO.attest` reads `trustedHardwareKeyHex` / `hardwareKeyHex` / `hardwarePublicKey` and `approvedMeasurements` / `measurements` from the **untrusted request body** *before* falling back to server `MESH_HARDWARE_KEYS` config, allowing a caller to self-supply trusted keys and measurements. In addition, `nodeAuthenticated()` accepts any `actor !== null` (including `reviewer` tokens), challenge consumption spans an `await` (TOCTOU replay window), and `SELECT nonce FROM attest_nonces` loads unbounded history into memory.
> 2. **Missing `await` breaks `/v1/nodes/:node/attest-challenge` in real `workerd` ([`src/index.mjs#L1169`](src/index.mjs#L1169)):** `registry(env).attestChallenge(node, body)` omits `await`. In real Cloudflare Durable Object RPC, every method call returns a Promise, causing `POST /v1/nodes/:node/attest-challenge` to fail with `503 Coordinator unavailable`.
> 3. **Enrolled Ed25519 nodes are locked out of task execution and transfers ([`src/index.mjs#L850-L875`](src/index.mjs#L850-L875), [`#L1208-L1225`](src/index.mjs#L1208-L1225)):** `POST /v1/workflows` admits Ed25519-enrolled nodes via `eligibleEnrolled()`, **but** `/v1/nodes/:node/{claim,complete,cancel-ack}` and `/v1/nodes/:node/transfer/*` authenticate only against static `MESH_NODES` bearer tokens and sign/verify grants with `nodes(this.env)[node]`.
> 4. **Pure-Node synchronous DO mocks mask `workerd` failures:** [`test/router-integration.test.mjs`](test/router-integration.test.mjs) returns live JS class instances directly from `env.REGISTRY.getByName()` without async RPC boundaries, which masked the missing `await` at `src/index.mjs:1169`. Only [`test/worker.test.mjs`](test/worker.test.mjs) (which invokes [`test/passkeys.mjs`](test/passkeys.mjs) and [`test/transfers.mjs`](test/transfers.mjs)) and [`test/machine-grant.test.mjs`](test/machine-grant.test.mjs) exercise real `workerd` / Miniflare.
> 5. **Unwired Wave 2–4 enforcement libraries:** [`src/policy.mjs`](src/policy.mjs), [`src/relay.mjs`](src/relay.mjs), [`src/streams.mjs`](src/streams.mjs), [`src/checkpoints.mjs`](src/checkpoints.mjs), and [`src/speculative.mjs`](src/speculative.mjs) are unit-tested only and never imported by [`src/index.mjs`](src/index.mjs) (`governance.mjs` uses `policy.mjs` solely during bundle validation). [`src/budgets.mjs`](src/budgets.mjs) and [`src/governance.mjs`](src/governance.mjs) store/return records via HTTP routes, but neither enforces spend limits or policy bundles during task dispatch or execution.

## Architecture (Built Today)

This Worker coordinates one owner's SHA-256 dependency graphs. Each task hashes a small UTF-8 test input (up to `1,024` bytes) with SHA-256, and the coordinator checks the digest before accepting a result. The owner can delegate review to the PWA (or passkey-enrolled devices — see [`PASSKEYS.md`](PASSKEYS.md)) without handing it plan creation or node credentials.

The coordinator (`CoordinatorDO`) and each task (`TaskDO`) use independent SQLite Durable Objects. `CoordinatorDO`'s `transactionSync` reserves and consumes permissions, records events, and advances dependent tasks; versioned `TaskDO` records mirror each task and its history; an alarm retries interrupted projections and expires outstanding claims. `NodeRegistryDO` indexes the `100` most recently updated workflow summaries and reports configured/enrolled nodes. A recent authenticated check-in means the node was seen in the past minute; it does not promise a process is still running.

## Run Locally & Test

Use Node 22.13+ (CI uses Node 24) and Wrangler from this package's lockfile. From `worker/mesh/` (and install `worker/mesh/volumes/` deps first so `psychoscript` resolves for unit tests):

```sh
(cd volumes && npm ci)
npm ci
npm test
```

`npm test` runs `node --test test/*.test.mjs` (CI job `mesh-worker`; not currently included in `scripts/verify.sh`):
- **Real `workerd` / Miniflare suites:** [`test/worker.test.mjs`](test/worker.test.mjs) (starts local `workerd` with throwaway keys, SQLite state, and two auxiliary Executor Workers, plus [`test/passkeys.mjs`](test/passkeys.mjs) and [`test/transfers.mjs`](test/transfers.mjs)) and [`test/machine-grant.test.mjs`](test/machine-grant.test.mjs) (Miniflare + synthetic over-sharing guest; set `REAL_GUEST=1` locally after building `volumes/` for a real Unkernel guest).
- **Pure-Node unit & sync-DO mock suites:** `router-integration.test.mjs`, `nodes.test.mjs`, `attestation.test.mjs`, `budgets.test.mjs`, `governance.test.mjs`, `policy.test.mjs`, `checkpoints.test.mjs`, `speculative.test.mjs`, `streams.test.mjs`, `relay.test.mjs`, `history.test.mjs`, `planner.test.mjs`, `device.test.mjs`, `agents.test.mjs`, `dispatch-clock.test.mjs`, `handover.test.mjs`, `browser-workspace.test.mjs`, `display.test.mjs`, `desktop-mux.test.mjs`. No test calls a remote cloud provider.

### Staging a Local Multi-Worker Instance

Create a private directory outside the checkout. Optional auxiliary service names must be unique (`edge0` through `edge999`). `stage.mjs` accepts `MESH_NODES` as a JSON map from pull node IDs to distinct 32–256 character printable ASCII secrets, and reuses `MESH_OWNER` / `MESH_REVIEWER` if set (generating throwaway secrets otherwise). Keep secrets out of logs and CLI arguments:

```sh
WRANGLER="$PWD/node_modules/.bin/wrangler"
ROOT=$(mktemp -d)
node stage.mjs "$ROOT/session" edge2 edge3
cd "$ROOT/session"
"$WRANGLER" dev --local --ip 127.0.0.1 -c wrangler.jsonc \
  -c edge2/wrangler.jsonc -c edge3/wrangler.jsonc
```

To include pull nodes, run `node --env-file=/private/path/mesh.env stage.mjs ...`. Put static PWA and browser guest files under the generated `assets/` directory before serving (static assets are separate from `/v1/*`). Without auxiliary services, `npm run dev` reads a local `.dev.vars` containing `MESH_OWNER`, `MESH_NODES` (at least `{}`), and optionally `MESH_REVIEWER`. Keep the dev server bound to loopback (`127.0.0.1`): Wrangler's local explorer has privileged access and must never be published or proxied.

## Request Contract

Use `Authorization: Bearer <credential>` (or `Authorization: Passkey <session>` on passkey-enabled review routes — see [`PASSKEYS.md`](PASSKEYS.md)) and `Content-Type: application/json` on writes (`64 KiB` body cap). Credentials must be distinct. There is no cross-origin access or cookie authentication. Reviewers can see the entire preview workspace, including test inputs, comments, and history.

### 🟢 Core Preview Routes (`workerd`-Tested)

| Endpoint | Caller | Behavior |
| :--- | :--- | :--- |
| `POST /v1/workflows` | Owner | Validate a 1–32 task SHA-256 graph, persist it, dispatch automatic edge/service work, and return the graph (`201`) |
| `GET /v1/workflows` | Owner or reviewer | Recent workflow summaries as `{ workflows }` (up to 100) |
| `GET /v1/workflows/:id` | Owner or reviewer | Current revision, status, tasks, transfers, and events |
| `GET /v1/workflows/:id/tasks/:task` | Owner or reviewer | Individual `TaskDO` mirror and events |
| `GET /v1/nodes` | Owner or reviewer | Configured, service, and enrolled nodes with `lastSeen` and `status` |
| `POST /v1/workflows/:id/tasks/:task/:action` | Owner or reviewer | `{ revision }` for `approve`, `deny`, `cancel`; `{ revision, comment }` (+ optional replacement `input` by owner before start) for `comment` |
| `POST /v1/workflows/:id/cancel` | Owner or reviewer | Cancel all outstanding tasks and active transfers with `{ revision }` |
| `POST /v1/nodes/:node/claim` | Matching static pull node | `{ workflowId }` -> `{ task: null }` or `{ workflowId, task, grant }` |
| `POST /v1/nodes/:node/complete` | Matching static pull node | `{ workflowId, grant, ok: true, output }` or `{ workflowId, grant, ok: false }` |
| `POST /v1/nodes/:node/cancel-ack` | Matching static pull node | Record worker cancellation acknowledgement (`{ workflowId, taskId, detail? }`) |
| `POST /v1/workflows/:id/transfers` (+ `/:transferId/{approve,deny,revoke}`) | Owner / reviewer | Request, approve, deny, or revoke a one-use fixture transfer (see below) |
| `POST /v1/nodes/:node/transfer/{offer,upload,claim,receipt}` | Matching static pull node | Source upload / destination claim & receipt for approved fixture transfer |
| `POST /v1/agent/request` | Enrolled Ed25519 agent | Submit a signed single-task SHA-256 request requiring fresh passkey approval (see [`PASSKEYS.md`](PASSKEYS.md)) |
| `POST /v1/passkeys/{invite,device-invite,revoke,enroll,challenge,login,logout,remove,machine,machine-control}` | Owner / browser / Passkey session | Passkey enrollment, review assertions, and Unkernel machine ticket issuance (see [`PASSKEYS.md`](PASSKEYS.md) & [`MACHINE_ACCESS.md`](MACHINE_ACCESS.md)) |

### 🔴 Wave 1–7 Control-Plane Routes (Pure-Node Mock-Tested Only / Known Bugs)

| Endpoint | Caller | Current Reality / Caveats |
| :--- | :--- | :--- |
| `POST /v1/nodes/invite`, `POST /v1/nodes/revoke` (`:node/revoke`) | Owner | Create/revoke Ed25519 node enrollment invites (`nodes.mjs`) |
| `POST /v1/nodes/enroll`, `POST /v1/nodes/:node/checkin` | Enrolling / enrolled Ed25519 node | Ed25519 enrollment and signed check-in (`nodes.mjs`); **cannot** authenticate to `/claim`, `/complete`, `/cancel-ack`, or `/transfer/*` yet (`src/index.mjs:850-875,1208-1225`) |
| `POST /v1/nodes/select` | Owner or reviewer | Eligibility filter (`selectEligibleNode`); also invoked when `task.select` + `node: "auto"` is supplied in `POST /v1/workflows` |
| `POST /v1/nodes/:node/attest-challenge` | Static node or owner/reviewer | **Broken in `workerd`:** missing `await` at `src/index.mjs:1169` |
| `POST /v1/nodes/:node/attest` | Static node or owner/reviewer | **Critical bypass:** reads `trustedHardwareKeyHex` & `approvedMeasurements` from request body before `MESH_HARDWARE_KEYS` (`src/index.mjs:364-377`), accepts `reviewer`, TOCTOU nonce race |
| `GET /v1/mesh/topology`, `POST /v1/mesh/links`, `POST /v1/mesh/links/:linkId/revoke` | Owner / reviewer (`GET`), Owner (`POST`) | Topology link registry persisted in `NodeRegistryDO` (`topology_links`); advisory metadata only |
| `GET /v1/policy/bundles`, `POST /v1/policy/bundles` | Owner / reviewer (`GET`), Owner (`POST`) | Verifies and stores signed policy bundles (`governance.mjs`), **not enforced** on task dispatch |
| `GET /v1/workflows/:id/budget`, `POST /v1/workflows/:id/budget/approve` | Owner or reviewer | Reads/updates per-workflow budget ledger (`budgets.mjs`), **not enforced** on task dispatch |
| `GET /v1/workflows/:id/{history,progress,cancellations}` | Owner or reviewer | Redacted hash-chained history export, cursor-sliced progress events, and cancellation report |

### Sample Plan

```json
{
  "agent": "opencode",
  "objective": "Compare a test input on two executors",
  "tasks": [
    {"id":"one","title":"Compute reference","node":"edge","operation":"sha256","input":"hello","approval":false},
    {"id":"two","title":"Verify separately","node":"edge2","operation":"sha256","input":"hello","approval":true,"dependsOn":["one"]}
  ]
}
```

Plans allow 1–32 tasks. IDs use ASCII letters, digits, hyphens, and underscores (up to 48 characters). Built-in `edge` (`TaskDO`) and configured service Workers may run immediately or require review; every pull task requires explicit approval. At most four distinct ready service endpoints dispatch per batch. Dependencies order tasks and do not convey inputs or outputs.

A stale revision returns HTTP `409`. A comment before execution invalidates a queued approval; an owner replacement `input` forces review. Cancellation fences late results and cancels dependent work. A disconnected or cancelled running task records `executionUnconfirmed` with no inferred retry or process termination.

## One-Use Fixture Transfer

The optional transfer path moves a public test fixture from one configured static pull node to another through `CoordinatorDO`. First complete a SHA-256 task on the source node, then `POST /v1/workflows/:id/transfers` with `{ revision, taskId, source, destination, sha256, bytes }`. Both endpoints must be configured pull nodes, and the digest and size must match the completed task's exact UTF-8 bytes (`32 KiB` relay cap; task inputs are capped at `1,024` bytes).

A hash approval never authorizes a transfer. Approve, deny, or revoke via `POST /v1/workflows/:id/transfers/:transferId/{approve,deny,revoke}` with `{ revision }`. A replacement request for the same source task revokes any earlier outstanding grant. The five-minute deadline starts at request creation.

Node transfer calls use `POST /v1/nodes/:node/transfer/:action` with `{ workflowId, transferId, ... }`:

| Action | Endpoint | Additional Request Fields | Result |
| :--- | :--- | :--- | :--- |
| `offer` | Source | None | One signed `blob.put` grant |
| `upload` | Source | `grant`, `signature`, `data` (padded base64) | Digest and size verified before temporary storage |
| `claim` | Destination | None | One signed `blob.get` grant and the bytes (relay copy deleted atomically) |
| `receipt` | Destination | `grant`, `signature`, `sha256` | Transfer marked `consumed` |

Each grant signature is lowercase hex HMAC-SHA256 with the corresponding node key over UTF-8 bytes of:

```js
JSON.stringify([domain, workflowId, grant.id, grant.taskId, grant.source,
  grant.destination, grant.sha256, grant.bytes, grant.nonce,
  grant.expiresAt, grant.operation])
```

Domains are `mesh-blob-v1` (coordinator grant), `mesh-upload-v1` (source upload proof), and `mesh-receipt-v1` (destination receipt). This path is for public test bytes only: the coordinator already sees the task input, and the receipt proves shared-key possession rather than machine identity. No `iroh-blobs` transport, E2EE, arbitrary filesystem access, or resume is implied (see [`scripts/mesh/blob/README.md`](../../scripts/mesh/blob/README.md) for the separate native loopback `iroh-blobs` preview).

## Grants & Deployment Boundaries

Task grant signatures use lowercase hex HMAC-SHA256 with the endpoint's UTF-8 secret over UTF-8 bytes of:

```js
JSON.stringify([workflowId, task.id, task.node, task.operation, task.input, grant.nonce, grant.expiresAt])
```

Leases last two minutes (`expiresAt` in Unix milliseconds). Nonces are consumed atomically on completion; service Workers also reserve nonces in their own SQLite ledger and return a result HMAC with `"sha256-result-v1"` prepended and `output` appended.

Each auxiliary execution Worker has a private Wrangler config (`executor/`) exporting only the `Executor` RPC entrypoint with distinct `MESH_EXECUTOR_KEY` and `MESH_EXECUTOR_ID`. Populate coordinator secrets `MESH_OWNER`, `MESH_REVIEWER`, `MESH_NODES`, and `MESH_WORKERS` (`{ "<node>": { "binding": "...", "key": "..." } }`). Deploy execution services before the coordinator.

This preview stores workflows and events in plaintext inside Durable Objects. Keep credentials, private files, and sensitive text out of plans.

See [SQLite Durable Object storage](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/), [service binding RPC](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/rpc/), and [local multi-Worker configuration](https://developers.cloudflare.com/workers/local-development/multi-workers/).
