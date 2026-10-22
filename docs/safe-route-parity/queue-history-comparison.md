# Queue, History and expanded transaction hierarchy

This 22 October 2026 read-only audit compares Safu baseline
[`e757f66`](https://github.com/paulbalaji/safu.biz/tree/e757f66ed8cddfb1d6af89add05493427ea7be4a)
with the supplied Safe/Safu Queue screenshots and existing genuine Safe references.
Upstream source references remain pinned to Safe Wallet `web-v1.103.0`,
[`f201c8b`](https://github.com/safe-global/safe-wallet-monorepo/tree/f201c8b220990eaa9a390a27baeb6006f37df1a8).
The original findings below describe that baseline. The follow-up qualification
records actual locally built Safu behavior, separately from upstream reference
coverage. It supplies no hosted wallet, signing or execution proof. The earlier
[route inventory](transactions.md) and
[remaining evidence inventory](current-comparison.md#remaining-evidence-inventory)
remain open.

## Findings

1. **Routine metadata competes with the primary action in collapsed rows.** The
   supplied Safu contract row displays `claimRewards`, its full argument-type
   signature, a separate target line and an approval-candidate line. The Safe row
   separates the contract identity and short method into horizontal cells, beside
   age, compact confirmation status and its action. Safu's transfer similarly
   repeats decoded recipient and approval metadata below its title. Reduce the
   initial row to transaction identity and payload; put the full signature,
   decoded address roles and source explanation in expanded Details/Source.
2. **This is a layout decision in the current source.** Safu explicitly places
   the target in grid row two and candidate text in row three; the full signature
   is a block inside the target cell. A better label alone will not remove the
   extra lines. The current zero-value contract-call row has no separate amount
   payload, so its short method can occupy that space instead of repeating above
   the full signature. [Current renderer][safu-list]; [current layout][safu-css].
3. **Compact status must retain its actual evidence meaning.** Safe displays
   submitted/required confirmations from its transaction execution-info model.
   Safu's list currently displays `approvalCandidates.length`, not verified unique
   current owners. Keep a compact, visibly qualified candidate count and the
   `Review` action. Neither a ratio/checkmark nor an `Execute` label follows from
   the imported candidate count. History must retain reported-outcome wording;
   source success is not locally checked execution.
   The supplied nonce-11 rows also differ in evidence: Safe shows `2/2`, while
   Safu shows one approval candidate. This is not a matched status or quorum.
4. **Expanded hierarchy already has a useful shared shape.** Safe keeps the
   summary header, then presents transfer/call intent on the left and audit,
   status and actions on the right. Safu already has an intent area, raw
   transaction-data disclosure and audit rail. Improve the collapsed header
   first, preserving exact values, named decoded argument roles, raw data and
   reported-versus-checked evidence. Replacing the expanded surface wholesale is
   unnecessary for this finding. [Current Details][safu-details].
5. **Narrow layouts need deliberate priorities.** Genuine Safe 390 px Queue
   references omit age and redundant type text from the compact header; History
   wraps time/outcome below. Desktop one-line alignment is not a requirement to
   force every field onto a phone line. Keep amount and actionable controls
   legible without turning them into clipped fragments or shrinking touch targets.

## What the screenshots actually establish

All references below were directly viewed for this audit. Original images and
their private provenance records stay outside this MIT repository. No upstream
implementation, image or asset is incorporated into first-party code.

| Evidence                                                                           | Observed structure                                                                                                                                                                | Matching limits                                                                                                                                                                                                                                                    |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Supplied Safu Queue image, 1164 × 756 px; supplied Safe Queue image, 1163 × 685 px | Same visible account, nonces 10/11, transfer symbol/amount, `claimRewards` call and relative ages. Safe has compact horizontal rows; Safu stacks routine decoding/candidate text. | Content-level comparison. Full Safe hashes, calldata, capture time, runtime commit, browser viewport and signing authority are not established by these images. Different image heights and the one-pixel width difference preclude a controlled pixel comparison. |
| Existing hosted Safe desktop Queue, 1280 × 1000 px, transfer expanded              | Compact header stays above exact transfer quantity/recipient and a separate audit rail. The second queued contract row remains compact.                                           | Read-only public-account capture from 21 October; disconnected wallet. No Confirm/Execute action or exact hosted-source attestation.                                                                                                                               |
| Existing supplied Safe expanded contract image                                     | Short `claimRewards`/target header; expanded recipient address, token address and data-bytes arguments; audit shows reported signer sequence and waiting state.                   | Static user reference with unknown capture provenance. The bytes argument is visibly clamped behind Show more; full argument visibility is not proven.                                                                                                             |
| Existing hosted Safe desktop History, 1280 × 1000 px                               | Date-group headings; action/amount or target/method, clock time and outcome on compact rows. No Queue approval action.                                                            | The Export onboarding popover obscures the first row's right side. Later rows supply the visible status comparison; this is not clean unobstructed first-row coverage.                                                                                             |
| Existing original Safe Storybook Queue, 1280 × 1000 px                             | Mixed governance, token and native-transfer rows share consistent payload/status/action columns.                                                                                  | Synthetic mocks, retained diagnostics and unavailable chain imagery. Not a hosted matching transaction or production acceptance.                                                                                                                                   |
| Existing original Safe Storybook transaction detail, 1280 × 1000 px                | Transfer summary header, intent/recipient area and audit/action rail.                                                                                                             | Synthetic account/transaction, source diagnostics retained; no Confirm/Execute interaction.                                                                                                                                                                        |
| Existing original Safe Storybook History, 1280 × 1000 px                           | Mixed token/native/governance/incoming rows demonstrate common alignment and date grouping.                                                                                       | Its original multi-state capture epoch failed and diagnostic census overflowed; this frame remains a partial reference. An Export popover obscures content.                                                                                                        |
| Existing hosted Safe 390 px Queue and History                                      | Queue preserves a compact action/amount header and stacks expanded content/audit. History moves time and outcome onto following lines.                                            | Dark theme/read-only state; no matching current Safu narrow frame, light theme, raw-data interaction or device proof is inferred.                                                                                                                                  |

The private comparison index preserves these two supplied images and nine
existing upstream images with original hashes and caveats. Reusing an image does
not create a new reference or close its route/workflow. The frozen audit still
has **26 page cards and 13 workflow cards without screenshot references**. Their
absence is distinct from the incomplete states on cards that already have an image.

## Recommended hierarchy

The upstream [summary renderer][safe-summary], [payload renderer][safe-info] and
[responsive layout][safe-css] support the following independent Safu design.
Reuse Safu's existing types, interpretation and disclosure behavior; no Safe
component or styling code needs to be copied.

| Surface                 | Primary content                                                                                                                        | Secondary or expanded content                                                                                 | Must remain visible or accessible                                                                                                                                                                                                    |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Collapsed transfer      | Nonce, transfer action/direction, one amount with symbol, source age, compact candidate status, Review and disclosure                  | Decoded recipient/contract addresses, exact base units, full hash, signature candidates and source qualifiers | Correct asset association, exact quantity through deliberate expansion, actual nonce position, qualified candidate count and any active refusal/warning. A decoded recipient must never be relabelled as the signed contract target. |
| Collapsed contract call | Nonce, target identity or honest address fallback, short method/payload, source age, qualified candidate status, Review and disclosure | Full canonical/candidate method signature, named arguments, raw selector/calldata and explanation provenance  | Method evidence must not become asserted intent when decoding is ambiguous or unavailable. A nonzero native value must remain visible beside the call; never replace it with a method name.                                          |
| Collapsed History       | Same identity/payload alignment, clock time and compact reported outcome within existing date groups                                   | Exact source time, transaction/source identity, detailed reported outcome and optional qualified Send again   | No approval CTA on executed-history rows. Preserve incoming-versus-multisig typing, failed/unknown outcome and observed-history coverage.                                                                                            |
| Expanded transfer/call  | Retained summary header; exact intent/recipient or named call arguments; audit and relevant action beside it at wide widths            | Full transaction data and source evidence in explicit disclosures                                             | Fresh Review boundary, exact original signed fields, actor address access, all audit events, selected-owner deep link and multiple independently open rows.                                                                          |
| Narrow row              | Nonce, unmistakable payload, status and reachable action/disclosure                                                                    | Deliberately wrapped secondary time/identity, followed by existing expanded evidence                          | No clipped amount or horizontal document overflow; retain accessible type names and 44 px controls. Do not rely on hover-only tooltips for evidence meaning or exact data.                                                           |

Routine decoding details may leave the collapsed scan row while remaining in
Details. Operational failures, delegatecall/risk distinctions, source-date
unknown/future states and Review errors must not disappear merely to achieve a
uniform row height. Long labels and unavailable metadata need their own fallback
layout, not a success-looking empty cell.

Keep the current information architecture: Queue pending/candidate semantics,
History reported outcomes, explicit Source evidence, existing Details navigation,
and a separate fresh Review action. No new RPC lookup, polling cadence, owner
verification, signing shortcut or source-store mutation is required to fix the
visual hierarchy. Whether a later action can say Approve/Execute is a separate
qualified behavior change.

## First verification milestone

Qualify the same populated transaction set before and after the hierarchy change:
collapsed Queue, collapsed History, expanded transfer and expanded custom call at
desktop and narrow widths. Include a nonce competitor, nonzero-value call,
unavailable decoding/token units, long label/address, zero or multiple candidates,
unknown/future source time and a reported failure. Compare the exact retained
transaction hashes, targets, values, calldata and candidate bytes, not only titles.

Use existing synthetic App fixtures for a controlled before/after comparison;
record their exact source/build, viewport, engine, theme and request budget. A
Safe image of a different transaction can establish layout precedent but cannot
establish equal fields or outcomes. Preserve failures and qualifying labels.
Check keyboard expansion/collapse, multiple open rows, Review error/cancel,
native Back/Forward, focus return, exact-value access and source availability.
Screenshot count alone does not pass these interactions.

## Built-App follow-up

The final local activity campaign passed against
[`fd2c9d8`](https://github.com/paulbalaji/safu.biz/tree/fd2c9d8e41b1a7985b0f0bdb2621ec45c8a89ea7)
(tree `88d6e62ad83a8094d4d4f9c742b2d3c757f8b001`). It used the actual built App,
Playwright 1.63.0 Chromium, dark theme and synthetic source records with genuine
local EOA signatures. No wallet, remote service or EVM write participated.

Collapsed Queue, collapsed History and two independently expanded transfers were
captured at 1164, 1280, 390 and 320 px. The two competing nonce-7 proposals retain
their respective hashes across the baseline and final captures. A preliminary
before/after campaign used the same fixture bytes and produced equal ordered API
request sequences. The final fixture additionally checks accessible evidence
descriptions, unfragmented amounts and the new selected-proposal refresh; it is
not an assertion that the complete final campaign has identical requests or
fixture bytes to the earlier baseline.

| Final collapsed Queue | 1164 px             | 1280 px             | 390 px              | 320 px              |
| --------------------- | ------------------- | ------------------- | ------------------- | ------------------- |
| Both row heights      | 72 px               | 72 px               | 82 px               | 134 px              |
| Amount text lines     | 1                   | 1                   | 1                   | 1                   |
| Every row link/button | at least 44 × 44 px | at least 44 × 44 px | at least 44 × 44 px | at least 44 × 44 px |

At 320 px, Review deliberately occupies a second row. The final mobile cards
align with the page's 16 px inset. Queue/History toggles and local expansion add
no API reads and preserve the exact retained source string. Focused summary links
describe imported candidates, the Review verification boundary and omitted source
records. The original Review density bounds passed unchanged. Source disclosure,
filter/export, refusal, recovery and independent expansion checks remain in the
passing activity fixture.

The actual Review case starts from one retained approval on a deeper nonce-9
record, receives two fresh source signatures and displays two verified current
owners in both the timeline and approval collection. The exact signed proposal
remains
`0x26bcc3f842764ed5c1ee366ad61a9c9c69d6506dff31a3fa896335f367340a77`.
The original retained record is unchanged, and the queued-nonce warning remains.
This is local mocked-source proof, not a live Safe Transaction Service or current
production-owner observation. The campaign records 358 ordinary API ledger
entries plus 21 separately bounded selected-Review source reads; wallet calls,
external requests and browser errors are zero. Reject does not refresh source
approvals.

The 135-second activity campaign preserved the original per-action limits and
ran within a 180-second work bound plus separate 5-second termination and reap
bounds. It exited naturally without escalation, and its owned process group was
gone. Tracked source and built-output hashes were equal before and after the
final campaign. Earlier failed capture/readiness and Review-density attempts
remain preserved; the earlier disturbed build epoch does not establish an
uninterrupted freeze.

The separate existing account-route fixture also passed against that same
producer in 94 seconds, with natural exit, no escalation, its process group gone
and unchanged source/output hashes. At each of 1280 and 320 px it checked nine
direct routes, ten reloads, native new-tab opening, guarded Back/Forward stay/leave,
focus return with approvals preserved, exact transaction/token disclosures and
read-only forward navigation. Its 18 reported scenarios include catalog and
retry cases. Each main-width scenario records exactly two selected-Review source
reads, separately from the unchanged 100 ordinary-call and four Settings-read
caps. Browser errors, external requests and wallet calls are zero. Its fixture
SHA-256 is
`57c59e044a59cd945a166dca736e6d44b475c54cc6f7e1535ebfeda30108e7fe`.

The final App entry is `index-DjQ0zqxn.js`, SHA-256
`552c920087bbe539f19410b3abcf5018c16eb63caef6a9c1556e4df9fd4acfc5`;
stylesheet `index-Dy6P6g10.css`, SHA-256
`8115b845050d6d6702b70281dcab0b21c4012afa1cb7f6e4ee60a643b8b06123`.
The activity fixture SHA-256 is
`40ee47ef6404f4b56db13f2982ba2ecbae198053c8d2c776dea488d156399d39`.
Private screenshots, original reports and teardown receipts remain outside Git.

These matched captures cover native transfers and a reported-success History
row. They do not complete the broader custom-call, nonzero-value call, token,
failure, unavailable-metadata and long-label matrix above. They also do not
establish equal transaction bytes or quorum with the supplied Safe images,
device accessibility, signing, execution or hosted production behavior. The
**26 page and 13 workflow cards without upstream screenshot references remain
unchanged**.

## Mixed History qualification (22 October 2026)

Built candidate `54cdaba41ff4dd2bcdb0e06fe9855c9301ad2db7` passed the mixed
History campaign in Chromium (13.243 seconds) and WebKit (13.395 seconds).
Each covered four populated widths (1164, 1280, 390 and 320), both themes and
exact 800/801 and 440/441 content-width boundaries, producing twenty screenshots.
Incoming transfers, token sends, contract failures and owner changes share the
same alignment. Saved labels can shorten visually; accessible descriptions and
expanded details retain their full names and addresses. Quantities and units,
unknown compact addresses and all original signed fields remain available.

All eight mobile engine/theme cases required actual keyboard focus and an
unobscured disclosure before a bounded scroll and real open/close clicks.
Each engine made forty-four setup requests, with zero signing-Review detail
reads, wallet calls, unexpected external requests, page errors or retained-source
mutations. Earlier layout failures, incorrect fixture assumptions and the initial
WebKit focus diagnostic remain preserved. The scroll helper's earlier occlusion
did not reproduce with actual keyboard focus or user scrolling.

The unchanged full Chromium campaign passed on preceding candidate `f2e4299` in
128.328 seconds, producing forty-one screenshots and forty-eight measurements.
Its campaign body and built App bytes match the final candidate. The report
records 358 ordinary requests, twenty-one separately bounded Review detail reads
and one token setup read. Fresh source recovery retained the original proposal
and stored capture. All three owned runs exited naturally, left no process group
and preserved source/output bytes. Independent review checked their artifacts and
actual rendering.

These are local synthetic results. Fresh hosted Safe captures were unavailable;
the twenty-six page and thirteen workflow reference gaps remain. Complete route
parity, physical-device behavior and production delivery remain separate gates.

[safu-list]: https://github.com/paulbalaji/safu.biz/blob/e757f66ed8cddfb1d6af89add05493427ea7be4a/apps/app/src/components/SafeActivity.tsx
[safu-css]: https://github.com/paulbalaji/safu.biz/blob/e757f66ed8cddfb1d6af89add05493427ea7be4a/apps/app/src/components/SafeActivity.css
[safu-details]: https://github.com/paulbalaji/safu.biz/blob/e757f66ed8cddfb1d6af89add05493427ea7be4a/apps/app/src/components/SafeActivityDetails.tsx
[safe-summary]: https://github.com/safe-global/safe-wallet-monorepo/blob/f201c8b220990eaa9a390a27baeb6006f37df1a8/apps/web/src/components/transactions/TxSummary/index.tsx
[safe-info]: https://github.com/safe-global/safe-wallet-monorepo/blob/f201c8b220990eaa9a390a27baeb6006f37df1a8/apps/web/src/components/transactions/TxInfo/index.tsx
[safe-css]: https://github.com/safe-global/safe-wallet-monorepo/blob/f201c8b220990eaa9a390a27baeb6006f37df1a8/apps/web/src/components/transactions/TxSummary/styles.module.css
