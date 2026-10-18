# Effect research for Safu — 2026-10-18

Recommendation: run one isolated, reversible experiment on shared display-evidence request ownership before considering an application dependency. Effect offers useful typed failure and resource-lifetime tools, but Safu already implements the relevant cancellation, sharing, and stale-result controls. Adoption needs a demonstrated reduction in lifecycle complexity without extra requests, weaker bounds, or an unjustified browser payload increase. No production migration is proposed here.

## Evidence epoch and release selection

Read-only Safu reference: clean commit `7dca6d4860b4464615486740545bea047e12ff69`, tree `3059391c0cfe920dbb7b2d6cb1b1b2777b466709`. This is the completed nested-decoding local candidate, not a claim about current production. It uses Node 26.10.0, pnpm 12.11.2, TypeScript 7.0.2 and Zod 4.6.7. The lockfile contains no Effect package. Existing tests were inspected, not rerun for this research; no packages were installed, bundles built, or native campaigns started.

Effect 4.0 became stable on September 30, 2026. The official release list observed today contains `effect@4.0.5` (October 15), commit `7f524e25cfb49a71ac39b0f44278d08d40dda5de`, and a separately maintained `effect@3.22.3` line (October 16). A new experiment should pin 4.0.5 rather than use old beta guidance, a prerelease, or an unbounded `latest` range. This is an official Git release observation, not an independently verified npm dist-tag/tarball receipt. [Stable release](https://effect.website/blog/releases/effect/40), [official releases](https://github.com/Effect-TS/effect/releases), [exact source commit](https://github.com/Effect-TS/effect/commit/7f524e25cfb49a71ac39b0f44278d08d40dda5de).

Stable package does not mean every API is stable. Version 4.0.2 corrected missing stability tags; unstable/experimental exports may change in minor or patch releases. Check each imported export in the pinned source. In particular, the HTTP router is currently explicitly unstable; replacing Hono is unnecessary for this experiment. [Stability correction](https://effect.website/blog/effect-4-first-week), [HttpRouter reference](https://effect.website/docs/v4/api/effect/http/HttpRouter).

## Semantics that matter for Safu

| Capability            | Useful property                                                                                                                                     | Safu requirement that remains explicit                                                                                                                                                                                                                                                       |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Typed effects         | Success, expected failure and required environment are represented in types. `tryPromise` can classify rejection; a rejected `promise` is a defect. | Keep existing fixed public `AppError` copy and core/API schemas. Do not expose Cause, stacks, URLs or response bodies. Distinguish cancellation from a source miss.                                                                                                                          |
| Resource scopes       | `acquireRelease`, `scoped` and finalizers can express ownership and release on failure/interruption.                                                | A scope closing alone does not interrupt arbitrary work provided with that scope. The underlying fetch needs an abort signal, and shared requests need an owner separate from each subscriber.                                                                                               |
| Interruption/deadline | Timeout interrupts the source; cleanup can run on interruption.                                                                                     | Uninterruptible work/finalizers can delay completion beyond the configured timeout. An interrupted fiber is not proof a noncooperative Promise, RPC, process or descendant has stopped. Preserve separate caller settlement, transport abort and eventual operation-settlement observations. |
| Concurrency           | Sequential defaults and explicit finite parallelism can simplify bounded tasks.                                                                     | Concurrency is not a rate limit, total-attempt budget, payload cap or cross-generation admission rule. Never use unbounded concurrency here.                                                                                                                                                 |
| Retry                 | Retry is an explicit policy over typed failures; retry count is in addition to the initial attempt.                                                 | No retry in this experiment. Optional evidence failures consume their attempt; rejected wallet signing must never acquire an automatic fallback through generic error recovery.                                                                                                              |
| Schema                | Effect has its own schema and Standard Schema interoperability.                                                                                     | Keep Zod/core as the one canonical external-data boundary. Wrap existing parsed functions; do not duplicate Safe schemas or infer that Standard Schema preserves every domain refinement/serialization rule.                                                                                 |

Sources: [creating effects](https://effect.website/docs/v4/getting-started/creating-effects), [scope](https://effect.website/docs/v4/resource-management/scope), [resource finalization](https://effect.website/docs/v4/resource-management/introduction), [timeouts](https://effect.website/docs/v4/error-management/timing-out), [concurrency](https://effect.website/docs/v4/concurrency/basic-concurrency), [retry semantics](https://effect.website/docs/v4/error-management/retrying), [Standard Schema](https://effect.website/docs/v4/schema/standard-schema).

Browser and Node integrations exist, but this proposed consumer only needs the platform-neutral core and the existing browser fetch adapter. It needs neither Node filesystem/process modules nor BrowserWorker/React state packages. Node 26/TS7 compatibility with Safu's exact build remains a test gate, not an inference from platform support. [Pinned README](https://raw.githubusercontent.com/Effect-TS/effect/7f524e25cfb49a71ac39b0f44278d08d40dda5de/README.md), [Node runtime](https://effect.website/docs/v4/api/platform-node/NodeRuntime), [browser runtime](https://effect.website/docs/v4/api/platform-browser/BrowserRuntime).

On Cloudflare, Effect's own guidance distinguishes module construction from request-context I/O and warns about shared fibers inheriting request context. Request-local work or supported Durable Object lifecycle mechanisms are required; a long-lived fiber is not a durable alarm. This makes import-job migration a poor first experiment. Existing Hono handlers can call a bounded Effect program without adopting Effect's router, but any later Worker experiment must prove request cancellation and isolate reuse locally before deployment. [Cloudflare guidance](https://effect.website/docs/v4/api/effect/http/HttpRouter#towebhandler).

## Actual consumer and preserved policy

The smallest useful target is `apps/app/src/evidence-lookup.ts:17–150`, specifically `abortable` and the loading/subscriber lifecycle inside `read`. The public `readContractEvidence`, `readImplementationEvidence`, and `readSelectorEvidence` interfaces stay Promise/AbortSignal based. Callers, API parsing and the three existing maps remain unchanged initially.

Current implementation has concrete behavior worth preserving: one request per key; independent subscribers; last-reader cancellation; cache-entry identity checks preventing an abandoned request from replacing a newer result; cloned returned evidence; 25-second shared-request timeout even if the loader ignores abort; 60-second success/30-second failure TTL; eight contract and eight implementation cache entries, plus 32 selector entries; no eviction of active controllers to admit more work. The matching tests in `apps/app/test/evidence-lookup.test.ts:61–232` already cover these properties.

Above this module, `ActivityEvidence` in `apps/app/src/use-activity-evidence.ts:24–440` owns domain policy: 40 proposal inputs, 32 scopes, two ABI targets, four ABI starts and two directory starts per scope/import generation, six shared starts per minute, 600ms spacing and a 25-second active-session deadline. A live selection change retains the session deadline; pause/remount creates a new session but does not replenish generation counters. It binds root/child evidence and excludes stale callbacks. Effect must not replace those checks with a generic cache key or reset counters when a fiber restarts.

Do not start with pure `packages/core`, transaction signing/execution, or durable jobs. `apps/service/src/import-job.ts:98,274–498` persists job/lease/alarm transitions; process-local scope cleanup cannot preserve them across Worker restarts. `apps/service/src/index.ts:549–634` also has request/rate/admission policy whose semantics need separate analysis. Its current `withRead` uses a race and finally-decrements counters; it must not be described as already proving physical settlement of every ignored-abort operation. Changing that behavior is a separate concrete task, not an incidental Effect refactor.

## Continuable isolated experiment

Create only a new isolated experiment directory outside the application repository. Pin and hash the above source files, the exact Effect source/release and npm integrity, MIT license, Node binary, pnpm, TS7 and esbuild 0.28.2. Install public dependencies only into that external directory if implementation is subsequently selected. No repository lockfile, package manifest, CI or production source changes.

Proposed files: `baseline.ts` (exact current loading/subscriber behavior with injected loader), `effect-request.ts` (only the alternative pending-request lifecycle), `contract.test.ts` (both implementations under the same traces), `bundle-entry.ts`, `measure.mjs`, and `evidence.json`. An adapter may expose the same three public read methods; it must not become a second application cache or generic framework.

Use one owner for the in-flight request and one subscriber lifetime per reader. The first subscriber starts one request; cancellation releases only that reader; the last release interrupts/aborts the request owner. Use explicit scoped/fiber ownership, not detached fibers. Keep existing map capacity/TTL/entry-identity logic and Zod-validated loader results. Map typed failures back to the current safe error contract. If preserving the behavior requires a second custom cancellation framework around Effect, that is evidence against adoption.

Run these finite trace controls against both implementations before performance work:

1. Two readers share one actual loader start; aborting either reader cannot abort the survivor; last-reader abort occurs exactly once.
2. Abort before queued dispatch starts zero work. Abort after dispatch returns the expected cancellation, drains all subscriber outcomes, and leaves no owned pending fiber/timer.
3. A loader that ignores abort: callers settle at the existing 25s boundary; a late success/failure neither overwrites a newer entry nor becomes an unhandled rejection. Separately record that the underlying held Promise is still pending until explicitly released.
4. Success/failure TTL edges, clock rollback/future expiry, refresh, returned-value mutation, full cache plus one, and capacity reuse. Never evict an active request to satisfy a new key.
5. Wrong chain/address/selector, malformed/oversized response and exact full-calldata evidence binding remain refused by unchanged API/core boundaries. No parallel Effect Schema definition.
6. Reuse the ActivityEvidence fake-clock controls for hidden/pause/remount, same-generation spent attempts, scope/root/path replacement, manual ABI precedence and no network on disclosure. Compare starts, aborts, completions and published evidence, not just final output.
7. Inject ordinary failure, defect and finalizer failure separately. Record each outcome; prove cleanup is attempted and failures are not converted to successful evidence or retried. Test uninterruptible/ignored-abort behavior as an explicit negative, not a forced pass.

The experiment must use the existing loader's physical AbortSignal and input/output limits. Fake time is appropriate for policy tests; it cannot establish real browser cancellation or Worker lifetime. Native browser/workerd acceptance remains a later serialized gate if the offline result merits integration.

## Cost measurement and decision

The pinned core package declares MIT licensing and no runtime dependencies. That reduces transitive package count, not application payload or runtime overhead to zero. The vendor reports a 7.1kB minified+gzip minimal v4 program versus 35.6kB v3; that is not this Safu consumer or a reason to promise a particular saving. [Pinned package metadata](https://raw.githubusercontent.com/Effect-TS/effect/7f524e25cfb49a71ac39b0f44278d08d40dda5de/packages/effect/package.json), [vendor benchmark scope](https://effect.website/blog/releases/effect/40).

Measure the exact candidate against its current implementation with the same esbuild/browser target: raw/minified/gzip/Brotli bytes, input graph, unexpected platform/Schema imports, parse/startup work, dependency/license count and TS7 check time. Then compare warm-hit, shared-hit, miss, cancellation and expiry traces with exact request counts. Use finite workloads at the existing 8/8/32 entry bounds, fresh-process repetitions with fixed input order, and report sample distributions rather than a single best time. Separate bookkeeping time from injected network delay. Do not benchmark thousands of fibers as a proxy for Safu's at-most-six automatic starts.

A provisional decision gate is zero behavior/request/authority regression and a clear reduction in owned lifecycle states or cleanup paths. An added browser gzip payload above 10KiB requires a separate explicit tradeoff review; below that is not automatic approval. Report CPU/heap/startup changes without treating noisy local timings as billed Worker CPU or inventing a percentage performance requirement after seeing results. If the result merely restates the existing tested implementation in a new DSL, retain the current code.

No prototype, bundle measurement, compatibility execution or quality improvement has been demonstrated in this research epoch. The actionable next step is the external differential experiment above. A whole-app migration, durable workflow replacement, new schema layer and production dependency addition remain unjustified.

## Completed isolated experiment

The 18 October experiment used the actual extracted loading/subscriber lifecycle
from local Safu candidate `7dca6d4860b4464615486740545bea047e12ff69`, the verified
npm Effect 4.0.5 package, Node 26.10.0, TypeScript 7.0.2 and esbuild 0.28.2. It made
no application dependency or runtime changes.

Both implementations passed the same twenty lifecycle controls; four additional
controls exercised Effect finalizers and interruption. A removed-abort mutant
failed the shared last-reader control. Deterministic deadline controls asserted
25,000 ms and explicitly distinguished caller settlement from an unresolved
ignored-abort Promise. They do not establish physical browser/network shutdown.

| Isolated browser/ESM module          | Minified JavaScript |     Gzip |   Brotli |
| ------------------------------------ | ------------------: | -------: | -------: |
| Current lifecycle                    |             1,752 B |    824 B |    728 B |
| Effect root import                   |            89,202 B | 31,164 B | 28,142 B |
| Effect public `effect/Effect` import |            33,107 B | 11,761 B | 10,755 B |

These use the same ES2022 target, gzip level 9 and Brotli quality 11. The narrow
import adds 10,937 gzip bytes. It retains the existing subscriber counts, cache
identity guards, TTL/capacity policy and Promise boundary. Seven alternating
fresh-process samples per variant showed no bookkeeping improvement; their tiny
shared-host Node timings are not product latency, browser startup or Worker CPU.
Strict TS7 checking passed with library checking enabled.

**Keep the current implementation for this consumer.** Correctness equivalence
without simpler ownership does not justify the extra payload. This conclusion
concerns one small consumer. A larger concrete workflow may justify a different
experiment, but no whole-app migration, schema replacement or production Effect
adoption follows from this result. Full-app tree shaking and native runtime
behavior were not measured.

External experiment receipt SHA-256:
`199249a31b68771c5c1217004040e36a49e0bbf773397c41cabbe6dbdebe30a1`.
