import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import { MAX_CALLDATA_BYTES, createProposal } from "@safu/core";
import { zeroAddress, type Hex } from "viem";
import { retainedArchiveByteLength } from "../src/retained-import-bytes.js";

const scope = { chainId: 1, safe: "0x1111111111111111111111111111111111111111" } as const;
function proposal(data: Hex, nonce = 0) {
  return createProposal({
    ...scope,
    transaction: {
      to: zeroAddress,
      data,
      nonce: String(nonce),
      operation: 0,
      value: "0",
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
    },
  });
}

describe("retained archive JSON byte accounting", () => {
  it("matches independent Node UTF-8 accounting for generated hex and arbitrary Unicode elsewhere", () => {
    let seed = 0xc3517f9a;
    const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
    const strings = ["", '"\\\n\r\t\b\f', "é中💩", "\ud800", "\udfff", "\u2028\u2029"];
    const sizes = [0, 1, 2047, 2048, 2049, MAX_CALLDATA_BYTES];
    for (let index = 0; index < 80; index++) {
      const size = sizes[index] ?? next() % 4096;
      const data: Hex = `0x${Array.from({ length: size }, () =>
        (next() & 255).toString(16).padStart(2, "0"),
      ).join("")}`;
      const item = proposal(data, index);
      const text = strings[index % strings.length];
      if (text === undefined) throw new Error("Missing Unicode fixture");
      const state = {
        scope,
        captures: [],
        proposals: [item],
        [text]: {
          data: text,
          nested: [null, false, next(), text, { [text]: text }],
          clonedTransaction: { ...item.transaction, data: text },
        },
      };
      const expected = Buffer.byteLength(JSON.stringify(state), "utf8");
      expect(retainedArchiveByteLength(state, [item])).toBe(expected);
      expect(retainedArchiveByteLength(state, [])).toBe(expected);
      // Matching fields, hash and data do not grant a different object identity.
      expect(retainedArchiveByteLength(state, [structuredClone(item)])).toBe(expected);
    }
  });

  it("counts every occurrence of a validated identity and keeps raw changed data native", () => {
    const original = proposal(`0x${"ab".repeat(MAX_CALLDATA_BYTES)}`);
    for (const raw of ["0xa\n", "0xa\r", "0xa\u2028", "0xAB", "中💩", "\ud800"]) {
      const state = {
        scope,
        captures: [],
        proposals: [original, { ...original, transaction: { ...original.transaction, data: raw } }],
        alias: { ...original, transaction: original.transaction },
      };
      // Raw values are intentionally not admitted to the validated identity set.
      const expected = Buffer.byteLength(JSON.stringify(state));
      expect(retainedArchiveByteLength(state, [original])).toBe(expected);
    }
  });

  it("preserves native serialization refusal and never retains a whitelist between calls", () => {
    const original = proposal("0xabcdef");
    const state = { scope, captures: [], proposals: [original] };
    expect(retainedArchiveByteLength(state, [original])).toBe(
      Buffer.byteLength(JSON.stringify(state)),
    );
    const changed = {
      ...state,
      proposals: [{ ...original, transaction: { ...original.transaction, data: "💩" } }],
    };
    expect(retainedArchiveByteLength(changed, [])).toBe(Buffer.byteLength(JSON.stringify(changed)));
    expect(() => retainedArchiveByteLength({ ...state, unsupported: 1n }, [original])).toThrow();
    const circular = { ...state, cycle: {} };
    circular.cycle = circular;
    expect(() => retainedArchiveByteLength(circular, [original])).toThrow();
  });
});
