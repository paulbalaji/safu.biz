# Current comparison and remaining screenshot evidence

This follow-up compares Safu source at
[`7b9336e`](https://github.com/paulbalaji/safu.biz/tree/7b9336e7e4bcca34466586964ee6f1fe46803ac2)
with the same pinned Safe Wallet **web-v1.103.0**, commit
[`f201c8b`](https://github.com/safe-global/safe-wallet-monorepo/tree/f201c8b220990eaa9a390a27baeb6006f37df1a8).
The upstream release page was checked again on 21 October 2026 and still marked
[web-v1.103.0 as Latest](https://github.com/safe-global/safe-wallet-monorepo/releases/tag/web-v1.103.0).
That verifies the reference release, not the deployed commit, enabled flags or
account state of `app.safe.global`.

The original chapters retain their earlier Safu baseline. This follow-up records
the current primary surfaces and a completed, finite screenshot batch. It does
not replace the original route inventory or establish complete visual, functional
or authorization parity. New screenshot evidence is original upstream Storybook
rendering with its own synthetic mocks; there are no new hosted route captures.

## Primary surface comparison at the current source

| Safe surface                                                           | Current Safu counterpart                                                                 | Remaining difference and concrete acceptance                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/welcome/accounts`, account selector and local trusted accounts       | `/`, `/manage`, `/import`, saved-account search and picker                               | Different account model. Compare populated and empty lists, names, network grouping, search/no matches and switch protection. Shared Workspace membership and its sorting rules remain separate.                                                                                                                                             |
| `/home` balance, assets, pending work and account notices              | `/safes/{chain}/{safe}`, native/token observations and three-row pending preview         | Partial. Current preview has snapshot age/coverage, nonce conflicts and gaps; the earlier chapter's missing-age description is historical. Security/recovery notices and protocol positions still need their own supported observations and UI.                                                                                              |
| `/balances` fungible assets, hidden assets and value treatment         | `/safes/{chain}/{safe}/assets`                                                           | Partial. Compare unknown, partial, dust, hidden-positive and unavailable-price states using exact balances and visible coverage; token rendering alone is insufficient.                                                                                                                                                                      |
| `/balances/nfts` and collection/item selection                         | No dedicated NFT route or holdings UI                                                    | Missing guided surface. The new upstream selected-table reference is useful for collection, token identity and selection layout; it proves no artwork loading, ownership read or transfer. A bounded holdings reader and stable identities precede transfer work.                                                                            |
| `/balances/positions`, protocol expansion and withdrawal               | No dedicated positions route                                                             | Missing guided surface. Qualify a concrete protocol reader and its unavailable/partial states before adding general discovery or withdrawal actions.                                                                                                                                                                                         |
| `/transactions/queue`, competing nonces and current pending membership | Account transaction Queue with retained source evidence                                  | Partial. Current source filters observed consumed nonces and qualified complete-head absences from the active view while preserving source/direct/export records. Refresh is sequential, selected-account and bounded; it is not an authoritative or complete hosted queue. Compare populated matching states, not only a no-results screen. |
| `/transactions/history`, incoming rows, filters and pagination         | Account History, separate recent incoming observation, source pages and URL filters      | Partial. Retained multisig and recent incoming coverage is explicit. Module history, complete account history and upstream provider effects remain separate gaps. Exercise filter Back/Forward, page continuation, source refusal and direct incoming identity.                                                                              |
| `/transactions/tx` and audit log                                       | Canonical Safe-hash detail, decoded explanation, raw fields and transaction timeline     | Partial. The new upstream audit frame has fixed synthetic Created/Signed/Waiting/Executed rows. Safu distinguishes reported approval/execution from checked signatures and checked execution; preserve that distinction when comparing compact/expanded layout, actor address access and source times.                                       |
| New transaction chooser, token send, contract call and Builder         | `/send`, `/contract`, `/batch`, `/import` under the selected account                     | Partial. Shared Review/approval is available; a generic call does not provide the dedicated spending, recovery, NFT, message, dapp or module workflows. Test exact ordered bytes and return navigation for each actual authoring consumer.                                                                                                   |
| `/address-book`, CRUD, import/export and row transfer                  | Account Contacts; browser-data JSON preview/apply elsewhere                              | Partial. Contacts currently has no row Send action or Safe CSV profile. Compare actual local mutation/refusal behavior; do not imply importing bookmarks/Contacts invites team members or imports proposals.                                                                                                                                 |
| Owner/threshold Settings and observed execution extensions             | Account Settings with guided owner changes and bounded guard/handler/module observations | Partial. Owner changes enter ordinary transaction Review. Extension observation does not enable removal or prove that an observed module is safe. Dedicated upgrade, recovery, spending-limit and proposer management remain separate guided gaps.                                                                                           |
| Apps, WalletConnect, messages and Workspace routes                     | No corresponding dedicated route families in the current router                          | Missing guided families. Pairing/session permissions, transaction request identity, message signing, shared roles, policies, invitations and billing need their own real consumers and refusal tests. Owner-wallet discovery is not a Safe-to-dapp session.                                                                                  |

Current source evidence: [route parser][safu-routes], [application consumers][safu-app],
[pending preview][safu-preview], [synchronization behavior][safu-sync],
[Contacts][safu-contacts], [timeline renderer][safu-timeline] and
[timeline evidence classification][safu-events]. The original chapters link the
matching upstream page/component implementations for every released route.
This is source inspection, not a new browser test of these Safu surfaces.

## Seven additional original upstream frames

Four isolated Chromium epochs requested seven dark-theme desktop frames. Each
used the unchanged pinned upstream build, original mocks, a deny-only loopback
proxy and an independently owned process group. No wallet was connected, provider
installed, permission granted or signing/execution action invoked. All seven PNGs
were directly inspected after capture.

| Original upstream story                                            | Row outcome                     | Evidence limits                                                                                                                                                                                        |
| ------------------------------------------------------------------ | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `features-nfts-nftgrid--with-selection`                            | Settled component reference     | Three named collection rows, token identities and first/third selected checkboxes. Generic gem icons are not NFT artwork proof; selection is original fixture state, not an observed user interaction. |
| `components-safeapps-safeappsinfomodal--all-permissions`           | Settled partial reference       | Visible permission checkboxes and Cancel/Continue; the internal list is clipped. No scroll, grant, cancellation or embedded app lifecycle proof.                                                       |
| `features-myaccounts-pinnedsafes--with-pinned-safes`               | Rejected: content deadline      | Two account rows are visible with unresolved metadata/balance placeholders, but the unchanged exact-address/pinned-control oracle did not pass. No settled or persistence credit.                      |
| `features-spaces-policycatalogue--locked`                          | Settled gate reference          | Spending-limit and proposer tiles expose their two lock icons. No unlocked policy, billing action or enforcement proof.                                                                                |
| `features-spaces-policies-spendinglimitdrawer--active-no-wallet`   | Rejected: presentation deadline | Expected disconnected-wallet copy rendered, but two unknown active animations failed passive readiness. One network logo is unavailable. No settled gate credit.                                       |
| `components-common-auditlog--side-column`                          | Settled component reference     | Created, Signed (1/2), Waiting and Executed with fixed synthetic actor/times. No provenance, real approval or execution proof.                                                                         |
| `features-spaces-policies-spendinglimitdrawer--pending-not-signed` | Rejected: presentation deadline | Pending policy and review entry rendered, but strict readiness failed; one network logo is unavailable. No review interaction or settled policy credit.                                                |

The four-frame corrected-oracle epoch failed overall because its pinned-accounts
row failed. Its three individually settled rows remain individual references;
they do not turn the epoch into a pass. The audit epoch passed. Each drawer epoch
failed. Earlier failed captures and the obsolete non-pinned-dialog story remain
failed or gated; none was replaced with a success claim.

The pending-drawer diagnostic identifies `DrawerBody_drawerFadeTop__PuTSi` and
`DrawerBody_drawerFadeBottom__V_aKL`: CSS animations with `pending=true`, authored
duration `auto`, and unresolved current/end times throughout the 1.5-second
readiness window. No animation cancellation, CSS patch, ignore rule, sleep or
timeout increase was applied. This explains the refusal without establishing a
replacement acceptance rule.

The four epochs made 350 local/refused browser requests and served 70,484,295
bytes in aggregate; each stayed under its separate 512-request and 64 MiB limits.
Seven PNGs totalled 289,117 bytes. All four process groups terminated naturally
and were confirmed gone, with no cleanup escalation or cleanup failure. Original
source, build and tool snapshots matched before and after each epoch. The browser
capture helper remained bounded to 90 seconds, with 120-second outer work and
five-second termination/reaping limits. Reports retain proxy-refusal controls and
zero external requests continued by the route handler. These are local evidence
budgets, not production provider-cost measurements.

Images, GPL upstream fixtures and private receipts remain outside this MIT
repository. The unchanged private v12 atlas has 501 PNGs; the separate v13
supplement adds these seven, including all three rejected diagnostic frames.
Artifact count is not coverage or passing-test count.

## Remaining evidence inventory

The additional frames close **zero full routes and zero full workflows**. They
map to workflow cards that already had references, so the frozen availability
counts remain unchanged:

| Inventory                                                       | Any screenshot reference | Meaningful or partial state reference | No screenshot reference |
| --------------------------------------------------------------- | -----------------------: | ------------------------------------: | ----------------------: |
| 68 page cards: 66 released files plus two development additions |                       42 |                                    29 |                      26 |
| 67 workflow cards                                               |                       54 |                                    49 |                      13 |

Thus 39 page cards and 18 workflow cards still lack a meaningful or partial state
reference. Gates, errors, loaders and rejected frames never establish settled
requested content. A related component reference also does not prove its full
route or state sequence.

The 26 page cards with no reference are:

| Kind                         | Exact files/routes                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Internal shell, two files    | `_app.tsx`, `_document.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Released direct routes, 22   | `/addOwner`, `/apps/bookmarked`, `/apps/open`, `/cookie`, `/dashboard/new`, `/hypernative/oauth-callback`, `/settings`, `/share/safe-app`, `/spaces/activity`, `/spaces/create-space`, `/spaces/plans`, `/spaces/policies`, `/spaces/security`, `/spaces/settings/about`, `/spaces/settings/account`, `/spaces/settings`, `/transactions`, `/welcome/create-space`, `/welcome`, `/welcome/invite-members`, `/welcome/select-safes`, `/welcome/survey` |
| Development only, two routes | `/spaces/settings/experimental`, `/spaces/transactions`                                                                                                                                                                                                                                                                                                                                                                                               |

An internal shell needs integration evidence; a redirect needs its actual target
and preserved context. Neither is an ordinary content-page screenshot. Workspace
and OAuth gates need their intended session/feature state and must not be bypassed
or replaced by an unrelated public page.

The 13 workflow cards with no screenshot reference remain:

| Card | Missing reference                                                  |
| ---- | ------------------------------------------------------------------ |
| W08  | External dapp / Safe Apps request into Review and request identity |
| W10  | Onchain message signing                                            |
| W17  | Propose/share, another browser confirms, then discover             |
| W19  | Onchain rejection / cancellation                                   |
| W20  | Replacement with another selected-nonce transaction                |
| W21  | Offchain proposal deletion and eligibility/confirmation            |
| W23  | Draft/queued simulation, risk and effects                          |
| W25  | Pending EOA speed-up / replacement eligibility                     |
| W28  | History transfer to Send again                                     |
| W30  | Proposer-only submission / unsigned-owner review                   |
| W31  | Role/module execution and outcome lookup                           |
| W36  | Proposer add/edit/delete and pending delegation                    |
| W41  | Workspace invitations and roles                                    |

The next useful visual milestone is a matched, populated primary Queue/History
and expanded-detail comparison at desktop and narrow widths, including current
nonce competitors, exact values, unknown evidence and Back/focus behavior. Keep
source-only product gaps, synthetic rendering, hosted read-only navigation,
wallet/device proof and public transaction outcomes as distinct gates. The
unfinished original state inventory remains the acceptance checklist; four
settled component/gate frames do not replace it.

[safu-routes]: https://github.com/paulbalaji/safu.biz/blob/7b9336e7e4bcca34466586964ee6f1fe46803ac2/apps/app/src/account-routes.ts
[safu-app]: https://github.com/paulbalaji/safu.biz/blob/7b9336e7e4bcca34466586964ee6f1fe46803ac2/apps/app/src/App.tsx
[safu-preview]: https://github.com/paulbalaji/safu.biz/blob/7b9336e7e4bcca34466586964ee6f1fe46803ac2/apps/app/src/components/OverviewPending.tsx
[safu-sync]: ../visible-queue-refresh.md
[safu-contacts]: https://github.com/paulbalaji/safu.biz/blob/7b9336e7e4bcca34466586964ee6f1fe46803ac2/apps/app/src/components/Contacts.tsx
[safu-timeline]: https://github.com/paulbalaji/safu.biz/blob/7b9336e7e4bcca34466586964ee6f1fe46803ac2/apps/app/src/components/TransactionTimeline.tsx
[safu-events]: https://github.com/paulbalaji/safu.biz/blob/7b9336e7e4bcca34466586964ee6f1fe46803ac2/apps/app/src/transaction-timeline.ts
