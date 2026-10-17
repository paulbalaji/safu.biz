# Local publication and discovery

This milestone connects the existing stateless publishers to the browser and a
local Worker. Development and acceptance use owned Anvil, local SQLite and local
R2. Public deployment, chain qualification, physical wallets and finality are
separate gates.

## Architecture

The complete canonical proposal is published onchain once. Owners can publish
their existing EIP-712 approvals separately, paying with any selected fee payer.
Publishing does not sign a Safe transaction or execute it. The original V1
contracts remain unchanged and have no owner, upgrade, custody or Safe authority.

```mermaid
flowchart LR
  A[Browser review] -->|Explicit wallet transaction| B[Stateless publishers]
  B -->|Validated receipts and block context| C[Read-only chain client]
  C --> D[Immutable local R2 mirror]
  C --> E[Bounded discovery checkpoints]
  D --> F[Independent browser or CLI]
  E --> F
  F -->|Fresh Safe checks and explicit quorum execution| G[Existing Safe]
```

A configured manifest fixes chain, publisher addresses, runtime hashes and
deployment block identities. A caller cannot select a publisher, RPC URL, bucket
key or storage payload. Publication preparation checks the manifest and encodes
the transaction through the shared core. The browser checks the returned plan
against that same configuration before requesting a wallet transaction.

The bucket mirrors independently reconstructed, already-public bytes. It accepts
neither arbitrary draft uploads nor arbitrary URLs. Content hashes are checked
when reading. Retained receipt evidence permits offline recovery but does not
prove current canonical inclusion or future data availability. Missing bucket
objects must leave direct RPC reconstruction available. Corrupt objects are
explicit failures.

Discovery stores references, range anchors and bounded progress, not a separate
authoritative pending queue. It processes finite ranges and checkpoints only
validated pages whose configured archival writes succeeded. Reorgs invalidate
affected inclusion observations. Budget exhaustion, source failures and busy
blocks remain visible coverage gaps. Current ownership, nonce, threshold and
execution outcome always come from separate fresh Safe checks.

## Delivery milestones

1. Runtime-bound manifests and canonical publication plans with refusal tests.
2. Read-only receipt recovery, immutable mirroring and bounded chain discovery.
3. Explicit browser publication, persisted accepted hashes and independent import.
4. Owned Anvil, actual workerd/SQLite/R2 and clean-browser end-to-end acceptance.
5. Independent review of the final source, complete checks and private-repo push.

Use full proposal publication for this milestone. Hash-only publication requires
a different versioned event and an explicit external availability policy. It must
not be a silent fallback when a large proposal costs more to publish. Local gas
measurements must keep publication, approval publication and Safe execution
separate.

No completion or public support is asserted by this design document. Acceptance
results and remaining activation gates belong in STATE.md after verification.
