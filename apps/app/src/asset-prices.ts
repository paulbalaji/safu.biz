import { useEffect, useState } from "react";
import { getAddress, type Address } from "viem";
import {
  ASSET_PRICE_LIMITS,
  assetPriceUsdSchema,
  assetPricesRequestSchema,
  assetPricesResponseSchema,
  type AssetPricesResponse,
} from "@safu/core/asset-prices";
import { api, AppError } from "./api.js";
import { waitForOptionalAssetRead } from "./optional-asset-read.js";

export const ASSET_PRICE_MAX_AGE_MS = ASSET_PRICE_LIMITS.maxAgeMs;
type Quote = AssetPricesResponse["quotes"][number];
export interface AssetPriceDisplayState {
  key: string;
  displayKey: string;
  quotes: Quote[];
  refreshing: boolean;
}

const quoteIdentity = (quote: Pick<Quote, "token">) => quote.token ?? "native";

export function reconcileAssetQuotes(
  current: readonly Quote[],
  settled: readonly (Address | null)[],
  replacements: readonly Quote[],
): Quote[] {
  const replaced = new Set(settled.map((token) => token ?? "native"));
  return [...current.filter((quote) => !replaced.has(quoteIdentity(quote))), ...replacements];
}

export function settleAssetPricePage(
  current: AssetPriceDisplayState,
  key: string,
  settled: readonly (Address | null)[],
  replacements: readonly Quote[],
  refreshing: boolean,
): AssetPriceDisplayState {
  return current.key === key
    ? {
        ...current,
        quotes: reconcileAssetQuotes(current.quotes, settled, replacements),
        refreshing,
      }
    : current;
}

export function freshAssetQuote(quote: Quote, now: number) {
  if (quote.usd === null || quote.observedAt === null) return false;
  const age = now - Date.parse(quote.observedAt);
  return Number.isFinite(age) && age >= 0 && age < ASSET_PRICE_MAX_AGE_MS;
}

export const ASSET_QUOTE_CACHE_TTL_MS = 60_000;
const MAX_QUOTE_ENTRIES = 64;

/** A fixed reader owns this cache. Quotes have asset identity, never Safe/balance authority. */
export function createAssetQuoteCache(
  read = api.assetPrices,
  now = Date.now,
  wait = waitForOptionalAssetRead,
) {
  const entries = new Map<string, { page: AssetPricesResponse; at: number }>();
  let invalidation = 0;
  function invalidate(chainId: number) {
    invalidation += 1;
    for (const [key, entry] of entries) if (entry.page.chainId === chainId) entries.delete(key);
  }
  async function load(input: Parameters<typeof api.assetPrices>[0], signal: AbortSignal) {
    signal.throwIfAborted();
    const parsed = assetPricesRequestSchema.parse(input);
    const request = { ...parsed, tokens: [...parsed.tokens].sort() };
    const key = JSON.stringify(request);
    const cached = entries.get(key);
    if (cached) {
      const age = now() - cached.at;
      if (
        age >= 0 &&
        age < ASSET_QUOTE_CACHE_TTL_MS &&
        cached.page.quotes.every((quote) => quote.usd === null || freshAssetQuote(quote, now()))
      ) {
        entries.delete(key);
        entries.set(key, cached);
        return cached.page;
      }
      entries.delete(key);
    }
    const revision = invalidation;
    await wait(signal);
    signal.throwIfAborted();
    const page = assetPricesResponseSchema.parse(await read(request, signal));
    signal.throwIfAborted();
    const expected = [...(request.native ? [null] : []), ...request.tokens];
    if (
      page.chainId !== request.chainId ||
      page.quotes.length !== expected.length ||
      page.quotes.some((quote, index) => quote.token !== expected[index])
    )
      throw new AppError("The prices do not match the requested assets.");
    if (
      revision === invalidation &&
      page.quotes.some((quote) => freshAssetQuote(quote, now())) &&
      page.quotes.every((quote) => quote.usd === null || freshAssetQuote(quote, now()))
    ) {
      if (entries.size >= MAX_QUOTE_ENTRIES) {
        const oldest = entries.keys().next().value;
        if (oldest !== undefined) entries.delete(oldest);
      }
      entries.set(key, { page, at: now() });
    }
    return page;
  }
  return { load, invalidate };
}
export const assetQuotes = createAssetQuoteCache();

/** Indicative display only. Integer arithmetic keeps uint256 balances out of floating point. */
export function assetUsdLabel(
  balance: string,
  decimals: number,
  quote: Quote | undefined,
  now = Date.now(),
): string | undefined {
  if (
    !quote ||
    !freshAssetQuote(quote, now) ||
    quote.usd === null ||
    balance.length > 78 ||
    !/^\d+$/.test(balance) ||
    !Number.isInteger(decimals) ||
    decimals < 0 ||
    decimals > 255 ||
    !assetPriceUsdSchema.safeParse(quote.usd).success
  )
    return undefined;
  const [whole = "0", fraction = ""] = quote.usd.split(".");
  const price = BigInt(whole + fraction);
  if (price <= 0n) return undefined;
  const units = BigInt(balance);
  const cents = (units * price * 100n) / 10n ** BigInt(decimals + fraction.length);
  if (units > 0n && cents === 0n) return "<$0.01";
  if (cents >= 100_000_000_000_000_000n) return "≥$1,000T";
  for (const [threshold, suffix] of [
    [100_000_000_000_000n, "T"],
    [100_000_000_000n, "B"],
    [100_000_000n, "M"],
  ] as const) {
    if (cents >= threshold) {
      const scaled = (cents * 100n) / threshold;
      return `$${scaled / 100n}.${String(scaled % 100n).padStart(2, "0")}${suffix}`;
    }
  }
  const dollars = String(cents / 100n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `$${dollars}.${String(cents % 100n).padStart(2, "0")}`;
}

export function priceTokenAddresses(tokens: readonly string[]): Address[] {
  const unique = new Set<Address>();
  for (const token of tokens) {
    unique.add(getAddress(token.toLowerCase()));
    if (unique.size === 32) break;
  }
  return [...unique].sort();
}

/** One bounded display read per visible asset set, without persistence or polling. */
export function useAssetPrices(
  chainId: number,
  tokens: readonly Address[],
  native: boolean,
  enabled: boolean,
  revision: string,
) {
  const addresses = priceTokenAddresses(tokens).join(",");
  const displayKey = `${chainId}:${native}:${addresses}`;
  const key = `${chainId}:${native}:${addresses}:${revision}`;
  const [state, setState] = useState<AssetPriceDisplayState>({
    key: "",
    displayKey: "",
    quotes: [],
    refreshing: false,
  });
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!enabled || !api.assetPricesAvailable() || (!addresses && !native)) return;
    setState((current) => ({
      key,
      displayKey,
      quotes: current.displayKey === displayKey ? current.quotes : [],
      refreshing: true,
    }));
    const control = new AbortController();
    const hidden = () => document.visibilityState === "hidden";
    const hide = () => {
      if (!hidden()) return;
      control.abort();
      setState((current) => (current.key === key ? { ...current, refreshing: false } : current));
    };
    document.addEventListener("visibilitychange", hide);
    const wanted = addresses ? addresses.split(",").map((address) => getAddress(address)) : [];
    async function load() {
      const offsets = Array.from(
        { length: Math.ceil(Math.max(wanted.length, 1) / ASSET_PRICE_LIMITS.tokens) },
        (_, index) => index * ASSET_PRICE_LIMITS.tokens,
      );
      await offsets.reduce<Promise<void>>(async (previous, offset) => {
        await previous;
        if (control.signal.aborted || hidden()) return;
        try {
          const page = await assetQuotes.load(
            {
              chainId,
              tokens: wanted.slice(offset, offset + ASSET_PRICE_LIMITS.tokens),
              native: native && offset === 0,
            },
            AbortSignal.any([control.signal, AbortSignal.timeout(10_000)]),
          );
          if (control.signal.aborted || hidden()) return;
          setState((current) =>
            settleAssetPricePage(
              current,
              key,
              page.quotes.map((quote) => quote.token),
              page.quotes,
              true,
            ),
          );
          setNow(Date.now());
        } catch {
          // A missing indicative quote never changes balance or transaction readiness.
          if (!control.signal.aborted) {
            const unread = [...(native && offset === 0 ? [null] : []), ...wanted.slice(offset)];
            setState((current) => settleAssetPricePage(current, key, unread, [], false));
          }
          control.abort();
        }
      }, Promise.resolve());
      if (!control.signal.aborted)
        setState((current) => settleAssetPricePage(current, key, [], [], false));
    }
    void load();
    return () => {
      control.abort();
      document.removeEventListener("visibilitychange", hide);
    };
  }, [key, displayKey, chainId, addresses, native, enabled]);
  useEffect(() => {
    const expiry = state.quotes
      .filter((quote) => freshAssetQuote(quote, now))
      .map((quote) => Date.parse(quote.observedAt ?? "") + ASSET_PRICE_MAX_AGE_MS)
      .sort((left, right) => left - right)[0];
    if (expiry === undefined) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(1, expiry - Date.now()));
    return () => window.clearTimeout(timer);
  }, [state, now]);
  const quotes =
    state.displayKey === displayKey
      ? state.quotes.filter((quote) => freshAssetQuote(quote, now))
      : [];
  return {
    quotes,
    refreshing:
      enabled &&
      api.assetPricesAvailable() &&
      (!!addresses || native) &&
      (state.key !== key || state.refreshing),
  };
}
