# Safe client qualification

This qualification records the 2026-10-21 consumer checks and the 2026-10-22
confirmation-conflict and missing-key extensions of the default-off
[owner-write profile](safe-transaction-service-compatibility.md). The original
Safu base was `7b9336e7e4bcca34466586964ee6f1fe46803ac2`; the extension uses
`f58b4f883502b70f747f05bb8fd760788f4f47b6`; the missing-key extension uses
`1aa8f41ce1dbb47101e64bda10be895fb423e912`. It covers an unmodified public API
Kit 4.2.0 distribution and synthetic REST contracts. Concrete external consumers
were inspected read-only to identify requirements; their implementations, data,
credentials and dependencies are not included or executed here. There is no
base-URL-only migration or complete Transaction Service compatibility claim.
The current test dependency is API Kit 5.0.4; the dated 4.2.0 results below
remain historical. The 25 October requalification is recorded separately below.
The current source also implements a bounded retained-confirmation GET; its
local qualification is recorded below. SafeInfo was deployed in #234 behind
disabled Native/API gates after source/main CI and immutable qualification. Its
dated local results are recorded separately at the end. Earlier 501 observations
retain their original scope; the current scoped info contract returns 200.

## Fresh narrow ordinary Send client — 5 November 2026

Fresh 390 × 844 Chromium and headless WebKit contexts completed the normal
New transaction → Send tokens → recipient/amount → Next → risk acknowledgment →
Continue → Review journey. Actual SDK creation supplied all ten fields; Data,
complete JSON, domain/message/Safe hashes and the reachable Back/Sign footer were
inspected. This is a creation journey from a narrow initial viewport, not the
desktop-resize evidence below. Sign was never activated.

The public upstream revision remains
`6d27e4e97135b4012933af5c442c15720025cb27`, with Node 24.14.0, Yarn 4.14.1 and
unmodified Protocol Kit 8.0.7. Source, SDK and Review components were not patched.
The owned Safe and canonical auxiliary deployments used the same official-artifact
recipe as the desktop campaign below, without bytecode/storage overrides or a
public fork. Each context started with three local test owners, threshold 2,
nonce 0 and 1 ETH on chain 31337. Gateway transport remained controlled loopback,
with chain-derived Safe/balance/nonce observations and a strictly scoped native
preview of the actual SDK request. No simulation or security success was invented;
unavailable checks and their real acknowledgment remained visible.

Independent comparisons of each engine's frozen capture passed all ten SDK fields
against displayed JSON and Safu Core. Domain/message hashes agreed, and the deployed
Safe's `getTransactionHash` at owned block 8 matched Core and displayed SDK hash:
`0xcb05c81c167b01c76c008fef3b04bcf2125a7afc82d1073acecde34f976684dd`.
Both transactions were the native CALL described below: exact recipient,
`10000000000000000` wei, empty calldata, nonce 0 and zero gas/refund fields.
Current owners, threshold, nonce, balance and official Safe/proxy runtime hashes
were rechecked. No signature, submission or Safe execution occurred.

Scope and retained findings:

- The corrected contexts had no uncaught page exceptions. Controlled unavailable
  gateway/security routes, blocked external resources and development diagnostics
  remain; this is not clean-console or genuine gateway-service qualification.
- Initial Chromium exceptions were traced through the actual debugger script to
  Playwright 1.63's `serviceWorkers: 'block'` injection accessing
  `navigator.serviceWorker` in sandboxed frames. A harness-only prototype-level
  registration refusal replaced that injection, with network/signing guards
  retained, before repeating the complete fresh flow. The failed run is not
  passing evidence.
- WebKit's initial native `navigator.language = 'C'` caused an upstream
  `Intl.NumberFormat` RangeError. A fresh native `en-US` context corrected the test
  environment. A headed attempt resized by the window manager to 1280 px was
  rejected as narrow evidence. The qualified run is headless WebKit at actual
  390 px from initial navigation, not physical Safari or a device test.
- Mobile WebKit did not support the automation mouse-wheel operation. Actual
  PageDown/Arrow key scrolling exposed the content and footer; touch scrolling
  remains untested.
- The upstream risk acknowledgment's exposed checkbox had no accessible name in
  WebKit: the visible label targeted the hidden input rather than its role-bearing
  span. Clicking the sole exposed control completed the real acknowledgment, but
  that does not qualify its assistive-technology labeling.

This closes only the owned narrow client-creation gap. Genuine gateway/security
services, signing, execution, destination receipts, physical wallets and public
networks remain separate. It establishes no additional Safu REST endpoints or
base-URL compatibility. Native/API/publisher activation remains disabled.

## Owned ordinary Send client — 4 November 2026

The pristine upstream web app at
`6d27e4e97135b4012933af5c442c15720025cb27`, Node 24.14.0, Yarn 4.14.1 and its
unmodified Protocol Kit 8.0.7 completed the normal URL-Safe desktop journey:
New transaction → Send tokens → native recipient/amount → Next → confirmation →
Continue → Review details. Actual SDK creation supplied the transaction; neither
the SDK nor Review/footer components were replaced. Data, JSON, domain/message
hashes and the Back/Sign footer were inspected. A subsequent 390 px resize
qualified the settled Review layout, not a fresh mobile creation journey.

This is **client behavior with controlled loopback gateway transport**, not a
genuine CGW or Safu REST compatibility claim. Gateway Safe state, balances and
nonce came from the owned chain. Its native preview decoded the actual four-field
SDK POST, refused other shapes, and supplied no simulation/security success.
Checks visibly remained unavailable and required the real UI acknowledgment.
Sign was not activated. No signing or submission wallet method occurred.

Anvil chain 31337 hosted official Safe 1.5.0 at
`0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512`, three public local test owners,
threshold 2, nonce 0 and 1 ETH. Safe/proxy runtime hashes matched the pinned
artifacts. The official chain-specific singleton factory transaction and genuine
zero-salt CREATE2 deployments supplied canonical MultiSend/MultiSendCallOnly;
their runtime hashes matched the upstream deployment metadata. No bytecode or
storage overrides, alternative SDK addresses or public fork were used.

An independent comparison passed all ten captured SDK fields against displayed
JSON and Safu Core, then called the deployed Safe's `getTransactionHash` at block 8. The native CALL sends `10000000000000000` wei to
`0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65`, with empty calldata, nonce 0 and
zero gas/refund fields. Core, displayed SDK and contract hash agree:
`0xcb05c81c167b01c76c008fef3b04bcf2125a7afc82d1073acecde34f976684dd`.
Domain and message hashes also agree independently. Current owners, threshold,
nonce, balance and official runtimes were rechecked; no Safe execution occurred.

Limits and retained findings:

- Desktop Data clips the long recipient; full JSON and confirmation show it.
- Twenty-four captured 404s were controlled gateway discovery, relay and analysis
  routes. Follow-up responses explicitly reported unavailable fixture endpoints.
- Twenty-nine malformed resource failures named the literal truncated URL
  `data:image/svg+xml;base64,P...`; they did not reproduce on reload. Later DOM
  images had complete, loaded data URIs, so the truncation's origin is unresolved.
- A Base UI button warning, caught `masterCopies.map` fixture-shape error and
  development HMR warnings remain recorded. No uncaught page exception occurred;
  this is not clean-console or full upstream-app qualification.
- No genuine gateway completeness, security analysis, simulation, signatures,
  execution, public network, physical wallet or device acceptance is established.

Initial schema/route and missing-auxiliary failures are distinct from the eventual
successful client journey. Native/API/publisher activation remains disabled; this
evidence does not warrant expanding REST endpoints or supported operations.

## Consumer contract matrix

This table describes the implementation deployed in #234. Both Native/API gates
remain off in production; deployment is not feature activation.

All paths below are relative to
`/api/native/compat/v1/chains/{chainId}/safes/{safe}/api`. Both feature gates,
explicit credentials and configured scope are required. A hash alone never
selects a chain or Safe. The table describes authenticated requests; a missing
credential returns 401 before routing or storage.

| Consumer operation           | Method and endpoint                                        | Query/body and expected upstream meaning                                                                                     | Safu result and qualification                                                                                                                                                                                                                                         |
| ---------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API Kit `proposeTransaction` | `POST /v2/safes/{safe}/multisig-transactions/`             | Flat ten signed fields plus `contractTransactionHash`, `sender`, `signature`; optional SDK `origin`                          | Empty 201; actual SDK serialization and native record roundtrip passed. `origin`, null data and unsafe numeric nonce return 400.                                                                                                                                      |
| Legacy REST proposal         | `POST /v1/safes/{safe}/multisig-transactions/`             | One inspected client sends nested `safeTransactionData` plus `safeAddress`, `safeTxHash`, `senderAddress`, `senderSignature` | 404 before storage. The same nested shape on v2 returns 400. Argument names alone are insufficient to establish wire compatibility.                                                                                                                                   |
| API Kit / REST confirmation  | `POST /v1/multisig-transactions/{hash}/confirmations/`     | Exactly `{ signature }`                                                                                                      | 201 `{ signature }`; shared current-owner validation, atomic append and exact retry. Native detail supplies retained evidence separately.                                                                                                                             |
| Safe info                    | `GET /v1/safes/{safe}/`                                    | Owners, threshold, nonce and observed runtime/extensions                                                                     | 200 with nine scoped fields, 17 client methods/max 4 in flight and 16 KiB DTO; deployed in #234 behind disabled gates after local qualification and source/main CI. No signing/quorum/finality authority.                                                             |
| Transaction detail           | `GET /v2/multisig-transactions/{hash}/`                    | Signed fields, confirmations, submission/execution metadata                                                                  | 501. Native retained detail is a separate contract, not an upstream response.                                                                                                                                                                                         |
| Confirmation list            | `GET /v1/multisig-transactions/{hash}/confirmations/`      | API Kit 5 `getTransactionConfirmations`; no query parameters                                                                 | Implemented bounded retained history: `count` and `results` with owner, admission timestamp, signature and wire type. Local profiles and source/main CI passed; deployed in #232 behind disabled production gates. No current-owner/quorum or complete history claim. |
| Pending helper               | `GET /v2/safes/{safe}/multisig-transactions/`              | `executed=false`, `nonce__gte`; optional `has_confirmations`, `ordering`, `limit`, `offset`                                  | Valid supported query forms return 501 without storage/RPC. Actual SDK query values were captured, including `limit=100&offset=100`.                                                                                                                                  |
| Executed reconciliation      | Same multisig list GET                                     | One REST consumer uses `executed=true&ordering=-executionDate&limit=50&offset=0`                                             | 400 before storage; these filters are not supported. It cannot be treated as empty executed history.                                                                                                                                                                  |
| Generic multisig page        | Same multisig list GET                                     | `count`, `next`, `previous`, `results`; 50/100-row consumers                                                                 | Unfiltered/pending-compatible queries return 501; unknown/repeated keys or unsupported values return 400. No compatible successful page exists.                                                                                                                       |
| Estimation                   | `POST /v1/safes/{safe}/multisig-transactions/estimations/` | `{ to, value, data, operation }` to upstream `safeTxGas`                                                                     | 404 before storage. Safu simulation does not substitute for this response or rewrite signed gas fields.                                                                                                                                                               |
| Service metadata             | `GET /v1/about`                                            | Upstream service identity/version                                                                                            | 404; no impersonated upstream release. Actual SDK refusal passed.                                                                                                                                                                                                     |
| Delegates                    | `GET /v2/delegates`                                        | `safe`, `delegate`, `delegator`, `label`, `limit`, `offset`                                                                  | 404; no delegate registry or empty-list claim. Actual SDK refusal passed.                                                                                                                                                                                             |
| Signed deletion              | `DELETE /v2/multisig-transactions/{hash}/`                 | `{ safeTxHash, signature }`; separate time-windowed EIP-712 deletion policy; expected upstream 204                           | 405 before storage. No deletion, cancellation or record-expiry translation.                                                                                                                                                                                           |
| Mixed history                | `GET /v2/safes/{safe}/all-transactions/`                   | Multisig/module/incoming variants with distinct pagination semantics                                                         | 404; actual SDK refusal passed. This additional SDK surface was not required by every inspected consumer.                                                                                                                                                             |

The [historical pinned public SDK source][sdk] and [transport][transport] record
the earlier request contract; the current installed 5.0.4 consumer is qualified
by the local fixtures below. Its pending helper treats `currentNonce: 0` as absent and first
requests Safe info; a positive value skips that request. `hasConfirmations: false`
is omitted by this SDK version. `getNextNonce` depends on Safe info and the first
pending page, choosing its maximum nonce plus one, or rereading Safe info when
empty. The implementation returns info 200, then refuses the unsupported pending page
with 501; it does not fabricate an empty queue or next nonce. Explicit caller nonce selection still needs
its own account/queue policy and fresh execution checks.

## Cross-cutting contracts

Authentication must be supplied explicitly to API Kit's custom URL. The SDK
sends its configured Bearer key there. The inspected host-restricted REST and SDK
constructors omit keys on custom hosts, so changing only their URL produces 401.
Tests cover that refusal, the Bearer challenge and no storage access. No hosted
key is an implied Safu credential and no credentials are forwarded elsewhere.

The historical missing-key extension passed: an independently constructed API Kit
client omits `apiKey` for the same custom host and calls `getSafeInfo` once. The
actual gateway returns a structured 401 before binding, inspection, SQL or alarm
work, with no request body, retry or fallback. All original 31-request assertions
run first; the new case uses the final slot in the unchanged 32-request,
20-second budget. This remains injected-transport evidence, not a Worker run.

Decimal signed fields stay canonical uint256 strings. Only nonce additionally
accepts an SDK numeric safe nonnegative integer. Tests independently sign a
proposal containing maximum uint256 value, gas fields above `2^53`, empty `0x`
calldata and maximum safe numeric nonce, then read it from native storage after
both numeric and string nonce submissions. Numeric value/gas fields and rounded
nonces are refused. Full uint256 string nonce coverage remains in the HTTP suite.
Null calldata is deliberately refused; no null-to-empty conversion is inferred.

EOA typed signatures retain `v=27/28`; Safe personal-sign retains `v=31/32`.
Successful confirmation returns the checked supplied signature, normalized only
for hex case. A second valid signature from the same owner returns 409 without
changing the retained canonical record or expiry. An explicit retry of the
retained signature returns 201 and preserves that record and expiry.
Contract-owner, approved-hash and malformed encodings are refused.
There is no signing-method fallback or server authority. Current membership,
nonce, canonical hash and all transaction fields remain shared-core checks.

Errors are `{ code, detail }` for this profile, with fixed redacted descriptions,
`Cache-Control: no-store` and no write redirect. The SDK's actual `HttpError`
retains `statusCode`, structured `data.code`, and the `detail` message for tested
400/401/404/409/501 responses. Native errors retain their own envelope. Existing tests
separately cover 401/403/405/422/429, unavailable dependencies and uncertain
committed responses. A POST 5xx is potentially committed; exact retry does not
renew identity or expiry. No automatic fallback or retry is added here.

Pagination is still a refusal boundary. One inspected REST client advances an
opaque offset using received row count when `next` exists; another script stops
when fewer than its requested 100 rows arrive. A successful clamped or partial
page would mislead either consumer. Native retained-record pages cannot supply
complete pending/executed history, deletion discovery or a reserved next nonce.
Implementing those contracts requires explicit coverage, retention, ordering,
continuation, mutation-race and resource policies before consumer migration.

## Reproducible local evidence

The dated sections below retain their historical counts. The SafeInfo section
records the later 35/four/32/four/fifteen injected profiles separately.

The checked-in fixture resolves the workspace test dependency pinned to API Kit
5.0.4 in `apps/service/package.json`, checks its unmodified ESM entry SHA-256
`af5acfb92d1aece5b9417e8a3daad634e614eeb0f17813570cb4e08ff1a07535`, and records
the workspace lockfile and transaction-type digests. It uses the SDK's browser
transport branch with injected same-origin fetch, the actual Safu app/controller,
real SQLite, local development owners and synthetic inspection. It opens no
listener and makes no network requests. The dependency is test-only.

After `pnpm install --frozen-lockfile` and building core, supply fresh absolute
report paths outside the repository. The default and configured-Safe profiles
have separate CI invocations:

```sh
pnpm --filter @safu/core build
SAFU_NATIVE_COORDINATION_API_KIT_REPORT="$DEFAULT_REPORT_PATH" \
  pnpm exec tsx apps/service/test/native-coordination-api-kit.fixture.mjs
SAFU_NATIVE_COORDINATION_API_KIT_SAFE_SCOPE=1 \
  SAFU_NATIVE_COORDINATION_API_KIT_REPORT="$SAFE_SCOPE_REPORT_PATH" \
  pnpm exec tsx apps/service/test/native-coordination-api-kit.fixture.mjs
pnpm --filter @safu/service exec vitest run test/native-coordination-http.test.ts
```

### Gateway rate-limit profile

The separate opt-in profile passed local injected-transport qualification with
exactly 32 requests, including the structured gateway refusal and explicit retry.
The default and configured-Safe profiles also passed again with their original
32- and four-request bounds. CI, actual Worker transport and production activation
remain separate gates. Run this profile with a fresh report path:

```sh
SAFU_NATIVE_COORDINATION_API_KIT_RATE_LIMIT=1 \
  SAFU_NATIVE_COORDINATION_API_KIT_REPORT="$RATE_LIMIT_REPORT_PATH" \
  pnpm exec tsx apps/service/test/native-coordination-api-kit.fixture.mjs
```

The opt-in profiles are mutually exclusive. This profile requires exactly
32 transport requests within the existing 20-second cooperative deadline: one
SDK proposal, 29 sequential native detail reads, one SDK confirmation refused
with structured 429, then one caller-initiated exact-signature retry after the
existing shared test clock advances exactly 60,000 ms. It uses the same app and
controller throughout, with no fake client IP, rate-ledger seeding or restart.

The refusal must be the actual outer gateway's `rate_limited` response, before
binding, inspection, controller SQL or alarm work. It must not trigger a retry or
hosted fallback. The native durable rate ledger remains at 30 attempts, and the
explicit retry must receive 201 with a new window count of one. Exact record,
owner signatures, observation and expiry must remain unchanged. Six bounded
direct SQLite verification SELECTs are declared separately from HTTP and
controller counters. This gateway refusal does not imply zero SQL for the
separately tested controller-level `native_rate_limited` path.

These results use injected transport; they do not establish Worker, socket,
public-provider, activation, complete Transaction Service or execution acceptance.
The original 32-request default and four-request configured-Safe profiles keep
their original bodies and bounds.

### Current-owner refusal profile

The separate opt-in profile passed local injected-transport qualification with
exactly four requests and two fresh inspections. The original default,
configured-Safe and gateway-rate profiles also passed again with their unchanged
32-, four- and 32-request bounds. All 49 focused HTTP/store tests passed. CI, actual
Worker transport and production activation remain separate gates. Run this profile
with a fresh report path:

```sh
SAFU_NATIVE_COORDINATION_API_KIT_CURRENT_OWNER=1 \
  SAFU_NATIVE_COORDINATION_API_KIT_REPORT="$CURRENT_OWNER_REPORT_PATH" \
  pnpm exec tsx apps/service/test/native-coordination-api-kit.fixture.mjs
```

All opt-in profiles are mutually exclusive. This profile requires exactly
four requests within the unchanged 20-second deadline: an SDK proposal, a native
baseline read, an SDK confirmation refused with structured 422, and a native
postcondition read. Only the trusted synthetic inspection changes its current
owners after the baseline; the remaining owner set still supports its threshold.
The SDK submits the exact previously retained signature to check that an explicit
idempotent retry still requires fresh current-owner admission. The refusal must
not trigger automatic retries or a hosted fallback. The canonical record,
signatures, original observation, expiry and alarm must remain unchanged.

The authorized refusal retains its normal rate charge; this is not a zero-SQL
refusal. Six bounded direct SQLite postcondition SELECTs are declared separately
from HTTP and controller counters. This profile does not prove a real on-chain
owner transition, signing quorum, Worker transport or production activation.
The original default, configured-Safe and gateway-rate profiles keep their bodies
and 32-, four- and 32-request bounds.

### Pagination-revision profile

The isolated profile passed with the actual unmodified API Kit 4.2.0 SDK,
injected app/controller transport and fresh SQLite state: exactly 15 requests,
four synthetic inspections and zero external requests. It preserves the original
32-, four-, 32- and four-request profiles and their bodies and bounds. Those four
profiles were not rerun for this qualification. All opt-in profiles are mutually
exclusive.

```sh
SAFU_NATIVE_COORDINATION_API_KIT_PAGE_REVISION=1 \
  SAFU_NATIVE_COORDINATION_API_KIT_REPORT="$PAGE_REVISION_REPORT_PATH" \
  pnpm exec tsx apps/service/test/native-coordination-api-kit.fixture.mjs
```

The exact ledger proposed two canonical transactions at explicit nonces
seven/eight, retained their native detail, and read one retained-only metadata
row at revision two. An SDK retry of the exact retained signature left its
continuation valid. Appending a second current-owner signature made that same
cursor return native 409 `native_cursor_stale`, while the record count stayed
two. An explicit fresh traversal obtained both expected hashes exactly once at
revision three, with no terminal continuation. The original proposal, first
confirmation evidence, creation, expiry and alarm remained unchanged while the
second valid signature was appended.

Safe info, transaction detail, pending and confirmation-list SDK reads returned
structured 501 before storage, inspection or alarm work, with no automatic retry
or fallback. Successful SDK reads are not added. All fifteen Bearer headers and
exact route/scope/hash/query and body digests were checked. The profile retained
the 20-second cooperative deadline and 64 KiB report bound. Source, Core and the
declared installed SDK closure matched before and after execution. The 55 focused
HTTP, store and capacity tests also passed.

The profile performs no extra direct verification SQL and does not claim a
separately measured durable rate count. Two one-second advances of the existing
synthetic test clock made expiry renewal detectable; they did not reset or cross
its rate window. This is injected SDK/app/controller/SQLite evidence, not a
real-rate-window, Worker, socket, public-provider, complete Transaction Service,
execution or production-activation qualification.

### Default and configured-Safe profiles

The configured-Safe profile requires exactly four HTTP requests: SDK proposal
creation under Safe A, a native Safe A read, an SDK hash-only confirmation under
configured Safe B refused with structured 404, then another native Safe A read. The original record, signatures,
expiry and alarm must remain unchanged. Four direct SQLite postcondition reads
are recorded separately from transport and controller counters. It retains the
20-second cooperative deadline and does not activate native coordination.

The current expanded SDK fixture passed 32 injected requests within the unchanged
32-request, 20-second budget, with seven synthetic inspections and zero network
calls. All original 27-request, five-inspection assertions run first. They check
exact proposal fields, both operations, two owner confirmations,
restart persistence, native metadata-only reads, pending query serialization,
SDK structured errors and unsupported metadata/delegate/estimation/history reads.
Origin, null data and unsafe nonce refusals did not inspect. The four appended
calls prove a structured SDK 409 for a different valid same-owner signature,
unchanged retained record and nonrenewed expiry, then an explicit retained-byte
retry with actual HTTP 201 and the same unchanged record. The captured requests
also prove there is no automatic retry after the conflict.
The final request omits the custom-host key and proves the SDK's structured
`HttpError` 401, with exactly 31 authenticated requests and one unauthenticated
request overall. Binding, inspection, SQL counters and alarm state remain
unchanged across that refusal.

The missing-key extension reran all 49 focused tests: 38 HTTP and 11 store tests.
Required format/lint/type/quality checks and the core build prerequisite passed
without changing baselines or production code. The earlier confirmation-conflict
extension also passed the full eight-task build; that build was not repeated for
this fixture-only addition. The earlier 2026-10-21 qualification
separately passed 38 HTTP tests, including three consumer-contract cases, and 55
combined HTTP/store/limits tests. The limits suite was not rerun for this extension.

This new result is SDK serialization/controller/SQLite evidence. The earlier
normal Node transport against actual Worker HTTP remains separately recorded in
the [profile](safe-transaction-service-compatibility.md); it is not a new Worker
run. Remote CI, merge, production activation, complete indexed reads, socket
disconnect propagation, real-provider latency/billed CPU, physical devices,
contract-owner signing and public-chain transaction proof remain separate gates.

## API Kit 5 requalification — 25 October 2026

The test-only dependency is pinned to API Kit 5.0.4. Its lock resolves Protocol
Kit 8.0.10, Types Kit 4.0.1 and the corresponding public deployment packages.
Both existing consumer fixtures require the exact unmodified SDK entry above.
The application, service runtime, credentials, gates and endpoint contracts are
unchanged. This update does not enable native coordination or API compatibility.

All five original injected-transport profiles passed with API Kit 5: 32 default,
four configured-Safe, 32 rate-limit, four current-owner and fifteen pagination
requests. These 87 calls include direct native REST checks; they are not all
SDK methods. Original signed-field, refusal, current-owner, cursor, retained-byte,
expiry and retry assertions and budgets remain in place.

The separate normal Node HTTP consumer also passed against a local Worker,
SQLite and an owned official Safe 1.5.0. After a real local owner-removal receipt,
the SDK's exact former-owner confirmation returned 422. The four functional
responses were 201, 200, 422 and 200, with fourteen Worker RPC reads and three
SQL/alarm checkpoints. The retained transaction and original expiry survived
Worker restart. This remains local SDK/Worker/owned-chain evidence; App
integration, public transport, physical wallets, complete Transaction Service
compatibility and production activation are separate gates.

### Configured browser consumer on release #222

A separate configured API Kit 5.0.4 and Core browser consumer passed on main
`5759b12b81a78f763c6e8cb12bb2f3b24228da4c`. It used the unmodified SDK and genuine
Buffer 6.0.3 in two isolated Chromium realms, with the SDK's intrinsic browser
fetch, real local Worker HTTP/SQLite, public local test owners and an owned
official Safe 1.5.0. Only the three setup documents were fulfilled locally;
API responses came from the Worker. This is distinct from injected transport.

The consumer made 24 harness request attempts: twelve API calls, including direct
native metadata/detail reads, six readiness probes, three SQL/alarm checkpoint
reads and three setup-document requests. Its 21 owned RPC reads were counted
separately. B discovered the proposal hash from native metadata and read its
canonical detail before confirming. Independent Core/EOA checks verified the
exact proposal fields and two-current-owner packed quorum. Worker restart and a
fresh B reload preserved the proposal, first confirmation evidence and original
creation/expiry; an explicit exact-signature retry retained the canonical state.
The browser run refused bad hash, missing Bearer, wrong outer scope and an
unsupported operation with actual 400/401/403/501 responses. Owner-removal 422
belongs only to the separate normal Node HTTP result above, not this browser run.

The browser profile retains a 32-request ceiling, 21 RPC reads, three checkpoints
and a 120-second actor deadline. Owned setup documents have their own
3 MiB each / 9 MiB aggregate class, separate from JSON HTTP responses at 1 MiB
each / 4 MiB aggregate and RPC responses at 16 KiB each / 64 KiB aggregate. Input
integrity and teardown checks passed. The browser harness is not a checked-in fixture; no additional supported command is
introduced here. This does not qualify the Safu App's native integration, full
Transaction Service reads, public transport, physical wallets, billed runtime or
production activation. Native coordination and API compatibility remain off.

### viem 2.57.11 browser requalification and development-server update

The same original configured browser profile separately passed with viem
2.57.11 and ox 0.14.57 on release #224, retaining API Kit 5.0.4, Protocol Kit
8.0.10 and Buffer 6.0.3. It kept twelve API calls, twenty-one Worker RPC reads,
three checkpoints, both isolated Chromium clients, restart/reload, exact retry
and the original refusal cases. This is the original profile; it does not add
browser former-owner 422 qualification.

Both earlier configured browser results used Wrangler 4.151.3. The normal Node
HTTP/owned-chain consumer separately passed on Wrangler 4.152.0 with its original
four API calls, fourteen Worker RPC reads and three checkpoints, including
current-nonce former-owner refusal and retained record/expiry through restart.

Two failed browser extension attempts remain preserved. The first selected an
old sibling preload and refused before Worker startup: no compatibility HTTP
calls, Worker RPC reads, browser steps or checkpoints completed, although owned
Anvil setup had started. Its group-existence-probe error remains unexplained.
Another attempt reached the workload but refused an oversized pretty JSON report;
no complete report was accepted and it received no browser qualification. Recorded
processes settled and the exact source and pin bytes were restored after each.

### Current-graph browser former-owner profile

A separate run passed on main `83a6a566652aff8dff9519d97bd2f6013e370fd7`, with
Node 26.12.1, Wrangler 4.152.0, Miniflare 5.20261019.2-beta, API Kit 5.0.4,
Protocol Kit 8.0.10, viem 2.57.11 and genuine Buffer 6.0.3. The original twelve
API calls and their two isolated Chromium clients, restart/reload, exact retry,
Core/signature oracles and 400/401/403/501 refusals ran first.

The extension stored a proposal for nonce 1 while nonce 0 was current. The other
two owners then executed removal of its signer through the owned official Safe
1.5.0. Receipt and Safe-event checks established nonce 1 and the changed owner
set. The removed signer submitted its genuine API Kit confirmation for the now
current proposal and received 422 `native_confirmation_invalid`. Stored signature
evidence, canonical proposal fields, creation/expiry, indexes and revision stayed
unchanged; neither retained proposal was reported ready under the new owner set.

The complete profile made fifteen API calls, thirty-five separately counted
Worker RPC reads, four SQL/alarm checkpoints and twenty-eight harness request
attempts within the existing thirty-two limit. It performed four local-chain
writes including setup and owner removal. Setup and direct-control RPC work are
separate from the Worker-read count. The full report used lossless compact JSON:
57,451 bytes under the same 64 KiB cap, with all fields and assertions retained.
Fresh sealed input digests matched all compiler inputs; source/compile continuity,
record/expiry preservation and recorded-process teardown passed. The failed
namespace was not replayed.

This is a private configured browser consumer, not a checked-in command or CI
gate. It does not qualify the Safu App's native integration, complete Transaction
Service reads, public transport, physical wallets, billed runtime or production
activation. Native coordination, API compatibility, publishers and diagnostics
remain off in production.

## Retained confirmation-list local qualification — 25 October 2026

The current source implements API Kit 5.0.4 `getTransactionConfirmations` at the
v1 confirmations GET above. Both default-off feature gates, explicit bearer and
configured chain/Safe scope remain required. The existing native detail action
reads the retained record; shared Core validation and exact scope/hash checks
precede projection. No new index, proposal storage, RPC inspection or TTL refresh
is added. Read-rate ledger and alarm-repair bookkeeping may still occur.

The response contains `count` and `results`; each row has `owner`,
`submissionDate` from retained `confirmedAt`, the original `signature` and
`signatureType`. Core validates Safe EOA wire encoding: v=27/28 maps to `EOA`,
v=31/32 to `ETH_SIGN`. This labels the encoding, not the wallet's original method.
Optional pagination links, transaction hash and confirmation type are omitted;
no absent evidence is fabricated. The complete single retained record stays
within the existing 256-confirmation and record-response bounds. Pagination and
all other query parameters are refused rather than silently ignored.

These are historical admissions, including signatures from a subsequently
removed owner. They do not establish current membership, a usable quorum or
execution status. Proposal bytes, revision and fixed expiry are not renewed by
the GET. Missing retained identity returns 404, expired identity 410, disallowed
scope 403 and missing credential 401; gates off return 404. Malformed paths,
unknown or duplicate queries and invalid/oversized peer responses remain explicit
refusals. In that #232 epoch, Safe info, transaction detail, general/pending lists
and next nonce returned 501. The later #234 SafeInfo implementation changes only info;
no complete Transaction Service claim is introduced.

All 43 focused HTTP tests and the required check passed. The cases cover EOA and
ETH_SIGN history, restart, removed-owner refusal, unchanged proposal rows/expiry,
authentication, cross-Safe scope, queries, missing/expired identity and malformed,
wrong-hash, wrong-scope, non-200 or oversized peers. Aborting a blocked peer body
canceled the reader and refused a DTO without inspection or SQL; this is a local
cancellation case, not public-transport qualification. A DTO boundary case
used 256 distinct genuine synthetic EOA signatures verified through shared Core,
then checked all returned identities, signatures and the existing byte bound.
It is not a full-store or 256-admission capacity result. An initial lint-only
check failure was corrected with sequential reductions, preserving assertions
and limits.

All five injected SDK profiles passed again: 32 default, four configured-Safe,
32 rate-limit, four current-owner and fifteen pagination-revision requests, or
87 calls including native REST reads. The existing confirmation GET positions
now assert retained history without growing those budgets. Earlier successful
reports remain dated; they are not relabelled as testing the new endpoint.

The original ordinary SDK/owned-Safe profile passed four functional HTTP requests,
fourteen Worker RPC reads and three SQL/alarm checkpoints. A separate new
`--confirmations-history` run passed seven functional HTTP requests with the same
fourteen Worker RPC reads, three checkpoints and 120-second actor deadline. It
used the unmodified installed API Kit 5.0.4 over real local Worker HTTP/SQLite and
an owned official Safe 1.5.0. Its functional statuses were
201/200/200/422/200/200/200. Three SDK history GETs, before actual local owner
removal, after removal and after Worker restart, returned exactly the same
one-signer owner/signature/admission-date/EOA record. Fresh current-owner admission
still rejected that signer's write with 422. Native record bytes, original
creation/expiry, index/revision and alarm evidence were unchanged. The history
GETs added no Worker inspection RPC; the two seven-RPC waves remained admission
and the refused write. Read-rate counts advanced 3/6/7 across the checkpoints,
so this is not a zero-SQL/alarm-mutation claim.

The new run used four health probes under the unchanged maximum of twenty, and
retained the existing HTTP packet-response limits of 1 MiB each / 4 MiB aggregate
and RPC request/response aggregates of 64 KiB each. Its `responseBytes` value was
8,926 bytes for `packet()` reads, including readiness/native/checkpoints; it does
not count SDK transport response bodies and is not combined HTTP traffic. The
three SDK history values and actual Worker request census were checked
separately. Source snapshots matched before and after; owned Workers were stopped
intentionally, so successful cleanup is not an all-natural-child-exit claim.

After frozen installation, building Core and selecting the repository's pinned
Node, use a fresh absolute report path outside the repository for this separate
profile:

```sh
SAFU_NATIVE_OWNED_CHAIN_REPORT="$CONFIRMATION_HISTORY_REPORT_PATH" \
  node apps/service/test/native-coordination-owned-chain.fixture.mjs --confirmations-history
```

Omitting the argument retains the original four-request profile. The new run
adds no signing-method retry, hosted fallback, public-provider request, browser
claim or production authority. It does not expand the release #227 browser
qualification. The workspace test command passed sixteen tasks, eleven cached,
including 35 service files and 1,460 service tests. The separate three-minute
history-profile CI step is part of the accepted source/main checks.

PR #232 merged as `1d5cc53ab4203a347b8ae7a8249c71475aa82aac`; all sixteen source
and sixteen distinct main checks passed. Its fresh immutable build reproduced
714 source entries and 275 generated output roles. One App deployment then
passed nine BEFORE, nine AFTER and 140 exact static reads (158 operator GETs)
plus one deployment CLI. Worker `6e7a95fb-5aeb-421d-be2e-58f6309a5357` serves
100% traffic. Original retained bytes/expiry, settings and disabled routes were
preserved. Marketing assets were unchanged; there was no Marketing deployment
or fresh Marketing version query.

Native coordination and API compatibility remain disabled in production. This
release keeps the qualified code behind those gates. Current-owner write
validation remains separate
from historical reads. Complete Transaction Service compatibility, App native
integration, public transport, physical wallets and activation remain separate
gates.

## SafeInfo qualification and release #234

SafeInfo passed its local qualification, all 32 distinct source/main checks and
immutable release qualification, then deployed in #234. The release and retained
production settings are recorded in [implementation state](STATE.md). Native
coordination and owner API gates remain off. The local code and docs-only epochs
below remain dated evidence; historical #232 and earlier 87-call results keep
their original scope and are not promoted to cover this feature.

Authenticated `GET /v1/safes/{safe}/` returns exactly `address`, `nonce`,
`threshold`, `owners`, `singleton`, `modules`, `fallbackHandler`, `guard` and
`version`. Both feature flags, explicit custom-host Bearer and configured
chain/Safe scope are checked; the nested Safe must match. Queries are refused.
The DO and gateway independently validate the scoped envelope and 16 KiB DTO.
Owners are unique/nonzero/nonsentinel, at most 256, with a valid threshold;
modules must be complete and at most 16. Unavailable fields are not mapped to
zero/empty; only actually observed zero guard/fallback slots become zero addresses.
Responses are no-store/nosniff. Unsupported version/runtime returns 422;
incoherent or malformed peer/snapshot data refuses 503, including same-scope 1.4.0.

Each successful read uses 17 client methods, at most four simultaneously:
two chain IDs, four block headers, six calls, three storage reads and two code
reads. A validated opening header precedes the state calls. Complete extension
headers and the final explicit-height header must agree with that opening
number/hash; official proxy/singleton runtime attestation supports 1.3.0, 1.4.1 and
1.5.0 here, with 1.4.0 explicitly refused. This is numeric-height bracketing,
not an atomic/hash-bound snapshot, finality proof, current quorum authorization
or authority to sign/execute. Every started read stays owned until physical
settlement; the existing two native action permits are retained after an abort
response while work remains in flight.

The fixed 716-entry code epoch passed the required check, 76 focused tests,
ten forced build tasks and sixteen workspace test tasks. The service ran
1,493 tests across 36 files. Earlier unsuccessful checks remain separate failed
epochs. Five injected API Kit 5.0.4 profiles passed
35 default, four configured-Safe, 32 rate, four current-owner and 15 pagination
requests: 90 total. Four default info reads and one pagination info read returned
synthetic nine-field DTOs; these are callback/serialization evidence, not fresh
RPC state. Default 35 reconciles 23 admitted namespace calls and 23 durable
attempts with 12 pre-admission refusals. The native singleton's 30-per-minute
ledger is shared across scopes, not per Safe; serial calls do not prove permit
saturation. Exact auth/scope/error/query/signature/cursor/refusal behavior remains.

All three ordinary SDK/Worker/SQLite/owned official Safe 1.5 profiles passed
separately on that code epoch:

| Profile                       | Functional HTTP | Worker RPC | SQL/alarm checkpoints |
| ----------------------------- | --------------: | ---------: | --------------------: |
| Original owner-removal        |               4 |         14 |                     3 |
| Retained confirmation history |               7 |         14 |                     3 |
| SafeInfo (`--safe-info`)      |               9 |         82 |                     3 |

The SafeInfo run retains the four existing owned contract transactions and
120-second actor deadline. Actual removal consumes nonce 0; fresh info changes
nonce 0→1 and owners 3→2 with threshold 2, then survives same-SQLite Worker restart.
The former owner's exact signature still receives 422; original proposal,
signature/observation, revision/index, creation/expiry and alarm remain unchanged.
Three returned decoded DTOs total 1,206 bytes. A fourth internal info 200 precedes
`getNextNonce`'s pending 501; it is not a successful next nonce or an additional
returned DTO. The nine functional statuses are 201/200/200/422/200/200/200/200/501.
The 82 decoded Worker RPC calls peak at four in flight and report 210,436 RPC
response bytes. Pending/detail/general SDK reads still refuse 501 rather than
returning fabricated empty coverage.

The new owned profile alone allows 64 KiB per RPC response and 512 KiB aggregate;
old profiles keep their 16 KiB response and 64 KiB aggregate bounds. These are local
fixture limits. Production transport remains 1 MiB per RPC response; a 17-call
read has no new tighter aggregate limit (the sum of those ceilings is 17 MiB).
The 8,926-byte `responseBytes` counter covers `packet()` readiness/native/checkpoint
reads and excludes SDK wire bodies. Decoded-object bytes are not raw HTTP bytes,
and exact SDK query serialization is established by the separate injected run.
No provider billing, public-chain/device, browser, complete STS or activation
claim follows from these counters.

After pinned installation and build, run the isolated profile with a new external
report destination:

```sh
SAFU_NATIVE_OWNED_CHAIN_REPORT="$SAFE_INFO_REPORT_PATH" \
  node apps/service/test/native-coordination-owned-chain.fixture.mjs --safe-info
```

The separate three-minute SafeInfo step is included in #234's passed source/main
CI gates. Existing stream/abort cancellation tests passed; shared JSON
reading still lacks proven cleanup on declared-size early refusal. No runtime
leak was observed. Bounded cleanup/physical-settlement handling remains an
explicit follow-up before Native activation; a potentially hanging bare
`await cancel()` is not a completed fix. Local qualification does not activate
production Native/API routes, grant fresh Safe authority or establish full STS
compatibility.

[sdk]: https://github.com/safe-global/safe-core-sdk/blob/acdc766b59d2799d9a87f82f0d3e76d1e6f3abe4/packages/api-kit/src/SafeApiKit.ts
[transport]: https://github.com/safe-global/safe-core-sdk/blob/acdc766b59d2799d9a87f82f0d3e76d1e6f3abe4/packages/api-kit/src/utils/httpRequests.ts
