import assert from "node:assert/strict";
import { once } from "node:events";
import { chmod, mkdtemp, mkdir, open, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import {
  createInventory,
  expected,
  limits,
  parseInventory,
  resolveInstalledPlaywrightCore,
  verifyInventory,
} from "./playwright-container-inventory.mjs";

const root = await mkdtemp("/tmp/safu-playwright-container-");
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
  const webkitLibrary = join(browsers, "webkit-2359", "minibrowser-gtk", "lib");
  const libraryName = "libjavascriptcoregtk-6.0.so.1.5.5";
  await mkdir(webkitLibrary, { recursive: true });
  await writeFile(join(webkitLibrary, libraryName), "public webkit library\n");
  await symlink(libraryName, join(webkitLibrary, "libjavascriptcoregtk-6.0.so.1"));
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
  assert.equal(created.inventory.entries.filter((entry) => entry.kind === "file").length, 12);
  assert.equal(created.inventory.entries.filter((entry) => entry.kind === "symlink").length, 1);
  const aliasPath = "webkit-2359/minibrowser-gtk/lib/libjavascriptcoregtk-6.0.so.1";
  const aliasTarget = "libjavascriptcoregtk-6.0.so.1.5.5";
  const aliasEntry = created.inventory.entries.find((entry) => entry.path === aliasPath);
  assert.equal(aliasEntry?.kind, "symlink");
  assert.equal(aliasEntry.target, aliasTarget);
  assert.equal(aliasEntry.bytes, Buffer.byteLength(aliasTarget));
  assert(Number.isSafeInteger(aliasEntry.mode) && aliasEntry.mode >= 0 && aliasEntry.mode <= 0o777);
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

  const alias = join(fixture.browsers, aliasPath);
  await rm(alias);
  await symlink(`./${aliasTarget}`, alias);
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
    "exact symlink text is verified",
  );
  await rm(alias);
  await symlink(aliasTarget, alias);
  controls += 1;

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
      await symlink("../NOTICE", executable);
    },
    /executable regular file/u,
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
  await expectRefusal(
    "absolute symlink target",
    async ({ browsers }) =>
      symlink("/tmp/safu-refused", join(browsers, expected.browsers[0].directory, "absolute")),
    /absolute target refused/u,
  );
  await expectRefusal(
    "outside-root symlink target",
    async ({ browsers }) => {
      await writeFile(join(browsers, "..", "outside"), "outside\n");
      await symlink("../../outside", join(browsers, expected.browsers[0].directory, "outside"));
    },
    /target outside root/u,
  );
  await expectRefusal(
    "dangling symlink target",
    async ({ browsers }) =>
      symlink("missing", join(browsers, expected.browsers[0].directory, "dangling")),
    /target unresolved/u,
  );
  await expectRefusal(
    "directory symlink target",
    async ({ browsers }) => {
      const directory = join(browsers, expected.browsers[0].directory);
      await mkdir(join(directory, "target-directory"));
      await symlink("target-directory", join(directory, "directory-link"));
    },
    /target must be a regular file/u,
  );
  await expectRefusal(
    "cyclic symlink target",
    async ({ browsers }) => {
      const directory = join(browsers, expected.browsers[0].directory);
      await symlink("cycle-b", join(directory, "cycle-a"));
      await symlink("cycle-a", join(directory, "cycle-b"));
    },
    /target unresolved/u,
  );
  await expectRefusal(
    "oversized symlink target",
    async ({ browsers }) =>
      symlink("a".repeat(limits.maxSymlinkTargetBytes + 1), join(browsers, "long-link")),
    /target length/u,
  );
  await expectRefusal(
    "symlink count limit",
    async ({ browsers }) => {
      const directory = join(browsers, expected.browsers[0].directory);
      await Promise.all(
        Array.from({ length: limits.maxSymlinks }, (_, index) =>
          symlink("NOTICE", join(directory, `alias-${index.toString().padStart(3, "0")}`)),
        ),
      );
    },
    /symlink limit/u,
  );

  const specialPath = join(root, `refusal-${controls}`);
  const specialFixture = await createFixture(specialPath);
  const socketPath = join(specialFixture.browsers, expected.browsers[0].directory, "special.sock");
  const server = createServer();
  server.listen(socketPath);
  await once(server, "listening");
  try {
    await symlink(
      "special.sock",
      join(specialFixture.browsers, expected.browsers[0].directory, "special-link"),
    );
    await assert.rejects(
      createInventory({
        playwrightCore: specialFixture.core,
        browserRoot: specialFixture.browsers,
        output: specialFixture.output,
        imageDigest: expected.imageDigest,
        node: expected.node,
        pnpm: expected.pnpm,
        platform: expected.platform,
        arch: expected.arch,
      }),
      /target must be a regular file/u,
      "special-file symlink target",
    );
  } finally {
    server.close();
    await once(server, "close");
  }
  controls += 1;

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
