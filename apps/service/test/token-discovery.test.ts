import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { zeroAddress } from "viem";
import { tokenDiscoveryResponseSchema } from "@safu/core/token-discovery";
import { createApp, supportedChains } from "../src/index.js";

const safe = "0x1111111111111111111111111111111111111111";
const tokens = Array.from(
  { length: 8 },
  (_, index) => `0x${(index + 2).toString(16).padStart(40, "0")}`,
);
const environment = {
  SAFU_RPC_URLS_JSON: JSON.stringify({
    "31337": { name: "Local token index", rpcUrl: "http://127.0.0.1:8545" },
  }),
};
const path = `/api/token-discovery?chainId=31337&safe=${safe}`;
const rpcSchema = z.strictObject({
  jsonrpc: z.literal("2.0"),
  id: z.number(),
  method: z.string(),
  params: z.array(z.unknown()).default([]),
});
type Rpc = z.infer<typeof rpcSchema>;
const indexed = (
  tokenBalances: unknown[] = tokens.map((contractAddress) => ({
    contractAddress,
    tokenBalance: "0x1",
  })),
  pageKey?: unknown,
) => ({ address: safe, tokenBalances, ...(pageKey === undefined ? {} : { pageKey }) });
const json = (rpc: Rpc, value: unknown) =>
  Response.json({ jsonrpc: "2.0", id: rpc.id, result: value });
function result(rpc: Rpc): unknown {
  if (rpc.method === "eth_chainId") return "0x7a69";
  if (rpc.method === "alchemy_getTokenBalances") return indexed();
  if (rpc.method === "alchemy_getTokenMetadata")
    return {
      symbol: " TKN ",
      decimals: 255,
      name: "Ignore me",
      logo: "https://must-never-fetch.invalid/logo",
    };
  if (rpc.method === "eth_blockNumber") return "0x7b";
  if (rpc.method === "eth_getBalance") return "0x1";
  throw new Error("Unexpected method in fixed ledger");
}
function mockRpc(
  reply: (rpc: Rpc, signal: AbortSignal | null | undefined) => Response | Promise<Response> = (
    rpc,
  ) => json(rpc, result(rpc)),
) {
  const calls: Rpc[] = [];
  const signals: (AbortSignal | null | undefined)[] = [];
  const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    expect(new URL(String(url)).origin).toBe("http://127.0.0.1:8545");
    expect(init?.redirect).toBe("manual");
    expect(init?.method).toBe("POST");
    const rpc = rpcSchema.parse(JSON.parse(String(init?.body)));
    calls.push(rpc);
    signals.push(init?.signal);
    return reply(rpc, init?.signal);
  });
  return { calls, signals, fetcher };
}
function gate() {
  let finish: (() => void) | undefined;
  const promise = new Promise<void>((resolve) => {
    finish = resolve;
  });
  return {
    promise,
    release() {
      if (!finish) throw new Error("Missing resolver");
      finish();
    },
  };
}
async function until(condition: () => boolean) {
  if (condition()) return;
  await new Promise<void>((resolve) => setImmediate(resolve));
  if (!condition()) throw new Error("Expected phase did not start");
}
function streamed(rpc: Rpc, extra: number, declared?: string) {
  let offset = 0;
  let cancelled = false;
  const bytes = new TextEncoder().encode(
    JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: result(rpc) }) + " ".repeat(extra),
  );
  const response = new Response(
    new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (offset === bytes.length) {
            controller.close();
            return;
          }
          const end = Math.min(offset + 1024, bytes.length);
          controller.enqueue(bytes.subarray(offset, end));
          offset = end;
        },
        cancel() {
          cancelled = true;
        },
      },
      { highWaterMark: 0 },
    ),
    {
      headers: {
        "Content-Type": "application/json",
        ...(declared === undefined ? {} : { "Content-Length": declared }),
      },
    },
  );
  return { response, cancelled: () => cancelled, emitted: () => offset };
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("token suggestion route and fixed work", () => {
  it("returns only qualified symbols/addresses from at most ten fixed upstream requests", async () => {
    let active = 0;
    let maximum = 0;
    const { calls } = mockRpc(async (rpc) => {
      if (rpc.method === "alchemy_getTokenMetadata") {
        active += 1;
        maximum = Math.max(maximum, active);
        await new Promise((resolve) => setTimeout(resolve, 2));
        active -= 1;
      }
      return json(rpc, result(rpc));
    });
    const response = await createApp().request(`${path}&pageKey=opaque%2Fcursor`, {}, environment);
    expect(response.status).toBe(200);
    const page = tokenDiscoveryResponseSchema.parse(await response.json());
    expect(page).toMatchObject({
      source: "alchemy-token-api",
      examined: 8,
      labelsIncomplete: false,
      nextPageKey: null,
      skipped: { zeroBalance: 0, failedBalance: 0, invalidEntry: 0, duplicate: 0 },
    });
    expect(page.candidates.map((candidate) => candidate.symbol)).toEqual(
      Array.from({ length: 8 }, () => "TKN"),
    );
    expect(calls).toHaveLength(10);
    expect(maximum).toBe(2);
    expect(calls[0]).toMatchObject({ method: "eth_chainId", params: [] });
    expect(calls[1]).toMatchObject({
      method: "alchemy_getTokenBalances",
      params: [safe, "erc20", { maxCount: 8, pageKey: "opaque/cursor" }],
    });
    expect(calls.slice(2).map((call) => call.params)).toEqual(tokens.map((token) => [token]));
    const text = JSON.stringify(page);
    for (const forbidden of ["decimals", "tokenBalance", "logo", "Ignore me", "https:"])
      expect(text).not.toContain(forbidden);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  });
  it.each([
    path.replace("31337", "031337"),
    `${path}&chainId=31337`,
    `${path}&safe=${safe}`,
    `${path}&pageKey=x&pageKey=y`,
    `${path}&address=${safe}`,
    `${path}&rpcUrl=https://untrusted.invalid`,
    `${path}&method=eth_sendTransaction`,
    path.replace(safe, zeroAddress),
    path.replace(safe, "0x52908400098527886e0F7030069857D2E4169EE7"),
    `${path}&pageKey=`,
    `${path}&pageKey=${"x".repeat(513)}`,
    `${path}&pageKey=%E2%80%AE`,
  ])(
    "refuses malformed/duplicate/caller-controlled fields before external work (%s)",
    async (url) => {
      const { fetcher } = mockRpc();
      expect((await createApp().request(url, {}, environment)).status).toBe(400);
      expect(fetcher).not.toHaveBeenCalled();
    },
  );
  it("requires configured supported chains before touching any provider and refuses writes", async () => {
    const { fetcher } = mockRpc();
    expect((await createApp().request(path, {}, {})).status).toBe(404);
    expect((await createApp().request(path, { method: "POST" }, environment)).status).toBe(404);
    await Promise.all(
      [5000, 146, 9745, 747474].map(async (chainId) => {
        const env = {
          SAFU_RPC_URLS_JSON: JSON.stringify({
            [chainId]: { name: "Unsupported", rpcUrl: "http://127.0.0.1:8545" },
          }),
        };
        expect(
          (await createApp().request(path.replace("31337", String(chainId)), {}, env)).status,
        ).toBe(404);
      }),
    );
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("matches the explicit 27-of-31 configured Alchemy capability map with no public requests", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error("Synthetic provider unavailable"));
    let now = 0;
    const app = createApp({ tokenDiscoveryFetch: fetcher, now: () => now });
    const absent: number[] = [];
    await supportedChains.reduce<Promise<void>>(async (previous, chain) => {
      await previous;
      now += 1100;
      const response = await app.request(
        path.replace("31337", String(chain.chainId)),
        { headers: { "CF-Connecting-IP": String(chain.chainId) } },
        { ALCHEMY_API_KEY: "SYNTHETIC_TEST_KEY" },
      );
      if (response.status === 404) absent.push(chain.chainId);
      else expect(response.status).toBe(502);
      expect(await response.text()).not.toContain("SYNTHETIC_TEST_KEY");
    }, Promise.resolve());
    expect(absent).toEqual([5000, 146, 9745, 747474]);
    expect(fetcher).toHaveBeenCalledTimes(27);
  });
  it("validates each raw record before dedupe and labels only eligible nonzero addresses", async () => {
    const records = [
      { contractAddress: tokens[0], tokenBalance: "0x00000000" },
      { contractAddress: tokens[1], tokenBalance: null, error: "https://provider/SECRET" },
      { contractAddress: tokens[0], tokenBalance: "0x1" },
      { contractAddress: tokens[1], tokenBalance: "0x2" },
      { contractAddress: tokens[0], tokenBalance: "0x3" },
      { contractAddress: zeroAddress, tokenBalance: "0x1" },
      null,
      { contractAddress: tokens[2], tokenBalance: `0x${"f".repeat(64)}` },
    ];
    const { calls } = mockRpc((rpc) =>
      json(rpc, rpc.method === "alchemy_getTokenBalances" ? indexed(records, "next") : result(rpc)),
    );
    const response = await createApp().request(path, {}, environment);
    const page = tokenDiscoveryResponseSchema.parse(await response.json());
    expect(page).toMatchObject({
      examined: 8,
      nextPageKey: "next",
      skipped: { zeroBalance: 1, failedBalance: 1, invalidEntry: 2, duplicate: 1 },
    });
    expect(page.candidates.map((candidate) => candidate.token)).toEqual(tokens.slice(0, 3));
    expect(
      calls
        .filter((call) => call.method === "alchemy_getTokenMetadata")
        .map((call) => call.params[0]),
    ).toEqual(tokens.slice(0, 3));
    expect(JSON.stringify(page)).not.toContain("SECRET");
  });
  it("keeps an explicit raw continuation on a fully skipped page and does not fill or follow it", async () => {
    const { calls } = mockRpc((rpc) =>
      json(
        rpc,
        rpc.method === "alchemy_getTokenBalances"
          ? indexed(
              tokens.map((contractAddress) => ({ contractAddress, tokenBalance: "0x00" })),
              "https://opaque.invalid/not-a-fetch",
            )
          : result(rpc),
      ),
    );
    const response = await createApp().request(path, {}, environment);
    const page = tokenDiscoveryResponseSchema.parse(await response.json());
    expect(page.candidates).toEqual([]);
    expect(page.skipped.zeroBalance).toBe(8);
    expect(page.nextPageKey).toBe("https://opaque.invalid/not-a-fetch");
    expect(calls).toHaveLength(2);
  });
  it.each(["0x", "0xgg", `0x${"1".repeat(65)}`, "1", -1, null])(
    "does not interpret invalid index balances %s",
    async (amount) => {
      const { calls } = mockRpc((rpc) =>
        json(
          rpc,
          rpc.method === "alchemy_getTokenBalances"
            ? indexed([{ contractAddress: tokens[0], tokenBalance: amount }])
            : result(rpc),
        ),
      );
      const page = tokenDiscoveryResponseSchema.parse(
        await (await createApp().request(path, {}, environment)).json(),
      );
      expect(page.skipped.failedBalance).toBe(1);
      expect(page.candidates).toEqual([]);
      expect(calls).toHaveLength(2);
    },
  );
  it.each([
    undefined,
    null,
    "",
    "   ",
    "é".repeat(33),
    "x".repeat(65),
    " ".repeat(64) + "X",
    "\u202eSPOOF",
    123,
    { url: "ignored" },
  ])(
    "keeps valid unavailable/malformed symbols null without using other metadata (%s)",
    async (symbol) => {
      const { calls } = mockRpc((rpc) =>
        json(
          rpc,
          rpc.method === "alchemy_getTokenBalances"
            ? indexed([{ contractAddress: tokens[0], tokenBalance: "0x1" }])
            : rpc.method === "alchemy_getTokenMetadata"
              ? { symbol, decimals: 99, logo: "https://ignored.invalid" }
              : result(rpc),
        ),
      );
      const page = tokenDiscoveryResponseSchema.parse(
        await (await createApp().request(path, {}, environment)).json(),
      );
      expect(page.candidates[0]?.symbol).toBeNull();
      expect(page.labelsIncomplete).toBe(false);
      expect(calls).toHaveLength(3);
    },
  );
});

describe("stream, timeout and partial-label refusal", () => {
  it.each(["http", "rpc", "json"])(
    "metadata failure %s stops queued labels without reflecting provider text",
    async (failure) => {
      const { calls } = mockRpc((rpc) => {
        if (rpc.method !== "alchemy_getTokenMetadata") return json(rpc, result(rpc));
        if (failure === "http")
          return new Response("SECRET https://provider.invalid/key", { status: 429 });
        if (failure === "rpc")
          return Response.json({
            jsonrpc: "2.0",
            id: rpc.id,
            error: { code: -32005, message: "SECRET https://provider.invalid/key" },
          });
        return new Response("{SECRET https://provider.invalid/key", {
          headers: { "Content-Type": "application/json" },
        });
      });
      const response = await createApp().request(path, {}, environment);
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).not.toContain("SECRET");
      expect(text).not.toContain("https:");
      const page = tokenDiscoveryResponseSchema.parse(JSON.parse(text));
      expect(page.labelsIncomplete).toBe(true);
      expect(page.candidates).toHaveLength(8);
      expect(calls.filter((call) => call.method === "alchemy_getTokenMetadata")).toHaveLength(2);
    },
  );
  it.each([undefined, "1", "9999999"])(
    "bounds actual index bytes and cancels body (declared %s)",
    async (declared) => {
      let source: ReturnType<typeof streamed> | undefined;
      const { calls } = mockRpc((rpc) => {
        if (rpc.method !== "alchemy_getTokenBalances") return json(rpc, result(rpc));
        source = streamed(rpc, 40_000, declared);
        return source.response;
      });
      const response = await createApp().request(path, {}, environment);
      expect(response.status).toBe(502);
      expect(source?.cancelled()).toBe(true);
      expect(source?.emitted()).toBeLessThanOrEqual(33_792);
      expect(calls).toHaveLength(2);
    },
  );
  it.each([undefined, "1", "9999999"])(
    "bounds actual metadata bytes, cancels active labels and stops queued calls (declared %s)",
    async (declared) => {
      const sources: ReturnType<typeof streamed>[] = [];
      const { calls } = mockRpc((rpc) => {
        if (rpc.method !== "alchemy_getTokenMetadata") return json(rpc, result(rpc));
        const source = streamed(rpc, 5000, declared);
        sources.push(source);
        return source.response;
      });
      const response = await createApp().request(path, {}, environment);
      expect(response.status).toBe(200);
      const page = tokenDiscoveryResponseSchema.parse(await response.json());
      expect(page.labelsIncomplete).toBe(true);
      expect(page.candidates).toHaveLength(8);
      expect(page.candidates.every((candidate) => candidate.symbol === null)).toBe(true);
      expect(
        calls.filter((call) => call.method === "alchemy_getTokenMetadata").length,
      ).toBeLessThanOrEqual(2);
      expect(sources.every((source) => source.cancelled())).toBe(true);
    },
  );
  it.each([301, 302, 303, 307, 308, 401, 429, 500])(
    "does not redirect/retry or reflect upstream HTTP failure %s",
    async (status) => {
      const { calls } = mockRpc(
        () =>
          new Response("SECRET https://provider.invalid/key", {
            status,
            headers: { Location: "https://untrusted.invalid" },
          }),
      );
      const response = await createApp().request(path, {}, environment);
      expect(response.status).toBe(502);
      const text = await response.text();
      expect(text).not.toContain("SECRET");
      expect(text).not.toContain("https:");
      expect(calls).toHaveLength(1);
    },
  );
  it.each(["chain", "safe", "count", "cursor", "id", "jsonrpc-error", "utf8"])(
    "refuses malformed/mismatched index context before metadata (%s)",
    async (malformed) => {
      const { calls } = mockRpc((rpc) => {
        if (malformed === "chain" && rpc.method === "eth_chainId") return json(rpc, "0x1");
        if (rpc.method !== "alchemy_getTokenBalances") return json(rpc, result(rpc));
        if (malformed === "safe") return json(rpc, { ...indexed(), address: tokens[0] });
        if (malformed === "count")
          return json(
            rpc,
            indexed(
              [...tokens, safe].map((contractAddress) => ({
                contractAddress,
                tokenBalance: "0x1",
              })),
            ),
          );
        if (malformed === "cursor") return json(rpc, indexed([], "x".repeat(513)));
        if (malformed === "id")
          return Response.json({ jsonrpc: "2.0", id: 999, result: indexed() });
        if (malformed === "jsonrpc-error")
          return Response.json({
            jsonrpc: "2.0",
            id: rpc.id,
            error: { code: 3, message: "SECRET https://provider.invalid/key", data: "0x556f1830" },
          });
        return new Response(new Uint8Array([0xff]), {
          headers: { "Content-Type": "application/json" },
        });
      });
      const response = await createApp().request(path, {}, environment);
      expect(response.status).toBe(502);
      expect(await response.text()).not.toContain("SECRET");
      expect(calls.every((call) => call.method !== "alchemy_getTokenMetadata")).toBe(true);
    },
  );
  it("retains already completed labels while one malformed response cancels a sibling and the remaining queue", async () => {
    const fail = gate();
    const running = gate();
    let aborted = false;
    const { calls } = mockRpc(async (rpc, signal) => {
      if (rpc.method !== "alchemy_getTokenMetadata") return json(rpc, result(rpc));
      if (rpc.params[0] === tokens[0]) return json(rpc, { symbol: "DONE" });
      if (rpc.params[0] === tokens[1]) {
        await fail.promise;
        return json(rpc, null);
      }
      signal?.addEventListener(
        "abort",
        () => {
          aborted = true;
          running.release();
        },
        { once: true },
      );
      await running.promise;
      return json(rpc, { symbol: "MUST NOT RETAIN" });
    });
    const request = createApp().request(path, {}, environment);
    await until(
      () => calls.filter((call) => call.method === "alchemy_getTokenMetadata").length === 3,
    );
    fail.release();
    const response = await request;
    const page = tokenDiscoveryResponseSchema.parse(await response.json());
    expect(page.labelsIncomplete).toBe(true);
    expect(page.candidates[0]?.symbol).toBe("DONE");
    expect(page.candidates.slice(1).every((candidate) => candidate.symbol === null)).toBe(true);
    expect(aborted).toBe(true);
    expect(calls).toHaveLength(5);
  });
  it.each(["eth_chainId", "alchemy_getTokenBalances", "alchemy_getTokenMetadata"])(
    "parent cancellation stops queued work during %s",
    async (heldMethod) => {
      let cancelled = false;
      const { calls } = mockRpc((rpc) =>
        rpc.method !== heldMethod
          ? json(rpc, result(rpc))
          : new Response(
              new ReadableStream({
                cancel() {
                  cancelled = true;
                },
              }),
              { headers: { "Content-Type": "application/json" } },
            ),
      );
      const controller = new AbortController();
      const request = createApp().request(
        new Request(`https://fixture.invalid${path}`, { signal: controller.signal }),
        undefined,
        environment,
      );
      await until(() => calls.some((call) => call.method === heldMethod));
      controller.abort();
      expect((await request).status).not.toBe(200);
      await until(() => cancelled);
      expect(calls).toHaveLength(
        heldMethod === "eth_chainId" ? 1 : heldMethod === "alchemy_getTokenBalances" ? 2 : 4,
      );
    },
  );
  it("a five-second label timeout marks partial and stops both active/queued labels", async () => {
    vi.useFakeTimers();
    const { calls, signals } = mockRpc((rpc) =>
      rpc.method !== "alchemy_getTokenMetadata"
        ? json(rpc, result(rpc))
        : new Promise<Response>(() => undefined),
    );
    const request = createApp().request(path, {}, environment);
    await vi.advanceTimersByTimeAsync(5001);
    const page = tokenDiscoveryResponseSchema.parse(await (await request).json());
    expect(page.labelsIncomplete).toBe(true);
    expect(calls).toHaveLength(4);
    expect(signals.slice(2).every((signal) => signal?.aborted)).toBe(true);
  });
  it("the ten-second parent deadline fails instead of returning partial and starts no queued metadata", async () => {
    vi.useFakeTimers();
    const { calls, signals } = mockRpc(async (rpc) => {
      if (rpc.method === "eth_chainId" || rpc.method === "alchemy_getTokenBalances") {
        await new Promise((resolve) => setTimeout(resolve, 4000));
        return json(rpc, result(rpc));
      }
      return new Promise<Response>(() => undefined);
    });
    const request = createApp().request(path, {}, environment);
    await vi.advanceTimersByTimeAsync(10_001);
    expect((await request).status).toBe(504);
    expect(calls).toHaveLength(4);
    expect(signals.slice(2).every((signal) => signal?.aborted)).toBe(true);
  });
});

describe("shared admission and independent spending limits", () => {
  it("caps token starts at two per second and six admitted pages per minute independently of ordinary reads", async () => {
    let now = 0;
    const { calls } = mockRpc((rpc) =>
      json(rpc, rpc.method === "alchemy_getTokenBalances" ? indexed([]) : result(rpc)),
    );
    const app = createApp({ now: () => now });
    expect((await app.request(path, {}, environment)).status).toBe(200);
    expect((await app.request(path, {}, environment)).status).toBe(200);
    expect((await app.request(path, {}, environment)).status).toBe(429);
    await Array.from({ length: 4 }).reduce<Promise<void>>(async (previous) => {
      await previous;
      now += 1100;
      expect((await app.request(path, {}, environment)).status).toBe(200);
    }, Promise.resolve());
    now += 1100;
    expect((await app.request(path, {}, environment)).status).toBe(429);
    expect(calls.filter((call) => call.method === "alchemy_getTokenBalances")).toHaveLength(6);
    expect(
      (await app.request(`/api/balance?chainId=31337&address=${safe}`, {}, environment)).status,
    ).toBe(200);
    now += 60_000;
    expect((await app.request(path, {}, environment)).status).toBe(200);
  });
  it("shares the two index-operation slots with owner discovery while ordinary RPC remains available, then releases on abort", async () => {
    let now = 0;
    const firstController = new AbortController();
    const secondController = new AbortController();
    const controllers = [firstController, secondController];
    const { calls } = mockRpc((rpc, signal) =>
      signal === undefined
        ? json(rpc, result(rpc))
        : rpc.method === "eth_chainId"
          ? new Response(new ReadableStream(), { headers: { "Content-Type": "application/json" } })
          : json(rpc, result(rpc)),
    );
    const app = createApp({
      now: () => now,
      discoveryChainPrefixes: { 31337: "fixture" },
      discoveryFetch: vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          new Response(new ReadableStream(), { headers: { "Content-Type": "application/json" } }),
        ),
    });
    const first = app.request(
      new Request(`https://fixture.invalid${path}`, { signal: firstController.signal }),
      undefined,
      environment,
    );
    await until(() => calls.length === 1);
    const second = app.request(
      new Request(`https://fixture.invalid/api/discovery?chainId=31337&owner=${safe}`, {
        signal: secondController.signal,
      }),
      undefined,
      environment,
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    now = 1100;
    const refused = await app.request(path, {}, environment);
    expect(refused.status).toBe(429);
    expect(calls).toHaveLength(1);
    // Use a separate default transport fixture to prove RPC admission while both index slots are occupied.
    vi.mocked(fetch).mockImplementation(async (_url, init) => {
      const rpc = rpcSchema.parse(JSON.parse(String(init?.body)));
      return json(rpc, result(rpc));
    });
    expect(
      (await app.request(`/api/balance?chainId=31337&address=${safe}`, {}, environment)).status,
    ).toBe(200);
    controllers.forEach((controller) => controller.abort());
    await Promise.all([first, second]);
    now = 2200;
    expect((await app.request(path, {}, environment)).status).toBe(200);
  });
});
