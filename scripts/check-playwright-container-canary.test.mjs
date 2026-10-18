import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkImageRecords, checkWorkflow } from "./check-playwright-container-canary.mjs";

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
    "missing final refusal",
    workflow.replace(/      - name: Verify accepted manifests[\s\S]*$/u, ""),
    /canary final manifest refusal/u,
  ],
  [
    "credential persistence",
    workflow.replace("persist-credentials: false", "persist-credentials: true"),
    /checkout credential refusal/u,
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
