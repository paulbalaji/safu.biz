import { z } from "zod";
import {
  DISCOVERY_PAGE_SIZE,
  MAX_DISCOVERY_OFFSET,
  discoveryResponseSchema,
  safeTransactionSchema,
  type DiscoveryResponse,
} from "@safu/core";

// Observed Safe Config coverage, 2026-10-15. These are candidate indexes only.
// https://safe-config.safe.global/api/v1/chains/?limit=100
export const discoveryChainPrefixes: Readonly<Record<number, string>> = {
  1: "eth",
  8453: "base",
  42161: "arb1",
  10: "oeth",
  137: "pol",
  56: "bnb",
  43114: "avax",
  100: "gno",
  999: "hyper",
  4663: "robinhood",
  143: "monad",
  130: "unichain",
  59144: "linea",
  534352: "scr",
  324: "zksync",
  5000: "mantle",
  146: "sonic",
  80094: "berachain",
  57073: "ink",
  480: "wc",
  9745: "plasma",
  747474: "katana",
  11155111: "sep",
  84532: "basesep",
  46630: "robinhood-testnet",
};
const MAX_RESPONSE_BYTES = 128 * 1024;
const pageSchema = z.object({
  count: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  next: z.string().max(2048).nullable(),
  results: z.array(z.object({ address: safeTransactionSchema.shape.to })).max(DISCOVERY_PAGE_SIZE),
});

export async function discoverSafes(input: {
  owner: DiscoveryResponse["owner"];
  chainId: number;
  offset: number;
  prefix: string;
  signal: AbortSignal;
  fetcher: typeof fetch;
  apiKey?: string;
}): Promise<DiscoveryResponse> {
  const empty = (status: DiscoveryResponse["status"]): DiscoveryResponse => ({
    owner: input.owner,
    chainId: input.chainId,
    status,
    safes: [],
    nextOffset: null,
  });
  if (
    !/^[a-z0-9-]{1,40}$/.test(input.prefix) ||
    (input.apiKey !== undefined && !/^[A-Za-z0-9._-]{1,4096}$/.test(input.apiKey))
  ) {
    return empty("unavailable");
  }
  try {
    input.signal.throwIfAborted();
    const url = new URL(
      `https://api.safe.global/tx-service/${input.prefix}/api/v2/owners/${input.owner}/safes/`,
    );
    url.searchParams.set("limit", String(DISCOVERY_PAGE_SIZE));
    url.searchParams.set("offset", String(input.offset));
    const headers = new Headers({ Accept: "application/json" });
    if (input.apiKey) headers.set("Authorization", `Bearer ${input.apiKey}`);
    // Workers supports manual/follow, but rejects redirect: "error" before fetching.
    // Manual keeps credentials on the fixed origin; non-2xx responses fail below.
    const response = await input.fetcher.call(globalThis, url, {
      headers,
      signal: input.signal,
      redirect: "manual",
    });
    if (response.status === 429) {
      await response.body?.cancel();
      return empty("rate_limited");
    }
    if (!response.ok || response.redirected) {
      await response.body?.cancel();
      return empty("unavailable");
    }
    if (
      response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !==
      "application/json"
    ) {
      await response.body?.cancel();
      return empty("unavailable");
    }
    const declared = response.headers.get("content-length");
    if (declared && (!/^[0-9]+$/.test(declared) || Number(declared) > MAX_RESPONSE_BYTES)) {
      await response.body?.cancel();
      return empty("unavailable");
    }
    if (!response.body) return empty("unavailable");
    const bytes = new Uint8Array(MAX_RESPONSE_BYTES);
    let length = 0;
    await response.body.pipeTo(
      new WritableStream<Uint8Array>({
        write(chunk) {
          if (chunk.byteLength > MAX_RESPONSE_BYTES - length)
            throw new Error("Discovery response too large");
          bytes.set(chunk, length);
          length += chunk.byteLength;
        },
      }),
      { signal: input.signal },
    );
    input.signal.throwIfAborted();
    const page = pageSchema.parse(
      JSON.parse(
        new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
          bytes.subarray(0, length),
        ),
      ),
    );
    if (page.next !== null && page.results.length !== DISCOVERY_PAGE_SIZE)
      return empty("unavailable");
    const nextOffset = page.next === null ? null : input.offset + DISCOVERY_PAGE_SIZE;
    if (nextOffset !== null && nextOffset > MAX_DISCOVERY_OFFSET) return empty("unavailable");
    return discoveryResponseSchema.parse({
      owner: input.owner,
      chainId: input.chainId,
      status: "ok",
      safes: [...new Set(page.results.map((entry) => entry.address))],
      nextOffset,
    });
  } catch {
    // Network, source schema and stream failures are visible candidate-index failures.
    return empty("unavailable");
  }
}
