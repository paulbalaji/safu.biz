import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { TokenDiscoveryPage, TokenDiscoveryQuery } from "@safu/core/token-discovery";
import { api, AppError } from "../src/api.js";
import { createTokenSuggestionCache } from "../src/assets-automation.js";
import {
  TokenDiscovery,
  tokenDiscoveryCoverage,
  tokenDiscoveryFailure,
} from "../src/components/TokenDiscovery.js";

const safe = "0x1111111111111111111111111111111111111111";
const token = "0x2222222222222222222222222222222222222222";
const cursor = "opaque +/&?cursor";
const page: TokenDiscoveryPage = {
  chainId: 1,
  safe,
  source: "alchemy-token-api",
  retrievedAt: "2026-10-15T00:00:00Z",
  candidates: [{ token, symbol: "<img src=x>" }],
  nextPageKey: cursor,
  examined: 1,
  skipped: { zeroBalance: 0, failedBalance: 0, invalidEntry: 0, duplicate: 0 },
  labelsIncomplete: false,
};
afterEach(() => vi.unstubAllGlobals());

describe("token suggestion boundary", () => {
  it("distinguishes pending, complete, partial and unavailable discovery coverage", () => {
    const state = {
      pages: [] as TokenDiscoveryPage[],
      pending: false,
      cancelled: false,
      failed: false,
      repeatedCursor: false,
    };
    expect(tokenDiscoveryCoverage(state)).toBe("pending");
    expect(tokenDiscoveryCoverage({ ...state, failed: true })).toBe("unavailable");
    expect(tokenDiscoveryCoverage({ ...state, cancelled: true })).toBe("unavailable");
    expect(tokenDiscoveryCoverage({ ...state, failed: true, pending: true })).toBe("pending");
    expect(tokenDiscoveryCoverage({ ...state, pages: [{ ...page, nextPageKey: null }] })).toBe(
      "complete",
    );
    expect(tokenDiscoveryCoverage({ ...state, pages: [page] })).toBe("partial");
    expect(
      tokenDiscoveryCoverage({
        ...state,
        pages: [{ ...page, nextPageKey: null }],
        failed: true,
      }),
    ).toBe("partial");
    expect(
      tokenDiscoveryCoverage({
        ...state,
        pages: [{ ...page, nextPageKey: null }],
        repeatedCursor: true,
      }),
    ).toBe("partial");
    expect(
      tokenDiscoveryCoverage({
        ...state,
        pages: [{ ...page, nextPageKey: null }],
        pending: true,
      }),
    ).toBe("partial");
    for (const skipped of [
      { ...page.skipped, failedBalance: 1 },
      { ...page.skipped, invalidEntry: 1 },
    ])
      expect(
        tokenDiscoveryCoverage({
          ...state,
          pages: [{ ...page, nextPageKey: null, skipped }],
        }),
      ).toBe("partial");
    expect(
      tokenDiscoveryCoverage({
        ...state,
        pages: [
          { ...page, skipped: { ...page.skipped, failedBalance: 1 } },
          { ...page, nextPageKey: null },
        ],
      }),
    ).toBe("partial");
    expect(
      tokenDiscoveryCoverage({
        ...state,
        pages: [{ ...page, nextPageKey: null, labelsIncomplete: true }],
      }),
    ).toBe("complete");
  });
  it("keeps server rendering side-effect-free while exposing the automatic assets region", () => {
    const unexpected = () => {
      throw new Error("Unexpected discovery work");
    };
    vi.stubGlobal("fetch", unexpected);
    const markup = renderToStaticMarkup(
      <TokenDiscovery
        safe={{
          chainId: 1,
          safe,
          version: "1.5.0",
          nonce: "0",
          blockNumber: "1",
          owners: [safe],
          threshold: 1,
        }}
        disabled={false}
        onCandidates={unexpected}
        onCoverage={unexpected}
        onFocusResults={unexpected}
        revision="0:0"
        visible
      />,
    );
    expect(markup).not.toContain("Tokens found");
    expect(markup).not.toContain('data-testid="find-tokens"');
    expect(markup).toContain('data-testid="token-discovery"');
    expect(markup).not.toContain("<input");
  });
  it("sends only the scoped public query, URL-encodes opaque cursors and propagates cancellation", async () => {
    const fetch = vi.fn(async () => Response.json(page));
    vi.stubGlobal("fetch", fetch);
    const control = new AbortController();
    expect(await api.tokenDiscovery({ chainId: 1, safe, pageKey: cursor }, control.signal)).toEqual(
      page,
    );
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledWith(
      `/api/token-discovery?${new URLSearchParams({ chainId: "1", safe, pageKey: cursor })}`,
      { signal: control.signal },
    );
  });
  it("refuses malformed scope/cursors before fetching", () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const invalidQueries = [
      { chainId: 0, safe },
      { chainId: 1, safe: "0x0000000000000000000000000000000000000000" },
      { chainId: 1, safe, pageKey: "a".repeat(513) },
      { chainId: 1, safe, pageKey: "a\u001b" },
    ] satisfies TokenDiscoveryQuery[];
    for (const input of invalidQueries)
      expect(() => api.tokenDiscovery(input, new AbortController().signal)).toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each([
    { ...page, candidates: Array.from({ length: 9 }, () => page.candidates[0]) },
    { ...page, candidates: [{ token, symbol: "spoof\u202elabel" }] },
    { ...page, candidates: [{ token, symbol: "X", balance: "999999", decimals: 18 }] },
    { ...page, examined: 0 },
    { ...page, nextPageKey: "x".repeat(513) },
  ])("rejects malformed or indexed-unit-bearing response packets", async (invalid) => {
    vi.stubGlobal("fetch", async () => Response.json(invalid));
    await expect(
      api.tokenDiscovery({ chainId: 1, safe }, new AbortController().signal),
    ).rejects.toThrow("unexpected account data");
  });
  it("retains a validated unsupported code so discovery can omit a pointless retry", async () => {
    const fetch = vi.fn(async () =>
      Response.json(
        {
          error: {
            code: "token_discovery_unsupported",
            message:
              "Token suggestions are unavailable on this network. Track a token by address instead.",
          },
        },
        { status: 404 },
      ),
    );
    vi.stubGlobal("fetch", fetch);
    const failure = await api
      .tokenDiscovery({ chainId: 1, safe }, new AbortController().signal)
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AppError);
    expect(failure).toMatchObject({ code: "token_discovery_unsupported" });
    expect(tokenDiscoveryFailure(failure)).toEqual({
      message:
        "Token suggestions are unavailable on this network. Track a token by address instead.",
      retryable: false,
    });
    expect(fetch).toHaveBeenCalledOnce();
  });
  it.each([
    ["busy", 429, "Safu read capacity was busy."],
    ["rate_limited", 429, "Safu's request limit was reached."],
    ["rpc_timeout", 504, "Safu's asset read timed out."],
  ] as const)(
    "maps the validated %s code independently of response prose",
    async (code, status, message) => {
      const fetch = vi.fn(async () =>
        Response.json({ error: { code, message: "An unrelated synthetic response." } }, { status }),
      );
      vi.stubGlobal("fetch", fetch);
      const failure = await api
        .tokenDiscovery({ chainId: 1, safe }, new AbortController().signal)
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(AppError);
      expect(failure).toMatchObject({ code });
      expect(tokenDiscoveryFailure(failure)).toEqual({ message, retryable: true });
      expect(fetch).toHaveBeenCalledOnce();
    },
  );
  it.each([
    undefined,
    "BUSY",
    "busy ",
    "rate-limited",
    "rpc_timeout.extra",
    "constructor",
    "__proto__",
    "token_discovery_unavailable",
    "request_cancelled",
  ])("does not infer a capacity reason from prose or the unknown code %j", (code) => {
    const message = "Service is busy. Rate limited. The asset read timed out.";
    expect(tokenDiscoveryFailure(new AppError(message, code))).toEqual({
      message,
      retryable: true,
    });
  });
  it.each([undefined, null, 429, ["busy"], { code: "busy" }])(
    "refuses malformed response code %j without classifying its message",
    async (code) => {
      const fetch = vi.fn(async () =>
        Response.json({ error: { code, message: "Service is busy." } }, { status: 429 }),
      );
      vi.stubGlobal("fetch", fetch);
      const failure = await api
        .tokenDiscovery({ chainId: 1, safe }, new AbortController().signal)
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(AppError);
      expect(failure).toMatchObject({ code: undefined });
      expect(tokenDiscoveryFailure(failure)).toEqual({
        message: "Safu could not complete that request. Try again.",
        retryable: true,
      });
      expect(fetch).toHaveBeenCalledOnce();
    },
  );
  it.each([
    new Error("Service is busy."),
    { code: "busy", message: "Service is busy." },
    "busy",
    null,
  ])("keeps non-AppError failures neutral", (failure) => {
    expect(tokenDiscoveryFailure(failure)).toEqual({
      message: "Could not find token suggestions. Try again later.",
      retryable: true,
    });
  });
  it("keeps unknown AppError messages bounded plain text for React's error panel", () => {
    const message = '<img src=x onerror="alert(1)">' + "x".repeat(200);
    const failure = tokenDiscoveryFailure(new AppError(message, "<script>busy</script>"));
    expect(failure).toEqual({ message: message.slice(0, 160), retryable: true });
    const markup = renderToStaticMarkup(<p>{failure.message}</p>);
    expect(markup).toContain("&lt;img");
    expect(markup).not.toContain("<img");
    expect(markup).not.toContain("<script>");
  });
  it("replays the same cached refusal without another fetch and reads once on explicit invalidation", async () => {
    const fetch = vi.fn(async () =>
      Response.json({ error: { code: "busy", message: "Synthetic refusal." } }, { status: 429 }),
    );
    vi.stubGlobal("fetch", fetch);
    const cache = createTokenSuggestionCache(
      api.tokenDiscovery,
      () => 100,
      async () => {},
    );
    const first = await cache
      .load({ chainId: 1, safe }, "0:0", new AbortController().signal)
      .catch((error: unknown) => error);
    const cached = await cache
      .load({ chainId: 1, safe }, "0:0", new AbortController().signal)
      .catch((error: unknown) => error);
    expect(first).toBeInstanceOf(AppError);
    expect(cached).toBe(first);
    expect(tokenDiscoveryFailure(cached)).toEqual({
      message: "Safu read capacity was busy.",
      retryable: true,
    });
    expect(fetch).toHaveBeenCalledOnce();
    cache.invalidate({ chainId: 1, safe });
    await expect(
      cache.load({ chainId: 1, safe }, "0:0", new AbortController().signal),
    ).rejects.toMatchObject({ code: "busy" });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("preserves partial-label and empty-page continuation evidence rather than inventing a portfolio", async () => {
    const partial = {
      ...page,
      candidates: [],
      examined: 8,
      skipped: { ...page.skipped, zeroBalance: 8 },
      labelsIncomplete: true,
    };
    vi.stubGlobal("fetch", async () => Response.json(partial));
    expect(await api.tokenDiscovery({ chainId: 1, safe }, new AbortController().signal)).toEqual(
      partial,
    );
  });
});
