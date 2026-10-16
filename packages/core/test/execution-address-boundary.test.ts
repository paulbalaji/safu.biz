import { beforeEach, expect, it, vi } from "vitest";
import {
  formatTransactionReceipt,
  getAddress,
  isAddress,
  numberToHex,
  toEventSelector,
  zeroAddress,
  type RpcLog,
} from "viem";
import {
  assertSafeExecutionReceipt,
  createProposal,
  readSafeExecutionOutcome,
} from "../src/index.js";

vi.mock("viem", async (original) => {
  const actual = await original<typeof import("viem")>();
  return {
    ...actual,
    isAddress: vi.fn(actual.isAddress),
    getAddress: vi.fn(actual.getAddress),
  };
});

const safe = "0x52908400098527886E0F7030069857D2E4169EE7";
const transactionHash = numberToHex(17, { size: 32 });
const proposal = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    to: zeroAddress,
    value: "0",
    data: "0x",
    operation: 0,
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
    nonce: "7",
  },
});
const validLog = {
  address: safe,
  data: numberToHex(0, { size: 32 }),
  topics: [toEventSelector("ExecutionSuccess(bytes32,uint256)"), proposal.safeTxHash],
  removed: false,
  transactionHash,
  blockHash: numberToHex(1, { size: 32 }),
  blockNumber: "0x1",
  logIndex: "0x0",
  transactionIndex: "0x0",
} satisfies RpcLog;
function formattedReceipt(address: unknown, unrelated = false) {
  const log = { ...validLog, logIndex: "0x1" as const };
  Object.defineProperty(log, "address", { value: address });
  return formatTransactionReceipt({
    status: "0x1",
    transactionHash,
    logs: unrelated ? [validLog, log] : [log],
  });
}
beforeEach(() => {
  vi.mocked(isAddress).mockClear();
  vi.mocked(getAddress).mockClear();
});

it.each([safe.slice(0, -1), `${safe}9`, `0x${"a".repeat(1024 * 1024)}`, null, 42])(
  "refuses installed-formatter malformed emitters without address work (%#)",
  (input) => {
    const receipt = formattedReceipt(input, true);
    expect(receipt.logs[1]?.address).toBe(input);
    expect(readSafeExecutionOutcome(proposal, "1.5.0", receipt)).toEqual({
      status: "unverified",
      reason: "invalid_receipt",
    });
    expect(() => assertSafeExecutionReceipt(proposal, "1.5.0", receipt)).toThrow(
      `inspect ${transactionHash} before retrying`,
    );
    expect(vi.mocked(isAddress).mock.calls.some(([value]) => value === input)).toBe(false);
    expect(vi.mocked(getAddress).mock.calls.some(([value]) => value === input)).toBe(false);
  },
);

it.each([safe, safe.toLowerCase(), "0x52908400098527886e0F7030069857D2E4169EE7"])(
  "preserves existing receipt normalization for complete addresses (%#)",
  (input) => {
    const receipt = formattedReceipt(input);
    expect(readSafeExecutionOutcome(proposal, "1.5.0", receipt)).toEqual({ status: "included" });
    expect(() => assertSafeExecutionReceipt(proposal, "1.5.0", receipt)).not.toThrow();
    expect(getAddress).toHaveBeenCalledWith(input);
  },
);

it("checks the same emitter value it normalizes, preserving single-read behavior", () => {
  const receipt = formattedReceipt(safe);
  const log = receipt.logs[0];
  expect(log).toBeDefined();
  let reads = 0;
  Object.defineProperty(log, "address", { get: () => (++reads === 1 ? safe : `${safe}9`) });
  expect(readSafeExecutionOutcome(proposal, "1.5.0", receipt)).toEqual({ status: "included" });
  expect(reads).toBe(1);
});

it("retains invalid-receipt refusal when an emitter accessor itself fails", () => {
  const receipt = formattedReceipt(safe);
  const log = receipt.logs[0];
  expect(log).toBeDefined();
  Object.defineProperty(log, "address", {
    get: () => {
      throw new Error("Malformed receipt accessor");
    },
  });
  expect(readSafeExecutionOutcome(proposal, "1.5.0", receipt)).toEqual({
    status: "unverified",
    reason: "invalid_receipt",
  });
});
