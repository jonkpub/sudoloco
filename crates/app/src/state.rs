//! The app's state, its sample dataset, and the five `AppSpec::scenes` (`feed`,
//! `audit`, `deadbolt`, `settings`, `live_peek`) that headless rendering photographs.
//!
//! Everything here rides on `sudoloco-protocol`'s real wire types: pending challenges are
//! [`SudoRequestPayload`]s, history rows are *signed* [`AuditRecord`]s verified with
//! [`verify_chain`](sudoloco_protocol::verify_chain), settings are a real
//! [`NotificationRules`], and the feed lists real [`DesktopNotification`]s. The
//! Phase 3 Live Peek session ([`StreamState`]) and Phase 4 paused VM gates
//! ([`VmGate`]) ride the same direct-iroh wire messages.

#[cfg(feature = "alpha")]
mod alpha_history;

use std::collections::{BTreeMap, BTreeSet};

use ed25519_dalek::{SigningKey, VerifyingKey};
use rune::{TextEdit, Tx};
pub mod vault;
use sudoloco_protocol::{
    secret::{SecretLeaseMeta, SecretReleasePayload},
    AppRule, AuditRecord, DecisionMethod, DesktopNotification, NotificationPriority,
    NotificationRules, QuietHours, ScreenshotMode, StreamMode, SudoDecision,
    SudoRequestPayload, WindowContext, sanitize_deny_reason, sign_audit_record, verify_chain,
};

/// Fixed `now` for the sample dataset, so previews are reproducible
/// (2027-01-15 04:00:00 UTC).
pub const SAMPLE_NOW: u64 = 1_800_000_000;

/// The sample host's Ed25519 key. The daemon keeps the real one in
/// `/var/lib/sudoloco/state.json`; this stand-in signs the demo audit chain.
const SAMPLE_HOST_KEY: [u8; 32] = [7u8; 32];

pub fn sample_host_verifying_key() -> VerifyingKey {
    SigningKey::from_bytes(&SAMPLE_HOST_KEY).verifying_key()
}

/// The paired `loco` host.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PairedHost {
    pub hostname: String,
    /// Pinned iroh `NodeID` — the only address this app ever dials.
    pub node_id: String,
}

/// Physical workstation (`loco`) vs. an isolated `unkernel` edge sandbox.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HostKind {
    Physical,
    Sandbox,
}

/// Entry shown in the Rex-inspired host switcher sheet.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HostSummary {
    pub host_id: String,
    pub hostname: String,
    pub node_id: String,
    pub kind: HostKind,
    pub link: Link,
}

/// A device invitation enrolls one app passkey. The entry point only determines
/// where to go after registration. Physical hosts keep their own iroh pairing.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub(crate) enum PairTarget {
    #[default]
    Host,
    /// Constructed by the web app's device/reviewer pairing flow (and tests);
    /// native preview builds stay on physical host pairing.
    #[cfg_attr(
        not(any(test, all(target_arch = "wasm32", not(site_preview)))),
        allow(dead_code)
    )]
    Device { open_machine: bool },
}

impl PairTarget {
    pub fn title(self) -> &'static str {
        match self {
            Self::Host => "Pair this device",
            Self::Device { .. } => "Pair this app",
        }
    }

    #[cfg(any(test, all(target_arch = "wasm32", not(site_preview))))]
    fn invitation(self, raw: &str) -> Option<&str> {
        let raw = raw.trim();
        // Bare codes are only meaningful in the explicit app pairing sheet.
        let code = raw.strip_prefix("sl-device:").or((self != Self::Host).then_some(raw))?;
        (code.len() == 43 && code.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-')))
            .then_some(code)
    }
}

/// Decoded host QR pairing payload (`https://.../#/pair?node=...` or compact JSON).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedPairing {
    pub node_id: String,
    pub host_pubkey_b64: String,
    pub pairing_token: String,
    pub rp_id: String,
    pub hostname: Option<String>,
    pub worker_url: Option<String>,
}

/// Parse a scanned or pasted host pairing payload (`pairing_url` or `pairing_json`).
pub fn parse_pairing_payload(raw: &str) -> Result<ParsedPairing, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Paste a pairing URL or host JSON first".into());
    }
    if trimmed.starts_with('{') {
        let v: serde_json::Value =
            serde_json::from_str(trimmed).map_err(|e| format!("invalid pairing JSON: {e}"))?;
        let node = v["iroh_node_id"]
            .as_str()
            .or_else(|| v["node"].as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or("missing iroh_node_id")?;
        let pubkey = v["host_pubkey_b64"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or("missing host_pubkey_b64")?;
        let token = v["pairing_token"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or("missing pairing_token")?;
        return Ok(ParsedPairing {
            node_id: node.to_string(),
            host_pubkey_b64: pubkey.to_string(),
            pairing_token: token.to_string(),
            rp_id: v["rp_id"].as_str().unwrap_or("localhost").to_string(),
            hostname: v["hostname"].as_str().map(str::to_string),
            worker_url: v["worker_url"].as_str().filter(|s| !s.is_empty()).map(str::to_string),
        });
    }

    let query = trimmed
        .split_once("#/pair?")
        .map(|(_, q)| q)
        .or_else(|| trimmed.split_once('?').map(|(_, q)| q))
        .ok_or("Expected #/pair?node=... URL or JSON payload")?;

    let mut node = None;
    let mut pubkey = None;
    let mut token = None;
    let mut rp_id = None;
    for pair in query.split('&') {
        let Some((k, v)) = pair.split_once('=') else { continue };
        match k {
            "node" if !v.is_empty() => node = Some(percent_decode_loose(v)),
            "pub" if !v.is_empty() => pubkey = Some(b64url_to_b64(v)),
            "token" if !v.is_empty() => token = Some(b64url_to_b64(v)),
            "rp" if !v.is_empty() => rp_id = Some(percent_decode_loose(v)),
            _ => {}
        }
    }
    let worker_url = trimmed.split("#/pair?").next().filter(|u| u.starts_with("http")).map(str::to_string);
    Ok(ParsedPairing {
        node_id: node.ok_or("missing node parameter")?,
        host_pubkey_b64: pubkey.ok_or("missing pub parameter")?,
        pairing_token: token.ok_or("missing token parameter")?,
        rp_id: rp_id.unwrap_or_else(|| "localhost".into()),
        hostname: None,
        worker_url,
    })
}

/// The label avoids accidentally pairing the wrong build. The host must
/// independently enforce its profile; the QR is not evidence of authority.
#[cfg(feature = "alpha")]
fn parse_alpha_pairing(raw: &str) -> Result<ParsedPairing, String> {
    let value: serde_json::Value = serde_json::from_str(raw).map_err(|_| "Scan the alpha host QR")?;
    let payload = value.get("pairing_json").unwrap_or(&value);
    if payload["profile"].as_str() != Some(sudoloco_protocol::ALPHA_PROFILE)
        || payload["worker_url"].as_str() != Some("")
        || payload["rp_id"].as_str().is_none_or(str::is_empty)
    {
        return Err("Use loco pair on an alpha host".into());
    }
    parse_pairing_payload(&payload.to_string())
}

fn b64url_to_b64(s: &str) -> String {
    let mut out = s.replace('-', "+").replace('_', "/");
    while !out.len().is_multiple_of(4) {
        out.push('=');
    }
    out
}

fn percent_decode_loose(s: &str) -> String {
    let mut bytes = Vec::with_capacity(s.len());
    let raw = s.as_bytes();
    let mut i = 0;
    while i < raw.len() {
        if raw[i] == b'%'
            && i + 2 < raw.len()
            && let Ok(hex) = u8::from_str_radix(&s[i + 1..i + 3], 16)
        {
            bytes.push(hex);
            i += 3;
            continue;
        }
        bytes.push(if raw[i] == b'+' { b' ' } else { raw[i] });
        i += 1;
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

/// Where Quick Shell runs commands: paired workstation PTY over `/stream/1`
/// or an isolated ephemeral `unkernel` edge check.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ShellTarget {
    #[default]
    HostIroh,
    EdgeSandbox,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ShellLineKind {
    Prompt,
    Stdout,
    DiffAdd,
    DiffDel,
    Stderr,
    Meta,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ShellLine {
    pub kind: ShellLineKind,
    pub text: String,
}

/// Ghostty-style Quick Shell state (`shell-sheet`).
#[derive(Clone, Debug)]
pub struct ShellState {
    pub target: ShellTarget,
    pub session_id: Option<String>,
    pub connection_id: Option<usize>,
    pub interactive: bool,
    pub terminal_size: (u16, u16),
    pub running: bool,
    pub last_exit: Option<i32>,
    pub lines: Vec<ShellLine>,
    pub input: TextEdit,
}

impl Default for ShellState {
    fn default() -> Self {
        Self {
            target: ShellTarget::HostIroh,
            session_id: None,
            connection_id: None,
            interactive: false,
            terminal_size: (80, 24),
            running: false,
            last_exit: Some(0),
            lines: vec![
                ShellLine { kind: ShellLineKind::Prompt, text: "$ git status -sb".into() },
                ShellLine { kind: ShellLineKind::Stdout, text: "## main...origin/main [ahead 1]".into() },
                ShellLine { kind: ShellLineKind::DiffAdd, text: "+ crates/daemon/src/iroh_node.rs (+166)".into() },
                ShellLine { kind: ShellLineKind::DiffDel, text: "- legacy single-alpn mux (-42)".into() },
                ShellLine { kind: ShellLineKind::Meta, text: "Completed · exit 0".into() },
            ],
            input: TextEdit::new(""),
        }
    }
}

/// How the device-auth plane currently reaches the host.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Link {
    /// Direct iroh P2P (QUIC, mutual auth by NodeID) with the measured RTT.
    Direct { rtt_ms: u32 },
    /// Through an iroh relay — challenges still flow, latency is worse.
    Relay,
    /// No peer and push wake failed; `fail_fast_offline` answers locally.
    Offline { fail_fast: bool },
}

impl Link {
    pub fn label(&self) -> String {
        match self {
            Link::Direct { rtt_ms } => format!("Direct P2P · {rtt_ms} ms"),
            Link::Relay => "Relayed".to_string(),
            Link::Offline { fail_fast } if *fail_fast => "Offline · fail-fast".to_string(),
            Link::Offline { .. } => "Offline".to_string(),
        }
    }

    pub fn is_direct(&self) -> bool {
        matches!(self, Link::Direct { .. })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Response { Approve, Reply, Decline }

#[derive(Clone, Debug)]
pub struct DecisionDraft {
    pub message: TextEdit,
    pub sending: Option<Response>,
}

impl Default for DecisionDraft {
    fn default() -> Self {
        Self { message: TextEdit::new(""), sending: None }
    }
}

#[derive(Clone, Debug)]
pub enum RequestKey { Sudo(String), Gate(String) }

/// One live `sudo` challenge on the Feed tab.
#[derive(Clone, Debug)]
pub struct PendingSudo {
    pub request: SudoRequestPayload,
    /// Whole seconds left before the daemon's own timeout fires.
    pub seconds_left: u32,
    /// Tap-to-reveal screenshot privacy guard.
    pub screenshot_revealed: bool,
    pub draft: DecisionDraft,
    /// Phase 2: reassembly state of the capture fetched directly over iroh
    /// (`ContextFetch` → `ContextBlob` chunks).
    pub context: ContextFetch,
}

/// A local agent asking the phone to Face ID-approve a Deadbolt secret release.
#[derive(Clone, Debug)]
pub struct PendingSecretRelease {
    pub request: SecretReleasePayload,
    pub seconds_left: u32,
    pub sending: bool,
}

/// Phase 2: how much of a pending request's directly-fetched screenshot has
/// arrived over the iroh stream. The blob itself is reassembled chunk-by-chunk
/// (`ContextBlob`); the frame shows the mime, byte size, and chunk progress.
#[derive(Clone, Debug, Default)]
pub struct ContextFetch {
    chunks: BTreeMap<u32, Vec<u8>>,
    pub capture: Option<rune::Image>,
    /// The host-reported mime type of the capture ("image/jpeg", …).
    pub mime: Option<String>,
    /// Chunk indices received so far; complete when they cover `0..total_chunks`.
    pub seen_chunks: BTreeSet<u32>,
    pub total_chunks: u32,
    /// Decoded byte size received so far, for the frame's KB readout.
    pub approx_bytes: usize,
}

impl ContextFetch {
    /// Whether every `ContextBlob` chunk has arrived.
    pub fn complete(&self) -> bool {
        self.total_chunks > 0 && self.seen_chunks.len() as u32 >= self.total_chunks
    }

    /// Records one `ContextBlob` chunk (duplicate indices are ignored).
    pub fn ingest(&mut self, mime: &str, chunk_idx: u32, total_chunks: u32, data_b64: &str) {
        use base64::Engine as _;
        if !matches!(mime, "image/jpeg" | "image/png")
            || !(1..=128).contains(&total_chunks) || chunk_idx >= total_chunks
            || self.seen_chunks.contains(&chunk_idx)
            || (self.total_chunks != 0 && self.total_chunks != total_chunks)
            || self.mime.as_ref().is_some_and(|old| old != mime)
            || data_b64.len() > 87_384 { return; }
        let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(data_b64) else { return };
        if bytes.is_empty() || bytes.len() > 65536 { return; }
        self.mime = Some(mime.to_string());
        self.total_chunks = total_chunks;
        self.seen_chunks.insert(chunk_idx);
        self.approx_bytes += bytes.len();
        self.chunks.insert(chunk_idx, bytes);
        if self.complete() {
            let bytes: Vec<u8> = std::mem::take(&mut self.chunks).into_values().flatten().collect();
            let cache = rune::ImageCache::new(std::sync::Arc::new(|| {}));
            self.capture = Some(cache.load(bytes));
        }
    }

    /// Simulates an instant direct fetch, for native previews and tests (the
    /// browser build gets real chunks over iroh instead).
    #[cfg(any(not(target_arch = "wasm32"), site_preview))]
    pub fn simulate_complete(&mut self, mime: &str, bytes: usize) {
        self.mime = Some(mime.to_string());
        self.total_chunks = 1;
        self.seen_chunks.insert(0);
        self.approx_bytes = bytes;
    }
}

/// Phase 3: the `voxl` Live Peek session — a low-latency screen stream over the
/// same direct iroh connection, decoded in the browser (WebCodecs `VideoDecoder`
/// for H.264, `<canvas>` fallback for JPEG).
#[derive(Clone, Debug)]
pub struct StreamState {
    /// Whether the Live Peek sheet is live (the sheet itself is `live_peek_sheet`).
    pub active: bool,
    /// What the host is streaming: the active window or the whole display.
    pub mode: StreamMode,
    /// Frames per second — the requested max at start, then measured per tick.
    pub fps: u8,
    /// "H.264" (WebCodecs) or "JPEG" (canvas fallback), from the host's frames.
    pub codec: String,
    /// The Remote Input opt-in — touches and keys forward over iroh only when on.
    pub allow_remote_input: bool,
    /// Why the stream can't run (e.g. no direct link), when `active` but blocked.
    pub blocked_reason: Option<String>,
    /// The newest `StreamFrame` sequence number received.
    pub frame_seq: u64,
    /// `frame_seq` at the last `poll` tick, to measure fps.
    tick_seq: u64,
}

impl Default for StreamState {
    fn default() -> Self {
        Self {
            active: false,
            mode: StreamMode::ActiveWindow,
            fps: 0,
            codec: "H.264".into(),
            allow_remote_input: false,
            blocked_reason: None,
            frame_seq: 0,
            tick_seq: 0,
        }
    }
}

/// Phase 4: one paused `psychoscript` VM gate teleported from the host
/// (`IrohMessage::VmTeleport`). The snapshot resumes on the host — with the
/// Face ID decision — through `IrohMessage::VmResume`.
#[derive(Clone, Debug)]
pub struct VmGate {
    pub draft: DecisionDraft,
    pub vm_id: String,
    pub title: String,
    /// The gate's own `requestApproval(reason)` string.
    pub reason: String,
    /// Host-packed metadata (unit, stage, host…) rendered as key/value rows.
    pub metadata_json: String,
    /// Host-authoritative snapshot kept for local inspection; never sent back in `VmResume`.
    pub snapshot_b64: String,
    /// Host-issued WebAuthn challenge bound to `(vm_id, metadata_json, snapshot_b64)`.
    pub webauthn_challenge_b64: String,
}

/// The demo `psychoscript` policy: notification routing plus a sudo gate that
/// can never auto-allow ("allow" is rejected with `ForbiddenAutoAllow`).
pub const SAMPLE_POLICY_SCRIPT: &str = r#"// routeNotification(ctx) -> "priority" | "normal" | "mute"
function routeNotification(ctx) {
  if (ctx.app === "Discord") return "mute";
  if (ctx.hour >= 23 || ctx.hour < 7) return "mute";
  if (ctx.summary.includes("DEPLOY")) return "priority";
  return "normal";
}

// evaluateSudo(ctx) -> "require_faceid" | "require_faceid_and_screenshot" | "deny"
// "allow" is structurally impossible: the sandbox rejects it (ForbiddenAutoAllow).
function evaluateSudo(ctx) {
  if (ctx.command.includes("rm -rf /")) return "deny";
  if (ctx.process_chain[0] === "antigravity") return "require_faceid_and_screenshot";
  return "require_faceid";
}"#;

/// What kind of feed row a forwarded event is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FeedKind {
    /// A forwarded desktop notification.
    Notification,
    /// A blind push wake for a `sudo` approval, decrypted from the DO envelope.
    ApprovalWake,
}

/// One row of the live feed.
#[derive(Clone, Debug)]
pub struct FeedRow {
    pub kind: FeedKind,
    pub notification: DesktopNotification,
    /// For approval wakes: the challenge it points at.
    pub request_id: Option<String>,
}

impl FeedRow {
    pub fn key(&self) -> String {
        let n = &self.notification;
        format!("{}:{}:{}", n.host_id.len(), n.host_id, n.id)
    }
}

#[derive(Default, serde::Serialize, serde::Deserialize)]
pub struct FeedMark {
    read: Option<bool>,
    archived: bool,
    deleted: bool,
}

#[derive(Clone, Copy)]
pub enum RowAction { Read(bool), Archive(bool), Delete }

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub enum Pull {
    #[default]
    Idle,
    Pouring,
    Armed,
    Released,
    Loading,
}

#[derive(Default)]
pub struct Inbox {
    pub icons: BTreeMap<(String,String), rune::Image>,
    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    pub earlier: BTreeMap<String, tokio::sync::mpsc::Sender<()>>,
    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    pub latest: BTreeMap<String, tokio::sync::mpsc::Sender<tokio::sync::oneshot::Sender<bool>>>,
    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    pub refreshing: Vec<tokio::sync::oneshot::Receiver<bool>>,
    pub pour_time: f32,
    pub pull_distance: std::rc::Rc<std::cell::Cell<f32>>,
    pub pull: std::rc::Rc<std::cell::Cell<Pull>>,
    pub open: Option<String>,
    pub swipe: rune_kit::SwipeState<String>,
    pub outcomes: BTreeMap<String, bool>,
    marks: BTreeMap<String, FeedMark>,
}

impl Inbox {
    pub fn archived(&self, key: &str) -> bool {
        self.marks.get(key).is_some_and(|m| m.archived)
    }

    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    fn storage() -> Option<web_sys::Storage> { web_sys::window()?.local_storage().ok()? }

    fn save(&self) -> bool {
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        return Self::storage().is_some_and(|db| {
            serde_json::to_string(&self.marks).is_ok_and(|v| db.set_item("sl.feed.marks.v1", &v).is_ok())
        });
        #[cfg(any(not(target_arch = "wasm32"), site_preview))]
        true
    }
}

/// Historical audit row (already decrypted, signature checked with the host key).
#[derive(Clone, Debug)]
pub struct AuditRow {
    pub record: AuditRecord,
    pub expanded: bool,
}

/// Chain health for the Audit tab badge, computed with `sudoloco_protocol::verify_chain`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChainHealth {
    pub verified: bool,
    pub detail: String,
}

impl ChainHealth {
    pub fn of(records: &[AuditRecord], host_key: &VerifyingKey) -> Self {
        match verify_chain(records, host_key) {
            Ok(()) => Self {
                verified: true,
                detail: format!("{} records · contiguous seq · signatures valid", records.len()),
            },
            Err(err) => Self {
                verified: false,
                detail: format!("verification failed: {err}"),
            },
        }
    }
}

/// One Deadbolt vault entry, mirrored over the direct `iroh` vault bridge.
#[derive(Clone, Debug)]
pub struct VaultItem {
    pub id: String,
    pub name: String,
    pub username: String,
    /// Redacted until the row's reveal is pressed. Sample data only.
    pub secret: String,
    pub revealed: bool,
}

/// The bottom tabs.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Tab {
    #[default]
    Feed,
    Audit,
    Deadbolt,
    Settings,
}

impl Tab {
    pub const ALL: [Tab; 4] = [Tab::Feed, Tab::Audit, Tab::Deadbolt, Tab::Settings];
    pub fn index(self) -> usize {
        Tab::ALL.iter().position(|t| *t == self).unwrap_or(0)
    }
    pub fn from_index(i: usize) -> Tab {
        Tab::ALL.get(i).copied().unwrap_or(Tab::Feed)
    }
}

/// Feed filter pills.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum FeedFilter {
    #[default]
    All,
    Priority,
    Approvals,
    Archive,
}

/// The Prefs tab's sub-screen: the short grouped list, or one of its six panes.
/// A pane's back button returns to the list.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum PrefsPane {
    #[default]
    List,
    General,
    Hosts,
    Notifications,
    FaceId,
    Privacy,
    About,
}

/// One transient notice, replaced when a newer event arrives.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Toast {
    pub text: String,
    pub detail: Option<String>,
    pub elapsed: std::time::Duration,
    pub duration_ms: u64,
}

/// The whole app state. Plain data on every target; the wasm build additionally
/// stores the live iroh client handle (`net_wasm::NetHandle`).
pub struct App {
    pub tab: Tab,
    pub(crate) tasks: crate::tasks::Dashboard,
    pub devices_open: bool,
    pub focus_device: Option<String>,
    pub knobs: rune_knobs::Knobs,
    pub summary_panel: std::cell::OnceCell<rune_psychoscript::Script>,
    pub scrub: Option<(String, usize, f32, f32)>,
    pub link: Link,
    pub host: PairedHost,
    /// Paired workstations and edge sandboxes shown in the Host Switcher sheet.
    pub hosts: Vec<HostSummary>,
    pub active_host_idx: usize,
    pub host_switcher_sheet: rune_kit::SheetState,

    // Feed
    pub pending: Vec<PendingSudo>,
    pub feed: Vec<FeedRow>,
    /// Pending summaries on non-selected connections. Only the primary lane can decide.
    pub other_requests: BTreeMap<String, Vec<(String, String, u64)>>,
    pub inbox: Inbox,
    pub feed_filter: FeedFilter,
    pub review_id: Option<String>,

    // Audit
    pub audit: Vec<AuditRow>,
    pub audit_key: Option<VerifyingKey>,
    pub chain: ChainHealth,
    pub audit_query: TextEdit,

    // Deadbolt
    pub vault_unlocked: bool,
    pub safe_progress: f32,
    pub panel_heights: [f32;2],
    pub vault_ttl_secs: u64,
    pub browser: vault::Browser,
    pub vault_epoch: u64,
    pub vault_query: TextEdit,
    pub vault: Vec<VaultItem>,
    /// Incoming Face ID-gated secret-release requests from local agents.
    pub pending_secrets: Vec<PendingSecretRelease>,
    /// Active redacted secret leases; values never appear here.
    pub secret_leases: Vec<SecretLeaseMeta>,

    // Settings — the synced, E2EE `NotificationRules` blob the daemon applies locally.
    pub remote_armed: bool,
    pub rules: NotificationRules,
    pub discovered_apps: Vec<String>,
    pub push_subscribed: bool,
    pub push_busy: bool,
    pub notification_status: String,
    pub skip_alerts: bool,
    pub passkey_enrolled: bool,
    /// The Prefs tab's active sub-screen (the list, or one of its six panes).
    pub prefs_pane: PrefsPane,

    // Feed disclosure rows (iOS style): the paused VM gates and each host's
    // forwarded notifications start collapsed behind tappable rows.
    pub vm_gates_expanded: bool,
    pub notif_hosts_expanded: BTreeMap<String, bool>,

    // QR Pairing & Setup sheet + Quick Shell (Ghostty-style runner)
    pub pairing: Option<ParsedPairing>,
    pub(crate) pair_target: PairTarget,
    pub(crate) device_invite: Option<String>,
    pub(crate) network_pairing: bool,
    pair_generation: u64,
    pub adding_host: bool,
    pub pairing_busy: bool,
    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    pub cancel_pairing: Option<tokio::sync::oneshot::Sender<()>>,
    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    pub(crate) pair_fingerprint: Option<String>,
    pub deal_time: f32,
    pub pair_origin: [f32; 2],
    pub pair_sheet: rune_kit::SheetState,
    pub pair_input: TextEdit,
    pub pwa_installed: bool,
    pub browser_override: bool,
    pub shell_sheet: rune_kit::SheetState,
    pub shell: ShellState,
    pub other_shells: Vec<ShellState>,
    pub overview: bool,
    pub view_only: bool,
    pub peek_time: f32,
    sip_offset: f32,
    pub peek_close: f32,
    pub peek_idle: u8,
    pub peek_controls: bool,
    pub peek_chooser: bool,
    pub peek_secondary: Option<String>,
    pub peek_epoch: u64,
    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    pub peek_sources: BTreeMap<String, iroh::Endpoint>,
    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    peek_cancel: Option<tokio::sync::oneshot::Sender<()>>,
    pub peek_upright: bool,
    pub command_number: u64,

    // Phase 3: the voxl Live Peek stream + its bottom sheet.
    pub stream: StreamState,
    pub live_peek_sheet: rune_kit::SheetState,

    // Phase 4: paused psychoscript VM gates + the policy script editor.
    pub vm_gates: Vec<VmGate>,
    pub policy_edit: TextEdit,
    pub policy_conflict: bool,
    pub policy_saving: bool,
    // Preserve text only, never a pending decision or snapshot, across a disconnect.
    gate_drafts: BTreeMap<String, String>,

    /// The live iroh client + app handle, on the browser build.
    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    pub net: Option<crate::net_wasm::NetHandle>,
    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    pub app_handle: Option<rune::AppHandle<App>>,

    // Presentation
    pub toast: Option<Toast>,
    /// Latest accepted activity per node, in fractional Unix seconds.
    beats: std::collections::BTreeMap<String, f64>,
    packet_moving: bool,
    /// Seconds accumulator for the countdowns (driven by `poll` in the live app).
    pub clock: f64,
    last_poll: Option<f64>,
}

impl Default for App {
    fn default() -> Self {
        sample()
    }
}

/// Unix `ts` as `HH:MM` (UTC), for the compact row stamps.
pub fn hhmm(ts: u64) -> String {
    let secs_of_day = ts % 86_400;
    format!("{:02}:{:02}", secs_of_day / 3_600, (secs_of_day % 3_600) / 60)
}

/// Short relative age against `now`.
pub fn ago(ts: u64, now: u64) -> String {
    let d = now.saturating_sub(ts);
    match d {
        0..=59 => "just now".into(),
        60..=3_599 => format!("{}m ago", d / 60),
        3_600..=86_399 => format!("{}h ago", d / 3_600),
        _ => format!("{}d ago", d / 86_400),
    }
}

fn window(class: &str, title: &str) -> Option<WindowContext> {
    Some(WindowContext {
        class_name: class.into(),
        title: title.into(),
        workspace: Some("1".into()),
        at: Some([320, 180]),
        size: Some([1200, 800]),
    })
}

fn req(id: &str, user: &str, command: &str, cwd: &str, chain: &[&str], ts: u64) -> SudoRequestPayload {
    SudoRequestPayload {
        id: id.into(),
        host_id: "workstation".into(),
        hostname: "workstation".into(),
        user: user.into(),
        ruser: "alice".into(),
        command: command.into(),
        cwd: cwd.into(),
        process_chain: chain.iter().map(|s| s.to_string()).collect(),
        active_window: window("ghostty", "alice@workstation: ~/code/sudoloco-v2"),
        screenshot_id: Some(format!("shot-{id}")),
        created_at: ts,
        expires_at: ts + 60,
        webauthn_challenge_b64: "Y2hhbGxlbmdlLXdvcmtzdGF0aW9u".into(),
    }
}

fn decision(id: &str, approved: bool, method: DecisionMethod, reason: &str, at: u64) -> SudoDecision {
    SudoDecision {
        request_id: id.into(),
        approved,
        reason: reason.into(),
        method,
        decided_at: at,
    }
}

fn notif(id: &str, app: &str, summary: &str, body: &str, urgency: u8, ts: u64) -> FeedRow {
    FeedRow {
        kind: FeedKind::Notification,
        notification: DesktopNotification {
            icon_png: None,
            id: id.into(),
            host_id: "workstation".into(),
            app_name: app.into(),
            summary: summary.into(),
            body: body.into(),
            urgency,
            priority: NotificationPriority::Normal,
            timestamp: ts,
            read: false,
        },
        request_id: None,
    }
}

/// The reproducible demo dataset: one pending challenge, a live feed, and a
/// signed, fully verifiable audit chain.
pub fn sample() -> App {
    let now = SAMPLE_NOW;

    let pending = vec![PendingSudo {
        request: req(
            "req-9f3a",
            "root",
            "pacman -Syu --noconfirm",
            "/home/alice",
            &["antigravity", "bash", "sudo"],
            now - 8,
        ),
        seconds_left: 52,
        screenshot_revealed: false,
        draft: DecisionDraft::default(),
        context: ContextFetch::default(),
    }];

    // Phase 4: one paused psychoscript VM gate teleported from the host.
    let vm_gates = vec![VmGate {
        draft: DecisionDraft::default(),
        vm_id: "vm-nginx-rollout".into(),
        title: "Nginx rolling restart".into(),
        reason: "Restart nginx on workstation (gate 1 of 3)".into(),
        metadata_json: r#"{"unit":"nginx.service","stage":"pre-check","host":"workstation","paused_by":"psychoscript"}"#.into(),
        snapshot_b64: "c25hcHNob3Qtc2FtcGxl".into(),
        webauthn_challenge_b64: "c2FtcGxlLWNoYWxsZW5nZQ".into(),
    }];

    let feed = vec![
        notif(
            "n-41",
            "Antigravity",
            "Cargo build finished",
            "sudoloco-v2: 214 crates compiled, 0 warnings.",
            1,
            now - 63,
        ),
        notif(
            "n-40",
            "Telegram",
            "Dana in sudoloco",
            "can you look at the relay fallback path?",
            1,
            now - 4 * 60,
        ),
        notif(
            "n-39",
            "Slack",
            "#eng: deploy window open",
            "Relay prod rollout starts in 30 minutes.",
            0,
            now - 12 * 60,
        ),
        notif(
            "n-38",
            "Firefox",
            "Download complete",
            "rust-embedded-book-2026.pdf (4.2 MB)",
            0,
            now - 26 * 60,
        ),
        FeedRow {
            kind: FeedKind::ApprovalWake,
            notification: DesktopNotification {
                icon_png: None,
                id: "wake-38".into(),
                host_id: "workstation".into(),
                app_name: "sudoloco".into(),
                summary: "sudo approval wake".into(),
                body: "Blind push woke this device; command decrypted from the DO envelope.".into(),
                urgency: 2,
                priority: NotificationPriority::Priority,
                timestamp: now - 38 * 60,
                read: true,
            },
            request_id: Some("req-38".into()),
        },
        notif(
            "n-36",
            "Antigravity",
            "Test run green",
            "protocol: 3 passed in 0.42s.",
            1,
            now - 51 * 60,
        ),
    ];

    let audit = sample_audit();
    let chain = ChainHealth::of(&audit, &sample_host_verifying_key());

    let mut app_rules = BTreeMap::new();
    app_rules.insert("Antigravity".into(), AppRule::Priority);
    app_rules.insert("Slack".into(), AppRule::Normal);
    app_rules.insert("Discord".into(), AppRule::Muted);
    app_rules.insert("Firefox".into(), AppRule::Normal);
    app_rules.insert("Telegram".into(), AppRule::Normal);

    App {
        tab: Tab::Feed,
        tasks: Default::default(),
        devices_open: false,
        focus_device: None,
        knobs: Default::default(),
        summary_panel: Default::default(),
        scrub: None,
        link: Link::Direct { rtt_ms: 23 },
        host: PairedHost {
            hostname: "workstation".into(),
            node_id: "k1bm2vlnkjzoy51dnqfxyy6d6paizn37cwpiwqdgfgdta5i7t2".into(),
        },
        hosts: vec![
            HostSummary {
                host_id: "workstation".into(),
                hostname: "workstation".into(),
                node_id: "k1bm2vlnkjzoy51dnqfxyy6d6paizn37cwpiwqdgfgdta5i7t2".into(),
                kind: HostKind::Physical,
                link: Link::Direct { rtt_ms: 23 },
            },
            HostSummary {
                host_id: "edge-check".into(),
                hostname: "edge-check".into(),
                node_id: "sand7x9q4m2k8p1z5v3n6w0y4c2b8r1f9h3j7t5l2m8a4q".into(),
                kind: HostKind::Sandbox,
                link: Link::Relay,
            },
        ],
        active_host_idx: 0,
        host_switcher_sheet: rune_kit::SheetState::new(),
        pending,
        feed,
        inbox: Inbox::default(),
        feed_filter: FeedFilter::All,
        review_id: None,
        audit_key: None,
        audit: audit
            .into_iter()
            .map(|record| AuditRow { record, expanded: false })
            .collect(),
        chain,
        audit_query: TextEdit::new(""),
        vault_unlocked: false,
        safe_progress: 0.,
        panel_heights: [0.;2],
        vault_ttl_secs: 0,
        browser: vault::Browser::default(),
        vault_epoch: 0,
        vault_query: TextEdit::new(""),
        vault: sample_vault(),
        pending_secrets: Vec::new(),
        secret_leases: Vec::new(),
        remote_armed: true,
        rules: NotificationRules {
            forward_enabled: true,
            fail_fast_offline: true,
            quiet_hours: Some(QuietHours { enabled: false, start_hour: 23, end_hour: 7 }),
            screenshot_mode: ScreenshotMode::ActiveWindow,
            screenshot_blocklist: sudoloco_protocol::NotificationRules::default().screenshot_blocklist,
            app_rules,
            // Phase 2/3 defaults: live captures ride the direct iroh stream
            // and remote input stays off until opted in.
            allow_remote_input: false,
            policy_script: Some(SAMPLE_POLICY_SCRIPT.to_string()),
        },
        discovered_apps: vec![
            "Antigravity".into(),
            "Slack".into(),
            "Discord".into(),
            "Firefox".into(),
            "Telegram".into(),
        ],
        push_subscribed: true,
        push_busy: false,
        notification_status: "granted".into(),
        skip_alerts: false,
        passkey_enrolled: true,
        prefs_pane: PrefsPane::List,
        vm_gates_expanded: false,
        other_requests: BTreeMap::new(),
        notif_hosts_expanded: BTreeMap::new(),
        pairing: None,
        pair_target: PairTarget::Host,
        device_invite: None,
        network_pairing: false,
        pair_generation: 0,
        adding_host: false,
        pairing_busy: false,
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        cancel_pairing: None,
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        pair_fingerprint: None,
        deal_time: 0.,
        pair_origin: [0.; 2],
        pair_sheet: rune_kit::SheetState::new(),
        pair_input: TextEdit::new(""),
        pwa_installed: false,
        browser_override: false,
        shell_sheet: rune_kit::SheetState::new(),
        shell: ShellState::default(),
        other_shells: Vec::new(),
        overview: false,
        view_only: false,
        peek_time: 1.,
        sip_offset: 0.,
        peek_close: 0.,
        peek_idle: 0,
        peek_controls: false,
        peek_chooser: false,
        peek_secondary: None,
        peek_epoch: 0,
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        peek_sources: BTreeMap::new(),
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        peek_cancel: None,
        peek_upright: false,
        command_number: 0,
        stream: StreamState::default(),
        live_peek_sheet: rune_kit::SheetState::new(),
        vm_gates,
        policy_edit: TextEdit::new(SAMPLE_POLICY_SCRIPT),
        policy_conflict: false,
        policy_saving: false,
        gate_drafts: BTreeMap::new(),
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        net: None,
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        app_handle: None,
        toast: None,
        beats: Default::default(),
        packet_moving: false,
        clock: 0.0,
        last_poll: None,
    }
}

fn sample_vault() -> Vec<VaultItem> {
    vec![
        VaultItem {
            id: "v-1".into(),
            name: "GitHub".into(),
            username: "alice@example.com".into(),
            secret: "ghp_sample9dKt2vQwErTy".into(),
            revealed: false,
        },
        VaultItem {
            id: "v-2".into(),
            name: "AWS root".into(),
            username: "ops+aws@example.com".into(),
            secret: "AKIA SAMPLE KEY 0F1E".into(),
            revealed: false,
        },
        VaultItem {
            id: "v-3".into(),
            name: "Router admin".into(),
            username: "admin".into(),
            secret: "lan-router-sample".into(),
            revealed: false,
        },
        VaultItem {
            id: "v-4".into(),
            name: "Deadbolt recovery".into(),
            username: "vault://personal".into(),
            secret: "rec-phrase-here-sample".into(),
            revealed: false,
        },
    ]
}

/// A signed, contiguous audit history covering every decision method.
fn sample_audit() -> Vec<AuditRecord> {
    let key = SigningKey::from_bytes(&SAMPLE_HOST_KEY);
    let now = SAMPLE_NOW;
    let items: Vec<(SudoRequestPayload, SudoDecision, Option<i32>, Option<u64>)> = vec![
        (
            req("r-001", "root", "pacman -Syu --noconfirm", "/home/alice", &["antigravity", "bash", "sudo"], now - 5 * 3_600),
            decision("r-001", true, DecisionMethod::FaceIdIroh, "face id over direct iroh", now - 5 * 3_600 + 3),
            Some(0), Some(11_420),
        ),
        (
            req("r-002", "root", "systemctl restart docker.service", "/etc", &["ghostty", "bash", "systemctl"], now - 9 * 3_600),
            decision("r-002", true, DecisionMethod::FaceIdIroh, "face id over direct iroh", now - 9 * 3_600 + 2),
            Some(0), Some(6_240),
        ),
        (
            req("r-003", "root", "usermod -aG docker alice", "/home/alice", &["antigravity", "bash", "sudo"], now - 14 * 3_600),
            decision("r-003", false, DecisionMethod::DeniedByUser, "denied on device", now - 14 * 3_600 + 1),
            None, None,
        ),
        (
            req("r-004", "root", "smartctl -a /dev/nvme0n1", "/home/alice", &["ghostty", "fish", "sudo"], now - 20 * 3_600),
            decision("r-004", true, DecisionMethod::LocalFallback, "local touch id fallback", now - 20 * 3_600 + 4),
            Some(0), Some(7_700),
        ),
        (
            req("r-005", "root", "journalctl --vacuum-time=7d", "/var/log", &["ghostty", "bash", "sudo"], now - 26 * 3_600),
            decision("r-005", false, DecisionMethod::Timeout, "no device answer in 60s", now - 26 * 3_600 + 60),
            None, None,
        ),
        (
            req("r-006", "root", "mount -t btrfs /dev/sda2 /mnt/backup", "/home/alice", &["backup-helper", "bash", "sudo"], now - 31 * 3_600),
            decision("r-006", false, DecisionMethod::OfflineFailFast, "offline fail-fast: no peer, push dead", now - 31 * 3_600),
            None, None,
        ),
        (
            req("r-007", "root", "rm -rf /tmp/sudoloco-build", "/home/alice/code", &["antigravity", "bash", "sudo"], now - 47 * 3_600),
            decision("r-007", true, DecisionMethod::FaceIdIroh, "face id over direct iroh", now - 47 * 3_600 + 3),
            Some(0), Some(2_310),
        ),
        (
            req("r-008", "root", "iwctl station wlan0 scan", "/home/alice", &["ghostty", "fish", "sudo"], now - 53 * 3_600),
            decision("r-008", true, DecisionMethod::FaceIdIroh, "face id over direct iroh", now - 53 * 3_600 + 2),
            Some(0), Some(4_090),
        ),
    ];

    let mut records = Vec::new();
    let mut prev = sudoloco_protocol::GENESIS_HASH.to_string();
    for (i, (req, dec, exit, dur)) in items.into_iter().enumerate() {
        let rec = sign_audit_record(&key, (i + 1) as u64, &prev, req, dec, exit, dur)
            .expect("sample records sign");
        prev = rec.hash.clone();
        records.push(rec);
    }
    records
}

impl App {
    /// Live state never presents preview data or simulated device permissions.
    pub fn unpaired() -> Self {
        let mut s = sample();
        s.hosts.clear();
        s.host = PairedHost { hostname: "Unpaired".into(), node_id: String::new() };
        s.link = Link::Offline { fail_fast: true };
        s.pending.clear();
        s.pending_secrets.clear();
        s.secret_leases.clear();
        s.feed.clear();
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        #[cfg(not(feature = "alpha"))]
        if let Some(v) = Inbox::storage().and_then(|db| db.get_item("sl.feed.marks.v1").ok().flatten()) {
            s.inbox.marks = serde_json::from_str(&v).unwrap_or_default();
        }
        s.vm_gates.clear();
        s.audit.clear();
        s.chain = ChainHealth { verified: false, detail: "No signed history loaded".into() };
        s.vault.clear();
        s.shell.lines.clear();
        s.shell.last_exit = None;
        s.discovered_apps.clear();
        s.rules = NotificationRules::default();
        s.policy_edit = TextEdit::new("");
        s.remote_armed = false;
        s.push_subscribed = false;
        s.push_busy = false;
        s.notification_status = "default".into();
        s.passkey_enrolled = false;
        s
    }

    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    pub fn with_handle(handle: rune::AppHandle<App>) -> Self {
        let mut s = Self::unpaired();
        s.app_handle = Some(handle.clone());
        #[cfg(not(feature = "alpha"))]
        {
            use wasm_bindgen::{JsCast, closure::Closure};
            let wake_app = handle.clone();
            let wake = Closure::<dyn Fn(String)>::new(move |id: String| {
                wake_app.update(move |app,tx| {app.review_wake(id); tx.instant();});
            });
            crate::bridge::watch_wake(wake.as_ref().unchecked_ref());
            wake.forget();
            let push_app = handle.clone();
            let on_push = Closure::<dyn Fn(bool)>::new(move |enabled: bool| {
                push_app.update(move |app, tx| {
                    app.push_subscribed = enabled;
                    app.notification_status = crate::bridge::notification_status();
                    tx.instant();
                });
            });
            crate::bridge::watch_push(on_push.as_ref().unchecked_ref());
            on_push.forget(); // The push watcher lives for this app's lifetime.
        }
        s.pwa_installed = crate::bridge::is_standalone_pwa();
        if cfg!(feature = "alpha") && !s.pwa_installed { return s; }
        #[cfg(not(feature = "alpha"))]
        { s.notification_status = crate::bridge::notification_status(); }
        #[derive(serde::Deserialize)]
        struct Saved { node: String, name: String }
        let hosts = crate::bridge::paired_hosts().ok()
            .and_then(|json| serde_json::from_str::<Vec<Saved>>(&json).ok())
            .unwrap_or_default();
        if cfg!(feature = "alpha") && hosts.len() > 1 {
            s.show_toast("Use an isolated alpha installation with a single host.");
            return s;
        }
        for h in hosts {
            s.hosts.push(HostSummary { host_id: h.node.clone(), hostname: h.name,
                node_id: h.node, kind: HostKind::Physical, link: s.link });
        }
        #[cfg(not(feature = "alpha"))]
        for host in s.hosts.iter().skip(1) {
            crate::net_wasm::watch_host(host.node_id.clone(), handle.clone());
        }
        if let Some((node_id, hostname)) = s.hosts.first().map(|h| (h.node_id.clone(), h.hostname.clone())) {
            s.host = PairedHost { hostname: hostname.clone(), node_id: node_id.clone() };
            s.passkey_enrolled = true;
            #[cfg(not(feature = "alpha"))]
            s.seed_welcome_feed(&node_id, &hostname);
            s.net = Some(crate::net_wasm::connect(&node_id, handle));
        }
        if cfg!(feature = "alpha") {
            if s.hosts.is_empty() {
                drop(s.pair_sheet.open_at(rune_kit::SheetDetent::Medium));
            }
            return s;
        }
        let _ = s.restore_policy_draft();
        if crate::bridge::resume_setup() {
            s.browser_override = true;
            drop(s.pair_sheet.open_at(rune_kit::SheetDetent::Large));
        }
        let hash = crate::bridge::read_pairing_hash();
        // Preview installs may use the coordinator and remote machine without a
        // physical host. This routing hint never establishes reviewer authority.
        s.tasks.available = crate::bridge::review_entry();
        s.tasks.enrolled = s.tasks.available && crate::bridge::review_paired();
        if hash.is_empty() && s.tasks.available {
            if crate::bridge::machine_entry() {
                if s.tasks.enrolled && !crate::bridge::review_active() {
                    // A fresh WebAuthn prompt must start from a user gesture.
                    s.tasks.message = Some("Tap Machine to sign in and open Linux.");
                } else {
                    s.open_machine();
                }
            } else if s.tasks.enrolled && crate::bridge::review_active() {
                s.review("connect", "", 0);
            }
        } else if !hash.is_empty() || s.hosts.is_empty() {
            let detent = if s.pwa_installed { rune_kit::SheetDetent::Medium } else { rune_kit::SheetDetent::Large };
            drop(s.pair_sheet.open_at(detent));
            if !hash.is_empty() {
                s.pair_input.text = hash;
                s.pair_from_input();
            }
        }
        s.sync_app_badge();
        s
    }

    pub fn record_beat(&mut self, node: &str, now: f64) {
        let last = self.beats.entry(node.to_owned()).or_insert(now);
        if now < *last || now - *last >= 3.0 {
            *last = now;
        }
    }

    pub fn packet_age(&self, node: &str) -> Option<f64> {
        let last = *self.beats.get(node)?;
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        let now = crate::bridge::now_fractional();
        #[cfg(any(not(target_arch = "wasm32"), site_preview))]
        let now = SAMPLE_NOW as f64;
        let age = now - last;
        (0.0..2.0).contains(&age).then_some(age)
    }

    pub fn dealing_pair(&self) -> bool {
        self.in_pwa_pair_stage() && self.device_invite.is_none() && self.pairing.is_none()
            && (self.pair_target != PairTarget::Host || self.hosts.is_empty() || self.adding_host)
    }

    pub const DEAL_END: f32 = 0.85;

    fn advance_deal(&mut self, dt: f32) -> bool {
        if !self.pair_sheet.is_open() || !self.dealing_pair() {
            self.deal_time = 0.;
            return false;
        }
        let prior = self.deal_time;
        self.deal_time = (prior + dt).min(Self::DEAL_END);
        (prior * 48.).floor() != (self.deal_time * 48.).floor()
            || (prior < Self::DEAL_END && self.deal_time == Self::DEAL_END)
    }

    /// `AppSpec::poll`: ticks the pending-request countdowns once per second
    /// and measures the Live Peek frame rate.
    pub fn poll(s: &mut App, now: f64, tx: &mut Tx) -> bool {
        // Rune supplies an absolute frame clock, including repeated polls at the same time.
        let dt = (now - s.last_poll.replace(now).unwrap_or(now)).max(0.);
        let target = if s.vault_unlocked { 1. } else { 0. };
        let moving = s.safe_progress != target;
        if moving {
            let step = (dt.min(0.05) / 0.82) as f32;
            s.safe_progress += (target - s.safe_progress).clamp(-step, step);
        }
        let mut delay = 1000;
        if let Some(t) = &s.toast {
            let age = t.elapsed.as_millis() as u64;
            delay = if age < 240 || age + 180 >= t.duration_ms { 16 }
                else { (t.duration_ms - age - 180).min(delay) };
        }
        if moving || s.peek_close > 0. || (s.pair_sheet.is_open() && s.dealing_pair() && s.deal_time < Self::DEAL_END) {
            delay = 16;
        } else if s.live_peek_sheet.is_open() && s.stream.frame_seq == 0 {
            delay = delay.min(33);
        } else if s.tab == Tab::Feed || s.packet_moving {
            delay = delay.min(100);
        }


        let previous = s.clock;
        s.clock += dt;
        let mut changed = s.advance_deal(dt as f32) || moving;
        #[cfg(all(target_arch = "wasm32", site_preview))]
        { changed |= crate::showcase::pump(s); }
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        #[cfg(not(feature = "alpha"))]
        { changed |= s.poll_tasks(); }
        let visible_feed = s.tab == Tab::Feed && !s.devices_open && !s.tasks.detail_open() && !s.shell_sheet.is_open()
            && !s.live_peek_sheet.is_open() && !s.pair_sheet.is_open() && !s.host_switcher_sheet.is_open();
        if !visible_feed && s.inbox.pull.get() != Pull::Loading {
            s.inbox.pull.set(Pull::Idle);
        } else if s.inbox.pull.get() == Pull::Released {
            s.inbox.pull.set(Pull::Idle);
            #[cfg(all(target_arch = "wasm32", not(site_preview)))]
            if s.inbox.refreshing.is_empty() {
                for channel in s.inbox.latest.values() {
                    let (done, result) = tokio::sync::oneshot::channel();
                    if channel.try_send(done).is_ok() { s.inbox.refreshing.push(result); }
                }
                if s.tasks.connected {
                    s.review("refresh", "", 0);
                }
                if s.inbox.refreshing.is_empty() && !s.tasks.connected {
                    s.show_toast("Reconnect to refresh activity");
                } else {
                    s.inbox.pull.set(Pull::Loading);
                }
            }
            s.inbox.pour_time = 0.;
            changed = true;
        }
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        if !s.inbox.refreshing.is_empty() || s.inbox.pull.get() == Pull::Loading {
            let mut failed = false;
            s.inbox.refreshing.retain_mut(|result| match result.try_recv() {
                Err(tokio::sync::oneshot::error::TryRecvError::Empty) => true,
                response => { failed |= !matches!(response, Ok(true)); false }
            });
            if failed { s.show_toast("Some activity couldn’t refresh. Pull down to retry."); }
            let done = s.inbox.refreshing.is_empty() && s.tasks.sending != Some("refresh");
            if done { s.inbox.pull.set(Pull::Idle); }
            changed |= failed || done;
        }
        if visible_feed && s.inbox.pull.get() != Pull::Idle {
            delay = delay.min(33);
            let before = s.inbox.pour_time;
            s.inbox.pour_time += dt.min(0.1) as f32;
            changed |= before == 0. || (before * 30.).floor() != (s.inbox.pour_time * 30.).floor();
        } else if s.inbox.pour_time != 0. {
            s.inbox.pour_time = 0.;
            changed = true;
        }
        tx.wake_after_key(rune::WakeKey::new(0x534c), std::time::Duration::from_millis(delay));
        changed |= s.advance_notice(dt);
        if s.peek_close > 0. {
            s.peek_close = (s.peek_close - dt as f32).max(0.);
            changed = true;
        }
        if s.live_peek_sheet.is_open() && s.stream.frame_seq == 0 {
            let before = s.peek_time;
            s.peek_time = before + dt as f32;
            // Keep the slow sway cheap between full-rate gestures.
            let fps = if s.stream.active || before < PEEK_ARRIVAL || sip_time(before + s.sip_offset).is_some()
                || s.sip_age().is_some() { 30. } else { 12. };
            changed |= ((!s.stream.active || before < 1.) && (before * fps).floor() != (s.peek_time * fps).floor())
                || peek_lights(before) != peek_lights(s.peek_time)
                || window_gaze(before) != window_gaze(s.peek_time);
        }
        if (previous * 24.).floor() != (s.clock * 24.).floor() {
            let moving = |node: &str, link: Link| {
                !matches!(link, Link::Offline { .. }) && s.packet_age(node).is_some()
            };
            let visible = !s.stream.active && (if s.host_switcher_sheet.is_open() || (s.devices_open && s.focus_device.is_some()) {
                s.hosts.iter().enumerate().any(|(i, h)| {
                    moving(&h.node_id, if i == s.active_host_idx { s.link } else { h.link })
                })
            } else {
                s.tab == Tab::Settings && s.prefs_pane == PrefsPane::Hosts
                    && moving(&s.host.node_id, s.link)
            });
            // Request one final frame to restore the resting expression.
            changed |= visible || s.packet_moving;
            s.packet_moving = visible;
        }
        if s.clock < 1.0 {
            return changed;
        }
        let ticks = s.clock.floor() as u64;
        s.clock = s.clock.fract();
        if s.vault_unlocked {
            s.tick_vault_fields(ticks);
            s.vault_ttl_secs = s.vault_ttl_secs.saturating_sub(ticks);
            if s.vault_ttl_secs == 0 { s.lock_vault(); }
            changed = true;
        }
        for p in &mut s.pending {
            if p.seconds_left > 0 {
                p.seconds_left = p.seconds_left.saturating_sub(ticks as u32);
                changed = true;
            }
        }
        for p in &mut s.pending_secrets {
            if p.seconds_left > 0 {
                p.seconds_left = p.seconds_left.saturating_sub(ticks as u32);
                changed = true;
            }
        }
        if s.pending_secrets.iter().any(|p|p.seconds_left==0){
            s.pending_secrets.retain(|p|{
                #[cfg(all(target_arch="wasm32",not(site_preview)))]
                if p.seconds_left==0 {crate::bridge::cancel_release(&p.request.id);}
                p.seconds_left>0
            });
            s.sync_app_badge();
        }
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        for rows in s.other_requests.values_mut() {
            let count = rows.len();
            rows.retain(|r| r.2 > crate::bridge::now_secs());
            changed |= rows.len() != count;
        }
        if cfg!(all(target_arch = "wasm32", not(site_preview))) && s.pending.iter().any(|p| p.seconds_left == 0) {
            s.pending.retain(|p| p.seconds_left > 0);
            s.sync_app_badge();
            changed = true;
        }
        if s.stream.active {
            // The browser build receives real `StreamFrame`s over iroh; native
            // previews simulate the flowing stream locally.
            #[cfg(any(not(target_arch = "wasm32"), site_preview))]
            if s.stream.blocked_reason.is_none() {
                s.stream.frame_seq += u64::from(s.stream.fps.max(1));
                changed = true;
            }
            #[cfg(all(target_arch = "wasm32", not(site_preview)))]
            if s.stream.blocked_reason.is_none() {
                let painted = crate::bridge::paint_count() as u64;
                s.peek_idle = if painted == s.stream.tick_seq { s.peek_idle.saturating_add(1) } else { 0 };
                s.stream.frame_seq = painted;
                if s.peek_idle >= 8 {
                    s.end_stream(true);
                    s.stream.blocked_reason = Some("No picture received. Focus a shareable window on the computer, then retry.".into());
                    return true;
                }
            }
            // Measured fps: frames that arrived since the last tick.
            let measured = s
                .stream
                .frame_seq
                .saturating_sub(s.stream.tick_seq)
                .min(240) as u8;
            if measured != s.stream.fps {
                s.stream.fps = measured;
                changed = true;
            }
            s.stream.tick_seq = s.stream.frame_seq;
        }
        changed
    }

    pub fn merge_feed(&mut self, mut row: FeedRow) {
        // Replayed request summaries are history only. Live cards arrive on iroh.
        if row.notification.app_name == "sudoLoco"
            && let Some(id) = row.notification.id.strip_prefix("request-") {
            row.kind = FeedKind::ApprovalWake;
            row.request_id = Some(id.to_string());
            row.notification.id = format!("sudo-{id}");
        }
        if let Some(mark) = self.inbox.marks.get(&row.key()) {
            if mark.deleted { return; }
            if let Some(read) = mark.read { row.notification.read = read; }
        }
        let encoded_icon = row.notification.icon_png.take();
        let n = &row.notification;
        if self.feed.iter().any(|r| r.notification.host_id == n.host_id &&
            r.notification.id == n.id && r.kind == row.kind) { return; }
        if let Some(encoded) = encoded_icon.as_ref().filter(|e| e.len() <= 16384) {
            use base64::Engine;
            let key = (n.host_id.clone(), n.app_name.clone());
            if self.inbox.icons.len() < 256 && !self.inbox.icons.contains_key(&key)
                && let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(encoded)
                && bytes.starts_with(b"\x89PNG\r\n\x1a\n") && bytes.len() > 24
                && [16,20].iter().all(|&i| (1..=48).contains(&u32::from_be_bytes(bytes[i..i+4].try_into().unwrap())))
            {
                static CACHE: std::sync::OnceLock<rune::ImageCache> = std::sync::OnceLock::new();
                let cache = CACHE.get_or_init(|| rune::ImageCache::new(std::sync::Arc::new(|| {})));
                self.inbox.icons.insert(key, cache.load(bytes));
            }
        }
        self.notif_hosts_expanded.entry(n.host_id.clone()).or_insert(true);
        if row.kind == FeedKind::Notification
            && !n.id.starts_with("welcome-")
            && self.selected_source(&n.host_id)
            && !self.discovered_apps.iter().any(|a| a.eq_ignore_ascii_case(&n.app_name))
        {
            self.discovered_apps.push(n.app_name.clone());
        }
        self.feed.insert(0, row);
        self.feed.sort_by_key(|r| std::cmp::Reverse(r.notification.timestamp));

    }

    #[cfg(not(feature = "alpha"))]
    pub fn accept_audit(&mut self, record: AuditRecord) {
        let Some(key) = self.audit_key else { return };
        let mut records: Vec<_> = self.audit.iter().map(|a| a.record.clone()).collect();
        if let Some(known) = records.iter().find(|a| a.seq == record.seq && a.hash == record.hash) {
            self.pending.retain(|p| p.request.id != known.request.id);
            return;
        }
        records.push(record.clone());
        records.sort_by_key(|r| r.seq);
        self.chain = ChainHealth::of(&records, &key);
        if !self.chain.verified { return; }
        self.pending.retain(|p| p.request.id != record.request.id);
        self.record_outcome(&record, self.host.node_id.clone());
        self.audit.push(AuditRow { record, expanded: false });
        self.audit.sort_by_key(|r| std::cmp::Reverse(r.record.seq));
        self.audit.truncate(100);
    }

    pub fn record_outcome(&mut self, record: &AuditRecord, node: String) {
        let req = &record.request;
        self.feed.retain(|row| !(row.kind == FeedKind::ApprovalWake
            && row.notification.host_id == node && row.request_id.as_ref() == Some(&req.id)));
        let outcome = match (record.decision.approved, record.decision.method) {
            (true, DecisionMethod::LocalFingerprint) => "Approved by local fingerprint",
            (true, DecisionMethod::FaceIdIroh) => "Approved by phone passkey",
            (true, _) => "Approved",
            (_, DecisionMethod::Replied) => "Replied without approval",
            (_, DecisionMethod::DeniedByUser) => "Declined on phone",
            (_, DecisionMethod::Timeout) => "Approval expired",
            _ => "No sudoLoco approval",
        };
        let row = FeedRow {
            kind: FeedKind::ApprovalWake, request_id: Some(req.id.clone()),
            notification: DesktopNotification {
                icon_png: None,
                id: format!("sudo-{}", req.id), host_id: node,
                app_name: "sudoLoco".into(), summary: format!("{outcome} · {}", req.hostname),
                body: req.command.clone(), urgency: 2, priority: NotificationPriority::Priority,
                timestamp: record.decision.decided_at, read: true,
            },
        };
        self.inbox.outcomes.insert(row.key(), record.decision.approved);
        self.merge_feed(row);
    }

    pub fn selected_source(&self, id: &str) -> bool {
        self.host.node_id == id || self.hosts.get(self.active_host_idx).is_some_and(|h| h.host_id == id)
    }

    /// Feed rows under the active filter pill.
    /// A wake is a navigation hint, never authority to make a decision.
    pub fn review_wake(&mut self, id: String) {
        if self.live_peek_sheet.is_open() { self.stop_live_peek(); }
        self.close_quick_shell();
        drop(self.host_switcher_sheet.close());
        self.tab = Tab::Feed;
        self.devices_open = false;
        self.tasks.inspect(None);
        self.review_id = (!id.is_empty()).then_some(id);
        self.feed_filter = if self.review_id.is_some() { FeedFilter::Approvals } else { FeedFilter::All };
        self.vm_gates_expanded |= self.review_id.is_some();
    }

    pub fn filtered_feed(&self) -> Vec<&FeedRow> {
        self.feed.iter().filter(|r| {
            let archived = self.inbox.archived(&r.key());
            if self.feed_filter == FeedFilter::Archive { return archived; }
            !archived && match self.feed_filter {
                FeedFilter::Priority => r.kind == FeedKind::ApprovalWake
                    || r.notification.priority == NotificationPriority::Priority
                    || (self.selected_source(&r.notification.host_id)
                        && self.rules.classify_app(&r.notification.app_name) == AppRule::Priority),
                FeedFilter::Approvals => r.kind == FeedKind::ApprovalWake,
                _ => true,
            }
        }).collect()
    }

    pub fn unread_count(&self) -> usize {
        self.feed.iter().filter(|r| !r.notification.read && !self.inbox.archived(&r.key())).count()
    }

    pub fn act_on_row(&mut self, key: &str, action: RowAction) {
        let Some(index) = self.feed.iter().position(|r| r.key() == key) else { return };
        self.inbox.open = None;
        let mark = self.inbox.marks.entry(key.to_owned()).or_default();
        match action {
            RowAction::Read(read) => {
                mark.read = Some(read);
                self.feed[index].notification.read = read;
            }
            RowAction::Archive(value) => mark.archived = value,
            RowAction::Delete => {
                mark.deleted = true;
                self.feed.remove(index);
                self.show_toast("Removed from this device’s feed");
            }
        }
        if !self.inbox.save() { self.show_toast("Change saved for this session only"); }
        self.sync_app_badge();
    }

    pub fn toggle_row(&mut self, key: &str) {
        if self.inbox.open.as_deref() == Some(key) { self.inbox.open = None; }
        else {
            self.act_on_row(key, RowAction::Read(true));
            self.inbox.open = Some(key.to_owned());
        }
    }

    /// Feed rows under the active filter, grouped by their origin host in
    /// first-seen order — the Feed tab renders one section per host.
    pub fn feed_by_host(&self) -> Vec<(&str, Vec<&FeedRow>)> {
        let mut grouped: Vec<(&str, Vec<&FeedRow>)> = Vec::new();
        for row in self.filtered_feed() {
            let host = row.notification.host_id.as_str();
            match grouped.iter_mut().find(|(h, _)| *h == host) {
                Some((_, rows)) => rows.push(row),
                None => grouped.push((host, vec![row])),
            }
        }
        grouped
    }

    /// Whether one host's forwarded-notification section is expanded.
    pub fn notif_host_expanded(&self, host_id: &str) -> bool {
        self.notif_hosts_expanded.get(host_id).copied().unwrap_or(false)
    }

    /// Expand or collapse one host's forwarded-notification section.
    pub fn toggle_notif_host(&mut self, host_id: &str) {
        let next = !self.notif_host_expanded(host_id);
        self.notif_hosts_expanded.insert(host_id.to_string(), next);
    }

    /// Expand or collapse the paused VM gates disclosure row.
    pub fn toggle_vm_gates(&mut self) {
        self.vm_gates_expanded = !self.vm_gates_expanded;
    }

    /// Audit rows matching the search box (command, chain, method, user).
    pub fn filtered_audit(&self) -> Vec<&AuditRow> {
        let q = self.audit_query.text.trim().to_ascii_lowercase();
        if q.is_empty() {
            return self.audit.iter().collect();
        }
        self.audit
            .iter()
            .filter(|row| {
                let r = &row.record;
                let method = format!("{:?}", r.decision.method).to_ascii_lowercase();
                r.request.command.to_ascii_lowercase().contains(&q)
                    || r.request.user.contains(&q)
                    || r.request.process_chain.join(" ").to_ascii_lowercase().contains(&q)
                    || method.contains(&q)
            })
            .collect()
    }

    /// Vault entries matching the search box.
    pub fn filtered_vault(&self) -> Vec<&VaultItem> {
        let q = self.vault_query.text.trim().to_ascii_lowercase();
        if q.is_empty() {
            return self.vault.iter().collect();
        }
        self.vault
            .iter()
            .filter(|v| {
                v.id=="field" || v.name.to_ascii_lowercase().contains(&q)
                    || v.username.to_ascii_lowercase().contains(&q)
            })
            .collect()
    }

    /// Total unread notifications + pending sudo/VM approvals for the app icon badge.
    pub fn badge_count(&self) -> u32 {
        let unread_notifs = self.unread_count();
        (self.other_requests.values().map(Vec::len).sum::<usize>() + self.pending.len() + self.vm_gates.len() + unread_notifs) as u32
    }

    /// Push `badge_count()` to `navigator.setAppBadge` and the service worker.
    pub fn sync_app_badge(&self) {
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        #[cfg(not(feature = "alpha"))]
        crate::bridge::set_app_badge(self.badge_count());
    }

    /// Mark all forwarded feed notifications read and clear/update the app icon badge.
    pub fn mark_all_read(&mut self) {
        for r in &mut self.feed {
            r.notification.read = true;
            self.inbox.marks.entry(r.key()).or_default().read = Some(true);
        }
        if !self.inbox.save() { self.show_toast("Read status saved for this session only"); return; }
        self.sync_app_badge();
        self.show_toast("Feed marked read — icon badge updated");
    }

    pub fn set_app_rule(&mut self, app: &str, rule: AppRule) {
        self.delivery(sudoloco_protocol::DeliveryChange::App { name: app.into(), rule });
    }

    pub fn delivery(&mut self, change: sudoloco_protocol::DeliveryChange) {
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        if self.link.is_direct() && self.net.as_ref().is_some_and(|n| crate::net_wasm::change_delivery(n, change)) {
            self.show_toast("Saving…");
        } else {
            self.show_toast("Connect to this computer to change delivery");
        }
        #[cfg(any(not(target_arch = "wasm32"), site_preview))]
        change.apply(&mut self.rules);
    }

    pub fn show_toast(&mut self, text: impl Into<String>) {
        let text = text.into();
        let duration_ms = (3400 + text.chars().count() as u64 * 45).min(12000);
        self.toast = Some(Toast { text, detail: None, elapsed: std::time::Duration::ZERO, duration_ms });
    }



    fn advance_notice(&mut self, dt: f64) -> bool {
        let Some(t) = &mut self.toast else { return false };
        let entering = t.elapsed.as_millis() < 240;
        t.elapsed += std::time::Duration::from_secs_f64(dt.max(0.));
        let age = t.elapsed.as_millis() as u64;
        if age >= t.duration_ms {
            self.toast = None;
            return true;
        }
        entering || age + 180 >= t.duration_ms
    }

    pub fn announce_unlock(&mut self) {
        let secs = self.vault_ttl_secs;
        let span = match secs {
            1 => "1 second".to_owned(),
            60 => "1 minute".to_owned(),
            n if n > 0 && n % 60 == 0 => format!("{} minutes", n / 60),
            n => format!("{n} seconds"),
        };
        self.show_toast("Vault unlocked");
        if let Some(t) = &mut self.toast { t.detail = Some(format!("Locks again in {span}")); }
    }

    /// True once the user is running inside the installed PWA or explicitly
    /// bypassed Step 1 via `continue_in_browser()`.
    pub fn in_pwa_pair_stage(&self) -> bool {
        self.pwa_installed || self.browser_override || self.pair_target != PairTarget::Host
    }

    /// Allow pairing directly from a browser tab without installing the PWA first.
    pub fn continue_in_browser(&mut self) {
        #[cfg(all(target_arch = "wasm32", site_preview))]
        if crate::showcase::setup_action(self, "recheck") { return; }
        self.browser_override = true;
        self.show_toast("Direct iroh mode — install PWA anytime for Push & Badges");
    }

    /// Re-check standalone PWA status (browser build) and report readiness.
    pub fn refresh_pwa_status(&mut self) {
        #[cfg(all(target_arch = "wasm32", site_preview))]
        if crate::showcase::setup_action(self, "recheck") { return; }
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        {
            self.pwa_installed = crate::bridge::is_standalone_pwa();
            self.notification_status = crate::bridge::notification_status();
        }
        if self.in_pwa_pair_stage() {
            self.show_toast("Installed PWA detected — scan QR again for direct iroh auth");
        } else {
            self.show_toast("Browser tab detected — Add to Home Screen for Push & Badges");
        }
    }

    /// Re-check browser notification permission status and report readiness.
    pub fn refresh_notification_status(&mut self) {
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        {
            self.pwa_installed = crate::bridge::is_standalone_pwa();
            self.notification_status = crate::bridge::notification_status();
        }
        match self.notification_status.as_str() {
            "denied" => self.show_toast(
                "Notifications are blocked. Open iOS Settings → Notifications → SudoLoco → Allow Notifications.",
            ),
            "needs-homescreen" => self.show_toast(
                "Add SudoLoco to your Home Screen (Share ↑ → Add to Home Screen) to receive push alerts.",
            ),
            "granted" => self.show_toast("Notifications allowed — tap Enable Notifications to subscribe"),
            _ => self.show_toast("Ready to enable notifications"),
        }
    }

    fn apply_pair_paste(&mut self, epoch: u64, text: Option<&str>) {
        if epoch != self.pair_generation || !self.pair_sheet.is_open() || self.pairing_busy
            || self.device_invite.is_some() || self.pairing.is_some()
            || !self.pair_input.text.trim().is_empty() { return; }
        match text {
            None => self.show_toast("Clipboard unavailable. Paste directly into the field."),
            Some(raw) if raw.len() > 8192 => self.show_toast("Too long. Copy just the pairing code or link."),
            Some(raw) if raw.trim().is_empty() => self.show_toast("Copy a pairing code or link first."),
            Some(raw) => {
                // Filling the field must never start pairing or request a passkey.
                self.pair_input = TextEdit::new(raw.trim());
                self.toast = None;
            }
        }
    }

    pub(crate) fn paste_pair_input(&mut self, _tx: &mut Tx) {
        #[cfg(all(target_arch = "wasm32", site_preview))]
        if crate::showcase::setup_action(self, "paste") { return; }
        self.pair_generation = self.pair_generation.wrapping_add(1);
        let epoch = self.pair_generation;
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        {
            let Some(handle) = self.app_handle.clone() else { return; };
            // Start the browser request synchronously, while this tap has user activation.
            let Ok(read) = crate::bridge::read_pair_clipboard() else {
                self.apply_pair_paste(epoch, None);
                return;
            };
            wasm_bindgen_futures::spawn_local(async move {
                let text = wasm_bindgen_futures::JsFuture::from(read).await.ok().and_then(|v| v.as_string());
                handle.update(move |s, tx| {
                    s.apply_pair_paste(epoch, text.as_deref());
                    tx.instant();
                });
            });
        }
        #[cfg(any(not(target_arch = "wasm32"), site_preview))]
        _tx.read_clipboard(move |s: &mut App, content, tx| {
            s.apply_pair_paste(epoch, Some(content.text()));
            tx.instant();
        });
    }

    pub(crate) fn clear_pair_form(&mut self) {
        self.pair_generation = self.pair_generation.wrapping_add(1);
        self.network_pairing = false;
        if self.pair_target != PairTarget::Host { self.pairing_busy = false; }
        self.adding_host = false;
        self.pairing = None;
        self.device_invite = None;
        self.pair_target = PairTarget::Host;
        self.pair_input = TextEdit::new("");
    }

    #[cfg(any(test, all(target_arch = "wasm32", not(site_preview))))]
    pub(crate) fn open_mesh_pair(&mut self, open_machine: bool) {
        if !self.tasks.available || self.pairing_busy || self.pairing.is_some() { return; }
        self.clear_pair_form();
        self.pair_target = PairTarget::Device { open_machine };
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        { self.network_pairing = crate::bridge::owner_available(); }
        self.deal_time = 0.;
        self.toast = None;
        drop(self.pair_sheet.open_at(rune_kit::SheetDetent::Medium));
    }

    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    pub(crate) fn open_machine(&mut self) {
        if !self.tasks.available || self.pairing_busy || self.tasks.sending.is_some() { return; }
        if !crate::bridge::review_paired() {
            self.open_mesh_pair(true);
        } else if crate::bridge::review_active() {
            crate::bridge::open_machine();
        } else {
            if self.tasks.connected { self.close_tasks(); }
            self.review("machine-connect", "", 0);
        }
    }

    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    pub(crate) fn pair_on_network(&mut self) {
        if !self.network_pairing || self.pair_target == PairTarget::Host
            || self.pairing_busy || !self.dealing_pair() { return; }
        let Some(handle) = self.app_handle.clone() else { return; };
        self.pair_generation = self.pair_generation.wrapping_add(1);
        let epoch = self.pair_generation;
        self.pairing_busy = true;
        self.toast = None;
        wasm_bindgen_futures::spawn_local(async move {
            let invite = crate::bridge::owner_invite().await.ok().and_then(|v| v.as_string());
            handle.update(move |s, tx| {
                // A late network response must never populate another sheet.
                if s.pair_generation != epoch { return; }
                s.pairing_busy = false;
                if !s.pair_sheet.is_open() { return; }
                if let Some(code) = invite.as_deref().and_then(|v| s.pair_target.invitation(v)) {
                    s.confirm_device_invite(code.to_owned());
                } else {
                    s.network_pairing = false;
                    s.show_toast("Network pairing unavailable. Scan or paste your invitation.");
                }
                tx.instant();
            });
        });
    }

    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    fn confirm_device_invite(&mut self, code: String) {
        self.pair_input = TextEdit::new("");
        if self.tasks.connected || crate::bridge::review_paired() {
            self.show_toast("Already paired. Sign in from Activity.");
            return;
        }
        if self.pair_target == PairTarget::Host {
            self.pair_target = PairTarget::Device { open_machine: false };
        }
        self.device_invite = Some(code);
        self.toast = None;
        drop(self.pair_sheet.open_at(rune_kit::SheetDetent::Large));
    }

    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    pub fn pair_from_input(&mut self) {
        if self.pairing_busy || self.device_invite.is_some() { return; }
        if self.tasks.available {
            if let Some(code) = self.pair_target.invitation(&self.pair_input.text) {
                self.confirm_device_invite(code.to_owned());
                return;
            }
            if self.pair_target != PairTarget::Host {
                self.pair_input = TextEdit::new("");
                self.show_toast("Invalid invitation. Scan a new QR code or paste the full code.");
                return;
            }
        }
        #[cfg(feature = "alpha")]
        let parsed = {
            if !self.pwa_installed || !self.hosts.is_empty() { return; }
            parse_alpha_pairing(&self.pair_input.text)
        };
        #[cfg(not(feature = "alpha"))]
        let parsed = parse_pairing_payload(&self.pair_input.text);
        match parsed {
            Ok(info) if info.node_id.parse::<iroh::EndpointId>().is_ok() => {
                self.pairing = Some(info);
                self.pair_input.text.clear();
                drop(self.pair_sheet.open_at(rune_kit::SheetDetent::Large));
            }
            #[cfg(feature = "alpha")]
            Err(message) => self.show_toast(message),
            _ => self.show_toast("Invalid pairing code. Scan a new QR code."),
        }
    }

    #[cfg(any(not(target_arch = "wasm32"), site_preview))]
    pub fn pair_from_input(&mut self) {
        #[cfg(all(target_arch = "wasm32", site_preview))]
        if crate::showcase::setup_action(self, "connect") { return; }
        match self.apply_pairing_text() {
            Ok((node, token, name, rp_id)) => {
                #[cfg(all(target_arch = "wasm32", not(site_preview)))]
                if let Some(handle) = self.app_handle.clone() {
                    let net = crate::net_wasm::connect(&node, handle);
                    crate::net_wasm::pair_complete(
                        net.clone(),
                        token,
                        "sudoloco Phone".into(),
                        rp_id,
                    );
                    self.net = Some(net);
                }
                #[cfg(any(not(target_arch = "wasm32"), site_preview))]
                let _ = (node, token, rp_id);
                self.pair_input.text.clear();
                drop(self.pair_sheet.close());
                self.show_toast(format!(
                    "Pairing with {name}: create the passkey, then confirm its fingerprint on the host"
                ));
            }
            Err(err) => self.show_toast(err),
        }
    }

    #[cfg(any(not(target_arch = "wasm32"), site_preview))]
    fn apply_pairing_text(&mut self) -> Result<(String, String, String, String), String> {
        let parsed = parse_pairing_payload(&self.pair_input.text)?;
        let node = parsed.node_id.trim().to_ascii_lowercase();
        let name = parsed
            .hostname
            .clone()
            .unwrap_or_else(|| format!("host-{}", node.chars().take(6).collect::<String>()));
        if let Some(pos) = self.hosts.iter().position(|h| h.node_id == node) {
            self.active_host_idx = pos;
        } else {
            self.hosts.push(HostSummary {
                host_id: node.chars().take(12).collect(),
                hostname: name.clone(),
                node_id: node.clone(),
                kind: HostKind::Physical,
                link: Link::Direct { rtt_ms: 24 },
            });
            self.active_host_idx = self.hosts.len() - 1;
        }
        self.host = PairedHost { hostname: name.clone(), node_id: node.clone() };
        self.link = Link::Direct { rtt_ms: 24 };
        self.lock_vault();
        self.seed_welcome_feed(&node, &name);
        Ok((node, parsed.pairing_token, name, parsed.rp_id))
    }

    /// Seed interactive Welcome and Next Steps cards into the Activity feed right
    /// after pairing so the feed is immediately helpful rather than empty.
    pub fn seed_welcome_feed(&mut self, node: &str, hostname: &str) {
        let prefix: String = node.chars().take(12).collect();
        #[cfg(target_arch = "wasm32")]
        let now = (js_sys::Date::now() / 1000.0) as u64;
        #[cfg(not(target_arch = "wasm32"))]
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let cards = [
            (
                format!("welcome-intro-{prefix}"),
                "Welcome to SudoLoco".to_string(),
                format!(
                    "Paired with {hostname} over encrypted P2P. Approve remote sudo prompts with Face ID."
                ),
                NotificationPriority::Priority,
                now,
            ),
            (
                format!("welcome-next-{prefix}"),
                "Next steps".to_string(),
                format!(
                    "Run sudo true on {hostname} to test Face ID approval, or open the menu bar icon to configure Live Peek and alerts."
                ),
                NotificationPriority::Normal,
                now.saturating_sub(1),
            ),
        ];
        for (id, summary, body, priority, ts) in cards {
            let row = FeedRow {
                kind: FeedKind::Notification,
                notification: DesktopNotification {
                    icon_png: None,
                    id,
                    host_id: node.to_string(),
                    app_name: "SudoLoco".into(),
                    summary,
                    body,
                    urgency: 1,
                    priority,
                    timestamp: ts,
                    read: true,
                },
                request_id: None,
            };
            if !self.inbox.archived(&row.key()) {
                self.merge_feed(row);
            }
        }
    }

    pub fn pairing_label(&self) -> &'static str {
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        if self.cancel_pairing.is_some() { return "Cancel pairing"; }
        if self.pairing_busy { "Pairing…" } else { "Create passkey" }
    }

    pub fn interrupt_pairing(&mut self, submitted: bool, reason: String) {
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        {
            self.cancel_pairing = None;
            self.pair_fingerprint = None;
        }
        self.pairing_busy = false;
        if submitted { self.pairing = None; }
        self.show_toast(reason);
    }

    pub fn scan_qr(&mut self, _origin: [f32; 2]) {
        #[cfg(all(target_arch = "wasm32", site_preview))]
        if crate::showcase::setup_action(self, "scan") { return; }
        if self.pairing_busy { return; }
        self.pair_generation = self.pair_generation.wrapping_add(1);
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        if let Some(handle) = self.app_handle.clone() {
            crate::net_wasm::scan_qr_into_app(handle, _origin);
            return;
        }
        self.show_toast("Run loco qr on the test host or sudo loco qr for a system install");
    }

    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    pub fn enroll_passkey(&mut self) {
        if self.pairing_busy {
            if let Some(cancel) = self.cancel_pairing.take() { let _ = cancel.send(()); }
            return;
        }
        if self.device_invite.is_some() {
            self.review("connect", "", 0);
            return;
        }
        if let (Some(handle), Some(info)) = (self.app_handle.clone(), self.pairing.clone()) {
            self.pairing_busy = true;
            crate::net_wasm::enroll_passkey_in_app(handle, info);
        } else {
            self.scan_qr([0.; 2]);
        }
    }

    #[cfg(any(not(target_arch = "wasm32"), site_preview))]
    pub fn enroll_passkey(&mut self) {
        #[cfg(all(target_arch = "wasm32", site_preview))]
        if crate::showcase::setup_action(self, "passkey") { return; }
        self.passkey_enrolled = true;
        self.show_toast("Face ID passkey enrolled for sudoloco");
    }

    pub fn enable_push_notifications(&mut self) {
        #[cfg(all(target_arch = "wasm32", site_preview))]
        if crate::showcase::setup_action(self, "alerts") { return; }
        if self.push_busy {
            return;
        }
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        if let Some(handle) = self.app_handle.clone() {
            self.push_busy = true;
            wasm_bindgen_futures::spawn_local(async move {
                let status = crate::bridge::notification_status();
                if status == "needs-homescreen" {
                    handle.update(move |s, tx| {
                        s.notification_status = status;
                        s.push_busy = false;
                        s.show_toast("Add SudoLoco to your Home Screen (Share ↑ → Add to Home Screen) to receive push alerts.");
                        tx.instant();
                    });
                    return;
                }
                if status == "denied" {
                    handle.update(move |s, tx| {
                        s.notification_status = status;
                        s.push_busy = false;
                        s.show_toast("Notifications are blocked. Open iOS Settings → Notifications → SudoLoco → Allow Notifications.");
                        tx.instant();
                    });
                    return;
                }
                match crate::bridge::push_subscribe().await {
                    Ok(_endpoint) => {
                        let next_status = crate::bridge::notification_status();
                        handle.update(move |s, tx| {
                            s.notification_status = next_status;
                            s.push_busy = false;
                            s.push_subscribed = true;
                            s.sync_app_badge();
                            tx.haptic(rune::Haptic::Selection);
                            crate::bridge::selection_tick();
                            if s.pair_sheet.is_open() {
                                drop(s.pair_sheet.close());
                                s.toast = None;
                                tx.animated();
                            } else {
                                s.show_toast("Push notifications and badges enabled");
                                tx.instant();
                            }
                        });
                    }
                    Err(e) => {
                        let next_status = crate::bridge::notification_status();
                        handle.update(move |s, tx| {
                            s.notification_status = next_status;
                            s.push_busy = false;
                            s.show_toast(format!("Push setup failed: {e}"));
                            tx.instant();
                        });
                    }
                }
            });
            return;
        }
        self.notification_status = "granted".into();
        self.push_subscribed = true;
        self.push_busy = false;
        self.sync_app_badge();
        if self.pair_sheet.is_open() {
            drop(self.pair_sheet.close());
            self.toast = None;
        } else {
            self.show_toast("Push & home-screen icon badges enabled");
        }
    }

    pub fn open_quick_shell(&mut self, target: ShellTarget) {
        self.overview = false;
        if !self.shell.running && self.shell.lines.is_empty() { self.shell.target = target; }
        drop(self.host_switcher_sheet.close());
        drop(self.shell_sheet.open_at(rune_kit::SheetDetent::Large));
    }

    pub fn close_quick_shell(&mut self) {
        self.overview = false;
        drop(self.shell_sheet.close());
    }

    pub fn switch_console(&mut self, index: usize) {
        if let Some(other) = self.other_shells.get_mut(index) {
            std::mem::swap(&mut self.shell, other);
        }
        self.overview = false;
    }

    pub fn new_console(&mut self, target: ShellTarget) {
        if self.other_shells.len() >= 5 { return; }
        let fresh = ShellState { target, last_exit: None, lines: vec![], ..Default::default() };
        self.other_shells.push(std::mem::replace(&mut self.shell, fresh));
        self.overview = false;
    }

    pub fn set_shell_target(&mut self, target: ShellTarget) {
        if self.shell.target == target { return; }
        if let Some(index) = self.other_shells.iter().position(|sh| sh.target == target) {
            self.switch_console(index);
        } else if self.shell.lines.is_empty() && !self.shell.running {
            self.shell.target = target;
        } else { self.new_console(target); }
    }

    pub fn route_output(&mut self, id: &str, chunk: String, exited: Option<i32>) {
        if self.shell.session_id.as_deref() == Some(id) {
            self.push_shell_output(chunk, exited);
        } else if let Some(index) = self.other_shells.iter().position(|sh| sh.session_id.as_deref() == Some(id)) {
            std::mem::swap(&mut self.shell, &mut self.other_shells[index]);
            self.push_shell_output(chunk, exited);
            std::mem::swap(&mut self.shell, &mut self.other_shells[index]);
        }
    }

    pub fn fail_shells(&mut self, lane: Option<usize>) {
        let ids: Vec<_> = std::iter::once(&self.shell).chain(self.other_shells.iter())
            .filter(|sh| sh.target == ShellTarget::HostIroh && lane.is_none_or(|id| sh.connection_id == Some(id)))
            .filter_map(|sh| sh.session_id.clone()).collect();
        for id in ids {
            self.unconfirmed_session(&id, "Disconnected. Check the host before retrying.");
        }
    }

    /// A transport failure or simulated check has no process exit status.
    pub fn unconfirmed_session(&mut self, id: &str, reason: &str) {
        let shells = std::iter::once(&mut self.shell).chain(self.other_shells.iter_mut());
        if let Some(sh) = shells.into_iter().find(|sh| sh.session_id.as_deref() == Some(id)) {
            sh.lines.push(ShellLine { kind: ShellLineKind::Meta, text: reason.into() });
            sh.last_exit = None;
            sh.session_id = None;
            sh.connection_id = None;
            if sh.interactive { sh.input = TextEdit::new(""); }
            sh.interactive = false;
            sh.running = false;
        }
    }

    pub fn resize_terminal(&mut self, w: f32, h: f32) {
        let size = ((w / 8.5).floor().clamp(40., 240.) as u16,
                    (h / 19.).floor().clamp(12., 120.) as u16);
        if self.shell.terminal_size == size { return; }
        self.shell.terminal_size = size;
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        if self.shell.interactive && self.shell.running && !self.view_only
            && let (Some(net), Some(id)) = (&self.net, &self.shell.session_id)
        {
            crate::net_wasm::resize_terminal(net, id, size);
        }
    }

    pub fn start_terminal(&mut self) {
        if self.view_only || !self.link.is_direct() || self.shell.running
            || self.shell.target != ShellTarget::HostIroh { return; }
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        if let Some(net) = self.net.clone() {
            let (cols,rows) = self.shell.terminal_size;
            let id = crate::bridge::new_id();
            if crate::net_wasm::shell_open(net, id.clone(), cols, rows, None) {
                self.shell.session_id = Some(id);
                self.shell.interactive = true;
                self.shell.running = true;
                self.shell.last_exit = None;
                self.push_shell_output(format!("Interactive terminal · {}", self.host.hostname),None);
                return;
            }
        }
        self.show_toast("Interactive terminals require a connected desktop agent.");
    }

    pub fn send_terminal(&mut self, control: Option<u8>) {
        if self.view_only || !self.link.is_direct() || !self.shell.running || !self.shell.interactive { return; }
        let Some(id) = self.shell.session_id.clone() else { return };
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        if let Some(net) = &self.net {
            let data = match control {
                Some(c @ (3 | 4)) => vec![c],
                Some(_) => return,
                None => {
                    let line = &self.shell.input.text;
                    if line.len() > 4096 || line.chars().any(char::is_control) {
                        self.show_toast("Send one line of up to 4096 bytes at a time.");
                        return;
                    }
                    format!("{line}\n").into_bytes()
                }
            };
            // PTY echo belongs to the host. Never mirror typed lines locally.
            if crate::net_wasm::shell_input(net, &id, &data) {
                if control.is_none() { self.shell.input = TextEdit::new(""); }
                return;
            }
        }
        let _ = control;
        self.unconfirmed_session(&id, "Input not confirmed. Check the computer.");
    }

    pub fn run_shell_command(&mut self) {
        if self.shell.running || (self.view_only && self.shell.target == ShellTarget::HostIroh) { return; }
        let cmd = self.shell.input.text.trim().to_string();
        if cmd.is_empty() {
            return;
        }
        self.shell.input.text.clear();
        self.shell.lines.push(ShellLine {
            kind: ShellLineKind::Prompt,
            text: format!("$ {cmd}"),
        });
        self.shell.running = true;
        self.shell.last_exit = None;
        self.command_number += 1;

        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        match self.shell.target {
            ShellTarget::HostIroh => {
                if let Some(net) = self.net.clone() {
                    let sid = crate::bridge::new_id();
                    self.shell.session_id = Some(sid.clone());
                    if !self.link.is_direct() || !crate::net_wasm::shell_open(net, sid.clone(), 80, 24, Some(cmd)) {
                        self.unconfirmed_session(&sid, "Computer disconnected.");
                    }
                    return;
                }
            }
            ShellTarget::EdgeSandbox => {
                if let Some(handle) = self.app_handle.clone() {
                    let box_id = self.host.hostname.clone();
                    let sid = format!("check-{}", self.command_number);
                    self.shell.session_id = Some(sid.clone());
                    crate::net_wasm::run_sandbox_check(handle, cmd, box_id, sid);
                    return;
                }
            }
        }

        if cfg!(all(target_arch = "wasm32", not(site_preview))) {
            self.push_shell_output("No connected host".into(), Some(1));
            return;
        }
        #[cfg(all(target_arch = "wasm32", site_preview))]
        if self.shell.target == ShellTarget::HostIroh && crate::showcase::shell(&cmd) {return;}
        // Native and offline previews have no process and no exit code.
        self.push_shell_output("Simulation only. No command was executed.".into(), None);
        self.shell.running = false;
    }

    /// Append decoded shell stdout/stderr lines and classify diff prefixes for
    /// Ghostty-style semantic coloring.
    pub fn push_shell_output(&mut self, chunk: String, exited: Option<i32>) {
        for raw in chunk.lines() {
            let line = raw.trim_end_matches('\r');
            let kind = if line.starts_with('+') {
                ShellLineKind::DiffAdd
            } else if line.starts_with('-') {
                ShellLineKind::DiffDel
            } else if line.to_ascii_lowercase().starts_with("err")
                || line.to_ascii_lowercase().contains("failed")
            {
                ShellLineKind::Stderr
            } else {
                ShellLineKind::Stdout
            };
            self.shell.lines.push(ShellLine { kind, text: line.to_string() });
        }
        if let Some(code) = exited {
            self.shell.session_id = None;
            self.shell.connection_id = None;
            if self.shell.interactive { self.shell.input = TextEdit::new(""); }
            self.shell.interactive = false;
            self.shell.running = false;
            self.shell.last_exit = Some(code);
            let lane = match self.shell.target {
                ShellTarget::HostIroh => "Computer",
                ShellTarget::EdgeSandbox => "Sandbox check",
            };
            self.shell.lines.push(ShellLine {
                kind: ShellLineKind::Meta,
                text: format!("exit {code} · {lane}"),
            });
        }
        if self.shell.lines.len() > 120 {
            let drain = self.shell.lines.len() - 120;
            self.shell.lines.drain(..drain);
        }
    }

    pub fn draft_mut(&mut self, key: &RequestKey) -> Option<&mut DecisionDraft> {
        match key {
            RequestKey::Sudo(id) => self.pending.iter_mut().find(|p| &p.request.id == id).map(|p| &mut p.draft),
            RequestKey::Gate(id) => self.vm_gates.iter_mut().find(|g| &g.vm_id == id).map(|g| &mut g.draft),
        }
    }

    pub fn suspend_gates(&mut self) {
        for gate in self.vm_gates.drain(..) {
            if !gate.draft.message.text.is_empty() {
                self.gate_drafts.insert(gate.vm_id, gate.draft.message.text.clone());
            }
        }
    }

    pub fn gate_draft(&mut self, id: &str) -> DecisionDraft {
        let mut draft = DecisionDraft::default();
        if let Some(message) = self.gate_drafts.remove(id) {
            draft.message = TextEdit::new(&message);
        }
        draft
    }

    pub fn finish_response(&mut self, key: &RequestKey, accepted: bool, status: String) {
        if accepted {
            match key {
                RequestKey::Sudo(id) => self.pending.retain(|p| &p.request.id != id),
                RequestKey::Gate(id) => self.vm_gates.retain(|g| &g.vm_id != id),
            }
            self.sync_app_badge();
        } else if let Some(draft) = self.draft_mut(key) {
            draft.sending = None;
        }
        self.show_toast(status);
    }

    pub fn respond(&mut self, key: &RequestKey, action: Response) {
        #[cfg(all(target_arch = "wasm32", not(site_preview), feature = "alpha"))]
        if self.view_only || !self.remote_armed || !matches!(key, RequestKey::Sudo(id)
            if self.pending.iter().any(|p| &p.request.id == id && p.seconds_left > 0
                && p.request.expires_at > crate::bridge::now_secs()))
        {
            self.show_toast("Request unavailable. Check the host before retrying.");
            return;
        }
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        if !self.link.is_direct() {
            self.show_toast("Reconnect before responding");
            return;
        }
        let Some(draft) = self.draft_mut(key) else { return };
        if draft.sending.is_some() { return; }
        if draft.message.text.chars().count() > sudoloco_protocol::MAX_DENY_REASON_CHARS {
            self.show_toast("Shorten the message to 280 characters");
            return;
        }
        let message = sanitize_deny_reason(Some(&draft.message.text));
        if action == Response::Reply && message.is_none() {
            self.show_toast("Enter a message to reply without approving");
            return;
        }
        draft.sending = Some(action);
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        {
            let queued = self.net.as_ref().is_some_and(|net| {
                crate::net_wasm::respond(net, self, key.clone(), action, message)
            });
            if !queued { self.finish_response(key, false, "No connected host".into()); }
        }
        #[cfg(any(not(target_arch = "wasm32"), site_preview))]
        {
            #[cfg(all(target_arch = "wasm32", site_preview))]
            if crate::showcase::decide(key, action) { return; }
            // Headless preview only. Device builds wait for the host acknowledgement.
            let status = match (key, action) {
                (_, Response::Reply) => "Replied without approval",
                (RequestKey::Gate(_), Response::Approve) => "VM resumed",
                (RequestKey::Gate(_), Response::Decline) => "VM aborted",
                (_, Response::Approve) => "Approved · Phone passkey",
                (_, Response::Decline) => "Declined",
            };
            self.finish_response(key, true, message.map_or_else(|| status.into(), |m| format!("{status} · {m}")));
        }
    }

    pub fn policy_change(&self) -> Result<sudoloco_protocol::DeliveryChange, &'static str> {
        if self.view_only || !self.passkey_enrolled {
            return Err("Pair with approval access to change the host policy.");
        }
        if self.policy_conflict { return Err("Review the new host policy before applying."); }
        if self.policy_saving { return Err("Waiting for the host."); }
        if !self.policy_dirty() { return Err("No policy changes."); }
        let draft = &self.policy_edit.text;
        if draft.len() > 8192 { return Err("The policy must fit in 8192 bytes."); }
        if !draft.is_empty() && draft.trim().is_empty() {
            return Err("Delete all text to remove the host policy.");
        }
        Ok(sudoloco_protocol::DeliveryChange::Policy {
            expected: self.rules.policy_script.clone(),
            script: (!draft.is_empty()).then(|| draft.clone()),
        })
    }

    pub fn apply_policy(&mut self) {
        let change = match self.policy_change() {
            Ok(change) => change,
            Err(reason) => { self.show_toast(reason); return; }
        };
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        if self.link.is_direct() && self.net.as_ref().is_some_and(|n| crate::net_wasm::change_delivery(n, change)) {
            self.policy_saving = true;
            self.show_toast("Waiting for host confirmation…");
            return;
        }
        #[cfg(any(not(target_arch = "wasm32"), site_preview))]
        let _ = change;
        self.show_toast("Connect directly to this computer to apply your policy.");
    }

    pub fn policy_dirty(&self) -> bool {
        self.policy_edit.text != self.rules.policy_script.as_deref().unwrap_or_default()
    }

    pub fn reset_policy_draft(&mut self) {
        self.policy_edit = TextEdit::new(self.rules.policy_script.as_deref().unwrap_or_default());
        self.policy_conflict = false;
    }

    pub fn receive_rules(&mut self, rules: NotificationRules) {
        let dirty = self.policy_dirty();
        let changed = self.rules.policy_script != rules.policy_script;
        self.rules = rules;
        if !dirty || !self.policy_dirty() {
            self.reset_policy_draft();
        } else if changed {
            self.policy_conflict = true;
        }
    }

    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    fn save_policy_draft(&self) -> Option<()> {
        if !self.policy_dirty() { return Some(()); }
        let tab = web_sys::window()?.session_storage().ok()??;
        let data = serde_json::to_string(&(&self.rules.policy_script, &self.policy_edit.text, self.policy_conflict)).ok()?;
        tab.set_item(&format!("sl.policy.{}", self.host.node_id), &data).ok()
    }

    #[cfg(all(target_arch = "wasm32", not(site_preview)))]
    fn restore_policy_draft(&mut self) -> Option<()> {
        let tab = web_sys::window()?.session_storage().ok()??;
        let key = format!("sl.policy.{}", self.host.node_id);
        let data = tab.get_item(&key).ok()??;
        let (base, draft, conflict): (Option<String>, String, bool) = serde_json::from_str(&data).ok()?;
        self.rules.policy_script = base;
        self.policy_edit = TextEdit::new(&draft);
        self.policy_conflict = conflict;
        let _ = tab.remove_item(&key);
        Some(())
    }

    /// Switch the active host or sandbox in the Rex-style switcher.
    pub fn select_host(&mut self, idx: usize) {
        let Some(chosen) = self.hosts.get(idx).cloned() else {
            return;
        };
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        if self.app_handle.is_some() {
            if self.save_policy_draft().is_none() {
                self.show_toast("Could not save your draft. Copy or discard it before switching.");
                return;
            }
            self.lock_vault();
            if crate::bridge::activate_host(&chosen.node_id).is_err() {
                self.show_toast("Could not switch hosts");
            }
            return;
        }
        self.active_host_idx = idx;
        self.host = PairedHost {
            hostname: chosen.hostname.clone(),
            node_id: chosen.node_id,
        };
        self.link = chosen.link;
        self.lock_vault();
        drop(self.host_switcher_sheet.close());
        self.show_toast(format!("Switched to {}", chosen.hostname));
    }

    /// Unlock `/sudoloco/vault/1` via Face ID (`net_wasm` runs challenge + WebAuthn).
    pub fn unlock_vault(&mut self) {
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        if let Some(net) = self.net.clone() {
            crate::net_wasm::vault_unlock(net, self.vault_epoch);
            return;
        }
        if cfg!(all(target_arch = "wasm32", not(site_preview))) {
            self.show_toast("No connected host");
            return;
        }
        self.vault_unlocked = true;
        self.vault_ttl_secs = 300;
        self.announce_unlock();
    }

    pub fn receive_field(&mut self, reference: String, result: &str) {
        if !self.vault_unlocked || self.vault_ttl_secs == 0 { return; }
        let value: serde_json::Value = serde_json::from_str(result).unwrap_or_default();
        let Some(field) = value["stdout"].as_str().filter(|_| value["ok"] == true
            && value["stdout_truncated"] != true) else {
            self.show_toast("Field unavailable. Check the host vault and reference.");
            return;
        };
        self.vault = vec![VaultItem {
            id: "field".into(), name: reference, username: "Deadbolt".into(),
            secret: field.trim_end_matches(['\r', '\n']).into(), revealed: false,
        }];
        self.browser.field_secs = 30;
        self.browser.reveal_secs = 0;
        self.show_toast("Field received. Tap the eye to reveal.");
    }

    /// Lock `/sudoloco/vault/1` immediately.
    pub fn lock_vault(&mut self) {
        let was_open = self.vault_unlocked;
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        if let Some(net) = self.net.clone() {
            crate::net_wasm::vault_lock(net);
        }
        self.seal_vault();
        if was_open { self.show_toast("Vault locked"); }
    }

    /// Replace the pending secret-release list from the vault lane.
    pub fn receive_secret_requests(&mut self, requests: Vec<SecretReleasePayload>) {
        let now = {
            #[cfg(all(target_arch = "wasm32", not(site_preview)))]
            {
                crate::bridge::now_secs()
            }
            #[cfg(any(not(target_arch = "wasm32"), site_preview))]
            {
                0
            }
        };
        #[cfg(all(target_arch="wasm32",not(site_preview)))]
        for old in &self.pending_secrets {
            if !requests.iter().any(|p|p.id==old.request.id && p.expires_at>now){crate::bridge::cancel_release(&old.request.id);}
        }
        self.pending_secrets = requests
            .into_iter()
            .filter(|request| request.expires_at > now)
            .map(|request| PendingSecretRelease {
                seconds_left: if now == 0 {
                    60
                } else {
                    request.expires_at.saturating_sub(now).min(120) as u32
                },
                sending: false,
                request,
            })
            .collect();
        if !self.pending_secrets.is_empty() {
            self.tab = Tab::Feed;
            self.show_toast("Secret release requested");
        }
        self.sync_app_badge();
    }

    pub fn receive_secret_leases(&mut self, leases: Vec<SecretLeaseMeta>) {
        self.secret_leases = leases;
    }

    /// Face ID-approve or deny a pending secret-release request.
    pub fn respond_secret(&mut self, request_id: &str, approve: bool) {
        let Some(pending) = self
            .pending_secrets
            .iter_mut()
            .find(|item| item.request.id == request_id)
        else {
            return;
        };
        if pending.sending {
            return;
        }
        pending.sending = true;
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        {
            let queued = self.net.as_ref().is_some_and(|net| {
                crate::net_wasm::respond_secret(
                    net,
                    request_id.to_string(),
                    pending.request.webauthn_challenge_b64.clone(),
                    approve,
                )
            });
            if !queued {
                pending.sending = false;
                self.show_toast("No connected host");
            }
            return;
        }
        #[cfg(any(not(target_arch = "wasm32"), site_preview))]
        {
            self.pending_secrets.retain(|item| item.request.id != request_id);
            self.show_toast(if approve {
                "Secret released · Phone passkey"
            } else {
                "Secret release declined"
            });
        }
    }

    pub fn finish_secret_response(&mut self, request_id: &str, accepted: bool, message: String) {
        if accepted {
            self.pending_secrets.retain(|item| item.request.id != request_id);
        } else if let Some(pending) = self
            .pending_secrets
            .iter_mut()
            .find(|item| item.request.id == request_id)
        {
            pending.sending = false;
        }
        if accepted || self.pending_secrets.iter().any(|p|p.request.id==request_id){self.show_toast(message);}
        self.sync_app_badge();
    }

    pub fn revoke_secret_lease(&mut self, lease_id: &str) {
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        if let Some(net) = self.net.clone() {
            crate::net_wasm::revoke_secret_lease(net, lease_id.to_string());
            return;
        }
        self.secret_leases.retain(|lease| lease.lease_id != lease_id);
        self.show_toast("Lease revoked");
    }

    /// Phase 2: reveals (or hides) a pending request's screenshot. Revealing
    /// pulls the capture straight over the direct iroh stream
    /// (`ContextFetch` → `ContextBlob`). Native previews simulate the instant
    /// P2P fetch.
    pub fn reveal_screenshot(&mut self, id: &str, reveal: bool) {
        let Some(p) = self.pending.iter_mut().find(|p| p.request.id == id) else {
            return;
        };
        p.screenshot_revealed = reveal;
        if !reveal { p.context = ContextFetch::default(); }
        if !reveal || p.request.screenshot_id.is_none() || p.context.complete() {
            return;
        }
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        {
            if let Some(net) = self.net.clone() {
                crate::net_wasm::context_fetch(net, id.to_string());
            }
        }
        #[cfg(any(not(target_arch = "wasm32"), site_preview))]
        p.context.simulate_complete("image/jpeg", 84_512);
    }

    /// Phase 3: opens the Live Peek sheet and starts the `voxl` stream over the
    /// direct iroh connection. The mode follows the screenshot privacy setting.
    pub(crate) fn sip_age(&self) -> Option<f32> {
        sip_time(self.peek_time + self.sip_offset)
    }

    pub(crate) fn tap_bottle(&mut self) {
        if !self.stream.active && self.peek_time >= PEEK_ARRIVAL && self.sip_age().is_none() {
            // Rephase only the drink. The lights, gaze and entrance keep their own time.
            self.sip_offset = FIRST_SIP - self.peek_time;
        }
    }

    pub fn peek_name(&self) -> &str {
        if let Some(node) = self.peek_secondary.as_ref() {
            self.hosts.iter().find(|h| &h.node_id == node).map(|h| h.hostname.as_str()).unwrap_or("Disconnected")
        } else { self.host.hostname.as_str() }
    }

    pub fn accepts_peek(&self, node: &str, epoch: u64) -> bool {
        self.stream.active && self.peek_epoch == epoch
            && self.peek_secondary.as_deref().unwrap_or(&self.host.node_id) == node
    }

    pub fn choose_peek_source(&mut self) {
        self.end_stream(true);
        self.peek_chooser = true;
    }

    pub fn select_peek_source(&mut self, idx: usize) {
        let Some(host) = self.hosts.get(idx) else { return; };
        let secondary = (host.node_id != self.host.node_id).then(|| host.node_id.clone());
        self.end_stream(true);
        self.peek_secondary = secondary;
        self.start_live_peek();
    }

    pub fn open_live_peek(&mut self) {
        self.end_stream(true);
        self.peek_secondary = None;
        self.peek_chooser = false;
        self.peek_time = 0.;
        self.sip_offset = 0.;
        self.peek_close = 0.;
        if self.view_only {
            self.stream = StreamState::default();
            drop(self.live_peek_sheet.open_at(rune_kit::SheetDetent::Large));
        } else { self.start_live_peek(); }
    }

    pub fn start_live_peek(&mut self) {
        self.end_stream(true);
        self.peek_epoch = self.peek_epoch.wrapping_add(1);
        self.peek_chooser = false;
        self.peek_controls = false;
        self.peek_upright = false;
        self.peek_idle = 0;
        self.peek_time = 0.;
        self.sip_offset = 0.;
        self.peek_close = 0.;
        let mode = match self.rules.screenshot_mode {
            ScreenshotMode::FullDisplay if !self.view_only && self.peek_secondary.is_none() => StreamMode::FullDisplay,
            _ => StreamMode::ActiveWindow,
        };
        let offline = match self.peek_secondary.as_deref() {
            Some(node) => !self.hosts.iter().any(|h| h.node_id == node && !matches!(h.link, Link::Offline { .. })),
            None => matches!(self.link, Link::Offline { .. }),
        };
        let disabled = self.peek_secondary.is_none() && self.rules.screenshot_mode == ScreenshotMode::Off;
        self.stream = StreamState {
            active: !offline && !disabled,
            mode,
            fps: 0,
            codec: String::new(),
            allow_remote_input: self.peek_secondary.is_none()
                && !cfg!(all(target_arch = "wasm32", not(site_preview))) && self.rules.allow_remote_input,
            blocked_reason: if disabled { Some("Screen capture is off on this computer.".into()) }
                else { offline.then(|| "Reconnect to this computer before viewing its screen.".into()) },
            frame_seq: 0,
            tick_seq: 0,
        };
        drop(self.live_peek_sheet.open_at(rune_kit::SheetDetent::Large));
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        {
            crate::bridge::stream_set_input(self.stream.allow_remote_input);
            if !self.stream.active { return; }
            if let Some(node) = self.peek_secondary.clone() {
                if let (Some(endpoint), Some(app)) = (self.peek_sources.get(&node), self.app_handle.clone()) {
                    self.peek_cancel = Some(crate::net_wasm::view_secondary(endpoint.clone(), node, self.peek_epoch, app));
                } else {
                    self.end_stream(false);
                    self.stream.blocked_reason = Some("Waiting for this computer to connect.".into());
                }
            } else if let Some(net) = self.net.clone() {
                crate::net_wasm::stream_start(net, self.peek_epoch, mode, 12, 1280);
            }
        }
    }

    /// Phase 3: the Stop button — tears the stream down, closes the sheet.
    pub fn stop_live_peek(&mut self) {
        if self.stream.active { self.peek_close = 0.42; }
        self.end_stream(true);
        drop(self.live_peek_sheet.close());
        self.show_toast("Live Peek stopped");
    }

    /// Phase 3: the stream teardown shared by Stop, the sheet's own dismissal
    /// (`notify_host = true`), and host-initiated `StreamStop`s (`false` — the
    /// host already knows). Idempotent.
    pub fn end_stream(&mut self, notify_host: bool) {
        if !self.stream.active {
            return;
        }

        self.stream.active = false;
        self.stream.allow_remote_input = false;
        self.stream.blocked_reason = None;
        // `notify_host` only gates the browser build's `StreamStop` send.
        #[cfg(any(not(target_arch = "wasm32"), site_preview))]
        let _ = notify_host;
        #[cfg(all(target_arch = "wasm32", not(site_preview)))]
        {
            crate::bridge::stream_set_input(false);
            crate::bridge::stream_hide();
            if self.peek_secondary.is_some() {
                if let Some(stop) = self.peek_cancel.take() { let _ = stop.send(()); }
            } else {
                crate::net_wasm::stream_stop(self.net.as_ref().filter(|_| notify_host));
            }
        }
    }

    /// Phase 4: dry-runs the edited policy script in-app through
    /// `sudoloco_policy` against a sample notification and sudo request,
    /// toasting the outcome. A script that attempts `"allow"` surfaces
    /// `ForbiddenAutoAllow` cleanly instead of approving anything.
    pub fn dry_run_policy(&mut self) {
        use sudoloco_policy::{SudoPolicyAction, evaluate_notification_policy, evaluate_sudo_policy};

        let script = self.policy_edit.text.clone();


        let notif = self
            .feed
            .first()
            .map(|r| r.notification.clone())
            .unwrap_or_else(fallback_notification);
        let hour = ((notif.timestamp % 86_400) / 3_600) as u8;
        let request = self
            .pending
            .first()
            .map(|p| p.request.clone())
            .unwrap_or_else(fallback_request);

        let notif_label = match evaluate_notification_policy(&script, &notif, hour) {
            Ok(AppRule::Priority) => "priority",
            Ok(AppRule::Normal) => "normal",
            Ok(AppRule::Muted) => "mute",
            Err(e) => {
                self.show_toast(policy_error_text(&e));
                return;
            }
        };
        let sudo_label = match evaluate_sudo_policy(&script, &request) {
            Ok(SudoPolicyAction::RequireFaceId) => "require_faceid",
            Ok(SudoPolicyAction::RequireFaceIdAndScreenshot) => "require_faceid_and_screenshot",
            Ok(SudoPolicyAction::Deny) => "deny",
            Err(e) => {
                self.show_toast(policy_error_text(&e));
                return;
            }
        };
        self.show_toast(format!("Dry-run · notifications: {notif_label} · sudo: {sudo_label}"));
    }
}

/// A clean, human-readable line for a policy evaluation error.
fn policy_error_text(e: &sudoloco_policy::PolicyError) -> String {
    use sudoloco_policy::PolicyError;
    match e {
        PolicyError::ForbiddenAutoAllow => {
            "Blocked: policies can never auto-allow sudo (ForbiddenAutoAllow)".into()
        }
        PolicyError::Execution(m) => format!("Policy error: {m}"),
        PolicyError::InvalidDecision(got) => format!(
            "Invalid policy decision `{got}` — use priority|normal|mute and \
             require_faceid|require_faceid_and_screenshot|deny"
        ),
        PolicyError::Snapshot(m) => format!("Snapshot error: {m}"),
    }
}

/// The dry-run's fallbacks when the feed or pending list is empty.
fn fallback_notification() -> DesktopNotification {
    notif(
        "n-fallback",
        "Slack",
        "#eng: deploy window open",
        "Relay prod rollout starts in 30 minutes.",
        0,
        SAMPLE_NOW - 12 * 60,
    )
    .notification
}

fn fallback_request() -> SudoRequestPayload {
    req(
        "req-dry",
        "root",
        "systemctl status nginx.service",
        "/etc",
        &["ghostty", "bash", "sudo"],
        SAMPLE_NOW - 30,
    )
}

/// One named headless scene: a closure over the initial state that makes one
/// tab fully describe itself.
pub type Scene = (&'static str, fn(&mut App));

/// The five headless scenes. Each makes the app state fully describe one tab so
/// `--snap` / `headless_preview` screenshots a rich, realistic frame.
pub const SCENES: &[Scene] = &[
    ("activity", |s: &mut App| {
        s.tab = Tab::Feed;
        s.pending.clear();
        s.vm_gates.clear();
        s.feed.clear();
        s.hosts[0].hostname = "Studio".into();
        s.host.hostname = "Studio".into();
        s.hosts[1].hostname = "Build server".into();
        s.hosts[1].host_id = "build".into();
        for (i, (host, app, summary, body)) in [
            ("workstation", "Terminal", "Approved · Studio", "systemctl restart nginx"),
            ("workstation", "Mail", "New sign-in", "Your laptop signed in from home."),
            ("workstation", "Calendar", "Design review", "Today at 4 PM"),
            ("build", "Git", "Release checks passed", "All 12 jobs completed."),
            ("build", "Deploy", "Staging updated", "Version 0.2.0 is ready to test."),
        ].into_iter().enumerate() {
            let mut item = notif(&format!("sample-{i}"), app, summary, body, 1, SAMPLE_NOW - i as u64 * 120);
            item.notification.host_id = host.into();
            item.notification.read = i > 1;
            if i == 0 { item.kind = FeedKind::ApprovalWake; item.notification.read = true; s.inbox.outcomes.insert(item.key(), true); }
            s.merge_feed(item);
        }
    }),
    ("devices", |s: &mut App| {
        SCENES.iter().find(|(name, _)| *name == "activity").unwrap().1(s);
        s.devices_open = true;
    }),
    ("device_detail", |s: &mut App| {
        SCENES.iter().find(|(name, _)| *name == "devices").unwrap().1(s);
        s.focus_device = Some(s.host.node_id.clone());
    }),
    ("delivery", |s: &mut App| {
        s.tab = Tab::Settings;
        s.prefs_pane = PrefsPane::Notifications;
        s.rules.quiet_hours.as_mut().unwrap().enabled = true;
    }),
    ("message", |s: &mut App| {
        SCENES.iter().find(|(name, _)| *name == "activity").unwrap().1(s);
        s.toggle_row(&s.feed[1].key());
    }),
    ("feed", |s: &mut App| {
        s.notif_hosts_expanded.insert("workstation".into(), true);
        s.tab = Tab::Feed;
        s.link = Link::Direct { rtt_ms: 23 };
    }),
    ("audit", |s: &mut App| {
        s.tab = Tab::Audit;
        s.link = Link::Direct { rtt_ms: 23 };
    }),
    ("deadbolt", |s: &mut App| {
        s.tab = Tab::Deadbolt;
        // The vault view is only active over direct iroh P2P.
        s.link = Link::Direct { rtt_ms: 23 };
        s.vault_unlocked = true;
        s.safe_progress = 1.;
        s.vault_ttl_secs = 300;
    }),
    ("sealed", |s: &mut App| {
        s.tab = Tab::Deadbolt;
        s.link = Link::Direct { rtt_ms: 23 };
        s.vault_unlocked = false;
    }),
    ("targets", |s: &mut App| {
        drop(s.host_switcher_sheet.open_at(rune_kit::SheetDetent::Large));
        s.record_beat(&s.hosts[0].node_id.clone(), SAMPLE_NOW as f64 - 0.50);
        s.hosts[1].link = Link::Offline { fail_fast: false };
    }),
    ("hosts", |s: &mut App| {
        s.tab = Tab::Settings;
        s.prefs_pane = PrefsPane::Hosts;
        s.host.hostname = "sudoloco-test".into();
        s.host.node_id = "0123456789abcdef".repeat(4);
        s.link = Link::Direct { rtt_ms: 483 };
        for age in [24, 14, 4] {
            s.record_beat(&s.host.node_id.clone(), (SAMPLE_NOW - age) as f64);
        }
    }),
    ("settings", |s: &mut App| {
        s.tab = Tab::Settings;
        s.link = Link::Direct { rtt_ms: 23 };
    }),
    // Phase 3: a settled Live Peek session — sheet open, frames flowing.
    ("live_peek_start", |s: &mut App| {
        s.link = Link::Direct { rtt_ms: 23 };
        s.view_only = true;
        s.open_live_peek();
        s.peek_time = PEEK_ARRIVAL;
    }),
    ("live_peek", |s: &mut App| {
        s.tab = Tab::Feed;
        s.link = Link::Direct { rtt_ms: 23 };
        s.stream = StreamState {
            active: true,
            mode: StreamMode::ActiveWindow,
            fps: 60,
            codec: "H.264".into(),
            allow_remote_input: false,
            blocked_reason: None,
            frame_seq: 1_284,
            tick_seq: 1_284,
        };
        drop(s.live_peek_sheet.open_at(rune_kit::SheetDetent::Large));
    }),
    ("shell_grid", |s: &mut App| {
        s.open_quick_shell(ShellTarget::HostIroh);
        s.new_console(ShellTarget::EdgeSandbox);
        s.shell.input.text = "ls -la".into();
        s.run_shell_command();
        s.switch_console(0);
        s.overview = true;
    }),
    ("shell", |s: &mut App| {
        s.tab = Tab::Feed;
        s.link = Link::Direct { rtt_ms: 23 };
        s.shell.target = ShellTarget::HostIroh;
        drop(s.shell_sheet.open_at(rune_kit::SheetDetent::Large));
    }),
    ("setup", |s: &mut App| {
        *s = App::unpaired();
        s.deal_time = App::DEAL_END; // Settled fixture for the headless renderer.
        s.tab = Tab::Settings;
        s.pwa_installed = true;
        drop(s.pair_sheet.open_at(rune_kit::SheetDetent::Medium));
    }),
    ("install_pwa", |s: &mut App| {
        *s = App::unpaired();
        s.tab = Tab::Settings;
        s.pwa_installed = false;
        s.browser_override = false;
        drop(s.pair_sheet.open_at(rune_kit::SheetDetent::Large));
    }),
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn completed_activity_replaces_only_its_own_request() {
        let mut s = App::unpaired();
        let record = sample_audit().remove(0);
        let mut entry = notif(&format!("request-{}",record.request.id), "sudoLoco", "Request", "", 2, 1);
        entry.notification.host_id = "one".into();
        s.merge_feed(entry.clone());
        s.record_outcome(&record, "one".into());
        s.merge_feed(entry);
        s.record_outcome(&record, "two".into());
        assert_eq!(s.feed.len(), 2);
        assert!(s.feed.iter().all(|r| r.notification.body == record.request.command));
    }

    #[test]
    fn incoming_audit_checks_the_pinned_key_before_display() {
        let mut app = App::unpaired();
        let records = sample_audit();
        app.audit_key = Some(sample_host_verifying_key());
        app.accept_audit(records[0].clone());
        assert!(app.chain.verified);
        let mut pending = sample().pending.remove(0);
        pending.request = records[1].request.clone();
        app.pending.push(pending);
        let mut bad = records[1].clone();
        bad.request.command.push('!');
        app.accept_audit(bad);
        assert_eq!(app.pending.len(), 1);
        assert!(!app.chain.verified);
        assert_eq!(app.audit.len(), 1);
        app.accept_audit(records[1].clone());
        assert!(app.pending.is_empty());
        app.accept_audit(records[1].clone());
        assert_eq!(app.audit.len(), 2);
        assert_eq!(app.audit[0].record.seq, records[1].seq);
        assert!(app.chain.verified);
    }

    #[test]
    fn masked_vault_field_is_purged_on_lock_and_late_results_are_ignored() {
        let mut s = App::unpaired();
        s.unlock_vault();
        let field = r#"{"ok":true,"stdout":"example"}"#;
        s.receive_field("example".into(), field);
        assert!(!s.vault[0].revealed);
        assert!(!s.toast.as_ref().unwrap().text.contains("example"));
        s.lock_vault();
        s.receive_field("example".into(), field);
        assert!(s.vault.is_empty());
    }

    #[test]
    fn live_start_has_no_demo_authority_or_activity() {
        let s = App::unpaired();
        assert!(s.hosts.is_empty() && s.host.node_id.is_empty());
        assert!(!s.passkey_enrolled && !s.push_subscribed && !s.remote_armed);
        assert!(s.audit.is_empty() && !s.chain.verified && s.vault.is_empty());
        assert!(s.shell.lines.is_empty() && s.shell.last_exit.is_none());
        assert_eq!(s.badge_count(), 0);
        assert!(!s.link.is_direct());
    }

    #[test]
    fn sample_audit_chain_verifies_and_detects_tamper() {
        let key = sample_host_verifying_key();
        let records: Vec<AuditRecord> = sample_audit();
        assert!(verify_chain(&records, &key).is_ok());

        let mut tampered = records.clone();
        let len = tampered.len();
        tampered[len - 1].request.command = "rm -rf /".into();
        assert!(verify_chain(&tampered, &key).is_err());

        let health = ChainHealth::of(&records, &key);
        assert!(health.verified, "the badge should read Chain Verified");
    }

    #[test]
    fn replay_keeps_forwarded_items_visible_without_duplicates() {
        let mut app = App::unpaired();
        let item = notif("a", "Mail", "Inbox", "Body", 1, 42);
        let host = item.notification.host_id.clone();
        app.merge_feed(item.clone());
        assert!(app.notif_host_expanded(&host));
        app.feed[0].notification.read = true;
        app.merge_feed(item);
        app.merge_feed(notif("b", "Music", "Playing", "", 1, 21));
        assert_eq!(app.feed.len(), 2);
        assert!(app.feed[0].notification.read);
        assert_eq!(app.feed[0].notification.timestamp, 42);
    }

    #[test]
    fn feed_filters_follow_rules_and_wakes() {
        let mut s = sample();
        // Antigravity is a Priority app; Slack is Normal; one approval wake exists.
        assert_eq!(s.filtered_feed().len(), s.feed.len());
        s.feed_filter = FeedFilter::Priority;
        let names: Vec<&str> = s
            .filtered_feed()
            .iter()
            .map(|r| r.notification.app_name.as_str())
            .collect();
        assert!(names.contains(&"Antigravity"));
        assert!(!names.contains(&"Slack"));
        s.feed_filter = FeedFilter::Approvals;
        assert_eq!(s.filtered_feed().len(), 1);
        assert_eq!(s.filtered_feed()[0].kind, FeedKind::ApprovalWake);
    }

    #[test]
    fn audit_search_filters_by_command() {
        let mut s = sample();
        s.audit_query.text = "pacman".into();
        let rows = s.filtered_audit();
        assert_eq!(rows.len(), 1);
        assert!(rows[0].record.request.command.contains("pacman"));

        s.audit_query.text = "timeout".into();
        assert!(s
            .filtered_audit()
            .iter()
            .all(|r| matches!(r.record.decision.method, DecisionMethod::Timeout)));
    }

    #[test]
    fn settings_changes_reach_the_real_rules_blob() {
        let mut s = sample();
        s.set_app_rule("Telegram", AppRule::Muted);
        assert_eq!(s.rules.classify_app("telegram"), AppRule::Muted);
        assert_eq!(s.rules.classify_app("slack"), AppRule::Normal);
        assert_eq!(s.rules.classify_app("Antigravity"), AppRule::Priority);
    }

    #[test]
    fn priority_preferences_do_not_cross_devices() {
        let mut s = sample();
        s.feed.clear();
        for host in ["workstation", "secondary"] {
            let mut item = notif(host, "Mail", "New message", "Preview", 1, SAMPLE_NOW);
            item.notification.host_id = host.into();
            s.merge_feed(item);
        }
        s.set_app_rule("Mail", AppRule::Priority);
        s.feed_filter = FeedFilter::Priority;
        let rows = s.filtered_feed();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].notification.host_id, "workstation");
    }

    #[test]
    fn quiet_hours_initialize_without_resetting_other_preferences() {
        use sudoloco_protocol::DeliveryChange;
        let mut s = sample();
        s.rules.quiet_hours = None;
        let original = s.rules.clone();
        s.delivery(DeliveryChange::Quiet(QuietHours { enabled: true, start_hour: 25, end_hour: 7 }));
        assert_eq!(s.rules, original);
        s.delivery(DeliveryChange::Quiet(QuietHours { enabled: true, start_hour: 22, end_hour: 7 }));
        assert_eq!(s.rules.quiet_hours.as_ref().unwrap().start_hour, 22);
        assert_eq!(s.rules.app_rules, original.app_rules);
    }

    #[test]
    fn packet_bursts_coalesce_and_expire() {
        let mut s = sample();
        let now = SAMPLE_NOW as f64;
        s.record_beat("a", now - 2.);
        assert_eq!(s.packet_age("a"), None);
        s.record_beat("b", now - 0.75);
        s.record_beat("b", now - 0.25);
        assert_eq!(s.packet_age("b"), Some(0.75));
        s.record_beat("a", now + 1.);
        assert_eq!(s.packet_age("a"), None);
    }

    #[test]
    fn deal_stops_and_resets_on_close() {
        let mut s = App::unpaired();
        s.pwa_installed = true;
        drop(s.pair_sheet.open_at(rune_kit::SheetDetent::Medium));
        assert!(s.advance_deal(0.25));
        assert!(s.advance_deal(1.));
        assert!(!s.advance_deal(0.1));
        drop(s.pair_sheet.close());
        assert!(!s.advance_deal(0.1));
        assert_eq!(s.deal_time, 0.);
    }

    #[test]
    fn every_scene_switches_tab_and_prepares_its_view() {
        for (name, scene) in SCENES {
            let mut s = sample();
            scene(&mut s);
            match *name {
                "sealed" => assert!(!s.vault_unlocked),
                "targets" => assert!(s.host_switcher_sheet.is_open()),
                "devices" | "device_detail" => assert!(s.devices_open),
                "activity" => assert_eq!(s.feed_by_host().len(), 2),
                "message" => assert!(s.inbox.open.is_some()),
                "delivery" => assert_eq!(s.prefs_pane, PrefsPane::Notifications),
                "feed" => {
                    assert_eq!(s.tab, Tab::Feed);
                    assert!(!s.pending.is_empty());
                }
                "audit" => {
                    assert_eq!(s.tab, Tab::Audit);
                    assert!(s.chain.verified);
                    assert!(!s.audit.is_empty());
                }
                "deadbolt" => {
                    assert_eq!(s.tab, Tab::Deadbolt);
                    assert!(s.link.is_direct());
                    assert!(s.vault_unlocked);
                    assert!(!s.vault.is_empty());
                }
                "settings" | "hosts" => {
                    assert_eq!(s.tab, Tab::Settings);
                    assert!(!s.discovered_apps.is_empty());
                }
                "live_peek_start" => assert!(!s.stream.active),
                "live_peek" => {
                    assert_eq!(s.tab, Tab::Feed);
                    assert!(s.stream.active, "the stream should be live");
                    assert!(s.live_peek_sheet.is_open(), "the sheet should be open");
                    assert!(s.stream.blocked_reason.is_none());
                    assert!(!s.stream.allow_remote_input, "remote input is opt-in");
                    assert!(s.stream.frame_seq > 0, "frames should have flowed");
                }
                "shell" | "shell_grid" => {
                    assert!(s.shell_sheet.is_open());
                    assert!(!s.shell.lines.is_empty());
                }
                "setup" => {
                    assert!(s.pair_sheet.is_open());
                    assert!(s.in_pwa_pair_stage());
                }
                "install_pwa" => {
                    assert!(s.pair_sheet.is_open());
                    assert!(!s.pwa_installed);
                    assert!(!s.browser_override);
                    assert!(!s.in_pwa_pair_stage());
                }
                other => panic!("unknown scene {other}"),
            }
        }
    }

    #[test]
    fn forbidden_auto_allow_surfaces_cleanly_in_the_dry_run() {
        let mut s = sample();
        s.policy_edit.text =
            "function evaluateSudo(ctx) { return \"allow\"; }".into();
        s.dry_run_policy();
        let toast = s.toast.expect("the dry-run always answers");
        assert!(
            toast.text.contains("ForbiddenAutoAllow"),
            "the toast should name the block cleanly: {}",
            toast.text
        );
        assert!(!toast.text.to_ascii_lowercase().contains("approved"));
    }

    #[test]
    fn vm_gates_resume_and_abort_through_the_state() {
        let mut s = sample();
        assert_eq!(s.vm_gates.len(), 1);
        s.respond(&RequestKey::Gate("vm-nginx-rollout".into()), Response::Approve);
        assert!(s.vm_gates.is_empty());
        assert!(s.toast.unwrap().text.contains("resumed"));

        let mut s = sample();
        s.respond(&RequestKey::Gate("vm-nginx-rollout".into()), Response::Decline);
        assert!(s.vm_gates.is_empty());
        assert!(s.toast.unwrap().text.contains("aborted"));
    }

    #[test]
    fn capture_rejects_invalid_chunks_and_decodes_the_original_image() {
        use base64::{Engine as _, engine::general_purpose::STANDARD};
        let mut ctx = ContextFetch::default();
        ctx.ingest("image/png", 2, 2, "AAAA");
        ctx.ingest("image/png", 0, 2, "invalid");
        assert_eq!(ctx.total_chunks, 0);
        let data = include_bytes!("../web/icon-192x192.png");
        let (a,b) = data.split_at(120);
        ctx.ingest("image/png", 1, 2, &STANDARD.encode(b));
        ctx.ingest("image/jpeg", 0, 2, &STANDARD.encode(a));
        assert!(!ctx.complete());
        ctx.ingest("image/png", 0, 2, &STANDARD.encode(a));
        assert_eq!(ctx.approx_bytes, data.len());
        assert!(ctx.capture.unwrap().wait().is_ok());
    }

    #[test]
    fn context_fetch_reassembles_chunks_until_complete() {
        let mut ctx = ContextFetch::default();
        assert!(!ctx.complete());
        ctx.ingest("image/jpeg", 0, 3, "AAAA");
        ctx.ingest("image/jpeg", 2, 3, "AAAA");
        assert!(!ctx.complete(), "chunk 1 is still missing");
        ctx.ingest("image/jpeg", 1, 3, "AAAA");
        assert!(ctx.complete());
        assert_eq!(ctx.mime.as_deref(), Some("image/jpeg"));
        // "AAAA" base64 decodes to 3 bytes; three chunks make 9.
        assert_eq!(ctx.approx_bytes, 9);
        // A duplicate chunk never double-counts.
        ctx.ingest("image/jpeg", 1, 3, "AAAA");
        assert_eq!(ctx.approx_bytes, 9);
    }

    #[test]
    fn feedback_is_scoped_and_reply_requires_text() {
        let mut s = sample();
        let key = RequestKey::Sudo(s.pending[0].request.id.clone());
        let mut another = s.pending[0].clone();
        another.request.id = "another".into();
        another.draft.message.text = "other draft".into();
        s.pending.push(another);
        s.respond(&key, Response::Reply);
        assert_eq!(s.pending.len(), 2);
        s.draft_mut(&key).unwrap().message.text = "Use \x1b[31msandbox".into();
        s.respond(&key, Response::Reply);
        assert_eq!(s.pending.len(), 1);
        assert_eq!(s.pending[0].draft.message.text, "other draft");
        assert_eq!(s.toast.unwrap().text, "Replied without approval · Use sandbox");
    }

    #[test]
    fn peek_switch_is_view_only_does_not_retarget_commands_and_rejects_late_frames() {
        let mut s = sample();
        let primary = s.host.node_id.clone();
        let other = s.hosts[1].node_id.clone();
        s.rules.screenshot_mode = ScreenshotMode::FullDisplay;
        s.start_live_peek();
        let epoch = s.peek_epoch;
        s.stream.allow_remote_input = true;
        assert!(s.accepts_peek(&primary, epoch));
        s.choose_peek_source();
        assert!(!s.accepts_peek(&primary, epoch));
        assert!(!s.stream.allow_remote_input);
        s.select_peek_source(1);
        let second = s.peek_epoch;
        assert!(s.accepts_peek(&other, second));
        assert!(!s.accepts_peek(&primary, second));
        assert_eq!(s.host.node_id, primary);
        assert_eq!(s.stream.mode, StreamMode::ActiveWindow);
        assert!(!s.stream.allow_remote_input);
        s.select_peek_source(0);
        assert!(!s.accepts_peek(&other, second));
        assert!(!s.accepts_peek(&primary, epoch));
        assert!(s.accepts_peek(&primary, s.peek_epoch));
    }

    #[test]
    fn wake_preserves_editor_and_never_responds_to_a_request() {
        let mut s = sample();
        s.policy_edit = TextEdit::new("draft");
        let id = s.pending[0].request.id.clone();
        s.review_wake(id.clone());
        assert_eq!(s.review_id.as_ref(),Some(&id));
        assert_eq!(s.policy_edit.text,"draft");
        assert!(s.pending[0].draft.sending.is_none());
        assert_eq!(s.feed_filter, FeedFilter::Approvals);
    }

    #[test]
    fn interactive_terminal_keeps_size_and_input_on_its_own_tab() {
        let mut app = sample();
        app.shell.session_id = Some("live".into());
        app.shell.interactive = true;
        app.shell.running = true;
        app.resize_terminal(850., 380.);
        assert_eq!(app.shell.terminal_size, (100,20));
        app.shell.input.text = "unfinished".into();
        app.new_console(ShellTarget::HostIroh);
        app.shell.input.text = "other".into();
        app.route_output("live", "goodbye".into(), Some(0));
        assert_eq!(app.shell.input.text,"other");
        assert!(!app.other_shells[0].interactive);
        assert!(app.other_shells[0].input.text.is_empty());
        assert_eq!(app.other_shells[0].last_exit,Some(0));
    }

    #[test]
    fn session_failure_is_scoped_to_the_closed_lane() {
        let mut s = sample();
        s.shell.session_id = Some("active".into());
        s.shell.connection_id = Some(3);
        s.shell.running = true;
        s.new_console(ShellTarget::EdgeSandbox);
        s.shell.session_id = Some("check".into());
        s.shell.running = true;
        s.fail_shells(Some(4));
        assert!(s.other_shells[0].running);
        s.fail_shells(Some(3));
        assert!(s.shell.running);
        assert!(!s.other_shells[0].running);
        assert_eq!(s.other_shells[0].last_exit, None);
    }

    #[test]
    fn reconnect_recovers_gate_text_without_a_decision() {
        let mut s = sample();
        let id = s.vm_gates[0].vm_id.clone();
        s.vm_gates[0].draft.message.text = "why?".into();
        s.vm_gates[0].draft.sending = Some(Response::Reply);
        s.suspend_gates();
        assert!(s.vm_gates.is_empty());
        let draft = s.gate_draft(&id);
        assert_eq!(draft.message.text, "why?");
        assert!(draft.sending.is_none());
        assert!(s.gate_draft(&id).message.text.is_empty());
    }

    #[test]
    fn apply_is_revision_bound_and_explicit_removal_is_distinct_from_spaces() {
        let mut s = sample();
        s.passkey_enrolled = true;
        s.view_only = false;
        s.rules.policy_script = Some("old".into());
        s.policy_edit = TextEdit::new("  ");
        assert!(s.policy_change().is_err());
        s.policy_edit = TextEdit::new("");
        let remove = s.policy_change().unwrap();
        assert_eq!(s.rules.policy_script.as_deref(),Some("old"));
        let mut remote = s.rules.clone();
        remote.policy_script = Some("another edit".into());
        assert!(!remove.clone().apply(&mut remote));
        assert!(remove.apply(&mut s.rules));
        assert!(s.rules.policy_script.is_none());
        s.policy_edit = TextEdit::new("draft");
        s.view_only = true;
        assert!(s.policy_change().is_err());
    }

    #[test]
    fn changing_host_rules_preserves_the_local_draft() {
        let mut s = sample();
        let old = s.rules.policy_script.clone();
        s.policy_edit.text = "draft".into();
        s.dry_run_policy();
        assert_eq!(s.rules.policy_script, old);
        s.receive_rules(s.rules.clone());
        assert!(!s.policy_conflict);
        let mut rules = s.rules.clone();
        rules.policy_script = Some("new".into());
        s.receive_rules(rules);
        assert!(s.policy_conflict);
        assert_eq!(s.policy_edit.text, "draft");
        s.reset_policy_draft();
        assert_eq!(s.policy_edit.text, "new");
        assert!(!s.policy_dirty());
    }

    #[test]
    fn failed_submission_keeps_the_message() {
        let mut s = sample();
        let key = RequestKey::Gate(s.vm_gates[0].vm_id.clone());
        let draft = s.draft_mut(&key).unwrap();
        draft.message.text = "Please explain".into();
        draft.sending = Some(Response::Reply);
        s.respond(&key, Response::Approve);
        s.finish_response(&key, false, "Offline".into());
        assert_eq!(s.vm_gates[0].draft.message.text, "Please explain");
        assert!(s.vm_gates[0].draft.sending.is_none());
        s.respond(&key, Response::Reply);
        assert!(s.vm_gates.is_empty());
    }

    #[test]
    fn host_switcher_switches_active_host_and_seals_vault() {
        let mut s = sample();
        s.vault_unlocked = true;
        s.safe_progress = 1.;
        s.vault_ttl_secs = 300;
        s.select_host(1);
        assert_eq!(s.host.hostname, "edge-check");
        assert!(!s.vault_unlocked);
        assert_eq!(s.vault_ttl_secs, 0);
    }

    #[test]
    fn pair_paste_only_fills_the_current_empty_field() {
        let mut s = sample();
        s.tasks.available = true;
        s.open_mesh_pair(true);
        let epoch = s.pair_generation;
        s.pair_input = TextEdit::new("  ");
        let long = "a".repeat(8193);
        for invalid in [None, Some(" "), Some(long.as_str())] {
            s.apply_pair_paste(epoch, invalid);
            assert!(s.pair_input.text.trim().is_empty());
            assert!(s.toast.is_some());
        }
        let code = "x".repeat(43);
        s.apply_pair_paste(epoch, Some(&format!("  {code}\n")));
        assert_eq!(s.pair_input.text, code);
        assert!(s.dealing_pair() && !s.pairing_busy && s.toast.is_none());
        s.apply_pair_paste(epoch, Some("replacement"));
        assert_eq!(s.pair_input.text, code);
        s.open_mesh_pair(false);
        s.apply_pair_paste(epoch, Some("stale"));
        assert!(s.pair_input.text.is_empty());
    }

    #[test]
    fn shared_device_invite_preserves_physical_host_and_clears_on_close() {
        use PairTarget::*;
        let code = "x".repeat(43);
        let tagged = format!("sl-device:{code}");
        assert_eq!(Host.invitation(&tagged), Some(code.as_str()));
        assert!(Host.invitation(&code).is_none());
        assert!(Host.invitation("#/pair?node=host&token=abc").is_none());
        for open_machine in [false, true] {
            let target = Device { open_machine };
            assert_eq!(target.invitation(&code), Some(code.as_str()));
            assert_eq!(target.invitation(&tagged), Some(code.as_str()));
            assert!(target.invitation(&format!("sl-review:{code}")).is_none());
            assert!(target.invitation(&format!("{}.{}", "1a".repeat(16), "_-".repeat(16))).is_none());
            let mut s = sample();
            let host = s.host.clone();
            let enrolled = s.passkey_enrolled;
            s.tasks.available = true;
            s.open_mesh_pair(open_machine);
            assert!(s.dealing_pair());
            assert_eq!(s.pair_target, target);
            let epoch = s.pair_generation;
            s.device_invite = Some(code.clone());
            assert!(!s.dealing_pair());
            s.clear_pair_form();
            assert_ne!(epoch, s.pair_generation);
            assert!(s.device_invite.is_none());
            assert_eq!(s.pair_target, Host);
            assert_eq!(s.host, host);
            assert_eq!(s.passkey_enrolled, enrolled);
        }
    }

    #[cfg(feature = "alpha")]
    #[test]
    #[ignore = "scripts/check-alpha-host.py --build-for-ci supplies a disposable CLI pairing"]
    fn alpha_reads_the_linux_cli_pairing() {
        use base64::Engine as _;
        let path = std::env::var_os("SUDOLOCO_ALPHA_QR_FIXTURE").expect("missing CLI fixture");
        let json = std::fs::read_to_string(path).expect("reading CLI fixture");
        let output: serde_json::Value = serde_json::from_str(&json).expect("CLI JSON");
        let payload = output["qr_payload"].as_str().expect("QR missing");
        for raw in [&*json, payload] {
            let pairing = parse_alpha_pairing(raw).expect("phone rejected the CLI pairing");
            // Avoid printing an invitation in failure output.
            assert!(pairing.node_id.len() == 64 && pairing.node_id.bytes().all(|c| c.is_ascii_hexdigit()));
            assert!(pairing.node_id == output["iroh_node_id"].as_str().unwrap());
            assert!(pairing.pairing_token == output["pairing_token"].as_str().unwrap());
            assert!(pairing.rp_id == "phone.example.org" && pairing.worker_url.is_none());
            let key = base64::engine::general_purpose::STANDARD.decode(&pairing.host_pubkey_b64)
                .expect("host key encoding");
            let key: [u8; 32] = key.try_into().ok().expect("host key size");
            assert!(VerifyingKey::from_bytes(&key).is_ok());
        }
    }

    #[cfg(feature = "alpha")]
    #[test]
    fn alpha_accepts_only_direct_profile_pairing_json() {
        let mut qr = serde_json::json!({
            "profile": sudoloco_protocol::ALPHA_PROFILE,
            "worker_url": "", "rp_id": "phone.example.org",
            "iroh_node_id": "node", "host_pubkey_b64": "key", "pairing_token": "fixture",
        });
        assert_eq!(parse_alpha_pairing(&qr.to_string()).unwrap().rp_id, "phone.example.org");
        let output = serde_json::json!({"pairing_json": qr.clone()});
        assert!(parse_alpha_pairing(&output.to_string()).is_ok());
        qr["worker_url"] = "https://example.org".into();
        assert!(parse_alpha_pairing(&qr.to_string()).is_err());
        qr["worker_url"] = "".into();
        qr.as_object_mut().unwrap().remove("profile");
        assert!(parse_alpha_pairing(&qr.to_string()).is_err());
        assert!(parse_alpha_pairing("#/pair?node=x&pub=y&token=z").is_err());
    }

    #[test]
    fn parse_pairing_payload_handles_qr_url_and_json() {
        let url = "https://hub.example.workers.dev/#/pair?node=abc123&pub=aG9zdA&token=dG9rZW4&rp=hub.example.workers.dev";
        let p = parse_pairing_payload(url).unwrap();
        assert_eq!(p.node_id, "abc123");
        assert_eq!(p.host_pubkey_b64, "aG9zdA==");
        assert_eq!(p.pairing_token, "dG9rZW4=");
        assert_eq!(p.rp_id, "hub.example.workers.dev");
        assert_eq!(p.worker_url.as_deref(), Some("https://hub.example.workers.dev/"));

        let json = r#"{"iroh_node_id":"def456","host_pubkey_b64":"cHVi","pairing_token":"dG9r","hostname":"box-2"}"#;
        let p2 = parse_pairing_payload(json).unwrap();
        assert_eq!(p2.node_id, "def456");
        assert_eq!(p2.hostname.as_deref(), Some("box-2"));

        assert!(parse_pairing_payload("").is_err());
        assert!(parse_pairing_payload("not a payload").is_err());
    }

    #[test]
    fn badge_count_tracks_pending_gates_and_unread_and_clears_on_read() {
        let mut s = sample();
        let before = s.badge_count();
        assert!(before >= 2, "sample has pending + gate + unread notifications");
        s.mark_all_read();
        // Only pending + vm_gates remain once feed is marked read.
        assert_eq!(s.badge_count(), (s.pending.len() + s.vm_gates.len()) as u32);
    }

    #[test]
    fn late_output_goes_only_to_its_original_console() {
        let mut s = sample();
        s.shell.session_id = Some("first".into());
        s.shell.running = true;
        s.new_console(ShellTarget::EdgeSandbox);
        s.route_output("first", "done".into(), Some(0));
        s.route_output("first", "stale".into(), None);
        assert!(s.shell.lines.is_empty());
        s.switch_console(0);
        assert!(s.shell.lines.iter().any(|l| l.text == "done"));
        assert!(!s.shell.lines.iter().any(|l| l.text == "stale"));
        assert!(!s.shell.running);
    }

    #[test]
    fn preview_commands_never_report_a_real_exit() {
        for target in [ShellTarget::HostIroh, ShellTarget::EdgeSandbox] {
            let mut s = sample();
            s.shell.lines.clear();
            s.open_quick_shell(target);
            s.shell.input.text = "uname -a".into();
            s.run_shell_command();
            assert_eq!(s.shell.target, target);
            assert_eq!(s.shell.lines[0].text, "$ uname -a");
            assert!(s.shell.lines[1].text.contains("No command was executed"));
            assert!(!s.shell.lines.iter().any(|l| l.text.contains("exit 0")));
            assert!(s.shell.last_exit.is_none());
            assert!(!s.shell.running);
        }
    }

    #[test]
    fn interrupted_pairing_only_keeps_an_unused_code() {
        let mut s = sample();
        let selected_host = s.host.node_id.clone();
        s.pairing = Some(parse_pairing_payload(
            r#"{"iroh_node_id":"newnode","host_pubkey_b64":"cHVi","pairing_token":"dG9r"}"#
        ).unwrap());
        s.pairing_busy = true;
        s.interrupt_pairing(false, "Cancelled".into());
        assert!(!s.pairing_busy);
        assert!(s.pairing.is_some());
        s.pairing_busy = true;
        s.interrupt_pairing(true, "Check the host".into());
        assert!(!s.pairing_busy);
        assert!(s.pairing.is_none());
        assert_eq!(s.host.node_id, selected_host);
    }

    #[test]
    fn pair_from_input_enrolls_new_host_and_selects_it() {
        let mut s = sample();
        s.pair_input.text = r#"{"iroh_node_id":"newnode999","host_pubkey_b64":"cHVi","pairing_token":"dG9r","hostname":"mini-box"}"#.into();
        s.pair_from_input();
        assert_eq!(s.host.hostname, "mini-box");
        assert!(s.pair_input.text.is_empty());
        assert!(s.hosts.iter().any(|h| h.hostname == "mini-box"));
    }

    #[test]
    fn feed_groups_by_host_and_disclosures_default_closed() {
        let mut s = sample();
        assert!(!s.vm_gates_expanded, "gates start behind the disclosure row");
        assert!(!s.notif_host_expanded("workstation"));
        assert_eq!(s.prefs_pane, PrefsPane::List);

        let grouped = s.feed_by_host();
        assert_eq!(grouped.len(), 1, "the sample feed comes from one host");
        assert_eq!(grouped[0].0, "workstation");
        assert_eq!(grouped[0].1.len(), s.feed.len());

        s.toggle_vm_gates();
        s.toggle_notif_host("workstation");
        assert!(s.vm_gates_expanded);
        assert!(s.notif_host_expanded("workstation"));
        s.toggle_notif_host("workstation");
        assert!(!s.notif_host_expanded("workstation"));

        // A filtered view groups only the matching rows.
        s.feed_filter = FeedFilter::Approvals;
        let grouped = s.feed_by_host();
        assert_eq!(grouped[0].1.len(), 1);
        assert_eq!(grouped[0].1[0].kind, FeedKind::ApprovalWake);
    }

    #[test]
    fn onboarding_stage_one_to_browser_override_and_installed_pwa_stage_two() {
        let mut s = sample();
        assert!(!s.pwa_installed);
        assert!(!s.browser_override);
        assert!(!s.in_pwa_pair_stage());

        s.continue_in_browser();
        assert!(s.browser_override);
        assert!(s.in_pwa_pair_stage());
        assert_eq!(
            s.toast.as_ref().map(|t| t.text.as_str()),
            Some("Direct iroh mode — install PWA anytime for Push & Badges")
        );

        // Installed standalone PWA enters Stage 2 directly.
        let mut s2 = sample();
        s2.pwa_installed = true;
        assert!(s2.in_pwa_pair_stage());
    }
}
pub(crate) const PEEK_ARRIVAL:f32 = 2.34;

// Uneven pauses, independent of the marquee and eye cycles.
const FIRST_SIP: f32 = 9.;
fn sip_time(t: f32) -> Option<f32> {
    let phase = t % 51.;
    [FIRST_SIP, 24., 43.].into_iter().map(|start| phase - start)
        .find(|age| (0. ..2.8).contains(age))
}

#[test]
fn bottle_taps_do_not_restart_a_sip_or_replay_the_intro() {
    let mut s = sample();
    s.peek_time = 8.75;
    s.tap_bottle();
    assert_eq!(s.peek_time, 8.75);
    s.peek_time += 1.;
    s.tap_bottle();
    assert_eq!(s.sip_age(), Some(1.));
    s.peek_time += 2.;
    assert_eq!(s.sip_age(), None);
    s.peek_time += 12.;
    assert_eq!(s.sip_age(), Some(0.));
    s.tap_bottle();
    assert_eq!(s.sip_offset, 0.25);
}

#[test]
fn lobby_sips_leave_the_entrance_and_rest_pose_alone() {
    for t in [0., PEEK_ARRIVAL, 8.99, 12., 30., 51.] {
        assert_eq!(sip_time(t), None);
    }
    for t in [10., 25., 44., 61.] {
        assert_eq!(sip_time(t), Some(1.));
    }
}

pub(crate) fn peek_lights(t: f32) -> [bool; 4] {
    let tick = (t * 100.) as u64;
    [
        !matches!(tick % 971, 155..=165 | 177..=198 | 738..=752),
        !matches!(tick % 733, 308..=332 | 346..=353 | 598..=609),
        !matches!(tick % 1193, 451..=469 | 482..=491 | 952..=974),
        !matches!(tick % 857, 652..=674 | 690..=700),
    ]
}

// Hold each glance between short, eased sweeps so the lobby can rest.
pub(crate) fn window_gaze(t: f32) -> f32 {
    let phase = t % 4.;
    let u = ((phase - 1.1).min(3.75 - phase) / 0.3).clamp(0., 1.);
    4.6 * u * u * (3. - 2. * u) - 2.3
}

#[test]
fn notice_expires_and_replacement_gets_its_own_lifetime() {
    let mut s = sample();
    s.show_toast("First");
    s.advance_notice(3.);
    s.show_toast("Next");
    s.advance_notice(1.);
    assert_eq!(s.toast.as_ref().unwrap().text, "Next");
    s.advance_notice(3.);
    assert!(s.toast.is_none());
}
