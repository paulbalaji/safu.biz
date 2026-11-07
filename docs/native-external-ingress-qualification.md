# Local external native ingress qualification

Native coordination and compatibility remain disabled in production. These
fixtures qualify local synthetic HTTP behavior, not Safe authority, production
transport or arbitrary-provider cancellation.

The preserved default Wrangler campaign failed its strict complete-response
`400/body_timeout` oracle with an unfinished external upload. Immediate fixed
400 and 503 control responses also waited for the upload to end. The pinned
Wrangler 4.151.3 development bundler injects
`middleware-ensure-req-body-drained.ts`: its `finally` drains an unused request
body to EOF before delivering the downstream response. That development-only
middleware is an actual extra transport boundary; it is absent from the normal
programmatic Miniflare listener. The earlier failures and internal-body success
remain separate evidence.

Two separate repository consumers passed locally on 2026-10-23:

```sh
pnpm exec tsx apps/service/test/native-coordination.worker-smoke.ts --external-body-qualification
SAFU_NATIVE_EXTERNAL_HTTP_REPORT=/absolute/fresh/report-directory node apps/service/test/native-coordination.external-http.fixture.mjs
```

The first command keeps the existing whole Worker campaign, authentication and
scope checks, strict external five-second response oracle, raw RPC ownership,
restart/expiry checks and disabled-route cleanup. Only this explicit mode sets
Wrangler's existing `WRANGLER_DISABLE_REQUEST_BODY_DRAINING=true` development
switch. It retains the 120-second campaign and original request/RPC caps. The
default command and its known failed transport configuration remain unchanged;
there is no fallback to an internal synthetic-body control after failure.

The second consumer resolves the installed locked Wrangler's Miniflare and
esbuild dependencies. It bundles the existing local-only Worker entry and
uses one normal loopback Miniflare HTTP listener with the actual gateway and
SQLite object. It never calls `dispatchFetch`, uses a proxy to release a
response, or performs a real provider RPC. In its default invocation, outbound
work is refused and must remain zero.
Its bounds are 45 seconds, 32 HTTP requests, 4 KiB per response and 64 KiB in
aggregate; the separate process owner must also enforce teardown and a hard
wall. Full JSON artifacts are capped at 128 KiB and stdout is a small summary.

One immediate control and one native timeout each send exactly one byte of an
unfinished chunked upload. Complete exact error bodies must arrive while the
request writable side is still unfinished, before the explicit 7.8-second end
command: within one second for the immediate control and 4.5–7.5 seconds for the
native body timeout. Headers alone or completion released by ending the upload
cannot pass.

A third external upload is destroyed only after actual object instrumentation
observes raw body reading. The consumer requires subsequent raw body settlement,
unchanged canonical count/revision/alarm, no outbound/RPC work and successful
fresh metadata admission. It records Worker and object request-abort signals
separately. A socket close or a body-pipe rejection does not establish that a
completed-body client's disconnect reaches `Request.signal`, physically cancels
arbitrary RPC, or authorizes execution. The existing full campaign's disconnect
observation stays explicit when propagation is not observed.

Source snapshots must match before and after each consumer. The fixtures use
only synthetic credentials, addresses and local state. Actual execution,
independent review, CI, deployment and production activation are separate gates.

The full explicit Wrangler campaign completed naturally in 29.009 seconds under
its process supervisor. It made 33 fixture requests, 12 readiness probes and 35
synthetic RPCs. The complete external `400/body_timeout` response arrived in
5.019 seconds. Restart preserved the exact canonical record and original expiry;
credential-removed, API-disabled cleanup left zero records and no alarm, without
additional RPC. The completed-body client-disconnect signal remained
`not_observed`.

The normal-Miniflare consumer completed naturally in 16.042 seconds with twelve
HTTP requests, 4,583 response bytes and zero outbound calls. Exact immediate and
native timeout responses completed in 0.904 ms and 5.017 seconds, respectively,
while their uploads were unfinished and before either 7.8-second end command.
Destroying a third socket after observed raw body reading was followed by an
actual body-pipe rejection and successful metadata admission. Canonical records,
revision and alarm stayed unchanged. Neither Worker nor object request-abort
signal was observed. This qualifies that unfinished-body stream's settlement,
not propagation of completed-body disconnects or cancellation of arbitrary RPC.

Two private harness failures remain preserved separately. The first expected
restart/cleanup report fields that were emitted only by the internal mode,
although the actual external Worker campaign passed its assertions. Two
report-only conditions now emit those fields for the explicit external mode;
the fresh full campaign passed. The second expected an esbuild exit callback
before the normal-Miniflare Node owner exited. The repository consumer passed,
but that private wrapper failed its callback-count assertion. The compiler exit
status is unknown; the supervisor observed the owner and process group gone,
and fresh checks found every recorded child PID absent. Neither failure is
relabeled as a passing wrapper. Normal-Miniflare disposal explicitly terminated
its owned workerd with SIGKILL; no natural workerd-exit claim is made.

## Completed-body consumer: bounded fallback observed

This separately selected branch extends the second consumer while preserving
the default unfinished-upload/zero-outbound profile:

```sh
SAFU_NATIVE_EXTERNAL_HTTP_REPORT=/absolute/fresh/report-directory node apps/service/test/native-coordination.external-http.fixture.mjs --completed-body-cancellation
```

It uses the existing synthetic proposal helper and the existing Miniflare
custom Node outbound service as one owned local RPC sink. Two valid JSON POSTs
must actually reach object body `pipe-fulfilled`, and each first `eth_chainId`
request is held without a response. A is bound before B starts; B is then bound
from its consumed body and the only new RPC. A third admission must have the
exact `429/native_busy` error body; another kind of 429 is not sufficient.

Only A's real external socket is destroyed. Prompt credit requires independent
Worker and object abort-counter increases, actual A upstream-response close,
and successful metadata admission while B remains physically held before and
after the probe. All of these must occur before A's external-POST start plus
the unchanged five-second RPC timeout, a conservative cutoff earlier than the
actual RPC timer's expiry. A local socket close or later slot recovery cannot
satisfy that causal witness. B is untouched throughout a fallback observation.

If prompt propagation is absent, the report must explicitly say
`not_observed_bounded_fallback` with `cancellationPassed: false`. It may pass the
bounded-fallback profile only after both raw RPC responses close naturally,
no queued/retried method starts, the unaborted B request receives a bounded
error, canonical count/revision stay zero, alarm stays null, and fresh metadata
admission recovers. Owner teardown cannot supply settlement evidence.

The same 45-second wall, 32 total HTTP requests (including the two local RPCs),
4-KiB response and 64-KiB aggregate response caps remain. RPC input is separately
limited to 4 KiB each/8 KiB total, exactly two first methods and no response from
the owned sink. This measures the normal-Miniflare custom-outbound boundary,
not production ingress or arbitrary-provider Request.signal propagation. It
cannot establish disconnected requests generally do not commit; post-commit
uncertainty and explicit read/retry of the same identity remain separate.

The handler binds the actual Host to `127.0.0.1:1`, method to POST and
path to `/` before any RPC hold or event credit. This is paired with the pinned
generated `http://127.0.0.1:1` configuration and unchanged RPC consumer. The
host-style Miniflare adapter does not independently expose the original scheme;
that limitation is reported, not reconstructed from the local socket or an
injected header. This local custom-outbound authority check is not a full-URL,
TLS, production ingress or arbitrary-provider qualification.

Both profiles ran locally without the `enable_request_signal` compatibility
flag on 23 October 2026. These runs form the flag-absent baseline.
The original default completed in 17.344 seconds with twelve HTTP requests,
4,583 response bytes and zero outbound calls. Its exact immediate and native
timeout bodies completed in 1.150 ms and 5.016 seconds while the uploads were
still unfinished. Raw unfinished-body settlement passed; neither Worker nor
object request-abort signal was observed.

The completed-body profile completed in 6.578 seconds with 24 inbound HTTP
requests and exactly two held first RPCs: 26 of the unchanged 32-request cap.
Those RPC packets contained 47 bytes each, 94 bytes total; HTTP responses
contained 12,977 bytes. Both actual target observations matched the required
Host, method and path. Plain pinned Node 26 imported the existing TypeScript
signing helper without a loader or shim, and both complete proposal bodies
reached actual object `pipe-fulfilled` before their held RPC observations.

With both slots occupied, the metadata probe returned the exact
`429/native_busy` response. Only A's external socket was destroyed. Neither request-abort counter increased, and
A's raw RPC response closed after the conservative five-second cutoff. The
explicit result was `not_observed_bounded_fallback`, with
`cancellationPassed: false` and `boundedFallbackPassed: true`. B was never
aborted by the fixture: it received the exact
`503/native_inspection_unavailable` body after about five seconds. Both held
response transports and external client sockets closed before owner teardown;
no later RPC method or retry began, and fresh metadata admission recovered.
Canonical count and revision stayed zero, the canonical records remained empty,
the table-name set stayed unchanged and the alarm stayed null. This does not
claim byte equality of the rate ledger or all SQL rows.

Both Node owners exited with code zero, within their existing 60-second work
plus five-second TERM and five-second reap bounds, with 64-KiB combined output
caps. Source/Core and pinned-tool snapshots matched before and after each run.
The supervisor observed both owned process groups gone, and fresh checks found
the two owners and all four recorded children absent. Miniflare explicitly
stopped each workerd with SIGKILL. Neither compiler emitted its exit callback
before the Node owner exited, so both compiler exit statuses remain unknown;
physical absence is not a natural compiler-exit claim. Both private runtime
flags were restored to their exact disabled bytes.

The offline control adapter initially failed before any consumer ran because a
source-fragment delimiter assumed a space that formatting changed to a newline.
The failed attempt remains separate. A unique, bounded source-boundary repair
then passed all 36 extracted controls without changing their predicates or
expected outcomes. Earlier private report-shape and compiler-callback failures,
the original default Wrangler transport failures and its explicit-mode results
remain preserved separately.

This qualifies the measured local timeout fallback, not prompt completed-body
cancellation. Cloudflare documents `enable_request_signal` as an explicit opt-in
for incoming request cancellation; its compatibility-flag entry has no default
enable date. A compatibility date alone does not select it. The flag-absent
baseline therefore does not qualify that supported configuration. See the
[feature announcement](https://developers.cloudflare.com/changelog/post/2025-05-22-handle-request-cancellation/)
and [compatibility flags](https://developers.cloudflare.com/workers/configuration/compatibility-flags/#enable-requestsignal-for-incoming-requests).

The completed-body profile now selects only `enable_request_signal` in its
local Miniflare worker configuration. The default profile still omits it;
production configuration and the separate passthrough flag are unchanged.
One separate flag-enabled run completed in 6.587 seconds with 24 inbound HTTP
requests, two held RPCs, 94 RPC-input bytes and 12,918 response bytes. The report's
`calls: 24` excludes its `outboundCalls: 2`; their total is 26. The same strict
both-signal/A-close/B-held oracle again recorded
`not_observed_bounded_fallback`, with `cancellationPassed: false`. Both abort
counters remained zero, A's raw close was after the conservative cutoff, and
untouched B received the exact `503/native_inspection_unavailable` response.
Canonical count/revision remained zero, records remained empty, the alarm
remained null and metadata admission recovered without later RPC work.

The flag-enabled Node owner exited with code zero, its group was gone and fresh
checks found the owner and both recorded children absent. Workerd again ended
with Miniflare's SIGKILL; the compiler's exit callback was not observed, so its
exit status remains unknown. Exact source/Core/tool snapshots and disabled
helper restoration passed. The original default was not repeated for this
completed-profile-only configuration change.

The opt-in flag is a documented feature requirement; this local observation
still does not establish prompt propagation across the entire measured
Miniflare/gateway/object/custom-outbound path. It is not evidence that incoming
request signals are generally unsupported. Production ingress,
arbitrary-provider cancellation, maximum-state resource/cost qualification and
post-commit uncertainty remain separate gates. Native coordination and
compatibility remain disabled in production.

## Direct user-worker ingress diagnostic

A separate opt-in selects the same completed-body consumer through a real
loopback TCP socket bound directly to the configured user Worker:

```sh
SAFU_NATIVE_EXTERNAL_HTTP_REPORT=/absolute/fresh/report-directory node apps/service/test/native-coordination.external-http.fixture.mjs --completed-body-direct-socket
```

The pinned Miniflare 5.20261019.1-beta normal listener first enters an internal
entry Worker with compatibility date 2025-03-17 and no `enable_request_signal`
flag, then forwards to the configured user Worker. The user Worker's opt-in
does not change that separate entry Worker's flags. This is a concrete local
transport-model hypothesis for the earlier zero Worker abort counters, not a
proven cancellation failure cause.

Only this diagnostic adds one owned loopback direct socket using the installed
`dev.unsafeDirectSockets` and `unsafeGetDirectURL` APIs. Its port must differ
from the normal entry socket, and the selected URL must be plain HTTP on
`127.0.0.1` with no path, query, fragment or credentials. It sends actual Node
HTTP requests; it does not use `dispatchFetch`, replace the gateway/object, or
inject a request signal. The normal listener and original default/normal
completed-body profiles remain unchanged.

The same A-before-B body/RPC binding, exact occupied-slot refusal, both-signal
requirement, A raw-close cutoff, B-held metadata probe and strict timeout
fallback remain. The profile still has a 45-second wall, 32 total HTTP requests
including owned RPC, 4-KiB response cells, 64-KiB aggregate responses and a
128-KiB report. The process owner retains 60 seconds plus five-second TERM/reap
bounds and 64-KiB output. No extra RPC method, provider or production flag is
authorized.

One direct-socket run completed in 6.827 seconds with 24 inbound requests and
two owned RPCs (26 total), 12,918 response bytes and 94 RPC-input bytes. The
selected direct socket used a different port from the normal entry socket.
The result was again `not_observed_bounded_fallback`, with
`cancellationPassed: false`. Worker and object abort counters remained zero.
A's client socket closed 1,048 ms after its POST started, but its owned RPC
transport closed 5,015 ms after that start, 15 ms after the conservative cutoff.
Untouched B received the exact `503/native_inspection_unavailable` response.
Canonical count/revision remained zero, records remained empty, the alarm
remained null and metadata admission recovered. No later RPC method began.
Bypassing the internal entry Worker therefore did not establish it as the
cause of the missing prompt observation.

All 52 extracted source controls and the input check passed before this run.
The first private control attempt had stopped before consumer execution because
its fake argv array came from a different VM realm. Constructing that array in
the same realm repaired the adapter without changing a consumer predicate.
That failure remains separate from the actual direct-socket result.

The Node owner exited naturally with code zero in 7.102 seconds under the same
supervisor bounds. Exact 159-row service/Core/entry and six-tool snapshots
matched before and after. Its process group was gone and fresh checks found
the owner and both recorded children absent. Workerd ended with Miniflare's
SIGKILL; the compiler exit callback was not observed, so its exit status remains
unknown. Both private runtime flags were restored to their exact disabled
bytes. This is direct-ingress bounded-fallback evidence only; production
cancellation and native activation remain unqualified.

## Explicit TCP reset diagnostic

A separate `--completed-body-direct-reset` profile retains the same direct
user-Worker socket and A/B consumer, but A's abort calls Node's native
`socket.resetAndDestroy()`. It requires the actual connected owned IPv4 loopback
TCP socket and records the requested method. Node documents this API as sending
a TCP RST. The earlier `socket.destroy()` result recorded local close events,
not packet flags, so it is not relabelled as a proven FIN. See the
[Node socket API](https://nodejs.org/api/net.html#socketresetanddestroy).

Default, normal completed-body and direct-destroy profiles retain their previous
transport operations. B remains untouched. Both Worker and object signals, A's
owned RPC close before the conservative cutoff and metadata admission while B
is still held remain required for prompt credit. A local close event or the
chosen API alone cannot award that credit. The same 45-second/32-total-request
and byte bounds, 60+5+5 process bound and teardown requirements apply. No
passthrough flag, injected signal or production configuration changes are made.
The first reset run recorded prompt cancellation during the A-only interval:
both signals incremented, A's RPC closed before the cutoff and metadata returned
200 while B was still held. Its shared abort helper also selected reset for B's
later cleanup, after the successful probe. That actual result is preserved as
pre-cleanup evidence, not whole-actor A-reset/B-destroy qualification. The
current profile narrows reset to A and records B's ordinary destroy cleanup.
All earlier negative results remain.

One corrected run passed in 6.120 seconds with 17 inbound HTTP requests and two
owned RPCs (19 total), 7,188 response bytes and 94 RPC-input bytes. A's owned RPC
closed two milliseconds after its reset command; both Worker and object abort
counters incremented by the observation two milliseconds after that command.
The successful metadata probe carried a Worker observation timestamp five
milliseconds after the command and completed before B's cleanup at six
milliseconds. B's consumed RPC remained held before and after the probe; the
existing cleanup then called B's ordinary `destroy()`. B's RPC remained held
until its bounded inspection settled about 5.008 seconds after B's RPC start.
The final abort counters were one each. The report recorded
`prompt_observed`, `cancellationPassed: true` and `boundedFallbackPassed: false`.

Recovered metadata retained exact zero count/revision and an empty result set.
Canonical records remained empty, the alarm remained null and the table-name
set was unchanged. These checks do not assert byte equality of rate-ledger rows.
No later RPC method or retry began. The same 45-second/32-request and byte
limits applied; no default or normal-listener consumer was substituted or
repeated to obtain this result.

Four syntax checks, 67 extracted source controls and the pinned input check
passed before this corrected run. The nine new abort controls were initially
found during source review to select an earlier upload helper; that unexecuted
draft was preserved and extraction was scoped to the unique completed-body
helper before the reset controls ran. Four additional controls then verified B's
ordinary-destroy selection and refusal boundaries. The earlier first reset run
with post-probe B reset cleanup remains a separate actual epoch.

The Node owner exited naturally with code zero in 6.344 seconds, with no
supervisor escalation, no live owned group and fresh absence checks for the
owner and both recorded children. Exact 159-row service/Core/entry and six-tool
snapshots matched before and after. Miniflare stopped workerd with SIGKILL;
the compiler exit callback was not observed, so its exit status remains unknown.
Both private runtime flags returned to their exact disabled bytes.

This proves prompt propagation for the measured direct user-Worker socket and
explicit native reset operation through the gateway/object/owned RPC boundary.
It does not establish the packet type of prior `destroy()` calls, normal
Miniflare entry forwarding, public-edge/proxy behavior or arbitrary-provider
cancellation. The Node API was selected and observed; no packet capture was
performed. Native coordination and compatibility remain disabled in production;
resource/cost, security/configuration and separately reviewed activation gates
remain.

## Normal entry with explicit TCP reset

The separate `--completed-body-entry-reset` profile fixes the client operation
to the qualified A-only native reset while selecting the normal Miniflare entry
listener. It omits direct-socket configuration and does not call the direct URL
API. Its report identifies `normal-entry` and the selected origin. The existing
default and three completed-body selectors retain their mappings; unknown or
combined selectors refuse before starting the consumer.

The actual A/B operation, both-signal/cutoff/metadata200 oracle, B ordinary
destroy cleanup, canonical-state checks and all operational bounds are
unchanged. Only the configured user Worker has the existing request-signal
flag; Miniflare's internal entry configuration is not patched. This next
comparison completed once in 6.157 seconds with 17 inbound requests and two
owned RPCs (19 total), 7,188 response bytes and 94 RPC-input bytes. Its report
recorded `normal-entry` with the selected origin equal to the entry origin,
`prompt_observed`, `cancellationPassed: true` and `boundedFallbackPassed: false`.
A's owned RPC closed two milliseconds after its reset command, and both abort
counters had incremented at the observation three milliseconds after it. The
successful metadata probe carried a Worker observation timestamp five
milliseconds after the reset and completed before B's ordinary destroy cleanup
at seven milliseconds. B's RPC was still held before and after the probe and
settled about 5.005 seconds after B's RPC start. Final abort counters were one
each; canonical count/revision remained zero, records remained empty and the
alarm remained null. No later RPC method or retry began.

Four syntax checks, 70 extracted source controls and the pinned input check
passed first. The added entry-selector/config/URL control verifies this branch
neither creates direct sockets nor calls the direct URL getter. All 159
service/Core/entry and six-tool snapshot rows matched before and after the run.
The Node owner exited naturally with code zero in 6.436 seconds, with no
supervisor escalation; its group and the owner plus both recorded child PIDs
were absent. Miniflare stopped workerd with SIGKILL, and the compiler exit
callback remained unobserved/unknown. Both private runtime flags returned to
their exact disabled bytes.

These samples distinguish the selected client termination operation: explicit
native reset produced prompt evidence through both measured entry paths, while
the preserved ordinary-destroy samples did not. They do not establish previous
packet flags, a general FIN-versus-RST claim or a Miniflare internal-entry defect.
No entry Worker, gateway, object or RPC implementation was patched to obtain
the result. This qualifies the configured local request-signal/reset path, not
public ingress/proxies, arbitrary providers or production activation. Native
coordination and compatibility remain disabled; maximum-workload and billed
resource/cost, security/configuration and activation review remain separate.

## Local early header-refusal HTTP qualification

The optional `--early-refusal-body-cleanup` selector passed one owned local run on
27 October 2026. Independent actual review and release checks remain separate. It uses
the ordinary programmatic Miniflare entry, gateway and SQLite object, with no
production change or outbound RPC. Existing selectors remain unchanged.

Three sequential unfinished uploads each call the client write method with one
byte; queued/write-accepted bytes are not proof of server consumption. Missing authentication
must return exact401/native_unauthorized, text/plain exact415/content_type, and
Content-Length1048577 with one client byte written exact413/body_too_large. Each complete
fixed JSON/no-store response must finish within one second without request.end.
A separate passive two-second transport-close window cannot grant raw
Request.body settlement. The client then destroys and joins its own socket;
that cleanup command never supplies server-cleanup credit. Close initiator and
raw body settlement stay explicitly unqualified; a passing response/state report
does not claim the larger early-refusal body-cleanup gate has passed.

The mode makes exactly13inbound requests: one health and three times baseline
stats/upload/after stats/metadata recovery. It requires zero outbound work, no
canonical rows/revision/bytes/scopes/alarm change and successful metadata recovery.
For authorized B/C, exact Worker/stub/DO entry-return traces and an installed
observer on the original DO Request.body are prerequisites to the no-pipe-start
assertion. B text/plain labeling is enabled only by the new fixture flag; default
mode labeling is unchanged. The wrapper keeps the original pipeTo arguments,
returned promise and body identity; it does not read, tee or cancel the body.
Missing auth instead requires Worker entry-return with no stub/DO events; no body
observer or raw settlement is claimed for it. Missing auth must not initialize store tables or
charge the object ledger; each authorized header refusal consumes exactly one
existing rate attempt. Read-only fixture stats expose those counters only under
the new test binding. They never seed or repair SQL, read a body or invoke RPC.

The existing45second/32request/4KiBresponse/64KiBaggregate/128KiBreport and owned
Miniflare disposal/source-snapshot limits remain. No extra wrapper, provider,
contract, signing operation, clock override, retry or fallback is introduced.
This mode qualifies only earned local observations, not public ingress, arbitrary
provider cancellation, whole-Safe pending/history, billing, execution authority
or production activation. Native coordination and compatibility remain disabled.

The new run made thirteen HTTP requests, observed 3,920 decoded response-body
bytes and made zero outbound RPC calls. Its fixture measured 548 ms; its owned
parent measured 1,379 ms. Full 401, 415 and 413 responses finished in approximately
2.60, 1.50 and 1.35 ms without ending the uploads. The observed sockets closed
before client safety commands. That is local transport observation, not proof
of raw Request.body settlement, close initiator, server consumption or public
provider behavior. Raw settlement and the broader cleanup gate remain false.

Positive B/C observer traces, unchanged empty canonical counters and exact rate
increments passed. The saved rate checkpoints show B 1 to 2 and C 3 to 4;
metadata recovery returned 200 after each refusal. No final rate snapshot follows
the last recovery, so a final count of five is not directly measured.

The original default consumer separately passed twelve HTTP requests, 4,583
decoded response-body bytes and zero outbound RPCs. Its fixture measured 15,980 ms
and its parent 16,811 ms. The existing body-timeout response completed at about
5,018 ms, and the disconnect case observed actual pipe rejection after its abort
command. Each mode preserved thirteen explicit fixture/Core input fingerprints
and 174 parent snapshot entries. Their parents and fixture owners exited
naturally; the saved esbuild exit callbacks are absent and remain unknown, while
the workerd disposal callbacks record SIGKILL. Fresh individual and owned-group
absence is separate evidence; neither child is relabelled a natural exit.

The new selector is added after the original external HTTP CI control. The first
local check caught a new shadowed timer identifier; only that local name changed,
with no baseline refresh or weaker assertion. Required checks passed on the
qualified code. CI, merge, production deployment and activation remain separate.

### Authorized header cancellation — 7 November 2026

The native controller now requests cancellation after an untouched-body 415/413
refusal. Its fixed error response does not wait for cleanup, but the raw action
retains its work permit until the original cancellation promise settles. Deferred
fulfillment and rejection both recover the corresponding permit; two held
cancellations still produce `429/native_busy`. These paths start no inspection
or execution-detail reads and retain no proposals or alarms. The shared reader,
authentication gateway and existing budgets are unchanged.

The early-refusal consumer now observes the original DO body's `cancel` method
only under its existing selector. It passes through the same reason and returned
promise without initiating cancellation itself. Both positive observer-installation
and cancellation-start/fulfillment records are required. The existing post-refusal
stats request now captures those records before the caller's safety destroy;
cleanup cannot supply credit retroactively. No extra HTTP request or body read was
added, and the original no-pipe-start check remains.

The fresh local profile passed thirteen HTTP requests, 4,672 decoded response bytes
and zero outbound calls. Both authorized refusals recorded cancellation fulfillment
before client safety cleanup, with unchanged canonical state, one existing rate
attempt each and successful metadata recovery. Missing authentication still returns
401 without entering the object; its raw body settlement remains unqualified.
The default profile also passed twelve HTTP requests, 4,583 decoded response bytes
and zero outbound calls. Both retained their thirteen source/Core fingerprints.

Restoring only the old controller failed both new unit cases because cancellation
was never called. The external negative also failed with its observer installed
but no cancellation-start/fulfillment events. These failed controls remain separate
from the positive runs. Build passed. The initial quality check found two new
serial test-body parses; replacing them with `Promise.all` satisfied lint without
changing behavior or refreshing a baseline. The affected HTTP test file then
passed all 68 cases again, and the quality check passed.

This qualifies original cancellation-promise settlement for the two measured local
authorized header refusals, not physical producer termination, transport-close
initiator, unauthenticated-body cleanup, public ingress/proxies or billed resource
limits. The whole early-refusal cleanup gate remains open. No production deployment
or activation occurred; Native coordination and compatibility remain disabled.
