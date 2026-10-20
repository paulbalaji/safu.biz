import { afterEach, describe, expect, it, vi } from "vitest";
import { createPublicClient, custom } from "viem";
import { functionSignaturesSchema } from "@safu/core";
import { createApp } from "../src/index.js";

const path = "/api/function-signatures?selector=0xa9059cbb";
const env = {
  SAFU_RPC_URLS_JSON: JSON.stringify({
    "31337": { name: "Local", rpcUrl: "http://127.0.0.1:8545" },
  }),
};
const record = { id: 1, text_signature: "transfer(address,uint256)", hex_signature: "0xa9059cbb" };
const page = (input: readonly unknown[] = [record], extra: Record<string, unknown> = {}) =>
  Response.json({ count: input.length, next: null, results: input, ...extra });
const headers = (ip: string) => ({ headers: { "CF-Connecting-IP": ip } });
afterEach(() => {
  vi.useRealTimers();
});

describe("optional selector-only function lookup", () => {
  it("preserves the public claimRewards record through the actual selector route", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      page([
        {
          id: 1187006,
          text_signature: "claimRewards(address,address,bytes)",
          hex_signature: "0x5d0b5205",
        },
      ]),
    );
    const clientFactory = vi.fn();
    const app = createApp({ functionSignaturesFetch: fetcher, clientFactory, now: () => 0 });
    const response = await app.request("/api/function-signatures?selector=0x5d0b5205", {}, env);
    expect(response.status).toBe(200);
    expect(functionSignaturesSchema.parse(await response.json())).toMatchObject({
      selector: "0x5d0b5205",
      complete: true,
      signatures: [{ signature: "claimRewards(address,address,bytes)", sourceRecordId: "1187006" }],
    });
    expect(String(fetcher.mock.calls[0]?.[0])).toBe(
      "https://www.4byte.directory/api/v1/signatures/?hex_signature=0x5d0b5205",
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(clientFactory).not.toHaveBeenCalled();
  });

  it("fetches only the exact selector from a fixed origin without credentials, redirects or RPC", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(page());
    const clientFactory = vi.fn();
    const app = createApp({ functionSignaturesFetch: fetcher, clientFactory, now: () => 0 });
    const response = await app.request(path, {}, env);
    expect(response.status).toBe(200);
    expect(functionSignaturesSchema.parse(await response.json())).toMatchObject({
      selector: "0xa9059cbb",
      complete: true,
      source: "4byte.directory",
      retrievedAt: "1970-01-01T00:00:00.000Z",
      signatures: [{ signature: record.text_signature, sourceRecordId: "1" }],
    });
    const [url, options] = fetcher.mock.calls[0] ?? [];
    expect(String(url)).toBe(
      "https://www.4byte.directory/api/v1/signatures/?hex_signature=0xa9059cbb",
    );
    expect(options?.redirect).toBe("manual");
    expect(options?.body).toBeUndefined();
    expect(new Headers(options?.headers).get("authorization")).toBeNull();
    expect(clientFactory).not.toHaveBeenCalled();
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-security-policy")).toContain("connect-src 'self'");
  });
  it.each([
    "",
    "?selector=0x1",
    "?selector=0xa9059cbb00",
    "?selector=transfer(address,uint256)",
    "?selector=0xA9059cbb",
    "?selector=0xa9059cbb&rpcUrl=https://evil.test",
    "?selector=0xa9059cbb&calldata=0xaa",
    "?selector=0xa9059cbb&selector=0x095ea7b3",
  ])("rejects invalid or extra query %s before upstream work", async (query) => {
    const fetcher = vi.fn<typeof fetch>();
    const response = await createApp({ functionSignaturesFetch: fetcher }).request(
      `/api/function-signatures${query}`,
      {},
      env,
    );
    expect(response.status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("preserves pagination and count inconsistencies as incomplete without following next URLs", async () => {
    await Promise.all(
      [{ count: 6, next: "https://evil.test/private" }, { count: 2 }].map(async (extra) => {
        const fetcher = vi.fn<typeof fetch>().mockResolvedValue(page([record], extra));
        const response = await createApp({ functionSignaturesFetch: fetcher }).request(
          path,
          {},
          env,
        );
        expect(functionSignaturesSchema.parse(await response.json()).complete).toBe(false);
        expect(fetcher).toHaveBeenCalledTimes(1);
      }),
    );
  });
  it.each(["truthful", "missing", "lying"])(
    "cancels an oversized %s body before JSON parsing",
    async (variant) => {
      const cancel = vi.fn();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(65537));
        },
        cancel,
      });
      const responseHeaders = new Headers({ "Content-Type": "application/json" });
      if (variant !== "missing")
        responseHeaders.set("Content-Length", variant === "truthful" ? "65537" : "1");
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response(stream, { headers: responseHeaders }));
      const response = await createApp({ functionSignaturesFetch: fetcher }).request(path, {}, env);
      expect(response.status).toBe(502);
      expect(cancel).toHaveBeenCalledTimes(1);
    },
  );
  it.each([301, 302, 307, 500])(
    "cancels response status %s and never follows its location",
    async (status) => {
      const cancel = vi.fn();
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(new ReadableStream({ cancel }), {
          status,
          headers: { Location: "https://evil.test/SECRET", "Content-Type": "application/json" },
        }),
      );
      const response = await createApp({ functionSignaturesFetch: fetcher }).request(path, {}, env);
      expect(response.status).toBe(502);
      expect(cancel).toHaveBeenCalledOnce();
      expect(fetcher).toHaveBeenCalledOnce();
      expect(await response.text()).not.toContain("SECRET");
    },
  );
  it.each([
    { name: "over-budget signature", bad: { ...record, text_signature: "f".repeat(513) + "()" } },
    { name: "invalid ID", bad: { ...record, id: -1 } },
    { name: "foreign selector", bad: { ...record, hex_signature: "0x095ea7b3" } },
    { name: "missing record", bad: null },
  ])("keeps valid candidates when one source record has $name", async ({ bad }) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(page([bad, record]));
    const app = createApp({ functionSignaturesFetch: fetcher, now: () => 0 });
    const response = await app.request(path, {}, env);
    expect(response.status).toBe(200);
    const result = functionSignaturesSchema.parse(await response.json());
    expect(result.complete).toBe(false);
    expect(result.signatures).toEqual([{ signature: record.text_signature, sourceRecordId: "1" }]);
    const cached = await app.request(path, {}, env);
    expect(await cached.json()).toEqual(result);
    expect(fetcher).toHaveBeenCalledOnce();
    const onlyBad = await createApp({
      functionSignaturesFetch: vi.fn<typeof fetch>().mockResolvedValue(page([bad])),
    }).request(path, {}, env);
    expect(onlyBad.status).toBe(200);
    expect(functionSignaturesSchema.parse(await onlyBad.json())).toMatchObject({
      complete: false,
      signatures: [],
    });
  });
  it.each(["too-many", "invalid-json", "invalid-utf8", "html"])(
    "refuses malformed source %s without source details",
    async (variant) => {
      const variants: Record<string, () => Response> = {
        "too-many": () => page(Array(101).fill(record)),
        "invalid-json": () =>
          new Response("PRIVATE_DETAIL", { headers: { "Content-Type": "application/json" } }),
        "invalid-utf8": () =>
          new Response(new Uint8Array([0xff]), { headers: { "Content-Type": "application/json" } }),
        html: () => new Response("PRIVATE_DETAIL", { headers: { "Content-Type": "text/html" } }),
      };
      const factory = variants[variant];
      expect(factory).toBeDefined();
      if (!factory) throw new Error("Missing test fixture");
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(factory());
      const response = await createApp({ functionSignaturesFetch: fetcher }).request(path, {}, env);
      expect(response.status).toBe(502);
      expect(await response.text()).not.toContain("PRIVATE_DETAIL");
    },
  );
  it("cancels a stalled stream at3seconds and releases admission", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(
      async () =>
        new Response(new ReadableStream({ cancel }), {
          headers: { "Content-Type": "application/json" },
        }),
    );
    const app = createApp({ functionSignaturesFetch: fetcher });
    const pending = app.request(path, {}, env);
    await vi.advanceTimersByTimeAsync(3001);
    expect((await pending).status).toBe(504);
    expect(cancel).toHaveBeenCalledOnce();
    fetcher.mockImplementation(async () => page());
    expect((await app.request(path, {}, env)).status).toBe(200);
  });
  it("reserves normal RPC reads while two lookups stall and abort frees lookup slots", async () => {
    const cancel = vi.fn();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(
      async () =>
        new Response(new ReadableStream({ cancel }), {
          headers: { "Content-Type": "application/json" },
        }),
    );
    const client = createPublicClient({
      transport: custom({
        request: async ({ method }) => {
          if (method === "eth_chainId") return "0x7a69";
          if (method === "eth_blockNumber") return "0x10";
          if (method === "eth_getBalance") return "0x20";
          throw new Error("Unexpected method");
        },
        retryCount: 0,
      }),
    });
    let time = 0;
    const app = createApp({
      functionSignaturesFetch: fetcher,
      clientFactory: () => client,
      now: () => time,
    });
    const controllers = [new AbortController(), new AbortController()];
    // Pass Request directly: an unnecessary Hono clone loses abort propagation after Node GC.
    const requests = controllers.map((controller, index) =>
      app.request(
        new Request(`https://fixture.test${path}`, {
          signal: controller.signal,
          ...headers(String(index)),
        }),
        undefined,
        env,
      ),
    );
    try {
      await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
      expect((await app.request(path, headers("3"), env)).status).toBe(429);
      expect(
        (
          await app.request(
            "/api/balance?chainId=31337&address=0x1111111111111111111111111111111111111111",
            {},
            env,
          )
        ).status,
      ).toBe(200);
    } finally {
      for (const controller of controllers) controller.abort();
      await Promise.all(requests);
    }
    expect(cancel).toHaveBeenCalledTimes(2);
    time = 1001;
    fetcher.mockImplementation(async () => page());
    expect((await app.request(path, headers("4"), env)).status).toBe(200);
  });
  it("aborts pending fetch on caller cancellation and cancels a late source body", async () => {
    let resolve: ((response: Response) => void) | undefined;
    const fetcher = vi.fn<typeof fetch>().mockImplementation(
      () =>
        new Promise<Response>((done) => {
          resolve = done;
        }),
    );
    const app = createApp({ functionSignaturesFetch: fetcher });
    const controller = new AbortController();
    const pending = app.request(
      new Request(`https://fixture.test${path}`, { signal: controller.signal }),
      undefined,
      env,
    );
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    controller.abort();
    expect((await pending).status).toBe(502);
    expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    const cancel = vi.fn();
    if (!resolve) throw new Error("Missing pending fetch");
    resolve(new Response(new ReadableStream({ cancel })));
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
  });
  it.each(["cancel", "timeout"])(
    "retains physical slots after %s until ignored-abort fetches settle",
    async (mode) => {
      vi.useFakeTimers();
      let time = 0;
      const held: { resolve(response: Response): void; reject(cause: Error): void }[] = [];
      const fetcher = vi.fn<typeof fetch>().mockImplementation(
        () =>
          new Promise<Response>((resolve, reject) => {
            held.push({ resolve, reject });
          }),
      );
      const clientFactory = vi.fn();
      const app = createApp({ functionSignaturesFetch: fetcher, clientFactory, now: () => time });
      const controllers = [new AbortController(), new AbortController()];
      const pending = controllers.map((controller, index) =>
        app.request(
          new Request(`https://fixture.test${path}`, {
            signal: controller.signal,
            headers: { "CF-Connecting-IP": `held-${index}` },
          }),
          undefined,
          env,
        ),
      );
      try {
        await vi.advanceTimersByTimeAsync(0);
        expect(fetcher).toHaveBeenCalledTimes(2);
        if (mode === "cancel") controllers.forEach((controller) => controller.abort());
        else await vi.advanceTimersByTimeAsync(3000);
        expect((await Promise.all(pending)).map(({ status }) => status)).toEqual(
          mode === "cancel" ? [502, 502] : [504, 504],
        );
        expect(fetcher.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
        time = 3100;
        fetcher.mockImplementation(async () => page());
        const refused = await app.request(path, headers("third"), env);
        expect(refused.status).toBe(429);
        expect(await refused.json()).toMatchObject({
          error: { code: "signature_lookup_rate_limited" },
        });
        expect(fetcher).toHaveBeenCalledTimes(2);
        expect((await app.request("/api/chains", {}, env)).status).toBe(200);
        expect(clientFactory).not.toHaveBeenCalled();
        const cancel = vi.fn();
        const read = vi.fn();
        const lateBody = new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              read();
              controller.close();
            },
            cancel,
          },
          { highWaterMark: 0 },
        );
        const first = held[0],
          second = held[1];
        if (!first || !second) throw new Error("Missing held transports");
        first.resolve(new Response(lateBody, { headers: { "Content-Type": "application/json" } }));
        await vi.advanceTimersByTimeAsync(0);
        expect(cancel).toHaveBeenCalledOnce();
        expect(read).not.toHaveBeenCalled();
        expect((await app.request(path, headers("reused"), env)).status).toBe(200);
        expect(fetcher).toHaveBeenCalledTimes(3);
        // Fresh successful response is cached; the abandoned late body was not used.
        expect((await app.request(path, headers("cached"), env)).status).toBe(200);
        expect(fetcher).toHaveBeenCalledTimes(3);
        second.reject(new Error("Synthetic late source failure"));
        await vi.advanceTimersByTimeAsync(0);
        time += 3_600_001;
        expect((await app.request(path, headers("after-settlement"), env)).status).toBe(200);
        expect(fetcher).toHaveBeenCalledTimes(4);
      } finally {
        controllers.forEach((controller) => controller.abort());
        for (const deferred of held) deferred.resolve(page());
        await vi.advanceTimersByTimeAsync(0);
        await Promise.all(pending);
      }
    },
    2000,
  );
  it("retains physical body slots until ignored cancellation actually settles", async () => {
    vi.useFakeTimers();
    let time = 0;
    const releases: (() => void)[] = [];
    const cancel = vi.fn(() => new Promise<void>((resolve) => releases.push(resolve)));
    const fetcher = vi.fn<typeof fetch>().mockImplementation(
      async () =>
        new Response(new ReadableStream({ cancel }), {
          headers: { "Content-Type": "application/json" },
        }),
    );
    const app = createApp({ functionSignaturesFetch: fetcher, now: () => time });
    const controllers = [new AbortController(), new AbortController()];
    const pending = controllers.map((controller) =>
      app.request(
        new Request(`https://fixture.test${path}`, { signal: controller.signal }),
        undefined,
        env,
      ),
    );
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(fetcher).toHaveBeenCalledTimes(2);
      controllers.forEach((controller) => controller.abort());
      expect((await Promise.all(pending)).map(({ status }) => status)).toEqual([502, 502]);
      expect(cancel).toHaveBeenCalledTimes(2);
      time = 1100;
      fetcher.mockImplementation(async () => page());
      expect((await app.request(path, headers("third-body"), env)).status).toBe(429);
      expect(fetcher).toHaveBeenCalledTimes(2);
      for (const release of releases) release();
      await vi.advanceTimersByTimeAsync(0);
      expect((await app.request(path, headers("settled-body"), env)).status).toBe(200);
      expect(fetcher).toHaveBeenCalledTimes(3);
    } finally {
      controllers.forEach((controller) => controller.abort());
      for (const release of releases) release();
      await vi.advanceTimersByTimeAsync(0);
      await Promise.all(pending);
    }
  }, 2000);
  it("counts cache hits toward six attempts/min/IP and does not throttle normal reads", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => page());
    let time = 0;
    const app = createApp({ functionSignaturesFetch: fetcher, now: () => time });
    await Array.from({ length: 6 }).reduce<Promise<void>>(async (previous) => {
      await previous;
      expect((await app.request(path, headers("one"), env)).status).toBe(200);
    }, Promise.resolve());
    expect(fetcher).toHaveBeenCalledOnce();
    expect((await app.request(path, headers("one"), env)).status).toBe(429);
    expect((await app.request(path, headers("two"), env)).status).toBe(200);
    expect((await app.request("/api/chains", headers("one"), env)).status).toBe(200);
    time = 60_000;
    expect((await app.request(path, headers("one"), env)).status).toBe(200);
  });
  it("counts invalid attempts before query parsing", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const app = createApp({ functionSignaturesFetch: fetcher });
    await Array.from({ length: 6 }).reduce<Promise<void>>(async (previous) => {
      await previous;
      expect((await app.request("/api/function-signatures?selector=bad", {}, env)).status).toBe(
        400,
      );
    }, Promise.resolve());
    expect((await app.request(path, {}, env)).status).toBe(429);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("paces uncached starts and respects source Retry-After without retries", async () => {
    let time = 0;
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(
        async () => new Response(null, { status: 429, headers: { "Retry-After": "30" } }),
      );
    const app = createApp({ functionSignaturesFetch: fetcher, now: () => time });
    expect((await app.request(path, {}, env)).status).toBe(429);
    time = 2000;
    expect((await app.request(path, {}, env)).status).toBe(429);
    expect(fetcher).toHaveBeenCalledOnce();
    time = 30_000;
    fetcher.mockImplementation(async () => page());
    expect((await app.request(path, {}, env)).status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("expires negative cache quickly and evicts positive cache after one hour", async () => {
    let time = 0;
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => page([]));
    const app = createApp({ functionSignaturesFetch: fetcher, now: () => time });
    await app.request(path, {}, env);
    time = 59_999;
    await app.request(path, {}, env);
    expect(fetcher).toHaveBeenCalledOnce();
    time = 60_000;
    fetcher.mockImplementation(async () => page());
    await app.request(path, {}, env);
    expect(fetcher).toHaveBeenCalledTimes(2);
    time += 3_600_001;
    await app.request(path, {}, env);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it.each(["entries", "bytes"])(
    "evicts lookup cache by its %s budget before TTL expiry",
    async (budget) => {
      let time = 0;
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
        const selector = new URL(String(input)).searchParams.get("hex_signature");
        const count = budget === "bytes" ? 100 : 1;
        return Response.json({
          count,
          next: null,
          results: Array.from({ length: count }, (_, id) => ({
            id,
            hex_signature: selector,
            text_signature: budget === "bytes" ? `${"f".repeat(500)}${id}()` : "f()",
          })),
        });
      });
      const app = createApp({ functionSignaturesFetch: fetcher, now: () => time });
      const count = budget === "bytes" ? 12 : 65;
      await Array.from({ length: count }, (_, index) => index).reduce<Promise<void>>(
        async (previous, index) => {
          await previous;
          time += 1100;
          const response = await app.request(
            `/api/function-signatures?selector=0x${index.toString(16).padStart(8, "0")}`,
            headers(String(index)),
            env,
          );
          expect(response.status).toBe(200);
        },
        Promise.resolve(),
      );
      expect(fetcher).toHaveBeenCalledTimes(count);
      // Most recent entry remains cached; the oldest must have been evicted by size,
      // not age (only72seconds elapsed, versus the one-hour positive TTL).
      expect(
        (
          await app.request(
            `/api/function-signatures?selector=0x${(count - 1).toString(16).padStart(8, "0")}`,
            headers("latest"),
            env,
          )
        ).status,
      ).toBe(200);
      expect(fetcher).toHaveBeenCalledTimes(count);
      time += 1100;
      expect(
        (await app.request("/api/function-signatures?selector=0x00000000", headers("oldest"), env))
          .status,
      ).toBe(200);
      expect(fetcher).toHaveBeenCalledTimes(count + 1);
    },
  );
  it("leaves unknown methods/routes as JSON errors without fetching", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const app = createApp({ functionSignaturesFetch: fetcher });
    expect((await app.request(path, { method: "POST" }, env)).status).toBe(404);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
