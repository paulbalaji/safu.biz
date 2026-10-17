import { describe, expect, it } from "vitest";
import {
  assetPriceUsdSchema,
  assetPricesRequestSchema,
  assetPricesResponseSchema,
} from "../src/asset-prices.js";

const token = "0x1111111111111111111111111111111111111111";
describe("advisory asset price boundaries", () => {
  it("normalizes requested addresses and roundtrips a scoped nullable response", () => {
    expect(assetPricesRequestSchema.parse({ chainId: 1, tokens: [token], native: true })).toEqual({
      chainId: 1,
      tokens: [token],
      native: true,
    });
    const response = {
      chainId: 1,
      source: "alchemy-prices-api",
      retrievedAt: "2026-10-17T12:00:00.000Z",
      quotes: [
        { token: null, usd: "3100.125", observedAt: "2026-10-17T12:00:00.000Z" },
        { token, usd: null, observedAt: null },
      ],
    };
    expect(assetPricesResponseSchema.parse(JSON.parse(JSON.stringify(response)))).toEqual(response);
  });
  it.each([
    "0",
    "0.0",
    "-1",
    "1e10",
    "Infinity",
    "NaN",
    "01",
    ".5",
    "1.",
    "1".repeat(81),
    "0." + "1".repeat(37),
  ])("rejects invalid price %s", (usd) => {
    expect(assetPriceUsdSchema.safeParse(usd).success).toBe(false);
  });
  it.each([
    { chainId: 1, tokens: [], native: false },
    { chainId: 1, tokens: [token, token], native: false },
    { chainId: 1, tokens: ["0x0000000000000000000000000000000000000000"], native: false },
    { chainId: 1, tokens: Array.from({ length: 17 }, () => token), native: false },
    { chainId: 0, tokens: [], native: true },
  ])("rejects an invalid request", (input) => {
    expect(assetPricesRequestSchema.safeParse(input).success).toBe(false);
  });
  it("rejects duplicate identities and mismatched nullable timestamps", () => {
    const base = {
      chainId: 1,
      source: "alchemy-prices-api",
      retrievedAt: "2026-10-17T12:00:00.000Z",
    };
    expect(
      assetPricesResponseSchema.safeParse({
        ...base,
        quotes: [{ token, usd: "1", observedAt: null }],
      }).success,
    ).toBe(false);
    expect(
      assetPricesResponseSchema.safeParse({
        ...base,
        quotes: [
          { token, usd: null, observedAt: null },
          { token, usd: null, observedAt: null },
        ],
      }).success,
    ).toBe(false);
    expect(
      assetPricesResponseSchema.safeParse({
        ...base,
        quotes: Array.from({ length: 18 }, () => ({ token, usd: null, observedAt: null })),
      }).success,
    ).toBe(false);
  });
});
