# Safe workflow parity

Safu's product goal is to cover the useful Safe account experience with a simpler
interface and independent coordination. Familiar journeys should work without
requiring users to understand indexers, calldata formats, browser caches or
provider configuration. Safu keeps its own visual language and omits promotions
and unrelated commercial services.

This is a product audit and ordered delivery plan, not a claim that every feature
below exists. [STATE.md](STATE.md) records implemented behavior and release gates.
The source includes the account-route and unified-holdings pass described below.
Local/native checks, personal Depot CI and production readback remain distinct;
source support alone does not establish rollout.

The [20 October coordination/backend source recheck](#coordination-and-backend-source-recheck-20-october-2026)
adds an implementation inventory and the next three backend slices. Older dated
rollout evidence below remains historical; this research does not relabel it.

## Complete current route comparison

The [21 October route inventory](safe-route-parity/README.md) supersedes the
older summary below for current source coverage: all 66 page files in Safe
web-v1.103.0, including internal/error/redirect entries, plus two separately
classified unreleased development additions. Three chapters compare actual Safu
routes, reachable modal flows, state/recovery/accessibility expectations and
backend contracts. This is source evidence, not current hosted Safe UI or full
feature acceptance. The historical observations below retain their original scope.

## Reference and method

The official Safe frontend was inspected from an unchanged local checkout at
[`6d27e4e97135b4012933af5c442c15720025cb27`](https://github.com/safe-global/safe-wallet-monorepo/tree/6d27e4e97135b4012933af5c442c15720025cb27/apps/web).
A read-only local Chromium session on 16 October 2026 inspected Home, Assets,
Queue, History and Settings for a public Ethereum Safe. It used no connected
wallet and performed no approval, execution or account change. Public gateway
content loaded, but the local development frontend also reported a blockchain
connection warning and fetch failures. That session establishes layout and
navigation evidence; it does not prove upstream signing, simulations, mobile
behavior or queue completeness.

The relevant primary-source entry points are
[Home](https://github.com/safe-global/safe-wallet-monorepo/blob/6d27e4e97135b4012933af5c442c15720025cb27/apps/web/src/pages/home.tsx),
[Assets](https://github.com/safe-global/safe-wallet-monorepo/blob/6d27e4e97135b4012933af5c442c15720025cb27/apps/web/src/pages/balances/index.tsx),
[Queue](https://github.com/safe-global/safe-wallet-monorepo/blob/6d27e4e97135b4012933af5c442c15720025cb27/apps/web/src/pages/transactions/queue.tsx),
[History](https://github.com/safe-global/safe-wallet-monorepo/blob/6d27e4e97135b4012933af5c442c15720025cb27/apps/web/src/pages/transactions/history.tsx),
[transaction details](https://github.com/safe-global/safe-wallet-monorepo/blob/6d27e4e97135b4012933af5c442c15720025cb27/apps/web/src/pages/transactions/tx.tsx),
and [Setup](https://github.com/safe-global/safe-wallet-monorepo/blob/6d27e4e97135b4012933af5c442c15720025cb27/apps/web/src/pages/settings/setup.tsx).
Safe's frontend is GPL-3.0. These are workflow references; Safu's MIT components,
styles, icons and assets are independently implemented.

## Workflow inventory, 18 October 2026

A route or generic contract-call primitive does not establish guided workflow
parity. The inventory below distinguishes released behavior from work that still
needs implementation, qualification or rollout. Refer to [STATE](STATE.md) for the
exact deployed source and evidence; local acceptance does not prove physical-wallet
compatibility or public-chain execution.

| Workflow                        | Present capability                                                                             | Remaining work                                                                                                   |
| ------------------------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Find, import and switch Safes   | Released address/owner discovery, explicit selection, aliases and picker                       | Partial index coverage; no shared cross-device account list                                                      |
| Overview                        | Released compact mobile shell, counterparties, portfolio estimates and visible queue freshness | Concrete protocol positions; cross-device coordination                                                           |
| Assets and Receive              | Released native/ERC-20 holdings, bounded discovery, QR                                         | NFT holdings/transfers and position accounting                                                                   |
| Contacts                        | Released local chain-aware address book                                                        | Shared/team book and cross-device synchronization                                                                |
| Queue                           | Released imported proposals, audit timeline, inline details and visible queue freshness        | Arbitrary competing replacement workflow                                                                         |
| History                         | Released unified multisig/incoming History with filters and exact links; local observed export | Observed-export release, module/NFT activity and broader history coverage                                        |
| Transaction and signature links | Released account/hash/owner routes and incoming log/trace links                                | Independently retained cold retrieval                                                                            |
| Send and contract calls         | Released native/token payments, supported scalar ABI calls and raw input                       | Complex ABI argument authoring                                                                                   |
| Batch builder                   | Released mixed two-to-eight-call composition and Builder import                                | Reusable payment/batch templates                                                                                 |
| Approval collection             | Released EOA signing, checked file exchange and current quorum                                 | Durable multi-device coordination and automatic approved-hash/contract-owner support                             |
| Transaction audit log           | Released compact timeline in Queue/History and Review                                          | Publication and replacement events after those workflows exist; retained multi-observation dates remain separate |
| Simulation                      | Released unsigned-draft/quorum previews and canonical Error/Panic explanations                 | Nested calls, custom errors and attributable asset effects                                                       |
| Execution and recovery          | Released explicit fee-payer submission and checked outcome monitoring                          | Production publication/discovery and independent reconstruction activation                                       |
| Reject/cancel/replace           | Released guided same-nonce rejection through ordinary Review                                   | Arbitrary replacements and broader conflict resolution                                                           |
| Owners and threshold            | Released policy reads and guided owner/threshold changes                                       | Guided advanced administration with independent authority review                                                 |
| Advanced settings               | Released read-only extension observations, generic calls and decoded administration intents    | Guided upgrades, modules, guards and fallback handlers with authority review                                     |
| Permissions                     | Existing quorum-based actions                                                                  | Spending-limit/delegated policies and their revocation                                                           |
| Connected applications          | Existing proposal import                                                                       | Scoped WalletConnect requests, session permissions/revocation and Safe Apps                                      |
| Messages and nested owners      | Transaction EOA signatures only                                                                | Distinct message domain, EIP-1271 and mixed contract-owner verification                                          |
| Account creation                | Import-first product                                                                           | Verified factory/setup/deployment and multi-chain creation                                                       |
| Shared operations               | Local saved state and in-page feedback                                                         | Opt-in notifications, shared roles and confidential transaction context                                          |

The audit timeline, guided cancellation, owner/threshold governance and dense
Overview are live in PR #81 source `5f6b60d9f1da657c311bbf89908e27ae9d48e491`,
Worker `110d013b-38ca-4f40-8dc1-855d589e7d3c`, with protected readback recorded in
[STATE](STATE.md). PR #84 adds visible queue freshness on source
`b744c23d48c7c2f15b2dad3005762c8e185c3e08`, Worker
`ae8e961f-e4a2-4452-b1e0-ce45cbab5a9a`, retaining PR #83 revert interpretation.
All seven PR/exact-main checks and both-origin asset, live Safe/draft/token,
protected runtime and warm-cache readbacks passed.
PR #85 ships the initial incoming reader on source
`9644b5ec76935ab1011b10e666434084b075426b`, Worker
`b27a0a16-6615-4111-a5a3-1fe5146e6215`, after all seven PR/exact-main checks.
A live bounded job returned eight valid records with distinct same-transaction
logs and partial coverage, then acknowledged deletion. Both-origin assets and
live Safe/draft/token, protected-runtime and warm-cache checks passed. Unified
chronological presentation and incoming links have local and independent-review
evidence; their own protected CI and rollout remain.

The next core workflow gaps include durable coordination, simulation effects and
useful position views. Each milestone needs a complete representative journey: initial state, successful action, refusal,
recovery, exact links, responsive layout and evidence provenance. Do not mark a
workflow complete merely because the underlying calldata can be entered manually.
Swap/bridge/staking storefronts and promotions remain lower priority than these
account-management and transaction workflows.

Every parity milestone must inspect the complete rendered journey: list summary,
expanded meaning, audit events and primary action, then direct-link detail and
recovery. Record defaults, successful and refused actions, keyboard/outside-click
behavior and mobile/desktop density. Check these against the reference before
implementation and again after rendering. A named component or route is not
acceptance evidence, and users should not have to supply each missing interaction.

An audit timeline must correlate every imported date with the exact owner and
signature, preserve unknown dates and distinguish reported source events from
checked signatures and receipts. Source retrieval time is not signing time. A
connected wallet is not an inferred creator. A submitted hash is not a successful
execution; a copied signature is not revoked by deleting its local display.

## Existing capabilities to make coherent first

| Journey                            | Existing Safu capability                                                                                                                  | Required product experience and acceptance                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Find and import accounts           | Optional owner discovery through Safe's index; explicit selection with fresh ownership reads; manual address import; local aliases        | Connect once, select accounts and name them in one flow. Explain partial coverage beside the relevant network. Imported pending/history and asset reads begin automatically. Viewing an account by public link must not silently save it as a bookmark or request wallet permission.                                                                                                                                               |
| Move around an account             | Persistent account context; Overview, Assets, Transactions and Settings; searchable local Safe picker                                     | Each destination has a stable account URL, supports native Back/Forward and opening another tab, and restores its own content after reload. An address always includes chain context. A stale account read cannot overwrite a newer route.                                                                                                                                                                                         |
| Check holdings and receive funds   | Native balance, fresh ERC-20 reads, provider discovery, manual tracking, local chain-aware QR                                             | Native currency and discovered/tracked tokens share one compact table. A discovered asset can be sent without first saving a tracking preference. Ordinary rows show readable amounts; full contract, exact amount, base units and observation context remain available in Details. Missing observations remain unavailable. Receive exposes the full address and correct chain without contacting a QR service.                   |
| Find a transaction                 | Imported pending/history pages; bounded automatic continuation; canonical hashes; offline calldata details                                | Queue and History are separate destinations. A row prioritizes nonce, meaningful action/amount and target. Details and an individual imported approval have public reference links. Unknown hashes, missing snapshots and partial history receive an explicit unavailable state, not a fabricated empty account or successful import. Links locate evidence; they do not carry proposal or signature bytes.                        |
| Prepare a payment or contract call | Native/token Send, exact Max, two-to-eight ordered native/ERC-20/contract-call batches, guided scalar ABI calls, canonical proposal files | New transaction offers one clear entry point into the supported workflows. Choose a token from current holdings rather than pasting it again. Preserve recipient/amount/arguments after preparation errors and Back. A valid contract target loads available ABI evidence automatically; raw import remains an advanced escape hatch. Offer only supported action and input types; keep raw import and source provenance explicit. |
| Review and coordinate approvals    | Canonical reconstruction; full fields/hash; current-owner checks; EOA signing; approval-file import/export; quorum-aware actions          | The main review explains what is being proposed and what action is next. Full signed fields, conflicting interpretations and source evidence remain inspectable. Imported signatures are verified before counting. Leaving an undownloaded approval asks once, preserves the exact proposal on Stay and restores focus. A link to an imported signature remains a candidate reference until verified.                              |
| Simulate and execute               | Existing direct RPC simulation, explicit fee-payer preparation/submission, accepted-hash monitoring and version-specific outcome checks   | Simulation is available at the appropriate prepared context without another manual data paste. Clearly separate simulation failure, wallet rejection, transaction submission, inclusion and checked Safe outcome. Monitoring resumes from the accepted reference without re-submitting. An execution-ready appearance never replaces a fresh nonce/owner/quorum check.                                                             |
| Understand and manage an account   | Read-only owners, threshold, version, nonce and network; local rename/removal                                                             | Keep infrequently used details in Settings. Alias edits do not require RPC or affect the account. Removing a bookmark is visibly distinct from changing owners or destroying an account. Unsupported governance actions are absent until implemented.                                                                                                                                                                              |

The visual baseline is one clear heading per destination, compact aligned rows,
consistent page width and type scale, and secondary disclosure for provenance and
raw fields. Use Safu's cream, green and lime palette and existing glyph system.
A denser interface must still retain errors, units, network disambiguation and
visible next actions. Do not make users dismiss routine explanatory panels before
they can work.

Review defaults keep the full Safe address, network, quorum snapshot and Safe
transaction hash visible. The transaction summary leads into the existing approval
and execution stages. Transaction data contains every signed field and the proposal
file; token details contain exact units, observed decimals and block provenance.
These disclosures change presentation only. Delegatecall and custom gas/refund
warnings stay outside them, with a direct action to inspect customized fields.
Manual decoder controls and provider notes are secondary; automatic root ABI
enrichment remains mounted, and interpretations, ambiguity, errors and cancellation
remain visible. Standalone offline transaction details retain their full raw view.

Default mobile Review was measured separately from deliberately expanded raw/batch
fixtures. A synthetic native transfer's approval action moved from about 2,000 px
to 870 px on a 390 px viewport. An unconnected token transfer uses about 1,028 px;
complex batches retain more content. These are controlled layout measurements,
not production timing or a promise that every proposal fits one screen. Native
checks separately open the actual disclosures and retain complete field/hash,
signature, quorum, refusal, focus and request-budget assertions.

## Ordered functional gaps

These are distinct milestones with independent consumers and acceptance gates.
They should not block cleanup of already-supported workflows or introduce
placeholder buttons.

1. **Human-readable counterparties and contract actions.** A local address book
   should label recipients, owners and contract targets throughout the same chain
   context. Labels are mutable display preferences, never address substitution or
   contract identity proof. Transaction rows should reuse the shared standard
   decoder and then bounded target-associated ABI evidence, with public selector
   candidates as a fallback. A custom function name must fit the complete calldata;
   a four-byte match alone is insufficient. Preserve ambiguity and raw bytes, and
   keep source labels secondary. Acceptance includes duplicate names on different
   chains, changed aliases, selector collisions, malformed dynamic arguments,
   incomplete ABI evidence, proxy uncertainty and a cancelled lookup after changing
   account. A name lookup must not delay access to the raw transaction.

2. **Simulation results useful for decisions.** Add a concise success/failure
   summary, nested calls, revert information and attributable asset changes where
   the provider actually supplies them. Evaluate Tenderly integration against the
   current Safe source/API behavior before choosing a provider-specific adapter.
   Keep private credentials in the Worker and bound request size, cost and time.
   A simulation must bind all transaction fields and its observed block/context;
   disclose any substituted sender or signatures. Acceptance distinguishes an
   outer successful call from a failed Safe execution and unavailable balance
   changes from zero changes. Simulation does not establish future state or
   authorize execution.

3. **Durable retrieval and predictable recovery.** Finite Worker import jobs and
   browser snapshots are not a permanent backend archive. Introduce a proper
   archive when the account/transaction view needs to survive browser loss, job
   expiry or long absence without refetching the source index. Keep one durable
   payload authority with bounded admission, explicit quotas and cancellation/
   deletion generations; do not create competing browser, queue and database
   truth. A cold transaction link must either retrieve its exact retained record
   or clearly state which evidence is unavailable. Public source retention and
   wallet-authenticated private drafts, approvals and alias sync require separate
   policies. Acceptance covers restart, expired jobs, concurrent tabs, quota
   exhaustion, deletion during an in-flight write and replayed stale generations.

4. **Advanced account governance.** Guided owner addition/removal/replacement and
   threshold changes are released. Supported contract upgrades, modules, guards
   and fallback handlers remain separate work; they must prepare normal reviewed
   Safe transactions through the same shared core. The consumer is account
   administration in Settings. Acceptance includes owner ordering, linked-list sentinel parameters,
   owner/threshold changes during review, the last-owner case, contract-version
   differences and explicit before/after effects. Module/guard changes need their
   own authority model and review; they are not cosmetic settings toggles.

5. **Broader activity and assets.** NFT holdings/transfers, incoming token/native
   transfers and module executions require distinct indexing and interpretation.
   Preserve multisig transaction hashes separately from execution hashes and
   transfer identities. A module execution does not imply owner approval; an NFT
   balance cannot reuse fungible-token precision. Acceptance covers unsupported
   networks, partial histories, duplicate events, pagination boundaries and
   metadata failures without third-party image tracking by default.

6. **Messages, integrations and account creation.** Safe signed messages and
   EIP-1271 verification, connected-app sessions, contract owners/passkeys and new
   account creation are separate functional gaps. Each needs a concrete consumer,
   scoped permissions and independent protocol fixtures before UI exposure.
   Messages must not be presented as Safe transactions. Account creation must
   verify the chosen released factory/singleton and resulting setup; deployment
   estimates and a button alone do not constitute support. Preserve current
   import-first workflows while building these capabilities.

Safu's onchain proposal/approval coordination is a further protocol milestone.
Local publisher fixtures and reconstruction do not establish a public deployment
or eliminate today's source-index dependency. Product copy and availability must
follow actual deployment, recovery and independent-client proof. Moving more
coordination onchain should improve recoverability without hiding payload gas,
retention or signature-privacy tradeoffs.

## Automatic defaults and explicit decisions

Start bounded read-only work once the current visible account/input is valid:
account reads, missing import categories, current asset observations, compatible
ABI evidence and monitoring of an already accepted execution reference. Reuse
settled observations within their existing lifetime. Stop avoidable queued work
on timeout, hidden sections, changed input, changed account or explicit cancel.
Failures do not start an unbounded retry loop or a sweep of every saved account.

Keep wallet connection/provider choice, account selection for saving, alias edits,
tracking/hiding preferences, signing, proposal publication, transaction submission,
account governance and destructive local reset explicit. Never reinterpret a
rejected signature request as permission to try another method. A route change,
copy, disclosure, Max fill or download request must not trigger a wallet action.
Download feedback means the browser was asked to save bytes, not proof of disk
persistence.

## Cross-cutting acceptance

- **Correctness and authority:** share parsing, hashing and signature packing
  through `packages/core`. Bind every view/lookup to chain, Safe, hash and complete
  transaction bytes. Display observations, source execution claims, decoded intent,
  signature candidates and simulation results remain separate from fresh execution
  authority. Do not deduplicate conflicting proposals by nonce.
- **Performance and cost:** measure entry/CSS transfer changes, current-account
  request counts, concurrency and worst-case calldata work. Bound provider reads,
  cache scopes, retries, page counts, payload sizes and retained evidence. Section
  navigation and settled dialog opening should make no extra account/wallet reads.
  Custom decoding cannot mount an unbounded per-row lookup fanout.
  Execution preparation and receipt monitoring cancel at the hidden visibility
  event. Advisory holdings/import reads still rely on React effect cleanup;
  closing their brief queued-work window is a remaining efficiency improvement,
  separate from proposal readiness and execution authority.
- **Reliability:** preserve drafts after recoverable failures, cancel stale reads,
  retain accepted submission references and show partial/unavailable states. A
  failed private API must leave independent file/receipt recovery accessible. Test
  storage loss/quota/reset and late responses, not only the successful workflow.
- **Privacy:** keep private provider credentials server-side. Public URLs identify
  account/hash/owner context only, never approval bytes, private calldata drafts,
  capabilities or API keys. Do not silently upload local aliases or approvals.
  Explain external display-evidence lookups in their disclosure rather than adding
  routine modal interruptions.
- **Mobile and accessibility:** test 320, 390, 1024 and 1440 widths in Chromium and
  WebKit. No horizontal page overflow, clipped amounts or inaccessible raw fields.
  All actions, tabs, disclosures, picker and dialogs need keyboard operation,
  meaningful labels, visible focus and correct focus restoration. Native links
  preserve modified clicks and Back/Forward. Reduced-motion and readable error
  states remain usable without relying on color alone.
- **Delivery:** compare quality findings with the merge base; retain the original
  cryptographic/refusal oracles and request budgets when adapting fixtures. Review
  integration independently, run required checks, then distinguish PR checks,
  merge, main checks, deployment, exact asset readback and live UI proof. Public
  transaction execution, physical-device compatibility and contract audit are
  separate evidence gates.

## Coordination and backend source recheck, 20 October 2026

This inventory compares actual source at Safu
`a9b320c285e72f25589d40b30b6d4158eec35831` with mature transaction-review and
coordination consumers. It extends this catalog rather than defining another
product roadmap. **Present** means an implemented source consumer; **partial**
means that only the stated bounded workflow exists; **missing** means no such
consumer was found. These labels do not independently establish release or live
acceptance. Concurrent header/Overview/Queue/argument and Builder-import followups
must pass their own qualification; they are not counted as finished here.

The transferable design is shared canonical validation, explicit evidence,
versioned advisory analysis and finite asynchronous work. Safu should independently
implement those capabilities with its existing core, Worker and offline handoff
boundaries. There is no dependency on another project's packages, accounts,
database, labels, signers, watched-account policy or infrastructure.

### Backend inventory

| Capability and consumer                           | Safu source state                                                                                                                                                                                      | Smallest useful followup and constraint                                                                                                                                                              |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Canonical transaction identity for every client   | **Present:** [core](../packages/core/src/index.ts) owns all fields, hashes, EOA recovery and signature encoding; App/CLI/service use it.                                                               | Keep one domain implementation. A new wire facade translates through core rather than duplicating validation.                                                                                        |
| Durable native proposal submission/discovery      | **Missing:** inspection/simulation are not persistence; [retained imports](../apps/service/src/retained-imports.ts) accept trusted public-source projections.                                          | **B2:** explicit canonical proposal/confirmation coordination for agents and another browser. Do not open trusted archive ingress to arbitrary client files.                                         |
| Native confirmation merging/current quorum        | **Partial:** checked local/file handoff and public publication evidence exist; no general server append/read API.                                                                                      | B2 needs idempotent recovered-owner writes, current-owner observations and competing-proposal handling; storage never broadcasts.                                                                    |
| Source ingestion with durable job lifecycle       | **Present:** [import jobs](../apps/service/src/import-job.ts) have capabilities, leases, generations, cancellation and ten-minute expiry.                                                              | Extend this owner when needed. Avoid a second generic queue, scheduler or permanent import ledger.                                                                                                   |
| Cold evidence retention and admission             | **Present:** [archive](../apps/service/src/retained-imports.ts), storage and admission preserve finite seven-day captures with exact scope/expiry.                                                     | Preserve original evidence and quotas. Retained observations are neither native submitted proposals nor complete current history.                                                                    |
| Proposal/hash/account indexes and pagination      | **Partial:** exact-hash retained observation reads and local activity projections exist.                                                                                                               | B2 needs native indexed discovery, declared filters and real continuation/coverage; API compatibility cannot manufacture counts or complete history.                                                 |
| Structural parse persistence                      | **Present:** import jobs already persist bounded canonical explanations.                                                                                                                               | Do not rebuild offline decoding or label this missing. **B3** adds explicit analysis-version/reanalysis ownership and optional enrichment.                                                           |
| Optional enrichment pipeline and reload reuse     | **Partial:** [directory](../apps/service/src/function-signatures.ts)/[ABI](../apps/service/src/contract-abi.ts) lookups and App caches exist; general persisted optional enrichment does not.          | B3 extends the existing job with independent source/enrichment status, finite attempts, context/version identity and cache-only reads.                                                               |
| Event scan cursors/backfill/replay fences         | **Partial:** [publication jobs](../apps/service/src/publication-job.ts) retain range/cursor/generation/anchor state; public publisher activation remains separately held.                              | Reuse bounded confirmed-range/anchor checks for the next real chain-event consumer. No unbounded genesis scan or adoption of an unrelated event bus.                                                 |
| Reorg/finality/outcome evidence                   | **Present within supported scope:** [publication history](../packages/core/src/publication-history.ts) and [outcomes](../packages/core/src/execution-outcome.ts) bind chain/block/receipt/log context. | Any broader index needs explicit canonicality, rewind and finality policy. Never replace unknown historical state with latest state.                                                                 |
| Provider selection and credential isolation       | **Present:** configured server RPC, selected-chain checks, bounded transport; no caller provider URL or signing key ingress.                                                                           | Preserve chain/provider/block separation. New sources require their own current capability and privacy/cost evidence.                                                                                |
| Admission, cancellation and fairness              | **Present controls / partial attribution:** shared eight-read ceiling, two indexed/two simulation sublimits, bounded rates/deadlines and aborted queued-work controls.                                 | **B1:** identify actual `busy` occupiers before changing scheduling or capacity. No blanket retries or higher ceiling from a screenshot.                                                             |
| Caches/coalescing                                 | **Present in bounded consumers:** ABI/selector/metadata caches, App generation and optional evidence reuse.                                                                                            | Measure a demonstrated duplicate read before coalescing; separate immutable content from chain/address/runtime/block/version observations and caller cancellation.                                   |
| Action requests, attempts and audit history       | **Partial:** [timeline](../apps/app/src/transaction-timeline.ts), [submission state](../apps/app/src/submission.ts) and exact outcome monitoring are local/source-evidence flows.                      | Attach bounded append-only accepted/refused/observed events to native coordination when a shared consumer needs them; no claim that mutable attempts are immutable audit evidence.                   |
| Readiness versus signing versus execution         | **Present:** inspection/current quorum, explicit caller signing, fee-payer preparation and checked submission/outcome are distinct.                                                                    | Keep material-context invalidation and fresh checks. Neither persisted readiness, parser output nor simulation grants authority.                                                                     |
| Entity/label registry with provenance             | **Partial:** local chain-scoped contacts plus code-associated ABI, token and selector evidence.                                                                                                        | Inject optional public context with source/version/block/expiry; do not import an operational address registry or let aliases change signed identities.                                              |
| Historical before/after configuration             | **Partial:** requested governance intents and block-bound extension observations; no generic historical config-diff engine.                                                                            | Add one independently attested reader for a named settings/upgrade consumer; intended, simulated and landed changes remain distinct.                                                                 |
| Private read scope and authenticated drafts       | **Missing as a shared product:** current public evidence and browser-local preferences have different boundaries.                                                                                      | Only add auth for an actual private store. Public inspect/offline files need no mandatory wallet login; nested read membership must not grant signing capability.                                    |
| Reviewer findings/revisions/dispositions          | **Missing:** no shared reviewer-statement workflow; [attestation research](eas-research.md) is a proposal.                                                                                             | Later opt-in advisory consumer, exact subject/version, finite history and explicit reviewer identity. No AI verdict or third-party statement authorizes signing.                                     |
| Operational observability and abuse diagnosis     | **Partial:** safe public error categories and source/refusal tests exist; actual busy attribution remains unresolved in [STATE](STATE.md).                                                             | B1 adds low-cardinality closed phase/category/outcome/duration evidence with strict redaction and a bounded telemetry cost. No raw payload, URL, IP, signature or account labels.                    |
| Agent/SDK and compatibility contract              | **Partial:** local CLI and native HTTP inspection/recovery exist; generic proposal coordination and client generation are planned.                                                                     | Follow [the compatibility gap matrix](safe-transaction-service-compatibility.md) and [generation experiment](api-generation-research.md); neither adapter nor generator is shipped by this research. |
| Deployment, failure evidence and rollout controls | **Present:** frozen builds, required personal CI, immutable release/readback, protected namespace/settings continuity and finite native supervisors.                                                   | Extend existing delivery evidence. No unrelated Kubernetes/database/secret-management stack is needed; preserve failed attempts and measure actual Worker CPU/cost.                                  |

### Review and workflow inventory

| Capability and consumer                                     | Safu source state                                                                                                                               | Next useful scope                                                                                                                                           |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One structured action model across summaries/details        | **Present:** [analysis/intents](../packages/core/src/transaction-intents.ts), local summaries and shared renderers preserve exact path/context. | Version new output when semantics change; avoid list/detail disagreement and duplicate wrapper/child actions.                                               |
| Recursive MultiSend review                                  | **Present:** bounded tree, exact raw fields, order/delegatecall warnings and immediate Review child candidates.                                 | Automatic deeper/Queue/History enrichment is still partial; encoded bytes are not automatically executed children.                                          |
| Named ABI arguments/tuple-array values                      | **Present for bounded decoding:** exact values, contacts and selectable text; authoring supports a narrower set.                                | Current readability followup first. Complex argument authoring requires a concrete composer consumer and refusal fixtures.                                  |
| Ownership, roles and upgrades                               | **Present as qualified request interpretations:** owner/role and upgrade shapes; guided Safe owners/threshold are separate.                     | No asserted interface, proxy dispatch/storage compatibility or landed effect from selector matching.                                                        |
| Timelock and permission operations                          | **Partial:** single schedule/execute/cancel interpretations; no bounded batch or AccessManager workflow.                                        | First parser addition: `scheduleBatch`/`executeBatch` with compiler/hash oracles and explicit encoded-call context; then a named permission consumer.       |
| Protocol-specific routing and remote calls                  | **Missing general workflow:** unknown calls/raw bytes remain reviewable.                                                                        | Add only an identified public protocol consumer with chain/destination/source context and independent fixtures. No private configuration/deployment maps.   |
| Useful simulation/failure explanation                       | **Partial:** unsigned-draft and exact-quorum previews, standard Error/Panic; no qualified custom-error/asset-effect/call-trace consumer.        | Reuse existing ABI/revert evidence for a bounded custom-error interpretation before choosing a new provider; trace/effects need capability proof.           |
| Before/after and risk presentation                          | **Partial:** requested changes, warnings and exact evidence are visible.                                                                        | Show one proven config diff/effect consumer with unavailable-versus-zero semantics. Avoid a universal risk score or optimistic green approval state.        |
| Dense queue, details and multi-row comparison               | **Present with current followups:** nonce/competition/approval/source metadata and inline details.                                              | Qualify pending UI refinements and independent expansion against unchanged cases/requests; no new index for visual density.                                 |
| Signer scope, freshness and hardware recovery               | **Partial:** fresh EOA ownership/hash checks, explicit wallet selection and refusal semantics; device/contract-owner acceptance remains open.   | Device-qualified explicit method recovery only; never silently retry signing, copy server-custody providers or borrow another account's membership.         |
| Another signer's approvals/reload                           | **Partial:** files/current imported observations and visible refresh; no native shared coordination.                                            | B2 provides exact native discover/readback, then update the current Review through existing material-context guards rather than unconditional polling.      |
| Ordinary proposal-and-approvals handoff                     | **Present:** [handoff](../apps/app/src/proposal-approval-handoff.ts), download/import and explicit proposal-only recovery paths already exist.  | Do not implement a duplicate export. Broader independent-host/device recovery remains a distinct qualification gap.                                         |
| Cross-account worklist                                      | **Present for local hydrated observations:** [inbox](../apps/app/src/cross-safe-inbox.ts) has explicit coverage and bounded visible summaries.  | Shared live signer-scoped work needs native coordination/auth and request budgets; never fan out every saved account on selection.                          |
| Submission receipt recovery and attempts                    | **Present within current App flow:** accepted references resume checks, never resubmit; receipts are checked against exact expected outcomes.   | Shared durable attempts come after B2; do not infer a failed broadcast from timeout or reuse unrelated chain-specific resumers.                             |
| Reviewer/comment/notification workflows                     | **Missing shared workflow:** local contacts/labels and source dates are not collaboration records.                                              | Opt-in exact-subject reviewer statements or notifications only after durable consumer and privacy/delivery policies exist.                                  |
| NFT/module/message/contract-owner/account-creation journeys | **Missing or partial as separately listed above.**                                                                                              | Preserve the existing functional-gap catalog; a generic calldata screen is not guided workflow parity. These are independent authority/indexing milestones. |

### Next three backend code slices

These are implementation priorities alongside the current UI and Builder fixes,
not completed research checkboxes. B1 now has an opt-in implementation with local
checks/build and 1,371 service tests passing; its [diagnostics contract](read-admission-diagnostics.md)
keeps collection off by default. Production attribution is still open. Each slice requires
review, focused refusal/behavior tests, full required checks, CI and appropriate
rollout/readback. Production configuration changes remain explicit.

**B1 — attribute admission refusals in the existing request owner.** Extend
`apps/service/src/index.ts` at `withRead` and its error boundary, with focused
`apps/service/test/service.test.ts` controls. Record the closed route/category,
admitted/refused/timeout/abort/completed outcome, existing slot counts and bounded
duration/phase; correlate using a service-generated bounded identifier only if
needed. Emit a fixed maximum of small events per request and avoid dynamic labels,
raw query/body/error objects, client identity or provider URLs. Keep all eight/two/
two ceilings, rates, deadlines and retry behavior unchanged. A local injected
observer must reproduce full shared slots, indexed-only saturation, simulation
saturation, unrelated capacity, abort/body-read release and upstream throttling as
distinct cases, without added RPC/storage calls. Measure event bytes/CPU and prove
redaction using malicious reflected errors. Then qualify a bounded personal
production telemetry window and report coverage; disabled/empty logs prove no
absence of refusals. Use that evidence to choose exactly one scheduling fix, if
one is justified, instead of raising capacity preemptively.

**B2 — canonical native proposal/confirmation admission and retrieval.** Start
with a core contract and one service-owned store module for the API/agent and
second-browser consumer. The input is the canonical proposal plus supported
externally produced EOA approvals; fresh selected-chain/Safe reads and core
hash/signature recovery validate it. Define one authoritative native record keyed
by chain/Safe/hash, owner deduplication, conflicting-signature policy, same-nonce
competitors, immutable signed fields, fixed retention and idempotent retry rules.
Keep trusted source captures/readback intact; choose storage placement against
their actual trust/quota model rather than duplicating records or silently
repurposing the archive. Admission must bound per-request/per-Safe/global bytes,
proposals, signatures, concurrent work and expiry cleanup before exposing writes.
Use the current 1 MiB/128 KiB/256-signature maxima as upper constraints, not proof
that verification fits the 250 ms deployed CPU limit. Qualify the actual proposed
maximum or explicitly narrow the new profile before activation.

First prove a synthetic two-owner proposal → second confirmation → fresh-browser
discovery → exact file export roundtrip across Worker/storage restart. Add wrong
chain/Safe/hash/all-field mutation, removed owner, consumed/future nonce, competing
hashes, repeated/lost-response POST, simultaneous approvals, malformed/oversized
input, expiry/quota exhaustion and cancellation-before-commit controls. Failed
requests leave no partial record/reservation/alarm. No server key, signer, relay,
chain broadcast or implicit private-draft policy is added. Only then implement
the explicitly selected [Safe API compatibility profile](safe-transaction-service-compatibility.md)
and caller tests; a partial imported view cannot back a complete native index.

**B3 — version optional analysis inside the existing finite import job.** Extend
`packages/core/src/import-job.ts` and `apps/service/src/import-job.ts`, preserving
already-persisted structural explanations. Add explicit parser/evidence version
and separate enrichment state; begin with at most four selector lookups per job
and one bounded aggregate read for the reload consumer already recorded in the
worklist. Reuse current directory/schema/transport boundaries, keep optional
enrichment capacity outside source/RPC slots, and bind cached output to exact
chain/Safe/hash/path/runtime or code evidence where applicable. Reanalysis derives
new advisory output without rewriting source bytes, changing historical meaning,
renewing the ten-minute job/seven-day capture or replenishing a spent generation.
Atomic generation/lease fences must reject late cancelled/stale publication.
Tests cover unavailable provider, collision/incomplete candidates, four/five
attempt boundary, restart/reload, version change, expired/cancelled jobs and source
success with enrichment failure. Measure maximum CPU, response/storage bytes and
request count; raw transaction inspection and signing remain usable on failure.

The next small **core/UI** slice is bounded timelock-batch interpretation, followed
by ABI-qualified custom-error explanation. Those consumers fill concrete review
gaps while B2's storage contract is designed; neither needs private packages,
new provider credentials or blanket protocol expansion. Broader traces, historical
configuration, protocol-specific actions and advisory reviews follow their own
measured consumers. Existing comprehensive security/performance audit gates remain
open and are not replaced by this source study.

### Patterns deliberately not transplanted

An operator signer/key service, organization bootstrap/allowlisted-wallet policy,
internal repair/admin endpoint, multi-protocol graph database, notification bus,
privileged role network, large private-detail byte budget or deployment topology
is not a Safu feature merely because it exists elsewhere. Reuse the invariants
when an actual consumer appears, not those systems or their parameters. Public
observation, private draft access, owner approval, simulation, chain submission
and outcome verification keep distinct authority. Protocol integrations require
public upstream evidence and independent implementations; they cannot depend on
another project's operational registry or infrastructure.
