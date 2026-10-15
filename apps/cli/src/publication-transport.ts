import { createPublicClient, http } from "viem";

const MAX_RPC_RESPONSE_BYTES = 3 * 1024 * 1024;

/** The only new write path is deliberately restricted to a local Anvil chain. */
export function localPublicationUrl(input: string): string {
  const url = new URL(input);
  if (
    url.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  )
    throw new Error(
      "Proposal publication writes require a loopback HTTP Anvil RPC without credentials or a path",
    );
  return url.href;
}

export function publicationTransport(rpcUrl: string, signal?: AbortSignal) {
  const url = new URL(rpcUrl);
  if (!["http:", "https:"].includes(url.protocol))
    throw new Error("RPC URL must use HTTP or HTTPS");
  return http(rpcUrl, {
    retryCount: 0,
    timeout: 10_000,
    fetchOptions: { redirect: "error", ...(signal ? { signal } : {}) },
    fetchFn: async (input, init) => {
      const response = await fetch(input, init);
      const declared = response.headers.get("content-length");
      if (declared && (!/^[0-9]+$/.test(declared) || Number(declared) > MAX_RPC_RESPONSE_BYTES)) {
        await response.body?.cancel();
        throw new Error("Publication RPC response exceeds 3 MiB");
      }
      if (!response.body) throw new Error("Publication RPC response has no body");
      const bytes = new Uint8Array(MAX_RPC_RESPONSE_BYTES);
      let size = 0;
      await response.body.pipeTo(
        new WritableStream<Uint8Array>({
          write(chunk) {
            if (chunk.byteLength > MAX_RPC_RESPONSE_BYTES - size)
              throw new Error("Publication RPC response exceeds 3 MiB");
            bytes.set(chunk, size);
            size += chunk.byteLength;
          },
        }),
        init?.signal ? { signal: init.signal } : undefined,
      );
      const headers = new Headers(response.headers);
      headers.delete("content-encoding");
      headers.set("content-length", String(size));
      return new Response(bytes.subarray(0, size), {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    },
  });
}

export function publicationClient(rpcUrl: string, signal?: AbortSignal) {
  return createPublicClient({ ccipRead: false, transport: publicationTransport(rpcUrl, signal) });
}
