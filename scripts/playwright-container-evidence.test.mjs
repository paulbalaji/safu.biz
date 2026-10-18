import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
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

async function refuseVerification(name, mutate, pattern) {
  const root = await fixture();
  try {
    await collectEvidence({ runnerTemp: root, output: "artifact" });
    await mutate(root, join(root, "artifact", "artifact-inventory.json"));
    await assert.rejects(
      verifyEvidence(join(root, "artifact", "artifact-inventory.json")),
      pattern,
      name,
    );
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}

const positiveRoot = await fixture();
try {
  const record = await collectEvidence({ runnerTemp: positiveRoot, output: "artifact" });
  assert.equal(record.files, 7);
  assert.equal(record.entries.length, 6);
  assert(record.bytes > 0 && record.bytes <= limits.maxTotalBytes);
  assert.deepEqual(record.sources, [
    ...fixtureDirectories,
    "safu-playwright-container-inventory.json",
  ]);
  assert.equal(
    JSON.parse(await readFile(join(positiveRoot, "artifact", "artifact-inventory.json"))).files,
    7,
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
  assert.equal(inventory.files, 1, "generated inventory is included in the artifact cap");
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

await refuseVerification(
  "missing-staged-file",
  (temporaryRoot) => rm(join(temporaryRoot, "artifact", fixtureDirectories[1], "result.json")),
  /ENOENT/,
);
await refuseVerification(
  "corrupt-staged-json",
  async (temporaryRoot) => {
    const path = join(temporaryRoot, "artifact", fixtureDirectories[1], "result.json");
    await chmod(path, 0o644);
    await writeFile(path, "{");
  },
  /JSON|size|hash/u,
);
await refuseVerification(
  "same-size-staged-hash-drift",
  async (temporaryRoot) => {
    const path = join(temporaryRoot, "artifact", fixtureDirectories[1], "result.json");
    await chmod(path, 0o644);
    await writeFile(path, '{"ok":null}\n');
  },
  /entry hash/,
);
await refuseVerification(
  "outside-entry-path",
  async (_temporaryRoot, inventoryPath) => {
    const record = JSON.parse(await readFile(inventoryPath, "utf8"));
    record.entries[0].path = "../outside.json";
    record.entries[0].source = "../outside.json";
    await chmod(inventoryPath, 0o644);
    await writeFile(inventoryPath, `${JSON.stringify(record)}\n`);
  },
  /outside output/,
);
await refuseVerification(
  "extra-root-file",
  (temporaryRoot) => writeFile(join(temporaryRoot, "artifact", "extra.json"), "{}\n"),
  /root entries/,
);
await refuseVerification(
  "staged-symlink",
  async (temporaryRoot) => {
    const path = join(temporaryRoot, "artifact", fixtureDirectories[1], "result.json");
    await rm(path);
    await symlink(
      join(temporaryRoot, "artifact", "safu-playwright-container-inventory.json"),
      path,
    );
  },
  /regular file/,
);
await refuseVerification(
  "forged-entry",
  async (_temporaryRoot, inventoryPath) => {
    const record = JSON.parse(await readFile(inventoryPath, "utf8"));
    record.entries[0] = {};
    await chmod(inventoryPath, 0o644);
    await writeFile(inventoryPath, `${JSON.stringify(record)}\n`);
  },
  /entry fields/,
);
await refuseVerification(
  "unknown-inventory-field",
  async (_temporaryRoot, inventoryPath) => {
    const record = JSON.parse(await readFile(inventoryPath, "utf8"));
    record.unexpected = true;
    await chmod(inventoryPath, 0o644);
    await writeFile(inventoryPath, `${JSON.stringify(record)}\n`);
  },
  /inventory fields/,
);

const boundaryRoot = await fixture();
try {
  await Promise.all(
    Array.from({ length: 121 }, (_, index) =>
      writeFile(
        join(
          boundaryRoot,
          fixtureDirectories[0],
          `extra-${index.toString().padStart(3, "0")}.json`,
        ),
        "{}\n",
      ),
    ),
  );
  const record = await collectEvidence({ runnerTemp: boundaryRoot, output: "artifact-boundary" });
  assert.equal(record.files, limits.maxFiles, "inventory is reserved inside the file cap");
  await verifyEvidence(join(boundaryRoot, "artifact-boundary", "artifact-inventory.json"));
} finally {
  await rm(boundaryRoot, { force: true, recursive: true });
}

await refuse(
  "inventory-file-reservation",
  (temporaryRoot) =>
    Promise.all(
      Array.from({ length: 122 }, (_, index) =>
        writeFile(
          join(
            temporaryRoot,
            fixtureDirectories[0],
            `extra-${index.toString().padStart(3, "0")}.json`,
          ),
          "{}\n",
        ),
      ),
    ),
  /file-count limit/,
);

process.stdout.write("playwright container evidence controls passed\n");
