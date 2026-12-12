//! sudo-touchd CLI: `serve`, `pair`, `status`, `reset`.

use std::path::PathBuf;
use std::time::Duration;

use anyhow::Context as _;
use clap::{Parser, Subcommand};
use sudo_touch_protocol::IROH_ALPN;
use tracing::info;
use tracing_subscriber::EnvFilter;

use sudo_touchd::pairing::{self, PairingInfo};
use sudo_touchd::state::State;
use sudo_touchd::{Config, Ctx};

#[derive(Debug, Parser)]
#[command(
    name = "sudo-touchd",
    version,
    about = "sudo-touch host daemon: two-plane sudo approvals, notifications, audit"
)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Debug, Subcommand)]
enum Command {
    /// Run the daemon (binds sockets, iroh endpoint, worker sync).
    Serve,
    /// Generate a pairing token, print a QR/URL, then serve until pairing
    /// completes (and beyond; Ctrl+C stops the daemon).
    Pair,
    /// Print a summary of the persisted state without binding anything.
    Status,
    /// Wipe the persisted state: unpairs every device and rotates all keys.
    Reset,
    /// Suspend a PsychoScript gate program at `requestApproval`, teleport the
    /// suspended VM to a paired device (iroh plane + blind push wake), wait
    /// for its Face ID verdict, resume, and print the resumed JSON result.
    VmGate {
        /// Path to the psychoscript gate program to run.
        #[arg(long)]
        script: PathBuf,
        /// Human-readable title shown on the approving device.
        #[arg(long)]
        title: String,
        /// Seconds to wait for a device resume before giving up.
        #[arg(long, default_value_t = 60)]
        timeout_secs: u64,
    },
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    tracing_subscriber::fmt().with_env_filter(filter).init();

    let cli = Cli::parse();
    let cfg = Config::from_env();

    match cli.command {
        Command::Status => status(&cfg),
        Command::Reset => reset(&cfg),
        Command::Pair => run(cfg, Mode::Pair).await,
        Command::Serve => run(cfg, Mode::Serve).await,
        Command::VmGate { script, title, timeout_secs } => {
            vm_gate(cfg, script, title, timeout_secs).await
        }
    }
}

/// `sudo-touchd vm-gate --script <path> --title <title>`: run the gate
/// program, teleport the suspended VM state to a paired device, wait for the
/// verified resume, and print the resumed JSON result on stdout.
async fn vm_gate(cfg: Config, script: PathBuf, title: String, timeout_secs: u64) -> anyhow::Result<()> {
    let hostname = cfg
        .hostname_override
        .clone()
        .unwrap_or_else(sudo_touchd::system_hostname);
    let state = State::load_or_init(&cfg.state_path(), &hostname)
        .with_context(|| format!("loading state at {}", cfg.state_path().display()))?;
    let ctx = Ctx::new(&cfg, state)?;
    let script_text = std::fs::read_to_string(&script)
        .with_context(|| format!("reading gate script {}", script.display()))?;

    let outcome = sudo_touchd::vm_gate::run_vm_gate(
        &ctx,
        &script_text,
        &title,
        Duration::from_secs(timeout_secs),
    )
    .await?;

    // The resumed JSON result is the command's stdout contract.
    println!("{}", serde_json::to_string_pretty(&outcome.result_json)?);
    for line in &outcome.logs {
        info!("gate: {line}");
    }
    Ok(())
}

enum Mode {
    Serve,
    Pair,
}

async fn run(cfg: Config, mode: Mode) -> anyhow::Result<()> {
    // ---- state ----
    let hostname = cfg
        .hostname_override
        .clone()
        .unwrap_or_else(sudo_touchd::system_hostname);
    let mut state = State::load_or_init(&cfg.state_path(), &hostname)
        .with_context(|| format!("loading state at {}", cfg.state_path().display()))?;
    if let Some(name) = &cfg.hostname_override
        && state.hostname != *name
    {
        state.hostname = name.clone();
        state.save(&cfg.state_path())?;
    }
    if cfg.disarmed {
        state.disarmed = true;
        state.save(&cfg.state_path())?;
        info!("daemon is DISARMED (SUDO_TOUCH_DISARMED=1): all sudo requests fail fast");
    }

    // ---- pairing (token + banner) ----
    if matches!(mode, Mode::Pair) {
        let token = state.new_pairing_token();
        state.save(&cfg.state_path())?;
        info!("generated a new pairing token");
        let _ = token; // printed after the endpoint is up, with the live NodeID
    }

    let ctx = Ctx::new(&cfg, state)?;

    // ---- iroh direct plane ----
    let (endpoint, router) = sudo_touchd::iroh_node::start_endpoint(&ctx)
        .await
        .context("starting the iroh endpoint")?;
    let node_id = endpoint.id().to_string();
    info!(
        "iroh endpoint up: node {node_id}, ALPN {}",
        String::from_utf8_lossy(IROH_ALPN)
    );

    match mode {
        Mode::Pair => {
            let token = ctx
                .state
                .lock()
                .unwrap()
                .active_pairing_token
                .clone()
                .expect("pair command always sets a token");
            let info = PairingInfo {
                host_id: ctx.host_id(),
                hostname: ctx.hostname(),
                worker_url: cfg.worker_url.clone(),
                iroh_node_id: node_id.clone(),
                host_pubkey_b64: ctx.state.lock().unwrap().host_pubkey_b64()?,
                pairing_token: token,
                webauthn_rp_id: cfg.webauthn_rp_id.clone(),
            };
            println!("{}", pairing::format_pairing_output(&info));
            println!("Waiting for a device to complete pairing... (Ctrl+C to stop)");
        }
        Mode::Serve => {
            println!(
                "sudo-touchd serving: host {} on node {node_id} (peers: {})",
                ctx.host_id(),
                ctx.state.lock().unwrap().paired_peers.len()
            );
        }
    }

    // ---- local sockets ----
    {
        let ctx = ctx.clone();
        let path = cfg.agent_socket.clone();
        tokio::spawn(async move {
            if let Err(e) = sudo_touchd::agent::serve(ctx, &path).await {
                tracing::error!("agent socket server failed: {e:#}");
            }
        });
    }
    {
        let ctx = ctx.clone();
        let path = cfg.pam_socket.clone();
        tokio::spawn(async move {
            if let Err(e) = sudo_touchd::pam::serve(ctx, &path).await {
                tracing::error!("pam socket server failed: {e:#}");
            }
        });
    }

    // ---- worker control plane ----
    if let Some(worker) = ctx.worker.clone() {
        // Announce this host (NodeID + audit pubkey) to the control plane so
        // devices can discover it. Best-effort: a briefly unreachable Worker
        // only costs the registration, never the daemon.
        {
            let worker = worker.clone();
            let ctx = ctx.clone();
            let node_id_for_register = node_id.clone();
            tokio::spawn(async move {
                let hostname = ctx.hostname();
                let pubkey = match ctx.state.lock().unwrap().host_pubkey_b64() {
                    Ok(pk) => pk,
                    Err(e) => {
                        tracing::warn!("host pubkey unavailable for registration: {e:#}");
                        return;
                    }
                };
                match worker
                    .register(&hostname, &node_id_for_register, &pubkey, Duration::from_secs(8))
                    .await
                {
                    Ok(()) => info!("host registered with the worker control plane"),
                    Err(e) => tracing::warn!("worker host registration failed: {e:#}"),
                }
            });
        }
        let ws_url = worker.ws_url();
        let worker_ctx = ctx.clone();
        tokio::spawn(async move {
            worker.run_ws_sync(worker_ctx).await;
        });
        info!("worker sync enabled: {ws_url}");
    } else {
        info!("no SUDO_TOUCH_WORKER_URL set: control-plane sync disabled");
    }

    // ---- run until signalled ----
    wait_for_shutdown().await;
    info!("shutting down");
    router
        .shutdown()
        .await
        .map_err(|e| anyhow::anyhow!("router shutdown: {e}"))?;
    endpoint.close().await;
    Ok(())
}

async fn wait_for_shutdown() {
    use tokio::signal::unix::{SignalKind, signal};
    let mut sigterm = signal(SignalKind::terminate()).expect("install SIGTERM handler");
    tokio::select! {
        _ = tokio::signal::ctrl_c() => {}
        _ = sigterm.recv() => {}
    }
}

fn status(cfg: &Config) -> anyhow::Result<()> {
    let path = cfg.state_path();
    if !path.exists() {
        println!(
            "sudo-touchd is not initialised yet (no {}); run `sudo-touchd pair`.",
            path.display()
        );
        return Ok(());
    }
    let state = State::load(&path)?;
    println!("host_id          : {}", state.host_id);
    println!("hostname         : {}", state.hostname);
    println!("disarmed         : {}", state.disarmed);
    println!("audit_seq        : {}", state.audit_seq);
    println!("last_audit_hash  : {}", &state.last_audit_hash[..16.min(state.last_audit_hash.len())]);
    println!("active_pairing   : {}", state.active_pairing_token.is_some());
    println!("worker_url       : {}", cfg.worker_url.clone().unwrap_or_else(|| "(none)".into()));
    println!("webauthn_rp_id   : {}", cfg.webauthn_rp_id);
    println!("paired peers     : {}", state.paired_peers.len());
    for peer in &state.paired_peers {
        println!(
            "  - {} ({}) passkey: {}",
            peer.device_name,
            &peer.peer_node_id[..16.min(peer.peer_node_id.len())],
            if peer.webauthn_cred_id.is_some() { "enrolled" } else { "none" }
        );
    }
    println!(
        "rules            : forward={} fail_fast={} screenshots={:?}",
        state.rules.forward_enabled,
        state.rules.fail_fast_offline,
        state.rules.screenshot_mode
    );
    Ok(())
}

fn reset(cfg: &Config) -> anyhow::Result<()> {
    let path = cfg.state_path();
    if path.exists() {
        std::fs::remove_file(&path)
            .with_context(|| format!("removing {}", path.display()))?;
        println!("state removed: {}", path.display());
        println!("all devices unpaired; keys will be regenerated on next start");
    } else {
        println!("nothing to reset (no {})", path.display());
    }
    if cfg.worker_url.is_none() {
        // No cloud state to invalidate from here; the DO data is keyed by the
        // old host_id and becomes unreadable garbage once keys rotate.
        println!("note: paired-device history in the Worker becomes stale");
    }
    Ok(())
}
