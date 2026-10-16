# Token suggestions

Opening a saved Safe automatically requests the first bounded Alchemy token-index
page. Visible candidates receive fresh block-bound balance and unit observations,
sharing two workers with tracked addresses. Indexed labels never supply trusted
units or Send data. **Send** works without tracking; **Track** explicitly saves an
address preference. **Hide** affects the current visit only.

Native, tracked and discovered observations appear together in Assets; Send does
not require Track. Primary rows use compact decimal-string display. Exact amounts,
base units, contract addresses and observation context live in a full-width
Details row; Track/Hide/Remove are secondary explicit actions.

The union contains at most eight tracked and twenty-four discovered addresses,
deduplicated before fresh reads. A bounded cache avoids repeating successful reads
within sixty seconds. A verified matching receipt or stale foreground visit refreshes
successful observations. Known source failures have a five-minute cooldown;
explicit Refresh/Retry can retry sooner. Cancellation is not cached as a failure.
Only the current Safe is read; there is no sweep of saved accounts or networks.

**Find more assets** remains explicit, with at most three started pages per visit
and eight raw records per page. Repeated cursors stop continuation. Hiding the page
or changing accounts cancels avoidable work. Eight tracked tokens per Safe and 256
address-only preferences remain the storage limits. A short-lived read cache is not
a new durable portfolio or authority store.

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
respectively: at most 100 for a full page, plus the chain check. Three full pages can make up to thirty index/metadata requests. Fresh token
observations use at most six sequential RPCs per distinct address: the 32-address
union can therefore add up to 192 RPCs across those actions, before cancellation,
caching, skipped records or failure. This 222-request upper bound excludes account
and native-balance reads. Existing two-worker concurrency and the observation
operation deadline bound active and queued work; it is not a capacity guarantee.
Tracking an already observed candidate reuses that observation instead of
requesting it again. Indexed suggestions alone supply no trusted balance or units. Provider prices and support
can change; neither estimate is a live billing measurement.

The local Worker/Anvil fixture mocks only the two provider-specific index and
metadata methods. It forwards Ethereum reads unchanged, verifies a genuine Safe's
hash oracle and proves poisoned index units cannot alter a fresh token row or
guided proposal. It does not approve or execute a transaction; existing execution
fixtures provide separate evidence. Actual project support, public execution,
device acceptance and production rollout remain separate gates.
