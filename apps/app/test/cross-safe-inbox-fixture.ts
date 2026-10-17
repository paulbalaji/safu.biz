import { createProposal } from "@safu/core";
import {
  safeImportPageSchema,
  type SafeImportPage,
  type SafeImportRow,
} from "@safu/core/safe-import";
import { getAddress, numberToHex, zeroAddress } from "viem";
import { loadSafeActivity } from "../src/safe-activity.js";
import type { SavedSafe } from "../src/saved-safes.js";

export const inboxNow = Date.parse("2026-10-17T12:00:00Z");
export function inboxBookmark(index: number, chainId = 1): SavedSafe {
  const safe = getAddress(numberToHex(index + 1, { size: 20 }));
  return { id: `${chainId}:${safe}`, safe, chainId, name: `Treasury ${index + 1}` };
}
export function inboxRow(bookmark: SavedSafe, nonce = 0, data = "0x", value = "7"): SafeImportRow {
  return {
    proposal: createProposal({
      chainId: bookmark.chainId,
      safe: bookmark.safe,
      transaction: {
        to: "0x2222222222222222222222222222222222222222",
        value,
        data,
        operation: 0,
        nonce: String(nonce),
        safeTxGas: "0",
        baseGas: "0",
        gasPrice: "0",
        gasToken: zeroAddress,
        refundReceiver: zeroAddress,
      },
    }),
    approvalCandidates: [],
    examinedApprovals: 0,
    invalidApprovals: 0,
    unsupportedApprovals: 0,
    source: {
      isExecuted: false,
      isSuccessful: null,
      transactionHash: null,
      blockNumber: null,
      submissionDate: null,
      executionDate: null,
    },
  };
}
export function inboxPage(
  bookmark: SavedSafe,
  rows: SafeImportRow[],
  options: Partial<SafeImportPage> = {},
): SafeImportPage {
  return safeImportPageSchema.parse({
    schemaVersion: "safu.safe-import.v1",
    chainId: bookmark.chainId,
    safe: bookmark.safe,
    kind: "pending",
    offset: 0,
    source: "safe-transaction-service",
    retrievedAt: "2026-10-17T11:58:00Z",
    status: "ok",
    coverage: "source-page",
    rows,
    examined: rows.length,
    rejected: 0,
    duplicates: 0,
    nextOffset: null,
    hasMore: false,
    ...options,
  });
}
export function inboxStore(pages: SafeImportPage[]) {
  const raw = JSON.stringify({ schemaVersion: "safu.safe-activity.v1", pages });
  const store = loadSafeActivity({
    getItem: () => raw,
    setItem: () => {
      throw new Error("Read-only fixture");
    },
  });
  if (store.warning) throw new Error(store.warning);
  return { raw, store };
}
export function inboxFixture() {
  const first = inboxBookmark(0),
    second = inboxBookmark(1, 8453),
    missing = inboxBookmark(2);
  const rows = Array.from({ length: 12 }, (_, index) =>
    inboxRow(first, index === 1 ? 0 : index, "0x", String(index + 1)),
  );
  const pages = Array.from({ length: 6 }, (_, index) =>
    inboxPage(first, rows.slice(index * 2, index * 2 + 2), {
      offset: index * 2,
      hasMore: index < 5,
      nextOffset: index < 5 ? (index + 1) * 2 : null,
    }),
  );
  const large = inboxRow(second, 0, `0x${"00".repeat(4097)}`);
  const invalid = inboxRow(second, 1);
  invalid.proposal.safeTxHash = `0x${"ff".repeat(32)}`;
  pages.push(
    inboxPage(second, [large, invalid], {
      retrievedAt: "2026-10-18T12:00:00Z",
      hasMore: true,
      nextOffset: 2,
    }),
  );
  return {
    bookmarks: [first, second, missing],
    first,
    second,
    missing,
    rows,
    large,
    invalid,
    pages,
    ...inboxStore(pages),
  };
}
