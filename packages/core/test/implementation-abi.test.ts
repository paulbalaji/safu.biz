import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  decodeFunctionData,
  encodeFunctionData,
  getAddress,
  keccak256,
  parseAbi,
  zeroAddress,
  type Hex,
} from "viem";
import { normalizeContractAbi, contractAbiEvidenceSchema } from "../src/contract-abi.js";
import { encodeContractCall } from "../src/contract-call.js";
import {
  EIP1967_IMPLEMENTATION_SLOT,
  ERC1167_RUNTIME_PREFIX,
  ERC1167_RUNTIME_SUFFIX,
  decodeImplementationAbiCandidates,
  implementationAbiEvidenceSchema,
  implementationAddressFromErc1167Runtime,
  implementationAddressFromSlot,
} from "../src/implementation-abi.js";

vi.mock("viem", async (original) => {
  const actual = await original<typeof import("viem")>();
  return {
    ...actual,
    getAddress: vi.fn(actual.getAddress),
    decodeFunctionData: vi.fn(actual.decodeFunctionData),
  };
});

const target = "0x1111111111111111111111111111111111111111";
const implementation = "0x2222222222222222222222222222222222222222";
const recipient = "0x3333333333333333333333333333333333333333";
const blockHash = `0x${"ab".repeat(32)}`;
const word = (value: bigint) => value.toString(16).padStart(64, "0");
const transfer = [
  {
    type: "function",
    name: "transfer",
    inputs: [
      { type: "address", name: "recipient" },
      { type: "uint256", name: "amount" },
    ],
  },
];
function packet(abi: unknown = transfer) {
  return {
    schemaVersion: "safu.implementation-abi.v1",
    chainId: 1,
    target,
    targetRuntimeCodeHash: keccak256("0x6000"),
    blockNumber: "100",
    blockHash,
    slot: EIP1967_IMPLEMENTATION_SLOT,
    slotWord: `0x${"00".repeat(12)}${implementation.slice(2)}`,
    implementation,
    dispatch: "unverified",
    implementationAbi: contractAbiEvidenceSchema.parse({
      schemaVersion: "safu.contract-abi.v1",
      chainId: 1,
      address: implementation,
      blockNumber: "100",
      blockHash,
      runtimeCodeHash: keccak256("0x6001"),
      ...normalizeContractAbi(abi),
      source: {
        provider: "sourcify",
        matchId: "12",
        runtimeMatch: "exact_match",
        retrievedAt: "2026-10-16T00:00:00Z",
      },
    }),
  };
}
const cloneRuntime = (address: string): Hex =>
  `${ERC1167_RUNTIME_PREFIX}${address.slice(2).toLowerCase()}${ERC1167_RUNTIME_SUFFIX}`;
function clonePacket(abi: unknown = transfer) {
  const targetRuntimeCode = cloneRuntime(implementation);
  return {
    schemaVersion: "safu.erc1167-implementation-abi.v1",
    chainId: 1,
    target,
    targetRuntimeCode,
    targetRuntimeCodeHash: keccak256(targetRuntimeCode),
    blockNumber: "100",
    blockHash,
    implementation,
    dispatch: "erc1167-canonical",
    implementationAbi: packet(abi).implementationAbi,
  };
}
const context = (data: Hex = `0xa9059cbb${recipient.slice(2).padStart(64, "0")}${word(7n)}`) => ({
  chainId: 1,
  address: target,
  data,
});

beforeEach(() => {
  vi.mocked(getAddress).mockClear();
  vi.mocked(decodeFunctionData).mockClear();
});

describe("implementation-slot observations", () => {
  it("preserves the whole observation, derives its address, and clones normalized evidence", () => {
    const input = packet();
    input.slotWord = `0x${"Ff".repeat(12)}${implementation.slice(2)}`;
    input.blockHash = blockHash.toUpperCase().replace("0X", "0x");
    const parsed = implementationAbiEvidenceSchema.parse(input);
    if (parsed.schemaVersion !== "safu.implementation-abi.v1")
      throw new Error("Expected storage-slot evidence");
    expect(parsed.slotWord).toBe(input.slotWord.toLowerCase());
    expect(parsed.blockHash).toBe(blockHash);
    expect(parsed.implementation).toBe(implementation);
    expect(parsed.targetRuntimeCodeHash).not.toBe(parsed.implementationAbi.runtimeCodeHash);
    expect(implementationAddressFromSlot(input.slotWord)).toBe(implementation);
    input.implementationAbi.functions[0]?.inputNames.splice(0, 1, "changed");
    input.slotWord = "0x" + "00".repeat(32);
    expect(parsed.implementationAbi.functions[0]?.inputNames[0]).toBe("recipient");
    expect(parsed.slotWord).toBe(`0x${"ff".repeat(12)}${implementation.slice(2)}`);
  });

  it("accepts zero as an observation but refuses it as usable implementation evidence", () => {
    expect(implementationAddressFromSlot("0x" + "00".repeat(32))).toBe(zeroAddress);
    const input = packet();
    expect(() =>
      implementationAbiEvidenceSchema.parse({
        ...input,
        implementation: zeroAddress,
        slotWord: "0x" + "00".repeat(32),
      }),
    ).toThrow();
    expect(() =>
      implementationAbiEvidenceSchema.parse({ ...input, target: zeroAddress }),
    ).toThrow();
  });

  it.each([
    undefined,
    null,
    1,
    {},
    [],
    "",
    "0x",
    "0x" + "00".repeat(31),
    "0x" + "00".repeat(33),
    "0x" + "g0".repeat(32),
    "0X" + "00".repeat(32),
    "0x" + "00".repeat(1024 * 1024),
  ])("refuses malformed slot words before address normalization", (input) => {
    expect(() => implementationAddressFromSlot(input)).toThrow();
    expect(getAddress).not.toHaveBeenCalled();
  });

  it("derives generated low-160-bit addresses independently of all upper bits", () => {
    const lows = [
      0n,
      1n,
      1n << 159n,
      (1n << 160n) - 1n,
      ...Array.from({ length: 24 }, (_, index) => BigInt(index + 3) ** 11n),
    ];
    const highs = [0n, 1n, (1n << 96n) - 1n];
    for (const low of lows)
      for (const high of highs) {
        const raw = `0x${word((high << 160n) | low)}`;
        const address = implementationAddressFromSlot(raw);
        expect(BigInt(address)).toBe(low);
        expect(implementationAddressFromSlot(`0x${"00".repeat(12)}${address.slice(2)}`)).toBe(
          address,
        );
      }
  });

  it("normalizes valid checksum addresses while refusing wrong checksum and oversized targets", () => {
    const input = packet();
    const mixed = getAddress("0x52908400098527886e0f7030069857d2e4169ee7");
    expect(implementationAbiEvidenceSchema.parse({ ...input, target: mixed }).target).toBe(mixed);
    expect(() =>
      implementationAbiEvidenceSchema.parse({ ...input, target: mixed.replace("E", "e") }),
    ).toThrow();
    vi.mocked(getAddress).mockClear();
    expect(() =>
      decodeImplementationAbiCandidates(
        { ...context(), address: "0x" + "a".repeat(1024 * 1024) },
        input,
      ),
    ).toThrow();
    expect(getAddress).not.toHaveBeenCalled();
    expect(decodeFunctionData).not.toHaveBeenCalled();
  });
});

describe("canonical ERC-1167 runtime observations", () => {
  it("extracts the implementation from the public canonical runtime vector", () => {
    const runtime =
      "0x363d3d373d3d3d363d73e7b6dafe6e5e3d6f7fa3ed7624633e4518b1bc545af43d82803e903d91602b57fd5bf3";
    expect(implementationAddressFromErc1167Runtime(runtime)).toBe(
      "0xE7B6daFe6e5E3D6F7fA3eD7624633E4518B1bc54",
    );
  });

  it("roundtrips generated embedded addresses without inspecting unrelated bytes", () => {
    const values = [
      1n,
      1n << 159n,
      (1n << 160n) - 1n,
      ...Array.from({ length: 48 }, (_, index) => BigInt(index + 7) ** 13n),
    ];
    for (const value of values) {
      const expected = getAddress(`0x${value.toString(16).padStart(40, "0")}`);
      const runtime = cloneRuntime(expected);
      expect(implementationAddressFromErc1167Runtime(runtime)).toBe(expected);
      expect(
        implementationAddressFromErc1167Runtime(runtime.toUpperCase().replace("0X", "0x")),
      ).toBe(expected);
    }
  });

  it.each([
    undefined,
    null,
    1,
    {},
    [],
    "",
    "0x",
    cloneRuntime(implementation).slice(0, -2),
    `${cloneRuntime(implementation)}00`,
    `0x00${cloneRuntime(implementation).slice(2, -2)}`,
    `${cloneRuntime(implementation).slice(0, -2)}00`,
    `0x${"00".repeat(41)}${implementation.slice(2)}${ERC1167_RUNTIME_SUFFIX}`,
    `0x${"aa".repeat(1024 * 1024)}`,
  ])("refuses noncanonical runtime before address normalization", (runtime) => {
    vi.mocked(getAddress).mockClear();
    expect(() => implementationAddressFromErc1167Runtime(runtime)).toThrow();
    expect(getAddress).not.toHaveBeenCalled();
  });

  it("binds the whole runtime, embedded address, hash and nested source evidence", () => {
    const input = clonePacket();
    const parsed = implementationAbiEvidenceSchema.parse(input);
    if (parsed.schemaVersion !== "safu.erc1167-implementation-abi.v1")
      throw new Error("Expected canonical clone evidence");
    expect(parsed.targetRuntimeCode).toBe(cloneRuntime(implementation));
    expect(parsed.targetRuntimeCodeHash).toBe(keccak256(cloneRuntime(implementation)));
    for (const change of [
      { implementation: recipient },
      { targetRuntimeCodeHash: keccak256("0x00") },
      { target: implementation },
      { dispatch: "unverified" },
      { extra: true },
    ])
      expect(() => implementationAbiEvidenceSchema.parse({ ...input, ...change })).toThrow();
    expect(() =>
      implementationAbiEvidenceSchema.parse({
        ...input,
        implementationAbi: { ...input.implementationAbi, blockHash: keccak256("0x01") },
      }),
    ).toThrow();
  });

  it("decodes against implementation source while retaining the signed target", () => {
    const input = clonePacket();
    const result = decodeImplementationAbiCandidates(context(), input);
    expect(result.evidence.target).toBe(target);
    expect(result.evidence.implementation).toBe(implementation);
    expect(result.evidence.dispatch).toBe("erc1167-canonical");
    expect(result.decoded.address).toBe(implementation);
    expect(result.decoded.calldataHash).toBe(keccak256(context().data));
    expect(result.decoded.candidates[0]?.signature).toBe("transfer(address,uint256)");
  });
});

describe("strict one-hop evidence association", () => {
  it.each([undefined, null, 7, {}, "0x", "0x00", `0x${"gg".repeat(32)}`, `0x${"ab".repeat(33)}`])(
    "safeParse refuses malformed slot observations without throwing %j",
    (slotWord) => {
      const input = { ...packet(), slotWord };
      expect(() => implementationAbiEvidenceSchema.safeParse(input)).not.toThrow();
      expect(implementationAbiEvidenceSchema.safeParse(input).success).toBe(false);
      expect(decodeFunctionData).not.toHaveBeenCalled();
    },
  );

  it.each([
    { schemaVersion: "safu.contract-abi.v1" },
    { chainId: 0 },
    { chainId: 1.5 },
    { chainId: Number.MAX_SAFE_INTEGER + 1 },
    { dispatch: "verified" },
    { dispatch: undefined },
    { slot: "0x" + "00".repeat(32) },
    { slotWord: "0x" + word(3n) },
    { implementation: target },
    { target: implementation },
    { blockNumber: "01" },
    { blockNumber: "-1" },
    { blockNumber: (1n << 256n).toString() },
    { blockHash: "0xab" },
    { targetRuntimeCodeHash: "0xab" },
    { extra: "field" },
  ])("refuses inconsistent outer evidence %j", (change) => {
    const input = packet();
    vi.mocked(decodeFunctionData).mockClear();
    expect(() => decodeImplementationAbiCandidates(context(), { ...input, ...change })).toThrow();
    expect(decodeFunctionData).not.toHaveBeenCalled();
  });

  it.each([
    { chainId: 2 },
    { address: target },
    { blockNumber: "101" },
    { blockHash: `0x${"cd".repeat(32)}` },
    { abiDigest: `0x${"00".repeat(32)}` },
    { runtimeCodeHash: "0x" },
    { source: { provider: "other" } },
    { extra: true },
  ])("refuses inconsistent nested direct evidence %j", (change) => {
    const input = packet();
    expect(() =>
      decodeImplementationAbiCandidates(context(), {
        ...input,
        implementationAbi: { ...input.implementationAbi, ...change },
      }),
    ).toThrow();
    expect(decodeFunctionData).not.toHaveBeenCalled();
  });

  it("rejects wrappers in existing direct evidence and guided composition boundaries", () => {
    for (const input of [packet(), clonePacket()]) {
      expect(() => contractAbiEvidenceSchema.parse(input)).toThrow();
      expect(() =>
        encodeContractCall(
          {
            chainId: 1,
            address: target,
            signature: "transfer(address,uint256)",
            values: [recipient, "7"],
          },
          input,
        ),
      ).toThrow();
    }
  });

  it.each([null, undefined, false, "{}", [], {}])(
    "refuses unknown packet boundaries %j",
    (input) => {
      expect(() => implementationAbiEvidenceSchema.parse(input)).toThrow();
      expect(decodeFunctionData).not.toHaveBeenCalled();
    },
  );
});

describe("expected-target-bound conditional decoding", () => {
  it("decodes manual ERC20 calldata without relabelling the signed target or proving dispatch", () => {
    const input = packet();
    const before = JSON.stringify(input);
    const expectedContext = context();
    const result = decodeImplementationAbiCandidates(expectedContext, input);
    expect(result.evidence.target).toBe(target);
    expect(result.evidence.implementation).toBe(implementation);
    expect(result.evidence.dispatch).toBe("unverified");
    expect(result.decoded.address).toBe(implementation);
    expect(result.decoded.calldataHash).toBe(keccak256(expectedContext.data));
    expect(result.decoded.candidates).toEqual([
      {
        signature: "transfer(address,uint256)",
        arguments: [
          { name: "recipient", type: "address", value: recipient },
          { name: "amount", type: "uint256", value: "7" },
        ],
      },
    ]);
    expect(JSON.stringify(input)).toBe(before);
    expect(expectedContext).toEqual(context());
  });

  it.each([
    { chainId: 2 },
    { address: implementation },
    { address: zeroAddress },
    { extra: true },
    { data: "0x1" },
    { data: "0x" + "00".repeat(128 * 1024 + 1) },
  ])("refuses invalid expected contexts before decoding", (change) => {
    const input = packet();
    expect(() => decodeImplementationAbiCandidates({ ...context(), ...change }, input)).toThrow();
    expect(decodeFunctionData).not.toHaveBeenCalled();
  });

  it("retains real selector collisions and conflicting labels without selecting an interpretation", () => {
    const input = packet([
      ...transfer,
      {
        type: "function",
        name: "workMyDirefulOwner",
        inputs: [
          { type: "uint256", name: "first" },
          { type: "uint256", name: "second" },
        ],
      },
    ]);
    const result = decodeImplementationAbiCandidates(context(), input);
    expect(result.decoded.candidates.map((entry) => entry.signature)).toEqual([
      "transfer(address,uint256)",
      "workMyDirefulOwner(uint256,uint256)",
    ]);
    const labels = packet([
      ...transfer,
      {
        ...transfer[0],
        inputs: [
          { type: "address", name: "spender" },
          { type: "uint256", name: "tokenId" },
        ],
      },
    ]);
    const incomplete = decodeImplementationAbiCandidates(context(), labels);
    expect(incomplete.decoded.complete).toBe(false);
    expect(incomplete.decoded.candidates).toHaveLength(2);
    expect(incomplete.decoded.candidates.map((entry) => entry.arguments[1]?.name)).toEqual([
      "amount",
      "tokenId",
    ]);
  });

  it("preserves incomplete neighbours, unknown selectors and canonical-roundtrip refusal", () => {
    const input = packet([
      ...transfer,
      { type: "function", name: "unsupported", inputs: [{ type: "fixed128x18" }] },
    ]);
    expect(decodeImplementationAbiCandidates(context(), input).decoded.complete).toBe(false);
    const unknown = decodeImplementationAbiCandidates(context("0x12345678"), input);
    expect(unknown.decoded.candidates).toEqual([]);
    expect(unknown.decoded.calldataHash).toBe(keccak256("0x12345678"));
    const extraWord = decodeImplementationAbiCandidates(
      context(`${context().data}${word(0n)}`),
      input,
    );
    expect(extraWord.decoded.candidates).toEqual([]);
  });

  it("roundtrips generated fixed-width integer boundaries against independent viem ABI encoding", () => {
    for (const bits of Array.from({ length: 32 }, (_, index) => (index + 1) * 8)) {
      const abi = parseAbi([`function f(uint${bits} value)`]);
      const input = packet(abi);
      for (const value of [0n, 1n, (1n << BigInt(bits)) - 1n]) {
        const data = encodeFunctionData({ abi, functionName: "f", args: [value] });
        const result = decodeImplementationAbiCandidates(context(data), input);
        expect(result.decoded.candidates).toEqual([
          {
            signature: `f(uint${bits})`,
            arguments: [{ name: "value", type: `uint${bits}`, value: value.toString() }],
          },
        ]);
        expect(decodeFunctionData({ abi, data }).args).toEqual([
          bits <= 48 ? Number(value) : value,
        ]);
      }
    }
  });

  it("keeps the 32-candidate work cap without apparently unique or complete output", () => {
    const input = packet(
      Array.from({ length: 33 }, (_, index) => ({
        type: "function",
        name: "f",
        inputs: [{ type: "uint256", name: `label${index}` }],
      })),
    );
    const data = encodeFunctionData({
      abi: parseAbi(["function f(uint256)"]),
      functionName: "f",
      args: [7n],
    });
    const result = decodeImplementationAbiCandidates(context(data), input);
    expect(result.decoded.candidates).toHaveLength(32);
    expect(result.decoded.complete).toBe(false);
    expect(result.decoded.issues).toContain(
      "Only the first 32 matching ABI interpretations were examined.",
    );
  });

  it("keeps direct parser function/depth/name budgets before calldata decoding", () => {
    const input = packet();
    const cases = [
      { functions: Array(65).fill(input.implementationAbi.functions[0]) },
      { functions: [{ signature: "f(uint256[][][][][])", inputNames: ["value"] }] },
      { functions: [{ signature: "f(" + "uint256[]".repeat(1000) + ")", inputNames: ["value"] }] },
      { functions: [{ signature: "f(uint256)", inputNames: Array(17).fill("value") }] },
      { functions: [{ signature: "f(uint256)", inputNames: ["x".repeat(65)] }] },
    ];
    for (const change of cases)
      expect(() =>
        decodeImplementationAbiCandidates(context(), {
          ...input,
          implementationAbi: { ...input.implementationAbi, ...change },
        }),
      ).toThrow();
    expect(decodeFunctionData).not.toHaveBeenCalled();
  });
});
