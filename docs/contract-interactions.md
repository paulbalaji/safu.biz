# Contract interactions

Open a saved Safe and choose **Interact with contract**. Enter a contract address,
look up its ABI, choose a full function signature and fill in its named inputs.
**Review transaction** prepares a single CALL with zero native value and zero Safe
gas/refund fields. Review shows all signed fields and the canonical hash before
any owner approval. Existing imported transactions retain their own signed fields.

The form uses `@safu/core/contract-call` for validation and encoding. It supports
addresses, booleans, signed/unsigned integers, fixed/dynamic bytes and strings,
with at most 16 inputs. Integers are exact canonical decimal strings in the ABI
type's range. No token-decimal conversion or token-standard inference is made.
Bytes must be even-length `0x` hex; fixed bytes require their exact width. Text
preserves whitespace and well-formed Unicode. Empty strings, empty dynamic bytes,
zero integers and false booleans are valid values.

Dynamic bytes and UTF-8 text share a 4 KiB limit. Encoded calldata is capped at
8 KiB. Long labels and heavily escaped text can reach the review-size limit
before 4 KiB. Overlong edits are refused rather than silently truncated. Prepared
transaction imports have separate limits. Arrays, tuples, conflicting input
labels and known function-selector collisions remain visible as unsupported
choices. Full signatures distinguish overloads; names alone do not select a call.

A settled valid contract target automatically loads its direct ABI once, sharing the selected chain and target address with
Sourcify through the existing bounded service. Editing inputs makes no RPC or
wallet request. Review sends the encoded proposal to Safu's read-only RPC service
for inspection. Draft inputs and the associated ABI evidence remain in tab memory;
they are not a hosted pending transaction or a durable inbox. Lookup failures stay
beside the lookup action. Preparation and inspection failures appear beside Review,
retain the arguments, and clear on accepted edits, retry or context change.

The existing lookup associates an ABI with runtime code read at a particular
block. That does not establish behavior, intent, finality, proxy implementation
or future code. The evidence format retains function signatures and root input
labels, not mutability or return types. This form prepares transactions and does
not read function results; even a read-only function submitted as a transaction
uses a Safe nonce and network fees. Code or ABI association cannot authorize it.

Review retains the evidence used to encode the call. **Edit transaction** restores
the draft without another lookup. Changing the target or explicitly refreshing
the ABI clears dependent function/input selection. Changing Safes discards the
draft. Fresh Safe state, genuine current-owner quorum, simulation, explicit wallet
submission and exact outcome verification remain separate checks. See
[browser execution](browser-execution.md).

Review quotes decoded text and makes control and direction-format characters
visible as escapes. This changes its presentation, never the signed bytes.

Local verification uses an owned Anvil chain, a genuine released Safe and an
original test contract. Sourcify is mocked in that fixture; runtime association,
owner signatures, Safe execution and target-state reads use the actual local
chain. It does not qualify public Sourcify availability, physical wallets, public
execution, arbitrary target effects or a production deployment.
