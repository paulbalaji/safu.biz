import {
  attestSafeRuntime,
  readSafeExtensions,
  readSafeState,
  safeExtensionsObservationSchema,
  safeStateSchema,
  safeTransactionSchema,
  SAFE_EXTENSIONS_LIMITS,
  SafeReadError,
  UnsupportedSafeRuntimeError,
  type SafeExtensionsClient,
  type SafeRpcClient,
  type SafeRuntimeClient,
} from "@safu/core";
import {
  nativeCoordinationScopeSchema,
  type NativeCoordinationScope,
} from "@safu/core/native-coordination";
import { numberToHex, zeroAddress, type EIP1193RequestOptions, type RpcSchemaOverride } from "viem";
import { z } from "zod";
import { ApiError } from "./service-rpc.js";

export const NATIVE_SAFE_INFO_BYTES = 16 * 1024;
export const NATIVE_SAFE_INFO_ENVELOPE_BYTES = NATIVE_SAFE_INFO_BYTES + 256;
const maximumCalls = 17;
const maximumInFlight = 4;
const sentinel = "0x0000000000000000000000000000000000000001";
const address = safeTransactionSchema.shape.to;
const infoSchema = z
  .strictObject({
    address: nativeCoordinationScopeSchema.shape.safe,
    nonce: safeStateSchema.shape.nonce,
    threshold: safeStateSchema.shape.threshold,
    owners: safeStateSchema.shape.owners.refine(
      (owners) =>
        new Set(owners).size === owners.length &&
        owners.every((owner) => owner !== zeroAddress && owner !== sentinel),
    ),
    singleton: address.refine((value) => value !== zeroAddress),
    modules: z
      .array(address)
      .max(SAFE_EXTENSIONS_LIMITS.modules)
      .refine(
        (modules) =>
          new Set(modules).size === modules.length &&
          modules.every((module) => module !== zeroAddress && module !== sentinel),
      ),
    fallbackHandler: address,
    guard: address,
    version: safeStateSchema.shape.version.refine((version) => version !== "1.4.0"),
  })
  .refine((info) => info.threshold <= info.owners.length);
const envelopeSchema = z.strictObject({
  scope: nativeCoordinationScopeSchema,
  info: infoSchema,
});
const headerSchema = z.object({
  number: z
    .string()
    .max(66)
    .regex(/^0x(?:0|[1-9a-fA-F][0-9a-fA-F]*)$/)
    .transform((value) => BigInt(value)),
  hash: z
    .string()
    .length(66)
    .regex(/^0x[0-9a-fA-F]{64}$/)
    .transform((value) => value.toLowerCase()),
});
type Header = z.infer<typeof headerSchema>;
type NativeSafeInfoClient = SafeRpcClient & SafeExtensionsClient & SafeRuntimeClient;

/** The DO and front independently validate the same scoped DTO before SDK projection. */
export function parseNativeSafeInfoEnvelope(value: unknown, scope: NativeCoordinationScope) {
  const parsed = envelopeSchema.safeParse(value);
  if (
    !parsed.success ||
    parsed.data.scope.chainId !== scope.chainId ||
    parsed.data.scope.safe !== scope.safe ||
    parsed.data.info.address !== scope.safe ||
    new TextEncoder().encode(JSON.stringify(parsed.data.info)).length > NATIVE_SAFE_INFO_BYTES
  )
    throw new ApiError(503, "native_safe_info_response", "Unavailable");
  return parsed.data;
}

/** Fresh bounded snapshot only; it never authorizes signing, quorum or execution. */
export async function readNativeSafeInfo(
  input: unknown,
  client: NativeSafeInfoClient,
  signal: AbortSignal,
) {
  const started: Promise<unknown>[] = [];
  const snapshot: { opening?: Header } = {};
  let calls = 0;
  let inFlight = 0;
  function track<T>(start: () => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    if (calls >= maximumCalls || inFlight >= maximumInFlight)
      throw new ApiError(503, "native_safe_info_budget", "Unavailable");
    calls++;
    inFlight++;
    let pending: Promise<T>;
    try {
      pending = start();
    } catch (error) {
      inFlight--;
      throw error;
    }
    const settled = pending.finally(() => {
      inFlight--;
    });
    started.push(settled);
    return settled;
  }
  // Preserve viem's override, argument and result relationship for every tracked RPC.
  const requests: SafeExtensionsClient = {
    request: <
      Override extends RpcSchemaOverride | undefined,
      Params extends Parameters<typeof client.request<Override>>[0],
      Result,
    >(
      parameters: Params,
      options?: EIP1193RequestOptions,
    ) => track(() => client.request<Override, Params, Result>(parameters, options)),
  };
  const stateClient: SafeRpcClient = {
    getChainId: () => track(() => client.getChainId()),
    getBlockNumber: async () => {
      if (snapshot.opening) throw new ApiError(503, "native_safe_info_snapshot", "Unavailable");
      const opening = headerSchema.parse(
        await requests.request(
          { method: "eth_getBlockByNumber", params: ["latest", false] },
          { retryCount: 0 },
        ),
      );
      signal.throwIfAborted();
      snapshot.opening = opening;
      return opening.number;
    },
    readContract: (parameters) => track(() => client.readContract(parameters)),
  };
  const runtimeClient: SafeRuntimeClient = {
    getCode: (parameters) => track(() => client.getCode(parameters)),
    getStorageAt: (parameters) => track(() => client.getStorageAt(parameters)),
  };
  try {
    signal.throwIfAborted();
    const scope = nativeCoordinationScopeSchema.parse(input);
    const state = await readSafeState(scope, stateClient);
    signal.throwIfAborted();
    const opening = snapshot.opening;
    if (!opening || state.blockNumber !== opening.number)
      throw new ApiError(503, "native_safe_info_snapshot", "Unavailable");
    if (state.version === "1.4.0")
      throw new ApiError(422, "native_safe_info_unsupported", "Unavailable");
    const extensions = safeExtensionsObservationSchema.parse(
      await readSafeExtensions({ ...scope, version: state.version }, requests, { signal }),
    );
    signal.throwIfAborted();
    if (extensions.status === "unsupported")
      throw new ApiError(422, "native_safe_info_unsupported", "Unavailable");
    if (
      extensions.status !== "complete" ||
      extensions.guard.status !== "observed" ||
      extensions.fallbackHandler.status !== "observed" ||
      extensions.modules.status !== "observed" ||
      extensions.modules.continuation ||
      extensions.blockNumber !== opening.number.toString() ||
      extensions.blockHash !== opening.hash ||
      extensions.reportedVersion !== state.version
    )
      throw new ApiError(503, "native_safe_info_snapshot", "Unavailable");
    const runtime = await attestSafeRuntime({
      client: runtimeClient,
      safe: scope.safe,
      expectedVersion: state.version,
      blockNumber: opening.number,
      signal,
    });
    signal.throwIfAborted();
    const closing = headerSchema.parse(
      await requests.request(
        { method: "eth_getBlockByNumber", params: [numberToHex(opening.number), false] },
        { retryCount: 0 },
      ),
    );
    signal.throwIfAborted();
    if (
      closing.number !== opening.number ||
      closing.hash !== opening.hash ||
      calls !== maximumCalls
    )
      throw new ApiError(503, "native_safe_info_snapshot", "Unavailable");
    return parseNativeSafeInfoEnvelope(
      {
        scope,
        info: {
          address: scope.safe,
          nonce: state.nonce.toString(),
          threshold: state.threshold,
          owners: state.owners,
          singleton: runtime.singleton,
          modules: extensions.modules.addresses,
          fallbackHandler: extensions.fallbackHandler.address ?? zeroAddress,
          guard: extensions.guard.address ?? zeroAddress,
          version: state.version,
        },
      },
      scope,
    );
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ApiError) throw error;
    if (error instanceof UnsupportedSafeRuntimeError)
      throw new ApiError(422, "native_safe_info_unsupported", "Unavailable");
    if (error instanceof SafeReadError && error.code !== "chain_mismatch")
      throw new ApiError(422, "native_safe_info_unsupported", "Unavailable");
    throw new ApiError(503, "native_safe_info_unavailable", "Unavailable");
  } finally {
    // Keep the native owner's active slot until every physical method settles.
    await Promise.allSettled(started);
  }
}
