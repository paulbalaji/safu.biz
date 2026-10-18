# Local publication and discovery

This milestone connects the existing stateless publishers to the browser and a
local Worker. Development and acceptance use owned Anvil, local SQLite and local
R2. Public deployment, chain qualification, physical wallets and finality are
separate gates.

## Architecture

Safu should maintain its own index and use it automatically for normal discovery,
proposal review and approval collection. Another operator must be able to rebuild
that index from the same public inputs. Portable transaction files and verified
exports can bootstrap a new instance or speed recovery; normal coordination
should not require owners to exchange files manually.

The index is a derived read model. Publicly available proposal and signature bytes
are the rebuild inputs; decoded labels, progress cursors, pending/history views
and search results can be recomputed. A record imported from a third-party service
is recoverable independently only if its complete evidence remains available.
An index entry or content hash does not provide the missing bytes. V1 therefore
publishes the complete payload onchain, with the bucket serving as a verified
mirror. Private drafts remain private until an explicit publication action.

An independent rebuild acceptance test must start from an empty database and
browser, with the original instance unavailable. It must recover the same
published proposals and approvals, survive restart and overlapping scans, and
handle reorgs and finite coverage explicitly. A bootstrap export must be checked
against those same identities and hashes. Current Safe ownership, quorum, nonce
and execution checks remain separate. The owned-local proof below covers a
bounded instance of this flow; a continuous production index and public
activation have not yet been qualified.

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

## Local bounds and activation

The configured chain must be 31337 and its RPC must be an HTTP loopback root URL.
Publisher runtime hashes and deployment blocks are fixed in the local manifest.
The regular production entrypoint exports no publication actor and production has
no publication manifest or archive binding. Existing clients make no publication
requests without the service capability header.

Discovery captures its confirmed head when a finite job starts. By default it selects
the most recent configured window after deployment; an explicit start block selects
a forward chunk. It scans ten blocks
per page, and covers at most 2,000 blocks. A job lasts ten minutes; the local actor
retains at most 16 jobs, 64 immutable object keys and 16 MiB of reserved archive
bytes. Reads contain at most two records. One source operation starts per second,
with cancellation and a 30-second deadline. Terminal jobs can be reclaimed without
resetting archive quotas; complete snapshots at an unchanged head retain their
handles and original expiry. Browser discovery has a shared
150-request, five-minute budget, including retries. These are local development
limits, not a production capacity claim. Quota reservation survives restarts and
orphaned candidates remain charged.

A recent-window review also identifies that older approvals may be missing, even
when its selected window is complete. Reclaimed terminal handles are bounded cache
entries: another tab still reading one can receive an unavailable response and
must refresh discovery. Reclamation never removes onchain evidence or resets
archive reservations.

Publication receipts bind the accepted transaction hash, original calldata hash,
payer, configured publisher and zero native value. Normal included transactions
are checked automatically and their recovery hints clear after receipt validation.
Unknown wallet outcomes retain a separate hint and never cause automatic resend.
Receipt reads retry named transient failures every five seconds within the same
30-attempt budget and a five-minute operation deadline. Missing proposal context
disables receipt checks and points back to the transaction.

Incomplete approval discovery still permits exact-reference proposal recovery, with
an explicit coverage warning. Recovered nonowner signatures never count toward
current quorum. A busy permissionless block can still exceed a finite scanner
budget; this is a reported gap, not a claim that every historical approval was found.
Mirroring checks the recovered proposal, selected receipts and both content
hashes before reporting success. Reorg checks run again after storage writes.

Public activation still requires chain-specific publisher deployment and runtime
qualification, provider history/receipt coverage, finality policy, RPC and Worker
CPU measurements, public resource quotas and physical wallet acceptance. The V1
approval publisher accepts typed EOA approvals; this does not expand publication
to personal-sign, contract-owner or passkey signatures. Existing execution support
is separate. Full onchain payloads remain the chosen V1 availability model.

## Acceptance and gas observations

The owned local four-browser run passed in about 50 seconds, including a held
3.5-second receipt request and a Worker restart. Original proposal files were
removed before independent discovery. The final payer recovered both genuine EOA
approvals, then the existing execution flow verified its Safe event, nonce and
recipient effect. A fourth clean browser then recovered a second proposal after
33 genuine nonowner EOA records had been published. It showed an incomplete
coverage warning, counted zero eligible approvals, disabled simulation/execution
and made no wallet request. This is local integration evidence; synthetic wallet bridges
cannot attest a physical device or production edge CPU.

The existing publication demos also passed. The Osaka Anvil sample measured:

| Publication                         |      Gas used |
| ----------------------------------- | ------------: |
| Empty inner calldata                |        33,966 |
| 128 KiB ABI-shaped inner calldata   |     1,908,494 |
| 128 KiB high-entropy inner calldata |     5,256,220 |
| Separate EOA approval               | 27,830–27,890 |

Run `pnpm publication:demo`, `pnpm approval:demo` and `pnpm history:demo` to reproduce
these synthetic measurements. Publication is separate from Safe execution.
The payload shape and chain gas rules matter; these are neither a public fee
quote nor measurements of private operational transactions. Every sampled outer
gas limit was capped at 16,777,216 because Anvil 1.5.0 does not itself enforce
EIP-7825 admission. Full payload publication has a real cost at the largest V1
payloads, which is why a future hash-only mode needs an explicit availability
tradeoff rather than an implicit fallback.
