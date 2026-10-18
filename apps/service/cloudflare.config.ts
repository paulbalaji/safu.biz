import { bindings, exports, defineConfig } from "cf/config";

export default defineConfig(({ mode }) => {
  const retainedImports = process.env.SAFU_RETAINED_IMPORTS === "1";
  return {
    worker: {
      name: mode === "prod" ? "safu-app" : "safu-app-preview",
      entrypoint: "./src/worker.ts",
      compatibilityDate: "2026-10-15",
      workersDev: true,
      previewUrls: false,
      // This execution workload requires Workers Paid. Free-plan uploads reject
      // an explicit CPU budget rather than silently relying on burst tolerance.
      limits: { cpuMs: 250 },
      domains: mode === "prod" ? ["app.safu.biz"] : [],
      exports: {
        SafeImportJob: exports.durableObject({ storage: "sqlite" }),
        ...(retainedImports
          ? {
              SafeImportArchive: exports.durableObject({ storage: "sqlite" }),
              SafeImportArchiveAdmission: exports.durableObject({ storage: "sqlite" }),
            }
          : {}),
      },
      assets: { runWorkerFirst: true, notFoundHandling: "single-page-application" },
      env: {
        ASSETS: bindings.assets(),
        SAFE_IMPORT_JOBS: bindings.durableObject({
          worker: mode === "prod" ? "safu-app" : "safu-app-preview",
          exportName: "SafeImportJob",
        }),
        ...(retainedImports
          ? {
              SAFE_IMPORT_ARCHIVES: bindings.durableObject({
                worker: mode === "prod" ? "safu-app" : "safu-app-preview",
                exportName: "SafeImportArchive",
              }),
              SAFE_IMPORT_ARCHIVE_ADMISSION: bindings.durableObject({
                worker: mode === "prod" ? "safu-app" : "safu-app-preview",
                exportName: "SafeImportArchiveAdmission",
              }),
            }
          : {}),
        ALCHEMY_API_KEY: bindings.secret(),
        ...(process.env.SAFU_AUTHENTICATED_DISCOVERY === "1"
          ? { SAFE_API_KEY: bindings.secret() }
          : {}),
        SAFU_RPC_URLS_JSON: bindings.text(process.env.SAFU_RPC_URLS_JSON ?? "{}"),
      },
    },
  };
});
