import { env } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import collection from "../transfuse-local.postman_collection.json?raw";
import worker from "../src/index.ts";

describe("Transfuse disposable Hub collection", () => {
  it("imports only the intended loopback unauthenticated GET probes; all deny", async () => {
    const entries = JSON.parse(collection).item as Array<{
      request: { method: string; url: string; header: unknown[] };
    }>;
    expect(entries.map(({ request }) => new URL(request.url).pathname +
      new URL(request.url).search)).toEqual([
      "/api/hosts?limit=1",
      "/api/hosts?hub=transfuse-fixture",
      "/api/push/vapid",
    ]);
    for (const { request } of entries) {
      expect(new URL(request.url).origin).toBe("http://127.0.0.1:5173");
      expect(request.method).toBe("GET");
      expect(request.header).toEqual([]);
      const incoming = new Request<unknown, IncomingRequestCfProperties>(request.url, {
        method: request.method,
      });
      expect(incoming.headers.has("Authorization")).toBe(false);
      const ctx = createExecutionContext();
      const response = await worker.fetch(incoming, env, ctx);
      await waitOnExecutionContext(ctx);
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({ error: "unauthorized" });
    }
  });
});
