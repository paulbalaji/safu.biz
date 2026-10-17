# Safe account workspace

Home keeps compact saved-Safe selectors above an inbox of locally imported
pending observations. The inbox joins only currently saved chain/address scopes,
preserves same-nonce alternatives and links to exact transactions. Search and
12-row paging use existing snapshots, adding no source, wallet or RPC requests.
Coverage and import dates remain explicit; pending observations do not establish
current ownership, approval quorum or executability.

Only visible rows receive summaries, with a 4 KiB call / 16 KiB page display
budget. Larger calls say **Open to analyze** and retain their complete bytes for
the canonical destination. Clicking rechecks current browser storage before
navigation, including same-hash replacements and generation changes. These display
limits do not change proposal, decoder, signing or execution limits.

Safu keeps an imported account in view while moving between five destinations:

- **Overview:** estimated USD holdings, ranked top assets, Send/Receive and decoded pending transactions.
- **Assets:** native, tracked and discovered tokens in one compact table, with contextual Send actions.
- **Transactions:** Queue and History tabs, with offline Details and explicit Review.
- **Contacts:** local names for recipients, owners and contracts, shared by Safes on the same chain.
- **Settings:** local name, address, network, contract version, nonce, owners and
  [guided owner/threshold transactions](safe-governance.md).

The account switcher, network, threshold snapshot and nonce remain visible. On
small screens, the five destinations use bottom navigation. Compact account
context keeps New transaction beside the full Safe name, with network, address,
threshold snapshot and nonce on the following row. Long names and warnings keep
their content rather than being clipped to a fixed height. New transaction opens
one chooser for sending native currency, batch payments, contract interaction or
opening an existing proposal. Receive displays the complete Safe address and a
locally generated EIP-681 QR containing the chain ID. Copy feedback waits for the
clipboard operation to succeed and does not move page content. Send can select native
currency or currently observed tokens; changing the asset preserves the recipient
but clears amount and calldata. Explicit preparation errors reveal the nearby
Review action above fixed mobile navigation without moving focus.

Dialogs close on a backdrop click, Escape or their close control. Dismissing a
review-exit confirmation stays in the review and keeps its approvals. Clicks in
dialog padding and drags across the boundary do not dismiss it. Wallet artwork is
bundled locally; announced names and logos do not authenticate extensions.

Transaction chevrons expand evidence inline without leaving the queue or history.
Nonce links open the transaction URL, and modified clicks on the chevron retain
native link behavior. Exact asset units, precision and observation blocks sit in
an additional Onchain details disclosure.

Queue rows show source-reported submission ages without changing nonce order or
merging competing proposals. One visible minute clock updates ages and pauses
while hidden or inactive; returning catches up. History groups source-reported
execution dates by local calendar day, newest first. Future and unavailable dates
have separate groups; a missing execution date never uses the submission date.
Exact source timestamps and local timezones remain in Source details. Dates
establish neither checked execution nor current pending status. Date grouping
does not appear on an individual transaction route or the embedded list.

Overview's pending preview also shows compact source ages beside imported
approval candidates. Unknown dates are omitted from this small preview; future
dates stay explicit, and the exact source timestamp is available on the time
label and transaction page. Overview and Transactions share the same display
clock, which pauses when hidden and performs no network reads. Existing asset
refresh on foreground return is separate from that clock.

Where Alchemy has a recent quote, holdings show an indicative USD value below
the balance. Token prices match the chain and full contract address; native
prices use a fixed mainnet currency mapping. Missing, ambiguous, future or stale
quotes leave the fiat value absent. Testnet currencies do not inherit mainnet
prices. Quotes expire after 15 minutes and never authorize signing or execution.
Pricing uses the existing server-side secret, bounded request admission, a short
cache and strict response limits; the browser receives no provider credential.

Overview reuses those observations to sum indicative USD holdings with integer
arithmetic. Missing prices or balances make coverage explicitly partial; missing
data never becomes zero. Native and token assets share the ranked preview: five
on desktop, three on mobile, with the full list on Assets. Pending previews show
canonical transaction links, observed nonce position and source-qualified approval
candidates. Review still checks current ownership and execution conditions. Mobile
places pending work immediately after the portfolio, before the asset list.
Moving between Overview and Assets preserves the same read and quote owners.
Overview pending previews also carry structured recipient, approval, operator or
root-target context from canonical analysis. Saved contact names match both chain
and full address and retain a visible Saved marker; full addresses, names and
existing qualifications remain available through the compact identity. Delegatecall
previews identify the root code target. Unresolved and administrative calls keep
the root target; this context adds no provider request or execution claim.
A conditional compact note distinguishes competing hashes at the same nonce
from sequential work and identifies the first gap in the imported pending queue.
History observations do not fill that queue; this is partial source context,
not a claim about current execution readiness. Three visible summaries and the
existing request budget remain unchanged.
Overview and Queue also share a bounded source-evidence budget for unresolved
root calls. Each interpretation is rebound to the full calldata; Review can reuse
recent packets, and unique complete matches show named arguments immediately.
Source evidence stays separate from current ownership, quorum and execution.

## Account and transaction URLs

Account addresses always include the decimal chain ID:

| View                               | Path                                                          |
| ---------------------------------- | ------------------------------------------------------------- |
| Overview                           | `/safes/{chainId}/{safe}`                                     |
| Assets                             | `/safes/{chainId}/{safe}/assets`                              |
| Queue                              | `/safes/{chainId}/{safe}/transactions/queue`                  |
| History                            | `/safes/{chainId}/{safe}/transactions/history`                |
| Transaction                        | `/safes/{chainId}/{safe}/transactions/{safeTxHash}`           |
| Imported owner approval candidates | Transaction path plus `#approval-{owner}`                     |
| Settings                           | `/safes/{chainId}/{safe}/settings`                            |
| Composition                        | Account path plus `/send`, `/batch`, `/contract` or `/import` |

`/` lists saved accounts, `/import` imports an account, `/manage` edits local
bookmarks and `/open` opens a transaction file. Account and transaction links are
native hyperlinks. Direct loads, reloads and native Back/Forward restore their
context; Back/Forward asks before discarding approvals not marked downloaded.
Reloading or leaving the document uses the browser's unload warning for those
approvals. A same-page keyboard skip link preserves the open review.

Manual account import stays on its populated form after a refused or cancelled
read. The app navigates only after a matching Safe response has been validated.
Retrying an unavailable account preserves the requested transaction, approval,
settings or composition URL.

Viewing an unsaved Safe by URL reads it without saving a bookmark or connecting a
wallet. A transaction link locates evidence already retained/imported for that
chain and Safe. Missing evidence has an explicit unavailable state; the app does
not reconstruct a full proposal or signature from a hash alone. Cross-browser
retrieval needs the durable evidence milestone in the [parity plan](safe-ui-parity.md).
Approval fragments identify a claimed owner within that transaction. Duplicate
owner claims share one panel preserving all candidate bytes; they do not imply a
verified signature or extra vote. No URL or history entry contains proposal fields,
calldata, signatures, aliases, API credentials or private browser state.

Queue rows interpret canonical standard calldata locally, show readable amounts
when scoped token observations exist, and retain ambiguity and exact raw fields in
Details. Nonces sort numerically, retaining competing proposals. Next/Queued/Older
nonce compares with the displayed account snapshot; Review still checks fresh
state. Custom ABI names, target labels and complete simulation effects remain
separate gaps in the parity plan.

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

## Local contacts

Contacts are advisory browser-local names, separate from saved Safe aliases. A
contact name never verifies an address, owner or transaction. Complete addresses
remain available in expanded/direct review. Composer search inserts an address
through the existing draft-edit path; manual entry remains available.

Storage is versioned and bounded to 64 contacts per chain, 128 total and 64 KiB.
Normal edits and Retry reconcile fresh stored records with session changes,
preserving unrelated peer changes and refusing conflicts. Unreadable bytes remain
untouched until explicit Reset. A write failure retains a session-only list with
a warning. localStorage does not provide atomic cross-tab transactions.

## Verification

`SAFU_ACCOUNT_ROUTES_REPORT=/tmp/safu-account-routes.json pnpm app:account-routes`
exercises real native URLs, reloads, new tabs, approval-loss Back/Forward guards,
account-read cancellation, catalog failure, asset switching and exact token/native
proposal fields. Set `SAFU_ACCOUNT_ROUTES_BROWSER=webkit` for WebKit. The fixture
makes no wallet or external request. The regular Depot check selects each engine explicitly, so both run once.

`SAFU_ACCOUNT_SCREENSHOTS=/tmp/safu-account-workspace pnpm app:account-workspace`
checks all five destinations at four widths in Chromium and WebKit, native dialog
focus restoration, unchanged bookmarks, zero additional reads for settled section
navigation/dialogs, and approval-loss guards for all five new destinations. Its
API responses are controlled fixtures; genuine local EOA signatures exercise the
existing review path. This is not public-chain execution or physical-wallet proof.

The existing browser suites continue to exercise real local Worker/Anvil execution,
raw fields, exact hashes, signature retention, refusal behavior and source cleanup
through the new visible navigation.

`SAFU_CONTACTS_REPORT=/tmp/safu-contacts pnpm app:contacts` exercises all current
composer pickers, local CRUD/search, labels and exact expanded addresses, unchanged
proposal hashes, recovery conflicts and focus restoration in Chromium and WebKit
at 1280/390/320px. Contacts operations add no API or wallet calls; selecting a token
contract retains the existing bounded token-metadata read.
