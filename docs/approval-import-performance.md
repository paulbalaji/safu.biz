# Approval import responsiveness

The opt-in measurement reuses the built-app quorum fixture and shared core. It
imports real synthetic EOA signatures through the ordinary file input, seeded
with one existing approval. Six serial contexts cover 2 and 256 entries, each
with valid bytes, a wrong-owner signature and a Remove action. Signature
preparation is outside timing. Exact final bytes, quorum, timeline provenance,
proposal identity and zero added API/wallet calls remain assertions.

```sh
pnpm build
SAFU_QUORUM_MEASURE_IMPORT=1 SAFU_QUORUM_SCREENSHOTS=/tmp/safu-import-chromium pnpm app:quorum-actions
SAFU_QUORUM_BROWSER=webkit SAFU_QUORUM_MEASURE_IMPORT=1 SAFU_QUORUM_SCREENSHOTS=/tmp/safu-import-webkit pnpm app:quorum-actions
```

Use separate output directories for every attempt and one owned browser slot.
The flag deliberately selects the measurement instead of the ordinary behavioral
campaign; run the ordinary fixture separately without it. Results are written to
`results.json`, including failed-context diagnostics. Normal CI retains the
ordinary campaign and every existing request/resource limit.

The bounded capture-phase ledger starts at file change and records timer,
continuous frame-gap statistics, DOM settlement and a terminal animation-frame
callback. A callback is a rendering opportunity, not painted-pixel proof. Frame
callback count is not a refresh-rate measurement. Remove currently waits for a
browser-side start observation and locator actionability; it does not measure
queued-pointer latency. Only a `pending-stopped` outcome demonstrates pending
cancellation. `removed-after-import` demonstrates removal after settlement.

## Current-source baseline — 20 October 2026

Runtime source was main `09fa014` (application source identical to `cbc8d3a`).
One local macOS arm64 observation per cell used Node 26.10.0, Playwright 1.63.0,
Chromium and WebKit, synthetic same-origin APIs and a warm seeded collection.
These are local component observations, not phone, production or Worker CPU
measurements. The payload is compact JSON, not the maximum 1 MiB file boundary.

| Entries | Action  | Chromium DOM settlement | WebKit DOM settlement | Chromium largest frame gap | WebKit largest frame gap |
| ------- | ------- | ----------------------: | --------------------: | -------------------------: | -----------------------: |
| 2       | Valid   |                  4.6 ms |                  8 ms |                    11.7 ms |                    11 ms |
| 2       | Refused |                  5.5 ms |                  7 ms |                    11.9 ms |                    10 ms |
| 256     | Valid   |                107.4 ms |                114 ms |                    84.9 ms |                    96 ms |
| 256     | Refused |                   93 ms |                103 ms |                    86.6 ms |                   100 ms |

Both 2- and 256-entry Remove cases completed after import. Maximum-import Remove
frame gaps were 89/95 ms; final removal settled at 165.2/210 ms from file change.
All twelve contexts passed exact collection and zero-request assertions. These
outcomes do not prove cancellation during recovery. One-shot timer callbacks
ran near 2–3 ms and would have missed the later stall; continuous frame sampling
records it. Existing core starts all recovery promises for one file together,
while the app yields only between files. A bounded intra-file scheduling
comparison is justified; no worker or cryptography replacement is adopted here.

## Opt-in batch scheduling comparison

The local candidate keeps the shared validator's complete canonical/schema/owner,
duplicate and wire-format preflight once. Only file import supplies a task-yield
callback between completed batches of at most sixteen recoveries. The callback
checks the active context before and after yielding; rejection stops queued
batches. The collection is admitted once, after the complete file succeeds and
the component's existing context fence passes. Small files use no scheduling
timer. Default validator callers, exports and execution preparation retain their
existing scheduling.

The refused payload puts the wrong-owner signature first; it does not establish
worst-position refusal latency. The same six-context fixture and payloads produced
these single local observations:

| Entries | Action  | Chromium DOM settlement | WebKit DOM settlement | Chromium largest frame gap | WebKit largest frame gap |
| ------- | ------- | ----------------------: | --------------------: | -------------------------: | -----------------------: |
| 2       | Valid   |                  5.4 ms |                  8 ms |                      12 ms |                    12 ms |
| 2       | Refused |                  5.1 ms |                  7 ms |                    11.5 ms |                    11 ms |
| 256     | Valid   |                106.5 ms |                151 ms |                    28.5 ms |                    61 ms |
| 256     | Refused |                 20.2 ms |                 17 ms |                    16.1 ms |                    15 ms |

Both maximum-import Remove actions now reached the component while importing and
stopped it: final collection was empty, with no partial or late admission. Their
maximum frame gaps were 17.5/20 ms, and removal settled at 72/87 ms from file
change. Small Remove actions still arrived after import. Every context preserved
exact bytes, quorum and provenance with zero additional API/wallet calls.

This comparison supports the narrow scheduling change for import responsiveness.
WebKit's maximum valid-file DOM settlement increased by 37 ms, while its largest
frame gap fell from 96 to 61 ms. Chromium's valid-file settlement was similar,
with its largest gap falling from 84.9 to 28.5 ms. These are single warm local
observations with unisolated runner variation, not phone latency or a universal
speedup. The remaining 61 ms gap needs attribution before another optimization.
The fixture still does not measure queued OS-pointer latency or painted pixels.
Independent source review and genuine-signature equivalence/refusal/cancellation
controls passed. The first PR run passed thirteen checks, then the separate
visible-queue fixture ended with exit 137 near its known memory-pressure boundary.
It never imports approval files, so the new scheduling callback was not exercised
in that case. Process telemetry stopped before the large memory rise; the killer
remains unconfirmed. A redundant context-wide clock reinstallation was found in
peer setup and corrected, with internal phase markers and unchanged two-tab/case
assertions. This establishes a fixture ownership correction, not an OOM-cause or
capacity fix. The corrected PR and exact-main heads subsequently passed all
sixteen checks in 282/300 seconds without retries on those heads. PR #131 shipped
main `520778e`, Worker `ab35c8fb-7cf3-494c-8159-44821502805e`, after the
qualified outputs matched the exact-main build. Both-origin exact assets,
protected settings, original retained-data continuity and two-engine ordinary
Safe switching passed live. Those readbacks establish installation and ordinary
inspection, not production approval-import latency. The remaining 61 ms local
gap, queued-pointer latency and physical-device behavior remain unqualified.

## Lifecycle readiness follow-up — 21 October 2026

The collection's mount and context-revision fences now run before paint. An
enabled file input could previously receive an early change before the mount
effect, or have its new operation invalidated by a later context effect. The
correction preserves the existing signature checks, atomic admission and stale
result fences; it adds no recovery work or signing method.

A fresh local regression observation reused all six measurement cells and exact
payloads per engine. Two-entry valid imports settled in 3.7/6 ms in
Chromium/WebKit. The 256-entry valid imports settled in 100.5/151 ms, with largest
frame gaps of 32.5/70 ms. The 256-entry Remove stopped pending work in both engines:
the final collection was empty, with settlement at 73.5/90 ms and largest gaps
of 17.6/20 ms. Every cell preserved exact bytes, quorum and provenance with zero
additional API or wallet calls.

These are single warm macOS observations with an external process/RSS observer
and an explicit browser process-group ownership condition. They are regression
evidence, not a matched performance comparison, production latency or painted
pixels. The valid-file WebKit gap still needs attribution before another
optimization. The correction does not establish the cause of the separate
ordinary-governance CI timeout or the queue fixture's memory-pressure failure.
