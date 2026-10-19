import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkImageRecords,
  checkWorkflow,
  manifestRecord,
  manifestVerify,
} from "./check-playwright-container-canary.mjs";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const [workflow, ci, manifest, config] = await Promise.all([
  readFile(resolve(root, ".depot/workflows/playwright-container-canary.yml"), "utf8"),
  readFile(resolve(root, ".depot/workflows/ci.yml"), "utf8"),
  readFile(resolve(root, "scripts/fixtures/playwright-v1.63.0-noble-amd64-manifest.json.raw")),
  readFile(resolve(root, "scripts/fixtures/playwright-v1.63.0-noble-amd64-config.json.raw")),
]);

let controls = 0;
checkWorkflow(workflow, ci);
checkImageRecords(manifest, config);
controls += 2;

for (const [label, mutated, pattern] of [
  [
    "automatic trigger",
    workflow.replace("permissions:", "  push:\npermissions:"),
    /automatic trigger refused/u,
  ],
  ["floating image", workflow.replace(/@sha256:[0-9a-f]{64}/u, ""), /digest-pinned public image/u],
  [
    "privileged container",
    workflow.replace("    steps:", "    container-options: --privileged\n    steps:"),
    /privileged container option refused/u,
  ],
  [
    "browser reinstall",
    workflow.replace(
      "      - name: Build local",
      "      - run: pnpm exec playwright install chromium\n      - name: Build local",
    ),
    /browser installation refused/u,
  ],
  [
    "changed command",
    workflow.replace("pnpm app:dialog-focus", "pnpm app:overview"),
    /canary command/u,
  ],
  [
    "floating upload action",
    workflow.replace(/actions\/upload-artifact@[0-9a-f]{40}/u, "actions/upload-artifact@v4"),
    /pinned evidence upload/u,
  ],
  [
    "missing failure evidence",
    workflow.replace(
      "        if: always()\n        uses: actions/upload-artifact",
      "        uses: actions/upload-artifact",
    ),
    /failure-path evidence steps/u,
  ],
  [
    "upload before verification",
    workflow.replace(
      /(      - name: Require complete canary evidence[\s\S]*?artifact-inventory\.json[^\n]*\n)(      - name: Upload bounded canary evidence[\s\S]*?compression-level: 0\n)/u,
      "$2$1",
    ),
    /evidence verified before upload/u,
  ],
  [
    "missing final refusal",
    workflow.replace(/      - name: Verify accepted manifests[\s\S]*$/u, ""),
    /canary final manifest refusal/u,
  ],
  [
    "missing initial manifest record",
    workflow.replace(manifestRecord, "true"),
    /canary initial manifest record/u,
  ],
  [
    "manifest record after install",
    workflow
      .replace(manifestRecord, "true")
      .replace(
        "pnpm install --frozen-lockfile",
        `pnpm install --frozen-lockfile && ${manifestRecord}`,
      ),
    /manifest record precedes install/u,
  ],
  [
    "manifest verification before fixtures",
    workflow
      .replace(manifestVerify, "true")
      .replace(manifestRecord, `${manifestRecord} && ${manifestVerify}`),
    /manifest verification follows fixtures/u,
  ],
  [
    "credential persistence",
    workflow.replace("persist-credentials: false", "persist-credentials: true"),
    /checkout credential refusal/u,
  ],
  [
    "missing container temp assertion",
    workflow.replace('        run: test "$RUNNER_TEMP" = /github/runner_temp\n', ""),
    /container RUNNER_TEMP first step/u,
  ],
  [
    "host runner temp upload path",
    workflow.replace(
      "path: /github/runner_temp/safu-playwright-container-evidence",
      "path: ${{ runner.temp }}/safu-playwright-container-evidence",
    ),
    /container evidence upload path/u,
  ],
]) {
  assert.throws(() => checkWorkflow(mutated, ci), pattern, label);
  controls += 1;
}

const changedManifest = Buffer.from(manifest);
changedManifest[changedManifest.length - 2] ^= 1;
assert.throws(() => checkImageRecords(changedManifest, config), /MCR manifest digest/u);
controls += 1;

const changedConfig = Buffer.from(config);
changedConfig[changedConfig.length - 2] ^= 1;
assert.throws(() => checkImageRecords(manifest, changedConfig), /MCR config digest/u);
controls += 1;

process.stdout.write(`${JSON.stringify({ controls, status: "passed" })}\n`);
