//! Phase 3: `voxl`-style Live Peek streaming for `loco`.
//!
//! Two capture backends, one contract:
//!
//! * **Native Wayland/Hyprland backend** — the stream pump queries the
//!   active window via `hyprctl` before *every* frame, captures with `grim`
//!   (active-window geometry for [`StreamMode::ActiveWindow`], the whole
//!   display otherwise), paces itself to `max_fps` (clamped to 1..=30), and
//!   downscales to `max_width`. It emits compact JPEG keyframes
//!   (`codec: "jpeg"`) by default, or raw H.264 Annex-B NAL units
//!   (`codec: "avc1.42001f"`) when an external encoder command is configured
//!   in `SUDOLOCO_STREAM_ENCODER` (argv only, never a shell).
//! * **Optional `voxl-server` loopback bridge** — when `SUDOLOCO_VOXL_WS`
//!   points at a local `voxl` server (e.g. `ws://127.0.0.1:9000`), the pump
//!   connects *out* to that loopback WebSocket, receives H.264 chunks, gates
//!   each one against the privacy blocklist, and relays them over
//!   `agent.sock` to `loco`, which forwards them onward over the
//!   direct `iroh` QUIC stream. No listening socket is ever opened by this
//!   agent, the voxl server only ever binds loopback, and remote transport is
//!   handled entirely by iroh relays — **zero exposed ports**.
//!
//! Security invariants, enforced by construction and by tests:
//!
//! * The stream runs ONLY while a `StreamStart` session is live. It is
//!   stopped by `StreamStop`, by IPC disconnect, by pump-side failure, and —
//!   crucially — whenever the active window matches the privacy blocklist
//!   (`deadbolt`, `1password`, `keepassxc`, `bitwarden`, `gnome-keyring`,
//!   plus the local rules' and the daemon's lists). A blocked window yields
//!   a single [`AgentIpcMessage::StreamBlocked`] whose reason names no
//!   window title or class, and never a single captured byte.
//! * [`AgentIpcMessage::StreamInput`] is sanitized before anything is
//!   spawned: pointer coordinates are clamped into `0.0..=1.0`, key names
//!   must be alphanumeric or exact standard XKB names (shell metacharacters
//!   are structurally impossible), pastes are size-capped and travel via
//!   `wl-copy` stdin. Tools are invoked as argv without a shell, and every
//!   invocation is gated on the local rules' `allow_remote_input` flag.

use std::future::Future;
use std::io::Read;
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use anyhow::Context as _;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;
use sudoloco_protocol::{
    AgentIpcMessage, InputEvent, NotificationRules, StreamMode, WindowContext,
};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::{mpsc, watch};

use crate::screenshot::{JPEG_QUALITY, geometry_arg, run_grim};
use crate::{hyprland, log_info, log_warn};

/// Lowest and highest supported stream frame rates.
pub const FPS_MIN: u8 = 1;
pub const FPS_MAX: u8 = 30;
/// Fallback `max_width` when the daemon asks for `0`.
pub const DEFAULT_MAX_WIDTH: u16 = 1280;
/// Sanity ceiling for `max_width`.
pub const MAX_WIDTH_CAP: u16 = 3840;
/// Height cap applied when downscaling frames (portrait windows).
pub const MAX_HEIGHT_PX: u32 = 2560;
/// The non-negotiable secret-manager blocklist: enforced on every frame even
/// if the daemon or the synced rules try to stream without one.
pub const DEFAULT_STREAM_BLOCKLIST: [&str; 5] = [
    "deadbolt",
    "1password",
    "keepassxc",
    "bitwarden",
    "gnome-keyring",
];
/// Compact JPEG keyframes.
pub const CODEC_JPEG: &str = "jpeg";
/// H.264 baseline Annex-B NAL units.
pub const CODEC_H264: &str = "avc1.42001f";
/// Generic, detail-free reason carried by `StreamBlocked`: it must never
/// name the blocked window's class or title.
pub const BLOCKED_REASON: &str = "active_window_blocklist";
/// Raw frame/chunk byte cap (the IPC frame ceiling is 8 MiB base64-inflated).
pub const MAX_RAW_FRAME_BYTES: usize = 3 * 1024 * 1024;
/// Clipboard paste byte cap.
pub const MAX_PASTE_BYTES: usize = 64 * 1024;
/// Single scroll delta cap (scroll events are validated, not amplified).
pub const MAX_SCROLL_STEP: f32 = 50.0;
/// `SUDOLOCO_VOXL_WS`: loopback voxl-server WebSocket URL.
pub const ENV_VOXL_WS: &str = "SUDOLOCO_VOXL_WS";
/// `SUDOLOCO_STREAM_ENCODER`: external H.264 encoder argv (space-separated).
pub const ENV_STREAM_ENCODER: &str = "SUDOLOCO_STREAM_ENCODER";
/// Longest encoder argv the agent will run.
pub const MAX_ENCODER_ARGS: usize = 48;
/// Longest single encoder argv token.
pub const MAX_ENCODER_ARG_LEN: usize = 256;
/// Longest accepted voxl URL.
pub const MAX_VOXL_URL_LEN: usize = 512;
/// Longest accepted single WebSocket frame.
pub const MAX_WS_FRAME_BYTES: usize = 4 * 1024 * 1024;
/// Longest accepted key name (all allowlisted names are far shorter).
pub const MAX_KEY_NAME_BYTES: usize = 24;
/// How long the pump waits for encoder output before relaying what it has.
const ENCODER_READ_IDLE: Duration = Duration::from_millis(25);
/// Per-frame capture budget (grim + encode).
const CAPTURE_BUDGET: Duration = Duration::from_secs(6);
/// How long a single input tool (wtype/ydotool/wl-copy) may run.
const TOOL_TIMEOUT: Duration = Duration::from_secs(2);
/// How long the manager waits for a pump task to exit before aborting it.
const STREAM_JOIN_TIMEOUT: Duration = Duration::from_secs(2);

// ---------------------------------------------------------------------------
// Stream configuration
// ---------------------------------------------------------------------------

/// Fully resolved, sanitized stream parameters.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EffectiveConfig {
    pub mode: StreamMode,
    pub fps: u8,
    pub max_width: u16,
    pub blocklist: Vec<String>,
}

impl EffectiveConfig {
    /// Merge the daemon's request with the local rules into the effective
    /// configuration. The blocklist is a *union* of the built-in defaults,
    /// the local `screenshot_blocklist`, and the daemon-supplied list: the
    /// default secret-manager entries can never be removed via either side.
    pub fn resolve(
        mode: StreamMode,
        max_fps: u8,
        max_width: u16,
        request_blocklist: &[String],
        rules: &NotificationRules,
    ) -> EffectiveConfig {
        let mut blocklist: Vec<String> = DEFAULT_STREAM_BLOCKLIST
            .iter()
            .map(|s| s.to_string())
            .collect();
        blocklist.extend(rules.screenshot_blocklist.iter().cloned());
        blocklist.extend(request_blocklist.iter().cloned());
        EffectiveConfig {
            mode,
            fps: clamp_fps(max_fps),
            max_width: clamp_max_width(max_width),
            blocklist,
        }
    }
}

/// Clamp a requested frame rate into the supported 1..=30 range.
pub fn clamp_fps(max_fps: u8) -> u8 {
    max_fps.clamp(FPS_MIN, FPS_MAX)
}

/// Clamp a requested max width: `0` falls back to the default, absurd values
/// are capped so a hostile request cannot ask for gigapixel frames.
pub fn clamp_max_width(max_width: u16) -> u16 {
    if max_width == 0 {
        DEFAULT_MAX_WIDTH
    } else {
        max_width.min(MAX_WIDTH_CAP)
    }
}

/// Tick interval between frames at `fps`.
pub fn frame_interval(fps: u8) -> Duration {
    Duration::from_millis(1000 / fps.clamp(FPS_MIN, FPS_MAX) as u64)
}

// ---------------------------------------------------------------------------
// Per-frame privacy gate
// ---------------------------------------------------------------------------

/// What the pump should do with the frame it is about to produce.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FrameGate {
    /// The active window matches the blocklist: stop the stream and tell the
    /// daemon, without ever capturing a byte.
    Blocked,
    /// Nothing to capture (no focused window / no usable geometry): skip the
    /// frame and keep pacing.
    Skip,
    /// Capture: `Some("X,Y WxH")` for the active window, `None` for the
    /// whole display.
    Capture(Option<String>),
}

/// Snapshot of the compositor's current window state used by the per-frame
/// privacy gate.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct WindowSnapshot {
    /// Currently focused window, if any.
    pub active: Option<WindowContext>,
    /// All windows currently visible on enabled monitors (active workspaces,
    /// open special workspaces, and pinned windows), or `None` when the
    /// compositor could not be queried.
    pub visible: Option<Vec<WindowContext>>,
}

/// Query Hyprland for both the focused window and every currently visible
/// window on enabled monitors.
pub async fn query_window_snapshot() -> anyhow::Result<WindowSnapshot> {
    let active = hyprland::query_activewindow().await?;
    let visible = hyprland::query_visible_windows().await?;
    Ok(WindowSnapshot { active, visible })
}

/// True when `blocklist` contains at least one non-empty exclusion pattern.
pub fn has_effective_blocklist(blocklist: &[String]) -> bool {
    blocklist.iter().any(|pattern| !pattern.trim().is_empty())
}

/// Axis-aligned rectangle overlap check using widening `i64` arithmetic.
fn rects_overlap(a_at: [i32; 2], a_size: [i32; 2], b_at: [i32; 2], b_size: [i32; 2]) -> bool {
    let (ax1, ay1) = (i64::from(a_at[0]), i64::from(a_at[1]));
    let (ax2, ay2) = (ax1 + i64::from(a_size[0]), ay1 + i64::from(a_size[1]));
    let (bx1, by1) = (i64::from(b_at[0]), i64::from(b_at[1]));
    let (bx2, by2) = (bx1 + i64::from(b_size[0]), by1 + i64::from(b_size[1]));
    ax1 < bx2 && bx1 < ax2 && ay1 < by2 && by1 < ay2
}

/// True when `blocked` visually overlaps `active` (or lacks geometry so
/// overlap cannot be ruled out).
fn window_overlaps(active: &WindowContext, other: &WindowContext) -> bool {
    let (Some(a_at), Some(a_size)) = (active.at, active.size) else {
        return true;
    };
    let (Some(b_at), Some(b_size)) = (other.at, other.size) else {
        return true;
    };
    if a_size[0] <= 0 || a_size[1] <= 0 || b_size[0] <= 0 || b_size[1] <= 0 {
        return true;
    }
    rects_overlap(a_at, a_size, b_at, b_size)
}

/// Case-insensitive substring match of class/title against a blocklist,
/// with the same semantics as `NotificationRules::is_window_blocked`.
pub fn window_matches_blocklist(win: Option<&WindowContext>, blocklist: &[String]) -> bool {
    let Some(win) = win else {
        return false;
    };
    let class_l = win.class_name.to_ascii_lowercase();
    let title_l = win.title.to_ascii_lowercase();
    blocklist.iter().any(|pattern| {
        let p = pattern.trim().to_ascii_lowercase();
        !p.is_empty() && (class_l.contains(&p) || title_l.contains(&p))
    })
}

/// Per-frame privacy decision using both active and visible window context,
/// checked *before* any capture. Pure.
///
/// * In [`StreamMode::FullDisplay`], every currently visible window on active
///   workspaces is checked against `blocklist`. If any visible window matches
///   (even when unfocused), or if visible windows could not be enumerated while
///   exclusions are active, capture fails closed (`FrameGate::Blocked`). A
///   blocked app sitting on a hidden workspace does not falsely block capture.
/// * In [`StreamMode::ActiveWindow`], capture is blocked if the active window
///   matches or if any visible blocked window overlaps the active window's
///   geometry.
pub fn gate_frame_snapshot(
    snapshot: &WindowSnapshot,
    blocklist: &[String],
    mode: StreamMode,
) -> FrameGate {
    if window_matches_blocklist(snapshot.active.as_ref(), blocklist) {
        return FrameGate::Blocked;
    }
    let enforce_exclusions = has_effective_blocklist(blocklist);
    match mode {
        StreamMode::FullDisplay => {
            if enforce_exclusions {
                match snapshot.visible.as_deref() {
                    Some(visible) => {
                        if visible
                            .iter()
                            .any(|w| window_matches_blocklist(Some(w), blocklist))
                        {
                            return FrameGate::Blocked;
                        }
                    }
                    None => return FrameGate::Blocked,
                }
            }
            FrameGate::Capture(None)
        }
        StreamMode::ActiveWindow => {
            let Some(geo) = geometry_arg(snapshot.active.as_ref()) else {
                return FrameGate::Skip;
            };
            if enforce_exclusions {
                if let (Some(active), Some(visible)) =
                    (snapshot.active.as_ref(), snapshot.visible.as_deref())
                {
                    if visible.iter().any(|w| {
                        window_matches_blocklist(Some(w), blocklist) && window_overlaps(active, w)
                    }) {
                        return FrameGate::Blocked;
                    }
                }
            }
            FrameGate::Capture(Some(geo))
        }
    }
}

/// The per-frame privacy decision when only active-window context is available.
/// Pure.
pub fn gate_frame(
    win: Option<&WindowContext>,
    blocklist: &[String],
    mode: StreamMode,
) -> FrameGate {
    if cfg!(target_os = "macos") && win.is_none() && mode == StreamMode::FullDisplay {
        return FrameGate::Blocked;
    }
    let snapshot = WindowSnapshot {
        active: win.cloned(),
        visible: Some(win.cloned().into_iter().collect()),
    };
    gate_frame_snapshot(&snapshot, blocklist, mode)
}

/// The `StreamBlocked` message. Deliberately generic: the blocked window's
/// class or title must never leak toward the remote device.
pub fn blocked_stream_message() -> AgentIpcMessage {
    AgentIpcMessage::StreamBlocked {
        reason: BLOCKED_REASON.to_string(),
    }
}

// ---------------------------------------------------------------------------
// Frame encoding
// ---------------------------------------------------------------------------

/// Microseconds since the Unix epoch (0 if the clock is before the epoch).
pub fn now_micros() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_micros() as u64)
        .unwrap_or(0)
}

/// Assemble one `StreamFrame` message.
fn frame_message(
    seq: u64,
    codec: &str,
    keyframe: bool,
    width: u16,
    height: u16,
    bytes: Vec<u8>,
) -> AgentIpcMessage {
    AgentIpcMessage::StreamFrame {
        seq,
        ts_us: now_micros(),
        width,
        height,
        keyframe,
        codec: codec.to_string(),
        data_b64: B64.encode(bytes),
    }
}

/// Downscale a captured image to `max_width` (portrait heights capped at
/// [`MAX_HEIGHT_PX`]) and re-encode it as a compact JPEG keyframe.
/// Returns the JPEG bytes plus the final dimensions, or `None` for bytes
/// that are not a decodable image.
pub fn encode_frame_jpeg(bytes: &[u8], max_width: u16) -> Option<(Vec<u8>, u16, u16)> {
    let img = image::load_from_memory(bytes).ok()?;
    let img = if img.width() > u32::from(max_width) {
        img.resize(
            u32::from(max_width),
            MAX_HEIGHT_PX,
            image::imageops::FilterType::Triangle,
        )
    } else {
        img
    };
    let width = u16::try_from(img.width()).ok()?;
    let height = u16::try_from(img.height()).ok()?;
    let mut out = Vec::new();
    let encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, JPEG_QUALITY);
    img.write_with_encoder(encoder).ok()?;
    Some((out, width, height))
}

/// Whether an H.264 Annex-B byte stream contains an IDR NAL (nal_unit_type
/// 5), i.e. whether this chunk can be decoded as a keyframe.
pub fn is_annexb_keyframe(bytes: &[u8]) -> bool {
    let mut i = 0usize;
    while i + 3 < bytes.len() {
        // 3-byte start code; a 4-byte `00 00 00 01` code is found one byte
        // later, which lands on the same NAL header position.
        if bytes[i] == 0 && bytes[i + 1] == 0 && bytes[i + 2] == 1 {
            let header = i + 3;
            if bytes[header] & 0x1F == 5 {
                return true;
            }
            i = header + 1;
            continue;
        }
        i += 1;
    }
    false
}

// ---------------------------------------------------------------------------
// External H.264 encoder (optional)
// ---------------------------------------------------------------------------

/// Split `SUDOLOCO_STREAM_ENCODER` into a bounded, whitespace-separated
/// argv. Pure; rejects empty or oversized commands.
pub fn parse_encoder_argv(raw: &str) -> Option<Vec<String>> {
    let argv: Vec<String> = raw.split_whitespace().map(str::to_string).collect();
    if argv.is_empty() || argv.len() > MAX_ENCODER_ARGS {
        return None;
    }
    if argv.iter().any(|arg| arg.len() > MAX_ENCODER_ARG_LEN) {
        return None;
    }
    Some(argv)
}

/// A spawned external encoder (e.g. ffmpeg): PNG frames go in on stdin,
/// H.264 Annex-B bytes come out on stdout. The child is killed when the pipe
/// is dropped (`kill_on_drop`), so a stopped stream never leaks a process.
pub struct EncoderPipe {
    _child: Child,
    stdin: Option<ChildStdin>,
    stdout: ChildStdout,
}

impl EncoderPipe {
    /// Spawn the encoder configured via [`ENV_STREAM_ENCODER`], if any.
    /// Returns `None` (with a graceful log) when unset or unusable; the pump
    /// then falls back to JPEG keyframes.
    pub async fn from_env() -> Option<EncoderPipe> {
        let raw = std::env::var_os(ENV_STREAM_ENCODER)?;
        let argv = match parse_encoder_argv(&raw.to_string_lossy()) {
            Some(argv) => argv,
            None => {
                log_warn(&format!(
                    "{ENV_STREAM_ENCODER} is set but unusable; streaming JPEG keyframes instead"
                ));
                return None;
            }
        };
        let mut cmd = Command::new(&argv[0]);
        cmd.args(&argv[1..])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        match cmd.spawn() {
            Ok(mut child) => {
                let stdin = child.stdin.take();
                let stdout = child.stdout.take().expect("stdout was piped");
                log_info(&format!(
                    "live peek: external H.264 encoder `{}`",
                    argv.join(" ")
                ));
                Some(EncoderPipe {
                    _child: child,
                    stdin,
                    stdout,
                })
            }
            Err(err) => {
                log_info(&format!(
                    "external encoder `{}` failed to start ({err}); streaming JPEG keyframes instead",
                    argv[0]
                ));
                None
            }
        }
    }

    /// Feed one raw captured frame to the encoder.
    async fn feed(&mut self, bytes: &[u8]) -> anyhow::Result<()> {
        let stdin = self.stdin.as_mut().context("encoder stdin closed")?;
        stdin
            .write_all(bytes)
            .await
            .context("write to encoder stdin")
    }

    /// Read whatever H.264 output is available, waiting at most
    /// [`ENCODER_READ_IDLE`] for the first byte.
    async fn drain(&mut self) -> Option<Vec<u8>> {
        let mut out = Vec::new();
        loop {
            let mut buf = [0u8; 16 * 1024];
            let n = match tokio::time::timeout(ENCODER_READ_IDLE, self.stdout.read(&mut buf)).await
            {
                Ok(Ok(n)) => n,
                _ => break,
            };
            if n == 0 {
                break;
            }
            out.extend_from_slice(&buf[..n]);
            if out.len() >= MAX_RAW_FRAME_BYTES {
                break;
            }
        }
        (!out.is_empty()).then_some(out)
    }
}

fn grim_jpeg_args(geo: Option<&str>) -> Vec<String> {
    let mut args = vec![
        "-t".into(),
        "jpeg".into(),
        "-q".into(),
        JPEG_QUALITY.to_string(),
    ];
    if let Some(geo) = geo {
        args.push("-g".into());
        args.push(geo.to_string());
    }
    args.push("-".into());
    args
}

fn grim_png_args(geo: Option<&str>) -> Vec<String> {
    let mut args = vec!["-t".into(), "png".into()];
    if let Some(geo) = geo {
        args.push("-g".into());
        args.push(geo.to_string());
    }
    args.push("-".into());
    args
}

fn log_grim_failure_once(err: &str) {
    static LOGGED: std::sync::OnceLock<()> = std::sync::OnceLock::new();
    if LOGGED.set(()).is_ok() {
        log_warn(&format!(
            "grim capture failed ({err}); later failures are suppressed"
        ));
    }
}

/// Capture and encode one frame for the native backend.
///
/// With an encoder pipe: raw PNG in, H.264 Annex-B chunk out
/// (`codec: "avc1.42001f"`). Without one: compact JPEG keyframe
/// (`codec: "jpeg"`) downscaled to the effective `max_width`.
async fn capture_frame_message(
    cfg: &EffectiveConfig,
    geo: Option<&str>,
    encoder: &mut Option<EncoderPipe>,
    seq: u64,
) -> Option<AgentIpcMessage> {
    if let Some(pipe) = encoder.as_mut() {
        let png = match run_grim(&grim_png_args(geo)).await {
            Ok(Some(bytes)) => bytes,
            Ok(None) => return None,
            Err(err) => {
                log_grim_failure_once(&err.to_string());
                return None;
            }
        };
        if let Err(err) = pipe.feed(&png).await {
            log_warn(&format!(
                "external encoder died ({err}); falling back to JPEG keyframes"
            ));
            *encoder = None; // drop -> child killed
            return None;
        }
        let chunk = pipe.drain().await?;
        if chunk.len() > MAX_RAW_FRAME_BYTES {
            return None;
        }
        return Some(frame_message(
            seq,
            CODEC_H264,
            is_annexb_keyframe(&chunk),
            0,
            0,
            chunk,
        ));
    }

    let jpeg = match run_grim(&grim_jpeg_args(geo)).await {
        Ok(Some(bytes)) => bytes,
        Ok(None) => return None,
        Err(err) => {
            log_grim_failure_once(&err.to_string());
            return None;
        }
    };
    let (bytes, width, height) = encode_frame_jpeg(&jpeg, cfg.max_width)?;
    if bytes.len() > MAX_RAW_FRAME_BYTES {
        return None;
    }
    Some(frame_message(seq, CODEC_JPEG, true, width, height, bytes))
}

// ---------------------------------------------------------------------------
// Native pump
// ---------------------------------------------------------------------------

/// The native Wayland/Hyprland capture loop using a full window snapshot
/// (active + all visible windows). Exits — taking its CPU use to exactly zero —
/// when the stop channel fires, the IPC channel closes, or the privacy gate trips.
pub async fn pump_native_with_snapshot_provider<P, F>(
    cfg: EffectiveConfig,
    out_tx: mpsc::Sender<AgentIpcMessage>,
    mut running: watch::Receiver<bool>,
    provider: P,
) where
    P: Fn() -> F + Send + 'static,
    F: Future<Output = anyhow::Result<WindowSnapshot>> + Send + 'static,
{
    let mut encoder = EncoderPipe::from_env().await;
    let mut seq: u64 = 0;
    log_info(&format!(
        "live peek stream running (mode {:?}, {} fps, max width {})",
        cfg.mode, cfg.fps, cfg.max_width
    ));
    loop {
        if !*running.borrow() {
            break;
        }
        let tick_start = Instant::now();

        // Privacy gate before EVERY frame: a blocked active or visible window
        // (or unreadable visibility state in FullDisplay) stops the stream
        // without ever invoking grim.
        let snapshot = match provider().await {
            Ok(snapshot) => snapshot,
            Err(err) => {
                log_warn(&format!("window visibility query failed: {err}"));
                WindowSnapshot::default()
            }
        };
        match gate_frame_snapshot(&snapshot, &cfg.blocklist, cfg.mode) {
            FrameGate::Blocked => {
                log_info(
                    "live peek: visible window matches the privacy blocklist (or visibility unavailable); stopping the stream",
                );
                let _ = out_tx.send(blocked_stream_message()).await;
                break;
            }
            FrameGate::Skip => {}
            FrameGate::Capture(geo) => {
                let capture = capture_frame_message(&cfg, geo.as_deref(), &mut encoder, seq);
                #[cfg(target_os = "macos")]
                let capture = crate::macos::WINDOW.scope(
                    snapshot.active.as_ref().and_then(|w| w.workspace.clone()),
                    capture,
                );
                let captured = tokio::time::timeout(CAPTURE_BUDGET, capture).await;
                match captured {
                    Ok(Some(msg)) => {
                        // Re-check visibility after capture so a secret manager
                        // that appeared mid-frame cannot leak.
                        let after = match provider().await {
                            Ok(snapshot) => snapshot,
                            Err(_) => WindowSnapshot::default(),
                        };
                        if matches!(
                            gate_frame_snapshot(&after, &cfg.blocklist, cfg.mode),
                            FrameGate::Blocked
                        ) {
                            log_info(
                                "live peek: visible window matched the privacy blocklist during capture; dropping the frame",
                            );
                            let _ = out_tx.send(blocked_stream_message()).await;
                            break;
                        }
                        if out_tx.send(msg).await.is_err() {
                            break; // daemon went away
                        }
                        seq += 1;
                    }
                    Ok(None) => {}
                    Err(_) => {
                        log_warn(
                            "live peek: frame capture exceeded its budget; dropping the encoder",
                        );
                        encoder = None; // drop -> child killed
                    }
                }
            }
        }

        // Pace to max_fps; the select makes stop signals take effect
        // immediately even between frames.
        let sleep_for = frame_interval(cfg.fps)
            .saturating_sub(tick_start.elapsed())
            .max(Duration::from_millis(1));
        tokio::select! {
            _ = running.changed() => break,
            _ = tokio::time::sleep(sleep_for) => {}
        }
    }
    drop(encoder); // kill any external encoder child
    log_info("live peek stream ended");
}

/// Compatibility wrapper around [`pump_native_with_snapshot_provider`] for
/// callers/tests that only supply an active-window provider.
pub async fn pump_native_with_provider<P, F>(
    cfg: EffectiveConfig,
    out_tx: mpsc::Sender<AgentIpcMessage>,
    running: watch::Receiver<bool>,
    provider: P,
) where
    P: Fn() -> F + Send + 'static,
    F: Future<Output = anyhow::Result<Option<WindowContext>>> + Send + 'static,
{
    pump_native_with_snapshot_provider(cfg, out_tx, running, move || {
        let fut = provider();
        async move {
            let active = fut.await?;
            let visible = Some(active.clone().into_iter().collect());
            Ok(WindowSnapshot { active, visible })
        }
    })
    .await;
}

// ---------------------------------------------------------------------------
// voxl-server loopback bridge
// ---------------------------------------------------------------------------

/// A validated loopback voxl-server target.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VoxlTarget {
    pub host: String,
    pub port: u16,
    pub path: String,
}

/// Parse and validate a `SUDOLOCO_VOXL_WS` URL. Only plaintext loopback
/// `ws://` targets are accepted: `wss://` needs a TLS client this bridge
/// does not wire up, and any non-loopback host is refused outright so the
/// bridge can never be pointed at a remote machine.
pub fn parse_voxl_ws_url(url: &str) -> Result<VoxlTarget, String> {
    let url = url.trim();
    if url.len() > MAX_VOXL_URL_LEN {
        return Err("URL is too long".into());
    }
    if url.starts_with("wss://") {
        return Err("wss:// requires a TLS WebSocket client; use plaintext ws:// loopback".into());
    }
    let Some(rest) = url.strip_prefix("ws://") else {
        return Err("URL must start with ws://".into());
    };
    let (hostport, path) = match rest.split_once('/') {
        Some((hostport, tail)) => (hostport, format!("/{tail}")),
        None => (rest, "/".to_string()),
    };
    if path.chars().any(|c| !c.is_ascii_graphic()) {
        return Err("path contains unprintable characters".into());
    }
    let (host, port) = if let Some(rest) = hostport.strip_prefix('[') {
        // Bracketed IPv6 literal, e.g. [::1]:9000
        let Some((inner, after)) = rest.split_once(']') else {
            return Err("malformed IPv6 host".into());
        };
        let port = after.strip_prefix(':').ok_or("missing port")?;
        (inner.to_string(), port)
    } else {
        match hostport.rsplit_once(':') {
            Some((host, port)) => (host.to_string(), port),
            None => return Err("missing port".into()),
        }
    };
    if !matches!(
        host.to_ascii_lowercase().as_str(),
        "127.0.0.1" | "localhost" | "::1"
    ) {
        return Err(format!(
            "host `{host}` is not loopback; the voxl bridge only connects to the local machine (zero exposed ports)"
        ));
    }
    let port: u16 = port.parse().map_err(|_| "invalid port".to_string())?;
    if port == 0 {
        return Err("port must be nonzero".into());
    }
    Ok(VoxlTarget { host, port, path })
}

/// The configured voxl bridge target, if any. Unset/empty yields `None`
/// (native capture); an invalid URL logs a warning and also falls back to
/// native capture rather than failing the stream.
pub fn voxl_target_from_env() -> Option<VoxlTarget> {
    let raw = std::env::var_os(ENV_VOXL_WS)?;
    let url = raw.to_string_lossy();
    if url.trim().is_empty() {
        return None;
    }
    match parse_voxl_ws_url(&url) {
        Ok(target) => Some(target),
        Err(err) => {
            log_warn(&format!(
                "invalid {ENV_VOXL_WS} ({err}); falling back to native capture"
            ));
            None
        }
    }
}

/// Build the loopback WebSocket upgrade request. Pure.
pub fn ws_handshake_request(host: &str, port: u16, path: &str, key_b64: &str) -> String {
    let host_header = if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    };
    format!(
        "GET {path} HTTP/1.1\r\n\
         Host: {host_header}\r\n\
         Upgrade: websocket\r\n\
         Connection: Upgrade\r\n\
         Sec-WebSocket-Key: {key_b64}\r\n\
         Sec-WebSocket-Version: 13\r\n\
         \r\n"
    )
}

/// Whether a handshake response head is a successful WebSocket upgrade.
pub fn is_ws_upgrade_accepted(head: &str) -> bool {
    let first_line = head.lines().next().unwrap_or_default();
    let status_ok = first_line.contains(" 101 ") || first_line.ends_with(" 101");
    let lower = head.to_ascii_lowercase();
    status_ok && lower.contains("upgrade: websocket")
}

/// XOR a WebSocket payload with a 4-byte masking key (in place).
pub fn apply_mask(payload: &mut [u8], key: [u8; 4]) {
    for (i, byte) in payload.iter_mut().enumerate() {
        *byte ^= key[i % 4];
    }
}

/// Encode a client->server control frame (masked, payload <= 125 bytes as
/// required for control frames by RFC 6455).
pub fn encode_ws_client_frame(opcode: u8, payload: &[u8], key: [u8; 4]) -> Option<Vec<u8>> {
    if payload.len() > 125 {
        return None;
    }
    let mut out = vec![0x80 | (opcode & 0x0F), 0x80 | payload.len() as u8];
    out.extend_from_slice(&key);
    let mut masked = payload.to_vec();
    apply_mask(&mut masked, key);
    out.extend_from_slice(&masked);
    Some(out)
}

/// Result of trying to decode one WebSocket frame from a byte buffer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WsParse {
    /// A complete frame plus how many bytes it consumed.
    Complete(WsParsedFrame),
    /// A truncated frame: more input is needed.
    NeedMore,
    /// A protocol violation: the caller should drop the connection.
    Invalid(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WsParsedFrame {
    pub opcode: u8,
    pub payload: Vec<u8>,
    pub consumed: usize,
}

/// Decode one complete WebSocket frame (server or client framing) from the
/// front of `buf`. Pure: handles both short and extended lengths, masked
/// and unmasked payloads, and rejects RSV bits and oversized control frames.
pub fn parse_ws_frame(buf: &[u8]) -> WsParse {
    if buf.len() < 2 {
        return WsParse::NeedMore;
    }
    let b0 = buf[0];
    let b1 = buf[1];
    if b0 & 0x70 != 0 {
        return WsParse::Invalid("RSV bits set: no extensions negotiated".into());
    }
    let opcode = b0 & 0x0F;
    let control = opcode & 0x8 != 0;
    let masked = b1 & 0x80 != 0;
    let len7 = u64::from(b1 & 0x7F);
    let (payload_len, header_len) = match len7 {
        126 => {
            if buf.len() < 4 {
                return WsParse::NeedMore;
            }
            (u64::from(u16::from_be_bytes([buf[2], buf[3]])), 4usize)
        }
        127 => {
            if buf.len() < 10 {
                return WsParse::NeedMore;
            }
            let len_bytes: [u8; 8] = buf[2..10].try_into().expect("checked length above");
            (u64::from_be_bytes(len_bytes), 10usize)
        }
        n => (n, 2usize),
    };
    if control && payload_len > 125 {
        return WsParse::Invalid("control frame longer than 125 bytes".into());
    }
    if payload_len > MAX_WS_FRAME_BYTES as u64 {
        return WsParse::Invalid("frame exceeds the size ceiling".into());
    }
    let mut off = header_len;
    let mask = if masked {
        if buf.len() < off + 4 {
            return WsParse::NeedMore;
        }
        let key: [u8; 4] = buf[off..off + 4].try_into().expect("checked length above");
        off += 4;
        Some(key)
    } else {
        None
    };
    let total = off + payload_len as usize;
    if buf.len() < total {
        return WsParse::NeedMore;
    }
    let mut payload = buf[off..total].to_vec();
    if let Some(key) = mask {
        apply_mask(&mut payload, key);
    }
    WsParse::Complete(WsParsedFrame {
        opcode,
        payload,
        consumed: total,
    })
}

/// OS randomness for WebSocket handshake keys and masking keys. Falls back
/// to process-seeded hashers if /dev/urandom is unavailable.
fn random_bytes(n: usize) -> Vec<u8> {
    if let Ok(mut file) = std::fs::File::open("/dev/urandom") {
        let mut buf = vec![0u8; n];
        if file.read_exact(&mut buf).is_ok() {
            return buf;
        }
    }
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hasher};
    (0..n)
        .map(|i| {
            let mut hasher = RandomState::new().build_hasher();
            hasher.write_u64(i as u64);
            hasher.write_u64(now_micros());
            hasher.finish() as u8
        })
        .collect()
}

fn fresh_mask_key() -> [u8; 4] {
    let bytes = random_bytes(4);
    [bytes[0], bytes[1], bytes[2], bytes[3]]
}

/// Read a WebSocket handshake response head, one byte at a time so the
/// read never consumes bytes belonging to the first WebSocket frame.
/// Returns `None` when stopped, failed, or oversized.
async fn read_http_response_head(
    rd: &mut tokio::net::tcp::OwnedReadHalf,
    running: &mut watch::Receiver<bool>,
) -> Option<String> {
    let mut buf: Vec<u8> = Vec::new();
    loop {
        if buf.ends_with(b"\r\n\r\n") {
            return Some(String::from_utf8_lossy(&buf).into_owned());
        }
        if buf.len() > 4096 || !*running.borrow() {
            return None;
        }
        let mut one = [0u8; 1];
        tokio::select! {
            _ = running.changed() => return None,
            read = rd.read(&mut one) => match read {
                Ok(0) => return None,
                Ok(_) => buf.push(one[0]),
                Err(_) => return None,
            },
        }
    }
}

/// The voxl loopback bridge loop using a full window snapshot: connect out to
/// the local voxl server, then relay each binary H.264 chunk as a
/// `StreamFrame` after checking every currently visible window against the
/// privacy blocklist (since voxl chunks are unscoped full-display captures).
pub async fn pump_voxl_with_snapshot_provider<P, F>(
    cfg: EffectiveConfig,
    target: VoxlTarget,
    out_tx: mpsc::Sender<AgentIpcMessage>,
    mut running: watch::Receiver<bool>,
    provider: P,
) where
    P: Fn() -> F + Send + 'static,
    F: Future<Output = anyhow::Result<WindowSnapshot>> + Send + 'static,
{
    log_info(&format!(
        "live peek: bridging voxl-server at ws://{}:{}{} (loopback only, zero exposed ports)",
        target.host, target.port, target.path
    ));
    let tcp = match tokio::net::TcpStream::connect((target.host.as_str(), target.port)).await {
        Ok(tcp) => tcp,
        Err(err) => {
            log_warn(&format!(
                "voxl bridge: connect to ws://{}:{} failed: {err}",
                target.host, target.port
            ));
            return;
        }
    };
    let (mut rd, mut wr) = tcp.into_split();

    let key_b64 = B64.encode(random_bytes(16));
    let request = ws_handshake_request(&target.host, target.port, &target.path, &key_b64);
    if wr.write_all(request.as_bytes()).await.is_err() {
        log_warn("voxl bridge: handshake write failed");
        return;
    }
    match read_http_response_head(&mut rd, &mut running).await {
        Some(head) if is_ws_upgrade_accepted(&head) => {}
        Some(_) => {
            log_warn("voxl bridge: server refused the WebSocket upgrade");
            return;
        }
        None => return,
    }
    log_info("voxl loopback bridge connected");

    let mut acc: Vec<u8> = Vec::new();
    let mut seq: u64 = 0;
    'stream: loop {
        // Drain every complete frame currently buffered.
        loop {
            let (frame, consumed) = match parse_ws_frame(&acc) {
                WsParse::Complete(frame) => {
                    let consumed = frame.consumed;
                    (frame, consumed)
                }
                WsParse::NeedMore => break,
                WsParse::Invalid(err) => {
                    log_warn(&format!("voxl bridge: invalid WebSocket frame ({err})"));
                    break 'stream;
                }
            };
            acc.drain(..consumed);
            match frame.opcode {
                0x2 => {
                    // Privacy gate before relaying ANY unscoped voxl chunk.
                    let snapshot = match provider().await {
                        Ok(snapshot) => snapshot,
                        Err(err) => {
                            log_warn(&format!("window visibility query failed: {err}"));
                            WindowSnapshot::default()
                        }
                    };
                    if matches!(
                        gate_frame_snapshot(&snapshot, &cfg.blocklist, StreamMode::FullDisplay),
                        FrameGate::Blocked
                    ) {
                        log_info(
                            "voxl bridge: visible window matches the privacy blocklist (or visibility unavailable); stopping the stream",
                        );
                        let _ = out_tx.send(blocked_stream_message()).await;
                        break 'stream;
                    }
                    if frame.payload.len() > MAX_RAW_FRAME_BYTES {
                        log_warn("voxl bridge: dropping an oversized chunk");
                        continue;
                    }
                    let keyframe = is_annexb_keyframe(&frame.payload);
                    if out_tx
                        .send(frame_message(
                            seq,
                            CODEC_H264,
                            keyframe,
                            0,
                            0,
                            frame.payload,
                        ))
                        .await
                        .is_err()
                    {
                        break 'stream;
                    }
                    seq += 1;
                }
                0x1 => log_info("voxl bridge: ignoring text frame"),
                0x9 => {
                    let key = fresh_mask_key();
                    if let Some(pong) = encode_ws_client_frame(0xA, &frame.payload, key) {
                        let _ = wr.write_all(&pong).await;
                    }
                }
                0xA => {}
                0x8 => {
                    log_info("voxl bridge: server closed the stream");
                    break 'stream;
                }
                other => {
                    log_warn(&format!(
                        "voxl bridge: unsupported WebSocket opcode {other:#x}; stopping"
                    ));
                    break 'stream;
                }
            }
        }
        if !*running.borrow() || acc.len() > MAX_WS_FRAME_BYTES {
            break;
        }
        let mut chunk = [0u8; 16 * 1024];
        tokio::select! {
            _ = running.changed() => break,
            read = rd.read(&mut chunk) => match read {
                Ok(0) => break, // server went away
                Ok(n) => acc.extend_from_slice(&chunk[..n]),
                Err(err) => {
                    log_warn(&format!("voxl bridge: read failed: {err}"));
                    break;
                }
            },
        }
    }
    log_info("voxl loopback bridge ended");
}

/// Compatibility wrapper around [`pump_voxl_with_snapshot_provider`] for
/// callers/tests that only supply an active-window provider.
pub async fn pump_voxl_with_provider<P, F>(
    cfg: EffectiveConfig,
    target: VoxlTarget,
    out_tx: mpsc::Sender<AgentIpcMessage>,
    running: watch::Receiver<bool>,
    provider: P,
) where
    P: Fn() -> F + Send + 'static,
    F: Future<Output = anyhow::Result<Option<WindowContext>>> + Send + 'static,
{
    pump_voxl_with_snapshot_provider(cfg, target, out_tx, running, move || {
        let fut = provider();
        async move {
            let active = fut.await?;
            let visible = Some(active.clone().into_iter().collect());
            Ok(WindowSnapshot { active, visible })
        }
    })
    .await;
}

// ---------------------------------------------------------------------------
// Stream lifecycle manager
// ---------------------------------------------------------------------------

/// Owns the at-most-one live stream pump for an IPC session.
///
/// `StreamStart` (re)creates the pump; `StreamStop`, session teardown, a
/// blocklist trip, or a closed channel end it. When no stream is running,
/// no task exists at all: zero idle CPU by construction.
#[derive(Debug, Default)]
pub struct StreamManager {
    active: Option<ActiveStream>,
}

#[derive(Debug)]
struct ActiveStream {
    stop: watch::Sender<bool>,
    join: tokio::task::JoinHandle<()>,
}

impl StreamManager {
    pub fn new() -> Self {
        Self::default()
    }

    /// Whether a stream pump task is currently alive.
    pub fn is_running(&self) -> bool {
        self.active.as_ref().is_some_and(|a| !a.join.is_finished())
    }

    /// Start a stream with the production Hyprland window-snapshot provider
    /// (active window + all currently visible windows).
    pub fn start(&mut self, cfg: EffectiveConfig, out_tx: mpsc::Sender<AgentIpcMessage>) {
        self.start_with_snapshot_provider(cfg, query_window_snapshot, out_tx);
    }

    /// Start a stream against an injectable window-snapshot provider (test seam).
    /// Replaces any stream that is already running.
    pub fn start_with_snapshot_provider<P, F>(
        &mut self,
        cfg: EffectiveConfig,
        provider: P,
        out_tx: mpsc::Sender<AgentIpcMessage>,
    ) where
        P: Fn() -> F + Send + 'static,
        F: Future<Output = anyhow::Result<WindowSnapshot>> + Send + 'static,
    {
        if let Some(mut old) = self.active.take() {
            log_info("live peek: stopping the previous stream before starting a new one");
            let _ = old.stop.send(false);
            tokio::spawn(async move {
                match tokio::time::timeout(STREAM_JOIN_TIMEOUT, &mut old.join).await {
                    Ok(_) => {}
                    Err(_) => old.join.abort(),
                }
            });
        }
        let (stop_tx, stop_rx) = watch::channel(true);
        let join = match voxl_target_from_env() {
            Some(target) => tokio::spawn(pump_voxl_with_snapshot_provider(
                cfg, target, out_tx, stop_rx, provider,
            )),
            None => tokio::spawn(pump_native_with_snapshot_provider(
                cfg, out_tx, stop_rx, provider,
            )),
        };
        self.active = Some(ActiveStream {
            stop: stop_tx,
            join,
        });
    }

    /// Start a stream against an injectable active-window provider (test seam).
    /// Replaces any stream that is already running.
    pub fn start_with_provider<P, F>(
        &mut self,
        cfg: EffectiveConfig,
        provider: P,
        out_tx: mpsc::Sender<AgentIpcMessage>,
    ) where
        P: Fn() -> F + Send + 'static,
        F: Future<Output = anyhow::Result<Option<WindowContext>>> + Send + 'static,
    {
        self.start_with_snapshot_provider(
            cfg,
            move || {
                let fut = provider();
                async move {
                    let active = fut.await?;
                    let visible = Some(active.clone().into_iter().collect());
                    Ok(WindowSnapshot { active, visible })
                }
            },
            out_tx,
        );
    }

    /// Signal stop and reap the pump in the background (the fast path used
    /// by the IPC read loop, which must never block on teardown).
    pub fn stop(&mut self) {
        let Some(mut active) = self.active.take() else {
            return;
        };
        let _ = active.stop.send(false);
        tokio::spawn(async move {
            match tokio::time::timeout(STREAM_JOIN_TIMEOUT, &mut active.join).await {
                Ok(_) => {}
                Err(_) => active.join.abort(),
            }
        });
    }

    /// Signal stop and wait (bounded) for the pump task to actually end.
    pub async fn stop_and_join(&mut self) {
        let Some(mut active) = self.active.take() else {
            return;
        };
        let _ = active.stop.send(false);
        match tokio::time::timeout(STREAM_JOIN_TIMEOUT, &mut active.join).await {
            Ok(_) => {}
            Err(_) => {
                active.join.abort();
                log_warn("live peek: stream task refused to stop and was aborted");
            }
        }
    }

    /// Session teardown (IPC disconnect): stop any live stream immediately
    /// so nothing keeps capturing against a dead daemon connection.
    pub async fn shutdown(&mut self) {
        self.stop_and_join().await;
    }
}

// ---------------------------------------------------------------------------
// Remote input (StreamInput) — sanitization and tool translation
// ---------------------------------------------------------------------------

/// Sanitized pointer buttons, mapped from the X-style 1/2/3 numbering.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(target_os = "macos", derive(serde::Serialize))]
pub enum PointerButton {
    Left,
    Middle,
    Right,
}

impl TryFrom<u8> for PointerButton {
    type Error = InputError;
    fn try_from(button: u8) -> Result<Self, Self::Error> {
        match button {
            1 => Ok(PointerButton::Left),
            2 => Ok(PointerButton::Middle),
            3 => Ok(PointerButton::Right),
            other => Err(InputError::UnknownButton(other)),
        }
    }
}

/// Why a remote input event was rejected.
#[derive(Debug, Clone, PartialEq)]
pub enum InputError {
    /// NaN or infinite coordinates can never be clamped.
    NonFiniteCoordinate,
    /// Pointer buttons other than 1/2/3.
    UnknownButton(u8),
    /// Key name outside the alphanumeric + standard-XKB allowlist.
    DisallowedKey,
    /// Paste above the byte cap.
    PasteTooLarge(usize),
}

impl std::fmt::Display for InputError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            InputError::NonFiniteCoordinate => {
                write!(f, "coordinate was NaN or infinite")
            }
            InputError::UnknownButton(button) => write!(
                f,
                "unsupported pointer button {button} (use 1=left, 2=middle, 3=right)"
            ),
            InputError::DisallowedKey => write!(
                f,
                "key name rejected (alphanumeric or standard XKB names only)"
            ),
            InputError::PasteTooLarge(size) => write!(
                f,
                "clipboard paste of {size} bytes exceeds the {MAX_PASTE_BYTES} byte cap"
            ),
        }
    }
}

impl std::error::Error for InputError {}

/// An input event that passed sanitization.
#[derive(Debug, Clone, PartialEq)]
#[cfg_attr(target_os = "macos", derive(serde::Serialize))]
pub enum SanitizedEvent {
    PointerMove {
        x: f32,
        y: f32,
    },
    PointerDown {
        x: f32,
        y: f32,
        button: PointerButton,
    },
    PointerUp {
        x: f32,
        y: f32,
        button: PointerButton,
    },
    Scroll {
        dx: f32,
        dy: f32,
    },
    KeyDown {
        key: String,
    },
    KeyUp {
        key: String,
    },
    Paste {
        text: String,
    },
}

/// Clamp a normalized coordinate into `0.0..=1.0`; reject non-finite values.
pub fn clamp_coord(value: f32) -> Result<f32, InputError> {
    if value.is_finite() {
        Ok(value.clamp(0.0, 1.0))
    } else {
        Err(InputError::NonFiniteCoordinate)
    }
}

/// Clamp a scroll delta to a sane magnitude; reject non-finite values.
pub fn clamp_scroll(value: f32) -> Result<f32, InputError> {
    if value.is_finite() {
        Ok(value.clamp(-MAX_SCROLL_STEP, MAX_SCROLL_STEP))
    } else {
        Err(InputError::NonFiniteCoordinate)
    }
}

/// The complete allowlist of multi-character key names: standard XKB
/// keysyms plus the wtype modifier names. Anything else — shell
/// metacharacters, flags, made-up names — is rejected structurally.
pub const ALLOWED_KEY_NAMES: &[&str] = &[
    "Return",
    "space",
    "Tab",
    "Escape",
    "BackSpace",
    "Delete",
    "Insert",
    "Print",
    "Pause",
    "Menu",
    "Home",
    "End",
    "Page_Up",
    "Page_Down",
    "Left",
    "Right",
    "Up",
    "Down",
    "F1",
    "F2",
    "F3",
    "F4",
    "F5",
    "F6",
    "F7",
    "F8",
    "F9",
    "F10",
    "F11",
    "F12",
    "ctrl",
    "shift",
    "alt",
    "altgr",
    "super",
    "meta",
    "capslock",
    "numlock",
    "scrolllock",
];

/// Validate a key name: single ASCII alphanumeric characters, or an exact
/// allowlisted XKB name. This is the shell-injection defense: no string
/// containing whitespace, quotes, semicolons, or dashes can ever pass.
pub fn valid_xkb_key(key: &str) -> Option<&str> {
    let key = key.trim();
    if key.is_empty() || key.len() > MAX_KEY_NAME_BYTES {
        return None;
    }
    if key.len() == 1 {
        return key
            .bytes()
            .next()
            .is_some_and(|b| b.is_ascii_alphanumeric())
            .then_some(key);
    }
    ALLOWED_KEY_NAMES.iter().copied().find(|name| *name == key)
}

/// Validate and sanitize a raw [`InputEvent`]. Pure.
pub fn sanitize_input(event: &InputEvent) -> Result<SanitizedEvent, InputError> {
    match event {
        InputEvent::PointerMove { x_norm, y_norm } => Ok(SanitizedEvent::PointerMove {
            x: clamp_coord(*x_norm)?,
            y: clamp_coord(*y_norm)?,
        }),
        InputEvent::PointerDown {
            x_norm,
            y_norm,
            button,
        } => Ok(SanitizedEvent::PointerDown {
            x: clamp_coord(*x_norm)?,
            y: clamp_coord(*y_norm)?,
            button: PointerButton::try_from(*button)?,
        }),
        InputEvent::PointerUp {
            x_norm,
            y_norm,
            button,
        } => Ok(SanitizedEvent::PointerUp {
            x: clamp_coord(*x_norm)?,
            y: clamp_coord(*y_norm)?,
            button: PointerButton::try_from(*button)?,
        }),
        InputEvent::Scroll { dx, dy } => Ok(SanitizedEvent::Scroll {
            dx: clamp_scroll(*dx)?,
            dy: clamp_scroll(*dy)?,
        }),
        InputEvent::KeyDown { key } => Ok(SanitizedEvent::KeyDown {
            key: valid_xkb_key(key)
                .ok_or(InputError::DisallowedKey)?
                .to_string(),
        }),
        InputEvent::KeyUp { key } => Ok(SanitizedEvent::KeyUp {
            key: valid_xkb_key(key)
                .ok_or(InputError::DisallowedKey)?
                .to_string(),
        }),
        InputEvent::ClipboardPaste { text } => {
            if text.len() > MAX_PASTE_BYTES {
                return Err(InputError::PasteTooLarge(text.len()));
            }
            Ok(SanitizedEvent::Paste { text: text.clone() })
        }
    }
}

/// How a sanitized event should reach the desktop: which tool, which argv,
/// and what goes over stdin. All argv values are constructed from sanitized
/// data only, so there is no injection surface left to defend.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ToolPlan {
    /// `wtype -P/-p <key>` for key press/release.
    Wtype { args: Vec<String> },
    /// `ydotool move -a <x> <y>` / `ydotool click <code>` for pointer events.
    Ydotool { args: Vec<String> },
    /// `wl-copy` with the paste text on stdin (never in argv).
    WlCopy { text: String },
    /// Validated but not executable with the configured toolchain; logged
    /// gracefully instead of failing the stream.
    Unsupported { reason: String },
}

/// Linux input event codes accepted by ydotool's `click` subcommand.
pub fn ydotool_button_code(button: PointerButton) -> &'static str {
    match button {
        PointerButton::Left => "272",   // BTN_LEFT
        PointerButton::Right => "273",  // BTN_RIGHT
        PointerButton::Middle => "274", // BTN_MIDDLE
    }
}

/// Map a normalized coordinate pair to on-screen pixels, clamped to stay
/// just inside the display.
pub fn norm_to_pixels(x_norm: f32, y_norm: f32, display: (u32, u32)) -> Option<(u32, u32)> {
    let (w, h) = display;
    if w == 0 || h == 0 {
        return None;
    }
    let px = ((x_norm * w as f32).round() as i64).clamp(0, i64::from(w) - 1) as u32;
    let py = ((y_norm * h as f32).round() as i64).clamp(0, i64::from(h) - 1) as u32;
    Some((px, py))
}

/// Translate a sanitized event into a concrete tool plan. Pure.
///
/// Notes on coverage: `ydotool click` performs a full press+release, so a
/// standalone pointer-up has no mapping, and none of wtype/ydotool/wl-copy
/// can emit REL_WHEEL scroll events. Both cases return
/// [`ToolPlan::Unsupported`] and are logged gracefully rather than faked.
pub fn translate_input(event: &SanitizedEvent, display: Option<(u32, u32)>) -> Option<ToolPlan> {
    match event {
        SanitizedEvent::PointerMove { x, y } => {
            let (px, py) = norm_to_pixels(*x, *y, display?)?;
            Some(ToolPlan::Ydotool {
                args: vec!["move".into(), "-a".into(), px.to_string(), py.to_string()],
            })
        }
        SanitizedEvent::PointerDown { button, .. } => Some(ToolPlan::Ydotool {
            args: vec!["click".into(), ydotool_button_code(*button).to_string()],
        }),
        SanitizedEvent::PointerUp { .. } => Some(ToolPlan::Unsupported {
            reason: "ydotool `click` performs a full press+release; a standalone pointer-up has no mapping".into(),
        }),
        SanitizedEvent::Scroll { .. } => Some(ToolPlan::Unsupported {
            reason: "scrolling needs a REL_WHEEL-capable backend; wtype/ydotool/wl-copy cannot express wheel events".into(),
        }),
        SanitizedEvent::KeyDown { key } => Some(ToolPlan::Wtype {
            args: vec!["-P".into(), key.clone()],
        }),
        SanitizedEvent::KeyUp { key } => Some(ToolPlan::Wtype {
            args: vec!["-p".into(), key.clone()],
        }),
        SanitizedEvent::Paste { text } => Some(ToolPlan::WlCopy { text: text.clone() }),
    }
}

/// Whether remote input is permitted given the current window snapshot and
/// effective blocklist. Fails closed when any active or visible window matches
/// the blocklist, or when visible windows cannot be enumerated.
pub fn stream_input_allowed(snapshot: &WindowSnapshot, blocklist: &[String]) -> bool {
    !matches!(
        gate_frame_snapshot(snapshot, blocklist, StreamMode::FullDisplay),
        FrameGate::Blocked
    )
}

/// Entry point used by the IPC dispatcher for `AgentIpcMessage::StreamInput`.
///
/// Defense in depth: even though the daemon already gates on the remote
/// device's request, the agent refuses input unless the locally synced rules
/// have `allow_remote_input` enabled AND no active or visible window matches
/// the secret-manager blocklist (failing closed if visibility is unavailable);
/// then it sanitizes, translates, and runs the tool — logging gracefully when
/// wtype/ydotool/wl-copy are not installed instead of erroring.
pub async fn handle_stream_input_ticket(
    state: Arc<crate::AgentState>,
    event: InputEvent,
    ticket: Option<u64>,
) {
    let ticket = ticket.unwrap_or_else(|| state.next_input_ticket());
    struct FinishTicket<'a> {
        state: &'a crate::AgentState,
        ticket: u64,
    }
    impl Drop for FinishTicket<'_> {
        fn drop(&mut self) {
            self.state.finish_input(self.ticket);
        }
    }
    let _finish = FinishTicket {
        state: &state,
        ticket,
    };
    // Acquire the ordering slot before any reject path so a later ticket
    // cannot finish first and rewind `input_done`.
    let _guard = state.lock_input(ticket).await;
    let rules = state.rules().await;
    if !rules.allow_remote_input {
        log_warn("stream input refused: `allow_remote_input` is disabled in the local rules");
        return;
    }
    let sanitized = match sanitize_input(&event) {
        Ok(event) => event,
        Err(err) => {
            log_warn(&format!("stream input rejected: {err}"));
            return;
        }
    };
    if cfg!(target_os = "macos") {
        #[cfg(target_os = "macos")]
        let _ = tokio::time::timeout(
            Duration::from_secs(2),
            crate::macos::input(sanitized, &rules),
        )
        .await;
        return;
    }
    handle_linux_stream_input_with(
        &state,
        &rules,
        sanitized,
        query_window_snapshot,
        hyprland::query_monitor_size,
        execute_plan,
    )
    .await;
}

/// Testable core of Linux `handle_stream_input`: re-checks the active and
/// visible window blocklist (failing closed on query failure or unavailable
/// visibility) before resolving display geometry or executing any input tool.
pub async fn handle_linux_stream_input_with<S, SF, D, DF, E, EF>(
    state: &crate::AgentState,
    rules: &NotificationRules,
    sanitized: SanitizedEvent,
    snapshot_provider: S,
    display_provider: D,
    executor: E,
) where
    S: FnOnce() -> SF,
    SF: Future<Output = anyhow::Result<WindowSnapshot>>,
    D: FnOnce() -> DF,
    DF: Future<Output = anyhow::Result<Option<(u32, u32)>>>,
    E: FnOnce(ToolPlan) -> EF,
    EF: Future<Output = ()>,
{
    if !rules.allow_remote_input {
        log_warn("stream input refused: `allow_remote_input` is disabled in the local rules");
        return;
    }
    let releasing_held_key = matches!(
        &sanitized,
        SanitizedEvent::KeyUp { key } if state.key_was_pressed(key)
    );
    let blocklist = crate::screenshot::effective_blocklist(&[], rules);
    let snapshot = match snapshot_provider().await {
        Ok(snapshot) => snapshot,
        Err(err) => {
            if releasing_held_key {
                // Still release a key this session pressed so modifiers cannot stick.
            } else {
                log_warn(&format!(
                    "stream input refused: window visibility query failed: {err}"
                ));
                return;
            }
            WindowSnapshot::default()
        }
    };
    if !releasing_held_key && !stream_input_allowed(&snapshot, &blocklist) {
        log_warn(
            "stream input refused: blocked secret-manager window is visible or visibility is unavailable",
        );
        return;
    }
    match &sanitized {
        SanitizedEvent::KeyDown { key } => state.note_key_down(key),
        SanitizedEvent::KeyUp { key } => state.note_key_up(key),
        _ => {}
    }
    let display = match display_provider().await {
        Ok(size) => size,
        Err(err) => {
            log_warn(&format!("monitor size query failed: {err}"));
            None
        }
    };
    match translate_input(&sanitized, display) {
        Some(plan) => executor(plan).await,
        None => log_warn("pointer input dropped: display size unavailable"),
    }
}

async fn execute_plan(plan: ToolPlan) {
    match plan {
        ToolPlan::Wtype { args } => run_tool("wtype", &args, None).await,
        ToolPlan::Ydotool { args } => run_tool("ydotool", &args, None).await,
        ToolPlan::WlCopy { text } => run_tool("wl-copy", &[], Some(text)).await,
        ToolPlan::Unsupported { reason } => {
            log_info(&format!("input event declined: {reason}"));
        }
    }
}

/// Run one input tool. No shell is ever involved; missing binaries are a
/// graceful log line, not an error.
async fn run_tool(binary: &str, args: &[String], stdin_text: Option<String>) {
    let mut cmd = Command::new(binary);
    cmd.args(args)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let mut child = match stdin_text {
        Some(text) => {
            cmd.stdin(Stdio::piped());
            match cmd.spawn() {
                Ok(mut child) => {
                    if let Some(mut stdin) = child.stdin.take() {
                        tokio::spawn(async move {
                            let _ = stdin.write_all(text.as_bytes()).await;
                            // dropping stdin gives wl-copy the EOF it needs
                        });
                    }
                    child
                }
                Err(err) => return report_tool_spawn_failure(binary, &err),
            }
        }
        None => {
            cmd.stdin(Stdio::null());
            match cmd.spawn() {
                Ok(child) => child,
                Err(err) => return report_tool_spawn_failure(binary, &err),
            }
        }
    };
    let _ = tokio::time::timeout(TOOL_TIMEOUT, child.wait()).await;
}

fn report_tool_spawn_failure(binary: &str, err: &std::io::Error) {
    if err.kind() == std::io::ErrorKind::NotFound {
        log_info(&format!("{binary} is not installed; input event skipped"));
    } else {
        log_warn(&format!("failed to run {binary}: {err}"));
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use sudoloco_protocol::NotificationRules;

    use super::*;

    fn win(class: &str, title: &str) -> WindowContext {
        WindowContext {
            class_name: class.into(),
            title: title.into(),
            workspace: Some("1".into()),
            at: Some([10, 20]),
            size: Some([640, 480]),
        }
    }

    fn cfg(mode: StreamMode, fps: u8, max_width: u16, extra: &[&str]) -> EffectiveConfig {
        let request_blocklist: Vec<String> = extra.iter().map(|s| s.to_string()).collect();
        EffectiveConfig::resolve(
            mode,
            fps,
            max_width,
            &request_blocklist,
            &NotificationRules::default(),
        )
    }

    type ReadyWin = std::future::Ready<anyhow::Result<Option<WindowContext>>>;

    fn ready_win_provider(
        win_value: Option<WindowContext>,
    ) -> impl Fn() -> ReadyWin + Send + 'static {
        move || std::future::ready(Ok::<_, anyhow::Error>(win_value.clone()))
    }

    fn counting_win_provider(
        win_value: Option<WindowContext>,
        counter: Arc<AtomicUsize>,
    ) -> impl Fn() -> ReadyWin + Send + 'static {
        move || {
            counter.fetch_add(1, Ordering::SeqCst);
            std::future::ready(Ok::<_, anyhow::Error>(win_value.clone()))
        }
    }

    // ----- configuration -----

    #[test]
    fn fps_and_max_width_are_clamped() {
        assert_eq!(clamp_fps(0), FPS_MIN);
        assert_eq!(clamp_fps(1), 1);
        assert_eq!(clamp_fps(15), 15);
        assert_eq!(clamp_fps(30), FPS_MAX);
        assert_eq!(clamp_fps(255), FPS_MAX);

        assert_eq!(clamp_max_width(0), DEFAULT_MAX_WIDTH);
        assert_eq!(clamp_max_width(800), 800);
        assert_eq!(clamp_max_width(u16::MAX), MAX_WIDTH_CAP);

        assert_eq!(frame_interval(30), Duration::from_millis(33));
        assert_eq!(frame_interval(1), Duration::from_secs(1));
    }

    #[test]
    fn effective_config_always_enforces_the_default_blocklist() {
        // Even with the daemon sending nothing and the synced rules stripped,
        // the secret managers stay blocked.
        let mut rules = NotificationRules::default();
        rules.screenshot_blocklist.clear();
        let request = vec!["prose-notes".to_string()];
        let resolved = EffectiveConfig::resolve(StreamMode::ActiveWindow, 5, 800, &request, &rules);
        for must in [
            "deadbolt",
            "1password",
            "keepassxc",
            "bitwarden",
            "gnome-keyring",
            "prose-notes",
        ] {
            assert!(
                resolved.blocklist.iter().any(|p| p == must),
                "blocklist must contain {must}"
            );
        }
        assert_eq!(resolved.fps, 5);
        assert_eq!(resolved.max_width, 800);

        // Local rules' entries are merged in too.
        let mut rules = NotificationRules::default();
        rules.screenshot_blocklist.push("secrets-app".into());
        let resolved = EffectiveConfig::resolve(StreamMode::FullDisplay, 5, 0, &[], &rules);
        assert!(resolved.blocklist.iter().any(|p| p == "secrets-app"));
        assert_eq!(resolved.max_width, DEFAULT_MAX_WIDTH);
    }

    // ----- privacy gate -----

    #[test]
    fn gate_frame_enforces_the_blocklist_before_any_mode() {
        let config = cfg(StreamMode::FullDisplay, 5, 1280, &[]);
        let blocked = win("keepassxc", "Database - locked");
        for mode in [StreamMode::ActiveWindow, StreamMode::FullDisplay] {
            assert_eq!(
                gate_frame(Some(&blocked), &config.blocklist, mode),
                FrameGate::Blocked
            );
        }
        // Title-only hits are caught too.
        let titled = win("some-utility", "Open your Bitwarden vault");
        assert_eq!(
            gate_frame(Some(&titled), &config.blocklist, StreamMode::FullDisplay),
            FrameGate::Blocked
        );

        let safe = win("ghostty", "cargo test");
        assert_eq!(
            gate_frame(Some(&safe), &config.blocklist, StreamMode::ActiveWindow),
            FrameGate::Capture(Some("10,20 640x480".into()))
        );
        assert_eq!(
            gate_frame(Some(&safe), &config.blocklist, StreamMode::FullDisplay),
            FrameGate::Capture(None)
        );
        // No focused window or unusable geometry: skip, never capture.
        assert_eq!(
            gate_frame(None, &config.blocklist, StreamMode::ActiveWindow),
            FrameGate::Skip
        );
        let windowless = WindowContext {
            class_name: "ghostty".into(),
            title: "t".into(),
            workspace: None,
            at: None,
            size: None,
        };
        assert_eq!(
            gate_frame(
                Some(&windowless),
                &config.blocklist,
                StreamMode::ActiveWindow
            ),
            FrameGate::Skip
        );

        // Empty patterns never block anything.
        let empty_list = vec!["   ".to_string(), String::new()];
        assert!(!window_matches_blocklist(Some(&safe), &empty_list));
        assert!(!window_matches_blocklist(None, &["deadbolt".to_string()]));
    }

    #[test]
    fn blocked_stream_message_never_names_the_window() {
        match blocked_stream_message() {
            AgentIpcMessage::StreamBlocked { reason } => {
                assert_eq!(reason, BLOCKED_REASON);
                for leaked in ["deadbolt", "vault", "1password", "class", "title"] {
                    assert!(!reason.to_ascii_lowercase().contains(leaked));
                }
            }
            other => panic!("expected StreamBlocked, got {other:?}"),
        }
    }

    // ----- native pump lifecycle & blocklist end-to-end -----

    #[tokio::test]
    async fn pump_blocked_window_sends_stream_blocked_and_never_captures() {
        let (out_tx, mut out_rx) = mpsc::channel(8);
        let (_stop_tx, stop_rx) = watch::channel(true);
        // A blocked active window: the pump must stop before any capture.
        let provider = ready_win_provider(Some(win("1Password", "My vault secrets")));
        let pump = tokio::spawn(pump_native_with_provider(
            cfg(StreamMode::FullDisplay, 5, 1280, &[]),
            out_tx,
            stop_rx,
            provider,
        ));

        let msg = tokio::time::timeout(Duration::from_secs(2), out_rx.recv())
            .await
            .expect("timed out waiting for the blocked notification")
            .expect("channel closed");
        match msg {
            AgentIpcMessage::StreamBlocked { reason } => assert_eq!(reason, BLOCKED_REASON),
            other => panic!("expected StreamBlocked, got {other:?}"),
        }
        // The pump exits all by itself and never emits a frame.
        tokio::time::timeout(Duration::from_secs(2), pump)
            .await
            .expect("blocked pump must exit on its own")
            .expect("pump task panicked");
        assert!(
            out_rx.try_recv().is_err(),
            "no frame bytes may ever follow a blocked window"
        );
    }

    #[tokio::test]
    async fn pump_skips_without_a_window_and_stops_cleanly() {
        let (out_tx, mut out_rx) = mpsc::channel(8);
        let (stop_tx, stop_rx) = watch::channel(true);
        let calls = Arc::new(AtomicUsize::new(0));
        let provider = counting_win_provider(None, Arc::clone(&calls));

        let pump = tokio::spawn(pump_native_with_provider(
            cfg(StreamMode::ActiveWindow, 30, 1280, &[]),
            out_tx,
            stop_rx,
            provider,
        ));

        // With no focused window the gate skips every frame (ActiveWindow
        // mode never falls back to capturing the whole display), so the pump
        // only paces; a few provider calls prove it is ticking.
        tokio::time::sleep(Duration::from_millis(150)).await;
        assert!(calls.load(Ordering::SeqCst) >= 2, "pump should have ticked");

        stop_tx.send(false).unwrap();
        tokio::time::timeout(Duration::from_secs(2), pump)
            .await
            .expect("pump must stop promptly on StreamStop")
            .expect("pump task panicked");
        let after = calls.load(Ordering::SeqCst);
        tokio::time::sleep(Duration::from_millis(150)).await;
        assert_eq!(
            calls.load(Ordering::SeqCst),
            after,
            "the pump task must be gone after stop: zero idle CPU"
        );
        assert!(out_rx.try_recv().is_err(), "no frames without a window");
    }

    #[tokio::test]
    async fn manager_starts_replaces_and_stops_streams() {
        let mut manager = StreamManager::new();
        assert!(!manager.is_running());
        let (out_tx, _out_rx) = mpsc::channel(8);

        let first_calls = Arc::new(AtomicUsize::new(0));
        manager.start_with_provider(
            cfg(StreamMode::ActiveWindow, 30, 1280, &[]),
            counting_win_provider(None, Arc::clone(&first_calls)),
            out_tx.clone(),
        );
        assert!(manager.is_running());

        // A second StreamStart replaces the first stream.
        manager.start_with_provider(
            cfg(StreamMode::ActiveWindow, 30, 1280, &[]),
            ready_win_provider(None),
            out_tx.clone(),
        );
        assert!(manager.is_running());

        // The replaced pump must have been signalled to stop.
        tokio::time::sleep(Duration::from_millis(300)).await;
        let snapshot = first_calls.load(Ordering::SeqCst);
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(
            first_calls.load(Ordering::SeqCst),
            snapshot,
            "the replaced stream must be stopped"
        );

        manager.stop_and_join().await;
        assert!(!manager.is_running());
    }

    #[tokio::test]
    async fn manager_stop_and_shutdown_without_a_stream_are_noops() {
        let mut manager = StreamManager::new();
        manager.stop();
        manager.stop_and_join().await;
        manager.shutdown().await;
        assert!(!manager.is_running());
    }

    // ----- frame encoding -----

    #[test]
    fn encode_frame_jpeg_downscales_to_max_width() {
        let src = image::DynamicImage::ImageRgb8(image::ImageBuffer::from_pixel(
            2000,
            600,
            image::Rgb([120u8, 160, 200]),
        ));
        let mut png = Vec::new();
        let mut cursor = std::io::Cursor::new(&mut png);
        src.write_to(&mut cursor, image::ImageFormat::Png).unwrap();

        let (jpeg, width, height) = encode_frame_jpeg(&png, 800).unwrap();
        assert_eq!(&jpeg[..2], &[0xFF, 0xD8], "must be a JPEG");
        assert_eq!((width, height), (800, 240));
        let decoded = image::load_from_memory(&jpeg).unwrap();
        assert!(decoded.width() <= 800 && decoded.height() <= 800);
    }

    #[test]
    fn encode_frame_jpeg_keeps_small_frames_and_rejects_garbage() {
        let src = image::DynamicImage::ImageRgb8(image::ImageBuffer::from_pixel(
            64,
            64,
            image::Rgb([10u8, 20, 30]),
        ));
        let mut png = Vec::new();
        let mut cursor = std::io::Cursor::new(&mut png);
        src.write_to(&mut cursor, image::ImageFormat::Png).unwrap();

        let (jpeg, width, height) = encode_frame_jpeg(&png, 1280).unwrap();
        assert_eq!(&jpeg[..2], &[0xFF, 0xD8]);
        assert_eq!((width, height), (64, 64));

        assert!(encode_frame_jpeg(b"not an image", 1280).is_none());
        assert!(encode_frame_jpeg(b"", 1280).is_none());
    }

    #[test]
    fn annexb_keyframe_detection() {
        // 4-byte and 3-byte start codes, IDR (nal type 5) headers.
        assert!(is_annexb_keyframe(&[0x00, 0x00, 0x00, 0x01, 0x65, 0x88]));
        assert!(is_annexb_keyframe(&[0x00, 0x00, 0x01, 0x65]));
        // SPS/PPS in front of an IDR still counts as a keyframe.
        assert!(is_annexb_keyframe(&[
            0x00, 0x00, 0x00, 0x01, 0x67, 0x64, 0x00, 0x00, 0x00, 0x01, 0x68, 0xeb, 0xec, 0xb2,
            0x2c, 0x00, 0x00, 0x00, 0x01, 0x65, 0x88,
        ]));
        // Non-IDR slices, SPS alone, and garbage are not keyframes.
        assert!(!is_annexb_keyframe(&[0x00, 0x00, 0x00, 0x01, 0x41, 0x9a]));
        assert!(!is_annexb_keyframe(&[0x00, 0x00, 0x00, 0x01, 0x67, 0x42]));
        assert!(!is_annexb_keyframe(&[0x65, 0x88]));
        assert!(!is_annexb_keyframe(&[]));
    }

    #[test]
    fn encoder_argv_parsing_is_bounded() {
        assert_eq!(
            parse_encoder_argv("ffmpeg -f h264 pipe:-").unwrap(),
            vec![
                "ffmpeg".to_string(),
                "-f".to_string(),
                "h264".to_string(),
                "pipe:-".to_string()
            ]
        );
        assert_eq!(parse_encoder_argv(""), None);
        assert_eq!(parse_encoder_argv("   "), None);
        let too_many = (0..=MAX_ENCODER_ARGS)
            .map(|i| format!("a{i}"))
            .collect::<Vec<_>>()
            .join(" ");
        assert_eq!(parse_encoder_argv(&too_many), None);
        let too_long = format!("ffmpeg {}", "x".repeat(MAX_ENCODER_ARG_LEN + 1));
        assert_eq!(parse_encoder_argv(&too_long), None);
    }

    // ----- voxl loopback bridge: URL & WebSocket plumbing -----

    #[test]
    fn voxl_urls_must_be_plaintext_loopback_with_a_port() {
        let ok = parse_voxl_ws_url("ws://127.0.0.1:9000").unwrap();
        assert_eq!(
            ok,
            VoxlTarget {
                host: "127.0.0.1".into(),
                port: 9000,
                path: "/".into()
            }
        );

        let with_path = parse_voxl_ws_url("ws://localhost:8080/live").unwrap();
        assert_eq!(
            with_path,
            VoxlTarget {
                host: "localhost".into(),
                port: 8080,
                path: "/live".into()
            }
        );

        let ipv6 = parse_voxl_ws_url("ws://[::1]:9000").unwrap();
        assert_eq!(
            ipv6,
            VoxlTarget {
                host: "::1".into(),
                port: 9000,
                path: "/".into()
            }
        );

        // Whitespace is trimmed but nothing else is forgiven.
        assert_eq!(
            parse_voxl_ws_url("  ws://127.0.0.1:9000  ").unwrap().port,
            9000
        );

        for refused in [
            "",
            "   ",
            "http://127.0.0.1:9000",
            "wss://127.0.0.1:9000",
            "ws://10.1.2.3:9000",
            "ws://example.com:9000",
            "ws://127.0.0.1",            // no port
            "ws://127.0.0.1:0",          // zero port
            "ws://127.0.0.1:99999",      // out of range
            "ws://[::1]",                // unbracketed IPv6 without port
            "ws://127.0.0.1:9000/ha ha", // whitespace in path
            "unix:///run/voxl.sock",
            &"ws://127.0.0.1:9000/".repeat(40), // too long
        ] {
            assert!(
                parse_voxl_ws_url(refused).is_err(),
                "URL {refused:?} must be refused"
            );
        }
    }

    #[test]
    fn ws_handshake_request_and_acceptance() {
        let request = ws_handshake_request("127.0.0.1", 9000, "/voxl", "dGhlIHNhbXBsZQ==");
        assert!(request.starts_with("GET /voxl HTTP/1.1\r\n"));
        assert!(request.contains("Host: 127.0.0.1:9000\r\n"));
        assert!(request.contains("Upgrade: websocket\r\n"));
        assert!(request.contains("Connection: Upgrade\r\n"));
        assert!(request.contains("Sec-WebSocket-Key: dGhlIHNhbXBsZQ==\r\n"));
        assert!(request.ends_with("\r\n\r\n"));

        // IPv6 hosts get bracketed in the Host header.
        let ipv6 = ws_handshake_request("::1", 9000, "/", "k");
        assert!(ipv6.contains("Host: [::1]:9000\r\n"));

        assert!(is_ws_upgrade_accepted(
            "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n"
        ));
        assert!(!is_ws_upgrade_accepted("HTTP/1.1 404 Not Found\r\n\r\n"));
        assert!(!is_ws_upgrade_accepted(
            "HTTP/1.1 200 OK\r\nUpgrade: websocket\r\n\r\n"
        ));
        assert!(!is_ws_upgrade_accepted(""));
    }

    fn unwrap_complete(parsed: WsParse) -> WsParsedFrame {
        match parsed {
            WsParse::Complete(frame) => frame,
            other => panic!("expected a complete frame, got {other:?}"),
        }
    }

    #[test]
    fn parse_ws_frame_covers_all_length_encodings() {
        let short = unwrap_complete(parse_ws_frame(&[0x82, 0x03, b'a', b'b', b'c']));
        assert_eq!(
            (short.opcode, short.payload, short.consumed),
            (0x2, vec![b'a', b'b', b'c'], 5)
        );

        // 16-bit extended length.
        let mut ext = vec![0x82, 126, 0x01, 0x00];
        ext.extend(std::iter::repeat_n(0xAA, 256));
        let frame = unwrap_complete(parse_ws_frame(&ext));
        assert_eq!(frame.payload.len(), 256);
        assert_eq!(frame.consumed, 4 + 256);
        assert!(frame.payload.iter().all(|b| *b == 0xAA));

        // 64-bit extended length.
        let mut huge = vec![0x82, 127];
        huge.extend(70_000u64.to_be_bytes());
        huge.extend(std::iter::repeat_n(0x55, 70_000));
        let frame = unwrap_complete(parse_ws_frame(&huge));
        assert_eq!(frame.payload.len(), 70_000);
        assert_eq!(frame.consumed, 10 + 70_000);
    }

    #[test]
    fn parse_ws_frame_masks_need_more_and_invalid() {
        // Truncated frames need more bytes.
        assert_eq!(parse_ws_frame(&[]), WsParse::NeedMore);
        assert_eq!(parse_ws_frame(&[0x82]), WsParse::NeedMore);
        assert_eq!(parse_ws_frame(&[0x82, 0x05, 1, 2]), WsParse::NeedMore);
        assert_eq!(parse_ws_frame(&[0x82, 126]), WsParse::NeedMore);

        // RSV bits: no extensions are negotiated.
        assert!(matches!(parse_ws_frame(&[0xC2, 0x00]), WsParse::Invalid(_)));

        // Control frames over 125 bytes are a protocol violation.
        assert!(matches!(
            parse_ws_frame(&[0x89, 126, 0x00, 0x80]),
            WsParse::Invalid(_)
        ));

        // Frames above the ceiling are refused without being read.
        let mut giant = vec![0x82, 127];
        giant.extend((MAX_WS_FRAME_BYTES as u64 + 1).to_be_bytes());
        assert!(matches!(parse_ws_frame(&giant), WsParse::Invalid(_)));
    }

    #[test]
    fn client_frames_are_masked_and_round_trip() {
        let key = [0x01, 0x02, 0x03, 0x04];
        let frame = encode_ws_client_frame(0xA, b"pong", key).unwrap();
        assert_eq!(frame[0], 0x8A);
        assert!(frame[1] & 0x80 != 0, "client frames must be masked");
        assert_eq!(frame[1] & 0x7F, 4);
        assert_eq!(frame.len(), 2 + 4 + 4);

        // Server-side parser unmasks to the original payload.
        let parsed = unwrap_complete(parse_ws_frame(&frame));
        assert_eq!((parsed.opcode, parsed.payload), (0xA, b"pong".to_vec()));
        assert_eq!(parsed.consumed, frame.len());

        // Oversized control payloads are refused.
        let big = vec![0u8; 126];
        assert!(encode_ws_client_frame(0x8, &big, key).is_none());

        // Masking is a symmetric XOR.
        let mut data = b"payload".to_vec();
        apply_mask(&mut data, key);
        apply_mask(&mut data, key);
        assert_eq!(data, b"payload".to_vec());
    }

    #[tokio::test]
    async fn random_bytes_returns_the_requested_length() {
        assert_eq!(random_bytes(0).len(), 0);
        assert_eq!(random_bytes(16).len(), 16);
    }

    // ----- voxl bridge end-to-end over a real loopback socket -----

    /// A fake voxl-server: accepts, completes the WebSocket upgrade, and
    /// pushes one H.264 Annex-B chunk as a single binary frame.
    async fn spawn_fake_voxl_server(chunk: &'static [u8]) -> (u16, tokio::task::JoinHandle<()>) {
        use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            // Consume the client handshake (read until the blank line).
            let mut buf = Vec::new();
            loop {
                let mut tmp = [0u8; 512];
                match sock.read(&mut tmp).await {
                    Ok(0) => break,
                    Ok(n) => {
                        buf.extend_from_slice(&tmp[..n]);
                        if buf.windows(4).any(|w| w == b"\r\n\r\n") {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
            assert!(
                buf.windows(4).any(|w| w == b"\r\n\r\n"),
                "handshake received"
            );

            sock.write_all(
                b"HTTP/1.1 101 Switching Protocols\r\n\
                  Upgrade: websocket\r\n\
                  Connection: Upgrade\r\n\
                  Sec-WebSocket-Accept: k3pFAKEaccept==\r\n\
                  \r\n",
            )
            .await
            .unwrap();

            let mut frame = vec![0x82u8, chunk.len() as u8];
            frame.extend_from_slice(chunk);
            sock.write_all(&frame).await.unwrap();

            // Keep the socket open until the client disconnects.
            let mut sink = [0u8; 1024];
            loop {
                match sock.read(&mut sink).await {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {}
                }
            }
        });
        (port, server)
    }

    #[tokio::test]
    async fn voxl_bridge_relays_h264_chunks_as_stream_frames() {
        let chunk: &'static [u8] = &[0x00, 0x00, 0x01, 0x65, 0x88, 0x84, 0x00, 0x0F];
        let (port, server) = spawn_fake_voxl_server(chunk).await;
        let target = VoxlTarget {
            host: "127.0.0.1".into(),
            port,
            path: "/".into(),
        };

        let (out_tx, mut out_rx) = mpsc::channel(8);
        let (stop_tx, stop_rx) = watch::channel(true);
        let provider = ready_win_provider(Some(win("ghostty", "cargo test")));

        let pump = tokio::spawn(pump_voxl_with_provider(
            cfg(StreamMode::FullDisplay, 5, 1280, &[]),
            target,
            out_tx,
            stop_rx,
            provider,
        ));

        let msg = tokio::time::timeout(Duration::from_secs(3), out_rx.recv())
            .await
            .expect("timed out waiting for the relayed chunk")
            .expect("channel closed");
        match msg {
            AgentIpcMessage::StreamFrame {
                seq,
                width,
                height,
                keyframe,
                codec,
                data_b64,
                ..
            } => {
                assert_eq!((seq, width, height), (0, 0, 0));
                assert_eq!(codec, CODEC_H264);
                assert!(keyframe, "the chunk starts with an IDR NAL");
                assert_eq!(data_b64, B64.encode(chunk));
            }
            other => panic!("expected StreamFrame, got {other:?}"),
        }

        // StreamStop: the pump must exit promptly and relay nothing else.
        stop_tx.send(false).unwrap();
        tokio::time::timeout(Duration::from_secs(3), pump)
            .await
            .expect("pump must stop promptly")
            .expect("pump task panicked");
        assert!(out_rx.try_recv().is_err());
        let _ = tokio::time::timeout(Duration::from_secs(3), server).await;
    }

    #[tokio::test]
    async fn voxl_bridge_blocks_before_relaying_any_chunk() {
        let chunk: &'static [u8] = &[0x00, 0x00, 0x01, 0x65, 0x01];
        let (port, server) = spawn_fake_voxl_server(chunk).await;
        let target = VoxlTarget {
            host: "127.0.0.1".into(),
            port,
            path: "/".into(),
        };

        let (out_tx, mut out_rx) = mpsc::channel(8);
        let (_stop_tx, stop_rx) = watch::channel(true);
        // The active window is a blocked secret manager.
        let provider = ready_win_provider(Some(win("gnome-keyring", "signon-ui")));

        let pump = tokio::spawn(pump_voxl_with_provider(
            cfg(StreamMode::FullDisplay, 5, 1280, &[]),
            target,
            out_tx,
            stop_rx,
            provider,
        ));

        let msg = tokio::time::timeout(Duration::from_secs(3), out_rx.recv())
            .await
            .expect("timed out waiting for the blocked notification")
            .expect("channel closed");
        match msg {
            AgentIpcMessage::StreamBlocked { reason } => assert_eq!(reason, BLOCKED_REASON),
            other => panic!("expected StreamBlocked, got {other:?}"),
        }
        tokio::time::timeout(Duration::from_secs(3), pump)
            .await
            .expect("the blocked bridge must stop on its own")
            .expect("pump task panicked");
        assert!(
            out_rx.try_recv().is_err(),
            "no chunk bytes may be relayed while a blocked window is active"
        );
        let _ = tokio::time::timeout(Duration::from_secs(3), server).await;
    }

    // ----- remote input sanitization -----

    #[test]
    fn pointer_coordinates_are_clamped_into_unit_range() {
        let ev = InputEvent::PointerMove {
            x_norm: 1.7,
            y_norm: -0.3,
        };
        assert_eq!(
            sanitize_input(&ev).unwrap(),
            SanitizedEvent::PointerMove { x: 1.0, y: 0.0 }
        );

        for bad in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
            let ev = InputEvent::PointerMove {
                x_norm: bad,
                y_norm: 0.5,
            };
            assert_eq!(sanitize_input(&ev), Err(InputError::NonFiniteCoordinate));
        }

        let down = InputEvent::PointerDown {
            x_norm: 0.0,
            y_norm: 1.0,
            button: 1,
        };
        assert_eq!(
            sanitize_input(&down).unwrap(),
            SanitizedEvent::PointerDown {
                x: 0.0,
                y: 1.0,
                button: PointerButton::Left
            }
        );
    }

    #[test]
    fn pointer_buttons_are_restricted_to_left_middle_right() {
        for (raw, expect) in [
            (1u8, PointerButton::Left),
            (2u8, PointerButton::Middle),
            (3u8, PointerButton::Right),
        ] {
            let ev = InputEvent::PointerUp {
                x_norm: 0.5,
                y_norm: 0.5,
                button: raw,
            };
            assert_eq!(
                sanitize_input(&ev).unwrap(),
                SanitizedEvent::PointerUp {
                    x: 0.5,
                    y: 0.5,
                    button: expect
                }
            );
        }
        for bad in [0u8, 4, 9, 255] {
            let ev = InputEvent::PointerDown {
                x_norm: 0.5,
                y_norm: 0.5,
                button: bad,
            };
            assert_eq!(sanitize_input(&ev), Err(InputError::UnknownButton(bad)));
        }
    }

    #[test]
    fn key_allowlist_rejects_everything_but_standard_xkb_names() {
        for good in [
            "a",
            "Z",
            "9",
            "Return",
            "space",
            "Tab",
            "Escape",
            "BackSpace",
            "Delete",
            "F5",
            "ctrl",
            "shift",
            "alt",
            "super",
            "Page_Up",
        ] {
            assert!(valid_xkb_key(good).is_some(), "{good} should be allowed");
        }
        // Single alphanumerics survive a trim.
        assert_eq!(valid_xkb_key(" a "), Some("a"));

        for evil in [
            "",
            "   ",
            "a b",
            "Return;rm -rf /",
            "ctrl;ls",
            "$(id)",
            "`id`",
            "a|b",
            "a&b",
            "a>b",
            "<x>",
            "a\\b",
            "\"quoted\"",
            "'quoted'",
            "-P",
            "--help",
            "-k a",
            "0x41",
            "ke\ny",
            "ke\ty",
            "é",
            "FFFFFFFFFFFFFFFFFFFFFFFFF", // 25 chars: too long
            "return",                    // wrong case: XKB names are exact
        ] {
            assert!(valid_xkb_key(evil).is_none(), "{evil:?} must be rejected");
        }
        // And the sanitized form is exactly the validated key.
        let ev = InputEvent::KeyDown {
            key: " Return ".into(),
        };
        assert_eq!(
            sanitize_input(&ev).unwrap(),
            SanitizedEvent::KeyDown {
                key: "Return".into()
            }
        );
        let ev = InputEvent::KeyUp {
            key: "Return;rm".into(),
        };
        assert_eq!(sanitize_input(&ev), Err(InputError::DisallowedKey));
    }

    #[test]
    fn scroll_deltas_are_clamped_and_pastes_capped() {
        let ev = InputEvent::Scroll { dx: 1e9, dy: -1e9 };
        assert_eq!(
            sanitize_input(&ev).unwrap(),
            SanitizedEvent::Scroll {
                dx: MAX_SCROLL_STEP,
                dy: -MAX_SCROLL_STEP
            }
        );

        let small = InputEvent::ClipboardPaste {
            text: "hello world".into(),
        };
        assert_eq!(
            sanitize_input(&small).unwrap(),
            SanitizedEvent::Paste {
                text: "hello world".into()
            }
        );
        let big = InputEvent::ClipboardPaste {
            text: "x".repeat(MAX_PASTE_BYTES + 1),
        };
        assert_eq!(
            sanitize_input(&big),
            Err(InputError::PasteTooLarge(MAX_PASTE_BYTES + 1))
        );
    }

    #[test]
    fn norm_to_pixels_clamps_into_the_display() {
        assert_eq!(norm_to_pixels(0.5, 0.5, (1920, 1080)), Some((960, 540)));
        assert_eq!(norm_to_pixels(1.0, 1.0, (1920, 1080)), Some((1919, 1079)));
        assert_eq!(norm_to_pixels(0.0, 0.0, (10, 10)), Some((0, 0)));
        assert_eq!(norm_to_pixels(0.5, 0.5, (0, 10)), None);
        assert_eq!(norm_to_pixels(0.5, 0.5, (10, 0)), None);
    }

    #[test]
    fn translate_input_builds_safe_tool_argv() {
        let display = Some((1920u32, 1080u32));

        let mv = SanitizedEvent::PointerMove { x: 0.5, y: 0.5 };
        assert_eq!(
            translate_input(&mv, display),
            Some(ToolPlan::Ydotool {
                args: vec!["move".into(), "-a".into(), "960".into(), "540".into()]
            })
        );
        // Clamped coordinates stay on-screen.
        let corner = SanitizedEvent::PointerMove { x: 1.0, y: 1.0 };
        assert_eq!(
            translate_input(&corner, display),
            Some(ToolPlan::Ydotool {
                args: vec!["move".into(), "-a".into(), "1919".into(), "1079".into()]
            })
        );
        // Without a display size, pointer moves are declined, not guessed.
        assert!(translate_input(&mv, None).is_none());

        let down = SanitizedEvent::PointerDown {
            x: 0.1,
            y: 0.2,
            button: PointerButton::Right,
        };
        assert_eq!(
            translate_input(&down, display),
            Some(ToolPlan::Ydotool {
                args: vec!["click".into(), "273".into()]
            })
        );

        let key_down = SanitizedEvent::KeyDown {
            key: "Return".into(),
        };
        assert_eq!(
            translate_input(&key_down, None),
            Some(ToolPlan::Wtype {
                args: vec!["-P".into(), "Return".into()]
            })
        );
        let key_up = SanitizedEvent::KeyUp { key: "a".into() };
        assert_eq!(
            translate_input(&key_up, None),
            Some(ToolPlan::Wtype {
                args: vec!["-p".into(), "a".into()]
            })
        );

        let paste = SanitizedEvent::Paste { text: "hi".into() };
        assert_eq!(
            translate_input(&paste, None),
            Some(ToolPlan::WlCopy { text: "hi".into() })
        );

        // Events the CLI tooling cannot express are declined gracefully.
        let up = SanitizedEvent::PointerUp {
            x: 0.0,
            y: 0.0,
            button: PointerButton::Left,
        };
        assert!(matches!(
            translate_input(&up, display),
            Some(ToolPlan::Unsupported { .. })
        ));
        let scroll = SanitizedEvent::Scroll { dx: 0.0, dy: -3.0 };
        assert!(matches!(
            translate_input(&scroll, display),
            Some(ToolPlan::Unsupported { .. })
        ));

        // Every generated argv is free of shell metacharacters by construction.
        if let Some(ToolPlan::Ydotool { args }) = translate_input(&mv, display) {
            for arg in &args {
                assert!(
                    arg.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'),
                    "unsafe argv token {arg:?}"
                );
            }
        } else {
            panic!("expected a ydotool plan");
        }
    }

    #[test]
    fn full_display_blocks_when_unfocused_visible_window_matches_blocklist() {
        let bl = vec!["1password".to_string()];
        let terminal = WindowContext {
            class_name: "ghostty".into(),
            title: "cargo test".into(),
            workspace: Some("1".into()),
            at: Some([0, 0]),
            size: Some([1280, 1440]),
        };
        let vault = WindowContext {
            class_name: "1Password".into(),
            title: "Secrets".into(),
            workspace: Some("1".into()),
            at: Some([1280, 0]),
            size: Some([1280, 1440]),
        };
        let snapshot = WindowSnapshot {
            active: Some(terminal),
            visible: Some(vec![vault]),
        };
        assert_eq!(
            gate_frame_snapshot(&snapshot, &bl, StreamMode::FullDisplay),
            FrameGate::Blocked
        );
    }

    #[test]
    fn full_display_allows_when_no_visible_window_matches_blocklist() {
        let bl = vec!["1password".to_string()];
        let terminal = WindowContext {
            class_name: "ghostty".into(),
            title: "cargo test".into(),
            workspace: Some("1".into()),
            at: Some([0, 0]),
            size: Some([1280, 1440]),
        };
        let browser = WindowContext {
            class_name: "firefox".into(),
            title: "Docs".into(),
            workspace: Some("1".into()),
            at: Some([1280, 0]),
            size: Some([1280, 1440]),
        };
        // A blocked app on a hidden workspace is absent from `visible`, so
        // full-display capture remains usable.
        let snapshot = WindowSnapshot {
            active: Some(terminal.clone()),
            visible: Some(vec![terminal, browser]),
        };
        assert_eq!(
            gate_frame_snapshot(&snapshot, &bl, StreamMode::FullDisplay),
            FrameGate::Capture(None)
        );
    }

    #[test]
    fn full_display_fails_closed_when_visible_windows_cannot_be_enumerated() {
        let bl = vec!["1password".to_string()];
        let snapshot = WindowSnapshot {
            active: Some(win("ghostty", "cargo test")),
            visible: None,
        };
        assert_eq!(
            gate_frame_snapshot(&snapshot, &bl, StreamMode::FullDisplay),
            FrameGate::Blocked
        );
    }

    #[test]
    fn active_window_allows_non_overlapping_blocked_window_and_blocks_overlapping_one() {
        let bl = vec!["1password".to_string()];
        let terminal = WindowContext {
            class_name: "ghostty".into(),
            title: "cargo test".into(),
            workspace: Some("1".into()),
            at: Some([0, 0]),
            size: Some([1000, 1000]),
        };
        let side_by_side_vault = WindowContext {
            class_name: "1Password".into(),
            title: "Secrets".into(),
            workspace: Some("1".into()),
            at: Some([1000, 0]),
            size: Some([1000, 1000]),
        };
        let non_overlapping = WindowSnapshot {
            active: Some(terminal.clone()),
            visible: Some(vec![terminal.clone(), side_by_side_vault]),
        };
        assert_eq!(
            gate_frame_snapshot(&non_overlapping, &bl, StreamMode::ActiveWindow),
            FrameGate::Capture(Some("0,0 1000x1000".into()))
        );

        let floating_vault = WindowContext {
            class_name: "1Password".into(),
            title: "Quick Access".into(),
            workspace: Some("1".into()),
            at: Some([400, 300]),
            size: Some([500, 300]),
        };
        let overlapping = WindowSnapshot {
            active: Some(terminal.clone()),
            visible: Some(vec![terminal, floating_vault]),
        };
        assert_eq!(
            gate_frame_snapshot(&overlapping, &bl, StreamMode::ActiveWindow),
            FrameGate::Blocked
        );
    }

    #[tokio::test]
    async fn linux_stream_input_drops_when_focused_or_visible_secret_manager_is_present() {
        let mut rules = NotificationRules::default();
        rules.allow_remote_input = true;

        let terminal = win("ghostty", "cargo test");
        let focused_secret = win("Deadbolt", "Vault");
        let visible_secret = win("bitwarden", "Vault");

        let cases = [
            // Focused secret manager
            WindowSnapshot {
                active: Some(focused_secret.clone()),
                visible: Some(vec![focused_secret]),
            },
            // Unfocused visible secret manager
            WindowSnapshot {
                active: Some(terminal.clone()),
                visible: Some(vec![terminal.clone(), visible_secret]),
            },
            // Visibility unavailable -> fail closed
            WindowSnapshot {
                active: Some(terminal),
                visible: None,
            },
        ];

        for snapshot in cases {
            for event in [
                SanitizedEvent::KeyDown { key: "a".into() },
                SanitizedEvent::PointerMove { x: 0.5, y: 0.5 },
                SanitizedEvent::Paste {
                    text: "echo hi".into(),
                },
            ] {
                let executed = Arc::new(AtomicUsize::new(0));
                let executed_clone = Arc::clone(&executed);
                let snap = snapshot.clone();
                let state = crate::AgentState::new();
                handle_linux_stream_input_with(
                    &state,
                    &rules,
                    event,
                    move || std::future::ready(Ok(snap)),
                    || std::future::ready(Ok(Some((1920, 1080)))),
                    move |_plan| {
                        executed_clone.fetch_add(1, Ordering::SeqCst);
                        std::future::ready(())
                    },
                )
                .await;
                assert_eq!(
                    executed.load(Ordering::SeqCst),
                    0,
                    "blocked or unknown snapshot must drop input without executing tool"
                );
            }
        }
    }

    #[tokio::test]
    async fn linux_stream_input_fails_closed_on_snapshot_error_and_even_with_cleared_rules_blocklist()
     {
        let mut rules = NotificationRules::default();
        rules.allow_remote_input = true;
        rules.screenshot_blocklist.clear();

        // Snapshot provider error -> fail closed.
        let executed = Arc::new(AtomicUsize::new(0));
        let executed_first = Arc::clone(&executed);
        let state = crate::AgentState::new();
        handle_linux_stream_input_with(
            &state,
            &rules,
            SanitizedEvent::KeyDown {
                key: "Return".into(),
            },
            || std::future::ready(Err(anyhow::anyhow!("hyprctl unavailable"))),
            || std::future::ready(Ok(Some((1920, 1080)))),
            move |_plan| {
                executed_first.fetch_add(1, Ordering::SeqCst);
                std::future::ready(())
            },
        )
        .await;
        assert_eq!(executed.load(Ordering::SeqCst), 0);

        // Default secret managers remain blocked even if rules.screenshot_blocklist is empty.
        let terminal = win("ghostty", "cargo test");
        let keepass = win("keepassxc", "Database");
        let snapshot = WindowSnapshot {
            active: Some(terminal.clone()),
            visible: Some(vec![terminal, keepass]),
        };
        let executed_second = Arc::clone(&executed);
        handle_linux_stream_input_with(
            &state,
            &rules,
            SanitizedEvent::KeyDown { key: "a".into() },
            move || std::future::ready(Ok(snapshot)),
            || std::future::ready(Ok(Some((1920, 1080)))),
            move |_plan| {
                executed_second.fetch_add(1, Ordering::SeqCst);
                std::future::ready(())
            },
        )
        .await;
        assert_eq!(executed.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn linux_stream_input_executes_when_all_visible_windows_are_safe() {
        let mut rules = NotificationRules::default();
        rules.allow_remote_input = true;

        let terminal = win("ghostty", "cargo test");
        let browser = win("firefox", "Docs");
        let snapshot = WindowSnapshot {
            active: Some(terminal.clone()),
            visible: Some(vec![terminal, browser]),
        };

        let plans = Arc::new(tokio::sync::Mutex::new(Vec::new()));
        let plans_clone = Arc::clone(&plans);
        let state = crate::AgentState::new();
        handle_linux_stream_input_with(
            &state,
            &rules,
            SanitizedEvent::KeyDown { key: "a".into() },
            move || std::future::ready(Ok(snapshot)),
            || std::future::ready(Ok(Some((1920, 1080)))),
            move |plan| {
                let plans = Arc::clone(&plans_clone);
                async move {
                    plans.lock().await.push(plan);
                }
            },
        )
        .await;

        let recorded = plans.lock().await;
        assert_eq!(
            *recorded,
            vec![ToolPlan::Wtype {
                args: vec!["-P".into(), "a".into()]
            }]
        );
    }

    #[tokio::test]
    async fn linux_stream_input_releases_held_keys_when_a_blocked_window_appears() {
        let mut rules = NotificationRules::default();
        rules.allow_remote_input = true;
        let state = crate::AgentState::new();
        state.note_key_down("shift");

        let terminal = win("ghostty", "cargo test");
        let secret = win("1Password", "Vault");
        let snapshot = WindowSnapshot {
            active: Some(terminal.clone()),
            visible: Some(vec![terminal, secret]),
        };
        let executed = Arc::new(AtomicUsize::new(0));
        let executed_clone = Arc::clone(&executed);
        handle_linux_stream_input_with(
            &state,
            &rules,
            SanitizedEvent::KeyUp {
                key: "shift".into(),
            },
            move || std::future::ready(Ok(snapshot)),
            || std::future::ready(Ok(Some((1920, 1080)))),
            move |_plan| {
                executed_clone.fetch_add(1, Ordering::SeqCst);
                std::future::ready(())
            },
        )
        .await;
        assert_eq!(executed.load(Ordering::SeqCst), 1);
        assert!(!state.key_was_pressed("shift"));
    }

    #[tokio::test]
    async fn rejected_input_tickets_do_not_stall_later_events() {
        let state = Arc::new(crate::AgentState::new());
        let mut rules = NotificationRules::default();
        rules.allow_remote_input = true;
        state.set_rules(rules).await;

        let t0 = state.next_input_ticket();
        let t1 = state.next_input_ticket();
        let t2 = state.next_input_ticket();

        let started = Arc::new(tokio::sync::Notify::new());
        let release = Arc::new(tokio::sync::Notify::new());
        let holder = {
            let state = Arc::clone(&state);
            let started = Arc::clone(&started);
            let release = Arc::clone(&release);
            tokio::spawn(async move {
                {
                    let _guard = state.lock_input(t0).await;
                    started.notify_one();
                    release.notified().await;
                }
                state.finish_input(t0);
            })
        };
        started.notified().await;

        let rejected = {
            let state = Arc::clone(&state);
            tokio::spawn(async move {
                handle_stream_input_ticket(
                    state,
                    InputEvent::KeyDown {
                        key: "not a valid key!".into(),
                    },
                    Some(t1),
                )
                .await;
            })
        };
        let later = {
            let state = Arc::clone(&state);
            tokio::spawn(async move {
                handle_stream_input_ticket(
                    state,
                    InputEvent::KeyDown { key: "a".into() },
                    Some(t2),
                )
                .await;
            })
        };

        tokio::time::sleep(Duration::from_millis(30)).await;
        release.notify_one();
        holder.await.unwrap();
        tokio::time::timeout(Duration::from_secs(2), async {
            rejected.await.unwrap();
            later.await.unwrap();
        })
        .await
        .expect("rejected tickets must not stall later input");
        assert_eq!(
            state.input_done.load(std::sync::atomic::Ordering::SeqCst),
            3
        );
    }
}
