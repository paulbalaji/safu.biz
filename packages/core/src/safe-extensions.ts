import {
  decodeAbiParameters,
  encodeAbiParameters,
  getAddress,
  type Hex,
  type EIP1193Parameters,
  type PublicRpcSchema,
  type PublicClient,
  zeroAddress,
} from "viem";
import { z } from "zod";
import { safeTransactionSchema } from "./index.js";
import { SafeReadError } from "./rpc.js";
import { safeVersionSchema, type SafeVersion } from "./versions.js";

export const SAFE_EXTENSIONS_LIMITS = Object.freeze({
  rpcCalls: 7,
  rpcInFlight: 3,
  modules: 16,
  moduleReturnBytes: 608,
  responseBytes: 4096,
});
const sentinel = "0x0000000000000000000000000000000000000001";
const guardSlot = "0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8";
const fallbackSlot = "0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5";
const address = z.lazy(() => safeTransactionSchema.shape.to);
const decimal = z.lazy(() => safeTransactionSchema.shape.nonce);
const hash = z
  .string()
  .length(66)
  .regex(/^0x[0-9a-fA-F]{64}$/)
  .transform((value): Hex => `0x${value.slice(2).toLowerCase()}`);
const quantity = z
  .string()
  .max(66)
  .regex(/^0x(?:0|[1-9a-fA-F][0-9a-fA-F]*)$/)
  .transform((value) => BigInt(value));
const header = z.object({ number: quantity, hash });
const reportedVersion = z
  .string()
  .min(1)
  .max(32)
  .regex(/^[\x20-\x7e]+$/);
export const safeExtensionsReferenceSchema = z.strictObject({
  chainId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  safe: address.refine((value) => value !== zeroAddress),
  version: safeVersionSchema,
});
const unavailableField = z.strictObject({ status: z.literal("unavailable") });
const addressObservation = z.discriminatedUnion("status", [
  unavailableField,
  z.strictObject({
    status: z.literal("observed"),
    address: address.refine((value) => value !== zeroAddress).nullable(),
  }),
]);
const moduleObservation = z.discriminatedUnion("status", [
  unavailableField,
  z.strictObject({
    status: z.literal("observed"),
    addresses: z
      .array(address)
      .max(16)
      .refine(
        (values) =>
          new Set(values).size === values.length &&
          values.every((value) => value !== zeroAddress && value !== sentinel),
      ),
    continuation: z.boolean(),
  }),
]);
const identity = {
  ...safeExtensionsReferenceSchema.shape,
  runtimeIdentity: z.literal("not_checked"),
  layoutBasis: z.literal("reported-version"),
};
const block = { blockNumber: decimal, blockHash: hash };
const observed = z
  .strictObject({
    ...identity,
    ...block,
    reportedVersion: safeVersionSchema,
    status: z.enum(["complete", "partial"]),
    guard: addressObservation,
    fallbackHandler: addressObservation,
    modules: moduleObservation,
  })
  .superRefine((value, context) => {
    const all =
      value.guard.status === "observed" &&
      value.fallbackHandler.status === "observed" &&
      value.modules.status === "observed" &&
      !value.modules.continuation;
    const any =
      value.guard.status === "observed" ||
      value.fallbackHandler.status === "observed" ||
      value.modules.status === "observed";
    const invalidContinuation =
      value.modules.status === "observed" &&
      value.modules.continuation &&
      value.modules.addresses.length !== 16;
    if (
      value.reportedVersion !== value.version ||
      !any ||
      (value.status === "complete") !== all ||
      invalidContinuation
    )
      context.addIssue({
        code: "custom",
        message: "Extension status does not match observed fields",
      });
  });
const optionalBlock = { blockNumber: decimal.optional(), blockHash: hash.optional() };
export const safeExtensionsObservationSchema = z.union([
  observed,
  z
    .strictObject({
      ...identity,
      ...optionalBlock,
      reportedVersion: reportedVersion.optional(),
      status: z.literal("unsupported"),
      reason: z.enum(["unsupported_version", "version_mismatch", "malformed_version"]),
    })
    .refine((value) => (value.blockNumber === undefined) === (value.blockHash === undefined)),
  z
    .strictObject({
      ...identity,
      ...optionalBlock,
      reportedVersion: reportedVersion.optional(),
      status: z.literal("unavailable"),
      reason: z.enum([
        "header_unavailable",
        "version_unavailable",
        "fields_unavailable",
        "header_changed",
      ]),
    })
    .refine((value) => (value.blockNumber === undefined) === (value.blockHash === undefined)),
]);
export type SafeExtensionsReference = z.infer<typeof safeExtensionsReferenceSchema>;
export type SafeExtensionsObservation = z.infer<typeof safeExtensionsObservationSchema>;
export type SafeExtensionsClient = Pick<PublicClient, "request">;
type ExtensionRequest = Extract<
  EIP1193Parameters<PublicRpcSchema>,
  { method: "eth_chainId" | "eth_getBlockByNumber" | "eth_call" | "eth_getStorageAt" }
>;
export interface SafeExtensionsReadOptions {
  signal?: { throwIfAborted(): void };
}

function bytes(input: unknown, maximum: number): Hex {
  if (
    typeof input !== "string" ||
    input.length > 2 + maximum * 2 ||
    !/^0x(?:[0-9a-fA-F]{2})*$/.test(input)
  )
    throw new Error("Invalid extension bytes");
  return `0x${input.slice(2).toLowerCase()}`;
}
function slotAddress(input: unknown) {
  const value = bytes(input, 32);
  if (value.length !== 66) throw new Error("Invalid storage word");
  const result = getAddress(`0x${value.slice(-40)}`);
  return { status: "observed", address: result === zeroAddress ? null : result } as const;
}
const moduleAbi = [{ type: "address[]" }, { type: "address" }] as const;
function modules(input: unknown, version: SafeVersion) {
  const value = bytes(input, SAFE_EXTENSIONS_LIMITS.moduleReturnBytes);
  if (value.length < 194 || BigInt(`0x${value.slice(2, 66)}`) !== 64n)
    throw new Error("Invalid module tuple");
  const count = BigInt(`0x${value.slice(130, 194)}`);
  if (count > 16n || value.length !== 2 + 192 + Number(count) * 64)
    throw new Error("Invalid module count");
  const [list, next] = decodeAbiParameters(moduleAbi, value);
  if (encodeAbiParameters(moduleAbi, [list, next]).toLowerCase() !== value)
    throw new Error("Noncanonical module tuple");
  const addresses = list.map((entry) => getAddress(entry));
  const cursor = getAddress(next);
  if (
    new Set(addresses).size !== addresses.length ||
    addresses.some((entry) => entry === zeroAddress || entry === sentinel) ||
    cursor === zeroAddress
  )
    throw new Error("Invalid module list");
  const continuation = cursor !== sentinel;
  if (
    continuation &&
    (addresses.length !== 16 ||
      (version === "1.3.0" ? addresses.includes(cursor) : addresses.at(-1) !== cursor))
  )
    throw new Error("Invalid module continuation");
  return { status: "observed", addresses, continuation } as const;
}
function versionResult(input: unknown): string {
  const value = bytes(input, 128);
  if (
    value.length < 130 ||
    BigInt(`0x${value.slice(2, 66)}`) !== 32n ||
    BigInt(`0x${value.slice(66, 130)}`) > 32n
  )
    throw new Error("Invalid reported version");
  const abi = [{ type: "string" }] as const;
  const [version] = decodeAbiParameters(abi, value);
  if (encodeAbiParameters(abi, [version]).toLowerCase() !== value)
    throw new Error("Noncanonical reported version");
  return reportedVersion.parse(version);
}

/** Numeric-height reads bracketed by matching headers, not hash-bound runtime identity or authorization. */
export async function readSafeExtensions(
  input: unknown,
  client: SafeExtensionsClient,
  options: SafeExtensionsReadOptions = {},
): Promise<SafeExtensionsObservation> {
  const reference = safeExtensionsReferenceSchema.parse(input);
  const check = () => options.signal?.throwIfAborted();
  async function request(parameters: ExtensionRequest): Promise<unknown> {
    check();
    try {
      const result = await client.request(parameters, { retryCount: 0 });
      check();
      return result;
    } catch (error) {
      check();
      throw error;
    }
  }
  const base = {
    ...reference,
    runtimeIdentity: "not_checked",
    layoutBasis: "reported-version",
  } as const;
  check();
  let chain: bigint;
  try {
    chain = quantity.parse(await request({ method: "eth_chainId" }));
  } catch {
    check();
    return safeExtensionsObservationSchema.parse({
      ...base,
      status: "unavailable",
      reason: "header_unavailable",
    });
  }
  check();
  if (chain !== BigInt(reference.chainId))
    throw new SafeReadError("chain_mismatch", "RPC chain does not match the requested chain");
  let initial: z.infer<typeof header>;
  try {
    initial = header.parse(
      await request({ method: "eth_getBlockByNumber", params: ["latest", false] }),
    );
  } catch {
    check();
    return safeExtensionsObservationSchema.parse({
      ...base,
      status: "unavailable",
      reason: "header_unavailable",
    });
  }
  check();
  const at = `0x${initial.number.toString(16)}` as Hex;
  const snapshot = { ...base, blockNumber: initial.number.toString(), blockHash: initial.hash };
  let rawVersion: unknown;
  try {
    rawVersion = await request({
      method: "eth_call",
      params: [{ to: reference.safe, data: "0xffa1ad74" }, at],
    });
  } catch {
    check();
    return safeExtensionsObservationSchema.parse({
      ...snapshot,
      status: "unavailable",
      reason: "version_unavailable",
    });
  }
  check();
  let version: string;
  try {
    version = versionResult(rawVersion);
  } catch {
    return safeExtensionsObservationSchema.parse({
      ...snapshot,
      status: "unsupported",
      reason: "malformed_version",
    });
  }
  const known = safeVersionSchema.safeParse(version);
  if (!known.success || version !== reference.version)
    return safeExtensionsObservationSchema.parse({
      ...snapshot,
      status: "unsupported",
      reportedVersion: version,
      reason: known.success ? "version_mismatch" : "unsupported_version",
    });
  const data: Hex = `0xcc2f8452${encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [sentinel, 16n]).slice(2)}`;
  async function field<T>(read: () => Promise<T>): Promise<T> {
    check();
    return read();
  }
  const fields = await Promise.allSettled([
    field(() =>
      request({ method: "eth_getStorageAt", params: [reference.safe, guardSlot, at] }).then(
        slotAddress,
      ),
    ),
    field(() =>
      request({ method: "eth_getStorageAt", params: [reference.safe, fallbackSlot, at] }).then(
        slotAddress,
      ),
    ),
    field(() =>
      request({ method: "eth_call", params: [{ to: reference.safe, data }, at] }).then((value) =>
        modules(value, reference.version),
      ),
    ),
  ]);
  check();
  let final: z.infer<typeof header>;
  try {
    final = header.parse(await request({ method: "eth_getBlockByNumber", params: [at, false] }));
  } catch {
    check();
    return safeExtensionsObservationSchema.parse({
      ...snapshot,
      reportedVersion: version,
      status: "unavailable",
      reason: "header_changed",
    });
  }
  check();
  if (final.number !== initial.number || final.hash !== initial.hash)
    return safeExtensionsObservationSchema.parse({
      ...snapshot,
      reportedVersion: version,
      status: "unavailable",
      reason: "header_changed",
    });
  const [guard, fallback, page] = fields;
  if (guard.status === "rejected" && fallback.status === "rejected" && page.status === "rejected")
    return safeExtensionsObservationSchema.parse({
      ...snapshot,
      reportedVersion: version,
      status: "unavailable",
      reason: "fields_unavailable",
    });
  const complete =
    guard.status === "fulfilled" &&
    fallback.status === "fulfilled" &&
    page.status === "fulfilled" &&
    !page.value.continuation;
  return safeExtensionsObservationSchema.parse({
    ...snapshot,
    reportedVersion: version,
    status: complete ? "complete" : "partial",
    guard: guard.status === "fulfilled" ? guard.value : { status: "unavailable" },
    fallbackHandler: fallback.status === "fulfilled" ? fallback.value : { status: "unavailable" },
    modules: page.status === "fulfilled" ? page.value : { status: "unavailable" },
  });
}
