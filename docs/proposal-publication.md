# Local proposal publication

This milestone makes a complete unsigned Safe proposal recoverable from one
explicit publication receipt. It is a local prototype: no publisher is deployed
on a public network, and no pending-history scanner or hosted proposal database
is introduced. [Separate EOA signature publication](approval-publication.md) extends
this format without changing its envelope or event.

`contracts/src/ProposalPublisher.sol` is original MIT code. It has no constructor
arguments, storage writes, external calls, owner/module status, executor, payable
function, admin, timelock, proxy, or upgrade path. Any caller can publish, including
a nonowner or wrapper contract. Duplicate, stale, future and false claimed hashes
are intentionally possible; publication is neither endorsement nor authorization.

## Canonical bytes and event

`publishV1(address safe, bytes32 claimedSafeTxHash, SafeTx transaction)` checks
nonzero Safe, operation 0/1, and at most 131,072 inner calldata bytes. It constructs
this exact flat ABI encoding, using its own `block.chainid`:

```text
uint8(1), uint256(chainId), address(safe), bytes32(claimedSafeTxHash),
address(to), uint256(value), bytes(data), uint8(operation),
uint256(safeTxGas), uint256(baseGas), uint256(gasPrice),
address(gasToken), address(refundReceiver), uint256(nonce)
```

Fourteen head words put the bytes tail at offset 448. Total envelope size is
`480 + ceil(dataBytes / 32) * 32`, at most 131,552 bytes. The implementation splits
the static head to stay within Solidity's legacy-codegen stack limit; it produces
the flat encoding, with no enclosing dynamic tuple and no assembly.

```solidity
event ProposalPublished(
    address indexed safe,
    bytes32 indexed claimedSafeTxHash,
    bytes32 indexed envelopeHash,
    bytes envelope
);
```

`envelopeHash` is the keccak256 of those bytes. It differs from the Safe EIP-712
transaction hash. The claimed Safe hash remains unverified until a client
recomputes it from every field and the domain. Format 1 is the binary format,
not the Safe implementation version. No descriptions, ABI interpretations,
signatures or historical owner snapshots enter the envelope.

The shared core exports `encodeProposalEnvelope`, `decodeProposalEnvelope`,
`encodeProposalPublication`, `recoverProposalPublication`, `readPublishedProposal`,
the ABI and strict reference schema. Decoding requires exact canonical re-encoding
and uses the existing strict proposal parser; signed fields are never rewritten.

## Local commands

```sh
pnpm publication:demo
# Against a separately running local Anvil and locally deployed publisher:
pnpm safu publication-publish --proposal proposal.json --publisher <address> \
  --rpc-url http://127.0.0.1:8545
pnpm safu publication-import --chain-id 31337 --publisher <address> \
  --transaction-hash <hash> --log-index <n> --rpc-url http://127.0.0.1:8545 \
  --out recovered.json
pnpm safu publication-recover --evidence evidence.json --out offline.json
```

`publication-publish` is a local write command: it requires an HTTP loopback root URL without credentials,
query, fragment or path, proposal/RPC chain 31337, and an Anvil client identity.
It rejects public RPCs even when `SAFU_PRIVATE_KEY` is present. It checks the Safe
hash oracle without requiring the current nonce or owner membership, publishes
with zero value and a bounded gas limit, and reports the accepted hash before
receipt waiting. It never automatically resubmits. Only use public development
keys; these local restrictions are not a defense against a malicious local node.

The caller explicitly supplies the trusted publisher address. This prototype
does not attest publisher runtime code or discover publisher deployments. A
production deployment would need a reviewed source/runtime/deployment manifest.

`publication-import` is read-only and supports explicit HTTP(S) RPCs. Its
reference binds chain, expected publisher, transaction hash and exact log index.
It validates receipt success, all included log contexts and duplicate indexes,
canonical block hash/height, selected event emitter/topics, envelope hash, domain,
and canonical bytes. It then checks the fresh Safe hash oracle and rechecks the
original block height's hash for a reorg during the operation. Stale and future
nonces are recovered with `nonceMatches:false`; the result grants no readiness.

The returned `evidence` contains the reference, receipt and block header for
portable JSON export. `publication-recover` uses those bytes offline, with an
explicit `historyStatus:unverified-offline` and `status:consistent-evidence`.
It checks internal inclusion evidence and hashes but does not verify chain
consensus, canonicality, receipt proofs, finality or the fresh Safe oracle. Online
RPC recovery reports inclusion separately; a subsequent reorg remains possible.
Signing/execution still run their existing fresh authority checks.

Publication reads have zero transport retries, ten-second request timeouts,
streamed 3 MiB response caps, disabled redirects and a thirty-second operation
signal checked before queued SDK phases. The SDK accepts injected RPC clients;
callers must provide their own transport limits. Receipt recovery permits at
most 256 logs, at most 131,616 data bytes per log, and 1 MiB cumulative log data.
The existing CLI file limit is 1 MiB. Unsupported large wrapper receipts fail
explicitly; they are not empty queues. These are application limits, not protocol
or chain guarantees. No chain-wide scan or pagination completeness is claimed.

## Independent local witness and gas

The demo starts and stops its own Anvil on a free loopback port. It deploys the
publisher and all eight pinned Safe/SafeL2 source fixtures, publishes as a
nonowner, deletes each original proposal file, and recovers using fresh CLI
processes and chain logs. It also recovers exported evidence offline, obtains two
actual EOA owner signatures, and checks the same proposal hash against each
runtime oracle. For the six 1.3.0, 1.4.1 and 1.5.0 variants, it installs the exact
official singleton runtime before initialization and proxy runtime afterward,
then executes through the existing attested CLI. For the two 1.4.0 variants it
uses compiled contract oracles, proves CLI refusal before submission, then
executes through the core execution path. It checks the
version-correct Safe receipt, consumed nonce and destination balance. Publication
itself leaves Safe owners, threshold, nonce and native balance unchanged.

Wrapper publication proves recovery without tracing or decoding the top-level
wrapper call. Duplicate/consumed/future proposals remain recoverable; a successful
false-hash publication is rejected by the client. These are local receipts,
not public-chain execution, device acceptance or a contract audit.

The publisher uses Foundry 1.5.0, Solidity 0.8.30, Cancun output, optimizer 200,
metadata hash disabled and ordinary codegen. Anvil uses explicit Osaka rules.
Every measured publication gas limit is 16,777,216; the known Anvil 1.5 admission
gap means this is not an independent EIP-7825 consensus-conformance test. The
Safe source fixtures remain on 0.7.6/Istanbul with their existing immutable pins.

Initial actual local receipt gas for the new schema/event:

| Inner bytes | ABI-shaped | High entropy |
| ----------- | ---------: | -----------: |
| 0           |     33,966 |          n/a |
| 1,024       |     47,236 |       68,820 |
| 8,192       |    140,576 |      354,670 |
| 32,768      |    475,718 |    1,334,530 |
| 131,072     |  1,908,494 |    5,256,220 |

An optional externally supplied public 123,140-byte sample, preserving all ten
transaction fields but rebinding its chain/Safe locally, used 2,019,200 gas.
It is not the original transaction's execution gas or the earlier benchmark's
exact unversioned envelope. Costs include complete publisher input and event
execution, not later Safe execution, approval publication, L2 fees or ETH prices.
Calldata's floor dominates the high-entropy and sampled large case.

Set `SAFU_PUBLICATION_REPORT` to an absolute output path to retain machine-readable
gas, hashes and receipt references. `SAFU_PUBLICATION_SAMPLE` optionally selects a
strict proposal JSON to measure after rebinding its domain; no live data is fetched.
Temporary chain/file state is removed on success and failure.

## Remaining gates

No public publisher deployment, native `approveHash` packing, contract-owner assertions,
passkeys, broad history discovery, spam-resistant inbox, reorg cursor, archival
service, public deployment or chain-independent finality policy is implemented.
Full logs allow wrapper recovery but require retained canonical chain history
or exported receipt bytes. Hashes do not make pruned history available. Contract
storage and a new authority-bearing queue are unnecessary for this consumer.
New source review, independent-client checks and public deployment authorization
remain separate from these local tests.
