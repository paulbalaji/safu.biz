# Safe account workspace

Safu keeps an imported account in view while moving between four destinations:

- **Overview:** native balance, imported queue summary and holdings.
- **Assets:** native and tracked tokens in one table, with contextual Send actions.
- **Transactions:** Queue and History tabs, with offline Details and explicit Review.
- **Settings:** local name, address, network, contract version, nonce and owners.

The account switcher, network, threshold snapshot and nonce remain visible. On
small screens, the four destinations use bottom navigation. New transaction opens
one chooser for sending native currency, batch payments, contract interaction or
opening an existing proposal. Receive displays the complete Safe address and a
locally generated EIP-681 QR containing the chain ID. Copy feedback waits for the
clipboard operation to succeed.

This structure follows the familiar account workflows in
[Safe's frontend](https://github.com/safe-global/safe-wallet-monorepo/tree/6d27e4e97135b4012933af5c442c15720025cb27/apps/web).
The reference was inspected from a separate unchanged local checkout. Safu's
components, styles and assets are its own; no upstream UI code or assets were
copied. Promotions, swaps and other unrelated services are outside this slice.

## Evidence and authority

Queue counts describe retained import snapshots. A missing or unsupported source
is not displayed as an empty, complete queue. Source execution claims remain
qualified, and History does not attest current account authorization. Opening
Review reconstructs the exact proposal, checks imported approval bytes and reads
current Safe state through the shared core/service path.

Changing sections does not rebuild proposals or request wallet permission. Hidden
asset and transaction panels stop their read observers. A pending imported-row
check is cancelled when its section is left, so a late response cannot navigate
back into Review. Initial finite imports retain their existing account-level
schedule and cancellation fences.

Account navigation and New transaction use the existing approval-loss confirmation
when leaving Review. Stay preserves the proposal and approval bytes; Leave clears
them explicitly. Repeated pointer clicks from the control that opened the modal
cannot activate its confirmation buttons. Keyboard activation and ordinary single
clicks remain available. Signing and submission still require separate actions.

## Verification

`SAFU_ACCOUNT_SCREENSHOTS=/tmp/safu-account-workspace pnpm app:account-workspace`
checks all four destinations at four widths in Chromium and WebKit, native dialog
focus restoration, unchanged bookmarks, zero additional reads for settled section
navigation/dialogs, and approval-loss guards for all five new destinations. Its
API responses are controlled fixtures; genuine local EOA signatures exercise the
existing review path. This is not public-chain execution or physical-wallet proof.

The existing browser suites continue to exercise real local Worker/Anvil execution,
raw fields, exact hashes, signature retention, refusal behavior and source cleanup
through the new visible navigation.
