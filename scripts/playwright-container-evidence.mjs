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
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { performance } from "node:perf_hooks";

const schema = "safu-playwright-container-evidence/v2";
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
  assert(state.files < limits.maxFiles, "evidence file-count limit");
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

function sameKeys(value, keys) {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).toSorted().join("\0") === keys.toSorted().join("\0")
  );
}

function serializeInventory(record, payloadBytes) {
  let bytes = payloadBytes;
  let text = "";
  for (let attempt = 0; attempt < 8; attempt += 1) {
    record.bytes = bytes;
    text = `${JSON.stringify(record, null, 2)}\n`;
    const next = payloadBytes + Buffer.byteLength(text);
    if (next === bytes) break;
    bytes = next;
  }
  assert.equal(record.bytes, payloadBytes + Buffer.byteLength(text), "artifact byte accounting");
  assert(Buffer.byteLength(text) <= limits.maxFileBytes, "artifact inventory file limit");
  assert(record.bytes <= limits.maxTotalBytes, "evidence total-byte limit");
  return text;
}

async function writeInventory(path, text) {
  const temporary = `${path}.tmp-${process.pid}`;
  await rm(temporary, { force: true });
  const handle = await open(temporary, "wx", 0o444);
  try {
    await handle.writeFile(text, "utf8");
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
      files: state.files + 1,
      bytes: 0,
      exportElapsedMs: Math.ceil(performance.now() - started),
      entries: state.entries.toSorted((left, right) => left.path.localeCompare(right.path)),
    };
    await writeInventory(join(output, evidenceInventory), serializeInventory(record, state.bytes));
    return record;
  } catch (error) {
    await rm(output, { force: true, recursive: true });
    throw error;
  }
}

async function verifyEvidence(path) {
  assert.equal(basename(path), evidenceInventory, "artifact inventory name");
  const output = dirname(resolve(path));
  const outputStat = await lstat(output);
  assert(outputStat.isDirectory() && !outputStat.isSymbolicLink(), "artifact directory");
  const stat = await lstat(path);
  assert(stat.isFile() && !stat.isSymbolicLink(), "artifact inventory regular file");
  assert(stat.size > 0 && stat.size <= limits.maxFileBytes, "artifact inventory size");
  const record = JSON.parse((await readFile(path)).toString("utf8"));
  const afterRead = await lstat(path);
  assert(afterRead.isFile() && !afterRead.isSymbolicLink(), "artifact inventory changed type");
  assert.equal(afterRead.dev, stat.dev, "artifact inventory changed device");
  assert.equal(afterRead.ino, stat.ino, "artifact inventory changed inode");
  assert.equal(afterRead.size, stat.size, "artifact inventory changed size");
  assert(
    sameKeys(record, [
      "bounds",
      "bytes",
      "complete",
      "entries",
      "exportElapsedMs",
      "files",
      "missingSources",
      "schema",
      "sources",
    ]),
    "artifact inventory fields",
  );
  assert.equal(record.schema, schema, "artifact inventory schema");
  assert.deepEqual(record.bounds, limits, "artifact evidence bounds");
  assert.deepEqual(record.sources, [...fixtureDirectories, browserInventory], "artifact sources");
  assert.equal(record.complete, true, "artifact evidence complete");
  assert.deepEqual(record.missingSources, [], "artifact missing sources");
  assert(
    Number.isSafeInteger(record.exportElapsedMs) && record.exportElapsedMs >= 0,
    "artifact export elapsed time",
  );
  assert(Array.isArray(record.entries) && record.entries.length > 0, "artifact entries");
  assert.equal(record.files, record.entries.length + 1, "artifact evidence files");
  assert(record.files <= limits.maxFiles, "artifact file-count limit");

  const verified = await record.entries.reduce(
    async (previous, entry) => {
      const state = await previous;
      assert(sameKeys(entry, ["bytes", "path", "sha256", "source"]), "artifact entry fields");
      assert(typeof entry.path === "string" && entry.path.length > 0, "artifact entry path");
      assert.equal(entry.source, entry.path, "artifact entry source");
      assert(!state.seen.has(entry.path), "duplicate artifact entry");
      state.seen.add(entry.path);
      const entryPath = resolve(output, entry.path);
      assert(entryPath.startsWith(`${output}${sep}`), "artifact entry outside output");
      assert(relative(output, entryPath) === entry.path, "artifact entry outside output");
      const parts = entry.path.split("/");
      const isInventory = parts.length === 1 && entry.path === browserInventory;
      const isFixture =
        parts.length === 2 &&
        fixtureDirectories.includes(parts[0]) &&
        parts[1] === basename(parts[1]);
      assert(isInventory || isFixture, "artifact entry path shape");
      assert(allowedExtensions.has(extname(entry.path).toLowerCase()), "artifact entry extension");
      assert(Number.isSafeInteger(entry.bytes) && entry.bytes > 0, "artifact entry bytes");
      assert(entry.bytes <= limits.maxFileBytes, "artifact entry file limit");
      assert.match(entry.sha256, /^[0-9a-f]{64}$/u, "artifact entry hash");
      const entryStat = await lstat(entryPath);
      assert(
        entryStat.isFile() && !entryStat.isSymbolicLink(),
        `artifact entry regular file: ${entry.path}`,
      );
      assert.equal(entryStat.size, entry.bytes, `artifact entry size: ${entry.path}`);
      await validateContent(entryPath, extname(entry.path).toLowerCase(), entryStat);
      assert.equal(
        await hashFile(entryPath, entryStat),
        entry.sha256,
        `artifact entry hash: ${entry.path}`,
      );
      state.payloadBytes += entry.bytes;
      return state;
    },
    Promise.resolve({ seen: new Set(), payloadBytes: 0 }),
  );
  const { seen, payloadBytes } = verified;
  assert.deepEqual(
    record.entries.map((entry) => entry.path),
    record.entries.map((entry) => entry.path).toSorted(),
    "artifact entry order",
  );
  assert(seen.has(browserInventory), "artifact browser inventory");
  for (const directory of fixtureDirectories) {
    assert(
      [...seen].some((entry) => entry.startsWith(`${directory}/`)),
      `${directory} evidence`,
    );
  }
  assert(
    [...seen].some((entry) => entry.endsWith(".png")),
    "artifact screenshot evidence",
  );

  const expectedRootEntries = [
    ...fixtureDirectories,
    browserInventory,
    evidenceInventory,
  ].toSorted();
  assert.deepEqual(
    (await readdir(output)).toSorted(),
    expectedRootEntries,
    "artifact root entries",
  );
  await fixtureDirectories.reduce(async (previous, directory) => {
    await previous;
    const directoryPath = join(output, directory);
    const directoryStat = await lstat(directoryPath);
    assert(
      directoryStat.isDirectory() && !directoryStat.isSymbolicLink(),
      `${directory} artifact directory`,
    );
    assert.deepEqual(
      (await readdir(directoryPath)).toSorted(),
      [...seen]
        .filter((entry) => entry.startsWith(`${directory}/`))
        .map((entry) => basename(entry))
        .toSorted(),
      `${directory} artifact entries`,
    );
  }, Promise.resolve());
  assert.equal(record.bytes, payloadBytes + stat.size, "artifact evidence bytes");
  assert(record.bytes <= limits.maxTotalBytes, "artifact total-byte limit");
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
