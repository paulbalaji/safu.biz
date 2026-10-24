import type { SafeImportPage, SafeImportQuery } from "@safu/core/safe-import";
import type { SafeStateSnapshot } from "@safu/core";
import {
  historyDiscoveryStop,
  pendingRefreshStop,
  type ActivityRefreshPages,
} from "@safu/core/import-job";
import { loadedPendingPageLimit } from "./activity-automation.js";
import { loadSavedSafes } from "./saved-safes.js";
import {
  activityScope,
  activityPages,
  activityRefreshFence,
  checkPendingRefreshFence,
  loadSafeActivity,
  activityPage,
  admitHistoryDiscovery,
  recordPendingRefreshFailure,
  safeActivityScopeState,
  saveSafeActivityPage,
  saveHistoryDiscoveryPages,
  savePendingWindowPages,
  type ActivityAccess,
  type ActivityFence,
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
      /** Shared whole-cycle deadline; the caller signal remains independently identifiable. */
      deadline?: AbortSignal;
      known: (scope: Scope, signal: AbortSignal) => Promise<SafeImportPage | undefined>;
      acquire: (
        scope: Scope,
        signal: AbortSignal,
        nonceFloor?: string,
        historyAnchors?: readonly string[],
        caller?: AbortSignal,
        pendingPageLimit?: number,
      ) => Promise<ActivityRefreshPages>;
      now?: () => number;
      monotonic?: () => number;
      kind?: SafeImportQuery["kind"];
      recurrent?: boolean;
      /** Called synchronously under the refresh lock with the missing kind's exact current fence. */
      initialFailure?: (query: SafeImportQuery, fence: ActivityFence) => boolean;
      loadedPending?: boolean;
      onAdmitted?: (signal: AbortSignal) => Promise<string | void>;
    },
  ): Promise<VisibleQueueRefreshResult | undefined> {
    const scope = { chainId: input.chainId, safe: input.safe };
    const kind = options.kind ?? "pending";
    const freshMs = options.recurrent ? VISIBLE_ACTIVITY_REFRESH_MS : VISIBLE_QUEUE_FRESH_MS;
    const now = options.now ?? Date.now;
    const monotonic = options.monotonic ?? (() => performance.now());
    const deadline = options.deadline ?? AbortSignal.timeout(30000);
    const signal = AbortSignal.any([options.signal, deadline]);
    const locks = options.locks ?? (typeof navigator === "undefined" ? undefined : navigator.locks);
    if (!locks) return undefined; // No unlocked automatic refresh.
    let attempted: { key: string; fence: string } | undefined;
    return locks
      .request(
        `safu.visible-queue:${activityScope(scope)}`,
        // Automatic work skips a busy tab rather than queueing a second cycle.
        // Native Web Locks forbid combining ifAvailable with an AbortSignal.
        { mode: "exclusive", ifAvailable: true },
        async (lock) => {
          signal.throwIfAborted();
          if (!lock) return undefined;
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
          if (!state.automatic || !page) return undefined;
          // Initial missing-category work keeps priority until its actual automatic read
          // has failed at this exact fence. Its retained sibling may then stay current;
          // no absent category is acquired or retried here.
          if (
            !activityPages(account).some((item) => item.kind !== kind) &&
            options.initialFailure?.(
              { ...scope, kind: kind === "pending" ? "history" : "pending", offset: 0 },
              { generation: stored.generation, scopeEpoch: state.epoch },
            ) !== true
          )
            return undefined;
          const lastFailure = kind === "pending" ? state.pendingRefresh : state.historyRefresh;
          const freshness =
            kind === "history" && state.historyDiscovery?.gap
              ? state.historyDiscovery.checkpoint?.observation.retrievedAt
              : page.retrievedAt;
          if (
            (freshness && recentQueueCheck(Date.parse(freshness), now(), freshMs)) ||
            (kind === "history" &&
              state.historyDiscovery?.gap &&
              recentQueueCheck(state.historyDiscovery.gap.checkedAt, now(), freshMs)) ||
            (lastFailure && recentQueueCheck(lastFailure.checkedAt, now()))
          )
            return undefined;
          let fence = {
            generation: stored.generation,
            scopeEpoch: state.epoch,
            refreshFence: activityRefreshFence(stored, scope, kind),
            ...(kind === "history" ? { refreshKind: kind } : {}),
          };
          let historyAnchors: readonly string[] | undefined;
          if (kind === "history") {
            const admitted = await admitHistoryDiscovery(scope, { ...options, ...fence, signal });
            fence = { ...fence, refreshFence: admitted.refreshFence };
            historyAnchors = admitted.hashes;
          }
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
          const pendingPageLimit =
            kind === "pending" && options.loadedPending && nonceFloor !== undefined
              ? loadedPendingPageLimit(account, nonceFloor)
              : 1;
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
            known =
              kind === "pending" && pendingPageLimit === 1
                ? await options.known(scope, signal)
                : undefined;
          } catch {
            signal.throwIfAborted();
            return recordFailure("unavailable");
          }
          signal.throwIfAborted();
          await checkPendingRefreshFence(scope, mutation);
          let window: ActivityRefreshPages;
          if (
            known &&
            known.status === "ok" &&
            known.nonceFloor === nonceFloor &&
            known.rejected === 0 &&
            known.duplicates === 0 &&
            Date.parse(known.retrievedAt) > Date.parse(page.retrievedAt) &&
            recentQueueCheck(Date.parse(known.retrievedAt), now(), freshMs)
          )
            window = { pages: [known] };
          else {
            try {
              window =
                kind === "history"
                  ? await options.acquire(scope, signal, undefined, historyAnchors, options.signal)
                  : pendingPageLimit > 1
                    ? await options.acquire(
                        scope,
                        signal,
                        nonceFloor,
                        undefined,
                        options.signal,
                        pendingPageLimit,
                      )
                    : nonceFloor === undefined
                      ? await options.acquire(scope, signal)
                      : await options.acquire(scope, signal, nonceFloor);
            } catch {
              signal.throwIfAborted();
              return recordFailure("unavailable");
            }
          }
          if (signal.aborted) {
            options.signal.throwIfAborted();
            if (
              (kind !== "history" && pendingPageLimit === 1) ||
              !deadline.aborted ||
              !(signal.reason instanceof DOMException) ||
              signal.reason.name !== "TimeoutError" ||
              window.pages.length === 0
            )
              signal.throwIfAborted();
            // Read-only recovery: the operation deadline forbids any new lock or write.
            // Other categories may have changed while this exact History fence stayed valid.
            const current = loadSafeActivity(options.storage);
            const saved = loadSavedSafes(options.storage);
            const currentScope = safeActivityScopeState(current, scope);
            if (
              current.warning ||
              saved.warning ||
              current.generation !== fence.generation ||
              currentScope.epoch !== fence.scopeEpoch ||
              !currentScope.automatic ||
              !saved.safes.some((item) => activityScope(item) === activityScope(scope)) ||
              activityRefreshFence(current, scope, kind) !== fence.refreshFence
            )
              return undefined;
            try {
              if (kind === "history")
                historyDiscoveryStop(window.pages, historyAnchors ?? [], now());
              else {
                if (
                  window.pendingWindow?.limit !== pendingPageLimit ||
                  window.pages[0]?.nonceFloor !== nonceFloor
                )
                  return undefined;
                pendingRefreshStop(window.pages, pendingPageLimit, now());
              }
              if (
                window.pages.some(
                  (snapshot) => snapshot.chainId !== scope.chainId || snapshot.safe !== scope.safe,
                )
              )
                return undefined;
            } catch {
              return undefined;
            }
            options.signal.throwIfAborted();
            return {
              kind: "page" as const,
              result: {
                ...current,
                persisted: false,
                transientPages: window.pages,
                downloadOnly: true as const,
                recoveryFence: {
                  generation: fence.generation,
                  scopeEpoch: fence.scopeEpoch,
                  refreshFence: fence.refreshFence,
                },
                warning: `${kind === "history" ? "History" : "Queue"} refresh timed out. The received source pages are available to download; retained snapshots are unchanged.`,
              },
            };
          }
          const next = window.pages[0];
          if (!next) return recordFailure("unavailable");
          if (kind === "pending") {
            if (
              window.discovery ||
              (pendingPageLimit === 1 && (window.pages.length !== 1 || window.pendingWindow))
            )
              return recordFailure("partial");
            if (pendingPageLimit > 1) {
              if (window.pendingWindow?.limit !== pendingPageLimit) return recordFailure("partial");
              try {
                pendingRefreshStop(window.pages, pendingPageLimit, now());
              } catch {
                return recordFailure("partial");
              }
            }
          }
          if (
            next.chainId !== scope.chainId ||
            next.safe !== scope.safe ||
            next.kind !== kind ||
            next.offset !== 0 ||
            next.nonceFloor !== nonceFloor ||
            next.status !== "ok" ||
            next.rejected !== 0 ||
            next.duplicates !== 0 ||
            Date.parse(next.retrievedAt) > now() ||
            Date.parse(next.retrievedAt) <= Date.parse(page.retrievedAt)
          )
            return recordFailure(next.status === "ok" ? "partial" : next.status);
          if (kind === "history") {
            if (!window.discovery || window.pendingWindow) return recordFailure("partial");
            try {
              historyDiscoveryStop(window.pages, historyAnchors ?? [], now());
            } catch {
              return recordFailure("partial");
            }
          }
          return {
            kind: "page" as const,
            result:
              kind === "history"
                ? await saveHistoryDiscoveryPages(stored.accounts, window, mutation)
                : window.pendingWindow
                  ? await savePendingWindowPages(stored.accounts, window, mutation)
                  : await saveSafeActivityPage(stored.accounts, next, mutation),
          };
        },
      )
      .finally(() => {
        // Navigation cancellation is not a source refusal or a fifteen-minute retry penalty.
        if (
          options.signal.aborted &&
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
