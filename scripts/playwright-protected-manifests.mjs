import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstat, open, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const files = Object.freeze([
  "pnpm-lock.yaml",
  "contracts/foundry.toml",
  "contracts/soldeer.lock",
  "quality-baseline.json",
]);
const schema = "safu-playwright-protected-manifests/v1";

async function readStable(path, limit) {
  const before = await lstat(path);
  assert(before.isFile() && !before.isSymbolicLink(), "regular protected file required");
  assert(before.size > 0 && before.size <= limit, "protected file size bound");
  const handle = await open(path, "r");
  try {
    const opened = await handle.stat();
    for (const key of ["dev", "ino", "size", "mtimeMs", "mode"])
      assert.equal(opened[key], before[key], "protected file changed before opening");
    const bytes = Buffer.alloc(before.size);
    async function fill(offset) {
      if (offset === bytes.length) return;
      const part = await handle.read(bytes, offset, bytes.length - offset, offset);
      assert(part.bytesRead > 0, "short protected file read");
      return fill(offset + part.bytesRead);
    }
    await fill(0);
    for (const after of [await handle.stat(), await lstat(path)]) {
      assert(after.isFile() && !after.isSymbolicLink(), "protected file changed type");
      for (const key of ["dev", "ino", "size", "mtimeMs", "mode"])
        assert.equal(after[key], before[key], "protected file changed while reading");
    }
    assert.equal(bytes.length, before.size);
    return { bytes, mode: before.mode & 0o7777 };
  } finally {
    await handle.close();
  }
}

async function snapshot(root) {
  const entries = await Promise.all(
    files.map(async (path) => {
      const { bytes, mode } = await readStable(resolve(root, path), 2 * 1024 * 1024);
      return {
        path,
        bytes: bytes.length,
        mode,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      };
    }),
  );
  return { schema, entries };
}

async function main(argv) {
  const [mode, output] = argv;
  assert.equal(argv.length, 2, "usage: record|verify ABSOLUTE_INVENTORY_PATH");
  assert(mode === "record" || mode === "verify", "protected manifest mode");
  assert(output.startsWith("/") && output.endsWith(".json"), "absolute JSON inventory path");
  const current = await snapshot(process.cwd());
  if (mode === "record") {
    await writeFile(output, `${JSON.stringify(current, null, 2)}\n`, { flag: "wx", mode: 0o444 });
  } else {
    const previous = JSON.parse((await readStable(output, 4096)).bytes.toString("utf8"));
    assert.deepEqual(current, previous, "protected manifest or lock changed");
  }
  process.stdout.write(`${JSON.stringify({ mode, ...current })}\n`);
}

export { files, main, snapshot };

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
