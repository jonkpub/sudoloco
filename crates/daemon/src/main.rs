//! loco CLI: `serve`, `pair`, `qr`, `toggle`, `status`, `revoke`, `reset`,
//! `vm-gate`, `secret-request`, `secret-leases`, `secret-revoke`.

use std::path::PathBuf;
use std::time::Duration;

use anyhow::Context as _;
use clap::{Parser, Subcommand};
use sudoloco_protocol::IROH_ALPN;
use tracing::info;
use tracing_subscriber::EnvFilter;

use sudoloco_daemon::pairing::{self, PairingInfo};
use sudoloco_daemon::state::State;
use sudoloco_daemon::{Config, Ctx};

#[derive(Debug, Parser)]
#[command(name = "loco", version)]
#[cfg_attr(feature = "alpha", command(about = "SudoLoco alpha: sudo approvals on macOS and Linux"))]
#[cfg_attr(not(feature = "alpha"), command(about = "sudoloco host daemon: two-plane sudo approvals, notifications, audit"))]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Debug, Subcommand)]
enum Command {
    /// Run the host daemon.
    Serve,
    /// Generate a pairing token, print a QR/URL, then serve until pairing
    /// completes (and beyond; Ctrl+C stops the daemon).
    Pair,
    /// Generate/rotate a pairing token, print QR/URL/JSON, and optionally
    /// render a crisp QR PNG without keeping the daemon running.
    Qr {
        /// Render a crisp QR PNG to the given path.
        #[arg(long)]
        png: Option<PathBuf>,
        /// Output machine-readable JSON on stdout.
        #[arg(long)]
        json: bool,
    },
    /// Arm or disarm remote sudo approval.
    #[cfg(feature = "alpha")]
    Toggle {
        #[arg(long, required = true)]
        armed: Option<bool>,
    },
    #[cfg(not(feature = "alpha"))]
    /// Update armed / notification forwarding / screenshot rules in state.json
    /// and print the updated status JSON.
    Toggle {
        /// Arm (`true`) or disarm (`false`) remote sudo approvals.
        #[arg(long)]
        armed: Option<bool>,
        /// Enable (`true`) or disable (`false`) desktop notification forwarding.
        #[arg(long)]
        forward: Option<bool>,
        /// Context screenshot mode (`off`, `window`, `display`).
        #[arg(long)]
        screenshots: Option<String>,
    },
    /// Print a summary of the persisted state without binding anything.
    Status {
        /// Output machine-readable JSON on stdout (works even before init).
        #[arg(long)]
        json: bool,
    },
    /// Revoke one direct pairing by its full NodeID. Requires a running daemon.
    Revoke { node_id: String },
    #[cfg(not(feature = "alpha"))]
    /// Allow or deny Face ID-confirmed login changes from one paired phone.
    VaultWrites { node_id: String, #[arg(value_parser=["on","off"])] mode: String },
    /// Wipe the persisted state: unpairs every device and rotates all keys.
    Reset,
    #[cfg(not(feature = "alpha"))]
    /// Suspend a PsychoScript gate program at `requestApproval`, teleport the
    /// suspended VM to a paired device (iroh plane + blind push wake), wait
    /// for a decision and print JSON. A reply stops the script. Decisions
    /// with messages return decision, approved, message, and an optional
    /// script result. Without a message, stdout is the original script result.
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
    #[cfg(not(feature = "alpha"))]
    /// Request one Deadbolt field with desktop Touch ID or paired phone approval.
    SecretRequest {
        /// `deadbolt://item/field` reference to release after approval.
        #[arg(long)]
        reference: String,
        /// Agent or process identity shown on the phone.
        #[arg(long)]
        requester: String,
        /// Why the secret is needed.
        #[arg(long)]
        purpose: String,
        /// Lease TTL in seconds (clamped to 15..=300; default 60).
        #[arg(long)]
        ttl: Option<u64>,
        /// Seconds to wait for biometric approval (default 60).
        #[arg(long, default_value_t = 60)]
        timeout_secs: u64,
        /// Inject the secret into a child environment instead of printing it.
        #[arg(long)]
        exec: bool,
        /// Environment variable name used with `--exec` (default `DEADBOLT_SECRET`).
        #[arg(long, default_value = "DEADBOLT_SECRET")]
        env: String,
        /// Command and arguments to run after `--` when `--exec` is set.
        #[arg(last = true)]
        command: Vec<String>,
    },
    #[cfg(not(feature = "alpha"))]
    /// List active secret leases (redacted metadata only).
    SecretLeases {
        /// Output machine-readable JSON on stdout.
        #[arg(long)]
        json: bool,
    },
    #[cfg(not(feature = "alpha"))]
    /// Revoke an active secret lease immediately.
    SecretRevoke { lease_id: String },
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_writer(std::io::stderr)
        .init();

    let cli = Cli::parse();
    let cfg = Config::from_env();
    #[cfg(feature = "alpha")]
    {
        #[cfg(target_os = "macos")]
        if sudoloco_daemon::current_uid() == 0 {
            use std::os::unix::fs::MetadataExt;
            anyhow::ensure!(
                cfg.data_dir == std::path::Path::new(sudoloco_daemon::DEFAULT_DATA_DIR)
                    && cfg.pam_socket == std::path::Path::new(sudoloco_daemon::DEFAULT_PAM_SOCKET),
                "the macOS system alpha requires its fixed data directory and PAM socket"
            );
            let dir = std::fs::symlink_metadata(&cfg.data_dir)?;
            anyhow::ensure!(
                dir.is_dir() && dir.uid() == 0 && dir.mode() & 0o7777 == 0o700,
                "the macOS alpha directory must be private to root (0700)"
            );
        }
        if matches!(&cli.command, Command::Serve | Command::Pair | Command::Qr { .. }) {
            sudoloco_daemon::alpha::origin(&cfg)?;
            anyhow::ensure!(
                std::env::var("SUDOLOCO_VIEW_ONLY").as_deref() != Ok("1"),
                "unset SUDOLOCO_VIEW_ONLY or use the development build"
            );
        }
        anyhow::ensure!(
            cfg.data_dir != std::path::Path::new("/var/lib/sudoloco")
                && cfg.pam_socket != std::path::Path::new("/run/sudoloco/pam.sock"),
            "use a separate data directory and PAM socket for the alpha host"
        );
    }

    match cli.command {
        Command::Status { json } => status(&cfg, json),
        #[cfg(feature = "alpha")]
        Command::Toggle { armed } => toggle(&cfg, armed, None, None),
        Command::Qr { png, json } => qr(&cfg, png, json),
        #[cfg(not(feature = "alpha"))]
        Command::Toggle { armed, forward, screenshots } => {
            toggle(&cfg, armed, forward, screenshots.as_deref())
        }
        Command::Revoke { node_id } => {
            sudoloco_daemon::admin::request(&cfg, &node_id).await?;
            #[cfg(feature = "alpha")]
            println!("Direct pairing revoked.");
            #[cfg(not(feature = "alpha"))]
            println!("Direct pairing revoked. Retire any worker grants and notification subscriptions separately.");
            Ok(())
        }
        #[cfg(not(feature = "alpha"))]
        Command::VaultWrites { node_id, mode } => {
            sudoloco_daemon::admin::vault_writes(&cfg, &node_id, mode == "on").await?;
            println!("Vault writes {mode}. Unlock the phone vault again.");
            Ok(())
        }
        Command::Reset => reset(&cfg).await,
        Command::Pair => run(cfg, Mode::Pair).await,
        Command::Serve => run(cfg, Mode::Serve).await,
        #[cfg(not(feature = "alpha"))]
        Command::VmGate { script, title, timeout_secs } => {
            vm_gate(cfg, script, title, timeout_secs).await
        }
        #[cfg(not(feature = "alpha"))]
        Command::SecretRequest {
            reference,
            requester,
            purpose,
            ttl,
            timeout_secs,
            exec,
            env,
            command,
        } => secret_request(reference, requester, purpose, ttl, timeout_secs, exec, env, command).await,
        #[cfg(not(feature = "alpha"))]
        Command::SecretLeases { json } => secret_leases(json).await,
        #[cfg(not(feature = "alpha"))]
        Command::SecretRevoke { lease_id } => secret_revoke(lease_id).await,
    }
}

#[cfg(not(feature = "alpha"))]
/// `loco vm-gate --script <path> --title <title>`: run the gate
/// program, teleport the suspended VM state to a paired device, wait for the
/// device response, and print its JSON result on stdout.
async fn vm_gate(cfg: Config, script: PathBuf, title: String, timeout_secs: u64) -> anyhow::Result<()> {
    let hostname = cfg
        .hostname_override
        .clone()
        .unwrap_or_else(sudoloco_daemon::system_hostname);
    let state = State::load_or_init(&cfg.state_path(), &hostname)
        .with_context(|| format!("loading state at {}", cfg.state_path().display()))?;
    let ctx = Ctx::new(&cfg, state)?;
    let script_text = std::fs::read_to_string(&script)
        .with_context(|| format!("reading gate script {}", script.display()))?;

    let outcome = sudoloco_daemon::vm_gate::run_vm_gate(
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

#[cfg(not(feature = "alpha"))]
async fn secret_request(
    reference: String,
    requester: String,
    purpose: String,
    ttl: Option<u64>,
    timeout_secs: u64,
    exec: bool,
    env_name: String,
    command: Vec<String>,
) -> anyhow::Result<()> {
    if exec && command.is_empty() {
        anyhow::bail!("--exec requires a command after --");
    }
    if !exec && !command.is_empty() {
        anyhow::bail!("trailing command requires --exec");
    }
    let exec_spec = exec.then(|| sudoloco_protocol::secret::SecretExecSpec {
        env: env_name,
        command,
    });
    let response = sudoloco_daemon::secret::ipc_request(
        &sudoloco_daemon::secret::secret_socket_path(),
        &sudoloco_protocol::secret::SecretIpcRequest::Release {
            reference,
            requester,
            purpose,
            ttl_secs: ttl,
            timeout_secs: Some(timeout_secs),
            exec: exec_spec,
        },
    )
    .await?;
    match response {
        sudoloco_protocol::secret::SecretIpcResponse::Released {
            lease_id,
            request_id,
            reference,
            secret,
            expires_at,
            ttl_secs,
        } => {
            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({
                    "approved": true,
                    "lease_id": lease_id,
                    "request_id": request_id,
                    "reference": reference,
                    "secret": secret,
                    "expires_at": expires_at,
                    "ttl_secs": ttl_secs,
                }))?
            );
            Ok(())
        }
        sudoloco_protocol::secret::SecretIpcResponse::Executed {
            lease_id,
            request_id,
            reference,
            expires_at,
            ttl_secs,
            exit_code,
            revoked,
        } => {
            println!(
                "{}",
                serde_json::json!({
                    "approved": true,
                    "lease_id": lease_id,
                    "request_id": request_id,
                    "reference": reference,
                    "expires_at": expires_at,
                    "ttl_secs": ttl_secs,
                    "exit_code": exit_code,
                    "revoked": revoked,
                })
            );
            if revoked {
                anyhow::bail!("supervised secret lease was revoked");
            }
            if exit_code.unwrap_or(1) != 0 {
                std::process::exit(exit_code.unwrap_or(1));
            }
            Ok(())
        }
        sudoloco_protocol::secret::SecretIpcResponse::Denied { request_id, reason } => {
            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({
                    "approved": false,
                    "request_id": request_id,
                    "reason": reason,
                }))?
            );
            std::process::exit(1);
        }
        sudoloco_protocol::secret::SecretIpcResponse::Error { error } => {
            anyhow::bail!("{error}");
        }
        other => anyhow::bail!("unexpected secret response: {other:?}"),
    }
}

#[cfg(not(feature = "alpha"))]
async fn secret_leases(json: bool) -> anyhow::Result<()> {
    let response = sudoloco_daemon::secret::ipc_request(
        &sudoloco_daemon::secret::secret_socket_path(),
        &sudoloco_protocol::secret::SecretIpcRequest::ListLeases,
    )
    .await?;
    match response {
        sudoloco_protocol::secret::SecretIpcResponse::Leases { leases } => {
            if json {
                println!("{}", serde_json::to_string_pretty(&leases)?);
            } else if leases.is_empty() {
                println!("No active secret leases.");
            } else {
                for lease in leases {
                    println!(
                        "{}  {}  {}  ttl_until={}  {}",
                        lease.lease_id, lease.reference, lease.requester, lease.expires_at, lease.purpose
                    );
                }
            }
            Ok(())
        }
        other => anyhow::bail!("unexpected secret response: {other:?}"),
    }
}

#[cfg(not(feature = "alpha"))]
async fn secret_revoke(lease_id: String) -> anyhow::Result<()> {
    let response = sudoloco_daemon::secret::ipc_request(
        &sudoloco_daemon::secret::secret_socket_path(),
        &sudoloco_protocol::secret::SecretIpcRequest::Revoke { lease_id },
    )
    .await?;
    match response {
        sudoloco_protocol::secret::SecretIpcResponse::Revoked { ok, message, lease_id } => {
            println!("{message} ({lease_id})");
            if ok { Ok(()) } else { anyhow::bail!("{message}") }
        }
        other => anyhow::bail!("unexpected secret response: {other:?}"),
    }
}

enum Mode {
    Serve,
    Pair,
}

async fn daemon_socket_live(path: &std::path::Path) -> bool {
    use std::os::unix::fs::FileTypeExt;
    let is_socket = std::fs::symlink_metadata(path)
        .is_ok_and(|meta| meta.file_type().is_socket());
    if !is_socket {
        return false;
    }
    matches!(
        tokio::time::timeout(
            Duration::from_millis(500),
            tokio::net::UnixStream::connect(path),
        )
        .await,
        Ok(Ok(_))
    )
}

async fn daemon_already_serving(cfg: &Config) -> bool {
    if daemon_socket_live(&cfg.pam_socket).await {
        return true;
    }
    if !cfg!(feature = "alpha") && daemon_socket_live(&cfg.agent_socket).await {
        return true;
    }
    let revoke = cfg.state_path().with_file_name("revoke.sock");
    if daemon_socket_live(&revoke).await {
        return true;
    }
    !cfg!(feature = "alpha") && daemon_socket_live(&sudoloco_daemon::secret::secret_socket_path()).await
}

async fn run(cfg: Config, mode: Mode) -> anyhow::Result<()> {
    // The alpha needs a foreground session for trusted confirmation. Full
    // builds can also mint a new code for a daemon already serving.
    #[cfg(feature = "alpha")]
    {
        use std::io::IsTerminal;
        anyhow::ensure!(
            !daemon_already_serving(&cfg).await,
            "stop the running alpha host before starting a new foreground session"
        );
        if matches!(mode, Mode::Pair) {
            anyhow::ensure!(
                std::io::stdin().is_terminal() && std::io::stdout().is_terminal(),
                "use loco pair directly in a foreground terminal"
            );
        }
    }
    #[cfg(not(feature = "alpha"))]
    if matches!(mode, Mode::Pair) && daemon_already_serving(&cfg).await {
        let info = sudoloco_daemon::generate_qr(&cfg, None)?;
        println!(
            "loco is already serving on {}; minted a fresh pairing code for the running daemon.",
            cfg.pam_socket.display()
        );
        println!("{}", pairing::format_pairing_output(&info));
        return Ok(());
    }

    // Keep the session lock until shutdown. Acquire filesystem locks on a
    // blocking worker, without occupying the router or holding them over I/O.
    #[cfg(feature = "alpha")]
    let (_owner, transaction) = {
        let config = cfg.clone();
        tokio::task::spawn_blocking(move || sudoloco_daemon::alpha::lock_start(&config)).await??
    };
    // ---- state ----
    let hostname = cfg
        .hostname_override
        .clone()
        .unwrap_or_else(sudoloco_daemon::system_hostname);
    let mut state = State::load_or_init(&cfg.state_path(), &hostname)
        .with_context(|| format!("loading state at {}", cfg.state_path().display()))?;
    #[cfg(feature = "alpha")]
    {
        if matches!(mode, Mode::Pair) {
            sudoloco_daemon::alpha::check_enrollment(&state)?;
        } else {
            sudoloco_daemon::alpha::check_state(&state)?;
        }
    }
    if let Some(name) = &cfg.hostname_override
        && state.hostname != *name
    {
        state.hostname = name.clone();
        state.save(&cfg.state_path())?;
    }
    if cfg.disarmed {
        state.disarmed = true;
        state.save(&cfg.state_path())?;
        info!("daemon is DISARMED (SUDOLOCO_DISARMED=1): all sudo requests fail fast");
    }

    // ---- pairing (token + banner) ----
    if matches!(mode, Mode::Pair) {
        let token = state.new_pairing_token();
        state.save(&cfg.state_path())?;
        info!("generated a new pairing token");
        let _ = token; // printed after the endpoint is up, with the live NodeID
    }

    #[cfg(feature = "alpha")]
    drop(transaction);
    let ctx = Ctx::new(&cfg, state)?;

    // ---- iroh direct plane ----
    let (endpoint, router) = sudoloco_daemon::iroh_node::start_endpoint(&ctx)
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
                "loco serving: host {} on node {node_id} (peers: {})",
                ctx.host_id(),
                ctx.state.lock().unwrap().paired_peers.len()
            );
        }
    }

    {
        let controls = ctx.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                if let Err(e) = controls.refresh_controls() {
                    tracing::warn!("refreshing local controls failed: {e:#}");
                }
            }
        });
    }

    start_local_services(&cfg, &ctx);

    // ---- worker control plane ----
    #[cfg(not(feature = "alpha"))]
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
                let anchor = {
                    let st = ctx.state.lock().unwrap();
                    (st.audit_seq, st.last_audit_hash.clone())
                };
                match worker
                    .register(&hostname, &node_id_for_register, &pubkey, anchor, Duration::from_secs(8))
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
        info!("no SUDOLOCO_WORKER_URL set: control-plane sync disabled");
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

fn start_local_services(cfg: &Config, ctx: &std::sync::Arc<Ctx>) {
    {
        let ctx = ctx.clone();
        tokio::spawn(async move {
            if let Err(e) = sudoloco_daemon::admin::serve(ctx).await {
                tracing::error!("local revocation service unavailable: {e:#}");
            }
        });
    }
    #[cfg(not(feature = "alpha"))]
    {
        let ctx = ctx.clone();
        let path = cfg.agent_socket.clone();
        tokio::spawn(async move {
            if let Err(e) = sudoloco_daemon::agent::serve(ctx, &path).await {
                tracing::error!("agent socket server failed: {e:#}");
            }
        });
    }
    #[cfg(not(feature = "alpha"))]
    match sudoloco_daemon::agent::configured_agent_uid() {
        Ok(expected_uid) => {
            let ctx = ctx.clone();
            let path = sudoloco_daemon::agent::vault_socket_path();
            tokio::spawn(async move {
                if let Err(e) =
                    sudoloco_daemon::agent::serve_vault(ctx, &path, expected_uid).await
                {
                    tracing::error!("vault-agent socket server failed: {e:#}");
                }
            });
        }
        Err(error) => tracing::warn!(
            "vault bridge disabled: {error:#}; set the exact desktop UID to enable it"
        ),
    }
    {
        let ctx = ctx.clone();
        let path = cfg.pam_socket.clone();
        tokio::spawn(async move {
            if let Err(e) = sudoloco_daemon::pam::serve(ctx, &path).await {
                tracing::error!("pam socket server failed: {e:#}");
            }
        });
    }
    #[cfg(not(feature = "alpha"))]
    {
        let ctx = ctx.clone();
        let path = sudoloco_daemon::secret::secret_socket_path();
        tokio::spawn(async move {
            if let Err(e) = sudoloco_daemon::secret::serve(ctx, &path).await {
                tracing::error!("secret socket server failed: {e:#}");
            }
        });
    }
}

async fn wait_for_shutdown() {
    use tokio::signal::unix::{SignalKind, signal};
    let mut sigterm = signal(SignalKind::terminate()).expect("install SIGTERM handler");
    tokio::select! {
        _ = tokio::signal::ctrl_c() => {}
        _ = sigterm.recv() => {}
    }
}

fn status(cfg: &Config, json: bool) -> anyhow::Result<()> {
    if json {
        let st = sudoloco_daemon::build_status(cfg)?;
        println!("{}", serde_json::to_string_pretty(&st)?);
        return Ok(());
    }
    let path = cfg.state_path();
    if !path.exists() {
        println!(
            "loco is not initialised yet (no {}); run `loco pair`.",
            path.display()
        );
        return Ok(());
    }
    let state = State::load(&path)?;
    println!("host_id          : {}", state.host_id);
    println!("hostname         : {}", state.hostname);
    println!("iroh_node_id     : {}", state.iroh_node_id()?);
    println!("disarmed         : {}", state.disarmed);
    println!("audit_seq        : {}", state.audit_seq);
    println!("last_audit_hash  : {}", &state.last_audit_hash[..16.min(state.last_audit_hash.len())]);
    println!("active_pairing   : {}", state.pairing_active());
    println!("worker_url       : {}", cfg.worker_url.clone().unwrap_or_else(|| "(none)".into()));
    println!("webauthn_rp_id   : {}", cfg.webauthn_rp_id);
    println!("paired peers     : {}", state.paired_peers.len());
    for peer in &state.paired_peers {
        #[cfg(feature = "alpha")]
        println!("  - {} ({})", peer.device_name.escape_default(), peer.peer_node_id);
        #[cfg(not(feature = "alpha"))]
        println!(
            "  - {} ({}) passkey: {} · vault writes: {}",
            peer.device_name.escape_default(),
            peer.peer_node_id,
            if peer.webauthn_cred_id.is_some() { "enrolled" } else { "none" },
            peer.capabilities.can_vault_write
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

fn qr(cfg: &Config, png: Option<PathBuf>, json: bool) -> anyhow::Result<()> {
    let info = sudoloco_daemon::generate_qr(cfg, png.as_deref())?;
    if json {
        let doc = pairing::qr_output_json(&info, png.as_deref());
        println!("{}", serde_json::to_string_pretty(&doc)?);
    } else {
        println!("{}", pairing::format_pairing_output(&info));
        if let Some(path) = png {
            println!("qr_png          : {}", path.display());
        }
    }
    Ok(())
}

fn toggle(
    cfg: &Config,
    armed: Option<bool>,
    forward: Option<bool>,
    screenshots: Option<&str>,
) -> anyhow::Result<()> {
    let st = sudoloco_daemon::toggle_state(cfg, armed, forward, screenshots)?;
    println!("{}", serde_json::to_string_pretty(&st)?);
    Ok(())
}

async fn reset(cfg: &Config) -> anyhow::Result<()> {
    let path = cfg.state_path();
    #[cfg(feature = "alpha")]
    let _locks = {
        anyhow::ensure!(!daemon_already_serving(cfg).await, "stop loco before resetting the alpha host");
        let config = cfg.clone();
        tokio::task::spawn_blocking(move || sudoloco_daemon::alpha::lock_start(&config)).await??
    };
    if path.exists() {
        std::fs::remove_file(&path)
            .with_context(|| format!("removing {}", path.display()))?;
        println!("state removed: {}", path.display());
        println!("all devices unpaired; keys will be regenerated on next start");
    } else {
        println!("nothing to reset (no {})", path.display());
    }
    #[cfg(not(feature = "alpha"))]
    if cfg.worker_url.is_none() {
        // No cloud state to invalidate from here; the DO data is keyed by the
        // old host_id and becomes unreadable garbage once keys rotate.
        println!("note: paired-device history in the Worker becomes stale");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn pair_detects_a_live_daemon_socket() {
        let dir = std::env::temp_dir().join(format!(
            "loco-pair-live-{}-{}",
            std::process::id(),
            rand::random::<u64>()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let cfg = Config {
            pam_socket: dir.join("pam.sock"),
            agent_socket: dir.join("agent.sock"),
            data_dir: dir.clone(),
            worker_url: None,
            webauthn_rp_id: "localhost".into(),
            hostname_override: None,
            disarmed: false,
        };
        assert!(!daemon_already_serving(&cfg).await);
        let listener = tokio::net::UnixListener::bind(&cfg.pam_socket).unwrap();
        assert!(daemon_already_serving(&cfg).await);
        #[cfg(feature = "alpha")]
        {
            assert!(run(cfg.clone(), Mode::Pair).await.is_err());
            assert!(!cfg.state_path().exists());
        }
        drop(listener);
        let _ = std::fs::remove_file(&cfg.pam_socket);
        assert!(!daemon_already_serving(&cfg).await);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(feature = "alpha")]
    #[tokio::test]
    async fn alpha_startup_and_reset_cannot_overlap_a_running_session() -> anyhow::Result<()> {
        let dir = std::env::temp_dir().join(format!("sl-owner-{}", rand::random::<u64>()));
        let cfg = Config {
            pam_socket: dir.join("pam.sock"),
            agent_socket: dir.join("agent.sock"),
            data_dir: dir.clone(),
            worker_url: None,
            webauthn_rp_id: "phone.example.org".into(),
            hostname_override: None,
            disarmed: false,
        };
        let (owner, transaction) = sudoloco_daemon::alpha::lock_start(&cfg)?;
        let state = State::load_or_init(&cfg.state_path(), "test")?;
        drop(transaction);
        assert!(sudoloco_daemon::alpha::lock_start(&cfg).is_err());
        assert!(reset(&cfg).await.is_err());
        let saved = State::load(&cfg.state_path())?;
        assert_eq!(saved.host_id, state.host_id);
        drop(owner);
        let session = sudoloco_daemon::alpha::lock_start(&cfg)?;
        drop(session);
        std::fs::remove_dir_all(dir)?;
        Ok(())
    }

    #[cfg(feature = "alpha")]
    #[tokio::test]
    async fn alpha_starts_only_pam_and_revoke_sockets() -> anyhow::Result<()> {
        use std::os::unix::fs::{FileTypeExt, PermissionsExt};
        let dir = std::env::temp_dir().join(format!("sl-alpha-{}", rand::random::<u64>()));
        let cfg = Config {
            pam_socket: dir.join("pam.sock"),
            agent_socket: dir.join("agent.sock"),
            data_dir: dir.clone(),
            worker_url: None,
            webauthn_rp_id: "localhost".into(),
            hostname_override: None,
            disarmed: false,
        };
        let state = State::load_or_init(&cfg.state_path(), "test")?;
        let ctx = Ctx::new(&cfg, state)?;
        start_local_services(&cfg, &ctx);
        let revoke = dir.join("revoke.sock");
        tokio::time::timeout(Duration::from_secs(3), async {
            while !cfg.pam_socket.exists() || !revoke.exists() {
                tokio::task::yield_now().await;
            }
        }).await?;
        let mut sockets = Vec::new();
        for entry in std::fs::read_dir(&dir)? {
            let entry = entry?;
            if entry.file_type()?.is_socket() {
                assert_eq!(entry.metadata()?.permissions().mode() & 0o777, 0o600);
                sockets.push(entry.path());
            }
        }
        sockets.sort();
        assert_eq!(sockets, [cfg.pam_socket.clone(), revoke]);
        assert!(reset(&cfg).await.is_err());
        assert!(cfg.state_path().exists());
        std::fs::remove_dir_all(&dir)?;
        Ok(())
    }

    #[cfg(feature = "alpha")]
    #[test]
    fn alpha_cli_limits_the_host_to_pairing_and_sudo() {
        use clap::CommandFactory;
        let cli = Cli::command();
        let mut names: Vec<_> = cli.get_subcommands().map(|cmd| cmd.get_name()).collect();
        names.sort_unstable();
        assert_eq!(names, ["pair", "qr", "reset", "revoke", "serve", "status", "toggle"]);
        let parsed = Cli::try_parse_from(["loco", "toggle", "--armed", "false"]).unwrap();
        assert!(matches!(parsed.command, Command::Toggle { armed: Some(false) }));
        for (option, value) in [("--forward", "true"), ("--screenshots", "display")] {
            assert!(Cli::try_parse_from(["loco", "toggle", option, value]).is_err());
        }
        for cmd in ["vault-writes", "secret-revoke", "secret-leases", "secret-request", "vm-gate"] {
            assert_eq!(
                Cli::try_parse_from(["loco", cmd]).unwrap_err().kind(),
                clap::error::ErrorKind::InvalidSubcommand
            );
        }
    }

    #[cfg(not(feature = "alpha"))]
    #[test]
    fn cli_parses_status_qr_and_toggle() {
        let cli = Cli::try_parse_from(["loco", "status", "--json"]).unwrap();
        assert!(matches!(cli.command, Command::Status { json: true }));

        let cli = Cli::try_parse_from([
            "loco",
            "qr",
            "--png",
            "/tmp/qr.png",
            "--json",
        ])
        .unwrap();
        assert!(matches!(
            cli.command,
            Command::Qr { png: Some(_), json: true }
        ));

        let cli = Cli::try_parse_from([
            "loco",
            "toggle",
            "--armed",
            "false",
            "--forward",
            "true",
            "--screenshots",
            "display",
        ])
        .unwrap();
        match cli.command {
            Command::Toggle { armed, forward, screenshots } => {
                assert_eq!(armed, Some(false));
                assert_eq!(forward, Some(true));
                assert_eq!(screenshots.as_deref(), Some("display"));
            }
            other => panic!("unexpected command: {other:?}"),
        }
    }
}
