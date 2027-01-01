//! sudoloco-pam — PAM `pam_exec` helper for sudoloco.
//!
//! A tiny, synchronous, root-safe client:
//!
//! 1. Reads the PAM environment (`PAM_USER`, `PAM_RUSER`, `PAM_TTY`, `PWD`).
//! 2. Reads `/proc/<ppid>/cmdline` for the invoking command and walks
//!    `/proc/<pid>/stat` + `/proc/<pid>/cmdline` up to 5 ancestors to build the
//!    `process_chain` (e.g. `["antigravity", "bash", "sudo id"]`, root-most first).
//!    Alpha reads only the parent arguments and short ancestor names.
//! 3. Connects to the loco Unix socket (fixed
//!    per build profile), sends one `PamSocketRequest` JSON line and
//!    reads one `PamSocketResponse` JSON line with a 65s budget.
//! 4. Exits `0` ONLY when `approved == true`; every other outcome (missing
//!    daemon, timeout, malformed reply, denial) exits `1` cleanly.
//!
//! This binary never decides anything itself — all policy lives in loco.

#[cfg(feature = "alpha")]
mod alpha;

use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::time::Duration;

use sudoloco_protocol::{PamSocketRequest, PamSocketResponse};

/// Fixed root-only authentication socket owned by loco.
#[cfg(feature = "alpha")]
const DEFAULT_SOCKET_PATH: &str = sudoloco_protocol::ALPHA_PAM_SOCKET;
#[cfg(not(feature = "alpha"))]
const DEFAULT_SOCKET_PATH: &str = "/run/sudoloco/pam.sock";
/// Maximum number of ancestor entries in `process_chain`.
pub const MAX_CHAIN_ENTRIES: usize = 5;
/// Total budget for the daemon round-trip: the daemon waits at most 60s for a
/// device decision, so 65s leaves slack while still bounding the PAM stack.
pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(65);
/// Cap on the response line so a misbehaving peer cannot exhaust memory.
const MAX_RESPONSE_BYTES: usize = 64 * 1024;

fn feedback_line(response: &PamSocketResponse) -> Option<String> {
    use sudoloco_protocol::{AgentFeedback, sanitize_deny_reason};
    let (label, text) = match response.feedback.as_ref()? {
        AgentFeedback::Approve(text) if response.approved => ("approved", text),
        AgentFeedback::Reply(text) if !response.approved => ("reply (not approved)", text),
        AgentFeedback::Decline(text) if !response.approved => ("declined", text),
        _ => return None,
    };
    let clean = sanitize_deny_reason(Some(text))?;
    Some(format!("sudoLoco · {label} · {clean}"))
}

#[test]
fn feedback_cannot_forge_a_second_terminal_line() {
    use sudoloco_protocol::AgentFeedback;
    let mut response = PamSocketResponse {
        approved: false, reason: String::new(),
        feedback: Some(AgentFeedback::Reply("wait\n\x1b[31mplease".into())),
    };
    assert_eq!(feedback_line(&response).unwrap(), "sudoLoco · reply (not approved) · wait please");
    response.approved = true;
    assert_eq!(feedback_line(&response), None);
}

fn main() {
    std::process::exit(run());
}

/// Collect environment + /proc context, ask loco, and map the outcome to
/// an exit status. `0` means approved, `1` means "not approved" (PAM then falls
/// through to the local password/Touch ID path).
fn run() -> i32 {
    let socket = DEFAULT_SOCKET_PATH;
    #[cfg(feature = "alpha")]
    if !alpha::auth_service(&env_or_empty("PAM_SERVICE"), &env_or_empty("PAM_TYPE")) {
        return 1;
    }
    let request = build_request(Path::new("/proc"));
    #[cfg(feature = "alpha")]
    if !request.alpha_reviewable() {
        eprintln!("sudoloco: insufficient request context; use local authentication");
        return 1;
    }
    if let Ok(mut tty) = fs::OpenOptions::new().write(true).open("/dev/tty") {
        #[cfg(feature = "alpha")]
        let _ = writeln!(tty, "SudoLoco · Check the open app on your phone.");
        #[cfg(not(feature = "alpha"))]
        let _ = writeln!(tty, "sudoLoco · Check your phone or use the local fingerprint reader if enabled.");
    }

    match send_request(socket, &request, REQUEST_TIMEOUT) {
        Ok(response) => {
            // pam_exec may redirect stdout/stderr. Use the same controlling
            // terminal as the initial prompt, never the command's stdin.
            if let Some(line) = feedback_line(&response) {
                if let Ok(mut tty) = fs::OpenOptions::new().write(true).open("/dev/tty") {
                    let _ = writeln!(tty, "{line}");
                } else {
                    eprintln!("{line}");
                }
            }
            if response.approved {
                0
            } else {
                if response.feedback.is_none() {
                    eprintln!("sudoloco: denied: {}", response.reason);
                }
                1
            }
        }
        Err(err) => {
            eprintln!("sudoloco: {err}");
            1
        }
    }
}

/// Build the socket request from the PAM environment and the /proc ancestry of
/// this helper process. `proc_root` is injectable so tests can use a fake tree.
pub fn build_request(proc_root: &Path) -> PamSocketRequest {
    let ppid = read_self_ppid(proc_root).unwrap_or(0);
    PamSocketRequest {
        user: env_or_empty("PAM_USER"),
        ruser: env_or_empty("PAM_RUSER"),
        tty: env_or_empty("PAM_TTY"),
        #[cfg(feature = "alpha")]
        cwd: alpha::directory(env_cwd()),
        #[cfg(not(feature = "alpha"))]
        cwd: env_cwd(),
        #[cfg(feature = "alpha")]
        command: alpha::command(proc_root, ppid).unwrap_or_default(),
        #[cfg(not(feature = "alpha"))]
        command: read_cmdline(proc_root, ppid).unwrap_or_default(),
        pid: ppid,
        #[cfg(feature = "alpha")]
        process_chain: walk_with(proc_root, ppid, sudoloco_protocol::ALPHA_PROCESS_LIMIT, alpha::process_name),
        #[cfg(not(feature = "alpha"))]
        process_chain: walk_process_chain(proc_root, ppid, MAX_CHAIN_ENTRIES),
    }
}

fn env_or_empty(key: &str) -> String {
    std::env::var(key).unwrap_or_default()
}

fn env_cwd() -> String {
    if let Ok(pwd) = std::env::var("PWD")
        && !pwd.is_empty()
    {
        return pwd;
    }
    std::env::current_dir()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// Read our own parent PID from `<proc_root>/self/stat`.
pub fn read_self_ppid(proc_root: &Path) -> Option<u32> {
    let stat = fs::read_to_string(proc_root.join("self").join("stat")).ok()?;
    parse_stat_ppid(&stat)
}

/// Parse a `/proc/<pid>/stat` line, returning `(pid, ppid)`.
///
/// The comm field is wrapped in parentheses and may itself contain spaces and
/// parentheses, so the safe parse is: pid = text before the FIRST `(`, the rest
/// of the fields start after the LAST `)`.
pub fn parse_stat_ppid(stat: &str) -> Option<u32> {
    let open = stat.find('(')?;
    let close = stat.rfind(')')?;
    if close <= open {
        return None;
    }
    let rest = stat[close + 1..].trim_start();
    let mut fields = rest.split_whitespace();
    // field 3: state, field 4: ppid
    let _state = fields.next()?;
    fields.next()?.parse().ok()
}

/// Read `<proc_root>/<pid>/cmdline` and turn it into a human-readable command.
pub fn read_cmdline(proc_root: &Path, pid: u32) -> Option<String> {
    let raw = fs::read(proc_root.join(pid.to_string()).join("cmdline")).ok()?;
    cmdline_to_display(&raw)
}

/// Convert a NUL-separated `cmdline` blob into a display name:
/// basename of argv[0] (with login-shell `-` prefixes stripped) joined with
/// the remaining arguments, e.g. `["sudo","id"]` -> `"sudo id"`,
/// `["-bash"]` -> `"bash"`, `["/opt/antigravity/antigravity"]` -> `"antigravity"`.
pub fn cmdline_to_display(raw: &[u8]) -> Option<String> {
    let args: Vec<String> = raw
        .split(|&b| b == 0)
        .filter(|a| !a.is_empty())
        .map(|a| String::from_utf8_lossy(a).into_owned())
        .collect();
    let argv0 = args.first()?.trim_start_matches('-');
    let base = argv0.rsplit('/').next().unwrap_or(argv0);
    if base.is_empty() {
        return None;
    }
    let mut display = base.to_string();
    for arg in &args[1..] {
        display.push(' ');
        display.push_str(arg);
    }
    Some(display)
}

/// Walk the ancestor chain starting at `start_pid` (the sudo process),
/// collecting up to `max` display names, root-most first in the result.
///
/// The walk stops at PID 1 (init/systemd is excluded), when a stat/cmdline file
/// is missing, or when `max` entries are collected. Processes with an empty
/// cmdline (kernel threads, zombies) are skipped without breaking the chain.
pub fn walk_process_chain(proc_root: &Path, start_pid: u32, max: usize) -> Vec<String> {
    walk_with(proc_root, start_pid, max, read_cmdline)
}

fn walk_with(
    proc_root: &Path,
    start_pid: u32,
    max: usize,
    describe: fn(&Path, u32) -> Option<String>,
) -> Vec<String> {
    let mut collected: Vec<String> = Vec::new();
    let mut pid = start_pid;
    // On the alpha path limit visits too, even when a name is missing.
    let visits = if cfg!(feature = "alpha") { max } else { usize::MAX };
    for _ in 0..visits {
        if pid <= 1 || collected.len() >= max {
            break;
        }
        if let Some(name) = describe(proc_root, pid) {
            collected.push(name);
        }
        let stat = match fs::read_to_string(proc_root.join(pid.to_string()).join("stat")) {
            Ok(stat) => stat,
            Err(_) => break,
        };
        match parse_stat_ppid(&stat) {
            Some(ppid) if ppid > 1 => pid = ppid,
            _ => break,
        }
    }
    collected.reverse();
    collected
}

/// Send one request JSON line and read one response JSON line over the daemon's
/// authentication socket, bounded by `timeout`.
pub fn send_request(
    socket_path: &str,
    request: &PamSocketRequest,
    timeout: Duration,
) -> std::io::Result<PamSocketResponse> {
    let mut stream = UnixStream::connect(socket_path)?;
    stream.set_read_timeout(Some(timeout))?;
    stream.set_write_timeout(Some(timeout))?;

    let line = serde_json::to_string(request).map_err(std::io::Error::other)?;
    stream.write_all(line.as_bytes())?;
    stream.write_all(b"\n")?;
    stream.flush()?;

    read_response(stream)
}

fn read_response(input: impl std::io::Read) -> std::io::Result<PamSocketResponse> {
    // Bound allocation while reading, even when the peer never sends a newline.
    let limited = std::io::Read::take(input, MAX_RESPONSE_BYTES as u64 + 1);
    let mut reader = BufReader::new(limited);
    let mut buf = Vec::new();
    let read = reader.read_until(b'\n', &mut buf)?;
    if read == 0 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::UnexpectedEof,
            "loco closed the socket without a response",
        ));
    }
    if buf.len() > MAX_RESPONSE_BYTES {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "oversized response from loco",
        ));
    }
    #[cfg(feature = "alpha")]
    if !buf.ends_with(b"\n") {
        return Err(std::io::Error::new(
            std::io::ErrorKind::UnexpectedEof,
            "incomplete response from loco",
        ));
    }
    serde_json::from_slice(&buf).map_err(|e| {
        std::io::Error::new(std::io::ErrorKind::InvalidData, format!("bad response json: {e}"))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// Serialises tests that touch process-global environment variables.
    static ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn test_request() -> PamSocketRequest {
        PamSocketRequest {
            user: "root".into(),
            ruser: "jon".into(),
            tty: "/dev/pts/0".into(),
            cwd: "/home/jon".into(),
            command: "sudo id".into(),
            pid: 42,
            process_chain: vec!["bash".into(), "sudo id".into()],
        }
    }

    struct FakeProc {
        root: PathBuf,
    }

    impl FakeProc {
        fn new(tag: &str) -> Self {
            let root = std::env::temp_dir().join(format!(
                "sudoloco-pam-test-{tag}-{}-{}",
                std::process::id(),
                line!()
            ));
            let _ = fs::remove_dir_all(&root);
            fs::create_dir_all(&root).unwrap();
            Self { root }
        }

        /// (pid, stat line, argv)
        fn proc(&self, pid: u32, stat: &str, argv: &[&str]) -> &Self {
            let dir = self.root.join(pid.to_string());
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("stat"), stat).unwrap();
            let mut cmdline = Vec::new();
            for arg in argv {
                cmdline.extend_from_slice(arg.as_bytes());
                cmdline.push(0);
            }
            fs::write(dir.join("cmdline"), &cmdline).unwrap();
            self
        }

        fn self_stat(&self, stat: &str) -> &Self {
            let dir = self.root.join("self");
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("stat"), stat).unwrap();
            self
        }

        fn path(&self) -> &Path {
            &self.root
        }
    }

    impl Drop for FakeProc {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn parses_stat_with_plain_comm() {
        let stat = "15 (sudo) R 12 15 15 0 -1 4194624";
        assert_eq!(parse_stat_ppid(stat), Some(12));
    }

    #[test]
    fn parses_stat_with_spaces_and_parens_in_comm() {
        let stat = "4242 (code --type=shell (helper)) S 3000 4242 4242 0 -1";
        assert_eq!(parse_stat_ppid(stat), Some(3000));
    }

    #[test]
    fn parses_stat_with_empty_comm_and_garbage_tail() {
        let stat = "99 () Z 1 99 99";
        assert_eq!(parse_stat_ppid(stat), Some(1));
    }

    #[test]
    fn rejects_malformed_stat() {
        assert_eq!(parse_stat_ppid(""), None);
        assert_eq!(parse_stat_ppid("no parens here"), None);
        assert_eq!(parse_stat_ppid("(reversed) 7 S"), None);
        assert_eq!(parse_stat_ppid("12 (sudo) S not-a-pid"), None);
    }

    #[test]
    fn cmdline_display_variants() {
        assert_eq!(
            cmdline_to_display(b"/usr/bin/sudo\0id\0"),
            Some("sudo id".to_string())
        );
        assert_eq!(cmdline_to_display(b"-bash\0"), Some("bash".to_string()));
        assert_eq!(cmdline_to_display(b"bash\0"), Some("bash".to_string()));
        assert_eq!(
            cmdline_to_display(b"/opt/antigravity/antigravity\0--flag\0"),
            Some("antigravity --flag".to_string())
        );
        assert_eq!(cmdline_to_display(b"/usr/bin/sudo\0rm\0-rf\0/\0"), Some("sudo rm -rf /".to_string()));
        assert_eq!(cmdline_to_display(&[]), None);
        assert_eq!(cmdline_to_display(b"\0\0\0"), None);
        // trailing NUL only
        assert_eq!(cmdline_to_display(b"bash\0\0"), Some("bash".to_string()));
    }

    #[test]
    fn walks_process_chain_root_first() {
        let fake = FakeProc::new("chain");
        fake.proc(10, "10 (antigravity) S 5 10 10", &["/opt/antigravity/antigravity"]);
        fake.proc(12, "12 (bash) S 10 12 12", &["bash"]);
        fake.proc(15, "15 (sudo) S 12 15 15", &["/usr/bin/sudo", "id"]);
        fake.self_stat("777 (sudoloco-pam) R 15 777 777");

        assert_eq!(read_self_ppid(fake.path()), Some(15));
        assert_eq!(read_cmdline(fake.path(), 15), Some("sudo id".to_string()));

        let chain = walk_process_chain(fake.path(), 15, MAX_CHAIN_ENTRIES);
        assert_eq!(chain, vec!["antigravity", "bash", "sudo id"]);
    }

    #[test]
    fn walk_skips_empty_cmdline_without_breaking_chain() {
        let fake = FakeProc::new("zombie");
        // pid 20 is a kernel thread / zombie with empty cmdline, parent 10.
        fake.proc(10, "10 (antigravity) S 5 10 10", &["antigravity"]);
        fake.proc(12, "12 (bash) S 10 12 12", &["bash"]);
        fake.proc(15, "15 (sudo) S 12 15 15", &["sudo", "id"]);
        fake.proc(20, "20 (kworker) S 10 20 20", &[]);
        // start at 20: its own cmdline is empty, walking continues to 10.
        let chain = walk_process_chain(fake.path(), 20, MAX_CHAIN_ENTRIES);
        assert_eq!(chain, vec!["antigravity"]);
    }

    #[test]
    fn walk_stops_at_init_and_missing_stat() {
        let fake = FakeProc::new("init");
        fake.proc(1, "1 (systemd) S 0 1 1", &["/sbin/init"]);
        fake.proc(15, "15 (sudo) S 1 15 15", &["sudo", "id"]);
        // Parent of sudo is init (pid 1): chain contains only sudo.
        let chain = walk_process_chain(fake.path(), 15, MAX_CHAIN_ENTRIES);
        assert_eq!(chain, vec!["sudo id"]);

        // A broken stat file ends the walk gracefully.
        let fake2 = FakeProc::new("broken");
        fake2.proc(15, "15 (sudo) S 12 15 15", &["sudo", "id"]);
        let chain = walk_process_chain(fake2.path(), 15, MAX_CHAIN_ENTRIES);
        assert_eq!(chain, vec!["sudo id"]);
    }

    #[test]
    fn walk_caps_at_max_entries_keeping_sudo_process() {
        let fake = FakeProc::new("cap");
        // 7 deep ancestry: 50 <- 40 <- 30 <- 20 <- 15 <- 12 <- 10
        fake.proc(10, "10 (term) S 5 10 10", &["antigravity"]);
        fake.proc(12, "12 (sh) S 10 12 12", &["sh"]);
        fake.proc(15, "15 (middle1) S 12 15 15", &["middle1"]);
        fake.proc(20, "20 (middle2) S 15 20 20", &["middle2"]);
        fake.proc(30, "30 (middle3) S 20 30 30", &["middle3"]);
        fake.proc(40, "40 (bash) S 30 40 40", &["bash"]);
        fake.proc(50, "50 (sudo) S 40 50 50", &["sudo", "id"]);

        let chain = walk_process_chain(fake.path(), 50, MAX_CHAIN_ENTRIES);
        assert_eq!(chain.len(), MAX_CHAIN_ENTRIES);
        // The 5 entries closest to sudo win; sudo itself stays last.
        assert_eq!(chain.last().unwrap(), "sudo id");
        assert_eq!(
            chain,
            vec!["middle1", "middle2", "middle3", "bash", "sudo id"]
        );
    }

    #[test]
    fn walk_from_pid_zero_is_empty() {
        let fake = FakeProc::new("zeropid");
        let chain = walk_process_chain(fake.path(), 0, MAX_CHAIN_ENTRIES);
        assert!(chain.is_empty());
    }

    #[test]
    fn build_request_reads_env_and_proc() {
        let _guard = ENV_LOCK.lock().unwrap();
        unsafe {
            std::env::set_var("PAM_USER", "root");
            std::env::set_var("PAM_RUSER", "jon");
            std::env::set_var("PAM_TTY", "/dev/pts/3");
            std::env::set_var("PWD", "/home/jon");
        }
        let fake = FakeProc::new("build");
        fake.proc(10, "10 (antigravity) S 5 10 10", &["antigravity"]);
        fake.proc(12, "12 (bash) S 10 12 12", &["bash"]);
        fake.proc(15, "15 (sudo) S 12 15 15", &["/usr/bin/sudo", "id"]);
        fake.self_stat("777 (sudoloco-pam) R 15 777 777");

        #[cfg(feature = "alpha")]
        for (pid, name) in [(10, "editor"), (12, "bash"), (15, "sudo")] {
            fs::write(fake.path().join(pid.to_string()).join("comm"), format!("{name}\n")).unwrap();
        }
        let req = build_request(fake.path());
        unsafe {
            std::env::remove_var("PAM_USER");
            std::env::remove_var("PAM_RUSER");
            std::env::remove_var("PAM_TTY");
            std::env::remove_var("PWD");
        }

        assert_eq!(req.user, "root");
        assert_eq!(req.ruser, "jon");
        assert_eq!(req.tty, "/dev/pts/3");
        assert_eq!(req.cwd, "/home/jon");
        assert_eq!(req.pid, 15);
        #[cfg(feature = "alpha")]
        let (command, chain) = ("/usr/bin/sudo id", ["editor", "bash", "sudo"]);
        #[cfg(not(feature = "alpha"))]
        let (command, chain) = ("sudo id", ["antigravity", "bash", "sudo id"]);
        assert_eq!(req.command, command);
        assert_eq!(req.process_chain, chain.to_vec());

        // It serialises to the canonical wire format.
        let json = serde_json::to_value(&req).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "user": "root",
                "ruser": "jon",
                "tty": "/dev/pts/3",
                "cwd": "/home/jon",
                "command": command,
                "pid": 15,
                "process_chain": chain,
            })
        );
    }

    #[test]
    fn build_request_defaults_when_env_missing() {
        let _guard = ENV_LOCK.lock().unwrap();
        unsafe {
            std::env::remove_var("PAM_USER");
            std::env::remove_var("PAM_RUSER");
            std::env::remove_var("PAM_TTY");
            std::env::remove_var("PWD");
        }
        let fake = FakeProc::new("defaults");
        // No self stat readable: pid falls back to 0 and the chain is empty.
        let req = build_request(fake.path());
        assert_eq!(req.user, "");
        assert_eq!(req.ruser, "");
        assert_eq!(req.tty, "");
        assert_eq!(req.pid, 0);
        assert_eq!(req.command, "");
        assert!(req.process_chain.is_empty());
    }

    // ---- socket client round trips ----

    fn temp_socket(tag: &str) -> String {
        std::env::temp_dir()
            .join(format!(
                "sudoloco-pam-sock-{tag}-{}-{}",
                std::process::id(),
                line!()
            ))
            .to_string_lossy()
            .into_owned()
    }

    #[cfg(feature = "alpha")]
    #[test]
    fn alpha_requires_a_complete_response_line() {
        let mut frame = br#"{"approved":true,"reason":"approved"}"#.to_vec();
        assert_eq!(read_response(frame.as_slice()).unwrap_err().kind(), std::io::ErrorKind::UnexpectedEof);
        frame.push(b'\n');
        assert!(read_response(frame.as_slice()).unwrap().approved);
        // Corrupt the reason, leaving the approved flag and field names intact.
        let index = frame.iter().rposition(|&b| b == b'o').unwrap();
        frame[index] = 0xff;
        assert!(read_response(frame.as_slice()).is_err());

        let input = vec![b' '; MAX_RESPONSE_BYTES * 2];
        let mut bytes = input.as_slice();
        assert_eq!(read_response(&mut bytes).unwrap_err().kind(), std::io::ErrorKind::InvalidData);
        assert_eq!(bytes.len(), MAX_RESPONSE_BYTES - 1);
    }

    #[test]
    fn socket_round_trip_approved() {
        let path = temp_socket("approve");
        let listener = std::os::unix::net::UnixListener::bind(&path).unwrap();
        let server = std::thread::spawn(move || {
            let (mut conn, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(conn.try_clone().unwrap());
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            let req: PamSocketRequest = serde_json::from_str(line.trim()).unwrap();
            assert_eq!(req.command, "sudo id");
            conn.write_all(br#"{"approved":true,"reason":"approved"}"#)
                .unwrap();
            conn.write_all(b"\n").unwrap();
        });

        let req = PamSocketRequest {
            user: "root".into(),
            ruser: "jon".into(),
            tty: "/dev/pts/0".into(),
            cwd: "/home/jon".into(),
            command: "sudo id".into(),
            pid: 42,
            process_chain: vec!["bash".into(), "sudo id".into()],
        };
        let resp = send_request(&path, &req, Duration::from_secs(5)).unwrap();
        server.join().unwrap();
        assert!(resp.approved);
        assert_eq!(resp.reason, "approved");
    }

    #[test]
    fn socket_round_trip_denied() {
        let path = temp_socket("deny");
        let listener = std::os::unix::net::UnixListener::bind(&path).unwrap();
        let server = std::thread::spawn(move || {
            let (mut conn, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(conn.try_clone().unwrap());
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            conn.write_all(br#"{"approved":false,"reason":"timeout"}"#)
                .unwrap();
            conn.write_all(b"\n").unwrap();
        });

        let resp = send_request(&path, &test_request(), Duration::from_secs(5))
            .unwrap();
        server.join().unwrap();
        assert!(!resp.approved);
        assert_eq!(resp.reason, "timeout");
    }

    #[test]
    fn socket_missing_daemon_is_clean_error() {
        let path = temp_socket("absent");
        let err = send_request(&path, &test_request(), Duration::from_secs(5))
            .unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::NotFound);
    }

    #[test]
    fn socket_malformed_response_is_error() {
        let path = temp_socket("garbage");
        let listener = std::os::unix::net::UnixListener::bind(&path).unwrap();
        let server = std::thread::spawn(move || {
            let (mut conn, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(conn.try_clone().unwrap());
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            conn.write_all(b"this is not json\n").unwrap();
        });
        let err = send_request(&path, &test_request(), Duration::from_secs(5))
            .unwrap_err();
        server.join().unwrap();
        assert_eq!(err.kind(), std::io::ErrorKind::InvalidData);
    }

    #[test]
    fn socket_eof_without_response_is_error() {
        let path = temp_socket("eof");
        let listener = std::os::unix::net::UnixListener::bind(&path).unwrap();
        let server = std::thread::spawn(move || {
            let (conn, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(conn.try_clone().unwrap());
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            // closes without responding
        });
        let err = send_request(&path, &test_request(), Duration::from_secs(5))
            .unwrap_err();
        server.join().unwrap();
        assert_eq!(err.kind(), std::io::ErrorKind::UnexpectedEof);
    }

    #[test]
    fn socket_timeout_expires_instead_of_hanging() {
        let path = temp_socket("hang");
        let listener = std::os::unix::net::UnixListener::bind(&path).unwrap();
        let server = std::thread::spawn(move || {
            let (conn, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(conn);
            let mut line = String::new();
            let _ = reader.read_line(&mut line); // keep the connection open, never reply
            std::thread::sleep(Duration::from_millis(400));
        });
        let started = std::time::Instant::now();
        let err = send_request(
            &path,
            &test_request(),
            Duration::from_millis(150),
        )
        .unwrap_err();
        server.join().unwrap();
        assert!(started.elapsed() < Duration::from_secs(2));
        assert_eq!(err.kind(), std::io::ErrorKind::WouldBlock);
    }
}
