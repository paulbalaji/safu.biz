import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { TokenDiscoveryPage, TokenDiscoveryQuery } from "@safu/core/token-discovery";
import { api, AppError } from "../src/api.js";
import { TokenDiscovery, tokenDiscoveryCoverage } from "../src/components/TokenDiscovery.js";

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
    vi.stubGlobal("fetch", async () =>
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
    const failure = await api
      .tokenDiscovery({ chainId: 1, safe }, new AbortController().signal)
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AppError);
    expect(failure).toMatchObject({ code: "token_discovery_unsupported" });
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
