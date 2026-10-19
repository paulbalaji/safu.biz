import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { createReadStream } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const schema = "safu-playwright-container-inventory/v1";
const limits = Object.freeze({
  maxEntries: 8_192,
  maxFileBytes: 512 * 1024 * 1024,
  maxSymlinks: 256,
  maxSymlinkTargetBytes: 256,
  maxTotalBytes: 2 * 1024 * 1024 * 1024,
  maxJsonBytes: 128 * 1024,
});
const expected = Object.freeze({
  imageDigest: "sha256:bc6ab0d6d44ff4826e4cb8c1e6d801e185bfc42bb0753f8e2a30efc70db054c7",
  node: "26.10.0",
  pnpm: "12.11.2",
  playwright: "1.63.0",
  platform: "linux",
  arch: "x64",
  browsersJsonSha256: "545d52f8382c391e605562c330e9c1c534a16045898203037a49bb8bd769a946",
  browsers: Object.freeze([
    Object.freeze({
      name: "chromium",
      revision: "1243",
      browserVersion: "153.0.8010.12",
      directory: "chromium-1243",
      executable: "chrome-linux64/chrome",
    }),
    Object.freeze({
      name: "chromium-headless-shell",
      revision: "1243",
      browserVersion: "153.0.8010.12",
      directory: "chromium_headless_shell-1243",
      executable: "chrome-headless-shell-linux64/chrome-headless-shell",
    }),
    Object.freeze({
      name: "firefox",
      revision: "1543",
      browserVersion: "155.0",
      directory: "firefox-1543",
      executable: "firefox/firefox",
    }),
    Object.freeze({
      name: "ffmpeg",
      revision: "1011",
      browserVersion: null,
      directory: "ffmpeg-1011",
      executable: "ffmpeg-linux",
    }),
    Object.freeze({
      name: "webkit",
      revision: "2359",
      browserVersion: "26.6",
      directory: "webkit-2359",
      executable: "pw_run.sh",
    }),
  ]),
});

function strictObject(value, keys, label) {
  assert(value !== null && typeof value === "object" && !Array.isArray(value), `${label} object`);
  assert.deepEqual(Object.keys(value).toSorted(), [...keys].toSorted(), `${label} keys`);
  return value;
}

async function readBounded(path, maximum, label) {
  const before = await lstat(path);
  assert(before.isFile() && !before.isSymbolicLink(), `${label} regular file`);
  assert(before.size <= maximum, `${label} size`);
  const value = await readFile(path);
  const after = await lstat(path);
  assert(after.isFile() && !after.isSymbolicLink(), `${label} remained regular`);
  assert.equal(after.dev, before.dev, `${label} device changed`);
  assert.equal(after.ino, before.ino, `${label} inode changed`);
  assert.equal(after.size, before.size, `${label} size changed`);
  return value;
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function hashFile(path, expectedStat) {
  const hash = createHash("sha256");
  await new Promise((resolvePromise, reject) => {
    const stream = createReadStream(path, { highWaterMark: 64 * 1024 });
    stream.on("data", (chunk) => hash.update(chunk));
    stream.once("error", reject);
    stream.once("end", resolvePromise);
  });
  const after = await lstat(path);
  assert(after.isFile() && !after.isSymbolicLink(), `inventory file changed type: ${path}`);
  assert.equal(after.dev, expectedStat.dev, `inventory file changed device: ${path}`);
  assert.equal(after.ino, expectedStat.ino, `inventory file changed inode: ${path}`);
  assert.equal(after.size, expectedStat.size, `inventory file changed size: ${path}`);
  return hash.digest("hex");
}

function childPath(root, candidate, label) {
  const path = resolve(root, candidate);
  assert(path.startsWith(`${root}${sep}`), `${label} outside root`);
  return path;
}

async function inventoryTree(inputRoot) {
  const inputStat = await lstat(inputRoot);
  assert(inputStat.isDirectory() && !inputStat.isSymbolicLink(), "browser root input directory");
  const root = await realpath(inputRoot);
  const rootStat = await lstat(root);
  assert(rootStat.isDirectory() && !rootStat.isSymbolicLink(), "browser root directory");
  const entries = [];
  let totalBytes = 0;
  let symlinks = 0;
  async function visit(directory) {
    const names = (await readdir(directory)).toSorted();
    await names.reduce(async (previous, name) => {
      await previous;
      const path = join(directory, name);
      const stat = await lstat(path);
      const itemPath = relative(root, path);
      assert(itemPath.length > 0 && !itemPath.startsWith(".."), "inventory relative path");
      if (stat.isSymbolicLink()) {
        symlinks += 1;
        assert(symlinks <= limits.maxSymlinks, "inventory symlink limit");
        const target = await readlink(path);
        const targetBytes = Buffer.byteLength(target);
        assert(targetBytes > 0, `inventory symlink empty target: ${itemPath}`);
        assert(
          targetBytes <= limits.maxSymlinkTargetBytes,
          `inventory symlink target length: ${itemPath}`,
        );
        assert(!isAbsolute(target), `inventory symlink absolute target refused: ${itemPath}`);
        const lexicalTarget = resolve(dirname(path), target);
        assert(
          lexicalTarget.startsWith(`${root}${sep}`),
          `inventory symlink target outside root: ${itemPath}`,
        );
        let resolvedTarget;
        try {
          resolvedTarget = await realpath(path);
        } catch {
          assert.fail(`inventory symlink target unresolved: ${itemPath}`);
        }
        assert(
          resolvedTarget.startsWith(`${root}${sep}`),
          `inventory symlink resolved target outside root: ${itemPath}`,
        );
        const targetStat = await lstat(resolvedTarget);
        assert(targetStat.isFile(), `inventory symlink target must be a regular file: ${itemPath}`);
        const after = await lstat(path);
        assert(after.isSymbolicLink(), `inventory symlink changed type: ${itemPath}`);
        assert.equal(after.dev, stat.dev, `inventory symlink changed device: ${itemPath}`);
        assert.equal(after.ino, stat.ino, `inventory symlink changed inode: ${itemPath}`);
        assert.equal(after.size, stat.size, `inventory symlink changed size: ${itemPath}`);
        assert.equal(await readlink(path), target, `inventory symlink target changed: ${itemPath}`);
        totalBytes += targetBytes;
        assert(totalBytes <= limits.maxTotalBytes, "inventory total bytes");
        entries.push({
          path: itemPath,
          kind: "symlink",
          target,
          bytes: targetBytes,
          mode: stat.mode & 0o777,
        });
        assert(entries.length <= limits.maxEntries, "inventory entry limit");
        return;
      }
      entries.push({ path: itemPath, kind: stat.isDirectory() ? "directory" : "file" });
      assert(entries.length <= limits.maxEntries, "inventory entry limit");
      if (stat.isDirectory()) {
        await visit(path);
        return;
      }
      assert(stat.isFile(), `inventory special file refused: ${itemPath}`);
      assert(stat.size <= limits.maxFileBytes, `inventory file size: ${itemPath}`);
      totalBytes += stat.size;
      assert(totalBytes <= limits.maxTotalBytes, "inventory total bytes");
      entries[entries.length - 1] = {
        path: itemPath,
        kind: "file",
        bytes: stat.size,
        mode: stat.mode & 0o777,
        sha256: await hashFile(path, stat),
      };
    }, Promise.resolve());
  }
  await visit(root);
  return { root, entries: entries.toSorted((a, b) => a.path.localeCompare(b.path)), totalBytes };
}

async function assertRuntime(options) {
  const node = options.node ?? process.versions.node;
  const pnpm = options.pnpm ?? process.env.SAFU_PNPM_VERSION;
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const imageDigest = options.imageDigest ?? process.env.SAFU_PLAYWRIGHT_CONTAINER_DIGEST;
  assert.equal(imageDigest, expected.imageDigest, "container image digest");
  assert.equal(node, expected.node, "Node version");
  assert.equal(pnpm, expected.pnpm, "pnpm version");
  assert.equal(platform, expected.platform, "platform");
  assert.equal(arch, expected.arch, "architecture");
}

async function assertPlaywrightCore(playwrightCore) {
  const coreRoot = await realpath(playwrightCore);
  const packageJson = JSON.parse(
    (
      await readBounded(
        join(coreRoot, "package.json"),
        limits.maxJsonBytes,
        "playwright-core package",
      )
    ).toString("utf8"),
  );
  assert.equal(packageJson.name, "playwright-core", "playwright-core package name");
  assert.equal(packageJson.version, expected.playwright, "Playwright version");
  const browsersJson = await readBounded(
    join(coreRoot, "browsers.json"),
    limits.maxJsonBytes,
    "Playwright browsers manifest",
  );
  assert.equal(
    sha256(browsersJson),
    expected.browsersJsonSha256,
    "Playwright browsers manifest SHA-256",
  );
  const parsed = JSON.parse(browsersJson.toString("utf8"));
  assert(Array.isArray(parsed.browsers), "Playwright browsers array");
  for (const browser of expected.browsers) {
    const actual = parsed.browsers.filter((entry) => entry.name === browser.name);
    assert.equal(actual.length, 1, `${browser.name} manifest entry`);
    assert.equal(actual[0].revision, browser.revision, `${browser.name} revision`);
    assert.equal(
      actual[0].browserVersion ?? null,
      browser.browserVersion,
      `${browser.name} version`,
    );
    assert.equal(actual[0].installByDefault, true, `${browser.name} installed by default`);
  }
  return { coreRoot };
}

async function resolveInstalledPlaywrightCore() {
  const publicEntry = import.meta.resolve("playwright");
  const publicRequire = createRequire(publicEntry);
  const corePackage = publicRequire.resolve("playwright-core/package.json");
  const coreRoot = dirname(corePackage);
  await assertPlaywrightCore(coreRoot);
  return coreRoot;
}

async function assertBrowserShape(root) {
  const names = (await readdir(root)).toSorted();
  assert.deepEqual(
    names,
    [".docker-info", ".links", ...expected.browsers.map((browser) => browser.directory)].toSorted(),
    "browser root entries",
  );
  await Promise.all(
    expected.browsers.map(async (browser) => {
      const executable = childPath(
        root,
        join(browser.directory, browser.executable),
        `${browser.name} executable`,
      );
      const stat = await lstat(executable);
      assert(stat.isFile() && !stat.isSymbolicLink(), `${browser.name} executable regular file`);
      assert((stat.mode & 0o111) !== 0, `${browser.name} executable mode`);
    }),
  );
}

function parseInventory(value) {
  const record = strictObject(value, ["schema", "runtime", "browsers", "inventory"], "inventory");
  assert.equal(record.schema, schema, "inventory schema");
  const runtime = strictObject(
    record.runtime,
    ["imageDigest", "node", "pnpm", "playwright", "platform", "arch"],
    "runtime",
  );
  assert.deepEqual(runtime, {
    imageDigest: expected.imageDigest,
    node: expected.node,
    pnpm: expected.pnpm,
    playwright: expected.playwright,
    platform: expected.platform,
    arch: expected.arch,
  });
  assert.deepEqual(record.browsers, expected.browsers);
  const inventory = strictObject(record.inventory, ["entries", "totalBytes"], "file inventory");
  assert(Array.isArray(inventory.entries), "inventory entries array");
  assert(inventory.entries.length <= limits.maxEntries, "stored inventory entry limit");
  let storedBytes = 0;
  let storedSymlinks = 0;
  for (const entry of inventory.entries) {
    assert(entry !== null && typeof entry === "object" && !Array.isArray(entry), "entry object");
    assert(typeof entry.path === "string" && entry.path.length > 0, "entry path");
    assert(!isAbsolute(entry.path), "entry path relative");
    assert(!entry.path.split(/[\\/]/u).includes(".."), "entry path traversal");
    if (entry.kind === "directory") {
      strictObject(entry, ["path", "kind"], "directory entry");
      continue;
    }
    if (entry.kind === "file") {
      strictObject(entry, ["path", "kind", "bytes", "mode", "sha256"], "file entry");
      assert(
        Number.isSafeInteger(entry.bytes) && entry.bytes >= 0 && entry.bytes <= limits.maxFileBytes,
        "stored file bytes",
      );
      assert(
        Number.isSafeInteger(entry.mode) && entry.mode >= 0 && entry.mode <= 0o777,
        "file mode",
      );
      assert.match(entry.sha256, /^[0-9a-f]{64}$/u, "file SHA-256");
      storedBytes += entry.bytes;
      continue;
    }
    assert.equal(entry.kind, "symlink", "entry kind");
    strictObject(entry, ["path", "kind", "target", "bytes", "mode"], "symlink entry");
    assert(typeof entry.target === "string" && entry.target.length > 0, "symlink target");
    assert(!isAbsolute(entry.target), "stored symlink target relative");
    const targetBytes = Buffer.byteLength(entry.target);
    assert(targetBytes <= limits.maxSymlinkTargetBytes, "stored symlink target length");
    assert.equal(entry.bytes, targetBytes, "stored symlink target bytes");
    assert(
      Number.isSafeInteger(entry.mode) && entry.mode >= 0 && entry.mode <= 0o777,
      "symlink mode",
    );
    storedSymlinks += 1;
    assert(storedSymlinks <= limits.maxSymlinks, "stored symlink limit");
    storedBytes += entry.bytes;
  }
  const paths = inventory.entries.map((entry) => entry.path);
  assert.deepEqual(
    paths,
    paths.toSorted((a, b) => a.localeCompare(b)),
    "inventory entry order",
  );
  assert.equal(new Set(paths).size, paths.length, "inventory entry paths unique");
  assert(
    Number.isSafeInteger(inventory.totalBytes) && inventory.totalBytes >= 0,
    "stored total bytes",
  );
  assert(inventory.totalBytes <= limits.maxTotalBytes, "stored inventory total bound");
  assert.equal(inventory.totalBytes, storedBytes, "stored inventory byte ledger");
  return record;
}

async function writeAtomic(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${process.pid}`;
  await rm(temporary, { force: true });
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  await chmod(temporary, 0o444);
  await rename(temporary, path);
}

async function createInventory(options) {
  await assertRuntime(options);
  await assertPlaywrightCore(options.playwrightCore);
  const observed = await inventoryTree(options.browserRoot);
  await assertBrowserShape(observed.root);
  const record = {
    schema,
    runtime: {
      imageDigest: expected.imageDigest,
      node: expected.node,
      pnpm: expected.pnpm,
      playwright: expected.playwright,
      platform: expected.platform,
      arch: expected.arch,
    },
    browsers: expected.browsers,
    inventory: { entries: observed.entries, totalBytes: observed.totalBytes },
  };
  await writeAtomic(options.output, record);
  return record;
}

async function verifyInventory(options) {
  await assertRuntime(options);
  await assertPlaywrightCore(options.playwrightCore);
  const stored = parseInventory(
    JSON.parse(
      (await readBounded(options.input, limits.maxJsonBytes * 64, "image inventory")).toString(
        "utf8",
      ),
    ),
  );
  const observed = await inventoryTree(options.browserRoot);
  await assertBrowserShape(observed.root);
  assert.deepEqual(
    { entries: observed.entries, totalBytes: observed.totalBytes },
    stored.inventory,
    "browser file inventory",
  );
  return stored;
}

function parseArguments(argv) {
  assert(argv.length > 0, "mode required");
  const [mode, ...rest] = argv;
  assert(
    mode === "create" || mode === "verify" || mode === "resolve-core",
    "mode must be create, verify or resolve-core",
  );
  if (mode === "resolve-core") {
    assert.equal(rest.length, 0, "resolve-core arguments");
    return { mode };
  }
  const values = {};
  for (let index = 0; index < rest.length; index += 2) {
    const key = rest[index];
    const value = rest[index + 1];
    assert(key?.startsWith("--") && value !== undefined, "arguments are --key value pairs");
    const name = key.slice(2).replaceAll(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    assert(!Object.hasOwn(values, name), `duplicate argument ${key}`);
    values[name] = value;
  }
  const allowed =
    mode === "create"
      ? ["browserRoot", "playwrightCore", "output"]
      : ["browserRoot", "playwrightCore", "input"];
  assert.deepEqual(Object.keys(values).toSorted(), allowed.toSorted(), `${mode} arguments`);
  return { mode, ...values };
}

async function main(argv) {
  const options = parseArguments(argv);
  if (options.mode === "resolve-core") {
    process.stdout.write(`${await resolveInstalledPlaywrightCore()}\n`);
    return;
  }
  const record =
    options.mode === "create" ? await createInventory(options) : await verifyInventory(options);
  process.stdout.write(
    `${JSON.stringify({ schema: record.schema, files: record.inventory.entries.filter((entry) => entry.kind === "file").length, symlinks: record.inventory.entries.filter((entry) => entry.kind === "symlink").length, bytes: record.inventory.totalBytes })}\n`,
  );
}

export {
  createInventory,
  expected,
  limits,
  parseInventory,
  resolveInstalledPlaywrightCore,
  verifyInventory,
};

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
