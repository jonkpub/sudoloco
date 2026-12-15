//! Hyprland active-window context for `ContextRequest` handling.
//!
//! `parse_activewindow` is pure and unit-testable against real `hyprctl -j`
//! output. `query_activewindow` shells out to `hyprctl activewindow -j` and
//! degrades gracefully to `None` on any condition short of Hyprland — no
//! session signature, no `hyprctl` binary, non-zero exit, no focused window,
//! or unparseable output — so the response always carries *something*.

use std::process::Stdio;

use serde::Deserialize;
#[cfg(any(not(target_os = "macos"), test))]
use sudo_touch_protocol::WindowContext;

#[cfg(any(not(target_os = "macos"), test))]
#[derive(Debug, Deserialize)]
struct HyprWindow {
    #[serde(default)]
    class: Option<String>,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    workspace: Option<HyprWorkspace>,
    #[serde(default)]
    at: Option<Vec<i64>>,
    #[serde(default)]
    size: Option<Vec<i64>>,
}

#[cfg(any(not(target_os = "macos"), test))]
#[derive(Debug, Deserialize)]
struct HyprWorkspace {
    #[serde(default)]
    name: Option<String>,
}

/// Parse `hyprctl activewindow -j` output into a `WindowContext`.
///
/// Returns `None` for `{}` (no focused window), for output missing both class
/// and title, or for anything unparseable.
#[cfg(any(not(target_os = "macos"), test))]
pub fn parse_activewindow(json: &str) -> Option<WindowContext> {
    let raw: HyprWindow = serde_json::from_str(json).ok()?;
    let class_name = raw.class.unwrap_or_default();
    let title = raw.title.unwrap_or_default();
    if class_name.is_empty() && title.is_empty() {
        return None;
    }
    let pair = |values: &Option<Vec<i64>>| -> Option<[i32; 2]> {
        let arr = values.as_ref()?;
        let (x, y) = (*arr.first()?, *arr.get(1)?);
        Some([i32::try_from(x).ok()?, i32::try_from(y).ok()?])
    };
    Some(WindowContext {
        class_name,
        title,
        workspace: raw
            .workspace
            .and_then(|w| w.name)
            .filter(|name| !name.is_empty()),
        at: pair(&raw.at),
        size: pair(&raw.size),
    })
}

/// Ask Hyprland for the focused window. `Ok(None)` on every graceful
/// condition; `Err` only for an unexpected `hyprctl` execution failure.
#[cfg(target_os = "macos")]
pub use crate::macos::window as query_activewindow;
#[cfg(not(target_os = "macos"))]
pub async fn query_activewindow() -> anyhow::Result<Option<WindowContext>> {
    if std::env::var_os("HYPRLAND_INSTANCE_SIGNATURE").is_none() {
        // Not inside a Hyprland session; hyprctl could not answer anyway.
        return Ok(None);
    }
    let output = match tokio::process::Command::new("hyprctl")
        .args(["activewindow", "-j"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .await
    {
        Ok(output) => output,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(anyhow::anyhow!("failed to run hyprctl: {err}")),
    };
    if !output.status.success() {
        return Ok(None);
    }
    Ok(parse_activewindow(&String::from_utf8_lossy(
        &output.stdout,
    )))
}

#[derive(Debug, Deserialize)]
struct HyprMonitor {
    #[serde(default)]
    width: Option<i64>,
    #[serde(default)]
    height: Option<i64>,
}

/// Parse `hyprctl monitors -j` output into the first monitor's size.
///
/// Returns `None` for an empty list, missing/zero/negative geometry, or
/// anything unparseable.
pub fn parse_first_monitor_size(json: &str) -> Option<(u32, u32)> {
    let monitors: Vec<HyprMonitor> = serde_json::from_str(json).ok()?;
    let monitor = monitors.first()?;
    let width = u32::try_from(monitor.width?).ok()?;
    let height = u32::try_from(monitor.height?).ok()?;
    (width > 0 && height > 0).then_some((width, height))
}

/// Ask Hyprland for the size of the first monitor, used to translate
/// normalized (0.0..=1.0) pointer coordinates into pixels for remote input.
/// `Ok(None)` on every graceful condition.
pub async fn query_monitor_size() -> anyhow::Result<Option<(u32, u32)>> {
    if std::env::var_os("HYPRLAND_INSTANCE_SIGNATURE").is_none() {
        return Ok(None);
    }
    let output = match tokio::process::Command::new("hyprctl")
        .args(["monitors", "-j"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .await
    {
        Ok(output) => output,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(anyhow::anyhow!("failed to run hyprctl: {err}")),
    };
    if !output.status.success() {
        return Ok(None);
    }
    Ok(parse_first_monitor_size(&String::from_utf8_lossy(
        &output.stdout,
    )))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Real `hyprctl clients -j` output captured from a live Hyprland
    /// session (the per-window shape matches `activewindow -j`).
    const REAL_WINDOW: &str = r#"{
        "address": "0xaaaaec7c97d0",
        "mapped": true,
        "at": [281, 32],
        "size": [950, 475],
        "workspace": {
            "address": "special:qconsole",
            "type": "special",
            "name": "special:qconsole"
        },
        "class": "org.omarchy.agent",
        "title": "OpenCode",
        "initialClass": "org.omarchy.agent",
        "pid": 93444,
        "fullscreen": 0,
        "grouped": [],
        "tags": ["omarchy-minimized-from-15", "terminal*"]
    }"#;

    #[test]
    fn parses_real_hyprctl_json() {
        let win = parse_activewindow(REAL_WINDOW).unwrap();
        assert_eq!(win.class_name, "org.omarchy.agent");
        assert_eq!(win.title, "OpenCode");
        assert_eq!(win.at, Some([281, 32]));
        assert_eq!(win.size, Some([950, 475]));
        assert_eq!(win.workspace.as_deref(), Some("special:qconsole"));
    }

    #[test]
    fn parses_regular_workspace_name() {
        let json = r#"{
            "class": "foot",
            "title": "jon@semac:~",
            "workspace": { "id": 1, "name": "1" },
            "at": [12, 44],
            "size": [1488, 926]
        }"#;
        let win = parse_activewindow(json).unwrap();
        assert_eq!(win.class_name, "foot");
        assert_eq!(win.title, "jon@semac:~");
        assert_eq!(win.workspace.as_deref(), Some("1"));
        assert_eq!(win.at, Some([12, 44]));
        assert_eq!(win.size, Some([1488, 926]));
    }

    #[test]
    fn empty_object_means_no_active_window() {
        assert!(parse_activewindow("{}").is_none());
    }

    #[test]
    fn garbage_and_missing_output_is_none() {
        assert!(parse_activewindow("").is_none());
        assert!(parse_activewindow("not json at all").is_none());
        assert!(parse_activewindow("[1, 2, 3]").is_none());
    }

    #[test]
    fn missing_optional_fields_become_none() {
        let win = parse_activewindow(r#"{"class": "foot"}"#).unwrap();
        assert_eq!(win.class_name, "foot");
        assert_eq!(win.title, "");
        assert_eq!(win.workspace, None);
        assert_eq!(win.at, None);
        assert_eq!(win.size, None);
    }

    #[test]
    fn title_only_window_is_kept() {
        let win = parse_activewindow(r#"{"title": "some floating thing"}"#).unwrap();
        assert_eq!(win.class_name, "");
        assert_eq!(win.title, "some floating thing");
    }

    #[test]
    fn empty_workspace_name_is_dropped() {
        let win =
            parse_activewindow(r#"{"class": "a", "workspace": {"name": ""}}"#).unwrap();
        assert_eq!(win.workspace, None);
    }

    #[test]
    fn out_of_i32_range_geometry_is_rejected_not_wrapped() {
        let json = format!(r#"{{"class": "a", "at": [{} , 0], "size": [10, 10]}}"#, i64::MAX);
        let win = parse_activewindow(&json).unwrap();
        assert_eq!(win.at, None);
        assert_eq!(win.size, Some([10, 10]));
    }

    const REAL_MONITORS: &str = "[{\"id\":0,\"name\":\"DP-2\",\"description\":\"Dell\",\"make\":\"Dell\",\"model\":\"U2720Q\",\"serial\":\"XDZZ\",\"width\":2560,\"height\":1440,\"refreshRate\":59.951,\"x\":0,\"y\":0,\"activeWorkspace\":{\"id\":1,\"name\":\"1\"},\"specialWorkspace\":null,\"reserved\":[0,50,0,0],\"scale\":1.0,\"transform\":0,\"focused\":true,\"dpmsStatus\":true,\"vrr\":false,\"activelyTearing\":false,\"disabled\":false,\"currentFormat\":\"XRGB8888\",\"mirrorOf\":\"none\",\"availableModes\":[\"2560x1440@59.95Hz\"]}]";

    #[test]
    fn parses_real_monitors_json() {
        assert_eq!(parse_first_monitor_size(REAL_MONITORS), Some((2560, 1440)));
    }

    #[test]
    fn monitor_size_rejects_empty_or_broken_geometry() {
        assert_eq!(parse_first_monitor_size("[]"), None);
        assert_eq!(parse_first_monitor_size("[{}]"), None);
        assert_eq!(parse_first_monitor_size("not json"), None);
        assert_eq!(
            parse_first_monitor_size(r#"[{"width": 0, "height": 100}]"#),
            None
        );
        assert_eq!(
            parse_first_monitor_size(r#"[{"width": -1920, "height": 1080}]"#),
            None
        );
    }
}
