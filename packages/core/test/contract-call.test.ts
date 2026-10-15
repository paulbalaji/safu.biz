import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  decodeFunctionData,
  encodeFunctionData,
  getAddress,
  keccak256,
  parseAbi,
  toFunctionSelector,
  zeroAddress,
} from "viem";
import {
  contractAbiEvidenceSchema,
  normalizeContractAbi,
  type ContractAbiEvidence,
} from "../src/contract-abi.js";
import { contractCallFunctions, encodeContractCall } from "../src/contract-call.js";

vi.mock("viem", async (original) => {
  const actual = await original<typeof import("viem")>();
  return {
    ...actual,
    encodeFunctionData: vi.fn(actual.encodeFunctionData),
    decodeFunctionData: vi.fn(actual.decodeFunctionData),
  };
});

const target = "0x1111111111111111111111111111111111111111";
const spender = "0x2222222222222222222222222222222222222222";
const blockHash = `0x${"ab".repeat(32)}`;
const fn = (name: string, inputs: { type: string; name?: string; components?: unknown[] }[]) => ({
  type: "function",
  name,
  inputs,
});
function evidence(abi: unknown): ContractAbiEvidence {
  return contractAbiEvidenceSchema.parse({
    schemaVersion: "safu.contract-abi.v1",
    chainId: 1,
    address: target,
    blockNumber: "100",
    blockHash,
    runtimeCodeHash: blockHash,
    ...normalizeContractAbi(abi),
    source: {
      provider: "sourcify",
      matchId: "12",
      runtimeMatch: "exact_match",
      retrievedAt: "2026-10-15T00:00:00Z",
    },
  });
}
function single(type: string, name = "input") {
  return evidence([fn("f", [{ type, name }])]);
}
function input(signature: string, values: unknown[]) {
  return { chainId: 1, address: target, signature, values };
}
function encode(type: string, value: unknown) {
  return encodeContractCall(input(`f(${type})`, [value]), single(type));
}
const word = (value: bigint): string =>
  (value < 0n ? (1n << 256n) + value : value).toString(16).padStart(64, "0");
const widths = Array.from({ length: 32 }, (_, index) => (index + 1) * 8);

beforeEach(() => {
  vi.mocked(encodeFunctionData).mockClear();
  vi.mocked(decodeFunctionData).mockClear();
});

describe("bounded contract function choices", () => {
  it("keeps full overloads, indexed blank/repeated labels, and complex shapes visible", () => {
    const packet = evidence([
      fn("f", [{ type: "uint" }]),
      fn("f", [{ type: "bool", name: "enabled" }]),
      fn("array", [{ type: "uint8[]", name: "items" }]),
      fn("tuple", [{ type: "tuple", components: [{ type: "address" }], name: "item" }]),
      fn("labels", [
        { type: "bool", name: "same" },
        { type: "string", name: "same" },
      ]),
    ]);
    const choices = contractCallFunctions(packet);
    expect(choices).toHaveLength(5);
    expect(choices.find((choice) => choice.signature === "f(uint256)")).toMatchObject({
      supported: true,
      unsupportedReason: null,
      inputs: [{ index: 0, name: "", type: "uint256" }],
    });
    expect(
      choices.filter((choice) => !choice.supported).map((choice) => choice.unsupportedReason),
    ).toEqual(["complex_inputs", "complex_inputs"]);
    const selected = encodeContractCall(input("labels(bool,string)", [false, ""]), packet);
    expect(selected.arguments).toEqual([
      { index: 0, name: "same", type: "bool", value: false },
      { index: 1, name: "same", type: "string", value: "" },
    ]);
    expect(() => encodeContractCall(input("array(uint8[])", ["1"]), packet)).toThrow(
      /complex_inputs/,
    );
  });

  it("refuses real selector collisions between distinct signatures", () => {
    const packet = evidence([
      fn("transfer", [{ type: "address" }, { type: "uint256" }]),
      fn("workMyDirefulOwner", [{ type: "uint256" }, { type: "uint256" }]),
    ]);
    expect(
      contractCallFunctions(packet).map((choice) => [choice.selector, choice.unsupportedReason]),
    ).toEqual([
      ["0xa9059cbb", "selector_collision"],
      ["0xa9059cbb", "selector_collision"],
    ]);
    for (const signature of ["transfer(address,uint256)", "workMyDirefulOwner(uint256,uint256)"])
      expect(() => encodeContractCall(input(signature, [spender, "1"]), packet)).toThrow(
        /selector_collision/,
      );
    expect(encodeFunctionData).not.toHaveBeenCalled();
  });

  it("does not choose one conflicting label variant or poison an unrelated flat function", () => {
    const packet = evidence([
      fn("f", [{ type: "uint8", name: "amount" }]),
      fn("f", [{ type: "uint8", name: "identifier" }]),
      fn("ok", [{ type: "bool", name: "enabled" }]),
      fn("unsupported", [{ type: "mapping(address=>uint256)" }]),
    ]);
    expect(packet.complete).toBe(false);
    const choices = contractCallFunctions(packet);
    expect(choices).toHaveLength(2);
    expect(choices[0]).toMatchObject({
      signature: "f(uint8)",
      unsupportedReason: "conflicting_labels",
      supported: false,
      inputs: [{ index: 0, name: "", type: "uint8" }],
    });
    expect(() => encodeContractCall(input("f(uint8)", ["1"]), packet)).toThrow(
      /conflicting_labels/,
    );
    expect(encodeContractCall(input("ok(bool)", [true]), packet).arguments[0]?.value).toBe(true);
  });

  it("bounds the complete descriptor list and validates the evidence digest", () => {
    const packet = evidence(Array.from({ length: 64 }, (_, index) => fn(`f${index}`, [])));
    expect(contractCallFunctions(packet)).toHaveLength(64);
    expect(() =>
      contractCallFunctions({ ...packet, functions: [...packet.functions, packet.functions[0]] }),
    ).toThrow(/evidence/);
    expect(() => contractCallFunctions({ ...packet, abiDigest: `0x${"00".repeat(32)}` })).toThrow(
      /evidence/,
    );
    expect(encodeFunctionData).not.toHaveBeenCalled();
  });
});

describe("independent calldata and scalar domain oracles", () => {
  it("encodes the fixture's metadata update against its independent Solidity selector/layout", () => {
    const packet = evidence([
      fn("changeMetadata", [
        { type: "uint8", name: "nextDecimals" },
        { type: "string", name: "nextSymbol" },
      ]),
    ]);
    // GuidedTransferToken.sol's compiled method identifier is 1fa8235a. ABI words
    // below are hand-built: uint8(8), offset(64), length(4), UTF-8 NEXT + padding.
    const expected = `0x1fa8235a${word(8n)}${word(64n)}${word(4n)}${"4e455854".padEnd(64, "0")}`;
    const result = encodeContractCall(input("changeMetadata(uint8,string)", ["8", "NEXT"]), packet);
    expect(result.data).toBe(expected);
    expect((result.data.length - 2) / 2).toBe(132);
    expect(keccak256(result.data)).toBe(
      "0xd4bfd6e9eb76ea9765ad0eb90104969183919adb954ac0825ff359c36156acf4",
    );
    expect(result.arguments.map((argument) => argument.value)).toEqual(["8", "NEXT"]);
  });

  it("encodes approve as raw address/uint256 without assigning an ERC-20 or ERC-721 meaning", () => {
    const packet = evidence([
      fn("approve", [
        { type: "address", name: "spender" },
        { type: "uint256", name: "value" },
      ]),
    ]);
    const result = encodeContractCall(input("approve(address,uint256)", [spender, "123"]), packet);
    expect(result.data).toBe(`0x095ea7b3${word(BigInt(spender))}${word(123n)}`);
    expect((result.data.length - 2) / 2).toBe(68);
    expect(Object.keys(result).sort()).toEqual([
      "abiDigest",
      "address",
      "arguments",
      "chainId",
      "data",
      "evidence",
      "selector",
      "signature",
    ]);
  });

  it.each(widths)(
    "roundtrips the complete boundary partition for uint%i against ABI words",
    (width) => {
      const maximum = (1n << BigInt(width)) - 1n;
      for (const value of new Set([0n, 1n, maximum / 2n, maximum - 1n, maximum])) {
        const type = `uint${width}`;
        const result = encode(type, value.toString());
        expect(result.data).toBe(`${toFunctionSelector(`f(${type})`)}${word(value)}`);
        expect(result.arguments[0]?.value).toBe(value.toString());
      }
      expect(() => encode(`uint${width}`, (maximum + 1n).toString())).toThrow(/range/);
      expect(() => encode(`uint${width}`, "-1")).toThrow(/decimal/);
    },
  );

  it.each(widths)(
    "roundtrips the complete boundary partition for int%i against sign-extended ABI words",
    (width) => {
      const magnitude = 1n << BigInt(width - 1);
      for (const value of [-magnitude, -magnitude + 1n, -1n, 0n, 1n, magnitude - 1n]) {
        const type = `int${width}`;
        const result = encode(type, value.toString());
        expect(result.data).toBe(`${toFunctionSelector(`f(${type})`)}${word(value)}`);
        expect(result.arguments[0]?.value).toBe(value.toString());
      }
      for (const value of [-magnitude - 1n, magnitude])
        expect(() => encode(`int${width}`, value.toString())).toThrow(/range/);
    },
  );

  it.each(widths)("encodes and pads bytes%i using a manual byte oracle", (bits) => {
    const width = bits / 8;
    const payload = Array.from({ length: width }, (_, index) =>
      ((index * 73 + width) % 256).toString(16).padStart(2, "0"),
    ).join("");
    const result = encode(`bytes${width}`, `0x${payload.toUpperCase()}`);
    expect(result.data).toBe(`${toFunctionSelector(`f(bytes${width})`)}${payload.padEnd(64, "0")}`);
    expect(result.arguments[0]?.value).toBe(`0x${payload}`);
    expect(() => encode(`bytes${width}`, `0x${payload}00`)).toThrow(/bytes/);
    expect(() => encode(`bytes${width}`, `0x${payload.slice(2)}`)).toThrow(/bytes/);
  });

  it("normalizes checksummed address arguments, accepts zero parameters, and refuses bad checksum", () => {
    const lower = "0x52908400098527886e0f7030069857d2e4169ee7";
    const checksum = getAddress(lower);
    for (const value of [lower, checksum, zeroAddress]) {
      const result = encode("address", value);
      expect(result.arguments[0]?.value).toBe(getAddress(value));
      expect(result.data).toBe(`${toFunctionSelector("f(address)")}${word(BigInt(value))}`);
    }
    expect(() => encode("address", "0x52908400098527886e0F7030069857D2E4169EE7")).toThrow();
  });

  it("preserves exact Unicode, controls and whitespace and refuses UTF-16 replacement", () => {
    for (const value of ["", " ", "\n\u0000\u001b", " é中😀 ", "e\u0301", "\ufffd"]) {
      const result = encode("string", value);
      const decoded = decodeFunctionData({
        abi: parseAbi(["function f(string)"]),
        data: result.data,
      });
      expect(decoded.args?.[0]).toBe(value);
      expect(result.arguments[0]?.value).toBe(value);
      expect(JSON.parse(JSON.stringify(result)).arguments[0].value).toBe(value);
    }
    for (const value of ["\ud800", "\udfff", "a\ud800b", "\ud800\ud800", "😀\udfff"])
      expect(() => encode("string", value)).toThrow(/well-formed/);
  });
});

describe("refusal, resource and mutation boundaries", () => {
  it.each([
    "",
    "00",
    "01",
    "-0",
    "+1",
    "1 ",
    " 1",
    "1.0",
    "1e2",
    "0x1",
    "1_000",
    "１",
    "1\n",
    1,
    1n,
    NaN,
    Infinity,
    null,
    undefined,
  ])("refuses noncanonical integer input %s before ABI allocation", (value) => {
    expect(() => encode("int256", value)).toThrow();
    expect(encodeFunctionData).not.toHaveBeenCalled();
  });

  it.each(["true", "false", "0", "1", 0, 1, null, undefined])(
    "does not coerce bool %s",
    (value) => {
      expect(() => encode("bool", value)).toThrow();
      expect(encodeFunctionData).not.toHaveBeenCalled();
    },
  );

  it.each(["0", "0x0", "0xgg", "0X00", "0x00 ", "00", true])(
    "refuses malformed byte string %s",
    (value) => {
      expect(() => encode("bytes", value)).toThrow();
      expect(encodeFunctionData).not.toHaveBeenCalled();
    },
  );

  it("checks arity, scalar/string limits and strict keys before element walking or ABI work", () => {
    const tooMany = Array.from({ length: 17 }, () => "0");
    const getter = vi.fn(() => {
      throw new Error("element must not be visited");
    });
    Object.defineProperty(tooMany, 0, { get: getter });
    const packet = single("uint256");
    for (const values of [
      tooMany,
      ["1".repeat(1_000_000)],
      [],
      ["1", "2"],
      [["1"]],
      [{ value: "1" }],
    ])
      expect(() => encodeContractCall(input("f(uint256)", values), packet)).toThrow();
    expect(getter).not.toHaveBeenCalled();
    expect(() =>
      encodeContractCall({ ...input("f(uint256)", ["1"]), data: "0x" }, packet),
    ).toThrow();
    expect(() => encodeContractCall(input("x".repeat(513), ["1"]), packet)).toThrow();
    expect(encodeFunctionData).not.toHaveBeenCalled();
  });

  it("snapshots only the bounded positional values without trusting a custom iterator", () => {
    const values = ["8"];
    const iterator = vi.fn(() => {
      throw new Error("Untrusted iterator must not run");
    });
    Object.defineProperty(values, Symbol.iterator, { value: iterator });
    expect(encodeContractCall(input("f(uint8)", values), single("uint8")).arguments[0]?.value).toBe(
      "8",
    );
    expect(iterator).not.toHaveBeenCalled();
    const growing = ["8"];
    Object.defineProperty(growing, 0, {
      get: () => {
        growing.length = 1_000_000;
        return "8";
      },
    });
    expect(
      encodeContractCall(input("f(uint8)", growing), single("uint8")).arguments[0]?.value,
    ).toBe("8");
    let lengths = 0;
    const proxy = new Proxy(["8"], {
      get(array, key, receiver) {
        if (key === "length") return ++lengths === 1 ? 1 : 1_000_000;
        return Reflect.get(array, key, receiver);
      },
    });
    expect(encodeContractCall(input("f(uint8)", proxy), single("uint8")).arguments[0]?.value).toBe(
      "8",
    );
    expect(lengths).toBe(1);
  });

  it("bounds aggregate dynamic UTF-8 and bytes, not only each input, and resets each invocation", () => {
    const packet = evidence([fn("f", [{ type: "bytes" }, { type: "string" }])]);
    for (let repeat = 0; repeat < 2; repeat += 1) {
      const result = encodeContractCall(
        input("f(bytes,string)", [`0x${"ab".repeat(2048)}`, "😀".repeat(512)]),
        packet,
      );
      expect((result.data.length - 2) / 2).toBe(4228);
      expect(result.arguments[1]?.value).toBe("😀".repeat(512));
    }
    vi.mocked(encodeFunctionData).mockClear();
    for (const values of [
      [`0x${"ab".repeat(2049)}`, "😀".repeat(512)],
      ["0x", "😀".repeat(1025)],
      [`0x${"00".repeat(4097)}`, ""],
    ])
      expect(() => encodeContractCall(input("f(bytes,string)", values), packet)).toThrow(
        /limit|bounded/,
      );
    expect(encodeFunctionData).not.toHaveBeenCalled();
    expect(() => encode("uint256", "9".repeat(8194))).toThrow(/decimal/);
  });

  it("accepts all16 scalars within caps and preserves the shared decoder output budget", () => {
    const packet = evidence([
      fn(
        "f",
        Array.from({ length: 16 }, () => ({ type: "string" })),
      ),
    ]);
    const result = encodeContractCall(
      input(`f(${Array.from({ length: 16 }, () => "string").join(",")})`, [
        "a".repeat(4096),
        ...Array.from({ length: 15 }, () => ""),
      ]),
      packet,
    );
    expect((result.data.length - 2) / 2).toBe(5124);
    expect(result.arguments).toHaveLength(16);
    const labelled = evidence([
      fn(
        "f",
        Array.from({ length: 16 }, () => ({ type: "string", name: "n".repeat(64) })),
      ),
    ]);
    expect(() =>
      encodeContractCall(
        input(result.signature, ["\u0000".repeat(4096), ...Array.from({ length: 15 }, () => "")]),
        labelled,
      ),
    ).toThrow("These function inputs are too large to review in this form.");
  });

  it("checks chain/target/function/label digest association before encoding", () => {
    const packet = single("uint8");
    const good = input("f(uint8)", ["1"]);
    for (const changed of [
      { ...good, chainId: 2 },
      { ...good, address: spender },
      { ...good, signature: "f(uint256)" },
      { ...good, chainId: "1" },
    ])
      expect(() => encodeContractCall(changed, packet)).toThrow();
    for (const changed of [
      { ...packet, abiDigest: blockHash },
      { ...packet, functions: [{ signature: "f(uint8)", inputNames: ["relabeled"] }] },
      { ...packet, chainId: 2 },
      { ...packet, address: spender },
    ])
      expect(() => encodeContractCall(good, changed)).toThrow();
    expect(() =>
      encodeContractCall({ ...good, address: zeroAddress }, { ...packet, address: zeroAddress }),
    ).toThrow(/nonzero/);
    expect(encodeFunctionData).not.toHaveBeenCalled();
  });

  it("returns cloned normalized evidence/arguments without changing input or inferring mutability", () => {
    const rawAbi = [fn("f", [{ type: "uint8", name: "value" }])];
    const packet = evidence(rawAbi);
    const supplied = input("f(uint8)", ["8"]);
    const original = JSON.stringify({ packet, supplied });
    const result = encodeContractCall(supplied, packet);
    expect(JSON.stringify({ packet, supplied })).toBe(original);
    expect(result.evidence).not.toBe(packet);
    expect(result.evidence.functions).not.toBe(packet.functions);
    expect(result.abiDigest).toBe(packet.abiDigest);
    const changedMutability = evidence(
      rawAbi.map((entry) => ({ ...entry, stateMutability: "view", outputs: [{ type: "bool" }] })),
    );
    expect(encodeContractCall(supplied, changedMutability).data).toBe(result.data);
    const retained = result.evidence.functions[0];
    if (!retained) throw new Error("Missing fixture function");
    retained.inputNames[0] = "changed";
    expect(JSON.stringify({ packet, supplied })).toBe(original);
    expect(encodeContractCall(supplied, packet).arguments[0]?.name).toBe("value");
  });

  it("refuses a failed roundtrip instead of returning plausible calldata", () => {
    vi.mocked(decodeFunctionData).mockImplementationOnce(() => ({ functionName: "f", args: [9n] }));
    expect(() => encode("uint256", "8")).toThrow(/roundtrip/);
  });

  it("rejects oversized evidence before its element getters, including otherwise valid chosen calls", () => {
    const functions = Array.from({ length: 65 }, () => ({ signature: "f()", inputNames: [] }));
    const getter = vi.fn(() => {
      throw new Error("must not visit oversized evidence");
    });
    Object.defineProperty(functions, 0, { get: getter });
    expect(() => encodeContractCall(input("f()", []), { ...single("uint8"), functions })).toThrow(
      /evidence/,
    );
    expect(getter).not.toHaveBeenCalled();
    expect(encodeFunctionData).not.toHaveBeenCalled();
  });
});
