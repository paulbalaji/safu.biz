import { z } from "zod";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPublicClient, custom, encodeAbiParameters } from "viem";
import { readSafeExtensionsResponse, safeExtensionsQuerySchema } from "../src/safe-extensions.js";
import { safeExtensionsObservationSchema } from "@safu/core";

const safe = "0x1111111111111111111111111111111111111111";
const reference = { chainId: 31337, safe, version: "1.5.0" };
const query = { chainId: ["31337"], address: [safe], version: ["1.5.0"] };
const hash = `0x${"ab".repeat(32)}`;
const header = { number: "0x7b", hash };
const values = [
  "0x7a69",
  header,
  encodeAbiParameters([{ type: "string" }], ["1.5.0"]),
  `0x${"00".repeat(32)}`,
  `0x${"00".repeat(32)}`,
  encodeAbiParameters(
    [{ type: "address[]" }, { type: "address" }],
    [[], "0x0000000000000000000000000000000000000001"],
  ),
  header,
];
function fixture(reply: (index: number) => unknown = (i) => values[i]) {
  const calls: string[] = [];
  const client = createPublicClient({
    transport: custom({
      request: async ({ method }) => {
        calls.push(method);
        return await reply(calls.length - 1);
      },
    }),
  });
  return { client, calls };
}
afterEach(() => vi.restoreAllMocks());
describe("extension HTTP projection", () => {
  it("requires exactly one configured identity argument and no extra query fields", () => {
    expect(safeExtensionsQuerySchema.parse(query)).toEqual(reference);
    for (const input of [
      { ...query, chainId: ["31337", "1"] },
      { ...query, address: [safe, safe] },
      { ...query, version: [] },
      { ...query, rpcUrl: ["private"] },
      { ...query, chainId: ["031337"] },
      { ...query, chainId: ["9007199254740992"] },
      { ...query, version: ["2.0.0"] },
    ])
      expect(safeExtensionsQuerySchema.safeParse(input).success).toBe(false);
  });
  it("returns the strict seven-call observation within 4KiB with no-store", async () => {
    const { client, calls } = fixture();
    const response = await readSafeExtensionsResponse(
      reference,
      client,
      new AbortController().signal,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.text();
    expect(new TextEncoder().encode(body).length).toBeLessThanOrEqual(4096);
    expect(safeExtensionsObservationSchema.parse(JSON.parse(body))).toMatchObject({
      status: "complete",
      runtimeIdentity: "not_checked",
    });
    expect(calls).toHaveLength(7);
  });
  it("serializes only a fixed unavailable reason after private provider failures", async () => {
    const { client, calls } = fixture(() => {
      throw new Error("https://private.example/token-secret");
    });
    const response = await readSafeExtensionsResponse(
      reference,
      client,
      new AbortController().signal,
    );
    const text = await response.text();
    expect(JSON.parse(text)).toMatchObject({ status: "unavailable", reason: "header_unavailable" });
    expect(text).not.toMatch(/private|secret/);
    expect(calls).toHaveLength(1);
  });
  it("never serializes partial fields across a changed header", async () => {
    const { client, calls } = fixture((i) =>
      i === 6 ? { ...header, hash: `0x${"cd".repeat(32)}` } : values[i],
    );
    const response = await readSafeExtensionsResponse(
      reference,
      client,
      new AbortController().signal,
    );
    const result = await response.json();
    expect(result).toMatchObject({ status: "unavailable", reason: "header_changed" });
    expect(result).not.toHaveProperty("guard");
    expect(calls).toHaveLength(7);
  });
  it("pre-aborted calls dispatch nothing and a final-header abort emits no response", async () => {
    const early = new AbortController();
    early.abort(new Error("cancelled"));
    const first = fixture();
    await expect(readSafeExtensionsResponse(reference, first.client, early.signal)).rejects.toThrow(
      "cancelled",
    );
    expect(first.calls).toHaveLength(0);
    const late = new AbortController();
    const last = fixture((i) => {
      if (i === 6) late.abort(new Error("cancelled"));
      return values[i];
    });
    await expect(readSafeExtensionsResponse(reference, last.client, late.signal)).rejects.toThrow(
      "cancelled",
    );
    expect(last.calls).toHaveLength(7);
  });
});

describe("extension route admission and transport", () => {
  const environment = {
    SAFU_RPC_URLS_JSON: JSON.stringify({
      "31337": { name: "Owned fixture", rpcUrl: "http://127.0.0.1:8545" },
    }),
  };
  const path = `/api/safe-extensions?chainId=31337&address=${safe}&version=1.5.0`;
  it("uses the actual route and seven configured bounded provider calls", async () => {
    const { createApp } = await import("../src/index.js");
    const calls: { method: string; params?: unknown }[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      expect(String(input)).toBe("http://127.0.0.1:8545/");
      expect(init?.redirect).toBe("manual");
      const packet = z
        .object({ id: z.number(), method: z.string(), params: z.unknown().optional() })
        .parse(JSON.parse(String(init?.body)));
      calls.push(packet);
      return Response.json({ jsonrpc: "2.0", id: packet.id, result: values[calls.length - 1] });
    });
    const response = await createApp().request(path, {}, environment);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "complete" });
    expect(calls).toHaveLength(7);
    expect(calls[1]?.params).toEqual(["latest", false]);
    expect(calls[6]?.params).toEqual(["0x7b", false]);
  });
  it("shares the existing 30/minute RPC bucket and refuses malformed queries before RPC", async () => {
    const { createApp } = await import("../src/index.js");
    let now = 0;
    const { client, calls } = fixture((i) => values[i % 7]);
    const app = createApp({ clientFactory: () => client, now: () => now });
    expect((await app.request(`${path}&version=1.3.0`, {}, environment)).status).toBe(400);
    expect(calls).toHaveLength(0);
    // The malformed admitted request consumes the same existing bucket.
    await Array.from({ length: 29 }).reduce<Promise<void>>(async (previous) => {
      await previous;
      expect((await app.request(path, {}, environment)).status).toBe(200);
    }, Promise.resolve());
    expect((await app.request(path, {}, environment)).status).toBe(429);
    expect(
      (await app.request(`/api/balance?chainId=31337&address=${safe}`, {}, environment)).status,
    ).toBe(429);
    now = 60_001;
    expect((await app.request(path, {}, environment)).status).toBe(200);
    expect(calls).toHaveLength(30 * 7);
  });
  it("shares the eight-request isolate cap", async () => {
    const { createApp } = await import("../src/index.js");
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started = 0;
    const app = createApp({
      clientFactory: () =>
        fixture(async (i) => {
          if (i === 0) {
            started++;
            await gate;
          }
          return values[i];
        }).client,
    });
    const pending = Array.from({ length: 8 }, () => app.request(path, {}, environment));
    await vi.waitFor(() => expect(started).toBe(8));
    expect((await app.request(path, {}, environment)).status).toBe(429);
    expect(
      (await app.request(`/api/balance?chainId=31337&address=${safe}`, {}, environment)).status,
    ).toBe(429);
    release();
    expect((await Promise.all(pending)).every((response) => response.status === 200)).toBe(true);
  });
  it("aborts three held field calls at five seconds without an eighth or final-header call", async () => {
    const { createApp } = await import("../src/index.js");
    vi.useFakeTimers();
    const calls: string[] = [];
    let active = 0;
    let settled = 0;
    try {
      const app = createApp({
        clientFactory: (_chain, signal) =>
          createPublicClient({
            transport: custom({
              request: async ({ method }) => {
                calls.push(method);
                const index = calls.length - 1;
                if (index < 3) return values[index];
                active++;
                try {
                  return await new Promise<never>((_resolve, reject) => {
                    if (signal?.aborted) reject(signal.reason);
                    else
                      signal?.addEventListener("abort", () => reject(signal.reason), {
                        once: true,
                      });
                  });
                } finally {
                  active--;
                  settled++;
                }
              },
            }),
          }),
      });
      const pending = app.request(path, {}, environment);
      await vi.advanceTimersByTimeAsync(0);
      expect(active).toBe(3);
      expect(calls).toHaveLength(6);
      await vi.advanceTimersByTimeAsync(5000);
      const response = await pending;
      expect(response.status).toBe(504);
      expect(active).toBe(0);
      expect(settled).toBe(3);
      expect(calls).toHaveLength(6);
    } finally {
      vi.useRealTimers();
    }
  });
});

it("cancels an over-1MiB provider body before decoding and queues no extension calls", async () => {
  const { createApp } = await import("../src/index.js");
  let cancelled = false;
  let calls = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
    calls++;
    return new Response(
      new ReadableStream({
        cancel() {
          cancelled = true;
        },
      }),
      { headers: { "content-length": "1048577" } },
    );
  });
  const environment = {
    SAFU_RPC_URLS_JSON: JSON.stringify({
      "31337": { name: "Owned fixture", rpcUrl: "http://127.0.0.1:8545" },
    }),
  };
  const response = await createApp().request(
    `/api/safe-extensions?chainId=31337&address=${safe}&version=1.5.0`,
    {},
    environment,
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    status: "unavailable",
    reason: "header_unavailable",
  });
  expect(calls).toBe(1);
  expect(cancelled).toBe(true);
});
