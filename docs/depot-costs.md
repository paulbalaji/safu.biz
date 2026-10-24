# Depot CI cost and setup

Safu uses the personal Depot CI workflow documented in [CI](ci.md). GitHub
Actions is not a second execution path. Cost decisions must preserve the full
command inventory, refusal checks, pinned tools and required aggregate gates.

## Observed cost

The Depot dashboard showed **$31.93** of account cost on 18 October 2026. That
number is an account observation, not a per-run Safu measurement. A single
workflow cannot establish its subscription, included usage, overage, storage or
tax components.

A read-only reconstruction across 357 terminal Safu runs (1,158 timed attempts)
found 4,023.748 default-runner minutes. Excluding the later 39.45-minute PR run,
the published Developer fee and allowance give
`$20 + max(0, 3,984.298 - 2,000) × $0.006 = $31.9058`.
That closely reconciles the screenshot with a $20 subscription plus roughly
$11.93 of overage. It is an estimate from attempt elapsed times, not an invoice
export: screenshot timing, credits, tax, storage and other product usage remain
unverified. No other organization was queried or billed for Safu.

The first sharded Safu pull-request run gives a narrower reproducible measure:

| Measure                           |               Result |
| --------------------------------- | -------------------: |
| End-to-end wall time              | 4 minutes 27 seconds |
| Sum of all job runtimes           | 39.45 runner-minutes |
| Published overage-rate equivalent |        about $0.2367 |

The dollar value is `39.45 × $0.006` and is only a list-rate equivalent. It
excludes the plan subscription, included minutes, storage and tax; it therefore
does not claim that Depot billed that amount for the run. Depot documents
2-CPU/8-GB CI usage at $0.0001 per second, tracked by the second, and says the
included plan minutes are not a hard cap ([Depot CI pricing](https://depot.dev/docs/ci/overview#pricing)).
No Safu evidence currently establishes a configured CI-specific account cap.
The [public pricing page](https://depot.dev/pricing) advertises usage caps, but a
cap must be read back from the actual account before it can be treated as
protection.

Parallelism improved feedback time by running the same fixture commands in nine
browser shards. It did not make the work disappear: 4:27 wall time corresponds
to 39.45 accumulated runner-minutes. Cost work should therefore track both
critical-path time and total runner-seconds. Pull-request and main runs are
separate executions and must be counted separately rather than treating a fast
wall-clock result as cheap by itself.

## Browser setup

Each browser shard deliberately starts clean and still runs Playwright's pinned
`install --with-deps` command. A main run showed why setup reliability matters:
two CDN timeouts while downloading Playwright's small FFmpeg artifact delayed a
job even though the test itself was healthy. This is evidence for measuring
setup, not for silently skipping installation or weakening browser coverage.

A shared `actions/cache` entry for `~/.cache/ms-playwright` is rejected for now.
[Depot Cache](https://depot.dev/docs/cache/integrations/github-actions#branch-isolation)
is repository-scoped but does not isolate branches. An exact Playwright/OS/CPU
key prevents version drift but does not authenticate the first writer, and
Playwright treats its installation marker as sufficient to skip a download.
Playwright also cautions that restoring browser binaries can take about as long
as downloading them while Linux system dependencies remain uncached
([Playwright CI guidance](https://playwright.dev/docs/ci#caching-browsers)).
Mutable organization-wide [cache disks](https://depot.dev/docs/ci/how-to-guides/cache-disks)
have a wider trust and concurrent-writer surface and are not suitable here.

The next experiment is a trusted custom runner image. Depot explicitly
supports baking browser binaries and system packages into a
[custom image](https://depot.dev/docs/ci/how-to-guides/custom-images). Such an
experiment must be built from reviewed default-branch inputs, bind the exact
Ubuntu image, architecture, Playwright package and browser revisions, and use the
immutable snapshot reference read back from Depot rather than a moving tag. The
normal browser install commands and every fixture remain in place. The separate
[manual experiment](ci-browser-image.md) preserves the complete workspace-2
workload, uses checksum-pinned tools and tests digest-form restoration before
adoption. A bounded first-use/repeated-use comparison must report image size, setup time, wall time, total
runner-seconds and all check conclusions before adoption. Snapshot creation,
storage and qualification runs also cost money; no saving is claimed in advance.

The current decision is to stay on personal Depot, measure the sharded workflow,
and avoid a GitHub Actions migration or a second CI system.

## Transaction-shard allocation

Three successful main workflows on 23 October provide the allocation baseline:

| Main release | Workflow                                                             | Wall seconds | Total runner seconds | Transaction shards 1 / 2 / 3 / 4 |
| ------------ | -------------------------------------------------------------------- | -----------: | -------------------: | -------------------------------- |
| #201         | [c8rr086w3z](https://depot.dev/orgs/btnr1wk3ww/workflows/c8rr086w3z) |          364 |                2,982 | 315 / 297 / 351 / 271            |
| #202         | [zf7l7ftxjn](https://depot.dev/orgs/btnr1wk3ww/workflows/zf7l7ftxjn) |          353 |                2,992 | 315 / 291 / 338 / 295            |
| #203         | [wrj112vqcw](https://depot.dev/orgs/btnr1wk3ww/workflows/wrj112vqcw) |          361 |                2,976 | 328 / 311 / 347 / 277            |

These are workflow and job timestamps from Depot, rounded to seconds. Total
runner time sums all sixteen jobs, including aggregates and the secret scan;
it is not billed CPU. The workflow, configured runner class and pinned tool
setup match across these observations. Application and fixture revisions differ,
so these runs establish an allocation baseline rather than a fixed-source
performance comparison. Browser installation occupied approximately 15–18 seconds
per transaction shard, measured between the first log events of successive steps;
that interval includes reporting overhead and does not establish cache locality.

The allocation change moves only the default `app:safe-import-worker` command
from transaction shard 1 to 2, and `app:automatic-execution` from shard 3 to 4.
Both consumers own their temporary state and local processes; the separate
post-execution History command keeps its original three-minute bound. Every
fixture command, environment, browser variant, timeout, setup pin and aggregate
remains unchanged. No shared cache, image dependency or additional runner is
introduced. The existing partition check compares the complete command inventory
with the merge base and exercises failure, cancellation and missing-result gates.

Subtracting and adding the observed step intervals projects a longest transaction
shard near 321–324 seconds instead of 338–351 seconds for these three historical
runs. This is scheduling arithmetic, not an observed speedup or cost saving.
Fresh pull-request and merged-main timings must qualify the new allocation;
setup variance, fixture work and local build-cache warmth can change the result.
Total runner work is expected to remain broadly similar because no work is removed.

The qualified change passed all sixteen pull-request checks and sixteen distinct
merged-main checks in [PR #204](https://github.com/paulbalaji/safu.biz/pull/204).
Product and test source match #203; only the workflow allocation and this cost
document changed. The pull-request merge tree, reviewed head and merged-main
tree were equal.

| Trigger      | Previous #203 workflow                                                     | Rebalanced #204 workflow                                                   | Observed wall change | Total runner seconds, before / after |
| ------------ | -------------------------------------------------------------------------- | -------------------------------------------------------------------------- | -------------------: | -----------------------------------: |
| Pull request | [n4p21qg1gg](https://depot.dev/orgs/btnr1wk3ww/workflows/n4p21qg1gg), 362s | [jl6hjhsc6t](https://depot.dev/orgs/btnr1wk3ww/workflows/jl6hjhsc6t), 336s |  26s shorter (1.08x) |                        3,007 / 2,925 |
| Main push    | [wrj112vqcw](https://depot.dev/orgs/btnr1wk3ww/workflows/wrj112vqcw), 361s | [23nb0085kh](https://depot.dev/orgs/btnr1wk3ww/workflows/23nb0085kh), 327s |  34s shorter (1.10x) |                        2,976 / 2,890 |

These are two matched-trigger observations with unchanged product/test inputs,
configured runner class and pinned setup, not a randomized repeated benchmark.
They do not establish future reliability, cache locality, billed CPU or billing
savings. The merged build's App, Core, marketing and compiled backend bytes were
unchanged; no application deployment was needed. An output comparison first found
four stale chunks in the reused checkout's generated service asset directory.
Removing those local leftovers restored the expected exact asset map; that local
cleanup does not establish automatic staging cleanup. Build-output hygiene is a
separate follow-up.
