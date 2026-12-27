//! Screenshot policy and capture for `ContextRequest` handling.
//!
//! * `decide_capture` is the single pure policy point combining the daemon's
//!   request, the local `NotificationRules`, the request's blocklist, and the
//!   active window: blocked windows, effective mode, and geometry all get
//!   decided here, fully unit-testable.
//! * `capture` runs `grim` — native JPEG (`-t jpeg`) where available, PNG
//!   fallback re-encoded through the `image` crate — and downscales oversized
//!   captures to a compact JPEG so `ContextResponse` payloads stay small.

#[cfg(not(target_os = "macos"))]
use std::process::Stdio;
#[cfg(not(target_os = "macos"))]
use std::time::Duration;

use sudoloco_protocol::{NotificationRules, ScreenshotMode, WindowContext};

/// JPEG quality used for grim's native encoder and the `image` fallback.
pub const JPEG_QUALITY: u8 = 78;
/// Longest edge kept when a capture is downscaled.
pub const MAX_EDGE_PX: u32 = 1280;
/// Captures larger than this are downscaled and re-encoded to JPEG.
pub const REENCODE_ABOVE_BYTES: usize = 900 * 1024;
/// grim must finish within this budget or the response carries no image.
#[cfg(not(target_os = "macos"))]
const GRIM_TIMEOUT: Duration = Duration::from_secs(10);

/// What a `ContextRequest` should actually capture, after all policy inputs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CaptureDecision {
    /// The active window matches the local rules' or the request's blocklist
    /// (deadbolt, 1password, keepassxc, bitwarden, gnome-keyring, ...).
    /// Withhold both the screenshot and the window context itself so the
    /// blocked window's title cannot leak either.
    BlockedByPolicy,
    /// Effective mode is `Off`, or the mode is `ActiveWindow` but there is no
    /// focused window with geometry. Capture nothing.
    Off,
    /// Capture the focused window: `grim -g "X,Y WxH" -`.
    ActiveWindow(String),
    /// Capture the whole display: `grim -`.
    FullDisplay,
}

fn rank(mode: ScreenshotMode) -> u8 {
    match mode {
        ScreenshotMode::Off => 0,
        ScreenshotMode::ActiveWindow => 1,
        ScreenshotMode::FullDisplay => 2,
    }
}

/// The least intrusive of the daemon's requested mode and the local rules:
/// the agent never captures *more* than the user's own rules allow.
pub fn effective_screenshot_mode(
    requested: ScreenshotMode,
    rules: &NotificationRules,
) -> ScreenshotMode {
    if rank(rules.screenshot_mode) < rank(requested) {
        rules.screenshot_mode
    } else {
        requested
    }
}

/// Merge the non-negotiable default secret-manager blocklist, the local
/// rules' blocklist, and any request-specific blocklist.
pub fn effective_blocklist(
    request_blocklist: &[String],
    rules: &NotificationRules,
) -> Vec<String> {
    let mut blocklist: Vec<String> = crate::stream::DEFAULT_STREAM_BLOCKLIST
        .iter()
        .map(|s| (*s).to_string())
        .collect();
    blocklist.extend(rules.screenshot_blocklist.iter().cloned());
    blocklist.extend(request_blocklist.iter().cloned());
    blocklist
}

/// Blocklist enforcement: the local rules' list AND the list the daemon
/// attached to this request, with the same substring semantics as
/// `NotificationRules::is_window_blocked` (case-insensitive, matched against
/// both class name and title).
pub fn window_blocked(
    win: Option<&WindowContext>,
    request_blocklist: &[String],
    rules: &NotificationRules,
) -> bool {
    if rules.is_window_blocked(win) {
        return true;
    }
    let Some(win) = win else {
        return false;
    };
    let class_l = win.class_name.to_ascii_lowercase();
    let title_l = win.title.to_ascii_lowercase();
    request_blocklist.iter().any(|pattern| {
        let p = pattern.trim().to_ascii_lowercase();
        !p.is_empty() && (class_l.contains(&p) || title_l.contains(&p))
    })
}

/// `grim -g` geometry string, `"X,Y WxH"`, for a window with usable geometry.
pub fn geometry_arg(win: Option<&WindowContext>) -> Option<String> {
    let win = win?;
    let [x, y] = win.at?;
    let [w, h] = win.size?;
    if w <= 0 || h <= 0 {
        return None;
    }
    Some(format!("{x},{y} {w}x{h}"))
}

/// Decide what a `ContextRequest` should capture from a full window snapshot
/// (`active` + all `visible` windows on active workspaces). Pure; fully unit-tested.
pub fn decide_capture_snapshot(
    requested: ScreenshotMode,
    request_blocklist: &[String],
    rules: &NotificationRules,
    snapshot: &crate::stream::WindowSnapshot,
) -> CaptureDecision {
    let blocklist = effective_blocklist(request_blocklist, rules);
    if crate::stream::window_matches_blocklist(snapshot.active.as_ref(), &blocklist) {
        return CaptureDecision::BlockedByPolicy;
    }
    match effective_screenshot_mode(requested, rules) {
        ScreenshotMode::Off => CaptureDecision::Off,
        ScreenshotMode::ActiveWindow => {
            if geometry_arg(snapshot.active.as_ref()).is_some()
                && !cfg!(target_os = "macos")
                && snapshot.visible.is_none()
                && crate::stream::has_effective_blocklist(&blocklist)
            {
                return CaptureDecision::BlockedByPolicy;
            }
            match crate::stream::gate_frame_snapshot(
                snapshot,
                &blocklist,
                sudoloco_protocol::StreamMode::ActiveWindow,
            ) {
                crate::stream::FrameGate::Blocked => CaptureDecision::BlockedByPolicy,
                crate::stream::FrameGate::Skip => CaptureDecision::Off,
                crate::stream::FrameGate::Capture(Some(geo)) => CaptureDecision::ActiveWindow(geo),
                crate::stream::FrameGate::Capture(None) => CaptureDecision::Off,
            }
        }
        ScreenshotMode::FullDisplay => {
            match crate::stream::gate_frame_snapshot(
                snapshot,
                &blocklist,
                sudoloco_protocol::StreamMode::FullDisplay,
            ) {
                crate::stream::FrameGate::Blocked => CaptureDecision::BlockedByPolicy,
                crate::stream::FrameGate::Skip => CaptureDecision::Off,
                crate::stream::FrameGate::Capture(_) => CaptureDecision::FullDisplay,
            }
        }
    }
}

/// Capture per the decision.
///
/// `Ok(None)` on every graceful failure (no grim, grim error, timeout, or an
/// undecodable fallback image): the response simply omits the screenshot.
pub async fn capture(decision: &CaptureDecision) -> anyhow::Result<Option<Vec<u8>>> {
    let geo: Option<String> = match decision {
        CaptureDecision::BlockedByPolicy | CaptureDecision::Off => return Ok(None),
        CaptureDecision::ActiveWindow(geo) => Some(geo.clone()),
        CaptureDecision::FullDisplay => None,
    };

    // Preferred path: grim's native JPEG encoder, no re-encode needed.
    let mut args: Vec<String> = vec![
        "-t".into(),
        "jpeg".into(),
        "-q".into(),
        JPEG_QUALITY.to_string(),
    ];
    if let Some(geo) = &geo {
        args.push("-g".into());
        args.push(geo.clone());
    }
    args.push("-".into());
    if let Some(jpeg) = run_grim(&args).await? {
        if jpeg.len() > REENCODE_ABOVE_BYTES
            && let Some(compact) = reencode_compact(&jpeg, MAX_EDGE_PX, JPEG_QUALITY)
        {
            return Ok(Some(compact));
        }
        return Ok(Some(jpeg));
    }

    // Fallback: older grim without `-t jpeg`, or JPEG output refused.
    let mut args = Vec::new();
    if let Some(geo) = &geo {
        args.push("-g".into());
        args.push(geo.clone());
    }
    args.push("-".into());
    if let Some(png) = run_grim(&args).await? {
        return Ok(reencode_compact(&png, MAX_EDGE_PX, JPEG_QUALITY));
    }
    Ok(None)
}

/// Run `grim` with the given argv. Shared with the Phase 3 live-peek
/// stream. `Ok(None)` on every graceful failure (missing binary, non-zero
/// exit, empty output, timeout).
#[cfg(target_os = "macos")]
pub(crate) use crate::macos::capture as run_grim;
#[cfg(not(target_os = "macos"))]
pub(crate) async fn run_grim(args: &[String]) -> anyhow::Result<Option<Vec<u8>>> {
    let run = tokio::process::Command::new("grim")
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output();
    let output = match tokio::time::timeout(GRIM_TIMEOUT, run).await {
        Ok(output) => output?,
        Err(_) => return Ok(None), // grim hung; give up on this capture
    };
    if !output.status.success() {
        return Ok(None);
    }
    let bytes = output.stdout;
    if bytes.is_empty() {
        return Ok(None);
    }
    Ok(Some(bytes))
}

/// Downscale to fit `max_edge` and re-encode as JPEG via the `image` crate.
/// Returns `None` if the bytes are not a decodable image.
pub fn reencode_compact(bytes: &[u8], max_edge: u32, quality: u8) -> Option<Vec<u8>> {
    let img = image::load_from_memory(bytes).ok()?;
    let img = if img.width() > max_edge || img.height() > max_edge {
        img.resize(max_edge, max_edge, image::imageops::FilterType::Triangle)
    } else {
        img
    };
    let mut out = Vec::new();
    let encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, quality);
    img.write_with_encoder(encoder).ok()?;
    Some(out)
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use super::*;

    fn window(class: &str, title: &str, at: Option<[i32; 2]>, size: Option<[i32; 2]>) -> WindowContext {
        WindowContext {
            class_name: class.into(),
            title: title.into(),
            workspace: Some("1".into()),
            at,
            size,
        }
    }

    fn decide_capture(
        requested: ScreenshotMode,
        request_blocklist: &[String],
        rules: &NotificationRules,
        win: Option<&WindowContext>,
    ) -> CaptureDecision {
        let snapshot = crate::stream::WindowSnapshot {
            active: win.cloned(),
            visible: Some(win.cloned().into_iter().collect()),
        };
        decide_capture_snapshot(requested, request_blocklist, rules, &snapshot)
    }

    #[test]
    fn geometry_arg_formats_grim_region() {
        let win = window("foot", "term", Some([12, 44]), Some([1488, 926]));
        assert_eq!(geometry_arg(Some(&win)).as_deref(), Some("12,44 1488x926"));
    }

    #[test]
    fn geometry_arg_requires_complete_usable_geometry() {
        let no_at = window("foot", "t", None, Some([10, 10]));
        let no_size = window("foot", "t", Some([0, 0]), None);
        let empty_size = window("foot", "t", Some([0, 0]), Some([0, 0]));
        let negative_size = window("foot", "t", Some([0, 0]), Some([-5, 10]));
        for win in [&no_at, &no_size, &empty_size, &negative_size] {
            assert_eq!(geometry_arg(Some(win)), None);
        }
        assert_eq!(geometry_arg(None), None);
    }

    #[test]
    fn effective_mode_is_the_least_intrusive_of_request_and_rules() {
        let mut rules = NotificationRules::default(); // ActiveWindow
        assert_eq!(
            effective_screenshot_mode(ScreenshotMode::FullDisplay, &rules),
            ScreenshotMode::ActiveWindow
        );
        assert_eq!(
            effective_screenshot_mode(ScreenshotMode::Off, &rules),
            ScreenshotMode::Off
        );
        rules.screenshot_mode = ScreenshotMode::Off;
        assert_eq!(
            effective_screenshot_mode(ScreenshotMode::FullDisplay, &rules),
            ScreenshotMode::Off
        );
        rules.screenshot_mode = ScreenshotMode::FullDisplay;
        assert_eq!(
            effective_screenshot_mode(ScreenshotMode::ActiveWindow, &rules),
            ScreenshotMode::ActiveWindow
        );
    }

    #[test]
    fn default_blocklist_covers_secret_managers() {
        let rules = NotificationRules::default();
        for class in ["deadbolt", "Deadbolt", "1Password", "keepassxc", "bitwarden", "gnome-keyring"] {
            let win = window(class, "innocent title", None, None);
            assert!(
                window_blocked(Some(&win), &[], &rules),
                "class {class} should be blocked"
            );
        }
    }

    #[test]
    fn blocklist_matches_titles_case_insensitively() {
        let rules = NotificationRules::default();
        let win = window("some-utility", "Unlock your Bitwarden vault", None, None);
        assert!(window_blocked(Some(&win), &[], &rules));
    }

    #[test]
    fn request_supplied_blocklist_is_enforced_too() {
        // Defense in depth: the daemon may attach its own blocklist entry
        // that the local rules do not know about.
        let mut rules = NotificationRules::default();
        rules.screenshot_blocklist.clear();
        let win = window("prose", "internal notes app", None, None);
        assert!(!window_blocked(Some(&win), &[], &rules));
        let request_blocklist = vec!["prose".to_string()];
        assert!(window_blocked(Some(&win), &request_blocklist, &rules));
    }

    #[test]
    fn safe_windows_and_empty_patterns_are_not_blocked() {
        let rules = NotificationRules::default();
        let win = window("ghostty", "cargo test", Some([0, 0]), Some([1200, 800]));
        assert!(!window_blocked(Some(&win), &[], &rules));
        assert!(!window_blocked(Some(&win), &["   ".to_string(), String::new()], &rules));
        assert!(!window_blocked(None, &["deadbolt".to_string()], &rules));
    }

    #[test]
    fn decide_capture_blocks_deadbolt_window() {
        let rules = NotificationRules::default();
        let win = window("Deadbolt", "Vault", Some([0, 0]), Some([800, 600]));
        assert_eq!(
            decide_capture(ScreenshotMode::ActiveWindow, &[], &rules, Some(&win)),
            CaptureDecision::BlockedByPolicy
        );
        assert_eq!(
            decide_capture(ScreenshotMode::FullDisplay, &[], &rules, Some(&win)),
            CaptureDecision::BlockedByPolicy
        );
    }

    #[test]
    fn decide_capture_active_window_uses_geometry() {
        let rules = NotificationRules::default();
        let win = window("ghostty", "cargo test", Some([10, 20]), Some([640, 480]));
        assert_eq!(
            decide_capture(ScreenshotMode::ActiveWindow, &[], &rules, Some(&win)),
            CaptureDecision::ActiveWindow("10,20 640x480".to_string())
        );
        // No focused window: an ActiveWindow request captures nothing rather
        // than falling back to the whole display.
        assert_eq!(
            decide_capture(ScreenshotMode::ActiveWindow, &[], &rules, None),
            CaptureDecision::Off
        );
        let windowless = window("ghostty", "t", None, None);
        assert_eq!(
            decide_capture(ScreenshotMode::ActiveWindow, &[], &rules, Some(&windowless)),
            CaptureDecision::Off
        );
    }

    #[test]
    fn decide_capture_respects_off_and_full_display() {
        let mut rules = NotificationRules {
            screenshot_mode: ScreenshotMode::Off,
            ..Default::default()
        };
        let win = window("ghostty", "t", Some([10, 20]), Some([640, 480]));
        assert_eq!(
            decide_capture(ScreenshotMode::FullDisplay, &[], &rules, Some(&win)),
            CaptureDecision::Off
        );
        rules.screenshot_mode = ScreenshotMode::FullDisplay;
        assert_eq!(
            decide_capture(ScreenshotMode::FullDisplay, &[], &rules, Some(&win)),
            CaptureDecision::FullDisplay
        );
    }

    #[test]
    fn decide_capture_snapshot_blocks_unfocused_overlapping_secret_manager() {
        let rules = NotificationRules::default(); // ActiveWindow
        let terminal = window("ghostty", "sudo apt update", Some([0, 0]), Some([1280, 1440]));
        let floating_vault = window("Deadbolt", "Vault", Some([200, 200]), Some([600, 400]));
        let snapshot = crate::stream::WindowSnapshot {
            active: Some(terminal.clone()),
            visible: Some(vec![terminal.clone(), floating_vault]),
        };
        assert_eq!(
            decide_capture_snapshot(ScreenshotMode::ActiveWindow, &[], &rules, &snapshot),
            CaptureDecision::BlockedByPolicy
        );

        // Even if an unfocused overlapping secret manager lacks geometry, fail closed.
        let unpositioned_vault = window("1Password", "Quick Access", None, None);
        let unpositioned_snapshot = crate::stream::WindowSnapshot {
            active: Some(terminal.clone()),
            visible: Some(vec![terminal, unpositioned_vault]),
        };
        assert_eq!(
            decide_capture_snapshot(
                ScreenshotMode::ActiveWindow,
                &[],
                &rules,
                &unpositioned_snapshot
            ),
            CaptureDecision::BlockedByPolicy
        );
    }

    #[test]
    fn decide_capture_snapshot_allows_non_overlapping_blocked_window_in_active_mode() {
        let rules = NotificationRules::default(); // ActiveWindow
        let terminal = window("ghostty", "cargo test", Some([0, 0]), Some([1000, 1000]));
        let side_by_side_vault =
            window("1Password", "Secrets", Some([1000, 0]), Some([1000, 1000]));
        let snapshot = crate::stream::WindowSnapshot {
            active: Some(terminal.clone()),
            visible: Some(vec![terminal, side_by_side_vault]),
        };
        assert_eq!(
            decide_capture_snapshot(ScreenshotMode::ActiveWindow, &[], &rules, &snapshot),
            CaptureDecision::ActiveWindow("0,0 1000x1000".into())
        );
    }

    #[test]
    fn decide_capture_snapshot_blocks_floating_secret_panel_above_allowed_app() {
        let rules = NotificationRules {
            screenshot_mode: ScreenshotMode::FullDisplay,
            ..Default::default()
        };
        let terminal = window("ghostty", "cargo test", Some([0, 0]), Some([1280, 800]));
        // A floating secret-manager panel sits above the allowed foreground app.
        let floating_panel = window("1Password", "Unlock", Some([420, 180]), Some([360, 240]));
        let snapshot = crate::stream::WindowSnapshot {
            active: Some(terminal.clone()),
            visible: Some(vec![terminal, floating_panel]),
        };
        assert_eq!(
            decide_capture_snapshot(ScreenshotMode::FullDisplay, &[], &rules, &snapshot),
            CaptureDecision::BlockedByPolicy
        );
        assert_eq!(
            decide_capture_snapshot(ScreenshotMode::ActiveWindow, &[], &rules, &snapshot),
            CaptureDecision::BlockedByPolicy
        );
    }

    #[test]
    fn decide_capture_snapshot_blocks_any_unfocused_visible_secret_manager_in_full_display() {
        let rules = NotificationRules {
            screenshot_mode: ScreenshotMode::FullDisplay,
            ..Default::default()
        };
        let terminal = window("ghostty", "cargo test", Some([0, 0]), Some([1000, 1000]));
        let side_by_side_vault =
            window("keepassxc", "Database", Some([1000, 0]), Some([1000, 1000]));
        let snapshot = crate::stream::WindowSnapshot {
            active: Some(terminal.clone()),
            visible: Some(vec![terminal, side_by_side_vault]),
        };
        assert_eq!(
            decide_capture_snapshot(ScreenshotMode::FullDisplay, &[], &rules, &snapshot),
            CaptureDecision::BlockedByPolicy
        );
    }

    #[test]
    fn decide_capture_snapshot_fails_closed_when_visible_windows_unavailable() {
        let mut rules = NotificationRules::default();
        let terminal = window("ghostty", "cargo test", Some([0, 0]), Some([1000, 1000]));
        let snapshot = crate::stream::WindowSnapshot {
            active: Some(terminal),
            visible: None,
        };
        if !cfg!(target_os = "macos") {
            assert_eq!(
                decide_capture_snapshot(ScreenshotMode::ActiveWindow, &[], &rules, &snapshot),
                CaptureDecision::BlockedByPolicy
            );
        }
        rules.screenshot_mode = ScreenshotMode::FullDisplay;
        assert_eq!(
            decide_capture_snapshot(ScreenshotMode::FullDisplay, &[], &rules, &snapshot),
            CaptureDecision::BlockedByPolicy
        );
        // ScreenshotMode::Off captures nothing, so non-blocked active window stays Off.
        rules.screenshot_mode = ScreenshotMode::Off;
        assert_eq!(
            decide_capture_snapshot(ScreenshotMode::FullDisplay, &[], &rules, &snapshot),
            CaptureDecision::Off
        );
    }

    #[test]
    fn decide_capture_snapshot_always_enforces_default_secret_managers() {
        let mut rules = NotificationRules::default();
        rules.screenshot_blocklist.clear();
        let terminal = window("ghostty", "sudo ls", Some([0, 0]), Some([1000, 1000]));
        let vault = window("bitwarden", "Vault", Some([100, 100]), Some([400, 300]));
        let snapshot = crate::stream::WindowSnapshot {
            active: Some(terminal.clone()),
            visible: Some(vec![terminal, vault]),
        };
        assert_eq!(
            decide_capture_snapshot(ScreenshotMode::ActiveWindow, &[], &rules, &snapshot),
            CaptureDecision::BlockedByPolicy
        );
    }

    #[test]
    fn reencode_compact_downscales_and_emits_jpeg() {
        // A wide PNG far beyond MAX_EDGE_PX, built with the image crate itself.
        let src = image::DynamicImage::ImageRgb8(image::ImageBuffer::from_pixel(
            2000,
            600,
            image::Rgb([120u8, 160, 200]),
        ));
        let mut png = Vec::new();
        src.write_to(&mut Cursor::new(&mut png), image::ImageFormat::Png)
            .unwrap();

        let compact = reencode_compact(&png, MAX_EDGE_PX, JPEG_QUALITY).unwrap();
        // JPEG magic SOI.
        assert_eq!(&compact[..2], &[0xFF, 0xD8]);
        let decoded = image::load_from_memory(&compact).unwrap();
        assert!(decoded.width() <= MAX_EDGE_PX, "width {}", decoded.width());
        assert!(decoded.height() <= MAX_EDGE_PX, "height {}", decoded.height());
        // The wide input must have been shrunk to the edge bound, aspect kept.
        assert_eq!(decoded.width(), MAX_EDGE_PX);
    }

    #[test]
    fn reencode_compact_keeps_small_images_and_rejects_garbage() {
        let src = image::DynamicImage::ImageRgb8(image::ImageBuffer::from_pixel(
            64,
            64,
            image::Rgb([10u8, 20, 30]),
        ));
        let mut png = Vec::new();
        src.write_to(&mut Cursor::new(&mut png), image::ImageFormat::Png)
            .unwrap();
        let compact = reencode_compact(&png, MAX_EDGE_PX, JPEG_QUALITY).unwrap();
        assert_eq!(&compact[..2], &[0xFF, 0xD8]);
        let decoded = image::load_from_memory(&compact).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (64, 64));

        assert!(reencode_compact(b"definitely not an image", MAX_EDGE_PX, JPEG_QUALITY).is_none());
        assert!(reencode_compact(b"", MAX_EDGE_PX, JPEG_QUALITY).is_none());
    }
}
