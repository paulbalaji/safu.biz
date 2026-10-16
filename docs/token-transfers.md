# Guided token transfers

The account overview can track up to eight token contract addresses per Safe in
this browser. The saved list contains only chain, Safe and token addresses;
metadata, balances and signatures are not stored. Tracking does not verify a
token's identity. No token list, price service, image URL or portfolio index is
queried. Only the open account is read, with two requests at a time and explicit
refresh rather than polling. Settled observations stay in memory for the current
account while moving between Send and Review. They are discarded on an account
change or explicit refresh; their original block remains visible. Unrelated
account preferences do not restart active reads. Failed storage writes retain the list for the
current session with visible feedback.

The same-origin read-only `GET /api/token?chainId=…&address=…&token=…` uses only a
configured chain. It performs at most six sequential RPCs: chain ID, block
header, balance, decimals, symbol and a final canonical-header check. Every call
uses the selected Safe as caller, zero native value, a 100,000 gas bound and the
observed block hash with `requireCanonical: true` (EIP-1898). A provider that
rejects the block identifier fails the read; there is no weaker fallback.

The response includes the block number and hash. Each token is a separate read,
so the overview is not an atomic portfolio snapshot. HTTP response decoding is
bounded to 4 KiB for token calls and 1 MiB for ordinary headers. Existing service
admission limits and cancellation apply, with no transport retries, redirects or
CCIP URL resolution. Recognizable execution reverts make individual fields
unavailable. Transport, timeout, rate, auth, unsupported-block and context
failures stop subsequent work. Unrecognized execution-error shapes fail the
whole read conservatively; no availability guarantee is made for every token or
provider.

A readable balance and decimals from 0 through 36 enable Send. Missing or
malformed values stay unavailable, rather than becoming zero or assuming 18
decimals. Optional string symbols are bounded text and are shown alongside the
contract address. They are not authenticated labels. The guided amount must be
a positive plain decimal that fits the observed precision and uint256, without
rounding. The observed balance is not a future spending limit. Preparation and
inspection failures appear beside Review; editing or retrying clears stale feedback
while retaining the entered recipient and amount.

Max fills the amount from that account's observed token balance using exact
base units and its captured decimals. It preserves the recipient and starts no
request. Missing precision, zero balance or another account/chain's observation
disables it. Native Send offers the same action from its named block observation,
retaining recipient and calldata. No reserve or fee estimate is subtracted;
the existing zero-refund proposal and separate execution fee payer remain unchanged.
Review still builds and inspects the complete proposal. A later balance change
or unusual token behavior can prevent delivery, so Max is not a send-all guarantee.

Preparing a transfer uses the shared core constructor and produces an ordinary
Safe proposal: CALL to the token address, zero native value, canonical
`transfer(recipient, amount)` calldata, the loaded nonce and zero gas/refund
fields. Review shows the full recipient, contract and base units before all
signed fields and approval. The unsigned read context is frozen with that review;
a later metadata change does not reinterpret the prepared calldata. Export is
the same canonical proposal envelope used by other clients. Imported proposals
do not gain invented token units or metadata.

Safe execution and token delivery remain distinct. A token can return false,
return no data, charge fees, rebase, change implementation or invoke hooks.
Matching Safe success evidence does not establish the recipient's token balance
change. Simulation and current authority checks retain their existing limits;
the service cannot sign or broadcast. There is no allowance, approve, permit,
swap or guaranteed send-all workflow in this slice.

Local checks include generated numeric/ABI vectors, malformed metadata and
transport refusals, scoped storage and cancellation, responsive browser flows,
and genuine local Safe/token effects. These are not a token audit, physical
wallet qualification or public-chain transaction evidence.
