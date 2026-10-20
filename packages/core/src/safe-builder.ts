import {
  encodeFunctionData,
  keccak256,
  stringToBytes,
  stringToHex,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { z } from "zod";
import { safeTransactionSchema } from "./index.js";
import { BATCH_LIMITS, parseBatchAction, parseBatchActions, type BatchAction } from "./batch.js";
import { CONTRACT_CALL_LIMITS, normalizeContractCallScalar } from "./contract-call.js";
import {
  decodeCanonicalFunction,
  FUNCTION_SIGNATURE_LIMITS,
  parseSignature,
  type FunctionArgumentValue,
  type Shape,
} from "./bounded-function.js";

export const SAFE_BUILDER_LIMITS = Object.freeze({
  fileBytes: 128 * 1024,
  nodes: 2048,
  depth: 8,
});
const bareLiteral = Symbol("Builder bare literal");
interface BareLiteral {
  [bareLiteral]: string;
}
type Json = null | boolean | number | string | BareLiteral | Json[] | { [key: string]: Json };

function isBareLiteral(input: Json): input is BareLiteral {
  return input !== null && typeof input === "object" && bareLiteral in input;
}

/** Bounded JSON grammar: reject duplicate keys before native scalar decoding loses them. */
function readJson(input: unknown, argument = false): Json {
  if (
    typeof input !== "string" ||
    input.length > SAFE_BUILDER_LIMITS.fileBytes ||
    stringToBytes(input).byteLength > SAFE_BUILDER_LIMITS.fileBytes
  )
    throw new Error("Builder files must be at most 128 KiB");
  const text = input;
  let at = 0;
  let nodes = 0;
  function whitespace() {
    while (at < text.length && /[\x20\t\n\r]/.test(text[at] ?? "")) at++;
  }
  function string(): string {
    const start = at++;
    while (at < text.length) {
      const char = text[at++];
      if (char === "\\") at++;
      else if (char === '"') {
        const decoded: unknown = JSON.parse(text.slice(start, at));
        if (typeof decoded !== "string") throw new Error("Invalid JSON string");
        return decoded;
      }
    }
    throw new Error("Unterminated Builder JSON string");
  }
  function value(depth: number): Json {
    if (++nodes > SAFE_BUILDER_LIMITS.nodes || depth > SAFE_BUILDER_LIMITS.depth)
      throw new Error("Builder JSON complexity limit exceeded");
    whitespace();
    const char = text[at];
    if (char === '"') return string();
    if (char === "{" || char === "[") {
      at++;
      const close = char === "{" ? "}" : "]";
      const object: { [key: string]: Json } = {};
      const array: Json[] = [];
      const keys = new Set<string>();
      whitespace();
      if (text[at] !== close) {
        while (true) {
          whitespace();
          if (char === "{") {
            if (text[at] !== '"') throw new Error("Expected Builder JSON key");
            const key = string();
            if (
              key.length > 128 ||
              keys.has(key) ||
              ["__proto__", "prototype", "constructor"].includes(key)
            )
              throw new Error("Duplicate or unsupported Builder JSON key");
            keys.add(key);
            whitespace();
            if (text[at++] !== ":") throw new Error("Expected Builder JSON colon");
            object[key] = value(depth + 1);
          } else array.push(value(depth + 1));
          whitespace();
          if (text[at] !== ",") break;
          at++;
        }
      }
      if (text[at++] !== close) throw new Error("Invalid Builder JSON container");
      return char === "{" ? object : array;
    }
    const start = at;
    while (at < text.length && !/[\x20\t\n\r,\]}]/.test(text[at] ?? "")) at++;
    const token = text.slice(start, at);
    // Builder array fields may contain unquoted Solidity integer/address literals.
    // Preserve integer digits before JSON.parse could round them through Number.
    if (argument && (/^-?(?:0|[1-9][0-9]*)$/.test(token) || /^0x[0-9a-fA-F]*$/.test(token)))
      return { [bareLiteral]: token };
    const scalar: unknown = JSON.parse(token);
    if (
      scalar === null ||
      typeof scalar === "boolean" ||
      (typeof scalar === "number" && Number.isFinite(scalar))
    )
      return scalar;
    throw new Error("Invalid Builder JSON scalar");
  }
  const result = value(0);
  whitespace();
  if (at !== text.length) throw new Error("Trailing Builder JSON data");
  return result;
}

const optionalText = (max: number) => z.string().max(max).nullish();
const presentationText = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) => !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value), {
      message: "Builder names cannot contain control characters",
    });
const inputSchema = z.strictObject({
  name: z.string().max(128),
  type: z.string().min(1).max(128),
  internalType: optionalText(256),
  components: z.unknown().optional(),
});
const methodSchema = z.strictObject({
  name: z.string().min(1).max(128),
  payable: z.boolean(),
  inputs: z.array(inputSchema).max(CONTRACT_CALL_LIMITS.arguments),
});
const transactionSchema = z.strictObject({
  to: z.string().length(42),
  value: z.string().min(1).max(78),
  data: optionalText(2 + BATCH_LIMITS.actionDataBytes * 2),
  contractMethod: methodSchema.nullish(),
  contractInputsValues: z.record(z.string().max(128), z.string().max(8194)).nullish(),
});
const metaSchema = z.strictObject({
  name: presentationText(256),
  description: optionalText(2048),
  txBuilderVersion: optionalText(64),
  createdFromSafeAddress: optionalText(42),
  createdFromOwnerAddress: optionalText(42),
  checksum: z
    .string()
    .regex(/^0x[0-9a-fA-F]{64}$/)
    .nullish(),
});
const fileSchema = z.strictObject({
  version: z.literal("1.0"),
  chainId: z
    .string()
    .min(1)
    .max(16)
    .regex(/^[1-9][0-9]*$/),
  createdAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  meta: metaSchema,
  transactions: z
    .unknown()
    .refine(
      (input) =>
        Array.isArray(input) && input.length >= 1 && input.length <= BATCH_LIMITS.maxActions,
      { message: "Expected 1 to 8 Builder transactions", abort: true },
    )
    .pipe(z.array(transactionSchema)),
});

// First-principles implementation of Safe Builder's wire checksum, not a Safe hash.
// Format oracle: safe-global/safe-react-apps@118f25df89f781631386e6b279d812dfc837204a,
// apps/tx-builder/src/lib/checksum.ts. No upstream implementation is vendored.
function serialize(value: Json): string {
  if (isBareLiteral(value)) throw new Error("Unexpected Builder checksum literal");
  if (Array.isArray(value)) return `[${value.map(serialize).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${JSON.stringify(keys)}${keys
      .map((key) => {
        const entry = value[key];
        if (entry === undefined) throw new Error("Invalid Builder checksum field");
        return `${serialize(entry)},`;
      })
      .join("")}}`;
  }
  return JSON.stringify(value);
}

export interface SafeBuilderImport {
  scope: { chainId: number; safe: Address };
  actions: BatchAction[];
  /** Untrusted source-file metadata, not deployed ABI evidence or owner authority. */
  source: {
    version: "1.0";
    chainId: string;
    createdAt: number;
    name: string;
    description?: string;
    txBuilderVersion?: string;
    createdFromSafeAddress?: Address;
    createdFromOwnerAddress?: Address;
    checksum: "absent" | "valid";
    checksumValue?: Hex;
  };
}

interface BuilderParameter {
  name: string;
  type: string;
  components: BuilderParameter[] | undefined;
}
type EncodedValue = string | boolean | bigint | EncodedValue[];
interface NormalizedValue {
  value: FunctionArgumentValue;
  encoded: EncodedValue;
  bytes: number;
}

function parameter(
  input: z.infer<typeof inputSchema>,
  budget: { nodes: number },
  depth = 0,
): BuilderParameter {
  if (
    ++budget.nodes > FUNCTION_SIGNATURE_LIMITS.typeNodes ||
    depth > FUNCTION_SIGNATURE_LIMITS.depth
  )
    throw new Error("Builder ABI complexity limit exceeded");
  if (input.type.startsWith("tuple")) {
    const suffix = input.type.slice(5);
    if (!/^(?:\[(?:[1-9][0-9]{0,2})?\])*$/.test(suffix))
      throw new Error("Invalid Builder tuple type");
    const components = z
      .array(inputSchema)
      .min(1)
      .max(CONTRACT_CALL_LIMITS.arguments)
      .parse(input.components)
      .map((entry) => parameter(entry, budget, depth + 1));
    return {
      name: input.name,
      type: `(${components.map((entry) => entry.type).join(",")})${suffix}`,
      components,
    };
  }
  if (input.components != null) throw new Error("Unexpected Builder ABI components");
  const type =
    input.type === "uint" || input.type.startsWith("uint[")
      ? `uint256${input.type.slice(4)}`
      : input.type === "int" || input.type.startsWith("int[")
        ? `int256${input.type.slice(3)}`
        : input.type;
  return { name: input.name, type, components: undefined };
}

function tupleValues(input: Json, components: BuilderParameter[]): Json[] {
  if (Array.isArray(input)) {
    if (input.length !== components.length) throw new Error("Builder tuple length does not match");
    return input;
  }
  if (input === null || typeof input !== "object" || isBareLiteral(input))
    throw new Error("Builder tuple requires an array or named object");
  const names = components.map((entry) => entry.name);
  if (
    names.some((name) => !name) ||
    new Set(names).size !== names.length ||
    Object.keys(input).length !== names.length
  )
    throw new Error("Builder tuple names are ambiguous or unexpected");
  return names.map((name) => {
    const value = input[name];
    if (!Object.hasOwn(input, name) || value === undefined)
      throw new Error("Builder tuple field is missing");
    return value;
  });
}

function sequenceBytes(shapes: readonly Shape[], values: readonly NormalizedValue[]): number {
  let bytes = 0;
  for (const [index, value] of values.entries()) {
    const shape = shapes[index];
    if (!shape) throw new Error("Builder argument shape is missing");
    bytes += value.bytes + (shape.size === undefined ? 32 : 0);
    if (bytes > BATCH_LIMITS.actionDataBytes) throw new Error("Builder calldata exceeds 8 KiB");
  }
  return bytes;
}

function normalizeValue(
  shape: Shape,
  definition: BuilderParameter,
  input: Json,
  budget: { values: number; dynamicBytes: number },
): NormalizedValue {
  if (++budget.values > FUNCTION_SIGNATURE_LIMITS.values)
    throw new Error("Builder argument value limit exceeded");
  if (shape.kind === "atom") {
    if (isBareLiteral(input)) {
      if (shape.type === "string" || shape.type === "bool")
        throw new Error("Builder strings require quotes and booleans require true or false");
      input = input[bareLiteral];
    }
    const value =
      shape.type === "bool" && (input === "true" || input === "false") ? input === "true" : input;
    if (typeof value !== "string" && typeof value !== "boolean")
      throw new Error("Builder scalar values require strings or booleans");
    const normalized = normalizeContractCallScalar(shape.type, value);
    budget.dynamicBytes += normalized.dynamicBytes;
    if (budget.dynamicBytes > CONTRACT_CALL_LIMITS.dynamicBytes)
      throw new Error("Builder dynamic argument byte limit exceeded");
    return {
      ...normalized,
      bytes: shape.size ?? 32 + Math.ceil(normalized.dynamicBytes / 32) * 32,
    };
  }
  let shapes: Shape[], definitions: BuilderParameter[], values: Json[];
  if (shape.kind === "tuple") {
    const components = definition.components;
    if (!components || components.length !== shape.items.length)
      throw new Error("Builder tuple definition is incomplete");
    shapes = shape.items;
    definitions = components;
    values = tupleValues(input, components);
  } else {
    if (
      !Array.isArray(input) ||
      input.length > FUNCTION_SIGNATURE_LIMITS.array ||
      (shape.length !== undefined && input.length !== shape.length)
    )
      throw new Error("Builder array length is invalid or exceeds 64 entries");
    values = input;
    shapes = values.map(() => shape.item);
    definitions = values.map(() => definition);
  }
  const normalized = values.map((value, index) => {
    const item = shapes[index],
      nested = definitions[index];
    if (!item || !nested) throw new Error("Builder nested argument is missing");
    return normalizeValue(item, nested, value, budget);
  });
  return {
    value: normalized.map((entry) => entry.value),
    encoded: normalized.map((entry) => entry.encoded),
    bytes:
      sequenceBytes(shapes, normalized) +
      (shape.kind === "array" && shape.length === undefined ? 32 : 0),
  };
}

function encodeMethod(transaction: z.infer<typeof transactionSchema>): Hex | undefined {
  const method = transaction.contractMethod;
  if (!method) {
    if (transaction.contractInputsValues != null)
      throw new Error("Builder input values have no method definition");
    return undefined;
  }
  if (["receive", "fallback"].includes(method.name))
    throw new Error("Builder receive/fallback definitions are unsupported; provide raw calldata");
  const typeBudget = { nodes: 0 };
  const parameters = method.inputs.map((input) => parameter(input, typeBudget));
  const signature = `${method.name}(${parameters.map((input) => input.type).join(",")})`;
  const parsed = parseSignature(signature);
  const fields = transaction.contractInputsValues ?? {},
    keys = new Set<string>();
  const budget = { values: 0, dynamicBytes: 0 };
  const values = parameters.map((definition, index) => {
    const key = definition.name || String(index),
      shape = parsed.shapes[index];
    if (keys.has(key) || !Object.hasOwn(fields, key))
      throw new Error("Builder argument names are duplicated or missing");
    keys.add(key);
    const value = fields[key];
    if (value === undefined || !shape) throw new Error("Builder argument is missing");
    return normalizeValue(
      shape,
      definition,
      shape.kind === "atom" ? value : readJson(value, true),
      budget,
    );
  });
  if (Object.keys(fields).length !== keys.size) throw new Error("Unexpected Builder argument key");
  const bytes = 4 + sequenceBytes(parsed.shapes, values);
  if (bytes > BATCH_LIMITS.actionDataBytes) throw new Error("Builder calldata exceeds 8 KiB");
  const data = encodeFunctionData({
    abi: [parsed.abi],
    functionName: parsed.abi.name,
    args: values.map((value) => value.encoded),
  });
  if ((data.length - 2) / 2 !== bytes)
    throw new Error("Builder calldata size disagrees with its shape");
  const decoded = decodeCanonicalFunction(data, parsed, signature, {
    values: 0,
    output: 0,
    examined: 0,
  });
  if (
    !decoded ||
    JSON.stringify(decoded.map((entry) => entry.value)) !==
      JSON.stringify(values.map((entry) => entry.value))
  )
    throw new Error("Builder arguments did not roundtrip exactly");
  return data;
}

function transactionData(transaction: z.infer<typeof transactionSchema>): Hex {
  const encoded = encodeMethod(transaction);
  if (transaction.data != null) {
    const raw = safeTransactionSchema.shape.data.parse(transaction.data);
    if (encoded !== undefined && encoded !== raw)
      throw new Error("Builder raw calldata conflicts with its method inputs");
    return raw;
  }
  return encoded ?? "0x";
}

/** Atomic offline import; one CALL remains direct, 2–8 calls retain the batch boundary. */
export function parseSafeBuilderJson(text: unknown, scopeInput: unknown): SafeBuilderImport {
  if (
    scopeInput === null ||
    typeof scopeInput !== "object" ||
    Object.getPrototypeOf(scopeInput) !== Object.prototype ||
    Reflect.ownKeys(scopeInput).length !== 2
  )
    throw new Error("Expected a plain Builder scope");
  const chainId = Object.getOwnPropertyDescriptor(scopeInput, "chainId");
  const safe = Object.getOwnPropertyDescriptor(scopeInput, "safe");
  if (!chainId || !("value" in chainId) || !safe || !("value" in safe))
    throw new Error("Builder scope must contain own data properties");
  const scope = z
    .strictObject({
      chainId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
      safe: safeTransactionSchema.shape.to.refine((value) => value !== zeroAddress),
    })
    .parse({ chainId: chainId.value, safe: safe.value });
  const original = readJson(text);
  const file = fileSchema.parse(original);
  if (file.chainId !== String(scope.chainId))
    throw new Error("Builder file belongs to a different chain");
  const fromSafe = file.meta.createdFromSafeAddress
    ? safeTransactionSchema.shape.to.parse(file.meta.createdFromSafeAddress)
    : undefined;
  const fromOwner = file.meta.createdFromOwnerAddress
    ? safeTransactionSchema.shape.to.parse(file.meta.createdFromOwnerAddress)
    : undefined;
  if (fromSafe !== undefined && fromSafe !== scope.safe)
    throw new Error("Builder file names a different Safe");
  const checksum = file.meta.checksum;
  const checksumValue: Hex | undefined =
    checksum == null ? undefined : `0x${checksum.slice(2).toLowerCase()}`;
  if (checksum != null) {
    if (
      original === null ||
      Array.isArray(original) ||
      typeof original !== "object" ||
      isBareLiteral(original)
    )
      throw new Error("Expected Builder object");
    const meta = original.meta;
    if (meta === null || Array.isArray(meta) || typeof meta !== "object" || isBareLiteral(meta))
      throw new Error("Expected Builder metadata");
    const { checksum: _checksum, ...withoutChecksum } = meta;
    const actual = keccak256(
      stringToHex(serialize({ ...original, meta: { ...withoutChecksum, name: null } })),
    );
    if (actual !== checksum.toLowerCase()) throw new Error("Builder file checksum does not match");
  }
  const calls = file.transactions.map((transaction) => ({
    to: transaction.to,
    value: transaction.value,
    data: transactionData(transaction),
    operation: 0,
  }));
  const actions = calls.length === 1 ? [parseBatchAction(calls[0])] : parseBatchActions(calls);
  return {
    scope,
    actions,
    source: {
      version: file.version,
      chainId: file.chainId,
      createdAt: file.createdAt,
      name: file.meta.name,
      ...(file.meta.description != null ? { description: file.meta.description } : {}),
      ...(file.meta.txBuilderVersion != null
        ? { txBuilderVersion: file.meta.txBuilderVersion }
        : {}),
      ...(fromSafe !== undefined ? { createdFromSafeAddress: fromSafe } : {}),
      ...(fromOwner !== undefined ? { createdFromOwnerAddress: fromOwner } : {}),
      checksum: checksum == null ? "absent" : "valid",
      ...(checksumValue !== undefined ? { checksumValue } : {}),
    },
  };
}
