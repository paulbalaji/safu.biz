# Safe Wallet route and workflow comparison

This is the 21 October 2026 source comparison of Safu against Safe Wallet
**web-v1.103.0**. It covers **all 66 released page files**, including two internal
shell files, and lists **two development-only additions separately**. Reachable
transaction, governance, application and onboarding subflows are compared within
the chapters. A URL or generic contract call does not establish guided parity.

Safe's released source is pinned to
[`f201c8b2`](https://github.com/safe-global/safe-wallet-monorepo/releases/tag/web-v1.103.0).
Development-only differences use `3d9e5160`. The Safu baseline is
[`1570aab9`](https://github.com/paulbalaji/safu.biz/tree/1570aab9c6aa6f790aa008a1dde55d3d7a8a312e).
These references do not establish the exact commit or enabled features of the
hosted Safe application. The original comparison below is source research.
A subsequent anonymous capture campaign observed 17 hosted routes in Chromium
and WebKit, plus redirects and wallet or Workspace gates; the visible footer
reported v1.103.0. Pinned upstream Storybook fixtures add synthetic gated-state
references. Neither authenticated workflows nor public-chain execution follows
from these captures. Earlier observations in the
[workflow history](../safe-ui-parity.md) keep their original dates and scope.

The screenshot inventory separates all 66 released route files from 67 workflow
entries. The built upstream fixture exposes 42 page variants for 40 components;
26 released route files have no page story and need other evidence. Current
captures include transaction and confirmation states, onboarding, batching,
owner lists, threshold, Setup, Security and Contacts. Some references retain
loaders, blocked artwork or provider errors. The upstream Remove owner fixture
renders Add owners even in a fresh context, so it remains a failed reference.
Capturing a header, gate or skeleton never closes the corresponding workflow.
The 21 October private reference atlas recorded 501 captures, including failed,
gated, blank and visually rejected states alongside useful references. Coverage
remains incomplete: 42 of 68 page cards have any reference and 29 have meaningful
or partial state references; 54 of 67 workflow cards have any reference and 49 have
meaningful or partial state references. These counts include the two unreleased
page additions and describe reference availability, not complete workflows,
hosted-version attestation, signing or authorization acceptance. Settled Contacts and History-filter dialogs add
interaction references; provider, wallet and fixture gates remain explicit.
Full-page capture, remaining dialogs, mobile/themes and paired Safu improvements
remain active work. Reference images and upstream implementation stay outside
this MIT repository; no Safe implementation or assets are incorporated.

During 30 October workspace cleanup, superseded raw media and the reproducible
upstream checkout were retired. Useful source/provenance and selected frames were
retained in compact local recovery data. The dated counts above describe the
original campaign, not a promise that all images remain locally available.
Capture missing current-source references again when needed for visual acceptance;
do not recreate every historical run or keep a permanent second dependency tree.

The [current-source follow-up](current-comparison.md) compares the primary
surfaces against Safu `7b9336e`, rechecks the upstream release, and records seven
additional original Storybook frames in a separate private supplement. Four
settled; three remain rejected. No full route or workflow was closed, and the
coverage counts above remain unchanged. The original chapters retain their
earlier source baseline.

## Comparison chapters

| Scope                                                                | Released files | Detail                                                                                                 |
| -------------------------------------------------------------------- | -------------: | ------------------------------------------------------------------------------------------------------ |
| Accounts, onboarding, assets and Contacts                            |             21 | [Per-route differences, states, backend dependencies and acceptance](account-and-assets.md)            |
| Transactions and reachable authoring/confirmation flows              |              6 | [Routes, modal workflows, execution boundaries and 46 acceptance cases](transactions.md)               |
| Settings, Apps, WalletConnect, Workspaces, errors and internal shell |             39 | [Per-route differences, administration and backend contracts](settings-and-apps.md)                    |
| Unreleased development additions                                     |              0 | [Two additions, excluded from released denominator](settings-and-apps.md#unreleased-development-delta) |

The [machine-readable inventory](inventory.json) records each source file, route,
classification, release/development presence and owning comparison chapter. The
index below makes redirects, promotional/integration pages, errors and internal
files visible rather than silently excluding them. Each chapter distinguishes
existing useful Safu behavior, missing guided behavior and deliberate product
choices; none awards complete parity from source alone.

## Ordered implementation milestones

1. **Finish the reported presentation gaps.** Qualify distinct muted account
   silhouettes at sidebar size, keep pending amounts legible, then measure
   expanded-detail dividers and spacing. Preserve raw source, audit, current
   threshold, incomplete-coverage warnings and independent row expansion. An
   unused viewport below a short list is not itself a reason to stretch rows.
2. **Close the held security, cost and durability gates.** Finish the internal
   audit/performance priorities in [WORKLIST](../WORKLIST.md), representative and
   maximum native-store qualification, and a truthful compatibility contract.
   Native coordination remains disabled. Platform log envelopes need privacy
   qualification before collection; a clean sentinel scan alone is insufficient.
3. **Prove one real integration consumer.** API Kit, Transaction Service clients
   and direct REST scripts must share the native domain and serialize real
   requests. Pending/history completeness, pagination and next nonce need honest
   semantics; do not return a misleading empty or partial success. Then qualify
   the first two-browser durable consumer and its activation/rollback gates.
4. **Deliver small guided workflow gaps.** Start with Contacts-to-Send navigation
   and explicit interoperability needs. Treat selected NFT holdings/send,
   complex ABI authoring and advanced governance as separate bounded slices;
   each enters ordinary core Review and needs independent authority tests.
5. **Add one scoped dapp transport.** Start with a named transaction-only Safe
   Apps SDK consumer that explicitly accepts draft semantics. Origin/window,
   chain/account/method permissions, revocation, expiry and pending-request limits
   precede broader Apps or WalletConnect support. Message signing is a separate
   domain; generic CALL and Builder import do not cover it.
6. **Add optional shared and portfolio experiences for named consumers.** Shared
   labels, roles, audit, reminders and positions need independent authentication,
   provenance, privacy and bounded storage/read contracts. Workspaces membership
   grants no Safe authority. Commercial integrations and promotions are explicit
   product choices, not requirements to copy.

Existing checked worklist entries keep their stated scope; this audit creates no
blanket completion or new duplicate project. The chapters link concrete gaps to
existing backlog items and specify tests for navigation, loading, errors, empty
and partial states, refusal, recovery, mobile and keyboard behavior. Deployment,
activation, device acceptance and live execution remain separate gates.

## Complete released and development page index

| Safe route or internal file       | Release status              | Comparison                                                                                  |
| --------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------- |
| `/403`                            | Released / error            | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/404`                            | Released / error            | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `_app.tsx (internal)`             | Released / internal         | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `_document.tsx (internal)`        | Released / internal         | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/_offline`                       | Released / error            | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/addOwner`                       | Released / page             | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/address-book`                   | Released / page             | [account-and-assets](account-and-assets.md#complete-page-map-for-this-scope)                |
| `/apps/bookmarked`                | Released / page             | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/apps/custom`                    | Released / page             | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/apps`                           | Released / page             | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/apps/open`                      | Released / page             | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/balances`                       | Released / page             | [account-and-assets](account-and-assets.md#complete-page-map-for-this-scope)                |
| `/balances/nfts`                  | Released / page             | [account-and-assets](account-and-assets.md#complete-page-map-for-this-scope)                |
| `/balances/positions`             | Released / page             | [account-and-assets](account-and-assets.md#complete-page-map-for-this-scope)                |
| `/bridge`                         | Released / page             | [account-and-assets](account-and-assets.md#complete-page-map-for-this-scope)                |
| `/cookie`                         | Released / page             | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/dashboard/new`                  | Released / page             | [account-and-assets](account-and-assets.md#complete-page-map-for-this-scope)                |
| `/earn`                           | Released / page             | [account-and-assets](account-and-assets.md#complete-page-map-for-this-scope)                |
| `/home`                           | Released / page             | [account-and-assets](account-and-assets.md#complete-page-map-for-this-scope)                |
| `/hypernative/oauth-callback`     | Released / page             | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/imprint`                        | Released / page             | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/`                               | Released / page             | [account-and-assets](account-and-assets.md#complete-page-map-for-this-scope)                |
| `/licenses`                       | Released / page             | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/new-safe/advanced-create`       | Released / page             | [account-and-assets](account-and-assets.md#complete-page-map-for-this-scope)                |
| `/new-safe/create`                | Released / page             | [account-and-assets](account-and-assets.md#complete-page-map-for-this-scope)                |
| `/new-safe/load`                  | Released / page             | [account-and-assets](account-and-assets.md#complete-page-map-for-this-scope)                |
| `/settings/appearance`            | Released / page             | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/settings/cookies`               | Released / page             | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/settings/data`                  | Released / page             | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/settings/environment-variables` | Released / page             | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/settings`                       | Released / page             | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/settings/modules`               | Released / page             | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/settings/notifications`         | Released / page             | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/settings/safe-apps`             | Released / page             | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/settings/security`              | Released / page             | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/settings/setup`                 | Released / page             | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/share/safe-app`                 | Released / page             | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/spaces/activity`                | Released / page             | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/spaces/address-book`            | Released / page             | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/spaces/create-space`            | Released / page             | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/spaces`                         | Released / page             | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/spaces/members`                 | Released / page             | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/spaces/plans`                   | Released / page             | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/spaces/policies`                | Released / page             | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/spaces/safe-accounts`           | Released / page             | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/spaces/security`                | Released / page             | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/spaces/settings/about`          | Released / page             | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/spaces/settings/account`        | Released / page             | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/spaces/settings/experimental`   | Unreleased development only | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/spaces/settings/general`        | Released / page             | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/spaces/settings`                | Released / page             | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/spaces/transactions`            | Unreleased development only | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/stake`                          | Released / page             | [account-and-assets](account-and-assets.md#complete-page-map-for-this-scope)                |
| `/swap`                           | Released / page             | [account-and-assets](account-and-assets.md#complete-page-map-for-this-scope)                |
| `/transactions/history`           | Released / page             | [transactions](transactions.md#route-by-route-inventory)                                    |
| `/transactions`                   | Released / page             | [transactions](transactions.md#route-by-route-inventory)                                    |
| `/transactions/messages`          | Released / page             | [transactions](transactions.md#route-by-route-inventory)                                    |
| `/transactions/msg`               | Released / page             | [transactions](transactions.md#route-by-route-inventory)                                    |
| `/transactions/queue`             | Released / page             | [transactions](transactions.md#route-by-route-inventory)                                    |
| `/transactions/tx`                | Released / page             | [transactions](transactions.md#route-by-route-inventory)                                    |
| `/wc`                             | Released / page             | [settings-and-apps](settings-and-apps.md#per-route-released-comparison-and-explicit-deltas) |
| `/welcome/accounts`               | Released / page             | [account-and-assets](account-and-assets.md#complete-page-map-for-this-scope)                |
| `/welcome/create-space`           | Released / page             | [account-and-assets](account-and-assets.md#complete-page-map-for-this-scope)                |
| `/welcome`                        | Released / page             | [account-and-assets](account-and-assets.md#complete-page-map-for-this-scope)                |
| `/welcome/invite-members`         | Released / page             | [account-and-assets](account-and-assets.md#complete-page-map-for-this-scope)                |
| `/welcome/select-safes`           | Released / page             | [account-and-assets](account-and-assets.md#complete-page-map-for-this-scope)                |
| `/welcome/spaces`                 | Released / page             | [account-and-assets](account-and-assets.md#complete-page-map-for-this-scope)                |
| `/welcome/survey`                 | Released / page             | [account-and-assets](account-and-assets.md#complete-page-map-for-this-scope)                |

## Review findings and unresolved observations

Parallel chapter research was cross-checked against the pinned release and the
actual Safu consumers. A separate three-reviewer source pass confirmed page
coverage and identified missing modal detail, the conditional upgrade/L2
migration distinction, combined signer management, the wrong Overview amount
selector and a replacement acceptance requirement broader than Safe's released
transfer flow. Those descriptions are corrected here. The source findings for
hidden-asset totals and stale-empty/truncated pending previews are explicit open
items in [WORKLIST](../WORKLIST.md).

Source hypotheses about empty space are not rendered root-cause proof. In
particular, changing `1fr`, keeping raw data full-width when closed, or removing
shell minimum height needs a matched geometry experiment; the existing raw-open
mode and 44px exact-value controls have deliberate behavior. Structural layout changes need rendered verification. Backend activation,
telemetry and external integrations retain their security, privacy and cost gates.

## Evidence and reuse boundary

This inventory is independently written source research. Safe's GPL code,
styles and assets are not copied into Safu's MIT implementation. Personal
infrastructure and credentials stay separate from Hyperlane. Backend mechanisms
studied in Heimdall/Bifrost are reimplemented only for a concrete Safu consumer;
source evidence, parsed intent and coordination state grant no owner authority.
