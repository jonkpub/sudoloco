# SudoLoco Browser Guest Proof

> **Maturity:** 🟡 **In Progress / Preview (Manual Playwright only; `workspace-store.mjs` unwired)**
> - **Workload Scope:** Runs a disposable Alpine/BusyBox Unkernel guest inside Chromium to verify **one 1,024-byte UTF-8 SHA-256 task** and one bounded fixture transfer — not general-purpose workloads.
> - **Testing Posture:** Browser guest flows ([`check.mjs`](check.mjs), [`prove.mjs`](prove.mjs), [`demo.mjs`](demo.mjs)) are **manual local Playwright runs only (not in CI)**. [`workspace-store.mjs`](workspace-store.mjs) has pure-Node unit tests ([`../test/browser-workspace.test.mjs`](../test/browser-workspace.test.mjs), CI job `mesh-worker`), **but is not wired** into `browser.html`, `connect.js`, or `kernel.js`.
> - **Post-`site/` Extraction Caveat (Tracked in [`docs/IMPROVEMENTS.md`](../../../docs/IMPROVEMENTS.md)):** [`stage.sh`](stage.sh) expects a built `guest/` asset bundle (formerly `site/dist`) plus `esbuild`, and [`prove.mjs`](prove.mjs) currently resolves `playwright` via `../../../site/package.json`. Until Playwright and guest assets are relocated out of the extracted `site/` tree, running `stage.sh` / `prove.mjs` requires supplying an external built site checkout (or setting `NODE_PATH` and `ESBUILD` for `stage.sh`).

This preview verifies a small public release sample across the mesh coordinator and a browser-hosted Unkernel Linux guest. A local CLI agent proposes task ordering and titles, local code fixes the endpoints, operation (`sha256`), and input, and human reviewers authorize each task and the single bounded transfer. No arbitrary command from a model or network request runs on the host.

## Local Integration Check (Loopback Only)

Create a disposable local mesh Worker directory with distinct `MESH_OWNER`, `MESH_REVIEWER`, `linux`, and `browser` credentials (see [`../README.md`](../README.md)). Stage the browser guest assets (`alpine.erofs`, `web.mjs`, `unkernel.wasm`, `_chunks`, plus bundled `kernel.js`) before starting Wrangler:

```sh
# From repository root; <site-dist> must contain guest/ assets and sibling node_modules/
# (or override with NODE_PATH=... ESBUILD=...)
bash worker/mesh/browser/stage.sh <site-dist> "$SESSION/assets"
```

Pass a third argument pointing to a built PWA `dist/web` directory to stage the Tasks dashboard alongside `/browser`. Start the isolated local Worker on loopback port `8792` (or set `MESH_TEST_PORT`), then run:

```sh
node --env-file="$SESSION/.dev.vars" worker/mesh/browser/check.mjs
```

[`check.mjs`](check.mjs) runs a local Python sender (`scripts/mesh/mesh.py` + `scripts/mesh/transfer.py`) under the `linux` label and boots a fresh Alpine Unkernel guest inside Chromium via [`prove.mjs`](prove.mjs) against `/browser`. The guest receives bytes over a read-only mount, copies them into its disposable filesystem, computes the SHA-256 digest with BusyBox, reserves the nonce in IndexedDB before execution, submits a signed receipt, and confirms a duplicate `claim` returns HTTP `409`.

### Unwired Workspace Store Unit Tests (In CI)

[`workspace-store.mjs`](workspace-store.mjs) is not yet connected to the live browser guest UI, but its pure-Node unit suite runs in CI job `mesh-worker`:

```sh
cd worker/mesh
node --test test/browser-workspace.test.mjs
```

## Manual Hosted Preview Replay

Install Tasks from your preview origin (`https://<mesh-preview>.workers.dev/app/?tasks=1`) in Safari via **Share → Add to Home Screen**. Open the installed PWA and connect with the preview reviewer credential (stored privately outside the repo, e.g., `~/.config/sudoloco/mesh-preview/reviewer.txt`). Existing host `sudo` passkeys do not authorize mesh actions.

From the checkout root (requires Node 22.13+, Python 3.9+, Playwright Chromium, authenticated OpenCode/Codex CLIs, and local preview credentials in `~/.config/sudoloco/mesh-preview/preview.env`):

```sh
node worker/mesh/browser/demo.mjs          # uses opencode-codex planner
node worker/mesh/browser/demo.mjs codex    # uses codex planner directly
```

> [!NOTE]
> [`demo.mjs`](demo.mjs) currently embeds a hardcoded preview worker URL instead of reading `MESH_URL` from the environment (tracked in [`docs/IMPROVEMENTS.md`](../../../docs/IMPROVEMENTS.md)). Review the target URL before running against any hosted deployment.

Review task inputs and destinations on the phone, approve the two service Workers, Mac, and browser tasks individually (the `edge` baseline runs automatically), and approve the separate Mac-to-browser transfer request (`10`-minute task deadline, `5`-minute transfer deadline). Denying any step aborts and revokes/cancels the run. Never place private workspaces, credentials, or secrets in preview plans: the coordinator stores inputs and comments in plaintext.

For other agent adapters see [`scripts/mesh/README.md`](../../../scripts/mesh/README.md).

## Boundaries

- Coordinator-relayed fixture transfer is capped at `1,024` bytes of public task input; this is **not** an `iroh-blobs` or E2EE transfer path.
- Shared HMAC keys provide coordinator/endpoint authentication only; they do not establish hardware identity or prove arbitrary program execution.
- Live Peek, Quick Shell, host enrollment, and `sudo` approval lanes remain strictly separate from this browser guest preview.
