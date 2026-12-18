//! Pairing token generation and terminal output (QR + URL + JSON) for the
//! `pair` subcommand.
//!
//! The QR payload contains bootstrap material: worker URL, host NodeID, host
//! audit pubkey, the one-time bearer pairing token and the WebAuthn rp id. The
//! E2EE key is NEVER in the QR — it travels exclusively
//! inside the TLS-encrypted iroh `PairAck` only after the device presents the
//! pairing token and the host user confirms its exact peer/passkey fingerprint
//! on the controlling terminal.

use std::io::{BufRead, BufReader, Write};

use anyhow::{Context as _, anyhow};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use rand::Rng;
use sha2::{Digest, Sha256};
use sudoloco_protocol::pairing_fingerprint;

/// Canonical, printable identity of the peer and passkey awaiting first-trust
/// authorization. Only fixed-size hashes and the authenticated NodeID are
/// displayed, so untrusted pairing fields cannot inject terminal controls.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PairingConfirmation {
    pub peer_node_id: String,
    pub credential_id_sha256: String,
    pub public_key_sha256: String,
    pub fingerprint: String,
}

pub fn pairing_confirmation(
    peer_node_id: &str,
    credential_id: &str,
    public_key_xy: &[u8],
) -> PairingConfirmation {
    PairingConfirmation {
        peer_node_id: peer_node_id.to_string(),
        credential_id_sha256: crate::hex_encode(&Sha256::digest(credential_id.as_bytes())),
        public_key_sha256: crate::hex_encode(&Sha256::digest(public_key_xy)),
        fingerprint: pairing_fingerprint(peer_node_id, credential_id, public_key_xy),
    }
}

/// Require an independent confirmation on the host's controlling terminal,
/// or on Unix when running as a background service without a TTY with
/// `SUDOLOCO_GUI_CONFIRM=1`, via the GUI confirmation file handshake (or on
/// macOS, a native local confirmation dialog). Fails closed if neither is
/// available.
pub fn confirm_pairing_on_tty(candidate: &PairingConfirmation) -> anyhow::Result<bool> {
    #[cfg(unix)]
    if std::env::var("SUDOLOCO_GUI_CONFIRM").as_deref() == Ok("1") {
        let gui_dir = std::env::var("SUDOLOCO_GUI_DIR")
            .ok()
            .filter(|d| !d.is_empty())
            .or_else(|| {
                std::env::var("SUDOLOCO_DATA_DIR")
                    .ok()
                    .filter(|d| !d.is_empty())
            });
        if let Some(dir) = gui_dir {
            return confirm_pairing_via_gui_file(candidate, std::path::Path::new(&dir));
        }
        #[cfg(target_os = "macos")]
        return confirm_pairing_on_macos_dialog(candidate);
    }

    let tty_result = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open("/dev/tty");

    let mut tty = match tty_result {
        Ok(tty) => tty,
        Err(_tty_err) => {
            #[cfg(target_os = "macos")]
            {
                return confirm_pairing_on_macos_dialog(candidate);
            }
            #[cfg(not(target_os = "macos"))]
            {
                return Err(_tty_err).context("opening controlling terminal for pairing confirmation");
            }
        }
    };

    writeln!(tty, "\n=== sudoloco pairing confirmation required ===")?;
    writeln!(
        tty,
        "peer NodeID              : {}",
        candidate.peer_node_id
    )?;
    writeln!(
        tty,
        "credential id SHA-256    : {}",
        candidate.credential_id_sha256
    )?;
    writeln!(
        tty,
        "credential key SHA-256   : {}",
        candidate.public_key_sha256
    )?;
    writeln!(
        tty,
        "pairing fingerprint      : {}",
        candidate.fingerprint
    )?;
    writeln!(
        tty,
        "Compare the full pairing fingerprint with your independently trusted device client."
    )?;
    write!(tty, "Type the full fingerprint to authorize this peer: ")?;
    tty.flush()?;

    let mut entered = String::new();
    BufReader::new(tty.try_clone()?).read_line(&mut entered)?;
    Ok(entered.trim() == candidate.fingerprint)
}

#[cfg(unix)]
fn confirm_pairing_via_gui_file(
    candidate: &PairingConfirmation,
    data_dir: &std::path::Path,
) -> anyhow::Result<bool> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;

    let _ = std::fs::create_dir_all(data_dir);
    let req_path = data_dir.join("pending_pair.json");
    let dec_path = data_dir.join("pending_pair_decision.json");
    let _ = std::fs::remove_file(&dec_path);

    let payload = serde_json::json!({
        "peer_node_id": candidate.peer_node_id,
        "fingerprint": candidate.fingerprint,
        "public_key_sha256": candidate.public_key_sha256,
    });
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .mode(0o600)
        .open(&req_path)
        .context("writing pending_pair.json for GUI confirmation")?;
    f.write_all(payload.to_string().as_bytes())?;
    drop(f);

    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(55);
    let mut approved = false;
    while std::time::Instant::now() < deadline {
        if let Ok(raw) = std::fs::read_to_string(&dec_path) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                if val["fingerprint"].as_str() == Some(candidate.fingerprint.as_str()) {
                    approved = val["approved"].as_bool() == Some(true);
                    break;
                }
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(120));
    }

    let _ = std::fs::remove_file(&req_path);
    let _ = std::fs::remove_file(&dec_path);
    Ok(approved)
}

#[cfg(target_os = "macos")]
fn confirm_pairing_on_macos_dialog(candidate: &PairingConfirmation) -> anyhow::Result<bool> {
    let message = format!(
        "A device just scanned your SudoLoco QR code and is requesting to pair with this Mac.\n\nDevice ID: {}…\nFingerprint: {}…\n\nApprove only if you just scanned this on your phone.",
        &candidate.peer_node_id[..candidate.peer_node_id.len().min(12)],
        &candidate.fingerprint[..candidate.fingerprint.len().min(12)],
    );
    let output = std::process::Command::new("/usr/bin/osascript")
        .arg("-e")
        .arg("on run argv\nset msg to item 1 of argv\ntell application \"System Events\" to activate\nset res to display dialog msg with title \"SudoLoco Pairing Confirmation\" buttons {\"Reject\", \"Authorize Device\"} default button \"Authorize Device\" cancel button \"Reject\" giving up after 55\nif gave up of res then return \"timeout\"\nreturn button returned of res\nend run")
        .arg("--")
        .arg(&message)
        .output()
        .context("launching macOS pairing confirmation dialog")?;
    if !output.status.success() {
        return Ok(false);
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim() == "Authorize Device")
}

/// Everything a device needs to pair with this host.
#[derive(Debug, Clone)]
pub struct PairingInfo {
    pub host_id: String,
    pub hostname: String,
    pub worker_url: Option<String>,
    /// iroh NodeID (64 lowercase hex chars).
    pub iroh_node_id: String,
    /// Host Ed25519 audit-signing public key (base64) — also used as the
    /// `sender_pubkey` in E2EE envelopes.
    pub host_pubkey_b64: String,
    pub pairing_token: String,
    /// WebAuthn Relying Party id the PWA must use when creating its passkey.
    pub webauthn_rp_id: String,
}

/// Generate a fresh 32-byte pairing token.
pub fn new_pairing_token() -> String {
    let mut rng = rand::thread_rng();
    let mut token = [0u8; 32];
    rng.fill(&mut token);
    B64.encode(token)
}

/// The canonical pairing document (also embedded in the QR when no worker URL
/// is configured).
pub fn pairing_json(info: &PairingInfo) -> serde_json::Value {
    serde_json::json!({
        "v": 1,
        "host_id": info.host_id,
        "hostname": info.hostname,
        "worker_url": info.worker_url.clone().unwrap_or_default(),
        "iroh_node_id": info.iroh_node_id,
        "host_pubkey_b64": info.host_pubkey_b64,
        "pairing_token": info.pairing_token,
        "rp_id": info.webauthn_rp_id,
    })
}

/// PWA pairing URL when a Worker serves the UI: `<worker>/#/pair?...`.
/// The PWA reads these params, dials the pinned NodeID over iroh and sends
/// `PairComplete`.
pub fn pairing_url(info: &PairingInfo) -> Option<String> {
    let worker = info.worker_url.as_ref()?;
    Some(format!(
        "{}/#/pair?node={}&pub={}&token={}&rp={}",
        worker.trim_end_matches('/'),
        info.iroh_node_id,
        b64url_param(&info.host_pubkey_b64),
        b64url_param(&info.pairing_token),
        percent_encode(&info.webauthn_rp_id),
    ))
}

/// What goes into the QR: the URL when there is one, else the compact JSON.
pub fn qr_payload(info: &PairingInfo) -> String {
    match pairing_url(info) {
        Some(url) => url,
        None => serde_json::to_string(&pairing_json(info)).unwrap_or_default(),
    }
}

/// Render the payload as a scannable terminal QR (unicode block glyphs).
pub fn render_qr(payload: &str) -> anyhow::Result<String> {
    let code = qrcode::QrCode::new(payload.as_bytes())
        .map_err(|e| anyhow!("qr encode: {e}"))?;
    let text = code
        .render::<char>()
        .quiet_zone(true)
        .module_dimensions(2, 1)
        .build();
    Ok(text)
}

pub mod card;

/// Render a private, scannable pairing card.
pub fn render_qr_png(payload: &str, path: &std::path::Path) -> anyhow::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
        std::fs::create_dir_all(parent)?;
    }
    let bytes = card::png(payload)?;
    std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600)
        .open(path)?.write_all(&bytes)?;
    Ok(())
}

/// Structured JSON output for `loco qr --json`.
pub fn qr_output_json(
    info: &PairingInfo,
    png_path: Option<&std::path::Path>,
) -> serde_json::Value {
    serde_json::json!({
        "host_id": info.host_id,
        "hostname": info.hostname,
        "worker_url": info.worker_url,
        "iroh_node_id": info.iroh_node_id,
        "host_pubkey_b64": info.host_pubkey_b64,
        "pairing_token": info.pairing_token,
        "webauthn_rp_id": info.webauthn_rp_id,
        "pairing_url": pairing_url(info),
        "pairing_json": pairing_json(info),
        "qr_payload": qr_payload(info),
        "png_path": png_path.map(|p| p.display().to_string()),
    })
}

/// Human-facing pairing banner.
pub fn format_pairing_output(info: &PairingInfo) -> String {
    let mut out = String::new();
    out.push_str("\n=== sudoloco pairing ===\n");
    out.push_str(&format!(
        "host            : {} ({})\n",
        info.hostname, info.host_id
    ));
    out.push_str(&format!(
        "worker_url      : {}\n",
        info.worker_url.clone().unwrap_or_else(|| "(not configured)".into())
    ));
    out.push_str(&format!("iroh_node_id    : {}\n", info.iroh_node_id));
    out.push_str(&format!("host_pubkey_b64 : {}\n", info.host_pubkey_b64));
    out.push_str(&format!("pairing_token   : {}\n", info.pairing_token));
    out.push_str(&format!("webauthn_rp_id  : {}\n", info.webauthn_rp_id));
    if let Some(url) = pairing_url(info) {
        out.push_str(&format!("\npairing URL:\n  {url}\n"));
    }
    out.push_str(&format!(
        "\npairing JSON:\n  {}\n",
        serde_json::to_string(&pairing_json(info)).unwrap_or_default()
    ));
    if let Ok(qr) = card::terminal(&qr_payload(info)) {
        out.push_str("\nScan with your device:\n\n");
        out.push_str(&qr);
        out.push('\n');
    }
    out
}

fn b64url_param(value: &str) -> String {
    value
        .trim_end_matches('=')
        .replace('+', "-")
        .replace('/', "_")
}

fn percent_encode(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char);
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(worker: Option<&str>) -> PairingInfo {
        PairingInfo {
            host_id: "0123456789abcdef".into(),
            hostname: "semac".into(),
            worker_url: worker.map(|w| w.to_string()),
            iroh_node_id: "ab".repeat(32),
            host_pubkey_b64: "aG9zdC1wdWJsaWMta2V5".into(),
            pairing_token: new_pairing_token(),
            webauthn_rp_id: "sudoloco.example.workers.dev".into(),
        }
    }

    #[test]
    fn tokens_are_long_unique_and_b64() {
        let a = new_pairing_token();
        let b = new_pairing_token();
        assert_ne!(a, b);
        assert_eq!(B64.decode(&a).unwrap().len(), 32);
        assert!(a.len() >= 40);
    }

    #[test]
    fn confirmation_fingerprint_covers_peer_and_canonical_passkey() {
        let peer = "ab".repeat(32);
        let confirmation = pairing_confirmation(&peer, "cred-1", &[4u8; 64]);

        assert_eq!(confirmation.peer_node_id, peer);
        assert_eq!(confirmation.credential_id_sha256.len(), 64);
        assert_eq!(confirmation.public_key_sha256.len(), 64);
        assert_eq!(confirmation.fingerprint.len(), 64);
        assert_ne!(
            confirmation.fingerprint,
            pairing_confirmation(&"cd".repeat(32), "cred-1", &[4u8; 64]).fingerprint
        );
    }

    #[test]
    fn pairing_json_has_all_public_material() {
        let info = sample(Some("https://w.example"));
        let json = pairing_json(&info);
        assert_eq!(json["iroh_node_id"], "ab".repeat(32));
        assert_eq!(json["host_pubkey_b64"], "aG9zdC1wdWJsaWMta2V5");
        assert_eq!(json["pairing_token"], info.pairing_token);
        assert_eq!(json["worker_url"], "https://w.example");
        assert_eq!(json["rp_id"], "sudoloco.example.workers.dev");
        // No secrets beyond the intended pairing token appear.
        assert!(json.get("e2ee_key_b64").is_none());
    }

    #[test]
    fn url_embeds_public_params_when_worker_set() {
        let info = sample(Some("https://w.example/"));
        let url = pairing_url(&info).unwrap();
        assert!(url.starts_with("https://w.example/#/pair?"));
        assert!(url.contains(&format!("node={}", "ab".repeat(32))));
        // pub/token travel in URL-safe unpadded base64 inside the query
        assert!(url.contains("pub=aG9zdC1wdWJsaWMta2V5"));
        let url_safe_token = info
            .pairing_token
            .trim_end_matches('=')
            .replace('+', "-")
            .replace('/', "_");
        assert!(url.contains(&format!("token={url_safe_token}")));
        assert!(url.contains("rp=sudoloco.example.workers.dev"));
    }

    #[test]
    fn no_worker_means_json_qr_and_no_url() {
        let info = sample(None);
        assert!(pairing_url(&info).is_none());
        let payload = qr_payload(&info);
        let parsed: serde_json::Value = serde_json::from_str(&payload).unwrap();
        assert_eq!(parsed["iroh_node_id"], "ab".repeat(32));
    }

    #[test]
    fn qr_renders_terminal_block_art() {
        let info = sample(Some("https://w.example"));
        let qr = render_qr(&qr_payload(&info)).unwrap();
        assert!(!qr.is_empty());
        // multi-line grid of block characters + quiet zone spaces
        assert!(qr.lines().count() > 10);
        assert!(qr.chars().any(|c| c == '\u{2588}' || c == '#'));
    }

    #[test]
    fn banner_mentions_every_field() {
        let info = sample(None);
        let banner = format_pairing_output(&info);
        assert!(banner.contains("iroh_node_id"));
        assert!(banner.contains(&info.pairing_token));
        assert!(banner.contains("host_pubkey_b64"));
        assert!(banner.contains("webauthn_rp_id"));
        assert!(banner.contains("not configured"));
    }
}
