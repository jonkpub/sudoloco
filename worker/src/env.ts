import type { UserHubDO } from "./hub_do.ts";
import type { PushRateLimitDO } from "./push_rate_limit_do.ts";

/**
 * Bindings for the sudo-touch control & history plane.
 *
 * SECURITY INVARIANT: nothing in this plane carries sudo approval commands,
 * WebAuthn assertions, auth tokens, or Deadbolt secrets. All persisted and
 * relayed payloads are opaque AES-256-GCM `EncryptedEnvelope`s produced by
 * the host; the Worker and `UserHubDO` never hold the key.
 */
export interface Env {
  SUDO_TOUCH_HOST_TOKEN: string;
  SUDO_TOUCH_PHONE_TOKEN: string;
  /** Per-user hub: SQLite audit log, notifications, rules, push subs. */
  USER_HUB: DurableObjectNamespace<UserHubDO>;
  /** One deployment-wide budget that cannot be bypassed with alternate hubs. */
  PUSH_RATE_LIMIT: DurableObjectNamespace<PushRateLimitDO>;
  /** Opaque encrypted screenshot blobs (`screenshots/<host_id>/<id>.enc`). */
  SCREENSHOTS_R2: R2Bucket;
  /** Static PWA assets served from ../dist/web. */
  ASSETS: Fetcher;
  /** base64url 65-byte raw EC P-256 public key (also served at /api/push/vapid). */
  VAPID_PUBLIC_KEY: string;
  /** base64(DER PKCS#8) EC P-256 private key used to sign VAPID JWTs. */
  VAPID_PRIVATE_KEY: string;
  /** `mailto:` contact embedded in VAPID JWTs. */
  VAPID_SUBJECT: string;
  /** Optional HTTPS (or loopback dev) endpoint of a Spore / unkernel DO for isolated `/api/sandbox/check` runs. */
  UNKERNEL_SANDBOX_URL?: string;
  /** Private, identity-aware environment provider. Never reuse the public check URL. */
  UNKERNEL_ENVIRONMENTS?: Fetcher;
}
