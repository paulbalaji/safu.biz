import { describe, expect, it } from "vitest";
import { createProposal } from "@safu/core";
import { safeImportPageSchema, type SafeImportRow } from "@safu/core/safe-import";
import { safeTransferActivityRowSchema } from "@safu/core/safe-transfer-activity";
import { encodeFunctionData, erc20Abi, getAddress, zeroAddress, type Address } from "viem";
import {
  buildHistoryFilterQuery,
  filterHistoryRecords,
  normalizeHistoryFilter,
  parseHistoryFilterQuery,
} from "../src/history-filter.js";
import type { HistoryRecord } from "../src/history-feed.js";

const safe = getAddress("0x1111111111111111111111111111111111111111");
const target = getAddress("0x2222222222222222222222222222222222222222");
const sender = getAddress("0x3333333333333333333333333333333333333333");
const token = getAddress("0x4444444444444444444444444444444444444444");
const recipient = getAddress("0x5555555555555555555555555555555555555555");
const sharedHash = `0x${"ab".repeat(32)}` as const;
const otherHash = `0x${"cd".repeat(32)}` as const;

function multisig(nonce: string, to: Address = target, data: `0x${string}` = "0x") {
  const row: SafeImportRow = {
    proposal: createProposal({
      chainId: 1,
      safe,
      transaction: {
        to,
        value: "0",
        data,
        operation: 0,
        safeTxGas: "0",
        baseGas: "0",
        gasPrice: "0",
        gasToken: zeroAddress,
        refundReceiver: zeroAddress,
        nonce,
      },
    }),
    approvalCandidates: [],
    examinedApprovals: 0,
    invalidApprovals: 0,
    unsupportedApprovals: 0,
    source: {
      isExecuted: true,
      isSuccessful: true,
      transactionHash: sharedHash,
      blockNumber: "1",
      submissionDate: null,
      executionDate: "2026-10-18T00:00:00Z",
    },
  };
  const page = safeImportPageSchema.parse({
    schemaVersion: "safu.safe-import.v1",
    chainId: 1,
    safe,
    kind: "history",
    offset: 0,
    source: "safe-transaction-service",
    retrievedAt: "2026-10-18T00:00:01Z",
    status: "ok",
    coverage: "source-page",
    rows: [row],
    examined: 1,
    rejected: 0,
    duplicates: 0,
    nextOffset: null,
    hasMore: false,
  });
  return { kind: "multisig", row, page } satisfies HistoryRecord;
}

function incoming(logIndex: number, hash = sharedHash) {
  return {
    kind: "incoming",
    transfer: safeTransferActivityRowSchema.parse({
      type: "erc20",
      transactionHash: hash,
      executionDate: "2026-10-18T00:00:00Z",
      blockNumber: "1",
      from: sender,
      to: safe,
      value: "1",
      identity: { kind: "log", logIndex },
      token: { address: token, metadata: null },
    }),
  } satisfies HistoryRecord;
}

const records = [
  multisig("7"),
  multisig(
    "8",
    token,
    encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [recipient, 1n] }),
  ),
  incoming(0),
  incoming(1),
  incoming(2, otherHash),
];
const contacts = [
  { chainId: 1, address: target, name: "Treasury target" },
  { chainId: 1, address: sender, name: "Sender" },
];

describe("exact filters over accepted History records", () => {
  it("roundtrips bounded well-formed Unicode without changing the query", () => {
    const filter = { query: "München 🚀" } as const;
    expect(normalizeHistoryFilter({ query: `  ${filter.query}  ` })).toEqual(filter);
    expect(parseHistoryFilterQuery(buildHistoryFilterQuery(filter))).toEqual(filter);
    expect(
      filterHistoryRecords(records, filter, [
        ...contacts,
        { chainId: 1, address: sender, name: filter.query },
      ]),
    ).toEqual(records.slice(2));
    expect(normalizeHistoryFilter({ query: "🚀".repeat(64) })).toEqual({
      query: "🚀".repeat(64),
    });
    expect(() => normalizeHistoryFilter({ query: "🚀".repeat(65) })).toThrow(
      "History search is invalid or too long.",
    );
  });

  it("refuses control characters and unpaired surrogates before URL serialization", () => {
    for (const query of ["Treasury\u0085", "\u007f", "\ud800", "\udfff"]) {
      expect(() => normalizeHistoryFilter({ query })).toThrow(
        "History search is invalid or too long.",
      );
      expect(() => buildHistoryFilterQuery({ query })).toThrow(
        "History search is invalid or too long.",
      );
    }
  });

  it("filters record type without collapsing incoming log identities", () => {
    expect(filterHistoryRecords(records, { kind: "incoming" }, contacts)).toEqual(records.slice(2));
    expect(filterHistoryRecords(records, { kind: "multisig" }, contacts)).toEqual(
      records.slice(0, 2),
    );
  });

  it("matches canonical nonce and transaction hashes exactly", () => {
    expect(filterHistoryRecords(records, { query: "#7" }, contacts)).toEqual([records[0]]);
    expect(
      filterHistoryRecords(records, { query: `0x${sharedHash.slice(2).toUpperCase()}` }, contacts),
    ).toEqual([records[2], records[3]]);
    expect(filterHistoryRecords(records, { query: "#07" }, contacts)).toEqual([]);
    expect(filterHistoryRecords(records, { query: `#${1n << 256n}` }, contacts)).toEqual([]);
  });

  it("matches only observed addresses and exact local contact names", () => {
    expect(filterHistoryRecords(records, { query: target.toLowerCase() }, contacts)).toEqual([
      records[0],
    ]);
    expect(filterHistoryRecords(records, { query: "sender" }, contacts)).toEqual(records.slice(2));
    expect(filterHistoryRecords(records, { query: "Send" }, contacts)).toEqual([]);
    expect(
      filterHistoryRecords(
        records,
        { query: "0x52908400098527886E0F7030069857D2e4169EE7" },
        contacts,
      ),
    ).toEqual([]);
    expect(filterHistoryRecords(records, { query: token }, contacts)).toEqual([
      records[1],
      records[2],
      records[3],
      records[4],
    ]);
  });

  it("does not present a decoded calldata address as an observed source identity", () => {
    expect(filterHistoryRecords(records, { query: recipient }, contacts)).toEqual([]);
  });

  it("composes exact type and query filters without mutating observations", () => {
    const before = JSON.stringify(records);
    expect(
      filterHistoryRecords(records, { kind: "incoming", query: sharedHash }, contacts),
    ).toEqual([records[2], records[3]]);
    expect(JSON.stringify(records)).toBe(before);
  });
});
