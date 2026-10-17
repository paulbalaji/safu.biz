import { describe, expect, it } from "vitest";
import { getAddress, zeroAddress, type Address } from "viem";
import {
  createProposal,
  createSafeCancellationProposal,
  isSafeCancellationProposal,
  parseProposal,
  type SafeProposal,
  type SafeTransaction,
} from "../src/index.js";

const safe = getAddress("0x4444444444444444444444444444444444444444");
const recipient = getAddress("0x1111111111111111111111111111111111111111");
const alternate = getAddress("0x2222222222222222222222222222222222222222");

function target(nonce = "7"): SafeProposal {
  return createProposal({
    chainId: 31337,
    safe,
    transaction: {
      to: recipient,
      value: "42",
      data: "0xaabb",
      operation: 1,
      safeTxGas: "11",
      baseGas: "12",
      gasPrice: "13",
      gasToken: alternate,
      refundReceiver: recipient,
      nonce,
    },
  });
}

function validCancellation(overrides: Partial<SafeTransaction> = {}): SafeProposal {
  const transaction: SafeTransaction = {
    to: safe,
    value: "0",
    data: "0x",
    operation: 0,
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
    nonce: "7",
    ...overrides,
  };
  return createProposal({ chainId: 31337, safe, transaction });
}

describe("canonical Safe cancellation proposals", () => {
  it.each(["7", "11"])("constructs the official self-call fields at nonce %s", (nonce) => {
    const result = createSafeCancellationProposal(target(nonce));
    expect(result).toEqual({
      schemaVersion: "safu.proposal.v1",
      chainId: 31337,
      safe,
      transaction: {
        to: safe,
        value: "0",
        data: "0x",
        operation: 0,
        safeTxGas: "0",
        baseGas: "0",
        gasPrice: "0",
        gasToken: zeroAddress,
        refundReceiver: zeroAddress,
        nonce,
      },
      safeTxHash:
        nonce === "7"
          ? "0x628dec2e2611363bd568813e06577a7a7e83c9e7dd566372076653baf5a12933"
          : "0x7a1dd6d35e61e74a19fbf618d7ff193a87da894d7229f1de9409a4c5a45f2a91",
    });
    expect(isSafeCancellationProposal(result)).toBe(true);
  });

  it("roundtrips through canonical parsing without mutating the target", () => {
    const original = target();
    const input = Object.freeze({
      ...original,
      transaction: Object.freeze({ ...original.transaction }),
    });
    const before = structuredClone(input);
    const result = createSafeCancellationProposal(input);
    expect(input).toEqual(before);
    expect(parseProposal(JSON.parse(JSON.stringify(result)))).toEqual(result);
    expect(isSafeCancellationProposal(JSON.parse(JSON.stringify(result)))).toBe(true);
  });

  it("refuses a malformed target, a forged target hash, and an existing cancellation", () => {
    expect(() => createSafeCancellationProposal({})).toThrow();
    expect(() =>
      createSafeCancellationProposal({ ...target(), safeTxHash: `0x${"ff".repeat(32)}` }),
    ).toThrow(/hash/);
    expect(() => createSafeCancellationProposal(validCancellation())).toThrow(/already/);
  });

  it.each([
    ["recipient", { to: recipient }],
    ["value", { value: "1" }],
    ["data", { data: "0x00" }],
    ["delegatecall", { operation: 1 }],
    ["Safe transaction gas", { safeTxGas: "1" }],
    ["base gas", { baseGas: "1" }],
    ["gas price", { gasPrice: "1" }],
    ["gas token", { gasToken: alternate }],
    ["refund receiver", { refundReceiver: alternate }],
  ] satisfies ReadonlyArray<readonly [string, Partial<SafeTransaction>]>)(
    "does not classify a near miss in %s",
    (_name, override) => {
      expect(isSafeCancellationProposal(validCancellation(override))).toBe(false);
    },
  );

  it("returns false for malformed values and never trusts source evidence", () => {
    const ordinary = target();
    expect(isSafeCancellationProposal(ordinary)).toBe(false);
    expect(
      isSafeCancellationProposal({
        ...ordinary,
        source: { description: "On-chain rejection", isCancellation: true },
      }),
    ).toBe(false);
    expect(
      isSafeCancellationProposal({
        ...validCancellation(),
        safeTxHash: `0x${"00".repeat(32)}`,
        source: { description: "On-chain rejection" },
      }),
    ).toBe(false);
    for (const input of [null, [], {}, { transaction: null }]) {
      expect(isSafeCancellationProposal(input)).toBe(false);
    }
  });

  it("does not constrain valid cancellation nonces or domains", () => {
    const otherSafe: Address = getAddress("0x5555555555555555555555555555555555555555");
    const proposal = createProposal({
      chainId: 1,
      safe: otherSafe,
      transaction: { ...validCancellation().transaction, to: otherSafe, nonce: "999" },
    });
    expect(isSafeCancellationProposal(proposal)).toBe(true);
  });
});
