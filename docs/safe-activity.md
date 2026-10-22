# Importing transactions

Importing an existing Safe saves its bookmark first, then requests recent pending
proposals and multisig history from Safe Transaction Service. The source is an
optional import convenience. It does not become the account's authorization or
execution service.

Initial importing and opening an older saved Safe automatically fill missing
pending/history categories. A finite scheduler handles up to four accounts per
browser group, then continues remaining imported accounts. Each page has two
records. Visible continuation controls load the next successful page automatically;
More and Retry remain available. Each import window has ten pages per category. Browser retention shares twenty
physical pages and at most forty source rows per account, including retained
History observations. Overlapping pages can duplicate records; pagination is not
a consistent historical snapshot. Incoming transfers and module transactions are
outside these multisig pages.

[Background Worker jobs](background-imports.md) continue bounded fetching and
parsing across navigation. Returning resumes available pages from the same job.
The selected visible Queue or History view can refresh its two-row pending head
and discover up to ten two-row History pages on the existing bounded
foreground/focus cadence. History stops when it reaches its previous successful
checkpoint or the source end. Deeper Queue confirmations refresh only
on explicit Review. Cancel and source failures stop automatic continuation. Clear suppresses automatic
importing for that Safe across reload; explicit Import resumes it. Unsupported,
authentication, quota and availability states remain separate. File and manual
proposal workflows do not require this source.

## Review and authority

The shared core verifies all ten signed transaction fields and the Safe hash while
normalizing source rows. A present source null becomes empty calldata or a zero
refund/token address only where the protocol permits it and the exact hash agrees;
missing fields are not defaulted. Decoded intent, origin text, opaque packed
signatures, remote assets and source URLs do not enter the proposal.

Retained EOA records are candidates. Typed approvals require the source's `EOA`
label and `v=27/28`; personal-sign approvals require `ETH_SIGN` and Safe's `v=31/32`
encoding over the raw Safe hash. Contradictory labels and wire formats are invalid;
the signature bytes are preserved. Explicit Review recomputes the hash and
recovers every candidate's claimed signer before deduplicating, then inspects the
matching chain and Safe through fresh RPC. Removed owners remain excluded history;
stale or future nonces are not rewritten. Contract-owner, prevalidated
and unknown approval formats do not count as supported EOA approvals. Imported
source metadata cannot enable signing or execution. Ordinary wallet identity,
current owner/quorum, recognized runtime, simulation and submission checks still
apply independently.

Opening a retained pending proposal in **Review** requests one newer source
observation for that exact transaction hash, independently of its position in the
two-row Queue head. The response must match the selected chain, Safe and every
canonical signed field. Review uses the accepted observation's candidates and
timeline metadata together, while keeping the original retained page unchanged.
Its source note identifies the observation time and original snapshot time.
Unsupported or malformed approvals remain excluded, and owner deduplication and
fresh Safe authority checks still run before any signing or execution readiness.

If the source is unavailable, unsupported, rate limited, requires access, returns
another transaction or reports execution, Review keeps the original retained row
and explicitly labels that snapshot as potentially stale. Missing, future and
older observation dates cannot become a refreshed claim. Navigation or snapshot
context changes cancel admission rather than falling back into an obsolete
Review. Rejection preparation and independent file workflows do not request this
detail lookup. This does not refresh every retained Queue row automatically.

Snapshots imported before personal-sign support retain their original unsupported
counts; discarded signatures cannot be reconstructed from those counts. A newer
successful Review observation can retrieve newly supported source approvals
without clearing the original snapshot.

History is read-only and labelled as source-reported execution. A reported hash,
block or success is not a checked receipt, asset effect or finality proof. Pending
when imported does not promise a transaction is pending now.

**Calldata details** expands one imported row at a time without a wallet request.
Canonical validation precedes interpretation; a forged stored hash leaves a visible
refusal and the complete raw fields. When a known background job exists, Details
may read its cached versioned explanation through Safu. Otherwise it decodes locally,
including offline. This adds no external enrichment or job creation. The shared decoder
preserves token-shape ambiguity, base units, unknown calls and incomplete batch
expansion. The panel offers no optional remote lookups. It does not check receipts,
asset delivery, current ownership or quorum, and does not admit a proposal to Review.

## Browser retention and recovery

Bookmarks retain network, address and alias under the existing bookmark key.
Snapshots use the separate `safu.safe-activity.v1` key, capped at 2 MiB, 32 accounts,
640 physical pages and forty source rows per account. Hydration accepts earlier
v1–v5 formats without writes, preserving the source roles already present. It checks
bounded structure and context, without signature recovery or account RPC. Mutations use a
v6 envelope with one canonical array of role/page entries, global generation,
per-Safe import epochs/automatic-import preferences and a separate History
checkpoint/gap. Original source page fields and retrieval dates survive migration.

History initializes its checkpoint only when refresh work is admitted, from a
clean ordinary History head when one exists. Hydration alone writes nothing; a
partial refreshed head cannot seed a checkpoint. Older clients that cannot read
the v6 envelope refuse normal mutations and need a reload. An explicitly confirmed
reset of unreadable data remains destructive; it is not a migration path.

Updated tabs order snapshot writes, cleanup, reset and final indexed-transaction
admission with one short Web Lock. Source work captures a store generation before
starting and checks it again before queued reads and final persistence or admission.
A confirmed reset leaves an empty store with a new generation and disables
automatic importing for the current bookmarks, so older work cannot recreate it.
Clear changes the Safe's epoch; remove/re-add changes the global fence to prevent
an identical bookmark from reviving stale work. Actions from stale visible rows or
continuation cursors refuse before adopting the new generation. Network calls, signature recovery,
downloads and confirmation dialogs happen outside that lock. Lock acquisition is
abortable and bounded to 1.5 seconds; there is no unlocked write fallback.

Snapshots can contain public approvals that are executable capabilities. They
remain until Clear snapshot or removing the Safe. Those actions affect local
retention, not onchain transactions. A failed cleanup warns that saved data may
remain after reload. Unreadable data is preserved rather than silently overwritten.

### Observed History and pagination

The browser distinguishes three roles within the same retention owner:

| Role                | Display evidence                                        | Ordinary pagination cursor      |
| ------------------- | ------------------------------------------------------- | ------------------------------- |
| Ordinary            | Exact imported page                                     | Yes, within its ordinary window |
| Latest History head | Exact clean offset-zero refresh                         | No                              |
| Retained History    | Exact displaced or same-job discovery continuation page | No                              |

Replacing a head preserves a displaced History page when dropping it would remove
the last History observation for an already known canonical transaction hash. A
pending copy cannot substitute for that History evidence. The History view selects
the newest History observation for each hash independently of a newer pending
observation. Both original pages keep their source qualifications. Indexed
execution, success and approvals remain unverified source claims; current Safe
nonce, quorum and execution checks retain their separate authority.

A separately refreshed head never contributes its next offset to an older ordinary
window. Explicit Import restarts offset zero; accepting that new ordinary head
retires the earlier History window's cursor pages, retaining their unique History
observations where capacity permits. A byte-identical ordinary page shared by the
display and cursor projections is stored once. Repeated unchanged refresh heads do
not accumulate versions merely because their retrieval time changed. This retains
known observed hashes, not every historical version.

Foreground History discovery can follow at most ten two-row pages from one new
job to the previous successful History checkpoint. Pending hashes never establish
that checkpoint. The exact head and continuation pages are admitted atomically;
the head remains separate from ordinary pagination, and continuations use the
existing retained-History role. A checkpoint advances only after the browser
verifies overlap or the actual source end. A partial capture keeps the previous
checkpoint and an explicit gap, so its own new head cannot hide a missed burst
on the next cycle. Bursts beyond twenty source rows, changing source offsets and
upstream omissions can still leave unknown transactions undiscovered.

Ordinary imports can contain partial or future-dated source evidence; archiving
preserves those qualifications. A fresh-head operation accepts only a successful,
unrejected offset-zero page with a newer, nonfuture retrieval date at that operation.
Stored dates are not reclassified as invalid merely because a later browser clock
moves backward. A changed body using the same source observation identity refuses
atomically. Role/cursor changes also invalidate a late head refresh.

The existing twenty-page, forty-row and 2 MiB limits include retained observations.
A full store can refuse the next window; old bytes and persisted checkpoint remain
unchanged. The new exact pages stay explicitly unsaved in the protected tab recovery
flow until downloaded or discarded. A successful source fetch does not imply a
successful storage update or complete History.

Observed History downloads use `safu.observed-history.v2`. Each record identifies
its exact source role, offset and retrieval date, including repeated offsets from
different observations. Coverage remains per original page; rows are never merged
into a synthetic source page. Downloads admit at most twenty multisig observations
and forty multisig rows plus the existing eight incoming rows, within the unchanged
8 MiB byte limit. Oversized or unbound observations refuse instead of truncating.
The file continues to state `completeAccountHistory: false`, excludes candidate
signatures and establishes no current authority or receipt proof.

### Repairing unreadable snapshots

Home offers **Reset imported snapshots** only when this store cannot be read.
Opening or cancelling confirmation makes no network or wallet request and changes
no stored data. If the raw text is available, an optional download preserves it
exactly within the 2 MiB UTF-8 limit. Oversized data and unpaired Unicode surrogates
cannot be offered as an exact text backup. A requested download does not prove the
file was saved.

Confirmation checks the exact unreadable bytes again under the lock. Data changed
or repaired in another tab is left alone; inaccessible storage cannot be reset.
Only a confirmed reset clears imported snapshots, their queue and this tab's
retained source pages. A reset in another tab leaves an earlier protected unsaved
page available only for download or explicit discard. It is excluded from the
transaction list and cannot be opened, persisted or restored by acknowledging
its exact download. Further imports stay paused until that copy is acknowledged
or discarded. Old in-flight responses still cannot recreate the reset snapshot. Saved Safes, tracked tokens, checked transaction files and accepted submission
references are separate. A failed write retains the recoverable copy; a write with
unconfirmed readback asks you to keep the backup and reload.

Download any unsaved pages before reloading or closing other Safu tabs. Ordering applies to updated cooperating
tabs, not older open bundles, extensions or external storage clearing, and does
not guarantee disk durability. Browsers without Web Locks can read/export retained
snapshots and use ordinary manual/file workflows, but cannot start indexed imports,
open indexed proposals or mutate snapshot storage through an unlocked fallback.
An already admitted, checked transaction remains separate from later snapshot reset.

A failed write leaves the old persisted snapshot and one bounded page in this
tab. If that page contains accepted records, further imports pause so another page
cannot replace their only copy. Empty pages and failed-source status alone do not
require a backup or pause unrelated imports. A global
recovery message identifies its Safe and network and permits downloading it from
any page. Clearing a different Safe or receiving a healthy storage event preserves
the pause. Requesting the retained page's download acknowledges it; confirm that
the file was saved before continuing. Clearing its own snapshot explicitly discards
it; removing that Safe also explicitly discards it. A source snapshot file is reference data, not a checked proposal/signature
export or onchain receipt evidence. Review offers the ordinary checked exports.

## Source access and resource limits

The service uses a fixed source origin and the existing reviewed 25-network map.
Each upstream request has a three-second deadline, one GET, no redirects and a
1 MiB streamed-byte limit. Rows cap calldata at 128 KiB and confirmations at 256.
The [durable job](background-imports.md) fetches up to twenty pages across both
categories, with persisted leases and at most two attempts per interrupted page.
Its namespace coordinator admits at most 32 active jobs and two source starts
per rolling second. Source failures stop automatically.

The browser admits one page consumer at a time, waits 600 ms before each start and
stops a group after thirty seconds. A group covers at most four Safes/eight pages;
subsequent finite groups drain automatically. Navigation pauses browser work while
the durable job continues. Source or storage failures require explicit retry.
Legacy direct reads remain available only without the job binding in controlled
local fixtures. Existing owner discovery retains isolate-local source admission;
these limits do not establish a global provider quota or account spending cap.

Explicit Review uses `GET /api/safe-import/transactions/{hash}?chainId=…&safe=…`,
including when background jobs are configured. It reads only the fixed allowlisted
Transaction Service detail endpoint. It shares ordinary discovery admission:
two active indexed reads, two starts per second and thirty requests per IP per
minute per isolate. The existing three-second upstream deadline, 1 MiB streamed
body cap, no redirect and no retry policy apply. Its browser observer stops after
five seconds, including a transport that does not cooperate with cancellation.
There is no pagination, new job, snapshot write, wallet request or RPC in this
lookup; the subsequent fresh Safe inspection is a separate operation.

The optional server-only `SAFE_API_KEY` binding is supported but not provisioned
by this feature. Safe documents anonymous access for exploration at two requests
per second and 5,000 monthly. Sustained use needs a suitable authorized plan/key,
applicable use/retention terms and separate authenticated acceptance. A successful
anonymous request establishes none of those. Consult [Safe authentication](https://docs.safe.global/core-api/how-to-use-api-keys)
and the [API terms](https://safe.global/api-terms). Manual and file workflows do not
depend on this source. No upstream service implementation is copied or vendored.

## Verification

`pnpm app:safe-activity` runs the built app with controlled same-origin source/API
replies, genuine local EOA signatures and browser storage faults. Set
`SAFU_ACTIVITY_SCREENSHOTS` to an absolute scratch directory outside the repository.
Set `SAFU_ACTIVITY_BROWSER=webkit` to run the same checks in WebKit; Chromium is
the default. Three additional widths exercise source-date ages, visibility
pause/catch-up and local-day History groups. Those scenarios add no date requests;
the existing native-balance refresh on foreground return remains separately
accounted. Source dates remain advisory, with exact ISO values in Source details.
It covers page limits, continuation, cancellation, local retention, corrupted
records, fresh membership/nonce refusal and finite account-open imports without continuous polling.

`pnpm app:safe-activity-details` checks the offline panel at four widths with
keyboard controls, all signed fields, canonical refusal, nested unknown calls and
incomplete batch counts. Set `SAFU_ACTIVITY_DETAILS_SCREENSHOTS` to an absolute
scratch directory outside the repository. This offline fixture has no background
job capability: Details interactions must add no API, wallet or external request and must leave stored snapshots and submissions intact.

`pnpm app:safe-import-worker` owns a real Worker and Anvil chain, deploys pristine
official Safe 1.5.0 fixtures, imports synthetic source pages, removes that source,
reloads, reviews genuine approvals and executes through an unrelated development
fee payer. Only the fixed Safe-source fetch and local index-prefix configuration
are injected; RPC, runtime checks, simulation, send and receipt/effects are real
local operations. `SAFU_SAFE_IMPORT_REPORT` optionally names a new absolute scratch
JSON file. No public-chain transaction or production source response is mocked as
live evidence. Device signing, sustained source access, public-chain acceptance,
finality and audit remain separate gates.
