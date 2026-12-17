import type { Env } from "./env.ts";
import { isOpaqueId, json, jsonError, readJsonObject, strictFields } from "./http.ts";

const MAX_COMMAND_LEN = 512;
const SANDBOX_TIMEOUT_MS = 10_000;

/**
 * Isolated Spore / unkernel edge check endpoint (`POST /api/sandbox/check`).
 *
 * SECURITY INVARIANT: this endpoint has ZERO access to `UserHubDO` state,
 * host E2EE keys, WebAuthn credentials, or Deadbolt secrets. When
 * `UNKERNEL_SANDBOX_URL` is configured, it forwards only `{ command, box_id }`
 * to the external Linux 7.x Durable Object sandbox; otherwise it returns an
 * isolated dry-check response telling the user how to wire a live box.
 */
export async function handleSandboxCheck(request: Request, env: Env): Promise<Response> {
  const body = await readJsonObject(request, 8192);
  if (!body.ok) return body.response;

  const check = strictFields(body.value, { command: "string" }, { box_id: "string" });
  if (!check.ok) return check.response;

  const command = check.value.command.trim();
  if (command.length === 0 || command.length > MAX_COMMAND_LEN) {
    return jsonError(400, "invalid_command");
  }

  const boxId = check.value.box_id ?? "edge-check";
  if (!isOpaqueId(boxId)) {
    return jsonError(400, "invalid_box_id");
  }

  const upstream = env.UNKERNEL_SANDBOX_URL?.trim();
  if (upstream) {
    let parsed: URL;
    try {
      parsed = new URL(upstream);
    } catch {
      return jsonError(502, "invalid_sandbox_url");
    }
    const isLoopback = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost";
    if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopback)) {
      return jsonError(502, "invalid_sandbox_url");
    }

    const started = Date.now();
    try {
      const upstreamRes = await fetch(parsed.toString(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command, box_id: boxId }),
        signal: AbortSignal.timeout(SANDBOX_TIMEOUT_MS),
      });
      const text = await upstreamRes.text();
      let payload: Record<string, unknown> = {};
      try {
        const dec = JSON.parse(text);
        if (dec && typeof dec === "object" && !Array.isArray(dec)) {
          payload = dec as Record<string, unknown>;
        }
      } catch {
        payload = { stdout: text };
      }
      const exit = typeof payload.exit_code === "number" && Number.isSafeInteger(payload.exit_code)
        ? payload.exit_code : null;
      const executed = upstreamRes.ok && payload.executed !== false && payload.engine !== "edge-stub" && exit !== null;
      return json({
        ok: executed && exit === 0 && payload.ok !== false,
        executed,
        box_id: boxId,
        engine: "unkernel",
        exit_code: executed ? exit : null,
        stdout: typeof payload.stdout === "string" ? payload.stdout : "",
        stderr: typeof payload.stderr === "string" ? payload.stderr : "",
        duration_ms: Date.now() - started,
      });
    } catch (err) {
      return jsonError(502, "sandbox_unreachable", {
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return json({
    ok: false,
    executed: false,
    box_id: boxId,
    engine: "edge-stub",
    exit_code: null,
    stdout: "",
    stderr: "",
    duration_ms: 1,
    note: "Set UNKERNEL_SANDBOX_URL to route edge checks to a live Spore / unkernel Linux 7.x Durable Object.",
  });
}
