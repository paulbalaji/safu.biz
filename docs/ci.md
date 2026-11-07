# Continuous integration

The [Depot CI workflow](../.depot/workflows/ci.yml) verifies the monorepo on main
pushes, pull requests, and manual runs. Workflow orchestration and compute belong
to the personal `pbio` Depot organization. All jobs use the
`depot-ubuntu-24.04` x86_64 sandbox. No executable workflow remains under
`.github/workflows/`, and repository Actions execution must remain disabled.

Depot supports the [workflow syntax and pinned JavaScript actions](https://depot.dev/docs/ci/compatibility)
used here. The workflow token has `contents: read` only, checkout does not persist
it, and untrusted pull-request checks receive no production credentials. This
workflow does not deploy, publish packages, or submit public-chain transactions.
The repository currently has no runtime container consumer or container build.
When one is introduced, its builds must also use personal Depot infrastructure.

## Parallel verification

Node comes from `.nvmrc`; pnpm is pinned to 12.16.1, matching `packageManager`.
Foundry is pinned to v1.5.0. Every action uses a complete commit revision. For
pnpm/action-setup v6, the action pin is the peeled commit
`0977fd99725f1db4007ccb2928dbb4e90d06cc86`, rather than the annotated tag object.
The Foundry action is independently pinned from the installed Foundry version.

After frozen installation, `checks` runs `pnpm audit --audit-level=low`
against the public npm registry with a two-minute timeout. Any advisory or
registry failure fails the step; it does not filter development dependencies,
ignore advisory IDs, fix dependencies, or soften the result. Other job names,
required gates and quality comparisons are unchanged.

The workspace explicitly overrides the exact Zod 4.6.5 pin under
`@cloudflare/config@0.27.0` to 4.6.7 to patch oversized-collection validation.
AJV 8.20.0 uses fast-uri 3.1.9 within its declared range. These overrides affect
build tooling and preserve upstream source; remove them only after verifying
that the upstream dependency graph supplies the fixes. Existing solc/tmp and
Miniflare/undici overrides remain in place.

The API Kit confirmation-history check runs separately from the original
owner-removal profile. Its ordinary SDK requests reach the local Worker, SQLite
and official Safe contract on Anvil. It checks the same retained confirmations
before removal, after removal and after restart, while a new confirmation from
the removed owner is refused. The new profile requires seven functional HTTP
requests, fourteen Worker RPC reads and three checkpoints; the original keeps
its four-request contract. Both remain local evidence with production activation
and complete Transaction Service compatibility outside their scope.

Release #234 adds one separate three-minute `--safe-info` step to
`checks`, using the same pinned ordinary SDK/Worker/SQLite and owned Safe setup.
Its local run passed nine functional HTTP requests, 82 Worker RPC reads and three
checkpoints within the unchanged 120-second actor bound; four existing contract
transactions are retained. Original four/14/three and history seven/14/three
profiles remain separate. The local five injected profiles now use 35/four/32/four/15
requests, 90 total, because successful info introduces three real SDK dependencies
before unsupported pending/nextnonce responses. No quota/clock bypass or fake
successful pending page is used. All sixteen source and sixteen distinct main
checks passed for #234, including this required step; the local results above
retain their own earlier epoch. No runner, cache, credential or activation policy
changes were made. Deployment keeps Native/API production flags off.

The complete `checks` job and nine browser-fixture shards run independently. Every
existing behavior command still runs exactly once, including explicit WebKit
variants. Each browser command remains its own step so failures and durations can
be attributed without parsing one long shell log. A checked-in structural test
resolves the quality merge base, requires every command from it to remain exactly
once, permits new unique fixture commands, and verifies every aggregate result
path. An explicitly provided missing or invalid base is a hard failure; an
ordinary local run without any base reports that the historical comparison was
not performed. The job inventory is exactly the declared checks, shards,
aggregates, coordination and secret-scan jobs; adding a shard requires updating
its count and aggregate gate. Fixture commands are accepted only in those declared
shard jobs. Those jobs cannot use conditional or soft-failure workflow controls,
and each aggregate environment variable must map one-to-one to its corresponding
shard. The command inventory covers the workflow's current single-line fixture
steps; it is not a general YAML or shell analyzer.

The existing Assets Receive lifecycle fixture also checks shared-header copy
feedback: refusal removes earlier success, retry clears the copy error without
using the generic app-error state, and the full read-only Safe address is
selected after natural keyboard navigation. Late completions and navigation must
not revive stale copy feedback.
These clipboard outcomes are controlled; they are not native OS clipboard proof.

The Contacts fixture emits failure annotations with its active engine/width or
setup/aggregate phase. It observes uncaught failures without handling them or
changing their exit status. Error stacks retain their beginning and end within a
4,000-character bound before annotation escaping; fixture coverage and timeouts
are unchanged.

| Job family                          | Work                                                                                                                                                                                    | Local build and tools                                                      |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `checks`                            | Complete workspace build, format/quality/type/lifecycle checks, unit and contract tests, CLI/release/publication/history demos, retained SQLite restart and global quota/cleanup proofs | Every workspace; pinned Foundry; full comparison history                   |
| `workspace-1` … `workspace-3`       | Nineteen route, account workspace, Overview, draft preview, section-race, Safe-switch, dialog-focus, review-exit, browser-data, picker and independent recovery commands                | App and core; Chromium and WebKit; no Foundry                              |
| `composition-1` … `composition-2`   | Sixteen app smoke, review layout, wallet, token, send, alias, ABI and batch commands, including mixed Builder imports and Worker fixtures                                               | Service, app, core and contracts; pinned Foundry; Chromium and WebKit      |
| `transactions-1` … `transactions-4` | Thirty-six recovery, governance, Settings, activity, source-import, retained cold-link, intent and automation commands, including WebKit activity and SQLite/Worker fixtures            | Service, CLI, app, core and contracts; pinned Foundry; Chromium and WebKit |

The `workspace-3` lane additionally gates the independently built recovery page's
oversized-stream refusal in Chromium and WebKit. A controlled failure-only RPC
pads a chain-ID reply toward 4 MiB; both browsers must refuse without coverage,
stop the paced producer early and make no follow-on request. This uses no Anvil,
wallet or external provider and does not establish chain or execution evidence.
The step is capped at two minutes, with two contexts and a one-minute fixture
deadline; it preserves all existing shard commands and aggregate gates.

A separate two-minute `workspace-3` step gates cold-link selection against the
built recovery page. It shares controlled synthetic RPC observations and a local
test-key signature with the discovery unit tests; it is not genuine chain or
publisher evidence. Fresh Chromium/WebKit contexts check local-only link parsing,
unapplied-link refusal, readonly identity, bounded no-match, exact selection among
same-nonce proposals, range continuity and removal of an old selection/signature
when replacing a link. The final actual offline handoff must contain only the
replacement proposal. Each run is bounded to two contexts, a one-minute deadline,
40 RPC calls and 512 KiB response bodies per engine. Quiet observations use finite
250-ms windows. Reports retain served asset hashes and diagnostics outside the
checkout; external requests and uncaught page errors fail the fixture. Existing
transport refusal and aggregate gates remain separate and unchanged.
Chromium uses `127.0.0.1`, WebKit uses `localhost`, and both must reject HTTP IPv6
RPC input before a request or CSP fetch violation. Invalid `connect-src` source
diagnostics also fail this gate; other console diagnostics remain in the report.
After offline handoff, an unsupported snapshot endpoint must show its refusal in
the RPC section without changing keyboard focus or adding RPCs. Replacing the
input with malformed JSON must clear that feedback and show a file-step refusal.

Selection focus must settle before editing the range, and the entered bounds are
checked before reading. This prevents the selection's queued focus callback from
interrupting the fixture's next input action.
The WebKit signature phase holds its first two replies for five seconds each,
within the unchanged ten-second request and 25-second operation limits. The test
waits for a result or refusal (28 seconds including rendering margin), then
requires exactly one historical signature; a refusal never counts as success.
The one-minute whole-fixture deadline remains unchanged. Failure annotations
include bounded UI status/selection text, entered range, phase and RPC count, not
RPC input values.

A separate two-minute `workspace-3` cancellation step exercises the built recovery
page in Chromium/WebKit. Keyboard Cancel returns to the initiating file input,
snapshot check, proposal scan or signature scan. Endpoint, retained-input and
range edits must instead keep input focus and prevent follow-on reads. A controlled
`File.arrayBuffer` stall tests late cancelled file results; this is not native
file-device/offline qualification. Six held chain-ID requests per engine must close
before five seconds, and one synthetic proposal scan supplies the selected-signature
starting state. Limits are two contexts, 16 RPCs and 128 KiB RPC response bodies per
engine, with a one-minute fixture deadline. Existing recovery gates remain unchanged.
Offline and discovery result headings must also receive focus after rendering.
A controlled override invokes a result-focus frame callback immediately, modelling
the missing-ref ordering before commit rather than native frame timing. It is armed
only around those two results and does not alter RPC timing. Failure annotations
retain bounded heading/status text and the active element's tag/ID, never endpoint
input values.

Each shard checks out the same workflow revision without persisted credentials and
installs frozen JavaScript dependencies. Browser shards build their prerequisites
in their own sandbox; no artifacts or mutable caches are transferred between jobs.
Only `checks` needs full history for the quality ratchet; the independent secret
scan also retains full history. Every build job checks that manifests, locks and
the quality baseline remained unchanged in its own checkout.

App and Site build output and the service's staged static assets are cleared
before a Turbo cache restore as well as a fresh build. The uncached cleanup prerequisites
use a shared static-target cleaner; they cannot select an arbitrary directory.
Existing path components must be real directories rather than symlinks. Missing
generated directories are allowed, while missing workspace roots refuse.

The Site package manifest is part of the quality-policy hash. Its build-script
change uses the exact reviewed old:new migration pair in Depot; the baseline
source scope and empty finding set, scanner, dependencies and native check
commands remain unchanged.

Site also invokes the same cleaner before direct Astro builds. Its target is
only `apps/site/dist`; marketing compilation, local state, public assets and
source remain outside it. This prevents an unused stylesheet from surviving
when Turbo restores a newer Site bundle over an older output directory.

The service build script also invokes its cleanup directly because recursive
pnpm builds, including `deploy:app`, do not execute Turbo's prerequisites. Only
`apps/service/.cloudflare/output/v0/workers/default/assets` is removed; Worker
modules, generated configuration, local state and sibling files remain outside
the target. The prebuilt deploy command retains its existing guard and does not
remove the assets it is about to publish. This prevents older hashed chunks from
surviving in a reused checkout or cache-restored staging directory.

The `workspace`, `composition` and `transactions` jobs are small, strict
aggregators. Each uses `needs` and `always()` and succeeds only when every shard in
its family reports exactly `success`. The required `verify` job then waits for
`checks` and those three stable aggregate names with the same strict rule.
It has no checkout, dependency install or browser work. Its shell gate succeeds
only when every named dependency result is exactly `success`; failure, cancellation,
skipping, a missing result or an unknown result fails the gate. Cancelling the gate
itself also cannot produce a successful required check. Depot documents support for
these [DAG, conditional and expression features](https://depot.dev/docs/ci/compatibility);
the upstream [needs result context](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts#needs-context)
defines the success/failure/cancelled/skipped values.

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

Each build job's final step checks that dependency manifests, lockfiles, and the accepted
quality baseline were not rewritten. CI never regenerates either lockfiles or
the quality baseline. The `checks` job fetches full Git history and sets `SAFU_QUALITY_BASE` to
the PR base SHA or the previous push SHA. An all-zero previous SHA indicates a
new branch, so that nonexistent comparison base is omitted. The quality script
computes the merge base; an older base without a quality baseline is the initial
bootstrap case. See [the ratchet policy](quality.md) for ordinary policy changes.

Turborepo is restricted to `local:rw` cache sources, with remote credentials empty.
A remote source omitted from `TURBO_CACHE` has no read or write activity, as
specified by [Turborepo's cache options](https://turborepo.dev/docs/reference/run#--cache-options).
Each job starts in an isolated Depot sandbox and does not restore dependency or
Foundry caches. Personal or company remote-cache credentials and stored RPC
responses are unnecessary. Contract dependency cache inputs include the installer
script as well as the manifest, lock, and Foundry version; changes to installation
checks therefore invalidate that local task cache.

### Unit workspace allocation

The `checks` job runs the complete Turbo test graph with at most two concurrent
workspace tasks. It retains all six workspace test tasks, their full cases,
contract tests, cache identity, failure propagation and unchanged test deadlines.
The root `pnpm test` command remains available with its ordinary allocation.
No required check, browser shard or runner class changes.

The new retained-capacity case initially exceeded its 20-second Linux deadline
at 24.379 seconds; a reviewed single-hash admission change still failed at
21.623 seconds. Both failures are preserved. A fixed-source experiment at
[`0f2b786`](https://github.com/paulbalaji/safu.biz/commit/0f2b786505c57e992fc810768747403aeb09b3cb)
used identical pinned setup, frozen dependencies, full build/check prerequisites,
runner class and fresh local-only caches. Each observed two visible CPUs and
one default Vitest worker per workspace. All six test tasks were cache misses;
build-cache reuse was identical and job-local.

| Workspace allocation      | Capacity case                      | Complete test command wall |
| ------------------------- | ---------------------------------- | -------------------------- |
| Default overlap           | 20.359s, failed unchanged deadline | 61.941s                    |
| One concurrent workspace  | 9.036s, passed                     | 100.561s                   |
| Two concurrent workspaces | 9.585s, passed                     | 74.487s                    |

The first two rows ran as one independent-sandbox pair; the third was a separate
follow-up after full serialization added 38.620 seconds. Two workspaces add
12.546 seconds against the failed default sample and save 26.074 seconds against
serialization. The default failure did not finish every capacity-case assertion,
so these are allocation tradeoffs, not matched completed-work speedup estimates.
Every successful sample retained 1,672 core, 1,409 App, 177 CLI and 1,411 service
Vitest cases, three App Node cases, 208 Foundry cases and Site verification, with
no skips. Fresh required PR and main checks still qualify the integrated change.

The API-dispatched run metadata names the default main revision; explicit
checkout and passing clean HEAD/tree guards establish the tested source above.
No test or product timeout, storage limit, validation boundary or production
setting was relaxed. One pair and one follow-up do not establish timeout
causality, reliability across future loads, billed CPU or billing savings.

### Runtime evidence

The earlier serial `verify` job took **18 minutes 15 seconds** at
`936c4aa6c3fd32a53ab5f1d6e58a4c067892c8ff`, from 03:58:52 to 04:17:07 UTC
on 17 October 2026
([Depot workflow](https://depot.dev/orgs/btnr1wk3ww/workflows/gd1kdp456t)).
The unchanged browser command list occupied most of that path; route, focus and
navigation checks alone took about six minutes in its log.

At `8dcf4d9`, remote logs measured `checks` at about 3 minutes 40 seconds,
`workspace` at 9 minutes 43 seconds, `composition` at 7 minutes 14 seconds and
the `transactions` critical path at about 12 minutes 46 seconds; `verify` completed
at about 12 minutes 48 seconds. Longest-processing-time allocation gives the following
fixture-only shard estimates; repeated setup adds about 19–32 seconds to each shard.

| Family         | Measured fixture seconds per shard | Predicted longest shard with setup |
| -------------- | ---------------------------------- | ---------------------------------- |
| `workspace`    | 184.8 / 184.3 / 184.2              | about 3 minutes 25 seconds         |
| `composition`  | 195.9 / 199.5                      | about 3 minutes 47 seconds         |
| `transactions` | 165.9 / 166.3 / 166.5 / 166.8      | about 3 minutes 16 seconds         |

The first sharded pull-request run, [PR #97](https://github.com/paulbalaji/safu.biz/pull/97)
at `a93880c539d79c8b40c0fbe2f986829334c5db63`, passed all sixteen checks in
**4 minutes 27 seconds** (17:46:19–17:50:46 UTC on 18 October 2026;
[Depot workflow](https://depot.dev/orgs/btnr1wk3ww/workflows/mp3xppdt7b)). All nine
shards started within four seconds. Aggregate job time was **39.45 runner-minutes**,
compared with **34.8 minutes** for the earlier seven-job main run: wall time fell
about 65%, while runner work rose about 13%. These are two observed executions,
not a controlled benchmark or a cost reduction. Those results cover PR #97's
58-command graph. This nested-decoding change adds one required two-engine
fixture (59 total commands). Its PR #98 run passed all sixteen checks in 4m17s
(39.33 aggregate runner-minutes), and exact-main `ae66972` passed in 4m27s
(39.0 runner-minutes). Neither needed a retry; recurring reliability and setup
cost still need observation.
See [cost and setup](depot-costs.md).

The final-main run at `e5f1c5970279af5e0fbed38c4600acd198484c98` ultimately
passed all sixteen checks after scoped infrastructure recovery. Its composition
shard encountered two browser-download timeouts, completed all fixture commands,
then remained running after checkout cleanup. A read-only sandbox inspection
found no remaining test, browser, Anvil or Worker processes. After the configured
20-minute boundary, only that idle job was cancelled. Depot required retrying it
with its two failed downstream aggregate gates; the other thirteen successful
results were retained. The internal runner completion cause remains unproven.
The original cancelled attempt and failed aggregate attempts remain evidence;
this is not a clean sub-five-minute main result. No test or timeout was weakened.

The final PR #127 run at `f7661e4` passed all sixteen checks in 298 seconds
([Depot workflow](https://depot.dev/orgs/btnr1wk3ww/workflows/cnzj7jlz3h)).
`transactions-2` was critical at 289 seconds, compared with 231 seconds for
`transactions-1`. Its browser installation step took about 26 seconds; the
Details fixture occupied about 21 seconds between logged step starts. The final
PR #126 candidate `2d0eea6` subsequently passed all sixteen checks in 305 seconds
([Depot workflow](https://depot.dev/orgs/btnr1wk3ww/workflows/4c0s95c1m8)), with
`transactions-2` again longest at 296 seconds and `transactions-1` at 229 seconds.
The subsequent unchanged-allocation main `cbc8d3a` passed all sixteen checks in
287 seconds ([Depot workflow](https://depot.dev/orgs/btnr1wk3ww/workflows/npmbc6vrwn)):
`transactions-2` took 279 seconds, `transactions-3` 274 and `transactions-1` 230.
That baseline has only a five-second gap between its two longest lanes; applying
the earlier Details duration models about 282 seconds overall, rather than the
277-second PR #127 model. Runner variation limits either single-run prediction.

The unchanged Details step now runs in `transactions-1`, which has the same build
and browser prerequisites and uses a separate output directory. This preserves
every fixture command, case, environment setting, required check and resource
limit. Applying the earlier 21-second observation to the PR #127 schedule models
an overall span of about 277 seconds. Those preparation models were predictions;
the subsequent normal CI results are recorded below. This
scheduling change does not address the separate `transactions-3` exit-137 incident
with near-limit sampled memory use. Its original failure remains evidence, and
the terminating process or kernel cause remains unconfirmed. Browser-image
adoption also remains blocked by unresolved immutable-image resolution; no
image or cache policy changes are included here.

The rebalanced allocation's [PR #129](https://github.com/paulbalaji/safu.biz/pull/129)
passed all sixteen checks at `2d56457` in **281 seconds**, with **2,635 aggregate
runner-seconds** (43.92 runner-minutes), compared with 287 seconds and 2,647 seconds
(44.12 runner-minutes) for unchanged-allocation main `cbc8d3a`.
Transaction lanes 1–4 took 245/264/248/269 seconds; the moved Details step ran once
in lane 1. These are normal executions with runner/setup variation, not a controlled
benchmark or a billing saving. Exact main `09fa014` then passed all sixteen checks in **291 seconds** with
**2,684 aggregate runner-seconds** (44.73 runner-minutes): transaction lanes took
250/258/270/262 seconds, while `checks` became critical at 287 seconds. No retries
were required. The observed PR/main spans straddle the baseline and main used
more aggregate runner time; these results establish neither a reliable speedup
nor a cost reduction. The narrower transaction-lane balance is observed, not an
overall latency guarantee. No extra paid benchmark campaign was launched, and
this CI/docs-only change requires no runtime application deployment.

All predecessor fixture commands and required check names remain. `checks` and every shard
retain the 20-minute limit; the family aggregators and `verify` each retain a
two-minute limit. The separate coordination and secrets jobs retain their ten-
and five-minute limits.

## Transaction fixture memory observations

The ordinary visible-queue step opts into `SAFU_CI_MEMORY_DIAGNOSTICS=1`.
Its existing command, serial engine/mode order, cases, request assertions and
limits remain. A fixture-local observer streams bounded process and cgroup v2
snapshots with launch, mode and context/browser-close markers, so preceding
samples survive abrupt fixture termination. It reads numeric PID/parent/start
identity, sanitized process names, RSS in kernel pages and memory counters from
the immediate cgroup and at most eight visible ancestors. It never reads process
arguments/environment, sends signals, writes/reset counters or changes capacity.
RSS sums can double-count shared pages; this is not an owned-process inventory.
Unavailable interfaces, races and truncated enumeration/output remain explicit.
A 250 ms sampling deadline releases fixture boundary waits; timed-out native
filesystem work remains marked in-flight, prevents overlapping samples and cannot
start further queued reads. Already-started filesystem operations cannot be cancelled.

Synthetic process/cgroup controls check parser identity, limiting-parent counters,
missing interfaces and resource bounds. The instrumentation is diagnostic: it
does not establish the historical allocation owner, OOM killer or capacity fix.
A parent kill may lose the final sample and last interval. Compare ordinary CI
samples with stored Depot metrics and `depot ci diagnose` on a future recurrence;
no paid failure campaign is required.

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

The workflow YAML name is `ci`. Required-check contexts remain `ci / verify`,
`ci / coordination` and `ci / secrets`. The four constituent verification jobs
produce additional checks; `verify` depends directly on every one, so the branch
gate does not rely on remembering to require each constituent check separately.
Depot [reports job checks to GitHub](https://depot.dev/docs/ci/observability/github-checks);
read back their actual names and producing app on a real run before configuring
branch protection. Require all three gates and preserve other intentionally required
checks when updating repository protection. Do not bind protection to a guessed
context or a local command result.

Local checks, workflow syntax validation, remote Depot execution, and branch
protection are separate gates. After pushing, inspect every job at the exact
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

The `transactions` browser job runs `app:activity-automation`, `app:assets-automation`,
`app:automatic-lookup`, `app:clone-abi-automatic`, `app:automatic-execution`, `app:activity-preflight` and
`app:queue-token-metadata`.
They exercise real browser storage/locks, bounded source reads, context cancellation,
explicit wallet actions and receipt monitoring. Controlled source/provider replies
are qualified as such. `app:import-job-worker` separately runs actual workerd,
SQLite-backed Durable Objects and persisted alarms, covering restart, cancellation,
namespace admission, full page windows and near-limit parsing. Its local timing
samples do not establish Cloudflare edge invocation CPU or production capacity.
