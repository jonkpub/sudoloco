# Unkernel Remote Machine & Volumes Feasibility Suite

> **Maturity:** 🟡 **In Progress / Feasibility Preview (Local-Only Real-Guest Tests — Not in CI)**
> - **Guest Capabilities & Limits:** Boots a **64 MiB**, single-CPU, no-JIT, **no-network** BusyBox Linux guest (`unkernel` WASM + JSPI) inside Cloudflare Durable Objects (`TaskHost` and `Machine`).
> - **Ephemeral RAM & Guest Root:** `Machine` shuts down the guest **90 seconds** after the last WebSocket disconnects (`pairing.mjs`), resetting all guest RAM, shells, and filesystem state (SQLite preserves pairing/enrollment metadata only). **Guest shells run as `root`:** structured `filesystem.*` scopes restrict the file RPC API, **not** root shell commands.
> - **Testing Posture:** All real-guest tests (`local-machine.mjs`, `session-test.mjs`, `REAL_GUEST=1 machine-grant.test.mjs`, `iroh/local-test.sh`, and remote preview runners `suite.mjs`/`local-vms.mjs`) are **local-only and omitted from CI**. CI job `mesh-worker` only runs `npm ci` here to provide `psychoscript` for `worker/mesh` unit tests (which also unit-test unwired [`display.mjs`](display.mjs) and [`desktop-mux.mjs`](desktop-mux.mjs) — neither is wired into [`index.mjs`](index.mjs), [`pairing.mjs`](pairing.mjs), or [`session.mjs`](session.mjs)).
> - **Known Security & Config Hardening Items (Tracked in [`docs/IMPROVEMENTS.md`](../../../docs/IMPROVEMENTS.md)):**
>   1. Raw `===` / `!==` secret string comparisons on `VOLUME_TEST_KEY` and `MACHINE_LINK` ([`index.mjs#L184`](index.mjs#L184), [`pairing.mjs#L67`](pairing.mjs#L67), [`pairing.mjs#L462`](pairing.mjs#L462)) instead of constant-time comparison.
>   2. Chunked `Transfer-Encoding` requests without `Content-Length` bypass body-size caps ([`index.mjs#L189`](index.mjs#L189) evaluates `Number(null) === 0 <= 1024`; [`pairing.mjs#L100-L103`](pairing.mjs#L100-L103) defaults missing `Content-Length` to `0` on `/v2/invite`).
>   3. Hardcoded preview origins in [`pairing.mjs`](pairing.mjs) and [`remote.mjs`](remote.mjs), plus [`cloudflare.config.ts`](cloudflare.config.ts) drift (see **Deployment Notes** below).

See [Activity on iPhone](../../../docs/TASKS-PWA.md), [Remote Unkernel interface access](../MACHINE_ACCESS.md), and [the loopback iroh relay probe](iroh/README.md).

## Interactive `Machine` Durable Object

`Machine` ([`pairing.mjs`](pairing.mjs) + [`session.mjs`](session.mjs)) is a separate Durable Object from the fixed `TaskHost` feasibility experiments below. Its authenticated WebSocket (`/v2/socket`, subprotocol `sudoloco-v2`) carries a real guest PTY (up to 4 shells, up to 4 concurrent viewers) and read-only structured file requests under `/root` (up to `32 KiB` per file).

- Passkey-brokered device sessions arrive over the private `DeviceService` RPC entrypoint (`MACHINE_HOST` binding in [`../wrangler.jsonc`](../wrangler.jsonc)), verified with HMAC-SHA256 grants and atomic SQLite nonce consumption before minting a one-use 15-second socket ticket (see [`../MACHINE_ACCESS.md`](../MACHINE_ACCESS.md)).
- Standalone `/v2/{invite,pair,open,revoke}` routes support single-use P-256 device pairing (`10`-minute invite, `12`-hour enrollment).
- **Persistence boundary:** SQLite keeps enrollment and consumed nonces. Guest memory, running shells, and `/root` files are ephemeral — they disappear **90 seconds** after all viewers disconnect or whenever Cloudflare evicts the DO.
- **No network & guest root:** The guest has no NIC, uses WSS via the Worker for browser traffic (independent of the `iroh` probe), and runs shells as guest `root`. Use disposable data only; restricting `filesystem.*` scopes does not confine shell commands.
- Browser assets in [`public/machine/`](public/machine/) bundle `xterm.js` and its fit addon with their upstream licenses.

## Fixed `TaskHost` & `Volume` Experiments

The authenticated `POST /` harness in [`index.mjs`](index.mjs) runs fixed feasibility proofs against `TaskHost` and `Volume` SQLite Durable Objects:

- `TaskHost` boots an Unkernel Linux instance via [`guest.mjs`](guest.mjs) with JSPI, precompiled `unkernel.wasm`, bundled BusyBox initrd, `1` CPU, `64 MiB` RAM (`32 MiB` failed the kernel's minimum memory check), `jit: false`, no display, no remote shell input, and no guest network adapter.
- `Volume` stores a single compare-and-swap slot (`<= 256` ASCII `[a-zA-Z0-9._-]` chars) with per-host 30-minute leases (`1,800,000` ms) and explicit detach.

## Reproduce Locally (No CI Coverage)

Prerequisites: Node 26 with JSPI (or Node runtime with WebAssembly JSPI), Rust with `wasm32-unknown-unknown`, and `wasm-bindgen` CLI `0.2.130`.

```sh
cd worker/mesh/volumes
npm ci
npm run build         # copies unkernel.wasm, bundles vm-bundle.mjs, builds iroh/ probe WASM
npm test              # runs node local-machine.mjs (local Unkernel PTY + PsychoScript policy proof)
node session-test.mjs # runs local multi-viewer session & scope enforcement against real unkernel.wasm
```

To also run the real Unkernel guest through Miniflare / `workerd` (`Machine` DO + `DeviceService`):

```sh
cd ../                # worker/mesh
REAL_GUEST=1 node --test test/machine-grant.test.mjs
```

> [!NOTE]
> `build.sh` compiles [`iroh/probe.rs`](iroh/probe.rs) into `probe.js` and `probe_bg.wasm`. Generated WASM and bundle outputs (`unkernel.wasm`, `vm-bundle.mjs`, `probe.js`, `probe_bg.wasm`) are gitignored. Check upstream licenses before distributing guest binaries, and keep credentials and private files out of guests and source control.

## Optional Remote Preview Checks

The scripts below target an authenticated remote preview Worker configured with `VOLUME_TEST_KEY` in a private `~/.config/sudoloco/mesh-preview/volumes.env` (note that [`remote.mjs`](remote.mjs) currently hardcodes a preview URL — verify or update the origin before running). Never pass private data; test leases last 30 minutes and expire/detach without deleting SQLite rows:

```sh
node local-vms.mjs    # boots two local 64 MiB VMs against remote Volume storage
node suite.mjs        # runs machine-test, overlap, and peer-test remotely and prints redacted JSON
```

- [`machine-test.mjs`](machine-test.mjs) — Exercises two PTYs on one guest (`machineProof` in [`machine.mjs`](machine.mjs)): writer reattach with same PID/TTY, reader file inspection, host `/proc` check, and denied prohibited write under PsychoScript. Both shells run as guest `root`.
- [`overlap.mjs`](overlap.mjs) — Rendezvous between two live VMs reading `/mnt/shared` and `/mnt/own`, proposing writes, and racing a single SQLite CAS commit at revision 1 so both observe the winning revision 2 via immutable `/mnt/shared/rev-N` materialization (not coherent shared RAM or general POSIX disk).
- [`peer-test.mjs`](peer-test.mjs) — Exchanges ephemeral `iroh 1.7.0` IDs via `Volume.signal`, sends fixed `hello`/`ack` over the US East `n0` relay ([`peer.mjs`](peer.mjs)), and reads them inside BusyBox. No guest-controlled networking, persistent enrollment, blob transfer, or direct UDP path is implied.
- [`remote.mjs`](remote.mjs) — Storage recovery check across an authorized redeploy: run `node remote.mjs start > /private/path/before.json`, redeploy, then run `node remote.mjs after /private/path/before.json` within the 30-minute lease to verify object ID persistence, fresh DO instance IDs, intact slot values, and selective detach.

## Deployment Notes (`cloudflare.config.ts` Drift)

> [!WARNING]
> Reconcile [`cloudflare.config.ts`](cloudflare.config.ts) before attempting a fresh deploy:
> 1. [`cloudflare.config.ts`](cloudflare.config.ts) imports `@cloudflare/config`, which is **not** declared in [`package.json`](package.json) (only `wrangler`, `esbuild`, `unkernel`, and `psychoscript` are installed).
> 2. [`cloudflare.config.ts`](cloudflare.config.ts) exports SQLite Durable Objects `Machine`, `TaskHost`, and `Volume` (worker name `sudoloco-mesh-volumes-preview`, `assets.runWorkerFirst: ["/v2/*"]`), **but omits** the `DeviceService` WorkerEntrypoint exported by [`index.mjs`](index.mjs) (required by `worker/mesh/wrangler.jsonc`'s `MACHINE_HOST` service binding) and omits secret declarations (`VOLUME_TEST_KEY`, `MACHINE_LINK`).
> 3. [`prepare-preview.sh`](prepare-preview.sh) includes a v1→v0 `.cloudflare/output/` compatibility bridge written for older `cf 0.15` CLIs (`cf deploy --prebuilt --dry-run`); verify your installed `cf` CLI version and dry-run output before deploying with `--secrets-file` pointing to a dedicated `volumes.env`.

This preview uses test credentials (`VOLUME_TEST_KEY`, `MACHINE_LINK`), not a production enrollment service. Do not attach production hub bindings, account secrets, or reviewer keys.
