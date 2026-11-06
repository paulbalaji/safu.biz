# Independent read-only recovery

The installed recovery page is a separate static build. It does not call the Safu
domain, same-origin Worker APIs, Safe Transaction Service or a wallet. It has no
signing, publication or execution controls. This is not a replacement execution
client, public publisher deployment, independent chain-consensus proof or physical
wallet qualification.

## Install before an outage

Use a trusted source checkout and the pinned toolchain/dependencies. Run:

```sh
pnpm build
pnpm --filter @safu/app preview:recovery --port 4174
```

Open the loopback address printed by Vite. The complete portable static directory
is `apps/app/recovery/dist`; keep every file together. Any trusted static HTTP
server can serve it. Relative assets support mounting beneath a path. Direct
`file://` module loading is not supported. The ordinary App/Worker deploy does not
publish this separate directory. No CDN, external fonts, analytics, service worker
or on-demand upstream install is needed once the static files and server exist.
Keep a trusted local server available too: a fresh checkout/dependency installation
is not an offline bootstrap. Installed assets must be trusted; this page cannot
authenticate its own distribution.

## Offline review

Open or paste a canonical `safu.proposal.v1`, an existing
`safu.proposal-approvals.v1` handoff, or combined `safu.approval-evidence.v1` evidence.
Shared Core validates canonical fields/hash and genuine EOA signatures. Invalid
signatures fail the entire recovery; they are not silently removed. All ten signed
transaction fields, chain, Safe and hash remain visible without interpreting
calldata as trusted intent. Compact proposal, evidence and historical-approval
downloads remain independent files.

Files are regular browser File snapshots capped at 1 MiB with fatal UTF-8 decoding;
pasted text is bounded by actual UTF-8 bytes. File decoding can finish after
cancellation, but its late result cannot start recovery or network work. Recovery
yields between signatures, is cancellable and has a 25-second deadline. Editing,
replacing, clearing or cancelling invalidates old operations. Failed recovery
never installs a partial result. The page does not use persistent browser storage.

Offline validity establishes neither historical receipt inclusion nor current
owner membership, nonce, threshold, execution or destination outcome. Recovered
approvals remain historical, even if a signer has since been removed. Losing the
original proposal is recoverable from combined evidence. Without any retained
files, an online bounded publication search is now available below; it still needs
known publisher addresses and a block range. Canonical shared-link recovery with
that known scope has bounded owned-chain qualification below. Link-only recovery
without known publishers/ranges, complete history and recovery with neither files
nor a reachable RPC remain unqualified.

## Find publications without original files

Choose **Find publications** and explicitly enter chain ID, Safe, proposal and EOA
signature publisher addresses, one to ten inclusive block heights and a
browser-safe independent RPC. **Read proposal range** uses the existing shared
Core scanner. Nothing is fetched on opening or editing this form. No publisher is
deployed publicly by this feature; the owned local chain remains the qualification
surface. Intended publisher addresses are supplied by the user, not authenticated
by this page.

### Start from a shared transaction link

Open **Use a shared transaction link**, paste the full link or local transaction
path, and choose **Use transaction link**. Parsing is entirely local: the host is
never contacted, trusted or used as the RPC. The existing App route parser and
Core field schemas extract only chain ID, Safe and expected Safe transaction hash.
HTTPS links and loopback HTTP links are accepted; credentials, queries, ambiguous
normalization/encoding, non-transaction routes and oversized inputs are refused.
Approval fragments are navigation hints, not signatures or owner authority.

Applying a link fixes chain/Safe and restricts explicit selection to its matching
canonical proposal. Known publishers, one-to-ten-block range and independent RPC
are still required; the link contains neither transaction bytes nor a discovery
location. Other proposals remain visible in the unfiltered bounded range/audit,
but cannot be selected while the target is applied. No match is only a bounded
observation, never proof of absence or no pending work.

Editing, replacing or clearing the link cancels old work and clears previous
results/selection; a nonempty unapplied link blocks reads. Clear the target to
edit chain/Safe manually. Changing only the block range keeps a selected matching
proposal for later historical-signature recovery. The raw link and its host are
not persisted or exported, and nothing is fetched on paste or application. This
does not recover a proposal that was never published, infer unknown publishers
or ranges, or work without either retained bytes or a reachable independent RPC.

#### Bounded owned-chain link qualification — 6 November 2026

At `b3610376`, 60 scoped runtime assertions passed in one fresh Chromium context
and one fresh WebKit context. Real owned-Anvil publishers supplied two competing
nonce-zero proposals and genuine EOA signature publications. Original producer
files were hashed/deleted before either context opened; only canonical link
identity and explicit publisher/range/RPC metadata entered the page. Links came
from App `buildRoute`/`safeRoute`, not an actual App clipboard interaction. Actual
served JS/CSS matched installed assets; the entry was `index-DW5uW-KE.js`.

Both engines passed zero-auto-read application, generic credential/query refusal,
keyboard apply/clear focus, readonly identity, exact target-only selection,
range-only selection continuity and held-work invalidation. Proposal scans found
both genuine proposals in eight reads. Each held request closed on link editing;
released replies were suppressed after transport close, with no stale result or
follow-on read. This is not delivered-late-body or Cancel-button evidence.
Restoring normal transport stayed quiet until an explicit new read.

The complementary matrix covered canonical no-match and populated clear in
Chromium, and approval-fragment input plus replacement of a selection with two
historical approvals in WebKit. Those cases were not all repeated in both
engines. Actual handoff/review controls under all-HTTP denial recovered proposal B
with one signature in Chromium and proposal A with two signatures in WebKit,
without additional RPC. Identity, all ten signed fields, Core/setup Safe-oracle
hashes and downloaded signature bytes matched frozen genuine expectations.
Audits stayed unfiltered; actual audit/handoff downloads omitted raw links,
hosts, RPC URLs and harmless markers. Same-context desktop/narrow, light/dark
captures showed complete target fields; these were not physical device tests.

The campaign used two contexts, 106/120 RPC tickets (30 setup, 76 browser), and
262,022/20,971,520 charged RPC/setup served-body bytes. Its 82 observed browser
requests comprised six assets and 76 RPC calls; no external, Worker, Safe
Transaction Service or wallet requests occurred. Execution ended at 16:28:22 UTC,
before its 16:30:56 deadline. Source/observer counters are not exact client
consumption, wire bytes or memory limits.

Two zero-RPC/context-impact helper issues remain recorded: an incorrect source
lookup and unavailable optional Pillow; existing ffmpeg handled media review
without installation. The 23 console diagnostics comprise 18 WebKit stylesheet
CSP refusals, two invalid IPv6 CSP-source diagnostics and three password-form
notices. There were no uncaught page errors, not a clean-console qualification.
Owned contexts/controller/proxy/Anvil were stopped and compact evidence verified;
the shared static preview remained. This bounded matrix does not qualify unknown
publisher/range recovery, actual clipboard UI, native WebKit offline/File I/O,
physical wallets, current authority or public-chain execution/finality/outcomes.

A separate required Chromium/WebKit CI fixture now guards link application,
target-only selection, no-match and clearing of old selection/signature state on
link replacement through the built page and real offline controls. It shares
synthetic RPC observations with the discovery unit tests, not the genuine
owned-chain evidence above. Its fixed context/request/body/deadline limits and
finite quiet windows are documented in [CI](ci.md); it neither repeats nor expands
the genuine campaign's qualification.

#### Native Chromium clipboard handoff

On 6 November 2026, headed Chromium at
[`c65c0be`](https://github.com/paulbalaji/safu.biz/commit/c65c0be05258abaeeedc23eedec509b9ebef430e)
exercised the actual App **Copy link** control and native Ctrl+V into fresh
Recovery contexts. The App showed a frozen synthetic proposal and one unverified
signature candidate; its API snapshots and recovery RPC publications were
controlled fixtures, not chain observations. Desktop-light used an ordinary link;
narrow-dark used the actual imported-owner permalink and its approval fragment.

Each producer first copied its public synthetic Safe address successfully, avoiding
any read of pre-existing clipboard contents. Natural Tab/Enter activated Copy link,
then the producer context closed. The fresh consumer received the exact URL through
native paste, applied its chain/Safe/full hash without RPC or producer-host
requests, and explicitly read the supplied publisher range. Both proposals stayed
visible, but only the
target was selectable. The separate handoff and **Review offline** actions recovered
all ten exact fields/hash and zero signatures. No signature range was read: an
approval fragment did not carry the App's candidate into recovery. Clipboard APIs
were not replaced or read directly; default write-granted/read-prompt permissions
were unchanged. The browser process remained alive as clipboard owner.

Thirty runtime assertions passed across four contexts. The desktop recording and
viewport capture include the complete result and literal empty approvals. The
narrow run then stopped on a screenshot-helper error: `.field` uses
`display: contents`, so its wrapper has no bounding box. A separately bounded,
one-context visual-only follow-up loaded the frozen zero-approval proposal through
ordinary offline review. Three overlapping scrolled viewports show the identity,
all ten labeled values, disclaimers and `[]`. This completes frozen-state visual
coverage, not an uninterrupted narrow end-to-end replay; the original failure
remains recorded.

Earlier attempts remain separate. The first missed the second Review action;
continuing its second case after that stop violated the plan, so those later
observations are post-stop evidence, not clean qualification. Its static accounting
also omitted setup provenance fetches. A subsequent run stopped after a five-second
wait with one browser POST attempt but no fixture-server request. A two-context
diagnostic isolated loader-dependent gating: injected navigation displayed Chrome's
device-access prompt and refused after 10.062 seconds, while real HTTP navigation
returned two proposals in 505 ms. No permission was granted or denied. Exact
Chromium address-space internals and a prompt in the earlier recording were not
established. The final native run used real HTTP; CSP and product limits stayed
unchanged.

The final native run used six App API calls/860 response-body bytes and twenty
RPC calls/26,122 response-body bytes, within its 24-call-per-surface limits. Static
precharge was 6,243,461 bytes against 12 MiB; 6,243,197 bytes had matching observed
response hashes. One 264-byte favicon was emitted/charged without a browser-body
observation, so universal client-response verification is not claimed. The
527.845-second run stopped owned resources. The visual-only follow-up used zero
API/RPC calls and 1,407,566 matched static bytes, cleaning up in 158.776 seconds.
These are scoped body observations, not wire or process-memory caps. Four verbose
Chromium password-form notices in the native run and one in the visual follow-up
remain attributed; there were no uncaught page errors, not a clean-console claim.

This qualifies neither native WebKit clipboard/offline behavior, clipboard
persistence after full browser-process exit, physical devices/wallets, current
Safe authority, public-chain execution or destination outcomes. Known
publishers/ranges and a reachable RPC are still needed
without retained bytes. No product code, hosted deployment or activation changed.

#### Native WebKit clipboard handoff

On 6 November 2026, a separately bounded headed-WebKit pair at
[`fc1f354`](https://github.com/paulbalaji/safu.biz/commit/fc1f354db0683acbf88170c080c47cf7890ecf93)
passed 17 runtime assertions using the same frozen synthetic inputs. The actual
imported-owner permalink, public-address clipboard priming and natural Tab/Enter
on **Copy link** preceded producer-context closure. Native Ctrl+V in a fresh
Recovery context preserved all 208 URL characters, including the approval fragment.
Application made no automatic RPC or producer-host request; the explicit proposal
scan returned both full hashes with only the target selectable. Separate handoff
and offline Review actions recovered the exact identity/ten fields and zero
signatures, with the complete result and literal `[]` visibly captured. No
signature-range or follow-on RPC read occurred.

The first attempt stopped before execution on malformed tool arguments: no browser,
server or request started. It remains a separate zero-execution abort, not a WebKit
verdict. The authorized replacement used two contexts, three API calls/430 response
bytes, ten RPC POSTs/13,061 response bytes and one OPTIONS request. Static setup and
browser observations totaled 4,122,194 bytes, with all 18 response hashes matching.
Owned runtime was cleaned up in 518.448 seconds, within its fifteen-minute limit.
Its stopped controller was verified in a compact archive before duplicate removal.

Reported GTK viewports were 1280×844 for the producer and 1280×861 for the consumer,
not a uniform 844-pixel target. Optional permission queries were unsupported; no
permissions changed. Eight Recovery inline-stylesheet CSP errors coincided with
captures, but their exact issuer was not independently isolated. Required content
was readable; no clipboard errors, failed requests or uncaught page errors were
observed. This is not a clean-console claim. A post-cleanup read-only source-lookup
miss caused no runtime restart. CSP, product behavior and activation stayed intact.

This is desktop-light WebKit on the VM, not physical Safari/device acceptance or a
cross-theme/narrow matrix. The browser process remained alive as clipboard owner.
Native WebKit offline file I/O, clipboard persistence after process exit, current
authority and public-chain execution/outcome proof remain separate.

### Select a published proposal

Each returned proposal is a separate explicit choice, including competing
transactions at the same nonce. Select one and either review it offline or read
its historical EOA signatures. The signature range can differ from the proposal
range: changing only the block heights retains the selection but clears all prior
range/signature results. Changing chain, Safe, either publisher or RPC clears the
selection too. A signature search rereads the selected proposal receipt and
refuses if its canonical Safe transaction hash differs from the selected one.
Changing the recovery method unmounts/cancels discovery; late results cannot
overwrite the retained-file flow.

**Review proposal and signatures offline** copies a canonical handoff into the
existing input flow, where **Review offline** validates it again without network.
**Download proposal + historical approvals** retains both together for future
offline use. Range-audit downloads retain scope, anchor, references, rejected and
duplicate counts, but never the RPC URL. A range audit is not a combined receipt
evidence file and is not accepted as one by the offline input. No current Safe
observation is carried over: that is the separate explicit snapshot action.

History uses a distinct RPC allowlist: chain ID, logs, transaction receipts and
block headers only. There are at most 28 calls, 1 MiB per actual response, 4 MiB
aggregate and 25 seconds per explicit page, with the same no-cookie/referrer,
redirect/retry/CCIP protections. Core additionally limits a page to 32 matching
logs, eight distinct receipts, 3 MiB receipt data and 1 MiB compact output. Every
source height and the range-end anchor is rechecked. These conservative transport
caps can refuse a valid large receipt before Core's own limit; no truncation or
silent fallback occurs.

Results say **RPC-reported range**, **publisher unattested** and **current Safe
authority unverified**. Provider omissions, finality and publisher legitimacy are
not proven. Zero results never mean no pending transactions. A timeout, reorg,
malformed source or exceeded budget refuses the whole page, not an empty result.
A spammed/busy single block may be undiscoverable within these bounds. There is no
automatic scan loop, persisted cursor, hidden overlap policy or unbounded backfill;
the next height is informational, not proof that a subsequent range was read.

## Explicit independent RPC observation

Enter a trusted public or browser-safe HTTPS RPC (HTTP only on `localhost` or
`127.0.0.1`) with CORS
support, then explicitly check. Never enter private provider credentials. The URL
stays in tab memory, is masked and is absent from exports and user-facing errors.
The chosen provider necessarily sees your IP, Safe address and transaction fields.
Browser extensions, developer tools and an untrusted local server remain outside
this privacy boundary. URLs longer than 2,048 characters, usernames/passwords and
fragments are refused for both discovery and snapshot clients.

HTTP IPv6 literals such as `http://[::1]:8545` are refused before a fetch: the
supported Chromium/WebKit runs ignored the old bracketed IPv6 CSP host source.
The invalid source was removed rather than broadening the policy to arbitrary
HTTP. HTTPS IPv6 URLs remain eligible, subject to normal TLS/CORS requirements.
This RPC boundary does not restrict IPv6 shared links, which are parsed only as
local identity and never fetched.

Progress, cancellation and refusal feedback stays with the active step: file
feedback follows the retained input, while snapshot feedback appears inside the
RPC section. Editing either input clears the other step's feedback without
automatically reading, moving focus or changing the retained-file trust boundary.
Explicit keyboard cancellation returns focus to the initiating file/read control
only if Cancel held focus and its removal left focus on the document body. Input
and scope edits that cancel work keep their own focus; no deferred animation-frame
focus callback is added.
Offline and discovery results receive focus after React commits their headings,
rather than relying on an animation-frame callback to wait for rendering.

The read-only transport allows only chain ID, block number/header, contract calls,
code and storage reads. It omits credentials/referrer, refuses redirects and has no
retry, multicall, CCIP callback, automatic refresh or alternative endpoint. Each
attempt is bounded to ten seconds; an operation to 25 seconds, sixteen calls,
1 MiB per response and 4 MiB aggregate response bytes. These are data/work limits,
not total process-memory limits. An individual busy block/header can exceed the
limit; refusal is not evidence that the Safe or transaction does not exist.

Core reads version, owners, threshold, nonce and transaction hash at one block;
runtime attestation recognizes the pinned official proxy/singleton bytecode there.
A block header is observed before the account reads and rechecked afterward.
Mismatched chains, hashes, runtime or reorg anchors fail without a new snapshot.
Changing the RPC or input clears the prior observation; failed/repeated checks
cannot leave it presented as current. No network failure erases valid offline
evidence. RPC outage and entirely offline use still permit offline review.

The result is explicitly an **RPC-reported snapshot**, not chain consensus or
finality, and ages immediately. Matching signatures/nonce do not mean execution
readiness: guards, modules, destination effects and execution receipt checks are
not performed. Signing/execution consumers must make their own fresh authority
checks. No file or RPC observation grants coordinator owner/module authority.

## Qualification

Focused tests cover genuine-signature offline recovery, malformed input, byte
limits, cancellation, restricted RPC methods/URLs, actual response limits, request
budgets and credential-safe failures. The bounded discovery qualification below
covers recovery without original files when the scope and reachable RPC are
known; physical-wallet, public-chain and general cold-link acceptance stay open.

### Bounded publication discovery — 6 November 2026

Source `1a00ce1` was exercised with installed standalone assets, fresh browser
storage, a genuine owned Safe 1.5.0 and first-party publishers on Anvil 31337.
Producer inputs were deleted before browser creation. Core proposal hashes
matched the deployed Safe oracle. Chromium and WebKit recovered two competing
nonce-zero proposals from blocks 6–7, preserved the explicit selection while
changing heights, and recovered its two genuine historical EOA signatures from
blocks 8–10. The selected proposal receipt was outside that later range.

Opening/editing the form made no request. Moving the selection into retained
input did not automatically review it. Explicit offline review matched chain,
Safe, hash and all ten signed fields, retained both signatures and still said
**History unverified**. The actual 5,049-byte combined handoff downloaded in
WebKit recovered alone in fresh Chromium at 390px with every HTTP request denied;
its re-export was byte-identical. The 7,087-byte range audit retained its scope,
anchor and proposal/approval references without the RPC URL or marker. It was
not treated as combined receipt evidence.

Genuine empty ranges retained incomplete-coverage language. Identity edits
cleared selection; delayed cancellation and scope/RPC/mode replacement discarded
late work. Actual wrong-chain responses and labelled failure-only selected-hash,
anchor/reorg and out-of-range corruptions installed no successful page or
coverage. No invented successful RPC response was used. Provider markers were
absent from inspected app errors, downloads and browser storage.

Populated desktop-dark, desktop-light and narrow-light views passed representative
pixel/keyboard review, including audit/calldata scrolling, Tab escape and lower
download controls. This was not every engine/theme combination: narrow WebKit
resized its desktop-light context. Native WebKit offline file I/O and device
acceptance remain unqualified; HTTP-deny isolation is not native-offline proof.

The interrupted original attempt used one context and 51 RPC tickets; a separately
capped follow-up used three contexts and 88 tickets. Combined work was 139/140 RPC
tickets: 60 setup calls and 79 browser reads. Browser reads used only chain ID,
logs, receipts and block headers, at most 13 calls per operation, 7,636 bytes per
response and 27,439 bytes per operation. Proxy response bodies totalled 178,408
bytes. These are observed costs, not browser budget-exhaustion qualification;
the separate transport follow-up below exercises byte and deadline refusals.
There were no browser submissions, wallet/backend/external requests or uncaught
page errors. Twenty console entries included CSP/stylesheet/password advisories;
console cleanliness is not claimed.

Original recording-processing failure and follow-up helper, window-resize and
metadata-counter errors remain preserved as tooling failures, not product
successes. The follow-up ended before its deadline and its primary recording
processed successfully. Owned contexts, browsers, controller, proxy and Anvil
were stopped. This closes the bounded known-scope/no-original-file exercise,
not publisher authenticity, provider completeness, current authority, signing,
execution, destination outcomes, public finality or general domain-loss recovery.

### Browser transport limits and cancellation — 6 November 2026

The follow-up at `a437c74` used genuine owned-Anvil replies with labelled
whitespace padding, pacing or delays. Chromium passed actual response-size,
aggregate-byte, request-deadline and operation-deadline refusals, followed by
explicit recovery. WebKit correctly refused an oversized response without a page
or coverage, but its paced producer completed all 32 writes / 2,097,152 bytes.
Chromium stopped after 17 writes / 1,114,112 bytes. Both used the same 42-byte
chain-ID JSON followed by whitespace, no Content-Length and 64-KiB writes paced
80ms apart. That failed WebKit cancellation assertion stopped the campaign; its
two contexts and 68 RPC tickets remain a separate preserved attempt.

Source `63af031` adds explicit per-fetch abort on byte-budget violations, before
stream cancellation, and on transport failure. It preserves the existing
operation/request signal for `pipeTo`, all limits and the no-retry policy. Focused
tests require abort-before-cancel in both snapshot/history profiles and abort of
the aggregate-limit request.

The rebuilt installed page passed 23 post-fix runtime assertions. WebKit now
stopped the same paced producer after 17 writes / 1,114,112 bytes, closing before
completion at about 1.315 seconds; Chromium retained that behavior. WebKit also
refused the fifth 900-KiB response before a sixth request, refused a delayed first
reply in 10.475 seconds, and stopped a sequence of individually timely replies in
25.168 seconds, cancelling the sixth before body bytes. No refusal retained a
successful page/coverage or started follow-on work. Restoring normal transport
alone caused no reads during each one-second observation; explicit retry recovered
two genuine proposals in eight reads in both engines. Chromium's other three
transport cases were not repeated after the fix.

The post-fix campaign used two fresh contexts and 76/120 RPC tickets (30 setup,
46 browser), with 7,023,733/20,971,520 charged RPC/setup response-body bytes. These
are server/fixture observations, not exact browser consumption, total wire bytes
or process-memory caps; the aggregate producer buffered all 4,608,000 bytes.
There were no external, wallet, Worker or Safe Transaction Service requests and
no uncaught page errors. Two corrected asset-preflight observer errors, two proxy
listener warnings and twelve browser console entries remain recorded. Execution
ended before its deadline; owned contexts/services were stopped. Native WebKit
offline/device acceptance and browser method/request-count exhaustion remain
unqualified. No signing, submission or execution was tested.

The required `workspace-3` lane also runs a small built-page regression:
`SAFU_RECOVERY_TRANSPORT_REPORT=/absolute/outside-repo/path pnpm exec tsx apps/app/test/recovery-transport.browser.ts`.
It uses two fresh Chromium/WebKit contexts and a controlled failure-only RPC,
not Anvil or fabricated successful discovery. A paced stream targets 4 MiB; the
page must refuse it without coverage and close the producer before completion
and before the request deadline. The fixture checks no automatic/follow-on read,
external request, ambient cookie or referrer. Its two-minute CI step retains a
one-minute fixture deadline and writes reports outside the checkout. Producer
bytes remain server observations, not a browser memory or wire-byte limit.

The CI-fixture follow-up exposed an intermittent limit in the initial fix:
identical installed assets could refuse a response while WebKit's producer still
finished all 4 MiB. Four separately bounded WebKit probes used weak references to
observe the signal supplied to `fetch`, without adding listeners or retaining it.
In both failures that signal was already collected when the per-fetch controller
aborted; in both passes it remained alive and became aborted, closing the producer
after 17 writes. The earlier successful qualification remains a scoped observation,
not evidence that the composed-signal lifetime was reliable.

The transport now passes the controller's own signal directly to `fetch` and
explicitly forwards the existing attempt signal's abort event. That listener is
removed in `finally`. Byte/header refusals abort before cancelling the body, and
`pipeTo` still uses the existing attempt signal. Limits, methods and retry policy
are unchanged. Served HTML/JS/CSS hashes are recorded by the regression so a
source-restoration or build hypothesis can be checked against actual assets.

Four direct-signal WebKit probes and three uninstrumented Chromium/WebKit pairs
then passed: ten fresh contexts and ten RPCs, each closing after 17 writes /
1,114,112 server-observed bytes. All four weak-reference probes observed the direct
signal alive before abort and aborted afterward. The twelve earlier contexts,
including the failed attempts and negative control, remain separately accounted.
These repeated failure-only checks do not replace genuine discovery or deadline
qualification. Unit regressions also require that the signal passed to `fetch`
belongs directly to an aborting controller, rather than relying on whether a
particular browser run happens to collect a composed signal.

Independent requalification at `d2d2c356` then passed 44 runtime assertions using
genuine owned-Anvil payloads in one fresh context per engine, without signal
instrumentation. Installed and served HTML/JS/CSS matched; the entry was
`index-5t1oCR1V.js`. Both engines passed streamed oversize early close, fifth-response
aggregate refusal without a sixth read, request and operation deadlines, declared
2-MiB header refusal before any server body attempt, and actual **Cancel range**
on a stalled response. No refusal retained a page/coverage or issued follow-on
work. Each restoration stayed quiet for one second; explicit baselines and final
retries recovered two genuine proposals in eight reads each.

The new campaign used 93/120 RPC tickets (30 setup and 63 browser), two contexts,
and 11,649,926/20,971,520 charged RPC/setup body bytes. A wrong Cancel locator
caused one extra genuine request that ended at its request deadline; it is counted
and is not cancellation evidence. A subsequent bookkeeping closure error occurred
after actual cancellation and was corrected without another request or context.
Both helper errors remain recorded. Fifteen console diagnostics and two proxy
listener warnings remain; there were no uncaught page errors or external, Worker,
Safe Transaction Service or wallet requests. Execution ended within its deadline;
owned contexts/services were stopped. This is one bounded genuine matrix per
engine, not exhaustive reliability, native-offline/device or public-chain proof.

### Bounded owned-chain browser qualification — 6 November 2026

The initial campaign used the built page at source `4471729`, with matching rebuilt
asset hashes, an official Safe 1.5.0 proxy/singleton on owned Anvil 31337, a 2-of-3
account and two genuine local EOA signatures from three real publication receipts.
Original proposal/signature inputs were deleted before browser creation. Exact
identity/hash/all ten fields matched the fixture and contract oracle; downloaded
proposal/evidence/approval files matched the retained data. A fresh Chromium
context recovered from the downloaded combined evidence alone. These are local
receipts and test signatures, not public-chain or physical-wallet proof.

Chromium offline review made no request after the three installed asset requests.
One explicit independent check used twelve genuine reads and observed recognized
runtime, the contract hash and a matching nonce at anchored block 8. A failed RPC
check removed that observation but preserved offline evidence; only explicit retry
started another read. Delayed cancellation and input/RPC replacement each stopped
after one call and discarded late results. Wrong-chain/runtime/header/reorg and
declared-size failures were controlled corruptions of real replies, never invented
successful observations. Malformed UTF-8, oversized file and forged-hash refusals
left no partial recovery. No browser signing, execution or destination check ran.

WebKit's `context.setOffline(true)` failed native file import. A standalone
three-byte `File.arrayBuffer()` also threw `NotReadableError`, outside application
code. Disabling that emulation while denying every HTTP request restored the
platform probe and actual file recovery, downloads and reimport. This qualifies
HTTP-deny isolation, **not WebKit native-offline or device acceptance**. The failed
attempt remains part of the evidence; paste is an available input, not a claim
that the native file-I/O issue is fixed.

Representative desktop/narrow and both-theme pixels, keyboard disclosures,
180-pixel calldata scrolling, Tab escape and lower actions were reviewed in both
engines. An immediate PageDown observer incorrectly sampled unchanged scroll;
the later settled position proved scrolling. Both samples were retained. Three
of eight persistently reserved contexts were used; narrow WebKit reused its
existing context rather than a fresh fourth context. Qualification stopped before
its deadline; teardown/evidence packaging followed separately.

The campaign made 52 browser requests: nine static assets and 43 read-only RPC
calls, at most twelve per check. The proxy recorded 100,924 response-body bytes in
total, maximum 42,941 for one reply. There were no wallet/backend or external
requests and no uncaught page errors, but sixteen console diagnostics included
intentional failures and WebKit platform/CSP messages: console cleanliness is not
claimed. Owned fixture processes and three contexts were closed afterward.

That initial campaign left runtime qualification open for WebKit RPC/cancellation/refusals, genuine
nonce/owner drift, nested Safes, request/aggregate budget exhaustion, streamed
oversized bodies, offline-recovery cancellation, multibyte pasted input and
post-RPC-entry re-export privacy. Separate follow-ups must retain their own
budgets and evidence, not erase these limits or the failed attempts.

### Separately bounded WebKit and authority-drift follow-up

The follow-up used the unchanged `4471729` runtime at tests/docs head `e93a6cf`;
source-tree and installed-asset hashes matched. Two new persistently reserved
contexts started with empty storage and only three installed asset requests each.
The original campaign's data and ledgers were not rewritten. Fresh owned-chain
receipts/evidence were generated for this follow-up, not relabelled historical
evidence from the first run.

WebKit's genuine block-8 snapshot passed with twelve reads. Delayed cancellation
stopped after one call without installing a snapshot or starting queued work.
A controlled wrong-header refusal stopped after three calls with no partial
observation or automatic retry. Native offline emulation was not repeated;
HTTP-deny isolation and its narrower claim remained explicit.

A real, authorized **outside-browser fixture governance transaction** removed one
original signer. The expected Safe execution event/hash and current state verified
nonce 0 to 1, owners 3 to 2, and threshold 2 unchanged. This did not execute the
retained proposal. Explicit WebKit recheck and a fresh Chromium witness each used
twelve reads and showed block 9, retained nonce 0 conflicting with observed 1,
2-of-2 owners and only one signature from an observed owner. Both original
historical signatures and the proposal stayed intact; no execution-readiness
label appeared. Actual 9,141-byte evidence downloads in both engines were
byte-identical before/after governance and omitted the harmless RPC marker/URL.

Twenty scoped assertions passed. The follow-up used two of two reserved contexts,
46 browser requests (six assets and forty read-only RPC calls), at most twelve
calls per check, and 145,697 proxy response-body bytes; the largest reply was
42,941 bytes. Cookies/referrers were absent. No Safu/Worker/STS, external or wallet
request occurred. One coordinate-input attempt missed the RPC field after resizing;
labelled controls completed it without changing the wrong field or issuing a read.
That failed attempt remains recorded. Eight console entries included CSP/stylesheet
diagnostics and a password-field advisory; there were no uncaught page errors,
but this is not a clean-console claim. Tests and teardown finished before the
separate deadline. Both contexts and owned controller/proxy/Anvil were stopped.

Ten focused unit tests additionally cover the request/actual-body/aggregate-byte
limits, cancellation of a pending response stream with next-read suppression, and
multibyte input bounds. These are shell test results, not browser limit-exhaustion
evidence. Still open: native WebKit offline/device acceptance, browser-only budget
exhaustion and offline-crypto cancellation, nested ownership in this page, cold
links/no-retained-file recovery, public-chain finality and physical-wallet proof.
