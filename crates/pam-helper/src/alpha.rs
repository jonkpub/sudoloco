//! Review the observed sudo arguments, never arguments from its ancestors.
//! These fields help the person reviewing the request; they do not establish
//! which executable sudo will run or which account it will run as.
use std::fs::File;
use std::io::Read;
use std::path::Path;
use sudoloco_protocol::{ALPHA_COMMAND_BYTES, PamSocketRequest};

pub(super) fn auth_service(service: &str, phase: &str) -> bool {
    service == "sudo" && phase == "auth"
}

pub(super) fn command(root: &Path, pid: u32) -> Option<String> {
    let mut raw = Vec::new();
    File::open(root.join(pid.to_string()).join("cmdline")).ok()?
        .take(ALPHA_COMMAND_BYTES as u64 + 2)
        .read_to_end(&mut raw).ok()?;
    display(&raw)
}

fn display(raw: &[u8]) -> Option<String> {
    // Preserve argument boundaries (including empty arguments) and the full
    // argv[0]. Never turn a partial read or lossy conversion into a prompt.
    let raw = raw.strip_suffix(&[0])?;
    if raw.len() > ALPHA_COMMAND_BYTES || raw.is_empty() || raw[0] == 0 {
        return None;
    }
    let args = std::str::from_utf8(raw).ok()?;
    let mut out = String::new();
    for (i, arg) in args.split('\0').enumerate() {
        if i == 0 && arg.trim().is_empty() {
            return None;
        }
        if i != 0 {
            out.push(' ');
        }
        if !arg.is_empty() && arg.bytes().all(|c| c.is_ascii_alphanumeric() || b"-_./:=+,".contains(&c)) {
            out.push_str(arg);
        } else {
            out.push_str(&serde_json::to_string(arg).ok()?);
        }
        if out.len() > ALPHA_COMMAND_BYTES {
            return None;
        }
    }
    Some(out)
}

pub(super) fn directory(path: String) -> String {
    if PamSocketRequest::alpha_directory(&path) {
        path
    } else {
        String::new()
    }
}

pub(super) fn process_name(root: &Path, pid: u32) -> Option<String> {
    let comm = std::fs::read_to_string(root.join(pid.to_string()).join("comm")).ok()?;
    let name = comm.strip_suffix('\n').unwrap_or(&comm);
    PamSocketRequest::alpha_name(name).then(|| name.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn alpha_only_handles_the_sudo_auth_phase() {
        assert!(auth_service("sudo", "auth"));
        for (service, phase) in [("login", "auth"), ("sudo", "account"), ("", "")] {
            assert!(!auth_service(service, phase));
        }
    }

    #[test]
    fn alpha_omits_unusable_directories() {
        assert_eq!(directory("/home/alice".into()), "/home/alice");
        assert_eq!(directory("relative".into()), "");
        assert_eq!(directory("/line\nbreak".into()), "");
        assert_eq!(directory("/".repeat(257)), "");
    }

    #[test]
    fn alpha_preserves_argument_boundaries_or_omits_the_command() {
        assert_eq!(display(b"/usr/bin/sudo\0-k\0/usr/bin/id\0-u\0").as_deref(),
                   Some("/usr/bin/sudo -k /usr/bin/id -u"));
        assert_eq!(display(b"sudo\0two words\0\0line\nbreak\0a\"b\0").as_deref(),
                   Some(r#"sudo "two words" "" "line\nbreak" "a\"b""#));
        for bad in [b"".as_slice(), b"sudo\0partial", b"\0id\0", b" \0", b"sudo\0\xff\0"] {
            assert_eq!(display(bad), None);
        }
        let mut long = vec![b'a'; ALPHA_COMMAND_BYTES];
        long.push(0);
        assert!(display(&long).is_some());
        long.insert(0, b'a');
        assert!(display(&long).is_none());
    }
}
