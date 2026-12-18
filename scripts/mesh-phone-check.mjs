// Use an isolated loopback Worker and a disposable local owner credential.
// WebKit drives its bridge through a Chromium virtual authenticator.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { api, phone, owner } from "./mesh-review-test.mjs";

for (const wk of [false, true]) {
  const input = "SudoLoco demo";
  const plan = await api(
    "workflows",
    {
      objective: "Verify a digest across two tasks",
      agent: "phone-check",
      tasks: ["first", "second"].map((id, i) => ({
        id,
        title: i
          ? "Verify using the same payload"
          : "Compute the edge baseline",
        node: "edge",
        operation: "sha256",
        approval: true,
        input,
        dependsOn: i ? ["first"] : [],
      })),
    },
    owner,
    201,
  );
  const { p, name, errors, calls, connect, review, signout, shot, close } =
    await phone(wk);
  try {
    let current = await connect(plan.id, "scan");
    const decide = async (task, action, comment) => {
      const result = await review({
        workflow: plan.id,
        task,
        action,
        comment,
        revision: current.revision,
      });
      current = result.workflow;
    };
    await decide("first", "comment", "Please verify this baseline.");
    assert(
      current.events.some((e) => e.comment === "Please verify this baseline."),
    );
    await decide("first", "approve");
    assert.equal(current.tasks[0].status, "completed");
    assert.equal(
      current.tasks[0].output,
      createHash("sha256").update(input).digest("hex"),
    );
    await decide("second", "deny");
    assert.equal((await api("workflows/" + plan.id)).tasks[1].status, "denied");
    assert.equal(
      calls.filter(
        (r) => r.path === "/v1/passkeys/challenge" && r.status === 200,
      ).length,
      4,
    );
    const cached = await p.evaluate(async () =>
      (
        await Promise.all(
          (await caches.keys()).map(async (k) =>
            (await (await caches.open(k)).keys()).map(
              (r) => new URL(r.url).pathname,
            ),
          ),
        )
      ).flat(),
    );
    assert(cached.includes("/app/app_bg.wasm"));
    assert(!cached.some((path) => path.startsWith("/v1/")));
    await p.waitForTimeout(2300);
    await shot("activity");
    await p.reload({ waitUntil: "domcontentloaded" });
    await p.waitForSelector("canvas[data-rune-canvas]");
    const resumed = await review({ workflow: plan.id, action: "connect" });
    assert.equal(resumed.workflow.tasks[1].status, "denied");
    assert.equal(
      calls.filter((r) => r.path === "/v1/passkeys/login").length,
      1,
    );
    await signout();
    await p.reload({ waitUntil: "domcontentloaded" });
    await p.waitForSelector("canvas[data-rune-canvas]");
    const restored = await review({ workflow: plan.id, action: "connect" });
    assert.equal(restored.workflow.tasks[1].status, "denied");
    assert.equal(
      calls.filter((r) => r.path === "/v1/passkeys/enroll").length,
      1,
    );
    assert.equal(
      calls.filter((r) => r.path === "/v1/passkeys/login" && r.status === 200)
        .length,
      2,
    );
    await signout();
    assert.deepEqual(errors, []);
    console.log(
      "PASS",
      name,
      "App QR enrollment, comment, digest, denial, reload, sign-out, reconnect and uncached API",
    );
  } finally {
    await close();
  }
}
