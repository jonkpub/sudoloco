import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Only the local test pool sees this ephemeral P-256 pair.
const pair = await crypto.subtle.generateKey(
  { name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"],
) as CryptoKeyPair;
const base64 = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const publicKey = base64(await crypto.subtle.exportKey("raw", pair.publicKey) as ArrayBuffer);

export default defineConfig({
  test: {
    exclude: ["mesh/**", "node_modules/**"],
  },
  plugins: [
    cloudflareTest({
      // Load entrypoint, compat date, bindings, DO exports, and declared
      // secrets (via .dev.vars) straight from cloudflare.config.ts.
      config: true,
      miniflare: {
        bindings: {
          SUDOLOCO_HOST_TOKEN: "h".repeat(48),
          SUDOLOCO_PHONE_TOKEN: "p".repeat(48),
          VAPID_PUBLIC_KEY: publicKey.replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, ""),
          VAPID_PRIVATE_KEY: base64(await crypto.subtle.exportKey("pkcs8", pair.privateKey) as ArrayBuffer),
          VAPID_SUBJECT: "mailto:test@example.invalid",
        },
        // Explicit local binding for the self-referencing USER_HUB namespace
        // (workers-sdk#16012): points the binding at this Worker's own
        // UserHubDO class with SQLite-backed storage in the test pool.
        durableObjects: {
          PUSH_RATE_LIMIT: { className: "PushRateLimitDO", useSQLite: true },
          USER_HUB: { className: "UserHubDO", useSQLite: true },
        },
      },
    }),
  ],
});
