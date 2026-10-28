import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  browserRoot,
  executables,
  manifestSha256,
  verifyBrowserImage,
} from "./ci-browser-image.mjs";

const require = createRequire(import.meta.url);
const coreRequire = createRequire(require.resolve("playwright/package.json"));
const manifest = readFileSync(
  join(dirname(coreRequire.resolve("playwright-core/package.json")), "browsers.json"),
);
const sha = "a".repeat(40);
const publisher = "synthetic-publisher-credential";
const digest = (value) => createHash("sha256").update(value).digest("hex");

function fixture(t) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "safu-browser-image-test-")));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const metadata = {
    version: 1,
    sourceCommit: sha,
    playwrightVersion: "1.63.0",
    browserManifestSha256: manifestSha256,
    publisherTokenSha256: digest(publisher),
  };
  const save = () => writeFileSync(join(directory, "browser-image.json"), JSON.stringify(metadata));
  save();
  for (const relative of executables) {
    const path = join(directory, "ms-playwright", relative);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "fixture executable; never executed\n", { mode: 0o755 });
  }
  const input = {
    imageDirectory: directory,
    env: {
      SAFU_EXPERIMENT_SOURCE_SHA: sha,
      SAFU_IMAGE_SOURCE_SHA: sha,
      SAFU_BROWSER_IMAGE: `btnr1wk3ww.registry.depot.dev/safu/ci-browsers@sha256:${"b".repeat(64)}`,
      PLAYWRIGHT_BROWSERS_PATH: browserRoot,
      DEPOT_TOKEN: "synthetic-current-job-credential",
    },
    platform: "linux",
    arch: "x64",
    nodeVersion: "26.12.1",
    pnpmVersion: "12.16.1",
    osRelease: 'NAME="Ubuntu"\nID=ubuntu\nVERSION_ID="24.04"\n',
    head: sha,
    playwrightVersion: "1.63.0",
    manifest,
  };
  return { input, directory, metadata, save };
}

test("accepts exact pinned inventory and emits no credential fingerprints", (t) => {
  const { input } = fixture(t);
  const result = verifyBrowserImage(input);
  assert.deepEqual(
    result.executables.map((entry) => entry.path),
    executables,
  );
  const output = JSON.stringify(result);
  assert(!output.includes(publisher));
  assert(!output.includes(digest(publisher)));
  assert(!output.includes(input.env.DEPOT_TOKEN));
});

for (const [field, value] of [
  ["platform", "darwin"],
  ["arch", "arm64"],
  ["nodeVersion", "26.11.0"],
  ["pnpmVersion", "12.11.3"],
  ["playwrightVersion", "1.64.0"],
  ["osRelease", 'ID=ubuntu\nVERSION_ID="22.04"'],
  ["osRelease", 'ID=debian\nVERSION_ID="24.04"'],
  ["head", "c".repeat(40)],
  ["manifest", Buffer.from("{}")],
]) {
  test(`refuses runtime drift: ${field} ${String(value).slice(0, 30)}`, (t) => {
    const { input } = fixture(t);
    assert.throws(() => verifyBrowserImage({ ...input, [field]: value }));
  });
}

for (const [field, value] of [
  ["SAFU_BROWSER_IMAGE", "btnr1wk3ww.registry.depot.dev/safu/ci-browsers:latest"],
  ["SAFU_BROWSER_IMAGE", `other.registry.depot.dev/safu/ci-browsers@sha256:${"b".repeat(64)}`],
  ["SAFU_EXPERIMENT_SOURCE_SHA", ""],
  ["SAFU_IMAGE_SOURCE_SHA", "d".repeat(40)],
  ["PLAYWRIGHT_BROWSERS_PATH", "/tmp/browsers"],
  ["SAFU_IMAGE_MASK_CANARY", ""],
  ["DEPOT_TOKEN", publisher],
  ["DEPOT_TOKEN", ""],
]) {
  test(`refuses environment drift: ${field} ${value.slice(0, 12)}`, (t) => {
    const { input } = fixture(t);
    input.env[field] = value;
    assert.throws(() => verifyBrowserImage(input));
  });
}

for (const mutation of [
  "unknown",
  "version",
  "hash",
  "source",
  "token",
  "oversize",
  "malformed",
  "symlink",
]) {
  test(`refuses metadata ${mutation}`, (t) => {
    const { input, directory, metadata, save } = fixture(t);
    if (mutation === "unknown") metadata.extra = true;
    if (mutation === "version") metadata.version = 2;
    if (mutation === "hash") metadata.browserManifestSha256 = "c".repeat(64);
    if (mutation === "source") metadata.sourceCommit = "c".repeat(40);
    if (mutation === "token") metadata.publisherTokenSha256 = "invalid";
    save();
    const path = join(directory, "browser-image.json");
    if (mutation === "oversize") writeFileSync(path, " ".repeat(4097));
    if (mutation === "malformed") writeFileSync(path, "[");
    if (mutation === "symlink") {
      rmSync(path);
      symlinkSync("absent", path);
    }
    assert.throws(() => verifyBrowserImage(input));
  });
}

for (const mutation of [
  "missing",
  "empty",
  "non-executable",
  "directory",
  "file-symlink",
  "ancestor-symlink",
  "canary",
  "dangling-canary",
]) {
  test(`refuses actual filesystem ${mutation}`, (t) => {
    const { input, directory } = fixture(t);
    const path = join(directory, "ms-playwright", executables[0]);
    if (mutation === "missing") rmSync(path);
    if (mutation === "empty") writeFileSync(path, "");
    if (mutation === "non-executable") chmodSync(path, 0o644);
    if (mutation === "directory") {
      rmSync(path);
      mkdirSync(path);
    }
    if (mutation === "file-symlink") {
      rmSync(path);
      symlinkSync(join(directory, "browser-image.json"), path);
    }
    if (mutation === "ancestor-symlink") {
      rmSync(dirname(path), { recursive: true });
      symlinkSync(directory, dirname(path));
    }
    if (mutation === "canary") writeFileSync(join(directory, "removed-canary"), "public sentinel");
    if (mutation === "dangling-canary") symlinkSync("absent", join(directory, "removed-canary"));
    assert.throws(() => verifyBrowserImage(input));
  });
}

test("experiment checkout and trusted image publisher may be different exact commits", (t) => {
  const { input } = fixture(t);
  input.head = "e".repeat(40);
  input.env.SAFU_EXPERIMENT_SOURCE_SHA = input.head;
  assert.equal(verifyBrowserImage(input).imageSourceCommit, sha);
});

for (const relative of executables.slice(1)) {
  test(`refuses absent required executable ${relative}`, (t) => {
    const { input, directory } = fixture(t);
    rmSync(join(directory, "ms-playwright", relative));
    assert.throws(() => verifyBrowserImage(input));
  });
}

for (const name of ["DEPOT_SNAPSHOT_TOKEN", "REGISTRY_PASSWORD"]) {
  test(`refuses retained ${name} despite a fresh mandatory primary token`, (t) => {
    const { input } = fixture(t);
    input.env[name] = publisher;
    assert.throws(() => verifyBrowserImage(input), /publisher credential survived/u);
  });
  test(`accepts independent ${name} without exposing it`, (t) => {
    const { input } = fixture(t);
    input.env[name] = "synthetic-independent-secondary";
    const output = JSON.stringify(verifyBrowserImage(input));
    assert(!output.includes(input.env[name]));
    assert(!output.includes(digest(input.env[name])));
  });
}
