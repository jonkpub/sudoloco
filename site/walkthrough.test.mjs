import { webkit, chromium } from "playwright";
import assert from "node:assert/strict";
const browser = await (
  process.argv[3] === "chromium" ? chromium : webkit
).launch({
  args: process.argv[3] === "chromium" ? ["--enable-unsafe-swiftshader"] : [],
});
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 560 } });
  const errors = [];
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.log(e.message);
  });
  await page.goto(
    new URL("/after-hours?play=1", process.argv[2] || "http://127.0.0.1:4418")
      .href,
  );
  let previous = "",
    states = new Set();
  for (let i = 0; i < 250; i++) {
    const state = await page.evaluate(() => [
      document.querySelector("#night").dataset.mode,
      document.querySelector("#room").dataset.guide || "",
      document.querySelector("#missions")?.dataset.step || "",
      Math.floor(document.querySelector("#seek").value / 5) * 5,
      document.querySelector("dialog").open,
    ]);
    const current = state.join("/");
    if (current !== previous) console.log(i, current);
    if (previous.startsWith("desk/") && state[0] === "film")
      assert.equal(state[3], 55, "resume the soundtrack at the desk cut");
    previous = current;
    states.add(state[1]);
    states.add(state[2]);
    if (state[4] && state[0] === "title") break;
    await page.waitForTimeout(1000);
  }
  assert.match(previous, /^title.*true$/);
  for (const beat of [
    "1",
    "2",
    "3",
    "4",
    "5",
    "6",
    "activity",
    "shell",
    "peek",
    "passed",
  ])
    assert.ok(states.has(beat), beat);
  assert.deepEqual(errors, []);
  console.log("PASS unattended walkthrough");
} finally {
  await browser.close();
}
