# Continuous integration

The [Depot CI workflow](../.depot/workflows/ci.yml) verifies the monorepo on main
pushes, pull requests, and manual runs. Workflow orchestration and compute belong
to the personal `pbio` Depot organization. Both jobs use the
`depot-ubuntu-24.04` x86_64 sandbox. No executable workflow remains under
`.github/workflows/`, and repository Actions execution must remain disabled.

Depot supports the [workflow syntax and pinned JavaScript actions](https://depot.dev/docs/ci/compatibility)
used here. The workflow token has `contents: read` only, checkout does not persist
it, and untrusted pull-request checks receive no production credentials. This
workflow does not deploy, publish packages, or submit public-chain transactions.
The repository currently has no runtime container consumer or container build.
When one is introduced, its builds must also use personal Depot infrastructure.

## Verification job

Node comes from `.nvmrc`; pnpm is pinned to 12.11.2, matching `packageManager`.
Foundry is pinned to v1.5.0. Every action uses a complete commit revision. For
pnpm/action-setup v6, the action pin is the peeled commit
`0977fd99725f1db4007ccb2928dbb4e90d06cc86`, rather than the annotated tag object.
The Foundry action is independently pinned from the installed Foundry version.

The job runs a frozen JavaScript dependency install, then:

```sh
pnpm build
pnpm check
pnpm test
pnpm demo
pnpm safe:versions
pnpm exec playwright install --with-deps chromium
pnpm app:smoke
SAFU_REVIEW_SCREENSHOTS=/tmp/safu-review-layout pnpm app:review-layout
pnpm app:wallets
SAFU_TOKEN_SCREENSHOTS=/tmp/safu-token-send pnpm app:tokens
```

The build installs the accepted Soldeer contract dependencies and produces the
local execution artifacts. The demo uses an isolated Anvil chain and the CLI,
checking the on-chain transaction hash and resulting destination effects.
The version matrix executes against all four supported Safe releases and both base/L2 variants, including version-specific execution receipt validation.
The browser fixture starts its own Anvil and local Worker, reviews a real Safe
proposal, and tests injected-wallet signing and refusal paths. The RPC key remains
a production Worker secret and is not available to these jobs. These
are local execution checks; they do not establish physical-device approval,
recovery, public-chain execution, or a production deployment.

The separate layout fixture uses synthetic API responses and a real Chromium
browser. It checks native, refund, delegatecall and expanded batch review at four
widths, preserving all ten signed fields before the single owner approval action,
then collection and execution. It checks actual keyboard order, overflow and the
absence of eager wallet or API actions; it is not contract execution evidence.

The wallet-choice fixture uses two synthetic providers and a conflicting legacy
provider. It checks explicit provider routing, real EIP-712 recovery, stale
permission/signature refusal, late accepted references, event-hook failures,
keyboard focus and four widths. Its APIs and submitted hashes are synthetic;
actual chain effects remain the separate Worker/Anvil fixture's responsibility.

The final step checks that dependency manifests, lockfiles, and the accepted
quality baseline were not rewritten. CI never regenerates either lockfiles or
the quality baseline. It fetches full Git history and sets `SAFU_QUALITY_BASE` to
the PR base SHA or the previous push SHA. An all-zero previous SHA indicates a
new branch, so that nonexistent comparison base is omitted. The quality script
computes the merge base; an older base without a quality baseline is the initial
bootstrap case. See [the ratchet policy](quality.md) for ordinary policy changes.

Turborepo is restricted to `local:rw` cache sources, with remote credentials empty.
A remote source omitted from `TURBO_CACHE` has no read or write activity, as
specified by [Turborepo's cache options](https://turborepo.dev/docs/reference/run#--cache-options).
The job starts in an isolated Depot sandbox and does not restore dependency or
Foundry caches. Personal or company remote-cache credentials and stored RPC
responses are unnecessary. Contract dependency cache inputs include the installer
script as well as the manifest, lock, and Foundry version; changes to installation
checks therefore invalidate that local task cache.

## Secret-history scan

A separate job downloads the public Gitleaks **8.30.1** Linux x64 archive and
verifies its SHA-256 against the reviewed, committed digest before extracting or
executing it. The digest is
`551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb`, checked
against the [upstream release checksum manifest](https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_checksums.txt)
on 2026-10-15. A changed release asset fails verification.

The binary scans all fetched Git history using its built-in default rules.
The workflow supplies an explicit default-only configuration and an empty ignore
file, and disables inline allow comments. Repository ignore/config changes cannot
silently suppress this scan. Results are redacted. The scan requires no license
secret, external analysis service, PR commenting, artifact upload, or write token.
Gitleaks' detection is not proof that every possible secret format is recognized;
public-safe fixtures and review remain necessary.

## Dependency updates and remaining gates

Dependency updates are reviewed manually. Check public upstream releases for npm
packages, action commit revisions, Foundry/compiler versions, Gitleaks archive
checksums, and Soldeer pins, then make a focused Conventional Commit change and
run the complete verification workflow. A tool/config update that changes the
quality policy must follow its explicit migration process; accepting new findings
or weakening the scan to make an update green is not an upgrade procedure.

There is no Dependabot updater configuration. GitHub's current
[Dependabot runner documentation](https://docs.github.com/en/code-security/concepts/supply-chain-security/dependabot-on-actions)
states that enabled update jobs run on GitHub Actions even when repository
Actions execution is disabled. Automatic version/security updates must remain
disabled to preserve the all-Depot policy. An automated updater can be added
later only when it runs within the personal Depot organization.

## Activation and required checks

Depot [registers automatic triggers](https://depot.dev/docs/ci/overview#how-depot-ci-works)
when the workflow reaches the default branch and the personal organization has
repository Code Access. The migration preflight checks that access separately
from executing the workflow. No production secrets need importing.

The workflow YAML name is `ci`; its job keys and display names are `verify` and
`secrets`. Expected required-check contexts are `ci / verify` and `ci / secrets`.
Depot [reports job checks to GitHub](https://depot.dev/docs/ci/observability/github-checks);
read back their actual names and producing app on a real run before configuring
branch protection. Require both jobs and preserve other intentionally required
checks when updating repository protection. Do not bind protection to a guessed
context or a local command result.

Local checks, workflow syntax validation, remote Depot execution, and branch
protection are separate gates. After pushing, inspect both jobs at the exact
commit in Depot and read back their GitHub check conclusions. Repository Code
Access, Actions disablement, automated-update settings, and branch protection are
remote settings; these files do not provision them. Deployment remains a
separate personal-project workflow when needed.

## Bootstrap activation, 15 October 2026

The first main-branch run succeeded at
`a8cda8c62d96c935902b2ae36fbf90ba47d3492f` in personal `pbio`:
[Depot workflow hfd0ml0hcx](https://depot.dev/orgs/btnr1wk3ww/workflows/hfd0ml0hcx).
GitHub reports both `ci / verify` and `ci / secrets` from Depot Code Access
(app ID `219785`). Repository Actions execution is disabled and has zero runs;
automated Dependabot security fixes are disabled. Dependency vulnerability alerts
remain enabled.

The main branch requires both Depot app-bound checks with an up-to-date branch,
a pull request, resolved review conversations, and linear history. Protection
applies to administrators; force pushes and deletion are disabled. A second
human approval, code-owner approval, and last-push approval are not required for
this solo prototype. Squash merge is enabled and merged branches are deleted.

## Automatic work regression checks

The browser job also runs `app:activity-automation`, `app:assets-automation`,
`app:automatic-lookup`, `app:automatic-execution` and `app:activity-preflight`.
They exercise real browser storage/locks, bounded source reads, context cancellation,
explicit wallet actions and receipt monitoring. Controlled source/provider replies
are qualified as such. `app:import-job-worker` separately runs actual workerd,
SQLite-backed Durable Objects and persisted alarms, covering restart, cancellation,
namespace admission, full page windows and near-limit parsing. Its local timing
samples do not establish Cloudflare edge invocation CPU or production capacity.
