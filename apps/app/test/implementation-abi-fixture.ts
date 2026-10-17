import { contractAbiEvidenceSchema, createProposal, normalizeContractAbi } from "@safu/core";
import {
  EIP1967_IMPLEMENTATION_SLOT,
  ERC1167_RUNTIME_PREFIX,
  ERC1167_RUNTIME_SUFFIX,
  eip1967ImplementationAbiEvidenceSchema,
  erc1167ImplementationAbiEvidenceSchema,
} from "@safu/core/implementation-abi";
import { encodeFunctionData, keccak256, parseAbi, zeroAddress, type Hex } from "viem";
export const safe = "0x1111111111111111111111111111111111111111";
export const otherSafe = "0x2222222222222222222222222222222222222222";
export const target = "0x3333333333333333333333333333333333333333";
export const otherTarget = "0x4444444444444444444444444444444444444444";
export const implementation = "0x5555555555555555555555555555555555555555";
export const owner = "0x6666666666666666666666666666666666666666";
export const hostileLabel = "<img src=x onerror=alert(1)>";
export const calldata = encodeFunctionData({
  abi: parseAbi(["function setRecipient(address,uint256)"]),
  args: [owner, 7n],
});
const ordinary = [
  {
    type: "function",
    name: "setRecipient",
    inputs: [
      { name: hostileLabel, type: "address" },
      { name: "quantity", type: "uint256" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
];
const collision = [
  {
    type: "function",
    name: "transfer",
    inputs: [
      { name: "recipient", type: "address" },
      { name: "quantity", type: "uint256" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "workMyDirefulOwner",
    inputs: [
      { name: "first", type: "uint256" },
      { name: "second", type: "uint256" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
];
export type Variant = "ordinary" | "collision" | "empty" | "incomplete" | "long";
export const longValue = `${"a".repeat(180)}\u202e4321\n${"b".repeat(180)}`;
export const longCalldata = encodeFunctionData({
  abi: parseAbi(["function store(string)"]),
  args: [longValue],
});
export function directPacket(chainId = 1, address = target, variant: Variant = "ordinary") {
  const abi =
    variant === "collision"
      ? collision
      : variant === "empty"
        ? []
        : variant === "incomplete"
          ? [
              ...ordinary,
              {
                type: "function",
                name: "bad",
                inputs: [{ name: "x", type: "fixed128x18" }],
                outputs: [],
              },
            ]
          : variant === "long"
            ? [
                {
                  type: "function",
                  name: "store",
                  inputs: [{ name: "text", type: "string" }],
                  outputs: [],
                  stateMutability: "nonpayable",
                },
              ]
            : ordinary;
  return contractAbiEvidenceSchema.parse({
    ...normalizeContractAbi(abi),
    schemaVersion: "safu.contract-abi.v1",
    chainId,
    address,
    blockNumber: "123",
    blockHash: `0x${"ab".repeat(32)}`,
    runtimeCodeHash: `0x${"cd".repeat(32)}`,
    source: {
      provider: "sourcify",
      matchId: "123",
      runtimeMatch: "exact_match",
      retrievedAt: "2026-10-16T12:00:00Z",
    },
  });
}
export function implementationPacket(chainId = 1, address = target, variant: Variant = "ordinary") {
  return eip1967ImplementationAbiEvidenceSchema.parse({
    schemaVersion: "safu.implementation-abi.v1",
    chainId,
    target: address,
    targetRuntimeCodeHash: `0x${"ef".repeat(32)}`,
    blockNumber: "123",
    blockHash: `0x${"ab".repeat(32)}`,
    slot: EIP1967_IMPLEMENTATION_SLOT,
    slotWord: `0x${"12".repeat(12)}${implementation.slice(2)}`,
    implementation,
    dispatch: "unverified",
    implementationAbi: directPacket(chainId, implementation, variant),
  });
}
export function cloneImplementationPacket(
  chainId = 1,
  address = target,
  variant: Variant = "ordinary",
) {
  const targetRuntimeCode: Hex = `${ERC1167_RUNTIME_PREFIX}${implementation.slice(2).toLowerCase()}${ERC1167_RUNTIME_SUFFIX}`;
  return erc1167ImplementationAbiEvidenceSchema.parse({
    schemaVersion: "safu.erc1167-implementation-abi.v1",
    chainId,
    target: address,
    targetRuntimeCode,
    targetRuntimeCodeHash: keccak256(targetRuntimeCode),
    blockNumber: "123",
    blockHash: `0x${"ab".repeat(32)}`,
    implementation,
    dispatch: "erc1167-canonical",
    implementationAbi: directPacket(chainId, implementation, variant),
  });
}
export function make(
  data: Hex = calldata,
  operation: 0 | 1 = 0,
  to = target,
  chainId = 1,
  account = safe,
) {
  return createProposal({
    chainId,
    safe: account,
    transaction: {
      to,
      data,
      operation,
      value: "19",
      safeTxGas: "17",
      baseGas: "23",
      gasPrice: "29",
      gasToken: owner,
      refundReceiver: otherTarget,
      nonce: "7",
    },
  });
}
export const zero = zeroAddress;
