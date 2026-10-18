import type { SafeImportPage, SafeImportRow } from "@safu/core/safe-import";
import {
  safeTransferActivityReferenceSchema,
  safeTransferActivityReferenceKey,
  type SafeTransferActivityQuery,
  type SafeTransferActivityReference,
  type SafeTransferActivityRow,
} from "@safu/core/safe-transfer-activity";
import { historyDateRows, type ActivityDateOptions } from "./activity-dates.js";

export type HistoryRecord =
  | { kind: "multisig"; row: SafeImportRow; page: SafeImportPage }
  | { kind: "incoming"; transfer: SafeTransferActivityRow };

/** Merge evidence domains without transaction-hash deduplication or inferred dates. */
export function historyFeed(
  multisig: readonly { row: SafeImportRow; page: SafeImportPage }[],
  incoming: readonly SafeTransferActivityRow[],
  now: number,
  options: ActivityDateOptions = {},
) {
  const rows: HistoryRecord[] = [
    ...multisig.map(({ row, page }): HistoryRecord => ({ kind: "multisig", row, page })),
    ...incoming.map((transfer): HistoryRecord => ({ kind: "incoming", transfer })),
  ];
  return historyDateRows(
    rows,
    (entry) =>
      entry.kind === "incoming" ? entry.transfer.executionDate : entry.row.source.executionDate,
    now,
    options,
  );
}

/** A shared transaction hash alone never selects a transfer. */
export function matchesIncomingReference(
  scope: SafeTransferActivityQuery,
  row: SafeTransferActivityRow,
  reference: SafeTransferActivityReference,
): boolean {
  const parsed = safeTransferActivityReferenceSchema.safeParse({
    chainId: scope.chainId,
    safe: scope.safe,
    transactionHash: row.transactionHash,
    identity: row.identity,
  });
  return (
    row.to === scope.safe &&
    parsed.success &&
    safeTransferActivityReferenceKey(parsed.data) === safeTransferActivityReferenceKey(reference)
  );
}
