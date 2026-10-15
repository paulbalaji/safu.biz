import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  decodeFunctionData,
  encodeFunctionData,
  keccak256,
  parseAbi,
  stringToHex,
  toFunctionSelector,
  type Hex,
} from "viem";
import {
  contractAbiEvidenceSchema,
  decodeContractAbiCandidates,
  normalizeContractAbi,
  type ContractAbiEvidence,
} from "./contract-abi.js";

vi.mock("viem", async (original) => {
  const actual = await original<typeof import("viem")>();
  return { ...actual, decodeFunctionData: vi.fn(actual.decodeFunctionData) };
});
const address = "0x1111111111111111111111111111111111111111";
const hash = `0x${"ab".repeat(32)}`;
const source = {
  provider: "sourcify",
  matchId: "414342",
  runtimeMatch: "exact_match",
  verifiedAt: "2024-08-08T11:19:59Z",
  retrievedAt: "2026-10-15T00:00:00.000Z",
};
const word = (value: bigint | number) => BigInt(value).toString(16).padStart(64, "0");
const transfer: Hex = `0xa9059cbb${word(BigInt(address))}${word(7)}`;
const fn = (name: string, inputs: unknown[]) => ({ type: "function", name, inputs });
const transferAbi = [
  fn("transfer", [
    { type: "address", name: "recipient" },
    { type: "uint256", name: "amount" },
  ]),
];
function evidence(abi: unknown): ContractAbiEvidence {
  return contractAbiEvidenceSchema.parse({
    schemaVersion: "safu.contract-abi.v1",
    chainId: 1,
    address,
    blockNumber: "26200082",
    blockHash: hash,
    runtimeCodeHash: hash,
    ...normalizeContractAbi(abi),
    source,
  });
}
function decode(data: unknown, packet = evidence(transferAbi)) {
  return decodeContractAbiCandidates({ chainId: 1, address, data }, packet);
}
beforeEach(() => {
  vi.mocked(decodeFunctionData).mockClear();
});

describe("code-associated ABI normalization and evidence", () => {
  it("derives canonical aliases/tuples and root names without trusting unused source fields", () => {
    const input = [
      fn("route", [
        {
          type: "tuple[]",
          name: "steps",
          components: [
            { type: "uint", name: "ignored" },
            { type: "int[2]", name: "ignored" },
          ],
        },
      ]),
      { type: "event", name: "Ignored" },
    ];
    const normalized = normalizeContractAbi(input);
    expect(normalized.functions).toEqual([
      { signature: "route((uint256,int256[2])[])", inputNames: ["steps"] },
    ]);
    expect(normalized.complete).toBe(true);
    expect(normalized.abiDigest).toBe(
      keccak256(
        stringToHex(
          JSON.stringify([
            "safu.contract-abi.functions.v1",
            [["route((uint256,int256[2])[])", ["steps"]]],
          ]),
        ),
      ),
    );
    expect(decodeFunctionData).not.toHaveBeenCalled();
    const irrelevant = {
      type: "function",
      name: "f",
      inputs: [],
      outputs: [{ type: "evil[999999999]" }],
      internalType: "ignored",
      documentation: "https://untrusted.example",
    };
    expect(normalizeContractAbi([irrelevant])).toEqual(normalizeContractAbi([fn("f", [])]));
  });
  it("has an order-independent fixed digest but binds root label changes", () => {
    const other = fn("a", []);
    expect(normalizeContractAbi([...transferAbi, other])).toEqual(
      normalizeContractAbi([other, ...transferAbi]),
    );
    expect(
      normalizeContractAbi([
        fn("transfer", [
          { type: "address", name: "who" },
          { type: "uint256", name: "amount" },
        ]),
      ]).abiDigest,
    ).not.toBe(normalizeContractAbi(transferAbi).abiDigest);
    const packet = evidence(transferAbi);
    expect(() =>
      contractAbiEvidenceSchema.parse({
        ...packet,
        functions: [{ signature: "transfer(address,uint256)", inputNames: ["attacker", "amount"] }],
      }),
    ).toThrow(/evidence/);
  });
  it("retains conflicting labels and marks duplicates and malformed neighbors incomplete", () => {
    const packet = evidence([
      ...transferAbi,
      ...transferAbi,
      fn("transfer", [
        { type: "address", name: "beneficiary" },
        { type: "uint256", name: "quantity" },
      ]),
      fn("bad", [{ type: "mapping(address=>uint256)" }]),
    ]);
    expect(packet.functions).toHaveLength(2);
    expect(packet.complete).toBe(false);
    expect(packet.issues).toHaveLength(3);
    const result = decode(transfer, packet);
    expect(result.candidates.map((candidate) => candidate.arguments[0]?.name).sort()).toEqual([
      "beneficiary",
      "recipient",
    ]);
    expect(result.complete).toBe(false);
    expect(() =>
      contractAbiEvidenceSchema.parse({ ...packet, complete: true, issues: [] }),
    ).toThrow();
  });
  it.each([
    null,
    {},
    Array.from({ length: 129 }, () => ({ type: "event" })),
    Array.from({ length: 65 }, (_, n) => fn(`f${n}`, [])),
    [
      fn("f", [
        { type: "tuple", components: Array.from({ length: 1024 }, () => ({ type: "uint256" })) },
      ]),
    ],
  ])("rejects over-budget whole inputs before any viem decode", (input) => {
    expect(() => normalizeContractAbi(input)).toThrow();
    expect(decodeFunctionData).not.toHaveBeenCalled();
  });
  it("accepts the exact aggregate/entry/function/root-name boundaries", () => {
    const raw = Array.from({ length: 64 }, (_, n) =>
      fn(
        `f${n}`,
        Array.from({ length: 16 }, () => ({ type: "uint256" })),
      ),
    );
    const packet = evidence([...raw, ...Array.from({ length: 64 }, () => ({ type: "event" }))]);
    expect(packet.functions).toHaveLength(64);
    expect(packet.complete).toBe(true);
    expect(packet.functions[0]?.inputNames).toEqual(Array(16).fill(""));
    expect(
      normalizeContractAbi([fn("unicode", [{ type: "uint256", name: "é".repeat(32) }])]).complete,
    ).toBe(true);
    expect(
      normalizeContractAbi([
        fn(
          "f",
          Array.from({ length: 17 }, () => ({ type: "uint256" })),
        ),
      ]).complete,
    ).toBe(false);
    expect(decodeFunctionData).not.toHaveBeenCalled();
  });
  it("terminates cyclic input graphs and counts all functions before conversion", () => {
    const cyclic: { type: string; components: unknown[] } = { type: "tuple", components: [] };
    cyclic.components.push(cyclic);
    expect(() => normalizeContractAbi([fn("f", [cyclic])])).toThrow(/node limit/);
    const oversized = fn("f", [
      { type: "tuple", components: Array.from({ length: 1024 }, () => ({ type: "uint256" })) },
    ]);
    expect(() => normalizeContractAbi([...transferAbi, oversized])).toThrow(/node limit/);
    expect(decodeFunctionData).not.toHaveBeenCalled();
  });
  it.each([
    { type: "uint256[64][64]" },
    { type: "uint256[][][][][]" },
    { type: "uint256[0]" },
    { type: "tuple", components: [] },
    { type: "uint7" },
    { type: "uint256,address" },
    { type: "uint256) trailing" },
    { type: "bytes33" },
    { type: "function" },
    { type: "uint256", name: "\u202eamount" },
    { type: "uint256", name: "\namount" },
    { type: "uint256", name: "é".repeat(33) },
    { type: "uint256", name: "a".repeat(65) },
    { type: "a".repeat(513) },
  ])("skips hostile function while preserving a valid neighbor: %j", (parameter) => {
    const normalized = normalizeContractAbi([...transferAbi, fn("hostile", [parameter])]);
    expect(normalized.functions).toEqual(normalizeContractAbi(transferAbi).functions);
    expect(normalized.complete).toBe(false);
    expect(decodeFunctionData).not.toHaveBeenCalled();
  });
  it("enforces complete-tree depth at4 and refuses depth5 before decoding", () => {
    const nested = (depth: number): unknown =>
      depth === 0 ? { type: "uint256" } : { type: "tuple[]", components: [nested(depth - 1)] };
    expect(normalizeContractAbi([fn("f", [nested(2)])]).complete).toBe(true);
    expect(
      normalizeContractAbi([fn("f", [{ type: "tuple", components: [nested(2)] }])]).complete,
    ).toBe(false);
    expect(decodeFunctionData).not.toHaveBeenCalled();
  });
  it("clones evidence and normalization without mutating caller arrays", () => {
    const original = JSON.stringify(transferAbi);
    const normalized = normalizeContractAbi(transferAbi);
    normalized.functions[0]?.inputNames.push("local");
    expect(JSON.stringify(transferAbi)).toBe(original);
    const packet = evidence(transferAbi);
    const parsed = contractAbiEvidenceSchema.parse(packet);
    parsed.functions[0]?.inputNames.reverse();
    expect(packet.functions[0]?.inputNames).toEqual(["recipient", "amount"]);
  });
  it("parses strict source/runtime/block boundaries and refuses forged context/digest", () => {
    const packet = evidence(transferAbi);
    for (const changed of [
      { extra: true },
      { chainId: 0 },
      { blockNumber: "01" },
      { blockNumber: String(1n << 256n) },
      { abiDigest: `0x${"00".repeat(32)}` },
      { source: { ...source, provider: "4byte.directory" } },
      { source: { ...source, runtimeMatch: "creation_match" } },
      { source: { ...source, retrievedAt: "yesterday" } },
      { source: { ...source, verifiedAt: "2026-01-01" } },
      { source: { ...source, url: "https://untrusted.example" } },
      { functions: Array(65).fill(packet.functions[0]) },
      { functions: [{ signature: "f()", inputNames: Array(17).fill("") }] },
    ])
      expect(() => contractAbiEvidenceSchema.parse({ ...packet, ...changed })).toThrow();
    expect(() =>
      decodeContractAbiCandidates({ chainId: 10, address, data: transfer }, packet),
    ).toThrow(/chain and address/);
    expect(() =>
      decodeContractAbiCandidates(
        { chainId: 1, address: "0x2222222222222222222222222222222222222222", data: transfer },
        packet,
      ),
    ).toThrow(/chain and address/);
    expect(decodeFunctionData).not.toHaveBeenCalled();
  });
});

describe("named ABI interpretations are complete-encoding candidates, not authority", () => {
  it("decodes independent raw transfer words with exact names and original provenance", () => {
    const packet = evidence(transferAbi);
    const before = JSON.stringify(packet);
    const result = decode(transfer, packet);
    expect(result).toMatchObject({
      chainId: 1,
      address,
      blockNumber: packet.blockNumber,
      blockHash: hash,
      runtimeCodeHash: hash,
      abiDigest: packet.abiDigest,
      source,
      calldataHash: keccak256(transfer),
      complete: true,
    });
    expect(result.candidates).toEqual([
      {
        signature: "transfer(address,uint256)",
        arguments: [
          { name: "recipient", type: "address", value: address },
          { name: "amount", type: "uint256", value: "7" },
        ],
      },
    ]);
    expect(JSON.stringify(packet)).toBe(before);
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });
  it("keeps real selector collisions even if one looks like a familiar token function", () => {
    const packet = evidence([
      ...transferAbi,
      fn("workMyDirefulOwner", [
        { type: "uint256", name: "x" },
        { type: "uint256", name: "y" },
      ]),
    ]);
    const result = decode(transfer, packet);
    expect(result.candidates).toHaveLength(2);
    expect(result.candidates[1]?.arguments[0]?.value).toBe(BigInt(address).toString());
    expect(result.complete).toBe(true);
  });
  it("keeps an address-associated proxy admin ABI from inventing an implementation transfer", () => {
    const packet = evidence([
      fn("upgradeTo", [{ type: "address", name: "newImplementation" }]),
      fn("implementation", []),
    ]);
    expect(decode(transfer, packet).candidates).toEqual([]);
    expect(
      decode(transfer, { ...packet, source: { ...packet.source, runtimeMatch: "match" } }).source
        .runtimeMatch,
    ).toBe("match");
    expect(decode("0x", packet)).toMatchObject({ selector: null, candidates: [] });
  });
  it("never calls viem on an oversized dynamic count, invalid offset or output expansion", () => {
    const packet = evidence([fn("f", [{ type: "uint256[]", name: "values" }])]);
    const selector = toFunctionSelector("f(uint256[])");
    for (const tail of [
      word(32) + word(65),
      word(64) + word(0),
      word(33) + word(0),
      word(32) + "ff".repeat(32),
    ]) {
      expect(decode(`${selector}${tail}`, packet).candidates).toEqual([]);
      expect(decodeFunctionData).not.toHaveBeenCalled();
    }
    const bytesPacket = evidence([fn("g", [{ type: "bytes", name: "payload" }])]);
    expect(
      decode(
        `${toFunctionSelector("g(bytes)")}${word(32)}${word(8193)}${"00".repeat(8224)}`,
        bytesPacket,
      ).complete,
    ).toBe(false);
    expect(decodeFunctionData).not.toHaveBeenCalled();
  });
  it("requires exact full calldata re-encoding including no trailing bytes", () => {
    expect(decode(`${transfer}00`).candidates).toEqual([]);
    expect(decode(`${transfer.slice(0, -2)}`).candidates).toEqual([]);
  });
  it("bounds all matching label variants, decoded output, and cumulative work", () => {
    const variants = Array.from({ length: 33 }, (_, index) =>
      fn("f", [{ type: "uint256", name: `v${index}` }]),
    );
    const result = decode(`${toFunctionSelector("f(uint256)")}${word(7)}`, evidence(variants));
    expect(result.candidates).toHaveLength(32);
    expect(result.complete).toBe(false);
    expect(result.issues.join(" ")).toContain("32");
    const bytesVariants = Array.from({ length: 32 }, (_, index) =>
      fn("g", [{ type: "bytes", name: `payload${index}` }]),
    );
    const encoded = encodeFunctionData({
      abi: parseAbi(["function g(bytes)"]),
      functionName: "g",
      args: [`0x${"aa".repeat(8192)}`],
    });
    const expanded = decode(encoded, evidence(bytesVariants));
    expect(expanded.complete).toBe(false);
    expect(JSON.stringify(expanded).length).toBeLessThan(32 * 1024);
    expect(expanded.candidates.length).toBeLessThan(32);
  });
  it("roundtrips a generated finite integer/array domain against independently encoded ABI", () => {
    const abi = parseAbi([
      "function set(uint256 count, int256 delta, uint256[] values, bool enabled)",
    ]);
    const packet = evidence(abi);
    for (const count of [0n, 1n, (1n << 256n) - 1n])
      for (const delta of [-(1n << 255n), -1n, 0n, (1n << 255n) - 1n])
        for (const length of [0, 1, 64]) {
          const values = Array.from({ length }, (_, n) => BigInt(n));
          const data = encodeFunctionData({
            abi,
            functionName: "set",
            args: [count, delta, values, true],
          });
          const result = decode(data, packet);
          expect(result.complete).toBe(true);
          expect(result.candidates[0]?.arguments.map((argument) => argument.value)).toEqual([
            count.toString(),
            delta.toString(),
            values.map(String),
            true,
          ]);
        }
  });
  it("uses the same tuple-relative dynamic-span safeguards for ABI JSON", () => {
    const packet = evidence([
      fn("f", [
        { type: "tuple", name: "pair", components: [{ type: "uint256" }, { type: "string" }] },
      ]),
    ]);
    const data: Hex = `${toFunctionSelector("f((uint256,string))")}${word(32)}${word(7)}${word(64)}${word(3)}616263${"00".repeat(29)}`;
    expect(decode(data, packet).candidates[0]?.arguments).toEqual([
      { name: "pair", type: "(uint256,string)", value: ["7", "abc"] },
    ]);
    expect(decode(`${data.slice(0, -2)}01`, packet).candidates).toEqual([]);
  });
});
