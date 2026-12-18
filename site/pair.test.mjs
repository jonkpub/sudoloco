// Start the local Worker first, then run node pair.test.mjs http://127.0.0.1:8787
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";

const base = new URL(
  process.argv[2] || process.env.PAIR_URL || "http://127.0.0.1:8787",
);
assert(
  ["127.0.0.1", "localhost", "[::1]"].includes(base.hostname) ||
    (base.protocol === "https:" && base.hostname === process.env.REVIEW_HOST),
  "Use a local Worker for this test",
);

const engine = process.argv[3] === "webkit" ? webkit : chromium;
const browser = await engine.launch({ headless: true });
let step = "open the Linux demo";
const errors = [];

async function openPage(name, mobile = false) {
  // A fresh context models a device with no shared cookies or local storage.
  const context = await browser.newContext({
    viewport: mobile
      ? { width: 390, height: 844 }
      : { width: 1440, height: 900 },
    hasTouch: mobile,
    isMobile: mobile,
    reducedMotion: "reduce",
  });
  context.setDefaultTimeout(30000);
  const page = await context.newPage();
  page.on("pageerror", () => errors.push(name));
  return page;
}

async function status(page, selector, text) {
  await page
    .locator(selector)
    .filter({ hasText: text })
    .waitFor({ state: "visible" });
}

try {
  const desktop = await openPage("desktop");
  await desktop.goto(new URL("/#linux", base).href);
  await desktop.locator("dialog iframe").waitFor();

  step = "create a pairing invitation";
  await desktop.locator("#pair").click();
  const invite = desktop.locator("#invite[href]");
  await invite.waitFor();
  await desktop.locator(".pair-ui canvas").waitFor();
  const link = new URL(await invite.getAttribute("href"), base);
  assert(link.origin === base.origin);

  step = "join on a separate phone";
  const phone = await openPage("phone", true);
  await phone.goto(link.href);
  await status(phone, "#phoneStatus", /paired|waiting|connected/i);

  step = "reject a second join using the same invitation";
  const second = await openPage("second phone", true);
  await second.goto(link.href);
  await status(
    second,
    "#phoneStatus",
    /already|used|invalid|expired|unavailable/i,
  );
  assert.equal(
    await second
      .locator("#approve:enabled:visible, #deny:enabled:visible")
      .count(),
    0,
  );
  await second.context().close();

  for (const [choice, expected] of [
    ["approve", /approved/i],
    ["reply", /replied without approval/i],
    ["deny", /declined/i],
  ]) {
    step = "send a fresh request for " + choice;
    await desktop.locator("#request").click();
    await status(phone, "#phoneStatus", /approve this demo/i);
    step = "answer on the paired phone with " + choice;
    const field = phone.locator("#message");
    assert.equal(await field.inputValue(), "");
    assert.equal(await phone.locator("#reply").isDisabled(), true);
    const note = "Review " + choice + " $(echo literal)";
    await field.fill(note);
    await phone.locator("#" + choice).click();
    step = "show the " + choice + " result on the desktop";
    await status(desktop, "#pairStatus", expected);
    step = "print the " + choice + " result inside Linux";
    await status(desktop.frameLocator("dialog iframe"), "#tty", expected);
    await status(desktop.frameLocator("dialog iframe"), "#tty", note);
  }

  step = "check for uncaught client errors";
  assert.equal(errors.length, 0);
  console.log(
    engine.name(),
    "PASS — paired separate devices, rejected a used invitation and saw all three decisions and their messages in Linux.",
  );
} catch {
  // Navigation errors and traces can contain private invitation URLs.
  console.error(
    "FAIL — could not " +
      step +
      (errors.length ? " (client error on " + errors.join(", ") + ")" : ""),
  );
  process.exitCode = 1;
} finally {
  await browser.close();
}
