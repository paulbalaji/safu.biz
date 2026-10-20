# Retained public imports

This implementation adds shared schemas, a SQLite-backed archive, fixed global
admission, source-job retention and a read-only HTTP gateway. Cold transaction
links have a browser consumer. Production retained imports are active after the
finite remote qualification and live acceptance below. Ordinary builds declare
the archive and admission resources together; the generated-config guard refuses
missing identities, provider/resource drift and historical default-off artifacts.
Retained evidence never grants Safe authority.

The first consumer is restoring imported public Safe proposals and their source
observations after browser loss or the ten-minute import job expires. An exact
chain/Safe/transaction-hash read supports the existing transaction URLs. The
capture/page API also exposes bounded source snapshots; automatic whole-snapshot
restoration is a follow-up. Neither read
queries Safe Transaction Service, an RPC, a directory or an ABI provider.

## Records and identity

One archive belongs to one canonical chain ID and Safe address. The gateway must
select its object using `retainedImportObjectName`; callers cannot select an object
ID or another storage namespace.

A capture is one immutable import observation, identified by a fresh UUID. Source
pages retain their category, offset, retrieval time, counts, continuation, approval
candidates and reported execution fields. Continuation must start at offset zero
and follow the previous page's exact `nextOffset` within that same capture and
category. Pages from different captures are never joined into a source snapshot.

Every admitted proposal passes shared canonical validation, including recomputing
its Safe transaction hash. Canonical proposal bytes are stored once per hash.
Pages store hash references and their own source claims. A separate bounded
observation record identifies every capture/page/row which refers to a proposal;
it does not duplicate the proposal or approval payload. An identical page retry is
read back without another write; changed bytes or claims at an existing page
coordinate are rejected. Valid raw transaction fields remain unchanged.

The archive accepts the strict public-source import projection only. Aliases,
local drafts, uploaded approval files, arbitrary descriptions and provider URLs
have no ingress field. The literal source marker alone is not authentication:
only the trusted source job may call the internal write operations. Indexed
signatures, dates and execution claims remain unverified observations. The archive
cannot authorize signing or execution, and it does not establish that a queue is
complete or a transaction executed.

## Bounds and lifecycle

- At most two live captures per Safe, each with twenty pages, forty source rows
  and 2 MiB of normalized source-page bytes.
- At most eighty canonical proposals across those captures; 8 MiB total retained
  state per Safe. No earlier live capture is evicted to accept a new one.
- Requests and responses are bounded at 1 MiB. Exact-hash observation reads return
  two observations at a time with an explicit offset and continuation.
- Each capture has a fixed expiry, at most seven days after creation. Reads,
  retries, page appends, sealing and cancellation never extend it.
- A persisted alarm removes expired captures and proposal records which have no
  remaining live observation. Logical reads refuse expired records even if the
  alarm has not run. This is serving retention and active-record cleanup, not a
  promise about erasure from platform backups.

SQLite Durable Object values have a [2 MB key/value limit](https://developers.cloudflare.com/durable-objects/platform/limits/).
The adapter therefore stores a small index, separate capture metadata, immutable
page observations, deduplicated proposal records and proposal-to-observation
references, rather than a single 8 MiB value. Every individual value is below
1 MiB. The policy maximum is 203 values: one index, two captures, forty pages,
eighty proposals and eighty observation-reference records. The 8 MiB ledger counts
the exact UTF-8 JSON bytes of all stored values, including the complete index. It
does not claim to measure key bytes, SQLite overhead or billed platform storage.
Reads and writes use storage transactions so readers cannot observe a partially
updated index or capture. Expiry removes the index and all unreferenced records.

Mutation transactions read the bounded index and capture metadata, then load only
the proposal and observation records touched by the requested page. The index
stores each record's measured byte length and converges its own serialized byte
count before a write. Public page reads load only that page's proposals; exact-hash
reads load one proposal, its bounded observation references and only the selected
source pages. Alarm scheduling reads only the validated index and capture metadata,
while expiry loads observation references without reparsing unrelated pages or
proposals. Selected public responses still apply the complete shared proposal,
candidate and source schemas. Ingress computes the private page replay digest
through native WebCrypto from normalized UTF-8 JSON. Full canonical Safe transaction
validation and its EIP-712/Keccak hashes remain unchanged. Cancellation, current
expiry and capture generation are checked at the storage transaction's write
boundary. This record layout was selected before first production activation; no
old production records require migration.

The first isolated personal Cloudflare qualification completed source writes and
redeploy reads, but actual archive CPU peaked at 749 ms against the 250 ms target.
Its temporary preview and both namespaces were deleted. This failed performance
gate prompted the persistence changes above. A second run passed 232 seed, ten
redeploy and 41 expiry/physical-cleanup requests, but maximum-calldata appends still
peaked at 492 ms. Its preview and both namespaces were also deleted and read back
as absent. Native replay digests address that measured remaining work; local
timing improvements alone do not qualify the production runtime. The next actual
run observed every named critical operation, peaked at 211 ms and had no CPU-budget
failure. Its redeploy read campaign stopped on a fixture-clock regression: preview
routing served an older top-level version after a newer one had advanced the test
clock, correctly triggering the object's monotonic-clock refusal. Its preview and
both namespaces were deleted and read back as absent. With authenticated fixed
fixture phases, the complete campaign passed 232 seed, ten redeploy and 41
expiry/physical-cleanup requests, but maximum CPU was 350 ms. Its preview and both
namespaces were deleted and read back as absent. The measured cleanup path read
the full archive twice; reservation validation and deletion now share one atomic
read, preserving cancellation, exact reservation/expiry fences and the separate
physical-empty acknowledgment. Independent review, 66 focused tests and actual
namespace/restart acceptance passed. Exact byte accounting now avoids rebuilding
validated stored calldata, with independent UTF-8/native-JSON equivalence checks.
The next Cloudflare run again passed all 232/10/41 functional requests and physical
cleanup. Its 571 numeric CPU samples peaked at 279 ms, with two over-budget archive
invocations; three successful critical-operation samples were also missing.
Named coverage requires the actual successful HTTP 200 invocation, so a stale-write
409 cannot stand in for a successful append. The isolated preview and both namespaces
were deleted and verified absent. A later reviewed baseline profile completed all
347 requests with maximum CPU 215 ms. The separate metadata profile also completed
all 347 functional requests and cleanup, but fourteen invocations exceeded the
limit and the maximum reached 1,165 ms. That failed profile is the direct reason
for the targeted record layout above. A subsequent baseline completed all 347
requests and cleanup, but four of its 754 numeric observations exceeded 250 ms,
peaking at 355 ms in page writes and reads. Metadata was not attempted after that
failure. The second CPU correction consolidated canonical page validation while
preserving direct-caller refusal, immutable admission inputs and commit-time
abort/expiry fences. These historical failures remain failures; the fresh result
below does not replace them. The 250 ms limit is unchanged.
Product clocks remain platform time; native three-process
restart evidence is distinct from hot-object persistence across Cloudflare deploys.

Internal writes require a capture-specific capability in the Authorization header
and an expected generation. Seal and cancel advance that generation and stop
further page writes. Previously committed public observations remain readable
until expiry. Clearing a browser view or cancelling its source job must therefore
stop future work without pretending to globally erase another capture. Writer
capabilities and reservation IDs never appear in public read responses.

Capture creation requires global reservation confirmation and the archive's
deterministic object identity; a valid reservation cannot initialize a second
object. Missing bindings deny creation. The coordinator admits sixty-four Safes,
reserving the full 8 MiB allowance per Safe, or 512 MiB total. The coordinator
binds reservation ID, scope, byte allowance and expiry, fails closed, and never
releases reservations without confirmed physical cleanup. A lost cross-object
acknowledgment overcounts until a later successful cleanup acknowledgment. See
[global admission](retained-import-admission.md) for persisted backoff and bounds.

## Fresh remote qualification, 20 October 2026

The runtime built from source
`32b4a53913ac98b800c372a2d186db1a1c82cd95`
passed both fresh isolated personal Cloudflare campaigns. The canonical-page
correction shipped default-off in [PR #107](https://github.com/paulbalaji/safu.biz/pull/107).
An independently reviewed source-equivalence receipt bound the frozen runtime to
qualified release `753fac6db9b4fa67cb36a0abe5b641279d9fe9fc`: 64 source files matched
exactly; the only package-manifest difference added a quality-test command outside
the compiler graph. All 620 producer compiler identities, 35 shared-core files,
557 workload inputs, tool/license/config identities and emitted runtime bytes
matched. The workload was not recompiled to obtain that equality.

| Campaign                   | Product requests | Critical operations | Distinct normalized numeric records | Maximum observed CPU |  Limit | Persistence boundaries |
| -------------------------- | ---------------: | ------------------: | ----------------------------------: | -------------------: | -----: | ---------------------: |
| Baseline / maximum width   |              347 |                  21 |                                 754 |               150 ms | 250 ms |                      2 |
| Distributed owner metadata |              347 |                  21 |                                 754 |                58 ms | 250 ms |                      2 |

Each campaign preserved the 232 seed, ten restart-readback and 105 cleanup requests,
all existing refusal cases, three phase versions and the same namespaces across
two redeploy boundaries. The metadata-specific profile retained 80 unique
proposals and 10,640 approval-metadata records across 203 stored values; the
maximum-width profile retained its 128 KiB calldata and 256-candidate cases.
Every admitted numeric CPU observation stayed within 250 ms, including refusals.
The minimum remained 200 distinct normalized records, with both archive and
admission entrypoints, stable status/export snapshots, exact export digests and
no invalid, overflow or write-refusal records.

Both campaigns completed internal cleanup. Separate eight-GET readbacks confirmed
the preview, collector and three namespaces absent and parent routing restored.
Protected production before and after each campaign remained at the same routine
version, 250 ms CPU and standard usage, with private Alchemy and no archive or
publisher bindings. No production retained resource was activated.

These are observed finite campaigns, not a guarantee for every future workload.
Distinct normalized records do not prove unique invocations or lossless telemetry.
The original proofs retain those explicit limitations and the workload-level
`fullQualification: false`; their finite-workload, schema, cleanup and aggregate
result flags passed. Independent source, result and cleanup reviews are complete.
The subsequent live activation is recorded below. Durable configuration and its
release guard are committed together before ordinary releases resume.

## First live activation — 20 October 2026

A separately reviewed flag-enabled build of qualified main
`787c634ed929c77ed8e9693a00898d9e946b7ba0` activated Worker
`adb2492c-f34b-419b-b6be-30f6221aa459`. Its 233 runtime/asset files and enabled
configuration matched the reviewed durable-default candidate. Protected readback
confirmed 250 ms CPU, standard usage, private Alchemy, no publisher and preserved
job namespace identity. The personal Worker had no hosted build trigger or deploy
hook configured.

An ordinary import, with no special purpose, retained two pending proposals and
ten history rows in one complete capture. The selected pending page matched its
source bytes exactly. After the source job's natural ten-minute expiry, one
capability read returned an empty 404 and the private capability file was removed.
Fresh Chromium and WebKit sessions recovered the exact proposal and source
observation without another import job or wallet call. Each explicit Review added
one fresh proposal inspection. The owned browser process exited naturally and
its process group disappeared.

A same-source redeploy to Worker `4d2ded29-2e74-45e7-b227-d3c8ab4ce92c`
preserved all three namespace identities. Two public reads recovered the exact
capture response, page, canonical proposal and original observation. Independent
source and live-result reviews were separate from these executions. The initial
acceptance helper's expected-empty-list assumption failed before any job POST;
its corrected canonical-empty-archive handling and the explicit empty-expiry
response handling were separately reviewed. That failed epoch remains recorded.

This proves the finite live recovery and persistence path. It does not establish
complete indexing, permanent retention, historical effects, physical-wallet
acceptance, public-chain execution or an independently reconstructible onchain
publication service. Default configuration/guard integration and exact-main
checks remain release gates before ordinary deployments resume.

## Controller operations

These are internal controller paths; they are not production HTTP routes.

| Operation | Path                                                   | Meaning                                                                             |
| --------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| POST      | `/internal/captures`                                   | Start a reserved capture; scope, ID, write capability, reservation and fixed expiry |
| POST      | `/internal/captures/:id/pages`                         | Append `{ generation, page }` with the write capability                             |
| POST      | `/internal/captures/:id/seal`                          | Stop writes and mark the finite capture complete                                    |
| POST      | `/internal/captures/:id/cancel`                        | Stop writes while retaining already published observations                          |
| GET       | `/captures?chainId=…&safe=…`                           | List bounded live capture descriptors                                               |
| GET       | `/captures/:id?chainId=…&safe=…`                       | Read one descriptor                                                                 |
| GET       | `/captures/:id?chainId=…&safe=…&kind=pending&offset=0` | Read exactly one immutable source page                                              |
| GET       | `/transactions/:hash?chainId=…&safe=…&offset=0`        | Recover canonical bytes and capture-local source observations                       |

The public gateway mounts only the GET paths, prefixed with
`/api/retained-imports`. It selects the deterministic archive for a configured
chain and canonical Safe address, rejects unknown/duplicate query keys, and
validates the returned scope, capture, page, hash and observation offset. Canonical
proposal hashes are rechecked before returning evidence. Responses and their
streams are bounded at 1 MiB and cancelled on timeout. No upstream error body,
writer capability or arbitrary path is forwarded. Reads do not start import,
provider, ABI or cleanup work. `X-Safu-Retained-Imports: 1` on `/api/chains` is
present only when the archive read binding exists; it is absent from the currently
deployed production app.

Only ordinary full-import jobs (no explicit purpose) create an optional retention
cursor. Automatic pending-page-zero refreshes and incoming-transfer jobs remain
private, short-lived source observations and never reserve a seven-day capture
slot. Frequent refreshes therefore leave the Safe's two retained-capture slots
available for full imports. The two-capture cap and fixed expiry remain unchanged;
there is no eviction or extension to accommodate another import.

Controller tests cover a full import, multiple automatic refreshes, a later full
import and refusal of a third retained full capture while its normal source job
still succeeds. Absent, refused and timed-out retention leave source results
unchanged. Full-import cancellation retains committed public pages and fences a
held seal; deleting an ephemeral refresh only clears its private page. Browser
cold recovery can still read an existing single pending observation without
inventing history or automatically starting a source job. These local controls do
not activate the held backend.

A `complete` capture is sealed against further writes. It means the finite import
finished, not that the Safe's history, pending proposals or chain coverage is
complete. Cancelled captures can still contain useful committed public evidence.

## Source jobs and cold links

The source job commits its normal page, structural explanation and next alarm
before waking one coalesced background archive sink. Its private capability and
checkpoint stay inside the existing reserved job overhead, outside strict V1
responses. A job containing no canonical proposal consumes no capture slot.
Missing bindings, quota refusal and a five-second sink deadline leave source
pages and completion/reason unchanged. Immutable replay resumes the first
unacknowledged page; cancellation and exact generation/cursor comparisons reject
stale work. Completed/stopped jobs with unfinished retention persist a recovery
alarm within five seconds, bounded by source expiry, so a crash after the final
source-page commit does not strand the cursor until deletion. GET does not wake
or extend either job or capture.

When the read capability is advertised, a cold transaction URL tries the exact
archive hash before automatic index work. The browser validates canonical bytes,
scope, hash, observation offset and expiry, then shows compact decoded meaning.
It keeps the first two observations separate in tab memory, discloses partial
coverage and a continuation, and does not fabricate or persist source pages.
Automatic whole-snapshot restoration and observation pagination are not included.

Review remains explicit: candidate EOA signatures are recovered locally and
deduplicated, followed by ordinary fresh Safe inspection and admission checks.
Source claims cannot establish current owners, nonce, threshold or execution.
Public links create no bookmarks, aliases or wallet requests. Clear/removal,
generation/scope-epoch changes, queued native storage locks, navigation and hidden
visibility fence old reads and review results. An unavailable archive leaves the
existing source-import and file paths available.

## Remaining activation and enrichment gates

1. Complete local source/runtime qualification, independent review and required
   PR checks before merging. This does not establish billed Cloudflare CPU.
2. Merge the reviewed source, pass exact-main checks and bind the remote campaign
   to its exact merged-main source/compiler receipt. This explicit ordering fixes
   the receipt/merge dependency. Repository CI has no production deployment step.
3. Qualify both fresh personal Cloudflare profiles in isolated previews against
   that receipt. Each must complete all 347 product requests (232 seed, ten restart
   readbacks and 105 cleanup), all 21 successful critical operations, two restarts,
   finite storage and physical cleanup. Collect at least 200 distinct numeric CPU
   observations per profile; every observation, including refused requests, must
   stay within 250 ms. Preserve every request, byte, storage and deadline cap.
   Independently confirm preview/collector resources deleted and existing
   production routing and behavior unchanged after each campaign. Those readbacks
   precede activation; they are not activated-runtime acceptance.
4. Declare all three qualified resources together and validate the exact generated
   production config after build/cache restoration and before prebuilt deployment.
   The first activation used the separately reviewed flag-enabled build while
   ordinary deployments were frozen. Following independent live acceptance, merge
   the durable default and guard together, prove the default config equals the
   active resource set, and then resume ordinary releases. An unset variable must
   never hide retained evidence. Rollback must preserve namespace identities and
   data. Check hosted build/deploy integrations as well as repository workflows.
5. Add separately versioned, exact-hash-bound selector/ABI sidecars and finite
   enrichment alarms. They must not replace canonical proposal bytes, block
   source import, start network work from GET, or become authority.

This slice adds no D1 database, global index or automatic ABI work. Archive and
admission resources use the qualified bounded production configuration.
D1 should follow an
actual cross-Safe query consumer, rather than be a prerequisite for individual
Safe pages or transaction links.

## Verification

Focused schema/controller tests cover canonical-hash refusal, immutable retry,
capture-local cursors, exact observation pagination, cancellation and late body
completion, fixed expiry, oversized/invalid bodies, source-state preservation at
quota exhaustion, admission refusal and controller reconstruction.

The prior local native fixture exercised the preceding storage adapter under real
workerd with SQLite persistence. It stores more than 2 MiB across individually
bounded records,
restarts the Worker twice, recovers exact small and 120 KiB calldata proposals
after a virtual eleven-minute gap, checks cancellation fencing, refuses reads at
the fixed seven-day expiry and runs expiry cleanup. Its admission and clock are
synthetic; it makes no provider, source-index or wallet request. The new record
layout has separate fresh qualification: both maximum-calldata and distributed
metadata workloads passed 347 local workerd/SQLite requests, all 21 critical
operations, two persistent restarts and zero remaining physical storage. Both
interruption campaigns also proved process, port and state cleanup. Independent
review confirmed the exact producer and workload inputs. This is local runtime
evidence for the changed adapter, not Cloudflare billed CPU, remote orchestration,
merged-main equivalence or activation. The later remote result above separately
establishes exact-source equivalence and the finite CPU campaigns; activation
and subsequent live retained-recovery acceptance are recorded above.

The object fixture uses the actual source-job constructor, background lifetime,
archive/admission classes and real namespace calls across six process restarts.
It proves deterministic identity
refusal, sixty-four fixed reservations, no quota release after interrupted cleanup
or lost acknowledgment, persisted backoff, and release of exactly one slot after
physical emptiness is acknowledged. A held archive write does not delay later
source pages or their explanations. After job expiry, the public gateway restores
the exact proposal and separate source observations without another source read.
A hard process kill after final source completion resumes the same unfinished
cursor through the native persisted alarm and seals it without source refetching.
Held-read controller regressions also prove
that aborted seal/cancel operations leave committed pages and generation intact.
These are local correctness checks; elapsed request time is not production CPU
qualification.

The storage adapter validates bounded field grammar and storage key/scope
consistency. Canonical proposal hashing and full candidate validation remain at
source admission and selected public page/transaction responses. Revalidating all
unrelated retained proposals and approval candidates on every operation caused
measured checksum/hash work which grew with the entire archive.

Historical workerd/V8 profiles of the preceding whole-graph adapter used 123 values
and measured the calldata-heavy final append at 331 ms before its earlier
optimization and 54 ms afterward. A separate fixture with 20,400 distinct
source-claimed approval owners measured 960 ms and 135 ms. Those historical
measurements do not describe the current layout.

For the new layout, a Node in-memory profile reuses the exact frozen public workload
generator. The distinct-owner metadata shape stores 80 proposals, 40 pages,
10,640 candidate records, 10,640 metadata records and all 203 values. Its list,
selected-page and exact-transaction paths read at most three, six and six values.
The maximum-width shape retains the 128 KiB calldata and
256-candidate/metadata late rows and reads at most three, six and seven values.
Corruption tests still refuse selected altered
signed bytes, invalid candidate signatures/checksums, byte-ledger drift and storage
key/scope/reference mismatches; healthy neighboring exact evidence remains
available. These Node wall-clock measurements do not establish workerd behavior,
Cloudflare billed CPU or production acceptance at 250 ms.

```sh
pnpm --filter @safu/core build
pnpm --filter @safu/core exec vitest run src/retained-imports.test.ts
pnpm --filter @safu/service exec vitest run test/retained-imports.test.ts
pnpm exec tsx apps/service/test/retained-imports.worker-smoke.ts
```

Global admission, source-job/browser integration, worst-case production CPU and
provider budgets, CI, review, deployment/activation and live readback remain
separate gates. Local fixture wall-clock read timings are not Cloudflare CPU or
production performance measurements.

Browser acceptance uses `pnpm app:retained-imports`. Its 44 cases cover both
Chromium and WebKit, cold links, explicit recovery, unavailable and expired
evidence, cancellation and generation/lock races. Opening raw source and Review
evidence preserves complete hashes and signatures without extra API calls or
page overflow at 320px and 390px. Combined controls prove existing exact local
evidence suppresses archive reads, a native peer same-hash replacement wins with
its current source metadata, and Safe switching aborts/fences a held lookup.
These are controlled fixtures, not a live
archive activation.
