import { getAddress } from "viem";
import { describe, expect, it } from "vitest";
import type { SafeTokenSnapshot } from "@safu/core";
import {
  selectPortfolioTokens,
  summarizePortfolio,
  type AssetDiscoveryCoverage,
} from "../src/portfolio-summary.js";
const safe = getAddress("0x1111111111111111111111111111111111111111");
const token = getAddress("0x2222222222222222222222222222222222222222");
const second = getAddress("0x3333333333333333333333333333333333333333");
const now = Date.parse("2026-10-17T12:00:00Z");
const snapshot: SafeTokenSnapshot = {
  chainId: 1,
  safe,
  token,
  balance: "2500000",
  decimals: 6,
  symbol: "USD",
  blockNumber: "12",
  blockHash: `0x${"11".repeat(32)}`,
};
const quote = { token, usd: "1.25", observedAt: new Date(now).toISOString() };
const input = () => ({
  scope: { chainId: 1, safe },
  coverage: "complete" as AssetDiscoveryCoverage,
  native: {
    snapshot: { chainId: 1, safe, balance: "1000000000000000000", blockNumber: "12" },
    decimals: 18,
  },
  tokens: [{ token, snapshot }],
  prices: {
    chainId: 1,
    quotes: [{ token: null, usd: "3000", observedAt: new Date(now).toISOString() }, quote],
  },
});
describe("observed portfolio summary", () => {
  it("sums native and token USD with integer decimal arithmetic", () => {
    expect(summarizePortfolio(input(), now)).toMatchObject({
      label: "$3,003.12",
      cents: "300312",
      partial: false,
      valuedAssets: 2,
      missingAssets: 0,
    });
  });
  it("sums dust before truncating cents", () => {
    const value = input();
    value.native.snapshot.balance = "0";
    value.tokens = [
      { token, snapshot: { ...snapshot, balance: "6000" } },
      { token: second, snapshot: { ...snapshot, token: second, balance: "6000" } },
    ];
    value.prices.quotes = [
      { ...quote, usd: "1" },
      { ...quote, token: second, usd: "1" },
    ];
    expect(summarizePortfolio(value, now)).toMatchObject({
      cents: "1",
      label: "$0.01",
      partial: false,
    });
  });
  it.each([
    "missing",
    "stale",
    "future",
    "invalid",
    "mismatched-chain",
    "mismatched-token",
    "duplicate",
  ])("keeps %s quotes out of the total", (kind) => {
    const value = input();
    if (kind === "missing") value.prices.quotes.pop();
    if (kind === "stale")
      value.prices.quotes[1] = { ...quote, observedAt: new Date(now - 900000).toISOString() };
    if (kind === "future")
      value.prices.quotes[1] = { ...quote, observedAt: new Date(now + 1).toISOString() };
    if (kind === "invalid") value.prices.quotes[1] = { ...quote, usd: "NaN" };
    if (kind === "mismatched-chain") value.prices.chainId = 10;
    if (kind === "mismatched-token") value.prices.quotes[1] = { ...quote, token: second };
    if (kind === "duplicate") value.prices.quotes.push(quote);
    const result = summarizePortfolio(value, now);
    expect(result.partial).toBe(true);
    expect(result.missingAssets).toBeGreaterThan(0);
    expect(result.cents).toBe(kind === "mismatched-chain" ? undefined : "300000");
  });
  it.each(["chainId", "safe", "token"])(
    "rejects token observations with mismatched %s",
    (field) => {
      const value = input();
      value.tokens = [
        { token, snapshot: { ...snapshot, [field]: field === "chainId" ? 10 : second } },
      ];
      expect(summarizePortfolio(value, now)).toMatchObject({
        cents: "300000",
        partial: true,
        missingAssets: 1,
      });
    },
  );
  it("does not represent a zero native balance plus an unpriced holding as $0", () => {
    const value = input();
    value.native.snapshot.balance = "0";
    value.prices.quotes = [];
    expect(summarizePortfolio(value, now)).toMatchObject({
      label: "Price unavailable",
      partial: true,
    });
    expect(summarizePortfolio(value, now).cents).toBeUndefined();
  });
  it("can establish a mathematically zero observed portfolio without prices", () => {
    const value = input();
    value.native.snapshot.balance = "0";
    value.tokens = [{ token, snapshot: { ...snapshot, balance: "0" } }];
    value.prices.quotes = [];
    expect(summarizePortfolio(value, now)).toMatchObject({
      label: "$0.00",
      partial: false,
      cents: "0",
    });
  });
  it("does not turn a hidden positive candidate plus zero native balance into a complete zero", () => {
    const value = input();
    value.native.snapshot.balance = "0";
    expect(summarizePortfolio(value, now)).toMatchObject({ cents: "312", partial: false });
    const selection = selectPortfolioTokens(value.scope, [], [token], [token]);
    expect(selection.observedTokens).toEqual([]);
    const result = summarizePortfolio(
      { ...value, tokens: [], excludedAssets: selection.excludedAssets },
      now,
    );
    expect(result).toMatchObject({
      label: "Value unavailable",
      partial: true,
      coverage: "complete",
      valuedAssets: 1,
      missingAssets: 0,
      excludedAssets: 1,
    });
    expect(result.cents).toBeUndefined();
    expect(result.assetValues).toEqual([]);
  });
  it("keeps a positive observed subtotal partial when hidden candidates are excluded", () => {
    const value = input();
    const selection = selectPortfolioTokens(value.scope, [], [token], [token]);
    expect(
      summarizePortfolio({ ...value, tokens: [], excludedAssets: selection.excludedAssets }, now),
    ).toMatchObject({
      label: "$3,000.00",
      cents: "300000",
      partial: true,
      coverage: "complete",
      missingAssets: 0,
      excludedAssets: 1,
      totalAssets: 1,
    });
  });
  it("counts all hidden candidates once without adding reads or valuing their cached observations", () => {
    const value = input();
    const selection = selectPortfolioTokens(
      value.scope,
      [],
      [token, second, token],
      [token, token, second],
    );
    expect(selection).toEqual({ observedTokens: [], excludedAssets: 2 });
    expect(
      summarizePortfolio(
        { ...value, native: undefined, tokens: [], excludedAssets: selection.excludedAssets },
        now,
      ),
    ).toMatchObject({
      label: "Value unavailable",
      partial: true,
      totalAssets: 0,
      valuedAssets: 0,
      excludedAssets: 2,
    });
  });
  it("still observes a pinned candidate with a visit-hidden address instead of counting it as excluded", () => {
    const value = input();
    const reference = { ...value.scope, token };
    const selection = selectPortfolioTokens(value.scope, [reference], [token, token], [token]);
    expect(selection).toEqual({ observedTokens: [reference], excludedAssets: 0 });
    value.native.snapshot.balance = "0";
    value.tokens = [{ token, snapshot: { ...snapshot, balance: "0" } }];
    value.prices.quotes = [];
    expect(
      summarizePortfolio({ ...value, excludedAssets: selection.excludedAssets }, now),
    ).toMatchObject({ cents: "0", partial: false, excludedAssets: 0 });
  });
  it.each([
    { chainId: 10, safe },
    { chainId: 1, safe: second },
  ])(
    "does not carry excluded counts or tracked observations into another account scope",
    (scope) => {
      const previous = { chainId: 1, safe, token };
      expect(selectPortfolioTokens(scope, [previous], [], [token])).toEqual({
        observedTokens: [],
        excludedAssets: 0,
      });
      const selection = selectPortfolioTokens(scope, [], [second], [token]);
      expect(selection).toEqual({
        observedTokens: [{ ...scope, token: second }],
        excludedAssets: 0,
      });
    },
  );
  it.each(["pending", "partial", "unavailable"] as const)(
    "keeps underlying %s discovery coverage when assets are hidden",
    (coverage) => {
      const value = input();
      value.native.snapshot.balance = "0";
      const result = summarizePortfolio({ ...value, coverage, tokens: [], excludedAssets: 1 }, now);
      expect(result).toMatchObject({ coverage, partial: true, excludedAssets: 1 });
      expect(result.cents).toBeUndefined();
      expect(result.label).not.toBe("$0.00");
    },
  );
  it.each(["pending", "partial", "unavailable"] as const)(
    "does not represent an incomplete %s asset universe as zero",
    (coverage) => {
      const value = input();
      value.coverage = coverage;
      value.native.snapshot.balance = "0";
      value.tokens = [];
      value.prices.quotes = [];
      expect(summarizePortfolio(value, now)).toMatchObject({
        coverage,
        label:
          coverage === "pending"
            ? "Loading assets…"
            : coverage === "partial"
              ? "Value unavailable"
              : "Assets unavailable",
        partial: true,
        valuedAssets: 1,
        missingAssets: 0,
        totalAssets: 1,
      });
      expect(summarizePortfolio(value, now).cents).toBeUndefined();
      expect(summarizePortfolio(value, now).label).not.toBe("$0.00");
    },
  );
  it("retains a known positive value without inventing missing assets when discovery is unavailable", () => {
    const value = input();
    value.coverage = "unavailable";
    value.native.snapshot.balance = "0";
    expect(summarizePortfolio(value, now)).toMatchObject({
      label: "$3.12",
      cents: "312",
      coverage: "unavailable",
      partial: true,
      valuedAssets: 2,
      missingAssets: 0,
      totalAssets: 2,
    });
  });
  it("refuses duplicate asset observations and bounded-work violations", () => {
    const value = input();
    value.tokens.push({ token, snapshot });
    expect(summarizePortfolio(value, now).cents).toBeUndefined();
    value.tokens = Array.from({ length: 33 }, () => ({ token, snapshot }));
    expect(summarizePortfolio(value, now).cents).toBeUndefined();
  });
  it("formats uint256-sized balances without floating point overflow", () => {
    const value = input();
    value.tokens = [{ token, snapshot: { ...snapshot, balance: ((1n << 256n) - 1n).toString() } }];
    expect(summarizePortfolio(value, now).label).toBe("≥$1,000T");
  });
});
