import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
const base = process.argv[2] || "http://127.0.0.1:4418/";
for (const engine of [chromium, webkit]) {
  const b = await engine.launch();
  try {
    for (const width of [390, 1360, 320]) {
      const touch = width < 800;
      const p = await b.newPage({
        viewport: { width, height: 880 },
        hasTouch: touch,
        isMobile: touch,
      });
      p.setDefaultTimeout(45000);
      const errors = [];
      p.on("pageerror", (err) => errors.push(err.message));
      p.on("request", (r) => {
        if (
          new URL(r.url()).origin !== new URL(base).origin ||
          (/sw\.js|net_wasm|bridge\.js$/.test(r.url()) &&
            !r.url().includes("snippets"))
        )
          errors.push(r.url());
      });
      await p.goto(base);
      await p.waitForSelector("#nativeGlass iframe");
      await p.click("#quickInstall");
      await p.waitForSelector("#computer[data-phase=pending]");
      const screen = async (name) => {
        await p.waitForSelector('#showcase[data-screen="' + name + '"]');
        console.log(engine.name(), width, name);
      };
      await screen("pending");
      await p.locator(".device").scrollIntoViewIfNeeded();
      const frame = p.locator("#nativeGlass iframe");
      const shot = async (name) =>
        p.locator(".device").screenshot({
          path: "target/wasm-" + engine.name() + width + "-" + name + ".png",
        });
      await p.waitForTimeout(450);
      await shot("initial");
      const press = async (x, y) => {
        const box = await frame.boundingBox();
        const px = box.x + (x * box.width) / 390,
          py = box.y + (y * box.height) / 764;
        if (touch) await p.touchscreen.tap(px, py);
        else await p.mouse.click(px, py);
        await p.waitForTimeout(430);
      };
      await press(83, 540);
      await p.waitForSelector("#computer[data-phase=linked]");
      await p.click("#playTour");
      await shot("decision");
      await screen("approved");
      await press(146, 726);
      await screen("audit");
      await press(239, 726);
      await screen("vault");
      await press(328, 726);
      await screen("settings");
      await press(55, 726);
      await screen("approved");
      await press(302, 32);
      await screen("shell");
      await shot("shell");
      await p.click("#floatPhone");
      await p.click("#dockPhone");
      await screen("shell");
      await p.click("#resetPhone");
      await screen("pending");
      assert.deepEqual(errors, []);
      assert.ok(
        await p.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      console.log(engine.name(), width, "PASS");
      await p.close();
    }
  } finally {
    await b.close();
  }
}
