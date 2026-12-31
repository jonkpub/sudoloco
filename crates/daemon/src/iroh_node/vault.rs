//! Vault lane only. The phone never selects a CLI subcommand or local IPC id.
use super::*;
use serde_json::json;
use sha2::{Digest, Sha256};
use sudoloco_protocol::vault::{Catalog, Commit, LoginChange};

fn bound(nonce: &[u8; 32], peer: &str, change: &LoginChange) -> [u8; 32] {
    let mut hash = Sha256::new();
    hash.update(b"sudoloco/vault/login-change/v1\0");
    hash.update(nonce);
    hash.update(peer.as_bytes());
    hash.update(serde_json::to_vec(change).expect("serializable login"));
    hash.finalize().into()
}

impl VaultSessions {
    fn record(&self, peer: &str, create: bool, confirmed: bool) {
        let mut inner = self.inner.lock().unwrap();
        let entries = inner.history.entry(peer.to_ascii_lowercase()).or_default();
        entries.push_front(sudoloco_protocol::vault::WriteEvent {
            timestamp: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs(),
            create,
            confirmed,
        });
        entries.truncate(12);
    }

    fn propose(&self, peer: &str, change: &LoginChange) -> Option<[u8; 32]> {
        let key = peer.to_ascii_lowercase();
        let mut inner = self.inner.lock().unwrap();
        let deadline = *inner.unlocked_until.get(&key)?;
        let now = Instant::now();
        if now >= deadline || !change.valid() {
            return None;
        }
        let nonce = rand::random();
        let challenge = bound(&nonce, &key, change);
        inner.writes.insert(
            key,
            (
                nonce,
                PendingVaultChallenge {
                    challenge,
                    expires_at: deadline.min(now + VAULT_CHALLENGE_TTL),
                },
            ),
        );
        Some(challenge)
    }

    fn consume_write(&self, peer: &str, change: &LoginChange) -> Option<[u8; 32]> {
        let key = peer.to_ascii_lowercase();
        let mut inner = self.inner.lock().unwrap();
        let (nonce, pending) = inner.writes.remove(&key)?;
        if Instant::now() >= pending.expires_at || pending.challenge != bound(&nonce, &key, change)
        {
            return None;
        }
        Some(pending.challenge)
    }
}

// Generate only after the user has approved the exact length and symbol
// policy. Both new logins and replacements reach Deadbolt through stdin.
fn replacement(length: u16, symbols: bool) -> String {
    let mut rng = rand::rngs::OsRng;
    let mut alphabet = b"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789".to_vec();
    if symbols {
        alphabet.extend_from_slice(b"!#$%&*+-=?@^_");
    }
    loop {
        let candidate: String = (0..length)
            .map(|_| alphabet[rng.gen_range(0..alphabet.len())] as char)
            .collect();
        if candidate.bytes().any(|b| b.is_ascii_lowercase())
            && candidate.bytes().any(|b| b.is_ascii_uppercase())
            && candidate.bytes().any(|b| b.is_ascii_digit())
            && (!symbols || candidate.bytes().any(|b| b.is_ascii_punctuation()))
        {
            return candidate;
        }
    }
}
fn signed_change(ctx: &std::sync::Arc<Ctx>, peer: &str, raw: &str) -> Option<LoginChange> {
    let Commit {
        change,
        assertion: a,
    } = serde_json::from_str(raw).ok()?;
    let challenge = ctx.vault_sessions.consume_write(peer, &change)?;
    let proof = IrohMessage::VaultUnlock {
        credential_id: a.credential_id,
        authenticator_data_b64: a.authenticator_data,
        client_data_json_b64: a.client_data_json,
        signature_b64: a.signature,
    };
    verify_vault_assertion(ctx, peer, &proof, challenge).ok()?;
    Some(change)
}

fn denied(code: &str) -> (bool, String) {
    (false, json!({"error":code}).to_string())
}

pub(super) async fn dispatch(
    ctx: &std::sync::Arc<Ctx>,
    peer: &str,
    action: &str,
    raw: &str,
) -> (bool, String) {
    let can_write = || peer_has_cap(ctx, peer, |c| c.can_vault && c.can_vault_write);
    if raw.len() > 64 * 1024 {
        return denied("invalid_request");
    }
    let approved;
    let mut create = false;
    let (op, body) = match action {
        "prepare_login" | "commit_login" if !can_write() => return denied("read_only"),
        "prepare_login" => {
            let Ok(change) = serde_json::from_str::<LoginChange>(raw) else {
                return denied("invalid_login");
            };
            let Some(challenge) = ctx.vault_sessions.propose(peer, &change) else {
                return denied("invalid_login");
            };
            return (true, json!({"challenge":B64.encode(challenge)}).to_string());
        }
        "commit_login" => {
            let Some(mut change) = signed_change(ctx, peer, raw) else {
                return denied("approval_failed");
            };
            if !can_write() || !ctx.vault_sessions.is_unlocked(peer) {
                return denied("approval_failed");
            }
            create = change.item.is_none();
            if change.password.is_none() {
                change.password = Some(replacement(change.length, change.symbols));
            }
            approved = serde_json::to_string(&change).expect("serializable login");
            ("apply_login", approved.as_str())
        }
        "catalog" | "field" | "read" => (action, raw),
        _ => return denied("unsupported_action"),
    };
    let id = crate::decision::new_request_id();
    let (ok, result) = ctx
        .agent
        .request_vault_bridge(&id, op, body, VAULT_BRIDGE_TIMEOUT)
        .await;
    if op == "apply_login" {
        ctx.vault_sessions.record(peer, create, ok);
        info!(
            operation = "vault_login_change",
            ok, "Deadbolt write finished"
        );
    }
    if !ctx.vault_sessions.is_unlocked(peer) || !peer_has_cap(ctx, peer, |c| c.can_vault) {
        return denied("session_locked");
    }
    if !ok {
        let parsed: serde_json::Value = serde_json::from_str(&result).unwrap_or_default();
        return denied(match parsed["error"].as_str() {
            Some(
                code @ ("deadbolt_plugin_disabled"
                | "locked"
                | "stopped"
                | "missing"
                | "not set up"
                | "incompatible"
                | "invalid_login"
                | "unavailable"
                | "too_large"),
            ) => code,
            _ => "bridge_unavailable",
        });
    }
    if op == "catalog" {
        let Ok(mut catalog) = serde_json::from_str::<Catalog>(&result) else {
            return denied("invalid_catalog");
        };
        catalog.writable = can_write();
        catalog.history = ctx
            .vault_sessions
            .inner
            .lock()
            .unwrap()
            .history
            .get(&peer.to_ascii_lowercase())
            .map(|events| events.iter().cloned().collect())
            .unwrap_or_default();
        return (true, serde_json::to_string(&catalog).unwrap());
    }
    (true, result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn generated_passwords_respect_length_and_symbol_policy() {
        for symbols in [false, true] {
            let value = replacement(40, symbols);
            assert_eq!(value.len(), 40);
            assert_eq!(value.bytes().any(|b| b.is_ascii_punctuation()), symbols);
        }
    }
    #[test]
    fn approval_is_exact_single_use_and_limited_to_one_unlocked_peer() {
        let s = VaultSessions::new(Duration::from_secs(300));
        let mut change = LoginChange {
            vault: "a".repeat(64),
            item: None,
            title: "Site".into(),
            username: "test".into(),
            site: String::new(),
            password: None,
            length: 24,
            symbols: true,
            favorite: false,
            tag: String::new(),
        };
        assert!(s.propose("a", &change).is_none());
        s.mark_unlocked("a");
        let c = s.propose("a", &change).unwrap();
        assert!(s.verify_unlock("a", |_| Ok(())).is_err());
        assert!(s.consume_write("b", &change).is_none());
        assert_eq!(s.consume_write("a", &change), Some(c));
        assert!(s.consume_write("a", &change).is_none());
        s.propose("a", &change).unwrap();
        change.password = Some("replacement".into());
        assert!(s.consume_write("a", &change).is_none());
        s.propose("a", &change).unwrap();
        s.inner
            .lock()
            .unwrap()
            .writes
            .get_mut("a")
            .unwrap()
            .1
            .expires_at = Instant::now();
        assert!(s.consume_write("a", &change).is_none());
        s.propose("a", &change).unwrap();
        s.grant_changed("a");
        assert!(s.consume_write("a", &change).is_none());
    }

    #[test]
    fn grant_change_during_verification_cannot_reopen_the_session() {
        let s = VaultSessions::new(Duration::from_secs(300));
        let first = s.issue_challenge("a");
        let result = s.verify_unlock("a", |challenge| {
            assert_eq!(first, challenge);
            s.grant_changed("a");
            Ok(())
        });
        assert!(result.is_err());
        assert!(!s.is_unlocked("a"));
        s.issue_challenge("a");
        let result = s.verify_unlock("a", |_| {
            s.issue_challenge("a");
            Ok(())
        });
        assert!(result.is_err());
        assert!(s.verify_unlock("a", |_| Ok(())).is_ok());
        assert!(s.verify_unlock("a", |_| Ok(())).is_err());
    }
}
