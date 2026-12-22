import { defineConfig } from "cf/config";

export default defineConfig(({ mode }) => ({
  worker: {
    name: mode === "prod" ? "safu-marketing" : "safu-marketing-preview",
    compatibilityDate: "2026-10-15",
    workersDev: false,
    previewUrls: false,
    domains: mode === "prod" ? ["safu.pbio.xyz"] : [],
  },
}));
