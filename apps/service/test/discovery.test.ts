import { afterEach, describe, expect, it, vi } from "vitest";
import { createPublicClient, custom, encodeAbiParameters, toFunctionSelector } from "viem";
import { z } from "zod";
import { discoveryResponseSchema, importVerifyResponseSchema } from "@safu/core";
import { createApp } from "../src/index.js";

const owner = "0x1111111111111111111111111111111111111111";
const other = "0x2222222222222222222222222222222222222222";
const safes = [1, 2, 3, 4].map((n) => `0x${n.toString().repeat(40)}`);
const safe = "0x4444444444444444444444444444444444444444";
const env = {
  SAFU_RPC_URLS_JSON: JSON.stringify({
    "31337": { name: "Local", rpcUrl: "http://127.0.0.1:8545" },
  }),
};
const path = `/api/discovery?chainId=31337&owner=${owner}`;
const body = (input: unknown) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(input),
});
function indexedPage(addresses = [safe], next: string | null = null) {
  return Response.json({
    count: addresses.length,
    results: addresses.map((address) => ({ address, ignored: "source metadata" })),
    next,
  });
}
function discovery(
  fetcher = vi.fn<typeof fetch>().mockResolvedValue(indexedPage()),
  now = () => 0,
) {
  return {
    fetcher,
    app: createApp({ discoveryFetch: fetcher, discoveryChainPrefixes: { 31337: "fixture" }, now }),
  };
}
function rpcFixture(options: { wait?: Promise<string> } = {}) {
  const client = createPublicClient({
    transport: custom({
      request: async ({ method, params }) => {
        if (method === "eth_chainId") return options.wait ?? "0x7a69";
        if (method === "eth_blockNumber") return "0x10";
        if (method !== "eth_call") throw new Error("Unexpected RPC method");
        const [call, block] = z
          .tuple([z.object({ data: z.string(), to: z.string() }), z.string()])
          .parse(params);
        expect(block).toBe("0x10");
        if (call.to === safes[3]) throw new Error("https://provider/SECRET_DO_NOT_DISCLOSE");
        if (call.data === toFunctionSelector("VERSION()"))
          return encodeAbiParameters(
            [{ type: "string" }],
            [call.to === safes[2] ? "1.2.0" : "1.4.1"],
          );
        if (call.data === toFunctionSelector("nonce()"))
          return encodeAbiParameters([{ type: "uint256" }], [7n]);
        if (call.data === toFunctionSelector("getThreshold()"))
          return encodeAbiParameters([{ type: "uint256" }], [1n]);
        return encodeAbiParameters(
          [{ type: "address[]" }],
          [[call.to === safes[1] ? other : owner]],
        );
      },
      retryCount: 0,
    }),
  });
  const clientFactory = vi.fn(() => client);
  return { clientFactory, app: createApp({ clientFactory }) };
}
afterEach(() => vi.useRealTimers());

describe("optional candidate discovery", () => {
  it("reserves RPC capacity while optional index bodies stall and releases cancelled discovery", async () => {
    let time = 0;
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(
        async () =>
          new Response(new ReadableStream(), { headers: { "Content-Type": "application/json" } }),
      );
    const { clientFactory } = rpcFixture();
    const app = createApp({
      clientFactory,
      discoveryFetch: fetcher,
      discoveryChainPrefixes: { 31337: "fixture" },
      now: () => time,
    });
    const controllers: AbortController[] = [];
    const requests: Promise<Response>[] = [];
    try {
      await Array.from({ length: 8 }).reduce<Promise<void>>(async (previous, _, index) => {
        await previous;
        time = Math.floor(index / 2) * 1000;
        const controller = new AbortController();
        controllers.push(controller);
        requests.push(
          Promise.resolve(
            app.request(
              new Request(`https://fixture.test${path}`, { signal: controller.signal }),
              undefined,
              env,
            ),
          ),
        );
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }, Promise.resolve());
      const response = await app.request(`/api/safe?chainId=31337&address=${safes[0]}`, {}, env);
      expect(response.status).toBe(200);
      expect(fetcher).toHaveBeenCalledTimes(2);
    } finally {
      for (const controller of controllers) controller.abort();
      await Promise.all(requests);
    }
    time += 1000;
    fetcher.mockImplementation(async () => indexedPage());
    const result = discoveryResponseSchema.parse(await (await app.request(path, {}, env)).json());
    expect(result.status).toBe("ok");
  });
  it("exposes only configured index-supported networks, without fetching or secrets", async () => {
    const { app, fetcher } = discovery();
    expect(await (await app.request("/api/discovery/chains", {}, env)).json()).toEqual({
      chainIds: [31337],
    });
    expect(await (await app.request("/api/discovery/chains", {}, {})).json()).toEqual({
      chainIds: [],
    });
    expect(fetcher).not.toHaveBeenCalled();
    const production = createApp();
    const result = await (
      await production.request("/api/discovery/chains", {}, { ALCHEMY_API_KEY: "synthetic" })
    ).json();
    expect(z.object({ chainIds: z.array(z.number()) }).parse(result).chainIds).toHaveLength(25);
  });
  it("keeps candidate addresses only, deduplicates, and attaches a server key only upstream", async () => {
    const { app, fetcher } = discovery(
      vi.fn<typeof fetch>().mockResolvedValue(indexedPage([safe, safe])),
    );
    const response = await app.request(path, {}, { ...env, SAFE_API_KEY: "synthetic.key" });
    const text = await response.text();
    expect(discoveryResponseSchema.parse(JSON.parse(text))).toEqual({
      owner,
      chainId: 31337,
      status: "ok",
      safes: [safe],
      nextOffset: null,
    });
    expect(text).not.toContain("synthetic");
    const [url, init] = fetcher.mock.calls[0] ?? [];
    expect(String(url)).toBe(
      `https://api.safe.global/tx-service/fixture/api/v2/owners/${owner}/safes/?limit=20&offset=0`,
    );
    expect(init?.redirect).toBe("manual");
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer synthetic.key");
  });
  it("preserves the global receiver required by the Workers Fetch implementation", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(function (this: unknown) {
      if (this !== globalThis) throw new TypeError("Illegal invocation");
      return Promise.resolve(indexedPage([safe]));
    });
    const { app } = discovery(fetcher);
    const result = discoveryResponseSchema.parse(await (await app.request(path, {}, env)).json());
    expect(result.status).toBe("ok");
    expect(result.safes).toEqual([safe]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("derives pagination locally and never fetches a supplied next URL", async () => {
    const { app, fetcher } = discovery(
      vi.fn<typeof fetch>().mockResolvedValue(
        indexedPage(
          Array.from({ length: 20 }, () => safe),
          "https://evil.invalid/steal",
        ),
      ),
    );
    const response = await app.request(`${path}&offset=20`, {}, env);
    expect(discoveryResponseSchema.parse(await response.json()).nextOffset).toBe(40);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[0]?.[0])).toContain("offset=20");
  });
  it.each([
    "&offset=-1",
    "&offset=1e3",
    "&offset=10001",
    "&rpcUrl=https://evil.invalid",
    "&owner=bad",
  ])("refuses malformed queries before source work: %s", async (suffix) => {
    const { app, fetcher } = discovery();
    const route = suffix === "&owner=bad" ? path.replace(owner, "bad") : path + suffix;
    expect((await app.request(route, {}, env)).status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("refuses a bad mixed checksum before source work", async () => {
    const { app, fetcher } = discovery();
    expect(
      (
        await app.request(
          path.replace(owner, "0x5298a93734C3D979eF1f23F78eBB871879A21F22"),
          {},
          env,
        )
      ).status,
    ).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("reports unsupported networks without source work", async () => {
    const { app, fetcher } = discovery();
    expect(
      discoveryResponseSchema.parse(
        await (await app.request(path.replace("31337", "998"), {}, env)).json(),
      ).status,
    ).toBe("unsupported");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each([301, 302, 303, 307, 308, 401, 403, 404, 429, 502])(
    "keeps upstream HTTP %i failures honest and never retries",
    async (status) => {
      const { app, fetcher } = discovery(
        vi.fn<typeof fetch>().mockResolvedValue(new Response("SECRET", { status })),
      );
      const result = discoveryResponseSchema.parse(await (await app.request(path, {}, env)).json());
      expect(result).toMatchObject({
        status: status === 429 ? "rate_limited" : "unavailable",
        safes: [],
        nextOffset: null,
      });
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );
  it.each([
    "not json",
    JSON.stringify({ results: [{ address: "bad" }], count: 1, next: null }),
    " ".repeat(131073),
  ])("refuses malformed or actually oversized source bodies", async (text) => {
    const { app } = discovery(
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response(text, { headers: { "Content-Type": "application/json" } })),
    );
    expect(
      discoveryResponseSchema.parse(await (await app.request(path, {}, env)).json()).status,
    ).toBe("unavailable");
  });
  it("times out and cancels an unfinished source body", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    const { app } = discovery(
      vi.fn<typeof fetch>().mockResolvedValue(
        new Response(new ReadableStream({ cancel }), {
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );
    const request = app.request(path, {}, env);
    await vi.advanceTimersByTimeAsync(10001);
    expect(discoveryResponseSchema.parse(await (await request).json()).status).toBe("unavailable");
    expect(cancel).toHaveBeenCalled();
  });
  it("caps isolate starts without queueing and separates discovery from RPC admission", async () => {
    let time = 0;
    const { app, fetcher } = discovery(
      vi.fn<typeof fetch>().mockImplementation(async () => indexedPage()),
      () => time,
    );
    expect(
      discoveryResponseSchema.parse(await (await app.request(path, {}, env)).json()).status,
    ).toBe("ok");
    expect(
      discoveryResponseSchema.parse(await (await app.request(path, {}, env)).json()).status,
    ).toBe("ok");
    expect(
      discoveryResponseSchema.parse(await (await app.request(path, {}, env)).json()).status,
    ).toBe("rate_limited");
    expect(fetcher).toHaveBeenCalledTimes(2);
    await Array.from({ length: 28 }).reduce<Promise<void>>(async (previous) => {
      await previous;
      time += 1000;
      expect(
        discoveryResponseSchema.parse(await (await app.request(path, {}, env)).json()).status,
      ).toBe("ok");
    }, Promise.resolve());
    time += 1000;
    expect(
      discoveryResponseSchema.parse(await (await app.request(path, {}, env)).json()).status,
    ).toBe("rate_limited");
    // A malformed RPC read still reaches its independent validation boundary, rather than a spent discovery bucket.
    expect((await app.request("/api/safe?chainId=31337&address=bad", {}, env)).status).toBe(400);
  });
});

describe("fresh selected import verification", () => {
  it("returns individual membership, unsupported-version and unavailable results without source metadata", async () => {
    const { app, clientFactory } = rpcFixture();
    const response = await app.request(
      "/api/import/verify",
      body({ owner, safes: safes.map((address) => ({ chainId: 31337, safe: address })) }),
      env,
    );
    const text = await response.text();
    const result = importVerifyResponseSchema.parse(JSON.parse(text));
    expect(result.results.map((entry) => entry.status)).toEqual([
      "verified",
      "not_owner",
      "unsupported",
      "unavailable",
    ]);
    expect(result.results[0]).toMatchObject({
      state: { nonce: "7", blockNumber: "16", owners: [owner] },
    });
    expect(text).not.toContain("SECRET");
    expect(clientFactory).toHaveBeenCalledTimes(4);
  });
  it("refuses malformed, oversized and duplicate selections before RPC", async () => {
    const { app, clientFactory } = rpcFixture();
    await Promise.all(
      [
        [],
        Array.from({ length: 5 }, () => ({ chainId: 31337, safe })),
        [
          { chainId: 31337, safe },
          { chainId: 31337, safe },
        ],
        [{ chainId: 31337, safe: "bad" }],
      ].map(async (refs) => {
        expect(
          (await app.request("/api/import/verify", body({ owner, safes: refs }), env)).status,
        ).toBe(400);
      }),
    );
    expect(clientFactory).not.toHaveBeenCalled();
  });
  it("reports unconfigured references without RPC", async () => {
    const { app, clientFactory } = rpcFixture();
    const result = importVerifyResponseSchema.parse(
      await (
        await app.request(
          "/api/import/verify",
          body({ owner, safes: [{ chainId: 998, safe }] }),
          env,
        )
      ).json(),
    );
    expect(result.results[0]?.status).toBe("unsupported");
    expect(clientFactory).not.toHaveBeenCalled();
  });
  it("starts at most two references and stops queued work on its whole-action deadline", async () => {
    vi.useFakeTimers();
    const { app, clientFactory } = rpcFixture({ wait: new Promise(() => {}) });
    const request = app.request(
      "/api/import/verify",
      body({ owner, safes: safes.map((address) => ({ chainId: 31337, safe: address })) }),
      env,
    );
    await vi.advanceTimersByTimeAsync(1);
    expect(clientFactory).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(10000);
    const result = importVerifyResponseSchema.parse(await (await request).json());
    expect(result.results.every((entry) => entry.status === "unavailable")).toBe(true);
    expect(clientFactory).toHaveBeenCalledTimes(2);
  });
});
