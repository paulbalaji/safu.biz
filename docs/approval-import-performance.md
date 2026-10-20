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
