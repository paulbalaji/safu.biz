import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { cleanBuildOutput } from "./clean-build-output.mjs";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "safu-clean-app-output-"));
  await mkdir(join(root, "apps/app"), { recursive: true });
  await mkdir(join(root, "apps/service"), { recursive: true });
  await mkdir(join(root, "apps/site"), { recursive: true });
  return realpath(root);
}

test("removes an existing App output tree and accepts an already clean tree", async () => {
  const root = await fixture();
  try {
    await mkdir(join(root, "apps/app/dist/assets"), { recursive: true });
    await writeFile(join(root, "apps/app/dist/assets/current.js"), "current");
    await writeFile(join(root, "apps/app/dist/assets/stale.js"), "stale");

    assert.equal((await cleanBuildOutput(root, "app")).removed, true);
    assert.equal((await cleanBuildOutput(root, "app")).removed, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("recovery cleanup preserves the hosted app and recovery source", async () => {
  const root = await fixture();
  try {
    await mkdir(join(root, "apps/app/recovery/dist"), { recursive: true });
    await mkdir(join(root, "apps/app/dist"), { recursive: true });
    await writeFile(join(root, "apps/app/recovery/dist/stale.js"), "old");
    await writeFile(join(root, "apps/app/recovery/index.html"), "source");
    await writeFile(join(root, "apps/app/dist/index.html"), "hosted");
    assert.equal((await cleanBuildOutput(root, "recovery")).removed, true);
    assert.equal((await cleanBuildOutput(root, "recovery")).removed, false);
    assert.equal(await readFile(join(root, "apps/app/recovery/index.html"), "utf8"), "source");
    assert.equal(await readFile(join(root, "apps/app/dist/index.html"), "utf8"), "hosted");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

for (const target of ["app", "site"]) {
  test(`${target} refuses a file or symlink in place of the generated output directory`, async () => {
    const root = await fixture();
    const outside = await mkdtemp(join(tmpdir(), "safu-clean-app-output-outside-"));
    try {
      const output = join(root, `apps/${target}/dist`);
      await writeFile(output, "not a generated directory");
      await assert.rejects(() => cleanBuildOutput(root, target), /must be a directory/u);
      await rm(output);

      const marker = join(outside, "marker");
      await writeFile(marker, "preserve");
      await symlink(outside, output);
      await assert.rejects(() => cleanBuildOutput(root, target), /must be a directory/u);
      assert.equal(await readFile(marker, "utf8"), "preserve");
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });
}

test("refuses a repository reached through a symlink", async () => {
  const root = await fixture();
  const parent = await mkdtemp(join(tmpdir(), "safu-clean-app-output-link-"));
  try {
    const linked = join(parent, "repository");
    await symlink(root, linked);
    await assert.rejects(
      () => cleanBuildOutput(linked, "app"),
      /Repository root must not be a symlink/u,
    );
  } finally {
    await rm(parent, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  }
});

test("site cleanup removes only dist and preserves marketing compilation, state and source", async () => {
  const root = await fixture();
  const output = join(root, "apps/site/dist");
  const protectedFiles = [
    "apps/site/src/pages/index.astro",
    "apps/site/public/favicon.svg",
    "apps/site/deploy/marketing/.cloudflare/output/v0/config.json",
    "apps/site/deploy/marketing/.cloudflare/local-state",
    "apps/app/dist/assets/current.js",
    "apps/service/.cloudflare/output/v0/workers/default/assets/current.js",
  ];
  try {
    assert.equal((await cleanBuildOutput(root, "site")).removed, false);
    await mkdir(join(output, "_astro"), { recursive: true });
    await writeFile(join(output, "_astro/current.css"), "current");
    await writeFile(join(output, "_astro/stale.css"), "stale");
    await Promise.all(
      protectedFiles.map(async (name) => {
        await mkdir(join(root, name, ".."), { recursive: true });
        await writeFile(join(root, name), `preserve ${name}`);
      }),
    );
    assert.equal((await cleanBuildOutput(root, "site")).removed, true);
    assert.equal((await cleanBuildOutput(root, "site")).removed, false);
    await Promise.all(
      protectedFiles.map(async (name) =>
        assert.equal(await readFile(join(root, name), "utf8"), `preserve ${name}`),
      ),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("service cleanup removes only staged assets and preserves Worker and local state", async () => {
  const root = await fixture();
  const output = join(root, "apps/service/.cloudflare/output/v0/workers/default/assets");
  const worker = join(root, "apps/service/.cloudflare/output/v0/workers/default/index.mjs");
  const state = join(root, "apps/service/.cloudflare/local-state");
  try {
    assert.equal((await cleanBuildOutput(root, "service-assets")).removed, false);
    await mkdir(join(output, "assets"), { recursive: true });
    await writeFile(join(output, "assets/stale.js"), "stale generated chunk");
    await writeFile(worker, "preserve Worker");
    await writeFile(state, "preserve state");
    assert.equal((await cleanBuildOutput(root, "service-assets")).removed, true);
    assert.equal((await cleanBuildOutput(root, "service-assets")).removed, false);
    assert.equal(await readFile(worker, "utf8"), "preserve Worker");
    assert.equal(await readFile(state, "utf8"), "preserve state");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

for (const component of [
  ".cloudflare",
  ".cloudflare/output",
  ".cloudflare/output/v0/workers/default/assets",
]) {
  test(`service cleanup refuses a file or symlink at ${component}`, async () => {
    const root = await fixture();
    const outside = await mkdtemp(join(tmpdir(), "safu-clean-service-output-outside-"));
    const location = join(root, "apps/service", component);
    try {
      await mkdir(join(location, ".."), { recursive: true });
      await writeFile(location, "not a generated directory");
      await assert.rejects(() => cleanBuildOutput(root, "service-assets"), /must be a directory/u);
      await rm(location);
      await writeFile(join(outside, "marker"), "preserve outside");
      await symlink(outside, location);
      await assert.rejects(() => cleanBuildOutput(root, "service-assets"), /must be a directory/u);
      assert.equal(await readFile(join(outside, "marker"), "utf8"), "preserve outside");
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });
}

for (const target of ["app", "site", "service-assets"]) {
  test(`${target} cleanup refuses a missing or redirected workspace root`, async () => {
    const root = await fixture();
    const outside = await mkdtemp(join(tmpdir(), "safu-clean-workspace-outside-"));
    const workspace = join(root, "apps", target === "service-assets" ? "service" : target);
    try {
      await rm(workspace, { recursive: true });
      await assert.rejects(() => cleanBuildOutput(root, target), { code: "ENOENT" });
      await writeFile(join(outside, "marker"), "preserve outside");
      await symlink(outside, workspace);
      await assert.rejects(
        () => cleanBuildOutput(root, target),
        /Workspace root must be a directory/u,
      );
      assert.equal(await readFile(join(outside, "marker"), "utf8"), "preserve outside");
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });
}

test("unknown targets refuse before touching any output", async () => {
  const root = await fixture();
  try {
    await mkdir(join(root, "apps/app/dist"));
    const marker = join(root, "apps/app/dist/preserve.js");
    await writeFile(marker, "preserve");
    await assert.rejects(() => cleanBuildOutput(root, "../dist"), /Unknown build-output target/u);
    await assert.rejects(() => cleanBuildOutput(root, "__proto__"), /Unknown build-output target/u);
    assert.equal(await readFile(marker, "utf8"), "preserve");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("marketing cleanup removes only staged assets and preserves compilation, state and source", async () => {
  const root = await fixture();
  const output = join(
    root,
    "apps/site/deploy/marketing/.cloudflare/output/v0/workers/default/assets",
  );
  const protectedFiles = [
    "apps/site/deploy/marketing/.cloudflare/output/v0/config.json",
    "apps/site/deploy/marketing/.cloudflare/output/v0/workers/default/worker.config.json",
    "apps/site/deploy/marketing/.cloudflare/local-state",
    "apps/site/deploy/marketing/.cloudflare/state/preserve.json",
    "apps/site/deploy/marketing/cloudflare.config.ts",
    "apps/site/deploy/marketing/wrangler.config.ts",
    "apps/site/src/pages/index.astro",
    "apps/site/public/favicon.svg",
    "apps/site/dist/_astro/current.css",
    "apps/app/dist/assets/current.js",
    "apps/service/.cloudflare/output/v0/workers/default/assets/current.js",
  ];
  try {
    assert.deepEqual(await cleanBuildOutput(root, "marketing-assets"), { output, removed: false });
    await mkdir(join(output, "_astro"), { recursive: true });
    await writeFile(join(output, "index.html"), "current generated page");
    const stale = join(output, "_astro/stale.css");
    await writeFile(stale, "stale generated stylesheet");
    await Promise.all(
      protectedFiles.map(async (name) => {
        await mkdir(join(root, name, ".."), { recursive: true });
        await writeFile(join(root, name), `preserve ${name}`);
      }),
    );
    assert.deepEqual(await cleanBuildOutput(root, "marketing-assets"), { output, removed: true });
    await assert.rejects(() => readFile(stale), { code: "ENOENT" });
    assert.deepEqual(await cleanBuildOutput(root, "marketing-assets"), { output, removed: false });
    await Promise.all(
      protectedFiles.map(async (name) =>
        assert.equal(await readFile(join(root, name), "utf8"), `preserve ${name}`),
      ),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

for (const component of [
  "deploy",
  "deploy/marketing",
  "deploy/marketing/.cloudflare",
  "deploy/marketing/.cloudflare/output",
  "deploy/marketing/.cloudflare/output/v0",
  "deploy/marketing/.cloudflare/output/v0/workers",
  "deploy/marketing/.cloudflare/output/v0/workers/default",
  "deploy/marketing/.cloudflare/output/v0/workers/default/assets",
]) {
  test(`marketing cleanup refuses a file or symlink at ${component}`, async () => {
    const root = await fixture();
    const outside = await mkdtemp(join(tmpdir(), "safu-clean-marketing-output-outside-"));
    const location = join(root, "apps/site", component);
    try {
      await mkdir(join(location, ".."), { recursive: true });
      await writeFile(location, "not a generated directory");
      await assert.rejects(
        () => cleanBuildOutput(root, "marketing-assets"),
        /must be a directory/u,
      );
      await rm(location);
      await writeFile(join(outside, "marker"), "preserve outside");
      await symlink(outside, location);
      await assert.rejects(
        () => cleanBuildOutput(root, "marketing-assets"),
        /must be a directory/u,
      );
      assert.equal(await readFile(join(outside, "marker"), "utf8"), "preserve outside");
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });
}

test("marketing cleanup refuses a missing or redirected Site workspace", async () => {
  const root = await fixture();
  const outside = await mkdtemp(join(tmpdir(), "safu-clean-marketing-workspace-outside-"));
  const workspace = join(root, "apps/site");
  try {
    await rm(workspace, { recursive: true });
    await assert.rejects(() => cleanBuildOutput(root, "marketing-assets"), { code: "ENOENT" });
    await writeFile(join(outside, "marker"), "preserve outside");
    await symlink(outside, workspace);
    await assert.rejects(
      () => cleanBuildOutput(root, "marketing-assets"),
      /Workspace root must be a directory/u,
    );
    assert.equal(await readFile(join(outside, "marker"), "utf8"), "preserve outside");
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});
