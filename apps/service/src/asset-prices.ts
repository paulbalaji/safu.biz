import {
  ASSET_PRICE_LIMITS,
  assetPriceUsdSchema,
  assetPricesResponseSchema,
  type AssetPricesRequest,
  type AssetPricesResponse,
} from "@safu/core/asset-prices";

const MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_CACHE_ENTRIES = 64;
const CACHE_TTL_MS = 60_000;
const TIMEOUT_MS = 3000;

// Only real mainnet native currencies are mapped. Test ETH, XDAI and ambiguous
// symbols never inherit a similarly named asset's price.
const nativeSymbols: Readonly<Record<number, string>> = {
  1: "ETH",
  8453: "ETH",
  42161: "ETH",
  10: "ETH",
  137: "POL",
  56: "BNB",
  43114: "AVAX",
  999: "HYPE",
  4663: "ETH",
  143: "MON",
  130: "ETH",
  59144: "ETH",
  534352: "ETH",
  324: "ETH",
  5000: "MNT",
  80094: "BERA",
  57073: "ETH",
  480: "ETH",
  1868: "ETH",
  9745: "XPL",
  747474: "ETH",
  81457: "ETH",
};
function object(input: unknown): input is Record<string, unknown> {
  return input !== null && typeof input === "object" && !Array.isArray(input);
}

export class AssetPricesError extends Error {
  readonly status = 502;
  readonly code = "asset_prices_unavailable";
  constructor() {
    super("USD estimates are unavailable. Asset balances are unaffected.");
  }
}

// Admission is shared with the service's existing indexed-read budget. Cache
// entries have fixed small envelopes: at most 17 quotes with bounded strings.
export function createAssetPriceLookup(options: { fetcher: typeof fetch; now: () => number }) {
  const cache = new Map<string, { value: AssetPricesResponse; expires: number }>();
  return async (
    request: AssetPricesRequest,
    apiKey: string | undefined,
    network: string | undefined,
    requestSignal: AbortSignal,
  ): Promise<AssetPricesResponse> => {
    requestSignal.throwIfAborted();
    const key = JSON.stringify(request);
    const cached = cache.get(key);
    if (cached && cached.expires > options.now()) return cached.value;
    const quotes: AssetPricesResponse["quotes"] = [
      ...(request.native ? [{ token: null, usd: null, observedAt: null }] : []),
      ...request.tokens.map((token) => ({ token, usd: null, observedAt: null })),
    ];
    const symbol = nativeSymbols[request.chainId];
    if (!apiKey || !network)
      return assetPricesResponseSchema.parse({
        chainId: request.chainId,
        source: "alchemy-prices-api",
        retrievedAt: new Date(options.now()).toISOString(),
        quotes,
      });
    const controller = new AbortController();
    const abort = () => controller.abort();
    requestSignal.addEventListener("abort", abort, { once: true });
    if (requestSignal.aborted) controller.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;

    async function packet(kind: "by-address" | "by-symbol"): Promise<unknown[]> {
      controller.signal.throwIfAborted();
      // Fixed origin/path, server credential and catalog network only. Provider
      // response URLs and error bodies are never reflected or followed.
      const url = new URL(`https://api.g.alchemy.com/prices/v1/${apiKey}/tokens/${kind}`);
      if (kind === "by-symbol" && symbol) url.searchParams.set("symbols", symbol);
      const response = await options.fetcher.call(globalThis, url, {
        method: kind === "by-address" ? "POST" : "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        ...(kind === "by-address"
          ? {
              body: JSON.stringify({
                addresses: request.tokens.map((address) => ({ network, address })),
              }),
            }
          : {}),
      });
      if (
        controller.signal.aborted ||
        !response.ok ||
        response.redirected ||
        response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !==
          "application/json"
      ) {
        await response.body?.cancel();
        throw new AssetPricesError();
      }
      const declared = response.headers.get("content-length");
      if (
        declared !== null &&
        (!/^[0-9]+$/.test(declared) || Number(declared) > MAX_RESPONSE_BYTES)
      ) {
        await response.body?.cancel();
        throw new AssetPricesError();
      }
      if (!response.body) throw new AssetPricesError();
      const bytes = new Uint8Array(MAX_RESPONSE_BYTES);
      let length = 0;
      await response.body.pipeTo(
        new WritableStream<Uint8Array>({
          write(chunk) {
            if (chunk.byteLength > MAX_RESPONSE_BYTES - length) throw new AssetPricesError();
            bytes.set(chunk, length);
            length += chunk.byteLength;
          },
        }),
        { signal: controller.signal },
      );
      controller.signal.throwIfAborted();
      const value: unknown = JSON.parse(
        new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
          bytes.subarray(0, length),
        ),
      );
      if (
        !object(value) ||
        !Array.isArray(value.data) ||
        value.data.length > ASSET_PRICE_LIMITS.tokens
      )
        throw new AssetPricesError();
      return value.data;
    }

    function apply(records: unknown[], kind: "by-address" | "by-symbol") {
      const seen = new Set<string>();
      for (const record of records) {
        if (!object(record) || (record.error !== null && record.error !== undefined)) continue;
        const token =
          kind === "by-symbol"
            ? null
            : typeof record.address === "string"
              ? record.address.toLowerCase()
              : undefined;
        if (
          token === undefined ||
          (kind === "by-symbol" ? record.symbol !== symbol : record.network !== network)
        )
          continue;
        const quote = quotes.find(
          (entry) =>
            entry.token?.toLowerCase() === token || (token === null && entry.token === null),
        );
        if (!quote) continue;
        const identity = token ?? "native";
        if (seen.has(identity)) {
          quote.usd = null;
          quote.observedAt = null;
          continue;
        }
        seen.add(identity);
        if (!Array.isArray(record.prices) || record.prices.length > 8) continue;
        const usd = record.prices.filter(
          (entry: unknown) =>
            object(entry) &&
            typeof entry.currency === "string" &&
            entry.currency.toLowerCase() === "usd",
        );
        if (usd.length !== 1) continue;
        const price: unknown = usd[0];
        if (!object(price)) continue;
        const parsed = assetPriceUsdSchema.safeParse(price.value);
        const observed =
          typeof price.lastUpdatedAt === "string" && price.lastUpdatedAt.length <= 40
            ? Date.parse(price.lastUpdatedAt)
            : Number.NaN;
        const age = options.now() - observed;
        if (
          !parsed.success ||
          !Number.isFinite(observed) ||
          age < 0 ||
          age > ASSET_PRICE_LIMITS.maxAgeMs
        )
          continue;
        quote.usd = parsed.data;
        quote.observedAt = new Date(observed).toISOString();
      }
    }
    async function load() {
      if (request.tokens.length) apply(await packet("by-address"), "by-address");
      if (request.native && symbol) apply(await packet("by-symbol"), "by-symbol");
      controller.signal.throwIfAborted();
      const value = assetPricesResponseSchema.parse({
        chainId: request.chainId,
        source: "alchemy-prices-api",
        retrievedAt: new Date(options.now()).toISOString(),
        quotes,
      });
      while (cache.size >= MAX_CACHE_ENTRIES) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) break;
        cache.delete(oldest);
      }
      cache.set(key, { value, expires: options.now() + CACHE_TTL_MS });
      return value;
    }
    try {
      return await Promise.race([
        load(),
        new Promise<never>((_, reject) => {
          onAbort = () => reject(new AssetPricesError());
          controller.signal.addEventListener("abort", onAbort, { once: true });
          if (controller.signal.aborted) onAbort();
          timer = setTimeout(() => {
            controller.abort();
          }, TIMEOUT_MS);
        }),
      ]);
    } catch {
      throw new AssetPricesError();
    } finally {
      clearTimeout(timer);
      if (onAbort) controller.signal.removeEventListener("abort", onAbort);
      requestSignal.removeEventListener("abort", abort);
    }
  };
}
