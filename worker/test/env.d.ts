import type { Env as WorkerEnv } from "../src/env.ts";

declare global {
  namespace Cloudflare {
    /**
     * The test runtime's `env` (from "cloudflare:workers") carries the same
     * bindings the Worker itself receives.
     */
    interface Env extends WorkerEnv {}
  }
}
