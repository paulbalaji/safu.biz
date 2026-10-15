import { bindings, defineConfig } from "cf/config";

export default defineConfig(({ mode }) => ({
  worker: {
    name: mode === "prod" ? "safu-app" : "safu-app-preview",
    entrypoint: "./src/index.ts",
    compatibilityDate: "2026-10-15",
    workersDev: true,
    previewUrls: false,
    // This execution workload requires Workers Paid. Free-plan uploads reject
    // an explicit CPU budget rather than silently relying on burst tolerance.
    limits: { cpuMs: 250 },
    domains: mode === "prod" ? ["app.safu.biz"] : [],
    assets: { runWorkerFirst: true, notFoundHandling: "single-page-application" },
    env: {
      ASSETS: bindings.assets(),
      ALCHEMY_API_KEY: bindings.secret(),
      ...(process.env.SAFU_AUTHENTICATED_DISCOVERY === "1"
        ? { SAFE_API_KEY: bindings.secret() }
        : {}),
      SAFU_RPC_URLS_JSON: bindings.text(process.env.SAFU_RPC_URLS_JSON ?? "{}"),
    },
  },
}));
