import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { files, snapshot } from "./playwright-protected-manifests.mjs";

const script = fileURLToPath(new URL("./playwright-protected-manifests.mjs", import.meta.url));
async function fixture(test) {
  const root = await mkdtemp(join(tmpdir(), "safu-protected-manifests-"));
  try {
    await mkdir(join(root, "contracts"));
    await Promise.all(files.map((name) => writeFile(join(root, name), `${name}\n`)));
    await test(root, join(root, "inventory.json"));
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}
function run(root, mode, output) {
  return spawnSync(process.execPath, [script, mode, output], {
    cwd: root,
    encoding: "utf8",
    timeout: 5000,
    maxBuffer: 8192,
  });
}

await fixture(async (root, output) => {
  assert.equal(run(root, "record", output).status, 0);
  assert.equal(run(root, "verify", output).status, 0, "verification needs no Git metadata");
  assert.deepEqual(JSON.parse(await readFile(output, "utf8")), await snapshot(root));
  assert.notEqual(run(root, "record", output).status, 0, "existing inventory cannot be replaced");
});
await Promise.all(
  files.map((name) =>
    fixture(async (root, output) => {
      assert.equal(run(root, "record", output).status, 0);
      await writeFile(join(root, name), "changed\n");
      const result = run(root, "verify", output);
      assert.notEqual(result.status, 0, name);
      assert.match(result.stderr, /protected manifest or lock changed/u);
    }),
  ),
);
await fixture(async (root, output) => {
  await rm(join(root, files[0]));
  await symlink(join(root, files[3]), join(root, files[0]));
  assert.notEqual(run(root, "record", output).status, 0, "symlink refused");
});
await fixture(async (root, output) => {
  await writeFile(join(root, files[0]), Buffer.alloc(2 * 1024 * 1024 + 1));
  assert.notEqual(run(root, "record", output).status, 0, "oversized source refused");
});
await fixture(async (root, output) => {
  await writeFile(output, JSON.stringify({ schema: "forged", entries: [] }));
  assert.notEqual(run(root, "verify", output).status, 0, "forged inventory refused");
});
await fixture(async (root, output) => {
  assert.equal(run(root, "record", output).status, 0);
  await chmod(join(root, files[0]), 0o700);
  assert.notEqual(run(root, "verify", output).status, 0, "changed file mode refused");
});
process.stdout.write("protected manifest controls passed\n");
