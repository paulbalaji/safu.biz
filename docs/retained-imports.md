# Retained public imports

This implementation adds shared schemas, a SQLite-backed archive, fixed global
admission and a read-only HTTP gateway. Production archive bindings are not
provisioned or activated. Source-job ingress and browser recovery remain separate
integration gates.

The first consumer is restoring imported public Safe proposals and their source
observations after browser loss or the ten-minute import job expires. An exact
chain/Safe/transaction-hash read will support the existing transaction URLs. A
capture/page read will restore a bounded queue/history snapshot. Neither read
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
Pages store hash references and their own source claims. An identical page retry
is read back without another write; changed bytes or claims at an existing page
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
page observations and deduplicated proposal records, rather than a single 8 MiB
value. Every individual value is below 1 MiB. The policy maximum is 123 records;
reads and writes use storage transactions so readers cannot observe a partially
updated index or capture. Expiry removes the index and all unreferenced records.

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
present only when the archive read binding exists; it is absent in production.

A `complete` capture is sealed against further writes. It means the finite import
finished, not that the Safe's history, pending proposals or chain coverage is
complete. Cancelled captures can still contain useful committed public evidence.

## Integration still required

1. Provision personal archive/admission bindings only after the remaining local
   consumer, security and resource-budget qualification gates pass. The actual
   classes and deterministic routing are exercised locally, without provisioning
   production resources.
2. After the source job publishes its normal page and built-in explanation, send
   that canonical source page to its reserved archive capture. Archive failure
   must not remove or delay the normal source-page result. Fence cancellation
   and stale job generations before archive admission and page publication.
3. Restore retained captures or exact proposals before requesting another Safe
   index import. Preserve local clear/removal fences, aliases and files. An
   archive miss or outage keeps the existing browser/file path available.
4. Carry restored approvals through the same cryptographic checks and fresh Safe
   inspection as ordinary imported activity. Check nonce, owners, threshold,
   transaction hash and runtime independently before signing or execution.
5. Only then add separately versioned, exact-hash-bound selector/ABI sidecars and
   finite enrichment alarms. They must not replace canonical proposal bytes,
   block source import, start network work from GET, or become authority.

There is no D1 database, global index, automatic ABI work or new production
resource in this slice. D1 should follow an actual cross-Safe query consumer, not
be a prerequisite for individual Safe pages or transaction links.

## Verification

Focused schema/controller tests cover canonical-hash refusal, immutable retry,
capture-local cursors, exact observation pagination, cancellation and late body
completion, fixed expiry, oversized/invalid bodies, source-state preservation at
quota exhaustion, admission refusal and controller reconstruction.

The local native fixture exercises the storage adapter under real workerd with
SQLite persistence. It stores more than 2 MiB across individually bounded records,
restarts the Worker twice, recovers exact small and 120 KiB calldata proposals
after a virtual eleven-minute gap, checks cancellation fencing, refuses reads at
the fixed seven-day expiry and runs expiry cleanup. Its admission and clock are
synthetic; it makes no provider, source-index or wallet request.

The object fixture separately uses both actual wrapper classes and real native
namespace calls across four process restarts. It proves deterministic identity
refusal, sixty-four fixed reservations, no quota release after interrupted cleanup
or lost acknowledgment, persisted backoff, and release of exactly one slot after
physical emptiness is acknowledged. Held-read controller regressions also prove
that aborted seal/cancel operations leave committed pages and generation intact.
These are local correctness checks; elapsed request time is not production CPU
qualification.

The storage adapter validates bounded field grammar and storage key/scope
consistency. Canonical proposal hashing and full candidate validation remain at
source admission and selected public page/transaction responses. Revalidating all
unrelated retained proposals and approval candidates on every operation caused
measured checksum/hash work which grew with the entire archive.

An owned local workerd/V8 profile with eighty distinct proposals, forty pages,
two nearly full 2 MiB captures and 123 SQLite records measured the calldata-heavy
final append at 331 ms before this change and 54 ms afterward. A separate fixture
with 20,400 distinct source-claimed approval owners measured 960 ms and 135 ms.
These are wall-clock measurements; sampled non-idle V8 time was similar. A final
page with two 128 KiB calldata proposals and 256 candidates each completed in
109 ms without profiling. Corruption tests still refuse selected altered signed
bytes, invalid candidate signatures/checksums and storage key/scope mismatches;
healthy neighboring exact evidence remains available. These local measurements
do not establish Cloudflare billed CPU or production acceptance at 250 ms.

```sh
pnpm --filter @safu/core build
pnpm --filter @safu/core exec vitest run src/retained-imports.test.ts
pnpm --filter @safu/service exec vitest run test/retained-imports.test.ts
pnpm exec tsx apps/service/test/retained-imports.worker-smoke.ts
```

Global admission, source-job/browser integration, worst-case production CPU and
provider budgets, CI, review, provisioning, deployment and live readback remain
separate gates. Local fixture wall-clock read timings are not Cloudflare CPU or
production performance measurements.
