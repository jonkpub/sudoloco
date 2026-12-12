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
/// (`IrohMessage::VmTeleport`). The snapshot resumes on the host — with the
/// Face ID decision — through `IrohMessage::VmResume`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VmGate {
    pub vm_id: String,
    pub title: String,
    /// The gate's own `requestApproval(reason)` string.
    pub reason: String,
    /// Host-packed metadata (unit, stage, host…) rendered as key/value rows.
    pub metadata_json: String,
    /// The serialized interpreter snapshot; sent back verbatim in `VmResume`.
    pub snapshot_b64: String,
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

    // Phase 3: the voxl Live Peek stream + its bottom sheet.
    pub stream: StreamState,
    pub live_peek_sheet: rune_kit::SheetState,

    // Phase 4: paused psychoscript VM gates + the policy script editor.
    pub vm_gates: Vec<VmGate>,
    pub policy_edit: TextEdit,

    /// The live iroh client, on the browser build.
    #[cfg(target_arch = "wasm32")]
    pub net: Option<crate::net_wasm::NetHandle>,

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
        snapshot_b64: "c25hcHNob3Qtc2FtcGxl".into(),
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
        stream: StreamState::default(),
        live_peek_sheet: rune_kit::SheetState::new(),
        vm_gates,
        policy_edit: TextEdit::new(SAMPLE_POLICY_SCRIPT),
        #[cfg(target_arch = "wasm32")]
        net: None,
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
        let node = s.host.node_id.clone();
        s.net = Some(crate::net_wasm::connect(&node, handle));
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

    pub fn set_app_rule(&mut self, app: &str, rule: AppRule) {
        self.rules.app_rules.insert(app.to_string(), rule);
    }

    pub fn show_toast(&mut self, text: impl Into<String>) {
        self.toast = Some(Toast { text: text.into() });
    }

    /// The approve path: a WebAuthn assertion over the direct iroh stream on wasm,
    /// simulated locally in headless previews.
    pub fn approve_pending(&mut self, id: &str) {
        #[cfg(target_arch = "wasm32")]
        {
            if let Some(net) = self.net.clone() {
                if let Some(p) = self.pending.iter_mut().find(|p| p.request.id == id) {
                    p.approving = true;
                    let challenge = p.request.webauthn_challenge_b64.clone();
                    crate::net_wasm::approve(net, id.to_string(), challenge);
                    return;
                }
            }
        }
        // Native / offline: simulate the daemon's DecisionResult.
        self.pending.retain(|p| p.request.id != id);
        self.deny_note.text.clear();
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
            if !offline {
                if let Some(net) = self.net.clone() {
                    crate::net_wasm::stream_start(net, mode, 60, 1280);
                }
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
            if notify_host && !was_blocked {
                if let Some(net) = self.net.clone() {
                    crate::net_wasm::stream_stop(net);
                }
            }
        }
    }

    /// Phase 4: resumes (Face ID) or aborts a paused VM gate, sending `VmResume`
    /// with the snapshot back over the direct iroh stream.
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
                gate.snapshot_b64.clone(),
                approved,
                None,
            );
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
}