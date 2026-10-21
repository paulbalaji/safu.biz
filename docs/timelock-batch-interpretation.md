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
encodings. An original Solidity oracle compiled with pinned Solc 0.8.30 produced
matching complete schedule/execute calldata and operation hashes for payload
lengths 0, 31, 32 and 33. All twelve compiler emissions matched the checked-in
vectors. This compares ABI bytes and hashes; it does not execute or attest an
installed TimelockController.

The actual built-App qualifier passed 24 local Details-to-Review flows across
Chromium/WebKit at 320 and 1280 pixels. Both methods covered two ordered entries
with high uint256 values, 64 near-budget entries and one maximum payload. All 264
argument values retained their complete text and selection, and 64 keyboard
Home/End/Home controls reached both vertical scroll edges. Every flow preserved
raw signing fields, contract hash, source evidence and stored proposals, with
exactly four API requests including one explicit read-only inspection, and zero
wallet or WebSocket calls. These are synthetic local API responses, not live RPC.

This qualification exposed a WebKit overflow for a huge exact value despite
`overflow-wrap: anywhere`; adding `word-break: break-all` did not fix it. Disclosed
exact values now use a bounded, focusable scroll region. Plain Home/End navigate
that region when it overflows; modified keys and other input keep ordinary
behavior. Full text remains selectable. Some maximum values still need internal
horizontal scrolling; document containment is not proof of internal wrapping.
The 31.811-second successful campaign stayed within the unchanged 1.5-GiB summed
owned-process memory guard and exited naturally with no remaining owned group.
Frame/task observations include protocol and screenshot work, not painted latency
or Worker CPU. Earlier failed wrapping and keyboard controls remain preserved.

The original fourteen-vector upgrade/timelock fixture and all existing CI cases
are unchanged. Its complete local campaign crossed the same memory guard on both
the candidate and deployed baseline; this does not identify a regression cause.
The separate maximum-only qualifier does not replace that suite. Protected CI,
deployment, device behavior and public-chain execution remain separate gates.
