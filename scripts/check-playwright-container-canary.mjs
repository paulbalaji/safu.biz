import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const workflowPath = resolve(root, ".depot/workflows/playwright-container-canary.yml");
const ciPath = resolve(root, ".depot/workflows/ci.yml");
const manifestPath = resolve(
  root,
  "scripts/fixtures/playwright-v1.63.0-noble-amd64-manifest.json.raw",
);
const configPath = resolve(root, "scripts/fixtures/playwright-v1.63.0-noble-amd64-config.json.raw");

const imageDigest = "sha256:bc6ab0d6d44ff4826e4cb8c1e6d801e185bfc42bb0753f8e2a30efc70db054c7";
const configDigest = "sha256:2c1f4e0fd6450f43ddb46d60c2a6df30855a8588e165b1f2559fb0eda8d7ff35";
const workspaceCommands = Object.freeze([
  'SAFU_DIALOG_FOCUS_SCREENSHOTS="$RUNNER_TEMP/safu-dialog-focus" pnpm app:dialog-focus',
  'SAFU_ACCOUNT_ROUTES_BROWSER=webkit SAFU_ACCOUNT_ROUTES_REPORT="$RUNNER_TEMP/safu-account-routes-webkit.json" pnpm app:account-routes',
  'SAFU_DESKTOP_SWITCH_SCREENSHOTS="$RUNNER_TEMP/safu-desktop-safe-switch" pnpm app:desktop-safe-switch',
  'SAFU_ACCOUNT_RACE_REPORT="$RUNNER_TEMP/safu-account-section-race.json" pnpm app:account-section-race',
]);
const canaryCommands = Object.freeze([
  workspaceCommands[0],
  'SAFU_ACCOUNT_ROUTES_BROWSER=webkit SAFU_ACCOUNT_ROUTES_REPORT="$RUNNER_TEMP/safu-account-routes/report.json" pnpm app:account-routes',
  workspaceCommands[2],
  'SAFU_ACCOUNT_RACE_REPORT="$RUNNER_TEMP/safu-account-section-race/report.json" pnpm app:account-section-race',
]);
const uploadArtifactSha = "ea165f8d65b6e75b540449e92b4886f43607fa02";
const containerRunnerTemp = "/github/runner_temp";
const finalManifestRefusal =
  "git diff --exit-code -- pnpm-lock.yaml contracts/foundry.toml contracts/soldeer.lock quality-baseline.json";
const manifestRecord =
  'node scripts/playwright-protected-manifests.mjs record "$RUNNER_TEMP/safu-playwright-protected-manifests.json"';
const manifestVerify =
  'node scripts/playwright-protected-manifests.mjs verify "$RUNNER_TEMP/safu-playwright-protected-manifests.json"';

function sha256(value) {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

function count(text, needle) {
  return text.split(needle).length - 1;
}

function checkWorkflow(workflow, ci) {
  assert.match(workflow, /^name: playwright-container-canary$/mu, "workflow name");
  assert.match(workflow, /^on:\n  workflow_dispatch:$/mu, "manual-only trigger");
  assert.doesNotMatch(workflow, /^\s*(push|pull_request|schedule):/mu, "automatic trigger refused");
  assert.match(workflow, /^permissions:\n  contents: read$/mu, "read-only repository permission");
  assert.match(workflow, /^    runs-on: depot-ubuntu-24\.04$/mu, "2 CPU / 8 GiB runner");
  assert.match(workflow, /^    timeout-minutes: 20$/mu, "workspace timeout");
  assert.match(
    workflow,
    new RegExp(
      `^      image: mcr\\.microsoft\\.com/playwright:v1\\.63\\.0-noble-amd64@${imageDigest}$`,
      "mu",
    ),
    "digest-pinned public image",
  );
  assert.doesNotMatch(workflow, /^\s+options:/mu, "container options refused");
  assert.doesNotMatch(
    workflow,
    /--(?:privileged|volume|mount|ipc=host)\b/u,
    "privileged container option refused",
  );
  assert.doesNotMatch(workflow, /\$\{\{\s*secrets\./u, "secret use refused");
  assert.doesNotMatch(workflow, /^\s+credentials:/mu, "registry credentials refused");
  assert.match(
    workflow,
    /^    steps:\n      - name: Verify in-container runner temp\n        run: test "\$RUNNER_TEMP" = \/github\/runner_temp\n      - name: Check out source without persisted credentials$/mu,
    "container RUNNER_TEMP first step",
  );
  assert.equal(count(workflow, "pnpm install --frozen-lockfile"), 1, "one frozen install");
  assert.equal(
    count(workflow, "pnpm exec turbo run build --filter=@safu/app --cache local:rw"),
    1,
    "one exact app build",
  );
  assert.doesNotMatch(workflow, /playwright install/u, "browser installation refused");
  for (let index = 0; index < workspaceCommands.length; index += 1) {
    assert.equal(count(workflow, canaryCommands[index]), 1, `canary command ${index + 1}`);
    assert.equal(count(ci, workspaceCommands[index]), 1, `workspace-1 command ${index + 1}`);
  }
  assert.equal(count(workflow, manifestRecord), 1, "canary initial manifest record");
  assert(
    workflow.indexOf(manifestRecord) < workflow.indexOf("pnpm install --frozen-lockfile"),
    "manifest record precedes install",
  );
  assert.equal(count(workflow, manifestVerify), 1, "canary final manifest refusal");
  assert(
    workflow.indexOf(manifestVerify) > workflow.indexOf(canaryCommands.at(-1)),
    "manifest verification follows fixtures",
  );
  assert(ci.includes(finalManifestRefusal), "workspace-1 final manifest refusal");
  assert.equal(count(workflow, "node-version-file: .nvmrc"), 1, "Node pin source");
  assert.equal(count(workflow, "version: 12.11.2"), 1, "pnpm pin");
  assert.equal(count(workflow, 'SAFU_PNPM_VERSION: "12.11.2"'), 1, "pnpm verifier pin");
  assert.equal(count(workflow, "persist-credentials: false"), 1, "checkout credential refusal");
  assert.equal(
    count(workflow, `test "$RUNNER_TEMP" = ${containerRunnerTemp}`),
    1,
    "container RUNNER_TEMP assertion count",
  );
  assert.equal(
    count(workflow, `path: ${containerRunnerTemp}/safu-playwright-container-evidence`),
    1,
    "container evidence upload path",
  );
  assert.doesNotMatch(workflow, /\$\{\{\s*runner\.temp\s*\}\}/u, "host runner temp refused");
  assert.equal(
    count(workflow, "playwright-container-inventory.mjs resolve-core"),
    2,
    "public Playwright entry transitive core resolution",
  );
  assert.equal(
    count(workflow, "playwright-container-inventory.mjs create"),
    1,
    "initial inventory",
  );
  assert.equal(count(workflow, "playwright-container-inventory.mjs verify"), 1, "final inventory");
  assert.equal(
    count(workflow, `actions/upload-artifact@${uploadArtifactSha}`),
    1,
    "pinned evidence upload",
  );
  assert.equal(
    count(workflow, "playwright-container-evidence.mjs collect"),
    1,
    "evidence collection",
  );
  assert.equal(count(workflow, "playwright-container-evidence.mjs verify"), 1, "evidence check");
  assert(
    workflow.indexOf("playwright-container-evidence.mjs verify") <
      workflow.indexOf(`actions/upload-artifact@${uploadArtifactSha}`),
    "evidence verified before upload",
  );
  assert.equal(count(workflow, "if: always()"), 3, "failure-path evidence steps");
  assert.equal(count(workflow, "retention-days: 1"), 1, "finite evidence retention");
  assert.equal(count(workflow, "if-no-files-found: error"), 1, "missing evidence refusal");
}

function checkImageRecords(manifestBytes, configBytes) {
  assert.equal(sha256(manifestBytes), imageDigest, "MCR manifest digest");
  const manifest = JSON.parse(manifestBytes.toString("utf8"));
  assert.equal(manifest.mediaType, "application/vnd.oci.image.manifest.v1+json", "manifest type");
  assert.equal(manifest.config.digest, configDigest, "config descriptor digest");
  assert.equal(manifest.config.size, configBytes.length, "config descriptor bytes");
  assert.equal(sha256(configBytes), configDigest, "MCR config digest");
  assert.equal(manifest.layers.length, 7, "image layer count");
  assert.equal(
    manifest.layers.reduce((total, layer) => total + layer.size, 0),
    955_790_767,
    "compressed layer bytes",
  );
  const config = JSON.parse(configBytes.toString("utf8"));
  assert.equal(config.os, "linux", "image OS");
  assert.equal(config.architecture, "amd64", "image architecture");
  assert.equal(config.config.User ?? "", "", "official image default root user");
  assert(config.config.Env.includes("PLAYWRIGHT_BROWSERS_PATH=/ms-playwright"), "browser root env");
}

async function main() {
  const [workflow, ci, manifest, config] = await Promise.all([
    readFile(workflowPath, "utf8"),
    readFile(ciPath, "utf8"),
    readFile(manifestPath),
    readFile(configPath),
  ]);
  checkWorkflow(workflow, ci);
  checkImageRecords(manifest, config);
  process.stdout.write(
    `${JSON.stringify({ status: "passed", imageDigest, compressedLayerBytes: 955_790_767, commands: 4 })}\n`,
  );
}

export {
  checkImageRecords,
  checkWorkflow,
  configDigest,
  finalManifestRefusal,
  manifestRecord,
  manifestVerify,
  imageDigest,
  canaryCommands,
  uploadArtifactSha,
  workspaceCommands,
};

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
