# SudoLoco mesh technical preview

See [Activity on iPhone](../../docs/TASKS-PWA.md) and the [agent and passkey protocol](PASSKEYS.md). The general owner and reviewer routes below apply to operator-created fixtures. A signed request submitted to `POST /v1/agent/request` requires a fresh passkey decision. The adapter has no read or execution rights.

This Worker coordinates one owner's dependency graphs. Each task hashes a small UTF-8 test input with SHA-256. The coordinator checks the digest before accepting a result. The owner can delegate review to the PWA without handing it plan creation or node credentials.

The coordinator and each task have independent SQLite Durable Objects. The coordinator's transaction reserves and consumes permissions, records events and determines when dependent tasks are ready. Versioned TaskDO records mirror each task and its history. An alarm retries interrupted projections and expires outstanding claims. NodeRegistryDO indexes the 100 most recently updated graphs and reports configured nodes. A recent authenticated check-in means the node was seen in the past minute. It does not promise that a process is currently running.

## Run locally

Use Node 22.13+ or a newer supported LTS and Wrangler from this package's lockfile. From this directory run

```sh
npm ci
npm test
```

The tests start real local workerd processes with throwaway keys and SQLite state, including two independent auxiliary execution Workers. They exercise gate decisions, comments, stale revisions, a claim race, rejected outputs, replay across restart, concurrent service execution and cancellation. No test calls a remote provider.

Create a private directory for a new local instance outside the checkout. The optional service names must be unique, from edge0 through edge999. The stage script accepts MESH_NODES as a JSON map from pull node IDs to distinct 32–256 character URL-safe secrets. Set MESH_OWNER and MESH_REVIEWER to reuse an existing preview's roles. Otherwise the script generates them. Read secrets only from protected files and keep them out of logs and command arguments.

```sh
WRANGLER="$PWD/node_modules/.bin/wrangler"
ROOT=$(mktemp -d)
node stage.mjs "$ROOT/session" edge2 edge3
cd "$ROOT/session"
"$WRANGLER" dev --local --ip 127.0.0.1 -c wrangler.jsonc \
  -c edge2/wrangler.jsonc -c edge3/wrangler.jsonc
```

To include pull nodes, use `node --env-file=/private/path/mesh.env stage.mjs ...` with the same arguments. Put the PWA and browser guest's public files under the generated `assets/` directory before serving. Static assets are separate from the authenticated API at `/v1/`. The base configuration works without any auxiliary services. Use `npm run dev` in this directory with a local `.dev.vars` containing MESH_OWNER, MESH_NODES (at least the empty JSON object) and optionally MESH_REVIEWER. Keep the development server on loopback. Wrangler includes a local explorer with privileged access. Never publish its port or proxy the explorer. Phone access requires a trusted HTTPS origin with the intended assets and API routes.

## Request contract

Use `Authorization: Bearer <credential>` and `Content-Type: application/json` on writes. Credentials must be distinct. There is no cross-origin access or cookie authentication. This is a single workspace. Reviewers can see the entire workspace including test inputs, comments and history.

| Endpoint | Caller | Behavior |
|---|---|---|
| POST /v1/workflows | Owner | Validate a graph, persist it, dispatch automatic work and return the graph |
| GET /v1/workflows | Owner or reviewer | Recent summaries as `{workflows}` |
| GET /v1/workflows/:id | Owner or reviewer | Current revision, status, tasks and events |
| GET /v1/workflows/:id/tasks/:task | Owner or reviewer | Individual task mirror and events |
| GET /v1/nodes | Owner or reviewer | Endpoint names and last-seen times as `{nodes}` |
| POST /v1/workflows/:id/tasks/:task/:action | Owner or reviewer | Send `{revision}` for approve, deny or cancel and `{revision,comment}` for comment |
| POST /v1/workflows/:id/cancel | Owner or reviewer | Cancel all outstanding work with `{revision}` |
| POST /v1/nodes/:node/claim | Matching pull node | Send `{workflowId}` and receive `{task:null}` or `{workflowId,task,grant}` |
| POST /v1/nodes/:node/complete | Matching pull node | Send `{workflowId,grant,ok:true,output}` or `{workflowId,grant,ok:false}` |

A valid plan can look like this.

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

Plans allow 1–32 tasks. IDs use ASCII letters, digits, hyphens and underscores, up to 48 characters. The built-in edge TaskDO and configured service Workers may run immediately or require review. Every pull task requires explicit approval. The graph validates dependencies, including cycles. At most four different ready service endpoints are dispatched in a batch. Pull nodes can claim ready tasks independently. Dependencies order tasks and do not implicitly convey inputs or outputs.

A stale revision returns HTTP 409. Retrieve the workflow again before taking another action. A comment before execution invalidates an already queued approval. The owner may include a replacement `input` with a comment before the task starts, which forces review. Comments are durable history. An agent must explicitly read them and propose changes. Cancellation fences late results and cancels dependent work. A disconnected or cancelled running task has `executionUnconfirmed`. No retry or process termination is inferred.

## One-use fixture transfer

The optional transfer path moves a public test fixture from one pull node to another through the workflow's CoordinatorDO. First complete a SHA-256 task on the source node. The owner then sends a separate request to `POST /v1/workflows/:id/transfers` with the latest revision, taskId, source, destination, sha256 and bytes. Both endpoints must be configured pull nodes. The digest and size must match the completed task's exact UTF-8 bytes. The relay caps payloads at 32 KiB. The current task limit is stricter at 1024 bytes.

A hash approval never authorizes the transfer. To approve or deny a pending request, the owner or delegated reviewer sends the current revision to `POST /v1/workflows/:id/transfers/:transferId/approve` or the corresponding `/deny` route. The `/revoke` action closes any outstanding authority. Responses include the transfer, revision and updated workflow. A replacement request for the same source task revokes any earlier outstanding grant. The five-minute deadline starts at request creation. The workflow summary reports pendingTransfers separately from hash task status.

All four node actions use the node's bearer credential at `POST /v1/nodes/:node/transfer/:action`. Every request includes workflowId and transferId. The other fields are shown below.

| Action | Endpoint | Additional request fields | Result |
|---|---|---|---|
| offer | Source | None | One signed blob.put grant |
| upload | Source | grant, signature, data as padded base64 | Digest and size verified before storage |
| claim | Destination | None | One signed blob.get grant and the bytes |
| receipt | Destination | grant, signature, sha256 | Transfer marked consumed |

The two grants use independent nonces. Each signature covers UTF-8 bytes of the following exact JSON encoding using lowercase hex HMAC-SHA256 with the corresponding node key.

```js
JSON.stringify([domain, workflowId, grant.id, grant.taskId, grant.source,
  grant.destination, grant.sha256, grant.bytes, grant.nonce,
  grant.expiresAt, grant.operation])
```

The coordinator grant domain is `mesh-blob-v1`. The source upload proof uses `mesh-upload-v1` and the destination receipt uses `mesh-receipt-v1`. The destination verifies and commits locally before issuing its receipt. The coordinator removes its relay copy on the first atomic claim. A lost claim response or lost receipt never triggers automatic redelivery. Revoke or wait for expiration before requesting another transfer. Cancellation and expiration cannot erase plaintext already received by a node.

This route is for public test bytes only. The owner and coordinator already know the original input from the hash task. The receipt proves possession of a shared MAC key, not independent proof of storage or machine identity. No iroh-blobs transport, end-to-end encryption, arbitrary filesystem access or resume is implied.

## Grants and deployment boundaries

The grant's signature is lowercase hexadecimal HMAC-SHA256 with the endpoint's UTF-8 secret over UTF-8 bytes of

```js
JSON.stringify([workflowId, task.id, task.node, task.operation, task.input, grant.nonce, grant.expiresAt])
```

The lease is two minutes and expiresAt is Unix milliseconds. The coordinator atomically consumes the nonce when it records a valid report. Wrong digests, wrong endpoints, replays and late completions fail. Pull receipts rely on bearer authentication plus the original grant. Service Workers also atomically reserve the nonce in a separate SQLite ledger and return a result HMAC over the same array with `"sha256-result-v1"` prepended and output appended. Shared keys do not establish independent hardware identity or protect against compromise of the issuer.

Each optional execution Worker has a distinct Wrangler configuration with no public interface. The exported Executor RPC accepts one signed hash operation. For a hosted instance, provision a distinct MESH_EXECUTOR_KEY secret per service and set MESH_EXECUTOR_ID to the configured node ID. Bind each service's Executor entrypoint only to the coordinator. Populate the coordinator secrets MESH_OWNER, MESH_REVIEWER, MESH_NODES and MESH_WORKERS. MESH_WORKERS maps each service ID to its binding name and corresponding secret under the fields `binding` and `key`. The generated private local files show the exact shape. Deploy services before the coordinator. No hosted resources are created by staging or tests.

This preview stores the workflow and events in plaintext inside the workspace's Durable Objects. Keep credentials, files and sensitive text out of plans. Inputs are limited to 1024 bytes. These synthetic jobs exercise orchestration across authenticated endpoints. They do not provide arbitrary execution, iroh enrollment, independent WebAuthn approvals, private peer-to-peer file transfers, encrypted audit storage or proof of which physical computer ran a digest.

See [SQLite Durable Object storage](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/), [service binding RPC](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/rpc/) and [local multi-Worker configuration](https://developers.cloudflare.com/workers/local-development/multi-workers/).
