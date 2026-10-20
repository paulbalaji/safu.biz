import { assetPricesResponseSchema } from "@safu/core/asset-prices";
import { describe, expect, it } from "vitest";
import {
  reconcileAssetQuotes,
  settleAssetPricePage,
  type AssetPriceDisplayState,
} from "../src/asset-prices.js";

const tokenA = "0x1111111111111111111111111111111111111111";
const tokenB = "0x2222222222222222222222222222222222222222";
const observedAt = "2026-10-19T12:00:00.000Z";

function quotes(...entries: readonly { token: string | null; usd: string }[]) {
  return assetPricesResponseSchema.parse({
    chainId: 1,
    source: "alchemy-prices-api",
    retrievedAt: observedAt,
    quotes: entries.map((entry) => ({ ...entry, observedAt })),
  }).quotes;
}

describe("multi-page price display continuity", () => {
  it("replaces settled identities without dropping a still-pending page", () => {
    const previous = quotes(
      { token: null, usd: "100" },
      { token: tokenA, usd: "1" },
      { token: tokenB, usd: "2" },
    );
    const secondPage = quotes({ token: tokenB, usd: "22" });
    const started: AssetPriceDisplayState = {
      key: "scope:revision-2",
      displayKey: "scope",
      quotes: previous,
      refreshing: true,
    };
    expect(settleAssetPricePage(started, "scope:revision-1", [tokenB], secondPage, false)).toBe(
      started,
    );
    const afterSecond = settleAssetPricePage(started, started.key, [tokenB], secondPage, true);
    expect(afterSecond.quotes).toEqual([previous[0], previous[1], secondPage[0]]);
    expect(afterSecond.refreshing).toBe(true);

    const firstPage = quotes({ token: null, usd: "101" }, { token: tokenA, usd: "11" });
    const complete = settleAssetPricePage(
      afterSecond,
      started.key,
      [null, tokenA],
      firstPage,
      false,
    );
    expect(complete.refreshing).toBe(false);
    expect(new Map(complete.quotes.map((quote) => [quote.token, quote.usd]))).toEqual(
      new Map([
        [null, "101"],
        [tokenA, "11"],
        [tokenB, "22"],
      ]),
    );
  });

  it("removes only failed and unread identities after preserving a successful page", () => {
    const previous = quotes(
      { token: null, usd: "100" },
      { token: tokenA, usd: "1" },
      { token: tokenB, usd: "2" },
    );
    const firstPage = quotes({ token: null, usd: "101" }, { token: tokenA, usd: "11" });
    const current = reconcileAssetQuotes(previous, [null, tokenA], firstPage);
    expect(reconcileAssetQuotes(current, [tokenB], [])).toEqual(firstPage);
  });
});
