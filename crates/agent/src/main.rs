//! `sudoloco-agent` — the unprivileged desktop-user session agent.
//!
//! Per `ARCHITECTURE.md` the agent runs as the logged-in desktop user and:
//!
//! 1. **Passively mirrors notifications.** It converts its session-bus
//!    connection into a D-Bus monitor (`BecomeMonitor`) filtered to
//!    `Notify` method calls on `/org/freedesktop/Notifications`. It never owns
//!    the well-known name and never registers an object server, so the
//!    desktop's real notification daemon (e.g. Quickshell) keeps serving
//!    clients completely normally while we observe calls in passing.
//! 2. **Applies `NotificationRules` locally**: `Muted` apps are dropped on
//!    the host before they are ever encrypted or uploaded, `Priority` vs
//!    `Normal` comes from `app_rules`, and `forward_enabled` + quiet hours
//!    are respected (`notify` module).
//! 3. **Serves advisory context** for `sudo` challenges over the daemon-owned
//!    `/run/sudoloco/agent.sock` (or `SUDOLOCO_AGENT_SOCKET`): Hyprland
//!    active-window info plus policy-vetted `grim` screenshots compressed
//!    with the `image` crate. `agent.sock` is strictly advisory — no
//!    approval decision ever crosses it.
//! 4. **Optionally streams a voxl-style Live Peek** (`stream` module,
//!    Phase 3) when `loco` forwards a `StreamStart`: native
//!    Wayland/Hyprland capture via `grim` (JPEG keyframes, or H.264 from an
//!    optional external encoder), or a loopback-only bridge to a local
//!    `voxl-server`. Every frame is gated on the active window against the
//!    privacy blocklist, and remote input is sanitized before it ever
//!    reaches `wtype`/`ydotool`/`wl-copy`.
//! 5. **Applies PsychoScript notification policies** (`notify` module,
//!    Phase 4): when the synced rules carry a `policy_script`, it runs in a
//!    sandboxed interpreter and may override the static app rules, always
//!    falling back to them on any script error.
//! 6. **Optionally bridges vault RPCs** behind the `deadbolt-plugin` cargo
//!    feature (off by default) over the dedicated, single-client
//!    `vault-agent.sock`, invoking the local `deadbolt` CLI with secrets
//!    passed only over stdin, never in argv.

use std::collections::HashSet;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use sudoloco_protocol::{AgentIpcMessage, NotificationRules};
use tokio::sync::{Mutex, RwLock, mpsc};

#[cfg(not(target_os = "macos"))]
mod dbus_monitor;
#[cfg(not(target_os = "macos"))]
use dbus_monitor as desktop_monitor;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
use macos as desktop_monitor;
mod deadbolt;
mod hyprland;
mod ipc;
mod notify;
mod screenshot;
mod shell;
mod stream;

/// Mutable agent state shared between the D-Bus monitor and the IPC session.
#[derive(Debug, Default)]
pub struct AgentState {
    rules: RwLock<NotificationRules>,
    input_lock: Mutex<()>,
    pressed_keys: std::sync::Mutex<HashSet<String>>,
    input_seq: std::sync::atomic::AtomicU64,
    pub(crate) input_done: std::sync::atomic::AtomicU64,
}

impl AgentState {
    pub fn new() -> Self {
        Self {
            rules: RwLock::new(NotificationRules::default()),
            input_lock: Mutex::new(()),
            pressed_keys: std::sync::Mutex::new(HashSet::new()),
            input_seq: std::sync::atomic::AtomicU64::new(0),
            input_done: std::sync::atomic::AtomicU64::new(0),
        }
    }

    /// Reserve the next remote-input slot so spawned handlers run in arrival order.
    pub fn next_input_ticket(&self) -> u64 {
        self.input_seq
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
    }

    /// Serialize remote input so key events cannot be reordered by concurrent tasks.
    pub async fn lock_input(&self, ticket: u64) -> tokio::sync::MutexGuard<'_, ()> {
        loop {
            let guard = self.input_lock.lock().await;
            if self.input_done.load(std::sync::atomic::Ordering::SeqCst) == ticket {
                return guard;
            }
            drop(guard);
            tokio::task::yield_now().await;
        }
    }

    pub fn finish_input(&self, ticket: u64) {
        self.input_done
            .store(ticket + 1, std::sync::atomic::Ordering::SeqCst);
    }

    pub fn note_key_down(&self, key: &str) {
        if let Ok(mut keys) = self.pressed_keys.lock() {
            keys.insert(key.to_string());
        }
    }

    pub fn note_key_up(&self, key: &str) {
        if let Ok(mut keys) = self.pressed_keys.lock() {
            keys.remove(key);
        }
    }

    pub fn key_was_pressed(&self, key: &str) -> bool {
        self.pressed_keys
            .lock()
            .map(|keys| keys.contains(key))
            .unwrap_or(false)
    }

    /// A snapshot of the currently active rules.
    pub async fn rules(&self) -> NotificationRules {
        self.rules.read().await.clone()
    }

    /// Apply a `RulesUpdated` message from the daemon.
    pub async fn set_rules(&self, rules: NotificationRules) {
        *self.rules.write().await = rules;
    }
}

/// Seconds since the Unix epoch (0 if the clock is before the epoch).
pub fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Current local wall-clock hour (0-23), used for quiet-hours evaluation.
pub fn local_hour() -> u8 {
    use chrono::Timelike;
    chrono::Local::now().hour() as u8
}

/// Best-effort host identity for `DesktopNotification::host_id`.
///
/// `loco` owns the canonical host id and may rewrite this field when
/// it receives a `NotificationEvent`; this is only a sane default so the
/// wire type can be filled in on the user side.
pub fn local_hostname() -> String {
    std::fs::read_to_string("/proc/sys/kernel/hostname")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "unknown-host".to_string())
}

/// Dependency-free stderr logging. Callers must never pass secrets.
pub fn log_info(msg: &str) {
    eprintln!("[{}] [sudoloco-agent info] {msg}", now_unix());
}

/// See [`log_info`].
pub fn log_warn(msg: &str) {
    eprintln!("[{}] [sudoloco-agent warn] {msg}", now_unix());
}

#[tokio::main]
async fn main() {
    let state = Arc::new(AgentState::new());
    #[cfg(target_os = "macos")]
    {
        state.rules.write().await.forward_enabled = false;
    }

    // One channel, one writer: everything the agent sends to loco
    // (forwarded notifications, context responses, vault bridge results) goes
    // through here so each connection writes frames from a single task.
    let (out_tx, out_rx) = mpsc::channel::<AgentIpcMessage>(256);

    // IPC client toward the root daemon; reconnects forever.
    tokio::spawn(ipc::run_session_loop(state.clone(), out_tx.clone(), out_rx));

    // Vault traffic is isolated from the multi-client advisory agent bus.
    tokio::spawn(ipc::run_vault_session_loop());

    // Passive notification mirroring; runs until the process is stopped.
    if let Err(err) = desktop_monitor::run(state, out_tx).await {
        log_warn(&format!("notification monitor exited: {err}"));
    }
}
