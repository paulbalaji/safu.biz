import assert from "node:assert/strict";
import { chmod, mkdtemp, mkdir, open, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createInventory,
  expected,
  parseInventory,
  resolveInstalledPlaywrightCore,
  verifyInventory,
} from "./playwright-container-inventory.mjs";

const root = await mkdtemp(join(tmpdir(), "safu-playwright-container-"));
let controls = 0;

async function createFixture(path) {
  const core = join(path, "playwright-core");
  const browsers = join(path, "browsers");
  await mkdir(core, { recursive: true });
  await mkdir(join(browsers, ".links"), { recursive: true });
  await writeFile(join(browsers, ".docker-info"), "{}\n");
  await writeFile(
    join(core, "package.json"),
    `${JSON.stringify({ name: "playwright-core", version: expected.playwright })}\n`,
  );
  await writeFile(
    join(core, "browsers.json"),
    await readFile(new URL("./fixtures/playwright-1.63.0-browsers.json", import.meta.url)),
  );
  await Promise.all(
    expected.browsers.map(async (browser) => {
      const directory = join(browsers, browser.directory);
      await mkdir(join(directory, browser.executable, ".."), { recursive: true });
      await writeFile(join(directory, browser.executable), `${browser.name}\n`, { mode: 0o755 });
      await writeFile(join(directory, "NOTICE"), `${browser.revision}\n`);
    }),
  );
  return { core, browsers, output: join(path, "inventory.json") };
}

async function expectRefusal(label, mutate, pattern) {
  const path = join(root, `refusal-${controls}`);
  const fixture = await createFixture(path);
  await mutate(fixture);
  await assert.rejects(
    createInventory({
      playwrightCore: fixture.core,
      browserRoot: fixture.browsers,
      output: fixture.output,
      imageDigest: expected.imageDigest,
      node: expected.node,
      pnpm: expected.pnpm,
      platform: expected.platform,
      arch: expected.arch,
    }),
    pattern,
    label,
  );
  controls += 1;
}

try {
  const installedCore = await resolveInstalledPlaywrightCore();
  assert.match(
    installedCore,
    /node_modules\/\.pnpm\/playwright-core@1\.63\.0\/node_modules\/playwright-core$/u,
  );
  controls += 1;

  const fixture = await createFixture(join(root, "positive"));
  const created = await createInventory({
    playwrightCore: fixture.core,
    browserRoot: fixture.browsers,
    output: fixture.output,
    imageDigest: expected.imageDigest,
    node: expected.node,
    pnpm: expected.pnpm,
    platform: expected.platform,
    arch: expected.arch,
  });
  assert.equal(created.browsers.length, 5);
  assert.equal(created.inventory.entries.filter((entry) => entry.kind === "file").length, 11);
  await verifyInventory({
    playwrightCore: fixture.core,
    browserRoot: fixture.browsers,
    input: fixture.output,
    imageDigest: expected.imageDigest,
    node: expected.node,
    pnpm: expected.pnpm,
    platform: expected.platform,
    arch: expected.arch,
  });
  controls += 2;

  await assert.rejects(
    createInventory({
      ...fixture,
      imageDigest: expected.imageDigest,
      playwrightCore: fixture.core,
      browserRoot: fixture.browsers,
      node: "26.9.0",
      pnpm: expected.pnpm,
      platform: expected.platform,
      arch: expected.arch,
    }),
    /Node version/u,
  );
  controls += 1;

  await assert.rejects(
    createInventory({
      playwrightCore: fixture.core,
      browserRoot: fixture.browsers,
      output: join(root, "wrong-image-inventory.json"),
      imageDigest: `sha256:${"0".repeat(64)}`,
      node: expected.node,
      pnpm: expected.pnpm,
      platform: expected.platform,
      arch: expected.arch,
    }),
    /container image digest/u,
  );
  controls += 1;

  await expectRefusal(
    "changed browsers manifest",
    async ({ core }) => writeFile(join(core, "browsers.json"), "{}\n"),
    /browsers manifest SHA-256/u,
  );
  await expectRefusal(
    "browser-root extra entry",
    async ({ browsers }) => writeFile(join(browsers, "unexpected"), "x"),
    /browser root entries/u,
  );
  await expectRefusal(
    "browser executable symlink",
    async ({ browsers }) => {
      const browser = expected.browsers[0];
      const executable = join(browsers, browser.directory, browser.executable);
      await rm(executable);
      await symlink("NOTICE", executable);
    },
    /symlink refused/u,
  );
  await expectRefusal(
    "browser executable is not executable",
    async ({ browsers }) => {
      const browser = expected.browsers[0];
      const executable = join(browsers, browser.directory, browser.executable);
      await writeFile(executable, "no-exec\n");
      await chmod(executable, 0o644);
    },
    /executable mode/u,
  );
  await expectRefusal(
    "oversized file before read",
    async ({ browsers }) => {
      const file = await open(join(browsers, expected.browsers[0].directory, "oversized"), "w");
      try {
        await file.truncate(512 * 1024 * 1024 + 1);
      } finally {
        await file.close();
      }
    },
    /inventory file size/u,
  );

  const mutated = JSON.parse(await readFile(fixture.output, "utf8"));
  mutated.inventory.entries.find((entry) => entry.kind === "file").sha256 = "0".repeat(64);
  await chmod(fixture.output, 0o600);
  await writeFile(fixture.output, `${JSON.stringify(mutated)}\n`);
  await assert.rejects(
    verifyInventory({
      playwrightCore: fixture.core,
      browserRoot: fixture.browsers,
      input: fixture.output,
      imageDigest: expected.imageDigest,
      node: expected.node,
      pnpm: expected.pnpm,
      platform: expected.platform,
      arch: expected.arch,
    }),
    /browser file inventory/u,
  );
  controls += 1;

  assert.throws(
    () => parseInventory({ schema: "wrong", runtime: {}, browsers: [], inventory: {} }),
    /inventory schema/u,
  );
  controls += 1;
  process.stdout.write(`${JSON.stringify({ controls, status: "passed" })}\n`);
} finally {
  await rm(root, { recursive: true, force: true });
}
