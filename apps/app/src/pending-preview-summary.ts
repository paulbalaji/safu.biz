import { SAFE_IMPORT_LIMITS, type SafeImportPage } from "@safu/core/safe-import";
import { sourceDate, submissionAge } from "./activity-dates.js";
import {
  type ActivityGeneration,
  type ActivityScopeState,
  type SafeActivityAccount,
  activityPage,
  pendingActivityWindow,
  ordinaryActivityPages,
} from "./safe-activity.js";
import type { RecordedQueueRefreshFailure } from "./visible-queue-refresh.js";

export interface PendingPreviewFailure extends Omit<RecordedQueueRefreshFailure, "baseFence"> {
  /** Exact currently displayed parsed page, bound after its serialized fence matched. */
  page: SafeImportPage;
}
const failureLabels = {
  unavailable: "Refresh unavailable",
  rate_limited: "Refresh rate limited",
  auth_required: "Refresh needs source authentication",
  unsupported: "Refresh unsupported",
  partial: "Refresh incomplete",
};

/** Display only: source-page coverage never establishes current Safe pending completeness. */
export function summarizePendingPreview(input: {
  scope: { chainId: number; safe: string };
  account: SafeActivityAccount | undefined;
  rowCount: number;
  generation?: ActivityGeneration | undefined;
  state?: ActivityScopeState | undefined;
  failure?: PendingPreviewFailure | undefined;
  now: number;
}) {
  const { scope, account, now } = input;
  const matching = account?.chainId === scope.chainId && account.safe === scope.safe;
  const pages = matching
    ? ordinaryActivityPages(account)
        .filter(
          (page) =>
            page.kind === "pending" && page.chainId === scope.chainId && page.safe === scope.safe,
        )
        .slice(0, SAFE_IMPORT_LIMITS.pages)
    : [];
  const zero =
    matching && account ? activityPage({ accounts: [account] }, account, "pending") : undefined;
  const window = matching && account ? pendingActivityWindow({ accounts: [account] }, account) : [];
  // Include every exact filtered page in display clocks, never ordinary continuation.
  const clockPages = [...pages, ...window.filter((page) => !pages.includes(page))];
  const successful = clockPages.filter((page) => page.status === "ok");
  const ordered = [...successful].sort(
    (a, b) => Date.parse(a.retrievedAt) - Date.parse(b.retrievedAt),
  );
  const oldest = ordered[0];
  const newest = ordered.at(-1);
  const state =
    input.state?.chainId === scope.chainId && input.state.safe === scope.safe
      ? input.state
      : undefined;
  const local = input.failure;
  const localMatches =
    local !== undefined &&
    zero !== undefined &&
    local.chainId === scope.chainId &&
    local.safe === scope.safe &&
    local.page === zero &&
    local.generation === input.generation &&
    local.scopeEpoch === (state?.epoch ?? "legacy");
  const failure = localMatches ? local : state?.pendingRefresh;
  const failedAt =
    failure &&
    Number.isFinite(failure.checkedAt) &&
    failure.checkedAt <= now &&
    zero &&
    failure.checkedAt >= Date.parse(zero.retrievedAt)
      ? failure
      : undefined;
  const byOffset = new Map([...ordered].map((page) => [page.offset, page]));
  const visited = new Set<number>();
  let offset: number | null = 0;
  let partial = pages.length === 0 || zero?.nonceFloor !== undefined;
  while (offset !== null && visited.size < SAFE_IMPORT_LIMITS.pages) {
    const page = byOffset.get(offset);
    if (!page || page.status !== "ok") {
      partial = true;
      break;
    }
    visited.add(offset);
    if (page.rejected > 0) partial = true;
    if (!page.hasMore) {
      offset = null;
      break;
    }
    if (page.nextOffset === null || visited.has(page.nextOffset)) {
      partial = true;
      break;
    }
    offset = page.nextOffset;
  }
  if (offset !== null || pages.some((page) => !visited.has(page.offset))) partial = true;
  const date = sourceDate(oldest?.retrievedAt, now);
  const mixed = oldest?.retrievedAt !== newest?.retrievedAt;
  return {
    hasSnapshot: oldest !== undefined,
    snapshotAt: oldest?.retrievedAt,
    ageKind: date.kind,
    age:
      date.kind === "known"
        ? submissionAge(date.iso, now, "compact")
        : date.kind === "future"
          ? "Import timestamp in future"
          : "Import time unavailable",
    mixed,
    partial,
    sourceLabel: partial
      ? "Partial source import"
      : successful.length > 1
        ? "Source snapshots"
        : "Source snapshot",
    previewLabel: input.rowCount > 3 ? `Showing 3 of ${input.rowCount} imported` : undefined,
    failureLabel: failedAt ? failureLabels[failedAt.outcome] : undefined,
    failedAt: failedAt?.checkedAt,
  };
}
