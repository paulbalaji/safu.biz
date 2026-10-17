# Safe transaction cancellation

Safu prepares an on-chain rejection from an unconsumed Queue proposal. Open the
row, then choose **Reject on-chain** in its audit log. Review shows a separate
proposal and a link back to the original.

The replacement uses the same chain, Safe and nonce, with the Safe as recipient,
zero value, empty calldata, CALL, zero gas fields and zero refund addresses. The
shared core constructor validates the original proposal and computes the new
hash. The recognizer checks every signed field; a similar-looking call does not
qualify. Existing exact replacements in the retained pending snapshot suppress
another preparation action. The snapshot can be incomplete.

Preparing or signing a rejection does not reject anything. Whichever valid
proposal executes first consumes the nonce. Every other proposal at that nonce
then becomes stale. Deleting a local proposal or signature cannot revoke a copy
held elsewhere. Target signatures bind a different hash and are never copied to
the replacement.

The normal Review and execution flow applies. Fresh inspection refuses consumed
nonces and mismatched hashes. Current owners may approve a future nonce, with the
existing warning that preceding transactions can change policy. Execution still
requires the exact current nonce, fresh ownership and sufficient valid signatures.
Leaving with an undownloaded approval retains the existing loss guard. Cancelled
or obsolete activity reads cannot admit a late Review.

Local qualification covers genuine EOA approvals, native Chromium/WebKit current
and future flows, stale and mismatched inspections, duplicate suppression,
held-read cancellation and guarded exits. The existing owned Anvil release matrix
executes the replacement against all four pinned Safe and four SafeL2 releases.
It checks contract hashes, version-specific success events, nonce advancement,
unchanged Safe/recipient balances, both competing execution orders, and future
execution after a predecessor. Direct contract calls separately refuse wrong and
insufficient signatures and stale/future tuples.

Run `pnpm app:safe-activity`, the WebKit equivalent with
`SAFU_ACTIVITY_BROWSER=webkit`, and `pnpm safe:versions` for these paths after the
normal build. Local tests do not establish protected CI, deployment, physical
wallet compatibility or a public-chain execution. See [STATE](STATE.md) for the
actual release status.
