import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";

const workflowPath = ".depot/workflows/ci.yml";
const laneCounts = Object.freeze({ workspace: 3, composition: 2, transactions: 4 });
const buildCommands = Object.freeze({
  workspace: "pnpm exec turbo run build --filter=@safu/app --cache local:rw",
  composition:
    "pnpm exec turbo run build --filter=@safu/service --filter=@safu/contracts --cache local:rw",
  transactions:
    "pnpm exec turbo run build --filter=@safu/service --filter=@safu/cli --filter=@safu/contracts --cache local:rw",
});
const terminalResults = ["success", "failure", "cancelled", "skipped", "unknown", undefined];

function parseJobs(source) {
  const lines = source.split("\n");
  const jobsIndex = lines.findIndex((line) => line === "jobs:");
  assert(jobsIndex >= 0, "workflow jobs section missing");
  const jobs = new Map();
  let current;
  for (const line of lines.slice(jobsIndex + 1)) {
    if (/^\S/u.test(line)) break;
    const job = /^  ([a-z0-9_-]+):$/.exec(line)?.[1];
    if (job !== undefined) {
      assert(!jobs.has(job), `duplicate workflow job: ${job}`);
      current = [];
      jobs.set(job, current);
    } else if (current !== undefined) {
      current.push(line);
    }
  }
  return jobs;
}

function oneLineRuns(lines) {
  return lines.flatMap((line) => {
    const run = /^        run: (.+)$/.exec(line)?.[1];
    return run === undefined ? [] : [run];
  });
}

function fixtureRuns(lines) {
  return oneLineRuns(lines).filter(
    (run) =>
      run.includes("pnpm app:") ||
      run.includes("pnpm safe:extensions") ||
      run.includes("pnpm exec tsx apps/app/test/"),
  );
}

function laneFixtureRuns(jobs, lane, count) {
  const shards = Array.from({ length: count }, (_, index) => jobs.get(`${lane}-${index + 1}`));
  return shards.every((block) => block !== undefined)
    ? shards.flatMap((block) => fixtureRuns(block))
    : fixtureRuns(jobs.get(lane) ?? []);
}

function multiset(values) {
  const result = new Map();
  for (const value of values) result.set(value, (result.get(value) ?? 0) + 1);
  return [...result.entries()].sort(([a], [b]) => a.localeCompare(b));
}

function requireBaselineCommands(before, after, lane) {
  const current = new Map(multiset(after));
  for (const [command, occurrences] of multiset(before))
    assert(
      (current.get(command) ?? 0) >= occurrences,
      `${lane} removed baseline command: ${command}`,
    );
}

function exerciseShellGate(block, label, expectedVariables) {
  const variables = block.flatMap((line) => {
    const variable = /^          (SAFU_[A-Z0-9_]+_RESULT):/.exec(line)?.[1];
    return variable === undefined ? [] : [variable];
  });
  assert.deepEqual(variables.toSorted(), expectedVariables.toSorted(), `${label} result variables`);
  const runIndex = block.indexOf("        run: |");
  assert(runIndex >= 0, `${label} gate script missing`);
  const shell = block
    .slice(runIndex + 1)
    .filter((line) => line.startsWith("          "))
    .map((line) => line.slice(10))
    .join("\n");
  assert.equal(
    spawnSync("bash", ["-e", "-c", shell], {
      env: { ...process.env, ...Object.fromEntries(variables.map((name) => [name, "success"])) },
      stdio: "ignore",
    }).status,
    0,
    `${label} all-success gate`,
  );
  for (const variable of variables)
    for (const result of terminalResults.slice(1)) {
      const env = {
        ...process.env,
        ...Object.fromEntries(variables.map((name) => [name, "success"])),
      };
      if (result === undefined) delete env[variable];
      else env[variable] = result;
      assert.notEqual(
        spawnSync("bash", ["-e", "-c", shell], { env, stdio: "ignore" }).status,
        0,
        `${label} must refuse ${variable}=${String(result)}`,
      );
    }
  return 1 + variables.length * (terminalResults.length - 1);
}

function requireAggregate(jobs, lane, bindings) {
  const block = jobs.get(lane);
  assert(block, `missing ${lane} aggregate`);
  const text = block.join("\n");
  const shardIds = Object.values(bindings);
  assert(text.includes(`    needs: [${shardIds.join(", ")}]`), `${lane} needs every shard`);
  assert(text.includes("    if: ${{ always() }}"), `${lane} runs after every shard result`);
  const actualBindings = block.flatMap((line) => {
    const binding = /^          (SAFU_[A-Z0-9_]+_RESULT): (.+)$/.exec(line);
    return binding === null ? [] : [[binding[1], binding[2]]];
  });
  const expectedBindings = Object.entries(bindings).map(([variable, shard]) => [
    variable,
    `\${{ needs.${shard}.result }}`,
  ]);
  assert.deepEqual(
    actualBindings.toSorted(),
    expectedBindings.toSorted(),
    `${lane} result bindings`,
  );
  const runIndex = block.indexOf("        run: |");
  assert(runIndex >= 0, `${lane} gate script missing`);
  const conditionVariables = block
    .slice(runIndex + 1)
    .flatMap((line) => [...line.matchAll(/"\$(SAFU_[A-Z0-9_]+_RESULT)" != "success"/g)])
    .map((match) => match[1]);
  assert.deepEqual(
    conditionVariables.toSorted(),
    Object.keys(bindings).toSorted(),
    `${lane} success conditions`,
  );
  return exerciseShellGate(block, lane, Object.keys(bindings));
}

function baselineSource() {
  const hasArgument = process.argv.length > 2;
  const hasEnvironment = Object.hasOwn(process.env, "SAFU_QUALITY_BASE");
  if (!hasArgument && !hasEnvironment) return undefined;
  const ref = hasArgument ? process.argv[2] : process.env.SAFU_QUALITY_BASE;
  assert(ref !== undefined && ref.length > 0, "provided CI partition baseline is empty");
  const commit = execFileSync(
    "git",
    ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`],
    { encoding: "utf8" },
  ).trim();
  const mergeBase = execFileSync("git", ["merge-base", "HEAD", commit], {
    encoding: "utf8",
  }).trim();
  assert(mergeBase.length > 0, `no merge base with CI partition baseline ${ref}`);
  return {
    mergeBase,
    source: execFileSync("git", ["show", `${mergeBase}:${workflowPath}`], {
      encoding: "utf8",
      maxBuffer: 1024 * 1024,
    }),
  };
}

const source = await readFile(workflowPath, "utf8");
const jobs = parseJobs(source);
const declaredJobs = [
  "verify",
  "checks",
  ...Object.keys(laneCounts),
  ...Object.entries(laneCounts).flatMap(([lane, count]) =>
    Array.from({ length: count }, (_, index) => `${lane}-${index + 1}`),
  ),
  "coordination",
  "secrets",
];
assert.deepEqual([...jobs.keys()].toSorted(), declaredJobs.toSorted(), "workflow job inventory");
let gateCases = 0;
const allCommands = [];
const fixtureJobs = new Set();
const fixtureCounts = {};
for (const [lane, count] of Object.entries(laneCounts)) {
  const shards = Array.from({ length: count }, (_, index) => `${lane}-${index + 1}`);
  const resultBindings = Object.fromEntries(
    shards.map((shard, index) => [`SAFU_${lane.toUpperCase()}_${index + 1}_RESULT`, shard]),
  );
  gateCases += requireAggregate(jobs, lane, resultBindings);
  const commands = shards.flatMap((shard) => {
    fixtureJobs.add(shard);
    const block = jobs.get(shard);
    assert(block, `missing ${shard}`);
    const text = block.join("\n");
    assert(!/^\s+(?:if|continue-on-error):/mu.test(text), `${shard} cannot skip or soft-fail`);
    for (const pin of [
      "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
      "persist-credentials: false",
      "actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1",
      "node-version-file: .nvmrc",
      "package-manager-cache: false",
      "pnpm/action-setup@0977fd99725f1db4007ccb2928dbb4e90d06cc86",
      "version: 12.11.2",
      "run_install: false",
      "cache: false",
      "pnpm install --frozen-lockfile",
      buildCommands[lane],
      "pnpm exec playwright install --with-deps chromium webkit",
      "git diff --exit-code -- pnpm-lock.yaml contracts/foundry.toml contracts/soldeer.lock quality-baseline.json",
    ])
      assert(text.includes(pin), `${shard} preserves ${pin}`);
    if (lane === "workspace") assert(!text.includes("foundry-rs/foundry-toolchain@"));
    else
      assert(
        text.includes("foundry-rs/foundry-toolchain@908c540300062bd5a7e473851cdb4282204cee09"),
        `${shard} preserves pinned Foundry`,
      );
    return fixtureRuns(block);
  });
  allCommands.push(...commands);
  fixtureCounts[lane] = commands.length;
  assert(commands.length > 0, `${lane} fixture commands missing`);
  assert.equal(
    multiset(commands).every(([, occurrences]) => occurrences === 1),
    true,
    `${lane} commands unique`,
  );
}
assert.equal(
  multiset(allCommands).every(([, occurrences]) => occurrences === 1),
  true,
  "fixture commands unique across every lane",
);
for (const [job, block] of jobs)
  if (fixtureRuns(block).length > 0)
    assert(fixtureJobs.has(job), `fixture-bearing job is outside the required shard graph: ${job}`);

gateCases += requireAggregate(jobs, "verify", {
  SAFU_CHECKS_RESULT: "checks",
  SAFU_WORKSPACE_RESULT: "workspace",
  SAFU_COMPOSITION_RESULT: "composition",
  SAFU_TRANSACTIONS_RESULT: "transactions",
});

const previous = baselineSource();
if (previous !== undefined) {
  const oldJobs = parseJobs(previous.source);
  for (const [lane, count] of Object.entries(laneCounts)) {
    const before = laneFixtureRuns(oldJobs, lane, count);
    const after = laneFixtureRuns(jobs, lane, count);
    requireBaselineCommands(before, after, lane);
  }
}

// The manual comparison must run the real lane, not a smaller browser canary.
const experimentSource = await readFile(".depot/workflows/browser-image-experiment.yml", "utf8");
assert(experimentSource.includes("  workflow_dispatch:"), "manual experiment trigger");
assert(!/^  (?:push|pull_request|schedule):/mu.test(experimentSource), "no automatic experiment");
const experimentJobs = parseJobs(experimentSource);
assert.deepEqual([...experimentJobs.keys()], ["baseline", "snapshot"]);
for (const [name, block] of experimentJobs) {
  assert.deepEqual(
    fixtureRuns(block),
    fixtureRuns(jobs.get("workspace-2")),
    `${name} retains the complete workspace-2 fixture workload`,
  );
  const text = block.join("\n");
  assert(text.includes("github.ref == 'refs/heads/main'"), `${name} uses reviewed main workflow`);
  assert(text.includes("timeout-minutes: 10"), `${name} stays bounded`);
  assert(!text.includes("continue-on-error:"), `${name} cannot soft-fail`);
  for (const command of [
    "pnpm install --frozen-lockfile",
    buildCommands.workspace,
    "git diff --exit-code -- pnpm-lock.yaml contracts/foundry.toml contracts/soldeer.lock quality-baseline.json",
  ])
    assert(text.includes(command), `${name} preserves ${command}`);
}
assert(
  experimentJobs
    .get("baseline")
    .join("\n")
    .includes("pnpm exec playwright install --with-deps chromium webkit"),
);
assert(
  !experimentJobs.get("snapshot").join("\n").includes("pnpm exec playwright install"),
  "no download fallback in snapshot comparison",
);
assert(
  experimentJobs.get("snapshot").join("\n").includes("safu/ci-browsers@${{ inputs.image-digest }}"),
  "snapshot is addressed by digest",
);

const publisherSource = await readFile(".depot/workflows/browser-image.yml", "utf8");
assert(publisherSource.includes("  workflow_dispatch:"), "manual publisher trigger");
assert(!/^  (?:push|pull_request|schedule):/mu.test(publisherSource), "no automatic publisher");
assert(!publisherSource.includes("actions/checkout@"), "publisher has no repository checkout");
assert(!publisherSource.includes("secrets."), "publisher has no configured project secrets");
assert.deepEqual([...parseJobs(publisherSource).keys()], ["publish"]);
for (const boundary of [
  "github.ref == 'refs/heads/main'",
  "timeout-minutes: 10",
  "JSON.parse(s).block_disk",
  "f4dd1f908bc50679115b150d30ca7ed4fd0b3d521065f73a379fec2bef1be5a9",
  "e4f12a6eca384db25710e3fc089afca74466a24c500e297e3dda5854306a8e01",
  '"$tool" thin-compose',
  "--upload-mode oci-x-depot",
  "--max-age 2d",
  "${{ github.sha }}-${{ github.run_id }}-${{ github.run_attempt }}",
  "compgen -e",
])
  assert(publisherSource.includes(boundary), `publisher preserves ${boundary}`);

process.stdout.write(
  `${JSON.stringify({
    passed: true,
    shardCounts: laneCounts,
    fixtureCounts,
    mergeBaseCompared: previous !== undefined,
    mergeBase: previous?.mergeBase ?? null,
    shellGateCases: gateCases,
  })}\n`,
);
