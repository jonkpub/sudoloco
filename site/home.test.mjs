import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
const url = new URL(process.argv[2] || "http://127.0.0.1:4418/");
const engine = process.argv[3] === "chromium" ? chromium : webkit;
const browser = await engine.launch(
  engine === chromium ? { args: ["--enable-unsafe-swiftshader"] } : {},
);
mkdirSync("target", { recursive: true });
try {
  for (const [width, height] of [
    [1360, 850],
    [390, 844],
  ]) {
    const phone = width < 600;
    const page = await browser.newPage({
      viewport: { width, height },
      isMobile: phone,
      hasTouch: phone,
    });
    const errors = [];
    let runtime = false;
    page.setDefaultTimeout(65000);
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      if (/night\.js|\.iso|soma\.json/.test(r.url())) runtime = true;
    });
    await page.goto(url.href);
    await page.evaluate(() => document.fonts.ready);
    assert.ok(
      await page.locator(".art > img").evaluate((i) => i.naturalWidth > 0),
    );
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    await page.locator(".mobile img").evaluate((img) => img.decode());
    const features = page.locator("#features li a");
    assert.deepEqual(
      await features.evaluateAll((links) => links.map((link) => link.hash)),
      ["#activity", "#peek", "#shell", "#approvals"],
    );
    assert.ok(
      await features
        .last()
        .evaluate((link) => link.getBoundingClientRect().bottom < innerHeight),
    );
    assert.equal(
      await page.locator("#architecture figure svg[role=img]").count(),
      2,
    );
    await page.screenshot({
      path: "target/landing" + width + ".jpg",
      quality: 95,
    });
    if (phone) await page.click("#toggle");
    await page.click('nav a[href="/#architecture"]');
    await page.locator("#arch-title").waitFor();
    assert.ok(
      await page
        .locator("#arch-title")
        .evaluate((el) => el.getBoundingClientRect().top < innerHeight),
    );
    await page.evaluate(() => window.scrollTo(0, 0));
    const screen = page.locator(".mobile img");
    const capture = page.locator("#capture");
    const original = await page.request.get(
      await screen.evaluate((i) => i.src),
    );
    assert.ok(
      (await original.body()).equals(readFileSync("public/activity.png")),
    );
    assert.deepEqual(
      await screen.evaluate((i) => [i.naturalWidth, i.naturalHeight]),
      [786, 1704],
    );
    await page.click(".mobile");
    await capture.waitFor();
    assert.equal(
      await capture.locator("img").getAttribute("src"),
      await screen.getAttribute("src"),
    );
    if (phone) {
      await page.setViewportSize({ width: 568, height: 320 });
      const zoom = await capture.locator("img").boundingBox();
      const close = await capture.locator("button").boundingBox();
      assert.ok(zoom.width >= 320 && close.x >= zoom.x + zoom.width);
      await capture.locator(".btn").scrollIntoViewIfNeeded();
      assert.ok(
        await capture
          .locator(".btn")
          .evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight),
      );
      await page.setViewportSize({ width, height });
    }
    await page.keyboard.press("Escape");
    await capture.waitFor({ state: "hidden" });
    await page.click('a[href="/docs#peek"]');
    await page.locator("#peek h1").waitFor();
    await page.locator("#results[data-rune=ready]").waitFor();
    assert.ok(await page.locator("#peek").isVisible());
    await page.fill("#search", "git status");
    await page.press("#search", "Enter");
    await page.locator("#shell h1").waitFor();
    await page.screenshot({ path: "target/manual" + width + ".jpg" });
    for (const id of [
      "setup",
      "pair",
      "activity",
      "approvals",
      "faq",
      "about",
      "intro",
    ]) {
      await page.locator('#results a[href="#' + id + '"]').click();
      await page.locator("#" + id + " h1").waitFor();
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
    }
    assert.equal(runtime, false);
    await page.click("header .logo");
    await page.click(".portal");
    await page.locator('#missions[data-rune="ready"][data-step="1"]').waitFor();
    assert.equal(
      await page.locator("#night").getAttribute("data-mode"),
      "film",
    );
    await page.locator("#missions .decisions button").first().click();
    await page.waitForSelector(
      '#night[data-mode="play"] #missions[data-state="result"]',
    );
    await page.click("#menu");
    await page.getByRole("button", { name: "Sudoloco home" }).click();
    await page.click('a.btn[href="/after-hours#desk"]');
    await page.waitForSelector('#room[data-cut="interactive"]');
    assert.deepEqual(errors, []);
    console.log(
      engine.name(),
      width,
      "PASS product, docs, search, portal, mission and desktop",
    );
    await page.context().close();
  }
} finally {
  await browser.close();
}
