import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import test from "node:test";
import {
  assertBasePolicy,
  assertCoverage,
  assertNoNewFindings,
  assertNoSuppression,
  assertPreviousScope,
  assertTrackedScope,
  checkAstro,
  excluded,
  findingCounts,
  inventory,
  parseBaseline,
  sourceKind,
  SCAN_POLICY,
} from "./check-quality.mjs";

test("native Solidity lint preserves executable build artifacts and test discovery", () => {
  const root = mkdtempSync(join(tmpdir(), "safu-forge-lint-"));
  try {
    mkdirSync(join(root, "test"));
    writeFileSync(join(root, "foundry.toml"), '[profile.default]\nsolc_version="0.8.30"\n');
    const source =
      "// SPDX-License-Identifier: MIT\npragma solidity 0.8.30;\ncontract NativeTest { function testArithmetic() public pure { require(1 + 1 == 2); } }\n";
    const path = join(root, "test/Output.t.sol");
    writeFileSync(path, source);
    const build = command(root, "forge", ["build"]);
    assert.equal(build.status, 0, build.stderr + build.stdout);
    const artifact = join(root, "out/Output.t.sol/NativeTest.json");
    assert.match(JSON.parse(readFileSync(artifact, "utf8")).bytecode.object, /^0x[0-9a-f]+$/u);
    // Force lint to compile a changed source. Legacy shared-cache lint overwrites
    // this artifact with ABI only, and subsequent tests silently discover zero tests.
    writeFileSync(path, source + "\n");
    const lint = SCAN_POLICY.solidityCommands.find((entry) => entry[1] === "lint");
    assert.ok(lint);
    const checked = command(root, lint[0], [...lint.slice(1), "test/Output.t.sol"]);
    assert.equal(checked.status, 0, checked.stderr + checked.stdout);
    assert.match(JSON.parse(readFileSync(artifact, "utf8")).bytecode.object, /^0x[0-9a-f]+$/u);
    const executed = command(root, "forge", ["test", "--json"]);
    assert.equal(executed.status, 0, executed.stderr + executed.stdout);
    const report = JSON.parse(executed.stdout);
    assert.ok(
      Object.values(report).some(
        (suite) => suite.test_results?.["testArithmetic()"]?.status === "Success",
      ),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const script = readFileSync(join(repository, "scripts/check-quality.mjs"), "utf8");
const config = readFileSync(join(repository, ".oxlintrc.json"), "utf8");
const packageJson = JSON.parse(readFileSync(join(repository, "package.json"), "utf8"));

function diagnostic(line = 1) {
  return {
    filename: "src/example.ts",
    code: "typescript(no-explicit-any)",
    severity: "error",
    message: "Unexpected any. Specify a different type.",
    labels: [{ span: { line, column: 1 } }],
  };
}

function command(root, executable, args, env = {}) {
  const result = spawnSync(executable, args, {
    cwd: root,
    env: {
      ...process.env,
      SAFU_QUALITY_BASE: "",
      SAFU_QUALITY_POLICY_MIGRATION: "",
      GITHUB_BASE_REF: "",
      GITHUB_EVENT_NAME: "",
      ...env,
    },
    encoding: "utf8",
    timeout: 30000,
  });
  if (result.error) throw result.error;
  assert.equal(result.signal, null);
  return result;
}

function git(root, args) {
  const result = command(root, "git", args);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function quality(root, args = [], env = {}) {
  return command(root, process.execPath, ["scripts/check-quality.mjs", ...args], env);
}

function withRepository(callback) {
  const root = mkdtempSync(join(tmpdir(), "safu-quality-"));
  try {
    mkdirSync(join(root, "scripts"));
    writeFileSync(join(root, "scripts/check-quality.mjs"), script);
    writeFileSync(join(root, ".oxlintrc.json"), config);
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ devDependencies: { oxlint: packageJson.devDependencies.oxlint } }),
    );
    symlinkSync(join(repository, "node_modules"), join(root, "node_modules"), "dir");
    writeFileSync(join(root, "example.ts"), "export const example = 1;\n");
    git(root, ["init", "--quiet"]);
    callback(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("fingerprints preserve multiplicity and ignore unrelated line shifts", () => {
  const baseline = findingCounts([diagnostic(1)]);
  assert.doesNotThrow(() => assertNoNewFindings(baseline, findingCounts([diagnostic(99)])));
  assert.throws(
    () => assertNoNewFindings(baseline, findingCounts([diagnostic(1), diagnostic(99)])),
    /New native diagnostics/u,
  );
  assert.doesNotThrow(() => assertNoNewFindings(baseline, {}));
  assert.throws(() => assertNoNewFindings({}, baseline), /New native diagnostics/u);
});

test("merge-base comparison rejects weakened policy and refreshed finding counts", () => {
  const original = { version: 1, policyHash: "original", scope: ["src/example.ts"], findings: {} };
  assert.doesNotThrow(() => assertBasePolicy(original, original, "original"));
  assert.throws(() => assertBasePolicy(original, original, "weakened"), /policy\/tool/u);
  assert.throws(
    () =>
      assertBasePolicy(
        original,
        { ...original, findings: findingCounts([diagnostic()]) },
        "original",
      ),
    /baseline changed/u,
  );
  assert.throws(
    () => parseBaseline(JSON.stringify({ ...original, findings: { finding: -1 } })),
    /Malformed/u,
  );
});

test("policy migrations require the exact reviewed hash pair and cannot accept debt", () => {
  const oldHash = "a".repeat(64);
  const newHash = "b".repeat(64);
  const base = { version: 1, policyHash: oldHash, scope: ["example.ts"], findings: {} };
  const current = { ...base, policyHash: newHash };
  assert.equal(assertBasePolicy(base, current, newHash, `${oldHash}:${newHash}`), true);
  for (const pair of ["", "*", `${newHash}:${newHash}`, `${oldHash}:${oldHash}`]) {
    assert.throws(() => assertBasePolicy(base, current, newHash, pair), /policy\/tool/u);
  }
  assert.throws(
    () => assertBasePolicy(base, base, newHash, `${oldHash}:${newHash}`),
    /current baseline/u,
  );
  assert.throws(
    () =>
      assertBasePolicy(
        base,
        { ...current, findings: findingCounts([diagnostic()]) },
        newHash,
        `${oldHash}:${newHash}`,
      ),
    /zero accepted findings/u,
  );
  assert.throws(
    () =>
      assertBasePolicy(
        base,
        { ...base, findings: findingCounts([diagnostic()]) },
        oldHash,
        `${oldHash}:${oldHash}`,
      ),
    /baseline changed/u,
  );
});

test("scope requires complete unique scanning while allowing actual source deletion", () => {
  assert.doesNotThrow(() => assertCoverage(["a.ts", "b.ts"], ["b.ts", "a.ts"]));
  assert.throws(() => assertCoverage(["a.ts", "b.ts"], ["a.ts"]), /Incomplete scan/u);
  assert.throws(() => assertCoverage(["a.ts"], ["a.ts", "a.ts"]), /Incomplete scan/u);
  assert.throws(() => assertPreviousScope(["a.ts"], [], () => true), /still exists outside scope/u);
  assert.doesNotThrow(() => assertPreviousScope(["deleted.ts"], [], () => false));
  assert.doesNotThrow(() => assertPreviousScope(["a.ts"], ["a.ts", "new.ts"], () => true));
  assert.throws(
    () => assertTrackedScope(["packages/core/dist/hidden.ts"]),
    /hidden under an excluded/u,
  );
  assert.throws(() => assertTrackedScope(["vendor/hidden.ts"]), /hidden under an excluded/u);
});

test("suppression directives are rejected, including all-rule and type-check escapes", () => {
  const examples = [
    ["// ", "oxlint-", "disable"].join(""),
    ["/* ", "eslint-", "disable-next-line no-empty */"].join(""),
    ["/* ", "eslint ", "no-empty: off */"].join(""),
    ["// ", "@ts-", "nocheck"].join(""),
    ["// ", "@ts-", "ignore"].join(""),
    ["// ", "@ts-", "expect-error"].join(""),
    ["// ", "forge-lint:", " disable-next-line(incorrect-shift)"].join(""),
  ];
  for (const source of examples)
    assert.throws(() => assertNoSuppression("test.ts", source), /directive is forbidden/u);
  assert.doesNotThrow(() =>
    assertNoSuppression("test.ts", "// Explain the validation here.\nexport const value = 1;"),
  );
});

test("independent inventory scans ignored owned code and refuses unsupported Vue", () => {
  withRepository((root) => {
    writeFileSync(join(root, ".gitignore"), "example.ts\n");
    assert.ok(inventory(root).includes("example.ts"));
    writeFileSync(join(root, "page.vue"), "<main>Example</main>\n");
    const result = quality(root, ["--write-baseline"]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /dedicated native check.*page\.vue/u);
  });
});

test("Worker build output exclusion stays narrow and rejects tracked generated code", () => {
  assert.equal(excluded("apps/service/.cloudflare/output/worker/index.js"), true);
  assert.equal(excluded("apps/service/src/index.ts"), false);
  assert.equal(excluded("apps/service/cloudflare.config.ts"), false);
  assert.equal(excluded("apps/app/src/App.tsx"), false);
  assert.equal(excluded("apps/other/.cloudflare/hidden.ts"), false);
  assert.throws(
    () => assertTrackedScope(["apps/service/.cloudflare/hidden.ts"]),
    /hidden under an excluded directory/u,
  );
});

test("Astro coverage invokes real package checks once and propagates failures", () => {
  const files = ["apps/site/src/pages/index.astro", "apps/site/src/layouts/Base.astro"];
  const calls = [];
  checkAstro(files, "/fixture", (executable, args, root) => calls.push([executable, args, root]));
  assert.deepEqual(calls, [
    ["pnpm", ["--filter", "@safu/site", "check"], "/fixture"],
    ["pnpm", ["--filter", "@safu/site", "format:check"], "/fixture"],
  ]);
  assert.equal(sourceKind(files[0]), "astro");
  assert.throws(() => checkAstro(["uncovered/page.astro"], "/fixture"), /dedicated native check/u);
  assert.throws(
    () =>
      checkAstro(files, "/fixture", () => {
        throw new Error("Astro failed");
      }),
    /Astro failed/u,
  );
  assert.throws(() => assertCoverage(files, [files[0]]), /Incomplete scan scope/u);
});

test("real Oxlint lifecycle accepts additions and refuses new findings or baseline refresh", () => {
  withRepository((root) => {
    const initialized = quality(root, ["--write-baseline"]);
    assert.equal(initialized.status, 0, initialized.stderr);
    const baselineText = readFileSync(join(root, "quality-baseline.json"), "utf8");
    assert.deepEqual(parseBaseline(baselineText).findings, {});
    writeFileSync(join(root, "added.ts"), "export const added = 2;\n");
    assert.equal(quality(root).status, 0);
    writeFileSync(join(root, "added.ts"), "export const added: any = 2;\n");
    const regression = quality(root);
    assert.notEqual(regression.status, 0);
    assert.match(regression.stderr, /New native diagnostics/u);
    assert.notEqual(quality(root, ["--write-baseline"]).status, 0);
    assert.equal(readFileSync(join(root, "quality-baseline.json"), "utf8"), baselineText);
  });
});

test("real merge-base check refuses laundering, policy weakening, and tracked excluded code", () => {
  withRepository((root) => {
    assert.equal(quality(root, ["--write-baseline"]).status, 0);
    git(root, [
      "add",
      "scripts",
      ".oxlintrc.json",
      "package.json",
      "example.ts",
      "quality-baseline.json",
    ]);
    git(root, [
      "-c",
      "user.name=Quality Test",
      "-c",
      "user.email=quality@example.invalid",
      "commit",
      "--quiet",
      "-m",
      "test: establish synthetic quality base",
    ]);
    const base = git(root, ["rev-parse", "HEAD"]);
    const env = { SAFU_QUALITY_BASE: base };
    assert.equal(quality(root, [], env).status, 0);
    // Deleting actual source must not turn filenames into permanent interfaces.
    rmSync(join(root, "example.ts"));
    assert.equal(quality(root, [], env).status, 0);
    const baselinePath = join(root, "quality-baseline.json");
    const baselineText = readFileSync(baselinePath, "utf8");
    const baseline = parseBaseline(baselineText);
    writeFileSync(
      baselinePath,
      JSON.stringify({ ...baseline, findings: findingCounts([diagnostic()]) }),
    );
    assert.match(quality(root, [], env).stderr, /baseline changed/u);
    writeFileSync(baselinePath, baselineText);
    const weakened = JSON.parse(config);
    weakened.rules["typescript/no-explicit-any"] = "off";
    writeFileSync(join(root, ".oxlintrc.json"), JSON.stringify(weakened));
    assert.match(quality(root, [], env).stderr, /policy\/tool/u);
    writeFileSync(join(root, ".oxlintrc.json"), config);
    mkdirSync(join(root, "dist"));
    writeFileSync(join(root, "dist/hidden.ts"), "export const hidden = 1;\n");
    git(root, ["add", "dist/hidden.ts"]);
    assert.match(quality(root, [], env).stderr, /hidden under an excluded directory/u);
  });
});

test("native findings still fail during an exact reviewed policy migration", () => {
  withRepository((root) => {
    assert.equal(quality(root, ["--write-baseline"]).status, 0);
    const baselinePath = join(root, "quality-baseline.json");
    const oldHash = parseBaseline(readFileSync(baselinePath, "utf8")).policyHash;
    git(root, [
      "add",
      "scripts",
      ".oxlintrc.json",
      "package.json",
      "example.ts",
      "quality-baseline.json",
    ]);
    git(root, [
      "-c",
      "user.name=Quality Test",
      "-c",
      "user.email=quality@example.invalid",
      "commit",
      "--quiet",
      "-m",
      "test: establish migration base",
    ]);
    const base = git(root, ["rev-parse", "HEAD"]);
    // A real configuration-byte change requires a newly computed policy fingerprint.
    writeFileSync(join(root, ".oxlintrc.json"), `${config}\n`);
    assert.equal(quality(root, ["--write-baseline"]).status, 0);
    const newHash = parseBaseline(readFileSync(baselinePath, "utf8")).policyHash;
    const env = { SAFU_QUALITY_BASE: base, SAFU_QUALITY_POLICY_MIGRATION: `${oldHash}:${newHash}` };
    assert.notEqual(quality(root, [], { SAFU_QUALITY_BASE: base }).status, 0);
    assert.equal(quality(root, [], env).status, 0);
    writeFileSync(join(root, "example.ts"), "export const example: any = 1;\n");
    const result = quality(root, [], env);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /New native diagnostics/u);
    const changed = parseBaseline(readFileSync(baselinePath, "utf8"));
    changed.findings = findingCounts([diagnostic()]);
    writeFileSync(baselinePath, JSON.stringify(changed));
    assert.match(quality(root, [], env).stderr, /zero accepted findings/u);
  });
});
