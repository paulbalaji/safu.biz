# Selected-account synchronization

The original event-driven pending refresh shipped in [PR #84](https://github.com/paulbalaji/safu.biz/pull/84).
Regular selected-account synchronization is deployed. The History-discovery
follow-up below has separate browser, CI and rollout gates recorded in
[STATE](STATE.md).

## Visible account behavior

A saved Safe's foreground Overview or transaction list checks pending and multisig
History sequentially. Pending observes page zero; History can follow a bounded
window to its previous successful checkpoint. The next check starts sixty seconds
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
one two-row page at offset zero. History captures at most ten two-row pages from
one job, stopping at the first overlap with its previous successful History head
or the actual source end. Both share existing admission and source-start limits
and do not create archive retention. Pending refresh uses
`nonce__gte` from the admitted state observation when available. Its parsed page
records the exact decimal `nonceFloor`; History floors and rows below that floor
are refused. Ordinary jobs and the legacy direct-import query are unchanged.
An unfiltered normal-job page cannot stand in for filtered-head evidence.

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
identity. Only a strictly newer fully parsed `ok` page without rejected rows can
replace its matching head.

An ordinary pending-zero observation and the latest filtered pending-zero
observation have distinct query identities. Refresh replaces only the previous
filtered head; ordinary evidence and continuation bytes remain available. The
existing limits still apply: twenty pages and forty source rows per Safe, thirty-two
Safes, and a 2 MiB browser store. At capacity, a useful unsaved response follows the
existing protected download path; earlier records are not silently evicted.

Observed consumed nonces are excluded consistently from the active Queue, its
count and Overview preview. Same-current-nonce competing hashes remain separate.
A newer successful pending head with no rejected rows and no next source page
also excludes older absent hashes from the active Queue within the same scope and
nonce-floor window. Partial heads, newer records and records below that floor do
not establish absence. This is current-capture membership, not a claim that a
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
History shares one thirty-poll budget across its complete window; each additional
page does not receive another thirty polls.

A normal active cycle captures one pending source page and at most ten History
source pages, makes one existing Safe-state HTTP observation and, only in active
History, observes one incoming source page. Stable History overlap normally
keeps the multisig total at two pages. History discovery explicitly increases
that cycle's maximum capture from two to eleven multisig source pages; job polling
and the bounded interrupted-attempt recovery described above are separate. These
are selected-consumer bounds under existing admission,
not a global account quota, provider entitlement, billed CPU measurement or billing
cap. Browser, Worker, CI and production proof remain separate gates.
