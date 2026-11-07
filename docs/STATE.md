# Implementation state

Updated 7 November 2026. This page describes supported behavior, the deployed
release and remaining gates. The current release table records the 7 November
App deployment and provider readback; Marketing remains unchanged from 28 October.
The [implementation history](STATE-HISTORY.md)
preserves the earlier record, including failed attempts and superseded candidates.
Use the [worklist](WORKLIST.md) for planned work and the [README](../README.md)
for supported commands.

The latest local Settings and owned upstream Send evidence is recorded in the
[route acceptance record](safe-route-parity/next-acceptance.md#settings-refresh-and-populated-activity--5-november-2026)
and [client qualification](safe-client-qualification.md#fresh-narrow-ordinary-send-client--5-november-2026).
Local UI/client observations and live shell readback remain distinct from
signing, Safe execution and public-chain destination outcome evidence.

A bounded [live Ethereum AW comparison](safe-route-parity/next-acceptance.md#live-ethereum-aw-pending-and-history--5-november-2026)
now covers hosted Queue/History, two executed source records and independent
Core field/hash agreement. It preserves stale-source, incomplete-history and
source-reported outcome boundaries; no wallet or destination acceptance is implied.
A separate [7 November receipt probe](safe-route-parity/next-acceptance.md#public-aw-receipt-corroboration--7-november-2026)
corroborated those two execution references through the deployed RPC read service:
block-consistent receipts, canonical calldata roundtrips and the recorded Safe
hashes agreed. Success-event interpretation remains conditioned on the reported
Safe version; no historical runtime/quorum, destination or finality claim is made.
This did not change the App's imported History labels or exercise a browser flow.

An [independently installed recovery page](independent-recovery.md) now supports
offline retained-file review and explicit independent RPC observations without
the Safu domain or Safe Transaction Service. Its separate static build is not a
hosted App deployment. Bounded owned Chromium/WebKit recovery and genuine
owner/nonce drift checks passed. Explicit bounded publication discovery also
recovered genuine owned-chain proposals and historical signatures without original
files in Chromium/WebKit, with downloaded-handoff recovery in a fresh browser.
Canonical App-route links also recovered genuine matching proposals in fresh
Chromium/WebKit contexts without contacting the link host. Known publishers/range
and a reachable RPC are still required; link-only/unknown-scope recovery and native
WebKit offline file I/O and physical Safari/device acceptance remain open. A separate
[headed Chromium clipboard qualification](independent-recovery.md#native-chromium-clipboard-handoff)
covers actual App copy/native paste with synthetic sources: the ordinary desktop
flow completed, while approval-fragment runtime checks have separate frozen-state
narrow rendering evidence. A separate
[desktop WebKit approval-fragment pair](independent-recovery.md#native-webkit-clipboard-handoff)
also passed actual copy/native paste through offline review with zero signatures.
Failed attempts and browser-process lifetime limits
remain explicit. Scoped browser byte and deadline refusals passed, but repeated
transport testing exposed a collected composed-signal lifetime after the initial
fetch-abort fix. The
transport now uses a directly retained fetch signal with explicit
deadline/cancellation forwarding; repeated failure-only checks and a subsequent
genuine-payload matrix passed in both engines. The before/after evidence and
failed attempts remain recorded. Local recovery proves neither current authority
nor public-chain outcomes, and observed transport costs are not
network/process-memory caps.

## Release and evidence

| Surface     | Current verified state                                                                                                                                                                                                       |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CI baseline | [PR #328](https://github.com/paulbalaji/safu.biz/pull/328), source `aaf908734f69ea7ddfbbfb764cd316d510960bad`, main `69f8fb1161f12cde56fd5cdd4f2228bf058ff6f0`; all sixteen PR and sixteen distinct main checks passed.      |
| App         | [PR #328](https://github.com/paulbalaji/safu.biz/pull/328), main `69f8fb1161f12cde56fd5cdd4f2228bf058ff6f0`, tree `3b953c87f770df95bff7d92b2a8ef231fe25c931`, Worker `46781888-90dc-400a-8eeb-25ab3421a9f5` at 100% traffic. |
| Marketing   | [PR #282](https://github.com/paulbalaji/safu.biz/pull/282), main `35a7a5ad49fe89593e66c8854e476c8814a746e0`, tree `b44b9dd4ddd12e0ed6cd5ec81ec9e214c7837936`, Worker `2fc02bb4-8a99-401d-a9d9-f563c49228f6` at 100% traffic. |
| Toolchain   | Repository pins: Node 26.12.1, pnpm 12.16.1, Foundry 1.5.0, cf 1.0.0-beta.23 and Wrangler 4.153.0.                                                                                                                           |

### Closed release #328: exact-field keyboard selection

Calldata, submission hashes, incoming-transfer hashes and the manual Safe-address
fallback share guarded, deferred selection. The field must remain connected and
focused when the animation frame runs. Nearest scrolling then respects the existing
mobile scroll margin; click selection is preserved. No RPC, signing, storage,
contract, CSS or authority policy changed.

Natural Tab reproduced an empty calldata selection in headed WebKit. After that
fix, independent narrow WebKit testing found a fully selected incoming hash hidden
behind fixed navigation. The old-build exposure regression fails and the final
candidate passes viewport and strict hit-target checks. Independent fresh-build
qualification passed six Chromium and seven WebKit observations across separately
preserved desktop-dark/narrow-light runs. The final narrow WebKit trace moved the
incoming field up 99 CSS pixels without a post-focus manual scroll. Its native
range selects all 66 characters, while pixels show a selected substring; only the
source note's first line is visible. Restored references remain unverified and
incoming details remain source-only.

The initial Activity Details CI failure remains separate from its local immediate
selection-assertion reproduction. Its two assertions now wait for settled native
keyboard selection, with bounded failure annotations. The original CI assertion
was unavailable. Earlier controller-command and viewport setup failures remain
recorded, not counted as passes. The final WebKit run explicitly set and verified
both viewport dimensions without OS maximization; the historical sizing cause is
not claimed proven.

All sixteen source and sixteen merged-main checks passed. An uncached merged build
matched all 118 qualified App/service files, including 57 App files. One guarded,
prebuilt App-only deployment with provisioning disabled created deployment
`8e871216-665e-419c-8164-03955008a7e2` at `2026-11-07T20:08:38.909687Z`.
Provider readback preserved the three Durable Object namespace identities, secret
bindings, empty production RPC map, CPU limit, compatibility date, asset routing
and provider settings. Marketing was unchanged. The previous App Worker
`191bf6e6-a95e-482c-a540-18431ec07f5a` is the recorded, unexercised rollback.

All 64 bounded HTTP reads passed, totaling 1,566,050 response-body bytes: 56 exact
non-HTML assets, root/deep-link shells, security/cache headers, health, 31-chain
metadata and disabled Native/compatibility/publication routes. Removing only the
exact previously qualified 367-byte Cloudflare beacon insertion reproduced the
local HTML; raw served HTML is not claimed byte-identical.

A separate real-HTTP Chromium run passed empty Home, visible theme roundtrips,
empty Import, natural Network-to-address focus, 31 chain choices, disabled empty
submission and return navigation at 1280×844 dark and 390×844 light. Two contexts
made 24 same-origin responses totaling 2,842,742 decoded body bytes, with one
metadata response each. Two CSP-refused analytics attempts remain recorded; there
is no clean-console claim. Browser and runtime cleanup finished within the
360-second campaign bound; packaging was timed separately.

Live empty-shell acceptance is distinct from the controlled populated-selection
checks. Neither establishes physical-device/native Safari behavior, native
clipboard permission, physical-wallet approval, current Safe authority,
public-chain execution/finality or destination receipt/outcome. Native,
owner-API, publication and read-diagnostic activation remain disabled. Recovery's
separate installed build was not deployed as a hosted surface.

### Closed release #312/#313: shared copy feedback

Shared-header copy attempts clear prior success/failure feedback and keep copy
errors separate from unrelated App errors. Address refusal exposes the complete
read-only Safe address; link refusal retains the address-bar fallback. Attempt,
scope and route fences prevent late completions from restoring stale feedback.
Receive keeps its separate copy state. No API/wallet calls, permissions, CSP,
timeouts or production activation changed.

The old build reproduced stale success after refusal. Independent testing then
found that headed WebKit naturally focused the fallback without selecting its
address. Selection now waits one animation frame and requires the field still to
be connected and focused. The updated natural-Tab regression failed against the
old build and passed in all twelve Chromium/WebKit fixture contexts. Local build
and quality checks and the independent 32-assertion WebKit/Chromium follow-up
passed. The initial 33-pass/one-failure run remains separate. Clipboard refusals
were controlled; rapid tab-away, native permissions and physical devices are not
qualified by these checks.

All sixteen #312 source checks passed, but its first main run failed Contacts and
two aggregates. The exact Contacts fixture passed locally in six contexts; the
inaccessible CI failure remains unexplained. #313 adds bounded, escaped fatal-error
annotations without changing fixture behavior or exit status. A pre-browser fault
probe preserved exit one and exactly one annotation with 4,000 decoded characters. All sixteen
#313 source and main checks passed before rollout.

The uncached merged build matched all 118 qualified App/service output files,
including 57 App files. One guarded, prebuilt App-only deployment followed, with
provisioning disabled. Deployment `82c0de92-fbe7-4432-a47f-e1f6001b83be` was created
at `2026-11-07T01:22:23.50862Z`. Provider readback preserved all three Durable Object
namespace identities, secret bindings, empty production RPC map, CPU limit,
compatibility date, asset routing and provider settings. Marketing stayed at its
recorded version. Rollback Worker `0c25fda1-9c02-46b0-9e0c-3d4933a916ca` was recorded
but not exercised.

HTTP readback matched all 56 non-HTML App files byte-for-byte. An initial probe
stopped at `/index.html`'s 307 redirect to `/`; a separate HEAD probe returned 403
and is not accepted as a successful read. A subsequent root probe stopped because
the served HTML exceeded the local file length. A bounded diagnostic established
the exact difference: one 367-byte Cloudflare beacon script/newline insertion in
the 1,020-byte local shell. Removing only that insertion reproduced the qualified
source exactly; raw served HTML is not claimed byte-identical to the local file.
The final 49-request follow-up reused fifteen previously matched asset results,
checked the remaining 41 assets, root/deep-link shell, security/cache headers,
health, 31-chain public metadata and disabled Native/compatibility/publication
routes. Its complete response bodies totalled 66,607 bytes, not the entire
multi-attempt campaign's transfer. Original stopped probes remain preserved.

The first live desktop run stopped when a coordinate theme click had no visible
effect while the screenshot and tool DOM identified different pages. Input-routing
versus product cause remains unisolated. Runtime cleanup finished in 150.925 s;
packaging finished at 273.330 s against its 240 s deadline, retained as an overrun.
A separately bounded, explicitly Page-targeted follow-up passed 22 assertions at
actual inner viewports 1280×844 dark and 390×844 light: visible theme switching,
empty Import, keyboard focus, 31 network choices, disabled empty submission and
return to empty Home. It used one document navigation and one 2,931-byte metadata
response per context; eleven static responses per context totalled 1,418,382
bytes including the document. Full cleanup/archive verification finished in
150.664 s within its separate 360 s bound. The earlier failure is not relabelled.

Optional analytics remains CSP-blocked; no clean-console claim is made. No Safe
RPC, wallet connection, entered address, import submission, signature or
transaction occurred. Native coordination/owner-API/publication/read-diagnostic
activation stays off.
This is live VM Chromium shell evidence, not WebKit/device, current-authority,
physical-wallet, public-execution or destination-outcome acceptance. The separately
built recovery page remains independent of this hosted deployment.

### Closed release #289/#290: Settings Refresh and activity qualification

Settings Refresh keeps visible keyboard focus while pending, refuses repeated
Enter/Space/click activation and does not steal focus after tab-away. Inactive
panels remain natively disabled. Both-theme Settings campaigns, full light-theme
activity campaigns and independent populated Chromium/WebKit review passed;
details and fixture limitations are in the route acceptance record.

The first merged-main run failed the queue-token fixture and its two aggregate
checks, so deployment was held. A local repeat reproduced an unexpected import:
the secondary fixture Safe lacked a paused activity scope and could refresh once
its pages aged past sixty seconds. #290 pauses both scopes and keeps secondary
pages deterministically stale. The stale-before case failed on the exact secondary
Safe request; after repair all 44 queue-token and six transfer-vector cases passed.
Provider logs were unavailable, so the inaccessible CI stack is not claimed to
match that local failure. All sixteen #290 source and sixteen main checks passed.

The uncached #289 merged build matched all 57 qualified App files. #290 changes
only the browser fixture, not those build inputs or assets. The App-only prebuilt
deployment passed the retained-configuration guard, then all 57 live file hashes,
security headers, health, chain metadata, deep-link shell and disabled-route
readbacks matched. Durable Object namespace identities, secret bindings, RPC-map
hash and provider settings were preserved; Marketing was unchanged. Deployment
`07cdbe9a-5bb9-4205-bf99-0fe25bcae2c4` was created at
`2026-11-05T19:27:03.568404Z`. The recorded rollback Worker is
`63dcece4-5fb8-4b43-ba4d-69dd81e2389a`; no rollback was exercised.

Independent live Chromium smoke covered empty Home and Import/Back at 1280/390 px
in both themes. Required resources passed with no HTTP or uncaught page errors;
all 21 requests were GETs and the only API request was `/api/chains`. The optional
Cloudflare analytics beacon remains CSP-blocked; console cleanliness is not
claimed. No account read, wallet connection, signature or submission occurred.
Native/API/publisher/diagnostic activation remains off. Physical-wallet/public-chain
acceptance remains separate. Subsequent owned narrow-client creation evidence is
linked above; it is not part of this live-shell smoke or a new deployment.

### Closed release #287 and test qualification #288

#287 restored governance-editor Cancel focus and qualified owned desktop SDK Send
against the Core and Safe oracle, with controlled gateway transport and no signing.
It deployed App Worker `63dcece4-5fb8-4b43-ba4d-69dd81e2389a` after green source/main
CI and live readback. #288 added owned Anvil nested-Safe coverage, including
depth-three and mixed ownership, nonce drift and outer-success/inner-failure
distinctions. Its source/main checks passed; test-only changes required no rollout.
Contract-owner/EIP-1271 and nested signing remain unsupported by Safu's EOA path.

The owned nested-execution gate also covers preassembled EOA child approvals and
same-Safe recursive calls. It checks separate inner/outer outcome hashes and two
consumed nonces at one Safe address, including outer success with inner failure
and no destination transfer. A signed-child nonce advance invalidates the captured
EOA quorum and refuses the unchanged parent calldata in simulation and onchain,
in contrast to the existing caller/prevalidated-slot drift case. These are synthetic
local execution fixtures, not nested-signing UI, contract-owner or public-chain
acceptance.

The ordinary owned CLI demo also covers imported native/token gas-refund fields.
Successful payments match Safe events and balance changes; refused native refunds
and underfunded token refunds roll back destination effects and the Safe nonce.
Funded false-return and malformed one-byte-return tokens also refuse the refund;
legacy empty-return tokens succeed with independently checked payment balances.
Direct-EOA submissions also check native/token refunds with a zero-address receiver,
including native refund-price capping. Observed payer balances reconcile the refund
with the receipt's gas fee; a reverted raw oracle still charges that fee. The price
cap is distinguished from uncapped payment using independent receipt-based bounds.
Direct token calls establish the exact return bytes without persisting effects.
The malformed-return token can transfer in isolation, but its refund transfer and
the original destination transfer both roll back when Safe rejects its return data.
An inner failure can still consume the nonce and pay a refund without destination
delivery. The CLI refuses these failure cases before submission; separately
labelled owned raw transactions check their onchain outcomes. Browser refund
execution remains disabled, and no public-chain or physical-wallet claim is made.

The refund-return CI run exposed a separate token-browser fixture ordering error:
its source symbol reset to `TEST` before assertions still expecting the long label.
The fixture now retains that label through the geometry checks and exercises a
held refresh before them. Product freshness policy and request limits are unchanged;
the historical CI refresh timing is not established by this controlled case.

### Closed release #285: pnpm security refresh

pnpm 12.16.1 is pinned consistently across local development, CI and browser-image
verification. Only the package-manager lock document changed; the ordinary
workspace dependency document is byte-for-byte unchanged. The strict twenty-four-hour
release-age policy remains in force.

Required checks, 5,238 Vitest tests, 208 Foundry tests and all ten build tasks
passed without cached test or build tasks. Browser-image verification tests, the
owned local Core/CLI demo, package archives and automatic manager selection passed.
The npm audit reported zero advisories in its 591-package graph; this does not
establish a Cargo audit or provenance attestation. Earlier cached tests and the
temporary runner flag conflict remain separate evidence.

All sixteen source and sixteen distinct main CI checks passed. The forced merged
build matched all 731 qualified source entries and all 306 runtime bodies.
Runtime bodies remain byte-for-byte equal closed #284. No App or Marketing
deployment, fresh provider readback or activation was performed. Existing browser,
device and Safe-authority limits remain unchanged.

### Closed release #284: stable Receive feedback

Receive keeps the visible Copied label and checkmark without adding duplicate
success text or recentering the dialog. Mobile addresses wrap into balanced
lines. The live status stays available to assistive technology; copy-error
instructions remain visible.

The original twelve-context and optional twenty-eight-image Receive campaigns
passed in Chromium and WebKit across desktop/mobile and light/dark states.
All six copied cases preserved eight measured geometries exactly. Independent
source and paired visual review passed. Required checks, workspace tests and
forced builds passed, followed by sixteen source and sixteen distinct main CI
checks. All 731 source and 306 runtime entries matched the qualified build after
rollout.

One App deployment and no Marketing deployment followed. All 163 recorded GETs
passed: 144 exact asset responses across four origins and nineteen provider/API
checks. Marketing stayed at its recorded #282 version. CPU limit 250 ms, the three
namespace identities, secret presence, original fixed-expiry behavior and disabled
Native/API/publisher routes were preserved. Effective observability, logs and
traces stayed off; configured invocation logging remained true. Independent
operational and named-process closure review passed. The recorded rollback version
is `f79a26da-ff8c-454b-997c-c67531e3d386`; no rollback was exercised.

Controlled copy APIs do not establish physical clipboard behavior, screen-reader
speech, independent QR decoding or device acceptance. Safe signing/execution
authority and full Safe parity remain separate gates.

### Closed release #283: recovery after a lost REST response

An opt-in owned local fixture now checks recovery after a confirmation commits
but the REST client loses the response. Native and physical SQLite evidence
precede the socket reset. One explicit retry through unmodified API Kit 5.0.4
returns the retained signature; an independent REST retry verifies the exact
201 body and headers. Restart preserves both confirmations, revision two,
timestamps and fixed expiry without duplicate approvals or renewed retention.

The new profile passed eight functional HTTP attempts, 28 RPC reads and three
SQL checkpoints; the original profile separately passed four, fourteen and three.
Required checks, 5,238 Vitest tests, 208 Foundry tests and forced builds passed;
two of sixteen test tasks were cached. All sixteen source and sixteen distinct
main CI checks passed. The merged source matched 731 qualified entries at tree
`b99e57bd09db4b8f563ed75aec431d6d544145ef`; all 306 runtime bodies matched
closed #282. No deployment, fresh provider readback or Native/API/publisher
activation was performed. Recorded fixture and child leaders/groups were absent.

This qualifies owned local REST response loss and explicit SDK recovery, not
SDK caller cancellation, public transport, physical wallets or Safe execution
authority. The [owned-chain qualification](native-owned-chain-qualification.md#owned-post-commit-response-loss-qualification)
records the bounded profile and its limits.

### Closed release #282: Marketing handoff and font alignment

The Marketing Review example follows the app's proposal-sharing and checked
approval-download sequence, with quieter approval labels and the same licensed
Geist Mono font. Site builds clean stale generated output and cache both Astro
output and the assets staged for deployment.

All sixteen source and sixteen distinct main checks passed. The forced merged
build matched all 731 source and 306 runtime entries. A real cache hit removed
injected stale output and restored the exact sixteen-file Site and staged asset
inventories. Sixteen local scenes across Overview, Architecture, Security and
Roadmap passed at 1280 and 390 pixels in Chromium and WebKit. Independent visual
review passed; the existing full-page skip-link stitching artifact and attributed
WebKit capture-style diagnostics remain capture limitations.

One Marketing deployment and no App deployment followed. All fifty live GETs
passed, including thirty exact asset responses across both Marketing origins
(471,568 bytes). App #281, protected settings, original expiry behavior and disabled
Native/API/publisher routes were preserved. Independent operational review passed;
nineteen recorded process identities and their groups were absent. The recorded
rollback version is `26ec66a8-a780-48d7-b5fd-0ac003515dfb`; no rollback was exercised.
Earlier capture and tooling failures remain distinct. Full Safe parity, physical
devices and current Safe authorization remain separate gates.

### Closed release #281: grouped transaction sharing

Review keeps proposal-only downloads beside checked approval exports. Zero-approval
and unavailable-owner states show the bare proposal action; checked exports appear
when included approvals exist. Retained-evidence backup stays beside its ownership
warning. Bare proposal downloads do not mark collected approvals as exported or
bypass the unsaved-review exit guard.

Required checks, 5,238 Vitest tests, thirteen Node checks and forced builds passed.
Ten of sixteen test tasks were cached. Three browser-consumer corrections followed
the unit run; product and unit-test sources stayed identical. Original and affected
full browser campaigns passed. Independent review verified 377 image pins and
viewed 54 representative frames. The 210 earlier captures retain their source
attribution; all product sources and 302 runtime entries match the final source.
The other 167 frames were captured with the corrected consumers. Initial CI
failures and their fixes remain distinct.

All sixteen source and sixteen distinct main checks passed. The merged forced
build matched all 731 source and 302 runtime entries. One App deployment and no
Marketing deployment followed. All 158 recorded readbacks passed, including 140
exact assets across four origins. Protected settings, original expiry and disabled
Native/API/publisher routes were preserved. Independent operational review passed;
eighteen named process identities and their groups were absent. Full Safe parity,
physical devices and current authorization remain separate gates.

### Closed release #280: quieter approval feedback

Successful checked approval imports use a quiet live status. Refusal and other
progress or recovery notices retain their framed presentation. The optional
owner-approval disclosure no longer adds a redundant divider below Audit log;
open and closed states share the same border treatment.

Required local checks, 5,227 Vitest tests, thirteen Node checks and forced builds
passed. Eleven of sixteen test tasks were cached. The local check used the final
product edits before the final commit; exact-head CI covers the final source.
Both original quorum and owner-identity campaigns passed in Chromium and WebKit.
The opt-in standalone camera passed all eighteen existing lifecycle cases and
eight styled captures, with eight additional before captures. Independent review
verified all ninety candidate image pins and personally inspected forty-four
before/after frames. All four standalone refusal pairs were byte-identical;
success text and live status roles were preserved. The first camera helper
failure remains distinct from the corrected successful runs.

All sixteen source and sixteen distinct main checks passed. The forced merged
build matched all 731 source and 302 runtime entries. One App deployment and no
Marketing deployment followed; all 158 recorded GETs passed, including 140 exact
assets across four origins. Protected settings, original fixed-expiry behavior
and disabled Native/API/publisher routes were preserved. Independent operational
review passed; eighteen saved process identities and same-number groups were
freshly absent. A pre-allocation release-entry metadata correction did not change
target sources. Full Safe parity, physical devices and current authority remain
separate gates.

### Closed release #279: readable exact owner addresses

On wide displays, compact Review owner disclosures wrap exact addresses into
balanced lines. Narrow layouts and standalone approval collections retain their
existing presentation. Identity labels, copy interactions and approval checks
retain their behavior.

Required checks and forced builds passed. Both original quorum campaigns and
both optional identity profiles passed in Chromium and WebKit, with all 82 image
pins verified. Independent paired visual review passed; three narrow WebKit
frames differed in outline or selection paint without changing text or geometry.
The captures do not establish the cause of those transient paint differences.

All sixteen source and sixteen distinct main checks passed. The forced merged
build matched all 731 source and 302 runtime entries. One App deployment and no
Marketing deployment followed; all 158 recorded GETs passed, including 140 exact
assets across four origins. Protected settings, fixed-expiry behavior and disabled
Native/API/publisher routes were preserved. Independent operational review passed;
eighteen saved process identities and same-number groups were freshly absent.
Physical devices, complete Safe parity and current authority remain separate.

### Closed release #278: compact approval-owner identities

The compact Review owner list leads with a saved contact label when available
and a shorter address. Native disclosures retain the selectable full address;
exact identities remain in accessible names and titles. Known collisions between
shortened current or retained owner addresses keep full visible identities.
Saved labels remain annotations. Current ownership, approval checks, removal,
exports and standalone collection presentation retain their behavior.

Required local checks, 5,227 Vitest tests, thirteen Node checks and forced builds
passed. Both original quorum campaigns retained nine standalone lifecycle cases
per engine. Additional identity profiles passed four states at three widths in
both engines, with 24 contexts and 48 captures; identity interactions added zero
API or wallet calls. Independent review verified all 82 image pins and personally
viewed eighteen frames. Browser copy events are distinct from physical-device
clipboard proof.

All sixteen source and sixteen distinct main checks passed. The forced merged
build matched all 731 source and 302 runtime entries. One App deployment and no
Marketing deployment followed. All 158 recorded GETs passed, including 140 exact
assets across four origins. Protected settings, original fixed-expiry behavior
and disabled Native/API/publisher routes were preserved. Independent operational
review passed; eighteen saved process identities and same-number groups were
freshly absent. Full Safe parity and current onchain authority remain separate.

### Closed release #277: smoke server readiness

App smoke lets the local Worker bind port zero and accepts its actual loopback
origin through the existing strict IPC protocol. One thirty-second deadline
covers readiness and the original health check. It reuses the bounded process
cleanup helper and attempts browser, Worker, Anvil and temporary-directory
cleanup even if an earlier cleanup step rejects.

The thirteen readiness cases, original full app smoke and original native-batch
consumer passed locally. Required checks and a forced build passed. This changes
test startup and cleanup; production behavior is unchanged. The earlier CI bind
collision's owner remains unknown, and a successful retry did not diagnose it.
Independent source and actual reviews passed. All sixteen source and sixteen
distinct main checks passed. The forced merged build matched all 731 source and
302 runtime entries; all runtime outputs matched deployed #276. No App or
Marketing deployment, fresh provider readback or production activation was
performed.

### Closed release #276: full-width Review exports

The compact Review approvals rail keeps transaction and approval-file exports in
full-width rows, including on wide displays. Standalone approval collections
retain their existing responsive layout. Labels, keyboard navigation, downloads,
validation and authorization are unchanged. Both original full quorum campaigns
passed, including nine standalone lifecycle cases per engine. Independent review
verified all 34 image pins and personally viewed eight current frames.

All sixteen source and sixteen distinct main checks passed; the forced merged
build matched all 731 source and 302 runtime entries. One App deployment and no
Marketing deployment followed. All 158 live GETs passed, including 140 exact
assets across four origins. Protected settings, fixed-expiry behavior and disabled
Native/API/publisher routes were preserved. Independent operational review passed,
with eighteen saved process identities/groups freshly absent. Physical devices
and complete Safe workflow parity remain separate gates.

### Closed release #275: Native retained-record recovery

The experimental CLI `native-get` reads one complete retained record from an
explicit owned loopback service. Shared Core validates its canonical identity,
all signed fields and historical metadata; the command adds no RPC, signing or
automatic retry. A new optional real Worker/SQLite/CLI profile checks recovery
around owner removal and restart. The local run passed twelve HTTP calls,
82 Worker RPCs, three SQL checkpoints, four transactions and six direct children.
Three CLI reads emitted 2,898 bytes total, matched the exact SQL records and added
zero RPCs. The original list and pagination profiles separately passed. Required
checks, 5,225 Vitest tests, thirteen Node checks and a forced build passed. All
24 CLI output files were verified, including eighteen unchanged existing files;
App and Marketing outputs were byte-identical to #274 at that release.
Independent source and actual reviews passed. All sixteen source and sixteen
distinct main checks passed; the forced merged build matched all 731 source and
302 runtime entries. No App or Marketing deployment or fresh provider readback
was performed for #275. The initial smoke-server bind failure and successful
single-job retry remain distinct evidence; the collision owner is unknown.
Production Native/API routes and publishers stay off.

### Closed release #274: saved transactions inbox

The Home inbox describes saved transactions without claiming current pending
status. Historical coverage and execution qualifications remain in its existing
coverage disclosure. Rows lead with the Safe name and network; full source
addresses remain accessible and in titles. Safes with the same display name on
the same chain show full, wrapping addresses to distinguish them. Names are
compared after whitespace and case normalization. Conflict and source warnings,
search, links and import dates retain their behavior.

Required checks, 5,190 Vitest tests, thirteen Node checks and forced builds
passed. The original inbox campaign passed both engines at 320, 390 and 1280 px;
independent review personally inspected all six frames. Three component cases
separately cover normalized-name/address collisions; collision geometry was not
browser-qualified. All sixteen source and sixteen distinct main checks passed.
Separate snapshots and the merged build matched all 729 source and 300 runtime
entries. One App deployment and no Marketing deployment followed. All 158 live
GETs passed, including 140 exact assets across four origins. Independent source
and operational reviews passed, including eighteen saved process identities and
same-number groups freshly absent. Protected settings and production gates remain
preserved. Fixed-expiry unavailability is not physical deletion or renewed
retention; full Safe parity and physical wallets remain separate gates.

### Closed release #273: quieter inbox and account selection

Home inbox rows use a border-only hover and keyboard focus treatment without
horizontal separators or a background fill. The Safe picker preserves the selected
account's background while other accounts use a border-only hover. Contract
interaction keeps its privacy and behavior guidance; input limits appear through
validation when relevant. The existing limits and refusal behavior are unchanged.

Six existing browser campaigns passed with 92 PNGs; independent review verified
all image pins and personally inspected ten frames across engines, themes and
widths. Required checks, 5,187 Vitest tests, thirteen Node checks and forced builds
passed. All sixteen source and sixteen distinct main CI checks passed. Separate
snapshots before and after the browser runs, and the merged build, matched all
729 source and 300 runtime entries. One App deployment and no Marketing deployment
followed. All 158 live GETs passed, including 140 exact asset responses across four
origins. Independent source and operational reviews passed, with eighteen saved
process identities freshly absent. Storage, secret presence, CPU and disabled
Native/API/publisher routes remain preserved. Effective observability stays off;
configured invocation logging is distinct. Fixed-expiry unavailability is not
renewed retention or physical deletion. Full Safe parity and public execution
remain separate gates.

### Early HTTP header-refusal qualification

The optional normal-Miniflare consumer passed thirteen HTTP requests with exact
401/415/413 full responses before ending the uploads, zero outbound RPCs, positive
body-pipe observer traces, unchanged canonical state, exact observed rate
increments and metadata recovery. Client writes totalled three bytes; server
consumption, raw body settlement and broader cleanup were unqualified in that capture. The
original timeout/disconnect consumer separately passed twelve HTTP requests.
Independent actual review and final CI/release checks are separate. Production
Native/API routes and publishers remain off. See the
[external ingress record](native-external-ingress-qualification.md).

A [7 November follow-up](native-external-ingress-qualification.md#authorized-header-cancellation--7-november-2026)
adds explicit native-controller cancellation for untouched-body 415/413 refusals
without delaying their responses. Raw work permits remain held through cancellation
settlement. The local consumer observed each original cancellation promise fulfill
before client safety cleanup; old-controller negatives failed and both positive
transport profiles passed. Authentication-refusal cleanup, physical producer stop,
public ingress and the whole cleanup gate remain unqualified. No production
deployment or activation occurred.

### Closed release #271: browsable contact chooser

Contacts no longer hide matches beyond the first eight; the existing collection
stays bounded at 64 per chain and scrolls locally. The chooser adds keyboard
navigation, explicit filled-search Escape, linked dialog identities and guarded
closure when its parent becomes disabled. Rows use quieter, border-only hover.
No discovery, RPC or storage work is added by these interactions.

The full Contacts campaign passed six Chromium/WebKit contexts at 1280, 390 and
320 px with 28 PNGs, eleven browsable contacts per context and zero native submits,
wallet or external requests. Each context made eighteen controlled API requests,
including one attributed lookup for the real parent-disable transition. Existing
storage, navigation, refusal and request-limit assertions remain. The first
submit-observer serialization failure was corrected without weakening checks.
Independent review verified all image pins and personally inspected nine frames,
including all six open-picker views. The installed virtual clock was resumed
following the controlled debounce; native timing was not claimed restored.

Required checks, 5,187 Vitest tests, thirteen Node checks and forced builds passed.
All sixteen source and sixteen distinct main CI checks passed. Separate source
and build snapshots before and after the browser campaign, and the merged build,
matched all 729 source and 300 runtime entries. The browser driver separately
checked the clean source head, tree and status.
One App deployment and no Marketing deployment followed; 158 live GETs passed,
including 140 exact asset responses across four origins. Independent operational
review and eighteen fresh named process absences passed. Native/API routes,
publishers and effective observability stay off; configured invocation logging
is distinct. Fixed-expiry public unavailability is not renewed retention or
physical deletion. Physical wallets, execution and complete Safe parity remain
separate gates.

### Closed release #270: searchable Send asset picker

Send replaces its native menu with a local searchable dialog over the same known
asset snapshots. Compact balances and full contract identities remain visible;
exact amounts and observation blocks remain in accessible text and titles. The
parent retains selection and draft state: reselecting an asset or dismissing the
picker preserves the draft, while changing assets retains the existing amount
and calldata reset. The selected field now shows its full contract once. No new
discovery, RPC or storage work is added.

Required checks, all 5,187 unit tests and forced builds passed. The six browser
campaigns produced 99 PNGs across Account Routes in Chromium and WebKit, token
Send, Send feedback, Max and the finite supported asset comparison. Independent
review verified all image pins and personally inspected ten frames. Existing
Escape/draft-preservation and 64-character-symbol/320px overflow assertions
caught issues that were fixed without weakening those checks. All sixteen source
and sixteen distinct main CI checks passed; the forced merged build matched all
729 source and 300 runtime entries. One App deployment and no Marketing deployment
followed, with 158 live GETs, including 140 exact assets across four origins.
Independent operational review passed and all eighteen named process identities
were freshly absent. Native/API routes, publishers and effective observability
remain off; configured invocation logging remains a separate setting. Fixed-expiry
404/no-store responses establish public unavailability only, not renewed retention
or physical deletion. Physical wallets, public execution and full Safe parity
remain separate gates.

### Closed release #269: retained-list cursor freshness

An optional owned SafeL2 1.3 profile checks the normal compiled CLI and Worker
through three retained identities, explicit continuation pages, a real confirmation
merge, stale-cursor refusal and restart. A test-only SQL export flag includes all
three records; existing profiles retain their two-row export bound. The new owned
run passed thirteen HTTP calls, 28 Worker RPCs, three SQL checkpoints, three setup
transactions and ten direct children, including seven normal CLI invocations. Its
report was 130,291 bytes. The original profile separately passed twelve HTTP calls,
82 RPCs, three SQL checkpoints, four transactions and six children; its report was
335,387 bytes. Both preserved their source inputs and reported no cleanup failures.
Independent review verified all 28 raw responses, complete SQL records and eighteen
saved owned-run process identities/groups. Required checks, all 5,187 unit tests
and forced builds passed. Initial new loop diagnostics were corrected without
changing the quality baseline.

The new profile is included in CI. The PR event created no workflow; one explicit
source dispatch passed all sixteen checks, and the automatic merged-main workflow
passed sixteen distinct checks. The missing PR trigger cause remains unproven.
The merged build matched all 727 source files and 300 runtime output roles, and
all runtime outputs matched delivered #268. Independent final metadata review
passed. No App or Marketing deployment or fresh production readback was performed;
live evidence remains dated #268. Production Native/API routes and publishers
remain off. Retained listing is separate from complete Safe pending/history,
App polling, current authorization and production activation.

### Closed release #268: recipient-first transfer review

Native Send reviews identify their destination as Recipient; composed token
transfer reviews place the full recipient before the token contract. Contract
calls, delegatecalls, zero-value calls, nested calls and Activity retain Target.
Full addresses, saved contact labels, advisory warnings and signed fields remain
unchanged. Independent source review, required checks, all 5,187 unit tests and
forced builds passed. The original Review campaigns passed in Chromium and WebKit,
and token Send passed: 103 captures with independent review of eight current
frames. Token reads remained 24 with peak concurrency two and the exact prior
request multiset. All sixteen source and sixteen distinct merged-main checks
passed; all 727 source files and 300 runtime output roles matched the merged build.

App Worker `58916b36-3d64-4d22-afd8-5e5b9f09d04f` serves the release at 100%.
Independent operational review passed: 158 operator GETs, one App deployment,
no Marketing deployment and 140 exact static responses across four origins
(3,419,106 bytes). Protected settings stayed unchanged. Both expired retained
public pairs remained 404/no-store without renewal or physical-deletion claims.
All eighteen saved process identities and same-numbered groups closed. Native/API
routes and publishers remain off. Complete Safe parity, physical-device and
current authorization proofs remain separate.

### Closed release #267: visible proposal handoff

Review exposes the existing bare proposal download in Approvals while keeping
signed fields collapsed. The same canonical payload, filename, action ID and
handler are retained; collected approval exports remain distinct. The action is
quiet and retains a 44-pixel target. Independent source and selected visual review,
required checks, all 5,187 unit tests and forced builds passed. Review and Quorum
passed in Chromium and WebKit; token and implementation-ABI consumers passed,
producing 145 captures in total. The downloaded original JSON matched the proposal
exactly; controlled wallet and refusal checks remained intact. All sixteen source
and sixteen distinct merged-main checks passed. The merged build matched all 727
source files and 300 runtime output roles.

App Worker `89531819-7ae4-40d4-8539-915705675d8a` serves the release at 100%.
Independent operational review passed: 158 operator GETs, one App deployment,
no Marketing deployment and 140 exact asset responses across four origins
(3,418,950 bytes). Protected settings stayed unchanged. Both retained public pairs
were already expired and remained 404/no-store without renewal or physical-deletion
claims. All nineteen saved process identities and same-numbered groups closed;
used copies are disabled. Native/API routes and publishers remain off. Complete
Safe parity, physical-device and current authorization proofs remain separate.

### Closed release #266: consumed-nonce write refusal

An optional owned Geth/SafeL2 1.3 profile checks ordinary SDK confirmation and
proposal writes after actual nonce consumption, including after restart. The
original signer remains a current owner so that nonce freshness is isolated from
owner removal. Independent source review, local checks and all 5,187 unit tests
passed. The new owned run passed twenty HTTP requests, 114 Worker and 62 setup
RPC attempts (176 total); the original profile separately passed eighteen HTTP,
100 Worker and 62 setup RPC attempts (162 total). Both retained nine traces,
29 receipt calls, three SQL checkpoints, 21 local transactions and six children.
Their 223,243-byte and 209,031-byte reports fit the unchanged 256 KiB ceiling.
Independent saved-result review passed. One exact receipt-indexing response
exercised the existing bounded setup handler and was followed by a successful
same-hash receipt poll without resubmission; the original run had no marker.
All fourteen recorded process identities and same-numbered groups closed.
Final checks, all sixteen source and sixteen distinct main checks and forced
builds passed. The merged build matched all 727 source files and 300 runtime
output roles, and every runtime output matched delivered #265. No App or
Marketing deployment or production readback was performed; live evidence remains
dated #265. This does not change App polling or enable pending/history
compatibility routes. Production Native/API routes and publishers remain off.

### Closed release #265: quieter Send recipient contact action

Send places its existing contact action beside the recipient label on mobile,
retaining a 44-pixel target, full-width input, keyboard focus and shared picker
behavior. Desktop keeps the action beside the input. Independent source and
selected visual review passed. The matched Send campaign passed twenty captures
in six Chromium/WebKit contexts, preserving all original checks and 102 reads;
the existing token campaign passed thirteen captures and 24 reads. A saved token
frame difference was independently narrowed to inherited hover paint and
full-page fixed-nav placement: both detail labels were present, without proof of
lost keyboard focus or a causal Send regression. Earlier review wording was
corrected in a separate immutable clarification; the original evidence remains.

Required checks, all 5,187 unit tests, forced builds and all sixteen source plus
sixteen distinct main checks passed. The merged build matched all 727 source
files and 300 runtime output roles. App Worker
`870b630c-5544-480c-90b6-4f439c428b9d` serves the release at 100% traffic.
Independent operational review passed: 158 GETs, one App deployment, no Marketing
deployment and 140 exact asset responses across four origins (3,418,618 bytes).
Protected settings stayed unchanged; both expired retained pairs remained
404/no-store without renewal or physical-deletion claims. All nineteen recorded
process identities and same-numbered groups closed, and used copies are disabled.
Production Native/API routes and publishers remain off. Physical-device and
complete Safe parity remain separate gates.

### Closed release #264: concurrent confirmation admission

The optional owned SafeL2 1.3 concurrency profile passed with ordinary SDK
confirmations and real Worker/SQLite: thirteen functional HTTP requests, 49 Worker
RPC attempts, three SQL checkpoints, four original local transactions and three
children, which closed. Two confirmations overlapped; a third valid request earned
exact controller-busy 429 without additional RPC. Three historical signatures,
revision three, canonical bytes and fixed expiry survived actual owner removal,
former-owner 422, restart, current-owner retries and a valid same-owner signature
conflict. Physical RPC HTTP peaked at five within the new profile's bound of
eight for two existing product inspection slots. The original SafeL2 1.3 info
profile passed separately with nine HTTP requests and 82 Worker RPCs, retaining
its limits. The first SQL-observed alarm follows the merges and cannot establish
the earlier alarm. Source counter and naming fixes and a formatting-only check
failure were corrected before these runs, without changing the quality baseline.
A named local-consumer CI step is added. Independent saved-result review,
required checks, all 5,187 unit tests and forced builds passed. All sixteen source and sixteen distinct merged-main checks passed;
the merged build matched all 727 source files and 300 output roles. All runtime
outputs match delivered #263, so no App or Marketing deployment or production
readback was performed. Live evidence remains dated #263. Production Native/API
routes and publishers stay off.

### Closed release #263: quieter Overview and batch details

Overview transaction previews remove decorative horizontal rules while retaining
spacing, border-only hover/focus and conflict/gap/source context. Generic Queue
and History batches keep the interpretation badge beside their action count;
named method/target headings, Review, warnings and disclosures remain unchanged.
Independent source and selected visual review passed. The original Overview
campaign passed 66 Chromium/WebKit captures, with all sixty recorded observations
identical to the prior release except six intentional divider checks. The matched
Activity Details campaign passed 24 captures in six Chromium contexts, retaining
68 main and four Review-refresh reads, zero wallet/external calls and no page
errors. Required checks, 139 focused and all 5,187 unit tests, forced builds and
all sixteen source plus sixteen distinct main checks passed. The merged build
matched all 727 source files and 300 runtime output roles.

App delivery and independent operational review passed: Worker
`718375eb-23ef-4d8e-8011-b817908a5ced` serves the release at 100% traffic.
All 140 exact static responses matched across four origins (3,416,922 bytes);
delivery used 158 operator GETs and one App CLI. Marketing was not redeployed and
protected settings stayed unchanged. Both retained pairs returned strict
404/no-store responses after the fixed original expiry, without renewal, fresh
byte-preservation or physical-deletion claims. All nineteen recorded process
identities and same-numbered groups closed; used copies are disabled. Native/API
routes and publishers remain off. These controlled fixtures and selected captures
do not establish physical-device, live-chain or complete Safe parity.

### Closed release #262: Geth current-info versus historical detail

The optional owned SafeL2 1.3 Geth profile passed an ordinary API Kit SafeInfo
read beside historical transaction detail. Current nonce two and threshold two
were checked against the executed transaction's entry threshold one. All
seventeen raw RPC responses and the SDK's nine fields were independently
reviewed, along with signed transactions, traces and SQLite checkpoints.
The new run passed nineteen functional HTTP requests, 117 Worker and 63 setup
RPC attempts; the original profile passed separately with eighteen HTTP requests,
100 Worker and 59 setup attempts. Each used nine traces, 21 local transactions,
three checkpoints and six direct children, which closed.

The first owned attempt stopped at a setup receipt-indexing race before the new
read. Its failed evidence remains separate. The narrow setup-only handler uses
the existing bounded poll; neither successful run exercised that error branch.
Required checks, all 27 focused tests, all 5,187 unit tests and forced builds
passed, followed by sixteen source and sixteen distinct main checks. All 727
source files and 300 output roles matched the merged build; all runtime outputs
also match the last verified #261 release. No App or Marketing deployment or
fresh production readback was performed. The prior live/retention evidence
remains dated #261. Production Native/API routes and publishers remain disabled;
complete pending/history, current execution authority and finality remain
separate gates.

### Closed release #261: compact holdings labels

Collapsed holdings labels now occupy at most two lines, with full text retained
in the title and existing details disclosure beside the exact contract address.
Transaction Review retains the full symbol. Source and selected visual review
passed. Existing token, Assets and Overview campaigns passed with 13, 34 and 66
captures (113 total), with unchanged request behavior and no additional label
reads. Required checks, all 5,187 unit tests and forced builds passed, followed by
sixteen source and sixteen distinct main checks. All 727 source files and 300
output roles matched the merged build.

App delivery and independent operational review passed: 158 operator GETs, one
App CLI, and 140 exact static responses across four origins (3,417,640 bytes).
Marketing was not redeployed and protected settings stayed unchanged. Both
retained pairs returned strict 404/no-store responses after the fixed original
expiry; nothing was renewed and no fresh preservation or physical deletion is
claimed. Thirteen named Node identities plus the separate metadata Python
identity closed, and used copies are disabled. Production Native/API routes and
publishers remain off; device, live execution and complete Safe parity gates stay
separate.

### Closed release #260: simpler Send form

The shared native/token Send form removes the static review-before-approval
reminder and its unused styles. Steps, Review button, balance/block evidence,
calldata warnings, errors and all controls remain. The matched Send campaign
passed six Chromium/WebKit contexts and 18 captures; the existing token campaign
passed with 13 captures. Independent source and selected visual review passed.
Required checks, all 5,187 unit tests and forced builds passed, followed by all
sixteen source and sixteen distinct main checks. The merged build matched all
727 source files and 300 output roles.

App delivery and independent operational review passed: 158 operator GETs, one
App CLI, and 140 exact static responses across four origins (3,417,292 bytes).
Marketing was not redeployed. Protected settings stayed unchanged. Both retained
capture/observation pairs returned strict 404/no-store responses after their
original expiry, without renewal; these establish public unavailability, not
fresh byte preservation or physical deletion. Thirteen named Node identities
and the separate metadata Python identity closed, and used copies are disabled.
Production Native/API routes and publishers remain off. Device testing, public
execution proof and complete Safe parity stay separate.

### Closed release #259: native retained-list CLI

The explicit owned-loopback `native-list` command reads one bounded page from the
existing retained-proposal endpoint. It reports retained coverage and an explicit
cursor, without assigning pending or execution status, allocating a nonce,
following pages or retrying. A shared bounded transport retains the existing
execution-reference behavior. Source review passed after adding page-wide hash
identity checks. All 39 focused tests and the 5,187-case unit suite passed, along
with required checks and the forced build. Three real compiled CLI processes
against owned SafeL2 1.3, Worker and SQLite passed before owner removal, after
removal and after restart: twelve functional HTTP requests, unchanged 82 Worker
RPC calls, three checkpoints and four local transactions. Retained metadata
stayed unchanged; the CLI made no RPC or signing calls. The final formatted
profile and original SafeL2 1.3 profile both passed, and required checks passed
again. All sixteen source and sixteen distinct main checks passed. The merged
build matched all 727 source files and 300 output roles; only the CLI changed
(22 compiled leaves). App, backend, Core and Marketing remain byte-identical to
#258, so no App or Marketing deployment or production readback was performed.
The prior retained-data proof remains dated #258; its original expiry is now
historical, with no fresh preservation or renewal claim. Production routes and
publishers remain disabled.

### Closed release #258: transaction chooser hierarchy

The chooser groups Send, Contract interaction and Batch under Create, and places
Import Safe JSON and Open transaction under Open existing with quieter borders.
Descriptions, action order, callbacks, first focus and dismissal behavior remain
in place. Hover changes the border without changing the row background.

A local pinned upstream Default story and the released Safu counterpart now have
1280 by 900 light captures. The upstream fixture uses a locally fulfilled pinned
official network image; it is separate from hosted UI and never invokes the
Send journey. Safu's retargeted whole AccountWorkspace baseline passed eight
contexts and 56 images across both browsers. The candidate matched-light and
original-dark campaigns passed sixteen contexts and 112 captures, with selected
frames independently reviewed. All 5,148 unit tests, required checks, forced
builds and sixteen source plus sixteen distinct main checks passed. No Swap
feature, physical-device fit or full Safe parity is implied.

The first delivery verifier refused a stale local self-path guard after three
protected GETs and before retained-data GETs; no deployment occurred in that
attempt. Its failed evidence is preserved. A fresh corrected verifier namespace
passed normal App delivery and before/after checks. All 140 static responses
matched across four origins, totaling 3,418,230 bytes. Including the failed
reads, delivery used 161 operator GETs and one App CLI; Marketing was not
redeployed. Original retained bytes, proposal and expiry, storage identities and
protected settings remained intact. Independent operational review passed and
sixteen named process identities/groups closed. Production Native/API routes
and publishers remain disabled; Marketing content was checked while its version
metadata remains dated #253.

### Closed release #257: SafeL2 1.3 current-info checks

The owned Anvil profile passed with official SafeL2 1.3.0, unmodified API Kit
5.0.4 and real Worker/SQLite. Actual owner removal advanced the nonce; ordinary
SafeInfo reflected the changed owners before and after Worker restart. The exact
removed-owner signature refused with 422, and `getNextNonce` still refused at the
dependent pending-list 501. Nine functional HTTP requests, 82 Worker RPC calls,
three checkpoints and four local transactions stayed within the existing bounds.
The original Safe 1.5 current-info profile passed separately. Independent source
and saved-result review passed. Required checks, all 5,148 unit tests and forced
builds passed, followed by sixteen source and sixteen distinct main checks. All
296 runtime output roles match #256 and the deployed #255 release, so no
deployment or fresh production readback was performed. Production Native/API
routes and publishers remain disabled; this is separate from Geth historical
entry proof.

### Closed release #256: header text regression checks

Row-header checks now require nonempty visible semantic text, complete text
ranges and stable typography through mouse and keyboard disclosure transitions.
Compact Queue may lead with the amount while its type label is accessibility-only;
the first broader test caught and corrected an assumption that the type label
was always visible. Incoming checks include the first closed-to-open transition
and ten existing later states, preserving mounted fields, focus and request work.

Chromium's full Activity campaign, both engines' dark/light mixed History cases
at four widths, and both engines' incoming cases at 390/1280 passed. Independent
source and saved-result review passed. The full WebKit Activity campaign passed
in CI. The full test task passed: 5,148 Vitest cases, with ten of sixteen
tasks cached. The forced build's 296 output roles match the closed #255 release
exactly. All sixteen source and sixteen distinct main checks passed, and the
merged build preserved those outputs. No deployment or fresh production readback
was performed; the latest live evidence remains the closed #255 release.

Observed link hover underlines and logical DOM ranges do not establish a CSS
defect or pixel-perfect physical-device fit. Product styling remains unchanged.

### Closed release #255: Review approval declutter

Review groups approval files and owners inside the Approvals card, removing a
second decorative outline. The existing disclosure, handlers, warnings and
approval/execution conditions remain in place.
The sole synthetic Proposal opened marker also omits empty time and creation
placeholders in compact Review. Imported provenance, missing times on real events,
multi-event warnings and the noncompact activity log remain explicit.

Required checks, the full test task and the forced build passed. Combined
Chromium/WebKit Review captures contain 84 measurements and 90 PNGs, with keyboard
and action-order checks passing. The pre-existing fixed-navigation full-page
stitch overlap remains a capture limitation; these are not physical-device tests.
Selected candidate and baseline images passed independent visual review.
The first PR CI run failed both Activity browser shards because their broad
owner-approval selector also counted owner rows newly nested in the card. The
consumer now selects the decision section explicitly, retaining the assertion
that exactly one decision control exists. The failed run remains separate from
qualification of the corrected consumer. Its full Activity campaigns passed in
both engines after correction, with 51 scenario measurements per engine and no
captured external requests, wallet calls or browser errors.

All sixteen corrected source and sixteen distinct main checks passed. A fresh
merged build matched all 724 source files and 296 output roles. Normal prebuilt
App delivery passed 158 operator GETs: nine before, nine after and 140 exact
asset responses totaling 3,416,554 bytes across four origins, with one App CLI and
zero Marketing CLI. Independent operational review passed; twelve recorded
process groups closed. Original retained data, proposal, expiry and protected
settings stayed unchanged. Marketing content was checked; its version metadata
remains dated #253. Production Native/API routes and publishers remain disabled.

### Closed release #254: owned SafeL2 1.3 qualification

An explicit local SafeL2 1.3.0 profile passed with real Geth, Worker, SQLite, CLI
reference attachment and API Kit 5.0.4. It preserves the separate 1.5 profile and
refuses unknown profiles or runtime variants. The basic transaction had an outer
success and inner failure; the retained success proved threshold one at entry
versus two at block end. A matching legacy event from a fake runtime refused.

The first report export exceeded its unchanged byte cap and remains a failed
run. The corrected report retains all signed transaction wires and raw receipts,
summarizing only duplicate calldata. The accepted run used 161 RPC attempts,
nine traces, 18 functional HTTP requests and 21 local transactions; all seven
recorded process groups closed. Its 208,981-byte report and a separate offline
wire/ABI check preserve the evidence. All 5,145 Vitest cases, focused tests, types,
required checks and the forced build passed. All sixteen source and sixteen
main CI checks passed, and the fresh merged build matched all 724 source files and
296 output roles. Normal prebuilt App delivery passed 158 operator GETs: nine
before, nine after and 140 matching asset responses totaling 3,416,096 bytes
across four origins, with one App CLI and zero Marketing CLI. Independent
operational review passed; twelve recorded deployment process groups closed.
Original retained data, proposal, expiry and protected settings stayed unchanged.
Marketing content was freshly checked; its version metadata remains dated #253.
Production Native/API routes and publishers remain disabled; unsupported
pending/history and next-nonce reads still refuse.
See the [owned profile and limits](native-owned-chain-qualification.md#separate-experimental-safel2-13-profile).

### Closed Marketing release #253

The homepage example hides its decorative account-header divider while retaining
the one-pixel footprint, spacing, typography, corners and example content. The
before and candidate campaigns each generated eight Chromium/WebKit scenes
across Overview and Architecture at desktop and narrow widths; four candidate
images were independently inspected. All eight saved geometry and interaction
results matched baseline exactly. Offline checks, the fresh tooling integrity
check and ownership controls passed.

Required checks, the forced build, the production Marketing build and all sixteen
source plus sixteen distinct main CI checks passed. All 724 source files and 296
output roles matched the fresh merged build. Fifteen local jobs included a local
preflight for 26 planned GETs, with zero network requests. Normal prebuilt delivery
used one Marketing CLI and zero App CLI, with 46 operator GETs: ten before, ten after and 26 matching
asset responses totaling 319,608 bytes across two origins. Independent operational
review passed. The App version, protected settings, original retained data,
proposal and fixed expiry remained unchanged. Native/API routes and publishers
remain disabled.

The baseline preserves an unrelated capture discrepancy: selected Architecture
full-page images show Skip to content despite the passive pre-capture measurement
reporting it unfocused and above the viewport. That does not establish a product
regression or physical-device fit; it remains an unresolved capture limitation.

### Closed tooling release #251

The repository updates pnpm to 12.15.0, cf to 1.0.0-beta.23 and Wrangler to
4.153.0. The published Cloudflare CLI bundles contain Undici 7.30.1 and Zod
4.6.6, including the reviewed fixes; an external dependency override alone did
not replace the older bundled implementations. This identifies affected local
tooling, without establishing exploitation or exposure in the deployed Worker.
Node remains on the patched 26.12.1 release.

The one-day dependency quarantine remains enabled. Six exact version exceptions
cover these reviewed CLI releases and their required Miniflare, runtime-types,
config and build-output-utils versions. No package-wide or wildcard exemption
is added. The Site manifest changes its protected quality fingerprint; only
that fingerprint and the explicit CI migration pair change, retaining the
original scan scope and zero accepted findings. Four overrides for retired
Miniflare/config versions are removed; the new dependencies naturally resolve
to patched Undici 7.30.1 and Zod 4.6.6. The compiler temporary-file and AJV URI
parser overrides remain.

The installed CLI sources matched all 272 selected published source files
(28,503,111 bytes), including the reviewed fixes. The frozen install, required
checks, forced build and all 5,128 Vitest cases passed. The package audit reported
zero known advisories across 591 dependencies. The actual owned Geth / Worker /
SQLite / CLI-reference / API Kit inner-failure consumer also passed with the new
Wrangler and Workerd graph: 163 RPC attempts, nine traces, eighteen HTTP calls
and all six recorded children closed. This remains local owned qualification.
All sixteen source and sixteen distinct main CI checks passed. Independent
review confirmed that the fresh merged build matched all 724 source descriptors
and that all 296 output roles were identical to closed release #250. The existing
App deployment is retained: this tooling release made no App or Marketing CLI
deployment and no new provider readback. Its Worker/version evidence remains
the separately closed #250 record.

Primary release notes: [pnpm 12.15.0](https://github.com/pnpm/pnpm/releases/tag/v12.15.0),
[Wrangler 4.153.0](https://github.com/cloudflare/workers-sdk/releases/tag/wrangler@4.153.0)
and the [Node security release](https://nodejs.org/en/blog/vulnerability/october-2026-security-releases).
The [pnpm age policy](https://pnpm.io/settings/dependency-resolution#minimumreleaseageexclude)
supports exact version exceptions.

### Closed release #252

The native Exact base units disclosure keeps the visible amount, Amount label
and summary anchored as it opens and closes. The Review-only layout preserves
the closed appearance, exact values, token qualification, keyboard focus and
existing read ledger. Activity rows and shared disclosure styles are unchanged.

The original layout reproduced movement at all six tested widths in Chromium
and WebKit, including a wrapped disclosure at the tightest widths. The first
candidate fixed the amount but still moved wider labels; those failures remain
preserved. The corrected candidate passed all twelve cases, with zero measured
movement and exactly matching closed text positions. Eight current expanded
images passed independent visual review. Required checks and all 5,128 Vitest
cases passed. The final forced build and all sixteen source plus sixteen
distinct main CI checks passed. The fresh merged build matched 724 source files
and 296 output roles, including the accepted rendered outputs.

Normal prebuilt delivery used the qualified Cloudflare tooling and passed 158
operator GETs: nine before, nine after and 140 matching asset responses totaling
3,416,108 bytes across four origins, with one App CLI and zero Marketing CLI.
Independent operational and terminal reviews passed. Original retained data,
proposal, fixed expiry and protected settings remained unchanged. Native/API
routes and publishers remain disabled. This is scoped Review evidence rather
than complete hosted parity or physical-device qualification.

### Closed release #250

Compact asset rows align names, native-asset details and expanded addresses.
At the narrowest widths, smaller logos and tighter spacing preserve room for
balances and Send controls without changing fonts, exact quantities or actions.
The Overview check accepts the intended compact icon sizes while retaining its
existing recovery, ranking and native navigation assertions.

The current Assets and Overview campaigns passed in Chromium and WebKit,
generating 100 images. Twenty-two selected frames passed independent visual
review. Earlier wrapping failures and a Linux CI spacing failure were preserved;
the corrected source passed all 5,128 Vitest cases, required checks, the forced
build and sixteen source plus sixteen distinct main CI checks.

The merged build matched 724 source files and 296 output roles. Normal prebuilt
delivery passed 158 operator GETs: nine before, nine after and 140 matching asset
responses totaling 3,414,894 bytes across four origins, with one App CLI and zero
Marketing CLI. Independent operational and terminal reviews passed. Original
retained data, proposal, fixed expiry and protected settings stayed unchanged.
Native/API routes and publishers remain disabled. These controlled browser
results do not establish complete hosted route parity or physical device fit.

### Closed release #249

The experimental owned execution-detail profile reports executed true and success
false for a matching canonical Safe inner-failure event. It retains exact runtime,
transaction-entry and repeated receipt checks. Tracer collection failures refuse
separately from handled EVM faults; CLI execution still requires proven success.
Native/API routes and publishers remain disabled in production.

All 5,128 Vitest cases, required checks, the forced build and all sixteen source
and sixteen distinct main CI checks passed. The owned Geth / Worker / SQLite /
CLI-reference / unmodified API Kit 5.0.4 consumer passed a real failing Safe
self-call, consumed nonce, unchanged threshold, restart, CAS and fixed-expiry
checks. Its 163 RPC attempts and nine traces stayed within the separately
declared optional profile. Source and local-gate reviews passed independently;
the runtime report also received a separately identified source-author review.

The merged build matched 724 source files and 296 output roles. Normal prebuilt
delivery passed 158 operator GETs: nine before, nine after and 140 matching asset
responses totaling 3,413,394 bytes across four origins, with one App CLI and zero
Marketing CLI. Independent operational and terminal reviews passed. Original
retained data, proposal, fixed expiry and protected settings stayed unchanged.
Owned local qualification does not establish remote-provider replay, historical
owner authority, finality, full API compatibility or production activation.

### Closed release #248

Assets and Settings use the existing quiet import-completion treatment when
idle; pending work, errors and recovery remain visible. Owner rows drop their
decorative divider while keeping action borders, spacing and focus. A dated
hosted Settings and Address book reference supplement records its limited scope.

The account and Assets campaigns passed in Chromium and WebKit. They generated
90 images; 23 selected images passed independent visual review. Account results,
Assets request budgets and existing geometry/refusal checks remained unchanged.
Required checks, all 5,111 Vitest cases, the forced build and all sixteen source
and sixteen distinct main CI checks passed. The merged build matched 724 source
files and 296 output roles.

Normal prebuilt delivery passed 158 operator GETs: nine before, nine after and
140 matching asset responses totaling 3,413,124 bytes across four origins, with
one App CLI and zero Marketing CLI. Independent operational and terminal reviews
passed. Original retained data, proposal, fixed expiry and protected settings
remained unchanged. Native/API and publishers remain disabled; full hosted
parity, live holdings and physical devices remain separate gates.

### Closed release #247

The compact New transaction icon treatment now extends through the existing
850 px breakpoint, keeping longer Safe names readable above Review. The same
native button, accessible name, title, keyboard focus and click behavior remain.

The existing scoped Review campaign passed in Chromium and WebKit at 320, 340,
390, 600, 620 and 621 px. All twelve generated images passed independent visual
review. At 621 px the complete name fits three lines and the 44 px square action
has no overlap or clipping. The 192 controlled API requests, including twelve
inspections, are unchanged. This is scoped Review evidence, separate from the
full Overview campaign, live data and physical devices.

Required checks, all 5,111 Vitest cases, the forced build and all sixteen source
and sixteen distinct main CI checks passed. The fresh merged build matched 724
source files and 296 output roles. Normal prebuilt delivery passed 158 operator
GETs: nine before, nine after and 140 matching asset responses totaling 3,413,260
bytes across four origins, with one App CLI and zero Marketing CLI. Independent
operational and terminal reviews passed. Original retained bytes, proposal,
fixed expiry and protected settings stayed unchanged; Native/API and publisher
activation remain disabled.

### Closed release #246

Top assets places its native View all link in the heading. Assets reuses the
existing portfolio value and pricing-coverage context without extra reads or
duplicate Send/Receive actions. Repeated asset-row rules are removed; spacing,
exact expanded quantities and meaningful uncertainty labels remain.

Both complete Chromium/WebKit campaigns passed after the styling change:
100 screenshots were generated and ten default/expanded desktop/narrow frames
passed independent visual review. Native Enter navigation, heading focus,
value/coverage continuity and existing request/geometry/refusal checks passed.
Required checks, all 5,111 Vitest cases and the forced build passed, followed by
all sixteen source and sixteen distinct main CI checks.

The frozen merged build matched 724 source files and 296 output roles. Normal
prebuilt delivery passed 158 operator GETs: nine before, nine after and 140
matching asset responses totaling 3,413,260 bytes across four origins, with one
App CLI and zero Marketing CLI. Independent operational and terminal reviews
passed. Original retained bytes, proposal and `2026-10-27T04:25:22.793Z` expiry
and protected settings stayed unchanged. Native/API and publisher activation,
complete hosted parity, real holdings and physical devices remain separate.

### Closed release #245

The owned execution-detail implementation adds an explicit CLI reference and a
fresh true-only API Kit detail read. Its initial loopback Geth profile remains
experimental; Native/API routes and publishers stay disabled in production.
The real local Geth, Worker, SQLite, CLI and API Kit consumer passed, including
historical threshold changes, fake-runtime refusal, concurrent attachment,
idempotence, restart and fixed-expiry checks. This does not qualify remote
providers, historical owner lists, finality or complete Safe API compatibility.

Required checks, the forced build and 5,111 Vitest cases passed. All sixteen
source and sixteen distinct main CI checks passed. The frozen merged build
matched 724 source files and 296 output roles, including CLI outputs. Normal
prebuilt deployment and 158 operator GETs passed: nine before, nine after and
140 exact asset responses totaling 3,412,592 bytes across four origins, with
one App CLI and zero Marketing CLI. The earlier BEFORE pin mismatch stopped
before retention requests; its failure is preserved. The corrected resume reused
the successful protected readback and made only the remaining six GETs.

Original retained bytes, proposal and `2026-10-27T04:25:22.793Z` expiry and
protected settings stayed unchanged. Local owned-chain proof, CI, deployment,
served bytes and production activation remain separate evidence.

### Closed release #244

Native disclosures share a transparent hover outline and inward offset while
preserving keyboard focus, card geometry and action boundaries. All sixteen
source and sixteen distinct main checks passed. The frozen build matched 717
source entries and 275 output roles. Deployment and independent closure passed
158 operator GETs, one App CLI and zero Marketing CLI; all 140 asset responses
were 200 and matched 3,406,964 bytes across four origins. The App Worker serves
100% traffic.

Original retained bytes, proposal and `2026-10-27T04:25:22.793Z` expiry and
protected settings stayed unchanged. Native/API and publisher activation remain
disabled. Complete hosted, device and public-chain signing acceptance remain
separate.

### Closed release #243

Batch Review removes three decorative dividers while preserving card and action
borders, spacing, keyboard focus and warnings. Shared importer and composer styles
remain unchanged.

Four local jobs passed. The existing mixed-batch campaign passed six
Chromium/WebKit contexts with 120 controlled API requests, 24 inspections and no
wallet or external requests or browser errors. Thirty images were generated;
eight selected frames passed independent visual review. All sixteen source and
sixteen distinct main checks passed.

The frozen build matched 717 source entries and 275 output roles: 992 roles and
22,116,612 bytes. Deployment passed 158 operator GETs, including 140 exact asset
responses totaling 3,409,948 bytes across four origins, with one App CLI and zero
Marketing CLI. Independent operational and terminal reviews passed.

Original retained bytes, proposal and `2026-10-27T04:25:22.793Z` expiry and protected
settings stayed unchanged. Native/API and publisher activation remain disabled.
Complete hosted, device and public-chain signing acceptance remain separate.

### Closed release #242

Imported Builder provenance keeps the same inset through collapsed, hovered,
focused and expanded Review states. Its decorative divider is removed; the
shared importer and Batch Composer styles remain unchanged.

Four local jobs passed on the final source. The existing mixed-batch campaign
passed six Chromium/WebKit contexts with 120 controlled API requests, 24
inspections and no wallet or external requests or browser errors. It generated
30 images; four selected frames passed independent visual review. All sixteen
source and sixteen distinct main checks passed.

The frozen merged build matched 717 source entries and 275 output roles:
992 roles and 22,114,730 bytes. Deployment passed 158 operator GETs, including
140 exact asset responses totaling 3,409,570 bytes across four origins, with
one App CLI and zero Marketing CLI. Independent operational and terminal reviews
passed. A local cleanup verifier required a path correction after BEFORE; its
failure remains recorded, with no repeated provider requests.

Original retained bytes, proposal and `2026-10-27T04:25:22.793Z` expiry and
protected settings stayed unchanged. Native/API and publisher activation remain
disabled. Complete hosted, device and public-chain signing acceptance remain
separate.

### Closed release #241

Composed transaction Review uses expandable Safe details when the current header,
network, Safe snapshot and inspected proposal match. Imported Builder calls,
recovered proposals, specialized reviews and stale or mismatched contexts keep
the full account strip. Full addresses and all transaction checks remain available.

Nine local jobs passed on the final revision. They generated 168 images; ten
selected frames passed independent review. The Builder-import regression failed
on the previous layout and passed in six Chromium/WebKit contexts, preserving
120 controlled API requests, 24 inspections and zero wallet/external requests
or browser errors. The earlier source-CI failure remains historical evidence.
All sixteen source and sixteen distinct main checks passed.

The frozen merged build matched 717 source entries and 275 output roles:
992 roles and 22,109,119 bytes. App and staged App assets changed and matched;
Core, service, Site and Marketing outputs stayed equal to #240. Deployment passed
158 operator GETs, including 140 exact asset responses totaling 3,409,248 bytes
across four origins, with one App CLI and zero Marketing CLI. Independent
operational and terminal reviews passed.

The original capture, observation, proposal and `2026-10-27T04:25:22.793Z` expiry
were preserved without renewal or source/RPC work in the retention checks.
Protected settings stayed unchanged. Native/API and publisher activation remain
disabled; full hosted, device and public-chain signing acceptance remain separate.

### Closed release #240

Contract forms use one accessible raw-unit explanation for integer arguments and
remove the decorative footer divider. Address, text and byte help, validation and
encoding remain unchanged.

The existing contract-feedback campaign passed eleven scenarios, including
invalid-value refusal with no inspection and exact corrected Review. The existing
mixed-batch campaign passed six Chromium/WebKit contexts with 24 inspections; the
ABI campaign passed four viewport widths. The campaigns generated 44 images;
twelve selected frames passed independent visual review. Those six local jobs
retain their original source epoch. Final source differed only in documentation;
all other 716 source entries were identical, and a fresh required check passed
on the final epoch. All 32 distinct source/main CI checks passed.

A frozen install and forced merged-main build matched all 717 source entries and
275 output roles: 992 roles and 22,097,356 bytes. App and staged App assets changed
and matched each other; Core, compiled service, Site and Marketing remained equal
to #239. Nine BEFORE, nine AFTER and 140 static GETs passed: 158 operator GETs,
one App CLI and zero Marketing CLI. All static responses were 200 and matched
3,406,830 qualified bytes across four origins. Independent operational and
terminal metadata reviews passed.

The original 4,340-byte capture, 1,789-byte observation, proposal bytes and
`2026-10-27T04:25:22.793Z` expiry were preserved without TTL renewal or source/RPC
work in the retention checks. CPU 250, three namespace identities and the
Alchemy server-secret binding stayed unchanged. Native/API, publishers,
diagnostics, observability, logs and traces remain off; invocation logging
stays configured true. Recorded owned processes closed and used copies were
disarmed. These checks do not establish complete hosted or device parity.

### Closed combined release #238/#239

Contacts Send preserves the current Safe, saved recipient and temporary return
state. Cancel restores the search and editor draft/error. Keyboard focus returns
to the original Send action, or to Contacts search if another tab removed that
contact. Intentional recipient edits continue as manual Send. Native-value CALL
summaries now say Send; non-native and unknown-call qualifications remain.

The full final Contacts campaign passed in Chromium and WebKit at 1280, 390 and
320 px, with 17 controlled API requests per context. Twelve fresh Send/Cancel
frames passed independent visual review. The missing-contact focus regression
failed on the old behavior and passed after the one-line fallback. Earlier #238
campaigns retain their original source epoch. Required check, workspace tests and
forced build passed, followed by all 32 distinct #239 source/main CI checks.

The immutable build matched 717 source entries and 275 output roles: 992 roles
and 22,093,278 bytes. App and staged App assets changed and matched; Core,
compiled service, Site and Marketing outputs remained equal to #237. Nine
BEFORE, nine AFTER and 140 static GETs passed: 158 operator GETs, one App CLI and
zero Marketing CLI. All 140 static responses were 200 and matched 3,406,364
qualified bytes across four origins. Independent operational review passed.

The original 4,340-byte capture, 1,789-byte observation, proposal bytes and
`2026-10-27T04:25:22.793Z` expiry were preserved without TTL renewal or source/RPC
work. CPU 250, three namespace identities and the Alchemy server-secret binding
were unchanged. Native/API, publishers, diagnostics, observability, logs and
traces remain off; invocation logging stays configured true. Recorded owned
processes closed and used copies were disarmed. Full hosted parity, physical
devices and public-chain signing remain separate gates.

### Closed release #237

Batch descriptions avoid repeating the implementation qualification when its
constraint remains visible; the owned History filter uses Apply for its submit
action. Exact fields, interpretation warnings, source
evidence and authority checks remain unchanged.

Twelve local jobs qualified the release: fresh check, forced build, workspace tests
and the complete two-engine incoming-transfer campaign on the final working epoch,
plus eight earlier Review, Activity, mixed-History and quorum browser campaigns.
The only change between those epochs was three incoming-test submit labels;
all other 716 source files were identical. Those eight browser runs retain their
original epoch. An earlier source-CI failure from the stale selectors remains
preserved. Local campaigns generated 310 images; fifteen selected frames were
independently reviewed. These fixtures do not establish genuine hosted or complete
workflow parity.

All 32 distinct source/main CI checks passed. The immutable build matched 717
source entries and 275 output roles: 992 roles and 22,044,471 bytes. App and staged
App assets changed and matched each other; Core, compiled service, Site and
Marketing outputs remained equal to #236. Nine BEFORE, nine AFTER and 140 static
GETs passed: 158 operator GETs, one App CLI and zero Marketing CLI. All 140 asset
responses across four origins were 200 and matched 3,401,444 qualified bytes.

The original 4,340-byte capture, 1,789-byte observation, proposal bytes and
`2026-10-27T04:25:22.793Z` expiry were preserved without TTL renewal or source/RPC
work. CPU 250, three namespace identities and the Alchemy server-secret binding
were unchanged. Native/API, publishers, diagnostics, observability, logs and
traces remain off; invocation logging stays configured true. Recorded owned
processes closed and used copies were disarmed.

### Closed release #236

Review's full Safe transaction hash now supports native keyboard focus and exact selection with the existing focus style. No clipboard API or signing action is added.
Seven local jobs passed at one source epoch: check, workspace tests, forced build, and Review/quorum in Chromium and WebKit.
Each Review campaign recorded 20 hash facts, 45 layout PNGs and 42 geometry measurements; the PNGs precede the hash-focus checks.
All 32 distinct source/main CI checks passed. The immutable build matched 717 source entries and 275 output roles: 992 roles and 22,038,971 bytes.
App assets changed; Core, compiled service, Site and Marketing outputs stayed equal to #235.
Nine BEFORE, nine AFTER and 140 static GETs passed: 158 operator GETs, one App CLI and zero Marketing CLI.
All 140 asset responses were 200 and matched 3,401,294 qualified bytes across four origins.
The original 4,340-byte capture, 1,789-byte observation, proposal bytes and `2026-10-27T04:25:22.793Z` expiry remain unchanged, without TTL renewal or source/RPC work.
CPU 250, three namespace identities and the Alchemy server-secret binding are preserved. Native/API, publishers, diagnostics, observability, logs and traces remain off; invocation logging stays configured true.
Recorded owned processes closed and used copies were disarmed. Operational and terminal evidence are independently closed.

### Closed release #235

PR #235 puts the existing expanded Queue actions before Audit, matching History.
History's owned Escape closes its filter and restores trigger focus without
changing the draft or applied filter. Child-consumed and composing key events
keep their existing behavior; exact fields, provenance, refusals and action guards
remain unchanged.

Four Chromium/WebKit Activity and mixed-History campaigns passed on the first
working epoch, generating 174 images; selected changed Queue and History frames
were independently reviewed. A later unit-only correction updated four stale
Queue ordering expectations. All other 716 source files stayed identical;
browser results retain their original epoch rather than becoming new runs. The
final epoch passed required check, workspace tests and forced build. All 32
distinct source/main checks passed. The immutable build reproduced 717 source
entries and 275 output roles: 992 roles and 22,031,111 bytes. App assets changed;
Core, compiled service, Site and Marketing outputs remained literal #234.

One App deployment passed nine BEFORE, nine AFTER and 140 static GETs: 158
operator GETs, one App CLI and zero Marketing CLI. AFTER independently verified
Worker `8c57ca00-1fa4-47dc-a97f-94c74e7fdab8` at 100% traffic. All 140 asset responses across four origins
were 200 and matched 3,400,946 qualified bytes. The original 4,340-byte capture,
1,789-byte observation, proposal bytes and `2026-10-27T04:25:22.793Z` expiry were
preserved without TTL renewal or source/RPC work. CPU 250, three namespace
identities and the Alchemy server-secret binding were unchanged. Native/API,
publishers, diagnostics, observability, logs and traces remain off; invocation
logging stays configured true. Recorded owned processes closed and used copies
were disarmed. Operational and terminal evidence are independently closed.
Marketing's version remains historical; its 26 asset rows were freshly verified.

### Closed release #234

PR #234 deploys the bounded SafeInfo read behind the existing disabled Native/API
gates. All 32 distinct source/main checks passed. The immutable build matched
716 source entries and 275 output roles: 991 roles and 22,014,116 bytes. Only the
service Worker bundle and map changed; App, Core, Site and Marketing outputs
remain literal #233. Its deployment `8ebb549e-4254-42b1-88de-86d47bfbce3f` at
`2026-10-26T00:44:35.843083Z` placed Worker
`c2d322a2-8a30-482a-86a6-910e58f90cc5` at 100% traffic.

Nine BEFORE, nine AFTER and 140 static GETs passed: 158 operator GETs, one App CLI
and zero Marketing CLI. All 140 asset responses were 200 and matched 3,400,144
qualified bytes. The original 4,340-byte capture, 1,789-byte observation, proposal
bytes and `2026-10-27T04:25:22.793Z` expiry remain unchanged without TTL renewal.
CPU 250, three namespace identities and the Alchemy server-secret binding were
preserved. Native coordination, owner API, publishers, diagnostics, observability,
logs and traces remain off; invocation logging stays configured true. Known
owned processes closed and used copies were disarmed. Marketing version metadata
remains historical; 26 static asset rows were freshly checked.

Keyboard recovery and Queue action placement were separate source-reviewed UI
candidates at release #234. Their later qualification and delivery are recorded
under #235 above; #234's evidence and disabled activation state remain unchanged.

### Prior release #233

PR #233 makes expanded Activity native amounts use the surrounding human-readable
font and numeric style while retaining exact quantity/unit text and detailed raw
fields. Four whole Chromium/WebKit Activity and mixed-History campaigns generated
174 PNGs (47 + 47 + 40 + 40); targeted native-amount frames were independently
reviewed. Header stability, hover/focus, raw/refusal cases and request ledgers
passed. This is not an all-image identity or all-174-personally-viewed claim.
The three earlier browser failures remain preserved; final source passed the
required check, build, workspace tests and all 32 source/main checks. Its immutable
build matched 714 source entries and 275 output roles. App assets changed;
Core, compiled service and Marketing outputs stayed equal to #232.

One App deployment closed with nine BEFORE, nine AFTER and 140 exact static GETs:
158 operator GETs and one App CLI, zero Marketing CLI. All 140 asset responses
across four origins were 200 and matched 3,400,144 qualified bytes. The original
4,340-byte capture and 1,789-byte observation, proposal bytes and
`2026-10-27T04:25:22.793Z` expiry were preserved without a TTL renewal. CPU 250,
three namespace identities and the Alchemy server-secret binding were unchanged.
Native coordination, owner API, publishers, diagnostics, observability, logs and
traces remain off; the configured invocation-logging flag stayed true. Known
owned processes closed and used copies were disarmed. Marketing version metadata
was not refreshed; its 26 static asset rows were freshly verified.

### SafeInfo deployed contract and dated local qualification

Release #234 implements authenticated, chain/Safe-scoped
`GET /v1/safes/{safe}/` with nine validated fields. A read uses at most 17 client
RPC methods and four in flight, complete extensions and official runtime checks,
with matching opening/final numeric-height headers. It refuses 1.4.0, incomplete
modules and malformed peers; observed metadata does not authorize signing, quorum
or execution. Production Native/API gates remain off. See the exact
[contract and dated local evidence](safe-client-qualification.md#safeinfo-qualification-and-release-234).

Its fixed code epoch passed check, 76 focused cases, ten forced build tasks and
sixteen workspace test tasks, including 1,493 service tests in 36 files. Five
injected SDK profiles passed 90 requests; the original four-HTTP and seven-HTTP
owned profiles passed again, and the new SafeInfo profile passed nine HTTP,
82 Worker RPC reads and three checkpoints. These local counts retain their
original code epoch; later #234 CI, immutable qualification and deployment are
recorded separately above. Neither evidence category activates Native/API routes.

### Prior release #232

PR #232 deploys bounded retained-confirmation history for API Kit 5 behind the
existing disabled native/API gates. Local qualification is recorded
[separately](safe-client-qualification.md).
All sixteen source and sixteen distinct main checks passed. The fresh immutable
build matched all 714 qualified source entries and 275 generated output roles;
only the service Worker bundle and map changed among the compiled roles. Core,
App static and Marketing assets stayed unchanged.

One App deployment passed nine BEFORE, nine AFTER and 140 exact static GETs:
158 operator GETs and one App CLI, with the new Worker at 100% traffic. All 140
asset responses across four App/Marketing origins were 200 and matched qualified
bytes/SHA-256 (3,399,936 bytes). Original 4,340-byte capture and 1,789-byte
observation with their 27 October expiry were preserved, alongside CPU 250,
three namespace identities, Alchemy server-secret binding and disabled routes. The configured
invocation-logging flag stayed true; diagnostic and observability boundaries
were unchanged. No Marketing CLI or fresh Marketing version query ran. This
deploys the code; it does not activate native coordination, API compatibility,
publishers or fresh Safe authority.

PR #231 puts the generic batch's numbered call tree before one native Decoding
details disclosure. Human-readable action meaning, direct/leaf counts, unknown
or incomplete qualifiers and required warnings remain outside; optional root
interpretation, calldata, function and ABI controls share that disclosure. Live
lookup statuses and failures stay visible. Nested, activity and specialized
callers retain their existing behavior, signed fields and authority checks.

The fresh Review campaign passed 42 geometry records and 45 captures across four
widths. All 18 changed flat/nested batch frames were independently viewed; the
other 27 images were byte-identical to the prior baseline. The measured batch
document was 156 px shorter, with non-batch geometry unchanged. Keyboard
disclosure, passive ABI context, nested decoding, owned-Safe batch and both-engine
quorum consumers passed. The immutable merged-main build reproduced all 714
qualified source entries and 275 output roles; all sixteen source and sixteen
distinct main checks passed.

One App deployment closed with nine BEFORE, nine AFTER and 140 exact static GETs:
158 operator GETs and one deployment CLI. The new Worker serves 100% traffic;
Marketing stayed unchanged. Original retained bytes and the 27 October expiry,
CPU 250, all three namespace identities and disabled routes were preserved.
The initial delivery failed before authentication or provider requests because
its previous-read operand pointed at its own future result. It was safely
disarmed and retained as a failed epoch; a separate repair used the closed prior
release. A distinct repair control then failed because its legacy negative
fixture had the same qualified source identity as the candidate. The corrected
fixture binding passed all five operand controls without weakening assertions.
Neither failed attempt made a provider request or deployment call. Earlier
assertion/setup failures remain preserved separately; no native/API/publisher
production activation or physical-wallet/public-chain proof is claimed.

PR #229 consolidates generic batch Review into one explanation. Target and raw
value precede the optional action overview and interpretation evidence; direct
wrapper calls and encoded leaf actions remain distinct. Undecoded/incomplete
qualifications, exact fields, root/nested warnings, and the specialized native,
token and activity views remain. The fresh Review campaign passed 42 geometry
records and 45 captures at four widths. It retained every original case and
added a nested wrapper with an incomplete leaf. All 18 changed/new frames were independently reviewed; 27 prior
frames and all non-batch geometry were identical. The compact batch document
was 63–89 px shorter across the tested widths.

Required checks, all ten uncached build tasks and sixteen workspace test tasks
passed, including 1,718 App tests and thirteen App Node tests. Nested decoding
passed in eight Chromium/WebKit contexts, with eight images and eight context
records. Owned-Worker/Safe batch execution and quorum lifecycle consumers also
passed; quorum ran in both engines. The merged-main build reproduced all 714
qualified source entries and 275 output roles. All sixteen source and sixteen
distinct main checks passed. One App deployment then passed nine BEFORE, nine
AFTER and 140 exact asset reads; Marketing stayed unchanged. Original retained
bytes/expiry, CPU, namespace identities and disabled routes were preserved.
The first pending-input control setup failed before any cases or HTTP requests;
its distinct bound-input successor passed all four checks. The failed setup is
preserved. No production native/API/publisher activation or physical-wallet/
public-chain execution is established by these checks.

PR #228 simplifies transaction Review: it removes repeated headings and decorative batch
dividers, keeps the routine checked-owner connection in its live status without an
extra visible row, and places delegatecall ABI context inside the existing decode
disclosure. The primary delegatecall warning, exact fields, stale-state feedback
and current-owner checks remain. The Review campaign passed 34 geometry records
and 36 captures across 1280, 768, 390 and 320 px, including native-value, refund,
delegatecall and batch cases. ABI disclosure, owned-chain ABI/native-batch and
quorum consumers passed; the quorum consumer passed in Chromium and WebKit.

All sixteen final source and sixteen distinct merged-main checks passed. The
immutable build reproduced all 714 source entries and 275 output roles.
One App deployment passed nine BEFORE and nine AFTER reads plus 140 exact asset
reads across both App and unchanged Marketing origins. CPU 250, all three
namespace identities, disabled routes, original retained bytes and their
27 October expiry were preserved. Two delivery-helper bookkeeping failures are
preserved separately; the successful BEFORE reads were independently accepted
without replay. The initial stale ABI assertion was corrected through the native
disclosure rather than weakening its warning or request checks. Native
coordination, API compatibility and publishers remain disabled in production.

PR #218 updates the test-only Safe API Kit dependency to 5.0.4 with locked
Protocol Kit 8.0.10 and Types Kit 4.0.1. All five original injected-transport
profiles and the separate normal Node HTTP/owned-Safe consumer passed, followed
by the required local checks, workspace tests and build. All sixteen source and
sixteen distinct main checks passed. The immutable merged build reproduced the
qualified source and every App, Site, Core and compiled output from release
#217; no deployment was needed. Native coordination and API compatibility remain
disabled. The dated [SDK qualification](safe-client-qualification.md) separates
current results from the earlier 4.2.0 checks.

PR #219 distinguishes an eligible pending token metadata
read from unavailable metadata with “Loading amount…”. It uses the existing
selected-scope reader and settled cache, preserves actual failures, and keeps the
decoded transfer in its settled layout while the amount loads. It adds no read,
retry, cache, persistence or signing behavior.

The full 44-context Queue metadata campaign passed against a fresh baseline and
the candidate in Chromium and WebKit. All 62 original captures remain, with four
explicit loading captures added. Selected loading and settled narrow images were
independently reviewed. The first candidate run caught a row-height change; the
layout correction retained the original equality assertion, which then passed.
All request ledgers and report fields matched the baseline except four normal
cases whose held-read concurrency rose from one to two, within the unchanged
two-read limit. Focused unit tests and build passed. These are controlled built-App
checks. All sixteen source and sixteen distinct main checks passed. Release
#220 delivers this change together with the configuration-tool security patch
below; there was no separate #219 deployment.

PR #220 overrides only
`@cloudflare/config@0.27.0 > zod` to 4.6.7 and `ajv@8.20.0 > fast-uri` to 3.1.9.
This replaces the config package's exact Zod pin explicitly; upstream code stays
unchanged. The full locked inventory audit found five known advisories before
the change and zero after it, using both pnpm and a separate registry bulk audit
covering all 590 locked package versions, including pnpm's fifteen entries.
A forced build ran all ten tasks without cache hits and reproduced every
qualified #219 App, staged asset, Site, Core and compiled backend file. The
`checks` job now runs a failing dependency audit after frozen installation,
including low-severity advisories. Required local checks, workspace tests, all
sixteen PR and sixteen distinct main checks, and the immutable build comparison
passed. Combined deployment with #219 passed nine before and nine after
readbacks plus 140 exact public asset reads: 158 operator GETs and one deployment
CLI. Protected settings, namespace identities, original retained bytes and
expiry, and disabled coordination routes survived. Operational and terminal
evidence were independently reviewed. Release #217 supplied that deployment's rollback.

PR #221 updates Cloudflare Workers declarations from 5.20261021.1 to
5.20261024.1. The service typecheck, required local checks and build passed;
a single isolated pnpm audit reported zero known advisories across 590
dependencies. All sixteen source and sixteen distinct main checks passed.
The immutable build reproduced all qualified source and every runtime output
from release #220. No deployment was needed; service configuration, runtime
dependency versions and contract pins remain unchanged.

PR #222 simplifies empty disconnected owner approval. When no wallet or
recorded signature is present, the local Connect wallet control keeps its
accessible Owner approval region without repeated heading, connection status or
an empty inset. Connected and recorded approvals retain their existing details.
Readiness, source warnings, signing checks and exact transaction access are
unchanged. The complete Queue and both Quorum engine campaigns, four affected
browser campaigns, required local checks, workspace tests and build passed;
selected desktop and narrow images were reviewed. All sixteen source and sixteen
distinct main checks passed, and the immutable build reproduced qualified source
and output. App deployment passed nine before and nine after readbacks plus 140
exact public asset reads: 158 operator GETs and one deployment CLI. Protected
settings, namespace identities, original retained bytes and expiry, and disabled
coordination routes survived. Marketing was unchanged. Operational and terminal
evidence are closed; release #220 supplied that deployment's rollback.

PR #223 shortens only the healthy approval-status copy and adds a local Clear
search control for unmatched Contacts searches. The control restores the list and
search focus while preserving the open draft and stored contacts. Fourteen local
campaigns passed, including both Quorum and activity engines; independent report
comparison and selected desktop/mobile visual review passed. All sixteen PR and
sixteen distinct main checks passed. The immutable build reproduced the qualified
source and output. Deployment passed nine before and nine after readbacks plus
140 exact public asset reads: 158 operator GETs and one deployment CLI. Protected
settings, namespace identities, retained bytes and original expiry survived;
native coordination and API compatibility remain disabled. Operational and
terminal evidence are closed. Release #222 supplied that deployment's rollback.

PR #224 pins viem 2.57.11 across the root, App, CLI, service and Core, with ox
0.14.57 in the generated lockfile. Both releases satisfy the 24-hour age policy.
Twenty-three local campaigns passed, including owned Safe execution, all eight
Safe runtime fixtures, approval/history and App signing/execution. Five SDK
profiles passed 87 injected calls; separate real Worker HTTP/SQLite and owned Safe
owner-removal qualification passed four API calls, fourteen Worker RPC reads and
three checkpoints. A separate private browser qualification passed with API Kit 5.0.4, Protocol
Kit 8.0.10 and Buffer 6.0.3 on this graph: two isolated Chromium clients made
twelve API calls and twenty-one Worker RPC reads across three checkpoints,
including restart/reload, exact retry and refusal cases. The dated release #222
result below remains historical. This does not claim full Transaction Service
compatibility or production activation.
All sixteen PR and sixteen distinct main checks passed. The immutable build
reproduced source and outputs. Deployment passed nine before and nine after
readbacks and 140 exact public asset reads: 158 operator GETs and one deployment
CLI. Original retained bytes and expiry, the three namespace identities, CPU limit
and disabled features survived. Operational and terminal evidence are closed.
Marketing was unchanged; release #223 supplied that deployment's rollback.

PR #225 keeps incoming-transfer meaning and provenance visible while placing
exact technical fields in a native Transfer data disclosure. Its native open state
and focus survive ordinary outer collapse. Overview asset controls and the
marketing Open app link use border changes on hover, with consistent focus
corners. Both engines, the affected behavior campaigns and selected desktop and
narrow captures passed review. All sixteen source and sixteen distinct main
checks passed. Marketing deployed first, followed by the App: 200 operator GETs
and two deployment CLIs in total, including every served asset on both origins.
Protected settings, namespace identities, original retained bytes and expiry,
and disabled coordination routes survived. Operational and
terminal evidence are closed. Release #224 is the App rollback; marketing's
previous release #209 remains preserved separately.

PR #226 pins Wrangler 4.152.0 in all three development consumers. Its
Miniflare 5.20261019.2-beta child receives the existing Undici 7.30.1 override;
the older selector remains because cf beta.20 still resolves Miniflare
5.20261019.1-beta. Both lock documents were checked: all 591 locked package
versions had zero known advisories in pnpm and an independent registry bulk
audit. Complete generated App, Site, Core, staged assets and compiled Worker
maps matched the live #225 build. The explicit drain-disabled Wrangler body
profile, Miniflare external HTTP listener and normal SDK/owned-chain consumers
passed with their existing limits
and qualifiers. Default Wrangler front-door and abort-propagation limits remain
open. The local CF marketing preview served all thirteen assets exactly.
These development-tool checks do not establish new public transport or complete
Transaction Service compatibility. All sixteen source and sixteen distinct main
checks passed. Immutable main `43bc8f5816c4c194e0b292f089d265952d6f97c0`
reproduced the qualified source and all generated output from #225, so no
deployment was needed.

The App's Vitest file-worker pool is capped at two. All 77 files and 1,708 cases
and the thirteen Node cleanup cases passed in the complete workspace command.
Two earlier unbounded-pool runs exceeded the existing five-second maximum-export
test deadline; their failures remain preserved. The eight-case isolated export
suite and the full bounded App run also passed. Test assertions, the exact 8 MiB
fixture, timeouts, isolation and within-file concurrency are unchanged. The Site
tool pin changes the protected quality fingerprint, so only that fingerprint
and its exact reviewed CI migration pair were updated; baseline scope and zero
accepted findings remain unchanged.

The earlier configured browser SDK results used Wrangler 4.151.3. A separate
current-graph profile passed on main `83a6a566652aff8dff9519d97bd2f6013e370fd7`
with Wrangler 4.152.0 and Miniflare 5.20261019.2-beta. It retained the original
two-client exchange, restart/reload and refusal prefix, then queued nonce 1,
executed removal of its signer on the owned Safe at nonce 0, and observed a
current-nonce former-owner 422 without changing the stored records or expiry.
The complete run used fifteen API calls, thirty-five separately counted Worker
RPC reads, four checkpoints and twenty-eight of thirty-two allowed harness
attempts. The full compact JSON report was 57,451 bytes under the unchanged
64 KiB limit. This remains a private local consumer, not App integration or
full Transaction Service compatibility; production flags remain off.

Earlier failed fixture attempts remain preserved: one refused a stale preload
namespace before Worker startup, and another reached the workload but refused
an oversized pretty JSON report. Neither received browser qualification. The
successful run used a new namespace and lossless compact JSON with all fields,
assertions and limits retained. See the [dated SDK qualification](safe-client-qualification.md).

PR #227 hides the routine empty-discovery hint only
beside current, usable, positive holdings in a completed search. Partial searches,
loading, cancellation and errors retain their existing guidance and provenance.
The Native asset disclosure and three ordinary marketing labels use the body
font; exact token addresses and identifiers retain technical typography.
Architecture's Roadmap card keeps four-pixel corners through hover and focus and
uses a border change for hover. No read, retry, cache, storage or authorization
behavior changes. Local component, Assets, complete-search feedback, owned-Worker
discovery, workspace and marketing rendering checks passed. The original and
candidate Assets campaigns each recorded 34 cases, 484 controlled API requests
and 24 successful geometry checks; their request multisets matched. Marketing's
eight candidate scenes passed paired review against a separately captured
baseline. Eight populated Overview contexts also passed in both palettes and
engines: 122 controlled API reads, eight original Overview images and eight
footer target images, with no added reads, wallet work or non-theme storage
changes. All sixteen source and sixteen distinct main checks passed; the
immutable build reproduced the qualified outputs. Both deployments passed
protected settings, disabled-route and exact-asset checks: 140 App-release static
reads and 26 marketing static reads. The App release also preserved the original
retained bytes and expiry. The two releases used
200 operator GETs and two CLI deployments in total and were independently closed.
Broader route and physical-device acceptance remain separate.

Review keeps one default-visible root delegatecall warning, including the
meaning of its raw value, with the ABI-specific context qualification in its
existing keyboard-accessible options. Nested and activity warnings retain their
own context. A routine connection message stays in its live region without a
visible row only for the checked current owner, chain, proposal and nonce. Other
connection, fee-payer, queued, stale and error feedback remains visible. The
repeated Review eyebrow is removed; full Safe/hash access, signed fields and
approval/execution checks are unchanged.

PR #216 puts the existing source warning and transaction actions before the
Audit log in expanded History rows. Pending keeps its existing order; signed
fields, source qualifications and action guards are unchanged. The complete
four-context Send again campaign passed before and after the change, capturing
sixteen images per build. Both mixed-History engine campaigns passed. Two stale
unit expectations were corrected to require actions before History's Audit log
while preserving Pending's order. Required checks, workspace tests and build,
all sixteen source and sixteen distinct main checks, and the immutable build
comparison passed. Deployment passed 140 exact public asset reads and unchanged
protected settings, disabled routes, and original retained bytes and expiry.
Operational and terminal metadata evidence were independently reviewed and
closed. Native coordination and API compatibility remain disabled. The PR #216
checkout supplied rollback for release #217; release #217 supplied rollback
for release #220.

PR #217 uses the App body font and one Amount
label for observed token quantities. Exact base units and addresses remain
available; raw or unknown quantities and native amounts are unchanged. Against
a fresh PR #216 baseline, the full original Queue metadata and transfer-vector
campaigns passed with their existing assertions and budgets. Each build captured
62 metadata images and 44 vector images. Selected desktop and narrow frames were
independently reviewed across both engines and appearances. All sixteen source and sixteen distinct main checks passed. The immutable
merged build reproduced the qualified source and outputs. Deployment passed
140 exact public asset reads plus protected settings, disabled routes and
original retained bytes and expiry. One earlier pre-deploy check stopped after
three reads because its local evidence file was missing; restoring that exact
file from two matching durable copies allowed a fresh check without a new
source job or TTL refresh. The complete deployment used 161 operator GETs.
Operational and terminal evidence were independently reviewed and closed.

PR #215 simplifies disconnected Review to its usable connection and file
controls. Signing and its explanation appear after connection, with the existing
owner, nonce, refusal and execution checks preserved. Both complete Quorum
campaigns passed in Chromium and WebKit; selected desktop and mobile images were
independently reviewed. Workspace checks, tests, build, all sixteen source and
sixteen distinct main checks, the immutable build comparison and live 140-asset
readback passed. Protected settings and original retained bytes and expiry
survived the deployment. Native coordination and API compatibility remain disabled.

PR #214 keeps the theme button background steady on hover and removes two
unused hover tokens. The original ten-case theme campaign passed in Chromium
and WebKit, including responsive dark/light layouts and storage refusals;
74 existing images were captured, with selected desktop and narrow frames
independently reviewed. Those images show the resting states; the hover change
was checked in the CSS source.

This deployment also delivers PR #213's explicit-import failure fence fix and
retained-sibling refresh recovery. Its 99 focused scheduling tests and complete
50-case browser campaign passed. Each PR had sixteen source and sixteen distinct
main checks pass. One combined deployment reproduced the qualified source and
outputs, passed 140 exact public asset reads, and preserved protected settings,
original retained bytes and expiry across before/after checks. No intermediate
PR #213 deployment, source job or retention refresh was performed. Native
coordination and API compatibility remain disabled. The previously deployed
PR #210 supplied that rollout's rollback; the PR #214 checkout provided
rollback for PR #215 at that release.

PR #209 leads the homepage workflow with current transaction review, wallet or
file approvals, and checked execution or handoff. Its workflow headings use the
App font, with three decorative row rules removed. Planned onchain publication
and the synthetic example remain labelled separately. Eight fresh paired
Overview images passed in Chromium and WebKit at 1280 and 390 px, including
native keyboard focus and overflow checks. All sixteen source and sixteen
distinct main checks passed; the immutable build reproduced all fourteen site
files. Deployment passed twenty-six exact public asset reads across both
origins and unchanged App version, settings and disabled-route checks. No
retained data, source job or App deployment was part of this site-only release.

PR #210 delivers the Manage Safes actions change. Rename and Remove start
under a native Actions disclosure. Full account identity, active edits and
errors remain visible outside it; opening controls grows downward without
recentering the account header. Existing name constraints now give a name error
when renaming, while missing-account and protected-storage checks retain their
precedence.

The original fourteen-case import/rename campaign passed against fresh baseline
and final builds with identical reports: 67 API reads, no wallet calls and no
external requests. Separate Chromium/WebKit profiles at 320 and 1280 px captured
twelve images before and twelve after the change. Each profile made four chain
configuration reads; toggles and invalid renames added no requests or stored
writes. Native focus, hover, full identity, draft/error persistence and header
geometry passed. Required local checks, workspace tests and build passed, and
the final images were independently reviewed. All sixteen source and sixteen
distinct main checks passed. The immutable merged build matched all qualified
source and outputs. Live deployment passed 140 exact public asset reads and
before/after protected, retained and disabled-route checks. Original retained
bytes and expiry survived without source jobs or a TTL refresh. Native
coordination and API compatibility remain disabled.

PR #211 delivers the Site build cleanup fix. The shared static-target
cleaner clears only Site output before direct builds and uncached Turbo
restoration. Thirteen cleanup/refusal tests, a direct build and real cold-cache
miss/warm-cache hit sentinel checks passed; all fourteen output files match the
released marketing assets. Workspace checks, tests and build passed. The exact
manifest-policy hash migration preserves the original scan scope, empty accepted
findings, scanner rules, dependencies and native quality commands. All sixteen
source and sixteen distinct main checks passed. Fresh merged-main installation
and build reproduced all qualified source and unchanged App, Site, Core and
compiled backend output. No deployment or additional live request was needed
for this build-only fix.

PR #203 keeps transaction headers in place when rows expand or collapse and
removes the unintended title underline on hover. Both browser engines, themes,
keyboard focus and pending-error states passed; measured header movement was
zero across 552 captured states. All sixteen source and sixteen distinct main
checks passed. The immutable release matched the qualified source and assets,
preserved Core, compiled backend, marketing and protected runtime settings, and
passed the exact public asset and original retained-byte/expiry readbacks.

PR #205 puts the unique account-check refresh action in the Approvals rail,
visibly labelled when needed, and keeps
native keyboard focus through loading, failure and recovery. Checked execution
puts its actions, current fee payer and simulation non-guarantee before the exact
technical conditions. Native Execution details can close without hiding actions,
errors or the payer. Fresh owner/quorum/nonce, explicit wallet submission and
saved-approval leave guards remain separate and unchanged.

The full execution campaign completed all 28 cases and 528 controlled wallet
methods, with 32 dark/light desktop/narrow captures. The observed 326 API reads
remain below the original 512-request limit; seven background reads differ from
one 319-read baseline in the unchanged late-wallet navigation case. New palette
and disclosure interactions add no API, wallet or stored-state work. Both full
Quorum campaigns also passed, preserving the first recovery change. Selected
images and the full evidence were independently reviewed. The first source CI
exposed keyboard fixtures that assumed the previous refresh location; corrected
Queue and Review consumers preserve the original focus, geometry and transport
assertions. All sixteen source and sixteen distinct main checks passed. The
immutable merged-main build reproduced all qualified source and output, and
deployment passed all 140 exact public asset reads and before/after protected,
retained and disabled-route checks. Original retained bytes and expiry survived.
These controlled checks do not establish physical-wallet or public-chain execution.

PR #208 delivers the backup-first Browser data change. Backup stays visible;
only the unused file chooser and routine import instruction start collapsed.
The native input remains mounted. Reading, preview counts, Apply/Cancel,
conflicts, errors, recovery and export limits stay outside that chooser, and
disclosure actions do not write stored data or start requests. Two decorative
inner dividers are removed without changing headings or spacing.

The original BrowserData and Contacts campaigns passed ten Chromium/WebKit
contexts with twenty fresh captures. Their original reports exactly match
fresh baselines: 24 and 78 API calls, respectively, with no wallet or external
requests. Existing import, stale-peer, partial-write, recovery and refusal
assertions remain. Required local checks, workspace tests and build passed,
followed by all sixteen source and sixteen distinct main checks. The immutable
release reproduced the qualified source and all product outputs. Deployment
passed all 140 exact public asset reads and before/after protected, retained and
disabled-route checks. Original retained bytes and expiry were preserved.
The [reference comparison](safe-route-parity/next-acceptance.md) records the
genuine hosted export and its format and narrow-capture limits.

PR #201 adds optional local search beside Your Safes, using the existing picker's
name, network, chain and address matching. No matches stays distinct from no
saved accounts; native clear, Escape and storage changes retain keyboard focus.
The pending inbox and exports retain their complete account inputs. The original
eight-context picker campaign passed separately in dark and light appearance
with added Home cases: sixteen contexts, 64 captures and 112 controlled API
requests; local search actions add none. Selected images were independently
reviewed. Required checks, workspace tests and build passed, followed by sixteen
source and sixteen distinct main checks. The merged release reproduced qualified
source and output. Core, compiled backend and marketing bytes were unchanged.
All 140 exact public asset reads and before/after protected, retained and disabled
route checks passed. Original retained bytes and expiry were preserved.

The completed-body ingress consumer distinguishes prompt cancellation from
bounded deadline recovery. The original no-flag and explicit local
`enable_request_signal` runs recovered within their bounds after
`Socket.destroy()` without observing prompt Worker/object abort. A direct-socket
control had the same result; a local socket destroy does not prove a TCP reset.
Separate A-only `Socket.resetAndDestroy()` controls on the normal Miniflare entry
and direct socket observed both request-abort signals, actual upstream close and
successful metadata admission while B remained physically held, before the
unchanged five-second cutoff. B's later ordinary cleanup cannot supply that
witness. The default unfinished-body consumer and all original request, response,
RPC and wall limits remain intact. This qualifies the explicit local reset
controls, not production transport or cancellation at arbitrary providers. See
[the measured limits and preserved failures](native-external-ingress-qualification.md).

A separate current-dependency maximum-admission run passed one 128-KiB calldata
record with 256 synthetic current owners and two retained confirmations. It used
the expected seven profile HTTP requests, five readiness probes and 21 synthetic
RPCs; exact retry retained the record and original expiry. This is not full-store, 256-retained-confirmation,
billed CPU/cost or public-chain authority evidence. Native coordination and
compatibility remain disabled in production.

PR #200 delivers the Contacts changes from PR #199 after a corrective History
consumer passed all sixteen source and sixteen distinct merged-main checks.
The App now prioritizes browsing, keeps Add contact collapsed, preserves drafts
and errors on ordinary collapse, and opens the existing form for Edit. The full
Contacts and AccountWorkspace campaigns produced 68 desktop/narrow captures in
Chromium and WebKit; selected images were independently reviewed.

The owned History consumer compares two complete actual Worker responses with
the App's stored pages after one real Safe execution. Source evidence remains
unverified separately from its checked receipt. The merged release reproduced
qualified source and assets; Core, compiled backend and marketing were unchanged.
All 140 exact-byte public asset reads and before/after protected, retained and
disabled-route checks passed. Original retained bytes and expiry survived.
The earlier PR #199 failures remain recorded below; native coordination stays off.

PR #198 adds Receive directly to Assets independently of balance availability.
Clipboard feedback stays within the dialog or current account and navigation
attempt, including leaving and returning to the same tab. Twelve local
Chromium/WebKit contexts cover loading, zero and failed balances, late clipboard
success/refusal, Safe/network changes, native History and tab roundtrips. Receive
and the tab roundtrip add no API or wallet requests. QR checks cover displayed
scope and changed matrix; they do not independently decode the unchanged encoder.

The owned-chain consumer also passed actual Safe 1.5 owner removal through
unmodified API Kit HTTP and Worker/SQLite storage: the former owner's retained
signature is refused at a current proposal nonce, without changing retained
evidence through refusal or restart. See [qualification and limits](native-owned-chain-qualification.md).
All sixteen source and sixteen distinct main checks passed. The same release
checkout reproduced the qualified build; Core, compiled backend and marketing
output were unchanged. All 140 exact-byte public asset reads and before/after
protected-settings, disabled-route and original retained-byte/expiry checks passed.
Native coordination remains disabled in production.

The Contacts implementation makes browsing primary with a native disclosure that
keeps the existing form mounted. Ordinary collapse preserves drafts and errors;
Edit opens the same fields, while explicit Cancel-edit retains its discard
semantics. The exact idle import-finished notice is quietly announced on Contacts;
material progress, refusal and storage warnings remain visible. Contacts use
spacing and app typography instead of inner divider rules; the ordinary count
shows capacity only at the limit. The existing six-context Contacts campaign
passed with successful edit-to-review labels and storage repair preservation.
The eight-context AccountWorkspace campaign also passed, yielding 68 fresh
desktop/narrow captures across both engines. Selected images were reviewed;
light-theme, complete-route and real-account acceptance are not inferred.
PR #199 passed all sixteen source checks and merged, but its distinct main run
failed the owned History consumer while awaiting Playwright's response-finished
event after successful response headers. That failed main was not deployed; the corrective PR #200 release is described
above. The first source attempt also failed the
automatic-execution fixture; its bounded diagnostic correction passed the full
28-case campaign and final source CI, without establishing the original cause.

The corrective History fixture captures the two actual Worker response bodies
and requires the App's persisted Pending and History pages to equal those bytes
after shared-schema parsing. Browser transport completion remains a passive,
explicitly classified observation. The owned execution-to-History campaign passed
locally with five source reads, ninety Worker RPC calls, one actual Safe execution,
nonce one and a recipient increase of 1,000 base units. Existing deadlines and
execution, signature and source-evidence assertions remain unchanged. This does
not explain the original missing transport event or qualify public indexing.
The subsequent corrective PR and distinct merged-main checks passed, followed by
the verified PR #200 deployment described above.

Hosted Contacts/Receive references include eight new captures, with narrow modal
clipping retained as partial evidence. The original released-Safu counterpart
passed eight contexts and 56 captures; its sixteen Contacts/Receive images were
reviewed. These historical references do not establish full route parity. The
current comparison and next gates are in [route acceptance](safe-route-parity/next-acceptance.md).

PR #196 updated compatible public dependencies without changing the accepted
application behavior. All sixteen PR and sixteen distinct main checks passed.
The immutable release passed all 140 exact-byte asset reads and before-and-after
protected, retained and disabled-route checks. Original retained bytes and expiry
were preserved; marketing assets were unchanged.

PR #197 refuses duplicate Pending refresh
windows while retaining ordinary source evidence. Changed Settings owner policy
has a guarded return action and a downloadable, explicitly unverified backup of
retained approvals. Nonce blockers take precedence over fee-wallet advice; the
fee action stays beside the approval decision. Checked nonce-consuming outcomes
refresh the selected account snapshot once, without inventing its next nonce or
owner policy. A failed read preserves the checked outcome and labels account
details unavailable until a fresh read succeeds.

The owned browser/Worker/Anvil consumer now follows a real Safe execution into
freshly imported History, after downloading and comparing the recovered approval
handoff. The source observation remains distinct from the checked receipt.
The local external ingress consumers qualify unfinished HTTP body deadlines and
settlement; see [their limits](native-external-ingress-qualification.md).
Production native coordination, compatibility and diagnostics remain disabled.
The final source and merged-main commits passed sixteen distinct checks each.
Seven local presentation campaigns produced 150 captures; independent review
covered selected images and all artifact hashes. A strict postdeployment RTU
observation passed through a real one-minute cadence: the observed Pending and
History windows were admitted, incoming work finished and ephemeral handles were
cleaned up before the final desktop/mobile captures. This does not establish
complete account history or all-route parity.

The same release checkout was built at the merged commit. App assets matched the
qualified build; Core, compiled backend and marketing output were unchanged.
All 140 exact-byte asset reads and before-and-after protected, retained and
disabled-route checks passed. Original retained bytes and expiry also survived
the live observation. Earlier CI and local failures remain recorded: the first
History consumer reached its three-minute CI limit without a causal diagnosis;
the bounded instrumented consumer then passed in fresh PR and main runs. Physical
wallet, public-chain, complete hosted-atlas and production-native acceptance remain
separate gates.

PR #195 hides an unavailable zero Queue count while retaining observed empty and
cached positive counts. Recovery pages show one actionable storage warning with
the Safe, network and download control; distinct progress and ordinary errors
remain visible. Required checks, 139 focused tests and the full build passed.
The complete Chromium and WebKit campaigns passed 102 state records and 88
captures; independent review checked all artifact hashes and selected images.
All sixteen PR and sixteen distinct main checks passed. The immutable release
matched the qualified source and assets, preserved Core and compiled backend
bytes, and passed all 140 exact-byte asset reads plus before-and-after protected,
retained and disabled-route checks. Original retained bytes and expiry were
unchanged. The earlier lint, private guard and stale quota-fixture failures remain
recorded; the corrected full campaigns passed. Marketing assets matched the
released PR #184 output. Physical-wallet and complete workflow acceptance remain
separate gates.

PR #194 simplifies raw Batch rows with compact, unbroken target addresses and
calldata sizes in the interface font. Exact targets and literal zero native values
remain in accessible button names and the editor; nonzero and invalid values stay
visible. Required checks, focused behavior and refusal tests, and the full build
passed. The complete Chromium/WebKit campaign passed six desktop and narrow
configurations with thirty captures and 120 requests; independent review checked
all artifact hashes and selected images. All sixteen PR and sixteen distinct main
checks passed. The immutable App release matched the qualified source and assets,
preserved Core and compiled backend bytes, and passed all 140 exact-byte asset
reads plus before-and-after protected, retained and disabled-route checks. Original
retained bytes and expiry were unchanged. Earlier fixture failures and a CI port
collision remain recorded; the single related-job retry passed. Marketing assets
matched the released PR #184 output; its management version was not freshly
queried. Physical-wallet and complete workflow acceptance remain separate gates.

PR #193 qualifies API Kit 4.2 confirmation refusal after a trusted synthetic
owner-set change. The new four-request profile, original 32/four/32 profiles,
49 HTTP/store tests, required checks and build passed. All sixteen PR and sixteen
distinct main checks passed. The merged-main build and output witness matched
the released PR #192 App, Core, marketing and compiled service files, so no new
App deployment was performed. This local injected transport does not establish
a real on-chain owner transition or resolve the separate external held-upload
ingress qualification gap. Native and compatibility routes remain disabled.

PR #192 keeps routine completed import text available to assistive technology
while quieting it on transaction lists. Active progress, cancellation, failures
and retention notices stay visible. The complete Chromium Activity, WebKit
Activity and two-engine Overview campaigns passed: 162 state records and 154
captures. Independent review checked artifact hashes and selected images; this
is not a claim that every image received manual review. An initial fixture
failure was preserved and its idle barrier corrected before fresh complete runs.
All sixteen PR and sixteen distinct main checks passed. The immutable release
matched the qualified source and App output, preserved Core and compiled backend
bytes, and passed all 140 exact-byte asset reads plus before-and-after protected,
retained and disabled-route checks. Original retained bytes and expiry were
unchanged. Marketing assets matched the released PR #184 output; its management
version was not freshly queried. Physical-wallet and complete workflow acceptance
remain separate gates.

PR #182 added bounded catch-up for the visible pending window, preserving raw
source observations and current-account fences. PR #183 quieted clean-zero
candidate labels and missing source dates without removing their accessible
source descriptions. Both releases passed sixteen PR and sixteen exact-main
checks and App deployment readback.

PR #184 simplified the marketing transaction illustration. All four pages were
captured at desktop and narrow widths in Chromium and WebKit; all sixteen
captures were visually reviewed. The integrated and immutable site outputs
matched those captures byte for byte. Its production deployment passed 26 exact
asset GETs across both marketing origins and preserved the App version, settings
and disabled-route responses. The fourteen-file build includes deployment-only
header metadata; thirteen files are served. These checks do not establish device
or complete workflow acceptance.

PR #185 simplified Overview pending previews, preserving source dates and omitted
record indicators while quieting clean-zero labels and empty metadata rows.
The full Chromium/WebKit campaign passed 58 contexts, 60 state records and
66 captures, including keyboard focus and both new unknown-date states.
Independent review checked all artifact hashes and selected images; not every
image received manual review. Required checks, build and 1,665 App tests passed,
and all sixteen PR and sixteen exact-main checks passed. The immutable App
release repeated all 140 asset GETs across four origins, three protected settings
reads, two unchanged retained reads and four disabled-route refusals. Original
retained bytes and expiry remained intact. Marketing assets were unchanged.
These controlled local and deployment checks do not establish physical-wallet
acceptance or complete account history.

PR #186 moves the selector and byte count for recognized transfer Review into the
existing closed decoding disclosure. Exact quantities, identities, operation and
unverified interpretation remain visible; incomplete and other fallback diagnostics
retain their headers. Forty-two focused tests, all 1,665 App tests, required checks
and build passed. The full two-engine Queue and transfer-vector campaigns passed
50 contexts and 106 captures; independent review covered all artifact hashes and
selected images, not every image. All sixteen PR and sixteen distinct main checks
passed. The immutable App release passed 140 exact-byte asset reads across four
origins and the same three protected, two unchanged retained and four disabled-route
checks before and after deployment. Original retained bytes and expiry were
preserved; marketing assets were unchanged. Physical-wallet and complete workflow
acceptance remain separate.

PR #187 gives Overview pending rows border-only hover and focus while preserving
keyboard outlines. Routine completed idle refresh text stays available to assistive
technology; progress, failure and retention notices remain visible. Required checks,
build and the full two-engine Overview campaign passed: 58 contexts, 60 state
records and 66 captures. Independent review covered all artifact hashes and selected
images. All sixteen PR and sixteen distinct main checks passed. The immutable App
release passed all 140 exact-byte asset reads and the same before-and-after protected,
retained and disabled-route checks. Retained bytes and expiry were preserved;
marketing assets were unchanged.

PR #188 puts Owners and their checked-block note before execution extensions,
keeping the owner controls steady while extension results arrive. Required checks,
all 1,665 App tests, three build-output tests and the full build passed. The complete
two-engine Settings campaign passed 56 contexts and eight captures; all four
held-read comparisons showed unchanged owner-control positions. The existing
owner-change campaign passed eight scenarios per engine and six captures. Root
and independent review inspected all fourteen images. All sixteen PR and sixteen
distinct main checks passed. The immutable App release passed all 140 exact-byte
asset reads and before-and-after protected, retained and disabled-route checks.
Original retained bytes and expiry were preserved; marketing assets were unchanged.
Controlled local wallet probes remain separate from physical-wallet acceptance.

PR #190 keeps manual Batch creation compact and opens the import tools only on
request. Repeated imports preserve the same Batch draft and focus the retained
file input. The complete Chromium/WebKit campaign passed six desktop and narrow
cases with thirty captures; independent review checked all artifact hashes and
selected images. All sixteen PR and sixteen distinct main checks passed. Its
immutable release output matched the qualified build. App deployment passed all
140 exact-byte asset reads across four origins and before-and-after protected,
retained and disabled-route checks. Original retained bytes and expiry were
preserved; marketing assets were unchanged.

PR #191 gives Batch disclosure controls border-only hover feedback, preserving
keyboard focus outlines and the neutral raw-editor surface. The complete
Chromium/WebKit campaign passed six desktop and narrow cases with thirty captures;
independent review checked all artifact hashes and selected images. Actual macOS
WebKit keyboard probes established its Option-Tab navigation behavior before the
fixture used that native key combination. Two earlier fixture failures remain
preserved. All sixteen PR and sixteen distinct main checks passed. Its immutable
release passed 140 exact-byte asset reads across four origins and the same
before-and-after protected, retained and disabled-route checks. Original retained
bytes and expiry were preserved; marketing assets were unchanged.

PR #167 aligned narrow activity controls, kept exact native Review quantities
legible, preserved Source disclosure state and removed the misleading multisig-only
History subtotal. Received and multisig rows use the same border-only hover.
App and marketing share sans typography, 4 px panel/control corners and 3 px chips.

The final PR #167 source passed required checks, build and seven complete local
browser campaigns with 171 captures. Independent reviewers inspected selected
final captures and verified the artifact manifest; not every capture received
manual visual review. Earlier failed layout, fixture and CI attempts remain
preserved. These controlled local campaigns do not establish physical-wallet or
live-account acceptance.

Release assembly matched the clean built outputs. All 140 public static GETs
matched App and unchanged marketing bytes across their four origins. Protected
readback preserved the 250 ms CPU limit, three storage namespace identities and
disabled native coordination, compatibility writes and diagnostics. Two retained
reads preserved original bytes and expiry; four disabled-route reads preserved
their refusals. This establishes the stated assets, configuration and observations,
not complete account history or public-chain execution.

PR #169 distinguishes an unavailable Queue from an observed zero and removes a
repeated navigation instruction. Forty-eight focused tests, required checks,
build and the original 58-case Overview plus final 42-case refresh campaigns
passed. Both engines supplied the final state captures; known-zero and retained
failure frames are desktop captures, while unavailable was also reviewed narrow.
The fixture favicon correction preserves its earlier flawed captures separately.
Its immutable release repeated the 140 static, three protected, two retained and
four disabled-route readbacks above. Marketing remained unchanged.

PR #170 separates the latest pending window from retained multisig History
observations in the v5 browser snapshot. Four complete local UI campaigns produced
140 captures; independent visual review covered selected affected states, not
every capture. The local Worker import consumer also passed. These remain
controlled local evidence, separate from live-account or physical-wallet acceptance.

The merged PR #170 main, `6a498a5`, failed a refresh fixture's indexed logo lookup
and was never deployed. PR #171 changes only that fixture to inspect the actual image
nodes atomically, retaining decode, natural-size, request and timeout checks. Its
whole 42-case refresh campaign passed in both engines; App, Core, Worker and
marketing outputs matched the qualified PR #170 candidate byte for byte. The
new PR #171 and exact-main checks passed before deployment. Its immutable release
repeated the 140 static, three protected, two retained and four disabled-route
readbacks above, with source bytes unchanged and marketing not redeployed.

PR #168 changes only native-batch qualification tooling: it obtains the Worker's
actual bound loopback port instead of selecting and releasing a port before
startup. Thirteen focused refusal/lifecycle tests and the original local native,
mixed-batch and rollback fixture passed. At that merge its App, service, core and contract source
matched the deployed PR #167 source; no production redeploy was required for PR #168.

PR #172 preserves the full observed token quantity in expanded imported details
and Review while retaining the compact list amount and exact base units. Its
44-case browser campaign passed in Chromium and WebKit, with eight closed Review
captures across desktop/narrow and dark/light states. Independent visual review
covered those eight Review captures. The immutable App release repeated the 140
static, three protected, two retained and four disabled-route readbacks above.
Marketing remained unchanged.

PR #173 changes only the API Kit qualification fixture and its documentation.
It verifies that the unmodified pinned SDK receives a structured conflict for a
different supported signature encoding from an already retained owner, performs
no automatic retry, and accepts an explicit idempotent retry without extending
expiry. The local opt-in fixture passed; all sixteen PR and exact-main checks
passed. Product source matches deployed PR #172, so no redeploy was needed.

PR #174 groups known transfer Review decoding options behind one closed disclosure.
Exact quantities remain visible, and lookup status, cancellation and results stay
outside it. The 44-case Chromium/WebKit campaign and both complete Chromium ABI
campaigns passed. Independent review covered all twelve targeted open/closed
Review captures and fourteen ABI captures, not every campaign image. Its immutable
release repeated the 140 static and three protected, two retained and four
disabled-route readbacks. Marketing remained unchanged. A first disabled-route
verification attempt retained the previous Worker ID and refused before fetching;
only that version binding changed before the successful four-request run.

PR #175 adds the actual API Kit custom-host constructor without an API key to
the local qualification fixture. All original 31 authenticated requests run first;
the final unauthenticated read receives a structured 401 without binding, inspection,
SQL, alarm work or a retry. The unchanged 32-request budget, 49 HTTP/store tests and
all sixteen PR and exact-main checks passed. Only the fixture and qualification
document changed; at that merge the deployed App remained PR #174.

PR #176 consolidates repeated missing audit timestamps into one qualified note,
while a lone missing timestamp stays beside its event. Twenty-nine focused tests,
required checks and the full build passed. The complete 44-case Chromium/WebKit
Queue campaign produced 62 captures; separate before/after Chromium activity
campaigns each produced 44 captures and 51 records. Independent visual review
covered the targeted paired states, not every image. Its immutable App release
passed 140 exact-byte public static reads and the protected, retained and
disabled-route checks above. Marketing remained unchanged. Earlier rejected
visual iterations and the failed stale-fixture preflight remain preserved.

PR #177 closes gaps left by execution bursts beyond the newest History page.
One bounded window follows the previous successful checkpoint or the actual source
end; partial work retains the checkpoint and exposes a gap. Complete-window
recovery and nonblocking cross-tab refresh preserve existing ownership fences.
Both engines passed the original 42-case refresh profile and six affected History
cases with real thirty-second deadlines; twelve current frames were independently
reviewed. The actual local Worker/SQLite/alarm fixture passed its original
20-page/40-row, restart, cancellation and browser checks plus History overlap and
early stopping. All sixteen final PR and distinct main checks passed. Its immutable
App release passed 140 exact-byte static reads and the same protected, retained and
disabled-route readbacks; marketing remained unchanged. Earlier failed CI and local
verification attempts remain preserved. This does not establish complete RTU history
or physical-wallet acceptance.

PR #178 leads strictly recognized root transfer Review with quantity, then compact
recipient and target identities with native exact-address disclosures. Encoded
argument positions, raw units, native value and interpretation qualifications stay
intact; ambiguous and delegatecall fallbacks keep their existing presentation. The
original 44-case two-engine Queue campaign and a separate six-context quantity
profile passed, including 36 neutral images and exact-value keyboard access at
320/390/1280 px in both themes. Independent source, runtime and visual reviews, all
sixteen PR and distinct main checks, immutable-build comparison and rollout
readbacks passed. All 140 static reads matched; protected settings, retained bytes
and disabled routes passed before and after the App-only deployment. Marketing
remained unchanged. Earlier rejected images remain preserved; physical-device and
complete workflow parity remain open.

## Supported user flows

Existing Safes have Overview, Assets, Transactions, Contacts and Settings
workspaces, account/transaction links, Queue and unified History, and network-aware
Receive details. Bookmarks, names and Contacts are browser-local; their explicit
export/import excludes proposals, approvals and wallet sessions. See
[account workspaces](account-workspace.md) and [browser data](browser-data.md).

Contacts offers Send for a saved contact on the current network. It opens the
existing Send form for the current Safe with the exact recipient and saved label;
the amount starts blank. Entry and Cancel add no API or wallet work. Cancel
restores the Contacts search, editor draft/error and trigger focus from temporary
return state.

The saved-contact association refuses a missing or changed Safe, network, route
or contact. It is checked before Review, after the ordinary Safe refresh and
before proposal admission. Removing the contact while that refresh is pending
leaves the amount intact and refuses inspection. Intentionally editing the
recipient releases the saved-contact association and follows ordinary manual
Review without forcing the old address back into the draft.

Positive native-value CALLs with empty calldata use Send in transaction summaries,
matching Review. Zero-value calls, delegatecalls, token/unknown interpretations
and source/outcome qualifications keep their distinct meanings. Added browser
scenarios exercise entry, Cancel, intentional recipient edits and removal during
a pending Safe refresh. Local results, CI and deployment are separate records.

Contract forms show one raw-unit explanation shared by all integer inputs. Each
integer input references it for assistive technology; string, byte and address
inputs retain their specific help. This presentation change does not convert
units or change validation and encoding. Local results and production delivery
remain separate qualification records.

Native/token Send, bounded ABI interaction, raw calls, Transaction Builder import
and two-to-eight-action batches enter the same complete Review. Guided owner and
threshold changes prepare ordinary Safe transactions. Extension observations never
change permissions. Review, EOA approval, approval-file exchange, simulation,
explicit payer submission and receipt verification are separate operations. See
[owner exchange](browser-handoff.md), [contract interaction](contract-interactions.md),
[batches](native-batches.md), [governance](safe-governance.md) and
[execution checks](browser-execution.md).

Audit logs keep a lone missing timestamp beside its event. Repeated missing times
share one note, leaving room for actor addresses beside the event labels. Reported
events retain their source qualification and underlying evidence.

Ordinary composed Review uses compact Safe details when the visible header,
current Safe snapshot, selected network and inspected proposal match exactly.
The native disclosure keeps the full address accessible. Imported, recovered,
specialized, stale or mismatched contexts retain the full proposal account strip.
The change affects presentation, not authorization or inspection.

Review retains every signed field and canonical hash. Approval accepts current or
future nonces after current-owner checks; execution requires the current nonce,
current quorum and recognized runtime. Queued approvals do not apply earlier
transactions or predict future ownership. Typed and Safe personal-sign EOA
approvals can be imported; Safu signs through EIP-712 only and never silently
retries a rejected request with another method. Download approvals before leaving
or reloading: the open collection is not durable shared coordination.

Import/review/EOA approval supports Safe and SafeL2 1.3.0, 1.4.0, 1.4.1 and 1.5.0.
Simulation and execution require recognized official runtimes and currently cover
1.3.0, 1.4.1 and 1.5.0. Version 1.4.0 and unknown runtimes fail closed before
estimation or broadcast. Browser execution also requires zero signed gas price,
gas token and refund receiver. Other signed settings remain reviewable/exportable
and are never rewritten. See [contract provenance](contracts.md).

## Source observations and synchronization

Background jobs import bounded public pending and multisig History pages.
Foreground Overview and transaction lists refresh selected source observations
sequentially, sixty seconds after a settled cycle. Active History separately observes recent
incoming transfers. Hidden views, Review, dialogs, wallet/application work and
download protection pause acquisition. Cancellation fences late writes. No
background scan of every saved Safe runs. See [background imports](background-imports.md)
and [selected-account synchronization](visible-queue-refresh.md).

A failed explicit import pauses automatic bootstrap for that account in the
current browser session; an explicit retry can resume it. If an automatic missing-category import throws, its retained
sibling can still refresh at the normal cadence. This exception requires the
failed attempt's exact account, generation and scope epoch; it never retries the
missing category or bypasses pause, storage or retention checks. Manual recovery
clears that exception. The 99 focused scheduling/refresh tests and complete
50-case Chromium/WebKit campaign passed, including failure, account switching,
the next settled one-minute cycle and explicit recovery. Failed reads preserved
stored pages and saved accounts. This synthetic qualification does not establish the
cause of any particular user's stale browser state.

Active Queue membership uses observed nonce floors and qualified complete-head
absence within that source window. Consumed nonces leave the actionable count;
same-nonce competing hashes remain distinct. Absence is not proof of deletion or
execution. Original evidence remains in Source, direct links and export. Counts
and indexed outcomes do not establish current authorization or complete coverage.
Unavailable Queue counts are omitted instead of appearing as observed zero.
Protected recovery shows one warning alongside its download and pause controls.

Explicit Review can refresh a proposal's hash-bound source detail before local
recovery and fresh Safe inspection. Every original signed field must match;
unavailable or mismatched data leaves the original observation intact and identifies
possible staleness. Decoding explains bytes, retains ambiguous/incomplete evidence
and offers bounded recovery after interrupted lookups. It does not establish
contract behavior, asset effects or success. See [activity](safe-activity.md).

Retained public imports are active. The configured archive and admission resources
support immutable finite captures and hash-bound recovery after browser loss.
Finite remote qualification and live acceptance are recorded in
[retained imports](retained-imports.md) and [admission](retained-import-admission.md).
This is separate from native proposal/confirmation storage. Later successful
retained reads do not explain earlier HTTP 504 failures; those remain unresolved
historical availability evidence.

Deployed History retention preserves displaced source pages when needed to keep
the last History observation for an already known canonical hash. History selects
its newest History observation independently of newer pending data, while original
source pages remain available. The existing twenty-page, forty-source-row per
Safe and 2 MiB snapshot limits include these retained observations; the read and
refresh budgets are unchanged. See [observed History](safe-activity.md#observed-history-and-pagination).

PR #177 extends the earlier head-only refresher to discover previously unknown
History rows after an execution burst. One ephemeral job can capture up to ten two-row
History pages, stopping at a pre-cycle successful History checkpoint or the actual
source end. The observer shares one thirty-poll, thirty-second budget. Pending
remains one page; the maximum normal multisig capture per cycle increases from
two to eleven pages. Job polling and bounded interrupted-attempt recovery are
separate from those capture counts.

The follow-up keeps exact continuation pages in the existing retention owner,
advances its checkpoint only after verified overlap/end, and preserves an explicit
gap after partial work. The v6 envelope hydrates older versions without writes;
ordinary pagination, source qualifications and current Safe authority stay
separate. Received pages may be recovered for download after an owned timeout;
navigation and stale fences still discard late work. The combined local browser,
Worker, CI and stated rollout checks passed for PR #177. Bursts beyond
twenty rows, source omissions and changing offsets can still leave unknown rows
undiscovered; this does not establish complete RTU or account parity.

The loaded-Queue extension refreshes its existing contiguous Pending prefix,
up to ten two-row pages from one job, rather than refreshing only page zero.
A validated partial window can grow by one page on the next cycle to catch up to
already visible active Pending records displaced by new insertions, within that
same limit; changed nonce floors first refresh the existing bound.
Overview retains its one-page bound. The v7 envelope separates the latest atomic
Pending window from retained source evidence, hydrates v1–v6 without writes, and
keeps ordinary continuation cursors separate. Only a clean verified source end
can establish absence within the admitted nonce-floor window; a loaded range or
partial capture cannot. Local browser and real Worker cases prove a second-page
approval update and preserved ordinary jobs. Combined UI tests, CI and deployment
remain separate gates; this is not a current RTU or complete account-parity claim.

A bounded public RTU observation on the deployed PR #190 App verified one stable
sixty-second refresh cycle: the selected Pending window reached the source end,
History reached checkpoint overlap, and incoming observations completed. Desktop
and narrow Queue/History captures were independently reviewed. The six observed
source jobs included one closed unread job, which received no coverage credit;
five ephemeral deletions returned 204. Original retained evidence bytes and expiry
were unchanged before and after. This establishes that observed cycle, not complete
history, a reaction to a new transaction or signature, or current signing authority.
An earlier failed measurement and its unconfirmed remote cleanup remain separate.

## Coordination and compatibility boundaries

A separate owned-chain reference prerequisite passed with unmodified Protocol Kit
8.0.7: one signerless Node instance and one unsigned zero-value CALL model
against the official Safe 1.5.0 runtime. Core, SDK and the owned Safe oracle agreed
on the hash of the exact ten fields and the domain. The frozen head, three owners, threshold
two and nonce zero were preserved. Five synthetic-key setup transactions preceded
31 read requests; nine SDK reads and twelve expected local refusals stayed within
the existing request and work limits. No Safe approvals or execution occurred.
Independent saved-data arithmetic and operational review passed; all six named
process identities/groups were absent and three used copies were disabled. This
qualifies the local Node prerequisite only. Earlier startup failures remain failed;
a measured Anvil-targeted listener delay supports the clamped per-probe correction
without establishing its cause.

A separate owned-chain browser qualification initialized unmodified Protocol Kit
8.0.7 inside the upstream SafeScope and selected Review component. Core, the
browser SDK and the official Safe 1.5.0 oracle agreed on the unsigned transaction
hash. Two desktop light-theme captures covered the Data and Hashes views, with
independent review. This was selected-component evidence: SDK transaction creation
and ordinary Send were not qualified by that campaign. The later
[4 November client campaign](safe-client-qualification.md#owned-ordinary-send-client--4-november-2026)
adds genuine desktop SDK creation and complete Review/footer with controlled
gateway transport; it does not qualify a full mobile journey or physical wallets.
The original two selected-component captures remain partial; three
non-required console errors remain recorded separately from the successful
required checks. No approval or execution occurred.

The coordinator has no Safe owner or module authority. Shared-core validation,
exact fields, current chain/account/nonce/quorum/runtime checks, simulation and
outcome verification remain independent gates. An outer successful receipt alone
is not Safe success; an inner failure can consume the nonce.

The experimental owned Geth execution-detail profile attaches one authenticated
reference to a proposal admitted before execution. Ordinary API Kit detail reads
freshly verify canonical inclusion, the official runtime and threshold at
transaction entry, and the Safe outcome. They never infer pending/failed state
from nonce advancement or claim current quorum/finality. Confirmations are omitted,
`signatures` is null and `trusted` is false; unsupported detail remains 501.

The separate local Geth/Worker/SQLite/CLI/API Kit 5.0.4 consumer passed 18 functional
HTTP requests, 157 RPC attempts and nine traces. It checked historical threshold one
versus end-state two, a fake-runtime matching-event refusal, CAS conflict,
idempotence, restart and fixed-expiry preservation. This is an explicitly owned
chain-1337 profile; remote-provider resource capability and production Native/API
activation remain unqualified. See [profile and limits](native-owned-chain-qualification.md#experimental-executed-detail-profile).

Native durable proposal/EOA-confirmation storage and an owner-write compatibility
profile are implemented but disabled in production. Separate local API Kit 5.0.4
and Core browser qualification on release #222 used genuine Buffer 6.0.3 and two
isolated Chromium realms over real local Worker HTTP/SQLite. Twelve API calls,
21 separately counted owned RPC reads and three SQL/alarm checkpoints qualified
owner exchange, restart, browser reload and exact retry within 24 harness request
attempts. Four actual
browser refusals were 400/401/403/501. A separate current-graph extension on
release #227 also qualified current-nonce former-owner 422, using fifteen API
calls, thirty-five Worker RPC reads and four checkpoints. The normal Node HTTP
result remains separate. See the [dated SDK qualification](safe-client-qualification.md).

PR #232 implements authenticated/scoped
`GET /v1/multisig-transactions/{hash}/confirmations/` for API Kit 5
`getTransactionConfirmations`. It projects retained owner, signature, admission
time and Safe signature wire type through existing Core-validated record reads.
It makes no fresh owner, quorum or execution claim and does not renew proposal
bytes, revision or expiry. Read-rate and alarm housekeeping remain possible.
At release #232, Safe info, transaction detail, general/pending lists and next
nonce remained 501. Release #234 separately deploys info 200 behind disabled gates;
ordinary pending, detail and next-nonce operations still refuse by default. The
experimental owned executed-detail profile above is a separate explicit local
profile. All confirmation-list query parameters are refused. Native coordination
and API compatibility remain off in production.

The #232 local qualification passed: all 43 focused HTTP cases, the required check
and the five injected SDK profiles at their original 32/four/32/four/fifteen
request counts. The original ordinary SDK/owned-Safe profile passed four HTTP
requests, fourteen Worker RPC reads and three checkpoints. The new history
profile separately passed seven HTTP requests, fourteen Worker RPC reads and
three SQL/alarm checkpoints under its 120-second actor deadline. The same
one-signer history, native record bytes and fixed expiry survived actual local
owner removal and Worker restart; the removed signer's fresh write returned 422.
The history GET did not trigger an inspection. Read-rate charges progressed
3/6/7, while proposal evidence and expiry remained unchanged.

An initial lint-only check failure was fixed with sequential reductions;
assertions and limits were preserved. The workspace test command passed sixteen
tasks, eleven cached, including 35 service files and 1,460 service tests. PR #232
then passed all 32 source/main checks, immutable qualification and App deployment
readback. Native/API production flags remain off. Earlier browser results retain
their dated scope and do not qualify this new GET; the fresh Node profile above
qualifies retained history reads, without fresh Safe authority.

The dated successful runs qualify the tested local owner-write consumers, not App native integration
or drop-in Transaction Service compatibility. Complete indexed pending/history,
filters, pagination and next-nonce semantics remain open; unsupported reads refuse
instead of returning misleading empty history. See [native coordination](native-coordination.md)
and [the compatibility assessment](safe-transaction-service-compatibility.md).

Onchain publication and reconstruction have owned local-chain/browser fixtures;
no publisher is publicly deployed. Production diagnostics, observability, logs and
traces remain off; the unchanged invocation-logging flag is configured true.
Platform-envelope privacy and actual refusal attribution are not qualified. Local
functional evidence alone does not qualify native writes, publication or diagnostic
activation.

## Remaining gates

The next milestone is a complete, current transaction journey: discover and review
the proposal, approve with a real wallet, execute, verify the Safe outcome and
destination receipt, and recover without the Safu domain. The ordered
[three-track worklist](WORKLIST.md#next-milestone-and-execution-order) separates
product work from the later device and public-chain acceptance gates.

- Continue paired Safe/Safu screenshot and interaction review across remaining
  routes, dialogs, widths, themes and failures. The
  [route inventory](safe-route-parity/README.md) distinguishes source enumeration,
  partial/gated references and meaningful captures; it does not claim full parity.
- Separately qualify any additional source-discovery profile against explicit
  read, latency and capacity budgets. Deployed retention does not discover
  previously unobserved rows.
- Complete native coordination's full-store/concurrency, billed runtime/cost,
  public-transport cancellation and bounded body cleanup on early refusal, App integration of the qualified local two-browser
  consumer, and activation/rollback gates. Broader API Kit/REST reads need an actual
  consumer contract and honest coverage semantics.
- Preserve the worklist's security/performance, diagnostic privacy, marketing
  cache/cost and unexplained availability findings. A zero-vulnerability package
  audit is a scoped dependency result, not a security audit; the managed runtime's
  exact Node patch level remains unknown.
- Qualify physical wallets, public-chain execution/finality and domain-independent
  publication reconstruction separately. Contract-owner/passkey approvals, enrollment and
  recovery remain planned; Secure Enclave/PIV support is a separate experiment.

Local tests, CI, merge, deployment, activation, physical-device acceptance and live
transaction proof are distinct. Record each only when its own evidence exists.
