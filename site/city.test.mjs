// Exercise the built city through real browser controls, including the
// rendered SOMA pose. Wait for frames instead of assuming a GPU frame rate.
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";

const base = new URL(process.argv[2] || "http://127.0.0.1:4418");
const engine = process.argv[3] === "webkit" ? webkit : chromium;
// The static asset fallback may return 200 and break Chromium seeking.
const slice = await fetch(new URL("/night.m4a", base), {
  headers: { Range: "bytes=30000-30050" },
});
assert.equal(slice.status, 206, "The narration must support byte ranges");
assert.equal((await slice.arrayBuffer()).byteLength, 51);
const browser = await engine.launch({
  headless: true,
  args:
    engine === chromium
      ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"]
      : [],
});

async function check(mobile) {
  const page = await browser.newPage({
    viewport: mobile
      ? { width: 390, height: 844 }
      : { width: 896, height: 560 },
    hasTouch: mobile,
    isMobile: mobile,
    deviceScaleFactor: 1,
  });
  page.setDefaultTimeout(45000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  const state = () =>
    page.locator("#night").evaluate((el) => ({ ...el.dataset }));
  const wait = (key, value) =>
    page.waitForFunction(
      ([k, v]) => document.querySelector("#night").dataset[k] === v,
      [key, value],
    );
  const press = (selector) =>
    mobile ? page.tap(selector) : page.click(selector);
  try {
    await page.goto(new URL("/after-hours?manual", base).href, {
      waitUntil: "domcontentloaded",
    });
    await page.waitForSelector("#night[data-camera]");
    assert.equal((await state()).mode, "title");
    assert.equal((await state()).motion, "soma");
    await press("#enter");
    await wait("mode", "play");
    await wait("action", "idle");
    const start = await state();
    assert.equal(start.camera, "shoulder");

    // Use an actual pointer drag on the phone control rather than mutating
    // its coordinates. Playwright can send a tap while the mouse is held.
    if (mobile) {
      const stick = await page.locator("#stick").boundingBox();
      const x = stick.x + stick.width / 2;
      await page.mouse.move(x, stick.y + stick.height / 2);
      await page.mouse.down();
      await page.mouse.move(x, stick.y + 1);
    } else {
      await page.keyboard.down("w");
      await wait("action", "walk");
      await page.keyboard.down("Shift");
    }
    await wait("action", "run");
    await page.waitForFunction(
      (z) => +document.querySelector("#night").dataset.z < z - 0.35,
      +start.z,
    );
    if (mobile) {
      await page.mouse.up();
      await page.tap("#jump");
    } else {
      await page.keyboard.up("w");
      await page.keyboard.up("Shift");
      await page.keyboard.press("Space");
    }
    await page.waitForFunction(() => {
      const d = document.querySelector("#night").dataset;
      return d.action === "jump" && +d.y > 0;
    });
    await wait("action", "idle");
    assert.equal(+(await state()).y, 0);
    if (mobile) await press("#view");
    else await page.keyboard.press("v");
    await wait("camera", "first");
    await press("#view");
    await wait("camera", "shoulder");

    await press("#home");
    await wait("mode", "title");
    await press("#film");
    await wait("mode", "film");
    await page.waitForFunction(
      () => +document.querySelector("#seek").value > 0,
    );
    await press("#pause");
    await page.locator("#seek").evaluate((slider) => {
      slider.value = "21";
      slider.dispatchEvent(new Event("input"));
    });
    const post = page.locator("#daxPost");
    await post.waitFor();
    await wait("camera", "first");
    assert.equal(
      await post.getAttribute("href"),
      "https://x.com/thdxr/status/2129317810958692678",
    );
    await post.click({ trial: true });
    await page.locator("#seek").evaluate((slider) => {
      slider.value = "47";
      slider.dispatchEvent(new Event("input"));
    });
    await page.waitForFunction(
      () => document.querySelector("#insert video")?.videoWidth > 0,
    );
    await post.waitFor({ state: "hidden" });
    await press("#control");
    await wait("mode", "desk");
    assert.equal(await page.locator("#insert video").count(), 0);
    assert.deepEqual(errors, []);
    console.log(
      engine.name(),
      mobile ? "phone" : "desktop",
      "PASS – SOMA, movement, jump, camera, film and takeover",
    );
  } catch (error) {
    console.error(
      "Last rendered state",
      await state().catch(() => "unavailable"),
      errors.slice(0, 3),
    );
    throw error;
  } finally {
    await page.context().close();
  }
}

try {
  await check(false);
  await check(true);
} finally {
  await browser.close();
}
