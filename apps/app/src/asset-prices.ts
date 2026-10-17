import { useEffect, useState } from "react";
import { getAddress, type Address } from "viem";
import {
  ASSET_PRICE_LIMITS,
  assetPriceUsdSchema,
  type AssetPricesResponse,
} from "@safu/core/asset-prices";
import { api } from "./api.js";

export const ASSET_PRICE_MAX_AGE_MS = ASSET_PRICE_LIMITS.maxAgeMs;
type Quote = AssetPricesResponse["quotes"][number];

export function freshAssetQuote(quote: Quote, now: number) {
  if (quote.usd === null || quote.observedAt === null) return false;
  const age = now - Date.parse(quote.observedAt);
  return Number.isFinite(age) && age >= 0 && age < ASSET_PRICE_MAX_AGE_MS;
}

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
      return `≈$${scaled / 100n}.${String(scaled % 100n).padStart(2, "0")}${suffix}`;
    }
  }
  const dollars = String(cents / 100n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `≈$${dollars}.${String(cents % 100n).padStart(2, "0")}`;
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
  const key = `${chainId}:${native}:${addresses}:${revision}`;
  const [state, setState] = useState<{ key: string; quotes: Quote[] }>({ key: "", quotes: [] });
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!enabled || !api.assetPricesAvailable() || (!addresses && !native)) return;
    const control = new AbortController();
    const hidden = () => document.visibilityState === "hidden";
    const hide = () => {
      if (hidden()) control.abort();
    };
    document.addEventListener("visibilitychange", hide);
    const wanted = addresses ? addresses.split(",").map((address) => getAddress(address)) : [];
    async function load() {
      const quotes: Quote[] = [];
      const offsets = Array.from(
        { length: Math.ceil(Math.max(wanted.length, 1) / ASSET_PRICE_LIMITS.tokens) },
        (_, index) => index * ASSET_PRICE_LIMITS.tokens,
      );
      await offsets.reduce<Promise<void>>(async (previous, offset) => {
        await previous;
        if (control.signal.aborted || hidden()) return;
        try {
          const page = await api.assetPrices(
            {
              chainId,
              tokens: wanted.slice(offset, offset + ASSET_PRICE_LIMITS.tokens),
              native: native && offset === 0,
            },
            AbortSignal.any([control.signal, AbortSignal.timeout(10_000)]),
          );
          if (control.signal.aborted || hidden()) return;
          quotes.push(...page.quotes);
          setState({ key, quotes: [...quotes] });
          setNow(Date.now());
        } catch {
          // A missing indicative quote never changes balance or transaction readiness.
          control.abort();
        }
      }, Promise.resolve());
    }
    void load();
    return () => {
      control.abort();
      document.removeEventListener("visibilitychange", hide);
    };
  }, [key, chainId, addresses, native, enabled]);
  useEffect(() => {
    const expiry = state.quotes
      .filter((quote) => freshAssetQuote(quote, now))
      .map((quote) => Date.parse(quote.observedAt ?? "") + ASSET_PRICE_MAX_AGE_MS)
      .sort((left, right) => left - right)[0];
    if (expiry === undefined) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(1, expiry - Date.now()));
    return () => window.clearTimeout(timer);
  }, [state, now]);
  return state.key === key ? state.quotes.filter((quote) => freshAssetQuote(quote, now)) : [];
}
