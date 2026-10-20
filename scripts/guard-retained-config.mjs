import assert from "node:assert/strict";
import { constants, closeSync, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const maximumBytes = 64 * 1024;
const refusal = "Retained production configuration refused.";

// Compare the emitted cf build contract, not just the presence of two bindings.
// A historical default-off artifact must never be deployed over retained data.
export function validateGeneratedWorkerConfig(value) {
  try {
    const optionalDiscovery = Object.hasOwn(value.env, "SAFE_API_KEY")
      ? { SAFE_API_KEY: { type: "secret" } }
      : {};
    assert.deepStrictEqual(value, {
      name: "safu-app",
      compatibilityDate: "2026-10-15",
      assets: { notFoundHandling: "single-page-application", runWorkerFirst: true },
      domains: ["app.safu.biz"],
      limits: { cpuMs: 250 },
      workersDev: true,
      previewUrls: false,
      env: {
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
        ...optionalDiscovery,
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
    });
  } catch {
    // Never emit a parsed value, provider URL, secret or assertion diff.
    throw new Error(refusal);
  }
}

export function guardGeneratedWorkerConfig(path) {
  let descriptor;
  try {
    descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const before = fstatSync(descriptor);
    assert.ok(before.isFile() && before.size > 0 && before.size <= maximumBytes);
    const buffer = Buffer.alloc(maximumBytes + 1);
    let size = 0;
    while (size < buffer.length) {
      const count = readSync(descriptor, buffer, size, buffer.length - size, null);
      if (count === 0) break;
      size += count;
    }
    const after = fstatSync(descriptor);
    assert.ok(size === before.size && size <= maximumBytes);
    assert.equal(after.size, before.size);
    assert.equal(after.mtimeMs, before.mtimeMs);
    validateGeneratedWorkerConfig(JSON.parse(buffer.subarray(0, size).toString("utf8")));
  } catch {
    throw new Error(refusal);
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length > 3) throw new Error(refusal);
    const path =
      process.argv[2] ??
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        "../apps/service/.cloudflare/output/v0/workers/default/worker.config.json",
      );
    guardGeneratedWorkerConfig(path);
    process.stdout.write("Retained production configuration verified.\n");
  } catch {
    process.stderr.write(`${refusal}\n`);
    process.exitCode = 1;
  }
}
