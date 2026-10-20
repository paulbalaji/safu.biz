# Browser execution checks and limits

Safu separates proposal review, owner approval, read-only simulation, explicit
wallet submission and receipt verification. The service never signs or submits.
A complete current-owner EOA quorum can be executed by a connected payer, including
typed (`v=27/28`), Safe personal-sign (`v=31/32`) or mixed approvals;
the payer does not need to be an owner. Owner signing retains its membership check.
Owner approval accepts current or future nonces and refuses consumed nonces.
Queued approval checks current owners; earlier transactions are not applied and
can change ownership or threshold. It does not make the proposal executable.
Ordinary execution simulation and submission still require the exact current nonce.

## Review actions

Every signed field, the account, network and full transaction hash remain visible
before approval or execution. The approval count names its observed account block;
it is not execution permission. A matching current nonce and enough verified
current-owner signatures bring fee-payer connection and execution above the full
approval collection. Further owner approval stays available as an optional disclosure.
Below quorum, the owner approval and collection remain first. Reordering preserves
the collection, selected inputs and keyboard focus.

Connect a wallet for network fees. Once the current quorum is ready, Safu automatically checks execution once for the exact proposal, approvals and payer context. Check again remains explicit after failure or interruption. Only a checked plan
promotes Execute; it still repeats fresh validation before one wallet submission.
The payer may be a nonowner. A connected owner's already-collected signature is
shown instead of requesting a redundant approval. No wallet request happens automatically.

## Before a wallet request

The browser clones the reviewed proposal and approvals, recomputes the canonical
hash, checks every supplied signature and requires the current threshold. It
checks wallet account/network before and after read-only preparation. The service
independently checks the chain, Safe hash, current nonce, owners and threshold,
and attests recognized proxy/singleton bytes at the simulation block.

Browser execution currently requires zero signed `gasPrice`, zero `gasToken` and
zero `refundReceiver`. Imported proposals with other refund settings remain
reviewable and exportable. Safu never rewrites those signed fields to make a
simulation pass. This restriction concerns the signed Safe refund fields; the
outer payer still pays network gas.

The server estimates the exact `execTransaction` input with the explicit outer
sender, value zero, quoted gas price and bounded gas ceiling. It buffers the
estimate once, then calls that exact frame at the selected gas and price. The
return must be the ABI encoding of `true`, not merely a nonreverting call. A
final block-hash check detects a changed pinned block. The ceiling is the smaller
of the pinned block limit and 16,777,216 gas. No state override disables owners,
thresholds, modules or guards. Contract-selected CCIP Read gateways are disabled; calls stay on the configured
RPC without implicit offchain callbacks. There is no Tenderly dependency in this
flow.

Clicking Execute repeats preparation at the exact reviewed outer gas limit and
gas price, avoiding a race with a newly quoted fee on every click. The service
refuses an old price below the new pinned block’s base fee; obtain a fresh
simulation instead of silently increasing it. Fresh initial quotes are at least
their pinned block’s base fee. Material changes to input, payer, quorum or account
code require another review and explicit click.
Advancing the block alone does not invalidate otherwise identical conditions.
There is exactly one direct `eth_sendTransaction` request; rejection, timeout,
unsupported methods and transport failures never trigger another method or retry.
The wallet can still change or reject the request. Simulation is a snapshot,
not a guarantee of inclusion or success under later state.

## Submission and outcome

A pending wallet attempt is recorded synchronously before the request. A valid
returned transaction hash is retained even if the user navigates or changes
accounts while the wallet prompt is open. A missing or invalid hash after a
request is uncertain: check wallet activity before another attempt. A timeout
must not be interpreted as proof that nothing was broadcast.

Only a small submission reference is stored in this tab's session storage.
Proposal files, approvals, private keys and authority snapshots are not stored
there. Storage can be unavailable; the in-memory reference remains available
and the UI warns the user. Approval files remain local until the user explicitly
simulates execution, which sends the proposal and packed quorum to the same-origin
service and its configured RPC provider. Download files before leaving the review.

Receipt lookup checks the configured chain, actual transaction, receipt and
canonical block identity. The browser binds that transaction to the original
payer, Safe, zero outer value and exact input before classifying Safe events.
A unique matching version-correct ExecutionSuccess means Safe execution was
included. A matching ExecutionFailure is an inner failure and can consume the
nonce. An outer revert, missing event, duplicate/contradictory outcome or malformed
evidence is reported separately. Outer receipt success and nonce advancement
alone are insufficient. Inclusion does not establish finality or token effects.
After reload, a saved hash alone cannot prove a match to the original proposal.

## Runtime scope

Import, review, EOA approval and export support Safe/SafeL2 1.3.0, 1.4.0, 1.4.1
and 1.5.0. Browser execution currently recognizes official EVM runtime artifacts
for 1.3.0, 1.4.1 and 1.5.0. There is no inferred 1.4.0 or ZKsync runtime allowlist.
An unsupported runtime fails closed for execution while preserving review/export.
See [contract provenance](contracts.md) and the machine-readable runtime table.

CLI simulation and execution use the same mandatory runtime attestation, bounded
gas/fee preparation and event verification. After a CLI broadcast, Safu also
rereads the canonical transaction, receipt and block and compares the accepted
hash, payer, Safe, calldata and zero outer value before accepting the Safe event.
Advanced CLI users may select an explicit bounded outer `--gas-limit`; the exact
frame must still return Safe success before broadcast. Browser execution has no
manual gas editor in this slice.

## Verification boundaries

Unit tests cover schema, gas/fee context, cancellation, runtime bytes, owner
quorum, single-request wallet behavior, submission storage and receipt evidence.
The isolated browser fixture uses official vendored creation bytecode, public
local development keys and an owned Anvil instance. The CLI matrix uses six
exact official-runtime contract/hash/event oracles and two compiled Safe 1.4.0
contract/hash/event oracles. It installs each official singleton runtime before
initialization and proxy runtime after initialization for the six positive CLI
lifecycles, and proves the two 1.4.0 CLI refusals before estimation or broadcast.
These are distinct
from physical-wallet acceptance, public-chain execution, a security audit and
long-term onchain proposal coordination.

Input, RPC responses, signatures, logs, concurrency, rate maps and deadlines are
bounded. Service simulation delegates EOA membership recovery to the genuine
attested Safe call rather than repeating expensive JavaScript curve recovery.
Node microbenchmarks and local Workers tests do not prove a deployed plan's CPU
allowance; resource measurements and production readback must be reported with
their actual environment and limits.

## Deployment CPU budget

The Worker configuration requires an explicit 250 ms CPU limit. Cloudflare rejects
this setting on Workers Free; enabling a paid plan is a separate billing action.
The runtime probe exceeded the published Free budget even after duplicate hashes
were removed. Successful probe HTTP responses alone did not establish capacity.
Do not remove the explicit budget to bypass that deployment check. Local tests and
Node benchmarks are not production CPU qualification.

## Automatic checks

Preparation waits 350 ms for a stable visible context and has a 25-second deadline.
It never requests wallet permission, a signature or submission. Context changes and
hidden pages cancel avoidable reads; failed or interrupted checks require Retry.
The real wallet-operation slot remains held until the underlying callback settles.

An accepted hash with its original reviewed plan starts bounded receipt monitoring:
immediate read, then 2/5/10/10/10 second gaps, at most six checks within sixty seconds.
Hidden pages pause reads without resetting the original budget. Failure, unverified
evidence or a terminal result stops the monitor; Check now starts an explicit new
window. A restored hash without its original plan is not checked automatically.
Only a verified matching Safe success refreshes the selected account's balances.
Nothing in monitoring resends a transaction or establishes finality.
