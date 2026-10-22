import { describe, expect, it } from "vitest";
import { createProposal, MAX_CALLDATA_BYTES, safeTypedData } from "@safu/core";
import {
  SAFE_IMPORT_LIMITS,
  safeImportPageSchema,
  type SafeImportPage,
  type SafeImportRow,
} from "@safu/core/safe-import";
import {
  safeTransferActivityPageSchema,
  safeTransferActivityRowSchema,
  type SafeTransferActivityPage,
} from "@safu/core/safe-transfer-activity";
import { numberToHex, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { HistoryRecord } from "../src/history-feed.js";
import {
  createObservedHistoryExport,
  OBSERVED_HISTORY_EXPORT_MAX_BYTES,
  OBSERVED_HISTORY_EXPORT_MAX_RECORDS,
  observedHistoryExportSchema,
} from "../src/history-export.js";

const scope = { chainId: 1, safe: "0x1111111111111111111111111111111111111111" } as const;
const recipient = "0x2222222222222222222222222222222222222222" as const;
const token = "0x3333333333333333333333333333333333333333" as const;
const sender = "0x4444444444444444444444444444444444444444" as const;
const owner = privateKeyToAccount(numberToHex(1, { size: 32 }));
const transactionHash = numberToHex(90, { size: 32 });
const exportedAt = "2026-10-18T12:00:00.000Z";

function itemAt<T>(items: readonly T[], index: number): T {
  const value = items[index];
  if (value === undefined) throw new Error(`Missing fixture item ${index}`);
  return value;
}

async function multisigRow(nonce: number, data: `0x${string}` = "0x"): Promise<SafeImportRow> {
  const proposal = createProposal({
    ...scope,
    transaction: {
      to: recipient,
      value: "0",
      data,
      operation: 0,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce: String(nonce),
    },
  });
  const signature = await owner.signTypedData(safeTypedData(proposal));
  return {
    proposal,
    approvalCandidates: [{ owner: owner.address, signature }],
    examinedApprovals: 1,
    invalidApprovals: 0,
    unsupportedApprovals: 0,
    source: {
      isExecuted: true,
      isSuccessful: true,
      transactionHash: numberToHex(nonce + 100, { size: 32 }),
      blockNumber: String(nonce + 100),
      submissionDate: `2026-10-18T00:00:${String(nonce).padStart(2, "0")}Z`,
      executionDate: `2026-10-18T00:01:${String(nonce).padStart(2, "0")}Z`,
      proposer: owner.address,
      approvalMetadata: [
        {
          owner: owner.address,
          signatureHash: numberToHex(nonce + 200, { size: 32 }),
          submissionDate: `2026-10-18T00:00:${String(nonce).padStart(2, "0")}Z`,
        },
      ],
    },
  };
}

function historyPage(offset: number, rows: SafeImportRow[], hasMore = false): SafeImportPage {
  return safeImportPageSchema.parse({
    schemaVersion: "safu.safe-import.v1",
    ...scope,
    kind: "history",
    offset,
    source: "safe-transaction-service",
    retrievedAt: `2026-10-18T01:00:${String(offset).padStart(2, "0")}Z`,
    status: "ok",
    coverage: "source-page",
    rows,
    examined: rows.length,
    rejected: 0,
    duplicates: 0,
    nextOffset: hasMore ? offset + SAFE_IMPORT_LIMITS.pageSize : null,
    hasMore,
  });
}

function incomingPage(partial = true): SafeTransferActivityPage {
  const rows = [
    safeTransferActivityRowSchema.parse({
      type: "erc20",
      transactionHash,
      executionDate: "2026-10-18T00:02:00Z",
      blockNumber: "101",
      from: sender,
      to: scope.safe,
      value: "7",
      identity: { kind: "log", logIndex: 4 },
      token: {
        address: token,
        metadata: {
          source: "safe-transaction-service",
          name: "Token",
          symbol: "TOK",
          decimals: 18,
        },
      },
    }),
    safeTransferActivityRowSchema.parse({
      type: "native",
      transactionHash,
      executionDate: "2026-10-18T00:01:30Z",
      blockNumber: "100",
      from: sender,
      to: scope.safe,
      value: "8",
      identity: { kind: "trace", traceAddress: [0, 1] },
      token: null,
    }),
  ];
  return safeTransferActivityPageSchema.parse({
    schemaVersion: "safu.safe-transfer-activity.v1",
    ...scope,
    source: "safe-transaction-service",
    retrievedAt: "2026-10-18T01:02:00Z",
    status: "ok",
    coverage: "newest-source-page",
    sourceCount: partial ? 3 : 2,
    rows,
    examined: 2,
    rejected: 0,
    unsupported: 0,
    duplicates: 0,
    conflicts: 0,
    hasMore: partial,
    partial,
  });
}

async function fixture() {
  const row = await multisigRow(1);
  const page = historyPage(0, [row]);
  const incoming = incomingPage();
  const records: HistoryRecord[] = [
    { kind: "incoming", transfer: itemAt(incoming.rows, 0) },
    { kind: "multisig", row, page },
    { kind: "incoming", transfer: itemAt(incoming.rows, 1) },
  ];
  return { row, page, incoming, records };
}

function create(input: Awaited<ReturnType<typeof fixture>>, overrides = {}) {
  return createObservedHistoryExport({
    scope,
    filter: { kind: "incoming", query: transactionHash },
    browserExportedAt: exportedAt,
    multisigObservations: [input.page].map((page) => ({ role: "ordinary" as const, page })),
    incomingState: { kind: "ready", page: input.incoming, stale: true, refreshing: false },
    records: input.records,
    ...overrides,
  });
}

describe("observed History export", () => {
  it("preserves supplied displayed order, separate incoming identities and source coverage without signatures", async () => {
    const input = await fixture();
    const before = JSON.stringify(input);
    const output = create(input);
    expect(observedHistoryExportSchema.parse(JSON.parse(JSON.stringify(output)))).toEqual(output);
    expect(output.records.map((record) => record.kind)).toEqual([
      "incoming",
      "multisig",
      "incoming",
    ]);
    expect(output.records[0]).toMatchObject({
      identity: {
        kind: "incoming-transfer",
        transactionHash,
        sourceIdentity: { kind: "log", logIndex: 4 },
      },
    });
    expect(output.records[2]).toMatchObject({
      identity: {
        kind: "incoming-transfer",
        transactionHash,
        sourceIdentity: { kind: "trace", traceAddress: [0, 1] },
      },
    });
    expect(output.coverage.incoming).toMatchObject({
      state: "ready",
      stale: true,
      refreshing: false,
      page: { partial: true, hasMore: true, examined: 2 },
    });
    expect(output.coverage.multisig).toEqual([
      expect.objectContaining({ offset: 0, status: "ok", retrievedAt: input.page.retrievedAt }),
    ]);
    expect(output.coverage.multisigLatestAttempt).toBeNull();
    expect(output.completeAccountHistory).toBe(false);
    expect(output.browserExportedAtAuthority).toBe("untrusted-browser-clock");
    expect(output.filter).toEqual({ kind: "incoming", query: transactionHash });
    expect(JSON.stringify(output)).not.toContain(itemAt(input.row.approvalCandidates, 0).signature);
    expect(JSON.stringify(output)).not.toContain("approvalCandidates");
    expect(JSON.stringify(input)).toBe(before);
  });

  it("binds repeated History offsets to their exact immutable observations and roles", async () => {
    const input = await fixture();
    const nextRow = await multisigRow(2);
    const nextPage = { ...historyPage(0, [nextRow]), retrievedAt: "2026-10-18T02:00:00Z" };
    const observations = [
      { role: "retained-history" as const, page: input.page },
      { role: "latest-history-head" as const, page: nextPage },
    ];
    const records: HistoryRecord[] = [
      { kind: "multisig", row: input.row, page: input.page },
      { kind: "multisig", row: nextRow, page: nextPage },
    ];
    const output = create(input, { multisigObservations: observations, records });
    expect(output.schemaVersion).toBe("safu.observed-history.v2");
    expect(output.records.map((record) => record.sourcePage)).toEqual(
      observations.map(({ role, page }) => ({ role, offset: 0, retrievedAt: page.retrievedAt })),
    );
    expect(
      output.coverage.multisig.map(({ role, retrievedAt }) => ({ role, retrievedAt })),
    ).toEqual(observations.map(({ role, page }) => ({ role, retrievedAt: page.retrievedAt })));
    expect(output.completeAccountHistory).toBe(false);
    expect(() =>
      create(input, {
        multisigObservations: observations,
        records: [{ kind: "multisig", row: nextRow, page: input.page }],
      }),
    ).toThrow("Observed History could not be exported.");
    expect(() =>
      create(input, {
        multisigObservations: [...observations, { role: "ordinary", page: input.page }],
        records,
      }),
    ).toThrow("Observed History could not be exported.");
    const forged = structuredClone(output);
    const record = forged.records[0];
    if (record?.kind !== "multisig") throw new Error("Missing multisig export");
    record.sourcePage.role = "ordinary";
    expect(observedHistoryExportSchema.safeParse(forged).success).toBe(false);
    expect(() =>
      create(input, {
        multisigObservations: [{ role: "latest-history-head", page: historyPage(2, [nextRow]) }],
        records: [],
      }),
    ).toThrow("Observed History could not be exported.");
  });

  it("represents all twenty physical observations without enlarging the source-page or export-byte allowance", async () => {
    const input = await fixture();
    const observations = Array.from({ length: 20 }, (_, index) => ({
      role: "retained-history" as const,
      page: {
        ...input.page,
        retrievedAt: new Date(Date.parse(input.page.retrievedAt) + index * 1000).toISOString(),
      },
    }));
    const output = create(input, { multisigObservations: observations, records: [] });
    expect(output.coverage.multisig).toHaveLength(20);
    expect(output.records).toEqual([]);
    expect(OBSERVED_HISTORY_EXPORT_MAX_BYTES).toBe(8 * 1024 * 1024);
    expect(() =>
      create(input, {
        multisigObservations: [
          ...observations,
          { role: "ordinary", page: { ...input.page, retrievedAt: exportedAt } },
        ],
        records: [],
      }),
    ).toThrow("Too many observed History source pages to export.");
  });

  it("records idle, loading, error and partial/stale source states without inventing rows", async () => {
    const input = await fixture();
    for (const kind of ["idle", "loading", "error"] as const) {
      const output = create(input, { incomingState: { kind }, records: [] });
      expect(output.coverage.incoming).toEqual({ state: kind });
      expect(output.records).toEqual([]);
    }
    const unavailable = safeTransferActivityPageSchema.parse({
      ...input.incoming,
      status: "unavailable",
      sourceCount: null,
      rows: [],
      examined: 0,
      hasMore: false,
      partial: true,
    });
    const output = create(input, {
      incomingState: { kind: "ready", page: unavailable, stale: false, refreshing: false },
      records: [],
    });
    expect(output.coverage.incoming).toMatchObject({
      state: "ready",
      page: { status: "unavailable", partial: true },
    });
  });

  it("keeps a failed latest multisig attempt separate from the successful displayed page", async () => {
    const input = await fixture();
    const attempt = safeImportPageSchema.parse({
      ...input.page,
      status: "unavailable",
      rows: [],
      examined: 0,
      nextOffset: null,
      hasMore: false,
    });
    const output = create(input, { multisigLatestAttempt: attempt });
    expect(output.coverage.multisig).toEqual([
      expect.objectContaining({ offset: 0, status: "ok" }),
    ]);
    expect(output.coverage.multisigLatestAttempt).toEqual(
      expect.objectContaining({ offset: 0, status: "unavailable", examined: 0 }),
    );
    expect(output.records).toHaveLength(input.records.length);
  });

  it("refuses foreign, unobserved and duplicate records instead of truncating or repairing them", async () => {
    const input = await fixture();
    const foreignPage = safeImportPageSchema.parse({
      ...input.page,
      safe: "0x5555555555555555555555555555555555555555",
      rows: input.page.rows.map((row) => ({
        ...row,
        proposal: createProposal({
          chainId: row.proposal.chainId,
          safe: "0x5555555555555555555555555555555555555555",
          transaction: row.proposal.transaction,
        }),
        approvalCandidates: [],
        examinedApprovals: 0,
      })),
    });
    expect(() =>
      create(input, {
        multisigObservations: [foreignPage].map((page) => ({ role: "ordinary" as const, page })),
        records: [],
      }),
    ).toThrow("Observed History could not be exported.");
    expect(() => create(input, { records: [input.records[0], input.records[0]] })).toThrow(
      "Observed History could not be exported.",
    );
    const replacement = await multisigRow(2);
    expect(() =>
      create(input, {
        records: [{ kind: "multisig", row: replacement, page: input.page }],
      }),
    ).toThrow("Observed History could not be exported.");
    expect(() =>
      create(input, {
        records: Array.from({ length: OBSERVED_HISTORY_EXPORT_MAX_RECORDS + 1 }, () =>
          itemAt(input.records, 0),
        ),
      }),
    ).toThrow("Too many observed History records to export.");
  });

  it("requires the caller to project a full account snapshot to the exact export scope", async () => {
    const input = await fixture();
    const accountSnapshot = { ...scope, nonce: "7", threshold: 2 };
    expect(() =>
      createObservedHistoryExport({
        scope: accountSnapshot,
        browserExportedAt: exportedAt,
        multisigObservations: [input.page].map((page) => ({ role: "ordinary" as const, page })),
        incomingState: { kind: "idle" },
        records: [],
      }),
    ).toThrow("Observed History could not be exported.");
    expect(
      createObservedHistoryExport({
        scope: { chainId: accountSnapshot.chainId, safe: accountSnapshot.safe },
        browserExportedAt: exportedAt,
        multisigObservations: [input.page].map((page) => ({ role: "ordinary" as const, page })),
        incomingState: { kind: "idle" },
        records: [],
      }).scope,
    ).toEqual(scope);
  });

  it("keeps every maximum-size canonical transaction within the exact compact 8 MiB boundary", async () => {
    const pages: SafeImportPage[] = [];
    const records: HistoryRecord[] = [];
    const data = `0x${"ab".repeat(MAX_CALLDATA_BYTES)}` as const;
    const pageFixtures = await Promise.all(
      Array.from({ length: SAFE_IMPORT_LIMITS.pages }, async (_, index) => {
        const offset = index * SAFE_IMPORT_LIMITS.pageSize;
        const rows = await Promise.all([
          multisigRow(offset + 1, data),
          multisigRow(offset + 2, data),
        ]);
        const page = historyPage(offset, rows, offset < SAFE_IMPORT_LIMITS.maxOffset);
        return { page, rows };
      }),
    );
    for (const pageFixture of pageFixtures) {
      pages.push(pageFixture.page);
      records.push(
        ...pageFixture.rows.map((row) => ({
          kind: "multisig" as const,
          row,
          page: pageFixture.page,
        })),
      );
    }
    const output = createObservedHistoryExport({
      scope,
      browserExportedAt: exportedAt,
      multisigObservations: pages.map((page) => ({ role: "ordinary" as const, page })),
      incomingState: { kind: "idle" },
      records,
    });
    const bytes = new TextEncoder().encode(JSON.stringify(output)).byteLength;
    expect(records).toHaveLength(SAFE_IMPORT_LIMITS.pages * SAFE_IMPORT_LIMITS.pageSize);
    expect(bytes).toBeLessThanOrEqual(OBSERVED_HISTORY_EXPORT_MAX_BYTES);
    expect(observedHistoryExportSchema.parse(JSON.parse(JSON.stringify(output)))).toEqual(output);
    const retained = await Promise.all(
      pageFixtures.map(async ({ page }, index) => {
        const rows = await Promise.all([
          multisigRow(21 + index * 2, data),
          multisigRow(22 + index * 2, data),
        ]);
        return {
          ...page,
          retrievedAt: new Date(Date.parse(page.retrievedAt) + 60_000).toISOString(),
          rows,
        };
      }),
    );
    expect(() =>
      createObservedHistoryExport({
        scope,
        browserExportedAt: exportedAt,
        multisigObservations: [
          ...pages.map((page) => ({ role: "ordinary" as const, page })),
          ...retained.map((page) => ({ role: "retained-history" as const, page })),
        ],
        incomingState: { kind: "idle" },
        records: [
          ...records,
          ...retained.flatMap((page) =>
            page.rows.map((row) => ({ kind: "multisig" as const, row, page })),
          ),
        ],
      }),
    ).toThrow("Observed History exceeds the 8 MiB export limit.");
  });
});
