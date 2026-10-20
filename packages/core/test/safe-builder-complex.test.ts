import { describe, expect, it } from "vitest";
import { decodeFunctionData, parseAbi } from "viem";
import { parseSafeBuilderJson } from "../src/safe-builder.js";

const safe = "0x1111111111111111111111111111111111111111";
const target = "0x2222222222222222222222222222222222222222";
const scope = { chainId: 1, safe };
function read(inputs: unknown[], values: Record<string, string>, data?: string) {
  return parseSafeBuilderJson(
    JSON.stringify({
      version: "1.0",
      chainId: "1",
      createdAt: 0,
      meta: { name: "Array import", createdFromSafeAddress: safe },
      transactions: [
        {
          to: target,
          value: "7",
          data,
          contractMethod: { name: "f", payable: true, inputs },
          contractInputsValues: values,
        },
      ],
    }),
    scope,
  );
}
const max = ((1n << 256n) - 1n).toString();
const inputs = [
  { name: "numbers", type: "uint256[]" },
  {
    name: "policy",
    type: "tuple",
    components: [
      { name: "who", type: "address" },
      { name: "enabled", type: "bool" },
    ],
  },
];
// Independently generated with pinned Foundry cast1.5.0 calldata
// f(uint256[],(address,bool)); no upstream source or runtime dependency vendored.
const oracle =
  "0xd33e025c00000000000000000000000000000000000000000000000000000000000000600000000000000000000000002222222222222222222222222222222222222222000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000020000000000001ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff";

describe("bounded complex Safe Builder values", () => {
  it("matches an independent array/tuple ABI oracle without Number rounding", () => {
    for (const policy of [`["${target}",true]`, `{"who":"${target}","enabled":true}`]) {
      const imported = read(inputs, { numbers: `[9007199254740993,${max}]`, policy });
      expect(imported.actions).toEqual([{ to: target, value: "7", data: oracle, operation: 0 }]);
      expect(
        read(inputs, { numbers: `["9007199254740993","${max}"]`, policy }, oracle).actions,
      ).toEqual(imported.actions);
      expect(() => read(inputs, { numbers: "[1]", policy }, oracle)).toThrow("conflicts");
    }
  });
  it("preserves single raw calls without padding or inventing another action", () => {
    const imported = parseSafeBuilderJson(
      JSON.stringify({
        version: "1.0",
        chainId: "1",
        createdAt: 0,
        meta: { name: "One" },
        transactions: [{ to: target, value: max, data: "0x12345678" }],
      }),
      scope,
    );
    expect(imported.actions).toEqual([
      { to: target, value: max, data: "0x12345678", operation: 0 },
    ]);
  });
  it("roundtrips fixed/dynamic arrays at integer width and cardinality boundaries", () => {
    let vectors = 0;
    for (const width of [8, 64, 256])
      for (const signed of [false, true])
        for (const length of [0, 1, 2, 64]) {
          const bound = 1n << BigInt(signed ? width - 1 : width);
          const values = Array.from({ length }, (_, index) =>
            (signed && index % 2 ? -bound : bound - 1n).toString(),
          );
          const type = `${signed ? "int" : "uint"}${width}[]`;
          const result = read([{ name: "n", type }], { n: `[${values.join(",")}]` });
          const data = result.actions[0]?.data;
          if (!data) throw new Error("Missing imported data");
          const decoded = decodeFunctionData({ abi: parseAbi([`function f(${type})`]), data }).args;
          expect(
            JSON.stringify(decoded, (_key, value: unknown) =>
              typeof value === "bigint"
                ? value.toString()
                : typeof value === "number"
                  ? value.toString()
                  : value,
            ),
          ).toBe(JSON.stringify([values]));
          vectors++;
        }
    expect(vectors).toBe(24);
    const result = read([{ name: "n", type: "uint8[2]" }], { n: "[0,255]" });
    const data = result.actions[0]?.data;
    if (!data) throw new Error("Missing fixed array");
    expect(decodeFunctionData({ abi: parseAbi(["function f(uint8[2])"]), data }).args).toEqual([
      [0, 255],
    ]);
  });
  it("supports bounded nested arrays, named tuple arrays and dynamic members", () => {
    const nested = read([{ name: "n", type: "uint[][2]" }], { n: "[[1,2],[]]" });
    const nestedData = nested.actions[0]?.data;
    if (!nestedData) throw new Error("Missing nested data");
    expect(
      decodeFunctionData({ abi: parseAbi(["function f(uint256[][2])"]), data: nestedData }).args,
    ).toEqual([[[1n, 2n], []]]);
    const tuple = read(
      [
        {
          name: "n",
          type: "tuple[]",
          components: [
            { name: "label", type: "string" },
            { name: "payload", type: "bytes" },
          ],
        },
      ],
      {
        n: JSON.stringify([
          { label: "é 🐈", payload: "0x00ff" },
          { label: "", payload: "0x" },
        ]),
      },
    );
    const data = tuple.actions[0]?.data;
    if (!data) throw new Error("Missing dynamic tuple data");
    expect(
      decodeFunctionData({ abi: parseAbi(["function f((string,bytes)[])"]), data }).args,
    ).toEqual([
      [
        ["é 🐈", "0x00ff"],
        ["", "0x"],
      ],
    ]);
  });
  it("keeps quoted text distinct from bare integer and hex literals", () => {
    const strings = [{ name: "n", type: "string[]" }];
    for (const n of ["[123]", "[0xff]"]) expect(() => read(strings, { n })).toThrow();
    expect(() => read([{ name: "n", type: "string[][]" }], { n: "[[123]]" })).toThrow();
    const literalText = read(strings, { n: '["123","0xff","true"]' }).actions[0]?.data;
    if (!literalText) throw new Error("Missing literal strings");
    expect(
      decodeFunctionData({ abi: parseAbi(["function f(string[])"]), data: literalText }).args,
    ).toEqual([["123", "0xff", "true"]]);
    const tuple = [{ name: "n", type: "tuple", components: [{ name: "label", type: "string" }] }];
    for (const n of ['{"label":123}', "[0xff]"]) expect(() => read(tuple, { n })).toThrow();
    const bytes = read([{ name: "n", type: "bytes[]" }], { n: "[0xff,0x]" }).actions[0]?.data;
    if (!bytes) throw new Error("Missing literal bytes");
    expect(
      decodeFunctionData({ abi: parseAbi(["function f(bytes[])"]), data: bytes }).args,
    ).toEqual([["0xff", "0x"]]);
    const addresses = read([{ name: "n", type: "address[]" }], {
      n: `[${target}]`,
    }).actions[0]?.data;
    if (!addresses) throw new Error("Missing literal address");
    expect(
      decodeFunctionData({ abi: parseAbi(["function f(address[])"]), data: addresses }).args,
    ).toEqual([[target]]);
  });
  it.each(["[1.0]", "[1e6]", "[null]", "[true]", '["01"]', "[-1]", "[256]", "[1,]"])(
    "refuses ambiguous/out-of-range uint8 array %s",
    (value) => {
      expect(() => read([{ name: "n", type: "uint8[]" }], { n: value })).toThrow();
    },
  );
  it("refuses excessive counts/shape/bytes and duplicate nested fields before encoding", () => {
    for (const type of ["uint256[65]", "uint256[64][64]", "uint256[][][][][]"])
      expect(() => read([{ name: "n", type }], { n: "[]" })).toThrow();
    expect(() =>
      read([{ name: "n", type: "uint256[]" }], {
        n: JSON.stringify(Array.from({ length: 65 }, () => "1")),
      }),
    ).toThrow();
    expect(() => read([{ name: "n", type: "uint8[2]" }], { n: "[1]" })).toThrow();
    const tuple = [{ name: "n", type: "tuple", components: [{ name: "x", type: "uint256" }] }];
    for (const value of ['{"x":"1","x":"2"}', '{"x":"1","extra":"2"}', '{"constructor":"1"}', "{}"])
      expect(() => read(tuple, { n: value })).toThrow();
    expect(() =>
      read([{ name: "n", type: "string[]" }], { n: JSON.stringify(["a".repeat(4096), "b"]) }),
    ).toThrow("dynamic");
    expect(() => read([{ name: "n", type: "tuple", components: [] }], { n: "[]" })).toThrow();
  });
});
