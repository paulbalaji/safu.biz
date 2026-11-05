# Safe Transaction Service compatibility

A default-off owner-write profile and bounded native retained-record reads are
implemented. The current test dependency is unmodified API Kit 5.0.4; dated 4.2
results below remain historical. Release #234 is closed after local qualification,
32 distinct source/main checks, immutable qualification and App deployment, as
recorded in [implementation state](STATE.md). Its scoped SafeInfo read is deployed
with Native coordination and owner API still off in production. This is not a
drop-in Transaction Service or a completed migration.

The separate [owned upstream Send client qualification](safe-client-qualification.md#fresh-narrow-ordinary-send-client--5-november-2026)
now covers genuine desktop and fresh narrow SDK creation through Review, with
Core/contract hash agreement. Its controlled gateway responses are not Safu REST
responses and do not close any unsupported endpoint or genuine-service gap here.

The assessment below was recorded on 2026-10-20 against
`a9b320c285e72f25589d40b30b6d4158eec35831`; its gap matrix preserves that baseline.
The current bounded implementation is described here and in
[native coordination](native-coordination.md).

## Experimental owner-write profile

The selected API Kit 5.0.4 test consumer uses a base ending in
`/api/native/compat/v1/chains/{chainId}/safes/{safe}/api`. Binding both chain and
Safe supplies the context missing from upstream hash-only confirmation requests.
The nested Safe in a submission URL must match this bound scope. Requests never
select another object, infer scope by scanning records or fall back to a hosted
Transaction Service.

| Method and path relative to that base                  | Implemented contract                                                                                                                                                                                 |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /v2/safes/{safe}/multisig-transactions/`         | Flat canonical transaction fields plus `contractTransactionHash`, `sender` and `signature`; successful admission returns empty 201.                                                                  |
| `POST /v1/multisig-transactions/{hash}/confirmations/` | Strict `{ signature }`; recover one current EOA owner and append through the existing native store; successful admission returns 201 `{ signature }`.                                                |
| `GET /v1/safes/{safe}/`                                | SafeInfo 200 with nine validated scoped fields and bounded current reads; deployed in #234 behind disabled gates after local qualification and source/main CI. No authority or complete queue claim. |
| `GET /v1/multisig-transactions/{hash}/confirmations/`  | Bounded retained admission history deployed behind disabled gates in #232; no fresh owner/quorum/execution claim.                                                                                    |
| Recognized transaction-detail and pending-list GETs    | Explicit 501; no fabricated records, complete queue or suggested nonce. Unknown methods/paths and malformed/repeated queries refuse.                                                                 |

The info 200 does not complete `getNextNonce`: its pending dependency
still returns 501. It cannot interpret retained-only coverage as a complete pending queue. Continue
using the strict native detail/metadata schemas for retained records, whose
finite retention and coverage are explicit. A successful write is coordination
evidence, not signing readiness, a quorum, nonce reservation or execution.

The profile requires the existing native feature, credential and scope gates plus
the exact optional `SAFU_NATIVE_COORDINATION_OWNER_API_ENABLED="1"` gate. It creates
no second store, index or namespace. Both aliases use the existing atomic commit,
persistent attempt ledger, fresh inspection, payload/record quotas, deadlines and
fixed retention. The outer gateway validates the canonical native response and
requested scope/hash before formatting an SDK response. Native API responses are
unchanged. Lost responses and POST 5xx remain potentially committed; an explicit
exact retry preserves the original identity and expiry.

Numeric nonces must be safe nonnegative integers; canonical uint256 strings retain
their precision for REST callers. All ten signed fields and canonical hash must
agree. This initial profile requires canonical hex data, including `0x` for empty
data; null data, supplied `origin`, unknown fields, delegates and contract-owner
signatures are refused. Supported EOA encodings follow the shared typed-data and
Safe personal-sign policy. Hex signatures are normalized without changing bytes.

Custom-host authentication must be configured explicitly in the caller. Existing
clients may omit hosted keys for custom URLs or assume complete indexed reads;
those constructors and workflows require changes before migration. There is no
URL-only compatibility claim. The pinned SDK fixture also passed against the
actual application/controller with SQLite through injected transport. The
[expanded consumer matrix](safe-client-qualification.md) records its 2026-10-21
query/error/refusal qualification and exact evidence boundary. The separate
actual Worker HTTP result is recorded below.

## SafeInfo contract deployed in #234

The implementation admits only the authenticated, configured chain/Safe GET above,
with no queries. Both DO and gateway validate nine fields and 16 KiB DTO scope;
256-owner/16-module bounds, complete extension state, current nonce and matching
opening/final headers surround official runtime attestation. One read uses 17
client RPC methods and at most four in flight. Versions 1.3.0, 1.4.1 and 1.5.0 are
supported here; 1.4.0, incomplete/malformed or mismatched snapshots refuse.
Numeric-height bracketing is not an atomic/finality/quorum or execution proof.

Local qualification passed 76 focused cases and all required local check/test/build
tasks. Current five injected SDK profiles total 90 requests, separate from the
historical 87. Actual ordinary Worker/Safe profiles separately passed 4/14/3,
7/14/3 and new 9/82/3 HTTP/RPC/checkpoint counts; SafeInfo observed nonce 0→1 and
owners 3→2 at threshold 2 after real local removal and restart without renewing
retained bytes/expiry. Fixture byte counters, budgets and remaining cancellation
and activation gates are detailed in
[the dated local qualification](safe-client-qualification.md#safeinfo-qualification-and-release-234).
No complete indexed pending/history, next nonce, public transport, billing,
physical-device or full STS compatibility claim is added.

## Historical API Kit 4.2 local SDK transport qualification

An unmodified API Kit 4.2 Node client used its normal node-fetch transport against
an owned local Worker, the actual gateway/controller and Durable Object SQLite.
Thirty functional calls comprised thirteen SDK and seventeen direct REST calls,
plus three read-only checkpoints and two readiness calls. The shared ledger
charged nineteen attempts; nine inspections made sixty-three synthetic RPCs.
Seven unsupported SDK read/nonce calls made no inspection or rate charge.

Three records retained two, two and one owner confirmations. Restarting the
Worker with the same storage preserved their exact detail bytes and fixed expiry,
and the rate count continued from eleven to nineteen in the same window. One
synthetic post-commit 503 caused the SDK to reject; a native read proved the
committed confirmation and an explicit exact retry preserved bytes and expiry.
This models uncertain delivery; it does not prove socket-disconnect propagation.

Source, compiled outputs and tools stayed stable. The Node owner exited naturally
in 4.386 seconds with its process group gone and no Supervisor escalation;
Miniflare disposal terminated both sequential workerd processes with SIGKILL.
Independent receipt review passed for this local scope. REST measured 23,659 raw
response bytes; SDK results accounted for 1,474 decoded canonical JSON bytes.
No independent SDK raw-body cap, production provider latency, billed CPU,
autonomous expiry, activation or complete Transaction Service parity is established.

## Owned-chain owner-transition consumer

A separate [owned-chain fixture](native-owned-chain-qualification.md) passed
locally on 2026-10-23 using unmodified API Kit 4.2 over normal Node HTTP, the actual
Worker/SQLite controller, and a pristine official Safe 1.5 on owned Anvil. A queued
nonce-one proposal was retained before a real nonce-zero owner removal. The
removed owner's exact retained signature then received a structured current-owner
422 after a fresh inspection of nonce one and the remaining two-of-two quorum.
Four functional HTTP requests and fourteen Worker RPCs preserved the exact
retained row, original observation, fixed expiry, indexes and alarm through refusal
and Worker restart. The earlier initial-readiness failure remains documented.
This is local consumer evidence, not a production activation or complete
Transaction Service compatibility claim.

## Contract and consumers

The target is an explicitly tested subset for API Kit, TypeScript clients and
existing REST scripts. Changing a base URL must preserve wire behavior, not just
method names. The inspected consumer families use Safe info, pending/executed
multisig lists, detail, proposal submission, confirmations, estimation, delegates,
service metadata and signed deletion. Some allocate nonces or skip duplicate
proposals from pending results; those are sensitive to incomplete pages. Full
mixed transaction history is an additional API Kit surface, not established as
a requirement of every inspected consumer. Private source pointers and consumer
identities are deliberately excluded from this public assessment.

Primary-source pins:

- [API Kit 4.2.0 source][kit-pinned], matching one inspected consumer dependency;
  [second SDK source snapshot][kit-current] at `7fa0f0a3d4b644cb40e81fea35df441876ce1561`,
  whose package manifest declares API Kit 5.0.4. These are source pins, not registry
  tarball or current deployment attestations. The relevant request code is
  identical at these two pins.
- [Safe's checked-in OpenAPI 3.1 document][openapi] at
  `0b693bf2096cd63a125cf992637ef6baffdea457`, declaring service version 6.8.0;
  [Transaction Service routes/handlers][service-v2] at
  `25093ce63e15a46b9ffcbf00f1381d5a6dcf7c04`. The schema is an upstream reference,
  not a generated Safu contract or a live endpoint response.
- [Hosted API authentication guidance][auth] and [API Kit transport][transport].
  Hosted Bearer-key policy, custom-service constructor behavior and service
  OpenAPI security declarations are different layers; none supplies Safu auth.

## Assessment gap matrix (2026-10-20)

This historical matrix predates the configured native store and the experimental
owner-write profile above. It remains a record of the broader integration scope;
it is not the current supported-route inventory.

Paths below are relative to a chain-bound base ending in `/api`. API Kit uses a
mix of v1 and v2. A proposed compatibility base must bind chain context before
any hash-only route, normalize `/api` once and avoid redirects for writes. It must
not infer a chain from a Safe address or hash, accept caller RPC URLs, or silently
fall back to another service.

| Consumer contract                                                                                                | Safu today                                                                                                                                   | Compatibility gap / decision                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/safes/{safe}/`                                                                                          | `/api/safe` returns a fresh core-validated snapshot; extensions are separate.                                                                | Map required address, nonce, owners, threshold, runtime/version and extension fields with their real meanings. Never invent empty modules/guards to fill unknown state.                                                                                                                                                                              |
| `GET /v2/safes/{safe}/multisig-transactions/`, detail `/v2/multisig-transactions/{hash}/`                        | Bounded imported pages and expiring retained observations; no native submitted-proposal index.                                               | Need authoritative scope of the coordination store, supported filters/order, exact signed fields, timestamps and confirmations. Imported observations cannot establish complete pending/executed coverage.                                                                                                                                           |
| `proposeTransaction`: `POST /v2/safes/{safe}/multisig-transactions/`; a legacy v1 REST client method also exists | Inspection parses/reads; simulation does not persist. Publication routes retain verified public evidence, not arbitrary submitted proposals. | Native canonical-proposal validation, durable admission, indexing, idempotency and discovery are future backend work. API Kit sends a **flat** transaction body plus `contractTransactionHash`, `sender`, `signature`, optional `origin`; SDK argument names are not wire names.                                                                     |
| `GET/POST /v1/multisig-transactions/{hash}/confirmations/`, POST body `{ signature }`                            | Core validates supported EOA signature bytes; browser/file and publication evidence workflows exist.                                         | No general HTTP approval append/read API. Need exact proposal lookup, recovered-owner validation, duplicate semantics, atomic persistence and bounded collections. Accepting a confirmation never broadcasts.                                                                                                                                        |
| API Kit `getPendingTransactions` / `getNextNonce`                                                                | No compatible pending index.                                                                                                                 | Pending helper first reads Safe nonce unless supplied; next-nonce helper examines one pending page, or rereads Safe info if empty. Upstream defaults to descending nonce/creation, so that first page includes its highest indexed nonce. Preserve that meaning and coverage; nonce is a suggestion, never a reservation or execution authorization. |
| `POST /v1/safes/{safe}/multisig-transactions/estimations/`                                                       | Bounded draft/exact simulation exists.                                                                                                       | Its semantics are not automatically upstream `{ safeTxGas }` estimation. Preserve exact caller-signed gas/refund fields; do not mutate them using an estimate.                                                                                                                                                                                       |
| `GET /v1/about`, `GET /v2/delegates`                                                                             | No compatible service identity or delegate registry.                                                                                         | Consumers can gate on upstream version and delegates. Do not fabricate an upstream release number or a complete empty delegate list. Owner-only support needs an explicit profile and compatible consumer decision.                                                                                                                                  |
| Signed `DELETE /v2/multisig-transactions/{hash}/`                                                                | No native proposal deletion API.                                                                                                             | Distinct EIP-712 deletion authorization/time window, proposer/delegate policy, replay and executed-record rules. This is not the import-job capability cancellation route.                                                                                                                                                                           |
| `GET /v2/safes/{safe}/all-transactions/`                                                                         | Separate imported multisig/incoming evidence; no complete native mixed index.                                                                | Multisig, module and incoming-transfer variants, execution evidence, reorgs and pagination need separate work. Do not translate unsupported/partial history to successful empty history.                                                                                                                                                             |
| Errors, authentication and pagination                                                                            | Native structured `{ error: { code, message } }`, strict schemas and bounded admission.                                                      | Match selected clients' status/body handling, query encoding, headers and continuation behavior; native envelopes alone do not provide that compatibility.                                                                                                                                                                                           |

The [current routes](../apps/service/src/index.ts),
[retained reads](../apps/service/src/retained-import-routes.ts),
[publication routes](../apps/service/src/publication-routes.ts) and
[core import model](../packages/core/src/safe-import.ts) establish the existing
boundary. An HTTP POST can create an import job or validate/archive evidence
without providing a native proposal-submission workflow. Service chain operations
remain read-only; execution broadcasting is outside this research.

## Requirements before a base-URL claim

Translate once into shared-core canonical proposals. Check the selected chain and
Safe, canonical hash, all ten transaction fields, exact signature encoding and
owner membership. Preserve integer precision, null-versus-empty data rules and
gas/refund bytes; reject ambiguous or lossy conversions. Proposal admission must
distinguish consumed, current and future queued nonces from execution readiness.
Distinct hashes at the same nonce are competing proposals, not duplicate writes.
Delegates are not owners. Contract-owner signatures, unsupported Safe versions,
unsigned/delegate proposals and arbitrary signature encodings need explicit
support/refusal decisions, not an EOA fallback.

Use `(chain, Safe, canonical hash)` identity and idempotent proposal/owner-approval
rules. A repeated POST after a lost response must not duplicate or renew records
indefinitely. Validate before mutation, make approval writes atomic, bound queued
work and test concurrent conflicting writes. Retention/deletion/indexing are
backend decisions, not benefits supplied by the translation layer. Imported
timestamps, source confirmations and decoded labels remain provenance, not fresh
authorization. Fresh runtime/chain/nonce/owner/quorum and exact outcome checks
remain separate execution gates.

Pagination is a behavioral contract. Support the selected `executed`,
`nonce__gte`, `limit`, `offset` and ordering queries or refuse unsupported ones.
Never silently ignore a filter. Preserve `count`, `next`, `previous`, `results`,
numeric/string/null forms and required transaction fields. Continuation must stay
on the selected origin/chain and preserve filters; repeated cursors, page limits,
expiry and incomplete coverage cannot become `next: null` success. One inspected
script stops on a short page rather than following `next`, so silently clamping
its requested page size would falsely signal completion. Offset mutation races
also need controls. Upstream [mixed-history pagination][mixed-history] explicitly
counts transaction hashes rather than every expanded result; do not apply the
multisig count invariant to all-history responses.

Hosted API keys must never be forwarded to Safu as an implied authorization
scheme or onward to another host. API Kit sends any configured key to its custom
URL, while host-restricted REST clients may send no key there. A token requirement
therefore needs an explicit caller configuration change. Specify missing/invalid
credentials, origin/CORS policy for browser SDKs and safe error redaction. Match
the chosen 200/201/204 success bodies, 400/422 validation, 401/403 auth, 404 missing
and 429/5xx retry behavior using contract tests. Do not convert partial data or
admission failure into a successful empty list. API Kit's error transport reads
particular JSON keys; compare meaningful errors as well as numeric status.

Current native ceilings include 1 MiB bodies, 10-second ordinary requests,
eight concurrent reads per isolate, two indexed reads/two simulations within that
shared ceiling, and 30 ordinary reads per IP/minute per isolate. Core bounds
calldata at 128 KiB and owner signatures at 256. Import pages contain two rows;
retained imports expire after seven days and have bounded captures/observations.
These existing limits are not adequate evidence for a durable compatibility
store or 50/100-row client pages. Preserve current limits while measuring a
separate proposal-write budget: signature CPU, RPC calls, queue wait, storage
bytes/index work, responses, expiry and cancellation. A maximum schema size does
not prove verification fits the deployed Worker CPU budget. No retries, prefetch,
unbounded history scan or capacity increase is proposed by this assessment.

## First consumer contract experiment

1. Pin API Kit 4.2.0 and one owned synthetic REST caller. Record the exact requests
   for Safe info → propose → detail → second-owner confirmation → confirmations
   → pending discovery → next-nonce suggestion. Capture an SDK response-lost/retry case and explicit
   legacy-v1 request shapes. Tests must exercise real client serialization, not
   mocks of `proposeTransaction`. Decide which observed nonstandard caller
   payloads require caller correction before promising compatibility.
2. Build fixture expectations from the pinned OpenAPI **and** upstream handler
   source. For example, the schema requires `safe` in a proposal body while the
   handler injects it from the path; API Kit does not send it. Prove actual status,
   empty/JSON bodies, checksum behavior, required fields and meaningful errors.
   Do not assume schema generation alone captures runtime behavior.
3. Before a server experiment, design the native validated submit/read boundary.
   Use synthetic local Safe/EOA fixtures and existing core contract hash oracles;
   no public RPC or custody SDK is needed. Exercise all signed-field mutations,
   wrong chain/Safe/hash/signer, consumed/future nonce, malformed/oversized bodies,
   unsupported signatures, duplicates and simultaneous competing proposals.
   A successful response must survive restart and be discoverable with unchanged
   bytes; an error/abort must leave no partial admission or later queued work.
4. Prove pages at 0/1/50/100/boundary-plus-one records, competing nonces, filters,
   highest nonce beyond the first page, stable ordering, repeated continuation,
   expiry and upstream/index unavailability. Count actual requests and signature/
   RPC/storage work. Any admitted partial-coverage profile must be explicit to
   callers; it cannot qualify a base-URL-only migration for completeness consumers.
5. Add estimation, delegate/version gates, signed deletion and mixed history only
   when a named consumer requires them and their separate contracts pass. Measure
   exact-head CPU/latency/bundle/cost against native paths. Do not impersonate an
   upstream version to bypass client gates. Signing and chain submission remain
   caller-controlled and need no new server authority.

This experiment is proposed, not run. Its minimum useful outcome is a tested
owner-proposal/confirmation/discovery profile, not universal API Kit support.
The broader inspected clients cannot migrate by base URL until their additional
surfaces and completeness requirements pass. Compatibility and native HTTP
versions should remain explicit while sharing one domain implementation.

The [API-generation assessment](api-generation-research.md) remains separate:
Forge or another emitter can generate a versioned wire layer, but cannot supply
proposal storage, authority checks, pagination semantics or compatibility.
No upstream service implementation is copied. Its [current license notice][license]
distinguishes historical MIT code from newer FSL-1.1-MIT code; implementation
reuse would need a separate provenance/license assessment.

[kit-pinned]: https://github.com/safe-global/safe-core-sdk/blob/acdc766b59d2799d9a87f82f0d3e76d1e6f3abe4/packages/api-kit/src/SafeApiKit.ts
[kit-current]: https://github.com/safe-global/safe-core-sdk/blob/7fa0f0a3d4b644cb40e81fea35df441876ce1561/packages/api-kit/src/SafeApiKit.ts
[openapi]: https://github.com/safe-global/safe-docs/blob/0b693bf2096cd63a125cf992637ef6baffdea457/components/ApiReference/schemas/mainnet-swagger.json
[service-v2]: https://github.com/safe-global/safe-transaction-service/blob/25093ce63e15a46b9ffcbf00f1381d5a6dcf7c04/safe_transaction_service/history/views_v2.py
[mixed-history]: https://github.com/safe-global/safe-transaction-service/blob/25093ce63e15a46b9ffcbf00f1381d5a6dcf7c04/safe_transaction_service/history/views_v2.py#L599-L615
[auth]: https://github.com/safe-global/safe-docs/blob/0b693bf2096cd63a125cf992637ef6baffdea457/pages/core-api/how-to-use-api-keys.mdx
[transport]: https://github.com/safe-global/safe-core-sdk/blob/7fa0f0a3d4b644cb40e81fea35df441876ce1561/packages/api-kit/src/utils/httpRequests.ts
[license]: https://github.com/safe-global/safe-transaction-service/blob/25093ce63e15a46b9ffcbf00f1381d5a6dcf7c04/LICENSE
