import assert from "node:assert/strict";
import { lstat, realpath, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(import.meta.url);
const repository = resolve(dirname(script), "..");

async function missing(path) {
  try {
    await lstat(path);
    return false;
  } catch (error) {
    if (error?.code === "ENOENT") return true;
    throw error;
  }
}

export async function cleanAppBuildOutput(root) {
  const expectedRoot = resolve(root);
  assert.equal(await realpath(expectedRoot), expectedRoot, "Repository root must not be a symlink");

  const app = join(expectedRoot, "apps/app");
  const appEntry = await lstat(app);
  assert(appEntry.isDirectory() && !appEntry.isSymbolicLink(), "App root must be a directory");
  assert.equal(await realpath(app), app, "App root must not redirect through a symlink");

  const output = join(app, "dist");
  if (await missing(output)) return { output, removed: false };

  const entry = await lstat(output);
  assert(entry.isDirectory() && !entry.isSymbolicLink(), "App build output must be a directory");
  assert.equal(
    await realpath(output),
    output,
    "App build output must not redirect through a symlink",
  );
  await rm(output, { recursive: true, force: false, maxRetries: 0 });
  assert.equal(await missing(output), true, "App build output removal must settle");
  return { output, removed: true };
}

if (process.argv[1] === script) {
  assert.equal(process.argv.length, 2, "The build-output cleaner takes no arguments");
  const result = await cleanAppBuildOutput(repository);
  console.log(JSON.stringify({ removed: result.removed, output: "apps/app/dist" }));
}
