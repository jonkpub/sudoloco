//! WebAuthn assertion verification (ES256 / P-256 / SHA-256), done locally.
//!
//! The daemon never trusts the Worker for approvals: an `ApproveWebAuthn`
//! message is only honoured when, for the exact pending request's challenge:
//!
//! 1. `authenticator_data.rp_id_hash == SHA256(rp_id)` and the UP **and** UV
//!    flags are set (Face ID / Touch ID counts as user verification),
//! 2. `client_data_json` is `{"type":"webauthn.get", challenge:<the request's
//!    challenge>, origin:<expected>}` — this binds the approval to this very
//!    sudo prompt and blocks replay of any earlier assertion,
//! 3. the credential id matches the passkey enrolled for that pinned peer,
//! 4. the ES256 signature (DER or raw r||s) verifies against the enrolled
//!    passkey public key over `authenticator_data || SHA256(client_data_json)`.
//!
//! Enrolled passkey public keys may be supplied either as the raw 64-byte
//! `x||y` point or as a COSE CBOR EC2/P-256 key (what WebAuthn attestation
//! actually produces); both are normalised here.

use anyhow::{anyhow, bail};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use p256::ecdsa::signature::Verifier;
use p256::ecdsa::{Signature, VerifyingKey};
use sha2::{Digest, Sha256};
use sudoloco_protocol::IrohMessage;

pub const FLAG_UP: u8 = 0x01; // user present
pub const FLAG_UV: u8 = 0x04; // user verified (biometric / PIN)

/// Parsed `authenticator_data` (the first 37 bytes; extensions are ignored).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthenticatorData {
    pub rp_id_hash: [u8; 32],
    pub flags: u8,
    pub sign_count: u32,
}

impl AuthenticatorData {
    pub fn parse(bytes: &[u8]) -> anyhow::Result<AuthenticatorData> {
        if bytes.len() < 37 {
            bail!("authenticator_data too short ({} bytes)", bytes.len());
        }
        let mut rp_id_hash = [0u8; 32];
        rp_id_hash.copy_from_slice(&bytes[..32]);
        Ok(AuthenticatorData {
            rp_id_hash,
            flags: bytes[32],
            sign_count: u32::from_be_bytes([bytes[33], bytes[34], bytes[35], bytes[36]]),
        })
    }

    pub fn user_present(&self) -> bool {
        self.flags & FLAG_UP != 0
    }

    pub fn user_verified(&self) -> bool {
        self.flags & FLAG_UV != 0
    }
}

/// The parts of `client_data_json` the daemon checks.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClientData {
    pub ty: String,
    pub challenge_raw: Vec<u8>,
    pub origin: String,
}

pub fn parse_client_data(json: &[u8]) -> anyhow::Result<ClientData> {
    let value: serde_json::Value =
        serde_json::from_slice(json).map_err(|e| anyhow!("client_data_json: {e}"))?;
    let ty = value
        .get("type")
        .and_then(|v| v.as_str())
        .ok_or_else(|| anyhow!("client_data_json missing \"type\""))?
        .to_string();
    let challenge = value
        .get("challenge")
        .and_then(|v| v.as_str())
        .ok_or_else(|| anyhow!("client_data_json missing \"challenge\""))?;
    let origin = value
        .get("origin")
        .and_then(|v| v.as_str())
        .ok_or_else(|| anyhow!("client_data_json missing \"origin\""))?
        .to_string();
    if value.get("crossOrigin").and_then(|v| v.as_bool()) == Some(true) {
        bail!("cross-origin WebAuthn assertions are not permitted");
    }
    Ok(ClientData {
        ty,
        challenge_raw: b64url_decode(challenge)?,
        origin,
    })
}

/// Lenient base64url (with or without padding) decoder; also accepts standard
/// base64 so both browser encodings verify.
pub fn b64url_decode(input: &str) -> anyhow::Result<Vec<u8>> {
    use base64::engine::general_purpose::STANDARD_NO_PAD as B64_NO_PAD;
    let trimmed = input.trim().trim_end_matches('=');
    let mut normalized = String::with_capacity(trimmed.len());
    for ch in trimmed.chars() {
        match ch {
            '-' => normalized.push('+'),
            '_' => normalized.push('/'),
            c => normalized.push(c),
        }
    }
    B64_NO_PAD
        .decode(normalized)
        .map_err(|e| anyhow!("bad base64url: {e}"))
}

/// Normalise an enrolled passkey public key (raw `x||y` or COSE CBOR) into a
/// P-256 verifying key.
pub fn parse_passkey_pubkey(b64_str: &str) -> anyhow::Result<VerifyingKey> {
    let raw = B64
        .decode(b64_str.trim())
        .map_err(|e| anyhow!("passkey pubkey base64: {e}"))?;
    match raw.len() {
        64 => {
            let mut sec1 = [0u8; 65];
            sec1[0] = 0x04;
            sec1[1..33].copy_from_slice(&raw[..32]);
            sec1[33..65].copy_from_slice(&raw[32..]);
            VerifyingKey::from_sec1_bytes(&sec1).map_err(|e| anyhow!("passkey pubkey: {e}"))
        }
        len if len >= 40 => {
            let (x, y) = parse_cose_p256(&raw)?;
            let mut sec1 = [0u8; 65];
            sec1[0] = 0x04;
            sec1[1..33].copy_from_slice(&x);
            sec1[33..65].copy_from_slice(&y);
            VerifyingKey::from_sec1_bytes(&sec1).map_err(|e| anyhow!("passkey pubkey: {e}"))
        }
        other => bail!("passkey pubkey has unsupported length {other}"),
    }
}

/// Inputs to `verify_assertion`.
pub struct AssertionChecks<'a> {
    pub pubkey: &'a VerifyingKey,
    /// WebAuthn Relying Party id (`rp_id_hash` must be SHA256 of this).
    pub rp_id: &'a str,
    /// The raw challenge bytes generated for THIS pending sudo request.
    pub expected_challenge: &'a [u8],
    /// Exact origin required; `None` accepts any https origin (dev mode).
    pub expected_origin: Option<&'a str>,
    /// Credential id enrolled for the approving peer, if any.
    pub expected_cred_id: Option<&'a str>,
    /// Credential id presented in the assertion.
    pub credential_id: &'a str,
    pub authenticator_data: &'a [u8],
    pub client_data_json: &'a [u8],
    pub signature: &'a [u8],
}

/// Verify a WebAuthn assertion end-to-end. Returns `Ok(())` only when every
/// binding check passes.
pub fn verify_assertion(c: &AssertionChecks<'_>) -> anyhow::Result<()> {
    let auth = AuthenticatorData::parse(c.authenticator_data)?;
    let expected_rp_hash = Sha256::digest(c.rp_id.as_bytes());
    if auth.rp_id_hash != expected_rp_hash[..] {
        bail!("rp_id hash mismatch");
    }
    if !auth.user_present() {
        bail!("user-present flag not set");
    }
    if !auth.user_verified() {
        bail!("user-verified flag not set (biometric/PIN required)");
    }
    if let Some(expected) = c.expected_cred_id
        && !crate::constant_time_eq(expected.as_bytes(), c.credential_id.as_bytes())
    {
        bail!("credential id does not match enrolled passkey");
    }
    let client = parse_client_data(c.client_data_json)?;
    if client.ty != "webauthn.get" {
        bail!("client_data type is {:?}, expected \"webauthn.get\"", client.ty);
    }
    if !crate::constant_time_eq(&client.challenge_raw, c.expected_challenge) {
        bail!("challenge does not match this request (possible replay)");
    }
    let origin_ok = match c.expected_origin {
        Some(expected) => client.origin == expected,
        None => is_allowed_fallback_origin(&client.origin),
    };
    if !origin_ok {
        bail!("unexpected origin {:?}", client.origin);
    }

    let message: Vec<u8> = c
        .authenticator_data
        .iter()
        .chain(Sha256::digest(c.client_data_json).iter())
        .copied()
        .collect();
    let signature = parse_signature(c.signature)?;
    c.pubkey
        .verify(&message, &signature)
        .map_err(|_| anyhow!("ES256 signature verification failed"))
}

fn is_allowed_fallback_origin(origin: &str) -> bool {
    if let Some(rest) = origin.strip_prefix("https://") {
        return !rest.is_empty() && !rest.contains('/') && !rest.contains('?') && !rest.contains('#');
    }
    if let Some(rest) = origin.strip_prefix("http://") {
        if rest == "localhost" || rest == "127.0.0.1" {
            return true;
        }
        if let Some(port) = rest
            .strip_prefix("localhost:")
            .or_else(|| rest.strip_prefix("127.0.0.1:"))
        {
            return !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit());
        }
    }
    false
}

fn parse_signature(bytes: &[u8]) -> anyhow::Result<Signature> {
    if bytes.len() == 64 {
        Signature::from_slice(bytes).map_err(|e| anyhow!("raw signature: {e}"))
    } else {
        Signature::from_der(bytes).map_err(|e| anyhow!("DER signature: {e}"))
    }
}

// ---- Minimal CBOR (just enough for COSE EC2 P-256 keys) ----

const MAX_CBOR_DEPTH: usize = 4;
const MAX_CBOR_ENTRIES: u64 = 16;

#[derive(Debug, Clone)]
enum Cbor {
    Uint(u64),
    NegInt(u64),
    Bytes(Vec<u8>),
    Map(Vec<(Cbor, Cbor)>),
}

fn cbor_read(data: &[u8]) -> anyhow::Result<(Cbor, &[u8])> {
    cbor_read_depth(data, 0)
}

fn cbor_read_depth(data: &[u8], depth: usize) -> anyhow::Result<(Cbor, &[u8])> {
    if depth > MAX_CBOR_DEPTH {
        bail!("cbor: nesting depth exceeds {MAX_CBOR_DEPTH}");
    }
    if data.is_empty() {
        bail!("cbor: unexpected end of input");
    }
    let initial = data[0];
    let major = initial >> 5;
    let info = initial & 0x1f;
    let (value, rest) = match info {
        0..=23 => (u64::from(info), &data[1..]),
        24 => {
            if data.len() < 2 {
                bail!("cbor: truncated uint8");
            }
            (u64::from(data[1]), &data[2..])
        }
        25 => {
            if data.len() < 3 {
                bail!("cbor: truncated uint16");
            }
            (u16::from_be_bytes([data[1], data[2]]) as u64, &data[3..])
        }
        26 => {
            if data.len() < 5 {
                bail!("cbor: truncated uint32");
            }
            (
                u32::from_be_bytes([data[1], data[2], data[3], data[4]]) as u64,
                &data[5..],
            )
        }
        _ => bail!("cbor: unsupported additional info {info}"),
    };
    Ok(match major {
        0 => (Cbor::Uint(value), rest),
        1 => (Cbor::NegInt(value), rest),
        2 => {
            let len = value as usize;
            if rest.len() < len {
                bail!("cbor: truncated byte string");
            }
            (Cbor::Bytes(rest[..len].to_vec()), &rest[len..])
        }
        5 => {
            if value > MAX_CBOR_ENTRIES {
                bail!("cbor: map entry count {value} exceeds {MAX_CBOR_ENTRIES}");
            }
            let mut rest = rest;
            let mut entries = Vec::with_capacity(value as usize);
            for _ in 0..value {
                let (key, tail) = cbor_read_depth(rest, depth + 1)?;
                let (val, tail) = cbor_read_depth(tail, depth + 1)?;
                entries.push((key, val));
                rest = tail;
            }
            (Cbor::Map(entries), rest)
        }
        other => bail!("cbor: unsupported major type {other}"),
    })
}

/// Extract (x, y) from a COSE EC2 P-256 key:
/// `{1: 2 (EC2), 3: -7 (ES256), -1: 1 (P-256), -2: x, -3: y}`.
fn parse_cose_p256(bytes: &[u8]) -> anyhow::Result<([u8; 32], [u8; 32])> {
    let (root, rest) = cbor_read(bytes)?;
    if !rest.is_empty() {
        bail!("cbor: trailing bytes after COSE key");
    }
    let Cbor::Map(entries) = root else {
        bail!("cbor: COSE key must be a map");
    };
    let key = |needle_major: u8, needle_value: u64| -> Option<&Cbor> {
        entries.iter().find_map(|(k, v)| match k {
            Cbor::Uint(u) if needle_major == 0 && *u == needle_value => Some(v),
            Cbor::NegInt(u) if needle_major == 1 && *u == needle_value => Some(v),
            _ => None,
        })
    };

    let kty = key(0, 1).and_then(|v| match v {
        Cbor::Uint(2) => Some(()),
        _ => None,
    });
    if kty.is_none() {
        bail!("cose: not an EC2 key");
    }
    // alg (3) must be ES256 (-7, encoded in CBOR NegInt as 6 since -1 - 6 = -7).
    match key(0, 3) {
        Some(Cbor::NegInt(6)) => {}
        _ => bail!("cose: algorithm is not ES256 (-7)"),
    }
    // crv -1 must be P-256 (1)
    match key(1, 0) {
        Some(Cbor::Uint(1)) => {}
        _ => bail!("cose: curve is not P-256"),
    }
    let x = match key(1, 1) {
        Some(Cbor::Bytes(b)) if b.len() == 32 => {
            let mut arr = [0u8; 32];
            arr.copy_from_slice(b);
            arr
        }
        _ => bail!("cose: missing or invalid x coordinate"),
    };
    let y = match key(1, 2) {
        Some(Cbor::Bytes(b)) if b.len() == 32 => {
            let mut arr = [0u8; 32];
            arr.copy_from_slice(b);
            arr
        }
        _ => bail!("cose: missing or invalid y coordinate"),
    };
    Ok((x, y))
}

pub type DecodedAssertionFields<'a> = (&'a str, Vec<u8>, Vec<u8>, Vec<u8>);

/// Convenience: decode the three base64 fields of an `ApproveWebAuthn` or
/// `VaultUnlock` message.
pub fn decode_assertion_fields(
    msg: &IrohMessage,
) -> anyhow::Result<DecodedAssertionFields<'_>> {
    let (credential_id, authenticator_data_b64, client_data_json_b64, signature_b64) = match msg {
        IrohMessage::ApproveWebAuthn {
            credential_id,
            authenticator_data_b64,
            client_data_json_b64,
            signature_b64,
            ..
        }
        | IrohMessage::VaultUnlock {
            credential_id,
            authenticator_data_b64,
            client_data_json_b64,
            signature_b64,
        }
        | IrohMessage::SecretReleaseApprove {
            credential_id,
            authenticator_data_b64,
            client_data_json_b64,
            signature_b64,
            ..
        } => (
            credential_id,
            authenticator_data_b64,
            client_data_json_b64,
            signature_b64,
        ),
        _ => bail!("not a WebAuthn assertion message"),
    };
    let auth = B64
        .decode(authenticator_data_b64)
        .map_err(|e| anyhow!("authenticator_data base64: {e}"))?;
    let client = B64
        .decode(client_data_json_b64)
        .map_err(|e| anyhow!("client_data_json base64: {e}"))?;
    let sig = B64
        .decode(signature_b64)
        .map_err(|e| anyhow!("signature base64: {e}"))?;
    Ok((credential_id.as_str(), auth, client, sig))
}

#[cfg(test)]
mod tests {
    use super::*;
    use p256::ecdsa::signature::Signer;
    use p256::ecdsa::SigningKey;

    const RP_ID: &str = "sudoloco.example.workers.dev";
    const ORIGIN: &str = "https://sudoloco.example.workers.dev";

    #[cfg(feature = "alpha")]
    #[test]
    #[ignore = "scripts/alpha-browser/check.cjs supplies disposable virtual authenticator outputs"]
    fn alpha_verifies_browser_assertions() -> anyhow::Result<()> {
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Sample {
            challenge: String,
            public_key_b64: String,
            credential_id: String,
            proof: Proof,
        }
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Proof {
            credential_id: String,
            authenticator_data: String,
            #[serde(rename = "clientDataJSON")]
            client_data_json: String,
            signature: String,
        }
        let file = std::env::var_os("SUDOLOCO_ALPHA_ASSERTIONS").expect("missing browser fixture");
        let samples: [Sample; 2] = serde_json::from_slice(&std::fs::read(file)?)?;
        for sample in samples {
            let proof = sample.proof;
            let msg = IrohMessage::ApproveWebAuthn {
                request_id: "fixture".into(),
                message: None,
                credential_id: proof.credential_id,
                authenticator_data_b64: proof.authenticator_data,
                client_data_json_b64: proof.client_data_json,
                signature_b64: proof.signature,
            };
            let (credential_id, auth, client, sig) = decode_assertion_fields(&msg)?;
            let challenge = B64.decode(sample.challenge)?;
            assert_eq!(challenge.len(), 32);
            let key = parse_passkey_pubkey(&sample.public_key_b64)?;
            let mut checks = AssertionChecks {
                pubkey: &key,
                rp_id: "phone.example.org",
                expected_challenge: &challenge,
                expected_origin: Some("https://phone.example.org"),
                expected_cred_id: Some(&sample.credential_id),
                credential_id,
                authenticator_data: &auth,
                client_data_json: &client,
                signature: &sig,
            };
            verify_assertion(&checks)?;
            // A valid assertion belongs only to this prompt and origin.
            let another = [0u8; 32];
            checks.expected_challenge = &another;
            assert!(verify_assertion(&checks).is_err());
            checks.expected_challenge = &challenge;
            checks.expected_origin = Some("https://another.example.org");
            assert!(verify_assertion(&checks).is_err());
        }
        Ok(())
    }

    fn b64url_encode_nopad(bytes: &[u8]) -> String {
        let s = B64.encode(bytes);
        s.trim_end_matches('=')
            .replace('+', "-")
            .replace('/', "_")
    }

    fn make_auth_data(rp_id: &str, flags: u8, sign_count: u32) -> Vec<u8> {
        let mut data = Sha256::digest(rp_id.as_bytes()).to_vec();
        data.push(flags);
        data.extend_from_slice(&sign_count.to_be_bytes());
        data
    }

    fn make_client_data(challenge: &[u8], ty: &str, origin: &str) -> Vec<u8> {
        serde_json::json!({
            "type": ty,
            "challenge": b64url_encode_nopad(challenge),
            "origin": origin,
            "crossOrigin": false,
        })
        .to_string()
        .into_bytes()
    }

    struct Fixture {
        key: SigningKey,
        challenge: [u8; 32],
        auth_data: Vec<u8>,
        client_data: Vec<u8>,
        signature_der: Vec<u8>,
    }

    impl Fixture {
        fn new() -> Fixture {
            let key = SigningKey::from_slice(&[7u8; 32]).unwrap();
            let mut challenge = [0u8; 32];
            rand_bytes(&mut challenge);
            let auth_data = make_auth_data(RP_ID, FLAG_UP | FLAG_UV, 42);
            let client_data = make_client_data(&challenge, "webauthn.get", ORIGIN);
            let message: Vec<u8> = auth_data
                .iter()
                .chain(Sha256::digest(&client_data).iter())
                .copied()
                .collect();
            let sig: Signature = key.sign(&message);
            Fixture {
                key,
                challenge,
                auth_data,
                client_data,
                signature_der: sig.to_der().as_bytes().to_vec(),
            }
        }

        fn checks<'a>(&'a self, pubkey: &'a VerifyingKey) -> AssertionChecks<'a> {
            AssertionChecks {
                pubkey,
                rp_id: RP_ID,
                expected_challenge: &self.challenge,
                expected_origin: Some(ORIGIN),
                expected_cred_id: Some("cred-1"),
                credential_id: "cred-1",
                authenticator_data: &self.auth_data,
                client_data_json: &self.client_data,
                signature: &self.signature_der,
            }
        }
    }

    fn rand_bytes(buf: &mut [u8]) {
        use rand::Rng;
        rand::thread_rng().fill(buf);
    }

    #[test]
    fn authenticator_data_parses_flags_and_counter() {
        let data = make_auth_data(RP_ID, FLAG_UP | FLAG_UV, 0x0102_0304);
        let parsed = AuthenticatorData::parse(&data).unwrap();
        assert_eq!(&parsed.rp_id_hash[..], Sha256::digest(RP_ID.as_bytes()).as_slice());
        assert_eq!(parsed.sign_count, 0x0102_0304);
        assert!(parsed.user_present());
        assert!(parsed.user_verified());

        let short = AuthenticatorData::parse(&data[..36]);
        assert!(short.is_err());
    }

    #[test]
    fn valid_assertion_from_der_signature_verifies() {
        let f = Fixture::new();
        let vk = *f.key.verifying_key();
        verify_assertion(&f.checks(&vk)).unwrap();
    }

    #[test]
    fn valid_assertion_from_raw_r_s_signature_verifies() {
        let f = Fixture::new();
        let message: Vec<u8> = f
            .auth_data
            .iter()
            .chain(Sha256::digest(&f.client_data).iter())
            .copied()
            .collect();
        let raw: Signature = f.key.sign(&message);
        let raw_sig = raw.to_bytes().to_vec(); // 64-byte r||s
        let vk = *f.key.verifying_key();
        let checks = AssertionChecks {
            signature: &raw_sig,
            ..f.checks(&vk)
        };
        verify_assertion(&checks).unwrap();
    }

    #[test]
    fn challenge_binding_rejects_a_different_challenge() {
        let f = Fixture::new();
        let vk = *f.key.verifying_key();
        let mut other = [0u8; 32];
        rand_bytes(&mut other);
        let checks = AssertionChecks {
            expected_challenge: &other,
            ..f.checks(&vk)
        };
        let err = verify_assertion(&checks).unwrap_err().to_string();
        assert!(err.contains("challenge"), "{err}");
    }

    #[test]
    fn replayed_assertion_from_old_challenge_fails_after_rotation() {
        // Two consecutive requests get different challenges; the first
        // assertion cannot approve the second request.
        let f1 = Fixture::new();
        let mut f2_challenge = [0u8; 32];
        rand_bytes(&mut f2_challenge);
        let vk = *f1.key.verifying_key();
        let checks = AssertionChecks {
            expected_challenge: &f2_challenge,
            ..f1.checks(&vk)
        };
        assert!(verify_assertion(&checks).is_err());
    }

    #[test]
    fn wrong_rp_id_is_rejected() {
        let f = Fixture::new();
        let vk = *f.key.verifying_key();
        let checks = AssertionChecks {
            rp_id: "other-rp.example.com",
            ..f.checks(&vk)
        };
        let err = verify_assertion(&checks).unwrap_err().to_string();
        assert!(err.contains("rp_id"), "{err}");
    }

    #[test]
    fn missing_user_verified_flag_is_rejected() {
        let f = Fixture::new();
        let mut auth = f.auth_data.clone();
        auth[32] = FLAG_UP; // UP but no UV
        let vk = *f.key.verifying_key();
        let checks = AssertionChecks {
            authenticator_data: &auth,
            ..f.checks(&vk)
        };
        let err = verify_assertion(&checks).unwrap_err().to_string();
        assert!(err.contains("user-verified"), "{err}");
    }

    #[test]
    fn missing_user_present_flag_is_rejected() {
        let f = Fixture::new();
        let mut auth = f.auth_data.clone();
        auth[32] = FLAG_UV;
        let vk = *f.key.verifying_key();
        let checks = AssertionChecks {
            authenticator_data: &auth,
            ..f.checks(&vk)
        };
        assert!(verify_assertion(&checks).unwrap_err().to_string().contains("user-present"));
    }

    #[test]
    fn wrong_credential_id_is_rejected() {
        let f = Fixture::new();
        let vk = *f.key.verifying_key();
        let checks = AssertionChecks {
            credential_id: "cred-OTHER",
            ..f.checks(&vk)
        };
        let err = verify_assertion(&checks).unwrap_err().to_string();
        assert!(err.contains("credential"), "{err}");
    }

    #[test]
    fn tampered_signature_is_rejected() {
        let f = Fixture::new();
        let mut sig = f.signature_der.clone();
        let last = sig.len() - 1;
        sig[last] ^= 0xff;
        let vk = *f.key.verifying_key();
        let checks = AssertionChecks {
            signature: &sig,
            ..f.checks(&vk)
        };
        assert!(verify_assertion(&checks).is_err());
    }

    #[test]
    fn signature_from_a_different_key_is_rejected() {
        let f = Fixture::new();
        let stranger = SigningKey::from_slice(&[9u8; 32]).unwrap();
        let vk = *stranger.verifying_key();
        assert!(verify_assertion(&f.checks(&vk)).is_err());
    }

    #[test]
    fn wrong_client_data_type_is_rejected() {
        let f = Fixture::new();
        let vk = *f.key.verifying_key();
        // Re-sign over a "webauthn.create" client data so only the type check fails.
        let client = make_client_data(&f.challenge, "webauthn.create", ORIGIN);
        let message: Vec<u8> = f
            .auth_data
            .iter()
            .chain(Sha256::digest(&client).iter())
            .copied()
            .collect();
        let sig: Signature = f.key.sign(&message);
        let sig_der = sig.to_der().as_bytes().to_vec();
        let checks = AssertionChecks {
            client_data_json: &client,
            signature: &sig_der,
            ..f.checks(&vk)
        };
        let err = verify_assertion(&checks).unwrap_err().to_string();
        assert!(err.contains("webauthn.get"), "{err}");
    }

    #[test]
    fn unexpected_origin_is_rejected() {
        let f = Fixture::new();
        let vk = *f.key.verifying_key();
        // Phishing origin presenting a perfectly valid signature.
        let client = make_client_data(&f.challenge, "webauthn.get", "https://evil.example");
        let message: Vec<u8> = f
            .auth_data
            .iter()
            .chain(Sha256::digest(&client).iter())
            .copied()
            .collect();
        let sig: Signature = f.key.sign(&message);
        let sig_der = sig.to_der().as_bytes().to_vec();
        let checks = AssertionChecks {
            client_data_json: &client,
            signature: &sig_der,
            ..f.checks(&vk)
        };
        let err = verify_assertion(&checks).unwrap_err().to_string();
        assert!(err.contains("origin"), "{err}");
    }

    #[test]
    fn client_data_challenge_accepts_padded_and_urlsafe_base64() {
        let challenge = [0xABu8; 32];
        let encoded = b64url_encode_nopad(&challenge);
        let cd = parse_client_data(&make_client_data(&challenge, "webauthn.get", ORIGIN)).unwrap();
        assert_eq!(cd.challenge_raw, challenge);

        // standard base64 with padding also decodes
        let padded = B64.encode(challenge);
        let json = serde_json::json!({
            "type": "webauthn.get",
            "challenge": padded,
            "origin": ORIGIN,
        });
        let cd = parse_client_data(json.to_string().as_bytes()).unwrap();
        assert_eq!(cd.challenge_raw, challenge);

        assert_ne!(encoded, padded);
    }

    #[test]
    fn cose_key_parses_and_matches_raw_point_format() {
        let key = SigningKey::from_slice(&[7u8; 32]).unwrap();
        let vk = key.verifying_key();
        let sec1 = vk.to_sec1_bytes(); // [0x04, x(32), y(32)]
        assert_eq!(sec1.len(), 65);
        assert_eq!(sec1[0], 0x04);
        let x = sec1[1..33].to_vec();
        let y = sec1[33..65].to_vec();

        // hand-build a COSE EC2 P-256 map
        let mut cose = vec![0xa5]; // map(5)
        cose.extend_from_slice(&[0x01, 0x02]); // 1: 2 (kty EC2)
        cose.extend_from_slice(&[0x03, 0x26]); // 3: -7 (alg ES256)
        cose.extend_from_slice(&[0x20, 0x01]); // -1: 1 (crv P-256)
        cose.extend_from_slice(&[0x21, 0x58, 0x20]); // -2: bytes(32)
        cose.extend_from_slice(&x);
        cose.extend_from_slice(&[0x22, 0x58, 0x20]); // -3: bytes(32)
        cose.extend_from_slice(&y);

        let from_cose = parse_passkey_pubkey(&B64.encode(&cose)).unwrap();
        let mut raw = [0u8; 64];
        raw[..32].copy_from_slice(&x);
        raw[32..].copy_from_slice(&y);
        let from_raw = parse_passkey_pubkey(&B64.encode(raw)).unwrap();

        assert_eq!(
            from_cose.to_sec1_bytes().to_vec(),
            from_raw.to_sec1_bytes().to_vec()
        );
        assert_eq!(from_cose.to_sec1_bytes().to_vec(), sec1.to_vec());

        // a key that verifies in both encodings
        let f = Fixture::new();
        let checks = f.checks(&from_cose);
        verify_assertion(&checks).unwrap();
        let checks = f.checks(&from_raw);
        verify_assertion(&checks).unwrap();
    }

    #[test]
    fn cose_parser_rejects_garbage() {
        assert!(parse_passkey_pubkey(&B64.encode(vec![0u8; 10])).is_err());
        assert!(parse_cose_p256(&[0x01]).is_err()); // not a map
        // kty present but not EC2
        assert!(parse_cose_p256(&[0xa1, 0x01, 0x01]).is_err());
        // truncated map
        assert!(parse_cose_p256(&[0xa2, 0x01, 0x02]).is_err());
    }

    #[test]
    fn parse_passkey_rejects_wrong_lengths() {
        assert!(parse_passkey_pubkey(&B64.encode(vec![0u8; 33])).is_err());
        assert!(parse_passkey_pubkey("not base64 !!").is_err());
        assert!(parse_passkey_pubkey("").is_err());
    }

    #[test]
    fn webauthn_hardening_rejects_nested_cbor_spoofed_localhost_cross_origin_and_non_es256() {
        // 1. Deeply nested CBOR map (depth > MAX_CBOR_DEPTH) is rejected.
        let mut nested = Vec::new();
        for _ in 0..8 {
            nested.extend_from_slice(&[0xa1, 0x01]); // map(1), key=1
        }
        nested.push(0x00);
        assert!(cbor_read(&nested).unwrap_err().to_string().contains("nesting depth"));

        // 2. Oversized CBOR map entry count (> MAX_CBOR_ENTRIES) is rejected.
        assert!(cbor_read(&[0xb8, 0x20]).unwrap_err().to_string().contains("entry count"));

        // 3. Spoofed localhost origin is rejected; exact localhost/127.0.0.1 with port allowed.
        assert!(is_allowed_fallback_origin("https://app.example"));
        assert!(is_allowed_fallback_origin("http://localhost"));
        assert!(is_allowed_fallback_origin("http://localhost:8787"));
        assert!(is_allowed_fallback_origin("http://127.0.0.1:3000"));
        assert!(!is_allowed_fallback_origin("http://localhost.evil.com"));
        assert!(!is_allowed_fallback_origin("http://localhost:evil"));
        assert!(!is_allowed_fallback_origin("http://evil.example"));

        // 4. crossOrigin: true is rejected.
        let cross = serde_json::json!({
            "type": "webauthn.get",
            "challenge": "AQID",
            "origin": "https://app.example",
            "crossOrigin": true,
        })
        .to_string();
        assert!(parse_client_data(cross.as_bytes()).unwrap_err().to_string().contains("cross-origin"));

        // 5. COSE key with alg != -7 (e.g. alg = -8 / EdDSA = NegInt(7)) is rejected.
        let mut bad_cose = vec![0xa5, 0x01, 0x02, 0x03, 0x27, 0x20, 0x01, 0x21, 0x58, 0x20];
        bad_cose.extend_from_slice(&[1u8; 32]);
        bad_cose.extend_from_slice(&[0x22, 0x58, 0x20]);
        bad_cose.extend_from_slice(&[2u8; 32]);
        assert!(parse_cose_p256(&bad_cose).unwrap_err().to_string().contains("ES256"));
    }
}
