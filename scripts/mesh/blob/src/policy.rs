//! A fresh, host-function-free evaluator for each authenticated blob connection.
//! The launcher controls grant issuance and replay. The adapter still checks
//! the peer, the full GET request and the receipt independently of this policy.
use anyhow::{Result, ensure};
use iroh::EndpointId;
use iroh_blobs::Hash;
use psychoscript::{Limits, Runtime};
use serde_json::{Value, json};
use std::time::{Duration, Instant};

const POLICY: &str = include_str!("policy.psy");

fn evaluate(script: &str, context: &Value) -> Result<()> {
    let runtime = Runtime::make().limits(Limits {
        timeout_ms: Some(100),
        max_steps: Some(10_000),
        max_source_bytes: Some(8_192),
        max_heap_bytes: Some(4 * 1024 * 1024),
        max_output_bytes: Some(256),
        max_value_depth: Some(4),
        ..Limits::default()
    });
    let program = format!("const ctx = {context};\n{script}");
    let answer = runtime
        .execute(program.as_str())
        .json()
        .map_err(|_| anyhow::anyhow!("blob policy evaluation failed"))?;
    ensure!(answer.as_str() == Some("allow"), "blob policy denied");
    Ok(())
}

pub(super) fn authorize(
    role: &str,
    grant: &Value,
    local: EndpointId,
    remote: EndpointId,
    hash: Hash,
    bytes: u64,
    now_ms: u64,
) -> Result<()> {
    let start = Instant::now();
    let ttl = grant["expires_ms"]
        .as_u64()
        .unwrap_or(0)
        .saturating_sub(now_ms);
    ensure!(
        matches!(role, "source" | "destination") && local != remote,
        "invalid role or peer"
    );
    ensure!(
        (1..=120_000).contains(&ttl) && (1..=crate::LIMIT).contains(&bytes),
        "invalid transfer limits"
    );
    // Bound all values before putting them into the VM. Do not interpolate
    // paths, terminal data or arbitrary fields supplied by the coordinator.
    ensure!(
        grant["transfer_id"]
            .as_str()
            .is_some_and(|id| (1..=128).contains(&id.len())
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))),
        "invalid transfer ID"
    );
    for key in ["source", "destination", "blake3"] {
        ensure!(
            grant[key].as_str().is_some_and(|s| s.len() == 64
                && s.bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())),
            "invalid endpoint or hash"
        );
    }
    ensure!(grant["size"].as_u64() == Some(bytes), "invalid grant size");
    let context = json!({
        "operation": "blob.get", "role": role, "local": local.to_string(),
        "remote": remote.to_string(), "ttlMs": ttl, "bytes": bytes,
        "byteLimit": crate::LIMIT, "hash": hash.to_hex(),
        "grant": {
            "transfer_id": grant["transfer_id"], "source": grant["source"],
            "destination": grant["destination"], "blake3": grant["blake3"], "size": bytes
        }
    });
    evaluate(POLICY, &context)?;
    ensure!(
        start.elapsed() < Duration::from_millis(ttl),
        "grant expired during policy check"
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use iroh::SecretKey;

    #[test]
    fn both_roles_require_direction_and_content() {
        let src = SecretKey::generate().public();
        let dst = SecretKey::generate().public();
        let other = SecretKey::generate().public();
        let hash = Hash::new(b"demo");
        let mut grant = json!({
            "source": src.to_string(), "destination": dst.to_string(), "blake3": hash.to_hex(),
            "size": 4, "expires_ms": 91_000, "transfer_id": "test-1"
        });
        for (role, local, remote) in [("source", src, dst), ("destination", dst, src)] {
            authorize(role, &grant, local, remote, hash, 4, 1000).unwrap();
            assert!(authorize(role, &grant, remote, local, hash, 4, 1000).is_err());
            assert!(authorize(role, &grant, local, other, hash, 4, 1000).is_err());
            assert!(authorize(role, &grant, local, remote, Hash::new(b"swap"), 4, 1000).is_err());
            assert!(authorize(role, &grant, local, remote, hash, 3, 1000).is_err());
            assert!(authorize(role, &grant, local, remote, hash, 4, 91_000).is_err());
            // The VM narrows the host's 120-second ceiling to 90 seconds.
            assert!(authorize(role, &grant, local, remote, hash, 4, 999).is_err());
        }
        grant["transfer_id"] = json!("");
        assert!(authorize("source", &grant, src, dst, hash, 4, 1000).is_err());
    }

    #[test]
    fn runtime_failures_and_ambiguous_results_are_not_grants() {
        for script in [
            "",
            "return (",
            "return true;",
            "return 'ALLOW';",
            "return ['allow'];",
            "while (true) {}",
        ] {
            assert!(evaluate(script, &json!({})).is_err());
        }
    }
}
