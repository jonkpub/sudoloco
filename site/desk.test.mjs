// Exercise the built site and the local Worker with distinct browser contexts.
// The invitation stays in memory. Never log a URL, browser trace or QR data.
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import QRCode from "qrcode";

const base = new URL(process.argv[2] || "http://127.0.0.1:4418");
const engine = process.argv[3] === "webkit" ? webkit : chromium;
const browser = await engine.launch({
  headless: true,
  args:
    engine === chromium
      ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"]
      : [],
});
let step = "load the desktop";
const errors = [];
async function device(name, mobile = false) {
  const page = await browser.newPage({
    viewport: mobile
      ? { width: 390, height: 844 }
      : { width: 1080, height: 680 },
    hasTouch: mobile,
    isMobile: mobile,
    deviceScaleFactor: 1,
  });
  page.setDefaultTimeout(45000);
  page.on("pageerror", () => errors.push(name));
  return page;
}

function status(page, selector, text) {
  return page
    .locator(selector)
    .filter({ hasText: text })
    .first()
    .waitFor({ state: "visible" });
}

async function press(page, selector, touch = false) {
  // The in-world screens sway slightly. Hit their projected coordinates.
  const target = page.locator(selector).first();
  await target.waitFor({ state: "visible" });
  if (touch) await target.tap({ force: true });
  else await target.click({ force: true });
}
const action = (page, key, touch = false) =>
  press(page, '[data-action="' + key + '"]', touch);
async function openDesk(page) {
  await page.goto(new URL("/#desk", base).href, {
    waitUntil: "domcontentloaded",
  });
  await page
    .locator('#room[data-cut="interactive"][data-zoom] #useLocal')
    .waitFor();
}

async function verifyQr(desktop) {
  await desktop.locator("#deskInvite[href]").waitFor();
  const href = await desktop.locator("#deskInvite").getAttribute("href");
  assert(
    new URL(href).origin === base.origin &&
      new URL(href).hash.startsWith("#deskphone="),
  );
  const qr = desktop.locator("#deskQR");
  await qr.waitFor();
  const { size, data } = QRCode.create(href).modules;
  // Re-encode the link and check every module center (four-module quiet zone).
  const matches = await qr.evaluate(
    (canvas, [n, bits]) => {
      const pixels = canvas
        .getContext("2d")
        .getImageData(0, 0, canvas.width, canvas.height).data;
      const at = (index) =>
        Math.floor(((index + 4.5) * canvas.width) / (n + 8));
      return bits.every(
        (b, i) =>
          pixels[4 * (at(Math.floor(i / n)) * canvas.width + at(i % n))] <
            128 ===
          !!b,
      );
    },
    [size, Array.from(data)],
  );
  assert(matches);
  return href;
}

async function checkShell(desktop, phone, touch) {
  await action(phone, "shell", touch);
  await status(phone, ".console", /git status -sb/);
  await status(desktop, "#deskTask pre", /git status -sb/);
  await action(phone, "changes", touch);
  await status(phone, ".console ins", /top, right, bottom, left/);
  await status(desktop, "#deskTask pre", /git diff/);
  await action(phone, "activity", touch);
  await status(desktop, "#deskTask pre", /Build failed/);
  await action(phone, "mute", touch);
  await status(desktop, "#deskNotice", /Slack notifications muted/);
  await action(phone, "unmute", touch);
  await status(desktop, "#deskNotice", /Slack notifications resumed/);
}

async function decide(desktop, phone, key, touch) {
  await action(phone, "request", touch);
  await status(phone, ".panel", /Approve this demo request/);
  await action(phone, key, touch);
  const result = key === "approve" ? /approved/i : /denied/i;
  await status(phone, '[data-action="request"]', result);
  await status(desktop, "#deskNotice", result);
}

try {
  const laptop = await device("desktop");
  await openDesk(laptop);
  step = "pair virtual iPhone";
  await press(laptop, "#useLocal");
  step = "inspect Quick Shell, Changes, Activity and Slack notifications";
  await checkShell(laptop, laptop, false);
  console.log(engine.name(), "Local controls passed. Waiting for Linux.");
  step = "boot the local Tiny Core Linux desktop";
  await laptop
    .frameLocator("#guest iframe")
    .locator("#status")
    .filter({ hasText: /X11/ })
    .waitFor({ state: "attached", timeout: 240000 });
  step = "mirror the local Linux framebuffer through Live Peek";
  await action(laptop, "peek");
  await status(laptop, "[data-source]", /Live/i);
  const live = laptop.locator("#handset canvas");
  await live.waitFor();
  await laptop.waitForFunction(() => {
    const frame = document
      .querySelector("#handset > div")
      ?.shadowRoot?.querySelector("canvas");
    if (!frame || frame.width < 640 || frame.height < 400) return false;
    const bytes = frame
      .getContext("2d")
      .getImageData(0, 0, frame.width, frame.height).data;
    for (let i = 0; i < bytes.length; i += 128) if (bytes[i] > 35) return true;
    return false;
  });
  await action(laptop, "zoom");
  await laptop.locator(".display.wide").waitFor();
  await action(laptop, "activity");
  step = "answer a Linux request on the virtual phone";
  await decide(laptop, laptop, "approve", false);
  console.log(engine.name(), "Live Peek and the Linux request passed.");

  step = "verify the pairing QR code encodes the phone link";
  await press(laptop, "#linkPhone");
  const link = await verifyQr(laptop);
  step = "pair a separate touchscreen device";
  const phone = await device("phone", true);
  await phone.goto(link, { waitUntil: "domcontentloaded" });
  await phone.locator('#remote [data-action="peek"]').waitFor();
  await laptop.locator("#switchLocal").waitFor();
  assert(!new URL(phone.url()).hash);
  step = "reject reuse of the same invitation";
  const replay = await device("other phone", true);
  await replay.goto(link, { waitUntil: "domcontentloaded" });
  await status(replay, "#remote [role=status]", /expired|used|ended/i);
  assert.equal(await replay.locator("[data-action]").count(), 0);
  await replay.context().close();

  step = "exercise the paired phone and verify the desktop replies";
  await checkShell(laptop, phone, true);
  await action(phone, "peek", true);
  await status(phone, "[data-source]", /Sample/);
  await status(phone, "[data-title]", /Files/);
  await action(phone, "activity", true);
  step = "send a demo denial over the relay";
  await decide(laptop, phone, "deny", true);
  step = "close the desktop and check the paired phone disconnects";
  await press(laptop, "#leaveDesk");
  await status(phone, "#remote [role=status]", /ended/i);
  await laptop.context().close();
  await phone.context().close();

  step = "check the portrait virtual-phone touch flow";
  const portrait = await device("portrait", true);
  await openDesk(portrait);
  await press(portrait, "#useLocal", true);
  await portrait.locator("#room[data-zoom=phone]").waitFor();
  await action(portrait, "shell", true);
  await status(portrait, ".console", /git status/);
  await action(portrait, "activity", true);
  await press(portrait, "#deskNav [data-focus=laptop]", true);
  await portrait.locator("#room[data-zoom=laptop] #deskTask pre").waitFor();
  await press(portrait, "#leaveDesk", true);
  step = "check client errors";
  assert.equal(errors.length, 0);
  console.log(
    engine.name(),
    "PASS — local VM, phone, live display, shell, changes, notifications, QR, one-use pairing and decisions.",
  );
} catch {
  console.error(
    engine.name(),
    "FAIL — could not " +
      step +
      (errors.length ? " (client errors on " + errors.join(", ") + ")" : ""),
  );
  process.exitCode = 1;
} finally {
  await browser.close();
}
