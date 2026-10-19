# Public Playwright container canary

This slice prepares one manual, no-publish canary for the existing `workspace-1`
browser shard. It does not change normal CI. It uses Microsoft's public
Playwright image rather than a Safu or Depot registry image, so it needs no
registry writer, Depot snapshot token, or new account setting.

## Exact image and runtime

The job image is:

```text
mcr.microsoft.com/playwright:v1.63.0-noble-amd64@sha256:bc6ab0d6d44ff4826e4cb8c1e6d801e185bfc42bb0753f8e2a30efc70db054c7
```

The public MCR OCI manifest was fetched anonymously on 2026-10-18. Its body
hash and `Docker-Content-Digest` both equal the pinned digest. The manifest is
Linux amd64, has seven layers totaling 955,790,767 compressed bytes, and pins
config `sha256:2c1f4e0fd6450f43ddb46d60c2a6df30855a8588e165b1f2559fb0eda8d7ff35`.
Exact manifest and config responses are committed as verifier inputs.

The upstream source is Playwright tag `v1.63.0`, commit
`1b025d7e20a026371cd5f98ba0cdce48892737c8`. Its Noble Dockerfile installs all
five default Linux artifacts into `/ms-playwright`: Chromium 1243, Chromium
headless shell 1243, Firefox 1543, WebKit 2359 and FFmpeg 1011. Safu still
installs its own exact Node 26.10.0 and pnpm 12.11.2. The container's bundled
Node is not accepted as the project runtime.

Primary sources:

- <https://github.com/microsoft/playwright/blob/v1.63.0/utils/docker/Dockerfile.noble>
- <https://github.com/microsoft/playwright/blob/v1.63.0/packages/playwright-core/browsers.json>
- <https://playwright.dev/docs/docker>
- <https://playwright.dev/docs/ci>
- <https://depot.dev/docs/ci/compatibility>
- <https://depot.dev/docs/github-actions/runner-types>

## Preserved workspace contract

The manual workflow keeps the current `depot-ubuntu-24.04` runner, which Depot
documents as 2 CPUs and 8 GiB RAM, and the existing 20-minute job timeout. It
performs the frozen install, the same app build, these exact four `workspace-1`
commands, and the same final manifest/lock refusal:

1. `app:dialog-focus`
2. WebKit `app:account-routes`
3. `app:desktop-safe-switch`
4. `app:account-section-race`

It deliberately omits `playwright install --with-deps chromium webkit`.
Instead, the bounded verifier checks the exact project Playwright package and
browser manifest, all five image browser directories and executables, and a
complete `/ms-playwright` inventory before the build/tests. It rehashes the
inventory afterward. Limits remain 8,192 entries, 512 MiB per file, 2 GiB
total and 64 KiB hash reads. Up to 256 relative symlinks with target text no
longer than 256 bytes are recorded exactly when they resolve to regular files
inside `/ms-playwright`; absolute, escaping, dangling, directory, special-file
and cyclic links fail, and directory links are never traversed. Link-target
bytes count toward the 2 GiB total.

## Root and Chromium sandbox comparison

The pinned image config has no `User`, so the canary intentionally records and
requires UID 0. The ordinary workspace workflow does not pin or record its host
shell uid, so this slice does not invent a numeric current-runner identity. No
`--user`, privileged mode, host mount, host IPC, added
capability or custom seccomp option is present. Those options are not added on
speculation; the finite canary must show whether the four existing fixtures run
within the default job-container isolation.

This changes the OS user relative to the ordinary hosted-runner shell, but does
not silently change Safu's Chromium sandbox launch setting. Playwright 1.63.0's
`BrowserType.launch` uses `--no-sandbox` unless `chromiumSandbox: true`; none of
the four existing fixtures opts into that setting. The official Playwright
Docker guidance also says root is acceptable for trusted end-to-end tests and
warns against it for untrusted crawling. These Safu fixtures serve owned local
HTML and use synthetic data. The canary does not authorize adding external page
loads.

The upstream docs recommend `--ipc=host` for Chromium reliability. This canary
does not grant host IPC. A shared-memory failure is a measured canary result,
not permission to broaden container isolation. Any such option would need a
separate review.

## Acceptance before adoption

Run only after review, from the reviewed main revision, and retain the complete
job metadata and logs. One run establishes compatibility; it does not establish
cache reuse. Compare at least one cold pull and one immediate second run on
fresh Depot sandboxes before editing normal CI.

Accept a consumer change only if all of these hold:

- the digest, exact image inventory, Node, pnpm and Playwright checks pass;
- all four unchanged fixture commands and the final manifest refusal pass;
- there is no browser download step or observed browser CDN download;
- the cold and second-run provisioning/pull duration, total job wall time and
  billed 2x8 runner seconds are recorded beside the current workspace-1 run;
- the measured critical path improves enough to justify pulling a 955,790,767
  byte compressed image, rather than moving the existing CDN delay elsewhere;
- both runs retain the same screenshots/reports and no changed tracked files;
- the job needs no credentials and makes no registry mutation.

Before upload, a bounded collector copies only the four named fixture output
directories and the verified browser inventory into a fresh staging directory.
It accepts at most 128 regular, nonsymlink JSON or PNG files, 8 MiB per file
and 64 MiB in total, validates JSON and PNG signatures, and writes a SHA-256
inventory. Empty fixture directories, missing screenshots, special files,
unexpected extensions and over-limit evidence fail the job. Collection and
upload run even after an earlier step fails, so bounded partial output remains
available; a final completeness check still fails the job when any named source
or all screenshots are absent. The staging directory is uploaded for one day
with `actions/upload-artifact` v4.6.2 pinned
to commit `ea165f8d65b6e75b540449e92b4886f43607fa02`; missing evidence is an error.
The first job step requires the container's `RUNNER_TEMP` to be
exactly `/github/runner_temp`, and the upload action reads the staged evidence
from that same in-container path. It does not substitute the host runner's
`${{ runner.temp }}` path.

Depot documents GitHub Actions YAML compatibility and shows
`actions/upload-artifact` in a Depot CI workflow. Its CI API and CLI both list
and download resulting artifacts. For the authorized run, retain the bounded
artifact with `depot ci artifacts list` and `depot ci artifacts download`, then
compare the recorded setup, four-test group, evidence-collection and upload
step durations separately. The collector inventory records its own elapsed
time; it does not infer image pull or upload time from application logs.

Primary artifact sources:

- <https://depot.dev/docs/ci/compatibility>
- <https://depot.dev/docs/container-builds/integrations/depot-ci>
- <https://depot.dev/docs/api/ci/reference>
- <https://depot.dev/docs/cli/reference/depot-ci>
- <https://github.com/actions/upload-artifact/tree/v4.6.2>

Depot documents ephemeral runners, so a warm second run may still pull the
image. A pass does not imply a persistent node-local cache. The official
Playwright CI guidance also says restoring cached browser archives can cost as
much as downloading them; only measured Depot behavior justifies adoption.

The public image includes Firefox even though this shard uses Chromium and
WebKit. Its download and storage are part of the measured cost. The compressed
manifest size is known; unpacked storage, pull time, cache hit behavior and
compute time remain unmeasured until the authorized canary.

No container run, browser launch, image publication, credential use, normal-CI
change, push, pull request, merge or deployment is part of this preparation.

## Manual qualification observations

The manual run at `9008591` checked out the pushed source without an injected
patch. All four browser fixtures passed, and the initial/final browser
inventories matched: 680 regular files, 15 internal file aliases and
1,315,663,977 bytes. Its bounded evidence artifact was uploaded, downloaded,
hash-matched and independently verified. The job took 209.305 seconds,
including a 10.772-second image pull. These are compatibility and timing
observations, not a passing canary or billed-cost comparison.

The final Git-based manifest check failed because the container workspace was
not recognized as a Git repository. The cause of that Git state is unproven.
The candidate now records exact hashes, sizes and modes of the same four
protected files before dependency installation and verifies them after the
fixtures. Reads are limited to 2 MiB per regular, nonsymlink source and a
4 KiB inventory; the record is created exclusively and cannot be replaced.
Both initial and final records appear in the job log. This check works without
Git metadata and leaves normal CI unchanged. It needs a new reviewed manual
run before it can establish final manifest equality. Normal-CI adoption and
the second-run comparison remain held.
