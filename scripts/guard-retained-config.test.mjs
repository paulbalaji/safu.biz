import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import test from "node:test";
import {
  guardGeneratedWorkerConfig,
  validateGeneratedWorkerConfig,
} from "./guard-retained-config.mjs";

// Representative emitted cf build JSON, independent from the config factory.
const emitted = {
  name: "safu-app",
  compatibilityDate: "2026-10-15",
  assets: { notFoundHandling: "single-page-application", runWorkerFirst: true },
  domains: ["app.safu.biz"],
  limits: { cpuMs: 250 },
  workersDev: true,
  previewUrls: false,
  env: {
    ASSETS: { type: "assets" },
    SAFE_IMPORT_JOBS: { type: "durable-object", worker: "safu-app", exportName: "SafeImportJob" },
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
    SAFU_RPC_URLS_JSON: { type: "text", value: "{}" },
  },
  exports: {
    SafeImportJob: { type: "durable-object", storage: "sqlite" },
    SafeImportArchive: { type: "durable-object", storage: "sqlite" },
    SafeImportArchiveAdmission: { type: "durable-object", storage: "sqlite" },
  },
  manifest: {
    type: "complete",
    mainModule: "worker.js",
    modules: { "worker.js": { type: "esm" }, "worker.js.map": { type: "sourcemap" } },
  },
};

test("accepts exact production config with either private discovery mode", () => {
  validateGeneratedWorkerConfig(emitted);
  const authenticated = structuredClone(emitted);
  authenticated.env.SAFE_API_KEY = { type: "secret" };
  validateGeneratedWorkerConfig(authenticated);
});

const mutations = [
  [
    "stale default-off",
    (v) => {
      delete v.env.SAFE_IMPORT_ARCHIVES;
      delete v.env.SAFE_IMPORT_ARCHIVE_ADMISSION;
      delete v.exports.SafeImportArchive;
      delete v.exports.SafeImportArchiveAdmission;
    },
  ],
  [
    "missing archive binding",
    (v) => {
      delete v.env.SAFE_IMPORT_ARCHIVES;
    },
  ],
  [
    "missing admission binding",
    (v) => {
      delete v.env.SAFE_IMPORT_ARCHIVE_ADMISSION;
    },
  ],
  [
    "missing job",
    (v) => {
      delete v.env.SAFE_IMPORT_JOBS;
    },
  ],
  [
    "missing export",
    (v) => {
      delete v.exports.SafeImportArchiveAdmission;
    },
  ],
  [
    "swapped classes",
    (v) => {
      v.env.SAFE_IMPORT_ARCHIVES.exportName = "SafeImportArchiveAdmission";
      v.env.SAFE_IMPORT_ARCHIVE_ADMISSION.exportName = "SafeImportArchive";
    },
  ],
  [
    "foreign worker",
    (v) => {
      v.env.SAFE_IMPORT_ARCHIVES.worker = "foreign";
    },
  ],
  [
    "renamed class",
    (v) => {
      v.exports.OtherArchive = v.exports.SafeImportArchive;
      delete v.exports.SafeImportArchive;
    },
  ],
  [
    "non-SQLite storage",
    (v) => {
      v.exports.SafeImportArchive.storage = "kv";
    },
  ],
  [
    "CPU increase",
    (v) => {
      v.limits.cpuMs = 251;
    },
  ],
  [
    "CPU absent",
    (v) => {
      delete v.limits;
    },
  ],
  [
    "preview scope",
    (v) => {
      v.name = "safu-app-preview";
      v.domains = [];
    },
  ],
  [
    "foreign domain",
    (v) => {
      v.domains = ["other.example"];
    },
  ],
  [
    "public Alchemy",
    (v) => {
      v.env.ALCHEMY_API_KEY = { type: "text", value: "secret-canary" };
    },
  ],
  [
    "provider override",
    (v) => {
      v.env.SAFU_RPC_URLS_JSON.value = '{"1":"https://private.invalid/secret-canary"}';
    },
  ],
  [
    "public discovery",
    (v) => {
      v.env.SAFE_API_KEY = { type: "text", value: "secret-canary" };
    },
  ],
  [
    "publication",
    (v) => {
      v.env.PUBLICATION_ARCHIVE = {
        type: "durable-object",
        worker: "safu-app",
        exportName: "PublicationArchive",
      };
    },
  ],
  [
    "publication text",
    (v) => {
      v.env.SAFU_LOCAL_PUBLICATIONS_JSON = { type: "text", value: "{}" };
    },
  ],
  [
    "D1",
    (v) => {
      v.env.INDEX = { type: "d1", id: "private-id" };
    },
  ],
  [
    "extra export",
    (v) => {
      v.exports.Publisher = { type: "durable-object", storage: "sqlite" };
    },
  ],
  [
    "usage override",
    (v) => {
      v.usageModel = "unbound";
    },
  ],
  [
    "asset routing",
    (v) => {
      v.assets.runWorkerFirst = false;
    },
  ],
  [
    "incomplete bundle",
    (v) => {
      v.manifest.type = "partial";
    },
  ],
];
for (const [name, mutate] of mutations) {
  test(`refuses ${name} without reflecting values`, () => {
    const value = structuredClone(emitted);
    mutate(value);
    assert.throws(() => validateGeneratedWorkerConfig(value), {
      message: "Retained production configuration refused.",
    });
  });
}

test("bounds file reads and CLI output, refusing malformed, oversized and nonregular input", () => {
  const root = mkdtempSync(join(tmpdir(), "safu-retained-config-"));
  try {
    const path = join(root, "worker.config.json");
    const script = fileURLToPath(new URL("./guard-retained-config.mjs", import.meta.url));
    writeFileSync(path, JSON.stringify(emitted));
    guardGeneratedWorkerConfig(path);
    const run = (target) =>
      spawnSync(process.execPath, [script, target], {
        encoding: "utf8",
        timeout: 5000,
        maxBuffer: 4096,
      });
    const passed = run(path);
    assert.equal(passed.status, 0);
    assert.equal(passed.stdout, "Retained production configuration verified.\n");
    assert.equal(passed.stderr, "");
    const link = join(root, "link");
    symlinkSync(path, link);
    const directory = join(root, "directory");
    mkdirSync(directory);
    for (const target of [link, directory, join(root, "absent")]) {
      assert.throws(() => guardGeneratedWorkerConfig(target), /configuration refused/u);
    }
    for (const text of [
      "secret-canary",
      "x".repeat(65537),
      JSON.stringify({ private: "secret-canary" }),
    ]) {
      writeFileSync(path, text);
      const result = run(path);
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "Retained production configuration refused.\n");
    }
    // Exact byte boundary still permits harmless JSON whitespace.
    const json = JSON.stringify(emitted);
    writeFileSync(path, json.padEnd(65536));
    guardGeneratedWorkerConfig(path);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
