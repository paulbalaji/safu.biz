import { afterEach, describe, expect, it } from "vitest";
import config from "../cloudflare.config.js";

const retained = ["SafeImportArchive", "SafeImportArchiveAdmission"] as const;
const retainedBindings = ["SAFE_IMPORT_ARCHIVES", "SAFE_IMPORT_ARCHIVE_ADMISSION"] as const;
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
  it.each([undefined, "", "0", "true"])(
    "keeps archive resources disabled unless explicitly enabled (%s)",
    (value) => {
      if (value === undefined) delete process.env.SAFU_RETAINED_IMPORTS;
      else process.env.SAFU_RETAINED_IMPORTS = value;
      const worker = production();

      expect(worker.exports.SafeImportJob).toEqual({ type: "durable-object", storage: "sqlite" });
      expect(worker.env.SAFE_IMPORT_JOBS).toEqual({
        type: "durable-object",
        worker: "safu-app",
        exportName: "SafeImportJob",
      });
      for (const name of retained) expect(worker.exports).not.toHaveProperty(name);
      for (const name of retainedBindings) expect(worker.env).not.toHaveProperty(name);
      expect(worker.env.ALCHEMY_API_KEY).toEqual({ type: "secret" });
      expect(worker.limits).toEqual({ cpuMs: 250 });
    },
  );

  it("adds exactly the two qualified archive resources for explicit opt-in", () => {
    process.env.SAFU_RETAINED_IMPORTS = "1";
    const worker = production();

    expect(Object.keys(worker.exports).sort()).toEqual([
      "SafeImportArchive",
      "SafeImportArchiveAdmission",
      "SafeImportJob",
    ]);
    expect(worker.exports.SafeImportArchive).toEqual({ type: "durable-object", storage: "sqlite" });
    expect(worker.exports.SafeImportArchiveAdmission).toEqual({
      type: "durable-object",
      storage: "sqlite",
    });
    expect(worker.env.SAFE_IMPORT_ARCHIVES).toEqual({
      type: "durable-object",
      worker: "safu-app",
      exportName: "SafeImportArchive",
    });
    expect(worker.env.SAFE_IMPORT_ARCHIVE_ADMISSION).toEqual({
      type: "durable-object",
      worker: "safu-app",
      exportName: "SafeImportArchiveAdmission",
    });
  });

  it("keeps authenticated discovery independent from retained activation", () => {
    process.env.SAFU_RETAINED_IMPORTS = "1";
    process.env.SAFU_AUTHENTICATED_DISCOVERY = "1";
    const worker = production();

    expect(worker.env.SAFE_API_KEY).toEqual({ type: "secret" });
    expect(worker.env.ALCHEMY_API_KEY).toEqual({ type: "secret" });
    expect(worker.env.SAFE_IMPORT_ARCHIVES).toBeDefined();
    expect(worker.env.SAFE_IMPORT_ARCHIVE_ADMISSION).toBeDefined();
  });
});
