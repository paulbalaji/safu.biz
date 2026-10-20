# Safe Transaction Service compatibility: assessment

Assessed on 2026-10-20 against Safu `a9b320c285e72f25589d40b30b6d4158eec35831`.
This is research for a possible base-URL migration path followed by richer
Safu-native APIs. No compatibility route, adapter, storage migration or adoption
is implemented or qualified. Safu is not currently a drop-in Transaction Service.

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
  [current SDK source][kit-current] at `7fa0f0a3d4b644cb40e81fea35df441876ce1561`,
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

## Gap matrix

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
