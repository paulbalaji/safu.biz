import { createClient, custom, http, type EIP1193RequestOptions } from "viem";
import type { SafeTokenClient } from "@safu/core";

const MAX_TOKEN_CALL_BYTES = 4096;
const MAX_HEADER_BYTES = 1024 * 1024;

/** Token return data is small; full block headers retain the existing RPC bound. */
export function createTokenClient(rpcUrl: string, signal: AbortSignal): SafeTokenClient {
  function transport(limit: number, methods: string[]) {
    return http(rpcUrl, {
      timeout: 5000,
      retryCount: 0,
      maxResponseBodySize: limit,
      onFetchResponse: async (response) => {
        if (Number(response.headers.get("content-length")) > limit) {
          await response.body?.cancel();
          throw new Error("RPC response exceeds size limit");
        }
      },
      fetchOptions: { signal, redirect: "manual" },
      methods: { include: methods },
    });
  }
  const headers = transport(MAX_HEADER_BYTES, ["eth_chainId", "eth_getBlockByNumber"]);
  const calls = transport(MAX_TOKEN_CALL_BYTES, ["eth_call"]);
  return createClient({
    transport: (parameters) => {
      const headerTransport = headers(parameters);
      const callTransport = calls(parameters);
      return custom(
        {
          request: (
            request: { method: string; params?: unknown },
            options?: EIP1193RequestOptions,
          ) =>
            request.method === "eth_call"
              ? callTransport.request(request, options)
              : headerTransport.request(request, options),
        },
        {
          retryCount: 0,
          methods: { include: ["eth_chainId", "eth_getBlockByNumber", "eth_call"] },
        },
      )(parameters);
    },
  });
}
