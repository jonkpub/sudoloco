// Exercise the coordinator's real dispatch path with a registry fixture and a
// verifier clock behind the issuer. No Worker deployment or credentials.
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { randomBytes } from "node:crypto";
import {
  currentGrant,
  previousScopes,
  verifyGrant,
} from "../src/machine-grant.mjs";

test("an 8ms host lag accepts attach and close, without relaxing the grant window", async () => {
  const loader = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "cloudflare:workers")
        return {
          url: "data:text/javascript,export class DurableObject{}",
          shortCircuit: true,
        };
      return nextResolve(specifier, context);
    },
  });
  const { default: worker } = await import("../src/index.mjs").finally(() =>
    loader.deregister(),
  );
  const token = randomBytes(32).toString("base64url");
  const key = randomBytes(32).toString("hex");
  const machine = randomBytes(16).toString("hex");
  const lease = {
    machine,
    expiresAt: Date.now() + 60000,
    subject: randomBytes(32).toString("hex"),
    session: randomBytes(32).toString("hex"),
    scopes: previousScopes,
  };
  const actions = [];
  const env = {
    MESH_OWNER: randomBytes(32).toString("hex"),
    MACHINE_LINK: key,
    MESH_NODES: "{}",
    REGISTRY: { getByName: () => ({ reviewAuth: () => ({ data: lease }) }) },
    MACHINE_HOST: {
      exchange: async (g) => {
        const now = Date.now() - 8;
        if (
          !currentGrant(g, machine, now) ||
          !(await verifyGrant(key, machine, g))
        )
          return null;
        assert.equal(currentGrant(g, machine, g.issuedAt - 1), false);
        assert.equal(currentGrant(g, machine, g.expiresAt), false);
        actions.push(g.action);
        return { ticket: "test" };
      },
    },
  };
  for (const action of ["machine", "logout"]) {
    const origin = "https://example.invalid";
    const response = await worker.fetch(
      new Request(origin + "/v1/passkeys/" + action, {
        method: "POST",
        headers: {
          Origin: origin,
          Authorization: "Passkey " + token,
          "Content-Type": "application/json",
        },
        body: "{}",
      }),
      env,
    );
    assert.equal(response.status, 200);
  }
  assert.deepEqual(actions, ["attach", "close"]);
});
