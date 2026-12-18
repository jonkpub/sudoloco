import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./relay.js" with { type: "cf-worker" };
const name = "sudoloco-noir-review";
export default defineConfig({
  worker: {
    name,
    entrypoint,
    compatibilityDate: "2026-12-01",
    workersDev: true,
    previewUrls: true,
    assets: {
      notFoundHandling: "404-page",
      runWorkerFirst: [
        "/pair/*",
        "/noir.mp4",
        "/features.mp4",
        "/night.m4a",
        "/setup.mp4",
      ],
    },
    env: {
      ASSETS: bindings.assets(),
      ROOMS: bindings.durableObject({ worker: name, exportName: "DemoRoom" }),
    },
    exports: { DemoRoom: exports.durableObject({ storage: "sqlite" }) },
  },
});
