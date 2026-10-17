import { afterEach, describe, expect, it, vi } from "vitest";
import { numberToHex } from "viem";
import type { AssetPricesResponse } from "@safu/core/asset-prices";
import { api } from "./api.js";
import { ASSET_PRICE_MAX_AGE_MS, assetUsdLabel, priceTokenAddresses } from "./asset-prices.js";

const now = Date.parse("2026-10-17T12:00:00Z");
const token = "0x1111111111111111111111111111111111111111";
const other = "0x2222222222222222222222222222222222222222";
const quote: AssetPricesResponse["quotes"][number] = {
  token,
  usd: "2.5",
  observedAt: "2026-10-17T11:59:00Z",
};
const response = {
  chainId: 1,
  source: "alchemy-prices-api",
  retrievedAt: "2026-10-17T12:00:00Z",
  quotes: [quote],
};
afterEach(() => vi.unstubAllGlobals());

describe("indicative asset values", () => {
  it("multiplies exact base units and decimal prices before truncating cents", () => {
    expect(assetUsdLabel("1234567890123456789", 18, quote, now)).toBe("≈$3.08");
    expect(assetUsdLabel("999999999999999999", 18, { ...quote, usd: "1" }, now)).toBe("≈$0.99");
    expect(assetUsdLabel("1", 18, quote, now)).toBe("<$0.01");
    expect(assetUsdLabel("0", 18, quote, now)).toBe("≈$0.00");
    expect(assetUsdLabel("1000000", 0, { ...quote, usd: "1.234567" }, now)).toBe("≈$1.23M");
    expect(assetUsdLabel(String(2n ** 256n - 1n), 0, quote, now)).toBe("≥$1,000T");
  });

  it("omits unavailable, stale, future, or malformed quotes instead of inventing zero", () => {
    expect(assetUsdLabel("1", 0, undefined, now)).toBeUndefined();
    expect(assetUsdLabel("1", 0, { ...quote, usd: null, observedAt: null }, now)).toBeUndefined();
    for (const age of [ASSET_PRICE_MAX_AGE_MS, ASSET_PRICE_MAX_AGE_MS + 1, -1])
      expect(
        assetUsdLabel("1", 0, { ...quote, observedAt: new Date(now - age).toISOString() }, now),
      ).toBeUndefined();
    for (const usd of ["0", "-1", "1e9", "NaN", "1".repeat(81)])
      expect(assetUsdLabel("1", 0, { ...quote, usd }, now)).toBeUndefined();
    expect(assetUsdLabel("-1", 18, quote, now)).toBeUndefined();
    expect(assetUsdLabel("1", 256, quote, now)).toBeUndefined();
  });

  it("deduplicates case variants, sorts scope keys, and bounds visible addresses", () => {
    const addresses = Array.from({ length: 40 }, (_, index) =>
      numberToHex(index + 1, { size: 20 }),
    );
    expect(priceTokenAddresses([token, other, token])).toEqual([token, other]);
    expect(priceTokenAddresses(addresses)).toHaveLength(32);
    const mixed = "0xaAaAaAaaAaAaAaaAaAAAAAAAAaaaAaAaAaaAaaAa";
    expect(priceTokenAddresses([mixed, mixed.toLowerCase()])).toHaveLength(1);
  });
});

describe("price API boundary", () => {
  it("sends only public asset identities and propagates the caller's cancellation signal", async () => {
    const fetcher = vi.fn(async () => Response.json(response));
    vi.stubGlobal("fetch", fetcher);
    const control = new AbortController();
    expect(
      await api.assetPrices({ chainId: 1, tokens: [token], native: false }, control.signal),
    ).toEqual(response);
    expect(fetcher).toHaveBeenCalledWith(`/api/asset-prices?chainId=1&token=${token}`, {
      signal: control.signal,
    });
  });

  it.each([
    { ...response, chainId: 8453 },
    { ...response, quotes: [{ ...quote, token: other }] },
    { ...response, quotes: [{ ...quote, token: null }] },
    { ...response, quotes: [quote, { ...quote, token: other }] },
  ])("rejects quotes outside the exact requested scope", async (page) => {
    vi.stubGlobal("fetch", async () => Response.json(page));
    await expect(
      api.assetPrices({ chainId: 1, tokens: [token], native: false }, new AbortController().signal),
    ).rejects.toThrow("do not match");
  });

  it("refuses oversized or duplicated requests before any network call", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    await expect(
      api.assetPrices(
        { chainId: 1, tokens: [token, token], native: false },
        new AbortController().signal,
      ),
    ).rejects.toThrow();
    await expect(
      api.assetPrices(
        {
          chainId: 1,
          tokens: Array.from({ length: 17 }, (_, index) => numberToHex(index + 1, { size: 20 })),
          native: false,
        },
        new AbortController().signal,
      ),
    ).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("requires the explicit service capability and clears it when no longer advertised", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({ chains: [] }, { headers: { "X-Safu-Asset-Prices": "1" } }),
    );
    await api.chains(new AbortController().signal);
    expect(api.assetPricesAvailable()).toBe(true);
    vi.stubGlobal("fetch", async () => Response.json({ chains: [] }));
    await api.chains(new AbortController().signal);
    expect(api.assetPricesAvailable()).toBe(false);
  });
});
