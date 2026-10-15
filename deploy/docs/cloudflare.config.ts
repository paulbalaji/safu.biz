import { defineConfig } from "cf/config";

export default defineConfig(({ mode }) => ({
  worker: {
    name: mode === "prod" ? "safu-docs" : "safu-docs-preview",
    compatibilityDate: "2026-10-15",
    workersDev: true,
    previewUrls: false,
    domains: mode === "prod" ? ["docs.safu.biz"] : [],
  },
}));
