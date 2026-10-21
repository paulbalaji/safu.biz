# Read admission diagnostics

This opt-in source slice attributes Safu's existing `busy` admission guard. It
does not change requests, response bodies/statuses, retry behavior, limits or
signing/execution authority. Production observability is off in the last recorded
readback; implementation and local tests do not establish production telemetry.

`withRead` keeps its eight shared slots and two indexed/two simulation sublimits.
The diagnostic metadata follows those **logical admission slots**, not physical
outstanding provider work. Existing timeout races can release a slot before a
noncooperative action settles. A zero occupant count does not prove RPC or
storage quiescence, and these counters are per service instance/isolate, not a
global provider quota.

## Data and bounds

The closed `safu.read-admission.v1` event contains a fixed operation/category,
completion/error/abort/timeout or admission-refusal outcome, elapsed milliseconds,
the active counters, and at most eight grouped occupant entries with counts and
oldest ages. A `busy` event identifies the first limiting shared/indexed/simulation
guard in the existing admission order. Per-IP rate refusal remains distinct;
upstream errors and successful wrappers with unavailable results are not relabelled
as local `busy` events.

No request URL, query, client IP, account address, transaction hash, body, approval,
authorization header, provider URL, secret or freeform error is passed to the
sink. Route parameters map through registered templates to closed labels; unknown
templates become `other`. The source test covers every registered admitted route.
The injected sink is only a local testing/embedding hook, not a caller-controlled
request option. Sink failures cannot change HTTP/admission behavior and only
increment a bounded counter for a later event.

The observer retains at most eight active metadata records, no completed history,
queue or extra timer. Each fixed 60-second emission window allows sixteen
completion records and sixteen refusal records; normal traffic cannot spend the
refusal budget. Excess events are suppressed before building occupant snapshots.
Suppression/sink-failure counters saturate at one million; durations/ages clamp at
60,000 ms. Counters are reported at the next successful emission, not guaranteed
to be delivered before isolate disposal. These are sampled observations, not
complete traffic totals. Current bounded event shapes are tested below 4 KiB.
Limits are per isolate/window, not an account-wide ingestion or billing cap.

## Default and activation gates

The default emits nothing. Runtime requires the exact binding
`SAFU_READ_DIAGNOSTICS="1"`; the service build only includes that optional text
binding when its build environment has the same exact value. Other values do not
enable it. This change does not enable observability, invocation logs, traces,
tailing, new infrastructure or any production setting.

Cloudflare documents that invocation logs contain request/response metadata and
that `invocation_logs: false` disables them, while custom `console` records can
be collected separately. See [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/#invocation-logs).
Activation must be a separately reviewed configuration/release step. The pinned
`cf` configuration types support the corresponding programmatic field names:

```ts
// Proposed activation configuration only; not enabled by this source slice.
observability: {
  enabled: true,
  logs: {
    enabled: true,
    invocationLogs: false,
    headSamplingRate: 1,
    persist: true,
  },
  traces: { enabled: false },
}
```

Before activation, qualify the generated upload configuration and an isolated
synthetic request's complete stored log envelope, including platform-added fields.
Assert that no URL/query/header/account/payload data is retained; a closed
application event alone does not establish the platform envelope's privacy.
Invocation logs and traces must remain off. Preserve every namespace identity,
CPU/runtime limit, binding and existing protected-setting control. Do not enable
unfiltered tailing as a shortcut.

Use a finite observation window with an explicit cost allowance and record actual
sampling/suppression/coverage. Filter only this event/version, aggregate closed
operation/category/outcome/limiting-guard and age distributions, then disable the
diagnostic binding and collection through the reviewed rollback path. No matching
rows do not prove absence of refusals. Only this evidence can justify a later
scheduling/admission change; this slice chooses no capacity increase or retry.

## Isolated platform-envelope result, 21 October 2026

A unique synthetic personal-project Worker tested custom console collection with
invocation logs and traces configured off. It used no Safu production request,
storage binding or operational data. The original probe failed its OFF metadata
readback; it subsequently verified deletion and not-found. The failure remains
preserved: deletion does not establish the missing OFF readback.

One separately reviewed read-only query recovered the original window after
deletion. It returned three records in 6,512 bytes; combined with the original
empty query, the two responses total 7,504 bytes. All returned truncation flags
are false and nine dummy-sentinel scans are clean. Nevertheless the records
include request URL/path/method, redacted search and provider/service plus
request/ray/trace/span correlation metadata. No IP, header, authorization,
cookie or body fields appeared in this returned sample. The API omits the
emitted empty `occupants` array and adds a level field, so complete response
bytes are not an exact emitted event or complete stored-envelope proof.

**Envelope privacy remains unproven; production activation remains false.**
Ordinary closed application logging does not meet the URL/account-metadata
exclusion gate above. Hidden retention, other event classes and projection/
sampling completeness are unqualified. The query's reported scan work is also
separate from its tiny output and is not a billing bound. No further probe,
resource recreation or production collection follows from this result. Safu's
production diagnostics, observability, logs and traces remain off. The “Service
is busy” cause is still unattributed; no retry or capacity increase is selected.

## Optional directory transport lifetime

The selector-directory lookup has its own two slots and does not enter `withRead`.
A separate correction holds those slots until the raw fetch, body processing and
late-body cancellation settle. Caller aborts still return the existing 502;
lookup timeouts still return the existing 504 after three seconds. If transport
ignores cancellation, a third uncached lookup refuses with the existing directory
429 until a slot actually settles. Cache hits and ordinary RPC reads retain their
existing behavior. There is no replacement request, retry or capacity increase.

Three injected controls reproduced excess admission before the correction; all
39 directory tests passed afterward, including held fetches, a held body cancel,
late-body cancellation without reading/caching, eventual reuse and unchanged
ordinary responses. These are local controlled results. They do not prove that
production transports ignore abort, diagnose the separate `Service is busy`
message, or establish physical quiescence for the shared `withRead` slots.

## Local verification and limits

Focused tests cover shared/indexed/simulation saturation and unrelated capacity,
held body cancellation and slot reuse, timeouts including existing successful
fallback responses, rate/refusal emission budgets, full route-template coverage,
secret-like reflected errors, default-off behavior and throwing sinks. The
noncooperative mock explicitly retains unresolved work after the logical slot has
released. Existing service behavior/refusal tests remain required.

A local same-source off/on comparison uses injected time and malformed proposal
refusals, with no RPC, network, storage or console I/O. Three paired 3,000-request
runs recorded 245–371 ms with observation off and 260–362 ms with opt-in JSON
serialization; each emitted record in that empty-occupant path was 210 bytes.
Paired wall-time differences ranged from about -9 to +37 ms. These noisy local
runs bound neither deployed Worker CPU nor busy-occupant logging cost, and are
not a performance improvement or exact-main baseline claim. Actual Worker CPU,
platform serialization/storage overhead, production coverage and production busy
attribution remain activation/measurement gates.
