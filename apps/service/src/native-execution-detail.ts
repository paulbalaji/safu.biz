import type { SafeMultisigTransactionListResponse } from "@safe-global/api-kit";
import {
  readOwnedVerifiedExecutedTransaction,
  nativeExecutedTransactionDetailSchema,
  type OwnedExecutionDetailClient,
  type VerifiedExecutedTransaction,
} from "@safu/core";
import type { NativeCoordinationRecord } from "@safu/core/native-coordination";
import { ApiError, configuredChains, type RpcBindings } from "./service-rpc.js";
import { createPublicClient, http, defineChain } from "viem";
import { z } from "zod";
import {
  EXECUTION_DETAIL_ENTRY_TRACER,
  ExecutionEvidenceUnavailable,
  UnsupportedSafeRuntimeError,
} from "@safu/core";
export async function verifyNativeExecutedTransaction(
  proposal: NativeCoordinationRecord["proposal"],
  transactionHash: NativeCoordinationRecord["proposal"]["safeTxHash"],
  client: OwnedExecutionDetailClient,
  signal: AbortSignal,
  profile = "owned-geth-path-v7",
) {
  try {
    if (profile !== "owned-geth-path-v7" && profile !== "owned-geth-path-safe130l2-v1")
      throw new ApiError(501, "native_compat_unsupported", "Unavailable");
    return await readOwnedVerifiedExecutedTransaction(
      proposal,
      transactionHash,
      client,
      signal,
      profile === "owned-geth-path-safe130l2-v1" ? "safe-l2-1.3.0" : "safe-1.5.0",
    );
  } catch (error) {
    if (
      error instanceof ExecutionEvidenceUnavailable ||
      error instanceof UnsupportedSafeRuntimeError
    )
      throw new ApiError(501, "native_compat_unsupported", "Unavailable");
    throw error;
  }
}

export function createOwnedNativeExecutionClient(
  env: RpcBindings & { SAFU_NATIVE_EXECUTION_PROFILE?: string },
  chainId: number,
  signal: AbortSignal,
): OwnedExecutionDetailClient {
  if (
    (env.SAFU_NATIVE_EXECUTION_PROFILE !== "owned-geth-path-v7" &&
      env.SAFU_NATIVE_EXECUTION_PROFILE !== "owned-geth-path-safe130l2-v1") ||
    chainId !== 1337
  )
    throw new ApiError(501, "native_compat_unsupported", "Unavailable");
  const configured = configuredChains(env).find((chain) => chain.chainId === chainId);
  if (!configured) throw new ApiError(501, "native_compat_unsupported", "Unavailable");
  const url = new URL(configured.rpcUrl);
  if (
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    !url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  )
    throw new ApiError(501, "native_compat_unsupported", "Unavailable");
  let calls = 0,
    traces = 0,
    requestBytes = 0,
    responseBytes = 0,
    active = false;
  const callSchema = z.strictObject({
    jsonrpc: z.literal("2.0"),
    id: z.union([z.number().int().nonnegative(), z.string().max(80)]),
    method: z.enum([
      "eth_chainId",
      "eth_getTransactionByHash",
      "eth_getTransactionReceipt",
      "eth_getBlockByNumber",
      "eth_getBlockByHash",
      "eth_blockNumber",
      "debug_traceTransaction",
    ]),
    params: z.array(z.unknown()).max(2).optional(),
  });
  async function finiteFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    signal.throwIfAborted();
    if (active || ++calls > 9) throw new ApiError(503, "native_execution_budget", "Unavailable");
    if (String(input) !== url.href || typeof init?.body !== "string")
      throw new ApiError(503, "native_execution_request", "Unavailable");
    const wire = new TextEncoder().encode(init.body);
    if (wire.byteLength > 4096 || (requestBytes += wire.byteLength) > 32768)
      throw new ApiError(503, "native_execution_budget", "Unavailable");
    const request = callSchema.parse(JSON.parse(init.body));
    if (request.method === "debug_traceTransaction" && ++traces > 1)
      throw new ApiError(503, "native_execution_budget", "Unavailable");
    const combined = AbortSignal.any([
      signal,
      AbortSignal.timeout(1000),
      ...(init.signal ? [init.signal] : []),
    ]);
    active = true;
    try {
      const response = await fetch(input, {
        ...init,
        method: "POST",
        redirect: "manual",
        signal: combined,
      });
      const declared = response.headers.get("content-length");
      if (
        response.status !== 200 ||
        response.redirected ||
        (declared !== null && (!/^[0-9]+$/.test(declared) || Number(declared) > 262144))
      ) {
        await response.body?.cancel();
        throw new Error("native_rpc_response");
      }
      if (!response.body) throw new Error("native_rpc_response");
      const bytes = new Uint8Array(262144);
      let size = 0;
      await response.body.pipeTo(
        new WritableStream<Uint8Array>({
          write(chunk) {
            if (
              chunk.byteLength > bytes.byteLength - size ||
              (responseBytes += chunk.byteLength) > 524288
            )
              throw new Error("native_rpc_size");
            bytes.set(chunk, size);
            size += chunk.byteLength;
          },
        }),
        { signal: combined },
      );
      const headers = new Headers(response.headers);
      headers.delete("content-encoding");
      headers.set("content-length", String(size));
      return new Response(bytes.subarray(0, size), { status: 200, headers });
    } catch {
      if (combined.aborted) throw new DOMException("Native execution read aborted.", "AbortError");
      throw new ApiError(503, "native_execution_read", "Unavailable");
    } finally {
      active = false;
    }
  }
  const chain = defineChain({
    id: 1337,
    name: "Owned Geth",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [url.href] } },
  });
  const client = createPublicClient({
    chain,
    cacheTime: 0,
    transport: http(url.href, {
      retryCount: 0,
      timeout: 1000,
      maxResponseBodySize: 262144,
      fetchOptions: { redirect: "manual", signal },
      fetchFn: finiteFetch,
    }),
  });
  return {
    ...client,
    traceTransaction: async (transactionHash, actionSignal) => {
      actionSignal.throwIfAborted();
      const id = "safu-native-execution-entry";
      const response = await finiteFetch(url.href, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id,
          method: "debug_traceTransaction",
          params: [transactionHash, { tracer: EXECUTION_DETAIL_ENTRY_TRACER, timeout: "1s" }],
        }),
        signal: actionSignal,
      });
      const value: unknown = JSON.parse(await response.text());
      return z
        .strictObject({ jsonrpc: z.literal("2.0"), id: z.literal(id), result: z.unknown() })
        .parse(value).result;
    },
  };
}

// API Kit 5.0.4 uses this same public item type for getTransaction.
type TransactionDetail = SafeMultisigTransactionListResponse["results"][number];
export function nativeExecutedTransactionDetail(
  record: NativeCoordinationRecord,
  verified: VerifiedExecutedTransaction,
  signal: AbortSignal,
) {
  const reference = record.executionReference;
  if (
    !reference ||
    reference.transactionHash !== verified.transactionHash ||
    record.proposal.safeTxHash !== verified.proposal.safeTxHash
  )
    throw new Error("native_reference_identity");
  const date = (milliseconds: number) => {
    if (!Number.isSafeInteger(milliseconds)) throw new Error("native_date");
    return new Date(milliseconds).toISOString();
  };
  const seconds = Number(verified.blockTimestamp);
  if (!Number.isSafeInteger(seconds) || !Number.isSafeInteger(seconds * 1000))
    throw new Error("native_date");
  const modified = Math.max(
    reference.attachedAt,
    ...record.confirmations.map((c) => c.confirmedAt),
  );
  const value = {
    safe: record.proposal.safe,
    ...record.proposal.transaction,
    safeTxHash: record.proposal.safeTxHash,
    executionDate: date(seconds * 1000),
    submissionDate: date(record.createdAt),
    modified: date(modified),
    blockNumber: verified.blockNumber,
    transactionHash: verified.transactionHash,
    executor: verified.executor,
    proposer: null,
    proposedByDelegate: null,
    isExecuted: true,
    isSuccessful: verified.isSuccessful,
    ethGasPrice: verified.ethGasPrice,
    maxFeePerGas: null,
    maxPriorityFeePerGas: null,
    gasUsed: null,
    fee: null,
    origin: "",
    confirmationsRequired: verified.historicalThreshold,
    trusted: false,
    signatures: null,
  } satisfies TransactionDetail;
  // confirmations intentionally omitted: retained admission history is a separate existing endpoint.
  if (new TextEncoder().encode(JSON.stringify(value)).byteLength > 16384)
    throw new ApiError(503, "native_response", "Unavailable");
  signal.throwIfAborted();
  return nativeExecutedTransactionDetailSchema.parse(value);
}
