import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readJson } from "../src/json-input.js";

const limit = 1024 * 1024;
let directory = "";
let filename = "";
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "safu-json-input-"));
  filename = join(directory, "input.json");
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe("bounded CLI JSON input", () => {
  it("accepts exactly 1 MiB of UTF-8 JSON bytes", async () => {
    const value = "é".repeat((limit - 2) / 2);
    await writeFile(filename, JSON.stringify(value));
    expect(await readJson(filename)).toBe(value);
  });

  it("refuses oversized files and malformed UTF-8", async () => {
    await writeFile(filename, " ".repeat(limit + 1));
    await expect(readJson(filename)).rejects.toThrow("exceeds 1 MiB");
    await writeFile(filename, new Uint8Array([34, 255, 34]));
    await expect(readJson(filename)).rejects.toThrow("not valid UTF-8");
  });

  it("refuses directories and pre-aborted work", async () => {
    await expect(readJson(directory)).rejects.toThrow("regular JSON files");
    await expect(readJson(filename, AbortSignal.abort(new Error("cancelled")))).rejects.toThrow(
      "cancelled",
    );
  });

  it.skipIf(process.platform === "win32")(
    "refuses a FIFO without waiting for a writer",
    async () => {
      const created = spawnSync("mkfifo", [filename], { timeout: 5000 });
      expect(created.status).toBe(0);
      const result = spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import {readJson} from ${JSON.stringify(new URL("../dist/json-input.js", import.meta.url).href)};
try { await readJson(${JSON.stringify(filename)}); process.exitCode=2; }
catch(error) { console.log(error.message); }`,
        ],
        { encoding: "utf8", timeout: 5000 },
      );
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("regular JSON files");
    },
  );

  it.each(["grow", "truncate", "abort"])(
    "bounds reads and closes the same handle on %s during reading",
    async (mode) => {
      await writeFile(filename, JSON.stringify("x".repeat(70_000)));
      const result = spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
const controller = new AbortController();
const originalOpen = fs.open;
let reads=0, bytes=0, closed=0, opens=0;
fs.open = async (...args) => {
  const file = await originalOpen(...args);
  if(args[0] !== ${JSON.stringify(filename)}) return file;
  opens++;
  const originalRead = file.read.bind(file);
  const originalClose = file.close.bind(file);
  file.read = async (...args) => {
    if(reads===0) {
      if(${JSON.stringify(mode)}==='grow') await fs.appendFile(argsFilename, ' '.repeat(${limit * 2}));
      if(${JSON.stringify(mode)}==='truncate') await fs.truncate(argsFilename, 2);
    }
    const result = await originalRead(...args);
    reads++; bytes+=result.bytesRead;
    if(${JSON.stringify(mode)}==='abort') controller.abort(new Error('cancelled'));
    return result;
  };
  file.close = async () => { closed++; return originalClose(); };
  return file;
};
const argsFilename=${JSON.stringify(filename)};
syncBuiltinESMExports();
const {readJson} = await import(${JSON.stringify(new URL("../dist/json-input.js", import.meta.url).href)});
let error;
try { await readJson(argsFilename, controller.signal); }
catch(reason) { error=reason.message; }
console.log(JSON.stringify({error,reads,bytes,closed,opens}));`,
        ],
        { encoding: "utf8", timeout: 5000 },
      );
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(0);
      const output: unknown = JSON.parse(result.stdout);
      expect(output).toMatchObject({
        opens: 1,
        closed: 1,
        ...(mode === "grow"
          ? { error: "Input file exceeds 1 MiB", reads: 17, bytes: limit + 1 }
          : mode === "abort"
            ? { error: "cancelled", reads: 1, bytes: 65_536 }
            : { error: "Input file changed while reading", reads: 2, bytes: 2 }),
      });
    },
  );
});
