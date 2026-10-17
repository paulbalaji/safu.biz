import { afterEach, describe, expect, it, vi } from "vitest";
import { assetPricesResponseSchema } from "@safu/core/asset-prices";
import { createApp } from "../src/index.js";

const token = "0x1111111111111111111111111111111111111111";
const other = "0x2222222222222222222222222222222222222222";
const env = { ALCHEMY_API_KEY: "synthetic-price-test" };
const time = Date.parse("2026-10-17T12:00:00.000Z");
const path = `/api/asset-prices?chainId=1&token=${token}`;
const price = (value = "1.25", lastUpdatedAt = new Date(time).toISOString()) => ({
  currency: "usd",
  value,
  lastUpdatedAt,
});
const record = (extra: Record<string, unknown> = {}) => ({
  network: "eth-mainnet",
  address: token,
  prices: [price()],
  error: null,
  ...extra,
});
const page = (data: unknown[]) => Response.json({ data });
afterEach(() => vi.useRealTimers());

describe("optional private Alchemy USD estimates", () => {
  it("fetches contract identity and trusted native symbol separately and exposes no credential", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(page([record()]))
      .mockResolvedValueOnce(page([{ symbol: "ETH", prices: [price("3200")], error: null }]));
    const clientFactory = vi.fn();
    const app = createApp({ assetPricesFetch: fetcher, clientFactory, now: () => time });
    const chains = await app.request("/api/chains", {}, env);
    expect(chains.headers.get("X-Safu-Asset-Prices")).toBe("1");
    const response = await app.request(`${path}&native=true`, {}, env);
    const value = assetPricesResponseSchema.parse(await response.json());
    expect(value.quotes).toEqual([
      { token: null, usd: "3200", observedAt: new Date(time).toISOString() },
      { token, usd: "1.25", observedAt: new Date(time).toISOString() },
    ]);
    const [url, init] = fetcher.mock.calls[0] ?? [];
    expect(String(url)).toBe(
      "https://api.g.alchemy.com/prices/v1/synthetic-price-test/tokens/by-address",
    );
    expect(init?.redirect).toBe("manual");
    expect(JSON.parse(String(init?.body))).toEqual({
      addresses: [{ network: "eth-mainnet", address: token }],
    });
    expect(String(fetcher.mock.calls[1]?.[0])).toBe(
      "https://api.g.alchemy.com/prices/v1/synthetic-price-test/tokens/by-symbol?symbols=ETH",
    );
    expect(JSON.stringify(value)).not.toContain(env.ALCHEMY_API_KEY);
    expect(clientFactory).not.toHaveBeenCalled();
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });
  it.each([
    "",
    "?chainId=1",
    "?chainId=1&native=false",
    "?chainId=1&native=true&native=true",
    "?chainId=1&native=true&rpcUrl=https://evil.test",
    "?chainId=1&symbol=ETH",
    `?chainId=1&token=${token}&token=${token}`,
    "?chainId=0&native=true",
    `?chainId=1&token=${"0x" + "0".repeat(40)}`,
    `?chainId=1&${Array.from({ length: 17 }, () => `token=${token}`).join("&")}`,
  ])("rejects invalid scope %s before upstream work", async (query) => {
    const fetcher = vi.fn<typeof fetch>();
    const response = await createApp({ assetPricesFetch: fetcher }).request(
      `/api/asset-prices${query}`,
      {},
      env,
    );
    expect(response.status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("does not advertise missing configuration or price testnet ETH", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const app = createApp({ assetPricesFetch: fetcher, now: () => time });
    expect((await app.request("/api/chains")).headers.get("X-Safu-Asset-Prices")).toBeNull();
    const response = await app.request(
      `/api/asset-prices?chainId=11155111&token=${token}&native=true`,
      {},
      env,
    );
    expect(assetPricesResponseSchema.parse(await response.json()).quotes).toEqual([
      { token: null, usd: null, observedAt: null },
      { token, usd: null, observedAt: null },
    ]);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("uses Polygon price network identity and never equates XDAI or S with another native asset", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => page([]));
    const app = createApp({ assetPricesFetch: fetcher, now: () => time });
    await app.request(`/api/asset-prices?chainId=137&token=${token}`, {}, env);
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)).addresses).toEqual([
      { network: "polygon-mainnet", address: token },
    ]);
    const nativeResponses = await Promise.all(
      [100, 146].map((chainId) =>
        app.request(`/api/asset-prices?chainId=${chainId}&native=true`, {}, env),
      ),
    );
    const nativeValues = await Promise.all(nativeResponses.map((response) => response.json()));
    for (const value of nativeValues)
      expect(assetPricesResponseSchema.parse(value).quotes[0]?.usd).toBeNull();
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it.each([
    record({ network: "base-mainnet" }),
    record({ address: other }),
    record({ error: "private upstream error" }),
    record({ prices: [price("1e40")] }),
    record({ prices: [price("1", new Date(time - 900_001).toISOString())] }),
    record({ prices: [price("1", new Date(time + 1).toISOString())] }),
    record({ prices: [price("1", "unparseable")] }),
    record({ prices: [price(), price("2")] }),
  ])("leaves mismatched, ambiguous, invalid or stale quote unavailable", async (input) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(page([input]));
    const response = await createApp({ assetPricesFetch: fetcher, now: () => time }).request(
      path,
      {},
      env,
    );
    expect(assetPricesResponseSchema.parse(await response.json()).quotes).toEqual([
      { token, usd: null, observedAt: null },
    ]);
  });
  it("preserves requested order and missing identities; duplicates cannot overwrite a quote", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(page([record(), record({ prices: [price("999")] })]));
    const response = await createApp({ assetPricesFetch: fetcher, now: () => time }).request(
      `${path}&token=${other}`,
      {},
      env,
    );
    expect(assetPricesResponseSchema.parse(await response.json()).quotes).toEqual([
      { token, usd: null, observedAt: null },
      { token: other, usd: null, observedAt: null },
    ]);
  });
  it("uses a short cache then re-fetches, and isolates chain and token scopes", async () => {
    let now = time;
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => page([record()]));
    const app = createApp({ assetPricesFetch: fetcher, now: () => now });
    await app.request(path, {}, env);
    await app.request(path, {}, env);
    expect(fetcher).toHaveBeenCalledOnce();
    await app.request(`/api/asset-prices?chainId=8453&token=${token}`, {}, env);
    await app.request(`/api/asset-prices?chainId=1&token=${other}`, {}, env);
    expect(fetcher).toHaveBeenCalledTimes(3);
    now += 60_001;
    await app.request(path, {}, env);
    expect(fetcher).toHaveBeenCalledTimes(4);
  });
  it.each(["truthful", "missing", "lying"])(
    "cancels oversized %s payloads and redacts provider failures",
    async (kind) => {
      const cancel = vi.fn();
      const headers = new Headers({ "Content-Type": "application/json" });
      if (kind !== "missing") headers.set("Content-Length", kind === "truthful" ? "65537" : "1");
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array(65537));
            },
            cancel,
          }),
          { headers },
        ),
      );
      const response = await createApp({ assetPricesFetch: fetcher, now: () => time }).request(
        path,
        {},
        env,
      );
      expect(response.status).toBe(502);
      expect(cancel).toHaveBeenCalledOnce();
      expect(await response.text()).not.toContain(env.ALCHEMY_API_KEY);
    },
  );
  it.each([302, 429, 500])("does not follow or retry upstream %s responses", async (status) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("private price failure", {
        status,
        headers: { Location: "https://evil.test" },
      }),
    );
    const response = await createApp({ assetPricesFetch: fetcher, now: () => time }).request(
      path,
      {},
      env,
    );
    expect(response.status).toBe(502);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(await response.text()).not.toContain("private price failure");
  });
  it("times out fetches that ignore abort and prevents the queued native lookup", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(() => new Promise(() => {}));
    const app = createApp({ assetPricesFetch: fetcher, now: () => time });
    const pending = app.request(`${path}&native=true`, {}, env);
    await vi.advanceTimersByTimeAsync(3001);
    expect((await pending).status).toBe(502);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });
  it("shares the 30-read minute budget without inheriting the six-page discovery limit", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => page([record()]));
    const clientFactory = vi.fn();
    const app = createApp({ assetPricesFetch: fetcher, clientFactory, now: () => time });
    async function attempt(remaining: number): Promise<void> {
      if (remaining === 0) return;
      expect((await app.request(path, {}, env)).status).toBe(200);
      return attempt(remaining - 1);
    }
    await attempt(30);
    expect((await app.request(path, {}, env)).status).toBe(429);
    expect((await app.request(`/api/balance?chainId=1&address=${token}`, {}, env)).status).toBe(
      429,
    );
    expect(fetcher).toHaveBeenCalledOnce();
    expect(clientFactory).not.toHaveBeenCalled();
  });
  it("uses existing indexed admission without consuming unbounded provider slots", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(() => new Promise(() => {}));
    const app = createApp({ assetPricesFetch: fetcher, now: () => time });
    const firstAbort = new AbortController();
    const secondAbort = new AbortController();
    const first = app.request(path, { signal: firstAbort.signal }, env);
    const second = app.request(path, { signal: secondAbort.signal }, env);
    const response = await app.request(path, {}, env);
    expect(response.status).toBe(429);
    expect(fetcher).toHaveBeenCalledTimes(2);
    firstAbort.abort();
    secondAbort.abort();
    expect((await first).status).toBe(502);
    expect((await second).status).toBe(502);
    expect(fetcher.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
  });
});
