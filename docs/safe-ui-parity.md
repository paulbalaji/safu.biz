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
