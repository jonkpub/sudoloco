//! `pam.sock` (mode 0600): where the PAM helper knocks.
//!
//! One JSON line in, one JSON line out, hard-bounded by
//! `PAM_CONNECTION_TIMEOUT` so a wedged decision can never hold a sudo
//! prompt open past the helper's own 65s budget.

use std::path::Path;
use std::time::Duration;

use anyhow::anyhow;
use sudoloco_protocol::PamSocketRequest;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::UnixStream;
use tracing::{debug, info, warn};

use crate::{Ctx, PAM_CONNECTION_TIMEOUT};

/// Cap on the inbound request line (the helper's payloads are tiny).
const MAX_REQUEST_BYTES: usize = 256 * 1024;

pub async fn serve(ctx: std::sync::Arc<Ctx>, path: &Path) -> anyhow::Result<()> {
    let listener = crate::bind_unix_socket(path, 0o600)?;
    info!("pam socket listening at {}", path.display());
    loop {
        match listener.accept().await {
            Ok((stream, _)) => {
                let ctx = ctx.clone();
                tokio::spawn(async move {
                    if let Err(e) = handle_pam_conn(ctx, stream).await {
                        debug!("pam connection ended: {e:#}");
                    }
                });
            }
            Err(e) => {
                warn!("pam accept failed: {e:#}");
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
        }
    }
}

async fn handle_pam_conn(ctx: std::sync::Arc<Ctx>, stream: UnixStream) -> anyhow::Result<()> {
    let deadline = tokio::time::Instant::now() + PAM_CONNECTION_TIMEOUT;
    let (read_half, mut write_half) = stream.into_split();
    let mut reader = BufReader::new(read_half.take(MAX_REQUEST_BYTES as u64 + 1));
    let mut line = String::new();

    // Read the single request line, bounded.
    let read = tokio::time::timeout_at(deadline, reader.read_line(&mut line)).await??;
    if read == 0 {
        return Err(anyhow!("pam connection closed before a request arrived"));
    }
    if line.len() > MAX_REQUEST_BYTES {
        return Err(anyhow!("oversized pam request"));
    }
    #[cfg(feature = "alpha")]
    if !line.ends_with('\n') {
        return Err(anyhow!("incomplete pam request"));
    }
    let request: PamSocketRequest = serde_json::from_str(line.trim())
        .map_err(|e| anyhow!("malformed pam request: {e}"))?;

    #[cfg(not(feature = "alpha"))]
    debug!(user = %request.user, command = %request.command, "sudo request");
    #[cfg(feature = "alpha")]
    debug!("sudo request");

    let response = respond(&ctx, &request).await;

    let mut frame = serde_json::to_string(&response)?;
    frame.push('\n');
    write_half.write_all(frame.as_bytes()).await?;
    write_half.flush().await?;
    Ok(())
}

async fn respond(ctx: &std::sync::Arc<Ctx>, request: &PamSocketRequest) -> sudoloco_protocol::PamSocketResponse {
    // Reject incomplete input before creating a challenge, recording a
    // decision or sending any part of this request to the phone.
    #[cfg(feature = "alpha")]
    if !request.alpha_reviewable() {
        return sudoloco_protocol::PamSocketResponse {
            approved: false,
            feedback: None,
            reason: "insufficient request context; use local authentication".into(),
        };
    }
    crate::decision::decide_sudo(ctx, request).await.0
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::State;
    use sudoloco_protocol::PamSocketResponse;

    fn test_ctx(tag: &str) -> std::sync::Arc<Ctx> {
        let dir = std::env::temp_dir().join(format!(
            "loco-pam-{tag}-{}-{}",
            std::process::id(),
            line!()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let state = State::new("semac").unwrap();
        let cfg = crate::Config {
            pam_socket: dir.join("pam.sock"),
            agent_socket: dir.join("agent.sock"),
            data_dir: dir.clone(),
            worker_url: None,
            webauthn_rp_id: "localhost".into(),
            hostname_override: None,
            disarmed: false,
        };
        state.save(&cfg.state_path()).unwrap();
        crate::Ctx::new(&cfg, state).unwrap()
    }

    #[tokio::test]
    async fn pam_round_trip_fail_fast_no_passkey() {
        let ctx = test_ctx("nopasskey");
        let sock = ctx.state_path.parent().unwrap().join("pam.sock");
        let server = {
            let ctx = ctx.clone();
            let sock = sock.clone();
            tokio::spawn(async move { serve(ctx, &sock).await })
        };
        for _ in 0..500 {
            if sock.exists() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }

        let mut client = tokio::net::UnixStream::connect(&sock).await.unwrap();
        let request = PamSocketRequest {
            user: "root".into(),
            ruser: "jon".into(),
            tty: "/dev/pts/4".into(),
            cwd: "/home/jon".into(),
            command: "sudo id".into(),
            pid: 99,
            process_chain: vec!["bash".into(), "sudo".into()],
        };
        client
            .write_all(format!("{}\n", serde_json::to_string(&request).unwrap()).as_bytes())
            .await
            .unwrap();

        let mut reader = BufReader::new(client);
        let mut line = String::new();
        tokio::time::timeout(Duration::from_secs(5), reader.read_line(&mut line))
            .await
            .unwrap()
            .unwrap();
        let response: PamSocketResponse = serde_json::from_str(line.trim()).unwrap();
        // Fresh host, no paired passkey: fail fast, no hang.
        assert!(!response.approved);
        assert_eq!(response.reason, "no_passkey");

        // The decision was recorded in the audit chain.
        assert_eq!(ctx.state.lock().unwrap().audit_seq, 1);
        server.abort();
    }

    #[cfg(feature = "alpha")]
    #[tokio::test]
    async fn alpha_incomplete_requests_stay_local() {
        let ctx = test_ctx("context");
        let request = PamSocketRequest {
            user: "alice".into(), ruser: "alice".into(), command: "sudo -k /usr/bin/id -u".into(),
            pid: 42, tty: String::new(), cwd: String::new(), process_chain: vec![],
        };
        assert!(request.alpha_reviewable());
        for invalid in [
            PamSocketRequest { user: "".into(), ..request.clone() },
            PamSocketRequest { ruser: "  ".into(), ..request.clone() },
            PamSocketRequest { user: "a".repeat(65), ..request.clone() },
            PamSocketRequest { cwd: "/opt/\nname".into(), ..request.clone() },
            PamSocketRequest { process_chain: vec!["script --arg".into()], ..request.clone() },
            PamSocketRequest { process_chain: vec!["sh".into(); 6], ..request.clone() },
            PamSocketRequest { pid: 0, ..request.clone() },
            PamSocketRequest { command: "".into(), ..request.clone() },
            PamSocketRequest { command: "sudo\nid".into(), ..request.clone() },
            PamSocketRequest { command: "sudo \u{202e}id".into(), ..request.clone() },
            PamSocketRequest { command: "x".repeat(sudoloco_protocol::ALPHA_COMMAND_BYTES + 1), ..request.clone() },
        ] {
            let (client, server) = UnixStream::pair().unwrap();
            let mut client = BufReader::new(client);
            let mut line = serde_json::to_string(&invalid).unwrap();
            line.push('\n');
            client.get_mut().write_all(line.as_bytes()).await.unwrap();
            handle_pam_conn(ctx.clone(), server).await.unwrap();
            line.clear();
            client.read_line(&mut line).await.unwrap();
            let response: PamSocketResponse = serde_json::from_str(&line).unwrap();
            assert!(!response.approved && response.feedback.is_none());
            assert!(response.reason.contains("local authentication"));
        }
        // Even a syntactically valid document needs its final frame delimiter.
        let (mut client, server) = UnixStream::pair().unwrap();
        client.write_all(&serde_json::to_vec(&request).unwrap()).await.unwrap();
        client.shutdown().await.unwrap();
        let error = handle_pam_conn(ctx.clone(), server).await.unwrap_err();
        assert!(error.to_string().contains("incomplete pam request"));
        assert!(ctx.pending.lock().unwrap().is_empty());
        assert_eq!(ctx.state.lock().unwrap().audit_seq, 0);
    }

    #[cfg(all(feature = "alpha", target_os = "macos"))]
    #[tokio::test]
    #[ignore = "scripts/build-alpha-mac.sh --test supplies the unprivileged module fixture"]
    async fn alpha_accepts_the_mac_module_request() {
        assert_eq!(crate::DEFAULT_PAM_SOCKET, "/var/db/sudoloco-alpha/pam.sock");
        assert_eq!(crate::DEFAULT_DATA_DIR, "/var/db/sudoloco-alpha");
        let file = std::env::var_os("SUDOLOCO_MAC_PAM_FIXTURE").expect("missing test request");
        let frame = std::fs::read(file).unwrap();
        let input: PamSocketRequest = serde_json::from_slice(&frame).unwrap();
        assert!(input.alpha_reviewable());
        assert_eq!(input.command, "/usr/bin/sudo -k /usr/bin/id -u");
        assert_eq!(input.user, "fixture");
        assert_eq!(input.ruser, input.user);
        assert_eq!(input.process_chain, ["sudo"]);
        let ctx = test_ctx("mac-bridge");
        let (client, server) = UnixStream::pair().unwrap();
        let mut client = BufReader::new(client);
        client.get_mut().write_all(&frame).await.unwrap();
        client.get_mut().shutdown().await.unwrap();
        handle_pam_conn(ctx.clone(), server).await.unwrap();
        let mut reply = String::new();
        client.read_line(&mut reply).await.unwrap();
        let result: PamSocketResponse = serde_json::from_str(&reply).unwrap();
        assert!(!result.approved);
        assert_eq!(result.reason, "no_passkey");
        assert_eq!(ctx.state.lock().unwrap().audit_seq, 1);
    }

    #[tokio::test]
    async fn pam_socket_has_mode_0600() {
        use std::os::unix::fs::PermissionsExt;
        let ctx = test_ctx("mode");
        let sock = ctx.state_path.parent().unwrap().join("pam.sock");
        let server = {
            let ctx = ctx.clone();
            let sock = sock.clone();
            tokio::spawn(async move { serve(ctx, &sock).await })
        };
        // Wait until the socket is bound AND chmod'ed to 0600.
        let mut mode = 0o777;
        for _ in 0..300 {
            if let Ok(meta) = std::fs::metadata(&sock) {
                mode = meta.permissions().mode() & 0o777;
                if mode == 0o600 {
                    break;
                }
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert_eq!(mode, 0o600);
        server.abort();
    }
}
