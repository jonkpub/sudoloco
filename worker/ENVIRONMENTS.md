# Disposable Linux Environments (`POST /api/environments`)

> [!WARNING]
> 🔴 **Incomplete — Unbound in [`worker/cloudflare.config.ts`](cloudflare.config.ts):**
> Neither `UNKERNEL_ENVIRONMENTS` (private Fetcher service binding) nor `UNKERNEL_SANDBOX_URL` (separate `POST /api/sandbox/check` upstream URL) is wired to a backing provider Worker in [`cloudflare.config.ts`](cloudflare.config.ts). On the deployed `sudoloco-hub` Worker today:
> - `POST /api/environments` returns `configured: false` on `list`, **`503 runtime_unconfigured`** on `create` / `attach` / `resume` / `destroy`, and **`403 grant_unavailable`** on `grants` / `grant` / `check` / `receipt`.
> - `POST /api/sandbox/check` ([`src/sandbox.ts`](src/sandbox.ts)) returns `engine: "edge-stub"` (`ok: false, executed: false`).
> - Verification (`node --test test/environment-check.mjs`) runs **locally only** on Node 24+ `node:sqlite` with a **synthetic** service binding — not real `workerd`, not a live provider, and not yet wired into `.github/workflows/ci.yml` or `scripts/verify.sh` (tracked in [`docs/IMPROVEMENTS.md`](../docs/IMPROVEMENTS.md)).

[`src/environments.ts`](src/environments.ts) implements account-scoped lifecycle coordination and a revocable metadata ledger inside `UserHubDO` (`environments` and `environment_grants` SQLite tables). It requires a private Linux provider Worker for actual provisioning. The separate `POST /api/sandbox/check` endpoint ([`src/sandbox.ts`](src/sandbox.ts)) has zero `UserHubDO` access and must never address these boxes. Neither file bytes nor secret material belong in this API.

## Calling the Coordinator

Send a JSON `POST` (maximum `4,096` bytes, enforced in [`src/index.ts`](src/index.ts)) to `/api/environments` with the existing **host** relay authorization (`SUDOLOCO_HOST_TOKEN`). The phone relay credential (`SUDOLOCO_PHONE_TOKEN`) is rejected with `401`. The authenticated account selects the `UserHubDO` hub (`?hub=` query parameters are rejected). Route phone-originated requests through the paired host for local authorization; never copy the host credential to a phone.

Every action enforces strict field allowlists (`400 invalid_environment_request` on extra or malformed fields):

| `action` | Additional Required Fields | Result & Enforcement |
| :--- | :--- | :--- |
| `list` | None | `{ boxes, capacity: 32, configured: boolean }` — active non-destroyed, unexpired boxes ordered by `expires` |
| `create` | `host_id` (registered opaque ID <= 128 chars), `request_id` (UUIDv4) | Idempotent 1-hour (`3,600,000` ms) box lease per `request_id` within the retention window (`409 request_conflict` if reused for another host/source; `429 environment_limit` at 32 active boxes; `503 runtime_unconfigured` if unbound). Reuse the same `request_id` after a timeout. |
| `attach`, `resume` | `box_id` (UUIDv4) | Provider-confirmed `ready` box and 64-char lowercase hex `recipient` runtime node ID (must differ from `source`) |
| `destroy` | `box_id` (UUIDv4) | Marks box `destroying` **before** calling the provider so grant checks fail immediately even if provider disposal returns `502`. Retrying with the same `box_id` is idempotent once `destroyed`. |
| `grant` | `box_id`, `source`, `recipient`, `grant_id` (UUIDv4), `resource_id` (UUIDv4), `operation` (`"file-read"` or `"secret-use"`), `expires` (Unix ms integer) | Issues one immutable grant (capped at `128` grants per box and `15` minutes / `900,000` ms max lifetime, never exceeding `box.expires`). Requires an active `ready` box, configured service, and matching registered `(host_id, source)`. |
| `grants` | `box_id` (UUIDv4) | `{ grants }` — grant records ordered by `expires` with `revoked` and `received` flags |
| `check` | Same fields as `grant` except `expires` | Verifies active, matching, non-revoked, unexpired metadata grant (`403 grant_unavailable` on any mismatch) |
| `receipt` | Same fields as `check` (`operation` must be `"file-read"`) | Host acknowledgement of a file read (`received = 1`); rejects `"secret-use"` with `400` |
| `revoke` | `box_id`, `grant_id` (UUIDv4) | Sets `revoked = 1`, invalidating future checks for that grant immediately |

`source` and `recipient` are the registered host and runtime iroh NodeIDs as 64-character lowercase hexadecimal strings. The host generates random UUIDv4 identifiers for each `grant_id` and `resource_id`:

- For `file-read`, use the iroh transfer ID as `resource_id`.
- For `secret-use`, pass a random host-local mapping ID. The Worker must never receive the actual secret, its name, a vault locator, a bearer capability, or a filename.
- Revoke before rotating to fresh IDs. Revocation prevents future checks; it cannot erase bytes already received.

Each account is capped at `32` active leases (`1` hour each), `128` grants per box, and `15`-minute maximum grant lifetimes. Expired leases immediately stop validating (`410 environment_expired`). Tombstones and their grants are pruned lazily on subsequent requests once `24` hours (`86,400,000` ms) have elapsed past `expires`.

## Runtime Contract & Remaining Work

To move this surface out of 🔴 Unbound status:

1. **Bind `UNKERNEL_ENVIRONMENTS` in [`cloudflare.config.ts`](cloudflare.config.ts):** Attach a private `Fetcher` accepting `POST https://runtime.internal/environments` (`10s` timeout, `redirect: "error"`) with `{ action, box_id, source, expires }`. The provider must provision a unique Linux environment and unique 64-char hex runtime identity per `box_id`, keep retries idempotent, enforce hard expiry independently, bind all requests to `(source, box_id)`, and ensure `destroy` wins over any late `create`. Success returns `{ box_id, status: "ready", recipient }` (or `{ box_id, status: "destroyed" }` for `destroy`). Keep the check-only `UNKERNEL_SANDBOX_URL` provider strictly separate.
2. **Wire host, runtime, and PWA integration:** Both endpoints must authenticate the iroh peer independently and recheck local policy, expiry, and the exact current grant before use, failing closed on any disagreement. A metadata `check` alone cannot authorize a transfer or secret release. Receipts are host-reported metadata without proof of delivery: verify payload hashes over iroh before recording `receipt`, resolve secrets only inside the authorized runtime (never in the Worker), and tear down active sessions on disconnection or peer revocation.
3. **Wire tests into CI:** Add `test/environment-check.mjs` to `.github/workflows/ci.yml` and `scripts/verify.sh`, plus a real-`workerd` integration test once a provider Worker is bound.

## Local Tests (Synthetic Binding Only)

Run with Node 24+ from `worker/`:

```sh
cd worker
node --test test/environment-check.mjs
```

These tests exercise [`src/environments.ts`](src/environments.ts) against in-memory `node:sqlite` and a synthetic provider Fetcher — not `workerd` and not a deployed Linux provider.
