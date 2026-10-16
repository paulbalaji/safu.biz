# Local EOA approval recovery

A complete proposal can be published once, with its EOA signatures published in
separate transactions as owners sign. A fresh CLI process can reconstruct the
proposal and signatures from explicit receipt references. The existing execution
command still checks current Safe authority and simulates before submission.

This is a local prototype. The [browser can open retained combined evidence](browser-recovery-evidence.md),
with offline history separate from its fresh account check. No publisher is deployed
publicly, no browser or service publishing path exists, and explicit references do not provide a pending
inbox, complete history, archival retention, or a finality policy.

## Data and authority

The existing [full proposal envelope](proposal-publication.md) is unchanged.
The original MIT `contracts/src/EoaSignaturePublisher.sol` adds:

```solidity
function publishV1(address safe, bytes32 claimedSafeTxHash,
                   address claimedOwner, bytes calldata signature) external;
event EoaSignaturePublishedV1(address indexed safe, bytes32 indexed claimedSafeTxHash,
                             address indexed claimedOwner, bytes signature);
```

It checks nonzero Safe/claimed-owner addresses and exactly 65 signature bytes.
It deliberately accepts false claims and duplicates. It has no storage writes,
external calls, payable function, owner/module authority, admin, proxy, or upgrade
path. Any account can pay to relay bytes; the payer does not endorse the proposal.
It never calls Safe's native `approveHash` or changes its approval flags.

Clients reconstruct the entire proposal, recompute its domain and all ten signed
fields, verify the exact event encoding and recover the actual EOA signer. Only
canonical low-s EIP-712 signatures with `v=27/28` are supported. Compact signatures,
native approvals, ERC-1271, passkeys and other signing methods remain separate.

Historical signature validity is distinct from current owner membership. Removed
owners' genuine signatures and stale/future proposals remain recoverable. Online
results separately report a fresh Safe hash/owner/threshold/nonce observation and
each signature's `currentOwner`. They do not promise later execution readiness.
Offline results have `historyStatus` and `currentStateStatus` set to
`unverified-offline`, with no current membership or inspection assertion.

## CLI workflow

Build the CLI and run the owned local-chain fixture:

```sh
pnpm approval:demo
```

With an independently running local Anvil and locally deployed publishers:

```sh
# owner-signature.json is an existing CLI array with exactly one signature.
pnpm safu approval-publication-publish --proposal proposal.json \
  --signature owner-signature.json --publisher <signature-publisher> \
  --rpc-url http://127.0.0.1:8545
pnpm safu approval-publication-import --references references.json \
  --rpc-url http://127.0.0.1:8545 --out recovered-signatures.json
pnpm safu approval-publication-recover --evidence evidence.json \
  --out offline-signatures.json
```

The reference manifest is a strict object:

```json
{
  "proposal": {
    "chainId": 31337,
    "publisher": "<full-proposal publisher address>",
    "transactionHash": "<full-proposal publication transaction hash>",
    "logIndex": 0
  },
  "approvals": [
    {
      "chainId": 31337,
      "publisher": "<signature publisher address>",
      "transactionHash": "<signature publication transaction hash>",
      "logIndex": 0
    }
  ]
}
```

Replace placeholders with checksummed addresses and full 32-byte hashes. These
references are portable data, not trusted authority. Save them independently of
the original coordinator. Each selected log index is exact; wrapper transactions
need no calldata tracing. Duplicate owner signatures are rejected rather than
counted twice.

Import/recover return the canonical `proposal`, signatures and combined `evidence`
on stdout. Save the `proposal` object as the existing execution input and retain
the `evidence` object for later offline recovery. `--out` exclusively creates the
ordinary CLI signature array with mode 0600 and refuses to overwrite a file.
Do not pass the entire stdout result as a proposal or evidence file.

Only the publication command reads `SAFU_PRIVATE_KEY`, after checking a loopback
HTTP root URL, chain 31337 and Anvil identity. It signs one outer transaction
containing an already signed approval; it never creates a Safe signature. It uses
zero value and bounded gas, sends once, reports the accepted hash before waiting,
and never automatically resubmits. An ambiguous send or receipt timeout requires
inspection before a manual retry. Only use public development keys locally.

## Bounded recovery

The SDK accepts up to 256 selected signature logs in at most 32 distinct approval
receipts, plus the full-proposal receipt. Receipt reads are deduplicated. Every
provided log's inclusion context is checked, with at most 256 logs and 1 MiB log
data per receipt, 3 MiB aggregate log data and 1 MiB normalized combined evidence.
These independent limits can reject a large wrapper before the count limits.

Online recovery verifies chain, successful receipts, emitters, canonical topics
and data, transaction/block identities, signature binding and the fresh Safe
oracle. It rechecks every publication height after the complete import and Safe
observation. `rpc-consistent` is consistency with that RPC, not a receipt proof,
consensus verification, finality guarantee or runtime attestation of a publisher.
The caller must supply the intended publisher addresses.

CLI files are regular UTF-8 JSON files capped at 1 MiB, including actual streamed
reads. RPC responses have declared and streamed 3 MiB caps, no redirects, CCIP or
transport retries, and ten-second request timeouts under one thirty-second
operation signal. The CLI yields between signature recoveries so cancellation
can stop subsequent cryptography and queued RPC phases. Injected SDK clients
must provide their own response/deadline bounds and optional macrotask yield.
Provider errors across the CLI use fixed output text so reflected RPC URLs or
credentials are not copied into the terminal. Accepted hashes remain available
on stderr if a later request fails.

Retained receipt bytes permit offline reconstruction even after the original
files disappear. They do not prove canonical history; pruned logs require an
independent retained copy. A published executable quorum may be usable by another
executor. Hiding a record does not revoke a genuine signature.

## Local acceptance evidence

The isolated fixture uses official pinned Safe 1.5.0 singleton/proxy bytecode,
three public development owners, threshold two, and an unrelated payer. Actual
CLI signing and separate publication transactions precede deletion of the
original proposal/signature files. A fresh process reconstructs the full proposal
and quorum solely from the reference manifest and RPC receipts; the unchanged
execution command consumes the nonce and produces the matching Safe event and
recipient balance effect. Publication itself changes no Safe owners, threshold,
nonce, balance, or native approval flags.

A second case publishes genuine future-nonce signatures, then removes one owner
through a separate authorized transaction. Recovery retains that historical
signature. Execution refuses the removed owner while the proposal nonce matches,
without a submission or recipient effect. After Anvil stops, fresh offline CLI
processes recover both collections without claiming current authority.

Initial measured receipt gas on owned Anvil 1.5.0 with Osaka rules:

| Operation                         | Gas used |
| --------------------------------- | -------: |
| Full proposal, empty inner data   |   33,978 |
| First separate 65-byte signature  |   27,890 |
| Second separate 65-byte signature |   27,830 |
| Existing Safe execution, 2 owners |   82,354 |

These are exact local fixture inputs, including outer transaction costs; signature
bytes affect calldata gas. They are not public-network fee estimates, native
`approveHash` costs, L2 data fees or a contract audit. Set `SAFU_APPROVAL_REPORT`
to an absolute path outside the repository to retain source hashes, receipt
references, transactions and combined evidence. Owned processes and temporary
files are removed after the run. The older eight-release proposal publication
fixture remains separate and unchanged.
