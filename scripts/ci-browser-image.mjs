import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const browserRoot = "/opt/safu-ci/ms-playwright";
export const manifestSha256 = "545d52f8382c391e605562c330e9c1c534a16045898203037a49bb8bd769a946";
export const executables = Object.freeze([
  "chromium-1243/chrome-linux64/chrome",
  "chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell",
  "webkit-2359/pw_run.sh",
  "ffmpeg-1011/ffmpeg-linux",
]);
const digest = (value) => createHash("sha256").update(value).digest("hex");
const sha = /^[a-f0-9]{40}$/u;
const hash = /^[a-f0-9]{64}$/u;

function regularPath(path) {
  const absolute = resolve(path);
  let current = sep;
  for (const part of absolute.split(sep).filter(Boolean)) {
    current = join(current, part);
    assert(!lstatSync(current).isSymbolicLink(), "symlink in image inventory");
  }
  assert.equal(realpathSync(absolute), absolute, "image path escaped");
  assert(lstatSync(absolute).isFile(), "image inventory is not a regular file");
}

function boundedFile(path, limit) {
  regularPath(path);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = fstatSync(fd);
    assert(before.isFile() && before.size <= limit, "image metadata exceeds bound");
    const buffer = Buffer.alloc(limit + 1);
    const length = readSync(fd, buffer, 0, buffer.length, 0);
    const bytes = buffer.subarray(0, length);
    const after = fstatSync(fd);
    assert.equal(bytes.length, before.size, "image metadata changed");
    assert.equal(after.mtimeMs, before.mtimeMs, "image metadata changed");
    return bytes;
  } finally {
    closeSync(fd);
  }
}

// Runtime facts are supplied separately so refusal controls exercise real temporary files.
export function verifyBrowserImage({
  env,
  platform,
  arch,
  nodeVersion,
  pnpmVersion,
  osRelease,
  head,
  playwrightVersion,
  manifest,
  imageDirectory = "/opt/safu-ci",
}) {
  assert.equal(platform, "linux", "Linux required");
  assert.equal(arch, "x64", "x64 required");
  assert.equal(nodeVersion, "26.12.1", "Node version mismatch");
  assert.equal(pnpmVersion, "12.16.1", "pnpm version mismatch");
  const fields = new Map(
    osRelease
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const at = line.indexOf("=");
        return [line.slice(0, at), line.slice(at + 1).replace(/^"(.*)"$/u, "$1")];
      }),
  );
  assert.equal(fields.get("ID"), "ubuntu", "Ubuntu required");
  assert.equal(fields.get("VERSION_ID"), "24.04", "Ubuntu version mismatch");
  assert.equal(playwrightVersion, "1.63.0", "Playwright version mismatch");
  assert.equal(digest(manifest), manifestSha256, "browser manifest mismatch");
  assert(sha.test(env.SAFU_EXPERIMENT_SOURCE_SHA ?? ""), "experiment source missing");
  assert.equal(head, env.SAFU_EXPERIMENT_SOURCE_SHA, "checkout HEAD mismatch");
  assert(sha.test(env.SAFU_IMAGE_SOURCE_SHA ?? ""), "image source missing");
  assert(
    /^btnr1wk3ww\.registry\.depot\.dev\/safu\/ci-browsers@sha256:[a-f0-9]{64}$/u.test(
      env.SAFU_BROWSER_IMAGE ?? "",
    ),
    "immutable personal image required",
  );
  assert.equal(env.PLAYWRIGHT_BROWSERS_PATH, browserRoot, "browser root mismatch");
  assert.equal(env.SAFU_IMAGE_MASK_CANARY, undefined, "image environment canary survived");
  // lstat catches dangling sentinel symlinks as well as ordinary files.
  try {
    lstatSync(join(imageDirectory, "removed-canary"));
    assert.fail("image file canary survived");
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
  const metadata = JSON.parse(
    boundedFile(join(imageDirectory, "browser-image.json"), 4096).toString("utf8"),
  );
  assert(
    metadata !== null && typeof metadata === "object" && !Array.isArray(metadata),
    "invalid image metadata",
  );
  assert.deepEqual(
    Object.keys(metadata).sort(),
    [
      "browserManifestSha256",
      "playwrightVersion",
      "publisherTokenSha256",
      "sourceCommit",
      "version",
    ],
    "image metadata keys mismatch",
  );
  assert.equal(metadata.version, 1, "image metadata version mismatch");
  assert.equal(metadata.sourceCommit, env.SAFU_IMAGE_SOURCE_SHA, "publisher source mismatch");
  assert.equal(metadata.playwrightVersion, "1.63.0", "image Playwright mismatch");
  assert.equal(metadata.browserManifestSha256, manifestSha256, "image manifest mismatch");
  assert(
    typeof metadata.publisherTokenSha256 === "string" && hash.test(metadata.publisherTokenSha256),
    "publisher token fingerprint invalid",
  );
  assert(
    typeof env.DEPOT_TOKEN === "string" &&
      env.DEPOT_TOKEN.length > 0 &&
      env.DEPOT_TOKEN.length <= 16384,
    "current job token missing or oversized",
  );
  for (const name of ["DEPOT_TOKEN", "DEPOT_SNAPSHOT_TOKEN", "REGISTRY_PASSWORD"]) {
    const value = env[name];
    if (value === undefined) continue;
    assert(typeof value === "string" && value.length <= 16384, "credential value invalid");
    // A fresh job token must not conceal a retained secondary publication credential.
    assert(digest(value) !== metadata.publisherTokenSha256, "publisher credential survived");
  }
  const root = join(imageDirectory, "ms-playwright");
  const files = executables.map((relative) => {
    const path = join(root, relative);
    regularPath(path);
    const stat = lstatSync(path);
    assert(
      stat.size > 0 && (stat.mode & 0o111) !== 0,
      "browser executable missing or not executable",
    );
    return { path: relative, bytes: stat.size };
  });
  return {
    version: 1,
    sourceCommit: head,
    imageSourceCommit: metadata.sourceCommit,
    image: env.SAFU_BROWSER_IMAGE,
    playwrightVersion,
    browserManifestSha256: manifestSha256,
    executables: files,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const require = createRequire(join(process.cwd(), "package.json"));
    const playwrightPackage = require.resolve("playwright/package.json");
    const coreRequire = createRequire(playwrightPackage);
    const corePackage = coreRequire.resolve("playwright-core/package.json");
    const command = (name, args) =>
      execFileSync(name, args, {
        encoding: "utf8",
        timeout: 10000,
        maxBuffer: 4096,
        stdio: ["ignore", "pipe", "pipe"],
      }).trim();
    const manifestPath = join(dirname(corePackage), "browsers.json");
    assert(existsSync(manifestPath), "browser manifest absent");
    const result = verifyBrowserImage({
      env: process.env,
      platform: process.platform,
      arch: process.arch,
      nodeVersion: process.versions.node,
      pnpmVersion: command("pnpm", ["--version"]),
      osRelease: boundedFile(realpathSync("/etc/os-release"), 16384).toString("utf8"),
      head: command("git", ["rev-parse", "HEAD"]),
      playwrightVersion: JSON.parse(readFileSync(playwrightPackage, "utf8")).version,
      manifest: boundedFile(realpathSync(manifestPath), 16384),
    });
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch {
    // Never reflect token values, malformed metadata, or child-process output.
    process.stderr.write(
      "CI browser image preflight refused; inspect pinned inventory and runtime configuration.\n",
    );
    process.exitCode = 1;
  }
}
