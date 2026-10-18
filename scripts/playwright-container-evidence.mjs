import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import { basename, extname, join, resolve, sep } from "node:path";
import { performance } from "node:perf_hooks";

const schema = "safu-playwright-container-evidence/v1";
const limits = Object.freeze({
  maxFiles: 128,
  maxFileBytes: 8 * 1024 * 1024,
  maxTotalBytes: 64 * 1024 * 1024,
  hashChunkBytes: 64 * 1024,
});
const fixtureDirectories = Object.freeze([
  "safu-dialog-focus",
  "safu-account-routes",
  "safu-desktop-safe-switch",
  "safu-account-section-race",
]);
const browserInventory = "safu-playwright-container-inventory.json";
const evidenceInventory = "artifact-inventory.json";
const allowedExtensions = new Set([".json", ".png"]);
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function childPath(root, candidate, label) {
  const path = resolve(root, candidate);
  assert(path.startsWith(`${root}${sep}`), `${label} outside runner temp`);
  return path;
}

async function hashFile(path, expectedStat) {
  const hash = createHash("sha256");
  await new Promise((resolvePromise, reject) => {
    const stream = createReadStream(path, { highWaterMark: limits.hashChunkBytes });
    stream.on("data", (chunk) => hash.update(chunk));
    stream.once("error", reject);
    stream.once("end", resolvePromise);
  });
  const after = await lstat(path);
  assert(after.isFile() && !after.isSymbolicLink(), `evidence changed type: ${path}`);
  assert.equal(after.dev, expectedStat.dev, `evidence changed device: ${path}`);
  assert.equal(after.ino, expectedStat.ino, `evidence changed inode: ${path}`);
  assert.equal(after.size, expectedStat.size, `evidence changed size: ${path}`);
  return hash.digest("hex");
}

async function validateContent(path, extension, stat) {
  if (extension === ".json") {
    const handle = await open(path, "r");
    try {
      const value = Buffer.alloc(stat.size);
      const { bytesRead } = await handle.read(value, 0, value.length, 0);
      assert.equal(bytesRead, stat.size, `short JSON evidence read: ${path}`);
      JSON.parse(value.toString("utf8"));
    } finally {
      await handle.close();
    }
    return;
  }
  const handle = await open(path, "r");
  try {
    const value = Buffer.alloc(pngSignature.length);
    const { bytesRead } = await handle.read(value, 0, value.length, 0);
    assert.equal(bytesRead, pngSignature.length, `short PNG evidence read: ${path}`);
    assert(value.equals(pngSignature), `invalid PNG evidence: ${path}`);
  } finally {
    await handle.close();
  }
}

async function copyFileBounded(source, destination, state, sourceLabel, relativePath) {
  const stat = await lstat(source);
  assert(
    stat.isFile() && !stat.isSymbolicLink(),
    `evidence must be a regular file: ${sourceLabel}`,
  );
  assert(stat.size > 0, `evidence must not be empty: ${sourceLabel}`);
  assert(stat.size <= limits.maxFileBytes, `evidence file exceeds limit: ${sourceLabel}`);
  const extension = extname(source).toLowerCase();
  assert(allowedExtensions.has(extension), `evidence file type refused: ${sourceLabel}`);
  state.files += 1;
  state.bytes += stat.size;
  assert(state.files <= limits.maxFiles, "evidence file-count limit");
  assert(state.bytes <= limits.maxTotalBytes, "evidence total-byte limit");
  await validateContent(source, extension, stat);
  const sourceSha256 = await hashFile(source, stat);
  const sourceAfterHash = await lstat(source);
  assert.equal(sourceAfterHash.dev, stat.dev, `evidence changed device: ${sourceLabel}`);
  assert.equal(sourceAfterHash.ino, stat.ino, `evidence changed inode: ${sourceLabel}`);
  assert.equal(sourceAfterHash.size, stat.size, `evidence changed size: ${sourceLabel}`);
  await copyFile(source, destination, constants.COPYFILE_EXCL);
  await chmod(destination, 0o444);
  const destinationStat = await lstat(destination);
  assert(destinationStat.isFile() && !destinationStat.isSymbolicLink(), "copied evidence file");
  assert.equal(destinationStat.size, stat.size, `copied evidence size: ${sourceLabel}`);
  assert.equal(
    await hashFile(destination, destinationStat),
    sourceSha256,
    `copied evidence hash: ${sourceLabel}`,
  );
  state.entries.push({
    source: sourceLabel,
    path: relativePath,
    bytes: stat.size,
    sha256: sourceSha256,
  });
}

async function copyFixtureDirectory(runnerTemp, output, directory, state) {
  const source = childPath(runnerTemp, directory, directory);
  const sourceStat = await lstat(source).catch((error) => {
    if (error?.code === "ENOENT") return undefined;
    throw error;
  });
  if (!sourceStat) return false;
  assert(sourceStat.isDirectory() && !sourceStat.isSymbolicLink(), `${directory} directory`);
  const names = (await readdir(source)).toSorted();
  if (names.length === 0) return false;
  const destination = join(output, directory);
  await mkdir(destination, { mode: 0o755 });
  await names.reduce(async (previous, name) => {
    await previous;
    assert(name === basename(name) && name !== "." && name !== "..", `${directory} file name`);
    await copyFileBounded(
      join(source, name),
      join(destination, name),
      state,
      `${directory}/${name}`,
      `${directory}/${name}`,
    );
  }, Promise.resolve());
  return true;
}

async function writeInventory(path, record) {
  const temporary = `${path}.tmp-${process.pid}`;
  await rm(temporary, { force: true });
  const handle = await open(temporary, "wx", 0o444);
  try {
    await handle.writeFile(`${JSON.stringify(record, null, 2)}\n`, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temporary, path);
}

async function collectEvidence(options) {
  const started = performance.now();
  const runnerTempInput = resolve(options.runnerTemp);
  const runnerTempStat = await lstat(runnerTempInput);
  assert(runnerTempStat.isDirectory() && !runnerTempStat.isSymbolicLink(), "runner temp directory");
  const runnerTemp = await realpath(runnerTempInput);
  const output = childPath(runnerTemp, options.output, "artifact output");
  assert(!fixtureDirectories.some((directory) => output === join(runnerTemp, directory)), "output");
  await mkdir(output, { mode: 0o755 });
  const state = { files: 0, bytes: 0, entries: [] };
  const missingSources = [];
  try {
    await fixtureDirectories.reduce(async (previous, directory) => {
      await previous;
      if (!(await copyFixtureDirectory(runnerTemp, output, directory, state)))
        missingSources.push(directory);
    }, Promise.resolve());
    const inventorySource = childPath(runnerTemp, browserInventory, "browser inventory");
    const inventoryStat = await lstat(inventorySource).catch((error) => {
      if (error?.code === "ENOENT") return undefined;
      throw error;
    });
    if (inventoryStat)
      await copyFileBounded(
        inventorySource,
        join(output, browserInventory),
        state,
        browserInventory,
        browserInventory,
      );
    else missingSources.push(browserInventory);
    if (!state.entries.some((entry) => entry.path.endsWith(".png")))
      missingSources.push("screenshot");
    const record = {
      schema,
      bounds: limits,
      sources: [...fixtureDirectories, browserInventory],
      complete: missingSources.length === 0,
      missingSources,
      files: state.files,
      bytes: state.bytes,
      exportElapsedMs: Math.ceil(performance.now() - started),
      entries: state.entries.toSorted((left, right) => left.path.localeCompare(right.path)),
    };
    await writeInventory(join(output, evidenceInventory), record);
    return record;
  } catch (error) {
    await rm(output, { force: true, recursive: true });
    throw error;
  }
}

async function verifyEvidence(path) {
  const stat = await lstat(path);
  assert(stat.isFile() && !stat.isSymbolicLink(), "artifact inventory regular file");
  assert(stat.size > 0 && stat.size <= 1024 * 1024, "artifact inventory size");
  const record = JSON.parse((await readFile(path)).toString("utf8"));
  assert.equal(record.schema, schema, "artifact inventory schema");
  assert.equal(record.complete, true, "artifact evidence complete");
  assert.deepEqual(record.missingSources, [], "artifact missing sources");
  assert(Number.isSafeInteger(record.files) && record.files > 0, "artifact evidence files");
  assert(
    Array.isArray(record.entries) && record.entries.length === record.files,
    "artifact entries",
  );
  return record;
}

function parseArguments(argv) {
  const mode = argv[0];
  assert(mode === "collect" || mode === "verify", "mode must be collect or verify");
  const values = {};
  for (let index = 1; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    assert(key?.startsWith("--") && value !== undefined, "arguments are --key value pairs");
    const name = key.slice(2).replaceAll(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    assert(!Object.hasOwn(values, name), `duplicate argument ${key}`);
    values[name] = value;
  }
  if (mode === "verify") {
    assert.deepEqual(Object.keys(values), ["input"], "verify arguments");
    return { mode, ...values };
  }
  assert.deepEqual(Object.keys(values).toSorted(), ["output", "runnerTemp"], "collect arguments");
  assert(!values.output.includes("/") && !values.output.includes("\\"), "output directory name");
  return { mode, ...values };
}

async function main(argv) {
  const options = parseArguments(argv);
  const record =
    options.mode === "collect"
      ? await collectEvidence(options)
      : await verifyEvidence(options.input);
  process.stdout.write(
    `${JSON.stringify({ schema: record.schema, files: record.files, bytes: record.bytes, exportElapsedMs: record.exportElapsedMs })}\n`,
  );
  if (!record.complete) process.exitCode = 1;
}

export { collectEvidence, evidenceInventory, fixtureDirectories, limits, schema, verifyEvidence };

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
