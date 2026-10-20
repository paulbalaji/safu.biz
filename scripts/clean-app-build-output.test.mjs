import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { cleanAppBuildOutput } from "./clean-app-build-output.mjs";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "safu-clean-app-output-"));
  await mkdir(join(root, "apps/app"), { recursive: true });
  return realpath(root);
}

test("removes an existing App output tree and accepts an already clean tree", async () => {
  const root = await fixture();
  try {
    await mkdir(join(root, "apps/app/dist/assets"), { recursive: true });
    await writeFile(join(root, "apps/app/dist/assets/current.js"), "current");
    await writeFile(join(root, "apps/app/dist/assets/stale.js"), "stale");

    assert.equal((await cleanAppBuildOutput(root)).removed, true);
    assert.equal((await cleanAppBuildOutput(root)).removed, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("refuses a file or symlink in place of the generated output directory", async () => {
  const root = await fixture();
  const outside = await mkdtemp(join(tmpdir(), "safu-clean-app-output-outside-"));
  try {
    const output = join(root, "apps/app/dist");
    await writeFile(output, "not a generated directory");
    await assert.rejects(() => cleanAppBuildOutput(root), /must be a directory/u);
    await rm(output);

    const marker = join(outside, "marker");
    await writeFile(marker, "preserve");
    await symlink(outside, output);
    await assert.rejects(() => cleanAppBuildOutput(root), /must be a directory/u);
    assert.equal(await readFile(marker, "utf8"), "preserve");
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test("refuses a repository reached through a symlink", async () => {
  const root = await fixture();
  const parent = await mkdtemp(join(tmpdir(), "safu-clean-app-output-link-"));
  try {
    const linked = join(parent, "repository");
    await symlink(root, linked);
    await assert.rejects(
      () => cleanAppBuildOutput(linked),
      /Repository root must not be a symlink/u,
    );
  } finally {
    await rm(parent, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  }
});
