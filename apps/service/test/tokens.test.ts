import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createClient,
  custom,
  encodeAbiParameters,
  encodeErrorResult,
  parseAbi,
  zeroAddress,
} from "viem";
import { z } from "zod";
import { safeTokenSnapshotSchema } from "@safu/core";
import { createApp } from "../src/index.js";
import { createTokenClient } from "../src/token-client.js";

const safe = "0x4444444444444444444444444444444444444444";
const token = "0x5555555555555555555555555555555555555555";
const badAddress = "0x52908400098527886e0F7030069857D2E4169EE7";
const hash = `0x${"ab".repeat(32)}`;
const environment = {
  SAFU_RPC_URLS_JSON: JSON.stringify({
    "31337": { name: "Local token fixture", rpcUrl: "http://127.0.0.1:8545" },
  }),
};
const path = `/api/token?chainId=31337&address=${safe}&token=${token}`;
const rpcSchema = z.object({
  id: z.number(),
  method: z.string(),
  params: z.array(z.unknown()).optional(),
});
type Rpc = z.infer<typeof rpcSchema>;
const callSchema = z.tuple([
  z.object({
    from: z.string(),
    to: z.string(),
    data: z.string(),
    value: z.string(),
    gas: z.string(),
  }),
  z.strictObject({ blockHash: z.literal(hash), requireCanonical: z.literal(true) }),
]);
const header = { number: "0x7b", hash };
const rawResults: Record<string, string> = {
  "0x70a08231": encodeAbiParameters([{ type: "uint256" }], [7n]),
  "0x313ce567": encodeAbiParameters([{ type: "uint8" }], [6]),
  "0x95d89b41": encodeAbiParameters([{ type: "string" }], ["TKN"]),
};
function result(rpc: Rpc): unknown {
  if (rpc.method === "eth_chainId") return "0x7a69";
  if (rpc.method === "eth_getBlockByNumber") return header;
  if (rpc.method === "eth_call") {
    const [call] = callSchema.parse(rpc.params);
    const value = rawResults[call.data.slice(0, 10)];
    if (value !== undefined) return value;
  }
  throw new Error("Unexpected RPC method or selector");
}
function mockRpc(
  reply: (rpc: Rpc, signal: AbortSignal | null | undefined) => Response | Promise<Response> = (
    rpc,
  ) => Response.json({ jsonrpc: "2.0", id: rpc.id, result: result(rpc) }),
  origins: string[] = [],
) {
  const calls: Rpc[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    origins.push(new URL(String(input)).origin);
    expect(origins.at(-1)).toBe("http://127.0.0.1:8545");
    expect(init?.redirect).toBe("manual");
    expect(init?.method).toBe("POST");
    expect(typeof init?.body).toBe("string");
    const rpc = rpcSchema.parse(JSON.parse(String(init?.body)));
    calls.push(rpc);
    return reply(rpc, init?.signal);
  });
  return calls;
}
function streamed(id: number, declared: string | undefined, bytes: number) {
  let cancelled = false;
  let emitted = 0;
  const text = JSON.stringify({ jsonrpc: "2.0", id, result: "0x01" }) + " ".repeat(bytes);
  const encoded = new TextEncoder().encode(text);
  const response = new Response(
    new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (emitted >= encoded.length) {
            controller.close();
            return;
          }
          const end = Math.min(emitted + 1024, encoded.length);
          controller.enqueue(encoded.subarray(emitted, end));
          emitted = end;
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
  return { response, cancelled: () => cancelled, emitted: () => emitted };
}
function gate() {
  let release: (() => void) | undefined;
  const promise = new Promise<void>((done) => {
    release = done;
  });
  return {
    promise,
    release() {
      if (!release) throw new Error("Missing resolver");
      release();
    },
  };
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("token route boundary", () => {
  it.each([
    `/api/token?chainId=31337&address=${safe}`,
    `${path}&rpcUrl=https://untrusted.invalid`,
    `${path}&gas=999999999`,
    `${path}&token=${token}`,
    `${path}&address=${safe}`,
    `${path}&chainId=31337`,
    path.replace("31337", "031337"),
    path.replace("31337", "0"),
    path.replace(safe, zeroAddress),
    path.replace(token, zeroAddress),
    path.replace(token, badAddress),
  ])(
    "refuses malformed, duplicate or caller-controlled query fields before external work (%s)",
    async (input) => {
      const factory = vi.fn(() =>
        createTokenClient("http://127.0.0.1:8545", new AbortController().signal),
      );
      const fetcher = vi.spyOn(globalThis, "fetch");
      const response = await createApp({ tokenClientFactory: factory }).request(
        input,
        {},
        environment,
      );
      expect(response.status).toBe(400);
      expect(factory).not.toHaveBeenCalled();
      expect(fetcher).not.toHaveBeenCalled();
    },
  );
  it("requires a configured chain and never accepts writes", async () => {
    const fetcher = vi.spyOn(globalThis, "fetch");
    const app = createApp();
    expect((await app.request(path, {}, {})).status).toBe(404);
    expect((await app.request(path.replace("31337", "1"), {}, environment)).status).toBe(404);
    expect((await app.request(path, { method: "POST" }, environment)).status).toBe(404);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("does not return or log configured provider URLs, keys or upstream errors", async () => {
    const key = "synthetic_token_api_key";
    const logger = vi.spyOn(console, "error");
    const calls = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      expect(String(input)).toBe(`https://eth-mainnet.g.alchemy.com/v2/${key}`);
      const rpc = rpcSchema.parse(JSON.parse(String(init?.body)));
      return Response.json({
        jsonrpc: "2.0",
        id: rpc.id,
        error: { code: -32000, message: `PRIVATE_PROVIDER ${String(input)}` },
      });
    });
    const response = await createApp().request(
      path.replace("31337", "1"),
      {},
      { ALCHEMY_API_KEY: key },
    );
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      error: { code: "rpc_read_failed", message: "RPC read failed" },
    });
    expect(calls).toHaveBeenCalledOnce();
    expect(logger).not.toHaveBeenCalled();
  });
  it("returns source-bound nullable fields through exactly six fixed, bounded read requests", async () => {
    const calls = mockRpc();
    const response = await createApp().request(path, {}, environment);
    expect(response.status).toBe(200);
    expect(safeTokenSnapshotSchema.parse(await response.json())).toEqual({
      chainId: 31337,
      safe,
      token,
      blockNumber: "123",
      blockHash: hash,
      balance: "7",
      decimals: 6,
      symbol: "TKN",
    });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(calls.map((rpc) => rpc.method)).toEqual([
      "eth_chainId",
      "eth_getBlockByNumber",
      "eth_call",
      "eth_call",
      "eth_call",
      "eth_getBlockByNumber",
    ]);
    expect(calls[1]?.params).toEqual(["latest", false]);
    expect(calls[5]?.params).toEqual(["0x7b", false]);
    expect(calls.slice(2, 5).map((rpc) => rpc.params)).toEqual([
      [
        {
          from: safe,
          to: token,
          value: "0x0",
          gas: "0x186a0",
          data: `0x70a08231${safe.slice(2).padStart(64, "0")}`,
        },
        { blockHash: hash, requireCanonical: true },
      ],
      [
        { from: safe, to: token, value: "0x0", gas: "0x186a0", data: "0x313ce567" },
        { blockHash: hash, requireCanonical: true },
      ],
      [
        { from: safe, to: token, value: "0x0", gas: "0x186a0", data: "0x95d89b41" },
        { blockHash: hash, requireCanonical: true },
      ],
    ]);
  });
  it.each(["chain", "malformed_header", "reorg", "provider"])(
    "fails whole context safely for %s",
    async (failure) => {
      let headers = 0;
      const calls = mockRpc((rpc) => {
        let value = result(rpc);
        if (failure === "provider")
          return Response.json({
            jsonrpc: "2.0",
            id: rpc.id,
            error: { code: -32000, message: "PRIVATE_PROVIDER https://secret.invalid/API_KEY" },
          });
        if (failure === "chain" && rpc.method === "eth_chainId") value = "0x1";
        if (rpc.method === "eth_getBlockByNumber") {
          headers++;
          if (failure === "malformed_header") value = { number: "bad PRIVATE_PROVIDER", hash };
          if (failure === "reorg" && headers === 2)
            value = { ...header, hash: `0x${"cd".repeat(32)}` };
        }
        return Response.json({ jsonrpc: "2.0", id: rpc.id, result: value });
      });
      const response = await createApp().request(path, {}, environment);
      expect(response.status).toBe(502);
      expect(await response.text()).not.toMatch(/PRIVATE_PROVIDER|secret.invalid|API_KEY|bad|abcd/);
      expect(calls.length).toBe(failure === "reorg" ? 6 : failure === "malformed_header" ? 2 : 1);
    },
  );
});

describe("actual token HTTP transport", () => {
  it.each([undefined, "2", "4097"])(
    "caps actual token JSON bytes before decode, including declared length %s",
    async (declared) => {
      let body: ReturnType<typeof streamed> | undefined;
      const calls = mockRpc((rpc) => {
        if (
          rpc.method === "eth_call" &&
          callSchema.parse(rpc.params)[0].data.startsWith("0x70a08231")
        ) {
          body = streamed(rpc.id, declared, 8192);
          return body.response;
        }
        return Response.json({ jsonrpc: "2.0", id: rpc.id, result: result(rpc) });
      });
      const response = await createApp().request(path, {}, environment);
      expect(response.status).toBe(502);
      expect(await response.json()).toEqual({
        error: { code: "rpc_read_failed", message: "RPC read failed" },
      });
      expect(body?.cancelled()).toBe(true);
      expect(body?.emitted()).toBeLessThanOrEqual(declared === "4097" ? 0 : 5120);
      expect(calls).toHaveLength(3);
    },
  );
  it.each([
    { code: -32603, message: "PRIVATE internal RPC failure" },
    { code: -32005, message: "PRIVATE rate limit" },
    { code: -32000, message: "PRIVATE block is not canonical" },
    { code: -32001, message: "PRIVATE block not found" },
    { code: -32602, message: "PRIVATE block hash unsupported" },
  ])("refuses failed token calls without fallback or queued reads (%j)", async (error) => {
    const calls = mockRpc((rpc) =>
      Response.json({
        jsonrpc: "2.0",
        id: rpc.id,
        ...(rpc.method === "eth_call" ? { error } : { result: result(rpc) }),
      }),
    );
    const response = await createApp().request(path, {}, environment);
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain("PRIVATE");
    expect(calls).toHaveLength(3);
  });
  it("stops queued token work on a per-call timeout before the whole request deadline", async () => {
    vi.useFakeTimers();
    const calls = mockRpc(async (rpc, signal) => {
      if (rpc.method !== "eth_call")
        return Response.json({ jsonrpc: "2.0", id: rpc.id, result: result(rpc) });
      return new Promise<Response>((_done, fail) =>
        signal?.addEventListener("abort", () => fail(new DOMException("Aborted", "AbortError")), {
          once: true,
        }),
      );
    });
    const response = createApp().request(path, {}, environment);
    await vi.advanceTimersByTimeAsync(5001);
    expect((await response).status).toBe(502);
    expect(calls).toHaveLength(3);
  });
  it("keeps legitimate block transaction lists above 4KiB and the normal 1MiB header cap", async () => {
    mockRpc((rpc) =>
      Response.json({
        jsonrpc: "2.0",
        id: rpc.id,
        result:
          rpc.method === "eth_getBlockByNumber"
            ? { ...header, transactions: Array.from({ length: 128 }, () => hash) }
            : result(rpc),
      }),
    );
    expect((await createApp().request(path, {}, environment)).status).toBe(200);
  });
  it.each([undefined, "2", "1048577"])(
    "cancels oversized block JSON and stops queued token calls (declared length %s)",
    async (declared) => {
      let body: ReturnType<typeof streamed> | undefined;
      const calls = mockRpc((rpc) => {
        if (rpc.method === "eth_getBlockByNumber") {
          body = streamed(rpc.id, declared, 1_048_577);
          return body.response;
        }
        return Response.json({ jsonrpc: "2.0", id: rpc.id, result: result(rpc) });
      });
      const response = await createApp().request(path, {}, environment);
      expect(response.status).toBe(502);
      expect(body?.cancelled()).toBe(true);
      expect(calls.map((rpc) => rpc.method)).toEqual(["eth_chainId", "eth_getBlockByNumber"]);
    },
  );
  it.each([301, 302, 303, 307, 308])(
    "never follows header redirect %s or retries the request",
    async (status) => {
      const calls = mockRpc(
        () =>
          new Response("PRIVATE_REDIRECT", {
            status,
            headers: { Location: "https://untrusted.invalid/PRIVATE_REDIRECT" },
          }),
      );
      const response = await createApp().request(path, {}, environment);
      expect(response.status).toBe(502);
      expect(await response.text()).not.toMatch(/PRIVATE_REDIRECT|untrusted/);
      expect(calls).toHaveLength(1);
    },
  );
  it("returns null on OffchainLookup without requesting the URL, callback or another ABI", async () => {
    const lookup = encodeErrorResult({
      abi: parseAbi([
        "error OffchainLookup(address sender,string[] urls,bytes callData,bytes4 callbackFunction,bytes extraData)",
      ]),
      errorName: "OffchainLookup",
      args: [token, ["https://untrusted.invalid/{data}"], "0xabcd", "0x12345678", "0x"],
    });
    const origins: string[] = [];
    const calls = mockRpc(
      (rpc) =>
        rpc.method === "eth_call"
          ? Response.json({
              jsonrpc: "2.0",
              id: rpc.id,
              error: { code: 3, message: "PRIVATE_REVERT", data: lookup },
            })
          : Response.json({ jsonrpc: "2.0", id: rpc.id, result: result(rpc) }),
      origins,
    );
    const response = await createApp().request(path, {}, environment);
    expect(response.status).toBe(200);
    expect(safeTokenSnapshotSchema.parse(await response.json())).toMatchObject({
      balance: null,
      decimals: null,
      symbol: null,
    });
    expect(origins).toEqual(Array.from({ length: 6 }, () => "http://127.0.0.1:8545"));
    expect(calls).toHaveLength(6);
    expect(
      calls
        .filter((rpc) => rpc.method === "eth_call")
        .map((rpc) => callSchema.parse(rpc.params)[0].data.slice(0, 10)),
    ).toEqual(["0x70a08231", "0x313ce567", "0x95d89b41"]);
  });
  it("rejects non-token/read methods before any HTTP request", async () => {
    const fetcher = vi.spyOn(globalThis, "fetch");
    const client = createTokenClient("http://127.0.0.1:8545", new AbortController().signal);
    await expect(
      client.request({ method: "eth_getBalance", params: [safe, "latest"] }),
    ).rejects.toThrow();
    await expect(
      client.request({ method: "eth_sendRawTransaction", params: ["0x"] }),
    ).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("token request lifecycle and shared admission", () => {
  it("honors caller cancellation and starts no queued RPC phase", async () => {
    const controller = new AbortController();
    let aborted = false;
    const calls = mockRpc(
      async (_rpc, signal) =>
        new Promise<Response>((_done, fail) => {
          signal?.addEventListener(
            "abort",
            () => {
              aborted = true;
              fail(new DOMException("Aborted", "AbortError"));
            },
            { once: true },
          );
        }),
    );
    const app = createApp();
    const response = app.request(path, { signal: controller.signal }, environment);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    controller.abort();
    expect((await response).status).toBe(502);
    expect(aborted).toBe(true);
    expect(calls).toHaveLength(1);
    mockRpc();
    expect((await app.request(path, {}, environment)).status).toBe(200);
  });
  it("keeps the per-RPC 5s timeout even with an external request signal", async () => {
    vi.useFakeTimers();
    let aborted = false;
    const calls = mockRpc(
      async (_rpc, signal) =>
        new Promise<Response>((_done, fail) => {
          signal?.addEventListener(
            "abort",
            () => {
              aborted = true;
              fail(new DOMException("Aborted", "AbortError"));
            },
            { once: true },
          );
        }),
    );
    const response = createApp().request(
      path,
      { signal: new AbortController().signal },
      environment,
    );
    await vi.advanceTimersByTimeAsync(5001);
    expect((await response).status).toBe(502);
    expect(aborted).toBe(true);
    expect(calls).toHaveLength(1);
  });
  it("aborts the active field at the 10s whole-request deadline and starts no final-header read", async () => {
    vi.useFakeTimers();
    let aborted = 0;
    let delayed = true;
    const calls = mockRpc(async (rpc, signal) => {
      if (rpc.method === "eth_call" && delayed)
        return new Promise<Response>((done, fail) => {
          const timer = setTimeout(
            () => done(Response.json({ jsonrpc: "2.0", id: rpc.id, result: result(rpc) })),
            4000,
          );
          signal?.addEventListener(
            "abort",
            () => {
              aborted++;
              clearTimeout(timer);
              fail(new DOMException("Aborted", "AbortError"));
            },
            { once: true },
          );
        });
      return Response.json({ jsonrpc: "2.0", id: rpc.id, result: result(rpc) });
    });
    const app = createApp();
    const response = app.request(path, {}, environment);
    await vi.advanceTimersByTimeAsync(10_001);
    expect((await response).status).toBe(504);
    expect(aborted).toBe(1);
    expect(calls.map((rpc) => rpc.method)).toEqual([
      "eth_chainId",
      "eth_getBlockByNumber",
      "eth_call",
      "eth_call",
      "eth_call",
    ]);
    delayed = false;
    expect((await app.request(path, {}, environment)).status).toBe(200);
  });
  it("shares the eight-slot pool with Safe/native reads and releases every completed slot", async () => {
    const wait = gate();
    const client = createClient({
      transport: custom(
        {
          request: async (request: { method: string; params?: unknown }) => {
            if (request.method === "eth_chainId") await wait.promise;
            return result(rpcSchema.parse({ id: 1, ...request }));
          },
        },
        { retryCount: 0 },
      ),
    });
    const factory = vi.fn(() => client);
    const app = createApp({ tokenClientFactory: factory });
    const pending = Array.from({ length: 8 }, () => app.request(path, {}, environment));
    await vi.waitFor(() => expect(factory).toHaveBeenCalledTimes(8));
    expect((await app.request(path, {}, environment)).status).toBe(429);
    expect(
      (await app.request(`/api/balance?chainId=31337&address=${safe}`, {}, environment)).status,
    ).toBe(429);
    wait.release();
    expect((await Promise.all(pending)).every((response) => response.status === 200)).toBe(true);
    expect((await app.request(path, {}, environment)).status).toBe(200);
  });
  it("shares the 30/min RPC bucket, recovers after the minute and keeps isolate state independent", async () => {
    const client = createClient({
      transport: custom(
        {
          request: async (request: { method: string; params?: unknown }) =>
            result(rpcSchema.parse({ id: 1, ...request })),
        },
        { retryCount: 0 },
      ),
    });
    let now = 0;
    const app = createApp({ tokenClientFactory: () => client, now: () => now });
    await Array.from({ length: 30 }).reduce<Promise<void>>(async (previous) => {
      await previous;
      expect((await app.request(path, {}, environment)).status).toBe(200);
    }, Promise.resolve());
    expect(
      (await app.request(`/api/balance?chainId=31337&address=${safe}`, {}, environment)).status,
    ).toBe(429);
    expect(
      (await createApp({ tokenClientFactory: () => client }).request(path, {}, environment)).status,
    ).toBe(200);
    now = 60_001;
    expect((await app.request(path, {}, environment)).status).toBe(200);
  });
});
