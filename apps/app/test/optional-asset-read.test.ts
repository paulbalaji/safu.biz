import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { numberToHex } from "viem";
import type { AssetPricesRequest, AssetPricesResponse } from "@safu/core/asset-prices";
import type { TokenDiscoveryQuery, TokenDiscoveryPage } from "@safu/core/token-discovery";
import { createAssetQuoteCache, ASSET_PRICE_MAX_AGE_MS } from "../src/asset-prices.js";
import { createTokenSuggestionCache } from "../src/assets-automation.js";
import { OPTIONAL_ASSET_QUIET_MS } from "../src/optional-asset-read.js";

const epoch = Date.parse("2026-10-19T00:00:00Z");
const token = numberToHex(1, { size: 20 });
const other = numberToHex(2, { size: 20 });
const request: AssetPricesRequest = { chainId: 1, native: true, tokens: [] };
const signal = () => new AbortController().signal;
function prices(input: AssetPricesRequest): AssetPricesResponse {
  return {
    chainId: input.chainId,
    source: "alchemy-prices-api",
    retrievedAt: new Date().toISOString(),
    quotes: [...(input.native ? [null] : []), ...input.tokens].map((address) => ({
      token: address,
      usd: "2",
      observedAt: new Date().toISOString(),
    })),
  };
}
function suggestions(input: TokenDiscoveryQuery): TokenDiscoveryPage {
  return {
    ...input,
    source: "alchemy-token-api",
    retrievedAt: new Date().toISOString(),
    candidates: [],
    examined: 0,
    nextPageKey: null,
    skipped: { zeroBalance: 0, failedBalance: 0, invalidEntry: 0, duplicate: 0 },
    labelsIncomplete: false,
  };
}
async function settled<T>(promise: Promise<T>) {
  await vi.advanceTimersByTimeAsync(OPTIONAL_ASSET_QUIET_MS);
  return promise;
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(epoch);
});
afterEach(() => vi.useRealTimers());

describe("optional asset quiet window", () => {
  it("A to B to A abandons obsolete suggestions before transport; a settled hit is immediate", async () => {
    const read = vi.fn(async (input: TokenDiscoveryQuery) => suggestions(input));
    const cache = createTokenSuggestionCache(read);
    const a = { chainId: 1, safe: token },
      b = { chainId: 1, safe: other };
    await [a, b].reduce<Promise<void>>(async (previous, scope) => {
      await previous;
      const control = new AbortController();
      const pending = cache.load(scope, "0", control.signal);
      const refusal = expect(pending).rejects.toThrow();
      await vi.advanceTimersByTimeAsync(100);
      control.abort();
      await refusal;
    }, Promise.resolve());
    const last = cache.load(a, "0", signal());
    await vi.advanceTimersByTimeAsync(249);
    expect(read).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await last).toEqual(suggestions(a));
    expect(read).toHaveBeenCalledOnce();
    await cache.load(a, "0", signal());
    expect(read).toHaveBeenCalledOnce();
  });
  it("price cancellation before the quiet window starts zero requests and clears its timer", async () => {
    const read = vi.fn(async (input: AssetPricesRequest) => prices(input));
    const cache = createAssetQuoteCache(read);
    const control = new AbortController();
    const pending = cache.load(request, control.signal);
    const refusal = expect(pending).rejects.toThrow();
    control.abort();
    await refusal;
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(read).not.toHaveBeenCalled();
  });
  it("deadline expiry during the quiet window cannot start a suggestion transport", async () => {
    const read = vi.fn(async (input: TokenDiscoveryQuery) => suggestions(input));
    const cache = createTokenSuggestionCache(read);
    const control = new AbortController();
    const pending = cache.load({ chainId: 1, safe: token }, "0", control.signal);
    const refusal = expect(pending).rejects.toThrow();
    setTimeout(() => control.abort(new Error("deadline")), 100);
    await vi.advanceTimersByTimeAsync(250);
    await refusal;
    expect(read).not.toHaveBeenCalled();
  });
});

describe("settled exact asset quote cache", () => {
  it("reuses identical observations across consumers, canonicalizes token order, expires at sixty seconds", async () => {
    const read = vi.fn(async (input: AssetPricesRequest) => prices(input));
    const cache = createAssetQuoteCache(read);
    const first = await settled(cache.load({ ...request, tokens: [other, token] }, signal()));
    expect(await cache.load({ ...request, tokens: [token, other] }, signal())).toEqual(first);
    expect(read).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(59_999);
    await cache.load({ ...request, tokens: [token, other] }, signal());
    expect(read).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    await settled(cache.load({ ...request, tokens: [other, token] }, signal()));
    expect(read).toHaveBeenCalledTimes(2);
  });
  it("separates chain, native inclusion, exact token set and reader instances", async () => {
    const read = vi.fn(async (input: AssetPricesRequest) => prices(input));
    const cache = createAssetQuoteCache(read);
    await [
      request,
      { ...request, chainId: 8453 },
      { ...request, tokens: [token] },
      { ...request, tokens: [token], native: false },
    ].reduce<Promise<void>>(async (previous, input) => {
      await previous;
      await settled(cache.load(input, signal()));
    }, Promise.resolve());
    await settled(createAssetQuoteCache(read).load(request, signal()));
    expect(read).toHaveBeenCalledTimes(5);
  });
  it.each([-1, ASSET_PRICE_MAX_AGE_MS])("never retains an observation with age %i", async (age) => {
    const read = vi.fn(async (input: AssetPricesRequest) => ({
      ...prices(input),
      quotes: [{ token: null, usd: "2", observedAt: new Date(Date.now() - age).toISOString() }],
    }));
    const cache = createAssetQuoteCache(read);
    await settled(cache.load(request, signal()));
    await settled(cache.load(request, signal()));
    expect(read).toHaveBeenCalledTimes(2);
  });
  it("does not cache a mixed packet containing a valid native quote and stale token quote", async () => {
    const read = vi.fn(async (input: AssetPricesRequest) => ({
      ...prices(input),
      quotes: [
        { token: null, usd: "2000", observedAt: new Date().toISOString() },
        {
          token,
          usd: "2",
          observedAt: new Date(Date.now() - ASSET_PRICE_MAX_AGE_MS).toISOString(),
        },
      ],
    }));
    const cache = createAssetQuoteCache(read);
    const input = { ...request, tokens: [token] };
    const first = await settled(cache.load(input, signal()));
    expect(first.quotes[0]?.usd).toBe("2000");
    await settled(cache.load(input, signal()));
    expect(read).toHaveBeenCalledTimes(2);
  });
  it("rejects mismatched chain or quote identity before cache admission", async () => {
    await [
      prices({ ...request, chainId: 8453 }),
      prices({ ...request, native: false, tokens: [token] }),
    ].reduce<Promise<void>>(async (previous, output) => {
      await previous;
      const read = vi.fn(async () => output);
      const cache = createAssetQuoteCache(read);
      const refusal = expect(cache.load(request, signal())).rejects.toThrow("do not match");
      await vi.advanceTimersByTimeAsync(250);
      await refusal;
      expect(read).toHaveBeenCalledOnce();
    }, Promise.resolve());
  });
  it("aborted ignored-signal responses cannot enter the cache", async () => {
    let complete: ((value: AssetPricesResponse) => void) | undefined;
    const read = vi.fn(
      (_input: AssetPricesRequest, _signal: AbortSignal) =>
        new Promise<AssetPricesResponse>((resolve) => {
          complete = resolve;
        }),
    );
    const cache = createAssetQuoteCache(read);
    const control = new AbortController();
    const pending = cache.load(request, control.signal);
    const refusal = expect(pending).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(250);
    control.abort();
    expect(read.mock.calls[0]?.[1].aborted).toBe(true);
    if (!complete) throw new Error("Missing held response");
    complete(prices(request));
    await refusal;
    read.mockImplementation(async (input) => prices(input));
    await settled(cache.load(request, signal()));
    expect(read).toHaveBeenCalledTimes(2);
  });
  it("explicit invalidation prevents held old reads repopulating the cache", async () => {
    let complete: ((value: AssetPricesResponse) => void) | undefined;
    const read = vi.fn(
      (_input: AssetPricesRequest, _signal: AbortSignal) =>
        new Promise<AssetPricesResponse>((resolve) => {
          complete = resolve;
        }),
    );
    const cache = createAssetQuoteCache(read);
    const pending = cache.load(request, signal());
    await vi.advanceTimersByTimeAsync(250);
    cache.invalidate(1);
    if (!complete) throw new Error("Missing held response");
    complete(prices(request));
    await pending;
    read.mockImplementation(async (input) => prices(input));
    await settled(cache.load(request, signal()));
    cache.invalidate(1);
    await settled(cache.load(request, signal()));
    expect(read).toHaveBeenCalledTimes(3);
  });
  it("does not retry a refusal or cache it as a quote", async () => {
    const read = vi.fn(async () => {
      throw new Error("busy");
    });
    const cache = createAssetQuoteCache(read);
    const refusal = expect(cache.load(request, signal())).rejects.toThrow("busy");
    await vi.advanceTimersByTimeAsync(250);
    await refusal;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(read).toHaveBeenCalledOnce();
  });
  it("bounds LRU entries to 64 and refuses cache reuse after a backward clock", async () => {
    const read = vi.fn(async (input: AssetPricesRequest) => prices(input));
    const cache = createAssetQuoteCache(read);
    await Array.from({ length: 64 }, (_, index) => index + 1).reduce<Promise<void>>(
      async (previous, chainId) => {
        await previous;
        await settled(cache.load({ ...request, chainId }, signal()));
      },
      Promise.resolve(),
    );
    await cache.load(request, signal());
    await settled(cache.load({ ...request, chainId: 65 }, signal()));
    await cache.load(request, signal());
    expect(read).toHaveBeenCalledTimes(65);
    await settled(cache.load({ ...request, chainId: 2 }, signal()));
    expect(read).toHaveBeenCalledTimes(66);
    vi.setSystemTime(epoch - 1000);
    await settled(cache.load(request, signal()));
    expect(read).toHaveBeenCalledTimes(67);
  });
});
