# Selected-account synchronization

The original event-driven pending refresh shipped in [PR #84](https://github.com/paulbalaji/safu.biz/pull/84).
Regular selected-account synchronization is deployed. The History-discovery
and loaded-Queue follow-ups below have separate browser, CI and rollout gates recorded in
[STATE](STATE.md).

## Visible account behavior

A saved Safe's foreground Overview or transaction list checks pending and multisig
History sequentially. Overview observes one Pending page. Queue refreshes its
already loaded contiguous Pending prefix and catches up to visible Pending records
that a new insertion moves beyond that prefix, up to ten two-row pages; History can
follow a bounded window to its previous successful checkpoint. The next check starts sixty seconds
after the previous cycle settles; focus and returning to the view can check sooner when
source freshness permits. A tab skips automatic acquisition while another tab
owns the account's refresh lock; its next scheduled cycle checks freshness again.
Checks do not overlap. Missing-category bootstrap still
has priority. No saved-account scan runs in the background.

Hidden documents, transaction detail/Review routes, other account sections, open
dialogs, wallet/application work, unreadable storage and unsaved download protection
pause acquisition. Navigation, hiding, removal and storage resets stop avoidable
work and fence late writes. Signing and execution keep their independent current
owner, quorum, hash, nonce, runtime and simulation checks.

An admitted cycle first checks the selected Safe through the existing state API.
A returned older block or different scope cannot supply the pending nonce floor.
A failed state read leaves its last observation visible and permits an explicitly
unfiltered source fallback; it does not establish an active Queue head. Available
state and pending updates do not wait for a held History read.

## Source profiles and pagination

Production background imports use separate capability-bound
`visible-pending-refresh` and `visible-history-discovery` jobs. Pending captures
one to ten two-row pages from the Queue's loaded ordinary prefix and latest filtered
window (one on Overview).
The client reads every requested offset from the same job, even if its metadata
already reports completion. Pending hash overlap cannot stop the requested window
early. History captures at most ten two-row pages from
one job, stopping at the first overlap with its previous successful History head
or the actual source end. Both share existing admission and source-start limits
and do not create archive retention. Pending refresh uses
`nonce__gte` from the admitted state observation when available. Its parsed page
records the exact decimal `nonceFloor`; History floors and rows below that floor
are refused. Ordinary jobs and the legacy direct-import query are unchanged.
An unfiltered normal-job page cannot stand in for filtered-window evidence.
Detached or noncontiguous ordinary offsets cannot expand the admitted prefix.
The next refresh also covers the existing latest filtered window, up to the same
ten-page bound. When a validated partial window at the same freshly observed nonce
floor still omits an already visible active Pending hash, the next cycle extends
that window by one page, up to ten. Newer History observations, consumed nonces,
executed rows and detached ordinary pages cannot trigger this catch-up. A changed
nonce floor first refreshes the existing bound under the new filter. Once the known
visible hashes are covered, the bound stops growing. A record beyond the ten-page
limit remains earlier evidence; it is not represented as freshly checked. The
initial bootstrap and ordinary pagination contracts remain unchanged.

History sends at most two canonical hashes from a checkpoint established before
the new capture. Pending rows cannot supply these hashes. The browser independently
checks the returned pages and stop classification. A stable head normally stops
after one page; a burst can require up to ten. No overlap within that bound leaves
an explicit gap and preserves the previous checkpoint. A partial head cannot
become the next cycle's checkpoint merely because it is newer. An empty checkpoint
requires reaching the source end or retaining that gap.

All continuation pages belong to the same capability, scope and expiry. They
become retained History observations, not ordinary pagination cursors. The direct
reader used without background jobs still observes only one page and cannot claim
an overlap or source end that its exact page does not establish.

The filtered offset belongs to a different source window. It never feeds automatic
ordinary continuation. The existing Import proposals action restarts an ordinary
capture at offset zero before its continuation offsets are usable. Source details
show the filter basis and each observation time. A filtered head remains partial
coverage even when its source says there is no next filtered page.

The selected History view also checks its separate incoming-transfer observation
on the same settled cadence. Its existing fixed source read covers at most eight
recent incoming rows, with a sixty-second success cache and failure cooldown.
It does not capture module activity or establish complete account history.

## Storage, cancellation and failures

Cooperating tabs share the per-account Web Lock. Commits recheck the original
storage generation, account epoch, ordinary window, checkpoint and exact head
identity. Only a strictly newer fully parsed `ok` window without rejected rows can
replace its matching latest Pending window. A failed or incomplete capture cannot
partially replace that window or advance freshness.
The same rule applies to a one-page Pending capture and a cached head: duplicate
source rows cannot be treated as a successful refresh or clear a prior refusal.
Ordinary imports may still retain those exact partial source observations; they
do not become fresh filtered-window evidence.

Ordinary Pending observations and the latest filtered Pending window have
distinct query identities. The v7 envelope stores the latest window separately
from retained Pending evidence. Versions v1–v6 hydrate without writes; a v7 write
keeps the new roles explicit. Older tabs refuse incompatible normal writes after
rechecking storage under the existing lock. Refresh atomically replaces the
latest window; original evidence and ordinary continuation bytes remain available. The
existing limits still apply: twenty pages and forty source rows per Safe, thirty-two
Safes, and a 2 MiB browser store. At capacity, a useful unsaved response follows the
existing protected download path; earlier records are not silently evicted.

Observed consumed nonces are excluded consistently from the active Queue, its
count and Overview preview. Same-current-nonce competing hashes remain separate.
A newer successful Pending window with no rejected rows and a verified
`source_end` also excludes older absent hashes from the active Queue within the same scope and
nonce-floor window. A `loaded_range` result with more source pages, incomplete captures, newer
records and records below that floor do not establish absence. This is current-capture membership, not a claim that a
proposal was deleted or executed. Original records remain available through
Source, canonical direct links and export. Indexed outcomes and imported approval
candidates gain no authority.

Each multisig category retains the existing fifteen-minute refusal/timeout
backoff. Navigation cancellation does not impose that penalty. A rejected stale
Safe observation starts no source work and may be checked on the next cycle.
Incoming retains its sixty-second failure cooldown. Source outages leave earlier
evidence available; quiet refresh metadata lives in Source. No rejected signing
request is retried. Upstream `Retry-After` is not retained by the existing import
schema; no countdown or provider retry promise is implied.

A cycle has a thirty-second observer deadline. Ephemeral creation retains its
separate five-second deadline so a late capability can still be deleted, using
bounded cleanup after cancellation. Normal tab job handles and immutable captures
are preserved. Existing interrupted-job recovery may spend its separately bounded
second source attempt; ordinary synchronization adds no source retry loop.
Each Pending or History job shares one thirty-poll budget across its complete
window; each additional page does not receive another thirty polls.

A normal active Queue cycle captures at most ten Pending and ten History source
pages; Overview keeps its one-page Pending bound. Each observes one existing
Safe-state HTTP response and, only in active History, one incoming source page.
A one-page Queue and stable History overlap still normally need two multisig
source pages. The loaded-window extension raises the maximum multisig capture
from eleven to twenty pages for a Queue whose admitted Pending window reaches ten
pages, including bounded catch-up to already visible records.
The shared cycle deadline, job polling, cancellation, storage limits and bounded
interrupted-attempt recovery remain separate constraints. These are selected
consumer bounds under existing admission, not a global account quota, provider
entitlement, billed CPU measurement or billing cap. Browser, Worker, CI and
production proof remain separate gates.

## Explicit import reconnect regression

The Chromium/WebKit consumer includes a native offline/reconnect variant of the
explicit-import failure case. It starts Pending import while natively offline,
without fulfilling a fabricated error response. A request reaching interception
continues through the browser transport; WebKit may reject before interception.
It checks the native request failure and `navigator.onLine`, retains
the admitted envelope and source timestamps byte for byte, and requires explicit
Continue after reconnect. Reconnect alone must not retry Pending or bootstrap
missing History. Account switching must preserve that refusal, while separate
explicit History recovery remains available. The original HTTP 503 case remains.

Run the focused variant against the built app with
`SAFU_VISIBLE_IMPORT_RECONNECT=1 pnpm app:visible-queue-refresh`; it is also part
of the default campaign. The other responses and initial evidence are controlled
fixtures, and elapsed waits use the browser clock. This is transport-recovery
coverage, not physical network/device, automatic-refresh recovery, live source,
signing or execution qualification. It does not change cadence or retry policy.

## Automatic reconnect regression

The selected Queue consumer also starts with fresh Pending and History evidence,
then goes natively offline before its next sixty-second cycle. Failed Safe-state
and ephemeral source-job requests must preserve those source pages and record
both category failures. Native request events, rather than interception counts,
bound the offline attempts in Chromium and WebKit.

Returning online and focusing the page must not bypass the fifteen-minute source
failure cooldown or advance the stored observation times. After the cooldown, a
normal automatic cycle obtains a new Safe nonce and filtered Pending page plus
History, removes its ephemeral jobs, and preserves the old ordinary Pending
evidence. No manual Continue, reload, wallet request or polling-policy change
drives recovery.

`SAFU_VISIBLE_AUTOMATIC_RECONNECT=1 pnpm app:visible-queue-refresh` runs this
focused two-engine case; the default campaign includes it too. API replies and
source observations remain controlled fixtures, elapsed waits use the browser
clock, and reported execution in History is not independently checked execution
or destination proof. This does not establish physical connectivity/device or
live-source behavior.

## Bounded freshness coverage

The selected-account regression matrix is exercised by the existing owned-chain
and controlled-browser consumers, rather than a claim of complete source history
or every physical connectivity state:

| Scenario                                                | Consumer and boundary                                                                                                                                                                                                                                                  |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Execution followed by a fresh observation               | `SAFU_SAFE_IMPORT_POST_EXECUTION_HISTORY=1 pnpm app:safe-import-worker` checks owned Anvil execution before importing a controlled source History witness. The source row is not an independent receipt.                                                               |
| Background return, account switching and competing tabs | The default `pnpm app:visible-queue-refresh` campaign covers scripted visibility/focus transitions, stale-response isolation and cross-tab Web Locks. This is not physical-device background behavior.                                                                 |
| Failed reads and reconnect                              | The default campaign includes HTTP/partial/job refusals plus native browser offline and reconnect, for both explicit and automatic imports. Original source times, cooldowns and bounded recovery remain separate.                                                     |
| Loaded Pending prefix and displaced rows                | `SAFU_VISIBLE_QUEUE_WINDOW_REFRESH=1` and `SAFU_VISIBLE_QUEUE_WINDOW_CATCH_UP=1` select the existing focused browser profiles. They check later-page approval candidates, bounded-range non-absence, one-page catch-up growth and preserved ordinary evidence/cursors. |
| History burst beyond the first page                     | `SAFU_VISIBLE_HISTORY_DISCOVERY=1 pnpm app:visible-queue-refresh` checks continuation through a previous checkpoint, with deadline/quota refusal and explicit incomplete coverage.                                                                                     |
| Incoming and current-authorization neighbors            | `pnpm app:incoming-transfers` and `pnpm app:activity-preflight` keep transfer observations and fresh signing/execution authorization separate from imported activity.                                                                                                  |

Depot runs both Pending-window profiles in `transactions-3`, alongside the default
54-case refresh campaign, History discovery and incoming-transfer consumer. The
owned post-execution profile and activity preflight retain their existing CI jobs.
No refresh policy, source capacity or runtime behavior changes with these gates.
Physical-wallet/public-chain execution, destination receipt and domain-independent
recovery retain their separate acceptance requirements.
