import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      // Load entrypoint, compat date, bindings, DO exports, and declared
      // secrets (via .dev.vars) straight from cloudflare.config.ts.
      config: true,
      miniflare: {
        bindings: {
          CONTROL_PLANE_AUTH_SECRET: "test-only-control-plane-auth-secret-32-bytes",
        },
        // Explicit local binding for the self-referencing USER_HUB namespace
        // (workers-sdk#16012): points the binding at this Worker's own
        // UserHubDO class with SQLite-backed storage in the test pool.
        durableObjects: {
          USER_HUB: { className: "UserHubDO", useSQLite: true },
        },
      },
    }),
  ],
});
