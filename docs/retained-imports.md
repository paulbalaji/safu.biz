# Retained public imports

This implementation adds an isolated archive controller, shared schemas and a
SQLite-backed Durable Object storage adapter. It is not mounted by the production
Worker, provisioned, connected to import jobs, or used by the browser yet.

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

Capture creation also requires an injected global reservation confirmation. The
default implementation denies it. The proposed ceiling is sixty-four Safes,
reserving the full 8 MiB allowance per Safe, or 512 MiB total. This slice does not
implement that coordinator or claim a global quota is provisioned. The coordinator
must bind reservation ID, scope, byte allowance and expiry, fail closed, and avoid
releasing reservations for data whose cleanup has not been confirmed. A lost
cross-object acknowledgment must overcount rather than permit unaccounted data.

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

A `complete` capture is sealed against further writes. It means the finite import
finished, not that the Safe's history, pending proposals or chain coverage is
complete. Cancelled captures can still contain useful committed public evidence.

## Integration still required

1. Wire a personal SQLite Durable Object class, deterministic scope routing and
   the fixed global storage admission coordinator. The class must delegate its
   `alarm()` handler to the controller. Public gateway routes must whitelist only
   the GET operations and configured chains; never forward internal writes.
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
