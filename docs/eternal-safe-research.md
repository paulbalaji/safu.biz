# Eternal Safe comparison and experiments

Assessed 18 October 2026 from public source. This is a source comparison, not a
live usability, security-audit or performance result. It identifies work for Safu;
it does not claim comprehensive superiority.

## Reference and boundaries

Eternal Safe is a GPL-3.0 fork of Safe Wallet. The inspected `eternalsafe` branch
is [6d0863a6f733ac46a0ed5efb2fe28cb48e7abea2](https://github.com/eternalsafe/wallet/tree/6d0863a6f733ac46a0ed5efb2fe28cb48e7abea2).
Its latest GitHub release is [v1](https://github.com/eternalsafe/wallet/releases/tag/v1),
published 25 February 2025, resolving to commit
`04523869313cbf26e28230d896af82553b611f1b`. The branch and released IPFS build
are different references; branch findings below do not establish released-site
behavior. No upstream code or assets were copied into Safu.

Safu's comparison baseline is `8dcf4d9be8f2061d380d81507214d0a23c41fd56`.
PR #96 at that source was deployed and live-verified on 18 October 2026;
its unified Review rail was already deployed in PR #95. Local-only publication/
reconstruction is explicitly distinguished from those deployed capabilities. Neither product's descriptions establish actual chain effects.

The [full workflow inventory and prioritized roadmap](eternal-safe-feature-inventory.md)
traces all 30 page paths, including dapp connections, custom Apps, NFTs, devices,
Settings and incomplete or inactive features. Its capability claims are limited
to reachable source; matched user-task measurements remain a qualification gate.

## Useful capabilities and concrete gaps

| Workflow                   | Eternal Safe source evidence                                                       | Safu baseline and next useful improvement                                                                                                                                                                                        |
| -------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Independent operation      | Static export, IPFS-compatible trailing routes and user-provided RPCs.             | CLI accepts independent RPCs; ordinary browser reads use Safu's Worker. Qualify a static recovery client with explicit RPC selection before claiming equivalent browser independence.                                            |
| Sharing a pending proposal | Smart Links contain encoded transaction data and collected signatures.             | Hash URLs identify context but need available evidence. Complete proposal files and verified approval-file merging already exist. Simplify handoff with one ordinary proposal-plus-approvals envelope, reusing those validators. |
| Joining approvals          | Local records merge signatures by signer for a transaction key.                    | The existing bounded file import verifies signatures/proposal/owners atomically and merges one entry per owner. Improve peer guidance and combined handoff; preserve invalid-input refusal and original bytes.                   |
| Local selector lookup      | Compressed static database, lazily downloaded by selector range.                   | Bounded online 4byte lookup validates candidate signatures against full calldata. Compare a pinned offline dictionary using the same canonical decoder and collision handling.                                                   |
| History                    | Direct RPC execution-log scan with transaction and block retrieval.                | Recent multisig/incoming imports and local publication scans have different coverage. Prioritize incremental, resumable reconstruction with explicit partial coverage and reorg handling.                                        |
| Review layout              | Expanded row has transaction details beside signers/actions; narrow layouts stack. | Deployed compact Review and its unified audit/action rail address this pattern. Measure real tasks, keyboard order and disclosure density rather than counting visible widgets.                                                  |

References: [static configuration](https://github.com/eternalsafe/wallet/blob/6d0863a6f733ac46a0ed5efb2fe28cb48e7abea2/next.config.mjs),
[sharing control](https://github.com/eternalsafe/wallet/blob/6d0863a6f733ac46a0ed5efb2fe28cb48e7abea2/src/components/transactions/TxShareLink/index.tsx),
[transaction storage](https://github.com/eternalsafe/wallet/blob/6d0863a6f733ac46a0ed5efb2fe28cb48e7abea2/src/store/addedTxsSlice.ts),
[history loader](https://github.com/eternalsafe/wallet/blob/6d0863a6f733ac46a0ed5efb2fe28cb48e7abea2/src/hooks/loadables/useLoadTxHistory.ts),
[Review layout](https://github.com/eternalsafe/wallet/blob/6d0863a6f733ac46a0ed5efb2fe28cb48e7abea2/src/components/transactions/TxDetails/styles.module.css).

Safu references: [existing approval-file validation and merge](https://github.com/paulbalaji/safu.biz/blob/8dcf4d9be8f2061d380d81507214d0a23c41fd56/apps/app/src/components/approval-files.ts),
[approval collection/export](https://github.com/paulbalaji/safu.biz/blob/8dcf4d9be8f2061d380d81507214d0a23c41fd56/apps/app/src/components/ApprovalCollection.tsx),
and [local combined recovery](browser-recovery-evidence.md). Eternal's PWA
configuration deliberately precaches nothing; static/IPFS support therefore does
not establish cold-browser availability or operation with the network completely
offline. Test unavailable coordinator, unavailable indexer, unavailable RPC and
fully offline operation as separate cases. For custom RPC flows, also check that
URLs, history, logs and referrers never disclose private provider credentials.

## Lessons worth implementing

### Simpler sharing around the existing verified merge

Eternal Safe's [serializer](https://github.com/eternalsafe/wallet/blob/6d0863a6f733ac46a0ed5efb2fe28cb48e7abea2/src/services/tx/txMagicLink.ts)
uses JSON plus URL-safe base64, including a Map representation of signatures.
The share control places this in `?tx=...`; encoding provides no secrecy.
Its storage reducer accepts a transaction key and merges the incoming signer map.
These observations concern that layer, not the complete downstream validation.

Safu already downloads complete proposals, imports up to 16 approval files/1 MiB/
256 entries, verifies them against proposal and current owners, and exports the
merged collection. The gap is a single ordinary handoff envelope and simpler peer
UX, rather than missing file sharing or signature verification. Reuse those
validators in an original, versioned proposal-plus-approvals envelope. Compare a fragment-carried payload with a downloadable file;
keep the existing short hash URL for hosted retrieval. Do not silently place full
proposal fields or signatures in ordinary URLs. Show the disclosure and size
before explicit sharing, avoid third-party previews, and clear imported payloads
from history after admission. A fragment avoids sending its contents in an HTTP
request, but page scripts, browser history and the recipient still see it.

Qualification: two independent browsers sign the same synthetic proposal, merge
their contributions in either order and export the same canonical collection.
Repeated contributions add no vote. Refuse changed chain/Safe/hash/fields,
invalid signatures, oversized or unsupported envelopes and conflicting owner
records; preserve current review on failure. Confirm removed owners remain
excluded, storage failure is visible, and no import requests a signature.
Complete the same flow with locally installed assets and an independent RPC while
the Safu coordinator and Safe Transaction Service are unavailable. This is
coordinator-independent operation; fresh authority checks still need a working RPC.

### Offline decoding with bounded assets

The inspected tree contains 18 compressed selector chunks totaling **13,839,751
bytes**, with individual chunks **757,523–771,011 bytes**. This is a repository
asset measurement, not browser transfer, decompressed memory or startup timing.
The [lookup helper](https://github.com/eternalsafe/wallet/blob/6d0863a6f733ac46a0ed5efb2fe28cb48e7abea2/src/utils/hash-lookup.ts)
fetches one matching chunk, initializes a Zstandard WASM decoder, caches decoded
text and returns the first matching signature line. The
[decoder hook](https://github.com/eternalsafe/wallet/blob/6d0863a6f733ac46a0ed5efb2fe28cb48e7abea2/src/hooks/useDecodeTx.ts)
passes that signature to ethers and manually splits parameter type strings.

Safu can retain its complete candidate sets, canonical re-encoding and structural
argument parser while making a bounded dictionary optional. First use an original
synthetic dataset with known selector collisions, tuple/array signatures,
malformed encodings and missing records. Measure compressed transfer, parser
memory, lookup time and cache growth against current remote lookup. A full public
dataset needs separate redistribution/provenance checks. Pin a content-addressed
manifest and bound each shard, decompression and cache; do not eagerly ship 14 MB.
An incomplete dictionary must never turn one surviving candidate into a unique
or verified contract interpretation.

### Independent history that stays useful under failure

The inspected history loader queries only `ExecutionSuccess`, omitting
`ExecutionFailure` in that path, from block zero through
latest, maps each returned log to block and transaction reads with `Promise.all`,
and supplies the result index as the reconstructed nonce. Its dependency includes
a polling counter; the configured interval is 15 seconds. This source path is a
useful contrast, not a measured provider incident or a conclusion about every
history source in the project.

Safu's recovery path should instead persist bounded cursors and coverage, pin
block context, verify receipts and canonical hashes, and avoid inferring nonce
from a success-log position. Exercise failed Safe executions, module execution,
multiple calls in an outer transaction, sparse ranges, missing archive data,
provider range limits and reorgs. Test partial progress after interruption,
duplicate-free restart, fixed concurrency, cancellation and exact-reference
recovery when broad discovery is unavailable. A failed page must not erase
previously usable evidence or masquerade as an empty account.

## Objective UX scorecard

Use the same original synthetic Safe and proposals in both products, with public
development keys and an owned local chain. Record exact source/build versions.
Use 390 px and 1280 px layouts, keyboard and pointer, and both supported engines.

1. Import an existing Safe and identify its next pending action.
2. Read a token transfer, a nested batch, an unknown selector and competing nonces.
3. Understand what is signed, who has approved, and what blocks execution.
4. Collect two contributions in different browser sessions without losing either.
5. Recover after reload, unavailable indexer, unavailable coordinator and a dropped
   response after broadcast acceptance.
6. Export complete evidence and reopen it against an independent RPC.

For each task record successful completion, clicks/key presses, scroll distance,
time to useful information, request/byte totals, and recovery after failure.
Measure exact-amount/address access and raw-field retention alongside compactness.
Keep normal-network and outage cases separate. Until these runs exist, workflow
advantages are hypotheses and existing tests prove Safu behavior only.

## Order of work

1. Qualify current nested decoding and compact Review changes through rollout.
2. Simplify existing verified file sharing with a combined ordinary handoff and
   qualify a static recovery escape hatch with installed assets and explicit RPC.
3. Compare bounded offline selector shards with current online evidence.
4. Qualify persistent incremental discovery and independent cold recovery.
5. Run the matched UX/failure scorecard and prioritize observed gaps.

Eternal Safe's backend-independent distribution and sharing are real design
strengths to meet. Safu's opportunity is to combine equally independent recovery
with easier routine coordination, richer byte-bound explanations and clear
execution evidence. That requires completed workflows and measurements.
