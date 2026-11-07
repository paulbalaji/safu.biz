# Product worklist

Updated 2026-11-07. This is the working backlog, not a list of shipped promises.
Check off delivery only after its stated verification and release gates pass.
Detailed implementation evidence and public-chain limits live in [STATE](STATE.md).

## Next milestone and execution order

### Fresh cloud session

Start from the latest `origin/main` of `paulbalaji/safu.biz`, read `AGENTS.md`,
`README.md` and `docs/STATE.md`, then follow the three tracks below. The continuation
plan is in these tracked documents; no local branch, private handoff, archived
draft, `.git/maintenance` file or historical screenshot collection is required.
The earlier instruction to preserve two unpushed documentation commits describes
the pre-handoff state, not work to repeat after this plan reaches main.

Use the cloud session's provided checkout as its canonical workspace. Install the
pinned tools and dependencies using the README commands; an existing local install
or prior local checks do not establish cloud readiness. Recreate current-source
references only as their consumers need them. Explicitly identify unavailable
provider/account context, deployment access or physical-device participation and
continue independent owned-chain work. Do not substitute Hyperlane credentials,
private operational data or another account for missing personal-project access.

### Milestone

Make the complete transaction journey consistent and current, then qualify real
wallet approval, execution, the Safe outcome and destination receipt, and recovery
without the Safu domain. The device/public-chain portion is a separate acceptance
gate; owned-chain fixtures do not complete it.

The last verified deployed App baseline is PR #328 (`69f8fb1`), with sixteen
source and sixteen distinct main checks passed. Populated Chromium/WebKit
keyboard-selection checks and scoped live Chromium shell checks are qualified
separately; physical-wallet/device acceptance remains open. Marketing remains
#282. See the
[release record](STATE.md#closed-release-328-exact-field-keyboard-selection)
and refresh mutable provider state before another rollout. Earlier completed
sharing, marketing, response-loss, Receive and governance-focus work is not new
backlog.

Run the following three tracks with disjoint write ownership and one integration
and independent-review owner. Start with the Settings observation slice while the
other tracks investigate freshness and the normal SDK flow.

### 1. UX continuity

- [x] Complete the Settings observation review first: ordinary, partial, unavailable
      and expanded module-list states, followed by owner/threshold authoring and
      the return from Review. Reuse `pnpm app:safe-extensions`,
      `pnpm app:safe-governance` and `pnpm app:account-workspace`. The extensions
      consumer currently has 56 contexts across fourteen modes, two engines and
      390/1280 px. Expanded-partial and unavailable captures now have fresh
      dark/light coverage, and independent review qualified the editor Cancel
      focus correction and return from Review; see the dated route acceptance
      record. Preserve existing actions, request limits, focus and refusal
      behavior. The 5 November follow-up qualifies WebKit Refresh focus, pending
      activation refusal and tab-away completion in both engines/themes at
      1280/390/320 px; see the dated route acceptance record. Source/main CI,
      App-only deployment, byte readback and live shell checks passed on 5 November.
- [x] Continue Queue/History/detail continuity: closed and expanded transaction
      headers, incoming rows, long recipients/amounts, audit/raw disclosures and
      execution/rejection outcomes. Reuse the activity, activity-details,
      incoming-transfer, review-layout and automatic-execution consumers. Check
      narrow 320/390 px and desktop, light/dark appearance, both engines and
      keyboard interaction. Preserve independent expansion, Back/Forward filters,
      pagination, source coverage and reported-versus-checked outcomes.
      Full light-theme activity campaigns and independent populated samples passed
      on 5 November. The narrow manual fixture does not qualify general background
      refresh; retain the separate freshness consumers and evidence boundaries.
      The [continuity follow-up](safe-route-parity/next-acceptance.md#activity-continuity--6-november-2026)
      adds six fresh representative headed-browser cells, independent expansion,
      keyboard/focus, finite pagination, actual raw/audit/source scrolling and
      filter Back/Forward. It reuses the unchanged runtime's checked-outcome
      evidence, preserves failed fixture attempts and does not claim an exhaustive
      engine/theme/viewport matrix or matching-source Safe parity.
- [ ] Compare matching-source Safe/Safu views, inspect fresh built screenshots and
      fix demonstrated issues together. Keep the slightly rounded square shape,
      app typography, centered controls/badges, border-only row hover, stable
      closed/open geometry, understated filters and restrained dividers. Use
      progressive disclosure for technical evidence without hiding material
      errors or signing facts. The historical atlas inventory includes failed,
      gated and partial captures; image counts are not workflow completion or a
      promise that superseded raw media is still retained locally.
      The [partial AW comparison](safe-route-parity/next-acceptance.md#controlled-aw-matching-source-comparison--6-november-2026)
      paired pinned Safe with Safu on frozen public Queue/History bodies. It
      isolated no Safu defect, but its first campaign exceeded the context cap and
      connection-dependent upstream states remain unqualified.

Acceptance: a reviewed journey with populated desktop/mobile states, recorded
interaction results, no unintended row/disclosure shifts and no added API or wallet
work for presentation-only changes. Update the
[route acceptance record](safe-route-parity/next-acceptance.md) with actual source
and capture scope, then deliver coherent fixes through the release gates.

### 2. Queue and History freshness

- [x] Compare an explicitly selected live account's Pending and History with Safe,
      accounting for each differing hash, nonce, outcome and observation time.
      Record source omissions and bounded-window gaps separately from App bugs;
      do not put private account data in source fixtures or public docs.
      The 5 November public Ethereum AW comparison covers active Queue, retained
      stale nonce 90 and executed source records 115/114. Ten fields and Core hashes
      agree; history remains partial and outcomes source-reported. Desktop Chromium
      and resized 390 px captures are not fresh-mobile, physical-wallet, independent
      receipt or destination proof. See the [dated evidence and limitations](safe-route-parity/next-acceptance.md#live-ethereum-aw-pending-and-history--5-november-2026).
      A separate [7 November read-service probe](safe-route-parity/next-acceptance.md#public-aw-receipt-corroboration--7-november-2026)
      corroborated those two receipt references and Safe hashes; it is not browser,
      historical-runtime/quorum, destination or finality acceptance.
- [x] Exercise execution followed by refresh, background-tab return, reconnect,
      account switching, competing tabs, failed refresh and a burst beyond the
      current window. Reuse `pnpm app:visible-queue-refresh`,
      `pnpm app:incoming-transfers`, `pnpm app:activity-preflight` and the owned
      history fixture where relevant. Fix a reproduced discrepancy before
      changing cadence, retry or capacity policy.
      The [explicit import reconnect regression](visible-queue-refresh.md#explicit-import-reconnect-regression)
      covers native browser offline failure, preserved evidence, no silent retry,
      explicit recovery and account isolation in Chromium/WebKit. The separate
      [automatic reconnect case](visible-queue-refresh.md#automatic-reconnect-regression)
      preserves both source pages and the failure cooldown before unattended
      Pending/History recovery. Both use controlled API/source fixtures and
      native browser offline transport, not physical-device or live-source proof.
      The [bounded regression matrix](visible-queue-refresh.md#bounded-freshness-coverage)
      maps each scenario to its consumer; loaded Pending-window refresh and
      displaced-row catch-up now join the existing Depot gates. This closes
      that finite owned/controlled exercise, not complete account history,
      physical-wallet, public-chain, destination or domain-independent recovery.

Acceptance: stale imports never acquire a fresh/current label after a failed or
incomplete read; known visible pending rows and consumed nonces reconcile within
the documented window, and uncovered history stays explicitly partial. Preserve
the settled sixty-second cadence, freshness fences, cancellation, cross-tab lock,
request bounds and current-authorization checks in
[selected-account synchronization](visible-queue-refresh.md). This track is not a
request to add polling blindly or promise complete indexed history.

### 3. Genuine SDK and REST compatibility

- [x] Qualify the owned upstream ordinary Send client, including genuine SDK
      creation and complete Review/footer behavior. Desktop creation passed on
      4 November; fresh 390 px Chromium/headless WebKit creation and independent
      ten-field/domain/message/Safe oracle comparisons passed on 5 November.
      This closes only the controlled-gateway client journey, not clean-console,
      genuine gateway/security services, touch or assistive-technology acceptance;
      see [scope and findings](safe-client-qualification.md#fresh-narrow-ordinary-send-client--5-november-2026).
- [ ] Extend API Kit/REST behavior only for an actual consumer contract: serialized
      fields, statuses/refusals, restart, retries and supported reads. The owned
      post-commit response-loss case already passed in #283. Pending/history,
      filters, pagination and next-nonce behavior still need honest completeness
      semantics; unsupported operations must refuse rather than invent results.

Acceptance: exact identity/hash/fields agree across shared Core, the unmodified SDK
and pinned Safe oracle; current-owner/nonce and malformed-input refusals remain
intact, and HTTP/SQL/RPC work stays bounded. Update the
[compatibility contract](safe-transaction-service-compatibility.md) and
[owned-chain qualification](native-owned-chain-qualification.md) with earned
evidence. Native/API/publisher production activation remains off pending its own
privacy, cost, transport, App-integration and rollback qualification.

### Integration and resource discipline

Work in `~/work/safu` using ordinary branches and the existing dependency install.
Parallel agents share that checkout with disjoint write sets; routine tasks do not
need sibling checkouts or worktrees. Keep shared manifests/lockfiles under one
owner and serialize heavy browser/build campaigns on a constrained machine.

Keep task-owned scratch and temporary upstream fixtures in one ignored `tmp/`
campaign directory with teardown on success and failure. Consumers that require
reports outside the repository instead use one owned OS-temp campaign with the
same teardown; preserve their output-boundary guards. Remove an exceptional
worktree as soon as it is merged, abandoned or no longer needed; preserve edits,
untracked/ignored files and branch tips before Git removes it. Before every
handoff, recheck the registration list and delete task-owned artifacts that no
consumer still needs. Retain useful evidence and compact recovery data instead of
every raw historical run, screenshot, log or duplicate installation. Source,
active dependencies and shared tools remain protected. Other projects and global
stores are outside a Safu-only cleanup.

Keep local tests, independent review, source CI, merged-main CI, deployment,
provider readback, activation and physical-wallet acceptance distinct. Use the
repository-pinned tools, preserve existing quality scope/budgets and keep public
documentation self-contained; private temporary proposals are optional evidence,
not a prerequisite to continuing this plan.

## Route parity and current presentation work

The [complete route/workflow comparison](safe-route-parity/README.md) covers all
66 released Safe page files and separately lists two unreleased additions. Its
three chapters map differences and acceptance cases to this backlog; it is source
research, not hosted-UI or all-feature acceptance. PR #146/#147 delivered larger
seeded account glyphs, pending amount layout and measured expanded-detail seams.
Both engines passed the installed rendering check with synthetic APIs; real
production holdings, every icon pair and full route parity remain unqualified.
PR #148–#150 delivered pending-preview age/coverage, ABI argument labels/focus and
measured mobile asset spacing/error copy. All PR/main checks and installed-App
rendering passed; synthetic API qualification does not establish real production
holdings or refusal attribution. Native coordination/compatibility, security and
cost gates remain ahead of broader feature expansion.

- [x] Deliver understated local search on Your Safes. PR #201 reveals the field
      from a compact Search action, uses the existing picker matching rules and
      preserves clear/close focus, no-match and storage-update behavior. Inbox
      and export inputs remain complete. The original whole picker campaign plus
      Home cases passed separately in dark and light appearance: sixteen contexts,
      64 captures and 112 controlled API requests, with no added search API/wallet
      work. Required checks, tests, build and all sixteen source/distinct main
      checks passed. Main `1172e3d` deployed as Worker
      `6e95cada-f918-4857-bc50-8c13ae17ec34` at 100%; protected settings, original
      retained bytes/expiry, disabled routes and 140 exact asset reads passed.
      Broader route, device and real-account acceptance remain separate.

- [x] Deliver Contacts browsing first. PR #199's mounted native disclosure keeps
      drafts/errors through ordinary collapse, opens for Edit and preserves
      explicit Cancel-edit semantics. Routine completion feedback is quiet;
      storage and material progress/refusals remain visible. The full Contacts
      and AccountWorkspace campaigns passed with 68 captures across both engines.
      Its source checks passed, but the first merged-main History consumer failed
      and that main was not deployed. PR #200 corrected the consumer to compare
      complete Worker responses with the App's stored pages, passed sixteen source
      and sixteen distinct main checks, and deployed `0dafcd2` as Worker
      `08c45895-51aa-4cf0-82cd-b0014fd493ad`. Original retained bytes/expiry,
      protected settings, disabled routes and all 140 exact public asset reads
      passed. Earlier failure causes remain unproven; native activation and full
      route parity remain separate.

- [x] Deliver Assets Receive and clipboard lifecycle parity. PR #198 passed all
      sixteen source and sixteen distinct main checks and deployed `d1ed74d` as
      Worker `f99ec137-2e73-40aa-8866-e396d0f5e096`. Twelve local browser contexts
      cover balance loading/zero/failure, close/Safe/network/History/tab-roundtrip
      races and zero additional Receive API/wallet work. The owned-chain API Kit
      consumer passed real owner removal, exact-signature refusal at a current
      nonce and retained-state survival through Worker restart. Protected settings,
      original retained bytes/expiry, disabled routes and 140 exact public asset
      reads passed. Native activation and broader route parity remain separate;
      see [qualification](native-owned-chain-qualification.md) and
      [route acceptance](safe-route-parity/next-acceptance.md).

- [x] Deliver more distinct account glyphs at sidebar sizes. Six seeded footprints
      with visible gutters preserve the existing translucent Safu palette and add
      no requests. Five unit tests and isolated Chromium/WebKit DPR 1/2 rendering
      at 30/32/36/48px passed; twelve sample rows contain ten distinct identities.
      Root and independent visual review accepted the refined design. The earlier
      technically passing, visually rejected layout remains preserved. PR #152
      passed all sixteen PR/exact-main checks without retries and deployed.
      Exact assets, settings and retained data passed readback; four installed-App
      Chromium/WebKit contexts passed with synthetic APIs. Representative captures
      were reviewed; no universal uniqueness claim follows from these samples.

Existing pending items keep their scope.

- [x] Deliver the bounded transaction-journey acceptance slice. PR #197 passed
      all sixteen source and sixteen distinct merged-main checks and deployed
      source `63aeaf3` as App Worker `c9e40269-c1f3-4e87-a28f-0e337c105541`.
      Duplicate Pending refusal, guarded policy recovery, retained-approval backup
      and current account metadata after checked execution preserve fresh-owner,
      exact-field and leave-protection boundaries. Seven presentation campaigns
      produced 150 captures with selected independent visual review. Exact assets,
      protected settings, disabled routes and original retained bytes/expiry passed
      readback. A final strict live RTU window passed the real one-minute cadence,
      complete incoming work and final route captures. The earlier navigation-
      cancelled window and unexplained CI timeout remain preserved. Complete
      account history, hosted atlas, device and native activation gates stay open.

- [x] Deliver bounded activity-decoding recovery and the paired-reference
      transaction presentation. PR #154/#155 passed all sixteen PR/exact-main
      checks and deployed. Installed Chromium/WebKit recovery and presentation
      passed with synthetic APIs after preserving earlier adapter and layout
      failures. Original transaction bytes, source evidence and current-authorization
      boundaries remain. Broader decoding, real-provider completeness and
      availability attribution remain open; the earlier retained-read 504 is
      preserved and unexplained.

- [ ] Build the comprehensive paired screenshot atlas before the next presentation
      pass. The inventory has 66 released Safe page files and 67 workflow entries;
      source enumeration is separate from captured coverage. Current hosted Queue
      and History references include successful detail reads in both engines.
      Continue the remaining public pages, dialogs, mobile/themes and failure states,
      using explicitly labelled pinned local upstream fixtures for gated states.
      Retain loaders, refused requests and incomplete captures as failed evidence.

- [x] Deliver the aligned Contacts presentation. PR #156 passed all sixteen
      PR/exact-main checks and shipped in the combined PR #158 App release.
      Desktop name/address/action columns and mobile stacking retain CRUD, picker
      and storage behavior. Matched local runs preserved 78 ordered synthetic API
      calls. Installed Chromium/WebKit passed six contexts and twelve captures in
      24.573 seconds. The earlier mobile gap and failed installed adapter remain
      preserved; their correction does not establish real-provider completeness.

- [x] Simplify transaction and History presentation. PR #157 passed all sixteen
      PR/exact-main checks and shipped in the combined PR #158 App release.
      Quieter filters, source-age copy and decorative rules retain source,
      freshness, export, independent expansion and refusal behavior. Scoped local
      and installed synthetic checks passed; broader app simplification and whole
      workflow parity remain open.

- [x] Update the pinned security dependency/tool closure. PR #158 passed all
      sixteen PR/exact-main checks and deployed with protected/static/retained and
      disabled-route readbacks. Node 26.12.1/pnpm 12.14.0, narrowly scoped fixes,
      compiler equivalence and unchanged quality scope/findings were reviewed.
      Audit zero is a recorded package result, not comprehensive security proof;
      managed Node 24's exact patch level remains unknown. The original concurrent
      local timeout remains preserved. Activation, privacy and cost gates stay open.

- [x] Deliver the marketing refresh. App typography and a calmer palette retain
      simple code-native examples and explicit planned-publication boundaries.
      Local static Chromium/WebKit rendering passed four routes at 1280/390 px,
      sixteen captures, native keyboard focus, 44 px targets and overflow checks.
      PR #159 merged the refresh; PR #160/#163 applied the current 4 px panel/control
      and 3 px chip corners. After all sixteen PR/exact-main checks passed, the
      PR #163 rollout deployed marketing Worker
      `9cdc6102-c2ac-439d-af70-d5d00e9647ae` at 100%. Both origins matched all
      thirteen served files through 26 exact-byte GETs; the fourteen-file build
      also contains deployment-only header metadata. PR #165's later readback
      confirmed the same marketing bytes. Earlier focus/adapter failures remain
      preserved; device behavior and the separate cache-policy measurement stay open.

- [x] Deliver the Queue/History hierarchy and hash-bound pending Review refresh.
      PR #165 passed all sixteen PR/exact-main checks and merged as `557df6b`.
      App Worker `04de3337-bdb5-4198-a32a-8ff4f1113cdf` serves it at 100%.
      Controlled activity, route and Details fixtures preserved exact fields,
      accessible evidence, storage, refusal behavior and original request bounds.
      All 140 App/unchanged-marketing asset GETs matched; protected settings and
      three storage identities, two retained reads and four disabled-route reads
      passed. One live detail GET matched the original proposal with one source
      candidate; this does not establish current quorum or complete account history.
      Broader presentation, upstream-reference and device gates remain open.

- [x] Catch up visible History after execution bursts. PR #177 passed all sixteen
      final PR and distinct main checks and deployed main `66d64db`, App Worker
      `87542d66-dcab-43bd-ad33-0f1a526d75d1` at 100%. The History window shares
      thirty polls and thirty seconds across at most ten two-row pages; partial
      results retain a visible gap. Original refresh and affected two-engine
      browser cases, real local Worker/SQLite/alarm checks and independent reviews
      passed. All 140 static GETs and protected/retained/disabled-route readbacks
      passed. Unknown rows beyond that window, source omissions, physical wallets
      and complete RTU account parity remain unverified.

- [x] Lead transfer Review with quantity and compact exact-address disclosures.
      PR #178 passed all sixteen PR and distinct main checks and deployed main
      `1ec1dc9`, App Worker `dea0cfa2-6beb-4c18-9b99-147cd51c9c80` at 100%.
      Original Queue coverage and six two-engine quantity contexts preserved exact
      fields, request bounds and keyboard access. All 36 final quantity images and
      affected Queue frames passed independent visual review after preserving the
      earlier rejected captures. Immutable files, 140 static GETs and before/after
      protected, retained and disabled-route readbacks passed. Broader Review
      simplification, device behavior and full upstream workflow parity remain open.

## Current backend priorities

The [coordination inventory](safe-ui-parity.md#coordination-and-backend-source-recheck-20-october-2026)
enumerates backend and workflow capabilities to implement independently with Safu's
shared core and bounded Worker services. It is source research, not a parity or
production-completion claim.

- [ ] Attribute actual service admission refusals before choosing a scheduling,
      retry or capacity change. Qualify the opt-in [read diagnostics](read-admission-diagnostics.md)
      with closed redacted events, bounded occupancy and emission cost, preserved
      responses/limits/cancellation, independent review and protected CI. Default
      production collection stays off. Any finite production observation needs
      separately qualified custom-log-only configuration, full platform-envelope
      privacy evidence, an explicit cost/window bound and rollback/readback.
      Logical admission counts do not establish physical provider quiescence.
      PR #139's default-off implementation and directory transport-lifetime fix
      shipped with the verified PR #140 rollout after the earlier main's browser
      failures were preserved and corrected-source CI passed. Production collection
      remains off; actual refusal attribution and envelope qualification are open.
      The isolated synthetic platform probe failed OFF metadata readback and
      verified resource deletion. One read-only recovery query captured three
      custom events containing request URL/path and correlation metadata; the
      returned source also omits an emitted empty array. Envelope privacy remains
      unproven despite clean dummy-sentinel scans. Do not activate production
      logging or infer the App refusal cause from this result.

- [ ] Add native durable proposal and owner-confirmation coordination for agents,
      API clients and another browser. Keep canonical shared-core validation,
      idempotent atomic writes, finite retention/indexes and explicit competing
      nonces separate from source captures and execution authority. Qualify restart,
      stale-owner/nonce/hash/field/refusal/cancellation and concurrent-write cases
      before exposing a tested [Safe API compatibility profile](safe-transaction-service-compatibility.md).
      Cover API Kit, Transaction Service clients and direct REST scripts through
      actual serialized requests, statuses, errors, filters, pagination and next-nonce
      behavior. Partial imports cannot stand in for complete pending/history data;
      native APIs and compatibility routes share one domain implementation.
      The [configured native profile](native-coordination.md) is implemented but
      disabled. Local internal-body/restart/cleanup and maximum-calldata/current-owner
      admission controls passed. A separate normal-Miniflare external HTTP test
      passes four unfinished-upload response controls; the original Wrangler
      external timing failure remains preserved. Local Node/SQLite tests cover
      256 records, over 97% byte occupancy and one 256-confirmation record, with
      canonical retry/refusal/expiry/cleanup controls. A separate local Worker
      HTTP campaign passed eighteen real rate windows: 511 writes, 256 records,
      97.9% byte occupancy, shared rate-ledger checkpoints, exact retry, paginated
      metadata and valid capacity refusals. Synthetic RPC and the preceding
      implementation bound that evidence. PR #151's single-hash admission and
      bounded workspace-test allocation passed all sixteen PR/exact-main checks
      without retries. Earlier Linux timeout failures remain recorded; no case
      cap or storage-validation boundary changed. Its dormant runtime code shipped
      with PR #152. The new default-off owner-write profile passed local unmodified
      API Kit 4.2 Node transport through the actual Worker/SQLite: thirty functional
      calls, nineteen shared charges and sixty-three synthetic RPCs. Three records
      survived restart byte-exact; explicit retry preserved a commit after one
      synthetic response failure. Unsupported reads and nonce helpers fail rather
      than manufacturing complete queue data. This closes the scoped local
      owner-write consumer gate. PR #153 passed all sixteen PR/exact-main checks
      without retries and shipped default-off; exact assets, protected settings,
      retained bytes/expiry and both disabled API surfaces passed live readback.
      Client disconnects, billed Worker CPU, production resources/activation and
      broader compatible indexed-read/filter/pagination/nonce behavior remain open.
      PR #142 passed all sixteen PR/exact-main checks without retries and deployed
      as Worker `3fa87a59-1a97-46fa-b7bf-87a1c04f345c`. Exact App assets and retained
      data/expiry passed live readback; protected storage/settings were preserved.
      Native routes return the disabled refusal and production logging stays off.

- [ ] Extend the existing import-job/capture owner with versioned optional
      enrichment and explicit reanalysis. Preserve original source and canonical
      structural analysis; track source and enrichment status independently with
      bounded attempts, context/version identity and cache-only reads. Test reload,
      version change, cancellation/expiry and enrichment failure after source
      success. Measure maximum CPU, RPC, storage and response cost; unavailable
      optional evidence must preserve ordinary raw review and signing.

## Findings from the current route audit

- [x] Preserve activity recovery after a thrown source import. Explicit failure
      suppresses automatic bootstrap; a failed automatic missing-category attempt
      no longer blocks its retained sibling's normal refresh. Exact account and
      storage fences, manual pause/retry and existing cadence/backoff remain.
      The 99 focused tests and full 50-case two-engine browser campaign passed;
      original 46 cases and optional discovery profiles remain intact. This is
      local behavior evidence, separate from CI, deployment and a live user's
      current cache or synchronization diagnosis.
- [x] Preserve truthful portfolio coverage when visit-hidden discovery suggestions
      are excluded. PR #146 replaced the audited false `$0.00` with unavailable or
      partial coverage and an excluded-asset count. Paired local and installed-App
      synthetic flows cover zero, positive partial, tracked/hidden overlap and
      scope switching with exact request-count parity. All sixteen PR/main checks
      passed; the PR #147 combined rollout preserved exact assets, settings and
      retained data. This does not establish real production portfolio completeness.
- [x] Show age and coverage of imported pending previews, including empty and
      truncated snapshots and failed refresh after a successful empty capture.
      Counts remain observed rows, not a complete pending index. Preserve source
      pages, refusal evidence and zero additional automatic reads. Local source and
      actual-App qualification passed: same-tab failure commits in 108–109 ms with
      no new requests or source-page changes, plus empty/truncated/mixed/future and
      combined switch/reset cases. PR #148 passed all sixteen PR/main checks and
      shipped with PR #149/#150. Installed rendering passed both engines with
      synthetic APIs; complete current Safe-queue coverage is not claimed.
- [x] Recover from interrupted native-store initialization within the same
      controller. PR #145 delays cache publication until rate-table creation
      succeeds. A real local SQLite regression changes first/next attempts from
      503/503 to 503/200 with unchanged canonical tables and zero RPC/alarms.
      All sixteen PR/main checks passed; the code shipped with the PR #147 App
      rollout. The native feature remains disabled. This is availability correction,
      not native activation, platform fault injection or an authorization bypass.

- [ ] Make the memory-observer positive-bound test deterministic within its existing
      sample deadline. PR #152's first local release check emitted no snapshot;
      the unchanged isolated case and full check then passed. Preserve that failed
      evidence, positive process/ancestor-bound assertions and held-read/deadline
      refusals. No timeout increase, assertion removal or capacity-fix claim.

## Scheduled after the next major milestone

- [ ] Run a comprehensive security audit and performance pass after the retained
      backend milestone is deployed and verified live, before the next major
      feature expansion. Use parallel, independently reviewed workstreams for
      contracts/core authorization, proposal/signature and execution workflows,
      untrusted API/index/provider inputs, browser/wallet boundaries, and backend
      workers/storage/discovery. Cover provenance, replay/reorgs, stale state,
      cancellation, privacy, admission abuse and dependency/configuration risks.
      Profile representative and maximum supported workloads: cold/warm browser
      rendering and bundles, parser/simulation/signature CPU, RPC usage, queue
      latency, database/object operations, storage growth and CI duration/cost.
      Compare exact-head measurements with the merge base and existing budgets;
      record severity, reproducible evidence and prioritized fixes. Verify fixes
      with focused refusal/behavior tests, independent review, protected CI and
      appropriate rollout/live checks. Internal review is not an external audit.
      Security and performance remain feature-level criteria throughout current
      work; this scheduled pass does not defer those checks.

- [ ] Close the first internal audit findings before broader feature expansion.
      Worker cancellation fixes roll back admission writes/alarms and promptly
      release aborted body-read slots; focused tests, all 1,358 service tests and
      independent source reviews passed. PR #118 deployed main `c365825`, Worker
      `243d2fc3-a840-4ad5-8eae-3e983ce9f75a`, after all sixteen PR/main checks passed
      in 283/296 seconds. Four real local SQLite rollback cases passed; live static,
      protected-settings, retained-data and ordinary inspection checks passed.
      PR #119 shipped the imported-label, filename and bookmark-recovery
      boundary after all sixteen PR/main checks and bounded local browser evidence.
      It preserves raw source and transaction bytes, keeps previously accepted
      unreadable records, and permits only explicit unique-identity name repair.
      Its conservative Unicode `Cf` policy includes joining characters. Literal
      unpaired Unicode cannot be exported as exact text, so recovery refuses it and
      leaves manual repair required. This closes the Unicode release hold, not the
      comprehensive audit. A bounded Node control of the unchanged 256-signature
      validator took about 240–255 ms. A separate actual-core Chromium/WebKit
      baseline measured 64–75 ms for 256 signatures; normal small collections were
      faster. Queued timer and frame callbacks ran after that task.
      These are local core-task measurements, not Worker CPU or actual approval-import
      responsiveness. The [actual component measurement](approval-import-performance.md)
      now passes twelve Chromium/WebKit contexts: 2-entry settlement was about
      5–8 ms; 256-entry imports/refusals showed 85–100 ms maximum frame gaps and
      93–114 ms settlement. Every Remove arrived after import; queued-input latency
      and pending cancellation remain unmeasured. Exact bytes, quorum, provenance
      and zero added API/wallet calls passed. Compare bounded intra-file task
      yielding before adopting a worker or changing cryptography. The local
      opt-in sixteen-recovery candidate passed the same twelve contexts: maximum
      valid-file frame gaps fell to 28.5/61 ms and both maximum-import Remove
      actions stopped pending work without partial admission. WebKit valid-file
      settlement increased from 114 to 151 ms; Chromium stayed about 107 ms.
      Small imports remained timer-free. Independent differential review and
      genuine-signature/refusal/cancellation controls passed. PR #131 shipped main `520778e`, Worker
      `ab35c8fb-7cf3-494c-8159-44821502805e`, after sixteen corrected PR/main
      checks passed in 282/300 seconds. Exact assets, protected settings,
      original retained continuity and two-engine ordinary switching passed live.
      Production import latency is unmeasured; the remaining local gap needs
      attribution before more optimization. The decoded-value naming correction is locally
      qualified: eight Chromium/WebKit contexts cover canonical argument positions,
      forward/reverse Tab and exact selection with unchanged bounds. Independent
      source/runtime review passed. PR #122 deployed main `ea452c3`, Worker
      `d4d0b216-e573-49da-9260-4aa3716b1264`, after all sixteen PR/main checks
      passed in 283/297 seconds. Exact assets, protected configuration, retained
      continuity and both-engine Safe switching passed independent live review.
      A separate P3 wallet-observation control reproduced an old-account/new-chain
      composite from concurrent identity reads. No false verified outcome was
      demonstrated. Preserve existing rechecks, event invalidation, signature recovery
      and exact included-outcome verification. The chain/accounts/chain fence is
      implemented locally with interleaved refusal coverage, unchanged late-hash
      recovery and no retry. Independent source review, 140 focused tests, full
      checks/build and 1,317 App tests passed. It detects the reproduced simple
      transition, without claiming atomic identity or ABA protection. Browser
      qualification passed on the corrected run: provider choice, all 28 two-engine
      automatic-execution cases and Chromium quorum checks, with natural teardown
      and 837 unchanged inputs. The first native epoch exhausted the old aggregate
      wallet budget. The independently reviewed correction confirmed exactly 528
      automatic calls from the added fence reads, preserving per-case/API/time
      limits and unchanged permission/send counts. Failed evidence is retained.
      Final candidate review passed. PR #126's first CI run passed thirteen
      checks but the owned-chain governance fixture hit its old 40-call wallet
      limit before any send. Its correction requires exactly 44 calls with fixed
      method counts, unchanged API/RPC/time limits and one explicit send. Failed
      CI evidence is retained. After rebasing onto the frontend release, checks,
      full build/tests and the ordinary owned-chain governance fixture passed:
      exactly 44 wallet calls, 23 API reads, 140 Worker RPCs and one checked
      governance execution. Provider choice, all 28 two-engine automatic-execution
      cases and Chromium quorum actions passed again. PR #126 shipped main
      `cbc8d3a`, Worker `34e657c5-6a34-4e0e-9ab6-414314c3bf3d`, after all sixteen
      PR/main checks passed in 305/287 seconds. Exact assets, retained continuity,
      protected settings and two-engine Safe switching passed independent live
      closeout. Physical wallets and public-chain outcomes remain separate.
      A scoped source review of both first-party publishers and their
      verification consumers found no new exploitable issue; existing spam limits,
      RPC trust and public activation gates remain. No
      P0/P1 was found in these scoped reviews; external review remains separate.

- [x] Qualify and ship the CLI runtime-hardening source. Simulation and
      execution require attested official Safe 1.3.0, 1.4.1 or 1.5.0 runtime;
      Safe 1.4.0 remains review/sign only and refuses estimation or broadcast.
      Successful execution binds the expected mined transaction and canonical
      block identity. RPC bodies are explicitly limited to 1 MiB, redirects refuse
      and caller cancellation stops avoidable queued work. Pinned Viem's prior
      streamed 10 MiB limit remains, so the earlier unbounded-allocation claim was
      withdrawn. Repository checks, 177 CLI tests, 1,613 core tests and 32 shared
      service outcome tests passed. The owned demo, complete eight-variant approval/
      cancellation matrix and eight-variant publication recovery passed, followed by
      independent source/runtime review. PR #120 deployed main `9d49163`, Worker
      `1769ef0c-f52b-4694-9349-1134e9a91299`, after sixteen PR/main checks passed
      in 282/1,107 seconds. Main includes a preserved setup stall and related-job
      retry, not an uninterrupted pass. All 177 generated outputs, both-origin
      static assets, protected configuration, exact retained-data continuity and
      Chromium/WebKit Safe switching passed independent live review. No production
      signing, submission or mined execution was exercised.

- [ ] Replace repeated handwritten API client and CLI definitions with a
      versioned API-spec generation pipeline after the retained milestone. Evaluate
      [Cloudflare Forge](https://github.com/cloudflare/forge) and its
      [generation model](https://blog.cloudflare.com/forge-open-source-generation-pipeline/)
      against Safu's actual HTTP and local-only commands. Make the agent workflow
      API-first: callers submit canonical proposals and approvals for server
      validation, persistence, indexing and discovery. Signing is caller-managed
      and provider-agnostic: an EOA, wallet, Turnkey, HSM or other key manager can
      produce supported signatures. Safu validates bytes and Safe signature
      semantics without requiring a signing SDK, custody model or provider. Expose
      decoding, current readiness, simulation, execution preparation and explicit
      submission through the API wherever practical, with request identity,
      idempotency, bounded work and useful status/audit responses. Signing and
      custody remain under caller control; storing signatures must not itself
      execute a Safe. Extend the existing inspection and simulation endpoints
      with coordination through the same API. Generate
      SDKs, CLI surfaces and docs from a versioned contract. Thin optional signer
      adapters call shared core and participate in the same command/help metadata;
      callers can also submit signatures produced entirely outside Safu. Prove a
      useful submit-to-discover agent roundtrip, reproducible generation,
      schema/endpoint parity, refusal/error/pagination behavior, cancellation,
      startup/bundle costs and CI drift detection. Preserve fresh Safe
      authorization and separately budget any gas-paying relay. Cut over callers
      and delete obsolete handwritten paths once the replacement passes existing
      CLI, offline/local-chain and refusal checks. The [initial source assessment](api-generation-research.md)
      maps actual HTTP/local-only consumers, pins Forge and identifies stock
      transport/validation mismatches. It proposes a disposable two-operation
      generator comparison; no generator, SDK or backend migration is adopted.

## Active

- [x] Add visible Safe Builder file/drop/paste import and one-call Review.
      PR #138 shipped main `01316cb5`, Worker
      `ba3adddf-5ec0-4ed3-8463-9ce2d3cc41c5`, after sixteen PR/main checks passed
      in 306/288 seconds without retries. The bounded v1.0 subset supports arrays
      and tuples through shared core validation; one CALL opens ordinary Review,
      two to eight retain editable batching. Local checks/build, core 1,644 and
      App 1,345 plus three cleanup tests passed. Six rebased two-engine/three-width
      cases covered exact fields/hash/source, file/drop/paste, refusals and late
      completion with 24 ordinary inspections and zero wallet/external calls.
      Earlier failures and mixed App/core output provenance remain explicit.
      All 177 outputs/57 packaged assets matched; exact both-origin assets,
      protected settings, retained continuity and ordinary two-engine switching
      passed live. This installed-byte/switching readback does not itself prove
      production Builder interaction or wallet/device/public-chain outcomes.

- [x] Refine inline account identity, sidebar space, assets and transaction details.
      PR #137 shipped main `8dbeebe8`, App Worker
      `1a26b5b1-095e-4263-8670-76815f82b8a3`, after all sixteen final PR/main
      checks passed in 292/279 seconds without retries. Queue/History rows expand
      independently with bounded scoped explanation work. Network identity is
      unboxed; sidebar artwork grows to 36px; asset/argument/audit layouts are
      denser. Local checks/build, 1,341 App tests plus three cleanup tests and six
      final native campaigns passed with independent review. Earlier local/CI
      failures are preserved; fixture-only corrections retain existing budgets.
      All 177 outputs and 57 packaged assets match. Both-origin assets, protected
      settings/namespaces and original retained continuity passed live. Two-engine
      switching confirms current header/sidebar geometry and one-line Safe names;
      the screenshot's Overview is loading. Production loaded cards, latency,
      multi-row interactions, devices and wallet outcomes remain separate.

- [x] Ship theme-aware account artwork and related control styling.
      PR #135 merged as `a5e2444`, tree `4084ac43`, with the same chain/address seed
      and tile geometry, translucent theme paint, explicit Threshold metadata,
      quieter picker selection/focus and shared native file buttons. Visible
      names/chains/addresses, 70px desktop / 44px mobile headers and 10/6/4px radii
      remain.
      Browser-data validation, preview/apply/recovery and transaction exclusion
      remain. Local checks/build, 1,331 App tests and seven independently reviewed
      native campaigns passed, including 24 actual theme transitions, six Contacts
      control-fit rows and 58 Overview rows. Source/build continuity was verified
      without rewriting earlier dirty-head metadata. All sixteen PR/exact-main
      checks passed without retries in 292/287 seconds, with 2,673/2,641 summed
      check-duration seconds, not provider billing or CPU. Fresh exact-main
      assembly matches all 177 outputs and exactly 57 packaged App assets /
      1,438,728 bytes. App Worker `304fb84a-4e6e-42a7-a5f9-1344f8611c46` is at
      100%; 114 static GETs matched both origins, protected settings/namespaces
      stayed unchanged and two retained GETs preserved the original data. Ordinary
      two-engine switching passed naturally in 4.254 seconds, observing translucent
      current-theme artwork, stable return digests and fresh Threshold metadata
      with no jobs, wallet calls, external requests or errors. Independent live
      closeout passed. Production theme flips, Contacts/History/mobile
      interaction, physical wallets and public-chain execution remain separate.
      Marketing was not redeployed. Keep PR #134's distinct proof and failed evidence.

- [ ] Attribute concurrent-admission refusals before changing service capacity.
      The exact `busy` message identifies an isolate-local eight-read shared
      ceiling or indexed/simulation two-request sublimits, rather than proving a
      per-IP rate limit, provider quota or billing limit. The failed endpoint,
      slot occupiers and frequency are unmeasured. Latest inspected production
      metadata reports observability/logs disabled; an empty status aggregation
      does not establish absence of refusals. Existing focused admission controls
      distinguish concurrent `busy` from per-IP/minute `rate_limited`. Reproduce
      the actual consumer with held bounded reads and minimal category/count
      diagnostics before choosing scheduling, cancellation or explicit recovery.
      Preserve existing ceilings; no capacity or observability change is qualified.

- [x] Refine account artwork, header proportions, History controls and corners.
      Locally generated chain/address artwork is shared across contexts, with
      70px desktop / 44px mobile headers and visible network/address identity.
      App radii use 10/6/4px. Inline History filters, compact observed-data export,
      a numeric badge and single-line Source retain existing count, coverage,
      refusal, authorization and request/cancellation behavior. PR #134 shipped
      main `6f63d4c`, App Worker `ec9255ae-aa3c-4eb2-bafa-2ac14cf398c2` and
      marketing Worker `f3ef6a5b-c47a-4f70-b79a-8e265e558a43` after all sixteen
      PR/main checks passed in 280/291 seconds. Exact assets, retained continuity,
      protected settings and two-engine artwork switching passed. The final local
      History fixture covered 32 contexts / 272 controlled requests; preceding
      workspace/picker/selector epochs remain separately pinned. Preserve failed
      Source geometry, overlapping-build, stale-assembly and checker evidence.
      Production History interaction and physical-wallet proof remain separate.

- [x] Complete a coherent frontend design pass across the app. Shared spacing,
      typography, facts, disclosures, dialogs and account context now cover all
      account sections, compose flows and Review. Licensed transparent logos,
      compact audit/raw layouts and preserved optional-tool state passed existing
      browser limits and independent source/rendered review. PR #127 and the
      fixture-only PR #128 shipped as main `f11685a`, Worker `a610dc5e-d026-42ff-a4a1-377e76b135c9`.
      Exact both-origin assets, three-namespace continuity, retained data and
      Chromium/WebKit Safe switching passed independent live closeout. Initial CI
      overflows, the corrected focus race and the single scoped main retry remain
      recorded; this does not prove every state or physical-wallet behavior.

- [ ] Measure and address the recurring transaction-shard memory pressure.
      Final frontend main's visible-queue fixture ended with exit 137 at 99.48%
      sampled memory utilization; its unchanged scoped retry passed at 19.13%.
      The killer and allocation owner remain unconfirmed. Preserve the failed
      epoch, per-mode workload, all sixteen checks and current serial execution.
      Attribute process/cgroup peaks across modes before choosing a fixture
      cleanup, process-lifetime or runner-capacity change. A passing retry is not
      a capacity fix; do not remove cases or relax behavior/resource assertions.
      A bounded process/cgroup observer is now locally qualified for the existing
      visible-queue step, with unchanged run command and all forty serial cases.
      Ten synthetic Linux/deadline/sink controls and independent corrective review
      passed. Both-engine local fixture qualification retained 206 reads excluding `/api/safe-extensions`
      plus four `/api/safe-extensions` reads; macOS correctly reported Linux observations
      unavailable. Normal Linux CI readback remains pending; no killer or capacity
      attribution follows from the instrumentation. PR #130 merged as `2a46445`
      after sixteen PR/main checks passed in 293/289 seconds. Its ordinary Linux
      fixture produced 151 process samples; cgroup memory files were unavailable.
      PR #131 then reproduced exit 137 near 99.37% Depot sampled memory. Its last
      process sample preceded the sharp rise by several seconds, leaving a 53-second
      gap before termination; no accumulating predecessor-process leak was shown.
      The two-tab fixture redundantly reinstalled Playwright's context-wide clock
      through the peer page. PR #131 corrected that proven ownership mistake and
      added internal phase markers while preserving both tabs and all forty cases.
      Both corrected PR and main runs passed; main produced 169 samples, with
      18.86% peak Depot memory and complete two-tab phase markers. Cgroup memory
      files remained unavailable. The reset's relationship to exit 137 remains
      unproven; retain the failed attempt and keep allocation attribution open.
      PR #132's ordinary PR/main runs passed all sixteen checks without retries in
      326/316 seconds; transaction-shard peaks were 18.60/18.93%. Main's observer
      recorded one skipped admission while a sample was active, not concurrent
      diagnostic I/O. These later passes do not identify the earlier allocation
      owner or prove a capacity fix.

- [x] Test one measured CI lane rebalance against current main timings.
      PR #129 moved the entire unchanged Details step from transactions-2 to
      transactions-1, preserving identical prerequisites, all 61 fixture commands,
      sixteen checks, isolation, output paths and limits. Local build/checks and
      independent source review passed. The unchanged-allocation baseline passed
      in 287 seconds with 2,647 aggregate runner-seconds; its longest transaction
      lanes differed by only five seconds, limiting the predicted overall gain.
      PR #129 merged as `09fa014`; all sixteen PR/main checks passed without retries
      in 281/291 seconds, with 2,635/2,684 aggregate runner-seconds. Main transaction
      lanes took 250/258/270/262 seconds and `checks` became critical at 287 seconds.
      The transaction allocation is more balanced, but these ordinary executions
      establish no reliable overall speedup or cost reduction. No runtime
      application deployment was needed; latency and memory work remain open.

- [x] Remove 23 unused local Safu worktrees after checking clean source, reachable
      commits, active process/file references and pinned dependency revisions.
      Use ordinary non-force removal; preserve active/dirty roots, Git refs and
      saved evidence. Removed generated dependency/build caches are reconstructible.
      After the frontend live closeout, removed four further superseded clean
      worktrees under the same checks, for 27 total. Ordinary removal succeeded
      and all Git refs remained unchanged; no physical disk saving is claimed.
- [ ] Prioritize the trusted Depot browser-image experiment. PR #110's WebKit
      acquisition took 253.869 seconds in one lane versus 3.790 seconds on main;
      the complete runs took 512 and 274 seconds. Compare a pinned, immutable
      browser image against the unchanged workload, preserving all sixteen checks
      and isolation from untrusted PR writers. Measure pull/setup and total wall
      time before adopting it. The [manual publisher and comparison](ci-browser-image.md)
      use a reviewed immutable digest as the code-integrity boundary; ambient
      trusted-job registry write/availability risks remain distinct. See
      [Depot CI cost and setup](depot-costs.md). PR #111 passed all sixteen PR/main
      checks. Its first publisher stopped before snapshot creation on pre-existing
      runner credential locations; diagnostics confirmed the fixed cleanup and
      actual command interface. The corrected publisher completed from qualified
      PR #113 main and reported its digest. Authenticated manifest capture and
      independent offline representation validation passed; earlier reader
      refusals remain recorded. Baseline A1 passed in 263 seconds, but consumer B1
      failed before runner creation because Depot could not resolve the immutable
      digest. The campaign stopped: A2/B2 were not dispatched, normal CI is unchanged
      and no image is adopted. Investigate supported immutable runner identities
      before proposing another finite campaign; no speedup or saving is proven.
- [x] Ship the measured Overview fixture browser reuse improvement. Reuse one
      browser per engine while retaining all 58 fresh contexts, serial case order,
      assertions, read limits and 64 captures. One paired local run passed with
      byte-identical results and screenshots: 113.722 seconds baseline versus
      105.118 seconds candidate. This is an 8.604-second local fixture saving,
      not an end-to-end CI or billing claim. PR #114 merged as `6f2c113` with
      Contacts alignment and deployed as Worker `863ae7b8-4261-4776-bd0b-5d9132d7478d`.
      All sixteen PR/main checks passed in 290/267 seconds, followed by exact
      both-origin assets, protected-runtime and both-engine live switching checks.
      Browser-install steps and all sixteen required checks stay intact.
- [x] Resolve the exact-main WebKit two-tab queue-refresh failure before another
      browser-image publication. PR #112 passed all sixteen PR checks, but main
      `35a3278` observed two requests where the concurrency fixture requires one.
      Distinguish visibility cancellation from simultaneous lock ownership;
      preserve the exact-one assertion, hidden-tab cancellation and request caps.
      Explicitly visible contenders and request ownership now pass all forty
      local cases once; PR #113 and exact main passed all sixteen checks.
- [x] Qualify and ship clean App asset restoration for cached release builds. PR #110's
      reused release worktree retained four unreferenced bundles after a cache
      restore; fresh App/service builds produced exact equality for all 172
      qualified outputs. An uncached App-only cleanup predecessor now removes the
      output before every Turbo build or restore. A cache-hit reproduction removed
      four injected stale files and restored exactly the fresh 55-file inventory;
      full local checks/build passed. PR #111 and its exact main passed all sixteen
      checks, and the build tooling is merged. Preserve the release equality gate
      and refuse stale output.
- [x] Unify parsed argument presentation across transaction intents and
      source-associated ABI candidates: compact address disclosures with saved labels,
      selectable exact monospace values, borderless bytes controls and consistent evidence chevrons.
      Preserve candidate ambiguity, full bytes and provenance. PR #110 deployed the
      shared renderer after keyboard disclosure and exact-selection qualification.
- [x] Finish shared decoded values in directory candidates, batch previews and
      scalar explanation fallbacks. Local candidate `9c3a833` passes 1,243 App
      tests, repository checks and 14 Chromium/WebKit contexts with exact keyboard
      selection, compact saved-contact labels, unchanged bounded reads and no
      wallet/external calls. Existing boolean, array identity and observed-token
      displays remain specialized. PR #117 deployed main `89c6f6e`, Worker
      `56e6f42c-41bb-4b01-b728-8d573383627e`, after all sixteen PR/main checks,
      exact-build/static verification, protected namespace/settings readback,
      live two-engine switching and exact retained-evidence persistence.
- [x] Qualify sequential keyboard navigation and contextual accessible value names
      for decoded values. PR #122 preserves exact selection and zero added wallet/API
      work. Eight Chromium/WebKit contexts cover canonical positions, forward/reverse
      Tab, native disclosures and held-read refusals. All sixteen PR/main checks,
      exact assets, protected settings, retained continuity and live switching passed.
- [x] Make expanded transaction details substantially denser: aligned label/value
      rows, compact audit entries and concise decoding context. Use selectable
      monospace addresses, hashes and amounts with exact-value copy controls.
      Retain every signed field, source record and verification distinction.
- [x] Reclaim the desktop space beside long raw transaction data. PR #124 deployed
      main `217ec14`, Worker `0aa4a84d-7d9b-40ee-a60d-f3f85917d113`. Meaning and
      audit precede one full-width raw section with natural mobile order and
      retained state. Repository checks, build, 1,295 App tests and six Chromium
      contexts passed with 68 reads, 16 captures, exact values and no overflow or
      wallet/external calls. Earlier height and fixture-restore failures remain
      recorded. All sixteen PR/main checks passed in 281/1,044 seconds; main
      includes one three-job recovery after exit 137, preserving thirteen successes.
      Exact assets, protected settings, retained continuity and both-engine Safe
      switching passed independent live review. Mobile density and Review
      composition remain separate.
- [x] Release the mobile Activity raw-field density slice. PR #125 deployed main
      `5f88475`, Worker `c56e2bbc-0198-4254-9ec8-8fdb6d2f3a77`. Short numeric fields
      pair at details widths of at least 320px; identities remain full-width.
      Full checks/build, 1,295 App tests and three build-output controls passed.
      Six Chromium contexts passed in 21.714 seconds with 68 reads and 18 captures,
      exact maximum/mixed/zero values, selection and containment at four widths,
      and measured 319px/320px breakpoints. Existing refusal, storage, compact-height
      and resize-state checks remain. The ordinary 390px fixture's signed-field grid
      shrank from 442px to 295px; no universal height claim. All sixteen PR/main
      checks passed in 294/292 seconds. Exact assets, protected configuration,
      retained continuity and strict two-engine switching passed independent live
      review. Physical-wallet signing and mined execution remain separate.
- [x] Bound long nonce presentation in transaction summaries. The maximum-uint
      fixture exposes a narrow nonce column wrapping into many lines despite zero
      horizontal overflow. Keep the full nonce accessible and selectable in exact
      transaction data; make summary identity compact without changing sorting,
      matching, hashes or authorization. Qualify ordinary and maximum nonces with
      keyboard access, account scope and unchanged read budgets.
      Completed in PR #127/#128: ordinary and maximum nonces are one-line
      summaries with full accessible names and exact selectable raw values.
- [ ] Improve diagnostics for abrupt CI process termination. PR #124's first main
      transaction shard exited 137 with 99.16% peak memory; the identical-tree PR
      passed and one scoped retry peaked at 19.32% and passed. The killer remains
      unproven. Capture bounded per-step process RSS, remaining children and cgroup
      memory events for a future recurrence without weakening checks, increasing
      limits or repeating paid campaigns solely to obtain a failure.
- [x] Keep loading visually quiet. Use neutral first-load skeletons and retain
      same-Safe observations during refresh; never carry another Safe's values
      across a switch. Settled errors must remain explicit and unknown balances
      must never become zero. Respect reduced-motion preferences.
- [x] Remove the Overview Transactions heading's ambiguous opposing-arrow glyph.
      Row navigation remains explicit; no transaction reordering is offered.
- [x] Release PR #109's portfolio discovery coverage fix after repairing the
      exact-main composition smoke failure. PR #110 carries the fix through all
      sixteen PR/main checks and verified deployment from `570ce8d` as Worker
      `cc8b3384-ba63-4254-8cdf-37f6299acd07`.

- [x] Refine the Safe header's avatar/name/metadata alignment and spacing between
      network, address/copy and quorum. Add reliable chain logos and contract-scoped
      token logos where available, using pinned public assets and consistent
      accessible fallbacks. Keep full identities and 44px interactive controls.
- [x] Expand token artwork using exact chain/contract identities and pinned public
      provenance. Start with canonical DAI on Ethereum and WETH on Ethereum/Base;
      assess issuer artwork and minimum-size guidelines before USDC/USDT. Symbols
      and untrusted metadata must never select an asset logo. DAI/WETH artwork is
      deployed in PR #113 after local checks, all sixteen PR/main checks and exact
      both-origin asset readback. USDC/USDT remain separate follow-ups.
- [x] Refine Overview transaction-card title/amount alignment, inset hover/focus
      areas, rounded row spacing and dividers. Replace oversized native tooltip
      prose with concise context while keeping full transaction evidence accessible.
- [x] Release the asset-discovery keyboard-focus correction. The old status
      target becomes empty and CSS-hidden after successful suggestions. Transfer
      owned continuation/retry focus to the existing assets heading before
      disabling the control; settlement must not steal focus after the user moves
      elsewhere. An earlier footer-region candidate passed DOM focus checks but
      both mobile engines measured it behind fixed navigation. Preserve that
      failure and the earlier stale 32-case wrapper postcheck failure. The existing
      34-case/484-read native campaign retains its case/request/resource budgets.
      The heading correction passed 57 focused tests, repository checks/build and
      all 34 cases locally, including both mobile viewport/nav/center-hit controls
      and retaining user-moved focus. Its native process exited naturally in
      40.757 seconds. Independent source/native review passed. PR #132 merged main
      `208a95f` after all sixteen PR/main checks passed without retries in 326/316
      seconds. Worker `c2c73889-1cc4-4790-b97a-5e154c80e546` serves exact assets;
      protected settings and original retained continuity passed. Both-engine
      ordinary switching passed in 4.571 seconds. Independent live closeout passed;
      production focus interaction and physical devices remain separate.

- [x] Ship consistent page headings, panel/control rules and self-hosted Manrope,
      Space Grotesk and Geist Mono across account pages. PR #108 is deployed from
      `ad5f6e9` as Worker `f27051f5-df1c-4ad3-8fa5-4159d7ba1c7d` after all sixteen
      PR/main checks. Both-origin font/cache checks and strict two-engine Safe
      switching passed; the initial stale font filename in the switch probe remains
      recorded separately. Physical-wallet and public-chain proof remain distinct.
- [x] Compact expanded transactions using correctly scoped observed token units,
      exact-value/address disclosures and shorter audit rows. The same release
      preserves material warnings, imported approval evidence and Review authority.
- [x] Align the Contacts mobile Edit/Remove text baselines without reducing their
      existing touch targets; the presentation review identified this minor follow-up.
      A Contacts-scoped margin correction is implemented and passed all six
      existing Chromium/WebKit contexts. PR #114 deployed from `6f2c113` after
      all sixteen PR/main checks, exact assets and protected/live readbacks.
- [ ] Investigate the measured Chromium mobile-navigation boundary hit-test mismatch.
      Access-intent fixtures now click the visible label within the same row anchor;
      all 144 cases passed. This corrects the fixture target and does not establish
      or fix a compositor/font cause for the original boundary interaction.
- [x] Simplify the ordinary idle incomplete-quorum execution panel after the
      presentation milestone. Existing mobile captures show roughly 457 px of
      repeated readiness, fee-payer and disabled-action content. Assess a native
      disclosure inside the existing ExecutionActions component, using its current
      readiness/state props and stable component identity. Keep material policy,
      stale/queued/unknown state, busy, checked, errors and submission outcomes
      directly visible; never discard a pending plan, focus or recovery state.
      Opening the disclosure must add no API, wallet or storage work. Keep the
      source assessment separate from implemented or rendered acceptance. The
      native disclosure is implemented with blockers, payer warnings and errors
      outside it, and material execution states force it open. Local qualification
      covers both browser engines. PR #113 passed all sixteen PR/main checks and
      deployed with exact asset and protected-runtime verification.

- [ ] Rebalance transaction CI only when repeated measurements justify a change.
      Exact-main `87cee94` completed all sixteen checks in 277 seconds; its four
      transaction lanes took 236/266/263/261 seconds. The unpublished four-step
      reshuffle predicts a 274-second slowest lane on this newer sample, so keep
      it held. A different four-step model improves the latest maximum by only
      three seconds; queue it for a coherent CI change rather than extra paid
      qualification. Preserve all fixture commands, environments and aggregate
      gates. Models establish neither actual speedup nor billing savings. The
      public-image canary remains independent and held pending mixed-tool
      qualification; this UI slice changes no workflow or image.
- [x] Ship the compact submitted-reference and optional-asset scheduling change.
      PR #105 deployed source `87cee94` as Worker
      `6c1aca05-4e54-42b3-b17b-256b507b8d92`. Full hashes, original account/network,
      critical warnings, immediate authority/balance reads and service limits
      remain. Uncached optional reads wait 250 ms; at most 64 exact quote packets can
      be reused for 60 seconds within their original freshness limit. Explicit refresh
      invalidates reuse and stale/canceled responses cannot populate the cache.
      Forty focused controls and repository checks/build passed. Compact-card
      qualification covered six Chromium contexts/68 reads, measuring 294 px on
      mobile 390 and 226 px on desktop. Assets passed 32 Chromium/WebKit contexts and
      464 reads with original ledgers and no wallet/external/page errors.
      Preserve the earlier Overview campaign timeout as a failure; its downstream
      switch stages never ran. Discovery-navigation, fulfilled-route completion,
      ambiguous Cancel and held-request fixture corrections preserved original
      request-count, stale-result and wallet-refusal assertions. Relevant serial
      native campaigns and complete targeted Linux lanes passed before all sixteen PR
      and exact-main checks; main checks spanned 277 seconds. Unused transport-completion
      helper controls were removed with their last consumers; all actual browser
      cases and three-minute owned-chain step limits remain.
      Both origins passed exact assets, live Safe/token, canonical draft and
      protected runtime readback. Both engines passed corrected strict live switching
      with exact scoped reads, stable shell/loading geometry, no stale values and
      zero console/page errors. Four isolated controls traced the initial WebKit
      error to Playwright screenshot preparation injecting CSP-blocked inline CSS.
      The corrected journey omits WebKit screenshots; all functional assertions,
      Chromium captures and product CSP remain. Preserve the initial failed result.
      Earlier 429s, complete WebKit visual parity, cache billing savings and retained
      activation remain outside that proof.
- [x] Prevent optional asset-discovery failures from presenting an unknown portfolio as
      a complete zero. The production Hyper Grants view showed `$0.00` after a bounded
      discovery read returned `429`, even though a later public read found a HYPER
      balance worth about $35,133. Preserve known positive values as partial, keep
      unknown assets out of numeric missing counts, and defer the avoidable initial
      native-only price request until discovery settles when no tokens are tracked.
      Qualify failure, retry, pagination, cancellation, refresh and account-switch
      coverage without raising admission limits or adding automatic retries.
      Completed in PR #109/#110; the existing portfolio coverage and retry
      fixtures preserve unknown and partial states.
- [x] Repeat the rendered Safe UI parity pass after the dark-theme release.
      Compare Overview, Queue/History, expanded transaction details, Review,
      audit timelines, account switching, dialogs and mobile states against
      current public Safe captures and upstream workflow documentation. Record
      screenshot-backed gaps and prioritize a coherent spacing, typography,
      surface, focus, hover and disclosure system. The reported claimRewards
      view needs compact address controls, bounded raw-byte disclosure, stronger
      summary/action hierarchy and a balanced details/audit layout. Preserve exact
      signed bytes and evidence access without making them the default reading
      experience. Use independent model critiques where available, then verify
      the implemented journey at desktop/mobile sizes in both themes and browser
      engines. Existing source inventory is not rendered parity acceptance.
      Four independent model critiques are now recorded, alongside loaded public
      Safe captures of desktop Overview, Queue, History, Assets and Settings,
      expanded claimRewards details and mobile Overview. The attempted mobile
      Queue screenshot caught a loading splash and is excluded from parity proof.
      The candidate bounds long decoded values behind exact-data disclosures and
      separates transaction actions from Activity's audit timeline. Next compare
      Review's sharing/publication controls, disclosure names, History filters
      and submission-panel density while preserving warnings and primary actions.
      PR #106 balances the Review meaning/actions columns and groups secondary
      sharing controls behind explicit disclosures. Focused quorum, layout and
      both-engine Activity campaigns passed locally. Its first CI run passed twelve
      checks; two leaf failures exposed smoke fixtures assuming those controls were
      open. The corrected fixtures open collection/owner and idle publication
      disclosures before interacting, preserving existing authority, request-count
      and publication lifecycle assertions. App smoke passed in 86 seconds. The
      first coordination correction exposed a busy-to-idle disclosure race;
      waiting for the existing busy state to settle passed the full coordination
      flow in 63 seconds. Both revisions passed independent review, natural exit
      and owned-process cleanup; the failed run remains recorded. PR #106 passed
      all sixteen PR and exact-main checks and deployed source `9c884a9` as Worker
      `bb026954-37ac-4fa7-9271-b326921a9042`; main checks spanned 287 seconds.
      Both-origin assets, live API and protected runtime checks passed, as did
      strict functional switching in both engines. Full Safe parity remains open.
      A separate unpublished mobile proposal-context slice passed source review,
      layout, both-engine quorum and complete Activity campaigns. It saved 53 px
      at 390 px with byte-identical desktop captures before the new typography
      integration. Those numbers are a baseline, not acceptance for the combined
      presentation candidate; its integrated browser/release gates remain pending.
      PR #127/#128 completes this bounded rendered pass across the named fixtures
      and sampled independent reviews. Broader workflow and continuing route
      parity remain open.
- [x] Keep the shell stable when switching saved Safes. Preserve the header,
      sidebar, navigation and workspace geometry while the new account loads;
      update identity and content without a whole-page loading flash. Keep old
      account data non-actionable, cancel superseded reads, preserve approval-loss
      confirmation and prove rapid switching, Back/Forward and failed reads.
      The candidate keeps the shell mounted and clears account-specific content
      while new reads settle. Both browser engines passed rapid switching,
      Back/Forward and failure cases. Global submitted-transaction references
      remain visible with their original account and network after switching;
      governance, automatic execution and the owned Anvil/Worker smoke passed.
      PR #103 passed all sixteen PR and main checks and deployed as Worker
      `f095739d-fc44-479f-80f6-ec694bbc888a`. Live Chromium observed both loading
      transitions, the three correctly scoped Safe reads and unchanged shell
      nodes/geometry without stale amounts or nonce. Optional price/discovery
      reads returned 429. Source review identified scoped admission and optional
      read churn; the separately held scheduling/quote-reuse candidate above
      addresses avoidable starts without increasing service limits. PR #105's
      corrected live journey now passes both engines as recorded above; handled
      busy responses remain separate from complete happy-path enrichment proof.
      Completed by the shipped switching changes; PR #127/#128 retains two-engine
      shell and account-scope qualification.
- [x] Remove unused local Safu worktrees without losing unfinished source.
      Removed 250 inactive trees and retained nine active or qualification-bound
      trees. Recovery refs preserve every removed head; verified binary patches
      and untracked-source backups preserve all eleven dirty trees in the retained
      local recovery archive.
      Independent restoration and final inventory checks passed. The separate
      original Safu repository was left intact.
      A later pass removed six more unused clean checkouts with normal worktree
      removal and preserved all branch references. Four obsolete release heads
      remain reachable from main; the unmerged diagnostic branch and dirty
      diagnostic checkout were preserved. Active qualification and release roots
      remain separate from removal candidates.
- [x] Remove redundant approximation prefixes from portfolio values, balances
      and compact transaction amounts. Keep the estimated-value label and exact
      amounts in existing details and signed fields, plus meaningful tiny-value
      limits. PR #102 is deployed as Worker
      `29c3f0a9-0213-420b-8aa9-15b5456f3827`; all sixteen PR/main checks,
      controlled theme/Overview cases and both-engine live checks passed.
- [x] Add dark mode as the default, retaining the current Safu palette as an
      explicit light mode. Persist the user's choice, apply it before first paint
      without a light flash, and keep the control accessible and compact. Verify
      both palettes across Overview, Assets, Queue/History, Review, Settings,
      dialogs, wallet icons, loading/error states and mobile navigation, including
      contrast, keyboard focus and unavailable browser storage. Coordinate with
      the open-font styling pass; neither theme changes transaction semantics.
      PR #102 shipped the palettes and compact header control. Ten controlled
      theme cases and the existing 58 Overview cases passed; live Chromium and
      WebKit confirmed default dark, persisted light and request-free toggles.
      Fingerprinted JavaScript/CSS remained zero-transfer on warm visits; the
      stable theme bootstrap revalidated. Font selection remains separate.
- [ ] Make Safu's own independently rebuildable index the normal coordination
      experience. Users should discover proposals, approvals and history
      automatically; portable files also bootstrap another instance. Build on the
      existing full-payload publication/discovery path and retained evidence work,
      preserving their activation gates. The first remote retained profile passed
      with CPU at most 215 ms. The metadata profile completed all 347 requests but
      failed the unchanged 250 ms CPU gate: fourteen observations exceeded it,
      peaking at 1,165 ms. Both runs cleaned up and left production unchanged.
      Replace full-archive reads with bounded selected-record projections and
      metadata-only deletion before requalification; activation remains held.
      Keep archive/admission resources absent on routine releases until that
      qualification passes. PR #104 deployed the default-off configuration as
      Worker `dc45ef41-18b3-4915-8856-9c8d01ff394d`; all sixteen PR/main checks and
      both-origin HTTP/protected readbacks passed. This is not activation or a
      new browser-cache campaign. At that stage, final-main source qualification
      and fresh CPU profiles were still required. The corrected
      producer is deployed default-off, but its first refreshed runner attempt
      refused before authentication because the verified workload proof omitted
      the module path required by its caller. No preview resources or CPU
      measurements resulted. The corrected verifier and actual proof-to-loader
      boundary then passed for both profiles. The fresh baseline completed all
      347 requests, 21 critical operations and two restarts, but four of its 754
      numeric CPU observations exceeded 250 ms, peaking at 355 ms in page writes
      and reads. Full cleanup, independent eight-request resource/routing readback
      and protected-production readback passed. The metadata profile was not run.
      PR #107 optimized canonical page validation without raising limits and shipped
      default-off as source `f8e4c0d`, Worker
      `6fa0e589-22db-47e8-8717-59babe57477a`; all sixteen PR/main checks and live
      readbacks passed. The frozen producer then passed both complete local
      347-request/21-operation/two-restart profiles and both interruption/cleanup
      campaigns. Independent review and main-input equality passed; preserve the
      earlier verifier timeout and CPU failures. Both fresh remote profiles then
      passed against the reviewed source-equivalence receipt for release `753fac6`:
      each completed 347 requests, 21 critical operations, 754 distinct normalized
      numeric records and two persistence boundaries. Maximum CPU was 150 ms for
      baseline and 58 ms for metadata, below the unchanged 250 ms cap. Independent
      eight-GET cleanup and protected default-off production checks passed after
      each. These finite observations prove neither unique invocation counts nor
      lossless delivery and do not guarantee future CPU. See the
      [qualification outcome](retained-imports.md#fresh-remote-qualification-20-october-2026).
      The reviewed first activation and same-source redeploy now pass live
      automatic import, natural source-job expiry, fresh Chromium/WebKit cold
      recovery and exact retained-evidence persistence with all namespace IDs
      preserved. Source `787c634` remains at 250 ms CPU, standard usage, private
      Alchemy and no publisher. Commit the reviewed durable default-on config and
      matching guard together, then pass exact-main/config equivalence before
      unfreezing ordinary releases. An unset variable must never hide retained
      data; rollback preserves identities and evidence.
      An empty independent instance must recover
      the same published proposal/signature bytes from public chain data without
      the original Safu server, browser or private database; a verified export can
      accelerate that rebuild. Prove cursor/reorg recovery, restart/resume,
      overlapping imports, source identity and explicit coverage gaps. A hash or
      index entry alone cannot recover an unpublished or unavailable payload.
      Index observations never replace fresh Safe authorization checks.
      Qualify a [public read API and cacheable object/snapshot surface](public-evidence-access.md)
      so independent operators can fetch the same records cheaply. R2 Standard's
      public egress is free; storage, origin operations and Worker queries remain
      metered. Keep private drafts out and prove cache hits, bounded manifests,
      bootstrap/resume and missing-object behavior before activation.
      A synthetic two-reader experiment measured 39%, 52% and 99% fewer warm-read
      transfer bytes from persisted derived state than from equally compressed full
      exports, while cold reads transferred more bytes. The run used trusted local derived state in one
      process; fresh-process restart, end-to-end deadlines and peak memory remain
      unproved. Public Hyperlane checkpoint/bucket mechanisms were also reviewed,
      but Safu has no messaging consumer that justifies a protocol dependency.
      Revisit this consumer only after the retained archive is live.
- [ ] Study graph-guided indexing and workers/queues: start from user demand and
      known Safe references, deduplicate bounded jobs, prioritize active multisigs
      and resume verified block ranges. Compare Heimdall's architectural concepts
      without copying private code, configuration or operational data. Define
      per-chain/provider concurrency, retry, scan-depth and RPC/cost budgets;
      discovering a wallet or relationship must not trigger an unlimited crawl.
      Begin only from explicit root Safes, and never create recursive automatic
      watches from discovered owners or relations.
      Measure actual method/request usage and indexing lag before increasing work.
- [x] Expand automatic 4byte.directory coverage without another manual lookup
      step. The provider is already deployed; fix selector fallback being blocked
      by the two-ABI-target limit and include visible History proposals through
      the same bounded, foreground-aware consumer. Keep incoming records separate,
      exact filters, full-calldata binding, collisions, incomplete coverage and
      current six-start/shared minute and per-generation attempt bounds. Focused
      controls cover the reported `0x5d0b5205` / `claimRewards(address,address,bytes)`;
      eight built-app contexts pass with 52 exact API calls and zero wallet or
      external requests. Independent review, all seven PR and final-main checks
      passed. PR #96 deployed as Worker `dd9f4c94-bb5d-41cc-8c54-21d712b5dffe`;
      both HTTPS origins, protected runtime, current Safe/draft/token/Settings reads
      and Chromium/WebKit warm-cache checks passed.
- [x] Ship bounded automatic decoding for immediate unknown CALL children in
      Review's existing action tree, including DELEGATECALL MultiSend parents.
      Shared directory budgets, exact path/bytes/context, ambiguity and manual ABI
      precedence passed independent review, focused tests and eight real browser
      contexts with exactly 52 API calls and no wallet/external requests. Source is
      deployed in PR #98 as Worker `045a086c-f736-4c4b-a60b-d4b98cdd07a0`.
      All sixteen PR and exact-main checks passed in 4m17s and 4m27s. Both
      origins match built assets; live Safe/draft/token/Settings, protected runtime
      and two-engine warm-cache checks passed. Nested Queue/
      History, deeper recursion and retry policy remain separate follow-ups.
- [ ] Design explicit expiry/recovery of transient selector/ABI misses. Existing
      automatic attempts remain spent per imported generation; tab/filter changes
      must not farm a fresh request budget. Reuse successful evidence and preserve
      foreground cancellation and shared rate/byte/CPU limits.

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
      Current candidate removes repeated canonical page validation without changing
      shared-core validation, authority, atomic storage or limits. The most recent
      complete remote baseline failed four of 754 CPU samples (maximum 355 ms),
      despite all 347 requests/21 critical operations passing. The fresh candidate's
      local baseline passes 347/21 with two restarts and physical cleanup; the next
      stage stopped at an offline verifier's 30-second deadline before native launch.
      Preserve that partial sequence and all failed epochs. Review the verifier's
      batched Git checks, then qualify remaining local stages before a fresh remote
      baseline/metadata sequence. Retention stays off. Earlier history follows:
      use bounded per-Safe SQLite captures, exact-hash retrieval, fixed retention
      and late-write fencing. Earlier Cloudflare campaigns failed full qualification;
      the integrated workflow runtime passed 347 native workerd/SQLite requests,
      21 critical operations and two restarts. Its fresh Cloudflare campaign passed
      232 seed and 10 restart requests but failed during expiry/cleanup, before
      complete evidence export. Independent readback proved deletion of the
      collector, preview and three namespaces, unchanged disabled parent routing
      and unchanged production. Diagnose the safe failure code/partial ledger
      before any rerun; no full CPU qualification or activation follows. The instrumentation-only trial passed original-URL
      recovery and proven-empty cleanup framing (ten numeric observations, maximum
      27 ms), independent resource deletion and unchanged production readback.
      It proves neither unique/lossless delivery nor the full optimized workload.
      Keep every numeric CPU observation within 250 ms, at least 200 distinct
      samples and all 21 successful critical operations. No public archive is active.
      Follow-up baseline completed all 347 product requests and exported 754
      observations, maximum 188 ms, but failed the version/phase evidence oracle.
      Independent replay isolated 151 older admission-version rows in later
      phases; the missing original status snapshot prevents retro-qualification.
      Cleanup and eight independent deletion/routing GETs passed. The corrected
      evidence oracle and status persistence passed independent review. The next
      fresh baseline attempted 340 of 347 requests and failed near its unchanged
      product deadline, without a final CPU export; cleanup and independent
      deletion/routing and production checks passed. Replace the driver's fresh
      process/TLS connection per product request with bounded connection reuse,
      preserving exact workloads, sequential cleanup, every cap and deadline.
      Qualify that transport locally and independently before another campaign;
      metadata remains held and failed attempts stay failed.
      Independent source-graph review also found that the previous qualification
      producer loaded the retained components without the full production Worker
      initialization graph or public Hono read handlers. Preserve those results as
      component evidence. Refresh the producer from final source, exercise actual
      public read handlers and retain every existing workload/CPU/deadline gate;
      automatic production retention and cold recovery need separate live proof.
      Fresh reviewed V6/V9/V5 local transport campaigns each passed 347 requests,
      21 critical operations, two persistent restarts and physical cleanup; both
      interruption controls passed physical group/port/state cleanup. All 314
      mapped inputs stayed unchanged. Child awaited-SIGINT cleanup, V7 launcher
      orchestration, exact-main binding and remote billed CPU remain separate.
      The targeted-storage correction now has fresh maximum-calldata and
      distributed-metadata local runtime passes: 347 requests, 21 critical
      operations, two persistent restarts and zero physical state after cleanup
      for each profile. Both interruption campaigns passed, and independent
      review confirmed the exact inputs. Reuse that runtime/workload only after
      final-main source/compiler equality; refresh binding metadata and run both
      fresh remote billed-CPU profiles. Default-off production remains unchanged.
- [ ] Turn the owned-local standard `eth_simulateV1` investigation into a reviewed
      simulation capability milestone before choosing a production adapter. Nine
      pinned Anvil/Safe scenarios passed with exact response binding, genuine
      quorum and nonce refusals, Safe inner versus outer failure, ordered rollback,
      false-return tokens, installed guards and unchanged persistent state.
      Independent mutation/deadline/child-cleanup controls and full root checks
      passed. Public-provider/client compatibility, unsigned overrides and
      attributable asset effects remain unqualified; select and bound a concrete
      product consumer before activation. Before exposing a public runnable command,
      replace the fixture's machine-specific Anvil path with the existing tool
      resolver, verify pinned Foundry 1.5 before launch, and document disposable
      loopback state, report limits and child cleanup.
- [x] Qualify distributed imported approval metadata separately from the retained
      maximum-calldata case. A bounded native workerd/SQLite comparison on the
      final workflow runtime preserved 80 rows and roughly 2.09 MiB per capture,
      but 10,640 metadata records distributed across all pages took 5.85 times
      the median host wall time of 1,024 metadata records on the two late pages.
      This is local elapsed time, not billed Worker CPU. Preserve the existing
      20,400 distinct-owner candidate case and the 347-request/21-critical-operation
      plan; review a bounded additional metadata case before making broader
      qualification claims. Profile parsing, serialization and persistence before
      deciding whether a runtime optimization is needed. The second CPU correction
      now passed the fresh distributed-metadata remote campaign: 347 requests,
      21 critical operations, 754 normalized numeric records, maximum 58 ms against
      250 ms, two persistence boundaries and independent cleanup. The separate
      maximum-width baseline peaked at 150 ms. Production activation and live
      retained recovery remain separate gates.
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
      Review also interprets strictly canonical bounded Solidity `Error(string)`
      and `Panic(uint256)` return bytes while preserving the complete raw payload;
      custom and malformed payloads remain unknown.

- [x] Finish compact named-value presentation for administrative intents. PR #115
      deployed from `787c634` as Worker `5302bd62-4313-40e5-bec2-0bd263ae2572`.
      Keep exact values selectable, full addresses/bytes available,
      native disclosure targets consistent and every untrusted interpretation,
      ambiguity and authority warning intact. Integrated review, rendered
      qualification, protected CI and rollout passed.
      All 1,243 App tests and twelve mapped administrative vectors passed.
      Six Activity contexts and twelve Chromium/WebKit access-intent contexts
      passed with exact canonical fields, bounded reads and no wallet/external
      calls. Both owned processes exited naturally with unchanged inputs.
      Independent final review, all sixteen PR/main checks (283/283 seconds),
      exact both-origin assets and protected/live two-engine readbacks passed.
- [x] Show semantic values in administrative transaction summaries. PR #121
      deployed main `c89b66d`, Worker `71e61c29-afba-487c-a4d9-6b0b4832f125`.
      Add/remove/replace owner and disable module summaries foreground affected
      identities while retaining predecessor pointers in exact transaction data.
      Compact visual addresses retain full accessible text without asserting current
      membership. All 1,288 App tests,
      repository checks and the full build passed. Six Activity contexts and
      twenty-eight both-engine inbox contexts passed with exact raw fields,
      unchanged storage and bounded reads. The narrow hidden-label overflow is
      fixed. An initial Linux CI fixture race is preserved; explicit popup,
      keyboard-open and Forward balance-response fences retain the same request
      oracle. Independent source/runtime review, all sixteen corrected PR/main
      checks (283/301 seconds), both-origin assets, protected settings, exact retained
      continuity and live Chromium/WebKit switching passed. Physical wallets and
      public-chain execution remain separate.
- [x] Refine interpretation/evidence metadata typography separately from named
      transaction values: readable secondary labels, consistent spacing and
      disclosure controls across Activity and Review. Preserve source provenance
      and verification distinctions; avoid shrinking or hiding material warnings.
      The candidate now aligns target/source/date-or-block/signature rows, separates
      passive provenance from argument controls and uses 12px monospace identifiers.
      Repository checks, the full build, 1,290 App tests and three build-output
      controls passed. Six Chromium contexts passed with 68 reads, 16 captures,
      exact values, unchanged storage and no wallet/external calls or overflow.
      Independent review passed. PR #123 deployed main `171ee8d`, Worker
      `9c06126e-890b-4a34-87ba-93a0e97856e4`, after all sixteen PR/main checks
      passed in 295/282 seconds. Exact assets, protected settings, retained continuity
      and strict both-engine switching passed independent live review. The first
      probe stopped before browser work on a checkout allowlist; its tooling fix
      preserves all live assertions. Desktop audit composition remains separate.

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

- [ ] Keep the Safe parity audit comprehensive across whole workflows, including
      row summaries, expanded details, audit events, primary actions, linked detail
      routes and recovery. Use the pinned upstream source and observed reference
      layouts to identify gaps before implementation. For each milestone record
      entry/default state, success, refusal/recovery, keyboard and outside-click
      behavior, direct links, mobile/desktop density and provenance. Compare the
      actual rendered journey after implementation; the presence of a route,
      generic call or component alone does not establish parity. The audit log
      shipped in PR #81; publication/replacement events remain separate below.

- [x] Refresh the nonce when a user explicitly reviews a newly composed transfer.
      The ordinary composer currently starts from the account observation, so an
      intervening Safe transaction can lead to a correctly refused stale Review.
      Use one bounded, cancellable read before constructing a new draft; preserve
      deliberate future nonces and never rewrite an existing reviewed or signed
      proposal. Cover advancement during both composition and inspection, plus
      navigation and account changes while the read is pending. Send again's
      scoped fresh-read work does not establish delivery of this general change.
      Built locally: ordinary native/token Review shares one bounded fresh read,
      invalid inputs stay local, and second advancement during inspection never
      rewrites a proposal. Independent source/fixture reviews, 38 two-engine cases
      (328 calls), four Send-again cases (48 calls), affected-consumer regressions
      and actual Worker/Anvil execution smoke passed under existing admission caps.
      Full current-main assembly checks/tests/build passed. PR #88 shipped this
      behavior; the verified PR #91/#92 rollout retains it, with live Safe and
      draft checks and no rewriting of existing reviewed proposals.
- [x] Complete a source inventory against Safe's useful account and transaction
      workflows. Compared Overview, assets, Queue/History, transaction details,
      approval/execution, Settings, Contacts and import/recovery against public
      Safe UI revision `6d27e4e97135b4012933af5c442c15720025cb27`. Dense Overview,
      audit timelines and guided governance already exist; modules, local-data
      portability and useful exports are the next gaps below. This is source
      comparison, not browser or physical-wallet parity proof. Use Safe as a
      workflow reference; keep Safu's independent implementation and branding.
- [x] Show installed execution extensions in Settings through a separate,
      header-bracketed read-only observation: guard, fallback handler and at most
      sixteen modules with explicit continuation/unavailable states. Keep this
      separate from the proposal authorization snapshot. Prove supported-version
      storage/ABI reads, empty/configured controls and sentinel/cycle/duplicate
      refusals against owned Safe/SafeL2 fixtures. Route/account cancellation,
      compact disclosures and zero wallet/background Overview reads precede
      release; mutation controls are a separate milestone. Implemented locally
      with seven RPCs, a five-second deadline, strict 4 KiB response and separate
      observation DTO. All eight owned Safe/SafeL2 fixtures passed 32 observations;
      56 Chromium/WebKit mobile/desktop cases passed with 272 API requests and
      zero wallet or external requests, including a held-read switch between
      different accounts and reported versions. PR #89/#90 shipped the reader;
      all seven final checks and both-origin live/protected/cache readbacks passed.
      The current PR #91/#92 release also passes eight live observation/refusal
      GETs. See [the observation boundary](safe-extensions.md).
- [x] Recheck Review density against actual unsigned, partial/full-quorum,
      queued and submitted renders, including the audit log's position. The latest
      synthetic desktop full-quorum capture puts its first event near the bottom
      of a 900 px viewport and leaves the summary column mostly empty below.
      Reduce duplicate optional collection panels and routine terminal notices;
      preserve primary actions, safety warnings, exact data, exports and loss
      guards. Inspection found the completed-import Cancel capture was taken
      before the finally-state update; it does not establish a persistent bug.
      Publication visibility in that fixture does not establish production activation.
      PR #94 removes the redundant no-wallet automatic-status paragraph
      and uses Approval files for a completed collection. Both engines passed all
      43 activity contexts with unchanged 389-call ledgers; the audit panel moves
      about 54 px earlier. The full 1,064-test App suite, checks and build passed.
      All seven PR/exact-main checks and both-origin asset, live-read, protected
      runtime and two-engine warm-cache readbacks passed on source `5f83d28`,
      Worker `85279ee7-fd59-4810-baaa-25f518971f25`. A cohesive audit/action rail
      remains a separate improvement.
      PR #127/#128 requalifies the unsigned, partial/full-quorum, queued and
      submitted fixture matrix. This is bounded state coverage, not every possible
      Review render.
- [x] Consolidate Review's audit trail, readiness and primary action into one
      compact rail, with secondary file management and publication disclosed.
      Preserve natural mobile DOM order, all refusals and exact-data access.
      The integrated rail passes 1,070 App tests and full checks/build. Both-engine
      activity fixtures cover 43 measurements / 389 requests each; corrective
      recovery Worker/Anvil, draft simulation and incomplete-owner layout checks
      passed. Independent review found and corrected recovery-warning ordering.
      Root verified all twelve authored source and sixteen built asset hashes.
      Audit now precedes the primary action; this moves the mobile action later,
      so no first-screen action claim follows. CI, release and live proof remain.
      The current sharing/density candidate keeps approval-file admission ahead
      of the collapsed owner roster, makes Download transaction primary, and
      closes idle publication controls while preserving active and error states.
      Approval files and sharing now occupy the wider meaning column; audit and
      execution remain in the right rail. On the same full-quorum/disconnected
      desktop fixture, both engines reduce the page from 1,683 to 1,403 px and
      move publication from about y1,412 to y1,100 without moving the primary
      action later. Mobile action position is unchanged; no overflow at390/1280.
      Repository checks/build, focused sharing controls, actual Review keyboard
      and quorum fixtures, and both complete Activity engines passed with natural
      exits and absent owned process groups. Independent source and four-render
      visual review is clear for this slice. CI and deployment remain pending;
      these renders do not establish all-state or full Safe feature parity.
      The rail and secondary disclosures shipped and were requalified in PR
      #127/#128; see the frontend release record above.
- [ ] Further reduce repeated account/transaction headings and routine evidence
      copy in mobile Review after the balanced sharing release. Compare unsigned,
      partial-quorum, complete-quorum and refused states; keep custom/refund,
      provenance, ownership and submission warnings visible when relevant.
      Measure the primary action's position rather than page height alone.
- [x] When owner policy changes during Review, make the primary action return to
      Settings instead of offering a fee-payer connection that cannot unblock it.
      Preserve the policy refusal and require a new proposal/inspection. Cover
      connected and disconnected wallets without sending a wallet request.
      This remedy already landed in [PR #197](https://github.com/paulbalaji/safu.biz/pull/197).
      Current governance regressions cover before/after signing, execution
      preparation and disconnected unsigned/collected states; this was a stale
      backlog entry, not a new product change or physical-wallet qualification.
- [ ] Share bounded owned-process cleanup across remaining local campaign scripts.
      Some detached launchers still return after only the direct child exits.
      Require direct close and absent process group, escalate within fixed bounds
      and cover parent-exit/grandchild-survival. Preserve earlier reports; their
      product oracles do not independently prove process-group cleanup. Native
      batch's three-second TERM/three-second KILL group-and-pipe check is now
      shared with the local coordinator, including its restart path. Lifecycle
      regressions exercise surviving descendants with inherited or already closed
      parent pipes and TERM-resistant groups through both consumers (18 cases
      already qualified in
      [PR #315](https://github.com/paulbalaji/safu.biz/pull/315)). Four additional
      owned Worker fixtures
      (Contract ABI, Token Discovery, Safe Import and Recovery Evidence) now use
      the shared tracker and stop helper; Contract ABI's two mid-flow restarts
      also use it. These are consumer adoptions, distinct from the 18 shared
      lifecycle cases. Three stateful local Worker/SQLite fixtures (Import Job,
      Retained Imports and Retained Import Objects) now retain their handle if
      shutdown rejects, clearing it only after bounded settlement. The crash
      path uses direct SIGKILL-first cleanup with bounded settlement and no
      preceding TERM. Shared lifecycle coverage comprises 20 cases: the prior
      18 TERM-first cases plus two SIGKILL-first cases. These synthetic local
      fixtures are not chain-execution proof. Governance and Incoming Transfers
      also use shared shutdown and now belong to the script type-check gate.
      Incoming Transfers retains its handle until shutdown succeeds and attempts
      bridge closure even when stopping fails. Both preserve scratch state when
      final cleanup fails. The native-coordination runtime fixture now uses the
      same group-and-pipe settlement while preserving its shared stop promise,
      interruption signals and runtime budgets. Its handle remains available on
      shutdown rejection, and source snapshots include the shared helper. The
      owned-chain API Kit fixture also tracks each launch through shared shutdown,
      records child close events, and skips scratch deletion if final process or
      bridge cleanup fails. Its child-count, request and report limits are unchanged.
      The Geth fixture retains its existing bounded individual/group/pipe check;
      all fourteen tracked detached launchers are covered by these two paths.
      Ordinary and nested Anvil demos now opt into direct-child scope without
      changing their non-detached launch or interruption behavior. Their teardown
      uses the shared three-second TERM and three-second KILL phases, waits for
      child close, and keeps ordinary-demo scratch if shutdown fails. Two direct
      child regressions cover graceful and TERM-resistant exits without claiming
      descendant-group cleanup. Draft, Safe-extension and multi-version Anvil
      fixtures also use direct-child scope. Draft interruption listeners are
      removed even after stop failure; multi-version Anvil shutdown is attempted
      even when bridge closure fails, with scratch deletion after the full cleanup
      chain. The extension fixture now participates in script type checking.
      Publication, approval-recovery and history Anvil fixtures now also use
      tracked direct-child shutdown. Approval recovery retains its handle across
      the real chain stop and offline reconstruction; final stop failure preserves
      scratch. History attempts Anvil shutdown even after proxy-close rejection
      and only removes scratch after successful cleanup. Its CLI children are
      tracked at spawn for final teardown. History and multi-version CLI commands
      now share an abortable completion wait with their existing 40-second/3-MiB
      and 30-second/2-MiB budgets. Deadline or output refusal enters bounded
      SIGKILL cleanup rather than waiting indefinitely for pipe closure. Failed
      cleanup keeps the handle for final teardown; bridge and Anvil cleanup are
      still attempted, and scratch is only removed after the full chain succeeds.
      A dedicated lifecycle suite is included in CI and script type checking.
      Publication, approval-recovery, Recovery Worker and ordinary demo fixtures
      now route CLI commands through the shared bounded async runner with their
      existing 30–40-second/2–3-MiB budgets and private-key environment filtering.
      CLI children drain before fixture resource cleanup; cleanup failures preserve
      scratch. Signature-producing CLI operations remain serial and ordered. The
      runner owns each direct CLI child, not its descendants; no claim is made
      that current CLI processes resist TERM. These owned local fixtures do not
      qualify physical-wallet behavior or public-chain finality.
      No production behavior changes.
- [ ] Add separately typed, bounded module execution History. Preserve module,
      chain/Safe, execution hash, failed outcomes and incomplete pagination as
      source observations. Never manufacture an owner proposal, quorum, approval,
      Send again or checked receipt from a module record. Reuse unified ordering
      only after defining stable identity and correction/conflict behavior.
- [x] Add explicit local export/import of saved Safes and Contacts. Preview
      conflicts before writing and preserve current chain/checksum/name and
      storage limits. Use a strict versioned format; exclude proposals, approvals,
      activity, submissions and wallet sessions. This is browser-data portability,
      not shared-team synchronization or authority.
      The App-only implementation passed 25 focused controls, the full 1,051-test
      App suite, checks and build. Four Chromium/WebKit mobile/desktop journeys
      passed with zero transfer API/wallet/external/error activity. Peer edits
      invalidate preview before any write and clear the file input for re-review;
      partial storage failures report actual per-store outcomes without rollback.
      Independent review completed with corrective validation-copy and export
      recovery checks. PR #91 and fixture repair #92 passed all seven PR/final-main
      checks and deployed as Worker `0fe7ca95-6b74-4a99-90d8-58a8d2113501`.
      Both origins serve matching built assets; live Safe/draft/token and Settings
      checks, protected runtime and both-engine warm-cache checks passed.
- [x] Export an honest snapshot of already observed History without new fetches.
      Include exact record identities, source dates/status, retrieval context and
      partial/unavailable coverage. Keep incoming log/trace identities separate
      from Safe hashes. Bound bytes/rows and prevent spreadsheet formula injection
      if CSV is offered; never label the result complete account history.
      Built locally as strict compact JSON for at most 28 displayed records and
      8 MiB, with exact scoped identities, no raw signature bytes and explicit
      stale/partial/failure coverage. Six focused tests, full checks/tests/build
      and both native engines passed; export added zero API or wallet calls.
      Independent source, boundary, generalist and final-delta review passed.
      Current-main integration retains the five exact authored App files and
      passes repository checks, the 1,057-test App suite and the service build.
      PR #93 passed all seven PR/exact-main checks and deployed as Worker
      `d3b26c2f-8b80-4eef-88bd-b630a50dc7e3`. Both origins serve matching built
      assets; live reads, Settings refusals, protected runtime and both-engine
      cold/warm cache checks passed. This does not establish complete history.
- [ ] Add read-only NFT holdings after a bounded source and stable identities are
      defined. Preserve exact contract/token IDs and ERC-1155 quantities, expose
      partial/unsupported observations and avoid automatic remote media loads.
      Transfer composition and approval management require separate verification.
- [x] Add a compact transaction audit timeline beside expanded transaction details
      and Review: creation, signer identities and approval progress, submission,
      verified execution, timestamps where available and the next required action.
      Distinguish imported event metadata, cryptographically checked approvals and
      receipt evidence without repeating verbose source disclaimers. Preserve
      original signatures/source details in disclosures and never invent missing
      actors, timestamps or execution outcomes. Reuse existing approval and
      execution controls, with responsive and refusal coverage. Built locally:
      the shared Queue/History and Review timeline retains source attribution and
      dates keyed to exact owner/signature bytes, distinguishes checked signatures
      and receipts, and keeps full identities/raw signatures in disclosures.
      Independent core/UI corrective review, 17 focused timeline tests, genuine
      signature controls and Chromium/WebKit activity and quorum fixtures passed.
      PR #81 passed all seven PR and exact-main checks and deployed as Worker
      `110d013b-38ca-4f40-8dc1-855d589e7d3c`; both HTTPS origins serve the
      matching assets, and live Safe/draft/token/protected-runtime checks passed.
- [x] Compact Review around its next action. The prior screenshot audit
      exposed an unsigned draft preview after a complete quorum, plus a long
      duplicate owner/import/download panel below execution. Make optional stages
      secondary when their work is complete, keep checked identities in the audit
      log and preserve exact-data access, approval-loss guards and all refusals.
      Put meaning, current approval state and the next action before secondary
      panels on mobile; qualify current/queued/unsigned/complete/submitted states
      and keyboard recovery before release. Built locally: status and the relevant
      primary action now precede the audit log and auxiliary publication controls;
      complete-quorum collection and unsigned-preview options collapse while
      errors, results, excluded-owner warnings, exports and raw access remain.
      The fee-payer panel starts at 919px instead of 1413px at 390px and at
      459px instead of 775px at 1280px. These are panel-top measurements, not
      Execute-button coordinates. Both native engines passed, including a configured
      local publisher ordering regression. PR #81 passed all seven PR/exact-main
      checks and the verified rollout above includes this layout.
- [x] Add guided cancellation for an unconsumed transaction through a canonical
      same-nonce, zero-value self-call. Reuse normal Review, signatures, quorum,
      simulation and checked inclusion; explain competing proposals and the nonce
      consumed by whichever executes first. Never call local removal rejection.
      Require independent contract oracles, stale/changed-account refusals, exact
      links and responsive end-to-end coverage before release. Built locally:
      expanded Queue audit logs prepare the exact canonical replacement without
      carrying target signatures. Nine native cases per browser cover current and
      future nonces, consumed/mismatched inspections, duplicate suppression,
      cancelled/obsolete reads and approval-loss guards. All eight pinned Safe and
      SafeL2 releases passed actual local execution, both nonce race orders,
      insufficient/wrong signatures and queued execution after a predecessor.
      Independent core/UI/contract review and full local checks passed; PR #81
      and exact-main checks passed, and the verified rollout above includes this
      flow. Physical-wallet and public-chain proof remain separate.
- [ ] Qualify one useful public ERC-4626 deployment for a compact observed-vault
      section through the existing personal Alchemy RPC. Preserve exact-block
      conversion, underlying units, partial/unpriced state and receipt overlap;
      keep its value separate from wallet totals. Select an actual consumer before
      adding adapters. Independent conversion and responsive/refusal evidence are
      release gates.
- [ ] Qualify the public legacy Symbiotic stHYPER vault as a concrete position
      consumer. Source/runtime association is verified, but account ownership and
      balance remain unproven. This deployment is not standard ERC-4626: qualify
      active collateral, slashing and withdrawal epochs/claimed flags separately.
      Avoid receipt/underlying double counting and keep rewards/older withdrawals
      explicitly outside this first bounded observation. Require contract oracles,
      exact-block/code association, cancellation and responsive evidence before
      adding an automatic position section.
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
      The local bounded timelock-batch candidate passed independent compiler-byte
      oracles and 24 Chromium/WebKit Details-to-Review flows, including maximum
      payload selection and keyboard scrolling. Original CI cases remain intact;
      CI/release gates and the other protocol families remain open. See
      [batch interpretation](timelock-batch-interpretation.md).
- [ ] Extend the released unsigned-draft and quorum execution previews with
      decision-useful revert reasons, provider-qualified asset changes and bounded
      call traces. Existing simulation is already available before signatures;
      do not rebuild that workflow. Bind effects to exact transaction, block,
      sender and explicit overrides, invalidate changed inputs and distinguish
      unavailable effects from zero effects. Qualify a concrete provider capability
      before adding an integration or paid account.
- [x] Decode canonical `Error(string)` and `Panic(uint256)` from existing simulation
      return bytes in shared core, with bounded rendering and exact raw disclosure.
      Preserve unknown/custom errors, malformed payloads, truncation and the
      difference between outer success and inner Safe failure. This requires no
      new RPC and must not imply simulated asset-effect coverage. Use independent
      ABI/contract oracles and responsive/refusal cases. Built and independently
      reviewed: strict bytes/UTF-8 decoding with canonical re-encoding, original
      raw bytes and unknown/custom errors preserved. Independent 14,008-case
      byte-domain and 1,300-case manual ABI probes, full core tests, repository
      checks and Chromium/WebKit fixtures passed. PR #83 passed all seven PR and
      exact-main checks and deployed as Worker
      `67a142a0-74b4-4ba5-9d0f-c0b6699d9ba3`; both origins serve matching assets,
      live Safe/draft/token and protected-runtime checks passed, and warm browser
      revisits transferred zero JavaScript/CSS bytes. Unknown/custom errors and
      exact raw bytes remain accessible; no simulated asset-effect proof is claimed.
- [x] Include incoming native/ERC-20 transfers in selected-account History through
      a bounded, separately typed activity page. Preserve chain/transaction/log or
      native-trace identity separately from the Safe transaction hash. Cover
      duplicate/multiple logs, reorg/block mismatch, spam metadata, self-transfers,
      unavailable/partial pages and account-change races; never invent approval
      events or claim complete history. Modules and NFTs remain distinct later types.
      The [initial incoming reader](incoming-transfers.md) shipped in
      [PR #85](https://github.com/paulbalaji/safu.biz/pull/85), source
      `9644b5ec76935ab1011b10e666434084b075426b`, Worker
      `b27a0a16-6615-4111-a5a3-1fe5146e6215`. Independent boundary/integration/
      corrective review, the complete local pipeline, eighteen browser contexts
      and actual Worker/SQLite restart/cancellation checks passed. All seven
      PR/exact-main checks and deployment passed. Both origins serve matching
      assets; live Safe/draft/token, protected runtime and warm-cache checks passed.
      One bounded live incoming job returned eight valid records with explicit
      partial coverage and distinct same-transaction logs, then acknowledged
      deletion. The unified presentation and incoming links below remain separate.
- [x] Unify incoming transfers and multisig executions in chronological History
      after the separately typed incoming reader is delivered. Reuse compact date
      groups and row disclosures, distinguish transaction/log/trace identity from
      Safe proposal identity, and preserve source dates and partial coverage. Do
      not make users scan separate long lists or imply complete account history.
      Include multiple transfers in one transaction, self-transfers, equal dates,
      missing dates, conflicting observations and stable direct links. Keep module
      executions and NFTs separate until their own bounded readers exist.
      Implementation, current-main assembly and full local checks/tests/build
      passed. Independent route/lifecycle review and corrected cold-link status
      regression passed; thirty Chromium/WebKit contexts use 234 API calls,
      retaining all prior ledgers and adding two exact-six-call cold-link cases.
      Compact incoming rows are about 68px at 390px, with native keyboard
      disclosures and source coverage visible. PR #86 passed all seven PR and
      exact-main checks and deployed as Worker
      `5d63a8fe-3af5-47a3-aa8e-1594cd298bc9`; both origins serve matching assets,
      live Safe/draft/token and protected runtime checks passed, and warm native
      browser revisits transferred zero JS/CSS bytes. Durable retrieval remains
      separate.
- [x] Add compact, URL-backed filters over the already observed unified History.
      Exact record type, `#nonce`, canonical transaction hash,
      observed address or saved contact filters add no API/RPC/wallet read. Source
      coverage and distinct incoming log/trace identities remain visible; Queue
      and exact incoming-detail routes have no filter state. Focused tests and
      390/1280 Chromium/WebKit evidence passed locally with the existing 30-context,
      234-request ledger unchanged. Independent corrective review passed.
      PR #87 passed all seven PR and exact-main checks and deployed as Worker
      `c2f4beab-b2cb-4623-81d4-690fb95c033d`; both HTTPS origins serve matching
      assets, live Safe/draft/token and protected settings passed, and native
      browser warm revisits transferred zero JS/CSS bytes.
- [x] Add **Send again** for simple successful native and ERC-20 History rows.
      Populate the existing composer from canonical observed fields, then require
      the normal fresh Review checks; do not infer arbitrary calldata intent.
      Expanded successful History rows admit only positive native
      transfers or one exact `transfer(address,uint256)` candidate. The existing
      composer preserves exact raw units and observed token-decimal provenance;
      explicit Review reads fresh Safe state before constructing and inspecting a
      new zero-fee/refund transaction. Activity generation/page/hash fences, edits,
      account changes and direct routes clear source provenance. Historical nonce,
      approvals and fee fields are never copied. Independent review reproduced
      token re-review and native navigation regressions; the corrections pass
      expanded four-case Chromium/WebKit controls with zero wallet calls and run
      in the composition CI job. Corrective review passed; PR #87 passed all seven
      PR and exact-main checks and deployed in the verified rollout above.
      Wallet-device and public-transaction proof remain separate.
- [ ] Add a separately reviewed bulk execution flow for two to eight already
      approved, consecutive Queue transactions in one explicit wallet transaction.
      Recheck every nonce, owner set, threshold and signature in one coherent
      snapshot, with aggregate payload/RPC limits and fresh pre-send preparation.
      A low-level call can succeed while Safe returns false: require zero Safe gas
      and refund fields initially, and independently prove whole-batch rollback
      before describing it as atomic. Both outer wallet value and each helper
      record value must be zero. Settle a block-bound guard/module policy before
      implementation: the helper becomes Safe's executor. Keep unsupported shapes
      in the existing single-transaction flow. Add separate aggregate recovery:
      the direct-to-Safe reader cannot verify a helper transaction, all ordered
      outcomes and receipt-block runtime/version/nonce. Owned release-matrix,
      lifecycle, reentrancy and wallet refusal controls,
      Worker cost measurement and independent execution review precede release.
- [ ] Retain separately typed incoming observations for useful cold transfer
      links after the proposal archive is qualified. The current newest-page
      reader cannot recover an older event once it leaves that page. Reuse its
      exact chain/Safe/transaction/log-or-trace identity and source/block evidence;
      bound scopes, bytes, expiry and correction conflicts. Do not manufacture
      proposal captures, approvals or checked receipts from incoming records.
- [x] Release the mixed batch composer: two to eight native, token, raw and scalar
      ABI CALLs, edit/reorder/duplicate, atomic Builder v1.0 import and compact
      per-action review. Independent review corrected nested summary path binding;
      regression, Chromium/WebKit and Worker/Anvil fixtures passed, including Safe
      hash, ordered effects, rollback and false-return tokens. PR #73 passed all seven
      PR and exact-main checks and deployed as Worker
      `547344b4-3d76-48d1-b6bf-f916f187deaa`. Both HTTPS origins serve matching
      assets; live Safe and canonical draft checks passed.
- [x] Qualify canonical ERC-1167 clone implementation ABI evidence. A public rewards
      contract used by an existing Safe has a source record with no direct ABI but
      an exact 45-byte clone runtime and a source-matched implementation. Preserve
      the signed target, same-block code association, bounded lookup and explicit
      dispatch qualifications; use synthetic fixtures and public upstream evidence.
      Implementation, full local checks, independent substrate review, public
      finalized/source verification and native/Chromium/WebKit consumer fixtures
      passed. Independent automatic-consumer and integration review passed;
      PR #74 passed all seven PR and exact-main checks and deployed as Worker
      `d3ef9513-5f00-4556-815c-32cb7f758d02`. Both HTTPS origins serve matching
      assets and returned complete synthetic rewards-call decoding through the
      live implementation-ABI endpoint. Live Safe, draft and protected runtime
      reads passed; retained imports and publication remain disabled.
- [x] Carry compact source ages into Overview's pending preview, reusing the
      visible-only display clock from Transactions and keeping exact timestamps
      available. Local focused tests, all checks and the 24 existing responsive
      browser cases plus two clock cases passed. Independent review and integration
      passed. PR #76 passed all seven PR/exact-main checks and deployed as Worker
      `a51091c1-6663-4ddc-a7a1-c40ea28948c4`, with matching assets on both HTTPS
      origins and live Safe/draft/token/protected-runtime checks. Foreground
      refresh deduplication was independently qualified.
- [x] Add chain-scoped local contacts for recipients, owners and contracts across
      composition and review. Keep full addresses available and labels advisory.
      Implementation, independent storage/UI review and combined local checks/
      browser coverage passed. PR #76 passed all seven PR/exact-main checks and
      the verified rollout recorded above.
- [x] Add a compact cross-Safe inbox on Your Safes using existing local snapshots.
      Show pending-when-imported rows, exact Safe/network links, same-nonce
      alternatives and observation/coverage status. Reuse local contacts and shared
      transaction analysis; preserve partial/unavailable states and full addresses.
      Add no background reads or approval authority. Verify zero-additional-read
      ledgers, stale-storage/navigation refusals and responsive browser behavior.
      Implementation and local browser ledgers passed. Independent review caught
      buried mobile navigation and contradictory continuation coverage; compact
      Safe selectors and partial-coverage fixes passed independent corrective review
      and combined checks. PR #78 and exact-main checks passed, then Worker
      `fea689d9-4657-43bb-98a9-2ea19cc04b67` deployed. Both HTTPS origins serve
      matching assets; live Safe/draft/token and protected runtime checks passed.
- [x] Allow owner approvals for imported future-nonce proposals while refusing
      consumed nonces. Share numeric policy between app and CLI; keep execution
      strictly current, fresh owner checks, exact-hash isolation and visible queued
      assumptions. Implementation, independent core/generalist and integration
      review, full local checks, signature/Anvil controls and Chromium/WebKit
      quorum fixtures passed. PR #79 passed all seven checks and merged; PR #80
      passed PR and exact-main checks and deployed this behavior as Worker
      `bc4eb7df-2597-41a7-b070-b7c3f6de1fca`. Matching assets on both HTTPS
      origins, live Safe/draft/token reads and protected runtime checks passed.
- [x] Add guided owner add/replace/remove and threshold changes in Settings,
      producing a literal Safe self-call through the normal Review flow. Preserve
      linked-list owner order and refuse policy drift, including same-nonce module
      changes, before signing or submitting. Show requested threshold explicitly;
      never adapt signed calldata or promise an atomic owner-set snapshot. Require
      independent ABI/all-release contract oracles, held-response/browser controls
      and an owned local execution with fresh policy readback. Implementation,
      all-release contract oracles, full local checks and eight scenarios in each
      browser passed. Independent review reproduced a late manual policy-readback
      race; the account-generation fix and regressions passed corrective review.
      An actual browser/Worker/Anvil flow exchanged two EOA approval files,
      simulated and executed once, checked ExecutionSuccess and read fresh policy.
      PR #81 and exact-main checks passed and the verified rollout above includes
      these controls. Physical-wallet and public-chain proof remain separate.
- [ ] Add bounded native Safe `approveHash` support to selected Review/import.
      Inspect at most eight distinct source-directed `APPROVED_HASH` owner hints,
      with at most four mapping calls in flight, twenty ordinary RPC calls total
      and an optional two-second cutoff inside the existing ten-second inspection.
      Hints remain untrusted and non-authorizing: require a nonzero mapping value,
      current ownership, matching chain/Safe/hash/nonce/runtime and fresh v1 checks
      at both execution preparations. Do not sweep every owner, refetch file-only
      imports or use the executor shortcut; legacy EOA/file behavior stays intact.
      Public all-release Anvil oracles already establish the underlying semantics.
      Refresh schemas, retained payload profiles and qualification before adoption;
      this implementation plan is not yet built or measured.
- [x] Refresh the selected visible Safe's pending queue automatically after
      fifteen minutes on entry or foreground. The [bounded design](visible-queue-refresh.md)
      is implemented and independently reviewed: pending page zero only, recent
      known-page reuse, immutable normal jobs and a separate capability-bound
      one-page job. No timer or whole-account scan. Preserve old success on partial
      or failed sources, approvals/files/history, exact page/generation/epoch fences,
      missing-category priority and loss/download guards. Hidden, unreadable, busy
      and dialog states block refresh. Independent review reproduced and fixed the
      wallet-chooser omission, including in-flight cancellation. Chromium/WebKit
      passed 40 contexts/206 API calls with the original cases/caps unchanged;
      integrated full checks/tests/build, actual workerd/SQLite and owned Anvil
      execution passed. PR #84 passed all seven PR/exact-main checks and deployed
      as Worker `ae8e961f-e4a2-4452-b1e0-ce45cbab5a9a`. Both origins serve matching
      assets; live Safe/draft/token, protected-runtime and warm-cache checks passed.
      Retained public-capture
      composition is a separate held backend gate.
- [ ] Add checked wallet-specific inbox statuses only after defining a bounded
      current-state consumer. Revalidate exact proposal bytes, current owners,
      quorum, nonce and supported signatures. Distinguish absent approval,
      observed nonce blockers, broadcast references and checked receipts; source
      approval candidates and execution flags never establish readiness.
- [ ] Carry retained cold-link source events into the audit timeline only after
      defining conflict handling across multiple observations. Match exact proposal,
      owner and signature bytes; inconsistent creator/signing dates remain unknown.
      Existing raw retained provenance remains accessible. This must not create a
      signing time from retrieval time or turn source outcomes into checked receipts.
- [ ] Extend the compact transaction audit timeline with production publication
      records and replacement conflicts after those workflows are activated.
      Imported creation/signature metadata and checked execution events are built
      in the timeline milestone above; activation remains separate.
- [x] Make imported activity easier to scan using existing source dates: compact
      pending ages and History date groups, with an explicit unknown-date state.
      Keep nonce ordering and source provenance; a reported date must not imply a
      verified receipt. Cover invalid/future dates, timezone boundaries and mobile
      reflow without new API reads. Implementation, 69 focused tests, full local
      checks, independent date/DST review and Chromium/WebKit activity fixtures
      passed. PR #75 passed all seven PR and exact-main checks and deployed as
      Worker `62770d38-5c44-4e91-9a85-ae7f7e681f58`; both origins served matching
      built assets, with live Safe/draft/token and protected runtime readback.
- [x] Preserve user navigation and transaction-file/address inputs during slow
      network-catalog startup. The shared navigation owner now claims explicit
      transitions before bootstrap can replay them. Chromium/WebKit held-response
      regressions reproduce the former loss and pass after the fix. PR #75's seven
      PR/exact-main checks and verified rollout passed.
- [ ] Support narrowly scoped WalletConnect dapp requests into reviewed drafts,
      with origin/chain/method permissions and revocation.
- [ ] After durable cold-link retrieval, add optional transaction context,
      opt-in reminders and reusable payment/batch templates. Keep confidential notes
      out of public chain/bucket records.
- [x] Compact the mobile account shell before adding more Overview content.
      Preserve account context, Your Safes/New actions, all warnings and fixed
      navigation; reduce repeated heading/status space so portfolio, pending work
      and the first asset are reachable earlier. Ordinary 320/390px fixtures now
      start portfolio at 259.5px and place the first asset above navigation,
      compared with the earlier 336px start at 390px. Full names, recovery warnings
      and read ledgers remain. Independent review reproduced a Review picker/New
      overlap; the grid correction passes red/green hit-target regressions.
      All 58 browser cases, local checks, tests and independent corrective review
      passed. PR #80 and exact-main checks passed; the verified release below
      includes this mobile shell.
- [x] Carry structured recipient/spender/target context into Overview transaction
      previews, using existing chain-scoped contacts and exact addresses. Avoid
      parsing display strings, unbounded administrative arguments or new lookups.
      Implementation, independent review, 402 encoder/decoder address controls,
      full local checks and integrated Chromium/WebKit layout, contact and popup
      ledgers passed. Labels retain Saved provenance and full addresses. PR #80
      and exact-main checks passed; the verified release below includes this context.
- [x] Deliver compact nonce-ordering context for competing pending proposals and
      the first gap in the imported queue. The implementation preserves numeric
      ordering, exact-hash links, three visible summaries and mobile density, with
      no new request or readiness claim. Independent review found and corrected
      wording when history contains a nonce absent from the pending queue. Full
      local checks and all 58 corrected-source Chromium/WebKit contexts passed.
      PR #80 and exact-main checks passed, then Worker
      `bc4eb7df-2597-41a7-b070-b7c3f6de1fca` deployed. Both HTTPS origins serve
      matching built assets; live Safe/draft/token and protected runtime checks passed.
- [ ] Evaluate concise portfolio observation context from accepted balance blocks
      and price timestamps. Mixed observations need honest ranges; retain this
      only if responsive review confirms it improves clarity without excess copy.
- [ ] Continue visual passes over every route: density, typography, hover/focus,
      modal/popover behavior, mobile navigation and consistent glyphs. Compare useful
      Safe workflows without importing upselling or irrelevant technical controls.
- [x] Deduplicate asset refresh after returning to a hidden tab. The unchanged
      deployed release's controlled eight-token fixture made ten/twelve token
      reads and two price requests, plus one native-balance read, across Chromium
      and WebKit. Investigate foreground/revision ownership, retain cancellation
      and fresh block contexts, then prove one intended refresh per target. This
      predates the Overview age display. The minimal fix passes local two-engine
      eight-token, warm-cache and held-cancellation controls with exactly one read
      per target and one price query. Independent review and combined local
      checks/browser coverage passed. PR #76 passed all seven PR/exact-main checks
      and the verified rollout recorded above.
- [x] Remove repeated canonical parsing/decoding from Review, details and unknown
      summaries through one shared, fully bound core analysis result. A synthetic
      Chromium investigation found ordinary one/eight/32-action batches fast,
      while a near-128-KiB node-capped Review took about 58 ms median on the local
      M3 Pro. One immutable bound analysis now shares decoding and defers unused
      intents. Independent 220 accepted / 880 refused equivalence controls,
      full local checks and Chromium/WebKit Review/details/Contacts fixtures
      passed. The same large Review subset measured 23.8 ms median / 34.3 ms p95.
      PR #78 and exact-main checks passed; the verified rollout above includes
      this shared analysis. This is local development subset evidence,
      not production latency, cold-start or heap-allocation proof.
- [x] Cache successful fingerprinted app JS/CSS immutably. PR #82 delivered the
      reviewed middleware, preserved through the protected PR #81 rollout on
      source `5f6b60d9f1da657c311bbf89908e27ae9d48e491`, Worker
      `110d013b-38ca-4f40-8dc1-855d589e7d3c`. Actual Chromium/WebKit warm revisits
      transferred zero JS/CSS bytes on both production origins. HTML revalidates;
      API no-store, security headers and missing-file/SPA fallbacks are preserved.
      Public reads also confirmed platform Brotli. Worker invocation savings were
      not measured; this does not close the broader startup-cost work below.
- [ ] Measure transfer and startup costs alongside parser computation: record
      raw and transferred JS/CSS/image bytes, cache and content-encoding behavior
      on both production origins, cold/warm route waterfalls and large import/
      parsing payloads. Confirm platform compression before adding application
      codecs. Apply Brotli/gzip, smaller route bundles or modern raster formats
      only to measured consumers; retain SVG for vector logos/icons. Any compressed
      request or archive must enforce decompressed byte/row limits and bounded
      CPU. Preserve progressive rendering, cancellation and validation. Compare
      before/after transfer size and latency on representative mobile connections.
      A six-context local Chromium measurement at 390px now records useful Overview
      at 87.9ms median normally and 330.5ms with CDP 4x CPU throttling. The latter
      spends 219.2ms in script work; the 904,772-byte main script is 213,130 bytes
      with fixture Brotli-11. A separate warm navigation with fixture immutable
      caching transfers zero asset bytes. These are loopback/M3 Pro measurements,
      not production or phone latency. Next, qualify one Review lazy-boundary A/B;
      preserve direct routes, the eager authority path and existing request ledgers,
      and retain it only for a measured cold improvement.
- [ ] Measure initial bundle/route cost, parser latency and allocations, RPC/API
      usage, cold discovery latency, backfill throughput, cancellation and cache hits.
      Optimize measured bottlenecks without weakening validation or coverage.
- [ ] Measure Depot CI wall time, aggregate runner-seconds, repeated setup and
      account cost after each material workflow change. Keep every verification
      command and required gate. Do not add a GitHub Actions execution path or a
      branch-shared browser cache; evaluate a trusted immutable Depot snapshot
      only through a separately reviewed miss/hit experiment. See
      [Depot CI cost and setup](depot-costs.md).
      PR #102 passed in 289 seconds; exact main took 469 seconds, including one
      253-second WebKit download. Prepare a trusted versioned browser image with
      exact Playwright revisions and strict local inventory checks, preserving
      all 61 commands and 69 gates. Prove writer isolation and measure cold/warm
      startup, total runner seconds and storage before replacing download steps.

## Cost controls and typography

- [ ] Measure marketing asset cache behavior before changing its header policy.
      Live hashed stylesheets currently inherit both global `max-age=0` and
      Astro `max-age=31536000` values. Cloudflare [joins matching header rules](https://developers.cloudflare.com/workers/static-assets/headers/),
      as confirmed by the retained response; the corrected readback checks that
      exact value. Measure cold/warm browser revalidation and choose an explicit
      policy with source, build and live verification. Preserve security headers.

- [x] Configure and read back a $50 account-wide Cloudflare usage-spend email
      alert, preserving the existing $10 warning. These are informational alerts
      per billing cycle, excluding fixed subscriptions; they do not enforce a
      $50 total bill or suspend usage. No automatic account shutdown is active.
- [ ] Measure Safu's actual usage and amplification before changing database
      providers: job/admission requests, SQLite row reads/writes and alarms,
      object-active duration, retained bytes, R2 operations and Worker CPU.
      Compare current bounded consumers with PlanetScale Postgres PS-5 under
      representative backfills and concurrency, including primary capacity,
      connections, regional latency, backups, egress and failure recovery.
      Safu currently uses SQLite-backed Durable Objects, not D1; their row rates
      match D1, so this distinction does not eliminate metering risk. Do not claim
      savings without a measured billable workload. See [storage costs](storage-costs.md).
- [ ] Design a bounded Safu spend circuit breaker with an explicit accounting
      scope, stale-metering policy and preserved offline recovery. Keep SQL work,
      job admission, CPU and retention limits; include denied-request overhead
      and other account products when assessing the $50 target. Budget email
      notifications alone are not enforcement. Avoid disabling unrelated personal
      projects as a side effect of a Safu safeguard.
- [x] Compare self-hosted open-font specimens on real Overview, Queue and Review
      layouts before selecting a family. Initial licensed candidates are Geist
      Sans/Mono and IBM Plex Sans/Mono; include current-font and accessibility
      controls. Check O/0, I/l/1, exact addresses/amounts, tabular figures, disabled
      code ligatures, fallback coverage, loading shifts and transferred bytes in
      both browser engines. Keep third-party licenses and exact upstream pins.
      The current-dark-theme Geist candidate self-hosts the two unmodified OFL
      fonts, replaces remaining Arial shorthands and improves heading weights and
      small-label readability. All 1,147 App tests, full checks and seven builds
      pass. Actual Chromium/WebKit theme and 58-case Overview campaigns passed;
      the two font responses matched the pinned bytes. Three affected fixture
      server campaigns also passed after serving local WOFF2 correctly. The cold
      font pair adds 141,356 bytes. Whole-hydration layout shifts were observed,
      with no font-causal performance claim. PR #103 is deployed as Worker
      `f095739d-fc44-479f-80f6-ec694bbc888a`; all sixteen PR and main checks passed.
      Both production origins served exact font hashes and WOFF2 types, and four
      live browser contexts confirmed font loading and dark/light persistence.
      Stable font URLs revalidate: Chromium reported 300 transfer bytes per warm
      font, while WebKit reported zero. Main JavaScript/CSS transferred zero warm
      bytes in both engines. No Worker invocation or billing saving is inferred.
      The selected production stack is self-hosted Manrope, Space Grotesk and
      Geist Mono, delivered in PR #108 and retained by PR #127/#128.
- [x] Refine the common styling with readable small type, consistent weights,
      focus/hover states and clearer interactive borders while preserving Safu's
      green/cream/lime identity. Fix undefined font tokens and hardcoded font
      shorthands through actual consumers, with dense mobile/desktop render checks.

      The shared visual system shipped in PR #127/#128 with sampled desktop/mobile
      and palette review; further route and workflow refinements remain open.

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
      The [independent recovery page](independent-recovery.md) now qualifies
      genuine owned-chain publication discovery with a known scope and reachable
      RPC, followed by actual handoff-file recovery in a fresh browser. Canonical
      App-route links also passed bounded genuine matching-proposal recovery in
      fresh Chromium/WebKit contexts, with original producer files deleted and
      no link-host requests. Actual App copy/native paste now has
      [headed Chromium qualification](independent-recovery.md#native-chromium-clipboard-handoff)
      with synthetic sources: complete ordinary desktop flow, approval-fragment
      runtime checks and separate frozen-state narrow visual completion. A separate
      [desktop WebKit pair](independent-recovery.md#native-webkit-clipboard-handoff)
      passed actual approval-fragment copy/native paste through offline review. Earlier
      failed/post-stop attempts remain distinct. Link-only/unknown-publisher/range
      recovery, native WebKit offline file I/O, clipboard persistence after
      browser-process exit and physical devices stay open; the link matrix is
      complementary, not exhaustive.
- [ ] Complete physical-wallet execution/signing acceptance and public-network
      transaction proof. Neither local tests nor green CI establish these.
- [ ] Implement passkey/hardware contract-owner signing and mixed-owner recovery
      only with pinned released contracts and independent device/domain tests.
- [ ] Keep production publication disabled until its qualification gates pass.

## New research tracks (2026-10-18)

- [ ] Reduce CI/CD latency toward a reliable sub-five-minute required-check path.
      PR #97 preserved all 58 commands and passed in 4m27s; runner work rose
      from 34.8 to 39.45 minutes. All sixteen main checks passed after one
      runner-completion stall and scoped retry; main reliability remains open.
      PR #98's 59-command graph then passed cleanly in 4m17s on the PR and
      4m27s on main, with 39.33/39.0 aggregate runner-minutes. Track recurring
      reliability and total work rather than treating two clean runs as a guarantee.
      PR #120 passed in 282 seconds; main took 1,107 seconds after a Foundry-setup
      stall with stale runner status. Targeted recovery restarted only the stalled
      shard and its two aggregate checks. Preserve the cancelled attempt; establish
      the setup/finalization cause before choosing an automated recovery change.
      PR #121's corrected head/main passed in 283/301 seconds; the first Linux
      browser run exposed an inbox fixture navigation race, corrected with explicit
      response fences while preserving request counts and limits.
      See [measured CI evidence](ci.md) and [cost controls](depot-costs.md).
      Measure exact job and command durations, setup/build repetition, cache hits
      and runner allocation before changing the graph. Partition slow browser and
      execution fixtures without dropping any command, assertion or comparison
      baseline; keep all shards required by the strict aggregate. Measure both
      end-to-end wall time and runner work/cost, and preserve untrusted-PR secret
      isolation and separate exact-main/deployment/live verification gates.
- [x] Investigate [Ethereum Attestation Service](https://attest.org/) for portable
      review statements, analysis provenance and transaction-context attestations.
      Compare onchain and offchain forms, revocation/expiry, chain/domain binding,
      availability, privacy and cost with existing hashes and signatures. Test a
      small local experiment before adoption. Attestations cannot substitute for
      Safe owner approvals, current quorum or execution verification. Initial
      [source assessment](eas-research.md) recommends an optional reviewer-statement
      experiment only when an interoperable consumer justifies it.
- [x] Investigate [Effect](https://effect.website/) against Safu's current bounded
      asynchronous work: cancellation, deadlines, resource cleanup, typed failures,
      concurrency and observability. Verify current release/runtime support and
      measure bundle/CPU costs. Select one real consumer for a reversible isolated
      comparison; preserve shared schemas and existing refusal semantics. The
      [initial assessment](effect-research.md) selects shared evidence-request
      ownership for an isolated differential experiment; adoption is unproven.
- [x] Audit [Eternal Safe](https://github.com/eternalsafe/wallet) at pinned source
      and release revisions. Compare import, sharing, concurrent signature merging,
      decoding, custom RPCs, self-hosting, offline recovery and dense mobile/desktop
      review. Produce a source-backed parity/gap matrix with reproducible tasks,
      clicks, request/latency budgets and failure-recovery checks. Separate shipped
      Safu behavior from local-only work and planned improvements; prioritize
      measurable advantages without copying incompatible licensed code. The
      [initial comparison](eternal-safe-research.md) prioritizes portable evidence
      sharing, an independent browser recovery path and bounded offline decoding.
      The [full workflow inventory](eternal-safe-feature-inventory.md) expands this
      to actual dapp, NFT, hardware/mobile and Settings paths, with explicit
      acceptance and refusal cases; inactive routes receive no capability credit.

- [x] Run the isolated Effect shared-request lifecycle experiment described in
      [the assessment](effect-research.md). Compare the same cancellation, timeout,
      ignored-abort, sharing and TTL traces, plus exact dependency/bundle costs,
      before deciding whether to add an application dependency. Both variants passed
      twenty shared lifecycle controls, plus four Effect-only controls. The narrow
      import adds 10,937 gzip bytes without simplifying policy/ownership; retain
      the current implementation for this consumer. No production dependency changed.
- [x] Simplify existing verified approval-file sharing with one canonical ordinary
      proposal-plus-approvals handoff. Reuse current validators and deterministic
      merge; qualify fresh-browser exchange, duplicates, conflicts, owner changes,
      storage failure and oversized data without adding wallet requests.
      The released App supports one strict, bounded file for Open transaction
      and merging into an existing review. Its integrated 1,108 App tests, quality
      checks and build passed. Twenty controlled Chromium/WebKit contexts passed
      with 134 API calls, 112 synthetic wallet calls and zero unexpected requests
      or page errors; the added sharing/recovery cases make no wallet request.
      Explicit proposal-only recovery handles consumed nonces or removed owners
      without admitting their approvals. Download controls fit at 320–1280 px,
      and held recovery preserves keyboard cancellation. Earlier fixture and
      WebKit focus failures remain recorded; final owned process cleanup passed.
      Independent source, lifecycle and separate-model review passed. PR #99 and
      its PR #100 fixture correction passed all sixteen PR and exact-main checks,
      then deployed as Worker `c45ffb96-e68b-4205-8db2-82c45a6ed4ef` with matching
      assets and protected runtime, live-read and warm-cache verification.
- [ ] Add a transaction-only Safe-to-dapp connection after the existing held
      release gates. Pair and approve an explicit origin/chain/account/method,
      bound pending requests, then reuse canonical draft and Review. Preserve
      request identity through rejection, proposal, submission and inclusion;
      refuse unsupported methods, stale sessions and account changes without
      auto-signing. First qualify a two-origin, one-CALL Safe Apps SDK experiment
      with a named app that explicitly accepts local-draft semantics. Returning
      a Safe proposal hash must not imply queued publication or an EVM receipt;
      an arbitrary app cannot accept that contract through a host-only warning.
      Preserve exact origin/window/session fencing and refuse unsupported Gateway
      lookups. Evaluate current WalletKit licensing, relay/project-ID requirements
      and EIP-5792 status persistence separately before adding those dependencies.
      See R4 in the [workflow roadmap](eternal-safe-feature-inventory.md).
- [ ] Add one selected ERC721 collection/token-ID read and guided send before
      broad NFT discovery. Bound reads and metadata; verify exact ownership,
      receiver behavior and drift before signing. ERC1155 is a distinct schema.
      See R5 in the [workflow roadmap](eternal-safe-feature-inventory.md).
- [ ] Qualify a static read-only browser recovery shell using installed assets and
      an explicitly entered independent RPC. Separate coordinator/indexer outages
      from RPC outage and completely offline operation; preserve fresh authority
      checks, bounded work and provider-credential privacy.
      The [independent recovery page](independent-recovery.md) now has a separate
      installed build, offline canonical/evidence review and bounded explicit RPC.
      Owned Chromium/WebKit recovery, genuine runtime/account checks and actual
      owner/nonce drift passed. Bounded known-scope discovery without original
      files and fresh-browser downloaded-handoff recovery also passed. Native
      WebKit offline file I/O, physical devices and cold links stay open; HTTP-deny
      isolation is not native-offline acceptance. Scoped browser response/aggregate
      byte and deadline refusals passed. Repeated WebKit tests subsequently exposed
      a collected composed fetch signal; transport now retains a direct signal and
      forwards deadlines/cancellation explicitly. Prior failures remain recorded;
      browser method/request-count exhaustion remains unqualified.
- [ ] Compare optional content-addressed offline selector shards against current
      online lookup. Preserve all candidate collisions, full-calldata validation,
      explicit incomplete coverage and bounded transfer/decompression/cache costs.

## Research informing the backlog

- [ ] Deferred: make production chain configuration and optional enrichments
      provider-independent. Shared Safe RPC logic is already generic, while the
      production service currently configures Alchemy chains. Prioritize complete
      behavior and cost control on Alchemy-supported chains first; do not start a
      provider abstraction/refactor merely to anticipate other providers.
- [x] Study public Hyperlane protocol and validator storage mechanisms for Safu's
      independently rebuildable index: signed checkpoints, domain separation,
      discovery, mirrored offchain buckets, progress and reorg/finality handling.
      Compare these mechanisms with actual cross-chain messaging consumers before
      adopting dependencies. Distinguish authenticity, completeness, freshness and
      availability; storage/index attestations grant no Safe owner authority.
      Use public docs and repositories only, preserving personal-project
      infrastructure and credential independence.
      The [public checkpoint comparison](public-evidence-access.md#public-checkpoint-design-study)
      selects an explicit selected-Safe evidence bootstrap through existing core
      validators. No messaging consumer justifies a Hyperlane dependency. Start
      with a compressed export; require real restart/cache-corruption evidence
      and measured reuse before introducing snapshot/tail state. Original-byte
      availability, scoped completeness and freshness remain separate properties.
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

- [x] Clean Site output before cached restoration. An incremental warm build
      restored the current fourteen site files over an older output directory
      and left one unused stylesheet. Direct Site builds and strict release
      inventories remain correct; qualify a shared cleanup fix with direct,
      cold-cache and warm-cache sentinel checks before calling cache output
      clean. Local direct, cold-miss and warm-hit checks now pass with
      all fourteen output hashes unchanged. Thirteen refusal/cleanup tests and
      workspace checks, tests and build pass. PR #211 passed all sixteen source
      and sixteen main checks; merged output matches the qualified live products
      exactly, so no deployment was needed.
