//! loco — the root daemon of sudoloco-v2.
//!
//! Owns the local Unix sockets (`pam.sock` 0600, advisory `agent.sock` 0660,
//! single-client `vault-agent.sock` 0660, and secret-release `secret.sock` 0660),
//! the persisted host state
//! (`state.json` 0600), the `iroh` direct-device plane (ALPN
//! `/sudoloco/1`), and the E2EE control plane uplink to the Cloudflare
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

pub mod admin;
#[cfg(feature = "alpha")]
pub mod alpha;
pub mod agent;
pub mod decision;
pub mod iroh_node;
pub mod pairing;
pub mod pam;
pub mod screens;
pub mod secret;
pub mod state;
pub mod stream;
#[cfg(not(feature = "alpha"))]
pub mod vm_gate;
pub mod webauthn;
pub mod worker;

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use sudoloco_protocol::NotificationRules;

#[cfg(feature = "alpha")]
pub const DEFAULT_PAM_SOCKET: &str = sudoloco_protocol::ALPHA_PAM_SOCKET;
#[cfg(not(feature = "alpha"))]
pub const DEFAULT_PAM_SOCKET: &str = "/run/sudoloco/pam.sock";
pub const DEFAULT_AGENT_SOCKET: &str = "/run/sudoloco/agent.sock";
#[cfg(all(feature = "alpha", target_os = "macos"))]
pub const DEFAULT_DATA_DIR: &str = "/var/db/sudoloco-alpha";
#[cfg(all(feature = "alpha", not(target_os = "macos")))]
pub const DEFAULT_DATA_DIR: &str = "/var/lib/sudoloco-alpha";
#[cfg(not(feature = "alpha"))]
pub const DEFAULT_DATA_DIR: &str = "/var/lib/sudoloco";
/// A phone cannot reach the host's loopback address. Require an explicit
/// relying party for alpha startup and enrollment; management stays available.
#[cfg(feature = "alpha")]
pub const DEFAULT_WEBAUTHN_RP_ID: &str = "";
/// Development relying party. Override with `SUDOLOCO_RP_ID`.
#[cfg(not(feature = "alpha"))]
pub const DEFAULT_WEBAUTHN_RP_ID: &str = "localhost";

/// How long a sudo challenge stays open for device approval.
pub const DEFAULT_SUDO_WAIT: Duration = Duration::from_secs(60);
/// Advisory context must never delay a sudo decision beyond this.
pub const AGENT_CONTEXT_TIMEOUT: Duration = Duration::from_millis(1500);
/// Blind Web Push wake budget during a sudo decision (fail-fast needs speed).
pub const PUSH_WAKE_TIMEOUT: Duration = Duration::from_secs(4);
/// Vault RPC bridge budget when a verified iroh peer calls into the agent.
pub const VAULT_BRIDGE_TIMEOUT: Duration = Duration::from_secs(30);
/// Default Face ID unlock duration on the isolated Vault lane (`/sudoloco/vault/1`).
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
        let data_dir = std::env::var("SUDOLOCO_DATA_DIR")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(DEFAULT_DATA_DIR));
        // systemd imports this file, but interactive status/qr commands do not.
        // Read only the two public pairing parameters, never execute shell input.
        let config = if data_dir == std::path::Path::new(DEFAULT_DATA_DIR) {
            let path = if cfg!(feature = "alpha") { "/etc/sudoloco-alpha/env" } else { "/etc/sudoloco/env" };
            std::fs::read_to_string(path).unwrap_or_default()
        } else { String::new() };
        let pairing_setting = |key: &str| {
            std::env::var(key).ok().or_else(|| config.lines().rev().find_map(|line| {
                let (name, value) = line.split_once('=')?;
                (name.trim() == key).then(|| value.trim().trim_matches(['"', char::from(39)]).to_string())
            }))
        };
        Config {
            data_dir,
            pam_socket: std::env::var("SUDOLOCO_SOCKET")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from(DEFAULT_PAM_SOCKET)),
            agent_socket: std::env::var("SUDOLOCO_AGENT_SOCKET")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from(DEFAULT_AGENT_SOCKET)),
            worker_url: pairing_setting("SUDOLOCO_WORKER_URL")
                .map(|s| s.trim().trim_end_matches('/').to_string())
                .filter(|s| !s.is_empty()),
            webauthn_rp_id: pairing_setting("SUDOLOCO_RP_ID")
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| DEFAULT_WEBAUTHN_RP_ID.to_string()),
            hostname_override: std::env::var("SUDOLOCO_HOSTNAME")
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
            disarmed: std::env::var("SUDOLOCO_DISARMED")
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
    #[cfg(all(feature = "alpha", target_os = "macos"))]
    {
        let mut name = [0u8; 256];
        // SAFETY: the buffer is writable for the length passed. Do not assume
        // a successful call returned a NUL when the hostname was truncated.
        if unsafe { libc::gethostname(name.as_mut_ptr().cast(), name.len()) } == 0
            && let Some(end) = name.iter().position(|b| *b == 0)
            && end > 0 && name[..end].iter().all(u8::is_ascii_graphic)
        {
            return String::from_utf8_lossy(&name[..end]).into_owned();
        }
        "mac".to_string()
    }
    #[cfg(not(all(feature = "alpha", target_os = "macos")))]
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
    /// Bounded auth-lane connection admission (total + unpaired caps).
    pub auth_connections: Arc<iroh_node::AuthConnectionTracker>,
    /// Peers connected specifically over `/sudoloco/stream/1`.
    pub stream_peers: Arc<iroh_node::PeerRegistry>,
    /// Peers connected specifically over `/sudoloco/vault/1`.
    pub vault_peers: Arc<iroh_node::PeerRegistry>,
    /// One listener per connection, including vault and superseded lanes.
    pub(crate) revocations: tokio::sync::broadcast::Sender<String>,
    /// Short-lived WebAuthn unlock sessions for `/sudoloco/vault/1`.
    pub vault_sessions: Arc<iroh_node::VaultSessions>,
    pub pending: Arc<Mutex<HashMap<String, decision::PendingEntry>>>,
    pub agent: Arc<agent::AgentBus>,
    pub worker: Option<Arc<worker::WorkerClient>>,
    /// Phase 2: live screenshot cache served over iroh.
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
    /// In-memory Deadbolt secret-release requests, leases, and redacted audit.
    pub secrets: Arc<secret::SecretHub>,
}

impl Ctx {
    /// Build a runtime context from a loaded state and config. Creates the
    /// Worker client when `worker_url` is configured.
    pub fn new(cfg: &Config, st: state::State) -> anyhow::Result<Arc<Ctx>> {
        #[cfg(feature = "alpha")]
        let expected_origin = Some(alpha::origin(cfg)?);
        #[cfg(not(feature = "alpha"))]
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
            auth_connections: Arc::new(iroh_node::AuthConnectionTracker::new()),
            stream_peers: Arc::new(iroh_node::PeerRegistry::new()),
            vault_peers: Arc::new(iroh_node::PeerRegistry::new()),
            revocations: tokio::sync::broadcast::channel(64).0,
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
            secrets: Arc::new(secret::SecretHub::new()),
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

    fn sync_armed(&self, st: &mut state::State, disk: &state::State) {
        #[cfg(feature = "alpha")]
        if st.pause_count != disk.pause_count || (disk.disarmed && !st.disarmed) {
            // A pause must still cancel outstanding prompts if the CLI already
            // re-armed the host by the time we refresh the controls.
            let mut pending = self.pending.lock().unwrap();
            if !pending.is_empty() {
                pending.clear();
                // The phone clears its pending UI on disconnect. A fast
                // pause/rearm can otherwise be invisible to its status poll.
                for phone in &st.paired_peers {
                    if let Some(conn) = self.peers.find_by_hex(&phone.peer_node_id) {
                        conn.close(0u32.into(), b"approval paused");
                    }
                }
            }
            st.history.interrupt_requests();
            st.pause_count = disk.pause_count;
        }
        st.disarmed = disk.disarmed;
    }

    pub fn disarmed(&self) -> bool {
        let mut st = self.state.lock().unwrap();
        match state::State::load(&self.state_path) {
            Ok(disk) if disk.host_id != st.host_id => return true,
            Ok(disk) => self.sync_armed(&mut st, &disk),
            Err(_) if cfg!(feature = "alpha") => return true,
            Err(_) => {}
        }
        st.disarmed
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
        self.persist_fields()
    }

    fn change_delivery(&self, node: &str, change: sudoloco_protocol::DeliveryChange) -> anyhow::Result<NotificationRules> {
        let policy = matches!(change, sudoloco_protocol::DeliveryChange::Policy { .. });
        let authorized = |s: &state::State| s.find_peer(node).is_some_and(|p| {
            p.capabilities.can_sudo && (!policy || (
                p.webauthn_cred_id.as_ref().is_some_and(|id| !id.trim().is_empty()) &&
                p.webauthn_pubkey_b64.as_deref().is_some_and(|key| webauthn::parse_passkey_pubkey(key).is_ok()) &&
                std::env::var("SUDOLOCO_VIEW_ONLY").as_deref() != Ok("1")
            ))
        });
        anyhow::ensure!(authorized(&self.state.lock().unwrap()), "permission denied");
        if let sudoloco_protocol::DeliveryChange::Policy { script: Some(script), .. } = &change {
            sudoloco_policy::validate_policy(script)?;
        }
        let mut st = self.state.lock().unwrap();
        let _guard = state_lock(&self.state_path)?;
        let mut current = state::State::load(&self.state_path)?;
        anyhow::ensure!(current.host_id == st.host_id, "host identity changed");
        anyhow::ensure!(authorized(&current) && authorized(&st), "device no longer authorized");
        anyhow::ensure!(change.apply(&mut current.rules), "invalid delivery preference");
        current.save(&self.state_path)?;
        st.rules = current.rules;
        self.agent.broadcast(&sudoloco_protocol::AgentIpcMessage::RulesUpdated(st.rules.clone()));
        Ok(st.rules.clone())
    }

    fn persist_fields(&self) -> anyhow::Result<()> {
        let mut st = self.state.lock().unwrap();
        let _guard = state_lock(&self.state_path)?;
        let exists = self.state_path.try_exists()?;
        #[cfg(feature = "alpha")]
        anyhow::ensure!(exists, "cannot restore missing host state from memory");
        if exists {
            let current = state::State::load(&self.state_path)?;
            anyhow::ensure!(current.host_id == st.host_id, "host identity changed");
            self.sync_armed(&mut st, &current);
            st.active_pairing_token = current.active_pairing_token;
            #[cfg(feature = "alpha")]
            { st.pairing_expires_at = current.pairing_expires_at; }
            st.rules = current.rules;
        }
        st.save(&self.state_path)
    }

    /// Pick up CLI toggles without restarting or replacing the audit chain.
    pub fn refresh_controls(&self) -> anyhow::Result<()> {
        let mut st = self.state.lock().unwrap();
        let current = state::State::load(&self.state_path)?;
        anyhow::ensure!(current.host_id == st.host_id, "host identity changed");
        self.sync_armed(&mut st, &current);
        if st.rules.forward_enabled != current.rules.forward_enabled
            || st.rules.screenshot_mode != current.rules.screenshot_mode
        {
            st.rules = current.rules;
            self.agent.broadcast(&sudoloco_protocol::AgentIpcMessage::RulesUpdated(st.rules.clone()));
        }
        Ok(())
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
            auth_connections: base.auth_connections.clone(),
            stream_peers: base.stream_peers.clone(),
            vault_peers: base.vault_peers.clone(),
            revocations: base.revocations.clone(),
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
            secrets: base.secrets.clone(),
        }
    }
}

#[cfg(not(feature = "alpha"))]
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

/// Effective UID of this process. Uses `geteuid` so macOS hosts do not need `/proc`.
pub fn current_uid() -> u32 {
    // SAFETY: geteuid is a thread-safe libc query with no pointer arguments.
    unsafe { libc::geteuid() }
}

/// Seconds since the Unix epoch.
pub fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Paired device summary emitted by `loco status --json` and `toggle`.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
pub struct PairedPeerStatus {
    pub peer_node_id: String,
    pub device_name: String,
    pub webauthn_enrolled: bool,
    pub capabilities: sudoloco_protocol::PeerCapabilities,
}

/// Machine-readable status snapshot for `loco status --json` and `toggle`.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
pub struct DaemonStatus {
    pub initialized: bool,
    pub host_id: Option<String>,
    pub hostname: String,
    pub iroh_node_id: Option<String>,
    pub disarmed: bool,
    pub audit_seq: u64,
    pub last_audit_hash: Option<String>,
    pub active_pairing: bool,
    pub worker_url: Option<String>,
    pub webauthn_rp_id: String,
    pub paired_peers: Vec<PairedPeerStatus>,
    pub rules: NotificationRules,
}

impl DaemonStatus {
    pub fn from_state(cfg: &Config, state: &state::State) -> anyhow::Result<Self> {
        Ok(Self {
            initialized: true,
            host_id: Some(state.host_id.clone()),
            hostname: state.hostname.clone(),
            iroh_node_id: Some(state.iroh_node_id()?),
            disarmed: state.disarmed,
            audit_seq: state.audit_seq,
            last_audit_hash: Some(state.last_audit_hash.clone()),
            active_pairing: state.pairing_active(),
            worker_url: cfg.worker_url.clone(),
            webauthn_rp_id: cfg.webauthn_rp_id.clone(),
            paired_peers: state
                .paired_peers
                .iter()
                .map(|p| PairedPeerStatus {
                    peer_node_id: p.peer_node_id.clone(),
                    device_name: p.device_name.clone(),
                    webauthn_enrolled: p.webauthn_cred_id.is_some(),
                    capabilities: p.capabilities,
                })
                .collect(),
            rules: state.rules.clone(),
        })
    }

    pub fn uninitialized(cfg: &Config) -> Self {
        Self {
            initialized: false,
            host_id: None,
            hostname: cfg
                .hostname_override
                .clone()
                .unwrap_or_else(system_hostname),
            iroh_node_id: None,
            disarmed: cfg.disarmed,
            audit_seq: 0,
            last_audit_hash: None,
            active_pairing: false,
            worker_url: cfg.worker_url.clone(),
            webauthn_rp_id: cfg.webauthn_rp_id.clone(),
            paired_peers: Vec::new(),
            rules: state::initial_rules(),
        }
    }
}

/// Build the daemon status without creating `state.json` if uninitialized.
pub fn build_status(cfg: &Config) -> anyhow::Result<DaemonStatus> {
    let path = cfg.state_path();
    if !path.exists() {
        return Ok(DaemonStatus::uninitialized(cfg));
    }
    let state = state::State::load(&path)?;
    DaemonStatus::from_state(cfg, &state)
}

/// Parse `--screenshots <off|window|display>` into `ScreenshotMode`.
pub fn parse_screenshot_mode(raw: &str) -> anyhow::Result<sudoloco_protocol::ScreenshotMode> {
    use sudoloco_protocol::ScreenshotMode;
    match raw.trim().to_ascii_lowercase().as_str() {
        "off" | "disabled" => Ok(ScreenshotMode::Off),
        "window" | "active_window" | "active-window" => Ok(ScreenshotMode::ActiveWindow),
        "display" | "full_display" | "full-display" => Ok(ScreenshotMode::FullDisplay),
        other => anyhow::bail!("invalid screenshot mode `{other}` (expected off|window|display)"),
    }
}

// Lock a stable sibling: state.json is replaced by atomic rename.
fn state_lock(path: &std::path::Path) -> anyhow::Result<std::fs::File> {
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
    if let Some(dir) = path.parent() {
        std::fs::DirBuilder::new().recursive(true).mode(0o700).create(dir)?;
    }
    let file = std::fs::OpenOptions::new().create(true).append(true).mode(0o600)
        .open(path.with_extension("lock"))?;
    file.lock()?;
    Ok(file)
}

fn load_or_init_cli_state(cfg: &Config) -> anyhow::Result<state::State> {
    let hostname = cfg
        .hostname_override
        .clone()
        .unwrap_or_else(system_hostname);
    let mut state = state::State::load_or_init(&cfg.state_path(), &hostname)?;
    if let Some(name) = &cfg.hostname_override
        && state.hostname != *name
    {
        state.hostname = name.clone();
    }
    Ok(state)
}

/// Rotate the active pairing token, persist `state.json`, build `PairingInfo`,
/// and optionally render a crisp QR PNG with the pairing card artwork.
pub fn generate_qr(
    cfg: &Config,
    png_path: Option<&std::path::Path>,
) -> anyhow::Result<pairing::PairingInfo> {
    let _guard = state_lock(&cfg.state_path())?;
    let mut state = load_or_init_cli_state(cfg)?;
    #[cfg(feature = "alpha")]
    {
        alpha::origin(cfg)?;
        alpha::check_enrollment(&state)?;
    }
    let token = state.new_pairing_token();
    #[cfg(not(feature = "alpha"))]
    state.save(&cfg.state_path())?;
    let info = pairing::PairingInfo {
        host_id: state.host_id.clone(),
        hostname: state.hostname.clone(),
        worker_url: cfg.worker_url.clone(),
        iroh_node_id: state.iroh_node_id()?,
        host_pubkey_b64: state.host_pubkey_b64()?,
        pairing_token: token,
        webauthn_rp_id: cfg.webauthn_rp_id.clone(),
    };
    if let Some(path) = png_path {
        let payload = pairing::qr_payload(&info);
        pairing::render_qr_png(&payload, path)?;
    }
    // Refusing an existing output path must not invalidate an active code.
    #[cfg(feature = "alpha")]
    state.save(&cfg.state_path())?;
    Ok(info)
}

/// Update `disarmed`, `rules.forward_enabled`, and/or `rules.screenshot_mode`,
/// persist `state.json`, and return the updated `DaemonStatus`.
pub fn toggle_state(
    cfg: &Config,
    armed: Option<bool>,
    forward: Option<bool>,
    screenshots: Option<&str>,
) -> anyhow::Result<DaemonStatus> {
    #[cfg(feature = "alpha")]
    anyhow::ensure!(
        forward.is_none() && screenshots.is_none() && armed.is_some(),
        "only --armed is available in the alpha"
    );
    let _guard = state_lock(&cfg.state_path())?;
    let mut state = load_or_init_cli_state(cfg)?;
    if let Some(armed) = armed {
        #[cfg(feature = "alpha")]
        if !armed && !state.disarmed {
            state.pause_count = state.pause_count.checked_add(1)
                .ok_or_else(|| anyhow::anyhow!("pause counter exhausted"))?;
        }
        state.disarmed = !armed;
    }
    if let Some(forward) = forward {
        state.rules.forward_enabled = forward;
    }
    if let Some(mode) = screenshots {
        state.rules.screenshot_mode = parse_screenshot_mode(mode)?;
    }
    state.save(&cfg.state_path())?;
    DaemonStatus::from_state(cfg, &state)
}

#[cfg(test)]
mod cli_tests {
    use super::*;
    use sudoloco_protocol::PeerCapabilities;
    #[cfg(not(feature = "alpha"))]
    use sudoloco_protocol::ScreenshotMode;

    fn test_cfg(tag: &str) -> (PathBuf, Config) {
        let dir = std::env::temp_dir().join(format!(
            "loco-cli-{tag}-{}-{}",
            std::process::id(),
            line!()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let cfg = Config {
            pam_socket: dir.join("pam.sock"),
            agent_socket: dir.join("agent.sock"),
            data_dir: dir.clone(),
            worker_url: Some("https://hub.example.workers.dev".into()),
            webauthn_rp_id: "hub.example.workers.dev".into(),
            hostname_override: Some("semac-test".into()),
            disarmed: false,
        };
        (dir, cfg)
    }

    #[test]
    fn status_json_works_when_uninitialized_and_initialized() {
        let (dir, cfg) = test_cfg("status");
        let uninit = build_status(&cfg).unwrap();
        assert!(!uninit.initialized);
        assert!(uninit.host_id.is_none());
        assert!(uninit.iroh_node_id.is_none());
        assert_eq!(uninit.hostname, "semac-test");
        assert_eq!(uninit.audit_seq, 0);
        assert!(uninit.paired_peers.is_empty());
        let val: serde_json::Value = serde_json::to_value(&uninit).unwrap();
        assert_eq!(val["initialized"], false);
        assert!(val["host_id"].is_null());
        assert!(val["iroh_node_id"].is_null());

        // Initialize state and add a peer
        let mut st = state::State::new("semac-test").unwrap();
        let expected_node_id = st.iroh_node_id().unwrap();
        assert_eq!(expected_node_id.len(), 64);
        st.upsert_peer(state::PairedPeer {
            peer_node_id: "ab".repeat(32),
            device_name: "iPhone".into(),
            webauthn_cred_id: Some("cred-1".into()),
            webauthn_pubkey_b64: None,
            capabilities: PeerCapabilities::default(),
        });
        st.save(&cfg.state_path()).unwrap();

        let init = build_status(&cfg).unwrap();
        assert!(init.initialized);
        assert_eq!(init.host_id.as_deref(), Some(st.host_id.as_str()));
        assert_eq!(init.iroh_node_id.as_deref(), Some(expected_node_id.as_str()));
        assert_eq!(init.paired_peers.len(), 1);
        assert!(init.paired_peers[0].webauthn_enrolled);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn qr_command_initializes_rotates_token_and_writes_png() {
        let (dir, cfg) = test_cfg("qr");
        #[cfg(feature = "alpha")]
        let cfg = Config { worker_url: None, ..cfg };
        let png = dir.join("out/pair.png");

        let info1 = generate_qr(&cfg, Some(&png)).unwrap();
        assert!(cfg.state_path().exists());
        assert!(png.exists());
        let png_bytes = std::fs::read(&png).unwrap();
        assert!(png_bytes.starts_with(b"\x89PNG\r\n\x1a\n"));

        let json_out = pairing::qr_output_json(&info1, Some(&png));
        assert_eq!(json_out["iroh_node_id"], info1.iroh_node_id);
        #[cfg(feature = "alpha")]
        assert!(json_out["pairing_url"].is_null());
        #[cfg(not(feature = "alpha"))]
        assert!(json_out["pairing_url"].as_str().unwrap().contains(&info1.iroh_node_id));
        assert_eq!(json_out["qr_payload"], pairing::qr_payload(&info1));
        assert_eq!(json_out["png_path"], png.display().to_string());

        #[cfg(feature = "alpha")]
        {
            use std::os::unix::fs::{PermissionsExt, symlink};
            assert_eq!(std::fs::metadata(&png).unwrap().permissions().mode() & 0o777, 0o600);
            assert!(generate_qr(&cfg, Some(&png)).is_err());
            let link = dir.join("link.png");
            symlink(&png, &link).unwrap();
            assert!(generate_qr(&cfg, Some(&link)).is_err());
            assert_eq!(std::fs::read(&png).unwrap(), png_bytes);
            let stored = state::State::load(&cfg.state_path()).unwrap();
            assert!(stored.pairing_token_matches(&info1.pairing_token));
        }

        // Rotating QR updates active_pairing_token while keeping node_id stable.
        let info2 = generate_qr(&cfg, None).unwrap();
        assert_eq!(info1.iroh_node_id, info2.iroh_node_id);
        assert_ne!(info1.pairing_token, info2.pairing_token);
        let loaded = state::State::load(&cfg.state_path()).unwrap();
        assert!(loaded.pairing_token_matches(&info2.pairing_token));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn running_daemon_preserves_cli_qr_and_toggles_on_audit_save() {
        let (_dir, cfg) = test_cfg("live-controls");
        let initial = load_or_init_cli_state(&cfg).unwrap();
        #[cfg(feature = "alpha")]
        let cfg = Config { worker_url: None, ..cfg };
        let ctx = Ctx::new(&cfg, initial).unwrap();
        let qr = generate_qr(&cfg, None).unwrap();
        #[cfg(feature = "alpha")]
        toggle_state(&cfg, Some(false), None, None).unwrap();
        #[cfg(not(feature = "alpha"))]
        toggle_state(&cfg, Some(false), Some(false), Some("off")).unwrap();
        assert!(ctx.disarmed());
        ctx.refresh_controls().unwrap();
        assert!(!ctx.rules().forward_enabled);
        ctx.persist_state().unwrap();
        let disk = state::State::load(&cfg.state_path()).unwrap();
        assert!(disk.disarmed && disk.pairing_token_matches(&qr.pairing_token));
    }

    #[cfg(feature = "alpha")]
    #[test]
    fn alpha_toggles_only_armed_and_rejects_extra_pairing_tokens() {
        let (dir, cfg) = test_cfg("alpha-controls");
        let cfg = Config { worker_url: None, ..cfg };
        assert!(toggle_state(&cfg, None, Some(true), None).is_err());
        assert!(toggle_state(&cfg, None, None, Some("window")).is_err());
        assert!(!cfg.state_path().exists());
        let s = toggle_state(&cfg, Some(false), None, None).unwrap();
        assert!(s.disarmed);
        assert_eq!(s.rules, crate::alpha::rules());
        let mut st = state::State::load(&cfg.state_path()).unwrap();
        st.upsert_peer(state::PairedPeer {
            peer_node_id: "cd".repeat(32),
            device_name: "phone".into(),
            webauthn_cred_id: Some("id".into()),
            webauthn_pubkey_b64: None,
            capabilities: crate::alpha::PHONE,
        });
        st.save(&cfg.state_path()).unwrap();
        assert!(generate_qr(&cfg, None).is_err());
        assert!(state::State::load(&cfg.state_path()).unwrap().active_pairing_token.is_none());
        assert!(!toggle_state(&cfg, Some(true), None, None).unwrap().disarmed);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[cfg(not(feature = "alpha"))]
    #[test]
    fn toggle_updates_disarmed_forward_and_screenshots_and_persists() {
        let (dir, cfg) = test_cfg("toggle");
        let s1 = toggle_state(&cfg, Some(false), Some(false), Some("off")).unwrap();
        assert!(s1.initialized);
        assert!(s1.disarmed);
        assert!(!s1.rules.forward_enabled);
        assert_eq!(s1.rules.screenshot_mode, ScreenshotMode::Off);

        let s2 = toggle_state(&cfg, Some(true), None, Some("display")).unwrap();
        assert!(!s2.disarmed);
        assert!(!s2.rules.forward_enabled);
        assert_eq!(s2.rules.screenshot_mode, ScreenshotMode::FullDisplay);

        let s3 = toggle_state(&cfg, None, Some(true), Some("window")).unwrap();
        assert!(!s3.disarmed);
        assert!(s3.rules.forward_enabled);
        assert_eq!(s3.rules.screenshot_mode, ScreenshotMode::ActiveWindow);

        assert!(toggle_state(&cfg, None, None, Some("invalid")).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
