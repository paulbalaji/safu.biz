import {
  decodeFunctionData,
  encodeFunctionData,
  keccak256,
  toFunctionSelector,
  type AbiFunction,
  type AbiParameter,
  type Hex,
} from "viem";
import { z } from "zod";
import { safeTransactionSchema } from "./index.js";

export const FUNCTION_SIGNATURE_LIMITS = Object.freeze({
  records: 100,
  candidates: 32,
  signatureBytes: 512,
  arguments: 16,
  typeNodes: 64,
  depth: 4,
  array: 64,
  values: 1024,
  outputBytes: 32 * 1024,
  dynamicBytes: 8192,
  examinedBytes: 256 * 1024,
});

export const functionSelectorSchema = z.string().regex(/^0x[0-9a-f]{8}$/);
export const functionSignaturesSchema = z.strictObject({
  schemaVersion: z.literal("safu.function-signatures.v1"),
  selector: functionSelectorSchema,
  source: z.literal("4byte.directory"),
  retrievedAt: z.iso.datetime(),
  complete: z.boolean(),
  signatures: z
    .array(
      z.strictObject({
        signature: z.string().min(1).max(FUNCTION_SIGNATURE_LIMITS.signatureBytes),
        sourceRecordId: z.string().regex(/^[0-9]{1,20}$/),
      }),
    )
    .max(FUNCTION_SIGNATURE_LIMITS.records),
});
export type FunctionSignatures = z.infer<typeof functionSignaturesSchema>;
export type FunctionArgumentValue = string | boolean | FunctionArgumentValue[];
export interface FunctionCandidate {
  signature: string;
  sourceRecordId: string;
  arguments: { type: string; value: FunctionArgumentValue }[];
}
export interface FunctionCandidates {
  selector: string;
  calldataHash: Hex;
  source: FunctionSignatures["source"];
  retrievedAt: string;
  complete: boolean;
  candidates: FunctionCandidate[];
  issues: string[];
}

type Shape = {
  type: string;
  abi: AbiParameter;
  size: number | undefined;
  leaves: number;
} & (
  | { kind: "atom" }
  | { kind: "tuple"; items: Shape[] }
  | { kind: "array"; item: Shape; length: number | undefined }
);

class CandidateLimit extends Error {}

// Only canonical function signatures, not ABI JSON, declarations or source text.
// Bound syntax and static array products before handing any type to viem.
function parseSignature(signature: string): { abi: AbiFunction; shapes: Shape[] } {
  if (
    signature.length > FUNCTION_SIGNATURE_LIMITS.signatureBytes ||
    !/^[\x20-\x7e]+$/.test(signature)
  )
    throw new Error("Invalid signature");
  const name = /^[A-Za-z_$][A-Za-z0-9_$]*(?=\()/.exec(signature)?.[0];
  if (!name) throw new Error("Invalid function name");
  let cursor = name.length;
  let nodes = 0;
  function sequence(depth: number): Shape[] {
    if (signature[cursor++] !== "(") throw new Error("Expected argument list");
    const items: Shape[] = [];
    if (signature[cursor] !== ")") {
      do {
        if (items.length >= FUNCTION_SIGNATURE_LIMITS.arguments)
          throw new CandidateLimit("Argument count limit");
        items.push(shape(depth));
        if (signature[cursor] !== ",") break;
        cursor += 1;
      } while (cursor < signature.length);
    }
    if (signature[cursor++] !== ")") throw new Error("Unterminated argument list");
    return items;
  }
  function shape(depth: number): Shape {
    nodes += 1;
    if (depth > FUNCTION_SIGNATURE_LIMITS.depth || nodes > FUNCTION_SIGNATURE_LIMITS.typeNodes)
      throw new CandidateLimit("Type complexity limit");
    let result: Shape;
    if (signature[cursor] === "(") {
      const items = sequence(depth + 1);
      if (!items.length) throw new Error("Empty tuple");
      const type = `(${items.map((item) => item.type).join(",")})`;
      result = {
        kind: "tuple",
        type,
        abi: { type: "tuple", components: items.map((item) => item.abi) },
        items,
        size: items.some((item) => item.size === undefined)
          ? undefined
          : items.reduce((sum, item) => sum + (item.size ?? 0), 0),
        leaves: items.reduce((sum, item) => sum + item.leaves, 0),
      };
    } else {
      const atom =
        /^(?:address|bool|string|bytes(?:[1-9]|[12][0-9]|3[0-2])?|u?int(?:8|16|24|32|40|48|56|64|72|80|88|96|104|112|120|128|136|144|152|160|168|176|184|192|200|208|216|224|232|240|248|256))(?=[,)]|\[)/.exec(
          signature.slice(cursor),
        )?.[0];
      if (!atom) throw new Error("Unsupported ABI type");
      cursor += atom.length;
      result = {
        kind: "atom",
        type: atom,
        abi: { type: atom },
        size: atom === "bytes" || atom === "string" ? undefined : 32,
        leaves: 1,
      };
    }
    let arrayDepth = depth;
    while (signature[cursor] === "[") {
      arrayDepth += 1;
      nodes += 1;
      if (
        arrayDepth > FUNCTION_SIGNATURE_LIMITS.depth ||
        nodes > FUNCTION_SIGNATURE_LIMITS.typeNodes
      )
        throw new CandidateLimit("Array nesting limit");
      const suffix = /^\[(?:([1-9][0-9]{0,2}))?\]/.exec(signature.slice(cursor));
      if (!suffix) throw new Error("Invalid array type");
      const length = suffix[1] === undefined ? undefined : Number(suffix[1]);
      const leaves: number = result.leaves * (length ?? 1);
      if (
        (length ?? 0) > FUNCTION_SIGNATURE_LIMITS.array ||
        leaves > FUNCTION_SIGNATURE_LIMITS.array
      )
        throw new CandidateLimit("Static array product limit");
      cursor += suffix[0].length;
      result = {
        kind: "array",
        type: `${result.type}${suffix[0]}`,
        abi: { ...result.abi, type: `${result.abi.type}${suffix[0]}` },
        item: result,
        length,
        size: length === undefined || result.size === undefined ? undefined : length * result.size,
        leaves,
      };
    }
    return result;
  }
  const shapes = sequence(0);
  if (cursor !== signature.length) throw new Error("Trailing signature text");
  // Array suffixes are parsed after their tuple contents. Check the complete
  // tree so outer arrays and nested tuple fields share one depth budget.
  function assertDepth(item: Shape, depth: number): void {
    if (depth > FUNCTION_SIGNATURE_LIMITS.depth) throw new CandidateLimit("Type complexity limit");
    if (item.kind === "array") assertDepth(item.item, depth + 1);
    else if (item.kind === "tuple") for (const child of item.items) assertDepth(child, depth + 1);
  }
  for (const item of shapes) assertDepth(item, 0);
  return {
    abi: {
      type: "function",
      name,
      stateMutability: "nonpayable",
      inputs: shapes.map((item) => item.abi),
      outputs: [],
    },
    shapes,
  };
}

interface Budget {
  values: number;
  output: number;
  examined: number;
}

// Validate every dynamic span, count and aggregate expansion before viem allocates
// arrays/strings. Offsets are relative to their enclosing tuple/array head.
function preflight(data: Hex, shapes: Shape[], budget: Budget) {
  const bytes = (data.length - 10) / 2;
  function span(offset: number, length: number) {
    if (!Number.isSafeInteger(offset) || offset < 0 || length < 0 || offset > bytes - length)
      throw new Error("Calldata span is invalid");
  }
  function word(offset: number): number {
    span(offset, 32);
    const rawWord = BigInt(`0x${data.slice(10 + offset * 2, 10 + offset * 2 + 64)}`);
    if (rawWord > BigInt(bytes)) throw new Error("Calldata offset or length is invalid");
    return Number(rawWord);
  }
  function output(length: number) {
    budget.output += length;
    if (budget.output > FUNCTION_SIGNATURE_LIMITS.outputBytes)
      throw new CandidateLimit("Decoded output limit");
  }
  function sequence(items: readonly Shape[], base: number) {
    const head = items.reduce((sum, item) => sum + (item.size ?? 32), 0);
    span(base, head);
    let offset = 0;
    for (const item of items) {
      if (item.size === undefined) {
        const pointer = word(base + offset);
        if (pointer % 32 !== 0 || pointer < head) throw new Error("Invalid dynamic offset");
        value(item, base + pointer);
      } else value(item, base + offset);
      offset += item.size ?? 32;
    }
  }
  function value(item: Shape, offset: number) {
    budget.values += 1;
    if (budget.values > FUNCTION_SIGNATURE_LIMITS.values)
      throw new CandidateLimit("Decoded value count limit");
    output(96);
    if (item.kind === "tuple") return sequence(item.items, offset);
    if (item.kind === "array") {
      const length = item.length ?? word(offset);
      if (length > FUNCTION_SIGNATURE_LIMITS.array) throw new CandidateLimit("Dynamic array limit");
      // Allocation is at most 64 references, after checking the untrusted count.
      return sequence(
        Array.from({ length }, () => item.item),
        offset + (item.length === undefined ? 32 : 0),
      );
    }
    if (item.size !== undefined) return span(offset, item.size);
    const length = word(offset);
    if (length > FUNCTION_SIGNATURE_LIMITS.dynamicBytes)
      throw new CandidateLimit("Dynamic argument byte limit");
    span(offset + 32, Math.ceil(length / 32) * 32);
    output(length * (item.type === "string" ? 6 : 2));
  }
  sequence(shapes, 0);
}

function displayValue(value: unknown): FunctionArgumentValue {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isSafeInteger(value)) return value.toString();
  if (Array.isArray(value)) return value.map((item: unknown) => displayValue(item));
  throw new Error("Unsupported decoded value");
}

export function decodeFunctionCandidates(
  dataInput: unknown,
  evidenceInput: unknown,
): FunctionCandidates {
  const data = safeTransactionSchema.shape.data.parse(dataInput);
  const evidence = functionSignaturesSchema.parse(evidenceInput);
  if (data.length < 10 || data.slice(0, 10) !== evidence.selector)
    throw new Error("Signature evidence does not match the calldata selector");
  const result: FunctionCandidates = {
    selector: evidence.selector,
    calldataHash: keccak256(data),
    source: evidence.source,
    retrievedAt: evidence.retrievedAt,
    complete: evidence.complete,
    candidates: [],
    issues: [],
  };
  const issue = (message: string) => {
    result.complete = false;
    if (!result.issues.includes(message)) result.issues.push(message);
  };
  const seen = new Set<string>();
  const budget: Budget = { values: 0, output: 0, examined: 0 };
  for (const record of evidence.signatures) {
    if (seen.has(record.signature)) continue;
    if (seen.size >= FUNCTION_SIGNATURE_LIMITS.candidates) {
      issue("Only the first 32 distinct signatures were examined.");
      break;
    }
    seen.add(record.signature);
    try {
      const { abi, shapes } = parseSignature(record.signature);
      if (toFunctionSelector(abi) !== evidence.selector) {
        issue("The directory returned a signature with a different selector.");
        continue;
      }
      budget.examined += data.length - 2;
      if (budget.examined > FUNCTION_SIGNATURE_LIMITS.examinedBytes)
        throw new CandidateLimit("Calldata work limit");
      budget.output += record.signature.length + 128;
      preflight(data, shapes, budget);
      const decoded = decodeFunctionData({ abi: [abi], data });
      if (encodeFunctionData({ abi: [abi], functionName: abi.name, args: decoded.args }) !== data)
        continue;
      const args = decoded.args ?? [];
      result.candidates.push({
        signature: record.signature,
        sourceRecordId: record.sourceRecordId,
        arguments: shapes.map((shape, index) => ({
          type: shape.type,
          value: displayValue(args[index]),
        })),
      });
    } catch (error) {
      if (error instanceof CandidateLimit)
        issue(`${error.message}; some interpretations were not examined.`);
      // Malformed/unsupported signatures or calldata do not make a unique match.
      else issue("Some directory signatures or calldata encodings could not be interpreted.");
    }
  }
  return result;
}
