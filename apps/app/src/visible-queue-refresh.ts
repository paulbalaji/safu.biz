import type { SafeImportPage, SafeImportQuery } from "@safu/core/safe-import";
import type { SafeStateSnapshot } from "@safu/core";
import { loadSavedSafes } from "./saved-safes.js";
import {
  activityScope,
  activityPages,
  activityRefreshFence,
  checkPendingRefreshFence,
  loadSafeActivity,
  activityPage,
  recordPendingRefreshFailure,
  safeActivityScopeState,
  saveSafeActivityPage,
  type ActivityAccess,
  type ActivityGeneration,
  type ActivityScopeState,
  type SafeActivityWriteResult,
} from "./safe-activity.js";

export const VISIBLE_QUEUE_FRESH_MS = 15 * 60 * 1000;
export const VISIBLE_ACTIVITY_REFRESH_MS = 60_000;
/** Display freshness only; execution always obtains its own observation. */
export function acceptsActivityState(
  current: SafeStateSnapshot | undefined,
  observed: SafeStateSnapshot,
) {
  return (
    current !== undefined &&
    current.chainId === observed.chainId &&
    current.safe === observed.safe &&
    BigInt(observed.blockNumber) >= BigInt(current.blockNumber)
  );
}
type Scope = Pick<SafeImportQuery, "chainId" | "safe">;
export interface RecordedQueueRefreshFailure extends Scope {
  generation: ActivityGeneration;
  scopeEpoch: ActivityGeneration;
  /** Exact head role/page and ordinary cursor observation identities. */
  baseFence: string;
  checkedAt: number;
  outcome: NonNullable<ActivityScopeState["pendingRefresh"]>["outcome"];
}
export type VisibleQueueRefreshResult =
  | { kind: "page"; result: SafeActivityWriteResult }
  | { kind: "failure"; failure: RecordedQueueRefreshFailure };

export function recentQueueCheck(at: number, now: number, freshMs = VISIBLE_QUEUE_FRESH_MS) {
  return Number.isFinite(at) && Number.isFinite(now) && at <= now && now - at < freshMs;
}

/** The visible consumer owns cadence; this class admits only one fenced page at a time. */
export class VisibleQueueRefresh {
  private readonly attempts = new Map<string, { fence: string; at: number }>();

  async run(
    input: Scope,
    options: ActivityAccess & {
      signal: AbortSignal;
      known: (scope: Scope, signal: AbortSignal) => Promise<SafeImportPage | undefined>;
      acquire: (scope: Scope, signal: AbortSignal, nonceFloor?: string) => Promise<SafeImportPage>;
      now?: () => number;
      monotonic?: () => number;
      kind?: SafeImportQuery["kind"];
      recurrent?: boolean;
      onAdmitted?: (signal: AbortSignal) => Promise<string | void>;
    },
  ): Promise<VisibleQueueRefreshResult | undefined> {
    const scope = { chainId: input.chainId, safe: input.safe };
    const kind = options.kind ?? "pending";
    const freshMs = options.recurrent ? VISIBLE_ACTIVITY_REFRESH_MS : VISIBLE_QUEUE_FRESH_MS;
    const now = options.now ?? Date.now;
    const monotonic = options.monotonic ?? (() => performance.now());
    const signal = AbortSignal.any([options.signal, AbortSignal.timeout(30000)]);
    const locks = options.locks ?? (typeof navigator === "undefined" ? undefined : navigator.locks);
    if (!locks) return undefined; // No unlocked automatic refresh.
    let attempted: { key: string; fence: string } | undefined;
    return locks
      .request(
        `safu.visible-queue:${activityScope(scope)}`,
        { mode: "exclusive", signal },
        async () => {
          signal.throwIfAborted();
          const stored = loadSafeActivity(options.storage);
          const bookmarks = loadSavedSafes(options.storage);
          if (
            stored.warning ||
            stored.generation === undefined ||
            bookmarks.warning ||
            !bookmarks.safes.some((item) => activityScope(item) === activityScope(scope))
          )
            return undefined;
          const state = safeActivityScopeState(stored, scope);
          const page = activityPage(stored, scope, kind);
          const account = stored.accounts.find(
            (item) => activityScope(item) === activityScope(scope),
          );
          // Initial missing-category work always gets priority.
          if (
            !state.automatic ||
            !page ||
            !activityPages(account).some((item) => item.kind !== kind)
          )
            return undefined;
          const lastFailure = kind === "pending" ? state.pendingRefresh : state.historyRefresh;
          if (
            recentQueueCheck(Date.parse(page.retrievedAt), now(), freshMs) ||
            (lastFailure && recentQueueCheck(lastFailure.checkedAt, now()))
          )
            return undefined;
          const fence = {
            generation: stored.generation,
            scopeEpoch: state.epoch,
            refreshFence: activityRefreshFence(stored, scope, kind),
            ...(kind === "history" ? { refreshKind: kind } : {}),
          };
          const key = `${activityScope(scope)}:${kind}`;
          const attemptKey = JSON.stringify(fence);
          const previous = this.attempts.get(key);
          if (previous?.fence === attemptKey && recentQueueCheck(previous.at, monotonic()))
            return undefined;
          // Bounded to the saved-account limit; eviction never creates a background retry.
          if (!this.attempts.has(key) && this.attempts.size >= 64)
            this.attempts.delete(this.attempts.keys().next().value ?? "");
          this.attempts.set(key, { fence: attemptKey, at: monotonic() });
          attempted = { key, fence: attemptKey };
          const mutation = { ...options, ...fence, signal };
          let observedNonce: string | void;
          try {
            observedNonce = await options.onAdmitted?.(signal);
          } catch (failure) {
            // No source operation has started. A rejected stale observation may be checked next cycle.
            if (!signal.aborted && this.attempts.get(key)?.fence === attemptKey)
              this.attempts.delete(key);
            throw failure;
          }
          const nonceFloor =
            kind === "pending" && typeof observedNonce === "string" ? observedNonce : undefined;
          signal.throwIfAborted();
          await checkPendingRefreshFence(scope, mutation);
          const recordFailure = async (outcome: RecordedQueueRefreshFailure["outcome"]) => {
            const failure = { checkedAt: now(), outcome };
            // The result becomes available only after the exact page/scope fence
            // and persistence succeed. Persistence errors are never retried here.
            await recordPendingRefreshFailure(scope, failure, mutation);
            return {
              kind: "failure" as const,
              failure: {
                ...scope,
                generation: fence.generation,
                scopeEpoch: fence.scopeEpoch,
                baseFence: fence.refreshFence,
                ...failure,
              },
            };
          };
          let known: SafeImportPage | undefined;
          try {
            known = await options.known(scope, signal);
          } catch {
            signal.throwIfAborted();
            return recordFailure("unavailable");
          }
          signal.throwIfAborted();
          await checkPendingRefreshFence(scope, mutation);
          let next: SafeImportPage;
          if (
            known &&
            known.status === "ok" &&
            known.nonceFloor === nonceFloor &&
            known.rejected === 0 &&
            Date.parse(known.retrievedAt) > Date.parse(page.retrievedAt) &&
            recentQueueCheck(Date.parse(known.retrievedAt), now(), freshMs)
          )
            next = known;
          else {
            try {
              next =
                nonceFloor === undefined
                  ? await options.acquire(scope, signal)
                  : await options.acquire(scope, signal, nonceFloor);
            } catch {
              signal.throwIfAborted();
              return recordFailure("unavailable");
            }
          }
          signal.throwIfAborted();
          if (
            next.chainId !== scope.chainId ||
            next.safe !== scope.safe ||
            next.kind !== kind ||
            next.offset !== 0 ||
            next.nonceFloor !== nonceFloor ||
            next.status !== "ok" ||
            next.rejected !== 0 ||
            Date.parse(next.retrievedAt) > now() ||
            Date.parse(next.retrievedAt) <= Date.parse(page.retrievedAt)
          )
            return recordFailure(next.status === "ok" ? "partial" : next.status);
          return {
            kind: "page" as const,
            result: await saveSafeActivityPage(stored.accounts, next, mutation),
          };
        },
      )
      .finally(() => {
        // Navigation cancellation is not a source refusal or a fifteen-minute retry penalty.
        if (
          options.signal.aborted &&
          !(
            options.signal.reason instanceof DOMException &&
            options.signal.reason.name === "TimeoutError"
          ) &&
          attempted &&
          this.attempts.get(attempted.key)?.fence === attempted.fence
        )
          this.attempts.delete(attempted.key);
      });
  }
}

/** One selected-view subscription. A settled cycle owns its next deadline; focus never overlaps it. */
export function watchVisibleActivity(
  refresh: () => Promise<void>,
  signal: AbortSignal,
  focus: Pick<EventTarget, "addEventListener" | "removeEventListener">,
) {
  signal.throwIfAborted();
  let running = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const check = async () => {
    if (signal.aborted || running) return;
    clearTimeout(timer);
    running = true;
    try {
      await refresh();
    } finally {
      running = false;
      if (!signal.aborted)
        timer = setTimeout(() => {
          void check();
        }, VISIBLE_ACTIVITY_REFRESH_MS);
    }
  };
  const focused = () => {
    void check();
  };
  focus.addEventListener("focus", focused);
  signal.addEventListener(
    "abort",
    () => {
      clearTimeout(timer);
      focus.removeEventListener("focus", focused);
    },
    { once: true },
  );
  void check();
}
