//! Unprivileged desktop-session Quick Shell executor (`crates/agent/src/shell.rs`).
//!
//! Spawns commands or an interactive shell strictly inside the logged-in user
//! session (never root) when a peer with `can_terminal` opens a session over
//! `/sudo-touch/stream/1`. Any `sudo` invoked inside still routes through PAM
//! and Face ID normally.

use std::collections::HashMap;
use std::process::Stdio;

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;
use sudo_touch_protocol::AgentIpcMessage;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

use crate::log_warn;

/// Maximum concurrent Quick Shell sessions in the agent.
pub const MAX_SHELL_SESSIONS: usize = 4;
/// Maximum command length passed to `/bin/sh -c`.
pub const MAX_COMMAND_CHARS: usize = 2048;
/// Read chunk size for stdout/stderr streaming.
const SHELL_CHUNK_BYTES: usize = 16 * 1024;

struct ShellHandle {
    stdin_tx: mpsc::Sender<Vec<u8>>,
    task: JoinHandle<()>,
}

/// Session-scoped manager for Quick Shell child processes.
#[derive(Default)]
pub struct ShellManager {
    sessions: HashMap<String, ShellHandle>,
}

impl ShellManager {
    pub fn new() -> Self {
        Self::default()
    }

    #[cfg(test)]
    pub fn active_count(&self) -> usize {
        self.sessions.len()
    }

    /// Spawn a new shell or one-shot command for `session_id`.
    pub fn open(
        &mut self,
        session_id: String,
        cols: u16,
        rows: u16,
        command: Option<String>,
        out_tx: mpsc::Sender<AgentIpcMessage>,
    ) {
        if let Some(prev) = self.sessions.remove(&session_id) {
            prev.task.abort();
        }
        if self.sessions.len() >= MAX_SHELL_SESSIONS {
            let _ = out_tx.try_send(AgentIpcMessage::ShellOutput {
                session_id,
                data_b64: B64.encode("sudo-touch-agent: max shell session limit reached\n"),
                exited: Some(126),
            });
            return;
        }
        if let Some(cmd) = &command
            && (cmd.trim().is_empty() || cmd.chars().count() > MAX_COMMAND_CHARS)
        {
            let _ = out_tx.try_send(AgentIpcMessage::ShellOutput {
                session_id,
                data_b64: B64.encode("sudo-touch-agent: invalid or oversized shell command\n"),
                exited: Some(2),
            });
            return;
        }

        let mut cmd = match command {
            Some(line) => {
                let mut c = Command::new("/bin/sh");
                c.arg("-c").arg(line);
                c
            }
            None => Command::new(user_shell()),
        };
        cmd.env("TERM", "xterm-256color")
            .env("COLUMNS", cols.max(40).to_string())
            .env("LINES", rows.max(12).to_string())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);

        let mut child = match cmd.spawn() {
            Ok(child) => child,
            Err(err) => {
                let msg = format!("sudo-touch-agent: failed to spawn shell: {err}\n");
                let _ = out_tx.try_send(AgentIpcMessage::ShellOutput {
                    session_id,
                    data_b64: B64.encode(msg.as_bytes()),
                    exited: Some(127),
                });
                return;
            }
        };

        let stdin = child.stdin.take();
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let (stdin_tx, mut stdin_rx) = mpsc::channel::<Vec<u8>>(32);
        let sid = session_id.clone();

        let task = tokio::spawn(async move {
            let writer = tokio::spawn(async move {
                if let Some(mut stdin) = stdin {
                    while let Some(bytes) = stdin_rx.recv().await {
                        if stdin.write_all(&bytes).await.is_err() {
                            break;
                        }
                        let _ = stdin.flush().await;
                    }
                }
            });

            let (chunk_tx, mut chunk_rx) = mpsc::channel::<Vec<u8>>(64);
            let out_pump = stdout.map(|mut r| {
                let tx = chunk_tx.clone();
                tokio::spawn(async move {
                    let mut buf = vec![0u8; SHELL_CHUNK_BYTES];
                    while let Ok(n) = r.read(&mut buf).await {
                        if n == 0 || tx.send(buf[..n].to_vec()).await.is_err() {
                            break;
                        }
                    }
                })
            });
            let err_pump = stderr.map(|mut r| {
                let tx = chunk_tx.clone();
                tokio::spawn(async move {
                    let mut buf = vec![0u8; SHELL_CHUNK_BYTES];
                    while let Ok(n) = r.read(&mut buf).await {
                        if n == 0 || tx.send(buf[..n].to_vec()).await.is_err() {
                            break;
                        }
                    }
                })
            });
            drop(chunk_tx);

            while let Some(chunk) = chunk_rx.recv().await {
                if out_tx
                    .send(AgentIpcMessage::ShellOutput {
                        session_id: sid.clone(),
                        data_b64: B64.encode(&chunk),
                        exited: None,
                    })
                    .await
                    .is_err()
                {
                    break;
                }
            }

            if let Some(h) = out_pump {
                let _ = h.await;
            }
            if let Some(h) = err_pump {
                let _ = h.await;
            }
            writer.abort();

            let code = match child.wait().await {
                Ok(status) => status.code().unwrap_or(1),
                Err(err) => {
                    log_warn(&format!("shell wait failed for {sid}: {err}"));
                    1
                }
            };
            let _ = out_tx
                .send(AgentIpcMessage::ShellOutput {
                    session_id: sid,
                    data_b64: String::new(),
                    exited: Some(code),
                })
                .await;
        });

        self.sessions
            .insert(session_id, ShellHandle { stdin_tx, task });
    }

    /// Forward base64-encoded keystrokes into a running shell session.
    pub async fn send_input(&self, session_id: &str, data_b64: &str) {
        let Some(handle) = self.sessions.get(session_id) else {
            return;
        };
        let Ok(bytes) = B64.decode(data_b64) else {
            return;
        };
        let _ = handle.stdin_tx.send(bytes).await;
    }

    /// Terminate one shell session and reap its task.
    pub fn close(&mut self, session_id: &str) {
        if let Some(handle) = self.sessions.remove(session_id) {
            handle.task.abort();
        }
    }

    /// Terminate all open shell sessions (called when `agent.sock` disconnects).
    pub async fn shutdown(&mut self) {
        for (_, handle) in self.sessions.drain() {
            handle.task.abort();
            let _ = handle.task.await;
        }
    }
}

fn user_shell() -> String {
    std::env::var("SHELL")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "/bin/sh".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn one_shot_command_streams_output_and_exit_code() {
        let mut mgr = ShellManager::new();
        let (tx, mut rx) = mpsc::channel(16);
        mgr.open(
            "sh-1".into(),
            80,
            24,
            Some("printf 'hello shell\\n'; exit 0".into()),
            tx,
        );

        let mut combined = Vec::new();
        let mut exit_code = None;
        while let Some(msg) = rx.recv().await {
            if let AgentIpcMessage::ShellOutput {
                session_id,
                data_b64,
                exited,
            } = msg
            {
                assert_eq!(session_id, "sh-1");
                combined.extend(B64.decode(data_b64).unwrap());
                if let Some(code) = exited {
                    exit_code = Some(code);
                    break;
                }
            }
        }
        assert_eq!(String::from_utf8_lossy(&combined), "hello shell\n");
        assert_eq!(exit_code, Some(0));
    }

    #[tokio::test]
    async fn interactive_shell_receives_stdin_and_closes_cleanly() {
        let mut mgr = ShellManager::new();
        let (tx, mut rx) = mpsc::channel(16);
        mgr.open("sh-2".into(), 80, 24, Some("cat".into()), tx);
        mgr.send_input("sh-2", &B64.encode(b"ping\n")).await;

        let msg = rx.recv().await.unwrap();
        match msg {
            AgentIpcMessage::ShellOutput { data_b64, .. } => {
                assert_eq!(B64.decode(data_b64).unwrap(), b"ping\n");
            }
            other => panic!("expected ShellOutput, got {other:?}"),
        }

        mgr.close("sh-2");
        assert_eq!(mgr.active_count(), 0);
    }

    #[tokio::test]
    async fn session_cap_is_enforced() {
        let mut mgr = ShellManager::new();
        let (tx, mut rx) = mpsc::channel(32);
        for i in 0..MAX_SHELL_SESSIONS {
            mgr.open(format!("s-{i}"), 80, 24, Some("sleep 5".into()), tx.clone());
        }
        assert_eq!(mgr.active_count(), MAX_SHELL_SESSIONS);

        mgr.open("overflow".into(), 80, 24, Some("echo no".into()), tx);
        match rx.recv().await.unwrap() {
            AgentIpcMessage::ShellOutput { session_id, exited, .. } => {
                assert_eq!(session_id, "overflow");
                assert_eq!(exited, Some(126));
            }
            other => panic!("expected refusal ShellOutput, got {other:?}"),
        }
        mgr.shutdown().await;
    }
}
