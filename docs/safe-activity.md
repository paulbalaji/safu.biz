# Importing transactions

Importing an existing Safe saves its bookmark first, then requests recent pending
proposals and multisig history from Safe Transaction Service. The source is an
optional import convenience. It does not become the account's authorization or
execution service.

Initial import reads one page per category for up to four accounts. Each page has
at most two records. Continue transaction import handles remaining accounts;
category Import or More requests an explicit page. Three pages per category retain
at most six observations each, twelve per account. Overlapping source pages can
contain duplicates; pagination is not a consistent historical snapshot. Incoming
transfers and module transactions are outside these multisig pages.

Home, account opening, switching and reload use the retained snapshot without
source polling. Navigating or changing wallet context stops unfinished source work.
Cancel leaves bookmarks and completed pages intact. Missing coverage, source
authentication, quota and availability failures are shown separately. A known
unsupported category offers no repeated source request. Existing successful pages
survive failed attempts. An explicit clear and later category import starts a new
snapshot; there is no continuous refresh or reconciliation with source edits.

## Review and authority

The shared core verifies all ten signed transaction fields and the Safe hash while
normalizing source rows. A present source null becomes empty calldata or a zero
refund/token address only where the protocol permits it and the exact hash agrees;
missing fields are not defaulted. Decoded intent, origin text, opaque packed
signatures, remote assets and source URLs do not enter the proposal.

Retained EIP-712 EOA records are candidates. Explicit Review recomputes the hash and
recovers every candidate's claimed signer before deduplicating, then inspects the
matching chain and Safe through fresh RPC. Removed owners remain excluded history;
stale or future nonces are not rewritten. Contract-owner, `ETH_SIGN`, prevalidated
and unknown approval formats do not count as supported EOA approvals. Imported
source metadata cannot enable signing or execution. Ordinary wallet identity,
current owner/quorum, recognized runtime, simulation and submission checks still
apply independently.

History is read-only and labelled as source-reported execution. A reported hash,
block or success is not a checked receipt, asset effect or finality proof. Pending
when imported does not promise a transaction is pending now.

**Calldata details** expands one imported row at a time without any network or
wallet request. Local canonical validation precedes interpretation; a forged stored
hash leaves a visible refusal and the complete raw fields. The shared decoder
preserves token-shape ambiguity, base units, unknown calls and incomplete batch
expansion. The panel offers no optional remote lookups. It does not check receipts,
asset delivery, current ownership or quorum, and does not admit a proposal to Review.

## Browser retention and recovery

Bookmarks retain network, address and alias under the existing bookmark key.
Snapshots use a separate `safu.safe-activity.v1` store, capped at 2 MiB, 32 accounts,
192 pages and twelve source rows per account. Hydration checks bounded structure
and context; it does not perform signature recovery or account RPC. Writes reread
storage to preserve observed updates. This is not a cross-tab transaction.

Snapshots can contain public approvals that are executable capabilities. They
remain until Clear snapshot or removing the Safe. Those actions affect local
retention, not onchain transactions. A failed cleanup warns that saved data may
remain after reload. Unreadable data is preserved rather than silently overwritten;
repair or remove that browser storage explicitly before relying on persistence.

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
Each request has a three-second deadline, one GET, no retries, no redirects and a
1 MiB streamed-byte limit. Rows cap calldata at 128 KiB and confirmations at 256.
The browser runs one source request at a time, waits 600 ms before each start and
stops a group after thirty seconds. A group covers at most four Safes/eight pages.
Auth/quota failures stop queued work; continuation is explicit. Existing discovery
admission controls share two source starts per second, two indexed active slots
within eight total reads, and thirty attempts per minute per client IP with a
512-entry map. These are isolate-local bounds, not global quota or billing caps.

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
It covers page limits, continuation, cancellation, local retention, corrupted
records, fresh membership/nonce refusal and absence of account-open polling.

`pnpm app:safe-activity-details` checks the offline panel at four widths with
keyboard controls, all signed fields, canonical refusal, nested unknown calls and
incomplete batch counts. Set `SAFU_ACTIVITY_DETAILS_SCREENSHOTS` to an absolute
scratch directory outside the repository. Details interactions must add no API,
wallet or external request and must leave stored snapshots and submissions intact.

`pnpm app:safe-import-worker` owns a real Worker and Anvil chain, deploys pristine
official Safe 1.5.0 fixtures, imports synthetic source pages, removes that source,
reloads, reviews genuine approvals and executes through an unrelated development
fee payer. Only the fixed Safe-source fetch and local index-prefix configuration
are injected; RPC, runtime checks, simulation, send and receipt/effects are real
local operations. `SAFU_SAFE_IMPORT_REPORT` optionally names a new absolute scratch
JSON file. No public-chain transaction or production source response is mocked as
live evidence. Device signing, sustained source access, public-chain acceptance,
finality and audit remain separate gates.
