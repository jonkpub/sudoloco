#![forbid(unsafe_code)]

pub mod secret;
pub mod vault;

use std::collections::BTreeMap;

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Key, Nonce};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use thiserror::Error;

/// Pairing hint to avoid mixing test profiles. Authorization is enforced by the host.
pub const ALPHA_PROFILE: &str = "sudo-alpha-1";
/// Maximum count in the alpha host replay window and on the phone.
pub const ALPHA_HISTORY_RECORDS: usize = 32;
/// Keep alpha authorization separate from the full product and desktop profiles.
#[cfg(target_os = "macos")]
pub const ALPHA_PAM_SOCKET: &str = "/var/db/sudoloco-alpha/pam.sock";
#[cfg(not(target_os = "macos"))]
pub const ALPHA_PAM_SOCKET: &str = "/run/sudoloco-alpha/pam.sock";

pub const IROH_ALPN_AUTH: &[u8] = b"/sudoloco/auth/1";
pub const IROH_ALPN_STREAM: &[u8] = b"/sudoloco/stream/1";
pub const IROH_ALPN_VAULT: &[u8] = b"/sudoloco/vault/1";
/// Primary auth & pairing ALPN (kept as an alias for compatibility).
pub const IROH_ALPN: &[u8] = IROH_ALPN_AUTH;

pub const ENVELOPE_VERSION: u8 = 1;
pub const RULES_SIGNATURE_DOMAIN: &str = "sudoloco/rules-update/v1";
pub const MAX_DENY_REASON_CHARS: usize = 280;
pub const GENESIS_HASH: &str =
    "0000000000000000000000000000000000000000000000000000000000000000";

fn default_true() -> bool {
    true
}

/// Per-peer lane capabilities stored in `state.json` alongside each pinned NodeID.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub struct PeerCapabilities {
    #[serde(default = "default_true")]
    pub can_sudo: bool,
    #[serde(default = "default_true")]
    pub can_stream: bool,
    #[serde(default = "default_true")]
    pub can_terminal: bool,
    #[serde(default = "default_true")]
    pub can_vault: bool,
    /// Explicit host opt-in; legacy pairings are read-only.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub can_vault_write: bool,
}

impl Default for PeerCapabilities {
    fn default() -> Self {
        Self {
            can_sudo: true,
            can_stream: true,
            can_terminal: true,
            can_vault: true,
            can_vault_write: false,
        }
    }
}

/// Sanitize an optional human-entered decision message before returning it to a
/// terminal (`stderr`) or recording it in the signed audit chain: strips ANSI
/// escape sequences (CSI/OSC) and control characters, collapses whitespace, and
/// caps at [`MAX_DENY_REASON_CHARS`] characters.
pub fn sanitize_deny_reason(raw: Option<&str>) -> Option<String> {
    let raw = raw?;
    let mut cleaned = String::with_capacity(raw.len().min(MAX_DENY_REASON_CHARS));
    let mut chars = raw.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\x1b' {
            match chars.peek().copied() {
                // CSI: ESC [ params intermediate final-byte (0x40..=0x7E)
                Some('[') => {
                    chars.next();
                    for next in chars.by_ref() {
                        if ('@'..='~').contains(&next) {
                            break;
                        }
                    }
                }
                // OSC: ESC ] payload (BEL or ST = ESC \)
                Some(']') => {
                    chars.next();
                    while let Some(next) = chars.next() {
                        if next == '\x07' {
                            break;
                        }
                        if next == '\x1b' && chars.peek() == Some(&'\\') {
                            chars.next();
                            break;
                        }
                    }
                }
                Some(_) => {
                    chars.next();
                }
                None => {}
            }
            continue;
        }
        if ch.is_control() {
            if matches!(ch, '\n' | '\r' | '\t') {
                cleaned.push(' ');
            }
            continue;
        }
        cleaned.push(ch);
    }

    let collapsed: String = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let truncated: String = collapsed.chars().take(MAX_DENY_REASON_CHARS).collect();
    let trimmed = truncated.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

#[derive(Debug, Error)]
pub enum ProtocolError {
    #[error("invalid base64: {0}")]
    Base64(#[from] base64::DecodeError),
    #[error("invalid json: {0}")]
    Json(#[from] serde_json::Error),
    #[error("crypto error: {0}")]
    Crypto(String),
    #[error("audit chain error: {0}")]
    AuditChain(String),
    #[error("rules update error: {0}")]
    RulesUpdate(String),
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct EncryptedEnvelope {
    pub version: u8,
    pub nonce_b64: String,
    pub ciphertext_b64: String,
    pub sender_pubkey_b64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct WindowContext {
    pub class_name: String,
    pub title: String,
    pub workspace: Option<String>,
    pub at: Option<[i32; 2]>,
    pub size: Option<[i32; 2]>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SudoRequestPayload {
    pub id: String,
    pub host_id: String,
    pub hostname: String,
    pub user: String,
    pub ruser: String,
    pub command: String,
    pub cwd: String,
    pub process_chain: Vec<String>,
    pub active_window: Option<WindowContext>,
    pub screenshot_id: Option<String>,
    pub created_at: u64,
    pub expires_at: u64,
    pub webauthn_challenge_b64: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DecisionMethod {
    FaceIdIroh,
    LocalFingerprint,
    DeniedByUser,
    Replied,
    Timeout,
    OfflineFailFast,
    Disarmed,
    NoPasskey,
    LocalFallback,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SudoDecision {
    pub request_id: String,
    pub approved: bool,
    pub reason: String,
    pub method: DecisionMethod,
    pub decided_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AuditRecord {
    pub seq: u64,
    pub prev_hash: String,
    pub hash: String,
    pub host_sig: String,
    pub request: SudoRequestPayload,
    pub decision: SudoDecision,
    pub exit_code: Option<i32>,
    pub duration_ms: Option<u64>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum NotificationPriority {
    Priority,
    Normal,
    Muted,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DesktopNotification {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon_png: Option<String>,
    pub id: String,
    pub host_id: String,
    pub app_name: String,
    pub summary: String,
    pub body: String,
    pub urgency: u8,
    pub priority: NotificationPriority,
    pub timestamp: u64,
    pub read: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ScreenshotMode {
    Off,
    ActiveWindow,
    FullDisplay,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AppRule {
    Priority,
    Normal,
    Muted,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct QuietHours {
    pub enabled: bool,
    pub start_hour: u8,
    pub end_hour: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct NotificationRules {
    pub forward_enabled: bool,
    pub fail_fast_offline: bool,
    pub quiet_hours: Option<QuietHours>,
    pub screenshot_mode: ScreenshotMode,
    pub screenshot_blocklist: Vec<String>,
    pub app_rules: BTreeMap<String, AppRule>,
    #[serde(default)]
    pub allow_remote_input: bool,
    #[serde(default)]
    pub policy_script: Option<String>,
}

/// A host-authorized rules document carried inside an [`EncryptedEnvelope`].
///
/// The E2EE key is shared with every paired peer, so encryption alone cannot
/// identify a rules author. The signature binds the rules, host, monotonically
/// increasing version, and author key to the host's non-shared signing key.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SignedRulesUpdate {
    pub host_id: String,
    pub version: u64,
    pub author_pubkey_b64: String,
    pub rules: NotificationRules,
    pub signature_b64: String,
}

impl Default for NotificationRules {
    fn default() -> Self {
        Self {
            forward_enabled: true,
            fail_fast_offline: true,
            quiet_hours: Some(QuietHours {
                enabled: false,
                start_hour: 23,
                end_hour: 7,
            }),
            screenshot_mode: ScreenshotMode::ActiveWindow,
            screenshot_blocklist: vec![
                "deadbolt".to_string(),
                "1password".to_string(),
                "keepassxc".to_string(),
                "bitwarden".to_string(),
                "gnome-keyring".to_string(),
            ],
            app_rules: BTreeMap::new(),
            allow_remote_input: false,
            policy_script: None,
        }
    }
}

/// A policy commit includes the exact base the editor started from. The
/// daemon separately checks authority and validates the candidate program.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DeliveryChange {
    Policy { expected: Option<String>, script: Option<String> },
    Forward(bool),
    Quiet(QuietHours),
    App { name: String, rule: AppRule },
}

impl DeliveryChange {
    pub fn apply(self, rules: &mut NotificationRules) -> bool {
        match self {
            Self::Policy { expected, script } if rules.policy_script == expected => {
                if script.as_ref().is_some_and(|s| s.trim().is_empty() || s.len() > 8192) {
                    return false;
                }
                rules.policy_script = script;
            }
            Self::Forward(enabled) => rules.forward_enabled = enabled,
            Self::Quiet(q) if q.start_hour < 24 && q.end_hour < 24 && q.start_hour != q.end_hour =>
                rules.quiet_hours = Some(q),
            Self::App { name, rule } => {
                let name = name.trim();
                if name.is_empty() || name.len() > 256 || name.chars().any(char::is_control) { return false; }
                let key = rules.app_rules.keys().find(|s| s.eq_ignore_ascii_case(name)).cloned();
                if key.is_none() && rules.app_rules.len() >= 512 { return false; }
                rules.app_rules.insert(key.unwrap_or_else(|| name.to_owned()), rule);
            }
            _ => return false,
        }
        true
    }
}

impl NotificationRules {
    pub fn classify_app(&self, app_name: &str) -> AppRule {
        let key = app_name.trim().to_ascii_lowercase();
        for (rule_key, rule) in &self.app_rules {
            if rule_key.to_ascii_lowercase() == key {
                return *rule;
            }
        }
        AppRule::Normal
    }

    pub fn is_window_blocked(&self, window: Option<&WindowContext>) -> bool {
        let Some(win) = window else {
            return false;
        };
        let class_l = win.class_name.to_ascii_lowercase();
        let title_l = win.title.to_ascii_lowercase();
        self.screenshot_blocklist.iter().any(|pat| {
            let p = pat.trim().to_ascii_lowercase();
            !p.is_empty() && (class_l.contains(&p) || title_l.contains(&p))
        })
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum StreamMode {
    ActiveWindow,
    FullDisplay,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum InputEvent {
    PointerMove { x_norm: f32, y_norm: f32 },
    PointerDown { x_norm: f32, y_norm: f32, button: u8 },
    PointerUp { x_norm: f32, y_norm: f32, button: u8 },
    Scroll { dx: f32, dy: f32 },
    KeyDown { key: String },
    KeyUp { key: String },
    ClipboardPaste { text: String },
}

/// Messages carried strictly over the direct `iroh` QUIC stream (ALPN `/sudoloco/1`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum IrohMessage {
    Hello {
        peer_name: String,
        protocol_version: u8,
    },
    /// Host-to-phone events on a pinned auth connection.
    HostStatus { #[serde(default)] view_only: bool, armed: bool, rules: Box<NotificationRules>, phone_token: Option<String> },
    ChangeDelivery { change: DeliveryChange },
    DeliverySaved { rules: Box<NotificationRules> },
    FeedHistoryRequest,
    EarlierActivity { before_id: u64, before_seq: u64 },
    DecisionPoll { ids: Vec<String> },
    FeedHistory { notifications: Vec<DesktopNotification>, audits: Vec<AuditRecord>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        next: Option<(u64, u64)> },
    HostNotification { notification: DesktopNotification },
    HostAudit { record: Box<AuditRecord> },
    PendingRequests {
        requests: Vec<SudoRequestPayload>,
    },
    ReplyRequest { request_id: String, message: String },
    ApproveWebAuthn {
        request_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        message: Option<String>,
        credential_id: String,
        authenticator_data_b64: String,
        client_data_json_b64: String,
        signature_b64: String,
    },
    DenyRequest {
        request_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
    },
    DecisionResult {
        request_id: String,
        accepted: bool,
        message: String,
    },
    // Phase 2: direct context & Brain-coordinated P2P transfer
    ContextFetch {
        request_id: String,
    },
    ContextBlob {
        request_id: String,
        mime: String,
        chunk_idx: u32,
        total_chunks: u32,
        data_b64: String,
    },
    PeerTransferOffer {
        transfer_id: String,
        from_node_id: String,
        to_node_id: String,
        filename: String,
        size_bytes: u64,
        sha256: String,
    },
    PeerTransferAccept {
        transfer_id: String,
    },
    PeerTransferChunk {
        transfer_id: String,
        chunk_idx: u32,
        total_chunks: u32,
        data_b64: String,
    },
    // Phase 3: voxl-style Live Peek stream over iroh
    StreamStart {
        mode: StreamMode,
        max_fps: u8,
        max_width: u16,
    },
    StreamStop,
    StreamUnavailable,
    StreamFrame {
        seq: u64,
        ts_us: u64,
        width: u16,
        height: u16,
        keyframe: bool,
        codec: String,
        data_b64: String,
    },
    StreamInput {
        event: InputEvent,
    },
    // Ghostty-style Quick Shell / PTY relay (Stream lane only + can_terminal)
    ShellOpen {
        session_id: String,
        cols: u16,
        rows: u16,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        command: Option<String>,
    },
    ShellInput {
        session_id: String,
        data_b64: String,
    },
    ShellResize {
        session_id: String,
        cols: u16,
        rows: u16,
    },
    ShellClose {
        session_id: String,
    },
    ShellOutput {
        session_id: String,
        data_b64: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        exited: Option<i32>,
    },
    // Phase 4: psychoscript suspend/resume VM teleport
    VmTeleport {
        vm_id: String,
        title: String,
        snapshot_b64: String,
        metadata_json: String,
        #[serde(default)]
        webauthn_challenge_b64: String,
    },
    /// Return a message to the caller without resuming the suspended program.
    VmReply { vm_id: String, message: String },
    VmResume {
        vm_id: String,
        approved: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        credential_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        authenticator_data_b64: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        client_data_json_b64: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        signature_b64: Option<String>,
    },
    // Vault lane (/sudoloco/vault/1): Face ID session unlock + TTL gating
    VaultChallengeRequest,
    VaultChallenge {
        challenge_b64: String,
        ttl_secs: u64,
    },
    VaultUnlock {
        credential_id: String,
        authenticator_data_b64: String,
        client_data_json_b64: String,
        signature_b64: String,
    },
    VaultLock,
    VaultSessionState {
        unlocked: bool,
        expires_in_secs: u64,
        message: String,
    },
    VaultRpc {
        call_id: String,
        action: String,
        payload_json: String,
    },
    VaultRpcResult {
        call_id: String,
        ok: bool,
        payload_json: String,
    },
    // Vault lane: Face ID-gated Deadbolt secret release for a local agent.
    // Pending payloads and lease snapshots never carry secret values.
    SecretReleasePending {
        requests: Vec<secret::SecretReleasePayload>,
    },
    SecretReleaseApprove {
        request_id: String,
        credential_id: String,
        authenticator_data_b64: String,
        client_data_json_b64: String,
        signature_b64: String,
    },
    SecretReleaseDeny {
        request_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
    },
    SecretReleaseResult {
        request_id: String,
        accepted: bool,
        message: String,
    },
    SecretLeaseSnapshot {
        leases: Vec<secret::SecretLeaseMeta>,
    },
    SecretLeaseRevoke {
        lease_id: String,
    },
    SecretLeaseRevoked {
        lease_id: String,
        ok: bool,
        message: String,
    },
    SecretLeaseListRequest,
    PairComplete {
        pairing_token: String,
        device_name: String,
        peer_node_id: String,
        webauthn_cred_id: Option<String>,
        webauthn_pubkey_b64: Option<String>,
    },
    PairAck {
        host_id: String,
        hostname: String,
        e2ee_key_b64: String,
    },
    Ping {
        ts: u64,
    },
    Pong {
        ts: u64,
    },
}

/// PAM Unix socket IPC request (`pam-helper` -> `loco`)
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PamSocketRequest {
    pub user: String,
    pub ruser: String,
    pub tty: String,
    pub command: String,
    pub cwd: String,
    pub pid: u32,
    pub process_chain: Vec<String>,
}

/// Leave long requests to local authentication instead of showing a prefix.
pub const ALPHA_COMMAND_BYTES: usize = 1024;
pub const ALPHA_PROCESS_LIMIT: usize = 5;

impl PamSocketRequest {
    /// Optional context must be safe to show if present. The alpha helper
    /// omits unsupported values; the host checks the same limits on receipt.
    pub fn alpha_name(name: &str) -> bool {
        !name.is_empty() && name.len() <= 64 && name.bytes().all(|b| b.is_ascii_graphic())
    }

    pub fn alpha_directory(dir: &str) -> bool {
        dir.starts_with('/') && dir.len() <= 256
            && dir.bytes().all(|b| b.is_ascii_graphic() || b == b' ')
    }

    /// Both ends of the alpha socket check the minimum context before a
    /// phone prompt. PAM_USER is the account being authenticated. Neither
    /// it nor PAM_RUSER identifies sudo's eventual run-as account.
    pub fn alpha_reviewable(&self) -> bool {
        self.pid > 1
            && Self::alpha_name(&self.ruser)
            && Self::alpha_name(&self.user)
            && !self.command.trim().is_empty()
            && self.command.len() <= ALPHA_COMMAND_BYTES
            && self.command.bytes().all(|b| b.is_ascii_graphic() || b == b' ')
            && (self.cwd.is_empty() || Self::alpha_directory(&self.cwd))
            && self.process_chain.len() <= ALPHA_PROCESS_LIMIT
            && self.process_chain.iter().all(|name| Self::alpha_name(name))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PamSocketResponse {
    /// Human feedback, separate from the machine-readable authorization result.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub feedback: Option<AgentFeedback>,
    pub approved: bool,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "decision", content = "message", rename_all = "snake_case")]
pub enum AgentFeedback {
    Approve(String),
    Reply(String),
    Decline(String),
}

/// User agent IPC (`loco` <-> `sudoloco-agent`)
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AgentIpcMessage {
    NotificationEvent(DesktopNotification),
    ContextRequest {
        request_id: String,
        screenshot_mode: ScreenshotMode,
        blocklist: Vec<String>,
    },
    ContextResponse {
        request_id: String,
        active_window: Option<WindowContext>,
        screenshot_bytes_b64: Option<String>,
        blocked_by_policy: bool,
    },
    RulesUpdated(NotificationRules),
    StreamStart {
        mode: StreamMode,
        max_fps: u8,
        max_width: u16,
        blocklist: Vec<String>,
    },
    StreamStop,
    StreamFrame {
        seq: u64,
        ts_us: u64,
        width: u16,
        height: u16,
        keyframe: bool,
        codec: String,
        data_b64: String,
    },
    StreamBlocked {
        reason: String,
    },
    StreamInput {
        event: InputEvent,
    },
    ShellOpen {
        session_id: String,
        cols: u16,
        rows: u16,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        command: Option<String>,
    },
    ShellInput {
        session_id: String,
        data_b64: String,
    },
    ShellResize {
        session_id: String,
        cols: u16,
        rows: u16,
    },
    ShellClose {
        session_id: String,
    },
    ShellOutput {
        session_id: String,
        data_b64: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        exited: Option<i32>,
    },
    VaultBridgeRequest {
        call_id: String,
        action: String,
        payload_json: String,
    },
    VaultBridgeResponse {
        call_id: String,
        ok: bool,
        payload_json: String,
    },
}

pub fn seal_bytes(
    key_bytes: &[u8; 32],
    sender_pubkey: &[u8; 32],
    plaintext: &[u8],
) -> Result<EncryptedEnvelope, ProtocolError> {
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(key_bytes));
    let mut nonce_bytes = [0u8; 12];
    getrandom::getrandom(&mut nonce_bytes)
        .map_err(|e| ProtocolError::Crypto(format!("rng failed: {e}")))?;
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(nonce, plaintext)
        .map_err(|e| ProtocolError::Crypto(format!("encrypt failed: {e}")))?;

    Ok(EncryptedEnvelope {
        version: ENVELOPE_VERSION,
        nonce_b64: B64.encode(nonce_bytes),
        ciphertext_b64: B64.encode(ciphertext),
        sender_pubkey_b64: B64.encode(sender_pubkey),
    })
}

pub fn open_bytes(
    key_bytes: &[u8; 32],
    env: &EncryptedEnvelope,
) -> Result<Vec<u8>, ProtocolError> {
    if env.version != ENVELOPE_VERSION {
        return Err(ProtocolError::Crypto(format!(
            "unsupported envelope version {}",
            env.version
        )));
    }
    let nonce_vec = B64.decode(&env.nonce_b64)?;
    if nonce_vec.len() != 12 {
        return Err(ProtocolError::Crypto("invalid nonce length".into()));
    }
    let ct = B64.decode(&env.ciphertext_b64)?;
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(key_bytes));
    cipher
        .decrypt(Nonce::from_slice(&nonce_vec), ct.as_slice())
        .map_err(|_| ProtocolError::Crypto("decryption failed".into()))
}

pub fn seal_json<T: Serialize>(
    key_bytes: &[u8; 32],
    sender_pubkey: &[u8; 32],
    value: &T,
) -> Result<EncryptedEnvelope, ProtocolError> {
    let raw = serde_json::to_vec(value)?;
    seal_bytes(key_bytes, sender_pubkey, &raw)
}

pub fn open_json<T: for<'de> Deserialize<'de>>(
    key_bytes: &[u8; 32],
    env: &EncryptedEnvelope,
) -> Result<T, ProtocolError> {
    let raw = open_bytes(key_bytes, env)?;
    Ok(serde_json::from_slice(&raw)?)
}

/// Stable, domain-separated fingerprint for the exact peer and passkey being
/// authorized during first-trust pairing. Callers must supply the canonical
/// lowercase iroh NodeID and the uncompressed P-256 `x || y` public-key bytes.
pub fn pairing_fingerprint(
    peer_node_id: &str,
    credential_id: &str,
    public_key_xy: &[u8],
) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"sudoloco pairing fingerprint v1\0");
    for field in [
        peer_node_id.as_bytes(),
        credential_id.as_bytes(),
        public_key_xy,
    ] {
        hasher.update((field.len() as u64).to_be_bytes());
        hasher.update(field);
    }
    hex_encode(&hasher.finalize())
}

#[derive(Serialize)]
struct RulesSignatureBody<'a> {
    domain: &'static str,
    host_id: &'a str,
    version: u64,
    author_pubkey_b64: &'a str,
    rules: &'a NotificationRules,
}

fn rules_signature_bytes(
    host_id: &str,
    version: u64,
    author_pubkey_b64: &str,
    rules: &NotificationRules,
) -> Result<Vec<u8>, ProtocolError> {
    Ok(serde_json::to_vec(&RulesSignatureBody {
        domain: RULES_SIGNATURE_DOMAIN,
        host_id,
        version,
        author_pubkey_b64,
        rules,
    })?)
}

/// Sign a canonical rules document with the host's non-shared Ed25519 key.
pub fn sign_rules_update(
    signing_key: &SigningKey,
    host_id: &str,
    version: u64,
    rules: NotificationRules,
) -> Result<SignedRulesUpdate, ProtocolError> {
    if version == 0 {
        return Err(ProtocolError::RulesUpdate(
            "version must be greater than zero".into(),
        ));
    }
    let author_pubkey_b64 = B64.encode(signing_key.verifying_key().as_bytes());
    let body = rules_signature_bytes(host_id, version, &author_pubkey_b64, &rules)?;
    let signature = signing_key.sign(&body);
    Ok(SignedRulesUpdate {
        host_id: host_id.to_string(),
        version,
        author_pubkey_b64,
        rules,
        signature_b64: B64.encode(signature.to_bytes()),
    })
}

/// Verify the host identity, intended author, and signature of a rules update.
pub fn verify_rules_update(
    update: &SignedRulesUpdate,
    expected_host_id: &str,
    expected_author: &VerifyingKey,
) -> Result<(), ProtocolError> {
    if update.host_id != expected_host_id {
        return Err(ProtocolError::RulesUpdate("host id mismatch".into()));
    }
    if update.version == 0 {
        return Err(ProtocolError::RulesUpdate(
            "version must be greater than zero".into(),
        ));
    }

    let author_bytes = B64.decode(&update.author_pubkey_b64)?;
    let author_bytes: [u8; 32] = author_bytes
        .try_into()
        .map_err(|_| ProtocolError::RulesUpdate("invalid author key length".into()))?;
    if &author_bytes != expected_author.as_bytes() {
        return Err(ProtocolError::RulesUpdate("author key mismatch".into()));
    }

    let signature_bytes = B64.decode(&update.signature_b64)?;
    let signature_bytes: [u8; 64] = signature_bytes
        .try_into()
        .map_err(|_| ProtocolError::RulesUpdate("invalid signature length".into()))?;
    let signature = Signature::from_bytes(&signature_bytes);
    let body = rules_signature_bytes(
        &update.host_id,
        update.version,
        &update.author_pubkey_b64,
        &update.rules,
    )?;
    expected_author
        .verify_strict(&body, &signature)
        .map_err(|_| ProtocolError::RulesUpdate("invalid host signature".into()))
}

#[derive(Serialize)]
struct AuditHashBody<'a> {
    seq: u64,
    prev_hash: &'a str,
    request: &'a SudoRequestPayload,
    decision: &'a SudoDecision,
    exit_code: Option<i32>,
    duration_ms: Option<u64>,
}

pub fn compute_audit_hash(
    seq: u64,
    prev_hash: &str,
    request: &SudoRequestPayload,
    decision: &SudoDecision,
    exit_code: Option<i32>,
    duration_ms: Option<u64>,
) -> Result<String, ProtocolError> {
    let body = serde_json::to_vec(&AuditHashBody {
        seq,
        prev_hash,
        request,
        decision,
        exit_code,
        duration_ms,
    })?;
    let mut hasher = Sha256::new();
    hasher.update(&body);
    let digest = hasher.finalize();
    Ok(hex_encode(&digest))
}

pub fn sign_audit_record(
    signing_key: &SigningKey,
    seq: u64,
    prev_hash: &str,
    request: SudoRequestPayload,
    decision: SudoDecision,
    exit_code: Option<i32>,
    duration_ms: Option<u64>,
) -> Result<AuditRecord, ProtocolError> {
    let hash = compute_audit_hash(seq, prev_hash, &request, &decision, exit_code, duration_ms)?;
    let sig: Signature = signing_key.sign(hash.as_bytes());
    Ok(AuditRecord {
        seq,
        prev_hash: prev_hash.to_string(),
        hash,
        host_sig: B64.encode(sig.to_bytes()),
        request,
        decision,
        exit_code,
        duration_ms,
    })
}

pub fn verify_chain(
    records: &[AuditRecord],
    host_pubkey: &VerifyingKey,
) -> Result<(), ProtocolError> {
    let mut expected_prev = GENESIS_HASH.to_string();
    let base_seq = records.first().map_or(1, |r| r.seq);

    for (idx, rec) in records.iter().enumerate() {
        let expected_seq = base_seq + idx as u64;
        if idx == 0 && rec.seq == 1 && rec.prev_hash != GENESIS_HASH {
            return Err(ProtocolError::AuditChain(
                "first record must link to genesis hash".into(),
            ));
        }
        if idx > 0 && rec.prev_hash != expected_prev {
            return Err(ProtocolError::AuditChain(format!(
                "broken prev_hash at seq {}",
                rec.seq
            )));
        }
        if rec.seq != expected_seq {
            return Err(ProtocolError::AuditChain(format!(
                "non-contiguous seq: expected {}, got {}",
                expected_seq, rec.seq
            )));
        }
        let recomputed = compute_audit_hash(
            rec.seq,
            &rec.prev_hash,
            &rec.request,
            &rec.decision,
            rec.exit_code,
            rec.duration_ms,
        )?;
        if recomputed != rec.hash {
            return Err(ProtocolError::AuditChain(format!(
                "hash mismatch at seq {}",
                rec.seq
            )));
        }
        let sig_bytes = B64.decode(&rec.host_sig)?;
        let sig_arr: [u8; 64] = sig_bytes
            .try_into()
            .map_err(|_| ProtocolError::AuditChain("invalid signature length".into()))?;
        let sig = Signature::from_bytes(&sig_arr);
        host_pubkey
            .verify(rec.hash.as_bytes(), &sig)
            .map_err(|_| {
                ProtocolError::AuditChain(format!("invalid host signature at seq {}", rec.seq))
            })?;

        expected_prev = rec.hash.clone();
    }
    Ok(())
}

fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_req(id: &str) -> SudoRequestPayload {
        SudoRequestPayload {
            id: id.into(),
            host_id: "host-1".into(),
            hostname: "semac".into(),
            user: "root".into(),
            ruser: "jon".into(),
            command: "sudo id".into(),
            cwd: "/home/jon".into(),
            process_chain: vec!["antigravity".into(), "bash".into(), "sudo id".into()],
            active_window: Some(WindowContext {
                class_name: "ghostty".into(),
                title: "jon@semac".into(),
                workspace: Some("1".into()),
                at: Some([0, 0]),
                size: Some([1200, 800]),
            }),
            screenshot_id: None,
            created_at: 1_700_000_000,
            expires_at: 1_700_000_060,
            webauthn_challenge_b64: "Y2hhbGxlbmdl".into(),
        }
    }

    fn sample_dec(id: &str, approved: bool) -> SudoDecision {
        SudoDecision {
            request_id: id.into(),
            approved,
            reason: if approved { "ok".into() } else { "denied".into() },
            method: if approved {
                DecisionMethod::FaceIdIroh
            } else {
                DecisionMethod::DeniedByUser
            },
            decided_at: 1_700_000_005,
        }
    }

    #[test]
    fn e2ee_round_trip_and_tamper_detection() {
        let key = [42u8; 32];
        let pubkey = [7u8; 32];
        let req = sample_req("req-1");
        let mut env = seal_json(&key, &pubkey, &req).unwrap();
        let decoded: SudoRequestPayload = open_json(&key, &env).unwrap();
        assert_eq!(decoded, req);

        // Tamper ciphertext
        let mut bytes = B64.decode(&env.ciphertext_b64).unwrap();
        bytes[0] ^= 0xff;
        env.ciphertext_b64 = B64.encode(bytes);
        assert!(open_json::<SudoRequestPayload>(&key, &env).is_err());
    }

    #[test]
    fn signed_rules_bind_host_version_author_and_document() {
        let host_key = SigningKey::from_bytes(&[9u8; 32]);
        let host_pubkey = host_key.verifying_key();
        let rules = NotificationRules {
            forward_enabled: false,
            ..Default::default()
        };
        let update = sign_rules_update(&host_key, "host-1", 7, rules).unwrap();
        verify_rules_update(&update, "host-1", &host_pubkey).unwrap();

        let mut wrong_host = update.clone();
        wrong_host.host_id = "host-2".into();
        assert!(verify_rules_update(&wrong_host, "host-2", &host_pubkey).is_err());

        let mut wrong_version = update.clone();
        wrong_version.version += 1;
        assert!(verify_rules_update(&wrong_version, "host-1", &host_pubkey).is_err());

        let mut wrong_rules = update.clone();
        wrong_rules.rules.forward_enabled = true;
        assert!(verify_rules_update(&wrong_rules, "host-1", &host_pubkey).is_err());

        let stranger = SigningKey::from_bytes(&[17u8; 32]);
        assert!(verify_rules_update(&update, "host-1", &stranger.verifying_key()).is_err());
    }

    #[test]
    fn audit_chain_verifies_and_detects_tamper() {
        let sk = SigningKey::from_bytes(&[9u8; 32]);
        let pk = sk.verifying_key();

        let r1 = sign_audit_record(
            &sk,
            1,
            GENESIS_HASH,
            sample_req("r1"),
            sample_dec("r1", true),
            Some(0),
            Some(42),
        )
        .unwrap();
        let r2 = sign_audit_record(
            &sk,
            2,
            &r1.hash,
            sample_req("r2"),
            sample_dec("r2", false),
            None,
            None,
        )
        .unwrap();

        verify_chain(&[r1.clone(), r2.clone()], &pk).unwrap();

        let mut tampered = r2.clone();
        tampered.request.command = "sudo rm -rf /".into();
        assert!(verify_chain(&[r1, tampered], &pk).is_err());
    }

    #[test]
    fn pairing_fingerprint_binds_every_enrolled_key_field() {
        let peer = "ab".repeat(32);
        let public_key = [7u8; 64];
        let expected = pairing_fingerprint(&peer, "credential-1", &public_key);

        assert_eq!(expected.len(), 64);
        assert_eq!(
            expected,
            pairing_fingerprint(&peer, "credential-1", &public_key)
        );
        assert_ne!(
            expected,
            pairing_fingerprint(&"cd".repeat(32), "credential-1", &public_key)
        );
        assert_ne!(
            expected,
            pairing_fingerprint(&peer, "credential-2", &public_key)
        );
        assert_ne!(
            expected,
            pairing_fingerprint(&peer, "credential-1", &[8u8; 64])
        );
    }

    #[test]
    fn screenshot_blocklist_and_app_rules() {
        let mut rules = NotificationRules::default();
        rules.app_rules.insert("Slack".into(), AppRule::Muted);
        rules.app_rules.insert("Antigravity".into(), AppRule::Priority);

        assert_eq!(rules.classify_app("slack"), AppRule::Muted);
        assert_eq!(rules.classify_app("antigravity"), AppRule::Priority);
        assert_eq!(rules.classify_app("Firefox"), AppRule::Normal);

        let blocked_win = WindowContext {
            class_name: "Deadbolt".into(),
            title: "Vault".into(),
            workspace: None,
            at: None,
            size: None,
        };
        assert!(rules.is_window_blocked(Some(&blocked_win)));

        let safe_win = WindowContext {
            class_name: "ghostty".into(),
            title: "cargo test".into(),
            workspace: None,
            at: None,
            size: None,
        };
        assert!(!rules.is_window_blocked(Some(&safe_win)));
    }

    #[test]
    fn sanitize_deny_reason_strips_ansi_control_chars_and_truncates() {
        assert_eq!(sanitize_deny_reason(None), None);
        assert_eq!(sanitize_deny_reason(Some("   \t\n  ")), None);
        assert_eq!(
            sanitize_deny_reason(Some("Use \x1b[31msandbox\x1b[0m\n  instead\x07!")),
            Some("Use sandbox instead!".into())
        );
        assert_eq!(
            sanitize_deny_reason(Some("\x1b]0;evil\x07check diff")),
            Some("check diff".into())
        );
        let long = "a".repeat(400);
        assert_eq!(sanitize_deny_reason(Some(&long)).unwrap().len(), MAX_DENY_REASON_CHARS);
    }

    #[test]
    fn peer_capabilities_defaults_to_all_enabled_on_legacy_json() {
        let legacy: PeerCapabilities = serde_json::from_str("{}").unwrap();
        assert_eq!(legacy, PeerCapabilities::default());
        assert!(legacy.can_sudo && legacy.can_stream && legacy.can_terminal && legacy.can_vault);
    }

    #[test]
    fn iroh_new_variants_round_trip() {
        let deny = IrohMessage::DenyRequest {
            request_id: "req-1".into(),
            reason: Some("use sandbox".into()),
        };
        let deny_json = serde_json::to_string(&deny).unwrap();
        assert_eq!(serde_json::from_str::<IrohMessage>(&deny_json).unwrap(), deny);

        // Legacy DenyRequest without reason deserializes cleanly.
        let legacy: IrohMessage =
            serde_json::from_str(r#"{"type":"deny_request","request_id":"req-1"}"#).unwrap();
        assert_eq!(
            legacy,
            IrohMessage::DenyRequest {
                request_id: "req-1".into(),
                reason: None
            }
        );

        let vault = IrohMessage::VaultSessionState {
            unlocked: true,
            expires_in_secs: 300,
            message: "unlocked for 300s".into(),
        };
        let vault_json = serde_json::to_string(&vault).unwrap();
        assert_eq!(serde_json::from_str::<IrohMessage>(&vault_json).unwrap(), vault);

        let pending = IrohMessage::SecretReleasePending {
            requests: vec![secret::SecretReleasePayload {
                id: "sec-1".into(),
                host_id: "h-1".into(),
                hostname: "workstation".into(),
                reference: "deadbolt://GitHub/token".into(),
                requester: "uid=1000 pid=42 exe=/usr/bin/loco".into(),
                claimed_requester: Some("deploy-agent".into()),
                peer_uid: 1000,
                peer_pid: 42,
                peer_exe: "/usr/bin/loco".into(),
                exec_env: None,
                exec_command: None,
                purpose: "release train".into(),
                ttl_secs: 60,
                created_at: 1,
                expires_at: 61,
                webauthn_challenge_b64: "abc".into(),
            }],
        };
        let pending_json = serde_json::to_string(&pending).unwrap();
        assert!(!pending_json.contains("secret_value"));
        assert_eq!(
            serde_json::from_str::<IrohMessage>(&pending_json).unwrap(),
            pending
        );

        let shell_open = IrohMessage::ShellOpen {
            session_id: "sh-1".into(),
            cols: 80,
            rows: 24,
            command: Some("git status -sb".into()),
        };
        let sh_json = serde_json::to_string(&shell_open).unwrap();
        assert_eq!(serde_json::from_str::<IrohMessage>(&sh_json).unwrap(), shell_open);

        let shell_out = AgentIpcMessage::ShellOutput {
            session_id: "sh-1".into(),
            data_b64: B64.encode(b"## master\n"),
            exited: Some(0),
        };
        let ipc_json = serde_json::to_string(&shell_out).unwrap();
        assert_eq!(
            serde_json::from_str::<AgentIpcMessage>(&ipc_json).unwrap(),
            shell_out
        );
    }
}
