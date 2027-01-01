//! Constraints shared by `loco` startup, pairing and the auth lane.
use crate::{Config, state::State};
use anyhow::ensure;
use sudoloco_protocol::{NotificationRules, PeerCapabilities, ScreenshotMode};

pub(crate) mod history;

pub const PHONE: PeerCapabilities = PeerCapabilities {
    can_sudo: true,
    can_stream: false,
    can_terminal: false,
    can_vault: false,
    can_vault_write: false,
};

pub fn rules() -> NotificationRules {
    NotificationRules {
        forward_enabled: false,
        screenshot_mode: ScreenshotMode::Off,
        allow_remote_input: false,
        policy_script: None,
        ..NotificationRules::default()
    }
}

/// A direct host has no Worker URL to supply the WebAuthn origin. Bind it
/// to the exact HTTPS hostname used for registration, on the default port.
pub fn origin(cfg: &Config) -> anyhow::Result<String> {
    ensure!(cfg.worker_url.is_none(), "unset SUDOLOCO_WORKER_URL for direct pairing");
    let rp = &cfg.webauthn_rp_id;
    ensure!(
        rp.len() <= 253 && rp.split('.').all(|label| {
            (1..=63).contains(&label.len())
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        }),
        "set SUDOLOCO_RP_ID to the lowercase HTTPS hostname of the phone app"
    );
    Ok(format!("https://{rp}"))
}

/// Never silently discard an existing policy or adopt a full-build pairing.
pub fn check_state(state: &State) -> anyhow::Result<()> {
    ensure!(
        state.paired_peers.len() <= 1
            && state.paired_peers.iter().all(|p| p.capabilities == PHONE)
            && state.rules == rules(),
        "incompatible host state; use a fresh, isolated alpha data directory"
    );
    Ok(())
}

pub fn check_enrollment(state: &State) -> anyhow::Result<()> {
    check_state(state)?;
    ensure!(state.paired_peers.is_empty(), "revoke the paired phone before pairing another");
    Ok(())
}

/// Serialize startup and reset with each other, including the interval before
/// a daemon has bound its sockets. The process keeps the first file open.
/// The second guards only the short state transaction, like CLI toggles.
pub fn lock_start(cfg: &Config) -> anyhow::Result<(std::fs::File, std::fs::File)> {
    use std::os::unix::fs::OpenOptionsExt;
    let path = cfg.state_path();
    let state = crate::state_lock(&path)?;
    let owner = std::fs::OpenOptions::new().create(true).append(true).mode(0o600)
        .open(path.with_file_name("daemon.lock"))?;
    owner.try_lock().map_err(|_| anyhow::anyhow!("alpha host session already in use"))?;
    Ok((owner, state))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn alpha_pins_the_phone_origin_and_rejects_worker_configuration() {
        let mut cfg = Config {
            pam_socket: "pam.sock".into(),
            agent_socket: "agent.sock".into(),
            data_dir: "test".into(),
            worker_url: None,
            webauthn_rp_id: "phone.example.org".into(),
            hostname_override: None,
            disarmed: false,
        };
        let ctx = crate::Ctx::new(&cfg, State::new("test").unwrap()).unwrap();
        assert_eq!(ctx.expected_origin.as_deref(), Some("https://phone.example.org"));
        assert!(ctx.worker.is_none());
        cfg.worker_url = Some("https://example.org".into());
        assert!(crate::Ctx::new(&cfg, State::new("test").unwrap()).is_err());
        cfg.worker_url = None;
        for invalid in ["", "https://host", "a..b", "a:80", "host/path", "a.b.", "-host", "a@b"] {
            cfg.webauthn_rp_id = invalid.into();
            assert!(origin(&cfg).is_err());
        }
    }

    #[test]
    fn alpha_does_not_adopt_development_rules_or_privileges() {
        let mut st = State::new("test").unwrap();
        assert!(check_enrollment(&st).is_ok());
        st.rules.policy_script = Some("return 'deny'".into());
        assert!(check_state(&st).is_err());
        st.rules = rules();
        st.upsert_peer(crate::state::PairedPeer {
            peer_node_id: "aa".repeat(32),
            device_name: "phone".into(),
            webauthn_cred_id: None,
            webauthn_pubkey_b64: None,
            capabilities: PeerCapabilities::default(),
        });
        assert!(check_state(&st).is_err());
        st.paired_peers[0].capabilities = PHONE;
        assert!(check_state(&st).is_ok());
        assert!(check_enrollment(&st).is_err());
        st.paired_peers.push(st.paired_peers[0].clone());
        assert!(check_state(&st).is_err());
    }
}
