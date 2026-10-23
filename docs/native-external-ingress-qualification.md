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
