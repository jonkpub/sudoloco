//! Pairing token generation and terminal output (QR + URL + JSON) for the
//! `pair` subcommand.
//!
//! The QR payload contains bootstrap material: worker URL, host NodeID, host
//! audit pubkey, the one-time bearer pairing token and the WebAuthn rp id. The
//! E2EE key is NEVER in the QR — it travels exclusively
//! inside the TLS-encrypted iroh `PairAck` only after the device presents the
//! pairing token and the host user confirms its exact peer/passkey fingerprint
//! on the controlling terminal.

use std::io::Write;
#[cfg(not(feature = "alpha"))]
use std::io::{BufRead, BufReader};

use anyhow::{Context as _, anyhow};
use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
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
    confirm_while_waiting(candidate, || true)
}

pub(crate) fn confirm_while_waiting(
    candidate: &PairingConfirmation,
    _waiting: impl Fn() -> bool,
) -> anyhow::Result<bool> {
    #[cfg(feature = "alpha")]
    static PROMPT: std::sync::Mutex<()> = std::sync::Mutex::new(());
    #[cfg(feature = "alpha")]
    let _exclusive = PROMPT.try_lock().map_err(|_| anyhow!("pairing confirmation already in progress"))?;
    #[cfg(feature = "alpha")]
    if !_waiting() { return Ok(false); }
    #[cfg(all(unix, not(feature = "alpha")))]
    if std::env::var("SUDOLOCO_GUI_CONFIRM").as_deref() == Ok("1") {
        let gui_dir = resolve_gui_dir_from_env(
            std::env::var("SUDOLOCO_GUI_DIR").ok().as_deref(),
            std::env::var("SUDOLOCO_DATA_DIR").ok().as_deref(),
        );
        if let Some(dir) = gui_dir {
            let agent_uid =
                configured_agent_uid_from_env(std::env::var("SUDOLOCO_AGENT_UID").ok().as_deref())?;
            return confirm_pairing_via_gui_file(
                candidate,
                &dir,
                agent_uid,
                std::time::Duration::from_secs(55),
            );
        }
        #[cfg(target_os = "macos")]
        return confirm_pairing_on_macos_dialog(candidate);
    }

    let mut options = std::fs::OpenOptions::new();
    #[cfg(feature = "alpha")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NONBLOCK);
    }
    let tty_result = options.read(true).write(true).open("/dev/tty");

    let mut tty = match tty_result {
        Ok(tty) => tty,
        Err(_tty_err) => {
            #[cfg(all(target_os = "macos", not(feature = "alpha")))]
            {
                return confirm_pairing_on_macos_dialog(candidate);
            }
            #[cfg(any(not(target_os = "macos"), feature = "alpha"))]
            {
                return Err(_tty_err)
                    .context("opening controlling terminal for pairing confirmation");
            }
        }
    };

    writeln!(tty, "\n=== sudoloco pairing confirmation required ===")?;
    writeln!(tty, "peer NodeID              : {}", candidate.peer_node_id)?;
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
    writeln!(tty, "pairing fingerprint      : {}", candidate.fingerprint)?;
    writeln!(
        tty,
        "Compare the full pairing fingerprint with your independently trusted device client."
    )?;
    #[cfg(feature = "alpha")]
    writeln!(tty, "Enter all 64 lowercase hex characters within 50 seconds. Press Enter alone to cancel.")?;
    write!(tty, "Type the full fingerprint to authorize this peer: ")?;
    tty.flush()?;

    #[cfg(feature = "alpha")]
    {
        read_fingerprint(&mut tty, &candidate.fingerprint, std::time::Duration::from_secs(50), _waiting)
    }
    #[cfg(not(feature = "alpha"))]
    {
        let mut entered = String::new();
        BufReader::new(tty.try_clone()?).read_line(&mut entered)?;
        Ok(entered.trim() == candidate.fingerprint)
    }
}

#[cfg(feature = "alpha")]
fn read_fingerprint(
    tty: &mut impl std::io::Read,
    expected: &str,
    timeout: std::time::Duration,
    waiting: impl Fn() -> bool,
) -> anyhow::Result<bool> {
    // The controlling terminal is opened in nonblocking mode. Bound the
    // wait and input length, and require the complete line before enrollment.
    let deadline = std::time::Instant::now() + timeout;
    let mut line = Vec::with_capacity(expected.len());
    let mut buf = [0u8; 128];
    while waiting() && std::time::Instant::now() < deadline {
        match tty.read(&mut buf) {
            Ok(0) => return Ok(false),
            Ok(n) => {
                for (i, byte) in buf[..n].iter().enumerate() {
                    if *byte == b'\n' {
                        return Ok(i + 1 == n && waiting() && std::time::Instant::now() < deadline
                            && line == expected.as_bytes());
                    }
                    if !byte.is_ascii_hexdigit() || line.len() == expected.len() {
                        return Ok(false);
                    }
                    line.push(*byte);
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            Err(e) => return Err(e.into()),
        }
    }
    Ok(false)
}

#[cfg(all(unix, any(test, not(feature = "alpha"))))]
fn resolve_gui_dir_from_env(
    gui_dir: Option<&str>,
    data_dir: Option<&str>,
) -> Option<std::path::PathBuf> {
    gui_dir
        .map(str::trim)
        .filter(|d| !d.is_empty())
        .or_else(|| data_dir.map(str::trim).filter(|d| !d.is_empty()))
        .map(std::path::PathBuf::from)
}

#[cfg(all(unix, any(test, not(feature = "alpha"))))]
fn configured_agent_uid_from_env(raw: Option<&str>) -> anyhow::Result<Option<u32>> {
    let Some(raw) = raw else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let uid = trimmed
        .parse::<u32>()
        .map_err(|_| anyhow!("SUDOLOCO_AGENT_UID must be a numeric UID, got {raw:?}"))?;
    Ok(Some(uid))
}

#[cfg(all(unix, any(test, not(feature = "alpha"))))]
fn o_nofollow_flag() -> i32 {
    libc::O_NOFOLLOW
}

#[cfg(all(unix, any(test, not(feature = "alpha"))))]
fn o_nonblock_flag() -> i32 {
    libc::O_NONBLOCK
}

#[cfg(all(unix, any(test, not(feature = "alpha"))))]
fn warn_untrusted_decision(err: &anyhow::Error) {
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};
    static LAST_WARN_MS: AtomicU64 = AtomicU64::new(0);
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let last = LAST_WARN_MS.load(Ordering::Relaxed);
    if now.saturating_sub(last) >= 1_000 {
        LAST_WARN_MS.store(now, Ordering::Relaxed);
        tracing::warn!("ignoring untrusted pending_pair_decision.json: {err:#}");
    }
}

#[cfg(all(unix, any(test, not(feature = "alpha"))))]
fn open_regular_nofollow(path: &std::path::Path) -> std::io::Result<std::fs::File> {
    use std::os::unix::fs::OpenOptionsExt;

    if std::fs::symlink_metadata(path)?.file_type().is_symlink() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "refusing symlink",
        ));
    }
    let mut opts = std::fs::OpenOptions::new();
    opts.read(true);
    opts.custom_flags(o_nofollow_flag() | o_nonblock_flag());
    opts.open(path)
}

#[cfg(all(unix, any(test, not(feature = "alpha"))))]
fn read_verified_pair_decision(
    dec_path: &std::path::Path,
    allowed_uids: &[u32],
    expected_fingerprint: &str,
) -> anyhow::Result<Option<bool>> {
    use std::io::Read;
    use std::os::unix::fs::MetadataExt;

    let file = match open_regular_nofollow(dec_path) {
        Ok(file) => file,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => {
            return Err(err).context("opening pending_pair_decision.json with O_NOFOLLOW");
        }
    };
    let meta = file
        .metadata()
        .context("inspecting pending_pair_decision.json metadata")?;
    if !meta.file_type().is_file() {
        anyhow::bail!("pending_pair_decision.json is not a regular file");
    }
    if !allowed_uids.contains(&meta.uid()) {
        anyhow::bail!(
            "pending_pair_decision.json owned by uid {}, expected one of {:?}",
            meta.uid(),
            allowed_uids
        );
    }
    let mut raw = String::new();
    file.take(8192)
        .read_to_string(&mut raw)
        .context("reading pending_pair_decision.json")?;
    let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return Ok(None);
    };
    if val["fingerprint"].as_str() == Some(expected_fingerprint) {
        return Ok(Some(val["approved"].as_bool() == Some(true)));
    }
    Ok(None)
}

#[cfg(all(unix, any(test, not(feature = "alpha"))))]
fn confirm_pairing_via_gui_file(
    candidate: &PairingConfirmation,
    gui_dir: &std::path::Path,
    agent_uid: Option<u32>,
    timeout: std::time::Duration,
) -> anyhow::Result<bool> {
    use std::io::Write;
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt, fchown};

    let dedicated = std::env::var("SUDOLOCO_GUI_DIR")
        .ok()
        .map(|d| d.trim().to_string())
        .filter(|d| !d.is_empty())
        .is_some_and(|d| std::path::Path::new(&d) == gui_dir);
    prepare_gui_dir(gui_dir, dedicated, agent_uid)?;
    let lock_file = open_pairing_lock(gui_dir, dedicated)?;
    let lock_rc = unsafe {
        libc::flock(
            std::os::unix::io::AsRawFd::as_raw_fd(&lock_file),
            libc::LOCK_EX | libc::LOCK_NB,
        )
    };
    if lock_rc != 0 {
        anyhow::bail!("pairing confirmation already in progress");
    }
    let req_path = gui_dir.join("pending_pair.json");
    let dec_path = gui_dir.join("pending_pair_decision.json");
    // The exclusive lock means any leftover handshake files are from a crashed
    // previous attempt, not a live concurrent confirmation.
    remove_handshake_file(&req_path)?;
    remove_handshake_file(&dec_path)?;

    let payload = serde_json::json!({
        "peer_node_id": candidate.peer_node_id,
        "fingerprint": candidate.fingerprint,
        "public_key_sha256": candidate.public_key_sha256,
    });
    let mut f = std::fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(&req_path)
        .context("writing pending_pair.json for GUI confirmation")?;
    f.write_all(payload.to_string().as_bytes())?;
    f.flush()?;

    let current_uid = f
        .metadata()
        .context("reading pending_pair.json metadata")?
        .uid();
    if current_uid == 0 {
        if let Some(uid) = agent_uid.filter(|&uid| uid != 0) {
            fchown(&f, Some(uid), None)
                .context("setting pending_pair.json owner to SUDOLOCO_AGENT_UID")?;
            f.set_permissions(std::fs::Permissions::from_mode(0o640))
                .context("setting pending_pair.json mode 0640")?;
        }
    } else if agent_uid.is_some_and(|uid| uid != current_uid) {
        f.set_permissions(std::fs::Permissions::from_mode(0o640))
            .context("setting pending_pair.json mode 0640")?;
    }
    drop(f);

    let mut allowed_decision_uids = vec![current_uid];
    allowed_decision_uids.extend(agent_uid);
    let deadline = std::time::Instant::now() + timeout;
    let mut approved = false;
    while std::time::Instant::now() < deadline {
        match read_verified_pair_decision(&dec_path, &allowed_decision_uids, &candidate.fingerprint)
        {
            Ok(Some(decision)) => {
                approved = decision;
                break;
            }
            Ok(None) => {}
            Err(err) => {
                warn_untrusted_decision(&err);
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }

    let _ = std::fs::remove_file(&req_path);
    let _ = std::fs::remove_file(&dec_path);
    drop(lock_file);
    Ok(approved)
}

#[cfg(all(unix, any(test, not(feature = "alpha"))))]
fn prepare_gui_dir(
    gui_dir: &std::path::Path,
    dedicated: bool,
    agent_uid: Option<u32>,
) -> anyhow::Result<()> {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};

    match std::fs::symlink_metadata(gui_dir) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                anyhow::bail!("GUI confirmation directory must not be a symlink");
            }
            if !meta.is_dir() {
                anyhow::bail!("GUI confirmation path is not a directory");
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            std::fs::create_dir_all(gui_dir).context("creating GUI confirmation directory")?;
        }
        Err(err) => return Err(err).context("inspecting GUI confirmation directory"),
    }
    let meta =
        std::fs::symlink_metadata(gui_dir).context("re-inspecting GUI confirmation directory")?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        anyhow::bail!("GUI confirmation directory must be a real directory");
    }
    if dedicated && meta.uid() == 0 {
        // Root-owned sticky directory, group-writable by the desktop user so
        // the widget can create pending_pair_decision.json. Sticky bit stops
        // the desktop user from replacing root-owned handshake files.
        // Never apply this to SUDOLOCO_DATA_DIR.
        let gid = agent_uid.and_then(primary_gid_for_uid);
        std::os::unix::fs::chown(gui_dir, Some(0), gid)
            .context("setting dedicated GUI directory owner root:agent-gid")?;
        std::fs::set_permissions(gui_dir, std::fs::Permissions::from_mode(0o1770))
            .context("setting dedicated GUI directory mode 1770")?;
    }
    Ok(())
}

#[cfg(all(unix, any(test, not(feature = "alpha"))))]
fn primary_gid_for_uid(uid: u32) -> Option<u32> {
    let pw = unsafe { libc::getpwuid(uid) };
    if pw.is_null() {
        None
    } else {
        Some(unsafe { (*pw).pw_gid })
    }
}

#[cfg(all(unix, any(test, not(feature = "alpha"))))]
fn pairing_lock_path(gui_dir: &std::path::Path, dedicated: bool) -> std::path::PathBuf {
    if dedicated {
        gui_dir
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
            .unwrap_or(gui_dir)
            .join(".sudoloco-pairing.lock")
    } else {
        gui_dir.join(".pairing.lock")
    }
}

#[cfg(all(unix, any(test, not(feature = "alpha"))))]
fn open_pairing_lock(gui_dir: &std::path::Path, dedicated: bool) -> anyhow::Result<std::fs::File> {
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt};

    let uid = unsafe { libc::geteuid() };
    let lock_path = pairing_lock_path(gui_dir, dedicated);
    if let Some(parent) = lock_path.parent() {
        let meta = std::fs::symlink_metadata(parent)
            .with_context(|| format!("inspecting pairing lock directory {}", parent.display()))?;
        if meta.file_type().is_symlink() || !meta.is_dir() {
            anyhow::bail!("pairing lock directory must be a real directory");
        }
        if meta.uid() != uid || meta.mode() & 0o022 != 0 {
            anyhow::bail!("pairing lock directory must be writable only by the daemon");
        }
    }
    if let Ok(meta) = std::fs::symlink_metadata(&lock_path) {
        if meta.file_type().is_symlink() || !meta.file_type().is_file() {
            anyhow::bail!("pairing lock must be a regular file");
        }
    }
    let file = std::fs::OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(&lock_path)
        .context("opening pairing lock")?;
    let meta = file.metadata().context("inspecting pairing lock")?;
    if !meta.file_type().is_file() {
        anyhow::bail!("pairing lock must be a regular file");
    }
    if meta.uid() != uid || meta.nlink() != 1 || meta.mode() & 0o077 != 0 {
        anyhow::bail!("pairing lock must be private to the daemon");
    }
    Ok(file)
}

#[cfg(all(unix, any(test, not(feature = "alpha"))))]
fn remove_handshake_file(path: &std::path::Path) -> anyhow::Result<()> {
    match std::fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() || meta.file_type().is_file() => {
            std::fs::remove_file(path)
                .with_context(|| format!("removing stale {}", path.display()))?;
            Ok(())
        }
        Ok(_) => anyhow::bail!("{} is not a regular handshake file", path.display()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err).with_context(|| format!("inspecting {}", path.display())),
    }
}

#[cfg(all(target_os = "macos", not(feature = "alpha")))]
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
    let mut data = serde_json::json!({
        "v": 1,
        "host_id": info.host_id,
        "hostname": info.hostname,
        "worker_url": info.worker_url.clone().unwrap_or_default(),
        "iroh_node_id": info.iroh_node_id,
        "host_pubkey_b64": info.host_pubkey_b64,
        "pairing_token": info.pairing_token,
        "rp_id": info.webauthn_rp_id,
    });
    if cfg!(feature = "alpha") {
        data["profile"] = sudoloco_protocol::ALPHA_PROFILE.into();
    }
    data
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
    let code = qrcode::QrCode::new(payload.as_bytes()).map_err(|e| anyhow!("qr encode: {e}"))?;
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
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).mode(0o600);
    #[cfg(feature = "alpha")]
    opts.create_new(true);
    #[cfg(not(feature = "alpha"))]
    opts.create(true).truncate(true);
    opts.open(path)?.write_all(&bytes)?;
    Ok(())
}

/// Structured JSON output for `loco qr --json`.
pub fn qr_output_json(info: &PairingInfo, png_path: Option<&std::path::Path>) -> serde_json::Value {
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
    #[cfg(feature = "alpha")]
    out.push_str("Alpha: private code valid for five minutes. Compare the complete host NodeID.\n");
    out.push_str(&format!(
        "host            : {} ({})\n",
        info.hostname, info.host_id
    ));
    out.push_str(&format!(
        "worker_url      : {}\n",
        info.worker_url
            .clone()
            .unwrap_or_else(|| "(not configured)".into())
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

    #[cfg(feature = "alpha")]
    #[test]
    fn alpha_confirmation_needs_one_complete_exact_line_before_timeout() {
        use std::time::Duration;
        let prompt = |s: &str| read_fingerprint(&mut s.as_bytes(), "ab01", Duration::from_secs(1), || true).unwrap();
        assert!(prompt("ab01\n"));
        for invalid in ["", "ab01", "ab0\n", "ab02\n", "ab01a\n", "ab 01\n", "AB01\n", "ab01\nextra"] {
            assert!(!prompt(invalid));
        }
        assert!(!read_fingerprint(&mut &b"ab01\n"[..], "ab01", Duration::ZERO, || true).unwrap());
        assert!(!read_fingerprint(&mut &b"ab01\n"[..], "ab01", Duration::from_secs(1), || false).unwrap());
    }

    #[cfg(feature = "alpha")]
    #[test]
    fn alpha_prompt_stops_when_the_phone_disconnects_while_waiting() {
        use std::os::unix::net::UnixStream;
        let (mut reader, _writer) = UnixStream::pair().unwrap();
        reader.set_nonblocking(true).unwrap();
        let calls = std::cell::Cell::new(0);
        let accepted = read_fingerprint(&mut reader, "ab01", std::time::Duration::from_secs(1), || {
            calls.set(calls.get() + 1);
            calls.get() == 1
        }).unwrap();
        assert!(!accepted);
        assert_eq!(calls.get(), 2);
    }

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

    #[cfg(unix)]
    fn gui_tmp(tag: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!(
            "sudoloco-gui-{tag}-{}-{}",
            std::process::id(),
            new_pairing_token().chars().take(8).collect::<String>()
        ));
        std::fs::create_dir_all(&d).unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&d, std::fs::Permissions::from_mode(0o700)).unwrap();
        d
    }

    #[cfg(unix)]
    #[test]
    fn decision_requires_regular_file_owned_by_allowed_uid() {
        use std::os::unix::fs::MetadataExt;
        let d = gui_tmp("dec");
        let p = d.join("pending_pair_decision.json");
        std::fs::write(&p, r#"{"fingerprint":"fp","approved":true}"#).unwrap();
        let me = std::fs::metadata(&p).unwrap().uid();
        assert_eq!(
            read_verified_pair_decision(&p, &[me], "fp").unwrap(),
            Some(true)
        );
        assert_eq!(
            read_verified_pair_decision(&p, &[me], "other").unwrap(),
            None
        );
        assert!(read_verified_pair_decision(&p, &[me.wrapping_add(1)], "fp").is_err());
        std::fs::write(&p, r#"{"fingerprint":"fp","approved":false}"#).unwrap();
        assert_eq!(
            read_verified_pair_decision(&p, &[me], "fp").unwrap(),
            Some(false)
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    #[cfg(unix)]
    #[test]
    fn decision_symlink_is_rejected() {
        use std::os::unix::fs::MetadataExt;
        let d = gui_tmp("sym");
        let real = d.join("real.json");
        std::fs::write(&real, r#"{"fingerprint":"fp","approved":true}"#).unwrap();
        let me = std::fs::metadata(&real).unwrap().uid();
        let link = d.join("pending_pair_decision.json");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        assert!(read_verified_pair_decision(&link, &[me], "fp").is_err());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[cfg(unix)]
    #[test]
    fn gui_dir_and_agent_uid_env_parsing() {
        assert_eq!(
            resolve_gui_dir_from_env(Some(" /g "), Some("/d")).unwrap(),
            std::path::PathBuf::from("/g")
        );
        assert_eq!(
            resolve_gui_dir_from_env(Some(""), Some("/d")).unwrap(),
            std::path::PathBuf::from("/d")
        );
        // Falling back to the data dir is allowed for locating handshake files,
        // but confirm_pairing_via_gui_file never chowns that directory.
        assert!(resolve_gui_dir_from_env(None, None).is_none());
        assert_eq!(
            configured_agent_uid_from_env(Some("1000")).unwrap(),
            Some(1000)
        );
        assert_eq!(configured_agent_uid_from_env(Some("")).unwrap(), None);
        assert!(configured_agent_uid_from_env(Some("bob")).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn gui_file_roundtrip_approve_and_timeout_deny() {
        let d = gui_tmp("rt");
        let c = pairing_confirmation(&"ab".repeat(32), "cred-1", &[4u8; 64]);
        // Pre-seeded decision is removed on start, so with no decision it times out as deny.
        std::fs::write(
            d.join("pending_pair_decision.json"),
            format!(r#"{{"fingerprint":"{}","approved":true}}"#, c.fingerprint),
        )
        .unwrap();
        let ok = confirm_pairing_via_gui_file(&c, &d, None, std::time::Duration::from_millis(300))
            .unwrap();
        assert!(!ok);
        // A responder writing the decision after the request appears approves.
        let dd = d.clone();
        let fp = c.fingerprint.clone();
        let t = std::thread::spawn(move || {
            for _ in 0..100 {
                if dd.join("pending_pair.json").exists() {
                    std::fs::write(
                        dd.join("pending_pair_decision.json"),
                        format!(r#"{{"fingerprint":"{fp}","approved":true}}"#),
                    )
                    .unwrap();
                    return;
                }
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
        });
        let ok =
            confirm_pairing_via_gui_file(&c, &d, None, std::time::Duration::from_secs(5)).unwrap();
        t.join().unwrap();
        assert!(ok);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[cfg(unix)]
    #[test]
    fn gui_dir_symlink_is_rejected() {
        let d = gui_tmp("dirsym");
        let real = d.join("real");
        std::fs::create_dir_all(&real).unwrap();
        let link = d.join("gui");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        let c = pairing_confirmation(&"ab".repeat(32), "cred-1", &[4u8; 64]);
        let err =
            confirm_pairing_via_gui_file(&c, &link, None, std::time::Duration::from_millis(50))
                .unwrap_err();
        assert!(err.to_string().contains("symlink") || err.to_string().contains("real directory"));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[cfg(unix)]
    #[test]
    fn leftover_pending_pair_is_cleared_once_lock_is_held() {
        let d = gui_tmp("stale");
        let c = pairing_confirmation(&"ab".repeat(32), "cred-1", &[4u8; 64]);
        std::fs::write(d.join("pending_pair.json"), r#"{"stale":true}"#).unwrap();
        std::fs::write(
            d.join("pending_pair_decision.json"),
            r#"{"fingerprint":"old","approved":true}"#,
        )
        .unwrap();
        let dd = d.clone();
        let fp = c.fingerprint.clone();
        let t = std::thread::spawn(move || {
            for _ in 0..100 {
                // The daemon unlinks the stale request and creates a fresh
                // file under its lock. A missing file or a partially written
                // request is normal until the expected fingerprint appears.
                match std::fs::read_to_string(dd.join("pending_pair.json")) {
                    Ok(raw) if raw.contains(&fp) => {
                        std::fs::write(
                            dd.join("pending_pair_decision.json"),
                            format!(r#"{{"fingerprint":"{fp}","approved":true}}"#),
                        )
                        .unwrap();
                        return;
                    }
                    Ok(_) => {}
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                    Err(error) => panic!("reading the pending test request: {error}"),
                }
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
        });
        let ok =
            confirm_pairing_via_gui_file(&c, &d, None, std::time::Duration::from_secs(5)).unwrap();
        t.join().unwrap();
        assert!(ok);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[cfg(unix)]
    #[test]
    fn dedicated_pairing_lock_requires_private_parent_and_file() {
        use std::os::unix::fs::PermissionsExt;

        let d = gui_tmp("private-lock");
        let gui = d.join("gui");
        std::fs::create_dir(&gui).unwrap();
        std::fs::set_permissions(&d, std::fs::Permissions::from_mode(0o770)).unwrap();
        assert!(open_pairing_lock(&gui, true).is_err());
        std::fs::set_permissions(&d, std::fs::Permissions::from_mode(0o700)).unwrap();
        drop(open_pairing_lock(&gui, true).unwrap());
        let lock = d.join(".sudoloco-pairing.lock");
        std::fs::hard_link(lock, gui.join("alias")).unwrap();
        assert!(open_pairing_lock(&gui, true).is_err());
        std::fs::remove_dir_all(d).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn pairing_lock_rejects_symlink_and_serializes_confirmations() {
        let d = gui_tmp("lock");
        let target = d.join("lock-target");
        std::fs::write(&target, b"lock").unwrap();
        std::os::unix::fs::symlink(&target, d.join(".pairing.lock")).unwrap();
        let c = pairing_confirmation(&"ab".repeat(32), "cred-1", &[4u8; 64]);
        let err = confirm_pairing_via_gui_file(&c, &d, None, std::time::Duration::from_millis(50))
            .unwrap_err();
        assert!(err.to_string().contains("pairing lock"));
        std::fs::remove_file(d.join(".pairing.lock")).unwrap();

        let started = std::sync::Arc::new(std::sync::Barrier::new(2));
        let first_started = std::sync::Arc::clone(&started);
        let dir = d.clone();
        let candidate = c.clone();
        let first = std::thread::spawn(move || {
            first_started.wait();
            confirm_pairing_via_gui_file(
                &candidate,
                &dir,
                None,
                std::time::Duration::from_millis(400),
            )
        });
        started.wait();
        std::thread::sleep(std::time::Duration::from_millis(50));
        let second =
            confirm_pairing_via_gui_file(&c, &d, None, std::time::Duration::from_millis(50));
        assert!(
            second.is_err(),
            "second confirmation must not enter cleanup"
        );
        assert!(
            second
                .unwrap_err()
                .to_string()
                .contains("already in progress")
        );
        let _ = first.join().unwrap();
        let _ = std::fs::remove_dir_all(&d);
    }

    #[cfg(unix)]
    #[test]
    fn dedicated_gui_dir_mode_allows_decision_writes() {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        let d = gui_tmp("mode");
        let gui = d.join("gui");
        std::fs::create_dir_all(&gui).unwrap();
        prepare_gui_dir(&gui, true, Some(unsafe { libc::getuid() })).unwrap();
        let meta = std::fs::symlink_metadata(&gui).unwrap();
        assert!(meta.is_dir());
        assert!(!meta.file_type().is_symlink());
        if meta.uid() == 0 {
            assert_eq!(meta.permissions().mode() & 0o7777, 0o1770);
            std::fs::write(gui.join("pending_pair_decision.json"), "{}").unwrap();
        } else {
            // Unprivileged tests cannot chown to root; the directory must still
            // accept a decision file from the current user.
            std::fs::write(gui.join("pending_pair_decision.json"), "{}").unwrap();
        }
        let _ = std::fs::remove_dir_all(&d);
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
        assert_eq!(parsed["profile"].as_str(), cfg!(feature = "alpha").then_some(sudoloco_protocol::ALPHA_PROFILE));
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
