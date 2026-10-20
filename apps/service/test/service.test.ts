import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createPublicClient,
  custom,
  encodeAbiParameters,
  toFunctionSelector,
  zeroAddress,
} from "viem";
import { z } from "zod";
import {
  apiErrorSchema,
  configuredChainsSchema,
  createProposal,
  proposalInspectionSchema,
  safeStateSchema,
  safeBalanceSchema,
  SUPPORTED_SAFE_VERSIONS,
} from "@safu/core";
import { createApp, supportedChains } from "../src/index.js";

const safe = "0x4444444444444444444444444444444444444444";
const owner = "0x1111111111111111111111111111111111111111";
const proposal = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    to: zeroAddress,
    value: "0",
    data: "0x",
    operation: 0,
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
    nonce: "7",
  },
});
const environment = {
  SAFU_RPC_URLS_JSON: JSON.stringify({
    "31337": { name: "Local Anvil", rpcUrl: "http://127.0.0.1:8545" },
  }),
};

function fixture(
  options: {
    chainId?: number;
    nonce?: bigint;
    fail?: boolean;
    wait?: Promise<string>;
    version?: string;
  } = {},
) {
  const methods: string[] = [];
  const client = createPublicClient({
    transport: custom({
      request: async ({ method, params }) => {
        methods.push(method);
        if (options.fail)
          throw new Error("provider failed https://secret.example/rpc/API_KEY_DO_NOT_DISCLOSE");
        if (method === "eth_chainId")
          return options.wait ?? `0x${(options.chainId ?? 31337).toString(16)}`;
        if (method === "eth_blockNumber") return "0x7b";
        if (method === "eth_getBalance") {
          expect(params).toEqual([safe, "0x7b"]);
          return "0xde0b6b3a7640000";
        }
        if (method !== "eth_call") throw new Error("Unexpected RPC write or method");
        const [call] = z.tuple([z.object({ data: z.string() }), z.string()]).parse(params);
        const selector = call.data.slice(0, 10);
        if (selector === toFunctionSelector("VERSION()"))
          return encodeAbiParameters([{ type: "string" }], [options.version ?? "1.5.0"]);
        if (selector === toFunctionSelector("nonce()"))
          return encodeAbiParameters([{ type: "uint256" }], [options.nonce ?? 7n]);
        if (selector === toFunctionSelector("getOwners()"))
          return encodeAbiParameters([{ type: "address[]" }], [[owner]]);
        if (selector === toFunctionSelector("getThreshold()"))
          return encodeAbiParameters([{ type: "uint256" }], [1n]);
        return encodeAbiParameters([{ type: "bytes32" }], [proposal.safeTxHash]);
      },
      retryCount: 0,
    }),
  });
  const clientFactory = vi.fn(() => client);
  return { app: createApp({ clientFactory }), clientFactory, methods };
}

async function json(response: Response): Promise<unknown> {
  return response.json();
}
const inspectRequest = (body: unknown) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});
const safePath = `/api/safe?chainId=31337&address=${safe}`;
afterEach(() => {
  vi.useRealTimers();
});

describe("read-only Worker API", () => {
  it.each(SUPPORTED_SAFE_VERSIONS)(
    "returns canonical state and proposal inspection for Safe %s",
    async (version) => {
      const { app } = fixture({ version });
      const stateResponse = await app.request(safePath, {}, environment);
      expect(stateResponse.status).toBe(200);
      const state = safeStateSchema.parse(await json(stateResponse));
      expect(state).toMatchObject({ version, safe, owners: [owner], threshold: 1, nonce: "7" });
      const inspected = await app.request(
        "/api/proposal/inspect",
        inspectRequest(proposal),
        environment,
      );
      expect(inspected.status).toBe(200);
      expect(proposalInspectionSchema.parse(await json(inspected))).toMatchObject({
        version,
        contractHash: proposal.safeTxHash,
        nonceMatches: true,
      });
    },
  );
  it.each(["1.2.0", "1.3.1", "1.6.0", "2.0.0", "1.5.0+custom"])(
    "refuses unsupported Safe version %s",
    async (version) => {
      const { app } = fixture({ version });
      const responses = await Promise.all([
        app.request(safePath, {}, environment),
        app.request("/api/proposal/inspect", inspectRequest(proposal), environment),
      ]);
      const errors = await Promise.all(
        responses.map(async (response) => ({
          status: response.status,
          code: apiErrorSchema.parse(await json(response)).error.code,
        })),
      );
      for (const response of errors) {
        expect(response.status).toBe(422);
        expect(response.code).toBe("unsupported_safe");
      }
    },
  );

  it("is healthy with no configured RPC and exposes only chain names and IDs", async () => {
    const { app, methods } = fixture();
    expect(await json(await app.request("/api/health", {}, {}))).toEqual({ status: "ok" });
    expect(
      configuredChainsSchema.parse(await json(await app.request("/api/chains", {}, {}))),
    ).toEqual({ chains: [] });
    const response = await app.request("/api/chains", {}, environment);
    expect(configuredChainsSchema.parse(await json(response))).toEqual({
      chains: [
        {
          chainId: 31337,
          name: "Local Anvil",
          nativeCurrencySymbol: "ETH",
          nativeCurrencyDecimals: 18,
        },
      ],
    });
    expect(methods).toHaveLength(0);
  });

  it("constructs supported Alchemy endpoints from a server secret without returning credentials", async () => {
    const key = "synthetic_test_key";
    const bindings = { ALCHEMY_API_KEY: key };
    const { app, clientFactory } = fixture({ chainId: 1 });
    const response = await app.request("/api/chains", {}, bindings);
    const text = await response.text();
    expect(configuredChainsSchema.parse(JSON.parse(text))).toEqual({ chains: supportedChains });
    expect(supportedChains).toHaveLength(31);
    expect(new Set(supportedChains.map((chain) => chain.chainId)).size).toBe(31);
    expect(text).not.toContain(key);
    expect(text).not.toContain("rpcUrl");
    expect(text).not.toContain("alchemy.com");
    const snapshot = await app.request(`/api/safe?chainId=1&address=${safe}`, {}, bindings);
    expect(snapshot.status).toBe(200);
    expect(await snapshot.text()).not.toContain(key);
    expect(clientFactory).toHaveBeenCalledWith(
      {
        chainId: 1,
        name: "Ethereum",
        nativeCurrencySymbol: "ETH",
        nativeCurrencyDecimals: 18,
        rpcUrl: `https://eth-mainnet.g.alchemy.com/v2/${key}`,
      },
      expect.any(AbortSignal),
    );
  });

  it("uses correct native currency units for popular non-Ether and rollup networks", () => {
    const symbols = new Map(
      supportedChains.map((chain) => [chain.chainId, chain.nativeCurrencySymbol]),
    );
    expect(symbols.get(137)).toBe("POL");
    expect(symbols.get(80002)).toBe("POL");
    expect(symbols.get(999)).toBe("HYPE");
    expect(symbols.get(998)).toBe("HYPE");
    expect(symbols.get(56)).toBe("BNB");
    expect(symbols.get(4663)).toBe("ETH");
    expect(symbols.get(46630)).toBe("ETH");
    expect(symbols.get(81457)).toBe("ETH");
    expect(symbols.get(534352)).toBe("ETH");
    expect(supportedChains.every((chain) => chain.nativeCurrencyDecimals === 18)).toBe(true);
  });

  it("allows explicit local currency metadata and bounds combined configured chain count", async () => {
    const { app } = fixture();
    const local = {
      "31337": {
        name: "Local fixture",
        rpcUrl: "http://127.0.0.1:8545",
        nativeCurrencySymbol: "TEST",
        nativeCurrencyDecimals: 6,
      },
    };
    const response = await app.request(
      "/api/chains",
      {},
      { SAFU_RPC_URLS_JSON: JSON.stringify(local) },
    );
    expect(configuredChainsSchema.parse(await json(response)).chains).toEqual([
      {
        chainId: 31337,
        name: "Local fixture",
        nativeCurrencySymbol: "TEST",
        nativeCurrencyDecimals: 6,
      },
    ]);
    const oneLocal = await app.request(
      "/api/chains",
      {},
      { ALCHEMY_API_KEY: "synthetic_test_key", SAFU_RPC_URLS_JSON: JSON.stringify(local) },
    );
    expect(configuredChainsSchema.parse(await json(oneLocal)).chains).toHaveLength(32);
    const twoLocal = await app.request(
      "/api/chains",
      {},
      {
        ALCHEMY_API_KEY: "synthetic_test_key",
        SAFU_RPC_URLS_JSON: JSON.stringify({
          ...local,
          "31338": { name: "Another local fixture", rpcUrl: "http://127.0.0.1:8546" },
        }),
      },
    );
    expect(twoLocal.status).toBe(503);
  });

  it("returns shared JSON state and inspection snapshots with fresh nonce evidence", async () => {
    const { app, methods } = fixture();
    const state = await app.request(safePath, {}, environment);
    expect(state.status).toBe(200);
    expect(safeStateSchema.parse(await json(state))).toMatchObject({
      safe,
      nonce: "7",
      blockNumber: "123",
      threshold: 1,
      owners: [owner],
    });
    const response = await app.request(
      "/api/proposal/inspect",
      inspectRequest(proposal),
      environment,
    );
    expect(response.status).toBe(200);
    expect(proposalInspectionSchema.parse(await json(response))).toMatchObject({
      contractHash: proposal.safeTxHash,
      nonceMatches: true,
    });
    expect(
      methods.every((method) => ["eth_chainId", "eth_blockNumber", "eth_call"].includes(method)),
    ).toBe(true);
  });

  it("reports stale proposals for review without authorizing them", async () => {
    const { app } = fixture({ nonce: 8n });
    const response = await app.request(
      "/api/proposal/inspect",
      inspectRequest(proposal),
      environment,
    );
    expect(response.status).toBe(200);
    expect(proposalInspectionSchema.parse(await json(response))).toMatchObject({
      nonce: "8",
      nonceMatches: false,
    });
  });

  it("rejects forged proposals before any client or RPC call", async () => {
    const { app, clientFactory, methods } = fixture();
    const response = await app.request(
      "/api/proposal/inspect",
      inspectRequest({ ...proposal, safeTxHash: `0x${"00".repeat(32)}` }),
      environment,
    );
    expect(response.status).toBe(400);
    expect(apiErrorSchema.parse(await json(response)).error.code).toBe("invalid_request");
    expect(clientFactory).not.toHaveBeenCalled();
    expect(methods).toHaveLength(0);
  });

  it("refuses unconfigured chains, wrong RPC chains, malformed queries and caller RPC URLs", async () => {
    const empty = fixture();
    expect((await empty.app.request(safePath, {}, {})).status).toBe(404);
    expect(empty.clientFactory).not.toHaveBeenCalled();
    expect(
      (await empty.app.request(`${safePath}&rpcUrl=https://attacker.example`, {}, environment))
        .status,
    ).toBe(400);
    expect(
      (await empty.app.request("/api/safe?chainId=01&address=invalid", {}, environment)).status,
    ).toBe(400);
    const wrong = fixture({ chainId: 1 });
    const response = await wrong.app.request(safePath, {}, environment);
    expect(response.status).toBe(502);
    expect(apiErrorSchema.parse(await json(response)).error.code).toBe("chain_mismatch");
    expect(wrong.methods).toEqual(["eth_chainId"]);
  });

  it.each([
    "http://public.example/rpc",
    "https://public.example/rpc",
    "file:///private/credentials",
    "not a URL",
  ])("refuses unsafe configured RPC %s without exposing it", async (rpcUrl) => {
    const { app, methods } = fixture();
    const response = await app.request(
      "/api/chains",
      {},
      { SAFU_RPC_URLS_JSON: JSON.stringify({ "31337": { name: "test", rpcUrl } }) },
    );
    expect(response.status).toBe(503);
    expect(await response.text()).toBe(
      '{"error":{"code":"configuration_unavailable","message":"Service configuration is unavailable"}}',
    );
    expect(methods).toHaveLength(0);
  });

  it("accepts a proposal fragmented into single-byte request chunks", async () => {
    const { app } = fixture();
    const bytes = new TextEncoder().encode(JSON.stringify(proposal));
    let offset = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset === bytes.length) controller.close();
        else controller.enqueue(bytes.slice(offset, ++offset));
      },
    });
    const init = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      duplex: "half",
    };
    const request = new Request("https://safu.test/api/proposal/inspect", init);
    const response = await app.request(request, undefined, environment);
    expect(response.status).toBe(200);
    expect(proposalInspectionSchema.parse(await json(response)).contractHash).toBe(
      proposal.safeTxHash,
    );
  });

  it("cancels an unfinished request body at its deadline before any RPC", async () => {
    vi.useFakeTimers();
    const { app, methods } = fixture();
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel });
    const init = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      duplex: "half",
    };
    const response = app.request(
      new Request("https://safu.test/api/proposal/inspect", init),
      undefined,
      environment,
    );
    await vi.advanceTimersByTimeAsync(5001);
    const result = await response;
    expect(result.status).toBe(400);
    expect(apiErrorSchema.parse(await json(result)).error.code).toBe("body_timeout");
    expect(cancel).toHaveBeenCalledOnce();
    expect(methods).toHaveLength(0);
  });

  it.each([false, true])(
    "releases body admission on parent abort without waiting for its deadline (pre-aborted=%s)",
    async (preAborted) => {
      vi.useFakeTimers();
      const { app, methods } = fixture();
      const bodies = Array.from({ length: 8 }, () => ({
        cancel: vi.fn(),
        controller: new AbortController(),
      }));
      if (preAborted) bodies.forEach(({ controller }) => controller.abort());
      const pending = bodies.map(({ controller, cancel }) => {
        const init = {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: new ReadableStream<Uint8Array>({ cancel }),
          signal: controller.signal,
          duplex: "half",
        };
        return app.request(
          new Request("https://safu.test/api/proposal/inspect", init),
          undefined,
          environment,
        );
      });
      await vi.advanceTimersByTimeAsync(0);
      bodies.forEach(({ controller }) => controller.abort());
      await vi.advanceTimersByTimeAsync(0);
      for (const { cancel } of bodies) expect(cancel).toHaveBeenCalledOnce();
      for (const response of await Promise.all(pending)) expect(response.status).toBe(502);
      expect(methods).toHaveLength(0);
      // Reuse all eight slots before advancing the five-second body deadline.
      const next = await Promise.all(
        Array.from({ length: 8 }, () =>
          app.request(
            "/api/proposal/inspect",
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(proposal),
            },
            environment,
          ),
        ),
      );
      for (const response of next) expect(response.status).toBe(200);
    },
  );

  it("serves a pinned native balance without exposing the provider", async () => {
    const { app, methods } = fixture();
    const response = await app.request(
      `/api/balance?chainId=31337&address=${safe}`,
      {},
      environment,
    );
    expect(response.status).toBe(200);
    expect(safeBalanceSchema.parse(await json(response))).toEqual({
      chainId: 31337,
      safe,
      blockNumber: "123",
      balance: "1000000000000000000",
    });
    expect(methods).toEqual(["eth_chainId", "eth_blockNumber", "eth_getBalance"]);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("rejects unconfigured and malformed balance requests before any RPC", async () => {
    const { app, methods } = fixture();
    const missing = await app.request(`/api/balance?chainId=1&address=${safe}`, {}, environment);
    expect(missing.status).toBe(404);
    const invalid = await app.request(
      "/api/balance?chainId=31337&address=not-an-address",
      {},
      environment,
    );
    expect(invalid.status).toBe(400);
    expect(methods).toHaveLength(0);
  });

  it("limits actual streamed bytes even when Content-Length understates the body", async () => {
    const { app, methods } = fixture();
    const response = await app.request(
      "/api/proposal/inspect",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "Content-Length": "1" },
        body: " ".repeat(1024 * 1024 + 1),
      },
      environment,
    );
    expect(response.status).toBe(413);
    expect(apiErrorSchema.parse(await json(response)).error.code).toBe("body_too_large");
    expect(methods).toHaveLength(0);
  });

  it("refuses malformed JSON and unsupported request content types", async () => {
    const { app, methods } = fixture();
    expect(
      (
        await app.request(
          "/api/proposal/inspect",
          { method: "POST", headers: { "Content-Type": "application/json" }, body: "{" },
          environment,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await app.request(
          "/api/proposal/inspect",
          { method: "POST", body: JSON.stringify(proposal) },
          environment,
        )
      ).status,
    ).toBe(415);
    expect(methods).toHaveLength(0);
  });

  it("redacts provider errors", async () => {
    const { app } = fixture({ fail: true });
    const response = await app.request(safePath, {}, environment);
    expect(response.status).toBe(502);
    expect(await json(response)).toEqual({
      error: { code: "rpc_read_failed", message: "RPC read failed" },
    });
  });

  it("bounds concurrent reads without queuing additional RPC", async () => {
    let complete: ((value: string) => void) | undefined;
    const waiting = new Promise<string>((resolve) => {
      complete = resolve;
    });
    const { app, clientFactory } = fixture({ wait: waiting });
    const pending = Array.from({ length: 8 }, () => app.request(safePath, {}, environment));
    await vi.waitFor(() => expect(clientFactory).toHaveBeenCalledTimes(8));
    const overflow = await app.request(safePath, {}, environment);
    expect(overflow.status).toBe(429);
    expect(apiErrorSchema.parse(await json(overflow)).error.code).toBe("busy");
    if (!complete) throw new Error("Fixture did not initialize");
    complete("0x7a69");
    expect((await Promise.all(pending)).every((response) => response.status === 200)).toBe(true);
  });

  it("aborts timed-out reads and releases admission capacity", async () => {
    vi.useFakeTimers();
    const waiting = new Promise<string>(() => undefined);
    const pendingClient = fixture({ wait: waiting });
    let signal: AbortSignal | undefined;
    const app = createApp({
      clientFactory: (_chain, requestSignal) => {
        signal = requestSignal;
        return pendingClient.clientFactory();
      },
    });
    const pending = app.request(safePath, {}, environment);
    await vi.advanceTimersByTimeAsync(10_001);
    const response = await pending;
    expect(response.status).toBe(504);
    expect(signal?.aborted).toBe(true);
  });

  it("bounds repeated attempts and permits requests after the rate window", async () => {
    let time = 0;
    const app = createApp({ now: () => time });
    async function attempt(remaining: number): Promise<void> {
      if (remaining === 0) return;
      expect((await app.request(safePath, {}, {})).status).toBe(404);
      return attempt(remaining - 1);
    }
    await attempt(30);
    const blocked = await app.request(safePath, {}, {});
    expect(blocked.status).toBe(429);
    expect(apiErrorSchema.parse(await json(blocked)).error.code).toBe("rate_limited");
    time = 60_001;
    expect((await app.request(safePath, {}, {})).status).toBe(404);
  });

  it("keeps API misses JSON and attaches security headers to assets and API errors", async () => {
    const { app } = fixture();
    const assets = {
      fetch: async () => new Response("browser app", { headers: { "Content-Type": "text/html" } }),
    };
    const [api, rootApi, asset] = await Promise.all([
      app.request("/api/unknown", {}, { ...environment, ASSETS: assets }),
      app.request("/api", {}, { ...environment, ASSETS: assets }),
      app.request("/", {}, { ...environment, ASSETS: assets }),
    ]);
    expect(api.status).toBe(404);
    expect(apiErrorSchema.parse(await json(api)).error.code).toBe("not_found");
    expect(rootApi.headers.get("Cache-Control")).toBe("no-store");
    expect(await asset.text()).toBe("browser app");
    for (const response of [api, rootApi, asset]) {
      expect(response.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
      expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
    }
    expect((await app.request("/", { method: "POST" }, { ASSETS: assets })).status).toBe(405);
  });
});
