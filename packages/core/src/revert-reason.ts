import { concatHex, decodeAbiParameters, encodeAbiParameters, hexToBytes, type Hex } from "viem";

declare const TextDecoder: new (
  label?: string,
  options?: { fatal?: boolean; ignoreBOM?: boolean },
) => { decode(input: Uint8Array): string };

export const MAX_STANDARD_REVERT_DATA_BYTES = 8192;
export const MAX_STANDARD_REVERT_REASON_BYTES = 512;

const ERROR_SELECTOR = "0x08c379a0";
const PANIC_SELECTOR = "0x4e487b71";
const stringParameter = [{ type: "string" }] as const;
const bytesParameter = [{ type: "bytes" }] as const;
const uint256Parameter = [{ type: "uint256" }] as const;
const utf8Decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const panicDescriptions = new Map<bigint, string>([
  [0x00n, "Generic compiler panic"],
  [0x01n, "Failed assertion"],
  [0x11n, "Arithmetic overflow or underflow"],
  [0x12n, "Division or modulo by zero"],
  [0x21n, "Invalid enum conversion"],
  [0x22n, "Invalid storage byte-array encoding"],
  [0x31n, "Pop from an empty array"],
  [0x32n, "Array index out of bounds"],
  [0x41n, "Excessive memory allocation"],
  [0x51n, "Call to an uninitialized internal function"],
]);

export type StandardRevertReason =
  | { kind: "error"; message: string }
  | { kind: "panic"; code: bigint; description?: string }
  | { kind: "unknown" };

const unknown = (): StandardRevertReason => ({ kind: "unknown" });

/**
 * Interpret only exact canonical Solidity Error(string) and Panic(uint256) bytes.
 * The original bytes remain the evidence; this bounded result is display metadata.
 */
export function interpretStandardRevert(input: unknown): StandardRevertReason {
  if (
    typeof input !== "string" ||
    input.length < 10 ||
    input.length > 2 + MAX_STANDARD_REVERT_DATA_BYTES * 2 ||
    !/^0x(?:[0-9a-fA-F]{2})+$/.test(input)
  )
    return unknown();
  const data = `0x${input.slice(2).toLowerCase()}` as Hex;
  const selector = data.slice(0, 10);
  const payload = `0x${data.slice(10)}` as Hex;
  try {
    if (selector === ERROR_SELECTOR) {
      // bytes and string have the same ABI wire shape. Decode bytes first so
      // TextDecoder can preserve a legitimate leading U+FEFF instead of treating
      // it as a transport BOM.
      const [encodedMessage] = decodeAbiParameters(bytesParameter, payload);
      const messageBytes = hexToBytes(encodedMessage);
      if (messageBytes.length > MAX_STANDARD_REVERT_REASON_BYTES) return unknown();
      const message = utf8Decoder.decode(messageBytes);
      if (concatHex([ERROR_SELECTOR, encodeAbiParameters(stringParameter, [message])]) !== data)
        return unknown();
      return { kind: "error", message };
    }
    if (selector === PANIC_SELECTOR) {
      const [code] = decodeAbiParameters(uint256Parameter, payload);
      if (concatHex([PANIC_SELECTOR, encodeAbiParameters(uint256Parameter, [code])]) !== data)
        return unknown();
      const description = panicDescriptions.get(code);
      return description === undefined
        ? { kind: "panic", code }
        : { kind: "panic", code, description };
    }
  } catch {
    // Invalid offsets, lengths, padding and UTF-8 remain uninterpreted.
  }
  return unknown();
}
