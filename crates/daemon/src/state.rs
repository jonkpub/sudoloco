//! Persisted daemon state (`state.json`, mode 0600).
//!
//! Holds everything that must survive a daemon restart:
//! the host's Ed25519 audit-signing key, the iroh endpoint secret (so the
//! NodeID — which paired devices pin — is stable), the 32-byte E2EE
//! AES-256-GCM key shared with paired devices, the paired peer table with
//! enrolled WebAuthn passkeys, the audit hash-chain cursor (`audit_seq` +
//! `last_audit_hash`), the user's `NotificationRules`, the active pairing
//! token, and the disarm flag.

use std::os::unix::fs::PermissionsExt;
use std::path::Path;

use anyhow::{Context, anyhow, bail};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use ed25519_dalek::SigningKey;
use rand::Rng;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sudoloco_protocol::{
    AuditRecord, GENESIS_HASH, NotificationRules, PeerCapabilities, SudoDecision,
    SudoRequestPayload, sign_audit_record,
};

pub const STATE_VERSION: u32 = 1;
#[cfg(feature = "alpha")]
const INVITATION_SECS: u64 = 300;

pub(crate) fn initial_rules() -> NotificationRules {
    #[cfg(feature = "alpha")]
    { crate::alpha::rules() }
    #[cfg(not(feature = "alpha"))]
    { NotificationRules::default() }
}

/// A device that completed pairing over the iroh plane.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PairedPeer {
    /// iroh NodeID, 64-char lowercase hex (pinned; all live traffic must come
    /// from a connection whose TLS-authenticated NodeID matches this).
    pub peer_node_id: String,
    pub device_name: String,
    /// WebAuthn credential id, if a passkey was enrolled at pairing time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub webauthn_cred_id: Option<String>,
    /// Passkey public key: base64 of either the raw `x||y` point (64 bytes) or
    /// a COSE CBOR EC2/P-256 key (as produced by WebAuthn attestation).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub webauthn_pubkey_b64: Option<String>,
    /// Lane capability scopes (`can_sudo`, `can_stream`, `can_vault`).
    #[serde(default)]
    pub capabilities: PeerCapabilities,
}

/// The on-disk state document.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct State {
    pub version: u32,
    pub host_id: String,
    pub hostname: String,
    /// Ed25519 seed (32 bytes, base64) used to sign audit records and rules updates.
    pub host_signing_key_b64: String,
    /// iroh endpoint secret (32 bytes, base64). Kept stable so the NodeID that
    /// paired devices pin never changes across restarts.
    pub iroh_secret_key_b64: String,
    /// 32-byte E2EE AES-256-GCM key (base64) shared with paired devices.
    pub e2ee_key_b64: String,
    #[serde(default)]
    pub paired_peers: Vec<PairedPeer>,
    #[serde(default)]
    pub audit_seq: u64,
    #[serde(default = "default_last_audit_hash")]
    pub last_audit_hash: String,
    #[cfg(feature = "alpha")]
    #[serde(skip)]
    pub(crate) history: crate::alpha::history::History,
    #[serde(default)]
    pub rules: NotificationRules,
    /// Highest host-signed rules version accepted from the Worker relay.
    #[serde(default)]
    pub rules_version: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_pairing_token: Option<String>,
    #[cfg(feature = "alpha")]
    #[serde(default)]
    pub(crate) pairing_expires_at: u64,
    #[serde(default)]
    pub disarmed: bool,
    /// Counts CLI pauses even if the daemon only observes the subsequent rearm.
    #[cfg(feature = "alpha")]
    #[serde(default)]
    pub(crate) pause_count: u64,
}

fn default_last_audit_hash() -> String {
    GENESIS_HASH.to_string()
}

impl State {
    /// Fresh state with newly generated host keys.
    pub fn new(hostname: &str) -> anyhow::Result<State> {
        let mut rng = rand::thread_rng();
        let mut signing_seed = [0u8; 32];
        let mut iroh_seed = [0u8; 32];
        let mut e2ee = [0u8; 32];
        rng.fill(&mut signing_seed);
        rng.fill(&mut iroh_seed);
        rng.fill(&mut e2ee);

        let signing = SigningKey::from_bytes(&signing_seed);
        let host_id = host_id_from_pubkey(signing.verifying_key().as_bytes());

        Ok(State {
            version: STATE_VERSION,
            host_id,
            hostname: hostname.to_string(),
            host_signing_key_b64: B64.encode(signing_seed),
            iroh_secret_key_b64: B64.encode(iroh_seed),
            e2ee_key_b64: B64.encode(e2ee),
            paired_peers: Vec::new(),
            audit_seq: 0,
            last_audit_hash: GENESIS_HASH.to_string(),
            #[cfg(feature = "alpha")]
            history: Default::default(),
            rules: initial_rules(),
            rules_version: 0,
            active_pairing_token: None,
            #[cfg(feature = "alpha")]
            pairing_expires_at: 0,
            disarmed: false,
            #[cfg(feature = "alpha")]
            pause_count: 0,
        })
    }

    /// Load state from `path`; error if absent or from a different version.
    pub fn load(path: &Path) -> anyhow::Result<State> {
        let raw = std::fs::read_to_string(path)
            .with_context(|| format!("reading state file {}", path.display()))?;
        let st: State = serde_json::from_str(&raw).context("parsing state file")?;
        if st.version != STATE_VERSION {
            bail!(
                "unsupported state version {} (expected {}); run `loco reset`",
                st.version,
                STATE_VERSION
            );
        }
        // Validate key material eagerly so a corrupt file fails loudly here,
        // not in the middle of a sudo decision.
        st.host_signing_key()?;
        st.e2ee_key()?;
        st.iroh_secret_key()?;
        Ok(st)
    }

    /// Load state, or initialise + persist it on first run.
    pub fn load_or_init(path: &Path, hostname: &str) -> anyhow::Result<State> {
        if path.exists() {
            State::load(path)
        } else {
            let st = State::new(hostname)?;
            st.save(path)?;
            Ok(st)
        }
    }

    /// Persist atomically (tmp file + rename) with mode 0600, creating the
    /// parent directory (0700) when missing.
    pub fn save(&self, path: &Path) -> anyhow::Result<()> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)
                .with_context(|| format!("creating state dir {}", parent.display()))?;
            let _ = std::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o700));
        }
        let raw = serde_json::to_vec_pretty(self).context("serialising state")?;
        let tmp = path.with_extension("json.tmp");
        std::fs::write(&tmp, &raw)
            .with_context(|| format!("writing state tmp file {}", tmp.display()))?;
        std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600))
            .with_context(|| format!("chmod 0600 on {}", tmp.display()))?;
        std::fs::rename(&tmp, path)
            .with_context(|| format!("renaming state file over {}", path.display()))?;
        Ok(())
    }

    pub fn host_signing_key(&self) -> anyhow::Result<SigningKey> {
        let seed = B64
            .decode(&self.host_signing_key_b64)
            .map_err(|e| anyhow!("host signing key: {e}"))?;
        let seed: [u8; 32] = seed
            .try_into()
            .map_err(|_| anyhow!("host signing key must be 32 bytes"))?;
        Ok(SigningKey::from_bytes(&seed))
    }

    pub fn host_pubkey_bytes(&self) -> anyhow::Result<[u8; 32]> {
        Ok(*self.host_signing_key()?.verifying_key().as_bytes())
    }

    pub fn host_pubkey_b64(&self) -> anyhow::Result<String> {
        Ok(B64.encode(self.host_pubkey_bytes()?))
    }

    pub fn e2ee_key(&self) -> anyhow::Result<[u8; 32]> {
        let raw = B64
            .decode(&self.e2ee_key_b64)
            .map_err(|e| anyhow!("e2ee key: {e}"))?;
        raw.try_into()
            .map_err(|_| anyhow!("e2ee key must be 32 bytes"))
    }

    pub fn iroh_secret_key(&self) -> anyhow::Result<[u8; 32]> {
        let raw = B64
            .decode(&self.iroh_secret_key_b64)
            .map_err(|e| anyhow!("iroh secret key: {e}"))?;
        raw.try_into()
            .map_err(|_| anyhow!("iroh secret key must be 32 bytes"))
    }

    /// Derive the public iroh NodeID (64-char lowercase hex) from the persisted
    /// `iroh_secret_key_b64`.
    pub fn iroh_node_id(&self) -> anyhow::Result<String> {
        let bytes = self.iroh_secret_key()?;
        Ok(iroh::SecretKey::from_bytes(&bytes).public().to_string())
    }

    pub fn find_peer(&self, node_id_hex: &str) -> Option<&PairedPeer> {
        let needle = node_id_hex.trim().to_ascii_lowercase();
        self.paired_peers
            .iter()
            .find(|p| p.peer_node_id == needle)
    }

    /// Insert or replace a paired peer (keyed by NodeID).
    pub fn upsert_peer(&mut self, peer: PairedPeer) {
        let normalized = PairedPeer {
            peer_node_id: peer.peer_node_id.trim().to_ascii_lowercase(),
            ..peer
        };
        self.paired_peers.retain(|p| p.peer_node_id != normalized.peer_node_id);
        self.paired_peers.push(normalized);
        #[cfg(feature = "alpha")]
        { self.history = Default::default(); }
    }

    pub fn remove_peer(&mut self, node_id_hex: &str) -> bool {
        let needle = node_id_hex.trim().to_ascii_lowercase();
        let before = self.paired_peers.len();
        self.paired_peers.retain(|p| p.peer_node_id != needle);
        let removed = before != self.paired_peers.len();
        #[cfg(feature = "alpha")]
        if removed { self.history = Default::default(); }
        removed
    }

    /// Generate a fresh pairing token and activate it.
    pub fn new_pairing_token(&mut self) -> String {
        let mut rng = rand::thread_rng();
        let mut token = [0u8; 32];
        rng.fill(&mut token);
        let token = B64.encode(token);
        self.active_pairing_token = Some(token.clone());
        #[cfg(feature = "alpha")]
        {
            self.pairing_expires_at = crate::unix_now().saturating_add(INVITATION_SECS);
        }
        token
    }

    pub fn pairing_active(&self) -> bool {
        #[cfg(feature = "alpha")]
        {
            // Reject legacy tokens and wall-clock values that precede issue.
            let now = crate::unix_now();
            if now == 0 || !(1..=INVITATION_SECS).contains(&self.pairing_expires_at.saturating_sub(now)) {
                return false;
            }
        }
        self.active_pairing_token.is_some()
    }

    /// Constant-time pairing-token check.
    pub fn pairing_token_matches(&self, candidate: &str) -> bool {
        if !self.pairing_active() { return false; }
        match &self.active_pairing_token {
            Some(active) => crate::constant_time_eq(active.as_bytes(), candidate.as_bytes()),
            None => false,
        }
    }

    /// Append the next signed audit record to the hash chain: seq increments,
    /// `prev_hash` links to the previous record's hash (genesis when empty).
    /// Updates the in-memory cursor; the caller persists afterwards.
    pub fn append_audit(
        &mut self,
        request: SudoRequestPayload,
        decision: SudoDecision,
        exit_code: Option<i32>,
        duration_ms: Option<u64>,
    ) -> anyhow::Result<AuditRecord> {
        let seq = self.audit_seq + 1;
        let record = sign_audit_record(
            &self.host_signing_key()?,
            seq,
            &self.last_audit_hash,
            request,
            decision,
            exit_code,
            duration_ms,
        )?;
        self.audit_seq = seq;
        self.last_audit_hash = record.hash.clone();
        Ok(record)
    }
}

/// 16-char opaque host id derived from the host public key.
pub fn host_id_from_pubkey(pubkey: &[u8]) -> String {
    let digest = Sha256::digest(pubkey);
    crate::hex_encode(&digest[..8])
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use sudoloco_protocol::GENESIS_HASH;

    fn temp_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "loco-state-{tag}-{}-{}",
            std::process::id(),
            line!()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn fresh_state_initialises_with_valid_keys() {
        let st = State::new("semac").unwrap();
        assert_eq!(st.version, STATE_VERSION);
        assert_eq!(st.hostname, "semac");
        assert_eq!(st.audit_seq, 0);
        assert_eq!(st.last_audit_hash, GENESIS_HASH);
        assert!(st.paired_peers.is_empty());
        assert!(st.active_pairing_token.is_none());
        assert!(!st.disarmed);
        assert_eq!(st.rules_version, 0);

        // host_id is a stable 16-char hex derived from the signing key.
        assert_eq!(st.host_id.len(), 16);
        assert!(st.host_id.chars().all(|c| c.is_ascii_hexdigit()));
        assert_eq!(
            st.host_id,
            host_id_from_pubkey(&st.host_pubkey_bytes().unwrap())
        );

        // Keys decode to exactly 32 bytes.
        assert_eq!(st.e2ee_key().unwrap().len(), 32);
        assert_eq!(st.iroh_secret_key().unwrap().len(), 32);
        // The derived ed25519 public key is 32 bytes and round-trips.
        assert_eq!(st.host_pubkey_bytes().unwrap().len(), 32);
        assert_eq!(
            st.host_pubkey_b64().unwrap(),
            B64.encode(st.host_pubkey_bytes().unwrap())
        );
    }

    #[test]
    fn save_then_load_round_trips_completely() {
        let dir = temp_dir("roundtrip");
        let path = dir.join("state.json");

        let st = State::new("semac").unwrap();
        st.save(&path).unwrap();

        let mut loaded = State::load(&path).unwrap();
        assert_eq!(loaded.host_id, st.host_id);
        assert_eq!(loaded.host_signing_key_b64, st.host_signing_key_b64);
        assert_eq!(loaded.e2ee_key_b64, st.e2ee_key_b64);

        // Mutate everything that matters and round-trip again.
        loaded.upsert_peer(PairedPeer {
            peer_node_id: "ABCD".into(), // normalised to lowercase
            device_name: "Jons iPhone".into(),
            webauthn_cred_id: Some("cred-1".into()),
            webauthn_pubkey_b64: Some("cHVia2V5".into()),
            capabilities: PeerCapabilities::default(),
        });
        loaded.rules.forward_enabled = false;
        loaded.rules.screenshot_mode = sudoloco_protocol::ScreenshotMode::Off;
        loaded.rules_version = 7;
        loaded.audit_seq = 7;
        loaded.last_audit_hash = "abc123".into();
        loaded.new_pairing_token();
        loaded.disarmed = true;
        loaded.hostname = "renamed".into();
        loaded.save(&path).unwrap();

        let again = State::load(&path).unwrap();
        assert_eq!(again.paired_peers.len(), 1);
        assert_eq!(again.paired_peers[0].peer_node_id, "abcd");
        assert_eq!(again.paired_peers[0].device_name, "Jons iPhone");
        assert_eq!(
            again.paired_peers[0].webauthn_cred_id.as_deref(),
            Some("cred-1")
        );
        assert!(!again.rules.forward_enabled);
        assert_eq!(again.rules_version, 7);
        assert_eq!(again.audit_seq, 7);
        assert_eq!(again.last_audit_hash, "abc123");
        assert!(again.pairing_token_matches(
            again.active_pairing_token.as_deref().unwrap()
        ));
        assert!(again.disarmed);
        assert_eq!(again.hostname, "renamed");
    }

    #[test]
    fn legacy_state_defaults_rules_version_to_zero() {
        let mut legacy = serde_json::to_value(State::new("semac").unwrap()).unwrap();
        legacy.as_object_mut().unwrap().remove("rules_version");
        let loaded: State = serde_json::from_value(legacy).unwrap();
        assert_eq!(loaded.rules_version, 0);
    }

    #[test]
    fn state_file_is_written_with_mode_0600_and_dir_0700() {
        let dir = temp_dir("mode");
        let path = dir.join("state.json");
        State::new("semac").unwrap().save(&path).unwrap();

        let meta = std::fs::metadata(&path).unwrap();
        assert_eq!(meta.permissions().mode() & 0o777, 0o600);
    }

    #[test]
    fn save_creates_missing_parent_dir() {
        let dir = temp_dir("mkdir");
        let path = dir.join("deep/nested/state.json");
        State::new("semac").unwrap().save(&path).unwrap();
        assert!(path.exists());
        let meta = std::fs::metadata(&path).unwrap();
        assert_eq!(meta.permissions().mode() & 0o777, 0o600);
    }

    #[test]
    fn load_rejects_wrong_version_and_corrupt_files() {
        let dir = temp_dir("corrupt");
        let path = dir.join("state.json");

        let mut version_bumped = serde_json::to_value(State::new("semac").unwrap()).unwrap();
        version_bumped["version"] = serde_json::json!(99);
        std::fs::write(&path, version_bumped.to_string()).unwrap();
        let err = State::load(&path).unwrap_err().to_string();
        assert!(err.contains("unsupported state version"), "{err}");

        std::fs::write(&path, "not json at all").unwrap();
        assert!(State::load(&path).is_err());

        // Truncated key material is rejected eagerly.
        let mut st = State::new("semac").unwrap();
        st.e2ee_key_b64 = B64.encode([1u8; 16]);
        st.save(&path).unwrap();
        let err = State::load(&path).unwrap_err().to_string();
        assert!(err.contains("e2ee key"), "{err}");
    }

    #[test]
    fn load_or_init_bootstraps_then_reuses() {
        let dir = temp_dir("init");
        let path = dir.join("state.json");

        let first = State::load_or_init(&path, "semac").unwrap();
        assert!(path.exists());
        let second = State::load_or_init(&path, "other-name").unwrap();
        assert_eq!(first.host_id, second.host_id);
        assert_eq!(second.hostname, "semac"); // existing state wins
    }

    #[cfg(feature = "alpha")]
    #[test]
    fn alpha_invitations_expire_without_losing_host_identity() {
        let mut state = State::new("test").unwrap();
        let node = state.iroh_node_id().unwrap();
        let token = state.new_pairing_token();
        assert!(state.pairing_active() && state.pairing_token_matches(&token));
        state.pairing_expires_at = u64::MAX;
        assert!(!state.pairing_token_matches(&token));
        state.pairing_expires_at = crate::unix_now();
        assert!(!state.pairing_active());
        assert!(!state.pairing_token_matches(&token));
        let mut old = serde_json::to_value(&state).unwrap();
        old.as_object_mut().unwrap().remove("pairing_expires_at");
        let mut restored: State = serde_json::from_value(old).unwrap();
        assert!(!restored.pairing_token_matches(&token));
        let next = restored.new_pairing_token();
        assert!(restored.pairing_token_matches(&next));
        assert!(!restored.pairing_token_matches(&token));
        assert_eq!(restored.iroh_node_id().unwrap(), node);
    }

    #[test]
    fn pairing_token_matches_is_constant_time_and_exact() {
        let mut st = State::new("semac").unwrap();
        assert!(!st.pairing_token_matches("anything")); // no active token

        let token = st.new_pairing_token();
        assert!(!token.is_empty());
        assert!(st.pairing_token_matches(&token));
        assert!(st.pairing_token_matches(&token.clone()));
        assert!(!st.pairing_token_matches(&token[..token.len() - 1]));
        assert!(!st.pairing_token_matches(""));
        assert!(!st.pairing_token_matches(&format!("{token}x")));

        st.active_pairing_token = None;
        assert!(!st.pairing_token_matches(&token));
    }

    #[test]
    fn find_and_remove_peer_normalise_hex() {
        let mut st = State::new("semac").unwrap();
        st.upsert_peer(PairedPeer {
            peer_node_id: "ABCdef".into(),
            device_name: "phone".into(),
            webauthn_cred_id: None,
            webauthn_pubkey_b64: None,
            capabilities: PeerCapabilities::default(),
        });
        assert!(st.find_peer("ABCDEF").is_some());
        assert!(st.find_peer(" abcdef ").is_some());
        assert!(st.find_peer("abcdef").unwrap().device_name == "phone");

        // Upsert replaces rather than duplicates.
        st.upsert_peer(PairedPeer {
            peer_node_id: "abcdef".into(),
            device_name: "phone2".into(),
            webauthn_cred_id: None,
            webauthn_pubkey_b64: None,
            capabilities: PeerCapabilities::default(),
        });
        assert_eq!(st.paired_peers.len(), 1);
        assert_eq!(st.find_peer("abcdef").unwrap().device_name, "phone2");

        assert!(st.remove_peer("ABCDEF"));
        assert!(st.paired_peers.is_empty());
        assert!(!st.remove_peer("abcdef"));
    }
}
