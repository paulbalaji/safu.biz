# Transaction decoding design

This is a proposed next slice. Safu does not yet implement the transaction reader,
ABI discovery, proxy resolution, or public selector lookup described here.

The goal is to explain the exact transaction owners are reviewing while keeping
its raw fields available. An explanation does not authorize execution, establish
contract safety, or prove what an execution will do.

## First slice

Add a pure reader to `@safu/core` and show its output in the browser and CLI. It
consumes the existing validated proposal and returns a separate, versioned
explanation. It must never modify the proposal, its hash, or signing data.

Start with:

- The complete Safe transaction envelope, including operation, target, native
  value, calldata, nonce, and gas/refund fields.
- Bounded expansion of recognized Safe MultiSend batches.
- Common token transfer and approval interpretations, with ambiguity preserved.
- A useful unknown result containing the original bytes and any decode failure.

Use injected ABI and signature evidence in the pure reader. Add bounded service
lookups when the UI has a consumer; decoding must remain useful when those
sources are unavailable. No new proposal database or general plugin framework is
needed for this slice.

## Evidence and ambiguity

Keep the following evidence distinct:

| Interpretation                | What it establishes                                                     |
| ----------------------------- | ----------------------------------------------------------------------- |
| Raw call                      | The target, value, operation, and bytes in the proposal                 |
| Signature candidate           | The bytes fit a possible function signature                             |
| ABI decode with code evidence | An ABI associated with the inspected contract code fits the bytes       |
| Semantic annotation           | An interpretation based on a stated standard or contract implementation |

A function selector is only four bytes. Multiple signatures can match it, and
multiple signatures can decode and re-encode the same complete calldata. A
public directory result stays unverified even when it roundtrips. Never promote
the first result, or the only result returned by a provider, into verified intent.
The [Solidity ABI specification](https://docs.soliditylang.org/en/latest/abi-spec.html)
defines the encoding and selector rules.

Bind each explanation to the canonical proposal hash, decoder version, and exact
input bytes. Attach source, retrieval time, ABI hash, code identity, and inspected
block where relevant. Preserve source paths and raw fields for nested calls.
Escape contract names, signatures, and strings as untrusted display text.

A verified source association does not prove benign behavior. Standard-shaped
calls, token metadata, address labels, and interface responses are also evidence,
not authority. Signing and execution retain their current chain, Safe, nonce,
owner, quorum, hash, and simulation checks.

## Safe batches

Safe MultiSend packs operation, target, value, data length, and calldata in order.
Decode against the [pinned upstream format](https://github.com/safe-fndn/safe-smart-account/blob/dc437e8fba8b4805d76bcbd1c668c9fd3d1e83be/contracts/libraries/MultiSend.sol),
checking every field before reading or allocating it. Reject malformed lengths,
truncated entries, unsupported operations, and trailing data.

Apply one shared budget across the entire tree: maximum bytes, calls, depth,
external reads, and execution time. Bound enrichment concurrency and stop queued
work after cancellation. Preserve readable siblings when an inner call remains
unknown, while clearly marking incomplete interpretation.

A matching selector alone makes a possible batch. Establish target identity with
chain and code evidence before presenting known MultiSend semantics. Distinguish
MultiSendCallOnly's restrictions. Always display delegatecall explicitly because
it executes target code in the caller's context. Native value attached to calldata
must remain visible alongside the function interpretation.

## Standards and enrichment order

1. Parse the raw envelope and recognized batch structure without network access.
2. Offer built-in standard candidates: [ERC-20](https://eips.ethereum.org/EIPS/eip-20),
   [ERC-721](https://eips.ethereum.org/EIPS/eip-721), and
   [ERC-1155](https://eips.ethereum.org/EIPS/eip-1155). Show transfer amounts,
   spenders, token IDs, allowance changes, and collection-wide operator approvals
   distinctly. Retain base-unit integers when metadata is missing. ERC-20 and
   ERC-721 share `approve(address,uint256)`; the selector cannot establish whether
   the integer is an allowance or token ID.
3. Enrich unknown calls through optional public signature lookup. Query
   [4byte.directory](https://www.4byte.directory/docs/) with exactly a four-byte
   selector, recompute every returned signature's selector, and require a full
   calldata roundtrip. Preserve all admissible candidates and their source.
   Send only the selector, not the proposal. Bound pages, bytes, candidates, type
   complexity, timeout, concurrency, and cache size. An unavailable directory
   leaves an unknown call, not a failed proposal.
4. Resolve verified contract ABIs with code and block context. Prefer a fitting
   code-associated ABI over a directory guess, while retaining conflicting
   evidence. [Sourcify's current API](https://docs.sourcify.dev/docs/api/) uses v2
   contract lookup; its legacy v1 API has been retired. Record verification and
   match evidence rather than treating every returned ABI equally.
5. Add explicitly supported proxy families. Resolve
   [ERC-1967 implementation and beacon state](https://eips.ethereum.org/EIPS/eip-1967)
   and [ERC-1167 minimal proxies](https://eips.ethereum.org/EIPS/eip-1167) at the
   same block as code reads. Preserve proxy and implementation identities, cap
   hops, and detect cycles. [ERC-2535 diamonds](https://eips.ethereum.org/EIPS/eip-2535)
   require selector-specific facets. Unsupported resolution remains visible.

Keep signature caches separate from contract evidence. Contract evidence needs
chain, address, code hash, implementation or facet context, block, and decoder
version; an address-only cache can confuse chains and upgrades. Derived
explanations can be rebuilt. Preserve original proposals and source evidence.

Permit signatures and protocol-specific wrappers need separate supported
interpretations. For example, [ERC-2612](https://eips.ethereum.org/EIPS/eip-2612)
has domain, spender, amount, deadline, and signature context; it is not a transfer.

## Acceptance gates

- Explanation leaves canonical proposal bytes and hash unchanged; forged imports
  fail before enrichment.
- Independent MultiSend fixtures verify ordering, operation, and value. Tests
  cover every truncated header, excessive length/count/depth, malformed children,
  trailing bytes, and CallOnly restrictions.
- Collision fixtures preserve two signatures that both roundtrip. Wrong-selector
  entries, trailing calldata, duplicates, and excessive type complexity cannot
  create a verified interpretation.
- Approval tests distinguish allowance, token ID, unlimited allowance, revocation,
  and operator approval. Missing or malicious metadata never replaces raw values.
- Fixed-block proxy fixtures cover implementation changes, repeated addresses on
  different chains, missing code, wrong ABI evidence, cycles, and facet fallback.
- Lookup timeout, abort, rate limits, malformed pagination, oversized responses,
  and stale caches preserve usable raw output and stop avoidable queued work.
- Browser and CLI keep unknown calls reviewable, display delegatecall and native
  value clearly, escape untrusted text, and never request a signature automatically.

Simulation, execution receipts, and observed effects remain separate evidence.
A decoded transfer describes the requested call shape; it does not guarantee a
balance change or token compliance.
