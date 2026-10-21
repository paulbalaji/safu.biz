# Incoming transfers in History

Opening History for a saved Safe automatically observes one recent page of incoming
native and ERC-20 transfers. This is separate from imported multisig proposals and
executions. It does not create approvals, establish balances or prove finality.

History interleaves the at-most-eight incoming transfers with existing multisig
execution records, newest first within source-reported date groups. Missing and
future execution dates remain explicit; submission dates do not replace them.
Each incoming row expands locally without another request. Amounts use observed
units; missing token decimals remain unknown. Token names, symbols and decimals
are source-reported metadata. Exact values, contract addresses, transaction hashes,
log or native-trace identities, dates and block numbers remain in the disclosure.

## Automatic reads and limits

The reader runs only for selected, readable History with automatic imports enabled.
Queue, individual proposal pages, Review, hidden tabs, busy states and open wallet
or account dialogs do not start it. Exact incoming-transfer links use the same
bounded incoming observation without starting an ordinary multisig import or
unrelated token-metadata reads. Leaving that context cancels its observer and
discards late results. Clearing automatic imports suppresses incoming reads too;
the existing explicit resume control restores eligibility.

A tab-memory cache holds at most 32 account scopes. Successful observations remain
fresh for sixty seconds. The selected foreground History view checks again sixty
seconds after its previous cycle settles, and on eligible focus/entry events.
Hidden, paused and inactive views stop those checks. Concurrent observers share work,
and the final observer leaving cancels it. Structured source failures and responses
with omitted records retain previous successful rows, marked stale, with a one-minute
cooldown. A clean bounded page with more source records remains a valid observation.
The cache is not durable storage or a cross-device history service.

The Worker uses the existing globally admitted and paced import-job path with the
separate `visible-incoming-transfers` purpose. One source request asks for at most
eight rows at offset zero, excluding ERC-721 records. It follows no redirects or
continuations, caps the actual response at 256 KiB and bounds the source read to
three seconds. The browser acquisition has a thirty-second deadline and bounded
polling. Private API credentials stay in the Worker.

The capability-bound `/api/import-jobs/:id/transfers` endpoint reads the captured
result; it does not fetch another source page. After acquisition or cancellation,
the client requests payload deletion. Successful cancellation leaves an expiring
tombstone; failed cleanup remains bounded by the existing job expiry. These jobs
do not replace the normal pending/history job, persist its handle, decode
proposals or create an empty retained proposal capture.

## Evidence and coverage

Every page and destination is bound to its chain and Safe. Native traces and token
logs use distinct transaction-hash identities. Multiple transfers in a transaction
remain distinct; conflicting records are omitted, and advisory metadata conflicts
cannot change the underlying transfer. Unsupported, unavailable, empty and partial
observations have different states. Source retrieval time is not execution time.

Incoming links identify the exact chain, Safe, transaction and log or native trace:

```text
/safes/<chain>/<safe>/transactions/history/incoming/<transaction-hash>/log/<index>
/safes/<chain>/<safe>/transactions/history/incoming/<transaction-hash>/trace/root
/safes/<chain>/<safe>/transactions/history/incoming/<transaction-hash>/trace/0,1
```

Reload, native new tabs and Back/Forward preserve that identity. Multiple logs,
self-transfers and a multisig execution sharing one transaction hash remain
separate records. Incoming references never become Safe proposal hashes or
approval targets. A stable link does not guarantee retrieval: only the newest
source page is searched, and an unavailable exact transfer has an explicit state.
Older transfers, NFTs and module executions are outside this reader. No missing
record means zero activity, and no source claim replaces a checked onchain receipt.

## Local verification

With the pinned tools and built fixture dependencies:

```sh
pnpm app:incoming-transfers
pnpm app:incoming-transfers-worker
```

The browser fixture covers Chromium and WebKit, selected-context refusals,
cancellation, compact disclosures, maximum amounts/metadata and 390/1280px layouts.
The owned Worker/SQLite fixture checks one synthetic source read, capability and
scope isolation, restart readback and cancelled payload removal. Both fixtures use
public synthetic data and require no production credentials. Local verification,
protected CI, deployment and production source availability remain separate gates.
