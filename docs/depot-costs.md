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
