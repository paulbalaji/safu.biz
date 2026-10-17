import { describe, expect, it } from "vitest";
import { encodeErrorResult, type Hex } from "viem";
import {
  interpretStandardRevert,
  MAX_STANDARD_REVERT_DATA_BYTES,
  MAX_STANDARD_REVERT_REASON_BYTES,
} from "../src/index.js";

const errorAbi = [
  { type: "error", name: "Error", inputs: [{ name: "message", type: "string" }] },
] as const;
const panicAbi = [
  { type: "error", name: "Panic", inputs: [{ name: "code", type: "uint256" }] },
] as const;
const customAbi = [
  { type: "error", name: "Denied", inputs: [{ name: "caller", type: "address" }] },
] as const;
const error = (message: string) =>
  encodeErrorResult({ abi: errorAbi, errorName: "Error", args: [message] });
const panic = (code: bigint) =>
  encodeErrorResult({ abi: panicAbi, errorName: "Panic", args: [code] });
const replaceWord = (value: Hex, index: number, word: string): Hex =>
  `0x${value.slice(2, 10 + index * 64)}${word.padStart(64, "0")}${value.slice(10 + (index + 1) * 64)}`;

describe("standard revert interpretation", () => {
  it("decodes independently ABI-encoded Error strings at the UTF-8 boundary", () => {
    expect(interpretStandardRevert(error("Transfer blocked"))).toEqual({
      kind: "error",
      message: "Transfer blocked",
    });
    expect(interpretStandardRevert(error(""))).toEqual({ kind: "error", message: "" });
    expect(
      interpretStandardRevert(error("uppercase bytes").toUpperCase().replace("0X", "0x")),
    ).toEqual({
      kind: "error",
      message: "uppercase bytes",
    });
    const boundary = "é".repeat(MAX_STANDARD_REVERT_REASON_BYTES / 2);
    expect(interpretStandardRevert(error(boundary))).toEqual({ kind: "error", message: boundary });
    expect(interpretStandardRevert(error(`${boundary}a`))).toEqual({ kind: "unknown" });
  });

  it("decodes exact panic codes without inventing an unknown description", () => {
    expect(interpretStandardRevert(panic(0x11n))).toEqual({
      kind: "panic",
      code: 0x11n,
      description: "Arithmetic overflow or underflow",
    });
    expect(interpretStandardRevert(panic(0x1234n))).toEqual({ kind: "panic", code: 0x1234n });
  });

  it("leaves custom, malformed and oversized data unknown", () => {
    const canonical = error("a");
    const malformed = [
      undefined,
      new Error("execution reverted: private provider text"),
      "execution reverted: private provider text",
      "0x",
      "0x08c379a0",
      "0x08c379a000",
      "0x4e487b71",
      replaceWord(canonical, 0, "40"),
      replaceWord(canonical, 1, "21"),
      `${canonical}00`,
      `${panic(0x11n)}00`,
      `${canonical.slice(0, -2)}01`,
      encodeErrorResult({
        abi: customAbi,
        errorName: "Denied",
        args: ["0x1111111111111111111111111111111111111111"],
      }),
      `0x${"00".repeat(MAX_STANDARD_REVERT_DATA_BYTES + 1)}`,
    ];
    for (const value of malformed)
      expect(interpretStandardRevert(value), String(value)).toEqual({ kind: "unknown" });
  });

  it("rejects invalid UTF-8 instead of replacement-decoding it", () => {
    const canonical = error("a");
    const invalid = `${canonical.slice(0, 138)}ff${canonical.slice(140)}` as Hex;
    expect(interpretStandardRevert(invalid)).toEqual({ kind: "unknown" });
  });
});
