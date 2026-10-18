import { describe, expect, it } from "vitest";
import { createProposal } from "@safu/core";
import { safeImportPageSchema, type SafeImportRow } from "@safu/core/safe-import";
import { safeTransferActivityRowSchema } from "@safu/core/safe-transfer-activity";
import { zeroAddress } from "viem";
import { historyFeed, matchesIncomingReference } from "../src/history-feed.js";

const scope = { chainId: 1, safe: "0x1111111111111111111111111111111111111111" } as const;
const hash = `0x${"ab".repeat(32)}` as const;
const now = Date.parse("2026-10-26T12:00:00Z");
function multisig(nonce: number, executionDate: string | null) {
  const row: SafeImportRow = {
    proposal: createProposal({
      ...scope,
      transaction: {
        to: scope.safe,
        value: "0",
        data: "0x",
        operation: 0,
        safeTxGas: "0",
        baseGas: "0",
        gasPrice: "0",
        gasToken: zeroAddress,
        refundReceiver: zeroAddress,
        nonce: String(nonce),
      },
    }),
    approvalCandidates: [],
    examinedApprovals: 0,
    invalidApprovals: 0,
    unsupportedApprovals: 0,
    source: {
      isExecuted: true,
      isSuccessful: true,
      transactionHash: hash,
      blockNumber: "1",
      submissionDate: "2026-10-26T11:59:00Z",
      executionDate,
    },
  };
  return {
    row,
    page: safeImportPageSchema.parse({
      schemaVersion: "safu.safe-import.v1",
      ...scope,
      kind: "history",
      offset: 0,
      source: "safe-transaction-service",
      retrievedAt: "2026-10-26T12:00:00Z",
      status: "ok",
      coverage: "source-page",
      rows: [row],
      examined: 1,
      rejected: 0,
      duplicates: 0,
      nextOffset: null,
      hasMore: false,
    }),
  };
}
function incoming(index: number, executionDate = "2026-10-25T01:30:00Z") {
  return safeTransferActivityRowSchema.parse({
    type: "erc20",
    transactionHash: hash,
    executionDate,
    blockNumber: "1",
    from: scope.safe,
    to: scope.safe,
    value: "0",
    identity: { kind: "log", logIndex: index },
    token: { address: scope.safe, metadata: null },
  });
}

describe("unified source-qualified History", () => {
  it("interleaves dates, preserves equal-time source order and every distinct identity", () => {
    const multisigs = [
      multisig(1, "2026-10-25T01:30:00Z"),
      multisig(2, null),
      multisig(3, "2026-10-24T12:00:00Z"),
      multisig(4, "2026-10-27T00:00:00Z"),
    ];
    const transfers = [
      incoming(0),
      incoming(1),
      safeTransferActivityRowSchema.parse({
        ...incoming(2),
        type: "native",
        token: null,
        identity: { kind: "trace", traceAddress: [] },
      }),
      incoming(3, "2026-10-26T00:00:00Z"),
    ];
    const before = JSON.stringify({ multisigs, transfers });
    const feed = historyFeed(multisigs, transfers, now, { timeZone: "UTC" });
    expect(
      feed.map(({ row }) =>
        row.kind === "multisig"
          ? `m${row.row.proposal.transaction.nonce}`
          : row.transfer.identity.kind === "log"
            ? `log${row.transfer.identity.logIndex}`
            : "root",
      ),
    ).toEqual(["log3", "m1", "log0", "log1", "root", "m3", "m4", "m2"]);
    expect(feed.at(-2)?.heading).toBe("Future source dates");
    expect(feed.at(-1)?.heading).toBe("Execution date unavailable");
    expect(JSON.stringify({ multisigs, transfers })).toBe(before);
    expect(
      new Set(
        feed.map(({ row }) =>
          row.kind === "incoming" ? row.transfer.transactionHash : row.row.source.transactionHash,
        ),
      ).size,
    ).toBe(1);
    expect(feed).toHaveLength(8);
  });

  it("groups by local calendar day while ordering by instants across DST", () => {
    const result = historyFeed(
      [],
      [
        incoming(0, "2026-10-25T01:30:00+01:00"),
        incoming(1, "2026-10-25T01:30:00Z"),
        incoming(2, "2026-10-24T22:30:00Z"),
      ],
      now,
      { timeZone: "Europe/London" },
    );
    expect(result[0]?.row).toMatchObject({ transfer: { identity: { logIndex: 1 } } });
    expect(result[1]?.row).toMatchObject({ transfer: { identity: { logIndex: 0 } } });
    expect(result[0]?.group).toBe(result[1]?.group);
    expect(result[2]?.group).not.toBe(result[1]?.group);
  });

  it("selects exact chain, Safe, hash and log/trace identity without same-hash fallback", () => {
    const row = incoming(0);
    const reference = {
      ...scope,
      transactionHash: hash,
      identity: { kind: "log" as const, logIndex: 0 },
    };
    expect(matchesIncomingReference(scope, row, reference)).toBe(true);
    const currentSafe = { ...scope, nonce: "7", owners: [scope.safe] };
    expect(matchesIncomingReference(currentSafe, row, reference)).toBe(true);
    expect(matchesIncomingReference(scope, incoming(1), reference)).toBe(false);
    expect(matchesIncomingReference(scope, row, { ...reference, chainId: 2 })).toBe(false);
    expect(
      matchesIncomingReference(scope, row, {
        ...reference,
        safe: "0x2222222222222222222222222222222222222222",
      }),
    ).toBe(false);
    expect(
      matchesIncomingReference(scope, row, {
        ...reference,
        identity: { kind: "trace", traceAddress: [] },
      }),
    ).toBe(false);
  });
});
