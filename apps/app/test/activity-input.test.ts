import { describe, expect, it, vi } from "vitest";
import { createProposal, safeTypedData } from "@safu/core";
import {
  normalizeSafeImportPage,
  normalizeSafeImportTransaction,
  type SafeImportTransaction,
} from "@safu/core/safe-import";
import { privateKeyToAccount } from "viem/accounts";
import { numberToHex, zeroAddress } from "viem";
import { refreshActivityInput } from "../src/activity-input.js";
import { safeActivityRows } from "../src/safe-activity.js";

const safe = "0x1111111111111111111111111111111111111111";
const scope = { chainId: 31337, safe } as const;
const retainedAt = "2026-10-21T12:00:00.000Z";
const refreshedAt = "2026-10-21T12:01:00.000Z";
const owners = [1, 2].map((key) => privateKeyToAccount(numberToHex(key, { size: 32 })));
const proposals = [0, 1, 2].map((nonce) =>
  createProposal({
    ...scope,
    transaction: {
      to: safe,
      value: "0",
      data: "0x12345678",
      operation: 0,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce: String(nonce),
    },
  }),
);
const third = proposals[2];
if (!third) throw new Error("Missing third queued proposal");
const proposal = third;
const confirmations = await Promise.all(
  owners.map(async (owner) => ({
    owner: owner.address,
    signature: await owner.signTypedData(safeTypedData(proposal)),
    signatureType: "EOA",
    submissionDate: refreshedAt,
  })),
);
function raw(subject = proposal, approvals = confirmations) {
  return {
    safe,
    ...subject.transaction,
    safeTxHash: subject.safeTxHash,
    confirmations: approvals,
    isExecuted: false,
    isSuccessful: null,
    transactionHash: null,
    blockNumber: null,
    submissionDate: retainedAt,
    executionDate: null,
  };
}
const query = { ...scope, safeTxHash: proposal.safeTxHash };
function observation() {
  return normalizeSafeImportTransaction(raw(), query, refreshedAt);
}
const original = normalizeSafeImportTransaction(
  raw(proposal, confirmations.slice(0, 1)),
  query,
  retainedAt,
).row;
if (!original) throw new Error("Missing retained row");

describe("explicit pending Review source refresh", () => {
  it("refreshes a third retained queued row and updates timeline evidence without changing retained pages", async () => {
    const first = normalizeSafeImportPage(
      {
        count: 3,
        results: proposals.slice(0, 2).map((entry) => raw(entry, [])),
        next: "https://source.invalid/page2",
      },
      { ...scope, kind: "pending", offset: 0 },
      retainedAt,
    );
    const second = normalizeSafeImportPage(
      { count: 3, results: [raw(proposal, confirmations.slice(0, 1))], next: null },
      { ...scope, kind: "pending", offset: 2 },
      retainedAt,
    );
    const account = {
      ...scope,
      entries: [first, second].map((page) => ({ role: "ordinary" as const, page })),
    };
    const before = JSON.stringify(account);
    const target = safeActivityRows(account)[2];
    if (!target) throw new Error("Missing third retained row");
    const refresh = vi.fn(async () => observation());
    const checked = vi.fn(async () => {});
    const result = await refreshActivityInput(
      target.row,
      target.page.retrievedAt,
      new AbortController().signal,
      refresh,
      { beforeRecovery: checked },
    );
    expect(refresh).toHaveBeenCalledWith(query, expect.any(AbortSignal));
    expect(refresh).toHaveBeenCalledOnce();
    expect(checked).toHaveBeenCalledOnce();
    expect(result.signatures).toHaveLength(2);
    expect(result.row.approvalCandidates).toHaveLength(2);
    expect(result.row.source.approvalMetadata).toHaveLength(2);
    expect(result).toMatchObject({ sourceRefresh: "ok", retrievedAt: refreshedAt, retainedAt });
    expect(JSON.stringify(account)).toBe(before);
  });
  it("checks unsupported, malformed, duplicate and wrong-owner candidates without promoting source count to quorum", async () => {
    const first = confirmations[0],
      second = confirmations[1];
    if (!first || !second) throw new Error("Missing owners");
    const fresh = normalizeSafeImportTransaction(
      raw(proposal, [
        first,
        second,
        first,
        { ...second, signatureType: "CONTRACT_SIGNATURE" },
        { ...second, signature: "0x" },
        { ...second, owner: first.owner },
      ]),
      query,
      refreshedAt,
    );
    const result = await refreshActivityInput(
      original,
      retainedAt,
      new AbortController().signal,
      async () => fresh,
    );
    expect(result.signatures).toHaveLength(2);
    expect(result).toMatchObject({
      examinedApprovals: 6,
      invalidApprovals: 2,
      unsupportedApprovals: 1,
      duplicates: 1,
    });
    expect(result).not.toHaveProperty("quorum");
  });
  it.each(["unsupported", "unavailable", "auth_required", "rate_limited"] as const)(
    "preserves exact retained evidence on structured %s and still checks its context",
    async (status) => {
      const refresh = async (): Promise<SafeImportTransaction> => ({
        ...observation(),
        status,
        row: null,
      });
      const checked = vi.fn(async () => {});
      const result = await refreshActivityInput(
        original,
        retainedAt,
        new AbortController().signal,
        refresh,
        { beforeRecovery: checked },
      );
      expect(result.row).toEqual(original);
      expect(result.signatures).toHaveLength(1);
      expect(result).toMatchObject({ sourceRefresh: status, retrievedAt: retainedAt });
      expect(checked).toHaveBeenCalledOnce();
    },
  );
  it("falls back intact on request failure, another scope/hash, forged fields, nonpending and missing/future/stale dates", async () => {
    const malformed = [
      (value: SafeImportTransaction) => Reflect.set(value, "safe", zeroAddress),
      (value: SafeImportTransaction) => Reflect.set(value, "chainId", 1),
      (value: SafeImportTransaction) => Reflect.set(value, "safeTxHash", `0x${"ab".repeat(32)}`),
      (value: SafeImportTransaction) =>
        value.row && Reflect.set(value.row.proposal.transaction, "value", "99"),
      (value: SafeImportTransaction) =>
        value.row && Reflect.set(value.row.source, "isExecuted", true),
      (value: SafeImportTransaction) => Reflect.deleteProperty(value, "retrievedAt"),
      (value: SafeImportTransaction) => Reflect.set(value, "retrievedAt", "2099-01-01T00:00:00Z"),
      (value: SafeImportTransaction) => Reflect.set(value, "retrievedAt", retainedAt),
    ];
    await malformed.reduce<Promise<void>>(async (previous, mutate) => {
      await previous;
      const value = observation();
      mutate(value);
      const result = await refreshActivityInput(
        original,
        retainedAt,
        new AbortController().signal,
        async () => value,
      );
      expect(result.row).toEqual(original);
      expect(result).toMatchObject({ sourceRefresh: "unavailable", retrievedAt: retainedAt });
    }, Promise.resolve());
    const result = await refreshActivityInput(
      original,
      retainedAt,
      new AbortController().signal,
      async () => {
        throw new Error("Synthetic upstream failure");
      },
    );
    expect(result.row).toEqual(original);
    expect(result.sourceRefresh).toBe("unavailable");
  });
  it("never recovers or admits after navigation cancellation or changed storage context", async () => {
    const controller = new AbortController();
    const checked = vi.fn(async () => {});
    await expect(
      refreshActivityInput(
        original,
        retainedAt,
        controller.signal,
        async () => {
          controller.abort();
          return observation();
        },
        { beforeRecovery: checked },
      ),
    ).rejects.toThrow();
    expect(checked).not.toHaveBeenCalled();
    const guard = vi.fn(async () => {
      throw new Error("Snapshot fence changed");
    });
    await expect(
      refreshActivityInput(
        original,
        retainedAt,
        new AbortController().signal,
        async () => observation(),
        { beforeRecovery: guard },
      ),
    ).rejects.toThrow("Snapshot fence changed");
  });
});
