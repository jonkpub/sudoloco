const { webkit } = require("playwright");
(async () => {
  const b = await webkit.launch();
  try {
    const p = await b.newPage({ viewport: { width: 720, height: 440 } });
    await p.goto(
      new URL("/after-hours?manual", process.argv[2] || "http://127.0.0.1:4418/").href,
    );
    await p.waitForSelector("[data-motion=soma]");
    await p.click("#enter");
    await p.keyboard.down("d");
    await p.waitForFunction(
      () => +document.querySelector("main").dataset.x > 5,
    );
    await p.keyboard.up("d");
    await p.keyboard.down("Shift");
    await p.keyboard.down("w");
    for (const z of [-6, -24, -46, -60, -85]) {
      await p.waitForFunction(
        (barrier) =>
          Number(document.querySelector("main").dataset.z) < barrier + 2.48,
        z,
        { timeout: 30000 },
      );
      await p.keyboard.press("Space");
      await p.waitForFunction(
        (barrier) =>
          Number(document.querySelector("main").dataset.z) < barrier - 0.7,
        z,
        { timeout: 6000 },
      );
      console.log("cleared", z);
    }
    await p.waitForSelector("dialog[open]", { timeout: 35000 });
    await p.getByRole("heading", { name: "Home at last" }).waitFor();
    console.log("Hotel reached");
  } catch (e) {
    console.log(
      await b
        .contexts()[0]
        .pages()[0]
        .locator("main")
        .evaluate((el) => ({ ...el.dataset })),
    );
    throw e;
  } finally {
    await b.close();
  }
})();
