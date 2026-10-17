import { describe, expect, it } from "vitest";
import { decodeFunctionData, encodeFunctionData, keccak256, parseAbi, zeroAddress } from "viem";
import {
  analyzeTransaction,
  createProposal,
  MAX_CALLDATA_BYTES,
  type SafeProposal,
} from "./index.js";

const safe = "0x1111111111111111111111111111111111111111";
const target = "0x2222222222222222222222222222222222222222";
const recipient = "0x3333333333333333333333333333333333333333";
const abi = parseAbi(["function transfer(address recipient, uint256 amount)"]);
const proposal = () =>
  createProposal({
    chainId: 1,
    safe,
    transaction: {
      to: target,
      value: "0",
      operation: 0,
      data: encodeFunctionData({ abi, functionName: "transfer", args: [recipient, 7n] }),
      nonce: "9",
      safeTxGas: "10",
      baseGas: "11",
      gasPrice: "12",
      gasToken: zeroAddress,
      refundReceiver: recipient,
    },
  });

function assertBound(input: SafeProposal) {
  const result = analyzeTransaction(input);
  expect(result.proposal).toEqual(input);
  expect(result.proposal).not.toBe(input);
  expect(result.explanation.transaction).toBe(result.proposal.transaction);
  for (const projection of [result.explanation, result.intents]) {
    expect(projection.chainId).toBe(input.chainId);
    expect(projection.safe).toBe(input.safe);
    expect(projection.safeTxHash).toBe(input.safeTxHash);
    expect(projection.calldataHash).toBe(keccak256(input.transaction.data));
  }
  expect(result.explanation.root.data).toBe(input.transaction.data);
  expect(result.intents.actions[0]?.data).toBe(input.transaction.data);
  return result;
}

describe("one canonical transaction analysis", () => {
  it("prevents deferred intents from being rebound by input or result mutation", () => {
    const input = proposal();
    const result = analyzeTransaction(input);
    input.transaction.data = "0x";
    expect(Reflect.set(result, "proposal", input)).toBe(false);
    expect(Reflect.set(result.proposal.transaction, "data", "0x")).toBe(false);
    expect(Reflect.set(result.explanation.root, "data", "0x")).toBe(false);
    expect(Reflect.set(result.explanation.root.candidates, "length", 0)).toBe(false);
    expect(Reflect.set(result.explanation.root.candidates[0]?.arguments ?? {}, "length", 0)).toBe(
      false,
    );
    const intents = result.intents;
    expect(intents.actions[0]?.kind).toBe("token_transfer");
    expect(result.intents).toBe(intents);
    expect(Reflect.set(intents.actions[0] ?? {}, "kind", "native_transfer")).toBe(false);
    expect(Reflect.set(intents.actions, "length", 0)).toBe(false);
    expect(JSON.parse(JSON.stringify(result)).intents).toEqual(intents);
  });

  it("binds both interpretations to every signed field and independently roundtrips the call", () => {
    const input = proposal();
    Object.freeze(input.transaction);
    Object.freeze(input);
    const before = JSON.stringify(input);
    const result = assertBound(input);
    const args = result.intents.actions[0]?.arguments;
    expect(result.intents.actions[0]?.kind).toBe("token_transfer");
    expect(args).toEqual([
      { name: "recipient", type: "address", value: recipient },
      { name: "amount", type: "uint256", value: "7" },
    ]);
    expect(decodeFunctionData({ abi, data: result.explanation.root.data })).toEqual({
      functionName: "transfer",
      args: [recipient, 7n],
    });
    expect(
      encodeFunctionData({
        abi,
        functionName: "transfer",
        args: [recipient, BigInt(String(args?.[1]?.value))],
      }),
    ).toBe(input.transaction.data);
    expect(JSON.stringify(input)).toBe(before);
    expect(JSON.parse(JSON.stringify(result)).proposal).toEqual(input);
  });

  it("rebinds fresh analyses and refuses every stale signed field before interpretation", () => {
    const input = proposal();
    const changes = {
      to: recipient,
      value: "1",
      data: "0x",
      operation: 1,
      nonce: "10",
      safeTxGas: "11",
      baseGas: "12",
      gasPrice: "13",
      gasToken: target,
      refundReceiver: target,
    };
    for (const [field, value] of Object.entries(changes)) {
      const transaction = { ...input.transaction, [field]: value };
      expect(() => analyzeTransaction({ ...input, transaction }), field).toThrow();
      assertBound(createProposal({ chainId: input.chainId, safe: input.safe, transaction }));
    }
    for (const context of [{ chainId: 8453 }, { safe: target }]) {
      expect(() => analyzeTransaction({ ...input, ...context })).toThrow();
      assertBound(
        createProposal({
          chainId: input.chainId,
          safe: input.safe,
          transaction: input.transaction,
          ...context,
        }),
      );
    }
    expect(() => analyzeTransaction({ ...input, safeTxHash: `0x${"ff".repeat(32)}` })).toThrow();
    expect(() => analyzeTransaction({ ...input, explanation: { title: "trusted" } })).toThrow();
  });

  it("normalizes canonical bytes and preserves maximum-byte and incomplete-node boundaries", () => {
    const input = proposal();
    const uppercase = {
      ...input,
      transaction: {
        ...input.transaction,
        data: `0x${input.transaction.data.slice(2).toUpperCase()}`,
      },
    };
    expect(analyzeTransaction(uppercase)).toEqual(analyzeTransaction(input));
    const unknown = createProposal({
      chainId: 1,
      safe,
      transaction: {
        ...input.transaction,
        data: `0xdeadbeef${"00".repeat(MAX_CALLDATA_BYTES - 4)}`,
      },
    });
    expect(assertBound(unknown).intents.unknownCalls).toBe(1);
    expect(() =>
      analyzeTransaction({
        ...unknown,
        transaction: { ...unknown.transaction, data: `${unknown.transaction.data}00` },
      }),
    ).toThrow();
    const word = (value: number) => value.toString(16).padStart(64, "0");
    // Independent public MultiSend wire layout: one operation byte, target, value, byte length.
    const packed = `00${target.slice(2)}${word(0)}${word(0)}`.repeat(128);
    const data = `0x8d80ff0a${word(32)}${word(packed.length / 2)}${packed.padEnd(Math.ceil(packed.length / 64) * 64, "0")}`;
    const batch = createProposal({
      chainId: 1,
      safe,
      transaction: { ...input.transaction, data, operation: 1 },
    });
    const result = assertBound(batch);
    expect(result.intents.actions).toHaveLength(128);
    expect(result.intents.structuralComplete).toBe(false);
    expect(result.explanation.root.status).toBe("incomplete");
  });
});
