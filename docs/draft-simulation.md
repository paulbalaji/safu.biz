# Draft simulation

The shared `simulateDraftSafeTransaction` routine previews an unsigned canonical
Safe proposal through read-only `eth_call`. It is separate from the existing
current-quorum execution preparation. It never signs, submits, returns an
execution plan, or establishes owner approval.

The Worker exposes this separate preview through `POST /api/proposal/simulate-draft`.
Review offers an explicit Simulate draft action before approvals, with a current-owner
selector and an opt-in queued-nonce assumption. It starts no wallet request and
does not feed execution readiness. Deployment is a separate gate; no Tenderly
dependency or public-chain activation is implied.

## Exact transaction, hypothetical authorization

The input accepts a canonical proposal, one current owner as the simulated sender,
and an explicit `assumeQueuedNonce` flag. Additional fields such as signatures,
arbitrary overrides, provider URLs or decoded intent are rejected. Every signed
transaction field is retained in the exact `execTransaction` encoding. The
contract's transaction hash is checked against the local canonical hash.

The runtime must match a pinned released proxy and singleton. The shared runtime
attestation currently recognizes Safe/SafeL2 1.3.0, 1.4.1 and 1.5.0; 1.4.0 remains
unsupported by runtime attestation. The sender must be a current owner with no
deployed code. Contract owners and delegated-code owners are outside this initial
scope. Recognized native-batch helper calls retain their runtime check.

Draft assumptions are narrow and returned explicitly:

- An existing owner is impersonated using Safe's prevalidated signature encoding.
  This is not an owner approval and is never passed to EOA approval collection.
- If the current threshold exceeds one, only threshold storage slot 4 is modeled
  as one for this call.
- A future nonce is modeled through nonce storage slot 5 only when the caller
  explicitly permits the queued-nonce assumption. Earlier queued transactions
  are **not** applied. Stale nonces are refused.

No owner, module, guard, fallback handler, code, balance or unrelated storage is
overridden. Guard checks still execute. The zero Safe-refund restriction from
browser execution also applies here. Gas price is quoted normally, at least the
pinned block's base fee; signed fields are never rewritten to make a draft pass.
The returned gas limit is a hard ceiling, not measured gas consumption or a fee
estimate.

The selected owner must hold enough native currency at the pinned block to fund
that **maximum simulation gas budget** (`gasLimit * gasPrice`). Even a balance
sufficient for ordinary execution can fall below this conservative ceiling. Safu
checks this before the call and reports a specific unsupported-funding reason;
choose another current owner when appropriate. This does not require that owner
to pay for eventual execution. This adapter does not manufacture a hypothetical
sender balance or change `GASPRICE` to bypass the provider check.

Both the initial account read and simulation use a fixed block. The canonical
block hash, RPC chain and recognized runtime identity are checked again before a
result is accepted. This is provider-backed snapshot evidence, not a state proof
or a guarantee about later execution.

The distinct `safu.draft-simulation.v1` result always says
`authorization: "not-established"`. It separates a returned Safe success boolean,
a returned Safe failure boolean, an EVM revert, and a provider failure. Merely
receiving a successful outer RPC response does not count as successful Safe
execution. Only canonical ABI boolean returns are accepted. Revert data is
bounded. Review interprets only exact canonical Solidity `Error(string)` and
`Panic(uint256)` payloads; custom selectors, malformed encodings, invalid UTF-8
and messages over 512 UTF-8 bytes remain unknown while the complete bounded bytes
stay visible. Provider error strings are never treated as revert data or echoed
to the user.

Asset changes are explicitly `unavailable` in this adapter. No token or native
balance effect is inferred from calldata or an absence of trace data.

## Bounds and cancellation

The existing proposal limit bounds inner calldata to 128 KiB. Draft overrides
have a strict two-record maximum and accept only the disclosed threshold/nonce
changes. The outer gas ceiling is the lower of the pinned block limit and
16,777,216. Return/revert data is bounded to 8 KiB. The routine has a fixed number
of reads, performs one execution call with transport retries disabled, and checks
cancellation before starting further work and after awaited responses.

The caller must supply a cancellation/deadline signal **and bind it to the
transport**, including in-flight requests. A duck-typed signal alone cannot stop
a hanging external RPC. The local consumer uses a five-second overall simulation
signal, three-second HTTP timeout and no retries. The Worker reuses the service's
bounded body reader, aborting RPC transport, shared simulation concurrency/rate
limits and response limits. The browser discards late results after navigation,
hidden visibility or context cancellation; changing the proposal, owner, observed
account block or queued assumption clears the previous preview.
An independent 25-second browser deadline also bounds a stalled request or response
between the browser and Worker, releases the controls, and offers an explicit retry.

## Run the local acceptance proof

With the pinned Node/pnpm/Foundry tools and installed workspace dependencies:

```sh
SAFU_DRAFT_REPORT=/tmp/safu-draft-proof.json pnpm exec tsx scripts/draft-simulation-smoke.ts
```

The script starts its own loopback Anvil, deploys the pinned official Safe 1.5.0
singleton/proxy, sets up two public development owners with threshold two, funds
the Safe, and runs five named scenarios:

1. An unfunded existing owner is refused before simulation with the explicit
   maximum-budget reason, leaving all observed state unchanged.
2. An unsigned native-transfer draft succeeds using the disclosed threshold
   assumption.
3. A queued-nonce draft succeeds only with the explicit hypothetical nonce.
4. A reverting target yields Safe's returned failure boolean.
5. A guard installed through a genuine two-owner setup transaction continues to
   reject draft execution. The guard is an independent tiny EVM fixture that
   advertises ERC-165 support and reverts its guard hooks.

Each simulation compares before/after nonce, threshold, owners, guard, singleton,
Safe/recipient/payer/owner native balances and block number. The acceptance proof
requires all observed state to remain unchanged and no block to be mined. Guard
installation is a separate setup transaction and is recorded as such; its real
nonce advance is not attributed to simulation. The owned process is stopped at
exit, and an optional report must be written outside the repository.

Unit tests exercise exact signed-field encoding, owner/contract-owner refusals,
queued/stale nonce policy, true/false/revert/provider distinctions, malformed and
oversized results, changed chain/block/runtime, canonical envelope refusals,
strict standard-revert decoding, arbitrary override/signature refusal and
cancellation. The actual guard-revert fixture also proves that a payload without
a standard encoding remains unknown. Local evidence does not
establish public RPC support, a public-chain transaction, physical wallet
acceptance, asset-effect completeness or every supported release's Anvil matrix.

## Tenderly adapter followup

Alchemy's legacy `alchemy_simulate*` methods retired on September 30, 2026.
Its [replacement guidance](https://support.alchemy.com/articles/8324617353-what-to-use-instead-of-the-deprecated-alchemy-simulate-methods)
provides no direct replacement: `eth_call` checks execution without asset changes,
`eth_simulateV1` omits full traces, and `debug_traceCall` needs separate trace
processing. Historical Transfers API results cannot establish hypothetical draft
effects. Safu's existing ordinary-RPC preview is unaffected; any effects adapter
needs its own current provider/capability and coverage qualification.

Before adding a provider account, qualify the configured private RPC against
the standard [`eth_simulateV1` interface](https://ethereum.github.io/execution-apis/api/methods/eth_simulateV1/).
It supports ordered stateful calls; Geth's optional
[`traceTransfers`](https://geth.ethereum.org/docs/interacting-with-geth/rpc/ns-eth)
adds synthetic native-transfer logs alongside contract logs. These logs are
simulation output, not mined receipts or complete balance differences. Token
events alone cannot establish balance changes for arbitrary token behavior, and
the synthetic native-transfer emitter needs a distinct interpretation.

This is a capability investigation, not a selected adapter. First use the pinned
local chain to test success, Safe inner failure, rollback, false-return tokens,
guards and unchanged actual state. Then verify one configured provider's method,
chain, block context, response limits and cancellation. Preserve the existing
explicit threshold/queued-nonce assumptions. Unsupported methods or incomplete
effects remain unavailable; do not silently change simulation provider or turn
historical Transfers API data into a hypothetical result.

A future Tenderly adapter should be Worker mediated with explicitly personal
credentials. The project currently has no Tenderly configuration. Use a fixed
server-configured API origin and project, bounded output, no browser access key,
`save: false`, `save_if_fails: false`, and no automatic public sharing. Neither
flag is a promise that a third-party provider retains no operational data.
Explicit simulation should identify which provider receives the proposal.

The researched [Safe implementation](https://github.com/safe-global/safe-wallet-monorepo/blob/6d27e4e97135b4012933af5c442c15720025cb27/packages/utils/src/components/tx/security/tenderly/utils.ts)
uses storage overrides, including clearing guards. Safu deliberately keeps guards
active. Tenderly's [single-simulation documentation](https://docs.tenderly.co/simulations/single-simulations)
says an explicit block defaults to transaction index zero, the beginning of that
block. To match ordinary RPC post-state, supply the block's transaction count as
the index and validate returned context. Its [asset-change documentation](https://docs.tenderly.co/simulations/asset-balance-changes)
describes ERC-20/ERC-721 coverage and current market valuations. Missing coverage
must stay unavailable, and simulated effects must remain separate from execution
readiness and receipt evidence. See the [API persistence flags](https://docs.tenderly.co/api-reference/simulator/simulate-transaction)
for dashboard-saving behavior.
