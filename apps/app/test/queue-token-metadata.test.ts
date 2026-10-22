import { describe, expect, it } from "vitest";
import { createProposal, type SafeProposal } from "@safu/core";
import { safeImportPageSchema } from "@safu/core/safe-import";
import { encodeFunctionData, numberToHex, parseAbi, zeroAddress } from "viem";
import { QueueTokenTargets } from "../src/queue-token-metadata.js";

const scope = { chainId: 1, safe: "0x1111111111111111111111111111111111111111" } as const;
const abi = parseAbi([
  "function transfer(address,uint256)",
  "function approve(address,uint256)",
  "function transferOwnership(address)",
]);
function proposal(
  index = 1,
  operation: 0 | 1 = 0,
  functionName: "transfer" | "approve" = "transfer",
) {
  return createProposal({
    ...scope,
    transaction: {
      to: numberToHex(index, { size: 20 }),
      value: "0",
      data: encodeFunctionData({ abi, functionName, args: [zeroAddress, 1500001n] }),
      operation,
      nonce: String(index),
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
    },
  });
}
function page(proposals: SafeProposal[], kind: "pending" | "history" = "pending", offset = 0) {
  return safeImportPageSchema.parse({
    schemaVersion: "safu.safe-import.v1",
    ...scope,
    kind,
    offset,
    source: "safe-transaction-service",
    retrievedAt: "2026-10-17T00:00:00Z",
    status: "ok",
    coverage: "source-page",
    rows: proposals.map((entry) => ({
      proposal: entry,
      approvalCandidates: [],
      examinedApprovals: 0,
      invalidApprovals: 0,
      unsupportedApprovals: 0,
      source: {
        isExecuted: kind === "history",
        isSuccessful: null,
        transactionHash: null,
        blockNumber: null,
        submissionDate: null,
        executionDate: null,
      },
    })),
    examined: proposals.length,
    rejected: 0,
    duplicates: 0,
    nextOffset: null,
    hasMore: false,
  });
}
function input(proposals: SafeProposal[]) {
  return {
    scope,
    account: {
      ...scope,
      entries: Array.from({ length: Math.ceil(proposals.length / 2) }, (_, i) =>
        page(proposals.slice(i * 2, i * 2 + 2), "pending", i * 2),
      ).map((snapshot) => ({ role: "ordinary" as const, page: snapshot })),
    },
    transient: undefined,
    kind: "pending" as const,
    hash: undefined,
  };
}
describe("finite visible Queue token targets", () => {
  it("shares targets and keeps an eight-token allowance across row updates", () => {
    const targets = new QueueTokenTargets();
    const original = Array.from({ length: 10 }, (_, i) => proposal(i + 1));
    expect(targets.select(input(original))).toHaveLength(8);
    expect(targets.select(input(original))).toHaveLength(8);
    expect(targets.select(input([proposal(12), proposal(13)]))).toEqual([]);
    expect(
      targets.select(
        input([
          proposal(1),
          createProposal({ ...scope, transaction: { ...proposal(1).transaction, nonce: "20" } }),
        ]),
      ),
    ).toEqual([{ ...scope, token: proposal(1).transaction.to }]);
  });
  it("reads only the selected kind or exact visible transaction", () => {
    const pending = proposal(1),
      history = proposal(2);
    const args = {
      ...input([pending]),
      account: {
        ...scope,
        entries: [page([pending]), page([history], "history")].map((snapshot) => ({
          role: "ordinary" as const,
          page: snapshot,
        })),
      },
    };
    expect(new QueueTokenTargets().select(args).map((entry) => entry.token)).toEqual([
      pending.transaction.to,
    ]);
    expect(
      new QueueTokenTargets().select({ ...args, kind: "history" }).map((entry) => entry.token),
    ).toEqual([history.transaction.to]);
    expect(
      new QueueTokenTargets()
        .select({ ...args, hash: history.safeTxHash })
        .map((entry) => entry.token),
    ).toEqual([history.transaction.to]);
  });
  it("rejects invalid hashes, scope mismatches, delegatecall and ambiguous approvals", () => {
    const damaged = proposal();
    damaged.transaction.value = "1";
    for (const value of [damaged, proposal(1, 1), proposal(1, 0, "approve")])
      expect(new QueueTokenTargets().select(input([value]))).toEqual([]);
    expect(
      new QueueTokenTargets().select({
        ...input([proposal()]),
        scope: { ...scope, chainId: 8453 },
      }),
    ).toEqual([]);
    const administrative = createProposal({
      ...scope,
      transaction: {
        ...proposal().transaction,
        data: encodeFunctionData({ abi, functionName: "transferOwnership", args: [zeroAddress] }),
      },
    });
    expect(new QueueTokenTargets().select(input([administrative]))).toEqual([]);
  });
  it("uses successful transient replacement exactly where the visible source does", () => {
    const original = proposal(1),
      replacement = proposal(2);
    const args = input([original]);
    expect(
      new QueueTokenTargets()
        .select({
          ...args,
          transient: { ...page([replacement]), retrievedAt: "2026-10-17T00:01:00Z" },
        })
        .map((entry) => entry.token),
    ).toEqual([replacement.transaction.to]);
    expect(
      new QueueTokenTargets()
        .select({ ...args, transient: page([replacement]) })
        .map((entry) => entry.token),
    ).toEqual([original.transaction.to]); // Same retrieval identity with changed bytes cannot replace evidence.
    expect(
      new QueueTokenTargets()
        .select({ ...args, transient: { ...page([replacement]), safe: zeroAddress } })
        .map((entry) => entry.token),
    ).toEqual([original.transaction.to]);
  });
});
