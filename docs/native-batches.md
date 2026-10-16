# Native payment batches

Choose **Batch send** in a saved Safe to prepare two to eight native-currency
payments. Enter each full recipient address and amount, then review the ordered
list and total. Add, remove and move actions explicitly. Duplicate recipients
remain separate actions. Editing the draft and returning through **Edit** require
no RPC or wallet requests. Token and arbitrary contract batches are not part of
this composer.

Preparation and helper-check failures appear beside Review and preserve all payment
inputs. Correcting the draft or starting a new attempt clears the old message;
leaving the composer prevents late results from showing in another context. Invalid
input is refused before account inspection. Successful Review still checks the
complete proposal and helper before offering approval.

Amounts use strict decimal conversion to exact base units. Every payment needs
a nonzero recipient and positive uint256 value; the total must also fit uint256.
The shared `@safu/core/native-batch` constructor creates CALL-only entries with
empty calldata, preserving order. It wraps them in one Safe DelegateCall with
zero outer native value, zero Safe gas/refund fields and one nonce/hash. The
wallet sends zero native value to the Safe; the Safe pays its own balance.
The existing complete signed-field review and export remain available.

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

Recipient contracts can run receive/fallback code even though calldata is empty.
Reviewing a native payment does not prove recipient identity, intended business
effects, absence of reentrancy or finality. With this generated zero-gas/refund
shape, a reverted inner call makes the Safe transaction revert, rolling back EVM
changes and its nonce. The payer still spends gas. Imported refund/gas fields can
have different failure behavior and are never rewritten.

The local Worker/Anvil fixture uses pristine official helper runtime installed
at the fixed address through an owned development-chain operation. It exercises
typed recipients, exact ordered ABI fields and Safe hash oracle, genuine quorum,
one browser submission, receipt/nonce/native effects, helper refusal, cancellation
and rollback. That fixture operation is not a public deployment or evidence that
the helper exists on every configured network. Controlled gas comparisons are
local observations with their own account/hash/block context, not a fee quote.
Physical-wallet acceptance, public-chain compatibility, production rollout and
security audit remain separate gates. See [browser execution](browser-execution.md).
