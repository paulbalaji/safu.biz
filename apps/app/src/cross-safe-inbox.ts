import type { ConfiguredChains } from "@safu/core";
import {
  SAFE_IMPORT_LIMITS,
  type SafeImportPage,
  type SafeImportRow,
} from "@safu/core/safe-import";
import {
  activityScope,
  activityPages,
  safeActivityRows,
  type SafeActivityAccount,
} from "./safe-activity.js";
import type { SavedSafe } from "./saved-safes.js";
import { summarizeTransaction, type TransactionSummary } from "./transaction-summary.js";

export const INBOX_PAGE_SIZE = 12;
// Display work only. Larger proposals keep their exact reference and open in the full review path.
export const INBOX_SUMMARY_CALL_BYTES = 4096;
export const INBOX_SUMMARY_PAGE_BYTES = 16384;
export interface InboxRow {
  key: string;
  bookmark: SavedSafe;
  row: SafeImportRow;
  page: SafeImportPage;
  alternatives: number;
}
export interface InboxCoverage {
  bookmark: SavedSafe;
  count: number;
  status: "missing" | "partial" | "unavailable" | "saved";
  retrievedAt?: string;
}
export interface CrossSafeInboxProjection {
  rows: InboxRow[];
  coverage: InboxCoverage[];
}

/** Project already-hydrated, shape-checked observations; this establishes no current Safe state. */
export function crossSafeInbox(
  bookmarks: readonly SavedSafe[],
  accounts: readonly SafeActivityAccount[],
): CrossSafeInboxProjection {
  const rows: InboxRow[] = [];
  const coverage: InboxCoverage[] = [];
  for (const bookmark of bookmarks) {
    const scope = activityScope(bookmark);
    const account = accounts.find((entry) => activityScope(entry) === scope);
    const pending = safeActivityRows(account)
      .filter(
        ({ page, row }) =>
          page.kind === "pending" &&
          page.status === "ok" &&
          activityScope(page) === scope &&
          activityScope(row.proposal) === scope,
      )
      .sort((a, b) => {
        const difference =
          BigInt(a.row.proposal.transaction.nonce) - BigInt(b.row.proposal.transaction.nonce);
        return difference < 0n
          ? -1
          : difference > 0n
            ? 1
            : a.row.proposal.safeTxHash.localeCompare(b.row.proposal.safeTxHash);
      });
    const nonces = new Map<string, number>();
    for (const { row } of pending)
      nonces.set(
        row.proposal.transaction.nonce,
        (nonces.get(row.proposal.transaction.nonce) ?? 0) + 1,
      );
    for (const entry of pending)
      rows.push({
        ...entry,
        bookmark,
        key: `${scope}:${entry.row.proposal.safeTxHash}`,
        alternatives: nonces.get(entry.row.proposal.transaction.nonce) ?? 1,
      });
    const pages = activityPages(account)
      .filter((page) => page.kind === "pending")
      .toSorted((a, b) => a.offset - b.offset);
    const latest = pages.toSorted(
      (a, b) => Date.parse(b.retrievedAt) - Date.parse(a.retrievedAt),
    )[0];
    const partial =
      pages.some((page, index) => {
        const next = pages[index + 1];
        return (
          page.offset !== index * SAFE_IMPORT_LIMITS.pageSize ||
          page.rejected > 0 ||
          (next !== undefined && (!page.hasMore || page.nextOffset !== next.offset))
        );
      }) || pages.at(-1)?.hasMore === true;
    coverage.push({
      bookmark,
      count: pending.length,
      status:
        pages.length === 0
          ? "missing"
          : pages.some((page) => page.status !== "ok")
            ? "unavailable"
            : partial
              ? "partial"
              : "saved",
      ...(latest ? { retrievedAt: latest.retrievedAt } : {}),
    });
  }
  return { rows, coverage };
}

/** Search only local identity/reference fields; never decode hidden rows or fetch source pages. */
export function searchInbox(rows: readonly InboxRow[], query: string): InboxRow[] {
  const needle = query.trim().toLowerCase();
  return rows.filter(({ bookmark, row }) => {
    return [
      bookmark.name,
      bookmark.safe,
      String(bookmark.chainId),
      `#${row.proposal.transaction.nonce}`,
      row.proposal.safeTxHash,
    ].some((field) => field.toLowerCase().includes(needle));
  });
}

export type InboxSummary = { kind: "deferred" } | { kind: "analyzed"; summary: TransactionSummary };
/** Deterministic page-local display budget; neither deferred nor decoded means authorized. */
export function summarizeInboxPage(
  rows: readonly InboxRow[],
  chains: ConfiguredChains["chains"],
): InboxSummary[] {
  let remaining = INBOX_SUMMARY_PAGE_BYTES;
  return rows.slice(0, INBOX_PAGE_SIZE).map(({ row }) => {
    const bytes = (row.proposal.transaction.data.length - 2) / 2;
    if (bytes > INBOX_SUMMARY_CALL_BYTES || bytes > remaining) return { kind: "deferred" };
    remaining -= bytes;
    const currency = chains.find((chain) => chain.chainId === row.proposal.chainId);
    return {
      kind: "analyzed",
      summary: summarizeTransaction(row.proposal, { nativeCurrency: currency }),
    };
  });
}
