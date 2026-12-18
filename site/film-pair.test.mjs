// Decode pixels from the moving scene without inspecting socket traffic.
// Keep the reply and the one-use URL entirely in memory.
import { webkit, chromium } from "playwright";
import sharp from "sharp";
import jsQR from "jsqr";
import assert from "node:assert/strict";
const url = new URL(process.argv[2] || "http://127.0.0.1:4418/");
const engine = process.argv[3] === "chromium" ? chromium : webkit;
const browser = await engine.launch(
  engine === chromium ? { args: ["--enable-unsafe-swiftshader"] } : {},
);
let step = "load the film";
try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 720 },
  });
  await page.goto(new URL("/after-hours?manual", url).href);
  await page.waitForSelector("#night[data-camera]");
  await page.click("#film");
  await page.click("#pause");
  await page.locator("#seek").evaluate((s) => {
    s.value = 48;
    s.dispatchEvent(new Event("input"));
  });
  step = "show the setup QR";
  const code = page.locator("canvas[data-invite=ready]");
  await code.waitFor();
  await page.waitForFunction(
    () => document.querySelector("#insert video")?.videoWidth > 0,
  );
  step = "decode the laptop from a screenshot";
  const png = await page.screenshot();
  const { data, info } = await sharp(png)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const result = jsQR(new Uint8ClampedArray(data), info.width, info.height);
  assert.ok(result);
  const link = new URL(result.data);
  assert.ok(
    link.origin === url.origin && /^#deskphone=[0-9a-f]{64}$/.test(link.hash),
  );
  step = "join the movie and switch to the desk";
  const phone = await browser.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  await phone.goto(link.href, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#night[data-mode=desk] #switchLocal");
  step = "open Quick Shell on the paired phone";
  await phone.locator("[data-action=shell]").tap();
  await phone
    .locator(".console pre")
    .filter({ hasText: "demo check" })
    .waitFor();
  await page
    .locator("#deskNotice")
    .filter({ hasText: "Quick Shell" })
    .waitFor();
  step = "return to the paused movie";
  await page.click("#leaveDesk");
  await page.waitForSelector("#night[data-mode=film] #control");
  await phone.getByText(/Demo ended/).waitFor();
  console.log(
    engine.name(),
    "PASS — scanned the projected QR, joined, opened Quick Shell, returned to movie",
  );
} catch {
  console.error("Failed to " + step);
  process.exitCode = 1;
} finally {
  await browser.close();
}
