# Browser image experiment

This is a manual experiment on personal Depot, not a change to the sixteen
required checks. PR #110 took 512 seconds, including a 253.869-second WebKit
download in workspace-2. Main took 274 seconds with a 3.790-second download of
the same artifact. These observations justify testing acquisition variance;
they do not establish a snapshot speedup or billing saving.

## Fixed inputs and trust boundary

The [publisher workflow](../.depot/workflows/browser-image.yml) runs only through
manual dispatch on main. It checks out no repository and receives no configured
project secrets. Its inputs are public Node 26.12.1, the lockfile's exact
Playwright Core 1.63.0 archive, Chromium/headless shell 1243, WebKit 2359 and FFmpeg
1011 on Depot Ubuntu 24.04 amd64. Archive integrity and the complete browser
manifest are checked before installation. Browser files live under
`/opt/safu-ci/ms-playwright`; temporary package sources and installer links are
removed. No application build, browser profile or transaction data is included.

Depot's [custom-image guide](https://depot.dev/docs/ci/how-to-guides/custom-images)
describes native filesystem snapshots. The publisher requires block mode and
executes snapshot 1.2.30 directly, with both its public archive and extracted
binary SHA-256 checked. The pinned upstream action resolves a download URL even
for a version input, so using its version input alone would not enforce the
binary checksum. The direct command follows its
[block-mode implementation](https://github.com/depot/snapshot-action/blob/a082cbabd407afdf324a7b4f41889795636f4b24/src/index.ts).

The only publication credential is Depot's existing short-lived native job
token. Token values are never printed or written to metadata. Explicit masks
exclude credential variables and a synthetic environment canary. A removed file
canary and a SHA-256 fingerprint of the selected publisher token allow the
consumer to refuse retained publisher state. These controls do not prove
forensic erasure of arbitrary files: unrelated credentials must never be placed
on the publisher. Presence-only diagnostics found runner Docker configuration and
root Google Cloud SDK configuration in Depot's base image. The disposable job
removes only those fixed locations, then checks the remaining credential paths
before downloading browsers and again before capture. Unexpected paths produce
a named refusal without reading their contents.

Same-repository jobs that Depot considers trusted may already receive a token
with registry write capability. A YAML main guard is operational separation,
not a server-enforced denial of every PR writer. The code-integrity boundary is
the reviewed immutable manifest digest. Consumers must use
`btnr1wk3ww.registry.depot.dev/safu/ci-browsers@sha256:<digest>` and fail if it is
unavailable; they must never fall back to a tag or download replacement browsers.
An existing writer can still cause availability or storage-cost problems.
[Registry permissions and retention](https://depot.dev/docs/registry/overview)
remain relevant to those risks. The experiment adds no broad token or shared
writable cache.

## Finite procedure

1. Merge and qualify the exact workflow source through the normal checks. Record
   that main commit. Use the personal organization `btnr1wk3ww` throughout.
2. Dispatch `browser-image.yml` once on main. Its unique run-specific tag expires
   after two days; publication has a ten-minute job timeout. Preserve a failed
   publication rather than retrying automatically.
3. Bind the published manifest digest to the trusted producer output before
   selecting an image from a mutable registry tag. Read back the actual manifest
   bytes, verify their SHA-256 and retain
   the manifest, layer sizes, producing job and commit. This direct publisher may
   leave the job API's `snapshotRef` empty; preserve that response and obtain the
   registry's `Docker-Content-Digest` instead. Do not manufacture a digest from a
   tag. Digest-form runner-image acceptance must be demonstrated by the consumer.
4. Dispatch `browser-image-experiment.yml` in order baseline, snapshot, baseline,
   snapshot. Supply one fixed reviewed `source-sha` to all four runs; supply the
   same read-back `image-digest` and publisher `image-source-sha` to both snapshot
   runs. Each dispatch runs only its selected job, with a ten-minute timeout.
5. Preserve each result, including failures. Stop at the first failed permission,
   image, inventory, credential/canary or fixture check; diagnose before starting
   another sample. No automatic retries. The complete campaign is at most one
   publisher plus four consumers: fifty runner-minutes, excluding normal required
   CI. This is a work limit, not an account-wide dollar cap.

Both comparison jobs retain setup-node, pnpm 12.14.0, frozen dependency install,
the same App build and every workspace-2 fixture command. The baseline retains
the ordinary browser install command. The snapshot replaces only that step with
[a local inventory preflight](../scripts/ci-browser-image.mjs), which checks
tool/OS/architecture versions, the dependency manifest, fixed executable paths,
source identities and credential/canary separation. It never downloads a missing
browser. Inventory is path/size/mode checking under a fixed image digest, not a
claim that every browser byte was independently rehashed. Existing fixtures then
exercise both browser engines. The CI partition guard compares the full fixture
command inventory against workspace-2 so the experiment cannot quietly shrink
its workload.

## Measurement and adoption

Record setup and each fixture duration, job wall time and accumulated
runner-seconds. Record creation/upload time, referenced and newly uploaded layer
bytes, retention and transfer settings separately. Report scheduling/restore
time only when the API exposes it separately; do not attribute an unexplained
startup interval to downloading. Label samples first use and repeated use unless
actual locality evidence establishes a cache hit.

Both snapshot samples must finish the unchanged assertions and source/lock
checks. Compare against both baseline samples, including variance and total
runner-seconds. A later narrow CI change may adopt the exact immutable image only
if these results justify it and a reviewed retention policy keeps it available
for its consumers. The two-day experimental image must not become a permanent
required-check dependency. Preserve every required job, test and refusal gate;
rollback is the original browser install step. No measured snapshot performance,
image-restoration success or cost saving is claimed before those runs exist.

## Current qualification

PR #111 and its exact main commit `f3c32d09ed6a863decef9e727ac3dc786aba9019`
passed all sixteen checks in 294 and 278 seconds respectively. The first manual
publisher stopped before snapshot installation/publication because base-image
credential locations were still present. No image or comparison was produced.
Two separate diagnostics read only path presence and the checksum-verified tool's
help; removal of the fixed disposable locations passed the guard. The release's
actual CLI supports block capture, environment masks, explicit upload mode and
TTL. It has no local manifest output option. A successful producer must still
establish manifest lineage before a digest-only consumer can run. The failed
publisher remains recorded; it is not a successful performance sample.

The corrected publisher subsequently ran from qualified main `753fac6` and
completed in forty seconds. Its immutable manifest digest is
`sha256:9660946788eff7f8fe8e128c40bf090580db382dcae0f247cf99493faaf4d5a9`.
Authenticated capture verified 1,619 exact manifest bytes and the matching single
header digest. Earlier readers refused separate descriptor limits; those failed
attempts remain failed. A reviewed offline validator subsequently accepted the
captured manifest: the 4,791,028-byte config descriptor and two layer descriptors
totaling 60,625,891,328 bytes fit its unchanged aggregate 64 GiB ceiling. This
inventories representation metadata; it does not establish blob transfer, billed
storage or successful runner restoration.

Baseline A1 (`v1586htgrf`) passed the complete workload in 263 job seconds. The
browser-install-to-next-step interval was 16.233 seconds, including runner
reporting overhead. Consumer B1 (`8mdmwgpmmh`) used the reviewed exact digest and
same source, but failed during dispatch before a sandbox existed: Depot reported
that image digest as not found. The campaign stopped at this first consumer
failure. A2 and B2 were not dispatched; no retry, tag fallback or normal-CI change
was made. Diagnose supported immutable runner-image identities before proposing
another finite comparison. Restoration, speedup and cost savings remain unproven;
the personal registry's current CDN setting is also unverified.

A separate local fixture optimization reuses one browser per engine across the
same 58 fresh contexts. One paired same-host run retained all assertions, request
ledgers, geometry and 64 byte-identical captures: 113.722 seconds baseline versus
105.118 seconds candidate. This measures an 8.604-second local fixture saving;
it does not establish overall CI or billing savings. The combined release still
requires exact-head CI. Browser installation, workflow partitions, screenshot
coverage and all sixteen required checks remain intact.
