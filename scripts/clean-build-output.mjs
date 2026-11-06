import assert from "node:assert/strict";
import { lstat, realpath, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(import.meta.url);
const repository = resolve(dirname(script), "..");
const outputs = Object.freeze({
  app: "apps/app/dist",
  recovery: "apps/app/recovery/dist",
  site: "apps/site/dist",
  "marketing-assets": "apps/site/deploy/marketing/.cloudflare/output/v0/workers/default/assets",
  "service-assets": "apps/service/.cloudflare/output/v0/workers/default/assets",
});

async function missing(path) {
  try {
    await lstat(path);
    return false;
  } catch (error) {
    if (error?.code === "ENOENT") return true;
    throw error;
  }
}

async function checkedDescendants(base, parts) {
  const [part, ...rest] = parts;
  if (part === undefined) return true;
  const current = join(base, part);
  if (await missing(current)) return false;
  const entry = await lstat(current);
  assert(entry.isDirectory() && !entry.isSymbolicLink(), "Build-output path must be a directory");
  assert.equal(
    await realpath(current),
    current,
    "Build-output path must not redirect through a symlink",
  );
  return checkedDescendants(current, rest);
}

export async function cleanBuildOutput(root, target) {
  assert.equal(typeof target, "string", "A declared build-output target is required");
  assert(Object.hasOwn(outputs, target), "Unknown build-output target");
  const expectedRoot = resolve(root);
  assert.equal(await realpath(expectedRoot), expectedRoot, "Repository root must not be a symlink");
  const parts = outputs[target].split("/");
  const workspace = join(expectedRoot, parts[0], parts[1]);
  const workspaceEntry = await lstat(workspace);
  assert(
    workspaceEntry.isDirectory() && !workspaceEntry.isSymbolicLink(),
    "Workspace root must be a directory",
  );
  assert.equal(
    await realpath(workspace),
    workspace,
    "Workspace root must not redirect through a symlink",
  );
  const output = join(expectedRoot, outputs[target]);
  if (!(await checkedDescendants(workspace, parts.slice(2)))) return { output, removed: false };
  await rm(output, { recursive: true, force: false, maxRetries: 0 });
  assert.equal(await missing(output), true, "Build-output removal must settle");
  return { output, removed: true };
}

if (process.argv[1] === script) {
  assert.equal(process.argv.length, 3, "Pass exactly one declared build-output target");
  const target = process.argv[2];
  const result = await cleanBuildOutput(repository, target);
  console.log(JSON.stringify({ removed: result.removed, output: outputs[target] }));
}
