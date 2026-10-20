import { encodeFunctionData, toFunctionSelector, zeroAddress, type Address, type Hex } from "viem";
import { z } from "zod";
import { contractAbiEvidenceSchema, type ContractAbiEvidence } from "./contract-abi.js";
import {
  CandidateLimit,
  decodeCanonicalFunction,
  parseSignature,
  type Shape,
} from "./bounded-function.js";
import { safeTransactionSchema } from "./index.js";

export const CONTRACT_CALL_LIMITS = Object.freeze({
  functions: 64,
  arguments: 16,
  signatureBytes: 512,
  dynamicBytes: 4096,
  calldataBytes: 8192,
});

export type ContractCallUnsupportedReason =
  | "complex_inputs"
  | "conflicting_labels"
  | "selector_collision";
export interface ContractCallInput {
  index: number;
  name: string;
  type: string;
}
export interface ContractCallFunction {
  signature: string;
  selector: Hex;
  inputs: ContractCallInput[];
  supported: boolean;
  unsupportedReason: ContractCallUnsupportedReason | null;
}
export interface EncodedContractCall {
  chainId: number;
  address: Address;
  abiDigest: Hex;
  signature: string;
  selector: Hex;
  data: Hex;
  arguments: (ContractCallInput & { value: string | boolean })[];
  evidence: ContractAbiEvidence;
}

function choices(evidence: ContractAbiEvidence): ContractCallFunction[] {
  const grouped = new Map<string, { names: string[]; conflict: boolean; shapes: Shape[] }>();
  const selectors = new Map<Hex, Set<string>>();
  for (const entry of evidence.functions) {
    const previous = grouped.get(entry.signature);
    if (previous) previous.conflict = true;
    else
      grouped.set(entry.signature, {
        names: entry.inputNames,
        conflict: false,
        shapes: parseSignature(entry.signature).shapes,
      });
    const selector = toFunctionSelector(entry.signature);
    const signatures = selectors.get(selector) ?? new Set<string>();
    signatures.add(entry.signature);
    selectors.set(selector, signatures);
  }
  return [...grouped].map(([signature, entry]) => {
    const selector = toFunctionSelector(signature);
    const unsupportedReason = entry.conflict
      ? "conflicting_labels"
      : (selectors.get(selector)?.size ?? 0) > 1
        ? "selector_collision"
        : entry.shapes.some((shape) => shape.kind !== "atom")
          ? "complex_inputs"
          : null;
    return {
      signature,
      selector,
      inputs: entry.shapes.map((shape, index) => ({
        index,
        // Conflicting source labels are not resolved by choosing the first one.
        name: entry.conflict ? "" : (entry.names[index] ?? ""),
        type: shape.type,
      })),
      supported: unsupportedReason === null,
      unsupportedReason,
    };
  });
}

/** Source-associated definitions, not a claim about dispatch, mutability or effects. */
export function contractCallFunctions(evidence: unknown): ContractCallFunction[] {
  return choices(contractAbiEvidenceSchema.parse(evidence));
}

const inputSchema = z.strictObject({
  chainId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  address: z.lazy(() => safeTransactionSchema.shape.to),
  signature: z.string().min(1).max(CONTRACT_CALL_LIMITS.signatureBytes),
  values: z.array(z.union([z.string(), z.boolean()])).max(CONTRACT_CALL_LIMITS.arguments),
});

// An array max does not stop element parsing. Snapshot only bounded scalars before
// Zod, signature parsing, regexes, BigInt conversion or calldata allocation.
function callInput(input: unknown): z.infer<typeof inputSchema> {
  if (input === null || typeof input !== "object" || Array.isArray(input))
    throw new Error("Invalid contract call input");
  const keys = Object.keys(input);
  if (
    keys.length !== 4 ||
    keys.some((key) => !["chainId", "address", "signature", "values"].includes(key)) ||
    !("chainId" in input && "address" in input && "signature" in input && "values" in input)
  )
    throw new Error("Invalid contract call input");
  const { chainId, address, signature, values } = input;
  const count = Array.isArray(values) ? values.length : 0;
  if (
    typeof address !== "string" ||
    address.length !== 42 ||
    typeof signature !== "string" ||
    signature.length > CONTRACT_CALL_LIMITS.signatureBytes ||
    !Array.isArray(values) ||
    !Number.isSafeInteger(count) ||
    count < 0 ||
    count > CONTRACT_CALL_LIMITS.arguments
  )
    throw new Error("Contract call input limit exceeded or invalid input");
  const scalars: (string | boolean)[] = [];
  for (let index = 0; index < count; index += 1) {
    const value: unknown = values[index];
    if (
      (typeof value !== "string" && typeof value !== "boolean") ||
      (typeof value === "string" && value.length > 2 + CONTRACT_CALL_LIMITS.dynamicBytes * 2)
    )
      throw new Error("Contract call values must be bounded strings or booleans");
    scalars.push(value);
  }
  return inputSchema.parse({ chainId, address, signature, values: scalars });
}

// Count exact UTF-8 bytes without first allocating an encoded string. Reject lone
// surrogates: common UTF-8 encoders otherwise silently replace signed input text.
function stringBytes(value: string): number {
  if (value.length > CONTRACT_CALL_LIMITS.dynamicBytes)
    throw new Error("Contract call dynamic input byte limit exceeded");
  let bytes = 0;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(++index);
      if (!(next >= 0xdc00 && next <= 0xdfff))
        throw new Error("Contract call strings must contain well-formed Unicode");
      bytes += 4;
    } else if (code >= 0xdc00 && code <= 0xdfff)
      throw new Error("Contract call strings must contain well-formed Unicode");
    else bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : 3;
    if (bytes > CONTRACT_CALL_LIMITS.dynamicBytes)
      throw new Error("Contract call dynamic input byte limit exceeded");
  }
  return bytes;
}

/** Normalize one parsed scalar ABI type for guided calls and Builder imports. */
export function normalizeContractCallScalar(type: string, input: string | boolean) {
  if (type === "bool") {
    if (typeof input !== "boolean") throw new Error("Contract call bool requires a boolean");
    return { value: input, encoded: input, dynamicBytes: 0 };
  }
  if (typeof input !== "string") throw new Error("Contract call argument requires a string");
  if (type === "address") {
    if (input.length !== 42) throw new Error("Invalid contract call address argument");
    const value = safeTransactionSchema.shape.to.parse(input);
    return { value, encoded: value, dynamicBytes: 0 };
  }
  if (type === "string") return { value: input, encoded: input, dynamicBytes: stringBytes(input) };
  if (type.startsWith("bytes")) {
    const bytes = (input.length - 2) / 2;
    const width = type === "bytes" ? undefined : Number(type.slice(5));
    if (
      bytes < 0 ||
      !Number.isInteger(bytes) ||
      (width === undefined ? bytes > CONTRACT_CALL_LIMITS.dynamicBytes : bytes !== width) ||
      !/^0x[0-9a-fA-F]*$/.test(input)
    )
      throw new Error("Invalid contract call bytes argument");
    const value: Hex = `0x${input.slice(2).toLowerCase()}`;
    return { value, encoded: value, dynamicBytes: width === undefined ? bytes : 0 };
  }
  const signed = type.startsWith("int");
  if (
    input.length > (signed ? 79 : 78) ||
    !(signed ? /^(0|-?[1-9][0-9]*)$/ : /^(0|[1-9][0-9]*)$/).test(input)
  )
    throw new Error("Contract call integers require canonical decimal strings");
  const width = Number(type.slice(signed ? 3 : 4));
  const encoded = BigInt(input);
  const bound = 1n << BigInt(signed ? width - 1 : width);
  if (encoded < (signed ? -bound : 0n) || encoded >= bound)
    throw new Error("Contract call integer is outside its ABI type range");
  return { value: input, encoded, dynamicBytes: 0 };
}

/** Encode one explicitly selected flat definition; never infer a token standard. */
export function encodeContractCall(input: unknown, evidenceInput: unknown): EncodedContractCall {
  const call = callInput(input);
  const evidence = contractAbiEvidenceSchema.parse(evidenceInput);
  if (
    call.chainId !== evidence.chainId ||
    call.address !== evidence.address ||
    call.address === zeroAddress
  )
    throw new Error("Contract call context does not match nonzero ABI evidence target");
  const selected = choices(evidence).find((choice) => choice.signature === call.signature);
  if (!selected) throw new Error("Contract call function is absent from ABI evidence");
  if (!selected.supported)
    throw new Error(`Contract call function is unsupported: ${selected.unsupportedReason}`);
  if (call.values.length !== selected.inputs.length)
    throw new Error("Contract call argument count does not match the selected function");
  const encoded = encodeScalars(selected, call.values);
  return {
    chainId: call.chainId,
    address: call.address,
    abiDigest: evidence.abiDigest,
    signature: selected.signature,
    selector: selected.selector,
    data: encoded.data,
    arguments: encoded.arguments,
    evidence,
  };
}

/** Pure encoding of a local flat definition. It supplies no contract/ABI provenance. */
export function encodeScalarContractCall(input: unknown): {
  data: Hex;
  arguments: (ContractCallInput & { value: string | boolean })[];
} {
  if (
    input === null ||
    typeof input !== "object" ||
    Object.getPrototypeOf(input) !== Object.prototype ||
    Reflect.ownKeys(input).length !== 2
  )
    throw new Error("Expected a plain scalar call definition");
  const signature = Object.getOwnPropertyDescriptor(input, "signature");
  const supplied = Object.getOwnPropertyDescriptor(input, "values");
  if (!signature || !("value" in signature) || !supplied || !("value" in supplied))
    throw new Error("Scalar call fields must be own data properties");
  const schema = z.strictObject({
    signature: z.string().min(1).max(CONTRACT_CALL_LIMITS.signatureBytes),
    values: z.unknown(),
  });
  const call = schema.parse({ signature: signature.value, values: supplied.value });
  if (!Array.isArray(call.values) || Object.getPrototypeOf(call.values) !== Array.prototype)
    throw new Error("Expected scalar call argument array");
  const count: unknown = Object.getOwnPropertyDescriptor(call.values, "length")?.value;
  if (
    typeof count !== "number" ||
    !Number.isInteger(count) ||
    count < 0 ||
    count > CONTRACT_CALL_LIMITS.arguments ||
    Reflect.ownKeys(call.values).length !== count + 1
  )
    throw new Error("Contract call argument limit exceeded");
  const values: (string | boolean)[] = [];
  for (let index = 0; index < count; index++) {
    const property = Object.getOwnPropertyDescriptor(call.values, String(index));
    if (!property || !("value" in property))
      throw new Error("Expected scalar argument data property");
    const value: unknown = property.value;
    if (
      (typeof value !== "string" && typeof value !== "boolean") ||
      (typeof value === "string" && value.length > 2 + CONTRACT_CALL_LIMITS.dynamicBytes * 2)
    )
      throw new Error("Contract call values must be bounded strings or booleans");
    values.push(value);
  }
  const parsed = parseSignature(call.signature);
  if (parsed.shapes.some((shape) => shape.kind !== "atom"))
    throw new Error("Arrays and tuples are unsupported in this contract call");
  const selected = {
    signature: call.signature,
    inputs: parsed.shapes.map((shape, index) => ({ index, name: "", type: shape.type })),
  };
  if (values.length !== selected.inputs.length)
    throw new Error("Contract call argument count does not match the selected function");
  return encodeScalars(selected, values);
}

function encodeScalars(
  selected: Pick<ContractCallFunction, "signature" | "inputs">,
  values: readonly (string | boolean)[],
) {
  const parsed = parseSignature(selected.signature);
  let dynamicBytes = 0;
  let predictedBytes = 4 + selected.inputs.length * 32;
  const normalized = selected.inputs.map((parameter, index) => {
    const value = values[index];
    if (value === undefined) throw new Error("Contract call argument is missing");
    const argument = normalizeContractCallScalar(parameter.type, value);
    dynamicBytes += argument.dynamicBytes;
    if (parameter.type === "string" || parameter.type === "bytes")
      predictedBytes += 32 + Math.ceil(argument.dynamicBytes / 32) * 32;
    if (
      dynamicBytes > CONTRACT_CALL_LIMITS.dynamicBytes ||
      predictedBytes > CONTRACT_CALL_LIMITS.calldataBytes
    )
      throw new Error("Contract call dynamic input or calldata byte limit exceeded");
    return argument;
  });
  const data = encodeFunctionData({
    abi: [parsed.abi],
    functionName: parsed.abi.name,
    args: normalized.map((value) => value.encoded),
  });
  if ((data.length - 2) / 2 !== predictedBytes)
    throw new Error("Contract call calldata size did not match its bounded shape");
  let decoded: ReturnType<typeof decodeCanonicalFunction>;
  try {
    decoded = decodeCanonicalFunction(data, parsed, selected.signature, {
      values: 0,
      output: selected.inputs.reduce(
        (bytes, parameter) => bytes + parameter.name.length * 6 + 32,
        0,
      ),
      examined: 0,
    });
  } catch (cause) {
    if (cause instanceof CandidateLimit)
      throw new Error("These function inputs are too large to review in this form.", { cause });
    throw cause;
  }
  if (
    !decoded ||
    decoded.length !== normalized.length ||
    decoded.some((argument, index) => argument.value !== normalized[index]?.value)
  )
    throw new Error("Contract call did not roundtrip its exact normalized arguments");
  return {
    data,
    arguments: normalized.map((argument, index) => {
      const parameter = selected.inputs[index];
      if (!parameter)
        throw new Error("Contract call normalized argument is missing its definition");
      return { ...parameter, value: argument.value };
    }),
  };
}
