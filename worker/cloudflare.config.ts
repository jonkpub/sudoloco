import { bindings, defineConfig, exports } from "cf/config";

// `cf-worker` import attribute lets TypeScript infer the Worker module,
// its exported classes, and binding types from src/index.ts.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

const WORKER_NAME = "sudo-touch-hub";

export default defineConfig({
  worker: {
    name: WORKER_NAME,
    entrypoint,
    compatibilityDate: "2026-12-01",

    // Static assets (the Rune PWA built into ../dist/web) are served from the
    // client build output; /api/* always reaches the Worker first.
    assets: {
      runWorkerFirst: ["/api/*"],
    },

    env: {
      // Per-user control/history hub (SQLite-backed Durable Object).
      USER_HUB: bindings.durableObject({
        worker: WORKER_NAME,
        exportName: "UserHubDO",
      }),

      // One global budget bounds push work across attacker-selected hub names.
      PUSH_RATE_LIMIT: bindings.durableObject({
        worker: WORKER_NAME,
        exportName: "PushRateLimitDO",
      }),

      // Opaque E2EE screenshot blobs: screenshots/<host_id>/<id>.enc
      SCREENSHOTS_R2: bindings.r2({ name: "sudo-touch-screenshots" }),

      // Static PWA assets from ../dist/web (see vite.config.ts publicDir).
      ASSETS: bindings.assets(),

      // Web Push VAPID credentials. Synthetic dev values live in .dev.vars;
      // production values are set as secrets (cf deploy --secrets-file or
      // npx wrangler secret put). None of these ever carry sudo commands.
      SUDO_TOUCH_HOST_TOKEN: bindings.secret(),
      SUDO_TOUCH_PHONE_TOKEN: bindings.secret(),
      VAPID_PUBLIC_KEY: bindings.secret(),
      VAPID_PRIVATE_KEY: bindings.secret(),
      VAPID_SUBJECT: bindings.secret(),
    },

    exports: {
      PushRateLimitDO: exports.durableObject({ storage: "sqlite" }),
      UserHubDO: exports.durableObject({ storage: "sqlite" }),
    },
  },
});
