# Token suggestions

Choose **Find tokens** in a saved Safe's Tokens section. Safu requests one page
from Alchemy's token index, then at most eight optional symbol labels. Every
suggestion shows its full contract address and an unverified-label qualification.
Choose **Track** to save that address through the existing local preference path.
Tracking independently reads current token fields; the index does not supply its
balance, decimals or Send metadata. See [token transfers](token-transfers.md).

No query runs when the account opens. **More suggestions** requests another page;
there is no automatic crawl, polling or retry. Each open search permits at most
three started requests, including explicit retries, and eight raw index records
per page. Repeated cursors stop continuation. Closing or changing accounts
cancels the search. Existing tracked rows remain mounted and keep their settled
display observations. Storage limits and warnings still apply: eight tracked
tokens per Safe and 256 address-only records overall.

The index can contain stale, zero, spam, duplicate, failed or missing records.
An empty page does not prove an empty account. Labels can be wrong; neither the
label nor a successful current token read establishes token identity or behavior.
Missing labels stay unavailable. Only the symbol is retained from provider
metadata; images, links, prices and name-service lookups are unused. Only the
configured chain, Safe address and optional opaque continuation
are sent for indexing; metadata requests contain token addresses. No wallet
permission, approval or transaction is requested by discovery.

The documented methods cover 27 of Safu's 31 configured Alchemy networks; Mantle,
Sonic, Plasma and Katana lack advertised support. That does not qualify the
actual project's entitlement, provider latency or completeness. Manual address
tracking remains available on configured RPC networks. The index offers no
documented block binding, finality or portfolio-completeness guarantee. Its
retrieval time is separate from the block attached to a later fresh token read.

One page uses a chain-ID check, one `alchemy_getTokenBalances` call with
`maxCount: 8`, then at most eight `alchemy_getTokenMetadata` calls, with two
metadata workers. At most ten upstream requests are made. Index responses are
capped at 32 KiB of actual streamed bytes; chain and metadata responses at 4 KiB
each. Each upstream request has a five-second deadline within the ten-second
operation. Redirects and retries are disabled. A metadata failure stops queued
label work, cancels active labels and visibly qualifies the partial result;
parent cancellation or deadline still fails the operation.

Admission permits six attempts per minute per client IP and two page starts per
second per isolate. Token and owner discovery share two active operations within
the existing eight-operation pool. Two metadata workers per operation can produce
four active metadata requests alongside six ordinary operations; operation slots
are distinct from HTTP concurrency. These limits do not establish a global
provider quota, spending limit or total process-memory ceiling.

The current documented index and metadata costs are 20 and 10 compute units
respectively: at most 100 for a full page, plus the chain check. Three pages plus
eight separately tracked tokens can require 78 upstream requests across those
user actions. Tracking each selection uses the existing six-RPC token read.
No unselected token receives those fresh chain reads. Provider prices and support
can change; neither estimate is a live billing measurement.

The local Worker/Anvil fixture mocks only the two provider-specific index and
metadata methods. It forwards Ethereum reads unchanged, verifies a genuine Safe's
hash oracle and proves poisoned index units cannot alter a fresh token row or
guided proposal. It does not approve or execute a transaction; existing execution
fixtures provide separate evidence. Actual project support, public execution,
device acceptance and production rollout remain separate gates.
