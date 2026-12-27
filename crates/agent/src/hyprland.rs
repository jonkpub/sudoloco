//! Hyprland active-window context for `ContextRequest` handling.
//!
//! `parse_activewindow` is pure and unit-testable against real `hyprctl -j`
//! output. `query_activewindow` shells out to `hyprctl activewindow -j` and
//! degrades gracefully to `None` on any condition short of Hyprland — no
//! session signature, no `hyprctl` binary, non-zero exit, no focused window,
//! or unparseable output — so the response always carries *something*.

use std::collections::HashSet;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;

use serde::Deserialize;
use sudoloco_protocol::WindowContext;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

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
    #[serde(default)]
    mapped: Option<bool>,
    #[serde(default)]
    hidden: Option<bool>,
    #[serde(default)]
    pinned: Option<bool>,
}

#[derive(Debug, Deserialize)]
struct HyprWorkspace {
    #[serde(default)]
    id: Option<i64>,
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

fn hypr_socket_path() -> Option<PathBuf> {
    let signature = std::env::var_os("HYPRLAND_INSTANCE_SIGNATURE")?;
    let runtime = std::env::var_os("XDG_RUNTIME_DIR")?;
    Some(
        PathBuf::from(runtime)
            .join("hypr")
            .join(signature)
            .join(".socket.sock"),
    )
}

async fn hypr_ipc_once(path: &std::path::Path, command: &str) -> anyhow::Result<String> {
    let mut stream = tokio::net::UnixStream::connect(path).await?;
    stream.write_all(command.as_bytes()).await?;
    stream.shutdown().await?;
    let mut buf = Vec::new();
    stream.read_to_end(&mut buf).await?;
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

/// Query Hyprland over its IPC socket (`j/<command>`), falling back to
/// `hyprctl` only when the socket is unavailable. Avoids spawning a process
/// per remote-input event.
async fn hypr_json(command: &str, hyprctl_subcommand: &str) -> anyhow::Result<Option<String>> {
    if std::env::var_os("HYPRLAND_INSTANCE_SIGNATURE").is_none() {
        return Ok(None);
    }
    if let Some(path) = hypr_socket_path() {
        match tokio::time::timeout(Duration::from_millis(400), hypr_ipc_once(&path, command)).await
        {
            Ok(Ok(text)) if !text.is_empty() => return Ok(Some(text)),
            _ => {}
        }
    }
    let output = match tokio::process::Command::new("hyprctl")
        .args([hyprctl_subcommand, "-j"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .await
    {
        Ok(output) => output,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => {
            return Err(anyhow::anyhow!(
                "failed to run hyprctl {hyprctl_subcommand}: {err}"
            ));
        }
    };
    if !output.status.success() {
        return Ok(None);
    }
    Ok(Some(String::from_utf8_lossy(&output.stdout).into_owned()))
}

/// Ask Hyprland for the focused window. `Ok(None)` on every graceful
/// condition; `Err` only for an unexpected `hyprctl` execution failure.
#[cfg(target_os = "macos")]
pub use crate::macos::window as query_activewindow;
#[cfg(not(target_os = "macos"))]
pub async fn query_activewindow() -> anyhow::Result<Option<WindowContext>> {
    let Some(json) = hypr_json("j/activewindow", "activewindow").await? else {
        return Ok(None);
    };
    Ok(parse_activewindow(&json))
}

#[derive(Debug, Deserialize)]
struct HyprMonitor {
    #[serde(default)]
    width: Option<i64>,
    #[serde(default)]
    height: Option<i64>,
    #[serde(default)]
    disabled: Option<bool>,
    #[serde(default, rename = "activeWorkspace")]
    active_workspace: Option<HyprWorkspace>,
    #[serde(default, rename = "specialWorkspace")]
    special_workspace: Option<HyprWorkspace>,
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
    let Some(json) = hypr_json("j/monitors", "monitors").await? else {
        return Ok(None);
    };
    Ok(parse_first_monitor_size(&json))
}

fn hypr_window_to_context(raw: HyprWindow) -> Option<WindowContext> {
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

fn workspace_visible(
    ws: Option<&HyprWorkspace>,
    visible_names: &HashSet<String>,
    visible_ids: &HashSet<i64>,
) -> bool {
    let Some(ws) = ws else {
        return false;
    };
    if let Some(name) = ws.name.as_deref().filter(|n| !n.is_empty()) {
        if visible_names.contains(name) {
            return true;
        }
    }
    if let Some(id) = ws.id {
        if visible_ids.contains(&id) {
            return true;
        }
    }
    false
}

/// Parse `hyprctl monitors -j` and `hyprctl clients -j` into the list of
/// windows currently visible on any enabled monitor (either on a monitor's
/// active workspace, an open special workspace, or pinned across workspaces).
///
/// Returns `None` if either JSON document is unparseable or no enabled
/// monitor is reported, allowing callers to fail closed when privacy
/// exclusions are active.
pub fn parse_visible_windows(
    monitors_json: &str,
    clients_json: &str,
) -> Option<Vec<WindowContext>> {
    let monitors: Vec<HyprMonitor> = serde_json::from_str(monitors_json).ok()?;
    let clients: Vec<HyprWindow> = serde_json::from_str(clients_json).ok()?;

    let mut visible_names = HashSet::new();
    let mut visible_ids = HashSet::new();
    let mut enabled_monitors = 0usize;

    for monitor in monitors {
        if monitor.disabled == Some(true) {
            continue;
        }
        enabled_monitors += 1;
        for ws in [&monitor.active_workspace, &monitor.special_workspace]
            .into_iter()
            .flatten()
        {
            if let Some(name) = ws.name.as_deref().filter(|n| !n.is_empty()) {
                visible_names.insert(name.to_string());
            }
            if let Some(id) = ws.id.filter(|&id| id != 0) {
                visible_ids.insert(id);
            }
        }
    }

    if enabled_monitors == 0 {
        return None;
    }

    let visible = clients
        .into_iter()
        .filter(|client| {
            if client.mapped == Some(false) || client.hidden == Some(true) {
                return false;
            }
            client.pinned == Some(true)
                || workspace_visible(client.workspace.as_ref(), &visible_names, &visible_ids)
        })
        .filter_map(hypr_window_to_context)
        .collect();

    Some(visible)
}

/// Ask the compositor for all windows currently visible across enabled monitors.
/// Returns `Ok(None)` when the compositor cannot enumerate windows.
#[cfg(target_os = "macos")]
pub use crate::macos::visible_windows as query_visible_windows;
#[cfg(not(target_os = "macos"))]
pub async fn query_visible_windows() -> anyhow::Result<Option<Vec<WindowContext>>> {
    let Some(monitors_json) = hypr_json("j/monitors", "monitors").await? else {
        return Ok(None);
    };
    let Some(clients_json) = hypr_json("j/clients", "clients").await? else {
        return Ok(None);
    };
    Ok(parse_visible_windows(&monitors_json, &clients_json))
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
        let win = parse_activewindow(r#"{"class": "a", "workspace": {"name": ""}}"#).unwrap();
        assert_eq!(win.workspace, None);
    }

    #[test]
    fn out_of_i32_range_geometry_is_rejected_not_wrapped() {
        let json = format!(
            r#"{{"class": "a", "at": [{} , 0], "size": [10, 10]}}"#,
            i64::MAX
        );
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

    #[test]
    fn visible_windows_includes_active_special_and_pinned_and_excludes_hidden_workspaces() {
        let monitors = r#"[
            {"id":0,"width":2560,"height":1440,"disabled":false,"activeWorkspace":{"id":1,"name":"1"},"specialWorkspace":{"id":-98,"name":"special:scratch"}},
            {"id":1,"width":1920,"height":1080,"disabled":true,"activeWorkspace":{"id":9,"name":"9"},"specialWorkspace":{"id":0,"name":""}}
        ]"#;
        let clients = r#"[
            {"class":"ghostty","title":"shell","workspace":{"id":1,"name":"1"},"mapped":true,"hidden":false,"pinned":false,"at":[0,0],"size":[1280,1440]},
            {"class":"1Password","title":"Vault","workspace":{"id":2,"name":"2"},"mapped":true,"hidden":false,"pinned":false,"at":[0,0],"size":[800,600]},
            {"class":"keepassxc","title":"Scratch Vault","workspace":{"id":-98,"name":"special:scratch"},"mapped":true,"hidden":false,"pinned":false,"at":[200,200],"size":[600,400]},
            {"class":"bitwarden","title":"Pinned","workspace":{"id":5,"name":"5"},"mapped":true,"hidden":false,"pinned":true,"at":[10,10],"size":[400,300]},
            {"class":"deadbolt","title":"Unmapped","workspace":{"id":1,"name":"1"},"mapped":false,"hidden":false,"pinned":false},
            {"class":"deadbolt","title":"Hidden","workspace":{"id":1,"name":"1"},"mapped":true,"hidden":true,"pinned":false},
            {"class":"firefox","title":"Disabled monitor","workspace":{"id":9,"name":"9"},"mapped":true,"hidden":false,"pinned":false}
        ]"#;
        let visible = parse_visible_windows(monitors, clients).expect("valid snapshot");
        let classes: Vec<&str> = visible.iter().map(|w| w.class_name.as_str()).collect();
        assert_eq!(classes, vec!["ghostty", "keepassxc", "bitwarden"]);
    }

    #[test]
    fn visible_windows_fails_closed_on_invalid_or_empty_monitors() {
        assert!(parse_visible_windows("[]", "[]").is_none());
        assert!(parse_visible_windows(r#"[{"disabled":true}]"#, "[]").is_none());
        assert!(parse_visible_windows("not json", "[]").is_none());
        assert!(parse_visible_windows(REAL_MONITORS, "not json").is_none());
    }
}
