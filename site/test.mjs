import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
const url = process.argv[2] || "http://127.0.0.1:4418/";
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch(
    engine === chromium ? { args: ["--enable-unsafe-swiftshader"] } : {},
  );
  try {
    const desktop = engine === chromium;
    const p = await browser.newPage({
      viewport: desktop
        ? { width: 1440, height: 900 }
        : { width: 390, height: 844 },
      reducedMotion: "reduce",
    });
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.setDefaultTimeout(30000);
    await p.goto(new URL("/chapters.html", url).href);
    await p.waitForSelector('main[data-rune="ready"]');
    for (const [width, height] of [
      [375, 667],
      [844, 390],
      [390, 844],
      [1440, 900],
    ]) {
      await p.setViewportSize({ width, height });
      for (const id of ["#start", "#demo", "#skip"]) {
        const box = await p.locator(id).boundingBox();
        assert(
          box &&
            box.x >= 0 &&
            box.x + box.width <= width + 1 &&
            box.y + box.height <= height + 1,
          id + " clipped at " + width,
        );
      }
    }
    if (!desktop) await p.setViewportSize({ width: 390, height: 844 });
    if (!process.env.NO_FILM) {
      await p.click("#start");
      await p.waitForFunction(() => {
        const v = document.querySelector("dialog video");
        return v?.currentTime > 0 && v.duration > 100;
      });
      await p.evaluate(
        () => (document.querySelector("dialog video").currentTime = 98),
      );
      await p.waitForFunction(
        () => document.querySelector("dialog video")?.currentTime > 98.1,
      );
      await p.click("#close");
    }
    await p.click("#index");
    const rows = p.locator(".chapterList button");
    assert.equal(await rows.count(), 10);
    assert.equal(await rows.first().getAttribute("aria-current"), "page");
    await p.getByRole("button", { name: "Unread" }).click();
    assert.equal(await rows.count(), 9);
    await p.keyboard.press("Home");
    await p.keyboard.press("ArrowDown");
    await p.keyboard.press("Enter");
    await p.waitForSelector('main[data-page="2"]');
    await p.click("#prev");
    await p.waitForSelector('main[data-page="1"]');
    await p.click("#index");
    await p.getByRole("button", { name: "Unread" }).click();
    assert.equal(await rows.count(), 7);
    await p.getByRole("button", { name: "All chapters" }).click();
    await rows.nth(1).click();
    for (let i = 1; i <= 9; i++) {
      await p.waitForSelector('main[data-page="' + i + '"]');
      if (i === 4) {
        await p.click("article .cta");
        await p.waitForSelector("#scene canvas");
      }
      if (i === 5) {
        for (let k = 0; k < 2; k++) {
          await p.waitForFunction(
            () => document.querySelector("#scene video")?.currentTime > 0.05,
          );
          if (!k) await p.click("#scene button");
        }
      }
      if (i === 6) {
        await p.click("article .cta");
        await p.click(desktop ? "article .cta" : ".fold");
        await p.waitForFunction(() =>
          document.querySelector("article h2").textContent.includes("agents"),
        );
      }
      await p.click("article .cta");
    }
    await p.waitForSelector("#cover");
    await p.click("#index");
    await p.getByRole("button", { name: "Unread" }).click();
    assert.equal(await rows.count(), 0);
    await p.keyboard.press("Escape");
    await p.locator("#track button").nth(9).click();
    await p.waitForSelector('main[data-page="9"]');
    await p.getByRole("button", { name: "Restart" }).click();
    await p.waitForSelector("#cover");
    assert.deepEqual(errors, []);
    console.log(
      engine.name(),
      "PASS — cover, chapters, bottle, video, poker and replay",
    );
  } finally {
    await browser.close();
  }
}
