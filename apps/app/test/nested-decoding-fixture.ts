import { createProposal, type SafeProposal } from "@safu/core";
import { zeroAddress, type Address, type Hex } from "viem";

export const nestedSafe = "0x1111111111111111111111111111111111111111";
export const nestedTarget = "0x2222222222222222222222222222222222222222";
const word = (value: bigint | number) => BigInt(value).toString(16).padStart(64, "0");
/** Independent public packed layout: operation1 + target20 + value32 + length32 + data. */
export function packedNestedCall(data: Hex, to: Address = nestedTarget, operation = 0, value = 0n) {
  return `${operation.toString(16).padStart(2, "0")}${to.slice(2)}${word(value)}${word((data.length - 2) / 2)}${data.slice(2)}`;
}
export function packedNestedBatch(entries: string[]): Hex {
  const packed = entries.join("");
  return `0x8d80ff0a${word(32)}${word(packed.length / 2)}${packed.padEnd(Math.ceil(packed.length / 64) * 64, "0")}`;
}
export function nestedProposal(entries: string[], nonce = "7"): SafeProposal {
  return createProposal({
    chainId: 1,
    safe: nestedSafe,
    transaction: {
      to: "0x3333333333333333333333333333333333333333",
      data: packedNestedBatch(entries),
      value: "0",
      operation: 1,
      nonce,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
    },
  });
}
