# Timelock batch interpretation

The shared transaction-intent overlay recognizes canonical `scheduleBatch` and
`executeBatch` encodings compatible with OpenZeppelin TimelockController. Existing
transaction Details and Review consume the same administrative action and exact
argument renderer. This is an advisory encoding interpretation; it does not verify
the target contract, roles, readiness, predecessor completion, funding or effects.

The ABI reference is MIT-licensed OpenZeppelin Contracts v5.4.0,
[commit c64a1edb](https://github.com/OpenZeppelin/openzeppelin-contracts/blob/c64a1edb67b6e3f4a15cca8909c9482ad33a02b0/contracts/governance/TimelockController.sol).
Targets, values and payloads must have equal lengths. Zero-length batches remain
representable. Each array is capped at the existing 64-entry decoding limit.

The interpreter checks the complete canonical head, contiguous array offsets,
bounded element counts and payload spans before dynamic ABI decoding. Exact
re-encoding rejects noncanonical offsets, aliases, gaps, padding and trailing
bytes. Uint256 values and delay remain decimal strings; no floating-point
conversion is used. Targets, payloads, predecessor and salt retain their exact
normalized values. The outer Safe value and operation remain separate.

Arrays are paired by index in encoded order. Payloads stay opaque, including
payloads that resemble owner changes or nested batches. They are not inserted
into the executed-call tree or treated as independent Safe transactions.
Scheduling requests future operations; it does not execute their payloads, and
delay is a duration rather than an execution timestamp. Execute-batch encoding
requests calls from the timelock context only under ordinary compatible dispatch.
A Safe delegatecall does not establish that dispatch or execution authority.

The existing four-level, 128-node and 256-KiB cumulative decoding ceilings are
unchanged, as is the canonical proposal's 128-KiB calldata ceiling. A valid batch
can exceed this supported profile. Malformed, mismatched or over-budget batches
retain complete raw calldata and report unavailable interpretation with incomplete
structural coverage; they are not silently truncated into a complete-looking
batch. Existing enclosing MultiSend paths, ordering and delegatecall warnings are
preserved. Interpretation never rewrites signed fields, hashes, approvals or
source provenance, and performs no network lookup, signing or submission.

The structural decoder and its persisted explanation format are unchanged:
this addition belongs to the derived intent overlay. It does not add operation-ID
storage, timelock state queries, configuration caches or readiness claims.
Optional broader protocol interpretation remains separate.

Focused tests cover independent ABI-word vectors and re-encoding; array, payload
padding and high-uint256 domains; wrong lengths, offsets, aliases, address padding,
truncation and trailing bytes; 64/65-entry boundaries; maximum calldata; preserved
byte/node/depth limits; immutable signing inputs; and opaque embedded owner-change
encodings. A separate original Solidity ABI/hash oracle is prepared for pinned
compiler comparison. Until that comparison is recorded, manual vectors and local
tests are not compiler proof. Browser rendering, CI, deployment, installed target
behavior and public-chain execution remain separate qualification gates.
