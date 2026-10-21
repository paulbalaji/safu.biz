import type { SafeImportPage, SafeImportQuery } from "@safu/core/safe-import";
import { loadSavedSafes } from "./saved-safes.js";
import {
  activityScope,
  checkPendingRefreshFence,
  loadSafeActivity,
  pendingActivityPage,
  recordPendingRefreshFailure,
  safeActivityScopeState,
  saveSafeActivityPage,
  type ActivityAccess,
  type ActivityGeneration,
  type ActivityScopeState,
  type SafeActivityWriteResult,
} from "./safe-activity.js";

export const VISIBLE_QUEUE_FRESH_MS = 15 * 60 * 1000;
type Scope = Pick<SafeImportQuery, "chainId" | "safe">;
export interface RecordedQueueRefreshFailure extends Scope {
  generation: ActivityGeneration;
  scopeEpoch: ActivityGeneration;
  /** Existing exact serialized page-zero fence, not a timestamp-only identity. */
  basePage: string;
  checkedAt: number;
  outcome: NonNullable<ActivityScopeState["pendingRefresh"]>["outcome"];
}
export type VisibleQueueRefreshResult =
  | { kind: "page"; result: SafeActivityWriteResult }
  | { kind: "failure"; failure: RecordedQueueRefreshFailure };

export function recentQueueCheck(at: number, now: number) {
  return (
    Number.isFinite(at) && Number.isFinite(now) && at <= now && now - at < VISIBLE_QUEUE_FRESH_MS
  );
}

/** Event-driven selected-account work, never a polling timer or all-account scan. */
export class VisibleQueueRefresh {
  private readonly attempts = new Map<string, { fence: string; at: number }>();

  async run(
    input: Scope,
    options: ActivityAccess & {
      signal: AbortSignal;
      known: (scope: Scope, signal: AbortSignal) => Promise<SafeImportPage | undefined>;
      acquire: (scope: Scope, signal: AbortSignal) => Promise<SafeImportPage>;
      now?: () => number;
      monotonic?: () => number;
    },
  ): Promise<VisibleQueueRefreshResult | undefined> {
    const scope = { chainId: input.chainId, safe: input.safe };
    const now = options.now ?? Date.now;
    const monotonic = options.monotonic ?? (() => performance.now());
    const signal = AbortSignal.any([options.signal, AbortSignal.timeout(30000)]);
    const locks = options.locks ?? (typeof navigator === "undefined" ? undefined : navigator.locks);
    if (!locks) return undefined; // No unlocked automatic refresh.
    return locks.request(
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
        const page = pendingActivityPage(stored, scope);
        const account = stored.accounts.find(
          (item) => activityScope(item) === activityScope(scope),
        );
        // Initial missing-category work always gets priority.
        if (!state.automatic || !page || !account?.pages.some((item) => item.kind === "history"))
          return undefined;
        if (
          recentQueueCheck(Date.parse(page.retrievedAt), now()) ||
          (state.pendingRefresh && recentQueueCheck(state.pendingRefresh.checkedAt, now()))
        )
          return undefined;
        const fence = {
          generation: stored.generation,
          scopeEpoch: state.epoch,
          refreshPage: JSON.stringify(page),
        };
        const key = activityScope(scope);
        const attemptKey = JSON.stringify(fence);
        const previous = this.attempts.get(key);
        if (previous?.fence === attemptKey && recentQueueCheck(previous.at, monotonic()))
          return undefined;
        // Bounded to the saved-account limit; eviction never creates a background retry.
        if (!this.attempts.has(key) && this.attempts.size >= 32)
          this.attempts.delete(this.attempts.keys().next().value ?? "");
        this.attempts.set(key, { fence: attemptKey, at: monotonic() });
        const mutation = { ...options, ...fence, signal };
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
              basePage: fence.refreshPage,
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
          known.rejected === 0 &&
          Date.parse(known.retrievedAt) > Date.parse(page.retrievedAt) &&
          recentQueueCheck(Date.parse(known.retrievedAt), now())
        )
          next = known;
        else {
          try {
            next = await options.acquire(scope, signal);
          } catch {
            signal.throwIfAborted();
            return recordFailure("unavailable");
          }
        }
        signal.throwIfAborted();
        if (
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
    );
  }
}
