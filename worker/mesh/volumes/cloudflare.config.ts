import { defineConfig, defineWorker } from "@cloudflare/config";
const name = "sudoloco-mesh-volumes-preview";
const sqlite = { type: "durable-object", storage: "sqlite" } as const;
const bind = (exportName: string) => ({
  type: "durable-object" as const,
  worker: name,
  exportName,
});
export default defineConfig({
  worker: defineWorker({
    name,
    compatibilityDate: "2026-06-01",
    entrypoint: "./index.mjs",
    workersDev: true,
    previewUrls: false,
    assets: { runWorkerFirst: ["/v2/*"] },
    exports: { Machine: sqlite, TaskHost: sqlite, Volume: sqlite },
    env: {
      ASSETS: { type: "assets" },
      MACHINES: bind("Machine"),
      HOSTS: bind("TaskHost"),
      VOLUMES: bind("Volume"),
    },
  }),
});
