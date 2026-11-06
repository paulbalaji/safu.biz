import { createPublicClient, http } from "viem";
import {
  attestSafeRuntime,
  inspectProposal,
  serializeProposalInspection,
  type SafeProposal,
} from "@safu/core";

export const RECOVERY_RPC_LIMITS = {
  requests: 16,
  responseBytes: 1024 * 1024,
  totalBytes: 4 * 1024 * 1024,
};
export const RECOVERY_HISTORY_RPC_LIMITS = { ...RECOVERY_RPC_LIMITS, requests: 28 };
const refusal =
  "Independent RPC check failed. Check the endpoint, CORS, chain and supported Safe runtime. No current-state result was retained.";

export function recoveryRpcUrl(input: string) {
  try {
    if (input.length > 2048) throw new Error("URL is too long");
    const url = new URL(input);
    const loopback = ["localhost", "127.0.0.1"].includes(url.hostname);
    if (
      (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
      url.username ||
      url.password ||
      url.hash
    )
      throw new Error("Invalid URL");
    return url.href;
  } catch {
    throw new Error(
      "Use HTTPS, or HTTP on localhost or 127.0.0.1, without a username, password or fragment.",
    );
  }
}

/** One explicit read-only operation; no provider URL or upstream error reaches the result. */
export function recoveryRpcClient(
  input: string,
  operationSignal: AbortSignal,
  purpose: "snapshot" | "history" = "snapshot",
) {
  const url = recoveryRpcUrl(input);
  const signal = AbortSignal.any([operationSignal, AbortSignal.timeout(25_000)]);
  let requests = 0;
  let totalBytes = 0;
  const limits = purpose === "history" ? RECOVERY_HISTORY_RPC_LIMITS : RECOVERY_RPC_LIMITS;
  const methods = new Set(
    purpose === "history"
      ? ["eth_chainId", "eth_getLogs", "eth_getTransactionReceipt", "eth_getBlockByNumber"]
      : [
          "eth_chainId",
          "eth_blockNumber",
          "eth_call",
          "eth_getCode",
          "eth_getStorageAt",
          "eth_getBlockByNumber",
        ],
  );
  return createPublicClient({
    ccipRead: false,
    batch: { multicall: false },
    transport: http(url, {
      retryCount: 0,
      timeout: 10_000,
      fetchFn: async (_input, init) => {
        const controller = new AbortController();
        const attempt = AbortSignal.any([signal, ...(init?.signal ? [init.signal] : [])]);
        const abort = () => controller.abort();
        attempt.addEventListener("abort", abort, { once: true });
        try {
          attempt.throwIfAborted();
          const body = init?.body;
          if (typeof body !== "string" || body.length > 512 * 1024) throw new Error(refusal);
          const request: unknown = JSON.parse(body);
          if (
            typeof request !== "object" ||
            request === null ||
            !("method" in request) ||
            typeof request.method !== "string" ||
            !methods.has(request.method) ||
            ++requests > limits.requests
          )
            throw new Error(refusal);
          const response = await fetch(url, {
            method: "POST",
            body,
            headers: { "content-type": "application/json" },
            signal: controller.signal,
            redirect: "error",
            credentials: "omit",
            referrerPolicy: "no-referrer",
            cache: "no-store",
          });
          const declared = response.headers.get("content-length");
          if (
            !response.ok ||
            response.redirected ||
            (declared !== null &&
              (!/^[0-9]+$/.test(declared) || Number(declared) > limits.responseBytes))
          ) {
            controller.abort();
            await response.body?.cancel();
            throw new Error(refusal);
          }
          if (!response.body) throw new Error(refusal);
          const bytes = new Uint8Array(limits.responseBytes);
          let size = 0;
          await response.body.pipeTo(
            new WritableStream<Uint8Array>({
              write(chunk) {
                totalBytes += chunk.byteLength;
                if (chunk.byteLength > bytes.length - size || totalBytes > limits.totalBytes) {
                  controller.abort();
                  throw new Error(refusal);
                }
                bytes.set(chunk, size);
                size += chunk.byteLength;
              },
            }),
            { signal: attempt },
          );
          attempt.throwIfAborted();
          return new Response(bytes.subarray(0, size), {
            headers: { "content-type": "application/json" },
          });
        } catch {
          controller.abort();
          throw new Error(refusal);
        } finally {
          attempt.removeEventListener("abort", abort);
        }
      },
    }),
  });
}

export async function inspectIndependent(proposal: SafeProposal, url: string, signal: AbortSignal) {
  const client = recoveryRpcClient(url, signal);
  try {
    let anchor: string | null = null;
    const state = await inspectProposal(proposal, {
      getChainId: client.getChainId,
      readContract: client.readContract,
      getBlockNumber: async () => {
        const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
        const block = await client.getBlock({ blockNumber, includeTransactions: false });
        anchor = block.hash;
        if (block.number !== blockNumber || !anchor || !/^0x[\da-fA-F]{64}$/.test(anchor))
          throw new Error(refusal);
        return blockNumber;
      },
    });
    signal.throwIfAborted();
    const runtime = await attestSafeRuntime({
      client,
      safe: proposal.safe,
      expectedVersion: state.version,
      blockNumber: state.blockNumber,
      signal,
    });
    const after = await client.getBlock({
      blockNumber: state.blockNumber,
      includeTransactions: false,
    });
    signal.throwIfAborted();
    if (!anchor || after.hash !== anchor || after.number !== state.blockNumber)
      throw new Error(refusal);
    return {
      inspection: serializeProposalInspection(state),
      blockHash: anchor,
      variant: runtime.variant,
    };
  } catch {
    throw new Error(refusal);
  }
}

export type IndependentObservation = Awaited<ReturnType<typeof inspectIndependent>>;
