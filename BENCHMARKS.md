# sudo-touch-v2 / sudoloco Benchmarks

Measured directly on this host using:

```sh
CARGO_PROFILE_DEV_DEBUG=0 cargo run --release -p sudo-touchd --bin bench_sudoloco
```

## Test Environment

- **Host / Kernel**: `Linux 7.3.0-11-1-ARCH aarch64 GNU/Linux` (`Arch Linux ARM`)
- **CPU**: Apple M1 Pro (`Icestorm-M1-Pro` / `Firestorm-M1-Pro`), 8 CPUs (`aarch64`)
- **Rust Toolchain**: `rustc 1.100.0 (0ef1bc386 2026-11-09)` / `cargo 1.100.0 (3acc79c0c 2026-11-05)`
- **Build Profile**: `--release` (`opt-level = "s"`)

---

## 1. Direct `iroh` 1.7 QUIC Connection & Signed Challenge Round-Trip (`N=30`)

Two local `iroh::Endpoint` instances on loopback (`presets::Minimal`, `RelayMode::Disabled`, ALPN `/sudo-touch/auth/1`). Each steady-state iteration opens a fresh bidirectional QUIC stream, sends a WebAuthn ES256/P-256 signed `IrohMessage::ApproveWebAuthn`, verifies the assertion via `sudo_touchd::webauthn::verify_assertion`, and returns `IrohMessage::DecisionResult`.

| Metric | Measured Value |
|---|---|
| Cold handshake (endpoint bind + QUIC connect + first verified round-trip) | `10.636 ms` |
| Steady-state signed round-trip `min` (`N=30`) | `0.413 ms` |
| Steady-state signed round-trip `mean` (`N=30`) | `0.527 ms` |
| Steady-state signed round-trip `p50` (`N=30`) | `0.487 ms` |
| Steady-state signed round-trip `p95` (`N=30`) | `0.671 ms` |
| Steady-state signed round-trip `p99` (`N=30`) | `1.003 ms` |
| Steady-state signed round-trip `max` (`N=30`) | `1.003 ms` |

## 2. Direct `iroh` Context Screenshot Payload Transfer (`N=20`, 64 KiB)

Round-trip `IrohMessage::ContextFetch` -> `IrohMessage::ContextBlob` (64 KiB payload base64-encoded and decoded on receipt) over `/sudo-touch/auth/1`:

| Metric | Measured Value |
|---|---|
| `p50` latency (`N=20`) | `0.586 ms` |
| `p95` latency (`N=20`) | `1.035 ms` |
| `mean` latency (`N=20`) | `0.632 ms` |
| Median throughput (`64 KiB / p50`) | `106.65 MiB/s` |

## 3. Cryptographic Sign / Verify / E2EE Seal-Open (`N=1000`)

| Operation | Mean (`us/op`) | p50 (`us/op`) | Throughput (`ops/s`) |
|---|---|---|---|
| `ed25519_sign` (32-byte digest) | `16.18 us/op` | `16.08 us` | `61804 ops/s` |
| `ed25519_verify` (32-byte digest) | `36.33 us/op` | `36.12 us` | `27526 ops/s` |
| `audit_sign_and_verify_chain` (`sign_audit_record` + `verify_chain`) | `63.48 us/op` | `62.54 us` | `15753 ops/s` |
| `aes256gcm_1kib_seal` (`seal_bytes`, 1 KiB payload) | `11.20 us/op` | `11.08 us` | `89280 ops/s` |
| `aes256gcm_1kib_open` (`open_bytes`, 1 KiB payload) | `11.08 us/op` | `11.00 us` | `90212 ops/s` |
| `aes256gcm_1kib_seal_open` (1 KiB round-trip) | `22.29 us/op` | `22.08 us` | `44872 ops/s` |

## 4. PsychoScript Policy Sandbox (`N=500`)

| Operation | Mean (`us/op`) | p50 (`us/op`) | p95 (`us/op`) | Throughput (`ops/s`) |
|---|---|---|---|---|
| `routeNotification` | `34.00 us/op` | `32.96 us` | `35.17 us` | `29408 ops/s` |
| `evaluateSudo` | `36.66 us/op` | `36.12 us` | `38.79 us` | `27278 ops/s` |
| `ForbiddenAutoAllow` enforcement (`return "allow"` rejected) | `27.81 us/op` | `27.46 us` | `28.92 us` | `35964 ops/s` |

## 5. Offline Fail-Fast Decision (`N=100`)

`sudo_touchd::decision::decide_sudo` with 1 paired peer, no connected peer, and no reachable push wake (`OfflineFailFast`):

| Metric | Measured Value |
|---|---|
| `min` (`N=100`) | `45.92 us` |
| `mean` (`N=100`) | `48.82 us` |
| `p50` (`N=100`) | `47.42 us` |
| `p95` (`N=100`) | `53.88 us` |
| `p99` (`N=100`) | `70.12 us` |
| `max` (`N=100`) | `79.08 us` |
| Speedup vs. legacy 60 s PAM wait (`p50`) | `1265396x faster` |

## 6. PWA WASM Bundle Size (`dist/web/app_bg.wasm`)

| Format | Size |
|---|---|
| Raw WASM (`dist/web/app_bg.wasm`) | `23061654 bytes` (`21.99 MiB`) |
| `gzip -c` (measured by `bench_sudoloco`) | `8513134 bytes` (`8.12 MiB`) |
| `build-web.sh` (`gzip.compress(..., mtime=0)`) | `8,448,641 bytes` |

## Raw `bench_sudoloco` Output

```text
=== 1. Direct iroh 1.7 QUIC Connection & Signed Challenge Round-Trip (N=30) ===
cold_handshake_ms: 10.636 ms
signed_roundtrip_ms (N=30): min=0.413 mean=0.527 p50=0.487 p95=0.671 p99=1.003 max=1.003

=== 2. Direct iroh Context Screenshot Payload Transfer (N=20, 64 KiB) ===
context_64kib_transfer (N=20): p50=0.586 ms p95=1.035 ms mean=0.632 ms throughput=106.65 MiB/s

=== 3. Cryptographic Sign / Verify / E2EE Seal-Open (N=1000) ===
ed25519_sign (N=1000): mean=16.18 us/op p50=16.08 us (61804 ops/s)
ed25519_verify (N=1000): mean=36.33 us/op p50=36.12 us (27526 ops/s)
audit_sign_and_verify_chain (N=1000): mean=63.48 us/op p50=62.54 us (15753 ops/s)
aes256gcm_1kib_seal (N=1000): mean=11.20 us/op p50=11.08 us (89280 ops/s)
aes256gcm_1kib_open (N=1000): mean=11.08 us/op p50=11.00 us (90212 ops/s)
aes256gcm_1kib_seal_open (N=1000): mean=22.29 us/op p50=22.08 us (44872 ops/s)

=== 4. PsychoScript Policy Sandbox (N=500) ===
routeNotification (N=500): mean=34.00 us/op p50=32.96 us p95=35.17 us (29408 ops/s)
evaluateSudo (N=500): mean=36.66 us/op p50=36.12 us p95=38.79 us (27278 ops/s)
ForbiddenAutoAllow (N=500): mean=27.81 us/op p50=27.46 us p95=28.92 us (35964 ops/s)

=== 5. Offline Fail-Fast Decision (N=100) ===
offline_fail_fast (N=100): min=45.92 us mean=48.82 us p50=47.42 us p95=53.88 us p99=70.12 us max=79.08 us (vs 60s legacy: 1265396x faster)

=== 6. PWA WASM Bundle Size ===
app_bg.wasm: raw=23061654 bytes (21.99 MiB) | gzip=8513134 bytes (8.12 MiB)
```
