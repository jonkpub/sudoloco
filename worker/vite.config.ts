import { cloudflare } from "@cloudflare/vite-plugin";
import { existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { defineConfig, type Plugin } from "vite";

// Workers limits individual assets to 25 MiB. Only transform the staged
// client files; local builds and the Mesh staging script use the raw module.
function packWasm(): Plugin {
  return {
    name: "sudoloco-pack-wasm",
    apply: "build",
    writeBundle({ dir }) {
      if (!dir || this.environment.name !== "client") return;
      const wasm = join(dir, "app_bg.wasm");
      if (!existsSync(wasm) || statSync(wasm).size <= 25 * 1024 * 1024) return;
      const index = join(dir, "index.html");
      const sw = join(dir, "sw.js");
      const html = readFileSync(index, "utf8");
      const script = readFileSync(sw, "utf8");
      if (!html.includes("await init();") || !script.includes("'./app_bg.wasm'")) {
        throw new Error("PWA startup or offline cache changed; check compressed WASM loader");
      }
      const packed = gzipSync(readFileSync(wasm), { level: 9 });
      if (packed.length > 25 * 1024 * 1024) throw new Error("Compressed WASM exceeds Workers asset limit");
      writeFileSync(`${wasm}.gz`, packed);
      writeFileSync(index, html.replace("await init();", `await init({ module_or_path: fetch('./app_bg.wasm.gz').then(response => {
        if (!response.ok || !response.body) throw new Error('Could not load the app');
        return new Response(response.body.pipeThrough(new DecompressionStream('gzip')), {
          headers: {'Content-Type': 'application/wasm'}
        });
      }) });`));
      writeFileSync(sw, script.replace("'./app_bg.wasm'", "'./app_bg.wasm.gz'")
        .replace("const CACHE = 'sudoloco-", "const CACHE = 'sudoloco-gzip-"));
      unlinkSync(wasm);
    },
  };
}

export default defineConfig({
  plugins: [cloudflare(), packWasm()],
  // The Rune PWA is built by the Rust toolchain into <repo>/dist/web.
  // Vite serves those prebuilt files as the Worker's static assets
  // (the directory is absent until `cargo build` produces it; that is fine).
  publicDir: "../dist/web",
});
