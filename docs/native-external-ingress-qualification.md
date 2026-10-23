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
response, or performs a real RPC. Outbound work is refused and must remain zero.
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
