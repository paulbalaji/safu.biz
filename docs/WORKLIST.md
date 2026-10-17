# Product worklist

Updated 2026-10-17. This is the working backlog, not a list of shipped promises.
Check off delivery only after its stated verification and release gates pass.
Detailed implementation evidence and public-chain limits live in [STATE](STATE.md).

## Active

- [x] Rebuild Overview around estimated portfolio value, compact top assets and
      decoded pending transactions, with Send/Receive beside the balance. Reuse
      current observations and quotes without duplicate reads, mark partial
      valuations, and keep nonce blockers separate from verified signing readiness.
      Chromium/WebKit checks at four widths passed. [PR #66](https://github.com/paulbalaji/safu.biz/pull/66)
      passed required PR and exact-main checks, then deployed as Worker
      `3270771d-58ff-4e74-8d6d-dd1137d25d3a`. Both HTTPS origins serve matching
      built assets; 31-chain metadata and a live Safe read passed.
- [x] Parallelize Depot verification without dropping commands, assertions,
      comparison history or pins. [PR #65](https://github.com/paulbalaji/safu.biz/pull/65)
      passed the strict aggregate and exact-main checks; its longest verification
      job took 6m6s, compared with the measured 18m15s serial run. Required branch
      checks and production permissions stayed unchanged.
- [x] Ship [PR #63](https://github.com/paulbalaji/safu.biz/pull/63): summary-body
      expansion, compact decoded details and desktop approval sidebar, `#N` labels,
      collapsed batch calls, and concise source/storage information. Local app tests,
      quality checks, four-width activity fixtures and Chromium/WebKit workspace
      checks passed. Required checks, merge and exact-main checks passed; Worker
      version `69d5f921-f806-40e5-9c25-e69db97d4f53` serves matching built assets on
      both production origins. HTTPS, 31-chain metadata and a live Safe read passed.
- [x] Consolidate the navbar into one connect/change-wallet control. Preserve
      held-request cancellation, provider identity and wallet-request exclusion.
- [x] Replace the centered Safe switcher modal with an anchored searchable
      dropdown. Verify outside click, Escape, keyboard selection, focus return,
      viewport placement and approval-loss guards in Chromium and WebKit.
- [x] Rebalance Review: compact account identity, transaction meaning on the
      left, approvals/signing/execution controls on the right; stack on mobile.
      Preserve exact fields, warnings, quorum ordering and one signing control.
- [x] Deliver generic actions and intent explanations from canonical bytes:
      Safe owners/threshold/modules/guard/fallback, tokens, native value and bounded
      MultiSend. Preserve unknown calls, ordering, delegatecall context and incomplete
      coverage. Use synthetic fixtures and independent ABI/contract oracles.
- [x] Automatically enrich unknown queue calls using bounded, deduplicated
      selector evidence. Bind every result to full calldata; retain collisions,
      provenance and limits. Cancel stale work and keep lookups outside authority.
- [x] Unify queue summaries, expanded actions and Review around the same core
      interpretation. Show useful amounts and human labels with exact data accessible.

The wallet, picker, Review and shared-intent items above shipped in
[PR #64](https://github.com/paulbalaji/safu.biz/pull/64), including a reproduced
WebKit picker-clipping fix. Required PR and exact-main checks passed; Worker
`dc918d36-5d82-498c-8830-762e8318d307` serves the matching built assets on both
production origins, with HTTPS, 31-chain metadata and a live Safe read verified.
Overview's independent review also reproduced and fixed
native assets bypassing the preview limit and destination keyboard focus loss;
the 24 browser cases now include zero, dust and large native balances.

- [ ] Retain imported public evidence independently of the ten-minute import job:
      implement a bounded per-Safe SQLite Durable Object archive with capture-local
      pages, exact-hash retrieval, fixed retention and late-write fencing. Core,
      actual objects, automatic source-job sink and cold-link browser recovery are
      implemented and independently reviewed. Local tests cover cancellation,
      quota, six process restarts, terminal-job crash recovery and mobile races.
      Initial isolated Cloudflare qualification passed source writes and redeploy
      reads but failed the CPU budget (749 ms maximum against 250 ms). Delta shard
      writes and metadata-only scheduling reduced the next maximum to 492 ms;
      persistence and expiry/physical cleanup passed. A native SHA-256 private
      replay digest reduced the actual maximum to 211 ms without changing Safe
      hashes. Independent review passed; mixed-version preview routing exposed a
      fixture-clock regression. The corrected campaign passed 232/10/41 functional
      requests but peaked at 350 ms. Single-read atomic reservation cleanup passed
      independent review and native namespace/restart checks. Reviewed byte
      accounting changes passed local equivalence checks; the latest Cloudflare
      campaign passed 232/10/41 functional requests but peaked at 279 ms, with two
      over-budget samples and three missing successful critical-operation samples.
      Its preview and both namespaces are verified deleted. Optimization, complete
      CPU qualification, final CI/release and activation remain pending; no public
      archive is active.
      The next reviewed signature-accounting and stale-preflight changes passed
      full local checks and native restart tests. Fresh Cloudflare source writes
      and redeploy reads passed, but CPU peaked at 345 ms across 567 numeric samples;
      three exceeded budget, cleanup retained one reservation after 32 alarms,
      and two successful critical samples were missing. All temporary resources
      were verified deleted. Investigate measured costs, cleanup and telemetry;
      keep activation held without changing the 250 ms gate or coverage.
- [x] Implement a distinct draft simulation path against owned Anvil fixtures:
      preserve guards and refund policy, disclose simulated owner/threshold/nonce
      assumptions, distinguish Safe failure from RPC success, and prove no persistent
      chain changes. Shared core, Worker and Review integration passed comprehensive
      review, full local checks and actual Worker/Anvil acceptance, including both
      official Safe/SafeL2 previews before normal quorum execution. Deadline and
      funding refusals have regression coverage. [PR #67](https://github.com/paulbalaji/safu.biz/pull/67)
      passed required PR and exact-main checks, then deployed as Worker
      `484e095a-1fdf-4506-bcde-bf9e2f7f1f8f`. Both HTTPS origins serve matching
      assets; a live EOA draft returned Safe success with hypothetical threshold
      and no authorization, while a deployed-code owner was refused. Personal
      Tenderly transport and asset effects follow separately.

- [x] Ship thirteen canonical contract-administration request explanations across
      queue, details and Review: ownership/roles, upgrades and
      single-operation timelocks. Independent core/UI/generalist review, compiler
      oracles, malformed-input probes and 96 ownership/role plus 168 upgrade/timelock
      browser paths passed. Preserve opaque payloads, exact units, literal roles,
      supplied alternatives and visible qualifications. PR #69 and the final
      source passed all seven checks; Worker `45b999d4-f655-40e6-8872-0f7de7a2f66e`
      serves matching assets on both HTTPS origins. Live Safe reads and canonical
      draft preview passed. Retained imports remain disabled.

- [x] Ship direct-Queue token amount formatting through the existing two-reader
      queue/cache. Forty-four browser cases cover bounded targets, reactive summaries,
      warm navigation and held clear/hide/switch cancellation. PR #71 passed required
      PR and exact-main checks and deployed. PR #72 then corrected mobile status
      wrapping; Worker `1b73e542-db53-418d-93cf-3084916ccd3d` serves matching built
      assets on both HTTPS origins, with live Safe and canonical draft reads checked.

## Next product milestones

- [ ] Load bounded token display metadata for visible transaction rows when a
      user opens Queue directly. Current token reads mount only in Overview/Assets,
      and cached results do not independently notify the parent summary consumer.
      Reuse the existing selected-Safe cache and two-reader queue; avoid asset
      discovery, hidden/background reads or repeated requests after tab changes.
      Verify fresh direct links, metadata failure/conflicts, cancellation and exact
      raw amounts. Symbol/decimals remain contract-reported display evidence.
- [ ] Qualify one useful public ERC-4626 deployment for a compact observed-vault
      section through the existing personal Alchemy RPC. Preserve exact-block
      conversion, underlying units, partial/unpriced state and receipt overlap;
      keep its value separate from wallet totals. Select an actual consumer before
      adding adapters. Independent conversion and responsive/refusal evidence are
      release gates.
- [ ] Qualify broad protocol-position discovery separately. Alchemy's documented
      Portfolio API does not provide normalized DeFi positions; Zerion is the
      current documented candidate. Verify personal access, useful protocol/chain
      coverage, advanced quota, observation freshness and receipt/debt deduplication
      before activation. No new provider account, key or paid plan is configured.
- [ ] Persist versioned structural parsing and optional enrichment in finite
      backend work, with independent import/enrichment status, durable admission,
      caching and reanalysis. Start with four selector lookups in existing import
      jobs and one bounded aggregate evidence response for reloads. Keep optional
      analysis capacity separate from source-page capacity and the ten-minute job
      lifetime separate from seven-day retained evidence. Source imports and signing
      must survive lookup outages.
- [ ] Expand intent coverage after upgrades and single-operation timelocks: generic
      ABI arguments, bounded timelock batches, ERC-4626, permit
      and explicitly recognized router wrappers. Do not recursively treat arbitrary
      `bytes` as executed calls or a proxy slot as dispatch proof.
      Qualify automatic bounded ABI enrichment through the existing Sourcify v2
      transport after selector jobs; reuse fixed-block runtime matching and exact
      calldata binding. Request only needed fields, cache responses and respect
      upstream cooldowns. Proxy observations remain separate from dispatch proof.
- [ ] Add draft simulation before signatures: Tenderly integration through the
      Worker, explicit assumptions/block, revert reasons, asset changes and call tree.
      Invalidate on any changed input; separate simulated overrides from authorization.
- [x] Release the mixed batch composer: two to eight native, token, raw and scalar
      ABI CALLs, edit/reorder/duplicate, atomic Builder v1.0 import and compact
      per-action review. Independent review corrected nested summary path binding;
      regression, Chromium/WebKit and Worker/Anvil fixtures passed, including Safe
      hash, ordered effects, rollback and false-return tokens. PR #73 passed all seven
      PR and exact-main checks and deployed as Worker
      `547344b4-3d76-48d1-b6bf-f916f187deaa`. Both HTTPS origins serve matching
      assets; live Safe and canonical draft checks passed.
- [ ] Qualify canonical ERC-1167 clone implementation ABI evidence. A public rewards
      contract used by an existing Safe has a source record with no direct ABI but
      an exact 45-byte clone runtime and a source-matched implementation. Preserve
      the signed target, same-block code association, bounded lookup and explicit
      dispatch qualifications; use synthetic fixtures and public upstream evidence.
- [ ] Add chain-scoped local contacts for recipients, owners and contracts across
      composition and review. Keep full addresses available and labels advisory.
- [ ] Add an aggregate cross-Safe inbox: needs your approval, ready, blocked by
      earlier nonce, and submitted. Distinguish indexed candidates from checked
      current-owner eligibility and execution receipts.
- [ ] Add a concise transaction timeline with source-qualified creation/signature
      dates, publication records, checked receipts, failures and replacement conflicts.
- [ ] Support narrowly scoped WalletConnect dapp requests into reviewed drafts,
      with origin/chain/method permissions and revocation.
- [ ] After durable cold-link retrieval, add optional transaction context,
      opt-in reminders and reusable payment/batch templates. Keep confidential notes
      out of public chain/bucket records.
- [ ] Continue visual passes over every route: density, typography, hover/focus,
      modal/popover behavior, mobile navigation and consistent glyphs. Compare useful
      Safe workflows without importing upselling or irrelevant technical controls.
      Keep narrow Queue status labels from breaking mid-word at 320/390px; verify
      row actions, full nonce access and expanded details still fit.
- [ ] Measure initial bundle/route cost, parser latency and allocations, RPC/API
      usage, cold discovery latency, backfill throughput, cancellation and cache hits.
      Optimize measured bottlenecks without weakening validation or coverage.

## Onchain coordination and recovery

- [x] Implement local proposal/approval publication, verified immutable bucket
      mirrors, bounded discovery and independent reconstruction. The owned Anvil,
      workerd, R2, SQLite and fresh-browser proof is documented in
      [local coordination](local-coordination.md). This is local acceptance only.
- [ ] Replace repeated cold scanning with persistent incremental discovery and
      measure time to useful results. Preserve reorg handling, cursors and complete
      coverage evidence; partial discovery must never mean no pending work.
- [ ] Qualify public-chain runtime pins, anchor/finality/availability policies,
      provider behavior and public admission/storage/CPU budgets before activation.
- [ ] Exercise cold shared links and recovery without the original browser,
      proposal files, Safu domain or Safe Transaction Service.
- [ ] Complete physical-wallet execution/signing acceptance and public-network
      transaction proof. Neither local tests nor green CI establish these.
- [ ] Implement passkey/hardware contract-owner signing and mixed-owner recovery
      only with pinned released contracts and independent device/domain tests.
- [ ] Keep production publication disabled until its qualification gates pass.

## Research informing the backlog

- Safe UX: dense account workspace, actionable queue ordering, meaningful rows,
  collapsible transaction details and direct transaction/approval links.
- Heimdall/Bifrost design study: structured versioned action trees, deterministic
  intent summaries, cache-only parsing followed by bounded enrichment/reanalysis.
  Reimplement generically; do not import private code, data or registry assumptions.
- Den's legacy Safe documentation: [decoded data](https://docs.onchainden.com/signing-and-executing/decoded-data),
  [draft simulation](https://docs.onchainden.com/creating-transactions/simulations),
  [batching](https://docs.onchainden.com/creating-transactions/batching),
  [Safe JSON import](https://docs.onchainden.com/creating-transactions/upload-a-json-file)
  and [dapp requests](https://docs.onchainden.com/creating-transactions/connect-to-dapps).
  These are documented reference workflows, not live acceptance tests. The current
  MLS/Guardian architecture is a different authority model and is outside Safu's
  coordinator design. No legacy frontend/decoder source was established as reusable.

## Delivery discipline

For each slice: focused behavior/refusal and lifecycle tests, required quality
checks against its merge base, appropriate independent/comprehensive review,
required Depot checks, protected merge, exact-main checks, immutable deployment,
and live readback. Keep these stages distinct. Preserve third-party provenance,
personal-project infrastructure and public-ready repository hygiene.

Public positions research (2026-10-17): [Alchemy Portfolio catalog](https://www.alchemy.com/docs/reference/portfolio-apis)
covers token/NFT/transfer data; [ERC-4626](https://eips.ethereum.org/EIPS/eip-4626)
allows explicit vault accounting reads through existing RPC. Broad discovery needs
a separately qualified provider, such as [Zerion complex positions](https://developers.zerion.io/api-reference/wallets/get-wallet-fungible-positions).
Documented capability does not establish actual funded coverage or entitlement.
