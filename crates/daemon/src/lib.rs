//! sudo-touchd — the root daemon of sudo-touch-v2.
//!
//! Owns the two local Unix sockets (`pam.sock` 0600, `agent.sock` 0660), the
//! persisted host state (`state.json` 0600), the `iroh` direct-device plane
//! (ALPN `/sudo-touch/1`), and the E2EE control plane uplink to the Cloudflare
//! Worker. See `ARCHITECTURE.md` for the full two-plane security contract:
//!
//! - `sudo` approvals are ONLY ever granted through a WebAuthn assertion
//!   verified against an enrolled passkey, arriving over an `iroh` stream from
//!   a pinned peer NodeID.
//! - The Worker never sees plaintext: everything posted to it is an
//!   `EncryptedEnvelope` (AES-256-GCM under the host's 32-byte E2EE key).
//! - Fail-fast offline: when nothing can possibly approve (disarmed, no
//!   passkey, offline with no reachable wake), the PAM helper is answered
//!   immediately so local fallback auth happens without a 60s hang.

pub mod agent;
pub mod decision;
pub mod iroh_node;
pub mod pairing;
pub mod pam;
pub mod screens;
pub mod state;
pub mod stream;
pub mod vm_gate;
pub mod webauthn;
pub mod worker;

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use sudo_touch_protocol::NotificationRules;

pub const DEFAULT_PAM_SOCKET: &str = "/run/sudo-touch/pam.sock";
pub const DEFAULT_AGENT_SOCKET: &str = "/run/sudo-touch/agent.sock";
pub const DEFAULT_DATA_DIR: &str = "/var/lib/sudo-touch";
/// WebAuthn Relyying-Party id used for rp_id_hash checks. Override with
/// `SUDO_TOUCH_RP_ID` (usually the PWA's registrable domain when a Worker URL
/// is configured).
pub const DEFAULT_WEBAUTHN_RP_ID: &str = "localhost";
/// How long a sudo challenge stays open for device approval.
pub const DEFAULT_SUDO_WAIT: Duration = Duration::from_secs(60);
/// Advisory context must never delay a sudo decision beyond this.
pub const AGENT_CONTEXT_TIMEOUT: Duration = Duration::from_millis(1500);
/// Blind Web Push wake budget during a sudo decision (fail-fast needs speed).
pub const PUSH_WAKE_TIMEOUT: Duration = Duration::from_secs(4);
/// Screenshot upload budget during request construction.
pub const SCREENSHOT_UPLOAD_TIMEOUT: Duration = Duration::from_secs(5);
/// Vault RPC bridge budget when a verified iroh peer calls into the agent.
pub const VAULT_BRIDGE_TIMEOUT: Duration = Duration::from_secs(30);
/// Default Face ID unlock duration on the isolated Vault lane (`/sudo-touch/vault/1`).
pub const DEFAULT_VAULT_TTL: Duration = Duration::from_secs(300);
/// Hard budget for a single pam.sock connection (the helper gives up at 65s).
pub const PAM_CONNECTION_TIMEOUT: Duration = Duration::from_secs(64);

/// Environment-derived runtime configuration. Everything has a root-installed
/// default; tests construct this struct directly against tempdirs.
#[derive(Debug, Clone)]
pub struct Config {
    pub pam_socket: PathBuf,
    pub agent_socket: PathBuf,
    pub data_dir: PathBuf,
    pub worker_url: Option<String>,
    pub webauthn_rp_id: String,
    pub hostname_override: Option<String>,
    pub disarmed: bool,
}

impl Config {
    pub fn from_env() -> Config {
        let data_dir = std::env::var("SUDO_TOUCH_DATA_DIR")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(DEFAULT_DATA_DIR));
        Config {
            data_dir,
            pam_socket: std::env::var("SUDO_TOUCH_SOCKET")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from(DEFAULT_PAM_SOCKET)),
            agent_socket: std::env::var("SUDO_TOUCH_AGENT_SOCKET")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from(DEFAULT_AGENT_SOCKET)),
            worker_url: std::env::var("SUDO_TOUCH_WORKER_URL")
                .ok()
                .map(|s| s.trim().trim_end_matches('/').to_string())
                .filter(|s| !s.is_empty()),
            webauthn_rp_id: std::env::var("SUDO_TOUCH_RP_ID")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| DEFAULT_WEBAUTHN_RP_ID.to_string()),
            hostname_override: std::env::var("SUDO_TOUCH_HOSTNAME")
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
            disarmed: std::env::var("SUDO_TOUCH_DISARMED")
                .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
                .unwrap_or(false),
        }
    }

    pub fn state_path(&self) -> PathBuf {
        self.data_dir.join("state.json")
    }
}

/// Read the machine hostname without pulling a crate for it.
pub fn system_hostname() -> String {
    std::fs::read_to_string("/etc/hostname")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "unknown-host".to_string())
}

/// Shared daemon context wired through every subsystem.
pub struct Ctx {
    pub state_path: PathBuf,
    pub state: Arc<Mutex<state::State>>,
    pub peers: Arc<iroh_node::PeerRegistry>,
    /// Peers connected specifically over `/sudo-touch/stream/1`.
    pub stream_peers: Arc<iroh_node::PeerRegistry>,
    /// Short-lived WebAuthn unlock sessions for `/sudo-touch/vault/1`.
    pub vault_sessions: Arc<iroh_node::VaultSessions>,
    pub pending: Arc<Mutex<HashMap<String, decision::PendingEntry>>>,
    pub agent: Arc<agent::AgentBus>,
    pub worker: Option<Arc<worker::WorkerClient>>,
    /// Phase 2: live screenshot cache served over iroh (Skip-R2).
    pub screens: Arc<screens::ScreenshotCache>,
    /// Phase 3: active Live Peek viewers keyed by peer NodeID.
    pub stream: Arc<stream::StreamSessions>,
    /// Quick Shell session ownership (`session_id -> peer_hex`) on `/stream/1`.
    pub shell_sessions: Arc<Mutex<HashMap<String, String>>>,
    /// Phase 2: routed peer-to-peer transfers keyed by transfer id.
    pub transfers: Arc<iroh_node::TransferTable>,
    pub rp_id: String,
    /// When `Some`, WebAuthn client_data origins must match exactly; otherwise
    /// any `https://` (or `http://localhost`) origin is accepted.
    pub expected_origin: Option<String>,
    /// Approval window per sudo request; tests shrink this.
    pub sudo_wait: Duration,
}

impl Ctx {
    /// Build a runtime context from a loaded state and config. Creates the
    /// Worker client when `worker_url` is configured.
    pub fn new(cfg: &Config, st: state::State) -> anyhow::Result<Arc<Ctx>> {
        let expected_origin = cfg.worker_url.as_ref().and_then(|url| {
            url.split("://")
                .nth(1)
                .and_then(|rest| rest.split('/').next())
                .map(|host| format!("{}://{host}", scheme_of(url)))
        });
        let worker = match &cfg.worker_url {
            Some(url) => Some(Arc::new(worker::WorkerClient::new(
                url,
                &st.host_id,
            )?)),
            None => None,
        };
        Ok(Arc::new(Ctx {
            state_path: cfg.state_path(),
            state: Arc::new(Mutex::new(st)),
            peers: Arc::new(iroh_node::PeerRegistry::new()),
            stream_peers: Arc::new(iroh_node::PeerRegistry::new()),
            vault_sessions: Arc::new(iroh_node::VaultSessions::new(DEFAULT_VAULT_TTL)),
            pending: Arc::new(Mutex::new(HashMap::new())),
            agent: Arc::new(agent::AgentBus::new()),
            worker,
            screens: Arc::new(screens::ScreenshotCache::new()),
            stream: Arc::new(stream::StreamSessions::new()),
            shell_sessions: Arc::new(Mutex::new(HashMap::new())),
            transfers: Arc::new(iroh_node::TransferTable::new()),
            rp_id: cfg.webauthn_rp_id.clone(),
            expected_origin,
            sudo_wait: DEFAULT_SUDO_WAIT,
        }))
    }

    pub fn rules(&self) -> NotificationRules {
        self.state.lock().unwrap().rules.clone()
    }

    pub fn host_id(&self) -> String {
        self.state.lock().unwrap().host_id.clone()
    }

    pub fn hostname(&self) -> String {
        self.state.lock().unwrap().hostname.clone()
    }

    pub fn disarmed(&self) -> bool {
        self.state.lock().unwrap().disarmed
    }

    pub fn host_signing_key(&self) -> anyhow::Result<ed25519_dalek::SigningKey> {
        self.state.lock().unwrap().host_signing_key()
    }

    pub fn host_pubkey_bytes(&self) -> [u8; 32] {
        self.state
            .lock()
            .unwrap()
            .host_pubkey_bytes()
            .unwrap_or([0u8; 32])
    }

    pub fn e2ee_key(&self) -> [u8; 32] {
        self.state.lock().unwrap().e2ee_key().unwrap_or([0u8; 32])
    }

    /// Persist the current state back to disk (tiny JSON write; call after any
    /// mutation that must survive restarts).
    pub fn persist_state(&self) -> anyhow::Result<()> {
        let st = self.state.lock().unwrap();
        st.save(&self.state_path)
    }

    /// Node ids (hex) of every paired peer.
    pub fn paired_node_ids(&self) -> HashSet<String> {
        self.state
            .lock()
            .unwrap()
            .paired_peers
            .iter()
            .map(|p| p.peer_node_id.to_ascii_lowercase())
            .collect()
    }

    /// True when at least one PAIRED peer currently holds a live iroh connection.
    pub fn has_connected_paired_peer(&self) -> bool {
        self.peers.has_connected_paired(&self.paired_node_ids())
    }

    /// Pairs of (hex node id, connection) for every PAIRED live connection.
    pub fn connected_paired_conns(&self) -> Vec<(String, iroh::endpoint::Connection)> {
        self.peers.connected_paired(&self.paired_node_ids())
    }

    /// Rebuild a Ctx sharing every Arc'd interior (state, peers, pending,
    /// agent, worker). Used by tests to tweak scalar knobs like `sudo_wait`.
    pub fn new_shallow_clone(base: &Ctx) -> Ctx {
        Ctx {
            state_path: base.state_path.clone(),
            state: base.state.clone(),
            peers: base.peers.clone(),
            stream_peers: base.stream_peers.clone(),
            vault_sessions: base.vault_sessions.clone(),
            pending: base.pending.clone(),
            agent: base.agent.clone(),
            worker: base.worker.clone(),
            screens: base.screens.clone(),
            stream: base.stream.clone(),
            shell_sessions: base.shell_sessions.clone(),
            transfers: base.transfers.clone(),
            rp_id: base.rp_id.clone(),
            expected_origin: base.expected_origin.clone(),
            sudo_wait: base.sudo_wait,
        }
    }
}

fn scheme_of(url: &str) -> &str {
    match url.split("://").next() {
        Some("http") => "http",
        _ => "https",
    }
}

/// Bind a Unix listener at `path`, creating the parent dir, removing a stale
/// socket file, and setting the requested mode (e.g. 0600 for pam.sock, 0660
/// for agent.sock).
pub fn bind_unix_socket(
    path: &std::path::Path,
    mode: u32,
) -> anyhow::Result<tokio::net::UnixListener> {
    use std::os::unix::fs::PermissionsExt;

    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| anyhow::anyhow!("creating socket dir {}: {e}", parent.display()))?;
    }
    if std::fs::symlink_metadata(path).is_ok() {
        // Stale socket from a previous run: replace it.
        std::fs::remove_file(path)
            .map_err(|e| anyhow::anyhow!("removing stale socket {}: {e}", path.display()))?;
    }
    let listener = tokio::net::UnixListener::bind(path)?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode))?;
    Ok(listener)
}

/// Short lowercase-hex helper (ids, digests) without a hex crate.
pub fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

/// Constant-time equality so pairing tokens never leak via timing.
pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff: u8 = 0;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// Seconds since the Unix epoch.
pub fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}
