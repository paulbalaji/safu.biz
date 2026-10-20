import { describe, expect, it } from "vitest";
import { decodeFunctionData, erc20Abi } from "viem";
import { createNativeBatchProposal } from "@safu/core/native-batch";
import { encodeScalarContractCall } from "@safu/core/contract-call";
import {
  initialBatchDraft,
  batchDraftNativeTotal,
  newBatchRow,
  changeBatchRows,
  duplicateBatchRow,
  importBatchFile,
  replaceBatchRow,
  reviewBatchDraft,
  type BatchDraft,
} from "../src/batch-draft.js";

const safe = {
  chainId: 31337,
  safe: "0x1111111111111111111111111111111111111111" as const,
  nonce: "7",
  version: "1.5.0" as const,
  owners: ["0x1111111111111111111111111111111111111111" as const],
  threshold: 1,
  blockNumber: "123",
};
const target = "0x2222222222222222222222222222222222222222";
const other = "0x3333333333333333333333333333333333333333";
const currency = { nativeCurrencySymbol: "ETH", nativeCurrencyDecimals: 18 };
function builder(transactions: unknown[], extra = {}) {
  return JSON.stringify({
    version: "1.0",
    chainId: "31337",
    createdAt: 0,
    meta: { name: "Untrusted source", createdFromSafeAddress: safe.safe },
    transactions,
    ...extra,
  });
}
const file = builder([
  { to: target, value: "1", data: "0x" },
  { to: other, value: "0", data: "0x12345678" },
]);
const scope = { chainId: safe.chainId, safe: safe.safe };
function native(): BatchDraft {
  return changeBatchRows(initialBatchDraft(), [
    { id: 1, revision: 0, kind: "native", recipient: target, amount: "0.01" },
    { id: 2, revision: 0, kind: "native", recipient: other, amount: "0.02" },
  ]);
}
describe("tab-local mixed batch draft", () => {
  it("preserves the native batch's existing exact proposal and helper boundary", () => {
    expect(reviewBatchDraft(native(), safe, currency).proposal).toEqual(
      createNativeBatchProposal({
        chainId: safe.chainId,
        safe: safe.safe,
        nonce: safe.nonce,
        payments: [
          { to: target, value: "10000000000000000" },
          { to: other, value: "20000000000000000" },
        ],
      }).proposal,
    );
  });
  it("totals attached native amounts locally without requiring completed targets or ABI work", () => {
    const draft = native();
    const first = draft.rows[0];
    if (!first || first.kind !== "native") throw new Error("Missing native row");
    expect(
      batchDraftNativeTotal(
        replaceBatchRow(draft, { ...first, recipient: "" }, first.revision),
        currency,
      ),
    ).toBe("30000000000000000");
    expect(() => batchDraftNativeTotal(initialBatchDraft(), currency)).toThrow();
  });
  it("atomically imports exact bytes, source text and integer native value without taking a nonce", () => {
    const draft = importBatchFile(native(), file, "original\u202ejson", scope, currency);
    expect(draft.source).toMatchObject({
      text: file,
      fileName: "original\\u202ejson",
      edited: false,
      metadata: { checksum: "absent", name: "Untrusted source" },
    });
    const result = reviewBatchDraft(draft, safe, currency);
    expect(result.actions).toEqual([
      { to: target, value: "1", data: "0x", operation: 0 },
      { to: other, value: "0", data: "0x12345678", operation: 0 },
    ]);
    expect(result.proposal.transaction.nonce).toBe("7");
    expect(result.total).toBe("1");
    expect(draft.rows.map((row) => row.id)).toEqual([3, 4]);
  });
  it.each([
    "{",
    file.replace('"31337"', '"1"'),
    file.replace('"0x12345678"', '"0x123"'),
    file.replace('"1"', "1"),
    builder([{ to: target, value: "1", data: "0x" }]),
    file.replace('"Untrusted source"', '"Untrusted source","checksum":"0x' + "00".repeat(32) + '"'),
  ])("keeps all existing rows and provenance when refusing a file", (text) => {
    const draft = importBatchFile(native(), file, "original.json", scope, currency),
      before = structuredClone(draft);
    expect(() => importBatchFile(draft, text, "bad.json", scope, currency)).toThrow();
    expect(draft).toEqual(before);
  });
  it("retains the original independently checked checksum after edits", () => {
    // Public synthetic upstream checksum vector also checked independently in core.
    const text = JSON.stringify({
      version: "1.0",
      chainId: "1",
      createdAt: 123,
      meta: {
        name: "Original",
        createdFromSafeAddress: safe.safe,
        checksum: "0x19276a12c259d61b5313d155ba196e3c2bec2f32e330224982e725173d71ec02",
      },
      transactions: [
        { to: target, value: "1", data: "0x" },
        { to: safe.safe, value: "0", data: "0x12345678" },
      ],
    });
    const draft = importBatchFile(
      native(),
      text,
      "checksum.json",
      { ...scope, chainId: 1 },
      currency,
    );
    expect(draft.source?.metadata.checksum).toBe("valid");
    const edited = changeBatchRows(draft, [...draft.rows].reverse());
    expect(edited.source).toMatchObject({
      text,
      edited: true,
      metadata: {
        checksum: "valid",
        checksumValue: "0x19276a12c259d61b5313d155ba196e3c2bec2f32e330224982e725173d71ec02",
      },
    });
  });
  it("uses monotonically unique ids, preserves duplicate calls/order and marks original evidence edited", () => {
    const draft = importBatchFile(native(), file, "original.json", scope, currency),
      duplicate = duplicateBatchRow(draft, 3);
    expect(duplicate.rows.map((row) => row.id)).toEqual([3, 5, 4]);
    expect(duplicate.rows[0]).toEqual({ ...duplicate.rows[1], id: 3 });
    const reordered = changeBatchRows(duplicate, [...duplicate.rows].reverse());
    expect(reviewBatchDraft(reordered, safe, currency).actions.map((action) => action.to)).toEqual([
      other,
      target,
      target,
    ]);
    expect(reordered.source).toMatchObject({
      text: file,
      edited: true,
      metadata: { checksum: "absent" },
    });
    expect(reordered.revision).toBe(draft.revision + 2);
  });
  it("refuses late edits for a removed/replaced/revised row and retains the reviewed hash only until mutation", () => {
    const draft = native(),
      row = draft.rows[0];
    if (!row || row.kind !== "native") throw new Error("Missing row");
    const oldHash = reviewBatchDraft(draft, safe, currency).proposal.safeTxHash;
    const changed = replaceBatchRow(draft, { ...row, amount: "0.03" }, row.revision);
    expect(reviewBatchDraft(changed, safe, currency).proposal.safeTxHash).not.toBe(oldHash);
    expect(replaceBatchRow(changed, { ...row, amount: "99" }, row.revision)).toBe(changed);
    const imported = importBatchFile(changed, file, "new.json", scope, currency);
    expect(replaceBatchRow(imported, row, row.revision)).toBe(imported);
  });
  it("encodes token units from matching observation, preserves scalar/raw calls and refuses stale observations", () => {
    const snapshot = {
      ...scope,
      token: target as `0x${string}`,
      blockNumber: "123",
      blockHash: `0x${"12".repeat(32)}` as const,
      balance: "9999999",
      decimals: 6,
      symbol: "USDC",
    };
    const encoded = encodeScalarContractCall({ signature: "setValue(uint256)", values: ["9"] });
    const draft = changeBatchRows(initialBatchDraft(), [
      {
        id: 1,
        revision: 0,
        kind: "token",
        token: target,
        recipient: other,
        amount: "1.000001",
        snapshot,
      },
      { id: 2, revision: 0, kind: "raw", target: other, value: "0", data: encoded.data },
    ]);
    const checkedSafe = { ...safe, contractHash: `0x${"12".repeat(32)}`, nonceMatches: true };
    const result = reviewBatchDraft(draft, checkedSafe, currency);
    expect(result.proposal).toEqual(reviewBatchDraft(draft, safe, currency).proposal);
    expect(
      decodeFunctionData({ abi: erc20Abi, data: result.actions[0]?.data ?? "0x" }),
    ).toMatchObject({ functionName: "transfer", args: [other, 1000001n] });
    expect(result.actions[1]?.data).toBe(encoded.data);
    expect(() => reviewBatchDraft(draft, { ...safe, safe: other }, currency)).toThrow(
      "selected token",
    );
    const row = draft.rows[0];
    if (!row || row.kind !== "token") throw new Error("Missing row");
    expect(() =>
      reviewBatchDraft(replaceBatchRow(draft, { ...row, amount: "0.0000001" }, 0), safe, currency),
    ).toThrow("fractional digits");
  });
  it("keeps 2–8 rows, uint256 and aggregate byte limits at the canonical builder", () => {
    expect(() => changeBatchRows(native(), [newBatchRow(1)])).toThrow();
    expect(() =>
      changeBatchRows(
        native(),
        Array.from({ length: 9 }, (_, index) => newBatchRow(index)),
      ),
    ).toThrow();
    const draft = changeBatchRows(
      native(),
      Array.from({ length: 8 }, (_, index) => ({
        id: index + 1,
        revision: 0,
        kind: "raw" as const,
        target,
        value: "0",
        data: `0x${"ab".repeat(2048)}`,
      })),
    );
    expect(() => reviewBatchDraft(draft, safe, currency)).toThrow("16 KiB");
    expect(duplicateBatchRow(draft, 1)).toBe(draft);
  });
});
