# Quality ratchet

Safu starts with zero accepted native lint diagnostics. Run `pnpm lint` for the
ratchet, `pnpm quality:test` for its lifecycle tests, and `pnpm check` for the wider
format/lint/type/test policy checks. Execution tests remain separate.

## What is checked

`scripts/check-quality.mjs` discovers owned JavaScript and TypeScript from the
filesystem, including scripts, tests, website configuration, and Cloudflare
deployment configuration. It does not consult `.gitignore` or the
linter's ignore files. Only the explicit generated/dependency/vendor directories
in `SCAN_POLICY` are excluded. Symlinks in owned directories are refused. Tracked
source inside an excluded directory is refused, including code moved under
`dist/` or `vendor/`.

The script passes every discovered file explicitly to the pinned native Oxlint
binary with the root configuration, nested configuration disabled, and ignore
handling disabled. The native report must confirm the complete file count.
Diagnostics retain their native rule, message, severity, and path; the ratchet
compares fingerprint **counts**, so a second occurrence of an existing finding
cannot hide behind the same fingerprint. Line/column changes do not reset debt.
The initial fingerprint multiset is empty.

ESLint/Oxlint configuration and suppression directive tokens, type-check escape
directives, and Foundry/Solhint suppression directives are refused in owned
source. This is an explicit text policy, including quoted directive examples;
its tests construct those tokens from separate strings. Native lint findings
are not replaced with regex-based guesses about code quality.

Solidity is checked separately with pinned Foundry: `forge fmt --check` and
`forge lint --deny notes`, each receiving all discovered Solidity paths. Owned
Solidity must be within Foundry's `contracts/src/`, `contracts/test/`, or
`contracts/script/` roots. Compiler and Soldeer configuration participate in the
policy hash. Downloaded upstream contracts retain their own notices and are not
classified as first-party code.
Lint writes to `contracts/cache/lint/out` with its own compiler cache. Foundry1.5
lint can overwrite shared build artifacts with ABI-only output when it recompiles
changed source; subsequent builds/tests can silently skip those executable tests.
The separate generated paths preserve deployment bytecode and test discovery.

Astro components under `apps/site/src/` have a dedicated gate:

```sh
pnpm --filter @safu/site check
pnpm --filter @safu/site format:check
```

The first command runs Astro's diagnostics; the second uses the site's formatter
with Oxfmt’s Astro support enabled. Each project command runs once for the whole
Astro inventory, rather than once per component. A failed command fails the
ratchet. Standalone `pnpm lint` runs both gates; components are not silently
counted as linted JavaScript. Astro source outside this checked root and Vue or
Svelte source require another dedicated check before being accepted.

The marketing deployment package’s and app service’s generated `.cloudflare/`
build directories are excluded by exact path. The service addition is an explicit
policy migration: tracked generated source is still refused, and adjacent source
files and configuration remain scanned. Actual website scripts, Astro configuration, and the Cloudflare
deployment configuration remain in the
independent JavaScript/TypeScript scan. No website-wide quality exclusion exists.
This ratchet is not a claim that Markdown, YAML, shell scripts, or all future
languages have native lint coverage.

## Baseline and merge-base protection

`quality-baseline.json` records the source inventory, policy/tool hash, and native
finding counts. Additions are discovered and checked automatically. Removing an
actual source file is allowed. A previously scanned file that still exists but
falls outside the current scope fails.

The policy hash covers the scanner, explicit scope/commands, root Oxlint config,
installed Oxlint version matched to its exact package pin, and the applicable
Foundry configuration, dependency lock, and Foundry version. When Astro sources
exist, the site manifest (including exact tool pins and commands), TypeScript and
Astro configuration, formatter configuration, and presence/content of its
optional Prettier ignore file are protected too. Tool or policy drift therefore
fails ordinary lint checks.

Depot CI in `.depot/workflows/ci.yml` must fetch Git history and set
`SAFU_QUALITY_BASE` to the PR base SHA or previous
push SHA. The script computes the merge base and compares its accepted baseline
with the working tree. PR checks also understand `GITHUB_BASE_REF` and refuse to
run without a base reference. This catches refreshed findings, weakened rules,
changed tools, and broadened exclusions or reduced scope instead of trusting a
newly written baseline. A base that predates the first baseline is a bootstrap case; the new
baseline still has to match the current policy and native diagnostics.

`pnpm quality:baseline` is an explicit initialization/migration command. It can
write only when **zero** diagnostics exist; it cannot accept new debt. Once a
merge base contains the baseline, ordinary CI also refuses baseline or policy
changes. An intentional policy migration needs its own reviewed change and an
exact `SAFU_QUALITY_POLICY_MIGRATION=oldHash:newHash` pair in the Depot workflow.
Both hashes must match the actual merge-base and computed current policy, and
the current baseline must match the computed policy exactly. A migration also
requires an empty accepted-finding multiset and zero current native diagnostics.
Existing-file scope checks and native language checks remain mandatory. Missing,
wildcard, stale, or mismatched pairs cannot authorize another policy change;
a pair has no effect when the policy is unchanged, and cannot excuse a changed
baseline in that case. Remove the pair after the migration lands when convenient.
Do not disable a rule, narrow the scan, add a suppression, or refresh the baseline
to make feature CI pass.
The repository check is a development guardrail, not a substitute for reviewing
changes to the check or workflow itself.

After first-time scanner/config formatting, regenerate the initial baseline so
its policy hash describes the exact committed files. Normal CI never regenerates
it. No production tokens or external services are needed for these checks.

## Verification

The quality tests use temporary synthetic Git repositories and the installed
native Oxlint binary. They exercise zero-baseline initialization, source
additions, real new diagnostics, refused baseline refresh, duplicate findings,
line shifts, merge-base laundering, rule weakening, actual source deletion,
tracked excluded files, ignore bypass, unsupported Vue, and suppression
refusal. Astro coverage tests verify both package gates run once, uncovered
components refuse, incomplete inventory fails, and native-check failures
propagate. Migration tests cover exact/mismatched hash pairs, baseline laundering,
and real native findings during an authorized policy transition. They contain no
personal or production fixtures.

The Safe compatibility expansion intentionally changes the policy hash because
`foundry.toml` and `soldeer.lock` now pin four releases and isolated Solidity 0.7.6
build profiles. Its Depot workflow records the exact previous/current hash pair.
The scanner, exclusions, lint rules, and zero accepted findings remain unchanged.
The root formatter now includes the first-party JavaScript compiler bridge; only
Solidity and generated/vendor contract paths are excluded from Oxfmt.

The first-party proposal publisher adds an actual Solidity 0.8.30 source consumer.
Its policy migration changes the four old-release `src` roots from `src`
to `releases/<version>/src`; explicit upstream entrypoints still build on 0.7.6.
Keeping the shared root would compile the publisher with the wrong compiler;
moving it outside the checked first-party roots would omit required coverage.
Neither alternative is used. The native lint command also isolates its generated
artifacts/cache, with an actual build→lint→test regression witness. Locks,
compiler settings, source inventory, exclusions, lint rules and accepted finding
counts remain unchanged. The exact reviewed
configuration transition is:

```text
8ce863c4e1d23e40836bb4fea0c16ee4f526108d6e80ad441717ec10b4a7df2c
ddb4a6a1d9a7236d523b6ce1eef9a07ed11d4e19701f254f40958056848b0386
```

The integration owner activates that old:new pair through the existing reviewed
policy-migration process. This is a configuration migration, not permission to
accept or refresh lint debt.
