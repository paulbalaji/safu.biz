import { describe, expect, it, vi } from "vitest";
import { numberToHex } from "viem";
import type { TokenDiscoveryPage, TokenDiscoveryQuery } from "@safu/core/token-discovery";
import { AppError } from "../src/api.js";
import {
  ASSET_FAILURE_TTL_MS,
  ASSET_READ_TTL_MS,
  beginAssetTokenDisplay,
  createTokenSuggestionCache as createQuietTokenSuggestionCache,
  settleAssetTokenDisplay,
  type AssetTokenReadState,
} from "../src/assets-automation.js";

// Existing cache/lifecycle vectors isolate transport from the new quiet-window clock.
const createTokenSuggestionCache = (
  read?: Parameters<typeof createQuietTokenSuggestionCache>[0],
  now?: Parameters<typeof createQuietTokenSuggestionCache>[1],
) => createQuietTokenSuggestionCache(read, now, async () => {});

const scope = { chainId: 1, safe: numberToHex(1, { size: 20 }) };
const page = (query: TokenDiscoveryQuery): TokenDiscoveryPage => ({
  ...query,
  source: "alchemy-token-api",
  retrievedAt: "2026-10-16T00:00:00Z",
  candidates: [],
  examined: 0,
  nextPageKey: null,
  skipped: { zeroBalance: 0, failedBalance: 0, invalidEntry: 0, duplicate: 0 },
  labelsIncomplete: false,
});
const signal = () => new AbortController().signal;
function gate<T>() {
  let complete: ((value: T) => void) | undefined;
  const promise = new Promise<T>((resolve) => {
    complete = resolve;
  });
  return {
    promise,
    resolve(value: T) {
      if (!complete) throw new Error("Missing resolver");
      complete(value);
    },
  };
}
describe("bounded automatic first-page evidence", () => {
  it("shares in-flight work without letting one consumer cancel another", async () => {
    const held = gate<TokenDiscoveryPage>();
    const requests: TokenDiscoveryQuery[] = [];
    let requestSignal: AbortSignal | undefined;
    const cache = createTokenSuggestionCache(async (query, supplied) => {
      requests.push(query);
      requestSignal = supplied;
      return held.promise;
    });
    const first = new AbortController();
    const cancelled = cache.load(scope, "0", first.signal);
    const retained = cache.load(scope, "0", signal());
    await Promise.resolve();
    first.abort();
    await expect(cancelled).rejects.toThrow();
    expect(requestSignal?.aborted).toBe(false);
    held.resolve(page(scope));
    expect(await retained).toEqual(page(scope));
    expect(await cache.load(scope, "0", signal())).toEqual(page(scope));
    expect(requests).toEqual([scope]);
  });
  it("aborts abandoned work and does not turn context cancellation into a cached failure", async () => {
    const held = gate<TokenDiscoveryPage>();
    const requestSignals: AbortSignal[] = [];
    const cache = createTokenSuggestionCache(async (query, supplied) => {
      requestSignals.push(supplied);
      return requestSignals.length === 1 ? held.promise : page(query);
    });
    const control = new AbortController();
    const old = cache.load(scope, "0", control.signal);
    await vi.waitFor(() => expect(requestSignals).toHaveLength(1));
    control.abort();
    await expect(old).rejects.toThrow();
    expect(requestSignals[0]?.aborted).toBe(true);
    expect(await cache.load(scope, "0", signal())).toEqual(page(scope));
    held.resolve(page({ ...scope, chainId: 8453 }));
    await Promise.resolve();
    expect(await cache.load(scope, "0", signal())).toEqual(page(scope));
    expect(requestSignals).toHaveLength(2);
  });
  it("expires success at sixty seconds, separates chain/Safe and invalidates a new asset revision", async () => {
    let now = 1000;
    const requests: TokenDiscoveryQuery[] = [];
    const cache = createTokenSuggestionCache(
      async (query) => {
        requests.push(query);
        return page(query);
      },
      () => now,
    );
    await cache.load(scope, "0", signal());
    now += ASSET_READ_TTL_MS - 1;
    await cache.load(scope, "0", signal());
    expect(requests).toHaveLength(1);
    now += 1;
    await cache.load(scope, "0", signal());
    await cache.load({ ...scope, chainId: 8453 }, "0", signal());
    await cache.load({ ...scope, safe: numberToHex(2, { size: 20 }) }, "0", signal());
    await cache.load(scope, "1", signal());
    expect(requests).toHaveLength(5);
    cache.invalidate(scope);
    await cache.load(scope, "1", signal());
    expect(requests).toHaveLength(6);
  });
  it.each(["token_discovery_unsupported", "rate_limited", "authentication_required"])(
    "retains %s refusal without retry loops; explicit refresh or five minutes allows a retry",
    async (code) => {
      let now = 1000,
        calls = 0;
      const cache = createTokenSuggestionCache(
        async () => {
          calls++;
          throw new AppError("Source unavailable", code);
        },
        () => now,
      );
      await expect(cache.load(scope, "0", signal())).rejects.toThrow("Source unavailable");
      now += ASSET_FAILURE_TTL_MS - 1;
      await expect(cache.load(scope, "0", signal())).rejects.toThrow("Source unavailable");
      expect(calls).toBe(1);
      await expect(cache.load(scope, "foreground-refresh", signal())).rejects.toThrow(
        "Source unavailable",
      );
      expect(calls).toBe(1);
      now += 1;
      await expect(cache.load(scope, "0", signal())).rejects.toThrow();
      expect(calls).toBe(2);
      cache.invalidate(scope);
      await expect(cache.load(scope, "0", signal())).rejects.toThrow();
      expect(calls).toBe(3);
    },
  );
  it("rejects mismatched scope before caching evidence for another Safe", async () => {
    let calls = 0;
    const cache = createTokenSuggestionCache(async () => {
      calls++;
      return page({ ...scope, chainId: 8453 });
    });
    await expect(cache.load(scope, "0", signal())).rejects.toThrow("do not match");
    await expect(cache.load(scope, "0", signal())).rejects.toThrow("do not match");
    expect(calls).toBe(1);
  });
  it("bounds first-page scopes to 32 and keeps the recently revisited account", async () => {
    const requests: number[] = [];
    const cache = createTokenSuggestionCache(async (query) => {
      requests.push(query.chainId);
      return page(query);
    });
    await Array.from({ length: 32 }, (_, index) => index + 1).reduce(async (previous, chainId) => {
      await previous;
      await cache.load({ ...scope, chainId }, "0", signal());
    }, Promise.resolve());
    await cache.load(scope, "0", signal());
    await cache.load({ ...scope, chainId: 33 }, "0", signal());
    await cache.load(scope, "0", signal());
    expect(requests).toHaveLength(33);
    await cache.load({ ...scope, chainId: 2 }, "0", signal());
    expect(requests).toHaveLength(34);
  });
  it("a backwards wall clock cannot extend cached evidence indefinitely", async () => {
    let now = 1000,
      calls = 0;
    const cache = createTokenSuggestionCache(
      async (query) => {
        calls++;
        return page(query);
      },
      () => now,
    );
    await cache.load(scope, "0", signal());
    now = 500;
    await cache.load(scope, "0", signal());
    expect(calls).toBe(2);
  });
});

describe("scoped asset display continuity", () => {
  const token = numberToHex(2, { size: 20 });
  const otherSafe = numberToHex(3, { size: 20 });
  const reference = { ...scope, token };
  const observation = {
    snapshot: {
      ...reference,
      blockNumber: "1",
      blockHash: `0x${"11".repeat(32)}`,
      balance: "7",
      decimals: 0,
      symbol: "TKN",
    },
  } as const;
  const empty = (selectedScope: string, revision: string): AssetTokenReadState => ({
    scope: selectedScope,
    revision,
    results: {},
    displayResults: {},
    refreshing: false,
  });

  it("retains only exact-scope display evidence while a fresh revision remains non-authorizing", () => {
    const scopeKey = `${scope.chainId}:${scope.safe}`;
    const settled = settleAssetTokenDisplay(
      beginAssetTokenDisplay(empty(scopeKey, "0"), scopeKey, "0", {}, [reference], true),
      scopeKey,
      "0",
      { [token]: observation },
      token,
      observation,
      [reference],
    );
    const refreshing = beginAssetTokenDisplay(settled, scopeKey, "1", {}, [reference], true);
    expect(refreshing).toMatchObject({ results: {}, refreshing: true });
    expect(refreshing.displayResults).toEqual({ [token]: observation });
  });

  it("retains bounded same-scope display evidence while reads are disabled, then filters on resume", () => {
    const scopeKey = `${scope.chainId}:${scope.safe}`;
    const removed = numberToHex(4, { size: 20 });
    const settled = {
      ...empty(scopeKey, "0"),
      displayResults: { [token]: observation, [removed]: observation },
    };
    const hidden = beginAssetTokenDisplay(settled, scopeKey, "1", {}, [], false);
    expect(hidden).toMatchObject({ results: {}, refreshing: false });
    expect(hidden.displayResults).toEqual({ [token]: observation, [removed]: observation });
    const resumed = beginAssetTokenDisplay(hidden, scopeKey, "1", {}, [reference], true);
    expect(resumed).toMatchObject({ results: {}, refreshing: true });
    expect(resumed.displayResults).toEqual({ [token]: observation });
  });

  it("drops A on A-to-B and refuses late A revisions after returning to A", () => {
    const scopeA = `${scope.chainId}:${scope.safe}`;
    const scopeB = `${scope.chainId}:${otherSafe}`;
    const tokenB = { ...reference, safe: otherSafe };
    const a1 = settleAssetTokenDisplay(
      beginAssetTokenDisplay(empty(scopeA, "a1"), scopeA, "a1", {}, [reference], true),
      scopeA,
      "a1",
      { [token]: observation },
      token,
      observation,
      [reference],
    );
    const b = beginAssetTokenDisplay(a1, scopeB, "b1", {}, [tokenB], true);
    expect(b.displayResults).toEqual({});
    const a2 = beginAssetTokenDisplay(b, scopeA, "a2", {}, [reference], true);
    expect(a2.displayResults).toEqual({});
    expect(
      settleAssetTokenDisplay(a2, scopeA, "a1", { [token]: observation }, token, observation, [
        reference,
      ]),
    ).toBe(a2);
  });

  it("replaces optimistic display evidence with a settled current-revision failure", () => {
    const scopeKey = `${scope.chainId}:${scope.safe}`;
    const current = beginAssetTokenDisplay(
      { ...empty(scopeKey, "0"), displayResults: { [token]: observation } },
      scopeKey,
      "1",
      {},
      [reference],
      true,
    );
    const unavailable = { unavailable: "Current read failed." };
    const failed = settleAssetTokenDisplay(
      current,
      scopeKey,
      "1",
      { [token]: unavailable },
      token,
      unavailable,
      [reference],
    );
    expect(failed.displayResults).toEqual({ [token]: unavailable });
    expect(failed.refreshing).toBe(false);
  });
});
