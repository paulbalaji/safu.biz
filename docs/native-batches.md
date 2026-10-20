# Batch transactions

Choose **Batch transaction** in a saved Safe to prepare two to eight ordered
CALL actions: native payments, ERC-20 transfers, raw calldata or scalar ABI calls.
Edit, reorder, duplicate and remove actions locally. One focused editor reuses
observed token units or the existing source-associated ABI composer. Token metadata
is adopted automatically only while the row, target and Safe still match; imported
calldata does not trigger a lookup. Review freezes the exact bytes and observations.

Each compact review row expands to full addresses, arguments and exact calldata.
Safe configuration and renunciation requests remain visible in collapsed rows;
nested interpretations are bound to their original action paths. Incomplete decoding
is explicit. Decoded descriptions and token metadata do not establish identity,
behavior, approval authority or net effects. All signed fields and export remain
available in the complete transaction review.

Preparation and helper-check failures appear beside Review and preserve the draft.
Editing invalidates prior inspection, simulation and approvals. Safe changes and
navigation discard unfinished results. Invalid input is refused before inspection.
Reordering and native/raw edits are local; token and ABI editors may start the
bounded read-only lookups described above. No edit requests a wallet.

## Transaction Builder import

Choose **Import Safe JSON** from New transaction, or use the importer in Batch
transaction. Choose or drop one file, or explicitly paste its JSON. Import supports
bounded Safe Transaction Builder **v1.0** JSON with raw calls, scalar ABI inputs,
arrays and tuples. One imported call opens directly in ordinary Review; two to
eight calls become an editable ordered batch. Importing never approves or submits.
For a multi-call draft, the original file and checksum provenance stay in the
open tab, and editing marks that provenance as changed. A single-call Review
shows its original source until that Review is left or replaced. Back/Edit keeps
the exact call fields and discards that source association. A checksum is an integrity check,
not trusted intent or authorization. Unsupported types, conflicting fields,
invalid scope or checksum, duplicate keys and malformed inputs reject the whole
import and preserve the current draft. No partial import or silent encoding fallback
is used.

Limits are 128 KiB of UTF-8 JSON, depth eight and 2,048 nodes; object keys are at
most 128 characters. There must be one to eight imported actions. Each action has a nonzero target, operation zero
and at most 8 KiB of calldata. The complete encoded batch is limited to 16 KiB.
Values and their total must fit uint256. Native payment amounts use strict decimal
conversion; token transfers use the selected observation's units.

Complex ABI values retain the existing bounded type, depth, cardinality and value
budgets. Integer digits are preserved without JavaScript Number conversion;
malformed UTF-8, ambiguous values and raw/derived calldata disagreement refuse.
The decoded encoding must roundtrip exactly. Unsupported input can be supplied as
unambiguous raw calldata within the same limits. A single call uses the selected
Safe's current observed nonce, operation zero and zero gas/refund fields; fresh
inspection and the ordinary signing/execution checks still apply. Back/Edit keeps
its exact recipient, value and calldata in the ordinary Send form.

For two to eight calls, the shared `@safu/core/batch` constructor preserves the actions' exact order and
wraps them in one Safe DelegateCall, with zero outer native value, zero Safe
gas/refund fields and one nonce/hash. The wallet sends zero native value to the
Safe; the Safe supplies the actions' attached value from its own balance.

## Helper identity and account state

The constructor uses the official 1.4.1 MultiSendCallOnly library at
`0x9641d764fc13c8B624c04430C7356C1C7C8102e2`. Its release is independent of the
Safe account release. Safu recognizes its exact 410-byte EVM runtime, including
compiler metadata; see [provenance](native-batch-runtime-provenance.json) and
[contract sources](contracts.md). A registry address does not prove deployment
on a selected chain. Missing or different code, including a different compiled
variant, makes this path unavailable. Single payments remain available under
their existing policy. No fallback library or deployment is attempted.

Before owner approval, the existing proposal inspection route checks the helper
at the account snapshot's block number. It obtains a header, requests code with
EIP-1898 `blockHash` and `requireCanonical`, and rechecks the header. This is
three additional RPC requests; ordinary inspection has none. The returned helper
proof names its chain, address, code hash and block number/hash. The earlier
number-pinned owner reads do not acquire a block-hash guarantee retroactively.
The browser rejects missing or unrelated proof, including during the existing
checks before and after signing.

The same signed target plus DelegateCall rule applies to imported proposals to
this helper, regardless of their calldata or claimed intent. An unsigned UI flag
cannot distinguish identical signed bytes. Other imported targets retain their
existing behavior. This policy does not classify every imported batch as native
payments or replace any signed fields.

Execution separately requires current Safe runtime, nonce, owners, exact quorum,
payer and complete transaction validation. Simulation reads the helper again at
its fresh pinned block hash before estimating/calling the Safe. Its evidence is
included in the strict response and browser comparison. The mandatory fresh
pre-submit simulation repeats that check. No numeric/latest fallback or automatic
retry is used. A changed block, invalid proof or unsupported helper stops the
flow before wallet submission. Proof does not grant owner or module authority.

Inspection for this target uses ten RPC calls rather than the usual seven.
Each execution preparation adds one helper-code request; no per-payment source
lookup is needed. Existing byte caps, deadlines, operation admission, gas ceiling
and one wallet-send policy remain. The current [Alchemy CU table](https://www.alchemy.com/docs/reference/compute-unit-costs)
lists header/code reads at 20 CU each: nominal incremental cost is 60 per
inspection and 20 per execution preparation. This is a documented estimate,
not actual project entitlement, provider latency or measured billing.

## Effects and verification

Recipient contracts can execute code, including receive/fallback code for native
payments. Reviewing an action does not prove recipient identity, intended business
effects, absence of reentrancy or finality. Token hooks, transfer fees and false
return values can prevent the intended transfer even when the Safe reports success. With this generated zero-gas/refund
shape, a reverted inner call makes the Safe transaction revert, rolling back EVM
changes and its nonce. The payer still spends gas. Imported refund/gas fields can
have different failure behavior and are never rewritten.

The local Worker/Anvil fixture uses pristine official helper runtime installed
at the fixed address through an owned development-chain operation. It exercises
typed recipients, exact ordered ABI fields and Safe hash oracle, genuine quorum,
one browser submission, receipt/nonce/native effects, helper refusal, cancellation
and rollback. Its mixed-call fixtures independently compare the Safe contract hash,
ordered state-dependent calls and ERC-20/native effects. A reverted later action
rolls back earlier token/native/state changes and the nonce; a false-return token
fixture separately demonstrates Safe success without token delivery. That fixture operation is not a public deployment or evidence that
the helper exists on every configured network. Controlled gas comparisons are
local observations with their own account/hash/block context, not a fee quote.
Physical-wallet acceptance, public-chain compatibility, production rollout and
security audit remain separate gates. See [browser execution](browser-execution.md).
