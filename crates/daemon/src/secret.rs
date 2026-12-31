//! Biometric Deadbolt secret release for local agents and processes.
//!
//! A requester knocks on `secret.sock`. The daemon never auto-releases a
//! secret: Touch ID or a paired phone with `can_vault` approves one request
//! (reference, requester, purpose, TTL, and any `--exec` command) with a
//! fresh biometric check. On approval the daemon fetches the field through
//! `vault-agent.sock` and returns it only to the waiting caller. Supervised
//! `--exec` children drop to the caller uid/gid before exec. Audit records
//! keep redacted metadata; secret values stay in memory for the lease TTL
//! and are never written to disk, logs, or the hub.

mod touch_id;
use std::collections::HashMap;
use std::ffi::{CString, OsStr};
use std::os::unix::fs::{FileTypeExt, MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::{Context as _, bail, ensure};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use rand::Rng;
use sudoloco_policy::SecretReleasePolicyAction;
use sudoloco_protocol::secret::{
    clamp_secret_ttl, exec_command_binding, sanitize_secret_label,
    secret_release_challenge_with_peer, valid_deadbolt_reference, verified_requester_label,
    SecretAuditEvent, SecretExecSpec, SecretIpcRequest, SecretIpcResponse, SecretLeaseMeta,
    SecretReleasePayload, DEFAULT_SECRET_WAIT_SECS, MAX_SECRET_PURPOSE_CHARS,
    MAX_SECRET_REQUESTER_CHARS,
};
use sudoloco_protocol::{sanitize_deny_reason, IrohMessage};
#[cfg(test)]
use sudoloco_protocol::AgentIpcMessage;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{UnixListener, UnixStream};
use tokio::sync::oneshot;
use tracing::{debug, info, warn};

use crate::{unix_now, Ctx, VAULT_BRIDGE_TIMEOUT};

/// Dedicated local socket for secret-release requests.
pub const DEFAULT_SECRET_SOCKET: &str = "/run/sudoloco/secret.sock";
const SECRET_SOCKET_ENV: &str = "SUDOLOCO_SECRET_SOCKET";
const MAX_SECRET_FRAME_BYTES: u32 = 128 * 1024;
const FRAME_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_SECRET_CONNECTIONS: usize = 8;
const MAX_WAIT_SECS: u64 = 120;
const MIN_WAIT_SECS: u64 = 5;

/// Resolve the secret-release socket path.
pub fn secret_socket_path_from_env(env_value: Option<&OsStr>) -> PathBuf {
    env_value
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(DEFAULT_SECRET_SOCKET))
}

pub fn secret_socket_path() -> PathBuf {
    #[cfg(target_os="macos")]
    if std::env::var_os(SECRET_SOCKET_ENV).is_none() && crate::current_uid()!=0 {
        if let Some(dir)=std::env::var_os("SUDOLOCO_PROFILE").or_else(||std::env::var_os("SUDOLOCO_DATA_DIR")){
            return PathBuf::from(dir).join("secret.sock");
        }
        if let Some(home)=std::env::var_os("HOME"){
            return PathBuf::from(home).join(".local/share/sudoloco/secret.sock");
        }
    }
    secret_socket_path_from_env(std::env::var_os(SECRET_SOCKET_ENV).as_deref())
}

#[derive(Debug)]
enum SecretVerdict {
    Approve,
    Deny { reason: Option<String> },
}

struct PendingSecret {
    payload: SecretReleasePayload,
    challenge: [u8; 32],
    tx: Arc<Mutex<Option<oneshot::Sender<SecretVerdict>>>>,
}

struct ActiveLease {
    meta: SecretLeaseMeta,
    /// Held only for the lease TTL so revocation/expiry can drop the bytes.
    #[allow(dead_code)]
    secret: String,
    /// Supervised `--exec` child, killed on revoke or expiry.
    child_pid: Option<i32>,
}

/// Kernel-verified identity of the local Unix-socket caller.
#[derive(Debug, Clone)]
pub struct PeerIdentity {
    pub uid: u32,
    pub gid: u32,
    pub pid: i32,
    pub exe: String,
}

impl PeerIdentity {
    fn verified_label(&self) -> String {
        verified_requester_label(self.uid, self.pid, &self.exe)
    }
}

/// In-memory pending requests, active leases, and redacted audit events.
#[derive(Default)]
pub struct SecretHub {
    pending: Mutex<HashMap<String, PendingSecret>>,
    leases: Mutex<HashMap<String, ActiveLease>>,
    audit: Mutex<Vec<SecretAuditEvent>>,
}

impl SecretHub {
    pub fn new() -> SecretHub {
        SecretHub::default()
    }

    fn expire_locked(leases: &mut HashMap<String, ActiveLease>, audit: &mut Vec<SecretAuditEvent>) {
        let now = unix_now();
        let expired: Vec<String> = leases
            .iter()
            .filter(|(_, lease)| lease.meta.expires_at <= now)
            .map(|(id, _)| id.clone())
            .collect();
        for id in expired {
            if let Some(lease) = leases.remove(&id) {
                if let Some(pid) = lease.child_pid {
                    kill_supervised_child(pid);
                }
                audit.push(SecretAuditEvent {
                    request_id: lease.meta.request_id,
                    lease_id: Some(lease.meta.lease_id),
                    reference: lease.meta.reference,
                    requester: lease.meta.requester,
                    purpose: lease.meta.purpose,
                    verdict: "expired".into(),
                    decided_at: now,
                });
            }
        }
    }

    pub fn pending_payloads(&self) -> Vec<SecretReleasePayload> {
        let now = unix_now();
        self.pending
            .lock()
            .unwrap()
            .values()
            .filter(|entry| entry.payload.expires_at > now)
            .map(|entry| entry.payload.clone())
            .collect()
    }

    pub fn lease_snapshot(&self) -> Vec<SecretLeaseMeta> {
        let mut leases = self.leases.lock().unwrap();
        let mut audit = self.audit.lock().unwrap();
        Self::expire_locked(&mut leases, &mut audit);
        let mut out: Vec<_> = leases.values().map(|lease| lease.meta.clone()).collect();
        out.sort_by(|a, b| a.created_at.cmp(&b.created_at));
        out
    }

    pub fn audit_events(&self) -> Vec<SecretAuditEvent> {
        self.audit.lock().unwrap().clone()
    }

    fn record(&self, event: SecretAuditEvent) {
        self.audit.lock().unwrap().push(event);
    }
}

fn daemon_uid() -> anyhow::Result<u32> {
    Ok(crate::current_uid())
}

fn allowed_requester_uids() -> anyhow::Result<Vec<u32>> {
    let daemon = daemon_uid()?;
    let mut uids = vec![daemon];
    if let Ok(agent) = crate::agent::configured_agent_uid()
        && agent != daemon
    {
        uids.push(agent);
    } else if std::env::var_os("SUDOLOCO_AGENT_UID").is_none() {
        // Manual daemon without installer config: also accept the daemon UID
        // only (already inserted). Desktop agents need SUDOLOCO_AGENT_UID.
    }
    Ok(uids)
}

fn peer_uid_allowed(allowed: &[u32], peer_uid: u32) -> bool {
    allowed.contains(&peer_uid)
}

/// Bind `secret.sock` with symlink/TOCTOU checks and mode `0660`.
pub async fn bind_secret_socket(path: &Path) -> anyhow::Result<UnixListener> {
    if let Ok(meta) = std::fs::symlink_metadata(path) {
        ensure!(
            meta.file_type().is_socket(),
            "unexpected file in secret socket path"
        );
        ensure!(
            UnixStream::connect(path).await.is_err(),
            "secret socket already running"
        );
    }
    let listener = crate::bind_unix_socket(path, 0o660)?;
    let meta = std::fs::symlink_metadata(path)
        .with_context(|| format!("stat secret socket {}", path.display()))?;
    ensure!(
        meta.file_type().is_socket(),
        "secret socket path is not a socket after bind"
    );
    ensure!(
        meta.uid() == daemon_uid()?,
        "secret socket owner mismatch after bind"
    );
    let mode = meta.permissions().mode() & 0o777;
    ensure!(
        mode == 0o660,
        "secret socket mode is {mode:o}, expected 660"
    );
    Ok(listener)
}

async fn write_secret_frame<T: serde::Serialize>(
    writer: &mut (impl AsyncWriteExt + Unpin),
    msg: &T,
) -> anyhow::Result<()> {
    let json = serde_json::to_vec(msg)?;
    ensure!(
        json.len() <= MAX_SECRET_FRAME_BYTES as usize,
        "secret IPC frame exceeds ceiling"
    );
    writer.write_all(&(json.len() as u32).to_le_bytes()).await?;
    writer.write_all(&json).await?;
    writer.flush().await?;
    Ok(())
}

async fn read_secret_frame<T: serde::de::DeserializeOwned>(
    reader: &mut (impl AsyncReadExt + Unpin),
) -> anyhow::Result<T> {
    read_secret_frame_with_idle(reader, FRAME_TIMEOUT).await
}

/// Wait up to `idle` for the first response byte, then apply the short framing
/// timeout once a frame has started arriving. Approval can take a full minute,
/// so the client must not treat that idle wait as a 10-second stall.
async fn read_secret_frame_with_idle<T: serde::de::DeserializeOwned>(
    reader: &mut (impl AsyncReadExt + Unpin),
    idle: Duration,
) -> anyhow::Result<T> {
    let mut header = [0u8; 4];
    match tokio::time::timeout(idle, reader.read(&mut header[..1])).await {
        Ok(Ok(0)) => anyhow::bail!("secret IPC peer closed before sending a frame"),
        Ok(Ok(_)) => {}
        Ok(Err(error)) => return Err(error.into()),
        Err(_) => anyhow::bail!("timed out waiting for secret IPC header"),
    }
    tokio::time::timeout(FRAME_TIMEOUT, reader.read_exact(&mut header[1..]))
        .await
        .context("timed out reading secret IPC header")??;
    let len = u32::from_le_bytes(header);
    ensure!(
        len > 0 && len <= MAX_SECRET_FRAME_BYTES,
        "refusing secret IPC frame of {len} bytes"
    );
    let mut body = vec![0u8; len as usize];
    tokio::time::timeout(FRAME_TIMEOUT, reader.read_exact(&mut body))
        .await
        .context("timed out reading secret IPC body")??;
    Ok(serde_json::from_slice(&body)?)
}

fn peer_exe_path(pid: i32) -> String {
    if pid <= 0 {
        return String::new();
    }
    #[cfg(target_os = "linux")]
    {
        std::fs::read_link(format!("/proc/{pid}/exe"))
            .ok()
            .map(|path| path.display().to_string())
            .unwrap_or_default()
    }
    #[cfg(target_os = "macos")]
    {
        let mut buf = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
        let written = unsafe {
            libc::proc_pidpath(pid, buf.as_mut_ptr() as *mut libc::c_void, buf.len() as u32)
        };
        if written > 0 {
            String::from_utf8_lossy(&buf[..written as usize]).into_owned()
        } else {
            String::new()
        }
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    {
        let _ = pid;
        String::new()
    }
}

fn identity_from_cred(cred: tokio::net::unix::UCred) -> PeerIdentity {
    let pid = cred.pid().unwrap_or(0);
    PeerIdentity {
        uid: cred.uid(),
        gid: cred.gid(),
        pid,
        exe: peer_exe_path(pid),
    }
}

struct PeerDrop {
    uid: libc::uid_t,
    gid: libc::gid_t,
    groups: Vec<libc::gid_t>,
    /// Preallocated before spawn so `pre_exec` never touches the allocator.
    verify_buf: Vec<libc::gid_t>,
    home: Option<String>,
    name: Option<String>,
}

fn perm_error() -> std::io::Error {
    std::io::Error::from_raw_os_error(libc::EPERM)
}

fn lookup_peer_account(uid: u32) -> std::io::Result<(CString, Option<String>, Option<String>)> {
    unsafe {
        let pw = libc::getpwuid(uid);
        if pw.is_null() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "refusing to exec: caller uid has no passwd entry",
            ));
        }
        let name_bytes = std::ffi::CStr::from_ptr((*pw).pw_name).to_bytes();
        let user = CString::new(name_bytes).map_err(|_| {
            std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "refusing to exec: caller username is invalid",
            )
        })?;
        let home = std::ffi::CStr::from_ptr((*pw).pw_dir)
            .to_str()
            .ok()
            .map(str::to_string);
        let name = std::ffi::CStr::from_ptr((*pw).pw_name)
            .to_str()
            .ok()
            .map(str::to_string);
        Ok((user, home, name))
    }
}

fn peer_group_list(user: &CString, gid: libc::gid_t) -> std::io::Result<Vec<libc::gid_t>> {
    let mut ngroups: libc::c_int = 16;
    loop {
        if ngroups <= 0 || ngroups > 65_536 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "refusing to exec: caller group list is invalid",
            ));
        }
        #[cfg(target_os = "macos")]
        let (rc, groups) = {
            let mut groups = vec![0 as libc::c_int; ngroups as usize];
            let rc = unsafe {
                libc::getgrouplist(
                    user.as_ptr(),
                    gid as libc::c_int,
                    groups.as_mut_ptr(),
                    &mut ngroups,
                )
            };
            (
                rc,
                groups
                    .into_iter()
                    .map(|group| group as libc::gid_t)
                    .collect::<Vec<_>>(),
            )
        };
        #[cfg(not(target_os = "macos"))]
        let (rc, groups) = {
            let mut groups = vec![0 as libc::gid_t; ngroups as usize];
            let rc = unsafe {
                libc::getgrouplist(user.as_ptr(), gid, groups.as_mut_ptr(), &mut ngroups)
            };
            (rc, groups)
        };
        if rc >= 0 {
            let mut groups = groups;
            groups.truncate(ngroups as usize);
            if groups.is_empty() {
                groups.push(gid);
            } else if !groups.contains(&gid) {
                groups.insert(0, gid);
            }
            return Ok(groups);
        }
        if ngroups <= groups.len() as libc::c_int {
            return Err(std::io::Error::last_os_error());
        }
    }
}

fn set_peer_groups(groups: &[libc::gid_t]) -> std::io::Result<()> {
    #[cfg(target_os = "macos")]
    let rc = unsafe { libc::setgroups(groups.len() as libc::c_int, groups.as_ptr()) };
    #[cfg(not(target_os = "macos"))]
    let rc = unsafe { libc::setgroups(groups.len() as libc::size_t, groups.as_ptr()) };
    if rc != 0 {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(())
    }
}

fn read_supplementary_groups(buf: &mut [libc::gid_t]) -> std::io::Result<usize> {
    if buf.is_empty() {
        return Err(perm_error());
    }
    let written = unsafe { libc::getgroups(buf.len() as libc::c_int, buf.as_mut_ptr()) };
    if written < 0 {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(written as usize)
    }
}

fn plan_peer_drop(uid: u32, gid: u32) -> std::io::Result<Option<PeerDrop>> {
    let daemon_uid = crate::current_uid();
    if daemon_uid == uid {
        return Ok(None);
    }
    if daemon_uid != 0 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "refusing to exec: daemon cannot drop to the caller uid",
        ));
    }
    let (user, home, name) = lookup_peer_account(uid)?;
    let groups = peer_group_list(&user, gid as libc::gid_t)?;
    let verify_buf = vec![0 as libc::gid_t; groups.len().saturating_add(8).max(16)];
    Ok(Some(PeerDrop {
        uid: uid as libc::uid_t,
        gid: gid as libc::gid_t,
        groups,
        verify_buf,
        home,
        name,
    }))
}

/// Drop privileges in `pre_exec`. This must stay allocation-free: no `Vec`,
/// `Error::new`, or other heap traffic after fork in the multithreaded daemon.
fn apply_peer_drop(drop: &mut PeerDrop) -> std::io::Result<()> {
    set_peer_groups(&drop.groups)?;
    unsafe {
        if libc::setgid(drop.gid) != 0 {
            return Err(std::io::Error::last_os_error());
        }
        if libc::setuid(drop.uid) != 0 {
            return Err(std::io::Error::last_os_error());
        }
        if libc::geteuid() != drop.uid || libc::getegid() != drop.gid {
            return Err(perm_error());
        }
    }
    let written = read_supplementary_groups(&mut drop.verify_buf)?;
    if drop.uid != 0 && drop.gid == 0 {
        return Err(perm_error());
    }
    for group in &drop.verify_buf[..written] {
        if drop.uid != 0 && *group == 0 {
            return Err(perm_error());
        }
        if *group != drop.gid && !drop.groups.contains(group) {
            return Err(perm_error());
        }
    }
    Ok(())
}

fn kill_supervised_child(pid: i32) {
    if pid <= 1 {
        return;
    }
    unsafe {
        libc::killpg(pid, libc::SIGTERM);
    }
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(400));
        unsafe {
            libc::killpg(pid, libc::SIGKILL);
        }
    });
}

fn valid_exec_spec(spec: &SecretExecSpec) -> Result<(), String> {
    if spec.command.is_empty() || spec.command[0].trim().is_empty() {
        return Err("exec requires a command".into());
    }
    if spec.command.len() > 32 {
        return Err("exec command has too many arguments".into());
    }
    if spec.env.is_empty()
        || spec.env.len() > 64
        || !spec
            .env
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
        || matches!(
            spec.env.as_str(),
            "PATH" | "HOME" | "USER" | "LOGNAME" | "SHELL" | "IFS"
        )
        || spec.env.starts_with("LD_")
        || spec.env.starts_with("DYLD_")
    {
        return Err("exec env name is invalid".into());
    }
    if !spec.command[0].starts_with('/') {
        return Err("exec command must be an absolute path".into());
    }
    for arg in &spec.command {
        if arg.is_empty() || arg.len() > 4096 || arg.contains('\0') {
            return Err("exec argument is invalid".into());
        }
    }
    Ok(())
}

/// Accept loop for `secret.sock`.
pub async fn serve(ctx: Arc<Ctx>, path: &Path) -> anyhow::Result<()> {
    let allowed = allowed_requester_uids()?;
    let listener = bind_secret_socket(path).await?;
    let slots = Arc::new(tokio::sync::Semaphore::new(MAX_SECRET_CONNECTIONS));
    info!(
        "secret socket listening at {} for uids {:?}",
        path.display(),
        allowed
    );
    let expiry = ctx.clone();
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(2)).await;
            let _ = expiry.secrets.lease_snapshot();
        }
    });
    loop {
        let permit = slots.clone().acquire_owned().await?;
        match listener.accept().await {
            Ok((stream, _)) => {
                let identity = match stream.peer_cred() {
                    Ok(cred) => identity_from_cred(cred),
                    Err(error) => {
                        warn!("rejecting secret connection without peer credentials: {error:#}");
                        continue;
                    }
                };
                if !peer_uid_allowed(&allowed, identity.uid) {
                    warn!("rejecting secret connection from uid {}", identity.uid);
                    continue;
                }
                let ctx = ctx.clone();
                tokio::spawn(async move {
                    if let Err(error) = handle_secret_conn(ctx, stream, identity).await {
                        debug!("secret connection ended: {error:#}");
                    }
                    drop(permit);
                });
            }
            Err(error) => {
                warn!("secret accept failed: {error:#}");
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
        }
    }
}

async fn handle_secret_conn(
    ctx: Arc<Ctx>,
    mut stream: UnixStream,
    identity: PeerIdentity,
) -> anyhow::Result<()> {
    let request: SecretIpcRequest = read_secret_frame(&mut stream).await?;
    let response = match request {
        SecretIpcRequest::Release {
            reference,
            requester,
            purpose,
            ttl_secs,
            timeout_secs,
            exec,
        } => {
            request_release_with_client(
                &ctx,
                reference,
                requester,
                purpose,
                ttl_secs,
                timeout_secs,
                identity,
                exec,
                Some(&mut stream),
            )
            .await
        }
        SecretIpcRequest::ListLeases => SecretIpcResponse::Leases {
            leases: ctx.secrets.lease_snapshot(),
        },
        SecretIpcRequest::Revoke { lease_id } => revoke_lease(&ctx, &lease_id, "cli"),
    };
    write_secret_frame(&mut stream, &response).await?;
    Ok(())
}

fn clamp_wait(timeout_secs: Option<u64>) -> Duration {
    Duration::from_secs(
        timeout_secs
            .unwrap_or(DEFAULT_SECRET_WAIT_SECS)
            .clamp(MIN_WAIT_SECS, MAX_WAIT_SECS),
    )
}

fn has_vault_approver(ctx: &Ctx) -> bool {
    ctx.state.lock().unwrap().paired_peers.iter().any(|peer| {
        peer.capabilities.can_vault
            && peer
                .webauthn_cred_id
                .as_ref()
                .is_some_and(|id| !id.trim().is_empty())
            && peer
                .webauthn_pubkey_b64
                .as_deref()
                .is_some_and(|key| crate::webauthn::parse_passkey_pubkey(key).is_ok())
    })
}

async fn policy_gate(ctx: &Ctx, payload: &SecretReleasePayload) -> SecretReleasePolicyAction {
    let Some(script) = ctx.rules().policy_script.filter(|s| !s.trim().is_empty()) else {
        return SecretReleasePolicyAction::RequireFaceId;
    };
    let payload = payload.clone();
    match tokio::task::spawn_blocking(move || {
        sudoloco_policy::evaluate_secret_release_policy(&script, &payload)
    })
    .await
    {
        Ok(Ok(action)) => action,
        Ok(Err(error)) => {
            warn!("secret-release policy failed ({error}); requiring Face ID");
            SecretReleasePolicyAction::RequireFaceId
        }
        Err(error) => {
            warn!("secret-release policy task failed ({error}); requiring Face ID");
            SecretReleasePolicyAction::RequireFaceId
        }
    }
}

/// Open a pending secret-release request and wait for one verified verdict.
pub async fn request_release(
    ctx: &Arc<Ctx>,
    reference: String,
    claimed_requester: String,
    purpose: String,
    ttl_secs: Option<u64>,
    timeout_secs: Option<u64>,
    identity: PeerIdentity,
    exec: Option<SecretExecSpec>,
) -> SecretIpcResponse {
    request_release_with_client(ctx,reference,claimed_requester,purpose,ttl_secs,timeout_secs,identity,exec,None).await
}

async fn request_release_with_client(
    ctx: &Arc<Ctx>,
    reference: String,
    claimed_requester: String,
    purpose: String,
    ttl_secs: Option<u64>,
    timeout_secs: Option<u64>,
    identity: PeerIdentity,
    exec: Option<SecretExecSpec>,
    client: Option<&mut UnixStream>,
) -> SecretIpcResponse {
    if !valid_deadbolt_reference(&reference) {
        return SecretIpcResponse::Error {
            error: "reference must be a deadbolt://item/field path".into(),
        };
    }
    if let Some(spec) = &exec
        && let Err(error) = valid_exec_spec(spec)
    {
        return SecretIpcResponse::Error { error };
    }
    let claimed_requester = sanitize_secret_label(&claimed_requester, MAX_SECRET_REQUESTER_CHARS);
    let requester = identity.verified_label();
    let Some(purpose) = sanitize_secret_label(&purpose, MAX_SECRET_PURPOSE_CHARS) else {
        return SecretIpcResponse::Error {
            error: "purpose is required".into(),
        };
    };
    if ctx.disarmed() {
        return SecretIpcResponse::Error {
            error: "host is disarmed".into(),
        };
    }
    let phone=has_vault_approver(ctx);
    if !phone && !touch_id::enabled(ctx) {
        return SecretIpcResponse::Error {
            error: "no paired phone with can_vault and an enrolled passkey".into(),
        };
    }

    let ttl_secs = clamp_secret_ttl(ttl_secs);
    let wait = clamp_wait(timeout_secs);
    let request_id = crate::decision::new_request_id();
    let mut nonce = [0u8; 32];
    rand::thread_rng().fill(&mut nonce);
    let (exec_env, exec_command) = exec_command_binding(exec.as_ref());
    let challenge = secret_release_challenge_with_peer(
        &nonce,
        &request_id,
        &reference,
        &requester,
        &purpose,
        ttl_secs,
        identity.uid,
        identity.pid,
        &identity.exe,
        &exec_env,
        &exec_command,
    );
    let now = unix_now();
    let payload = SecretReleasePayload {
        id: request_id.clone(),
        host_id: ctx.host_id(),
        hostname: ctx.hostname(),
        reference: reference.clone(),
        requester: requester.clone(),
        claimed_requester: claimed_requester.clone(),
        peer_uid: identity.uid,
        peer_pid: identity.pid,
        peer_exe: identity.exe.clone(),
        exec_env: exec.as_ref().map(|spec| spec.env.clone()),
        exec_command: exec.as_ref().map(|spec| spec.command.clone()),
        purpose: purpose.clone(),
        ttl_secs,
        created_at: now,
        expires_at: now + wait.as_secs().max(1),
        webauthn_challenge_b64: B64.encode(challenge),
    };

    match policy_gate(ctx, &payload).await {
        SecretReleasePolicyAction::Deny => {
            ctx.secrets.record(SecretAuditEvent {
                request_id: request_id.clone(),
                lease_id: None,
                reference,
                requester,
                purpose,
                verdict: "denied_by_policy".into(),
                decided_at: unix_now(),
            });
            return SecretIpcResponse::Denied {
                request_id,
                reason: "denied by policy".into(),
            };
        }
        SecretReleasePolicyAction::RequireFaceId => {}
    }

    let (tx, rx) = oneshot::channel();
    ctx.secrets.pending.lock().unwrap().insert(
        request_id.clone(),
        PendingSecret {
            payload: payload.clone(),
            challenge,
            tx: Arc::new(Mutex::new(Some(tx))),
        },
    );
    broadcast_secret_state(ctx).await;
    if let Some(worker) = ctx.worker.clone() {
        let id = request_id.clone();
        tokio::spawn(async move {
            let _ = worker
                .push_wake("sudo", &id, crate::PUSH_WAKE_TIMEOUT)
                .await;
        });
    }

    // Both devices compete for the same one-shot sender. Dropping `present`
    // invalidates the system prompt on phone verdict, timeout or disconnect.
    let wait_for_approval = async {
        let mut rx = rx;
        tokio::select! {
            result = &mut rx => result.ok(),
            approved = touch_id::present(ctx,&payload) => {
                if approved || phone { rx.await.ok() } else {
                    Some(SecretVerdict::Deny{reason:Some("Touch ID unavailable or cancelled".into())})
                }
            }
        }
    };
    // Exactly one frame per connection. An EOF, error or additional frame
    // invalidates the pending consent before any Deadbolt field is fetched.
    let disconnected = async {
        if let Some(client) = client {
            let _ = client.read_u8().await;
        } else {
            std::future::pending::<()>().await;
        }
    };
    let decision = tokio::select! {
        biased;
        _ = disconnected => Some(SecretVerdict::Deny {
            reason: Some("requester disconnected".into()),
        }),
        result = tokio::time::timeout(wait, wait_for_approval) => result.ok().flatten(),
    };
    let verdict = match decision {
        Some(verdict) => verdict,
        _ => {
            ctx.secrets.pending.lock().unwrap().remove(&request_id);
            ctx.secrets.record(SecretAuditEvent {
                request_id: request_id.clone(),
                lease_id: None,
                reference: payload.reference.clone(),
                requester: payload.requester.clone(),
                purpose: payload.purpose.clone(),
                verdict: "timeout".into(),
                decided_at: unix_now(),
            });
            broadcast_secret_state(ctx).await;
            return SecretIpcResponse::Denied {
                request_id,
                reason: "approval timed out".into(),
            };
        }
    };
    ctx.secrets.pending.lock().unwrap().remove(&request_id);

    broadcast_secret_state(ctx).await;
    let verdict = if ctx.disarmed() || unix_now() >= payload.expires_at {
        SecretVerdict::Deny { reason: Some("Approval expired or host paused".into()) }
    } else {
        verdict
    };
    match verdict {
        SecretVerdict::Deny { reason } => {
            ctx.secrets.record(SecretAuditEvent {
                request_id: request_id.clone(),
                lease_id: None,
                reference: payload.reference.clone(),
                requester: payload.requester.clone(),
                purpose: payload.purpose.clone(),
                verdict: "denied".into(),
                decided_at: unix_now(),
            });
            broadcast_secret_state(ctx).await;
            SecretIpcResponse::Denied {
                request_id,
                reason: reason.unwrap_or_else(|| "request denied".into()),
            }
        }
        SecretVerdict::Approve => match fetch_secret(ctx, &payload.reference).await {
            Ok(secret) => {
                let lease_id = crate::decision::new_request_id();
                let created_at = unix_now();
                let expires_at = created_at + payload.ttl_secs;
                let meta = SecretLeaseMeta {
                    lease_id: lease_id.clone(),
                    request_id: request_id.clone(),
                    reference: payload.reference.clone(),
                    requester: payload.requester.clone(),
                    purpose: payload.purpose.clone(),
                    created_at,
                    expires_at,
                };
                ctx.secrets.leases.lock().unwrap().insert(
                    lease_id.clone(),
                    ActiveLease {
                        meta: meta.clone(),
                        secret: secret.clone(),
                        child_pid: None,
                    },
                );
                ctx.secrets.record(SecretAuditEvent {
                    request_id: request_id.clone(),
                    lease_id: Some(lease_id.clone()),
                    reference: payload.reference.clone(),
                    requester: payload.requester.clone(),
                    purpose: payload.purpose.clone(),
                    verdict: "approved".into(),
                    decided_at: created_at,
                });
                info!(
                    request = %request_id,
                    lease = %lease_id,
                    "secret released to approved local requester"
                );
                broadcast_secret_state(ctx).await;
                if let Some(spec) = exec {
                    run_supervised_exec(
                        ctx,
                        lease_id,
                        request_id,
                        payload.reference,
                        expires_at,
                        payload.ttl_secs,
                        secret,
                        spec,
                        identity.clone(),
                    )
                    .await
                } else {
                    SecretIpcResponse::Released {
                        lease_id,
                        request_id,
                        reference: payload.reference,
                        secret,
                        expires_at,
                        ttl_secs: payload.ttl_secs,
                    }
                }
            }
            Err(error) => {
                ctx.secrets.record(SecretAuditEvent {
                    request_id: request_id.clone(),
                    lease_id: None,
                    reference: payload.reference.clone(),
                    requester: payload.requester.clone(),
                    purpose: payload.purpose.clone(),
                    verdict: "fetch_failed".into(),
                    decided_at: unix_now(),
                });
                broadcast_secret_state(ctx).await;
                SecretIpcResponse::Error { error }
            }
        },
    }
}

async fn fetch_secret(ctx: &Arc<Ctx>, reference: &str) -> Result<String, String> {
    let call_id = crate::decision::new_request_id();
    let payload_json = serde_json::json!({ "reference": reference }).to_string();
    let (ok, body) = ctx
        .agent
        .request_vault_bridge(&call_id, "read", &payload_json, VAULT_BRIDGE_TIMEOUT)
        .await;
    let value: serde_json::Value = serde_json::from_str(&body).unwrap_or_default();
    if value.get("error").and_then(|v| v.as_str()) == Some("deadbolt_plugin_disabled") {
        return Err(
            "deadbolt-plugin is disabled; rebuild sudoloco-agent with --features deadbolt-plugin"
                .into(),
        );
    }
    if value.get("locked").and_then(|v| v.as_bool()) == Some(true)
        || value.get("exit_code").and_then(|v| v.as_i64()) == Some(3)
    {
        return Err("deadbolt store is locked".into());
    }
    if !ok {
        let error = value
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("vault broker unavailable");
        return Err(error.to_string());
    }
    if value["stdout_truncated"] == true {return Err("Deadbolt field too large".into());}
    let secret = value
        .get("stdout")
        .and_then(|v| v.as_str())
        .map(|s| s.trim_end_matches(['\r', '\n']).to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "deadbolt returned an empty field".to_string())?;
    Ok(secret)
}

async fn run_supervised_exec(
    ctx: &Arc<Ctx>,
    lease_id: String,
    request_id: String,
    reference: String,
    expires_at: u64,
    ttl_secs: u64,
    secret: String,
    spec: SecretExecSpec,
    identity: PeerIdentity,
) -> SecretIpcResponse {
    let peer_drop = match plan_peer_drop(identity.uid, identity.gid) {
        Ok(peer_drop) => peer_drop,
        Err(error) => {
            let _ = revoke_lease(ctx, &lease_id, "exec_privilege_drop_failed");
            return SecretIpcResponse::Error {
                error: format!("refusing to start supervised command: {error}"),
            };
        }
    };
    let mut command = tokio::process::Command::new(&spec.command[0]);
    command
        .args(&spec.command[1..])
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env(&spec.env, &secret)
        .current_dir("/")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    if let Some(plan) = &peer_drop {
        if let Some(home) = &plan.home {
            command.env("HOME", home);
        }
        if let Some(name) = &plan.name {
            command.env("USER", name);
            command.env("LOGNAME", name);
        }
    }
    command.process_group(0);
    if let Some(mut plan) = peer_drop {
        unsafe {
            command.pre_exec(move || apply_peer_drop(&mut plan));
        }
    }
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            let _ = revoke_lease(ctx, &lease_id, "exec_spawn_failed");
            return SecretIpcResponse::Error {
                error: format!("failed to start supervised command: {error}"),
            };
        }
    };
    if let Some(pid) = child.id() {
        if let Some(lease) = ctx.secrets.leases.lock().unwrap().get_mut(&lease_id) {
            lease.child_pid = Some(pid as i32);
        }
    }
    drop(secret);

    loop {
        tokio::select! {
            status = child.wait() => {
                let exit_code = status.ok().and_then(|s| s.code());
                let revoked = {
                    let mut leases = ctx.secrets.leases.lock().unwrap();
                    if let Some(lease) = leases.get_mut(&lease_id) {
                        lease.child_pid = None;
                        false
                    } else {
                        true
                    }
                };
                return SecretIpcResponse::Executed {
                    lease_id,
                    request_id,
                    reference,
                    expires_at,
                    ttl_secs,
                    exit_code,
                    revoked,
                };
            }
            _ = tokio::time::sleep(Duration::from_millis(200)) => {
                let alive = ctx.secrets.leases.lock().unwrap().contains_key(&lease_id);
                if !alive {
                    if let Some(pid) = child.id() {
                        kill_supervised_child(pid as i32);
                    }
                    let _ = child.wait().await;
                    return SecretIpcResponse::Executed {
                        lease_id,
                        request_id,
                        reference,
                        expires_at,
                        ttl_secs,
                        exit_code: None,
                        revoked: true,
                    };
                }
            }
        }
    }
}

/// Apply a phone verdict for a pending secret-release request.
pub fn apply_secret_verdict(
    ctx: &Arc<Ctx>,
    peer_hex: &str,
    msg: &IrohMessage,
) -> anyhow::Result<(bool, String)> {
    let request_id = match msg {
        IrohMessage::SecretReleaseApprove { request_id, .. }
        | IrohMessage::SecretReleaseDeny { request_id, .. } => request_id.clone(),
        other => bail!("not a secret-release verdict: {other:?}"),
    };

    let peer = {
        let state = ctx.state.lock().unwrap();
        state
            .find_peer(peer_hex)
            .cloned()
            .ok_or_else(|| anyhow::anyhow!("peer {peer_hex} is not paired"))?
    };
    if !peer.capabilities.can_vault {
        bail!("peer {peer_hex} lacks can_vault capability");
    }

    let (challenge, tx_slot) = {
        let pending = ctx.secrets.pending.lock().unwrap();
        let entry = pending
            .get(&request_id)
            .ok_or_else(|| anyhow::anyhow!("unknown or expired secret request {request_id}"))?;
        if entry.tx.lock().unwrap().is_none() {
            bail!("secret request {request_id} was already decided");
        }
        (entry.challenge, entry.tx.clone())
    };

    match msg {
        IrohMessage::SecretReleaseDeny { reason, .. } => {
            let clean = sanitize_deny_reason(reason.as_deref());
            let tx = tx_slot
                .lock()
                .unwrap()
                .take()
                .ok_or_else(|| anyhow::anyhow!("secret request already decided"))?;
            tx.send(SecretVerdict::Deny {
                reason: clean.clone(),
            })
            .map_err(|_| anyhow::anyhow!("secret request expired"))?;
            Ok((
                true,
                clean
                    .map(|note| format!("request denied: {note}"))
                    .unwrap_or_else(|| "request denied".into()),
            ))
        }
        IrohMessage::SecretReleaseApprove { .. } => {
            let (credential_id, auth_data, client_data, signature) =
                crate::webauthn::decode_assertion_fields(msg)?;
            let cred_id = peer.webauthn_cred_id.as_deref();
            if cred_id.is_none() {
                bail!("peer has no enrolled passkey");
            }
            let pubkey_b64 = peer
                .webauthn_pubkey_b64
                .as_deref()
                .ok_or_else(|| anyhow::anyhow!("peer has no enrolled passkey pubkey"))?;
            let pubkey = crate::webauthn::parse_passkey_pubkey(pubkey_b64)?;
            crate::webauthn::verify_assertion(&crate::webauthn::AssertionChecks {
                pubkey: &pubkey,
                rp_id: &ctx.rp_id,
                expected_challenge: &challenge,
                expected_origin: ctx.expected_origin.as_deref(),
                expected_cred_id: cred_id,
                credential_id,
                authenticator_data: &auth_data,
                client_data_json: &client_data,
                signature: &signature,
            })
            .map_err(|e| anyhow::anyhow!("webauthn verification failed: {e:#}"))?;
            if ctx.disarmed() {
                bail!("remote approvals paused");
            }
            let tx = tx_slot
                .lock()
                .unwrap()
                .take()
                .ok_or_else(|| anyhow::anyhow!("secret request already decided"))?;
            tx.send(SecretVerdict::Approve)
                .map_err(|_| anyhow::anyhow!("secret request expired"))?;
            Ok((true, "approved".into()))
        }
        _ => unreachable!("checked above"),
    }
}

pub fn revoke_lease(ctx: &Arc<Ctx>, lease_id: &str, source: &str) -> SecretIpcResponse {
    let mut leases = ctx.secrets.leases.lock().unwrap();
    let mut audit = ctx.secrets.audit.lock().unwrap();
    SecretHub::expire_locked(&mut leases, &mut audit);
    match leases.remove(lease_id) {
        Some(lease) => {
            if let Some(pid) = lease.child_pid {
                kill_supervised_child(pid);
            }
            audit.push(SecretAuditEvent {
                request_id: lease.meta.request_id,
                lease_id: Some(lease.meta.lease_id.clone()),
                reference: lease.meta.reference,
                requester: lease.meta.requester,
                purpose: lease.meta.purpose,
                verdict: format!("revoked_by_{source}"),
                decided_at: unix_now(),
            });
            SecretIpcResponse::Revoked {
                lease_id: lease_id.to_string(),
                ok: true,
                message: "lease revoked".into(),
            }
        }
        None => SecretIpcResponse::Revoked {
            lease_id: lease_id.to_string(),
            ok: false,
            message: "unknown or expired lease".into(),
        },
    }
}

/// Push pending secret requests and redacted leases to vault-lane phones.
pub async fn broadcast_secret_state(ctx: &Arc<Ctx>) {
    let requests = ctx.secrets.pending_payloads();
    let leases = ctx.secrets.lease_snapshot();
    let paired = ctx.paired_node_ids();
    for (peer_hex, conn) in ctx.vault_peers.connected_paired(&paired) {
        if !crate::iroh_node::peer_has_cap(ctx, &peer_hex, |c| c.can_vault) {
            continue;
        }
        let pending = IrohMessage::SecretReleasePending {
            requests: requests.clone(),
        };
        let snapshot = IrohMessage::SecretLeaseSnapshot {
            leases: leases.clone(),
        };
        tokio::spawn(async move {
            let _ = tokio::time::timeout(
                Duration::from_secs(4),
                crate::iroh_node::send_to_peer(&conn, &pending),
            )
            .await;
            let _ = tokio::time::timeout(
                Duration::from_secs(4),
                crate::iroh_node::send_to_peer(&conn, &snapshot),
            )
            .await;
        });
    }
}

/// CLI client: send one request to the running daemon's `secret.sock`.
pub async fn ipc_request(
    path: &Path,
    request: &SecretIpcRequest,
) -> anyhow::Result<SecretIpcResponse> {
    let mut socket = UnixStream::connect(path)
        .await
        .with_context(|| format!("start loco before requesting a secret ({})", path.display()))?;
    let daemon = socket.peer_cred()?.uid();
    let owner = std::fs::symlink_metadata(path)?.uid();
    ensure!(daemon == owner, "unexpected secret socket owner");
    write_secret_frame(&mut socket, request).await?;
    // The daemon sends nothing until biometric approval or denial. Wait for the
    // first response byte for the full approval window, then apply the short
    // framing timeout once bytes start arriving.
    let idle = match request {
        SecretIpcRequest::Release {
            timeout_secs,
            ttl_secs,
            exec,
            ..
        } => {
            let wait = timeout_secs.unwrap_or(DEFAULT_SECRET_WAIT_SECS);
            if exec.is_some() {
                Duration::from_secs(wait + ttl_secs.unwrap_or(60) + 30)
            } else {
                Duration::from_secs(wait.max(MAX_WAIT_SECS) + 15)
            }
        }
        _ => Duration::from_secs(15),
    };
    read_secret_frame_with_idle::<SecretIpcResponse>(&mut socket, idle).await
}

/// Decode a vault-broker frame in tests.
#[cfg(test)]
fn decode_agent_frame(frame: &[u8]) -> AgentIpcMessage {
    let len = u32::from_le_bytes(frame[..4].try_into().unwrap()) as usize;
    serde_json::from_slice(&frame[4..4 + len]).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Config;
    use crate::state::{PairedPeer, State};
    use p256::ecdsa::signature::Signer;
    use p256::ecdsa::{Signature, SigningKey};
    use sha2::{Digest, Sha256};

    struct Passkey {
        key: SigningKey,
        cred_id: String,
        pubkey_b64_raw: String,
    }

    fn make_passkey() -> Passkey {
        let mut seed = [0u8; 32];
        rand::thread_rng().fill(&mut seed);
        let key = SigningKey::from_slice(&seed).unwrap();
        let sec1 = key.verifying_key().to_sec1_bytes();
        let mut raw = [0u8; 64];
        raw[..32].copy_from_slice(&sec1[1..33]);
        raw[32..].copy_from_slice(&sec1[33..65]);
        Passkey {
            key,
            cred_id: "test-cred-id".into(),
            pubkey_b64_raw: B64.encode(raw),
        }
    }

    fn sign_assertion(passkey: &Passkey, challenge: &[u8]) -> (String, String, String) {
        let auth_data: Vec<u8> = Sha256::digest(b"localhost")
            .iter()
            .copied()
            .chain([crate::webauthn::FLAG_UP | crate::webauthn::FLAG_UV])
            .chain(7u32.to_be_bytes())
            .collect();
        let challenge_b64url = {
            let s = B64.encode(challenge);
            s.trim_end_matches('=').replace('+', "-").replace('/', "_")
        };
        let client_data = serde_json::json!({
            "type": "webauthn.get",
            "challenge": challenge_b64url,
            "origin": "https://localhost",
        })
        .to_string();
        let message: Vec<u8> = auth_data
            .iter()
            .chain(Sha256::digest(client_data.as_bytes()).iter())
            .copied()
            .collect();
        let sig: Signature = passkey.key.sign(&message);
        (
            B64.encode(&auth_data),
            B64.encode(client_data.as_bytes()),
            B64.encode(sig.to_der().as_bytes()),
        )
    }

    fn test_ctx(tag: &str, passkey: &Passkey, can_vault: bool) -> Arc<Ctx> {
        let dir = std::env::temp_dir().join(format!(
            "loco-secret-{tag}-{}-{}",
            std::process::id(),
            rand::random::<u64>()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mut state = State::new("workstation").unwrap();
        state.upsert_peer(PairedPeer {
            peer_node_id: "ab".repeat(32),
            device_name: "phone".into(),
            webauthn_cred_id: Some(passkey.cred_id.clone()),
            webauthn_pubkey_b64: Some(passkey.pubkey_b64_raw.clone()),
            capabilities: sudoloco_protocol::PeerCapabilities {
                can_vault,
                ..Default::default()
            },
        });
        let path = dir.join("state.json");
        state.save(&path).unwrap();
        let cfg = Config {
            pam_socket: dir.join("pam.sock"),
            agent_socket: dir.join("agent.sock"),
            data_dir: dir,
            worker_url: None,
            webauthn_rp_id: "localhost".into(),
            hostname_override: None,
            disarmed: false,
        };
        Ctx::new(&cfg, state).unwrap()
    }

    fn test_identity() -> PeerIdentity {
        PeerIdentity {
            uid: crate::current_uid(),
            gid: unsafe { libc::getegid() },
            pid: std::process::id() as i32,
            exe: "/usr/bin/test-agent".into(),
        }
    }

    fn spawn_vault_broker(ctx: Arc<Ctx>, payload: serde_json::Value) {
        let (connection_id, mut rx) = ctx.agent.register_vault().expect("vault broker slot");
        tokio::spawn(async move {
            while let Some(frame) = rx.recv().await {
                match decode_agent_frame(&frame) {
                    AgentIpcMessage::VaultBridgeRequest { call_id, .. } => {
                        let ok = payload.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
                        ctx.agent
                            .fulfill_vault(connection_id, &call_id, ok, payload.to_string());
                    }
                    _ => {}
                }
            }
        });
    }

    async fn wait_for_pending(ctx: &Arc<Ctx>) -> (String, [u8; 32]) {
        for _ in 0..100 {
            let found = {
                let pending = ctx.secrets.pending.lock().unwrap();
                pending
                    .values()
                    .next()
                    .map(|entry| (entry.payload.id.clone(), entry.challenge))
            };
            if let Some(found) = found {
                return found;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        panic!("pending secret request never appeared");
    }

    #[tokio::test]
    async fn approval_fetches_via_vault_bridge_and_redacts_audit() {
        let passkey = make_passkey();
        let ctx = test_ctx("approve", &passkey, true);
        spawn_vault_broker(
            ctx.clone(),
            serde_json::json!({
                "ok": true,
                "stdout": "s3cr3t-token\n",
                "exit_code": 0
            }),
        );

        let waiter = {
            let ctx = ctx.clone();
            tokio::spawn(async move {
                request_release(
                    &ctx,
                    "deadbolt://GitHub/token".into(),
                    "deploy-agent".into(),
                    "release train".into(),
                    Some(60),
                    Some(5),
                    test_identity(),
                    None,
                )
                .await
            })
        };
        let (request_id, challenge) = wait_for_pending(&ctx).await;
        let (auth, client, sig) = sign_assertion(&passkey, &challenge);
        let (accepted, _) = apply_secret_verdict(
            &ctx,
            &"ab".repeat(32),
            &IrohMessage::SecretReleaseApprove {
                request_id: request_id.clone(),
                credential_id: passkey.cred_id.clone(),
                authenticator_data_b64: auth,
                client_data_json_b64: client,
                signature_b64: sig,
            },
        )
        .unwrap();
        assert!(accepted);
        let response = waiter.await.unwrap();
        match response {
            SecretIpcResponse::Released {
                secret,
                reference,
                lease_id,
                ..
            } => {
                assert_eq!(secret, "s3cr3t-token");
                assert_eq!(reference, "deadbolt://GitHub/token");
                let pending_label = ctx.secrets.lease_snapshot()[0].requester.clone();
                assert!(pending_label.starts_with("uid="), "{pending_label}");
                assert!(!pending_label.contains("deploy-agent"));
                let leases = ctx.secrets.lease_snapshot();
                assert_eq!(leases.len(), 1);
                assert_eq!(leases[0].lease_id, lease_id);
                let audit = ctx.secrets.audit_events();
                let rendered = serde_json::to_string(&audit).unwrap();
                assert!(!rendered.contains("s3cr3t-token"));
                assert!(audit.iter().any(|event| event.verdict == "approved"));
            }
            other => panic!("expected release, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn closing_the_request_socket_withdraws_both_prompts() {
        let passkey = make_passkey();
        let ctx = test_ctx("withdraw", &passkey, true);
        let (mut client, server) = UnixStream::pair().unwrap();
        let handler = tokio::spawn(handle_secret_conn(ctx.clone(), server, test_identity()));
        write_secret_frame(&mut client, &SecretIpcRequest::Release {
            reference: "deadbolt://Example/password".into(),
            requester: "fixture".into(),
            purpose: "Test cancellation".into(),
            ttl_secs: None, timeout_secs: Some(30), exec: None,
        }).await.unwrap();
        let _ = wait_for_pending(&ctx).await;
        let payload = ctx.secrets.pending_payloads().pop().unwrap();
        drop(client);
        let _ = tokio::time::timeout(Duration::from_secs(2), handler).await.unwrap().unwrap();
        assert!(ctx.secrets.pending_payloads().is_empty());
        assert!(!touch_id::approve(&ctx, &payload));
        assert!(ctx.secrets.lease_snapshot().is_empty());
    }

    #[tokio::test]
    async fn desktop_and_phone_share_a_single_verdict() {
        let passkey = make_passkey();
        let ctx = test_ctx("desktop-approval", &passkey, true);
        spawn_vault_broker(ctx.clone(), serde_json::json!({"ok":true,"stdout":"fixture-only"}));
        let waiter = {
            let ctx=ctx.clone();
            tokio::spawn(async move {
                request_release(&ctx,"deadbolt://Example/password".into(),"Builder".into(),
                    "Sign in for the build".into(),Some(60),Some(5),test_identity(),None).await
            })
        };
        let (id,challenge)=wait_for_pending(&ctx).await;
        let payload=ctx.secrets.pending_payloads().pop().unwrap();
        let reason=touch_id::reason(&payload).unwrap();
        assert!(reason.contains("Example/password") && reason.contains("Builder") && reason.contains("Sign in for the build"));
        assert!(!reason.contains("fixture-only"));
        let mut changed=payload.clone();
        changed.purpose="Other purpose".into();
        assert!(!touch_id::approve(&ctx,&changed));
        changed.purpose="spoof\u{202e}text".into();
        assert!(touch_id::reason(&changed).is_none());
        assert!(touch_id::approve(&ctx,&payload));
        assert!(!touch_id::approve(&ctx,&payload));
        let (auth,client,sig)=sign_assertion(&passkey,&challenge);
        assert!(apply_secret_verdict(&ctx,&"ab".repeat(32),&IrohMessage::SecretReleaseApprove{
            request_id:id,credential_id:passkey.cred_id,authenticator_data_b64:auth,client_data_json_b64:client,signature_b64:sig,
        }).is_err());
        assert!(matches!(waiter.await.unwrap(), SecretIpcResponse::Released{..}));
        assert!(ctx.secrets.pending_payloads().is_empty());
        assert_eq!(ctx.secrets.lease_snapshot().len(),1);
    }

    #[tokio::test]
    async fn denial_never_fetches_or_releases_a_secret() {
        let passkey = make_passkey();
        let ctx = test_ctx("deny", &passkey, true);
        spawn_vault_broker(
            ctx.clone(),
            serde_json::json!({ "ok": true, "stdout": "should-not-leak\n" }),
        );
        let waiter = {
            let ctx = ctx.clone();
            tokio::spawn(async move {
                request_release(
                    &ctx,
                    "deadbolt://GitHub/token".into(),
                    "deploy-agent".into(),
                    "release train".into(),
                    Some(60),
                    Some(5),
                    test_identity(),
                    None,
                )
                .await
            })
        };
        let (request_id, _) = wait_for_pending(&ctx).await;
        apply_secret_verdict(
            &ctx,
            &"ab".repeat(32),
            &IrohMessage::SecretReleaseDeny {
                request_id,
                reason: Some("not now".into()),
            },
        )
        .unwrap();
        match waiter.await.unwrap() {
            SecretIpcResponse::Denied { reason, .. } => {
                assert!(reason.contains("not now"));
            }
            other => panic!("expected denial, got {other:?}"),
        }
        assert!(ctx.secrets.lease_snapshot().is_empty());
        let rendered = serde_json::to_string(&ctx.secrets.audit_events()).unwrap();
        assert!(!rendered.contains("should-not-leak"));
    }

    #[tokio::test]
    async fn missing_can_vault_cannot_approve() {
        let passkey = make_passkey();
        let ctx = test_ctx("nocap", &passkey, false);
        let err = request_release(
            &ctx,
            "deadbolt://GitHub/token".into(),
            "deploy-agent".into(),
            "release train".into(),
            Some(60),
            Some(5),
            test_identity(),
            None,
        )
        .await;
        match err {
            SecretIpcResponse::Error { error } => {
                assert!(error.contains("can_vault"));
            }
            other => panic!("expected error, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn disabled_plugin_and_locked_store_return_clear_errors() {
        let passkey = make_passkey();
        let ctx = test_ctx("disabled", &passkey, true);
        spawn_vault_broker(
            ctx.clone(),
            serde_json::json!({
                "ok": false,
                "error": "deadbolt_plugin_disabled"
            }),
        );
        let waiter = {
            let ctx = ctx.clone();
            tokio::spawn(async move {
                request_release(
                    &ctx,
                    "deadbolt://GitHub/token".into(),
                    "deploy-agent".into(),
                    "ci".into(),
                    Some(30),
                    Some(5),
                    test_identity(),
                    None,
                )
                .await
            })
        };
        let (request_id, challenge) = wait_for_pending(&ctx).await;
        let (auth, client, sig) = sign_assertion(&passkey, &challenge);
        apply_secret_verdict(
            &ctx,
            &"ab".repeat(32),
            &IrohMessage::SecretReleaseApprove {
                request_id,
                credential_id: passkey.cred_id.clone(),
                authenticator_data_b64: auth,
                client_data_json_b64: client,
                signature_b64: sig,
            },
        )
        .unwrap();
        match waiter.await.unwrap() {
            SecretIpcResponse::Error { error } => {
                assert!(error.contains("deadbolt-plugin"));
            }
            other => panic!("expected plugin error, got {other:?}"),
        }

        let ctx = test_ctx("locked", &passkey, true);
        spawn_vault_broker(
            ctx.clone(),
            serde_json::json!({
                "ok": false,
                "locked": true,
                "exit_code": 3
            }),
        );
        let waiter = {
            let ctx = ctx.clone();
            tokio::spawn(async move {
                request_release(
                    &ctx,
                    "deadbolt://GitHub/token".into(),
                    "deploy-agent".into(),
                    "ci".into(),
                    Some(30),
                    Some(5),
                    test_identity(),
                    None,
                )
                .await
            })
        };
        let (request_id, challenge) = wait_for_pending(&ctx).await;
        let (auth, client, sig) = sign_assertion(&passkey, &challenge);
        apply_secret_verdict(
            &ctx,
            &"ab".repeat(32),
            &IrohMessage::SecretReleaseApprove {
                request_id,
                credential_id: passkey.cred_id.clone(),
                authenticator_data_b64: auth,
                client_data_json_b64: client,
                signature_b64: sig,
            },
        )
        .unwrap();
        match waiter.await.unwrap() {
            SecretIpcResponse::Error { error } => {
                assert!(error.contains("locked"));
            }
            other => panic!("expected locked error, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn lease_revocation_and_expiry_drop_the_secret() {
        let passkey = make_passkey();
        let ctx = test_ctx("revoke", &passkey, true);
        spawn_vault_broker(
            ctx.clone(),
            serde_json::json!({ "ok": true, "stdout": "lease-secret\n" }),
        );
        let waiter = {
            let ctx = ctx.clone();
            tokio::spawn(async move {
                request_release(
                    &ctx,
                    "deadbolt://GitHub/token".into(),
                    "deploy-agent".into(),
                    "ci".into(),
                    Some(15),
                    Some(5),
                    test_identity(),
                    None,
                )
                .await
            })
        };
        let (request_id, challenge) = wait_for_pending(&ctx).await;
        let (auth, client, sig) = sign_assertion(&passkey, &challenge);
        apply_secret_verdict(
            &ctx,
            &"ab".repeat(32),
            &IrohMessage::SecretReleaseApprove {
                request_id,
                credential_id: passkey.cred_id.clone(),
                authenticator_data_b64: auth,
                client_data_json_b64: client,
                signature_b64: sig,
            },
        )
        .unwrap();
        let lease_id = match waiter.await.unwrap() {
            SecretIpcResponse::Released { lease_id, .. } => lease_id,
            other => panic!("expected release, got {other:?}"),
        };
        match revoke_lease(&ctx, &lease_id, "pwa") {
            SecretIpcResponse::Revoked { ok: true, .. } => {}
            other => panic!("expected revoke, got {other:?}"),
        }
        assert!(ctx.secrets.lease_snapshot().is_empty());
        let rendered = serde_json::to_string(&ctx.secrets.audit_events()).unwrap();
        assert!(!rendered.contains("lease-secret"));
        assert!(rendered.contains("revoked_by_pwa"));
    }

    #[tokio::test]
    async fn expired_leases_are_removed_from_snapshots() {
        let passkey = make_passkey();
        let ctx = test_ctx("expiry", &passkey, true);
        ctx.secrets.leases.lock().unwrap().insert(
            "lease-old".into(),
            ActiveLease {
                meta: SecretLeaseMeta {
                    lease_id: "lease-old".into(),
                    request_id: "sec-old".into(),
                    reference: "deadbolt://GitHub/token".into(),
                    requester: "deploy-agent".into(),
                    purpose: "ci".into(),
                    created_at: 1,
                    expires_at: 1,
                },
                secret: "expired-secret".into(),
                child_pid: None,
            },
        );
        assert!(ctx.secrets.lease_snapshot().is_empty());
        let rendered = serde_json::to_string(&ctx.secrets.audit_events()).unwrap();
        assert!(!rendered.contains("expired-secret"));
        assert!(rendered.contains("expired"));
    }

    #[tokio::test]
    async fn policy_deny_never_opens_a_face_id_prompt() {
        let passkey = make_passkey();
        let ctx = test_ctx("policy-deny", &passkey, true);
        {
            let mut state = ctx.state.lock().unwrap();
            state.rules.policy_script =
                Some("function evaluateSecretRelease(ctx) { return 'deny'; }".into());
        }
        match request_release(
            &ctx,
            "deadbolt://GitHub/token".into(),
            "deploy-agent".into(),
            "ci".into(),
            Some(30),
            Some(5),
            test_identity(),
            None,
        )
        .await
        {
            SecretIpcResponse::Denied { reason, .. } => {
                assert!(reason.contains("policy"));
            }
            other => panic!("expected policy denial, got {other:?}"),
        }
        assert!(ctx.secrets.pending_payloads().is_empty());
    }

    #[tokio::test]
    async fn wrong_challenge_does_not_consume_the_request() {
        let passkey = make_passkey();
        let ctx = test_ctx("replay", &passkey, true);
        spawn_vault_broker(
            ctx.clone(),
            serde_json::json!({ "ok": true, "stdout": "token\n" }),
        );
        let waiter = {
            let ctx = ctx.clone();
            tokio::spawn(async move {
                request_release(
                    &ctx,
                    "deadbolt://GitHub/token".into(),
                    "deploy-agent".into(),
                    "ci".into(),
                    Some(30),
                    Some(5),
                    test_identity(),
                    None,
                )
                .await
            })
        };
        let (request_id, _) = wait_for_pending(&ctx).await;
        let (auth, client, sig) = sign_assertion(&passkey, &[9u8; 32]);
        let err = apply_secret_verdict(
            &ctx,
            &"ab".repeat(32),
            &IrohMessage::SecretReleaseApprove {
                request_id: request_id.clone(),
                credential_id: passkey.cred_id.clone(),
                authenticator_data_b64: auth,
                client_data_json_b64: client,
                signature_b64: sig,
            },
        )
        .unwrap_err();
        assert!(err.to_string().contains("webauthn"));
        apply_secret_verdict(
            &ctx,
            &"ab".repeat(32),
            &IrohMessage::SecretReleaseDeny {
                request_id,
                reason: None,
            },
        )
        .unwrap();
        assert!(matches!(
            waiter.await.unwrap(),
            SecretIpcResponse::Denied { .. }
        ));
    }

    #[tokio::test]
    async fn secret_socket_rejects_non_socket_paths_and_sets_mode() {
        // Darwin's sockaddr_un has 104 bytes, including the terminator.
        // Keep the suffix short even when the system temp directory is long.
        let dir = std::env::temp_dir().join(format!("sl-{:016x}", rand::random::<u64>()));
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("secret.sock");
        std::fs::write(&path, b"not a socket").unwrap();
        assert!(bind_secret_socket(&path).await.is_err());
        std::fs::remove_file(&path).unwrap();
        let listener = bind_secret_socket(&path).await.unwrap();
        let meta = std::fs::symlink_metadata(&path).unwrap();
        assert!(meta.file_type().is_socket());
        assert_eq!(meta.permissions().mode() & 0o777, 0o660);
        drop(listener);
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn current_uid_does_not_require_procfs() {
        assert_eq!(daemon_uid().unwrap(), crate::current_uid());
    }

    #[tokio::test]
    async fn client_waits_past_the_short_framing_timeout_for_approval() {
        let (mut client, mut server) = UnixStream::pair().unwrap();
        let writer = tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(12)).await;
            write_secret_frame(
                &mut server,
                &SecretIpcResponse::Denied {
                    request_id: "sec-1".into(),
                    reason: "late".into(),
                },
            )
            .await
            .unwrap();
        });
        let response =
            read_secret_frame_with_idle::<SecretIpcResponse>(&mut client, Duration::from_secs(20))
                .await
                .unwrap();
        writer.await.unwrap();
        assert!(matches!(
            response,
            SecretIpcResponse::Denied { reason, .. } if reason == "late"
        ));
    }

    #[tokio::test]
    async fn revoke_kills_a_supervised_exec_child() {
        let passkey = make_passkey();
        let ctx = test_ctx("exec-revoke", &passkey, true);
        spawn_vault_broker(
            ctx.clone(),
            serde_json::json!({ "ok": true, "stdout": "exec-secret\n" }),
        );
        let waiter = {
            let ctx = ctx.clone();
            tokio::spawn(async move {
                request_release(
                    &ctx,
                    "deadbolt://GitHub/token".into(),
                    "deploy-agent".into(),
                    "ci".into(),
                    Some(30),
                    Some(5),
                    test_identity(),
                    Some(SecretExecSpec {
                        env: "DEADBOLT_SECRET".into(),
                        command: vec!["/bin/sleep".into(), "30".into()],
                    }),
                )
                .await
            })
        };
        let (request_id, challenge) = wait_for_pending(&ctx).await;
        let (auth, client, sig) = sign_assertion(&passkey, &challenge);
        apply_secret_verdict(
            &ctx,
            &"ab".repeat(32),
            &IrohMessage::SecretReleaseApprove {
                request_id,
                credential_id: passkey.cred_id.clone(),
                authenticator_data_b64: auth,
                client_data_json_b64: client,
                signature_b64: sig,
            },
        )
        .unwrap();
        let lease_id = loop {
            let found = ctx
                .secrets
                .leases
                .lock()
                .unwrap()
                .values()
                .find(|lease| lease.child_pid.is_some())
                .map(|lease| lease.meta.lease_id.clone());
            if let Some(id) = found {
                break id;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        };
        match revoke_lease(&ctx, &lease_id, "pwa") {
            SecretIpcResponse::Revoked { ok: true, .. } => {}
            other => panic!("expected revoke, got {other:?}"),
        }
        match waiter.await.unwrap() {
            SecretIpcResponse::Executed { revoked: true, .. } => {}
            other => panic!("expected revoked exec, got {other:?}"),
        }
    }

    #[test]
    fn plan_peer_drop_fails_closed_without_root() {
        let uid = crate::current_uid();
        let gid = unsafe { libc::getegid() };
        assert!(plan_peer_drop(uid, gid).unwrap().is_none());
        if uid != 0 {
            assert!(plan_peer_drop(uid.wrapping_add(1), gid).is_err());
        }
    }

    #[test]
    fn plan_peer_drop_fails_closed_when_passwd_lookup_fails() {
        if crate::current_uid() != 0 {
            return;
        }
        assert!(plan_peer_drop(4_000_000_000, 4_000_000_000).is_err());
    }

    #[test]
    fn exec_spec_requires_absolute_command_and_safe_env() {
        assert!(
            valid_exec_spec(&SecretExecSpec {
                env: "DEADBOLT_SECRET".into(),
                command: vec!["sleep".into(), "1".into()],
            })
            .is_err()
        );
        assert!(
            valid_exec_spec(&SecretExecSpec {
                env: "PATH".into(),
                command: vec!["/bin/sleep".into(), "1".into()],
            })
            .is_err()
        );
        assert!(
            valid_exec_spec(&SecretExecSpec {
                env: "DEADBOLT_SECRET".into(),
                command: vec!["/bin/sleep".into(), "1".into()],
            })
            .is_ok()
        );
    }

    #[tokio::test]
    async fn pending_exec_request_binds_command_into_payload_and_challenge() {
        let passkey = make_passkey();
        let ctx = test_ctx("exec-bind", &passkey, true);
        let waiter = {
            let ctx = ctx.clone();
            tokio::spawn(async move {
                request_release(
                    &ctx,
                    "deadbolt://GitHub/token".into(),
                    "deploy-agent".into(),
                    "ci".into(),
                    Some(30),
                    Some(5),
                    test_identity(),
                    Some(SecretExecSpec {
                        env: "DEADBOLT_SECRET".into(),
                        command: vec!["/bin/sleep".into(), "30".into()],
                    }),
                )
                .await
            })
        };
        let (request_id, challenge) = wait_for_pending(&ctx).await;
        let payload = ctx
            .secrets
            .pending
            .lock()
            .unwrap()
            .get(&request_id)
            .unwrap()
            .payload
            .clone();
        assert_eq!(payload.exec_env.as_deref(), Some("DEADBOLT_SECRET"));
        assert_eq!(
            payload.exec_command.as_deref(),
            Some(["/bin/sleep".to_string(), "30".to_string()].as_slice())
        );
        assert_eq!(
            B64.decode(payload.webauthn_challenge_b64.as_bytes())
                .unwrap(),
            challenge
        );
        apply_secret_verdict(
            &ctx,
            &"ab".repeat(32),
            &IrohMessage::SecretReleaseDeny {
                request_id,
                reason: Some("stop".into()),
            },
        )
        .unwrap();
        let _ = waiter.await.unwrap();
    }

    #[tokio::test]
    async fn supervised_exec_runs_as_caller_uid_without_daemon_env() {
        let passkey = make_passkey();
        let ctx = test_ctx("exec-uid", &passkey, true);
        spawn_vault_broker(
            ctx.clone(),
            serde_json::json!({ "ok": true, "stdout": "exec-secret\n" }),
        );
        let marker = std::env::temp_dir().join(format!(
            "loco-secret-exec-uid-{}-{}",
            std::process::id(),
            rand::random::<u64>()
        ));
        let _ = std::fs::remove_file(&marker);
        unsafe {
            std::env::set_var("SUDOLOCO_SECRET_EXEC_LEAK", "daemon-env");
        }
        let waiter = {
            let ctx = ctx.clone();
            let marker = marker.clone();
            tokio::spawn(async move {
                request_release(
                    &ctx,
                    "deadbolt://GitHub/token".into(),
                    "deploy-agent".into(),
                    "ci".into(),
                    Some(30),
                    Some(5),
                    test_identity(),
                    Some(SecretExecSpec {
                        env: "DEADBOLT_SECRET".into(),
                        command: vec![
                            "/bin/sh".into(),
                            "-c".into(),
                            format!(
                                "printf '%s %s %s' \"$(id -u)\" \"${{SUDOLOCO_SECRET_EXEC_LEAK-}}\" \"$DEADBOLT_SECRET\" > '{}'",
                                marker.display()
                            ),
                        ],
                    }),
                )
                .await
            })
        };
        let (request_id, challenge) = wait_for_pending(&ctx).await;
        let (auth, client, sig) = sign_assertion(&passkey, &challenge);
        apply_secret_verdict(
            &ctx,
            &"ab".repeat(32),
            &IrohMessage::SecretReleaseApprove {
                request_id,
                credential_id: passkey.cred_id.clone(),
                authenticator_data_b64: auth,
                client_data_json_b64: client,
                signature_b64: sig,
            },
        )
        .unwrap();
        match waiter.await.unwrap() {
            SecretIpcResponse::Executed {
                revoked: false,
                exit_code: Some(0),
                ..
            } => {}
            other => panic!("expected successful exec, got {other:?}"),
        }
        let recorded = std::fs::read_to_string(&marker).unwrap();
        let _ = std::fs::remove_file(&marker);
        unsafe {
            std::env::remove_var("SUDOLOCO_SECRET_EXEC_LEAK");
        }
        let expected = format!("{}  exec-secret", crate::current_uid());
        assert_eq!(recorded, expected);
    }

    #[tokio::test]
    async fn root_daemon_drops_supervised_exec_to_caller_uid() {
        if crate::current_uid() != 0 {
            return;
        }
        let passkey = make_passkey();
        let ctx = test_ctx("exec-root-drop", &passkey, true);
        spawn_vault_broker(
            ctx.clone(),
            serde_json::json!({ "ok": true, "stdout": "exec-secret\n" }),
        );
        let marker = std::env::temp_dir().join(format!(
            "loco-secret-exec-root-{}-{}",
            std::process::id(),
            rand::random::<u64>()
        ));
        let _ = std::fs::remove_file(&marker);
        let caller = PeerIdentity {
            uid: 1000,
            gid: 1000,
            pid: std::process::id() as i32,
            exe: "/usr/bin/test-agent".into(),
        };
        let waiter = {
            let ctx = ctx.clone();
            let marker = marker.clone();
            let caller = caller.clone();
            tokio::spawn(async move {
                request_release(
                    &ctx,
                    "deadbolt://GitHub/token".into(),
                    "deploy-agent".into(),
                    "ci".into(),
                    Some(30),
                    Some(5),
                    caller,
                    Some(SecretExecSpec {
                        env: "DEADBOLT_SECRET".into(),
                        command: vec![
                            "/bin/sh".into(),
                            "-c".into(),
                            format!(
                                "printf '%s %s' \"$(id -u)\" \"$(id -G)\" > '{}'",
                                marker.display()
                            ),
                        ],
                    }),
                )
                .await
            })
        };
        let (request_id, challenge) = wait_for_pending(&ctx).await;
        let (auth, client, sig) = sign_assertion(&passkey, &challenge);
        apply_secret_verdict(
            &ctx,
            &"ab".repeat(32),
            &IrohMessage::SecretReleaseApprove {
                request_id,
                credential_id: passkey.cred_id.clone(),
                authenticator_data_b64: auth,
                client_data_json_b64: client,
                signature_b64: sig,
            },
        )
        .unwrap();
        match waiter.await.unwrap() {
            SecretIpcResponse::Executed {
                revoked: false,
                exit_code: Some(0),
                ..
            } => {}
            other => panic!("expected successful dropped exec, got {other:?}"),
        }
        let recorded = std::fs::read_to_string(&marker).unwrap();
        let _ = std::fs::remove_file(&marker);
        let mut parts = recorded.split_whitespace();
        assert_eq!(parts.next(), Some("1000"));
        assert!(
            parts.all(|gid| gid != "0"),
            "dropped child retained group 0: {recorded}"
        );
    }
}
