# iroh Relay Feasibility Probe

> **Maturity:** 🟡 **In Progress / Feasibility Probe — Loopback Only (Local-Only, Not in CI)**
> - **Scope:** Unauthenticated loopback diagnostic in local `workerd` proving two transient Durable Objects can complete a single fixed `["hello","ack"]` exchange over the US East `n0` relay using ephemeral `iroh 1.7.0` endpoints on ALPN `/sudoloco/hello/1`.
> - **Not Included:** No node discovery/lookup, no `iroh-blobs`, no disk persistence, no resume, no user input, no PWA enrollment, and no workload authority.
> - **CI & Workspace Posture:** Standalone `Cargo.toml` / `Cargo.lock` outside the root Rust workspace — **not** built or tested in `.github/workflows/ci.yml`, `scripts/verify.sh`, or `scripts/check-anomaly-pins.py` (tracked in [`docs/IMPROVEMENTS.md`](../../../../docs/IMPROVEMENTS.md)).

This local `workerd` harness ([`local.mjs`](local.mjs), [`local.capnp`](local.capnp), [`probe.rs`](probe.rs)) spawns two distinct transient `Hello` Durable Objects. Each opens an ephemeral `iroh` endpoint over `https://use1-1.relay.n0.iroh.link./`, pins the peer's public `EndpointId` in memory, and exchanges exactly one `"hello"` and `"ack"` over a bidirectional QUIC stream before closing. Neither peer accepts arbitrary payloads. Outbound WebSockets to `n0` are required, and peers plus the relay observe the ephemeral identifiers.

## Build & Run Locally

Prerequisites: Rust with the `wasm32-unknown-unknown` target, `wasm-bindgen` CLI `0.2.130`, and a local `workerd` binary. Use a separate `CARGO_TARGET_DIR` on constrained hosts. Run from `worker/mesh/volumes/iroh/`:

```sh
cargo build --release --target wasm32-unknown-unknown
wasm-bindgen --target web --remove-name-section --out-dir . \
  "${CARGO_TARGET_DIR:-target}/wasm32-unknown-unknown/release/probe.wasm"
WORKERD=/path/to/workerd bash local-test.sh
```

> [!NOTE]
> Pass `WORKERD=/path/to/workerd` explicitly: [`local-test.sh`](local-test.sh) otherwise falls back to `/tmp/slmesh/next/node_modules/.bin/workerd`.

A passing run starts `workerd` on `127.0.0.1:18952`, sends one loopback `curl` request, and asserts the output equals `["hello","ack"]`.

## Boundaries

- **Do not publish this harness.** It is an unauthenticated, loopback-only diagnostic; any hosted probe would require an authenticated entrypoint, bounded lifetime, and invocation limits.
- The handshake authenticates only the two in-memory ephemeral IDs and grants no workload authority.
- For the higher-level two-VM Unkernel proof that embeds `probe.wasm` via `Volume.signal`, see [`../README.md`](../README.md).
