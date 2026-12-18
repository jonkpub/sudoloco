import { Resvg } from "@resvg/resvg-js";
import { build } from "esbuild";
import fs from "node:fs";
import { once } from "node:events";
import { spawn } from "node:child_process";
const shots = JSON.parse(fs.readFileSync("target/timeline.json"));
await build({
  entryPoints: ["film/frames.js"],
  bundle: true,
  external: ["qrcode"],
  platform: "node",
  format: "esm",
  loader: { ".svg": "text" },
  outfile: "target/frames" + (process.env.SLOT || 0) + ".mjs",
});
const { frame } = await import(
  "../target/frames" + (process.env.SLOT || 0) + ".mjs"
);
function time(f) {
  return new Date((f * 1000) / 24).toISOString().slice(11, 23);
}
let vtt = "WEBVTT\n\n";
for (const s of shots) {
  const words = s.words.split(" "),
    n = Math.ceil(s.words.length / 63);
  for (let i = 0; i < n; i++) {
    const from = Math.round((i * words.length) / n),
      to = Math.round(((i + 1) * words.length) / n);
    vtt +=
      time(s.start + 4 + (from * s.levels.length) / words.length) +
      " --> " +
      time(s.start + 4 + (to * s.levels.length) / words.length) +
      "\n" +
      words.slice(from, to).join(" ") +
      "\n\n";
  }
}
fs.writeFileSync("public/noir.vtt", vtt.trimEnd() + "\n");
const fonts = {
  loadSystemFonts: false,
  fontFiles: [
    "/System/Library/Fonts/Supplemental/Impact.ttf",
    "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
    "/System/Library/Fonts/Menlo.ttc",
  ],
  defaultFontFamily: "Arial",
};
const render = (s, i) => new Resvg(frame(s, i), { font: fonts }).render();
if (process.argv.includes("--proof")) {
  for (const s of shots)
    fs.writeFileSync(
      "target/" + s.name + ".png",
      render(s, Math.floor(s.n * 0.55)).asPng(),
    );
} else {
  const q = shots.filter(
    (_, i) =>
      i % Number(process.env.JOBS || 1) === Number(process.env.SLOT || 0),
  );
  async function work() {
    while (q.length) {
      const s = q.shift(),
        path = "target/" + s.name + ".mp4";
      if (process.argv.includes("--resume") && fs.existsSync(path)) continue;
      const proc = spawn(
        "ffmpeg",
        [
          "-loglevel",
          "error",
          "-y",
          "-f",
          "rawvideo",
          "-pix_fmt",
          "rgba",
          "-s",
          "1280x720",
          "-r",
          "24",
          "-i",
          "-",
          "-vcodec",
          "libx264",
          "-threads",
          "2",
          "-crf",
          "21",
          "-preset",
          "fast",
          "-pix_fmt",
          "yuv420p",
          path,
        ],
        { stdio: ["pipe", "ignore", "inherit"] },
      );
      const exit = once(proc, "exit");
      for (let j = 0; j < s.n; j++)
        if (!proc.stdin.write(render(s, j).pixels))
          await once(proc.stdin, "drain");
      proc.stdin.end();
      if ((await exit)[0]) throw Error(s.name);
      console.log(s.name);
    }
  }
  await work();
  fs.writeFileSync(
    "target/shots.txt",
    shots.map((s) => "file " + s.name + ".mp4").join("\n"),
  );
}
