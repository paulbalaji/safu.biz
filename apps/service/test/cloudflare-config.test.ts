import { afterEach, describe, expect, it } from "vitest";
import config from "../cloudflare.config.js";

const originalRetained = process.env.SAFU_RETAINED_IMPORTS;
const originalDiscovery = process.env.SAFU_AUTHENTICATED_DISCOVERY;

function production() {
  return config({ mode: "prod", isPreview: false }).worker;
}

afterEach(() => {
  if (originalRetained === undefined) delete process.env.SAFU_RETAINED_IMPORTS;
  else process.env.SAFU_RETAINED_IMPORTS = originalRetained;
  if (originalDiscovery === undefined) delete process.env.SAFU_AUTHENTICATED_DISCOVERY;
  else process.env.SAFU_AUTHENTICATED_DISCOVERY = originalDiscovery;
});

describe("retained import deployment configuration", () => {
  it.each([undefined, "", "0", "1", "true", "arbitrary"])(
    "retains exactly the qualified resources regardless of the obsolete flag (%s)",
    (value) => {
      if (value === undefined) delete process.env.SAFU_RETAINED_IMPORTS;
      else process.env.SAFU_RETAINED_IMPORTS = value;
      delete process.env.SAFU_AUTHENTICATED_DISCOVERY;
      const worker = production();

      expect(worker.exports).toEqual({
        SafeImportJob: { type: "durable-object", storage: "sqlite" },
        SafeImportArchive: { type: "durable-object", storage: "sqlite" },
        SafeImportArchiveAdmission: { type: "durable-object", storage: "sqlite" },
      });
      expect(worker.env).toEqual({
        ASSETS: { type: "assets" },
        SAFE_IMPORT_JOBS: {
          type: "durable-object",
          worker: "safu-app",
          exportName: "SafeImportJob",
        },
        SAFE_IMPORT_ARCHIVES: {
          type: "durable-object",
          worker: "safu-app",
          exportName: "SafeImportArchive",
        },
        SAFE_IMPORT_ARCHIVE_ADMISSION: {
          type: "durable-object",
          worker: "safu-app",
          exportName: "SafeImportArchiveAdmission",
        },
        ALCHEMY_API_KEY: { type: "secret" },
        SAFU_RPC_URLS_JSON: { type: "text", value: process.env.SAFU_RPC_URLS_JSON ?? "{}" },
      });
      expect(worker.limits).toEqual({ cpuMs: 250 });
      expect(worker.name).toBe("safu-app");
      expect(worker.domains).toEqual(["app.safu.biz"]);
    },
  );

  it.each([undefined, "0", "1"])("keeps authenticated discovery independent (%s)", (value) => {
    if (value === undefined) delete process.env.SAFU_AUTHENTICATED_DISCOVERY;
    else process.env.SAFU_AUTHENTICATED_DISCOVERY = value;
    const worker = production();
    expect(worker.env.SAFE_API_KEY).toEqual(value === "1" ? { type: "secret" } : undefined);
    expect(worker.env.ALCHEMY_API_KEY).toEqual({ type: "secret" });
    expect(worker.env.SAFE_IMPORT_ARCHIVES).toBeDefined();
    expect(worker.env.SAFE_IMPORT_ARCHIVE_ADMISSION).toBeDefined();
  });

  it("keeps preview namespaces self-bound with the same class identities", () => {
    const worker = config({ mode: "dev", isPreview: true }).worker;
    expect(worker.name).toBe("safu-app-preview");
    expect(worker.domains).toEqual([]);
    for (const name of [
      "SAFE_IMPORT_JOBS",
      "SAFE_IMPORT_ARCHIVES",
      "SAFE_IMPORT_ARCHIVE_ADMISSION",
    ] as const) {
      expect(worker.env[name].worker).toBe("safu-app-preview");
    }
    expect(worker.exports).toEqual(production().exports);
  });
});
