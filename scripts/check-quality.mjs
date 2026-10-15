import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

export const SCAN_POLICY = {
  javascript: [".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts"],
  solidity: [".sol"],
  astro: [".astro"],
  astroRoot: "apps/site/src/",
  solidityRoots: ["contracts/src/", "contracts/test/", "contracts/script/"],
  unsupported: [".vue", ".svelte"],
  excludedSegments: [
    ".git",
    "node_modules",
    ".pnpm-store",
    ".turbo",
    "dist",
    "coverage",
    ".astro",
    ".wrangler",
    "vendor",
    "generated",
  ],
  excludedDirectories: [
    "contracts/dependencies",
    "contracts/out",
    "contracts/cache",
    "contracts/broadcast",
    "contracts/forge-cache",
    "apps/site/deploy/marketing/.cloudflare",
    "apps/service/.cloudflare",
  ],
  oxlintArguments: [
    "--config",
    ".oxlintrc.json",
    "--disable-nested-config",
    "--no-ignore",
    "--format",
    "json",
  ],
  astroCommands: [
    ["pnpm", "--filter", "@safu/site", "check"],
    ["pnpm", "--filter", "@safu/site", "format:check"],
  ],
  solidityCommands: [
    ["forge", "fmt", "--check"],
    [
      "forge",
      "lint",
      "--deny",
      "notes",
      "--out",
      "cache/lint/out",
      "--cache-path",
      "cache/lint/cache",
    ],
  ],
};

export function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function excluded(path, policy = SCAN_POLICY) {
  return (
    path.split("/").some((part) => policy.excludedSegments.includes(part)) ||
    policy.excludedDirectories.some(
      (directory) => path === directory || path.startsWith(`${directory}/`),
    )
  );
}

export function sourceKind(path, policy = SCAN_POLICY) {
  const extension = extname(path);
  if (policy.javascript.includes(extension)) return "javascript";
  if (policy.solidity.includes(extension)) return "solidity";
  if (policy.astro.includes(extension)) return "astro";
  if (policy.unsupported.includes(extension)) return "unsupported";
  return undefined;
}

// This is an independent inventory: .gitignore and linter ignore rules do not participate.
export function inventory(root) {
  const files = [];
  function walk(directory) {
    for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
      const path = directory ? `${directory}/${entry.name}` : entry.name;
      if (excluded(path)) continue;
      if (entry.isSymbolicLink()) throw new Error(`Owned inventory contains a symlink: ${path}`);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && sourceKind(path)) files.push(path);
    }
  }
  walk("");
  return files.sort();
}

export function checkAstro(paths, root, execute = successful) {
  if (!paths.length) return;
  if (paths.some((path) => !path.startsWith(SCAN_POLICY.astroRoot))) {
    throw new Error("Astro source outside apps/site/src/ needs a dedicated native check");
  }
  // Each whole-project check runs once, regardless of the number of discovered components.
  for (const command of SCAN_POLICY.astroCommands) execute(command[0], command.slice(1), root);
}

export function assertTrackedScope(trackedFiles) {
  for (const path of trackedFiles) {
    if (sourceKind(path) && excluded(path)) {
      throw new Error(`Tracked source is hidden under an excluded directory: ${path}`);
    }
  }
}

export function assertCoverage(expected, scanned) {
  const actual = new Set(scanned);
  const missing = expected.filter((path) => !actual.has(path));
  const extra = scanned.filter((path) => !expected.includes(path));
  if (missing.length || extra.length || actual.size !== scanned.length) {
    throw new Error(
      `Incomplete scan scope. Missing: ${missing.join(", ")}; unexpected: ${extra.join(", ")}`,
    );
  }
}

export function assertPreviousScope(previous, current, stillExists) {
  const scanned = new Set(current);
  const dropped = previous.filter((path) => stillExists(path) && !scanned.has(path));
  if (dropped.length)
    throw new Error(`Previously scanned source still exists outside scope: ${dropped.join(", ")}`);
}

export function assertNoSuppression(path, source) {
  // Directive tokens are forbidden in owned source, including quoted directive examples.
  // This explicit text policy avoids needing a second JS/TS parser alongside native Oxlint.
  const directive =
    /(?:\/\/|\/\*)[\s*]*(?:(?:eslint|oxlint)\b|@ts-(?:ignore|nocheck|expect-error)\b|(?:forge-lint|solhint)(?:-|:)\s*(?:disable|enable)\b)/u;
  if (directive.test(source))
    throw new Error(`Suppression/configuration directive is forbidden in ${path}`);
}

export function fingerprint(diagnostic) {
  if (
    !diagnostic ||
    typeof diagnostic !== "object" ||
    typeof diagnostic.filename !== "string" ||
    typeof diagnostic.message !== "string" ||
    typeof diagnostic.severity !== "string"
  )
    throw new Error("Malformed native Oxlint diagnostic");
  // Locations deliberately do not participate: unrelated line shifts must not reset debt.
  return JSON.stringify([
    diagnostic.filename.replaceAll("\\", "/"),
    typeof diagnostic.code === "string" ? diagnostic.code : "parse-error",
    diagnostic.severity,
    diagnostic.message,
  ]);
}

export function findingCounts(diagnostics) {
  const counts = {};
  for (const diagnostic of diagnostics) {
    const key = fingerprint(diagnostic);
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return Object.fromEntries(
    Object.entries(counts).sort(([left], [right]) => left.localeCompare(right)),
  );
}

export function assertNoNewFindings(baseline, current) {
  const regressions = Object.entries(current).filter(
    ([key, count]) => count > (baseline[key] ?? 0),
  );
  if (regressions.length) {
    throw new Error(
      `New native diagnostics:\n${regressions.map(([key, count]) => `${count - (baseline[key] ?? 0)} × ${key}`).join("\n")}`,
    );
  }
}

export function parseBaseline(source) {
  const baseline = JSON.parse(source);
  if (
    baseline?.version !== 1 ||
    typeof baseline.policyHash !== "string" ||
    !Array.isArray(baseline.scope) ||
    !baseline.scope.every((path) => typeof path === "string") ||
    !baseline.findings ||
    typeof baseline.findings !== "object" ||
    Array.isArray(baseline.findings) ||
    !Object.values(baseline.findings).every((count) => Number.isSafeInteger(count) && count > 0)
  )
    throw new Error("Malformed quality baseline");
  return baseline;
}

export function assertBasePolicy(base, current, currentPolicyHash, migrationPair = "") {
  if (current.policyHash !== currentPolicyHash) {
    throw new Error("Quality policy/tool configuration does not match the current baseline");
  }
  if (base.policyHash !== currentPolicyHash) {
    const expectedPair = `${base.policyHash}:${currentPolicyHash}`;
    if (migrationPair !== expectedPair) {
      throw new Error("Quality policy/tool configuration changed relative to the merge base");
    }
    if (Object.keys(current.findings).length) {
      throw new Error("A reviewed quality policy migration must retain zero accepted findings");
    }
    return true;
  }
  if (JSON.stringify(base) !== JSON.stringify(current)) {
    throw new Error(
      "Quality baseline changed relative to the merge base; do not refresh away findings",
    );
  }
  return false;
}

function run(command, args, root) {
  const result = spawnSync(command, args, {
    cwd: root,
    encoding: "utf8",
    timeout: 120000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.signal) throw new Error(`${command} terminated by ${result.signal}`);
  return result;
}

function successful(command, args, root) {
  const result = run(command, args, root);
  if (result.status !== 0)
    throw new Error(`${command} ${args.join(" ")} failed:\n${result.stderr}${result.stdout}`);
  return result.stdout.trim();
}

function policyHash(root, oxlint, hasSolidity, hasAstro) {
  const packageJson = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const nativeVersion = successful(oxlint, ["--version"], root);
  const expectedVersion = packageJson.devDependencies?.oxlint;
  if (nativeVersion !== `Version: ${expectedVersion}`) {
    throw new Error(`Oxlint version does not match the root package pin: ${nativeVersion}`);
  }
  const protectedFiles = ["scripts/check-quality.mjs", ".oxlintrc.json"];
  if (hasSolidity) protectedFiles.push("contracts/foundry.toml", "contracts/soldeer.lock");
  if (hasAstro)
    protectedFiles.push(
      "apps/site/package.json",
      "apps/site/tsconfig.json",
      "apps/site/astro.config.mjs",
      "apps/site/.oxfmtrc.json",
    );
  const optionalFiles = hasAstro ? ["apps/site/.prettierignore"] : [];
  return digest(
    JSON.stringify({
      policy: SCAN_POLICY,
      oxlintVersion: nativeVersion,
      forgeVersion: hasSolidity
        ? successful("forge", ["--version"], join(root, "contracts")).split("\n")[0]
        : null,
      files: protectedFiles.map((path) => [path, digest(readFileSync(join(root, path)))]),
      optionalFiles: optionalFiles.map((path) => [
        path,
        existsSync(join(root, path)) ? digest(readFileSync(join(root, path))) : null,
      ]),
    }),
  );
}

function baseBaseline(root, ref) {
  const base = successful("git", ["merge-base", "HEAD", ref], root);
  const result = run("git", ["show", `${base}:quality-baseline.json`], root);
  if (result.status !== 0) {
    // Bootstrap is allowed only if this base predates the baseline entirely.
    const files = successful(
      "git",
      ["ls-tree", "--name-only", base, "quality-baseline.json"],
      root,
    );
    if (files) throw new Error(`Cannot read quality baseline at ${base}: ${result.stderr}`);
    return undefined;
  }
  return parseBaseline(result.stdout);
}

export function main(
  args = process.argv.slice(2),
  root = resolve(dirname(fileURLToPath(import.meta.url)), ".."),
) {
  if (args.some((arg) => arg !== "--write-baseline"))
    throw new Error("Usage: check-quality.mjs [--write-baseline]");
  const writing = args.includes("--write-baseline");
  const paths = inventory(root);
  const unsupported = paths.filter((path) => sourceKind(path) === "unsupported");
  if (unsupported.length)
    throw new Error(`Add a dedicated native check before introducing: ${unsupported.join(", ")}`);
  const solidity = paths.filter((path) => sourceKind(path) === "solidity");
  const astro = paths.filter((path) => sourceKind(path) === "astro");
  if (
    solidity.some(
      (path) => !SCAN_POLICY.solidityRoots.some((directory) => path.startsWith(directory)),
    )
  ) {
    throw new Error("Solidity files outside Foundry src/test/script roots need a dedicated check");
  }
  for (const path of paths) assertNoSuppression(path, readFileSync(join(root, path), "utf8"));

  const tracked = successful("git", ["ls-files", "-z"], root).split("\0").filter(Boolean);
  assertTrackedScope(tracked);
  const javascript = paths.filter((path) => sourceKind(path) === "javascript");
  if (!javascript.length) throw new Error("No owned JavaScript/TypeScript source found");
  const oxlint = join(
    root,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "oxlint.cmd" : "oxlint",
  );
  const currentPolicyHash = policyHash(root, oxlint, solidity.length > 0, astro.length > 0);
  const baselinePath = join(root, "quality-baseline.json");
  const baseline = existsSync(baselinePath)
    ? parseBaseline(readFileSync(baselinePath, "utf8"))
    : undefined;
  const baseRef =
    process.env.SAFU_QUALITY_BASE ||
    (process.env.GITHUB_BASE_REF ? `origin/${process.env.GITHUB_BASE_REF}` : undefined);
  if (process.env.GITHUB_EVENT_NAME === "pull_request" && !baseRef) {
    throw new Error("Pull-request checks require SAFU_QUALITY_BASE or GITHUB_BASE_REF");
  }
  const previous = baseRef ? baseBaseline(root, baseRef) : undefined;
  let migratingPolicy = false;
  if (previous) {
    if (!baseline) throw new Error("The merge-base quality baseline was removed");
    migratingPolicy = assertBasePolicy(
      previous,
      baseline,
      currentPolicyHash,
      process.env.SAFU_QUALITY_POLICY_MIGRATION,
    );
    assertPreviousScope(previous.scope, paths, (path) => existsSync(join(root, path)));
  }
  if (baseline) {
    assertPreviousScope(baseline.scope, paths, (path) => existsSync(join(root, path)));
    if (!writing && baseline.policyHash !== currentPolicyHash) {
      throw new Error(
        "Quality policy/tool hash changed. Review it explicitly; do not silently refresh the baseline.",
      );
    }
  } else if (!writing)
    throw new Error("Missing quality-baseline.json; initialize the zero-debt baseline");

  const lint = run(oxlint, [...SCAN_POLICY.oxlintArguments, ...javascript], root);
  const report = JSON.parse(lint.stdout);
  if (!Array.isArray(report.diagnostics) || report.number_of_files !== javascript.length) {
    throw new Error(
      `Oxlint did not scan the complete inventory (${report.number_of_files}/${javascript.length})`,
    );
  }
  if (![0, 1].includes(lint.status)) throw new Error(`Oxlint failed: ${lint.stderr}${lint.stdout}`);
  for (const diagnostic of report.diagnostics) {
    if (!javascript.includes(diagnostic.filename))
      throw new Error(`Diagnostic outside owned scan: ${diagnostic.filename}`);
  }
  const counts = findingCounts(report.diagnostics);
  if (lint.status !== 0 && !report.diagnostics.length)
    throw new Error(`Oxlint failed without diagnostics: ${lint.stderr}`);
  checkAstro(astro, root);
  assertCoverage(paths, [...javascript, ...solidity, ...astro]);
  for (const command of solidity.length ? SCAN_POLICY.solidityCommands : []) {
    successful(
      command[0],
      [...command.slice(1), ...solidity.map((path) => path.slice("contracts/".length))],
      join(root, "contracts"),
    );
  }
  if (writing) {
    assertNoNewFindings({}, counts);
    writeFileSync(
      baselinePath,
      `${JSON.stringify({ version: 1, policyHash: currentPolicyHash, scope: paths, findings: counts }, null, 2)}\n`,
    );
    console.log(
      `Wrote zero-debt baseline: ${javascript.length} JS/TS, ${solidity.length} Solidity, and ${astro.length} Astro files.`,
    );
  } else {
    assertNoNewFindings(migratingPolicy ? {} : baseline.findings, counts);
    console.log(
      `Quality checks passed: ${javascript.length} JS/TS, ${solidity.length} Solidity, and ${astro.length} Astro files; ${report.diagnostics.length} diagnostics.`,
    );
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
