import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  decodeFunctionData,
  encodeFunctionData,
  keccak256,
  parseAbi,
  toFunctionSelector,
  type Hex,
} from "viem";
import {
  decodeFunctionCandidates,
  functionSignaturesSchema,
  type FunctionSignatures,
} from "./index.js";

vi.mock("viem", async (original) => {
  const actual = await original<typeof import("viem")>();
  return { ...actual, decodeFunctionData: vi.fn(actual.decodeFunctionData) };
});

const word = (n: bigint | number) => BigInt(n).toString(16).padStart(64, "0");
const address = "0x1111111111111111111111111111111111111111";
const transfer: Hex = `0xa9059cbb${word(BigInt(address))}${word(7)}`;
function packet(selector: string, signatures: string[], complete = true): FunctionSignatures {
  return {
    schemaVersion: "safu.function-signatures.v1",
    source: "4byte.directory",
    selector,
    retrievedAt: "2026-10-15T00:00:00.000Z",
    complete,
    signatures: signatures.map((signature, index) => ({
      signature,
      sourceRecordId: String(index + 1),
    })),
  };
}
function explain(signature: string, tail: string) {
  const selector = toFunctionSelector(signature);
  return decodeFunctionCandidates(`${selector}${tail}`, packet(selector, [signature]));
}
beforeEach(() => {
  vi.mocked(decodeFunctionData).mockClear();
});

describe("bounded unverified function candidates", () => {
  it("decodes the public claimRewards selector against independently laid-out full calldata", () => {
    // Public directory record 1187006, observed 2026-10-18. ABI words are laid out
    // explicitly so the consumer is not tested only against its own encoder.
    const data: Hex = `0x5d0b5205${word(BigInt(address))}${word(2)}${word(96)}${word(2)}1234${"00".repeat(30)}`;
    const evidence = packet("0x5d0b5205", ["claimRewards(address,address,bytes)"]);
    const decoded = decodeFunctionCandidates(data, evidence);
    expect(decoded.complete).toBe(true);
    expect(decoded.calldataHash).toBe(keccak256(data));
    expect(decoded.candidates[0]?.arguments.map(({ value }) => value)).toEqual([
      address,
      "0x0000000000000000000000000000000000000002",
      "0x1234",
    ]);
    expect(decoded.candidates).toHaveLength(1);
    expect(decodeFunctionCandidates(`${data}00`, evidence).candidates).toEqual([]);
    expect(decodeFunctionCandidates(data.slice(0, -2), evidence).candidates).toEqual([]);
    expect(decodeFunctionCandidates(data, { ...evidence, complete: false }).complete).toBe(false);
    expect(() => decodeFunctionCandidates(data, { ...evidence, selector: "0x12345678" })).toThrow();
  });

  it("preserves two real selector collisions which both fit the complete independent calldata", () => {
    const evidence = packet("0xa9059cbb", [
      "transfer(address,uint256)",
      "workMyDirefulOwner(uint256,uint256)",
    ]);
    const original = JSON.stringify(evidence);
    const result = decodeFunctionCandidates(transfer, evidence);
    expect(result).toMatchObject({
      selector: "0xa9059cbb",
      calldataHash: keccak256(transfer),
      complete: true,
      source: "4byte.directory",
      retrievedAt: evidence.retrievedAt,
    });
    expect(result.candidates.map((candidate) => candidate.signature)).toEqual(
      evidence.signatures.map((record) => record.signature),
    );
    expect(result.candidates[0]?.arguments.map((argument) => argument.value)).toEqual([
      address,
      "7",
    ]);
    expect(result.candidates[1]?.arguments.map((argument) => argument.value)).toEqual([
      BigInt(address).toString(),
      "7",
    ]);
    expect(JSON.stringify(evidence)).toBe(original);
    expect(
      decodeFunctionCandidates(transfer, {
        ...evidence,
        signatures: [...evidence.signatures].reverse(),
      })
        .candidates.map((x) => x.signature)
        .sort(),
    ).toEqual(result.candidates.map((x) => x.signature).sort());
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });
  it("deduplicates identical signatures without replacing the first source record", () => {
    const evidence = packet("0xa9059cbb", [
      "transfer(address,uint256)",
      "transfer(address,uint256)",
    ]);
    expect(decodeFunctionCandidates(transfer, evidence).candidates).toHaveLength(1);
    expect(decodeFunctionCandidates(transfer, evidence).candidates[0]?.sourceRecordId).toBe("1");
  });
  it("retains source truncation even when only one or no candidate survives", () => {
    for (const signatures of [["transfer(address,uint256)"], []])
      expect(
        decodeFunctionCandidates(transfer, packet("0xa9059cbb", signatures, false)).complete,
      ).toBe(false);
  });
  it("does not mistake the first32 examined records for full coverage", () => {
    const result = decodeFunctionCandidates(
      transfer,
      packet("0xa9059cbb", [
        "transfer(address,uint256)",
        ...Array.from({ length: 32 }, (_, i) => `wrong${i}(uint256)`),
      ]),
    );
    expect(result.candidates).toHaveLength(1);
    expect(result.complete).toBe(false);
    expect(result.issues.join(" ")).toContain("32");
  });
  it("rejects wrong-selector records before decoding and rejects a mismatched evidence envelope", () => {
    const result = decodeFunctionCandidates(
      transfer,
      packet("0xa9059cbb", ["approve(address,uint256)"]),
    );
    expect(result.candidates).toEqual([]);
    expect(result.complete).toBe(false);
    expect(decodeFunctionData).not.toHaveBeenCalled();
    expect(() => decodeFunctionCandidates(transfer, packet("0x095ea7b3", []))).toThrow(/selector/);
  });
  it.each(["0x", "0x1", "0xzz", `0x${"11".repeat(128 * 1024 + 1)}`])(
    "rejects malformed or oversized data",
    (data) => {
      expect(() => decodeFunctionCandidates(data, packet("0xa9059cbb", []))).toThrow();
    },
  );
  it("parses strict source packets and caps every external signature before ABI work", () => {
    const evidence = packet("0xa9059cbb", ["transfer(address,uint256)"]);
    for (const input of [
      { ...evidence, source: "verified" },
      { ...evidence, complete: "yes" },
      { ...evidence, extra: true },
      packet("0xa9059cbb", Array(101).fill("f()")),
      packet("0xa9059cbb", ["a".repeat(513)]),
    ])
      expect(() => functionSignaturesSchema.parse(input)).toThrow();
    expect(decodeFunctionData).not.toHaveBeenCalled();
  });
  it.each([
    "f(uint256[999])",
    "f(uint256[64][64])",
    "f((uint256[8],uint256[8])[8])",
    "f(uint256[][][][][])",
    "f(((((uint256)))))",
    "f(uint256[0])",
    "f(uint256[0001])",
    "f(mapping(address=>uint256))",
    "f(uint256) returns (string)",
    "f(uint)",
    "<script>()",
  ])("rejects hostile/unsupported type %s before viem", (signature) => {
    const result = decodeFunctionCandidates(transfer, packet("0xa9059cbb", [signature]));
    expect(result.candidates).toEqual([]);
    expect(result.complete).toBe(false);
    expect(decodeFunctionData).not.toHaveBeenCalled();
  });
  it("decodes independently encoded tuples, fixed arrays and dynamic arrays with relative offsets", () => {
    // f((uint256,bool),uint256[2],uint256[]) has a 5-word head; array length follows.
    const result = explain(
      "f((uint256,bool),uint256[2],uint256[])",
      [7, 1, 8, 9, 160, 2, 10, 11].map(word).join(""),
    );
    expect(result.candidates[0]?.arguments.map((argument) => argument.value)).toEqual([
      ["7", true],
      ["8", "9"],
      ["10", "11"],
    ]);
    const nested = explain("g(uint256[][])", [32, 2, 64, 160, 2, 3, 4, 1, 5].map(word).join(""));
    expect(nested.candidates[0]?.arguments[0]?.value).toEqual([["3", "4"], ["5"]]);
  });
  it("bounds dynamic counts, aliased expansion and string output before viem allocates", () => {
    const samples = [
      { signature: "f(uint256[])", tail: [32, 65].map(word).join("") },
      { signature: "f(uint256[])", tail: word(32) + "ff".repeat(32) },
      { signature: "f(bytes)", tail: [32, 8193].map(word).join("") + "00".repeat(8224) },
      { signature: "f(string)", tail: [32, 8192].map(word).join("") + "61".repeat(8192) },
      // Short overlapping encodings can imply64*64 values. Do not enter viem.
      {
        signature: "f(uint256[][])",
        tail: [32, 64, ...Array(64).fill(2048), 64, ...Array(64).fill(1)].map(word).join(""),
      },
    ];
    for (const { signature, tail } of samples) {
      expect(explain(signature, tail).candidates).toEqual([]);
      expect(decodeFunctionData).not.toHaveBeenCalled();
    }
  });
  it.each([
    [0, 0],
    [1, 0],
    [32, 2],
    [64, 1],
  ])("rejects malformed bytes offset/length %s/%s before viem", (offset, length) => {
    expect(explain("f(bytes)", [offset, length].map(word).join("")).candidates).toEqual([]);
    expect(decodeFunctionData).not.toHaveBeenCalled();
  });
  it("accepts empty dynamic arrays and the exact64-item array boundary", () => {
    expect(
      explain("f(uint256[])", [32, 0].map(word).join("")).candidates[0]?.arguments[0]?.value,
    ).toEqual([]);
    expect(
      explain(
        "f(uint256[])",
        [32, 64, ...Array.from({ length: 64 }, (_, i) => i)].map(word).join(""),
      ).candidates[0]?.arguments[0]?.value,
    ).toHaveLength(64);
  });
  it("accepts mixed tuple and array nesting at the shared depth-four boundary", () => {
    // Independent ABI words: two outer arrays, one tuple, one inner array.
    const result = explain("f((uint256[])[][])", [32, 1, 32, 1, 32, 32, 1, 7].map(word).join(""));
    expect(result.candidates).toHaveLength(1);
    expect(result.complete).toBe(true);
    expect(decodeFunctionData).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["f((uint256[][])[][])", [32, 1, 32, 1, 32, 32, 1, 32, 1, 7]],
    ["f((uint256[][][])[][][][])", [32, 1, 32, 1, 32, 1, 32, 1, 32, 32, 1, 32, 1, 32, 1, 7]],
  ])(
    "rejects mixed tuple and array nesting beyond the shared depth cap: %s",
    (signature, words) => {
      const result = explain(signature, words.map(word).join(""));
      expect(result.candidates).toEqual([]);
      expect(result.complete).toBe(false);
      expect(result.issues.join(" ")).toContain("Type complexity limit");
      expect(decodeFunctionData).not.toHaveBeenCalled();
    },
  );
  it("rejects trailing bytes, noncanonical bool/int padding and dynamic padding", () => {
    expect(
      decodeFunctionCandidates(`${transfer}00`, packet("0xa9059cbb", ["transfer(address,uint256)"]))
        .candidates,
    ).toEqual([]);
    expect(explain("f(bool)", word(2)).candidates).toEqual([]);
    expect(explain("f(uint8)", word(256)).candidates).toEqual([]);
    expect(explain("f(bytes)", [32, 1].map(word).join("") + "11".repeat(32)).candidates).toEqual(
      [],
    );
  });
  it("shares output budget across independently found same-type selector collisions", () => {
    // Found by a birthday search; neither name/selector is production-parser output.
    const selector = "0xaece23d9";
    const signatures = ["f60772(bytes)", "f84941(bytes)"];
    expect(signatures.map(toFunctionSelector)).toEqual([selector, selector]);
    const data = `${selector}${[32, 8192].map(word).join("")}${"11".repeat(8192)}`;
    const result = decodeFunctionCandidates(data, packet(selector, signatures));
    expect(result.candidates).toHaveLength(1);
    expect(result.complete).toBe(false);
    expect(result.issues.join(" ")).toContain("output limit");
    expect(decodeFunctionData).toHaveBeenCalledTimes(1);
  });
  it("shares examined-byte budget even when a long candidate ultimately fails its roundtrip", () => {
    const selector = "0xaece23d9";
    const data = `${selector}${[32, 0].map(word).join("")}${"00".repeat(128 * 1024 - 68)}`;
    const result = decodeFunctionCandidates(
      data,
      packet(selector, ["f60772(bytes)", "f84941(bytes)"]),
    );
    expect(result.candidates).toHaveLength(0);
    expect(result.complete).toBe(false);
    expect(result.issues.join(" ")).toContain("work limit");
    expect(decodeFunctionData).toHaveBeenCalledTimes(1);
  });
  it("checks generated signed integers, arrays, strings and tuple values against a separate encoding oracle", () => {
    const abi = parseAbi(["function generated((int256,bool),uint256[],string,bytes)"]);
    // Deterministic valid-domain generation; no new property-test dependency.
    for (let seed = 0; seed < 96; seed += 1) {
      const signed = seed % 2 ? -(1n << BigInt(seed + 32)) : (1n << BigInt(seed + 32)) - 1n;
      const array = Array.from({ length: seed % 17 }, (_, i) => BigInt(seed * i));
      const text = `${seed}: <untrusted> 🌱\n`;
      const raw: Hex = `0x${seed
        .toString(16)
        .padStart(2, "0")
        .repeat(seed % 25)}`;
      const data = encodeFunctionData({ abi, args: [[signed, seed % 3 === 0], array, text, raw] });
      const result = decodeFunctionCandidates(
        data,
        packet(toFunctionSelector(abi[0]), ["generated((int256,bool),uint256[],string,bytes)"]),
      );
      expect(result.candidates[0]?.arguments.map((argument) => argument.value)).toEqual([
        [signed.toString(), seed % 3 === 0],
        array.map(String),
        text,
        raw,
      ]);
      expect(result.complete).toBe(true);
    }
  });
  it("does no network work and never changes proposal/export objects", () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    try {
      const data = Object.freeze(packet("0xa9059cbb", ["transfer(address,uint256)"]));
      decodeFunctionCandidates(transfer, data);
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
