//! AppKit supplies visible banners through a private pipe. Apply the same
//! delivery rules and daemon IPC framing as the Linux session agent.
use crate::{AgentState, local_hour, notify, now_unix};
use std::{sync::Arc, time::Duration};
use sudoloco_protocol::{AgentIpcMessage, NotificationRules, WindowContext};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    sync::mpsc,
};

#[derive(serde::Deserialize)]
struct Banner {
    app: String,
    summary: String,
    body: String,
}

fn event(line: &str, rules: &NotificationRules, seq: u64) -> Option<AgentIpcMessage> {
    let b: Banner = serde_json::from_str(line).ok()?;
    if b.app.trim().is_empty() || line.len() > 65536 {
        return None;
    }
    let raw = notify::parse_notify(&b.app, &b.summary, &b.body, None)?;
    let now = now_unix();
    notify::build_notification(
        &raw,
        rules,
        "mac",
        now,
        local_hour(),
        format!("ntf-{now}-{}-{seq}", std::process::id()),
    )
    .map(AgentIpcMessage::NotificationEvent)
}

pub async fn run(state: Arc<AgentState>, tx: mpsc::Sender<AgentIpcMessage>) -> anyhow::Result<()> {
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    let mut seq = 0;
    while let Some(line) = lines.next_line().await? {
        seq += 1;
        if let Some(msg) = event(&line, &state.rules().await, seq) {
            tx.send(msg).await?;
        }
    }
    Ok(())
}

async fn bridge(args: &[&str]) -> Option<Vec<u8>> {
    let app = std::env::current_exe().ok()?.with_file_name("SudoLoco");
    let process = tokio::process::Command::new(app)
        .args(args)
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true)
        .output();
    let result = tokio::time::timeout(Duration::from_secs(3), process)
        .await
        .ok()?
        .ok()?;
    (result.status.success() && !result.stdout.is_empty()).then_some(result.stdout)
}

pub async fn window() -> anyhow::Result<Option<WindowContext>> {
    let Some(bytes) = bridge(&["--window"]).await else {
        return Ok(None);
    };
    Ok(Some(serde_json::from_slice(&bytes)?))
}

/// Enumerate on-screen windows through the AppKit host so full-display
/// captures can enforce the secret-manager blocklist on macOS.
pub async fn visible_windows() -> anyhow::Result<Option<Vec<WindowContext>>> {
    let Some(bytes) = bridge(&["--windows"]).await else {
        return Ok(None);
    };
    Ok(Some(serde_json::from_slice(&bytes)?))
}

tokio::task_local! { pub static WINDOW: Option<String>; }

pub async fn capture(args: &[String]) -> anyhow::Result<Option<Vec<u8>>> {
    let region = args
        .windows(2)
        .find(|p| p[0] == "-g")
        .map(|p| p[1].as_str())
        .unwrap_or("display");
    let format = if args.iter().any(|a| a == "jpeg") {
        "jpeg"
    } else {
        "png"
    };
    let Some(id) = WINDOW.try_with(Clone::clone).ok().flatten() else {
        return Ok(None);
    };
    Ok(bridge(&["--capture", region, format, &id]).await)
}

/// Do not pass clipboard or key data on the command line. Bind delivery to
/// the still-focused, policy-allowed window of an active viewing session.
pub async fn input(event: crate::stream::SanitizedEvent, rules: &NotificationRules) -> Option<()> {
    use tokio::io::AsyncWriteExt;
    let win = window().await.ok()??;
    if crate::screenshot::window_blocked(Some(&win), &[], rules) {
        return None;
    }
    let app = std::env::current_exe().ok()?.with_file_name("SudoLoco");
    let mut child = tokio::process::Command::new(app)
        .args(["--input", &win.workspace?])
        .stdin(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let bytes = serde_json::to_vec(&event).ok()?;
    child.stdin.take()?.write_all(&bytes).await.ok()?;
    child.wait().await.ok()?.success().then_some(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use sudoloco_protocol::AppRule;
    #[test]
    fn banners_follow_shared_rules() {
        let mut r = NotificationRules::default();
        let line = r#"{"app":"Mail","summary":"Subject","body":"Message"}"#;
        assert!(event("{}", &r, 1).is_none());
        assert!(
            matches!(event(line,&r,2),Some(AgentIpcMessage::NotificationEvent(n)) if n.app_name=="Mail" && n.body=="Message")
        );
        r.forward_enabled = false;
        assert!(event(line, &r, 3).is_none());
        r.forward_enabled = true;
        r.app_rules.insert("Mail".into(), AppRule::Muted);
        assert!(event(line, &r, 4).is_none());
    }
}
