//! Face ID-gated Deadbolt secret-release types.
//!
//! Secret values never appear in these types except [`SecretIpcResponse::Released`],
//! which travels only on the local Unix socket to the approved requester.
//! Audit, lease, and phone-facing payloads carry redacted metadata only.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// Default lease lifetime after a Face ID approval.
pub const DEFAULT_SECRET_TTL_SECS: u64 = 60;
/// Shortest lease a requester may ask for.
pub const MIN_SECRET_TTL_SECS: u64 = 15;
/// Longest lease; matches the vault-lane Face ID session TTL.
pub const MAX_SECRET_TTL_SECS: u64 = 300;
/// How long a pending secret-release request stays open for phone approval.
pub const DEFAULT_SECRET_WAIT_SECS: u64 = 60;
pub const MAX_SECRET_REQUESTER_CHARS: usize = 80;
pub const MAX_SECRET_PURPOSE_CHARS: usize = 280;
pub const MAX_SECRET_REFERENCE_CHARS: usize = 256;
/// Domain separator for the WebAuthn challenge that binds a release request.
pub const SECRET_RELEASE_CHALLENGE_DOMAIN: &[u8] = b"sudoloco-secret-release-v2\0";

/// A `deadbolt://[vault/]item/field` reference safe to show on the phone and
/// pass to the local Deadbolt CLI: ASCII path characters only.
pub fn valid_deadbolt_reference(reference: &str) -> bool {
    let Some(rest) = reference.strip_prefix("deadbolt://") else {
        return false;
    };
    !rest.is_empty()
        && reference.len() <= MAX_SECRET_REFERENCE_CHARS
        && rest.contains('/')
        && !rest.starts_with('/')
        && !rest.ends_with('/')
        && !rest.contains("//")
        && rest
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '.' | '_' | '-' | '@'))
}

/// Clamp a requested TTL into the safe lease window. `None` uses the default.
pub fn clamp_secret_ttl(ttl_secs: Option<u64>) -> u64 {
    ttl_secs
        .unwrap_or(DEFAULT_SECRET_TTL_SECS)
        .clamp(MIN_SECRET_TTL_SECS, MAX_SECRET_TTL_SECS)
}

/// Sanitize a requester or purpose label: strip controls, collapse whitespace,
/// and cap length. Empty results are rejected by the caller.
pub fn sanitize_secret_label(raw: &str, max_chars: usize) -> Option<String> {
    let cleaned: String = raw
        .chars()
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .collect();
    let collapsed: String = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let truncated: String = collapsed.chars().take(max_chars).collect();
    let trimmed = truncated.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

/// Domain-separated SHA-256 WebAuthn challenge binding a fresh nonce to the
/// exact secret-release request `(id, reference, requester, purpose, ttl)`.
pub fn secret_release_challenge(
    nonce: &[u8; 32],
    request_id: &str,
    reference: &str,
    requester: &str,
    purpose: &str,
    ttl_secs: u64,
) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(SECRET_RELEASE_CHALLENGE_DOMAIN);
    hasher.update(nonce);
    for field in [request_id, reference, requester, purpose] {
        hasher.update((field.len() as u64).to_be_bytes());
        hasher.update(field.as_bytes());
    }
    hasher.update(ttl_secs.to_be_bytes());
    hasher.finalize().into()
}

/// Bind the approval challenge to verified peer identity as well as the
/// caller-supplied label. A swapped process cannot reuse another request's
/// Face ID assertion.
pub fn secret_release_challenge_with_peer(
    nonce: &[u8; 32],
    request_id: &str,
    reference: &str,
    requester: &str,
    purpose: &str,
    ttl_secs: u64,
    peer_uid: u32,
    peer_pid: i32,
    peer_exe: &str,
    exec_env: &str,
    exec_command: &[String],
) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(SECRET_RELEASE_CHALLENGE_DOMAIN);
    hasher.update(nonce);
    for field in [
        request_id, reference, requester, purpose, peer_exe, exec_env,
    ] {
        hasher.update((field.len() as u64).to_be_bytes());
        hasher.update(field.as_bytes());
    }
    hasher.update((exec_command.len() as u64).to_be_bytes());
    for arg in exec_command {
        hasher.update((arg.len() as u64).to_be_bytes());
        hasher.update(arg.as_bytes());
    }
    hasher.update(ttl_secs.to_be_bytes());
    hasher.update(peer_uid.to_be_bytes());
    hasher.update(peer_pid.to_be_bytes());
    hasher.finalize().into()
}

/// Stable encoding of a supervised `--exec` request for display and hashing.
pub fn exec_command_binding(exec: Option<&SecretExecSpec>) -> (String, Vec<String>) {
    match exec {
        Some(spec) => (spec.env.clone(), spec.command.clone()),
        None => (String::new(), Vec::new()),
    }
}

/// Kernel-verified local caller identity shown on the phone.
pub fn verified_requester_label(peer_uid: u32, peer_pid: i32, peer_exe: &str) -> String {
    let exe = if peer_exe.trim().is_empty() {
        "unknown-exe"
    } else {
        peer_exe
    };
    format!("uid={peer_uid} pid={peer_pid} exe={exe}")
}

/// Phone-facing pending secret-release request. Contains no secret value.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SecretReleasePayload {
    pub id: String,
    pub host_id: String,
    pub hostname: String,
    pub reference: String,
    /// Kernel-verified caller identity (`uid=… pid=… exe=…`).
    pub requester: String,
    /// Optional caller-supplied label. Never treated as verified identity.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub claimed_requester: Option<String>,
    #[serde(default)]
    pub peer_uid: u32,
    #[serde(default)]
    pub peer_pid: i32,
    #[serde(default)]
    pub peer_exe: String,
    /// Supervised command shown on the phone and bound into the Face ID challenge.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exec_env: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exec_command: Option<Vec<String>>,
    pub purpose: String,
    pub ttl_secs: u64,
    pub created_at: u64,
    pub expires_at: u64,
    pub webauthn_challenge_b64: String,
}

/// Active lease metadata shown on the PWA and `loco secret-leases`.
/// The secret value is never included.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SecretLeaseMeta {
    pub lease_id: String,
    pub request_id: String,
    pub reference: String,
    pub requester: String,
    pub purpose: String,
    pub created_at: u64,
    pub expires_at: u64,
}

/// Redacted audit event for a secret-release decision. Never stores the secret.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SecretAuditEvent {
    pub request_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lease_id: Option<String>,
    pub reference: String,
    pub requester: String,
    pub purpose: String,
    pub verdict: String,
    pub decided_at: u64,
}

/// Supervised child execution requested with `loco secret-request --exec`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SecretExecSpec {
    pub env: String,
    pub command: Vec<String>,
}

/// Local Unix-socket request (`loco secret-*` -> running daemon).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum SecretIpcRequest {
    Release {
        reference: String,
        requester: String,
        purpose: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ttl_secs: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        timeout_secs: Option<u64>,
        /// When set, the daemon injects the secret into this supervised child
        /// and never returns the raw value to the CLI.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        exec: Option<SecretExecSpec>,
    },
    ListLeases,
    Revoke {
        lease_id: String,
    },
}

/// Local Unix-socket response. [`SecretIpcResponse::Released`] is the only
/// variant that carries a secret, and only to the approved caller.
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum SecretIpcResponse {
    Released {
        lease_id: String,
        request_id: String,
        reference: String,
        secret: String,
        expires_at: u64,
        ttl_secs: u64,
    },
    /// Supervised `--exec` finished. The secret is never included.
    Executed {
        lease_id: String,
        request_id: String,
        reference: String,
        expires_at: u64,
        ttl_secs: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        exit_code: Option<i32>,
        revoked: bool,
    },
    Denied {
        request_id: String,
        reason: String,
    },
    Error {
        error: String,
    },
    Leases {
        leases: Vec<SecretLeaseMeta>,
    },
    Revoked {
        lease_id: String,
        ok: bool,
        message: String,
    },
}

impl std::fmt::Debug for SecretIpcResponse {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Released {
                lease_id,
                request_id,
                reference,
                expires_at,
                ttl_secs,
                ..
            } => f
                .debug_struct("Released")
                .field("lease_id", lease_id)
                .field("request_id", request_id)
                .field("reference", reference)
                .field("secret", &"<redacted>")
                .field("expires_at", expires_at)
                .field("ttl_secs", ttl_secs)
                .finish(),
            Self::Executed {
                lease_id,
                request_id,
                reference,
                expires_at,
                ttl_secs,
                exit_code,
                revoked,
            } => f
                .debug_struct("Executed")
                .field("lease_id", lease_id)
                .field("request_id", request_id)
                .field("reference", reference)
                .field("expires_at", expires_at)
                .field("ttl_secs", ttl_secs)
                .field("exit_code", exit_code)
                .field("revoked", revoked)
                .finish(),
            Self::Denied { request_id, reason } => f
                .debug_struct("Denied")
                .field("request_id", request_id)
                .field("reason", reason)
                .finish(),
            Self::Error { error } => f.debug_struct("Error").field("error", error).finish(),
            Self::Leases { leases } => f.debug_struct("Leases").field("leases", leases).finish(),
            Self::Revoked {
                lease_id,
                ok,
                message,
            } => f
                .debug_struct("Revoked")
                .field("lease_id", lease_id)
                .field("ok", ok)
                .field("message", message)
                .finish(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deadbolt_reference_accepts_item_field_and_vault_paths() {
        assert!(valid_deadbolt_reference("deadbolt://GitHub/token"));
        assert!(valid_deadbolt_reference("deadbolt://personal/GitHub/token"));
        assert!(valid_deadbolt_reference(
            "deadbolt://vault/name_x@host/field-1"
        ));
    }

    #[test]
    fn deadbolt_reference_rejects_hostile_input() {
        let long = format!("deadbolt://{}", "a".repeat(300));
        for reference in [
            "",
            "https://evil.example",
            "deadbolt://a b",
            "deadbolt://a;b",
            "deadbolt://",
            "deadbolt://item",
            long.as_str(),
        ] {
            assert!(
                !valid_deadbolt_reference(reference),
                "{reference:?} must be refused"
            );
        }
    }

    #[test]
    fn ttl_clamps_to_safe_bounds() {
        assert_eq!(clamp_secret_ttl(None), DEFAULT_SECRET_TTL_SECS);
        assert_eq!(clamp_secret_ttl(Some(1)), MIN_SECRET_TTL_SECS);
        assert_eq!(clamp_secret_ttl(Some(10_000)), MAX_SECRET_TTL_SECS);
        assert_eq!(clamp_secret_ttl(Some(90)), 90);
    }

    #[test]
    fn challenge_binds_every_request_field() {
        let nonce = [7u8; 32];
        let base = secret_release_challenge(
            &nonce,
            "req-1",
            "deadbolt://GitHub/token",
            "deploy-agent",
            "release train",
            60,
        );
        assert_ne!(
            base,
            secret_release_challenge(
                &nonce,
                "req-2",
                "deadbolt://GitHub/token",
                "deploy-agent",
                "release train",
                60,
            )
        );
        assert_ne!(
            base,
            secret_release_challenge(
                &nonce,
                "req-1",
                "deadbolt://GitHub/password",
                "deploy-agent",
                "release train",
                60,
            )
        );
        assert_ne!(
            base,
            secret_release_challenge(
                &nonce,
                "req-1",
                "deadbolt://GitHub/token",
                "other-agent",
                "release train",
                60,
            )
        );
        assert_ne!(
            base,
            secret_release_challenge(
                &nonce,
                "req-1",
                "deadbolt://GitHub/token",
                "deploy-agent",
                "other purpose",
                60,
            )
        );
        assert_ne!(
            base,
            secret_release_challenge(
                &nonce,
                "req-1",
                "deadbolt://GitHub/token",
                "deploy-agent",
                "release train",
                90,
            )
        );
    }

    #[test]
    fn peer_challenge_binds_supervised_exec_command() {
        let nonce = [9u8; 32];
        let without_exec = secret_release_challenge_with_peer(
            &nonce,
            "req-1",
            "deadbolt://GitHub/token",
            "uid=1000 pid=42 exe=/usr/bin/loco",
            "release train",
            60,
            1000,
            42,
            "/usr/bin/loco",
            "",
            &[],
        );
        let with_exec = secret_release_challenge_with_peer(
            &nonce,
            "req-1",
            "deadbolt://GitHub/token",
            "uid=1000 pid=42 exe=/usr/bin/loco",
            "release train",
            60,
            1000,
            42,
            "/usr/bin/loco",
            "DEADBOLT_SECRET",
            &["/usr/bin/deploy".into(), "--prod".into()],
        );
        let swapped = secret_release_challenge_with_peer(
            &nonce,
            "req-1",
            "deadbolt://GitHub/token",
            "uid=1000 pid=42 exe=/usr/bin/loco",
            "release train",
            60,
            1000,
            42,
            "/usr/bin/loco",
            "DEADBOLT_SECRET",
            &["/bin/sh".into(), "-c".into(), "id".into()],
        );
        assert_ne!(without_exec, with_exec);
        assert_ne!(with_exec, swapped);
    }

    #[test]
    fn released_debug_never_prints_the_secret() {
        let response = SecretIpcResponse::Released {
            lease_id: "lease-1".into(),
            request_id: "req-1".into(),
            reference: "deadbolt://GitHub/token".into(),
            secret: "super-secret-value".into(),
            expires_at: 1,
            ttl_secs: 60,
        };
        let rendered = format!("{response:?}");
        assert!(!rendered.contains("super-secret-value"));
        assert!(rendered.contains("<redacted>"));
    }

    #[test]
    fn ipc_round_trip() {
        let req = SecretIpcRequest::Release {
            reference: "deadbolt://GitHub/token".into(),
            requester: "agent".into(),
            purpose: "ci".into(),
            ttl_secs: Some(60),
            timeout_secs: Some(45),
            exec: None,
        };
        let json = serde_json::to_string(&req).unwrap();
        assert_eq!(
            serde_json::from_str::<SecretIpcRequest>(&json).unwrap(),
            req
        );
    }
}
