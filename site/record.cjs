const { chromium } = require("playwright");
(async () => {
  const b = await chromium.launch({
    args: ["--enable-unsafe-webgpu", "--use-angle=swiftshader"],
  });
  try {
    const p = await b.newPage({
      viewport: { width: 390, height: 844 },
      colorScheme: "dark",
      hasTouch: true,
      recordVideo: { dir: "target/video", size: { width: 390, height: 844 } },
    });
    p.on("pageerror", (e) => console.log(e.message.slice(0, 100)));
    await p.goto("http://127.0.0.1:18765/");
    await p.waitForFunction(
      () => window.stWasm && !document.querySelector("#status"),
    );
    async function shot(i) {
      await p.waitForTimeout(3900);
      await p.screenshot({ path: "target/s" + i + ".png" });
    }
    await shot(0);
    await p.touchscreen.tap(180, 793);
    await shot(1);
    await p.touchscreen.tap(180, 753);
    await shot(2);
    await p.close();
    console.log(await p.video().path());
  } finally {
    await b.close();
  }
})();
