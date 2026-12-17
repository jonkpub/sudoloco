//! Unprivileged desktop-session Quick Shell executor (`crates/agent/src/shell.rs`).
//!
//! Spawns commands or an interactive shell strictly inside the logged-in user
//! session (never root) when a peer with `can_terminal` opens a session over
//! `/sudo-touch/stream/1`. Any `sudo` invoked inside still routes through PAM
//! and Face ID normally.

use std::collections::HashMap;
use std::process::Stdio;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;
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

#[cfg(unix)]
#[path = "pty.rs"]
mod pty;

struct ShellHandle {
    #[cfg(unix)]
    terminal: Option<std::sync::Weak<tokio::io::unix::AsyncFd<std::fs::File>>>,
    stdin_tx: mpsc::Sender<Vec<u8>>,
    stop: tokio::sync::oneshot::Sender<()>,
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
        self.sessions.retain(|_, handle| !handle.task.is_finished());
        if self.sessions.contains_key(&session_id) {
            return; // A repeated open must not replace a running command.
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

        let interactive = command.is_none();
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

        #[cfg(unix)]
        let terminal = if interactive {
            match pty::attach(&mut cmd, cols, rows) {
                Ok(terminal) => Some(terminal),
                Err(err) => {
                    let _ = out_tx.try_send(AgentIpcMessage::ShellOutput {
                        session_id,
                        data_b64: B64.encode(format!("Terminal unavailable: {err}\n")),
                        exited: Some(126),
                    });
                    return;
                }
            }
        } else {
            cmd.process_group(0);
            None
        };
        #[cfg(unix)]
        let resize_handle = terminal.as_ref().map(std::sync::Arc::downgrade);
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

        let (stop, mut cancel) = tokio::sync::oneshot::channel();
        let task = tokio::spawn(async move {
            #[cfg(unix)]
            let writer_terminal = terminal.clone();
            let writer = tokio::spawn(async move {
                #[cfg(unix)]
                if let Some(master) = writer_terminal {
                    while let Some(bytes) = stdin_rx.recv().await {
                        if pty::write(&master, &bytes).await.is_err() {
                            break;
                        }
                    }
                    return;
                }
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
            #[cfg(unix)]
            let reader = terminal.map(|master| {
                let tx = chunk_tx.clone();
                tokio::spawn(async move {
                    let mut buf = vec![0; SHELL_CHUNK_BYTES];
                    while let Ok(n) = pty::read(&master, &mut buf).await {
                        if n == 0 || tx.send(buf[..n].to_vec()).await.is_err() {
                            break;
                        }
                    }
                })
            });
            drop(chunk_tx);

            // Keep cancellation live even if the process closes stdout early,
            // or the output queue is full. Report an exit only after wait().
            let drain = async {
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
                child.wait().await
            };
            let result = tokio::select! {
                status = drain => status,
                _ = &mut cancel => {
                    #[cfg(unix)]
                    if let Some(pid) = child.id() {
                        // SAFETY: the unreaped child leads a dedicated group created
                        // above. Its positive PID cannot have been recycled yet.
                        unsafe extern "C" { fn killpg(group: i32, signal: i32) -> i32; }
                        unsafe { killpg(pid as i32, 9); }
                    }
                    let _ = child.start_kill();
                    child.wait().await
                }
            };
            #[cfg(unix)]
            if let Some(task) = reader {
                task.abort();
            }
            writer.abort();
            if let Some(h) = out_pump {
                h.abort();
            }
            if let Some(h) = err_pump {
                h.abort();
            }
            let code = match result {
                Ok(status) => status.code().unwrap_or_else(|| {
                    #[cfg(unix)]
                    {
                        use std::os::unix::process::ExitStatusExt;
                        128 + status.signal().unwrap_or_default()
                    }
                    #[cfg(not(unix))]
                    {
                        1
                    }
                }),
                Err(err) => {
                    log_warn(&format!("shell wait failed for {sid}: {err}"));
                    return;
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

        self.sessions.insert(
            session_id,
            ShellHandle {
                stdin_tx,
                stop,
                task,
                #[cfg(unix)]
                terminal: resize_handle,
            },
        );
    }

    pub fn resize(&self, session_id: &str, cols: u16, rows: u16) {
        #[cfg(unix)]
        if let Some(terminal) = self
            .sessions
            .get(session_id)
            .and_then(|h| h.terminal.as_ref())
            .and_then(|weak| weak.upgrade())
            && let Err(err) = pty::resize(&terminal, cols, rows)
        {
            log_warn(&format!("Terminal resize failed: {err}"));
        }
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
            let _ = handle.stop.send(());
        }
    }

    /// Terminate all open shell sessions (called when `agent.sock` disconnects).
    pub async fn shutdown(&mut self) {
        for (_, handle) in self.sessions.drain() {
            let _ = handle.stop.send(());
            // The IPC reader may already be gone during shutdown.
            let mut task = handle.task;
            if tokio::time::timeout(std::time::Duration::from_secs(2), &mut task)
                .await
                .is_err()
            {
                task.abort();
            }
        }
    }
}

fn user_shell() -> String {
    if cfg!(test) {
        return "/bin/sh".into();
    }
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
        let closed = tokio::time::timeout(std::time::Duration::from_secs(3), rx.recv())
            .await
            .unwrap();
        assert!(matches!(closed, Some(AgentIpcMessage::ShellOutput {
            session_id, exited: Some(_), ..
        }) if session_id == "sh-2"));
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
            AgentIpcMessage::ShellOutput {
                session_id, exited, ..
            } => {
                assert_eq!(session_id, "overflow");
                assert_eq!(exited, Some(126));
            }
            other => panic!("expected refusal ShellOutput, got {other:?}"),
        }
        mgr.shutdown().await;
    }
}

#[cfg(all(unix, test))]
mod terminal_tests {
    use super::*;
    use tokio::time::{Duration, timeout};

    async fn read_until(rx: &mut mpsc::Receiver<AgentIpcMessage>, marker: &str) {
        let mut text = String::new();
        timeout(Duration::from_secs(6), async {
            while let Some(AgentIpcMessage::ShellOutput {
                data_b64, exited, ..
            }) = rx.recv().await
            {
                text.push_str(&String::from_utf8_lossy(&B64.decode(data_b64).unwrap()));
                if text.contains(marker) {
                    return;
                }
                assert!(exited.is_none(), "terminal exited early");
            }
            panic!("terminal closed before marker");
        })
        .await
        .expect("no terminal response");
    }

    #[tokio::test]
    async fn terminal_keeps_directory_resizes_and_interrupts() {
        let mut manager = ShellManager::new();
        let (tx, mut rx) = mpsc::channel(64);
        manager.open("pty-test".into(), 80, 24, None, tx);
        manager
            .send_input("pty-test", &B64.encode("cd / && stty size\n"))
            .await;
        read_until(&mut rx, "24 80").await;
        manager.resize("pty-test", 95, 36);
        manager
            .send_input(
                "pty-test",
                &B64.encode("stty size; printf 'dir=%s\\n' \"$PWD\"; sleep 30\n"),
            )
            .await;
        read_until(&mut rx, "36 95").await;
        tokio::time::sleep(Duration::from_millis(150)).await;
        manager.send_input("pty-test", &B64.encode(b"\x03")).await;
        manager
            .send_input("pty-test", &B64.encode("printf 'resumed=%s\\n' \"$PWD\"\n"))
            .await;
        read_until(&mut rx, "resumed=/").await;
        manager.send_input("pty-test", &B64.encode("exit\n")).await;
        timeout(Duration::from_secs(4), async {
            while let Some(AgentIpcMessage::ShellOutput { exited, .. }) = rx.recv().await {
                if let Some(code) = exited {
                    assert_eq!(code, 0);
                    return;
                }
            }
            panic!("missing exit status");
        })
        .await
        .unwrap();
    }
}
