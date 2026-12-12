import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [cloudflare()],
  // The Rune PWA is built by the Rust toolchain into <repo>/dist/web.
  // Vite serves those prebuilt files as the Worker's static assets
  // (the directory is absent until `cargo build` produces it; that is fine).
  publicDir: "../dist/web",
});
