# SudoLoco Architecture Contract

`SudoLoco` (formerly `sudo-touch-v2`) is a zero-trust, two-plane remote `sudo` approval, desktop notification forwarding, and tamper-evident audit system with a Rune UI compiled to WebAssembly (`wasm32-unknown-unknown`) and native headless PNG previews. The existing binary names (`sudo-touchd`, `sudo-touch-pam`, `sudo-touch-agent`, `sudo-touch-app`), crate names, and wire ALPNs (`/sudo-touch/auth/1`, `/sudo-touch/stream/1`, `/sudo-touch/vault/1`) remain unchanged for compatibility.

## Two-Plane Security Model

1. **Direct Device Auth, Stream & Vault Lanes (`iroh` QUIC P2P)**
   - Native `sudo-touchd` daemon (`crates/daemon`) runs an `iroh::Endpoint` with an Ed25519 `NodeID` and mounts three isolated ALPNs on its `Router`:
     - `/sudo-touch/auth/1`: pairing completion, live `sudo` challenges, Face ID WebAuthn assertions, sanitized optional deny reasons, `ContextFetch`, `PeerTransfer*`, and `vm-gate`.
     - `/sudo-touch/stream/1`: `voxl`-style Live Peek frames & opt-in remote input (requires `can_stream`).
     - `/sudo-touch/vault/1`: optional Deadbolt RPCs (requires `can_vault` and a 5-minute WebAuthn `VaultUnlock` session; refused on Auth/Stream lanes).
   - The browser/PWA (`crates/app` on `wasm32`) runs an `iroh` WASM endpoint (`default-features = false`) and dials each lane separately against the host's pinned `NodeID` via iroh relays (TLS 1.3 mutual authentication by `NodeID`).
   - **ALL** live `sudo` challenges, Face ID WebAuthn assertions, pairing completion handshakes, Live Peek streams, and optional Deadbolt vault RPCs transit **ONLY** over `iroh` between paired `NodeID`s with matching `PeerCapabilities`.
   - **Zero auth tokens or secrets in Cloudflare:** The Cloudflare Worker/Durable Object NEVER issues, proxies, or touches WebAuthn assertions, auth tokens, or Deadbolt secrets.

2. **Control & History Plane (Cloudflare Worker + SQLite Durable Object `UserHubDO` + R2)**
   - Serves the static Rune PWA (`dist/web/`).
   - Stores and fans out **end-to-end encrypted (`EncryptedEnvelope`)** data so the PWA is always live even when the host computer is asleep or offline:
     - `audit_log`: Append-only, hash-chained (`seq`, `prev_hash`, `hash`, `host_sig`) encrypted records of every `sudo` attempt (`ApprovedFaceId`, `Denied`, `Timeout`, `OfflineFailFast`, `LocalFallback`).
     - `notifications`: Encrypted desktop notifications forwarded from `org.freedesktop.Notifications`, already filtered by mute rules on the host.
     - `rules`: Synced encrypted `NotificationRules` (mute/priority per app, quiet hours, screenshot mode/blocklist/TTL).
     - `R2`: Encrypted screenshot blobs (`screenshots/<host_id>/<id>.enc`) with DO `alarm()` TTL cleanup.
     - **Blind Web Push wakeups:** Pure WebCrypto VAPID push notifications containing only a blind wake payload (`{ type: "wake", kind: "sudo" | "notification", id }`)—zero plaintext commands or secrets in Apple/Google push payloads.

## Host Process Privilege Separation

- **`sudo-touch-pam` (`crates/pam-helper`)**: Tiny PAM `pam_exec` client. Reads `PAM_USER`, `PAM_RUSER`, `PAM_TTY`, `PWD`, `/proc/<ppid>/cmdline` + ancestor chain (up to 5 parents), sends `PamRequest` over `/run/sudo-touch/pam.sock` (`0600`), exits `0` only if `{ approved: true }`.
- **`sudo-touchd` (`crates/daemon`, runs as `root`)**:
  - Owns `/run/sudo-touch/pam.sock` (`0600`), advisory `/run/sudo-touch/agent.sock` (`0660`), and dedicated `/run/sudo-touch/vault-agent.sock` (`0660`).
  - Owns `/var/lib/sudo-touch/state.json` (`0600`) with host Ed25519 keypair, E2EE shared key (`AES-256-GCM` key derived via X25519 / pairing secret, compatible with browser `crypto.subtle`), pinned iroh `NodeID`s, and WebAuthn credentials.
  - Verifies WebAuthn assertions / Ed25519 signatures locally.
  - **Fail-fast offline:** If no `iroh` peer is connected AND push wake fails (or host is offline/disarmed), immediately replies `{ approved: false, reason: "offline_fail_fast" }` so local Touch ID / password fallback happens immediately with no 60s hang.
  - **NEVER** accepts `sudo` approvals over `agent.sock` — `agent.sock` is strictly advisory context & forwarded notifications.
- **`sudo-touch-agent` (`crates/agent`, runs as unprivileged desktop user)**:
  - Passively observes `org.freedesktop.Notifications` over D-Bus without replacing the desktop shell (e.g. Quickshell).
  - Applies `NotificationRules` locally: `Muted` apps are dropped on the host before encryption/upload.
  - On `ContextRequest` over `agent.sock`: queries `hyprctl activewindow -j`, enforces `screenshot_blocklist` (default: `deadbolt`, `1password`, `keepassxc`, `bitwarden`, `gnome-keyring`), and if permitted captures active window or display via `grim` -> compact WebP/JPEG bytes.
  - Optional `deadbolt-plugin` feature (off by default in public builds) bridges verified `iroh` vault requests over the single-client `vault-agent.sock` connection, which the daemon restricts to `SUDO_TOUCH_AGENT_UID` using `SO_PEERCRED`; the local `deadbolt` CLI receives secrets over `stdin`.

## Canonical Wire Contracts (`crates/protocol`)

- `IROH_ALPN_AUTH = b"/sudo-touch/auth/1"` (alias `IROH_ALPN`), `IROH_ALPN_STREAM = b"/sudo-touch/stream/1"`, `IROH_ALPN_VAULT = b"/sudo-touch/vault/1"`
- `E2EE`: `AES-256-GCM` with 12-byte random nonce (`EncryptedEnvelope { version: 1, nonce_b64, ciphertext_b64, sender_pubkey_b64 }`).
- `AuditRecord`: canonical hash `SHA-256(seq || prev_hash || canonical_json(request, decision, exit_code, duration_ms))` signed by host Ed25519 key (`host_sig`). `verify_chain(&[AuditRecord], &host_pubkey)` validates contiguous `seq`, `prev_hash`, `hash`, and `host_sig`.

### Worker HTTP & WebSocket Endpoints (`worker/src/index.ts`)
- `GET /` and static assets: serves `dist/web/` PWA assets (`.wasm` as `application/wasm`).
- `GET /api/ws?role=host|client&hostId=...`: WebSocket Hibernation upgrade into `UserHubDO`. Relays opaque `EncryptedEnvelope` frames between host daemon and connected PWA clients.
- `POST /api/host/audit`: Host posts encrypted `AuditRecord` metadata + `encrypted_blob` + `screenshot_key` -> stored in DO SQLite, broadcast to WS clients.
- `GET /api/audit?limit=50&before_seq=...`: Returns paginated encrypted audit rows from DO SQLite.
- `POST /api/host/notifications`: Host posts encrypted notification -> stored in DO SQLite, broadcast to WS clients, optionally triggers blind Web Push.
- `GET /api/notifications?limit=50`: Returns encrypted notification rows.
- `POST /api/notifications/:id/read`: Marks notification read.
- `PUT /api/rules` & `GET /api/rules`: Stores/fetches encrypted `NotificationRules` blob (`rules` table) and notifies connected host via WS.
- `PUT /api/screenshots/:hostId/:id` & `GET /api/screenshots/:hostId/:id`: Stores/fetches opaque encrypted screenshot bytes in R2 with `expires_at` tracked in DO SQLite and purged via DO `alarm()`.
- `POST /api/push/subscribe` & `POST /api/push/wake`: Stores Web Push subscription; triggers blind VAPID Web Push wake.
- `GET /api/push/vapid`: Returns public VAPID key.
- **Explicit Prohibition:** NO `/api/approve`, NO `/api/deny`, NO `/api/auth/*`, NO `/api/vault/*` endpoints exist on the Worker/DO.
