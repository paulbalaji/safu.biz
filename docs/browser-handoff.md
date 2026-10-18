# Exchanging a transaction between owners

Use **Open transaction** on Home or beside Send to review a Safu proposal file or
a `safu.proposal-approvals.v1` handoff. The file identifies its Safe and network.
Safu validates the complete proposal,
recomputes its hash and reads current account state before offering approval.
File selection and parsing happen in the browser. Choosing Review sends the
validated proposal to Safu's read service for account and hash inspection; its
contract calls go to the configured RPC provider. Wallet connection and approval
are explicit actions. Import leaves Safe bookmarks unchanged. Paste JSON remains
available as a secondary option.
This accepts Safu's canonical format, not another application's transaction JSON.

The owner preparing a transaction can download its proposal from review. Another
owner opens that file, checks all signed fields and the Safe transaction hash,
explicitly connects and approves, then downloads an approval file. The first
owner imports that approval into the same transaction review. **Download transaction**
puts the complete proposal and the approvals checked for the displayed owner
snapshot in one deterministic file, so the next owner can use the same **Open
transaction** path. The same file can also be added to the approval-file collector
for an already open copy of that exact proposal, allowing independently exchanged
handoffs to merge locally. Proposal-only and approvals-only files remain available
for existing CLI and browser flows. There is no invitation service, shared pending
inbox or automatic exchange.

The handoff is strict JSON, holds one complete canonical proposal and 1–256
unique-owner approvals, and uses the same 1 MiB transaction-file limit. Safu
recomputes the proposal hash, performs a fresh account inspection, and verifies
every signature against that exact current owner set before admitting either the
proposal or its collection. A consumed nonce, removed owner, duplicate/conflicting
entry, changed proposal/hash, oversized file or cancelled check refuses the whole
handoff. If the complete file is canonical and the fresh account check matches,
but its approvals cannot be admitted, **Open proposal without approvals** offers
an explicit recovery path. It runs another fresh check and imports no approvals
from the file. A consumed proposal opens read-only; signing and execution remain
unavailable. Editing, replacing or cancelling the input removes the recovery
action. Invalid files and unavailable or mismatched account checks do not offer
this path. Approval-file collection additionally requires the handoff's complete
canonical proposal and hash to match the proposal already open before any signature
is counted. The file preserves the complete proposal fields and signature bytes;
JSON whitespace and input order are canonicalized. Downloading, opening or merging
it does not connect a wallet, approve, simulate, submit or establish execution.

Imported EOA approvals may use typed signatures (`v=27/28`) or Safe's personal-sign
encoding (`v=31/32`) over the raw Safe hash. Safu verifies the correct digest and
preserves the original bytes, including in mixed collections. Safu's own approval
action still requests EIP-712 only; importing another format does not enable a
wallet fallback or broaden the separate onchain signature publisher.

## Reading the checklist

Current owner rows use the account snapshot displayed in review. **Approval
collected** means that owner's verified signature is present in this tab's
collection. **Not collected here** says nothing about signatures held elsewhere.
The connected-wallet marker identifies the current connection independently
from each signature's actual owner. A connected payer is not an owner approval.

Retained signatures from addresses outside the snapshot's owners are excluded
and shown separately. When account state is unavailable, current membership and
threshold are unknown; saved signatures are not presented as a current quorum.
A stale nonce remains explicit even if enough current-owner signatures exist.
Large owner lists start collapsed and have a keyboard-accessible scroll region.

Approvals are held only in the open review. Download them before navigating away
or reloading. Changing the Safe, proposal or account snapshot invalidates pending
file work. A valid accepted submission reference has a separate recovery path;
opening a file or leaving review does not turn a failed/unknown submission into
permission to retry it.

Choosing a different saved Safe, through the desktop sidebar or mobile picker,
asks before discarding approvals not marked downloaded. Stay, Close and Escape
preserve the collection. Choosing the current Safe preserves the review without
account reads. Confirmation rechecks that the target is still saved. Download
markers record browser requests; check the file was saved before leaving.

Review Back/Edit and the sidebar's Your Safes, Import and Manage actions also ask
before clearing approvals not marked downloaded. Stay or Escape keeps the exact
review and returns focus to the action you used. Leaving explicitly clears the
collection and follows that action's existing destination; accepted submission
references remain separate. A wallet/context change dismisses an obsolete exit
choice. Ordinary links, reloading and closing the browser remain outside this
confirmation, so download any approvals you need before using them.

The mobile picker searches saved names, networks, chain IDs and full addresses
locally. Search and Clear do not read accounts or change the selection. Results
follow renamed or removed bookmarks; selecting a result uses the same account
and approval-loss checks.

Approval, quorum simulation, wallet submission and outcome verification remain
separate actions. Neither the checklist nor an imported file grants authority
or establishes execution, effects or finality. See [browser execution](browser-execution.md)
for those checks and [transaction explanations](transaction-decoding.md) for
optional display evidence.

## Verification boundaries

Component tests cover current, excluded and unknown ownership; stale snapshots;
actual signature attribution after a wallet change; and the bounded large-list
presentation. The owned Anvil/browser fixture exercises portable handoff between
independent browser contexts using public development keys and the existing
local Worker. It does not establish a physical-wallet, public-chain, hosted
coordination or deployed-production acceptance result.
