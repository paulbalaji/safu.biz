# Native proposal and confirmation boundary

The native coordination module retains canonical proposals and individual EOA
confirmations in a dedicated transactional SQLite store. It is implemented and
locally tested; it has no HTTP route, Durable Object binding, production resource,
or activation. Existing retained import/publication archives remain separate.

`@safu/core/native-coordination` defines the strict versioned input and stored
record schemas. The service-owned `nativeCoordinationStore` uses the actual
Durable Object SQL/`transactionSync` subset. A test seam executes those statements
against real Node SQLite, including disk restart and rollback. This is local
SQLite evidence, not a Cloudflare runtime or storage billing qualification.

## Authority and exact bytes

A submission contains one canonical `safu.proposal.v1` and one owner signature.
It retains all ten Safe transaction fields, chain, Safe address, and recomputed
Safe transaction hash. Both CALL (0) and DELEGATECALL (1) are retained unchanged;
storage admission does not authorize either operation. Existing runtime/helper
and fresh execution checks still apply at the execution boundary.

Each write obtains a trusted fresh inspection through an injected service
capability. The caller cannot supply owners, chain observations, provider URLs,
or an authorization flag. Admission verifies chain, Safe, contract-derived hash,
current owner membership, supported Safe version, and an unconsumed nonce. A
queued nonce is accepted and labelled as queued. One 65-byte EOA confirmation is
verified using the existing core typed-data or Safe personal-sign recovery
policy. Unsigned proposals, delegates that are not current owners, contract
signatures, prevalidated signatures and unsupported encodings are refused.

Stored confirmations include bounded admission-time block, nonce, version and
quorum observations. Historical confirmations are evidence; removed owners are
not retroactively execution authority. No threshold, simulation, indexed state,
stored signature or coordinator response grants signing or execution authority.

## Atomicity, expiry and scope

A proposal identity is `(chainId, Safe, safeTxHash)`. Same-nonce competing hashes
are independent records. A synchronous transaction re-reads the current record
and merges one confirmation without losing concurrent owners. Exact active
retries return the original bytes and fixed expiry. A different valid signature
for an already retained owner conflicts rather than replacing prior evidence.

Expiry is seven days after first insertion and never renews. Expired retained
identities return 410. Cleanup removes at most 16 identities per transaction,
starting one day after expiry; canceled or failed batches roll back. There is no
scheduler in this module, so physical reclamation requires the future service
owner to call cleanup. Once cleanup removes an identity, the same signed payload
may be newly admitted with fresh owner/nonce observations and a new retention
window. This is finite idempotency, not perpetual replay prevention: existing
Safe transaction signatures carry no signed retention timestamp.

These initial limits apply to one physical store across its `(chainId, Safe)`
scopes. They are not account-wide or global reservations:

| Resource                               | Limit                                        |
| -------------------------------------- | -------------------------------------------- |
| Canonical calldata                     | Existing core 128 KiB                        |
| Parsed submission / stored record JSON | 1 MiB each                                   |
| Aggregate retained record JSON         | 8 MiB                                        |
| Proposals                              | 256 per store; 128 per Safe scope            |
| Safe scopes                            | 16 per store                                 |
| Confirmations                          | 256 per proposal; one EOA recovery per write |
| Active inspection transports           | 2 per store, no queue                        |
| Observation/write lifetime             | 10 seconds                                   |
| Metadata page                          | 100 rows                                     |
| Cleanup batch                          | 16 records                                   |

Canceled or timed-out inspection transports retain their admission slot until
actual settlement; late results cannot commit. JSON byte accounting excludes
SQLite indexes, pages and metadata, so physical database size can exceed 8 MiB.
The future HTTP boundary must also cap raw request bytes before parsing.

An authorized owner can fill all capacity, including across controlled Safes.
These caps bound one store's work and retained JSON, not public-write abuse or
fairness. Before activation the service needs explicit authenticated/rate/fair
admission ownership, body/concurrency limits, trusted bounded RPC inspection,
resource naming, cleanup scheduling and runtime qualification. No public write
endpoint should be activated using these quotas alone.

## Read and consumer contract

`get` returns one bounded canonical record. `list` returns metadata only, ordered
by exact uint256 nonce descending and identity ascending. It does not hydrate a
page of maximum-sized calldata. Its scope/filter/limit and revision cursor
refuses changed writes or membership after expiry. Coverage is explicitly
`retained-native-records`; it is not an exhaustive chain or Safe pending queue.

The standalone fixture runs the real pinned API Kit 4.2.0 `proposeTransaction`
and `confirmTransaction` methods. It captures their actual JSON serialization
through API Kit's injected browser fetch branch and translates the selected
write shapes in fixture code. SDK inputs use its declared safe numeric nonce; the
fixture converts that exact integer to the native decimal-string nonce. Native
REST inputs and ordering retain the full uint256 range. It also exercises a direct native Request/Response
consumer for submit, detail and metadata, then restarts disk SQLite. No socket,
provider request, credential, signing wallet or deployed HTTP service is used.
The fixture translation is not production compatibility code. API Kit accepts
responses without validating the full service contract; these write captures do
not establish drop-in Safe Transaction Service compatibility. Full pending
pagination, response schemas, history, delegates, contract signatures and API
activation remain separate gates.

Source format/transport references are the MIT-licensed
[API Kit 4.2 source at acdc766b](https://github.com/safe-global/safe-core-sdk/blob/acdc766b59d2799d9a87f82f0d3e76d1e6f3abe4/packages/api-kit/src/SafeApiKit.ts)
and its
[HTTP serializer](https://github.com/safe-global/safe-core-sdk/blob/acdc766b59d2799d9a87f82f0d3e76d1e6f3abe4/packages/api-kit/src/utils/httpRequests.ts).
The persistence interface follows Cloudflare's
[SQLite storage API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/).

## Local qualification

Use the repository's pinned Node and pnpm. Build core before service tests:

```sh
pnpm --filter @safu/core build
pnpm --filter @safu/core exec vitest run test/native-coordination.test.ts
pnpm --filter @safu/service exec vitest run test/native-coordination-store.test.ts test/native-coordination-limits.test.ts
```

For the standalone real-SDK fixture, create an isolated directory outside the
repository containing a private package with the exact dependency
`"@safe-global/api-kit": "4.2.0"`, then install there with the pinned pnpm. Keep its
lockfile outside this repository. Set its absolute directory and a fresh absolute
report path outside the repository:

```sh
SAFU_NATIVE_COORDINATION_API_KIT_DIR=/absolute/sdk-directory \
SAFU_NATIVE_COORDINATION_API_KIT_REPORT=/absolute/fresh-report.json \
pnpm exec tsx apps/service/test/native-coordination-api-kit.fixture.mjs
```

The fixture records SDK entry/lock hashes, eight injected requests, exact-field,
signature and restart assertions. It permits at most 12 requests and has a
20-second cooperative deadline. The ordinary quota tests optionally write a
fresh exclusive report with `SAFU_NATIVE_COORDINATION_LIMITS_REPORT`; measured
process CPU, wall time, JSON/physical bytes and SQL statements/returned rows do
not represent Worker CPU or Cloudflare billed reads/writes. Failed attempts must
remain distinct from the passing qualification.
