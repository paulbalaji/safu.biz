import { keccak256, stringToHex, toFunctionSelector, type Hex } from "viem";
import { z } from "zod";
import { safeTransactionSchema } from "./index.js";
import {
  CandidateLimit,
  decodeCanonicalFunction,
  FUNCTION_SIGNATURE_LIMITS,
  parseSignature,
  type Budget,
  type FunctionArgumentValue,
  type Shape,
} from "./bounded-function.js";

export const CONTRACT_ABI_LIMITS = Object.freeze({
  entries: 128,
  functions: 64,
  inputNodes: 1024,
  nameBytes: 64,
  ...FUNCTION_SIGNATURE_LIMITS,
});

const issueSchema = z.enum([
  "Some ABI functions were malformed or unsupported.",
  "Duplicate ABI functions were omitted.",
  "The ABI supplies conflicting labels for the same function.",
]);
const nameSchema = z
  .string()
  .max(64)
  .refine(
    (value) =>
      value.length <= 64 && !/\p{C}/u.test(value) && stringToHex(value).length <= 2 + 64 * 2,
    "Invalid ABI argument label",
  );
const functionSchema = z.strictObject({
  signature: z.string().min(1).max(FUNCTION_SIGNATURE_LIMITS.signatureBytes),
  inputNames: z.array(nameSchema).max(FUNCTION_SIGNATURE_LIMITS.arguments),
});
type NormalizedFunction = z.infer<typeof functionSchema>;
export interface NormalizedContractAbi {
  functions: NormalizedFunction[];
  abiDigest: Hex;
  complete: boolean;
  issues: string[];
}
const hashSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/)
  .transform((value): Hex => `0x${value.slice(2).toLowerCase()}`);
const timestampSchema = z.string().max(40).pipe(z.iso.datetime());
const evidenceShape = z.strictObject({
  schemaVersion: z.literal("safu.contract-abi.v1"),
  chainId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  address: z.lazy(() => safeTransactionSchema.shape.to),
  blockNumber: z.lazy(() => safeTransactionSchema.shape.nonce),
  blockHash: hashSchema,
  runtimeCodeHash: hashSchema,
  abiDigest: hashSchema,
  functions: z.array(functionSchema).max(CONTRACT_ABI_LIMITS.functions),
  complete: z.boolean(),
  issues: z.array(issueSchema).max(3),
  source: z.strictObject({
    provider: z.literal("sourcify"),
    matchId: z.string().regex(/^[0-9]{1,20}$/),
    runtimeMatch: z.enum(["exact_match", "match"]),
    verifiedAt: timestampSchema.optional(),
    retrievedAt: timestampSchema,
  }),
});

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function projection(functions: readonly NormalizedFunction[]): string {
  // Fixed, versioned digest projection. Outputs, component names and source text
  // are not decode evidence and are deliberately absent.
  return JSON.stringify([
    "safu.contract-abi.functions.v1",
    functions.map((entry) => [entry.signature, entry.inputNames]),
  ]);
}
function ordered(functions: readonly NormalizedFunction[]): NormalizedFunction[] {
  return [...functions].sort((a, b) => {
    const left = JSON.stringify([a.signature, a.inputNames]);
    const right = JSON.stringify([b.signature, b.inputNames]);
    return left < right ? -1 : left > right ? 1 : 0;
  });
}
function digest(functions: readonly NormalizedFunction[]): Hex {
  return keccak256(stringToHex(projection(functions)));
}
function countShapes(shapes: readonly Shape[]): number {
  return shapes.reduce(
    (sum, shape) =>
      sum +
      (shape.kind === "array" ? 0 : 1) +
      (shape.kind === "tuple"
        ? countShapes(shape.items)
        : shape.kind === "array"
          ? countShapes([shape.item])
          : 0),
    0,
  );
}

// An array's max() does not stop Zod from parsing all its elements. Check the
// complete shallow envelope before allowing its bounded normalized parse.
export const contractAbiEvidenceSchema = z.unknown().transform((input, ctx) => {
  try {
    if (
      !object(input) ||
      !Array.isArray(input.functions) ||
      input.functions.length > CONTRACT_ABI_LIMITS.functions
    )
      throw new Error("Invalid ABI evidence function count");
    for (const entry of input.functions)
      if (
        !object(entry) ||
        !Array.isArray(entry.inputNames) ||
        entry.inputNames.length > FUNCTION_SIGNATURE_LIMITS.arguments
      )
        throw new Error("Invalid ABI evidence argument count");
    if (!Array.isArray(input.issues) || input.issues.length > 3)
      throw new Error("Invalid ABI evidence issues");
    const evidence = evidenceShape.parse(input);
    let nodes = 0;
    const seen = new Set<string>();
    const signatures = new Set<string>();
    let conflict = false;
    for (const entry of evidence.functions) {
      const parsed = parseSignature(entry.signature);
      if (parsed.abi.name.length > CONTRACT_ABI_LIMITS.nameBytes)
        throw new Error("Invalid ABI evidence function name");
      nodes += countShapes(parsed.shapes);
      if (
        nodes > CONTRACT_ABI_LIMITS.inputNodes ||
        entry.inputNames.length !== parsed.shapes.length
      )
        throw new Error("Invalid ABI evidence input shape");
      const key = JSON.stringify([entry.signature, entry.inputNames]);
      if (seen.has(key)) throw new Error("Duplicate ABI evidence function");
      seen.add(key);
      if (signatures.has(entry.signature)) conflict = true;
      signatures.add(entry.signature);
    }
    if ((evidence.issues.length > 0 || conflict) && evidence.complete)
      throw new Error("Incomplete ABI evidence cannot claim completeness");
    if (
      projection(ordered(evidence.functions)) !== projection(evidence.functions) ||
      digest(evidence.functions) !== evidence.abiDigest
    )
      throw new Error("ABI evidence digest or ordering does not match its functions");
    return evidence;
  } catch {
    ctx.addIssue({ code: "custom", message: "Invalid or inconsistent contract ABI evidence" });
    return z.NEVER;
  }
});
export type ContractAbiEvidence = z.infer<typeof contractAbiEvidenceSchema>;

// Inspect all input/component nodes, with a bounded iterative stack, before any
// recursive conversion or viem call. Cycles exhaust this same finite node bound.
function preflightAbi(input: unknown): unknown[] {
  if (!Array.isArray(input) || input.length > CONTRACT_ABI_LIMITS.entries)
    throw new Error("Contract ABI entry limit exceeded or invalid ABI array");
  let functions = 0;
  let nodes = 0;
  for (const entry of input) {
    if (!object(entry) || entry.type !== "function") continue;
    if (++functions > CONTRACT_ABI_LIMITS.functions)
      throw new Error("Contract ABI function limit exceeded");
    if (!Array.isArray(entry.inputs)) continue;
    const pending: unknown[] = [];
    function append(items: unknown[]) {
      if (nodes + pending.length + items.length > CONTRACT_ABI_LIMITS.inputNodes)
        throw new Error("Contract ABI input node limit exceeded");
      pending.push(...items);
    }
    append(entry.inputs);
    while (pending.length) {
      const item = pending.pop();
      nodes += 1;
      if (object(item) && Array.isArray(item.components)) append(item.components);
    }
  }
  return input;
}
function label(input: unknown): string {
  return input === undefined ? "" : nameSchema.parse(input);
}
function parameterType(input: unknown, depth: number): string {
  if (
    depth > FUNCTION_SIGNATURE_LIMITS.depth ||
    !object(input) ||
    typeof input.type !== "string" ||
    input.type.length > FUNCTION_SIGNATURE_LIMITS.signatureBytes
  )
    throw new Error("Invalid ABI parameter");
  const tuple = /^tuple((?:\[(?:[1-9][0-9]{0,2})?\])*)$/.exec(input.type);
  if (!tuple) {
    if (
      !/^(?:address|bool|string|bytes(?:[1-9]|[12][0-9]|3[0-2])?|u?int(?:8|16|24|32|40|48|56|64|72|80|88|96|104|112|120|128|136|144|152|160|168|176|184|192|200|208|216|224|232|240|248|256)?)(?:\[(?:[1-9][0-9]{0,2})?\])*$/.test(
        input.type,
      )
    )
      throw new Error("Unsupported ABI parameter type");
    return input.type.replace(/^(u?int)(?=\[|$)/, "$1256");
  }
  if (
    !Array.isArray(input.components) ||
    input.components.length < 1 ||
    input.components.length > FUNCTION_SIGNATURE_LIMITS.arguments
  )
    throw new Error("Invalid ABI tuple");
  let body = "";
  for (const child of input.components) {
    const type = parameterType(child, depth + 1);
    if (body.length + type.length + 1 > FUNCTION_SIGNATURE_LIMITS.signatureBytes)
      throw new Error("ABI signature limit exceeded");
    body += `${body ? "," : ""}${type}`;
  }
  return `(${body})${tuple[1]}`;
}

export function normalizeContractAbi(rawAbi: unknown): NormalizedContractAbi {
  const entries = preflightAbi(rawAbi);
  const functions: NormalizedFunction[] = [];
  const issues = new Set<string>();
  const seen = new Set<string>();
  const signatures = new Set<string>();
  for (const entry of entries) {
    if (
      object(entry) &&
      typeof entry.type === "string" &&
      ["constructor", "event", "error", "fallback", "receive"].includes(entry.type)
    )
      continue;
    try {
      if (
        !object(entry) ||
        entry.type !== "function" ||
        typeof entry.name !== "string" ||
        entry.name.length > CONTRACT_ABI_LIMITS.nameBytes ||
        !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(entry.name) ||
        !Array.isArray(entry.inputs) ||
        entry.inputs.length > FUNCTION_SIGNATURE_LIMITS.arguments
      )
        throw new Error("Invalid ABI function");
      const types = entry.inputs.map((input: unknown) => parameterType(input, 0));
      const signature = `${entry.name}(${types.join(",")})`;
      parseSignature(signature);
      const inputNames = entry.inputs.map((input: unknown) => {
        if (!object(input)) throw new Error("Invalid ABI parameter");
        return label(input.name);
      });
      const key = JSON.stringify([signature, inputNames]);
      if (seen.has(key)) {
        issues.add("Duplicate ABI functions were omitted.");
        continue;
      }
      seen.add(key);
      if (signatures.has(signature))
        issues.add("The ABI supplies conflicting labels for the same function.");
      signatures.add(signature);
      functions.push({ signature, inputNames });
    } catch {
      issues.add("Some ABI functions were malformed or unsupported.");
    }
  }
  const sorted = ordered(functions);
  return {
    functions: sorted,
    abiDigest: digest(sorted),
    complete: issues.size === 0,
    issues: [...issues].sort(),
  };
}

export interface ContractAbiCandidates {
  chainId: number;
  address: ContractAbiEvidence["address"];
  blockNumber: string;
  blockHash: Hex;
  runtimeCodeHash: Hex;
  abiDigest: Hex;
  source: ContractAbiEvidence["source"];
  selector: string | null;
  calldataHash: Hex;
  complete: boolean;
  issues: string[];
  candidates: {
    signature: string;
    arguments: { name: string; type: string; value: FunctionArgumentValue }[];
  }[];
}
const contextSchema = z.strictObject({
  chainId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  address: z.lazy(() => safeTransactionSchema.shape.to),
  data: z.lazy(() => safeTransactionSchema.shape.data),
});
export function decodeContractAbiCandidates(
  contextInput: unknown,
  evidenceInput: unknown,
): ContractAbiCandidates {
  const context = contextSchema.parse(contextInput);
  const evidence = contractAbiEvidenceSchema.parse(evidenceInput);
  if (context.chainId !== evidence.chainId || context.address !== evidence.address)
    throw new Error("Contract ABI evidence does not match the expected chain and address");
  const result: ContractAbiCandidates = {
    chainId: evidence.chainId,
    address: evidence.address,
    blockNumber: evidence.blockNumber,
    blockHash: evidence.blockHash,
    runtimeCodeHash: evidence.runtimeCodeHash,
    abiDigest: evidence.abiDigest,
    source: evidence.source,
    selector: context.data.length < 10 ? null : context.data.slice(0, 10),
    calldataHash: keccak256(context.data),
    complete: evidence.complete,
    issues: [...evidence.issues],
    candidates: [],
  };
  const issue = (message: string) => {
    result.complete = false;
    if (!result.issues.includes(message)) result.issues.push(message);
  };
  const budget: Budget = { values: 0, output: 0, examined: 0 };
  let matching = 0;
  for (const entry of evidence.functions) {
    const parsed = parseSignature(entry.signature);
    if (toFunctionSelector(parsed.abi) !== result.selector) continue;
    if (++matching > FUNCTION_SIGNATURE_LIMITS.candidates) {
      issue("Only the first 32 matching ABI interpretations were examined.");
      break;
    }
    try {
      budget.output += entry.inputNames.reduce((sum, name) => sum + name.length * 6 + 32, 0);
      const args = decodeCanonicalFunction(context.data, parsed, entry.signature, budget);
      if (args === undefined) continue;
      result.candidates.push({
        signature: entry.signature,
        arguments: args.map((argument, index) => ({
          name: entry.inputNames[index] ?? "",
          ...argument,
        })),
      });
    } catch (error) {
      issue(
        error instanceof CandidateLimit
          ? `${error.message}; some ABI interpretations were not examined.`
          : "Some ABI calldata encodings could not be interpreted.",
      );
    }
  }
  return result;
}
