import {
  SAFE_IMPORT_LIMITS,
  safeImportQuerySchema,
  type SafeImportQuery,
} from "@safu/core/safe-import";
import { pendingRefreshStop } from "@safu/core/import-job";
import { AppError } from "./api.js";
import {
  activityScope,
  activityPage,
  ordinaryActivityPages,
  latestPendingWindow,
  safeActivityRows,
  isActivePending,
  safeActivityScopeState,
  type ActivityFence,
  type SafeActivityResult,
  type SafeActivityAccount,
} from "./safe-activity.js";

type Scope = Pick<SafeImportQuery, "chainId" | "safe">;
/** Refresh the loaded prefix, advancing at most one page to cover a still-visible Pending tail. */
export function loadedPendingPageLimit(
  account: SafeActivityAccount | undefined,
  freshNonceFloor?: string,
) {
  const pages = ordinaryActivityPages(account).filter((page) => page.kind === "pending");
  let count = 0;
  while (count < SAFE_IMPORT_LIMITS.pages) {
    const page = pages.find(
      (candidate) => candidate.offset === count * SAFE_IMPORT_LIMITS.pageSize,
    );
    if (!page || page.status !== "ok") break;
    count++;
    if (!page.hasMore || page.nextOffset !== count * SAFE_IMPORT_LIMITS.pageSize) break;
  }
  const window = latestPendingWindow(account);
  const limit = Math.min(SAFE_IMPORT_LIMITS.pages, Math.max(1, count, window.length));
  if (
    limit === SAFE_IMPORT_LIMITS.pages ||
    freshNonceFloor === undefined ||
    window[0]?.nonceFloor !== freshNonceFloor
  )
    return limit;
  try {
    if (pendingRefreshStop(window, window.length, Date.now()) !== "loaded_range") return limit;
  } catch {
    // Incomplete or inconsistent evidence cannot justify extending the source window.
    return limit;
  }
  const covered = new Set(
    window.flatMap((page) => page.rows.map((row) => row.proposal.safeTxHash)),
  );
  const eligible = new Set(
    [
      ...pages.filter((page) => page.offset < count * SAFE_IMPORT_LIMITS.pageSize),
      ...(account?.entries
        .filter(({ role }) => role === "retained-pending")
        .map(({ page }) => page) ?? []),
    ].flatMap((page) => page.rows.map((row) => row.proposal.safeTxHash)),
  );
  return safeActivityRows(account).some(
    (item) =>
      eligible.has(item.row.proposal.safeTxHash) &&
      !covered.has(item.row.proposal.safeTxHash) &&
      Number.isFinite(Date.parse(item.page.retrievedAt)) &&
      Date.parse(item.page.retrievedAt) <= Date.now() &&
      isActivePending(item, freshNonceFloor, window),
  )
    ? limit + 1
    : limit;
}
export interface ActivityAutomationTask {
  query: SafeImportQuery;
  fence: ActivityFence;
}
const kinds = ["pending", "history"] as const;
const taskKey = (task: ActivityAutomationTask) => `${activityScope(task.query)}:${task.query.kind}`;
const cloneTask = (task: ActivityAutomationTask): ActivityAutomationTask => ({
  query: { ...task.query },
  fence: { ...task.fence },
});

/** One finite browser-session run. The caller owns network, cancellation and foreground priority. */
export class ActivityAutomation {
  private readonly queued = new Map<string, ActivityAutomationTask>();
  private readonly attempted = new Map<
    string,
    ActivityAutomationTask & { initialFailure?: true }
  >();
  private active = false;

  enqueueInitial(scopes: readonly Scope[], stored: SafeActivityResult) {
    if (scopes.length > 32) throw new AppError("Choose at most 32 saved Safes.");
    if (stored.generation === undefined || stored.warning)
      throw new AppError("Check snapshot storage before importing transactions.");
    const parsed = scopes.map((scope) =>
      safeImportQuerySchema.parse({
        chainId: scope.chainId,
        safe: scope.safe,
        kind: "pending",
        offset: 0,
      }),
    );
    const allScopes = new Set(
      [...this.queued.values(), ...this.attempted.values()].map((task) =>
        activityScope(task.query),
      ),
    );
    for (const scope of parsed) allScopes.add(activityScope(scope));
    if (allScopes.size > 32) throw new AppError("Choose at most 32 saved Safes per import run.");
    for (const scope of parsed) {
      const state = safeActivityScopeState(stored, scope);
      const account = stored.accounts.find((item) => activityScope(item) === activityScope(scope));
      for (const kind of kinds) {
        const task: ActivityAutomationTask = {
          query: { chainId: scope.chainId, safe: scope.safe, kind, offset: 0 },
          fence: { generation: stored.generation, scopeEpoch: state.epoch },
        };
        const key = taskKey(task);
        const previous = this.attempted.get(key);
        const sameAttempt =
          previous?.fence.generation === task.fence.generation &&
          previous.fence.scopeEpoch === task.fence.scopeEpoch;
        if (
          !state.automatic ||
          ordinaryActivityPages(account).some((page) => page.kind === kind) ||
          sameAttempt
        ) {
          this.queued.delete(key);
          continue;
        }
        this.queued.set(key, task);
      }
    }
  }

  /** At most four Safes/eight queries; never starts while a prior batch or foreground work is active. */
  take(blocked = false): ActivityAutomationTask[] {
    if (blocked || this.active) return [];
    const scopes = new Set<string>();
    const batch: ActivityAutomationTask[] = [];
    for (const [key, task] of this.queued) {
      const scope = activityScope(task.query);
      if (!scopes.has(scope) && scopes.size >= 4) continue;
      scopes.add(scope);
      batch.push(cloneTask(task));
      this.attempted.set(key, cloneTask(task));
      this.queued.delete(key);
      if (batch.length === 8) break;
    }
    this.active = batch.length > 0;
    return batch;
  }

  /** Only successful completion may drain another group; a refusal/cancel requires explicit resumption. */
  settle(completed: boolean) {
    this.active = false;
    if (!completed) this.queued.clear();
  }

  cancel() {
    this.settle(false);
  }

  /** Navigation pauses may resume the same finite work without retrying a source refusal. */
  defer(tasks: readonly ActivityAutomationTask[]) {
    this.active = false;
    for (const task of tasks) {
      const key = taskKey(task);
      const previous = this.attempted.get(key);
      if (
        previous?.fence.generation !== task.fence.generation ||
        previous.fence.scopeEpoch !== task.fence.scopeEpoch
      )
        continue;
      this.attempted.delete(key);
      if (!this.queued.has(key)) this.queued.set(key, cloneTask(task));
    }
  }

  /** Explicit Import may retry unfulfilled tasks. Retained failure pages use the explicit retry path. */
  retry(scope: Scope) {
    for (const [key, task] of this.attempted)
      if (activityScope(task.query) === activityScope(scope)) this.attempted.delete(key);
  }

  recordAttempt(query: SafeImportQuery, fence: ActivityFence) {
    const task = { query: safeImportQuerySchema.parse(query), fence };
    const key = taskKey(task);
    this.attempted.set(key, cloneTask(task));
    this.queued.delete(key);
  }

  wasAttempted(query: SafeImportQuery, fence: ActivityFence) {
    const previous = this.attempted.get(taskKey({ query, fence }));
    return (
      previous?.fence.generation === fence.generation &&
      previous.fence.scopeEpoch === fence.scopeEpoch &&
      previous.query.offset === query.offset
    );
  }

  /** Only the caller's thrown automatic bootstrap records this outcome. Manual pauses do not. */
  recordInitialFailure(query: SafeImportQuery, fence: ActivityFence) {
    if (query.offset !== 0 || !this.wasAttempted(query, fence)) return;
    const task = { query: safeImportQuerySchema.parse(query), fence };
    this.attempted.set(taskKey(task), { ...cloneTask(task), initialFailure: true });
  }

  hasInitialFailure(query: SafeImportQuery, fence: ActivityFence) {
    const task = this.attempted.get(taskKey({ query, fence }));
    return query.offset === 0 && task?.initialFailure === true && this.wasAttempted(query, fence);
  }

  /** A failed manual read must not become a new automatic bootstrap or scroll retry. */
  pauseScope(scope: Scope, fence: ActivityFence) {
    for (const kind of kinds) {
      const query = { ...scope, kind, offset: 0 };
      const key = taskKey({ query, fence });
      const previous = this.attempted.get(key);
      if (
        previous?.fence.generation !== fence.generation ||
        previous.fence.scopeEpoch !== fence.scopeEpoch
      )
        this.attempted.set(key, cloneTask({ query, fence }));
      else if (previous?.initialFailure) this.attempted.set(key, cloneTask(previous));
      this.queued.delete(key);
    }
  }

  /** Forget a removed bookmark after its storage fence has changed. */
  forget(scope: Scope) {
    for (const entries of [this.queued, this.attempted])
      for (const [key, task] of entries)
        if (activityScope(task.query) === activityScope(scope)) entries.delete(key);
  }

  pending(): readonly ActivityAutomationTask[] {
    return [...this.queued.values()].map(cloneTask);
  }
}

/** Scroll never refreshes page zero or retries a failed source page. */
export function automaticContinuationQuery(
  scope: Scope,
  kind: SafeImportQuery["kind"],
  account: SafeActivityAccount | undefined,
  stored: SafeActivityResult,
): SafeImportQuery | undefined {
  if (
    stored.generation === undefined ||
    stored.warning ||
    !safeActivityScopeState(stored, scope).automatic ||
    !account ||
    activityScope(account) !== activityScope(scope)
  )
    return undefined;
  const pages = ordinaryActivityPages(account).filter((page) => page.kind === kind);
  // A filtered head's offset belongs to its nonce-filtered source window, not the ordinary job.
  if (activityPage({ accounts: [account] }, scope, kind)?.nonceFloor !== undefined)
    return undefined;
  if (kind === "history" && account.entries.some(({ role }) => role === "latest-history-head"))
    return undefined; // A fresh head has its own offset window; restart an ordinary import explicitly.
  if (
    pages.length === 0 ||
    pages.length >= SAFE_IMPORT_LIMITS.pages ||
    pages.some((page) => page.status !== "ok")
  )
    return undefined;
  const last = pages.toSorted((left, right) => left.offset - right.offset).at(-1);
  if (
    !last ||
    !last.hasMore ||
    last.nextOffset === null ||
    pages.some((page) => page.offset === last.nextOffset)
  )
    return undefined;
  return safeImportQuerySchema.parse({
    chainId: scope.chainId,
    safe: scope.safe,
    kind,
    offset: last.nextOffset,
  });
}
