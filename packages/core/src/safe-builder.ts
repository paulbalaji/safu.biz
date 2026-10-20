import { keccak256, stringToBytes, stringToHex, zeroAddress, type Address, type Hex } from "viem";
import { z } from "zod";
import { safeTransactionSchema } from "./index.js";
import { BATCH_LIMITS, parseBatchActions, type BatchAction } from "./batch.js";
import { CONTRACT_CALL_LIMITS, encodeScalarContractCall } from "./contract-call.js";

export const SAFE_BUILDER_LIMITS = Object.freeze({
  fileBytes: 128 * 1024,
  nodes: 2048,
  depth: 8,
});
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** Bounded JSON grammar: reject duplicate keys before native scalar decoding loses them. */
function readJson(input: unknown): Json {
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
    const scalar: unknown = JSON.parse(text.slice(start, at));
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
        Array.isArray(input) &&
        input.length >= BATCH_LIMITS.minActions &&
        input.length <= BATCH_LIMITS.maxActions,
      { message: "Expected 2 to 8 Builder transactions", abort: true },
    )
    .pipe(z.array(transactionSchema)),
});

// First-principles implementation of Safe Builder's wire checksum, not a Safe hash.
// Format oracle: safe-global/safe-react-apps@118f25df89f781631386e6b279d812dfc837204a,
// apps/tx-builder/src/lib/checksum.ts. No upstream implementation is vendored.
function serialize(value: Json): string {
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

function transactionData(transaction: z.infer<typeof transactionSchema>): Hex {
  const method = transaction.contractMethod;
  let encoded: Hex | undefined;
  if (method) {
    if (["receive", "fallback"].includes(method.name))
      throw new Error("Builder receive/fallback definitions are unsupported; provide raw calldata");
    const fields = transaction.contractInputsValues ?? {};
    const keys = new Set<string>();
    const types: string[] = [];
    const values: (string | boolean)[] = [];
    for (const [index, input] of method.inputs.entries()) {
      if (input.components != null || input.type.includes("[") || input.type.startsWith("tuple"))
        throw new Error(
          "Builder arrays and tuples are unsupported; provide an unambiguous raw-data file",
        );
      const key = input.name || String(index);
      if (keys.has(key) || !Object.hasOwn(fields, key))
        throw new Error("Builder argument names are duplicated or missing");
      keys.add(key);
      const value = fields[key];
      if (value === undefined) throw new Error("Builder argument is missing");
      const type = input.type === "uint" ? "uint256" : input.type === "int" ? "int256" : input.type;
      types.push(type);
      if (type === "bool") {
        if (value !== "true" && value !== "false")
          throw new Error("Builder booleans require true or false");
        values.push(value === "true");
      } else values.push(value);
    }
    if (Object.keys(fields).length !== keys.size)
      throw new Error("Unexpected Builder argument key");
    encoded = encodeScalarContractCall({
      signature: `${method.name}(${types.join(",")})`,
      values,
    }).data;
  } else if (transaction.contractInputsValues != null) {
    throw new Error("Builder input values have no method definition");
  }
  if (transaction.data != null) {
    const raw = safeTransactionSchema.shape.data.parse(transaction.data);
    if (encoded !== undefined && encoded !== raw)
      throw new Error("Builder raw calldata conflicts with its method inputs");
    return raw;
  }
  return encoded ?? "0x";
}

/** Atomic, offline import of the bounded Builder v1.0 raw/scalar subset. */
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
    if (original === null || Array.isArray(original) || typeof original !== "object")
      throw new Error("Expected Builder object");
    const meta = original.meta;
    if (meta === null || Array.isArray(meta) || typeof meta !== "object")
      throw new Error("Expected Builder metadata");
    const { checksum: _checksum, ...withoutChecksum } = meta;
    const actual = keccak256(
      stringToHex(serialize({ ...original, meta: { ...withoutChecksum, name: null } })),
    );
    if (actual !== checksum.toLowerCase()) throw new Error("Builder file checksum does not match");
  }
  const actions = parseBatchActions(
    file.transactions.map((transaction) => ({
      to: transaction.to,
      value: transaction.value,
      data: transactionData(transaction),
      operation: 0,
    })),
  );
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
