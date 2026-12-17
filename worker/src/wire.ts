/**
 * Wire contracts between the host daemon, the PWA, and this control plane.
 *
 * Everything user-visible is E2EE: `encrypted_blob` fields are opaque
 * AES-256-GCM `EncryptedEnvelope`s (version 1, nonce_b64, ciphertext_b64,
 * sender_pubkey_b64) produced by the host and only ever decrypted on paired
 * devices. The server persists them verbatim and relays them verbatim.
 */

/** Coarse, non-sensitive decision label stored as a plaintext column. */
export type DecisionLabel = string; // e.g. "ApprovedFaceId" | "Denied" | "Timeout" | "OfflineFailFast" | "LocalFallback"

/** One append-only, hash-chained audit row (all details stay in the blob). */
export interface AuditRow {
  seq: number;
  host_id: string;
  prev_hash: string;
  /** SHA-256(seq || prev_hash || canonical_json(request, decision, exit_code, duration_ms)) as hex. */
  hash: string;
  decision: DecisionLabel;
  encrypted_blob: string;
  /** R2 key of the encrypted screenshot, when one was captured. */
  screenshot_key: string | null;
  created_at: number;
}

/** Discriminated result for audit appends: chain conflicts are surfaced, not retried. */
export type AuditAppendResult =
  | { ok: true; row: AuditRow }
  | {
      ok: false;
      error: "chain_conflict";
      expected_seq: number;
      expected_prev_hash: string | null;
    };

export interface NotificationRow {
  id: number;
  host_id: string;
  encrypted_blob: string;
  read: boolean;
  created_at: number;
}

export interface PushWakeStats {
  sent: number;
  removed: number;
  failed: number;
  /** Set when push was skipped entirely (no subscriptions, VAPID unset, or rate budget exhausted). */
  skipped?: "vapid_not_configured" | "no_subscriptions" | "rate_limited";
}

/** Web Push subscription (browser keys; opaque to the server). */
export interface PushSubscriptionInput {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/** Host registration / heartbeat payload. */
export interface HostRegistration {
  host_id: string;
  hostname: string;
  iroh_node_id: string;
  pubkey: string;
}

/**
 * Registered host metadata, as listed by `GET /api/hosts`. A type alias
 * (not an interface) so it can also serve as the SQLite row shape.
 */
export type HostInfo = {
  host_id: string;
  hostname: string;
  iroh_node_id: string;
  pubkey: string;
  last_seen_at: number;
};

/**
 * Brain-coordinated P2P transfer offer: pure signaling for the iroh plane.
 * The offer carries only what the receiving endpoint needs to dial the
 * sender (`from_iroh_node_id`) and verify the result (`size_bytes`,
 * `sha256`). The file bytes themselves move over the direct iroh QUIC
 * stream between the paired NodeIDs — they never transit this control
 * plane, so no field here may ever carry file content.
 */
export interface TransferOffer {
  /** Opaque identifier for this transfer attempt. */
  transfer_id: string;
  from_host_id: string;
  to_host_id: string;
  /** iroh NodeID the receiver dials for the P2P stream. */
  from_iroh_node_id: string;
  /** Display name of the offered file (single path component, no separators). */
  filename: string;
  size_bytes: number;
  /** SHA-256 hex digest of the file, verified end-to-end over iroh. */
  sha256: string;
}
