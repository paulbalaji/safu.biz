import { createPublicClient, http, type PublicClient } from "viem";

export const PUBLICATION_RPC_RESPONSE_BYTES = 3 * 1024 * 1024;
export const PUBLICATION_OPERATION_MS = 30_000;
export type PublicationBackendClient = Pick<
  PublicClient,
  | "getChainId"
  | "getBlockNumber"
  | "getBlock"
  | "getCode"
  | "readContract"
  | "getTransactionReceipt"
  | "getTransaction"
  | "request"
  | "estimateGas"
>;

/** Server configuration only. Never pass a request-supplied provider URL here. */
export function createPublicationClient(rpcUrl: string, signal: AbortSignal) {
  return createPublicClient({
    ccipRead: false,
    transport: http(rpcUrl, {
      timeout: 10_000,
      retryCount: 0,
      maxResponseBodySize: PUBLICATION_RPC_RESPONSE_BYTES,
      fetchOptions: { signal, redirect: "manual" },
      onFetchResponse: async (response) => {
        if (Number(response.headers.get("content-length")) > PUBLICATION_RPC_RESPONSE_BYTES) {
          await response.body?.cancel();
          throw new Error("Publication RPC response exceeds its byte limit");
        }
      },
      methods: {
        include: [
          "eth_chainId",
          "eth_blockNumber",
          "eth_getBlockByNumber",
          "eth_getBlockByHash",
          "eth_getCode",
          "eth_call",
          "eth_getTransactionReceipt",
          "eth_getTransactionByHash",
          "eth_getLogs",
          "eth_estimateGas",
        ],
      },
    }),
  });
}

/** One deadline covers RPC, crypto and storage; consumers check it before queued phases. */
export async function withPublicationOperation<T>(
  action: (signal: AbortSignal) => Promise<T>,
  parent?: AbortSignal,
): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  parent?.addEventListener("abort", abort, { once: true });
  if (parent?.aborted) controller.abort();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    controller.signal.throwIfAborted();
    const interrupted = new Promise<never>((_, reject) => {
      const fail = () => reject(new Error("Publication operation cancelled or timed out"));
      controller.signal.addEventListener("abort", fail, { once: true });
      timer = setTimeout(() => controller.abort(), PUBLICATION_OPERATION_MS);
    });
    const result = await Promise.race([action(controller.signal), interrupted]);
    controller.signal.throwIfAborted();
    return result;
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener("abort", abort);
    controller.abort();
  }
}
