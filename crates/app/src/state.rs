//! The app's state, its sample dataset, and the five `AppSpec::scenes` (`feed`,
//! `audit`, `deadbolt`, `settings`, `live_peek`) that headless rendering photographs.
//!
//! Everything here rides on `sudo-touch-protocol`'s real wire types: pending challenges are
//! [`SudoRequestPayload`]s, history rows are *signed* [`AuditRecord`]s verified with
//! [`verify_chain`](sudo_touch_protocol::verify_chain), settings are a real
//! [`NotificationRules`], and the feed lists real [`DesktopNotification`]s. The
//! Phase 3 Live Peek session ([`StreamState`]) and Phase 4 paused VM gates
//! ([`VmGate`]) ride the same direct-iroh wire messages.

use std::collections::{BTreeMap, BTreeSet};

use ed25519_dalek::{SigningKey, VerifyingKey};
use rune::{TextEdit, Tx};
use sudo_touch_protocol::{
    AppRule, AuditRecord, DecisionMethod, DesktopNotification, NotificationPriority,
    NotificationRules, QuietHours, ScreenshotMode, StreamMode, SudoDecision,
    SudoRequestPayload, WindowContext, sanitize_deny_reason, sign_audit_record, verify_chain,
};

/// Fixed `now` for the sample dataset, so previews are reproducible
/// (2027-01-15 04:00:00 UTC).
pub const SAMPLE_NOW: u64 = 1_800_000_000;

/// The sample host's Ed25519 key. The daemon keeps the real one in
/// `/var/lib/sudo-touch/state.json`; this stand-in signs the demo audit chain.
const SAMPLE_HOST_KEY: [u8; 32] = [7u8; 32];

pub fn sample_host_verifying_key() -> VerifyingKey {
    SigningKey::from_bytes(&SAMPLE_HOST_KEY).verifying_key()
}

/// The paired `sudo-touchd` host.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PairedHost {
    pub hostname: String,
    /// Pinned iroh `NodeID` — the only address this app ever dials.
    pub node_id: String,
}

/// Physical workstation (`sudo-touchd`) vs. an isolated `unkernel` edge sandbox.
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
            running: false,
            last_exit: Some(0),
            lines: vec![
                ShellLine { kind: ShellLineKind::Prompt, text: "$ git status -sb".into() },
                ShellLine { kind: ShellLineKind::Stdout, text: "## main...origin/main [ahead 1]".into() },
                ShellLine { kind: ShellLineKind::DiffAdd, text: "+ crates/daemon/src/iroh_node.rs (+166)".into() },
                ShellLine { kind: ShellLineKind::DiffDel, text: "- legacy single-alpn mux (-42)".into() },
                ShellLine { kind: ShellLineKind::Meta, text: "exit 0 · direct iroh /stream/1".into() },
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

/// One live `sudo` challenge on the Feed tab.
#[derive(Clone, Debug)]
pub struct PendingSudo {
    pub request: SudoRequestPayload,
    /// Whole seconds left before the daemon's own timeout fires.
    pub seconds_left: u32,
    /// Tap-to-reveal screenshot privacy guard.
    pub screenshot_revealed: bool,
    /// Set while a WebAuthn assertion is being produced/verified.
    pub approving: bool,
    /// Phase 2: reassembly state of the capture fetched directly over iroh
    /// (`ContextFetch` → `ContextBlob` chunks), skipping R2 entirely.
    pub context: ContextFetch,
}

/// Phase 2: how much of a pending request's directly-fetched screenshot has
/// arrived over the iroh stream. The blob itself is reassembled chunk-by-chunk
/// (`ContextBlob`); the frame shows the mime, byte size, and chunk progress.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ContextFetch {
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
        if self.mime.as_deref() != Some(mime) {
            self.mime = Some(mime.to_string());
        }
        self.total_chunks = self.total_chunks.max(total_chunks);
        if self.seen_chunks.insert(chunk_idx) {
            // base64 payload decodes to roughly 3/4 of its length.
            self.approx_bytes += data_b64.len() * 3 / 4;
        }
    }

    /// Simulates an instant direct fetch, for native previews and tests (the
    /// browser build gets real chunks over iroh instead).
    #[cfg(not(target_arch = "wasm32"))]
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
/// (`IrohMessage::VmTeleport`). The host retains the resumable snapshot; this
/// device returns only the Face ID decision through `IrohMessage::VmResume`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VmGate {
    pub vm_id: String,
    pub title: String,
    /// The gate's own `requestApproval(reason)` string.
    pub reason: String,
    /// Host-packed metadata (unit, stage, host…) rendered as key/value rows.
    pub metadata_json: String,
    /// Fresh host challenge bound to this gate's immutable VM state.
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

/// Historical audit row (already decrypted, signature checked with the host key).
#[derive(Clone, Debug)]
pub struct AuditRow {
    pub record: AuditRecord,
    pub expanded: bool,
}

/// Chain health for the Audit tab badge, computed with `sudo_touch_protocol::verify_chain`.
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

/// The four bottom tabs.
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
}

/// Transient confirmation line under the header.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Toast {
    pub text: String,
}

/// The whole app state. Plain data on every target; the wasm build additionally
/// stores the live iroh client handle (`net_wasm::NetHandle`).
pub struct App {
    pub tab: Tab,
    pub link: Link,
    pub host: PairedHost,
    /// Paired workstations and edge sandboxes shown in the Host Switcher sheet.
    pub hosts: Vec<HostSummary>,
    pub active_host_idx: usize,
    pub host_switcher_sheet: rune_kit::SheetState,

    // Feed
    pub pending: Vec<PendingSudo>,
    /// Optional note attached when tapping Deny (sent to terminal stderr / audit).
    pub deny_note: TextEdit,
    pub feed: Vec<FeedRow>,
    pub feed_filter: FeedFilter,

    // Audit
    pub audit: Vec<AuditRow>,
    pub chain: ChainHealth,
    pub audit_query: TextEdit,

    // Deadbolt
    pub vault_unlocked: bool,
    pub vault_ttl_secs: u64,
    pub vault_query: TextEdit,
    pub vault: Vec<VaultItem>,

    // Settings — the synced, E2EE `NotificationRules` blob the daemon applies locally.
    pub remote_armed: bool,
    pub rules: NotificationRules,
    pub discovered_apps: Vec<String>,
    pub push_subscribed: bool,
    pub passkey_enrolled: bool,

    // QR Pairing & Setup sheet + Quick Shell (Ghostty-style runner)
    pub pair_sheet: rune_kit::SheetState,
    pub pair_input: TextEdit,
    pub pwa_installed: bool,
    pub browser_override: bool,
    pub shell_sheet: rune_kit::SheetState,
    pub shell: ShellState,

    // Phase 3: the voxl Live Peek stream + its bottom sheet.
    pub stream: StreamState,
    pub live_peek_sheet: rune_kit::SheetState,

    // Phase 4: paused psychoscript VM gates + the policy script editor.
    pub vm_gates: Vec<VmGate>,
    pub policy_edit: TextEdit,

    /// The live iroh client + app handle, on the browser build.
    #[cfg(target_arch = "wasm32")]
    pub net: Option<crate::net_wasm::NetHandle>,
    #[cfg(target_arch = "wasm32")]
    pub app_handle: Option<rune::AppHandle<App>>,

    // Presentation
    pub toast: Option<Toast>,
    /// Seconds accumulator for the countdowns (driven by `poll` in the live app).
    pub clock: f64,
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
        active_window: window("ghostty", "alice@workstation: ~/code/sudo-touch-v2"),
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
        approving: false,
        context: ContextFetch::default(),
    }];

    // Phase 4: one paused psychoscript VM gate teleported from the host.
    let vm_gates = vec![VmGate {
        vm_id: "vm-nginx-rollout".into(),
        title: "Nginx rolling restart".into(),
        reason: "Restart nginx on workstation (gate 1 of 3)".into(),
        metadata_json: r#"{"unit":"nginx.service","stage":"pre-check","host":"workstation","paused_by":"psychoscript"}"#.into(),
        webauthn_challenge_b64: "Y2hhbGxlbmdlLXNhbXBsZQ==".into(),
    }];

    let feed = vec![
        notif(
            "n-41",
            "Antigravity",
            "Cargo build finished",
            "sudo-touch-v2: 214 crates compiled, 0 warnings.",
            1,
            now - 63,
        ),
        notif(
            "n-40",
            "Telegram",
            "Dana in sudo-touch",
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
                id: "wake-38".into(),
                host_id: "workstation".into(),
                app_name: "sudo-touch".into(),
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
        deny_note: TextEdit::new(""),
        feed,
        feed_filter: FeedFilter::All,
        audit: audit
            .into_iter()
            .map(|record| AuditRow { record, expanded: false })
            .collect(),
        chain,
        audit_query: TextEdit::new(""),
        vault_unlocked: false,
        vault_ttl_secs: 0,
        vault_query: TextEdit::new(""),
        vault: sample_vault(),
        remote_armed: true,
        rules: NotificationRules {
            forward_enabled: true,
            fail_fast_offline: true,
            quiet_hours: Some(QuietHours { enabled: false, start_hour: 23, end_hour: 7 }),
            screenshot_mode: ScreenshotMode::ActiveWindow,
            screenshot_blocklist: sudo_touch_protocol::NotificationRules::default().screenshot_blocklist,
            screenshot_ttl_hours: 24,
            app_rules,
            // Phase 2/3 defaults: live captures ride the direct iroh stream
            // (no R2 archive) and remote input stays off until opted in.
            archive_screenshots_offline: false,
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
        passkey_enrolled: true,
        pair_sheet: rune_kit::SheetState::new(),
        pair_input: TextEdit::new(""),
        pwa_installed: false,
        browser_override: false,
        shell_sheet: rune_kit::SheetState::new(),
        shell: ShellState::default(),
        stream: StreamState::default(),
        live_peek_sheet: rune_kit::SheetState::new(),
        vm_gates,
        policy_edit: TextEdit::new(SAMPLE_POLICY_SCRIPT),
        #[cfg(target_arch = "wasm32")]
        net: None,
        #[cfg(target_arch = "wasm32")]
        app_handle: None,
        toast: None,
        clock: 0.0,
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
            req("r-007", "root", "rm -rf /tmp/sudo-touch-build", "/home/alice/code", &["antigravity", "bash", "sudo"], now - 47 * 3_600),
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
    let mut prev = sudo_touch_protocol::GENESIS_HASH.to_string();
    for (i, (req, dec, exit, dur)) in items.into_iter().enumerate() {
        let rec = sign_audit_record(&key, (i + 1) as u64, &prev, req, dec, exit, dur)
            .expect("sample records sign");
        prev = rec.hash.clone();
        records.push(rec);
    }
    records
}

impl App {
    /// The live app's state constructor: sample data, plus (on wasm) a spawned
    /// iroh client that dials the pinned host and feeds events back into the UI.
    #[cfg(target_arch = "wasm32")]
    pub fn with_handle(handle: rune::AppHandle<App>) -> Self {
        let mut s = sample();
        s.pwa_installed = crate::bridge::is_standalone_pwa();
        // Auto-apply a `#/pair?...` QR URL opened straight from iPhone Camera
        // once inside the installed PWA; otherwise guide through Step 1 first.
        let hash = crate::bridge::read_pairing_hash();
        if !hash.is_empty() {
            s.pair_input.text = hash;
            if s.in_pwa_pair_stage() {
                let _ = s.apply_pairing_text();
            } else {
                drop(s.pair_sheet.open_at(rune_kit::SheetDetent::Large));
            }
        }
        let node = s.host.node_id.clone();
        s.net = Some(crate::net_wasm::connect(&node, handle.clone()));
        s.app_handle = Some(handle);
        s.sync_app_badge();
        s
    }

    /// `AppSpec::poll`: ticks the pending-request countdowns once per second
    /// and measures the Live Peek frame rate.
    pub fn poll(s: &mut App, dt: f64, _tx: &mut Tx) -> bool {
        s.clock += dt;
        if s.clock < 1.0 {
            return false;
        }
        s.clock = 0.0;
        let mut changed = false;
        for p in &mut s.pending {
            if p.seconds_left > 0 {
                p.seconds_left -= 1;
                changed = true;
            }
        }
        if s.stream.active {
            // The browser build receives real `StreamFrame`s over iroh; native
            // previews simulate the flowing stream locally.
            #[cfg(not(target_arch = "wasm32"))]
            if s.stream.blocked_reason.is_none() {
                s.stream.frame_seq += u64::from(s.stream.fps.max(1));
                changed = true;
            }
            // Measured fps: frames that arrived since the last tick.
            let measured = s
                .stream
                .frame_seq
                .saturating_sub(s.stream.tick_seq)
                .min(240) as u8;
            if measured > 0 && measured != s.stream.fps {
                s.stream.fps = measured;
                changed = true;
            }
            s.stream.tick_seq = s.stream.frame_seq;
        }
        changed
    }

    /// Feed rows under the active filter pill.
    pub fn filtered_feed(&self) -> Vec<&FeedRow> {
        match self.feed_filter {
            FeedFilter::All => self.feed.iter().collect(),
            FeedFilter::Priority => self
                .feed
                .iter()
                .filter(|r| {
                    r.kind == FeedKind::ApprovalWake
                        || matches!(
                            self.rules.classify_app(&r.notification.app_name),
                            AppRule::Priority
                        )
                })
                .collect(),
            FeedFilter::Approvals => self
                .feed
                .iter()
                .filter(|r| r.kind == FeedKind::ApprovalWake)
                .collect(),
        }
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
                v.name.to_ascii_lowercase().contains(&q)
                    || v.username.to_ascii_lowercase().contains(&q)
            })
            .collect()
    }

    /// Total unread notifications + pending sudo/VM approvals for the app icon badge.
    pub fn badge_count(&self) -> u32 {
        let unread_notifs = self.feed.iter().filter(|r| !r.notification.read).count();
        (self.pending.len() + self.vm_gates.len() + unread_notifs) as u32
    }

    /// Push `badge_count()` to `navigator.setAppBadge` and the service worker.
    pub fn sync_app_badge(&self) {
        #[cfg(target_arch = "wasm32")]
        crate::bridge::set_app_badge(self.badge_count());
    }

    /// Mark all forwarded feed notifications read and clear/update the app icon badge.
    pub fn mark_all_read(&mut self) {
        for r in &mut self.feed {
            r.notification.read = true;
        }
        self.sync_app_badge();
        self.show_toast("Feed marked read — icon badge updated");
    }

    pub fn set_app_rule(&mut self, app: &str, rule: AppRule) {
        self.rules.app_rules.insert(app.to_string(), rule);
    }

    pub fn show_toast(&mut self, text: impl Into<String>) {
        self.toast = Some(Toast { text: text.into() });
    }

    /// True once the user is running inside the installed PWA or explicitly
    /// bypassed Step 1 via `continue_in_browser()`.
    pub fn in_pwa_pair_stage(&self) -> bool {
        self.pwa_installed || self.browser_override
    }

    /// Allow pairing directly from a browser tab without installing the PWA first.
    pub fn continue_in_browser(&mut self) {
        self.browser_override = true;
        self.show_toast("Direct iroh mode — install PWA anytime for Push & Badges");
    }

    /// Re-check standalone PWA status (browser build) and report readiness.
    pub fn refresh_pwa_status(&mut self) {
        #[cfg(target_arch = "wasm32")]
        {
            self.pwa_installed = crate::bridge::is_standalone_pwa();
        }
        if self.in_pwa_pair_stage() {
            self.show_toast("Installed PWA detected — scan QR again for direct iroh auth");
        } else {
            self.show_toast("Browser tab detected — Add to Home Screen for Push & Badges");
        }
    }

    /// Parse & enroll `pair_input` cleanly into `hosts`, switch to it, and
    /// send `PairComplete` on WASM.
    pub fn pair_from_input(&mut self) {
        match self.apply_pairing_text() {
            Ok((node, token, name, rp_id)) => {
                #[cfg(target_arch = "wasm32")]
                if let Some(handle) = self.app_handle.clone() {
                    let net = crate::net_wasm::connect(&node, handle);
                    crate::net_wasm::pair_complete(
                        net.clone(),
                        token,
                        "sudo-touch Phone".into(),
                        rp_id,
                    );
                    self.net = Some(net);
                }
                #[cfg(not(target_arch = "wasm32"))]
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
        self.vault_unlocked = false;
        self.vault_ttl_secs = 0;
        Ok((node, parsed.pairing_token, name, parsed.rp_id))
    }

    pub fn scan_qr(&mut self) {
        #[cfg(target_arch = "wasm32")]
        if let Some(handle) = self.app_handle.clone() {
            crate::net_wasm::scan_qr_into_app(handle);
            return;
        }
        self.show_toast("Point your iPhone Camera at `sudo sudo-touchd pair` or paste URL below");
    }

    pub fn enroll_passkey(&mut self) {
        #[cfg(target_arch = "wasm32")]
        if let Some(handle) = self.app_handle.clone() {
            crate::net_wasm::enroll_passkey_in_app(handle, "sudo-touch".into());
            return;
        }
        self.passkey_enrolled = true;
        self.show_toast("Face ID passkey enrolled for sudo-touch");
    }

    pub fn enable_push_notifications(&mut self) {
        #[cfg(target_arch = "wasm32")]
        if let Some(handle) = self.app_handle.clone() {
            crate::net_wasm::subscribe_push_in_app(handle);
            return;
        }
        self.push_subscribed = true;
        self.sync_app_badge();
        self.show_toast("Push & home-screen icon badges enabled");
    }

    pub fn open_quick_shell(&mut self, target: ShellTarget) {
        self.shell.target = target;
        drop(self.host_switcher_sheet.close());
        drop(self.shell_sheet.open_at(rune_kit::SheetDetent::Large));
    }

    pub fn close_quick_shell(&mut self) {
        #[cfg(target_arch = "wasm32")]
        if let Some(sid) = self.shell.session_id.take()
            && let Some(net) = self.net.clone()
        {
            crate::net_wasm::shell_close(net, sid);
        }
        self.shell.running = false;
        drop(self.shell_sheet.close());
    }

    pub fn set_shell_target(&mut self, target: ShellTarget) {
        self.shell.target = target;
    }

    pub fn run_shell_command(&mut self) {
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

        #[cfg(target_arch = "wasm32")]
        match self.shell.target {
            ShellTarget::HostIroh => {
                if let Some(net) = self.net.clone() {
                    let sid = format!("sh-{}", crate::bridge::now_secs());
                    self.shell.session_id = Some(sid.clone());
                    crate::net_wasm::shell_open(net, sid, 80, 24, Some(cmd));
                    return;
                }
            }
            ShellTarget::EdgeSandbox => {
                if let Some(handle) = self.app_handle.clone() {
                    let box_id = self.host.hostname.clone();
                    crate::net_wasm::run_sandbox_check(handle, cmd, box_id);
                    return;
                }
            }
        }

        // Native preview / offline simulation so desktop tests exercise the flow.
        let simulated = match self.shell.target {
            ShellTarget::HostIroh => format!(
                "{}: ran `{cmd}` over /sudo-touch/stream/1 (ok)",
                self.host.hostname
            ),
            ShellTarget::EdgeSandbox => format!(
                "[edge-check unkernel] dry-check `{cmd}`: isolated (no host keys)"
            ),
        };
        self.push_shell_output(simulated, Some(0));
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
            self.shell.running = false;
            self.shell.last_exit = Some(code);
            let lane = match self.shell.target {
                ShellTarget::HostIroh => "/sudo-touch/stream/1",
                ShellTarget::EdgeSandbox => "unkernel /api/sandbox/check",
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

    /// The approve path: a WebAuthn assertion over the direct iroh stream on wasm,
    /// simulated locally in headless previews.
    pub fn approve_pending(&mut self, id: &str) {
        #[cfg(target_arch = "wasm32")]
        {
            if let Some(net) = self.net.clone()
                && let Some(p) = self.pending.iter_mut().find(|p| p.request.id == id)
            {
                p.approving = true;
                let challenge = p.request.webauthn_challenge_b64.clone();
                crate::net_wasm::approve(net, id.to_string(), challenge);
                return;
            }
        }
        // Native / offline: simulate the daemon's DecisionResult.
        self.pending.retain(|p| p.request.id != id);
        self.deny_note.text.clear();
        self.sync_app_badge();
        self.show_toast("Approved · Face ID — host verified the assertion");
    }

    /// Fill the optional deny note from a quick chip.
    pub fn set_deny_quick_note(&mut self, note: &str) {
        self.deny_note.text = note.to_string();
    }

    /// The deny path: never needs the authenticator; attaches optional sanitized note.
    pub fn deny_pending(&mut self, id: &str) {
        let reason = sanitize_deny_reason(Some(&self.deny_note.text));
        #[cfg(target_arch = "wasm32")]
        if let Some(net) = self.net.clone() {
            crate::net_wasm::deny(net, id.to_string(), reason.clone());
        }
        self.pending.retain(|p| p.request.id != id);
        self.deny_note.text.clear();
        self.sync_app_badge();
        match reason {
            Some(note) => self.show_toast(format!("Denied ({note}) — host falls back to local auth")),
            None => self.show_toast("Denied — host falls back to local auth"),
        }
    }

    /// Switch the active host or sandbox in the Rex-style switcher.
    pub fn select_host(&mut self, idx: usize) {
        let Some(chosen) = self.hosts.get(idx).cloned() else {
            return;
        };
        self.active_host_idx = idx;
        self.host = PairedHost {
            hostname: chosen.hostname.clone(),
            node_id: chosen.node_id,
        };
        self.link = chosen.link;
        self.vault_unlocked = false;
        self.vault_ttl_secs = 0;
        drop(self.host_switcher_sheet.close());
        self.show_toast(format!("Switched to {}", chosen.hostname));
    }

    /// Unlock `/sudo-touch/vault/1` via Face ID (`net_wasm` runs challenge + WebAuthn).
    pub fn unlock_vault(&mut self) {
        #[cfg(target_arch = "wasm32")]
        if let Some(net) = self.net.clone() {
            crate::net_wasm::vault_unlock(net);
            return;
        }
        self.vault_unlocked = true;
        self.vault_ttl_secs = 300;
        self.show_toast("Vault unlocked · /sudo-touch/vault/1 (5m TTL)");
    }

    /// Lock `/sudo-touch/vault/1` immediately.
    pub fn lock_vault(&mut self) {
        #[cfg(target_arch = "wasm32")]
        if let Some(net) = self.net.clone() {
            crate::net_wasm::vault_lock(net);
        }
        self.vault_unlocked = false;
        self.vault_ttl_secs = 0;
        self.show_toast("Vault locked");
    }

    /// Phase 2: reveals (or hides) a pending request's screenshot. Revealing
    /// pulls the capture straight over the direct iroh stream
    /// (`ContextFetch` → `ContextBlob`) — R2 is skipped entirely unless offline
    /// archiving is on. Native previews simulate the instant P2P fetch.
    pub fn reveal_screenshot(&mut self, id: &str, reveal: bool) {
        let Some(p) = self.pending.iter_mut().find(|p| p.request.id == id) else {
            return;
        };
        p.screenshot_revealed = reveal;
        if !reveal || p.request.screenshot_id.is_none() || p.context.complete() {
            return;
        }
        #[cfg(target_arch = "wasm32")]
        {
            if let Some(net) = self.net.clone() {
                crate::net_wasm::context_fetch(net, id.to_string());
            }
        }
        #[cfg(not(target_arch = "wasm32"))]
        p.context.simulate_complete("image/jpeg", 84_512);
    }

    /// Phase 3: opens the Live Peek sheet and starts the `voxl` stream over the
    /// direct iroh connection. The mode follows the screenshot privacy setting.
    pub fn start_live_peek(&mut self) {
        let mode = match self.rules.screenshot_mode {
            ScreenshotMode::FullDisplay => StreamMode::FullDisplay,
            _ => StreamMode::ActiveWindow,
        };
        let offline = matches!(self.link, Link::Offline { .. });
        self.stream = StreamState {
            active: true,
            mode,
            // The requested ceiling; `poll` replaces it with the measured rate.
            fps: 60,
            codec: "H.264".into(),
            allow_remote_input: self.rules.allow_remote_input,
            blocked_reason: offline
                .then(|| "No direct iroh link — reconnect to stream the host.".to_string()),
            frame_seq: 0,
            tick_seq: 0,
        };
        drop(self.live_peek_sheet.open_at(rune_kit::SheetDetent::Large));
        #[cfg(target_arch = "wasm32")]
        {
            crate::bridge::stream_set_input(self.stream.allow_remote_input);
            if !offline
                && let Some(net) = self.net.clone()
            {
                crate::net_wasm::stream_start(net, mode, 60, 1280);
            }
        }
    }

    /// Phase 3: the Stop button — tears the stream down, closes the sheet.
    pub fn stop_live_peek(&mut self) {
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
        // A blocked stream never reached the host, so it owes no `StreamStop`.
        let was_blocked = self.stream.blocked_reason.is_some();
        self.stream.active = false;
        self.stream.blocked_reason = None;
        // `notify_host` only gates the browser build's `StreamStop` send.
        #[cfg(not(target_arch = "wasm32"))]
        let _ = (notify_host, was_blocked);
        #[cfg(target_arch = "wasm32")]
        {
            crate::bridge::stream_hide();
            if notify_host
                && !was_blocked
                && let Some(net) = self.net.clone()
            {
                crate::net_wasm::stream_stop(net);
            }
        }
    }

    /// Phase 4: resumes (Face ID) or aborts a paused VM gate. Browser approval
    /// sends a WebAuthn assertion; the host never accepts VM state in response.
    pub fn resume_vm_gate(&mut self, vm_id: &str, approved: bool) {
        if !self.vm_gates.iter().any(|g| g.vm_id == vm_id) {
            return;
        }
        #[cfg(target_arch = "wasm32")]
        if let Some(gate) = self.vm_gates.iter().find(|g| g.vm_id == vm_id)
            && let Some(net) = self.net.clone()
        {
            crate::net_wasm::vm_resume(
                net,
                vm_id.to_string(),
                gate.webauthn_challenge_b64.clone(),
                approved,
                None,
            );
            return;
        }
        self.vm_gates.retain(|g| g.vm_id != vm_id);
        self.show_toast(if approved {
            "VM resumed · Face ID — the psychoscript gate continues on the host"
        } else {
            "VM aborted — the gate program returns { status: \"aborted\" }"
        });
    }

    /// Phase 4: dry-runs the edited policy script in-app through
    /// `sudo_touch_policy` against a sample notification and sudo request,
    /// toasting the outcome. A script that attempts `"allow"` surfaces
    /// `ForbiddenAutoAllow` cleanly instead of approving anything.
    pub fn dry_run_policy(&mut self) {
        use sudo_touch_policy::{SudoPolicyAction, evaluate_notification_policy, evaluate_sudo_policy};

        let script = self.policy_edit.text.clone();
        self.rules.policy_script = Some(script.clone());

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
fn policy_error_text(e: &sudo_touch_policy::PolicyError) -> String {
    use sudo_touch_policy::PolicyError;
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
    ("feed", |s: &mut App| {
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
        s.vault_ttl_secs = 300;
    }),
    ("settings", |s: &mut App| {
        s.tab = Tab::Settings;
        s.link = Link::Direct { rtt_ms: 23 };
    }),
    // Phase 3: a settled Live Peek session — sheet open, frames flowing.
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
    ("shell", |s: &mut App| {
        s.tab = Tab::Feed;
        s.link = Link::Direct { rtt_ms: 23 };
        s.shell.target = ShellTarget::HostIroh;
        drop(s.shell_sheet.open_at(rune_kit::SheetDetent::Large));
    }),
    ("setup", |s: &mut App| {
        s.tab = Tab::Settings;
        s.link = Link::Direct { rtt_ms: 23 };
        s.pwa_installed = true;
        drop(s.pair_sheet.open_at(rune_kit::SheetDetent::Large));
    }),
    ("install_pwa", |s: &mut App| {
        s.tab = Tab::Settings;
        s.link = Link::Direct { rtt_ms: 23 };
        s.pwa_installed = false;
        s.browser_override = false;
        drop(s.pair_sheet.open_at(rune_kit::SheetDetent::Large));
    }),
];

#[cfg(test)]
mod tests {
    use super::*;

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
    fn every_scene_switches_tab_and_prepares_its_view() {
        for (name, scene) in SCENES {
            let mut s = sample();
            scene(&mut s);
            match *name {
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
                "settings" => {
                    assert_eq!(s.tab, Tab::Settings);
                    assert!(!s.discovered_apps.is_empty());
                }
                "live_peek" => {
                    assert_eq!(s.tab, Tab::Feed);
                    assert!(s.stream.active, "the stream should be live");
                    assert!(s.live_peek_sheet.is_open(), "the sheet should be open");
                    assert!(s.stream.blocked_reason.is_none());
                    assert!(!s.stream.allow_remote_input, "remote input is opt-in");
                    assert!(s.stream.frame_seq > 0, "frames should have flowed");
                }
                "shell" => {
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
        s.resume_vm_gate("vm-nginx-rollout", true);
        assert!(s.vm_gates.is_empty());
        assert!(s.toast.unwrap().text.contains("resumed"));

        let mut s = sample();
        s.resume_vm_gate("vm-nginx-rollout", false);
        assert!(s.vm_gates.is_empty());
        assert!(s.toast.unwrap().text.contains("aborted"));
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
    fn deny_note_is_optional_sanitized_and_cleared() {
        let mut s = sample();
        s.set_deny_quick_note("Use \x1b[31msandbox");
        let id = s.pending[0].request.id.clone();
        s.deny_pending(&id);
        assert!(s.pending.is_empty());
        assert!(s.deny_note.text.is_empty());
        let toast = s.toast.unwrap().text;
        assert!(toast.contains("Use sandbox"), "{toast}");

        let mut s2 = sample();
        let id2 = s2.pending[0].request.id.clone();
        s2.deny_pending(&id2);
        assert_eq!(s2.toast.unwrap().text, "Denied — host falls back to local auth");
    }

    #[test]
    fn host_switcher_switches_active_host_and_seals_vault() {
        let mut s = sample();
        s.vault_unlocked = true;
        s.vault_ttl_secs = 300;
        s.select_host(1);
        assert_eq!(s.host.hostname, "edge-check");
        assert!(!s.vault_unlocked);
        assert_eq!(s.vault_ttl_secs, 0);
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
    fn quick_shell_runs_commands_on_host_and_edge_sandbox() {
        let mut s = sample();
        s.open_quick_shell(ShellTarget::HostIroh);
        s.shell.input.text = "uname -a".into();
        s.run_shell_command();
        assert!(s.shell.lines.iter().any(|l| l.text.contains("$ uname -a")));
        assert!(s.shell.lines.iter().any(|l| l.text.contains("/sudo-touch/stream/1")));

        s.set_shell_target(ShellTarget::EdgeSandbox);
        s.shell.input.text = "id".into();
        s.run_shell_command();
        assert!(s.shell.lines.iter().any(|l| l.text.contains("unkernel /api/sandbox/check")));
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
