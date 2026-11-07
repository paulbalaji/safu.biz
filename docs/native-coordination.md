# Native proposal and confirmation boundary

The native coordination module retains canonical proposals and individual EOA
confirmations in a dedicated transactional SQLite store. It is implemented and
locally tested. A default-disabled native HTTP/controller and Durable Object wrapper
now implement a configured-consumer profile. No binding, production resource,
configuration activation or deployed native endpoint has been created. Existing retained import/publication archives remain separate.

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
scheduler in the domain store itself. The default-disabled service wrapper owns
bounded cleanup alarms; deactivation must retain its binding and class identity. Once cleanup removes an identity, the same signed payload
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
The native HTTP boundary caps actual streamed bytes before JSON parsing.

An authorized owner can fill all capacity, including across controlled Safes.
These caps bound one store's work and retained JSON, not public-write abuse or
fairness. The default-disabled service implements authenticated admission,
body/concurrency limits, trusted bounded RPC inspection, fixed resource identity
and cleanup alarms. Configuration, maximum-workload/cost qualification and
activation review remain required. No public write endpoint should be activated
using these quotas alone.

## Read and consumer contract

`get` returns one bounded canonical record. `list` returns metadata only, ordered
by exact uint256 nonce descending and identity ascending. It does not hydrate a
page of maximum-sized calldata. Its scope/filter/limit and revision cursor
refuses changed writes or membership after expiry. Coverage is explicitly
`retained-native-records`; it is not an exhaustive chain or Safe pending queue.

The experimental `safu native-list` command consumes this existing metadata API
on an explicit owned loopback URL. It accepts `--chain-id`, `--safe`,
`--native-url`, `--native-token-env`, optional `--nonce-gte` (default zero),
`--limit` (default 20, maximum 100), and an explicit `--cursor-file`. It reads one
page only, with a ten-second response deadline and 64 KiB response cap. Continuation
files are limited to 2 KiB, reject symlinks and use a bounded same-file-descriptor
read with before/after identity checks. Invalid scope, schema, ordering,
expiry metadata, cursor progress or response status refuses; no retry or implicit
next page occurs. HTTP409 requires an explicit new list without the stale cursor.
Output retains the shared metadata schema and coverage marker.
It does not infer unexecuted/pending state or suggest/reserve a nonce. An
admission-time confirmation count is not a fresh owner/quorum check. The existing
SDK pending and next-nonce501 boundary and production-off gates stay unchanged.

The experimental `safu native-get` command reconciles one complete retained record
from the existing native detail endpoint. It requires `--chain-id`, `--safe`,
`--safe-tx-hash`, `--native-url` and `--native-token-env`, makes one owned-loopback
GET with a ten-second operation signal and 1 MiB body cap, and emits compact JSON
plus a newline. Status, JSON/no-store headers, requested identity and the shared
strict record schema must all match. Redirects, retries, implicit pages, RPC and
signing-key access are absent; `SAFU_PRIVATE_KEY` is not accepted as its token
environment variable. Existing native-list/reference body caps are unchanged.
A GET can charge the existing read-rate ledger or repair an absent cleanup alarm;
these bookkeeping operations do not renew canonical record retention.

Unknown record/proposal/transaction/confirmation/observation fields are refused.
Shared Core recomputes the full proposal digest and checks fixed seven-day TTL,
unique historical owner entries and admission timestamp/nonce-relation metadata.
The stored signature schema checks 65-byte hex shape and normalizes hex casing;
it does not independently recover each historical signer or prove a current
owner, quorum, signing method or execution outcome. An attached reference remains
only a reference. No current pending/executed classification is synthesized.

This read helps inspect a possibly committed canonical identity before an explicit
retry; a failed GET or expired/missing record cannot prove a preceding POST never
committed. No retention window is renewed. Native coordination, owner API and
publishers remain disabled in production. Thirty-five focused tests passed,
including actual CLI/HTTP refusal and redirect cases. A separate owned
Worker/SQLite run passed three full-record CLI reads across real owner removal
and restart, with exact SQL equality and zero additional RPCs. The original list
and pagination profiles also passed. See the
[owned qualification](native-owned-chain-qualification.md#owned-native-get-complete-record-qualification)
for measured counts and limits; CI and release delivery remain separate gates.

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

## Configured native HTTP profile (disabled)

An additional default-off [owner-write compatibility profile](safe-transaction-service-compatibility.md#experimental-owner-write-profile)
maps a bounded API Kit 4.2 submission/confirmation subset onto this same store.
It requires a chain-and-Safe-bound base and a separate optional owner-API flag.
It supplies no compatible indexed reads or nonce helper. Local unmodified SDK
transport through the actual Worker/SQLite passed with synthetic RPC, retained
restart, explicit retry and refusal controls. This is local consumer evidence;
protected CI, release and activation gates remain separate. Production native
coordination and the compatibility profile remain disabled.

The route prefix is
`/api/native/v1/chains/:chainId/safes/:safe/proposals`. One configured operator
consumer can submit and confirm canonical proposals, then read individual records
and metadata. This is separate from the public browser application and hosted
Safe import APIs. No credential belongs in browser assets or transaction files.

| Method/path                 | Contract                                                                       |
| --------------------------- | ------------------------------------------------------------------------------ |
| POST prefix                 | Existing strict `safu.native-submit.v1`; 201 new identity, 200 retry/merge     |
| POST `/:hash/confirmations` | Existing strict `safu.native-confirm.v1`; body scope/hash must match route     |
| GET `/:hash`                | One canonical retained record; no RPC                                          |
| GET prefix                  | Metadata only; `nonceGte`, `limit` (1–100), optional URL-encoded JSON `cursor` |

The metadata cursor is the shared strict continuation object, not a URL or an
access credential. Unknown/repeated query keys, noncanonical numeric filters,
unsupported methods and unknown paths are refused. Route scope is normalized and
must be explicitly allowlisted before forwarding. Writes preserve all signed
fields, including the full native uint256 nonce range. Detail/write responses are
bounded to the record limit plus at most 4 KiB of envelope; metadata is capped at
64 KiB. Clients validate `nativeCoordinationWriteSchema`,
`nativeCoordinationRecordSchema` or `nativeCoordinationListSchema` from the core
subpath and independently compare their requested identity.

All of these server gates are required together:

- Exact `SAFU_NATIVE_COORDINATION_ENABLED="1"`.
- `NATIVE_COORDINATION` namespace binding; every scope uses the single fixed object
  name `native-coordination-v1`. Caller data never chooses another store.
- `SAFU_NATIVE_COORDINATION_SCOPES_JSON`: at most 4 KiB and sixteen distinct,
  nonzero normalized `(chainId, safe)` pairs.
- A separate `NATIVE_COORDINATION_API_KEY`: exactly 32 random bytes represented as
  43 canonical unpadded base64url characters, provisioned as a server secret.

The default configuration provides none of those native bindings or resources;
this source change does not provision a secret or namespace. Disabled flags return
JSON 404. Incomplete/malformed enabled configuration returns 503. One bounded
`Authorization: Bearer <key>` header is required on reads and writes. Missing,
wrong, comma-joined or malformed credentials return the same sanitized 401 before
body consumption, SQL or RPC; unauthorized scopes return 403. Credentials are
rechecked inside the fixed-identity object. The Worker strips caller control
headers and generates the internal deadline. A binding call to another object ID
is refused before store initialization. No CORS wildcard, cookie session,
query-string credential, public cleanup/reset route or signing authority is added.

The actual runtime uses Cloudflare's timing-safe comparison primitive. Local
workerd qualification observed that primitive and exercised authentication; this
is not a constant-time benchmark. Node consumer tests inject Node's comparator.
The local client-disconnect control did not observe either Worker or object
request-signal cancellation, so disconnect propagation is not established. Errors contain
fixed codes/messages, never provider details, signatures, key material or raw
exception messages. Admission validation has a typed error that retains the
original cause for domain callers; only the HTTP boundary maps it to a fixed 422.
Storage faults remain unavailable responses, not invalid-signature claims.

The existing isolate-local `withRead` guard still bounds forwarding. A persistent
single-row object ledger additionally allows thirty authorized profile attempts
per fixed sixty-second window across all scopes, including refused input. It
survives object/controller restart; a backward clock fails closed. Two native work
handlers run without an application queue. Abandoned body work retains its slot
until actual settlement, and the domain store separately retains its two raw
inspection slots until provider settlement. Neither limit is a deployment-wide
provider quota. One consumer can exhaust its own profile; this does not implement
multiuser fairness or independent read-only roles.

A generated ten-second deadline covers forwarding, body, inspection, validation
and commit. The native five-second body-phase waiter returns `400/body_timeout`
independently of raw stream cancellation settlement. Actual local qualification
observed the internal gateway-to-object response and complete error body at about
five seconds; the external held-upload complete-response gate still failed. The raw action retains its
permit until the shared body reader settles; a late body cannot pass the native
abort guard into admission or RPC. The phase timer ends before inspection starts.
Authorized content-type and declared-size refusals now request cancellation of
their untouched body. The fixed 415/413 response does not await that cancellation,
but its raw action retains the existing work permit until the original promise
settles, including rejection. This is native-controller ownership, not a change
to shared-reader, gateway authentication or public-ingress policy.
The shared body reader and its 1 MiB cap remain unchanged; requesting cancellation
does not prove the underlying source has stopped. RPC uses the shared configured-chain transport: server-selected
URLs, five-second transport timeout, no retries/redirect following, read-only
method list and 1 MiB response limit. Core inspection pins Safe fields and the
contract transaction hash to one fetched block. No HTTP self-call or second
provider stack was added. Existing public routes and their `AppOptions` injection
continue to use the same extracted default transport and body reader.

The native inspection owner tracks all started chain-ID, block-number and contract
read promises. A failed parallel field read drains its siblings before the store
releases its raw inspection slot. Deadline responses remain prompt while that raw
owner waits; an aborted owner starts no later method. This native-only drain does
not change ordinary public API or shared core read behavior. Noncooperative sibling
transports retain occupancy until they actually settle.

Canonical SQL commit and asynchronous alarm scheduling are separate operations.
After a successful commit the object ensures a daily cleanup alarm; concurrent
repair does not move an existing earlier alarm later. When the object knows it
committed, a subsequent alarm/delivery failure returns `native_commit_uncertain`
(503, or 504 if canceled/timed out). The outer Worker cannot always know whether
commit occurred: every POST 5xx or network loss may have committed, including a
generic outer timeout or response-read failure. Retry the exact same canonical
identity; never infer absence from the error. An existing identity returns the
original nonrenewed record and repairs a missing alarm. Authorized re-entry of a
nonempty store also repairs a missing alarm. Empty validation/refusal/cancellation
before commit schedules no alarm. A rejected attempt still consumes the profile
attempt budget; it does not grant a new retention window.

Only the fixed object owns cleanup. An alarm deletes at most sixteen expired
identities; it schedules no sooner than a minute for a backlog and at most daily
otherwise, or removes its alarm when empty. It performs no RPC or credential check.
Future HTTP deactivation must retain the namespace binding/class identity so that
alarms can continue even with the API flag off or credential rotated. Deactivation
does not erase tables, reset quotas or renew expiry. SQL/alarm atomicity is not
claimed. Local restart, nonrenewal and cleanup with the API disabled and credential
removed passed; arbitrary post-commit delivery/alarm failures and production
lifecycle remain separate proof obligations.

Stage 1 deliberately has no API Kit/STS compatibility route. The earlier real-SDK
fixture remains selected injected serialization evidence. A later write profile
must handle signature-only confirmations with the existing Safe EOA policy,
including personal-sign bytes, without duplicating recovery. Pending/history,
next-nonce, delegates and complete STS response schemas remain separate gates.

## Local qualification

Use the repository's pinned Node and pnpm. Build core before service tests:

```sh
pnpm --filter @safu/core build
pnpm --filter @safu/core exec vitest run test/native-coordination.test.ts
pnpm --filter @safu/service exec vitest run test/native-coordination-store.test.ts test/native-coordination-limits.test.ts test/native-coordination-http.test.ts
```

The real-SDK fixture uses the workspace test dependency pinned to
`@safe-global/api-kit` 4.2.0 in `apps/service/package.json`. Install the repository
with `pnpm install --frozen-lockfile`; build core as above. Supply fresh absolute
report paths outside the repository:

```sh
SAFU_NATIVE_COORDINATION_API_KIT_REPORT=/absolute/fresh-default-report.json \
pnpm exec tsx apps/service/test/native-coordination-api-kit.fixture.mjs

SAFU_NATIVE_COORDINATION_API_KIT_SAFE_SCOPE=1 \
SAFU_NATIVE_COORDINATION_API_KIT_REPORT=/absolute/fresh-safe-scope-report.json \
pnpm exec tsx apps/service/test/native-coordination-api-kit.fixture.mjs
```

The fixture resolves the actual installed package export, requires the exact
4.2.0 ESM entry, and records its entry/types hashes and the repository's frozen
lockfile digest as `workspaceLock`. There is no standalone SDK-directory input
or alternate SDK lookup.

The original profile requires 31 authenticated requests plus one missing-key
request, seven inspections and no backend work for the unauthorized request.
The configured-Safe profile makes exactly four transport requests: SDK proposal
creation under Safe A, a native Safe A read, SDK hash-only confirmation under
configured Safe B refused with structured 404 before inspection, then another
native Safe A read to verify the original record and confirmations.
Four bounded direct SQLite postcondition reads are reported separately from
transport requests and controller SQL counters. Both profiles retain the
32-request outer cap and 20-second cooperative deadline, use only injected
in-process transport and real SQLite, and make no public network calls.

These commands qualify the SDK serializer and controller compatibility seam;
they do not activate native coordination or establish public Worker readiness.
The ordinary quota tests optionally write a fresh exclusive report with
`SAFU_NATIVE_COORDINATION_LIMITS_REPORT`; measured process CPU, wall time,
JSON/physical bytes and SQL statements/returned rows do not represent Worker
CPU or Cloudflare billed reads/writes. Preserve failures separately from passing
qualification.

The actual local runtime fixture is a separate, serialized qualification. Its
original default mode keeps the external held-upload response oracle:

```sh
pnpm exec tsx apps/service/test/native-coordination.worker-smoke.ts
```

Two preserved default-mode runs failed before restart: the original body control
returned an overall timeout, and the corrected body waiter still exceeded the
external complete-response watchdog. The strict external `400/body_timeout`
response-completion gate at 4.5–7.5 seconds remains failed. Separate controls
observed immediate fixed 400 and 503 responses return from the fixture Worker in
6 ms but reach the external client only after its upload ended. The exact local
transport component responsible is unproven; this is not production ingress proof.

The explicitly selected internal mode keeps the same authentication, validation,
shared deadline, physical inspection ownership, restart and cleanup controls. Only
its body oracle uses a held synthetic stream inside workerd, passed through the
actual gateway and object, and awaits the complete response body:

```sh
pnpm exec tsx apps/service/test/native-coordination.worker-smoke.ts --internal-body-qualification
```

On 2026-10-21 this mode passed in 29.078 seconds with three contained Wrangler
starts, natural exit, no escalation and no remaining owned process group. It made
38 loopback fixture requests, 12 readiness probes and 35 synthetic read-only RPCs
with 5,995 request bytes. The internal 81-byte `400/body_timeout` response and full
text completed in 5.007 seconds. The actual raw body pipe settled, a following
metadata request succeeded, and canonical record, alarm and RPC count stayed
unchanged across the body control. Restart retained the exact record and original
expiry; API-disabled, credential-removed cleanup left no records or alarm and made
no RPCs. Source, compiled core and tool snapshots stayed unchanged.

The same run passed auth-first empty storage, fixed identity refusal, canonical
owner merging, the shared ten-second deadline and divergent parallel-read slot
retention. Client disconnect did not propagate to the Worker or object request
signals; the held RPCs closed around five seconds under their transport timeout.
This is local workerd/SQLite evidence. It does not pass the original external
upload gate, demonstrate cancellation of arbitrary providers, or establish
production behavior. There is no automatic fallback between modes. Failed runs
and diagnostic evidence remain preserved separately outside Git.

A separate explicit maximum-admission mode exercises 128 KiB of canonical calldata
and 256 fresh synthetic Safe owners through the actual gateway/object:

```sh
pnpm exec tsx apps/service/test/native-coordination.worker-smoke.ts --maximum-admission
```

On 2026-10-21 one local run passed in 1.672 seconds with natural exit, no escalation,
no remaining owned process group and unchanged source/core/tool snapshots. It
performed three inspected writes and two ordinary reads, retaining one proposal
and two confirmations. Complete-response wall times and wire bytes were:

| Operation   | Wall time | Request bytes | Response bytes | RPC calls |
| ----------- | --------- | ------------- | -------------- | --------- |
| Submit      | 104 ms    | 262,894       | 263,332        | 7         |
| Confirm     | 73 ms     | 419           | 263,713        | 7         |
| Detail      | 21 ms     | 0             | 263,509        | 0         |
| Metadata    | 3 ms      | 0             | 399            | 0         |
| Exact retry | 68 ms     | 262,894       | 263,714        | 7         |

The full campaign made seven loopback fixture requests, four readiness probes
and 21 RPCs: 790,859 request bytes and 51,515 response bytes. Peak observed RPC
occupancy was one; this does not measure a maximum concurrent workload. The
retained canonical JSON was 263,509 bytes, and native SQLite `databaseSize` grew
from 8,192 to 307,200 bytes. Exact retry preserved the full record and original
expiry. A cleanup alarm was scheduled. The mode alone uses a measured 262,997-byte
fixture RPC packet cap to carry maximum calldata; product payload, CPU, rate,
concurrency and storage limits are unchanged.

These are one local sample's full-response times, including local synthetic RPC
and response parsing. They do not measure 256 retained confirmations, a full
8 MiB/256-record store, a 100-row metadata page, or billed Worker CPU. The
maximum-admission mode does not replace either body qualification mode.

Additional local Node/SQLite qualification fills 256 records across two Safes,
including thirty maximum-calldata records and one 256-confirmation record. It
accounts for 8,206,307 JSON bytes (97.83% of the 8 MiB quota) and 8,912,896 physical
SQLite bytes. Dense detail and 100-row metadata responses are 356,693 and 16,166
bytes. Exact retry and valid new-record/new-owner refusals preserve canonical rows;
expiry/tombstone and sixteen cleanup batches of sixteen preserve their existing
boundaries. The six-case suite passed locally in 12.59 seconds with its unchanged
20-second case timeout. These are direct store tests, not 511 HTTP writes through
the persistent thirty-attempt/minute limiter. Linux timeout headroom, full-state
Worker latency and billed cost remain separate gates.

The initial Linux PR run exceeded that 20-second timeout. One unchanged-case
Node worker CPU profile passed locally in 9.222 seconds; canonical hashing was
the dominant sampled cost. A narrow core change removes the duplicate hash
between native admission and single-owner recovery. Unknown proposals, fresh
inspection, supported EOA encoding, current/exact owner and cancellation still
validate; public bulk validation and all three storage-validation boundaries are
unchanged. Negative controls observe two hashes in the original admission and
one in the candidate. The same unchanged case passes locally, but comparison with
the profiled baseline is unmatched and fresh Linux CI remains required. No test
timeout, product quota or service deadline was increased.

The single-hash candidate also exceeded the unchanged Linux case deadline.
Fixed-source Depot allocation samples then retained all six uncached workspace
test tasks: default overlap failed at 20.359 seconds, one workspace passed at
9.036 seconds, and a separate two-workspace sample passed at 9.585 seconds.
Full-test wall times were 61.941, 100.561 and 74.487 seconds respectively; the
failed baseline did not finish every capacity-case assertion. CI selects two
concurrent workspace tasks, preserving every test, deadline and required check.
This is a bounded allocation tradeoff under observed two-CPU visibility, not
proof of timeout causality, billing or general headroom; fresh required CI
remains necessary. See [the allocation evidence](ci.md).

A separate local normal-Miniflare external-HTTP run passed in 32.696 seconds.
Four one-byte unfinished uploads received complete 400 responses before the
7.8-second client end command: immediate control responses in about 0.8–0.9 ms,
and native `body_timeout` responses in about 5.012 seconds. Raw native body pipes
settled around five seconds. Fourteen fixture/readiness requests sent four upload
bytes and made zero outbound calls; records, alarms and canonical metadata stayed
empty. Source/output/tool snapshots stayed unchanged and the Node owner exited
naturally. SDK disposal explicitly terminated its owned workerd; this is not a
natural workerd-exit claim. Response completion preceded socket close, which itself
preceded the client end command; sockets were not held open for the entire period.
This public-SDK listener/direct-socket qualification does not pass the preserved
Wrangler-front-door failure or demonstrate disconnect propagation, production
transport behavior, CPU enforcement or billing.

A separate ordinary-Miniflare Worker external-HTTP campaign completed eighteen
real rate windows in 1,026.879 seconds. It used one persistent SQLite object,
ordinary gateway/DO admission and synthetic block-pinned RPC, with no clock
offset, rate reset, SQL seeding or limiter bypass. Across two Safes, 511 accepted
writes retained 256 records, thirty maximum-calldata records and one record with
256 confirmations. Accounted JSON occupied 8,214,999 bytes (97.9% of 8 MiB);
physical database size was 8,552,448 bytes. A read-only checkpoint observed the
shared persistent rate ledger at thirty after both Safes had been accessed;
the outer gateway refused request 31. This does not independently exercise a
31st request at the inner DO limiter.

The complete campaign made 529 native requests, 22 read-only checkpoints, two
readiness probes and 3,598 synthetic RPCs. All fixture/readiness responses totalled 89,159,098
bytes; RPC request/response bytes were 76,016,148/8,834,036, with peak RPC occupancy
one. The last dense confirmation completed in 68 ms with a 359,978-byte response;
dense detail took 21–26 ms for 359,775 bytes, and 100-row metadata took 2–3 ms for
17,176–17,178 bytes. These are full-response local samples, not a latency
percentile or maximum-concurrency benchmark.

Ordered 100+28 metadata pages per Safe, exact retry and valid new-record/new-owner
refusals preserved canonical table digests, revision and the original alarm.
Maximum observed owned RSS was 667,856 KiB; state including journal files was
13,382,944 bytes. Source/output/tool snapshots stayed identical. The Node owner
exited naturally with its process group gone and no supervisor escalation;
SDK disposal explicitly terminated its owned workerd. Earlier environment-guard
and wrong-error-code fixture failures remain preserved. The corrected oracle
requires the gateway's existing exact `rate_limited` code.

This campaign qualifies the preceding implementation under local synthetic RPC;
it does not qualify the subsequent hash optimization or API compatibility slice.
The controlled clock in separate tests is a trusted local seam, not a production
override. Actual elapsed expiry, autonomous alarms, disconnect propagation and
production behavior remain open. Local wall time, Node CPU, SQL statement counts
and a configured 250 ms limit are not billed Worker CPU or proof of deployed
quota headroom. No quota, CPU limit or production
setting is raised by this slice. Configuration, resource identity, security
review, exact-head CI and separately authorized activation/readback remain
required before any production use.
