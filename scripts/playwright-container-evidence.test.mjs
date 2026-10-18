import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  collectEvidence,
  fixtureDirectories,
  limits,
  verifyEvidence,
} from "./playwright-container-evidence.mjs";

const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1]);

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "safu-playwright-evidence-"));
  await Promise.all(
    fixtureDirectories.map(async (directory) => {
      await mkdir(join(root, directory));
      await writeFile(join(root, directory, "result.json"), '{"ok":true}\n');
    }),
  );
  await writeFile(join(root, fixtureDirectories[0], "screen.png"), png);
  await writeFile(join(root, "safu-playwright-container-inventory.json"), '{"schema":"test"}\n');
  return root;
}

async function refuse(name, mutate, pattern) {
  const root = await fixture();
  try {
    await mutate(root);
    await assert.rejects(
      collectEvidence({ runnerTemp: root, output: `artifact-${name}` }),
      pattern,
      name,
    );
    await assert.rejects(readFile(join(root, `artifact-${name}`, "artifact-inventory.json")));
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}

const positiveRoot = await fixture();
try {
  const record = await collectEvidence({ runnerTemp: positiveRoot, output: "artifact" });
  assert.equal(record.files, 6);
  assert.equal(record.entries.length, 6);
  assert(record.bytes > 0 && record.bytes <= limits.maxTotalBytes);
  assert.deepEqual(record.sources, [
    ...fixtureDirectories,
    "safu-playwright-container-inventory.json",
  ]);
  assert.equal(
    JSON.parse(await readFile(join(positiveRoot, "artifact", "artifact-inventory.json"))).files,
    6,
  );
  await verifyEvidence(join(positiveRoot, "artifact", "artifact-inventory.json"));
  await assert.rejects(
    collectEvidence({ runnerTemp: positiveRoot, output: "artifact" }),
    /EEXIST/,
    "existing output refused",
  );
} finally {
  await rm(positiveRoot, { force: true, recursive: true });
}

await Promise.all(
  [
    [
      "missing",
      (temporaryRoot) => rm(join(temporaryRoot, fixtureDirectories[1]), { recursive: true }),
    ],
    [
      "empty",
      async (temporaryRoot) => {
        await rm(join(temporaryRoot, fixtureDirectories[1]), { recursive: true });
        await mkdir(join(temporaryRoot, fixtureDirectories[1]));
      },
    ],
  ].map(async ([name, mutate]) => {
    const incompleteRoot = await fixture();
    try {
      await mutate(incompleteRoot);
      const record = await collectEvidence({
        runnerTemp: incompleteRoot,
        output: `artifact-${name}`,
      });
      assert.equal(record.complete, false);
      assert(record.missingSources.includes(fixtureDirectories[1]));
      await assert.rejects(
        verifyEvidence(join(incompleteRoot, `artifact-${name}`, "artifact-inventory.json")),
        /complete/,
      );
    } finally {
      await rm(incompleteRoot, { force: true, recursive: true });
    }
  }),
);

const emptyRoot = await mkdtemp(join(tmpdir(), "safu-playwright-evidence-empty-"));
try {
  const result = spawnSync(
    process.execPath,
    [
      fileURLToPath(new URL("./playwright-container-evidence.mjs", import.meta.url)),
      "collect",
      "--runner-temp",
      emptyRoot,
      "--output",
      "artifact",
    ],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 1, "no evidence fails collection step");
  const inventory = JSON.parse(
    await readFile(join(emptyRoot, "artifact", "artifact-inventory.json")),
  );
  assert.equal(inventory.files, 0);
  assert.equal(inventory.complete, false);
} finally {
  await rm(emptyRoot, { force: true, recursive: true });
}
await refuse(
  "symlink",
  async (temporaryRoot) => {
    await symlink(
      join(temporaryRoot, fixtureDirectories[0], "result.json"),
      join(temporaryRoot, fixtureDirectories[1], "linked.json"),
    );
  },
  /regular file/,
);
await refuse(
  "extension",
  (temporaryRoot) =>
    writeFile(join(temporaryRoot, fixtureDirectories[1], "debug.log"), "private log"),
  /file type refused/,
);
await refuse(
  "invalid-json",
  (temporaryRoot) => writeFile(join(temporaryRoot, fixtureDirectories[1], "result.json"), "{"),
  /JSON/,
);
await refuse(
  "invalid-png",
  (temporaryRoot) => writeFile(join(temporaryRoot, fixtureDirectories[0], "screen.png"), "not png"),
  /PNG evidence/,
);
await refuse(
  "oversize",
  (temporaryRoot) =>
    writeFile(
      join(temporaryRoot, fixtureDirectories[1], "large.json"),
      Buffer.alloc(limits.maxFileBytes + 1),
    ),
  /file exceeds limit/,
);

process.stdout.write("playwright container evidence controls passed\n");
