// Request-only principal. No session cookie, node credential or reviewer token.
// Every request requires explicit human approval, even for edge work.
import { digest } from "./crypto.mjs";
import { validId } from "./graph.mjs";
const bytes = (s) => new TextEncoder().encode(s);
const decode = (value) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
export const statement = (origin, { agent, nonce, time, input }) =>
  bytes(
    JSON.stringify([
      "sudoloco-agent-v1",
      origin,
      agent,
      nonce,
      time,
      "edge",
      "sha256",
      input,
    ]),
  );
export async function agentRequest(request, env) {
  const reject = () => new Response(null, { status: 403 });
  if (
    request.method !== "POST" ||
    Number(request.headers.get("Content-Length") ?? Infinity) > 4096
  )
    return reject();
  let body, key;
  try {
    body = await request.json();
    const { agent, nonce, time, input, signature } = body;
    if (
      !validId(agent) ||
      Object.keys(body).sort().join() !== "agent,input,nonce,signature,time" ||
      typeof nonce !== "string" ||
      !/^[a-f0-9]{48}$/.test(nonce) ||
      !Number.isSafeInteger(time) ||
      Math.abs(time - Date.now()) > 60000 ||
      typeof input !== "string" ||
      !input.length ||
      bytes(input).length > 1024 ||
      typeof signature !== "string"
    )
      return reject();
    const agents = JSON.parse(env.MESH_AGENT_KEYS);
    if (!Object.hasOwn(agents, agent)) return reject();
    key = agents[agent];
    const pub = await crypto.subtle.importKey(
      "raw",
      decode(key),
      "Ed25519",
      false,
      ["verify"],
    );
    if (
      !(await crypto.subtle.verify(
        "Ed25519",
        pub,
        decode(signature),
        statement(new URL(request.url).origin, body),
      ))
    )
      return reject();
  } catch {
    return reject();
  }
  const { agent, nonce, input, time } = body;
  // Stable object identity + insert-only create in the coordinator fences replays.
  const id = (await digest(JSON.stringify(["agent-request", key, nonce])))
    .slice(0, 32)
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.+)$/, "$1-$2-$3-$4-$5");
  const expires = time + 600000;
  const plan = {
    objective: "Verify a sample on the edge",
    agent,
    tasks: [
      {
        id: "digest",
        title:
          "One SHA-256 digest on edge · expires " +
          new Date(expires).toISOString(),
        node: "edge",
        operation: "sha256",
        input,
        approval: true,
      },
    ],
  };
  const result = await env.WORKFLOWS.getByName(id).dispatch({
    op: "create",
    id,
    body: plan,
    verifiedAgent: { agent, expires, keyId: await digest(key) },
  });
  if (result.error) return reject();
  return Response.json(
    { id, expires },
    { status: 201, headers: { "Cache-Control": "no-store" } },
  );
}
