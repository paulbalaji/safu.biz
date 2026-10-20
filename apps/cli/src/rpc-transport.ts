import { http } from "viem";

// A maximum-size Safe transaction (128 KiB calldata plus 256 EOA signatures)
// is below 300 KiB as JSON-RPC hex; owners and runtime code are smaller. Blocks
// or receipts exceeding this finite envelope are refused, never truncated.
export const MAX_CLI_RPC_RESPONSE_BYTES = 1024 * 1024;
const responseRefusal = "RPC response is unavailable or exceeds 1 MiB.";

/** Public reads may retry once; a wallet submission must never retry. */
export function boundedRpcTransport(
  rpcUrl: string,
  options: { retryCount: 0 | 1; signal?: AbortSignal },
) {
  let url: URL;
  try {
    url = new URL(rpcUrl);
  } catch {
    throw new Error("RPC URL must use HTTP or HTTPS");
  }
  if (!["http:", "https:"].includes(url.protocol))
    throw new Error("RPC URL must use HTTP or HTTPS");
  return http(rpcUrl, {
    retryCount: options.retryCount,
    timeout: 15_000,
    maxResponseBodySize: MAX_CLI_RPC_RESPONSE_BYTES,
    fetchOptions: { redirect: "error" },
    fetchFn: async (input, init) => {
      // Viem supplies its attempt deadline here. Retain caller cancellation even
      // when an individual request supplies a different signal.
      const signals = [options.signal, init?.signal].filter(
        (signal): signal is AbortSignal => signal !== undefined && signal !== null,
      );
      const signal = AbortSignal.any(signals);
      try {
        signal.throwIfAborted();
        const response = await fetch(input, { ...init, redirect: "error", signal });
        const declared = response.headers.get("content-length");
        if (
          response.redirected ||
          (response.status >= 300 && response.status < 400) ||
          (declared !== null &&
            (!/^[0-9]+$/.test(declared) || Number(declared) > MAX_CLI_RPC_RESPONSE_BYTES))
        ) {
          await response.body?.cancel();
          throw new Error(responseRefusal);
        }
        if (!response.body) throw new Error(responseRefusal);
        const bytes = new Uint8Array(MAX_CLI_RPC_RESPONSE_BYTES);
        let size = 0;
        await response.body.pipeTo(
          new WritableStream<Uint8Array>({
            write(chunk) {
              if (chunk.byteLength > MAX_CLI_RPC_RESPONSE_BYTES - size)
                throw new Error(responseRefusal);
              bytes.set(chunk, size);
              size += chunk.byteLength;
            },
          }),
          { signal },
        );
        const headers = new Headers(response.headers);
        headers.delete("content-encoding");
        headers.set("content-length", String(size));
        return new Response(bytes.subarray(0, size), {
          status: response.status,
          statusText: response.statusText,
          headers,
        });
      } catch {
        // Preserve Viem's timeout classification without exposing an abort reason.
        if (signal.aborted) throw new DOMException("RPC request aborted.", "AbortError");
        // Fetch and stream failures can reflect URL credentials or provider data.
        throw new Error(responseRefusal);
      }
    },
  });
}
