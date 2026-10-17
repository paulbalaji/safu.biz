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
  type SafeActivityWriteResult,
} from "./safe-activity.js";

export const VISIBLE_QUEUE_FRESH_MS = 15 * 60 * 1000;
type Scope = Pick<SafeImportQuery, "chainId" | "safe">;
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
  ): Promise<SafeActivityWriteResult | undefined> {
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
        try {
          const known = await options.known(scope, signal);
          signal.throwIfAborted();
          await checkPendingRefreshFence(scope, mutation);
          const next =
            known &&
            known.status === "ok" &&
            known.rejected === 0 &&
            Date.parse(known.retrievedAt) > Date.parse(page.retrievedAt) &&
            recentQueueCheck(Date.parse(known.retrievedAt), now())
              ? known
              : await options.acquire(scope, signal);
          signal.throwIfAborted();
          if (
            next.status !== "ok" ||
            next.rejected !== 0 ||
            Date.parse(next.retrievedAt) > now() ||
            Date.parse(next.retrievedAt) <= Date.parse(page.retrievedAt)
          ) {
            await recordPendingRefreshFailure(
              scope,
              {
                checkedAt: now(),
                outcome: next.status === "ok" ? "partial" : next.status,
              },
              mutation,
            );
            return undefined;
          }
          return await saveSafeActivityPage(stored.accounts, next, mutation);
        } catch (error) {
          signal.throwIfAborted();
          // Persist only a fixed scheduling outcome; original successful pages remain.
          await recordPendingRefreshFailure(
            scope,
            { checkedAt: now(), outcome: "unavailable" },
            mutation,
          );
          throw error;
        }
      },
    );
  }
}
