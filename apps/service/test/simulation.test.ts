import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createPublicClient,
  custom,
  encodeAbiParameters,
  numberToHex,
  toFunctionSelector,
  zeroAddress,
  type Hex,
} from "viem";
import { z } from "zod";
import {
  browserSimulationResponseSchema,
  createProposal,
  encodeExecuteTransaction,
  executionLookupResponseSchema,
  MAX_EXECUTION_GAS,
  type SafeTransaction,
} from "@safu/core";
import { createApp } from "../src/index.js";

const safe = "0x4444444444444444444444444444444444444444";
const sender = "0x5555555555555555555555555555555555555555";
const owner = "0x1111111111111111111111111111111111111111";
const singleton = "0x6666666666666666666666666666666666666666";
const blockHash: Hex = `0x${"ab".repeat(32)}`;
const txHash: Hex = `0x${"cd".repeat(32)}`;
// Canonical scalar/recovery wire only; the mocked eth_call is not genuine Safe execution.
const falseResult: Hex = `0x${"0".repeat(64)}`;
const packed: Hex = `0x${"1".padStart(64, "0")}${"1".padStart(64, "0")}1b`;
function makeProposal(fields: Partial<SafeTransaction> = {}) {
  return createProposal({
    chainId: 31337,
    safe,
    transaction: {
      to: owner,
      value: "7",
      data: "0xaabb",
      operation: 0,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce: "7",
      ...fields,
    },
  });
}
const proposal = makeProposal();
const input = { proposal, sender, packedSignatures: packed };
const environment = {
  SAFU_RPC_URLS_JSON: JSON.stringify({
    "31337": { name: "Local fixture", rpcUrl: "http://127.0.0.1:8545" },
  }),
};
const simulatePath = "/api/proposal/simulate";
const balancePath = `/api/balance?chainId=31337&address=${safe}`;
const executionPath = `/api/execution?chainId=31337&safe=${safe}&transactionHash=${txHash}`;
const body = (value: unknown) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(value),
});
const rpcCall = z.tuple([z.object({ data: z.string() }).passthrough(), z.string()]);
function officialRuntime(contract: "Safe" | "SafeProxy") {
  return z
    .object({ deployedBytecode: z.string().regex(/^0x(?:[0-9a-fA-F]{2})+$/) })
    .parse(
      JSON.parse(
        readFileSync(
          new URL(`../../../contracts/artifacts/safe-1.5.0/${contract}.json`, import.meta.url),
          "utf8",
        ),
      ),
    ).deployedBytecode;
}
const runtimes = { Safe: officialRuntime("Safe"), SafeProxy: officialRuntime("SafeProxy") };

function fixture(
  options: {
    runtime?: "unknown-proxy" | "unknown-singleton";
    result?: Hex;
    failAt?: string;
    estimate?: bigint;
    missingTransaction?: boolean;
    holdQuote?: boolean;
  } = {},
) {
  const calls: { method: string; params: unknown }[] = [];
  const aborted: AbortSignal[] = [];
  const clientFactory = vi.fn((_chain: unknown, signal: AbortSignal) => {
    const client = createPublicClient({
      transport: custom(
        {
          request: async ({ method, params }) => {
            calls.push({ method, params });
            if (method === options.failAt)
              throw new Error("PRIVATE_PROVIDER_DETAIL https://rpc.invalid/SECRET_KEY");
            if (method === "eth_chainId") return "0x7a69";
            if (method === "eth_blockNumber") return "0x7b";
            if (method === "eth_getBalance") return "0x7";
            if (method === "eth_getBlockByNumber")
              return { number: "0x7b", hash: blockHash, gasLimit: "0x1c9c380", transactions: [] };
            if (method === "eth_getCode") {
              const [address, at] = z.tuple([z.string(), z.string()]).parse(params);
              expect(at).toBe("0x7b");
              if (address.toLowerCase() === safe)
                return options.runtime === "unknown-proxy" ? "0x6000" : runtimes.SafeProxy;
              expect(address.toLowerCase()).toBe(singleton);
              return options.runtime === "unknown-singleton" ? "0x6000" : runtimes.Safe;
            }
            if (method === "eth_getStorageAt") {
              expect(params).toEqual([safe, "0x0", "0x7b"]);
              return `0x${"00".repeat(12)}${singleton.slice(2)}`;
            }
            if (method === "eth_gasPrice") {
              if (options.holdQuote)
                return new Promise<string>((_resolve, reject) => {
                  const abort = () => {
                    aborted.push(signal);
                    reject(signal.reason);
                  };
                  if (signal.aborted) abort();
                  else signal.addEventListener("abort", abort, { once: true });
                });
              return "0x77359400";
            }
            if (method === "eth_estimateGas") return numberToHex(options.estimate ?? 100_000n);
            if (method === "eth_getTransactionByHash")
              return options.missingTransaction
                ? null
                : {
                    hash: txHash,
                    from: sender,
                    to: safe,
                    input: "0x1234",
                    value: "0x0",
                    gas: "0x249f0",
                    gasPrice: "0x1",
                    blockNumber: "0x7b",
                    blockHash,
                    transactionIndex: "0x0",
                    nonce: "0x0",
                    type: "0x0",
                    v: "0x1b",
                    r: "0x1",
                    s: "0x1",
                  };
            if (method === "eth_getTransactionReceipt")
              return {
                transactionHash: txHash,
                from: sender,
                to: safe,
                status: "0x1",
                blockNumber: "0x7b",
                blockHash,
                transactionIndex: "0x0",
                gasUsed: "0x10000",
                cumulativeGasUsed: "0x10000",
                effectiveGasPrice: "0x1",
                logs: [],
                logsBloom: `0x${"00".repeat(256)}`,
                contractAddress: null,
                type: "0x0",
              };
            if (method !== "eth_call") throw new Error(`Unexpected RPC method ${method}`);
            const [call, at] = rpcCall.parse(params);
            expect(at).toBe("0x7b");
            const selector = call.data.slice(0, 10);
            if (selector === toFunctionSelector("VERSION()"))
              return encodeAbiParameters([{ type: "string" }], ["1.5.0"]);
            if (selector === toFunctionSelector("nonce()"))
              return encodeAbiParameters([{ type: "uint256" }], [7n]);
            if (selector === toFunctionSelector("getOwners()"))
              return encodeAbiParameters([{ type: "address[]" }], [[owner]]);
            if (selector === toFunctionSelector("getThreshold()"))
              return encodeAbiParameters([{ type: "uint256" }], [1n]);
            if (
              selector ===
              toFunctionSelector(
                "getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256)",
              )
            )
              return encodeAbiParameters([{ type: "bytes32" }], [proposal.safeTxHash]);
            expect(call.data).toBe(encodeExecuteTransaction(proposal, packed));
            return options.result ?? `0x${"0".repeat(63)}1`;
          },
        },
        { retryCount: 0 },
      ),
    });
    return client;
  });
  const discoveryFetch = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json({ count: 0, results: [], next: null }));
  const app = createApp({
    clientFactory,
    discoveryFetch,
    discoveryChainPrefixes: { 31337: "fixture" },
    now: () => 0,
  });
  return { app, calls, clientFactory, aborted, discoveryFetch };
}
function executionCalls(calls: { method: string; params: unknown }[]) {
  return calls.filter(
    (entry) =>
      entry.method === "eth_call" &&
      rpcCall.parse(entry.params)[0].data === encodeExecuteTransaction(proposal, packed),
  );
}
afterEach(() => vi.useRealTimers());

describe("browser execution routes", () => {
  it("forces official runtime recognition and returns the exact block-pinned outer gas/request context", async () => {
    const { app, calls } = fixture();
    const response = await app.request(simulatePath, body(input), environment);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const result = browserSimulationResponseSchema.parse(await response.json());
    expect(result).toMatchObject({
      state: {
        chainId: 31337,
        safe,
        contractHash: proposal.safeTxHash,
        blockNumber: "123",
        threshold: 1,
      },
      sender,
      blockHash,
      gas: "175000",
      gasPrice: "2000000000",
      data: encodeExecuteTransaction(proposal, packed),
      attestation: { safe, singleton, version: "1.5.0", variant: "Safe", blockNumber: "123" },
    });
    const quoteIndex = calls.findIndex((call) => call.method === "eth_gasPrice");
    expect(calls.slice(0, quoteIndex).filter((call) => call.method === "eth_getCode")).toHaveLength(
      2,
    );
    expect(calls.find((call) => call.method === "eth_estimateGas")?.params).toEqual([
      {
        from: sender,
        to: safe,
        data: result.data,
        value: "0x0",
        gas: numberToHex(MAX_EXECUTION_GAS),
        gasPrice: "0x77359400",
      },
      "0x7b",
    ]);
    expect(executionCalls(calls)).toHaveLength(1);
    expect(rpcCall.parse(executionCalls(calls)[0]?.params)[0]).toMatchObject({
      from: sender,
      to: safe,
      value: "0x0",
      gas: numberToHex(175_000n),
      gasPrice: "0x77359400",
    });
    expect(calls.every((call) => !/send|sign|estimateUserOperation/i.test(call.method))).toBe(true);
  });

  it("rechecks an explicit reviewed outer frame without requoting or reestimating", async () => {
    const { app, calls } = fixture({ estimate: 900_000n });
    const response = await app.request(
      simulatePath,
      body({ ...input, outerGasLimit: "250000", outerGasPrice: "3000000000" }),
      environment,
    );
    expect(response.status).toBe(200);
    const result = browserSimulationResponseSchema.parse(await response.json());
    expect(result).toMatchObject({ gas: "250000", gasPrice: "3000000000" });
    expect(calls.some((call) => ["eth_gasPrice", "eth_estimateGas"].includes(call.method))).toBe(
      false,
    );
    expect(executionCalls(calls)).toHaveLength(1);
    expect(rpcCall.parse(executionCalls(calls)[0]?.params)).toMatchObject([
      { gas: "0x3d090", gasPrice: "0xb2d05e00", value: "0x0" },
      "0x7b",
    ]);
  });

  it.each([
    { ...input, proposal: { ...proposal, safeTxHash: txHash } },
    { ...input, packedSignatures: "0x" },
    { ...input, packedSignatures: "0x1234" },
    { ...input, rpcUrl: "https://untrusted.invalid/KEY" },
    { ...input, stateOverride: {} },
    { ...input, requireRuntimeAttestation: false },
    { ...input, gasLimit: "1" },
    { ...input, method: "eth_sendTransaction" },
    { ...input, outerGasLimit: "250000" },
    { ...input, outerGasPrice: "3000000000" },
    { ...input, outerGasLimit: "16777217", outerGasPrice: "1" },
  ])("refuses invalid/extra request fields before choosing a provider: %j", async (request) => {
    const { app, clientFactory } = fixture();
    const response = await app.request(simulatePath, body(request), environment);
    expect(response.status).toBe(400);
    expect(clientFactory).not.toHaveBeenCalled();
  });

  it.each([
    { gasPrice: "1" },
    { gasToken: owner },
    { refundReceiver: owner },
  ] satisfies Partial<SafeTransaction>[])(
    "refuses signed refund fields without changing or forwarding them: %j",
    async (fields) => {
      const { app, clientFactory } = fixture();
      const altered = makeProposal(fields);
      const original = JSON.stringify(altered);
      const response = await app.request(
        simulatePath,
        body({ ...input, proposal: altered }),
        environment,
      );
      expect(response.status).toBe(400);
      expect(clientFactory).not.toHaveBeenCalled();
      expect(JSON.stringify(altered)).toBe(original);
    },
  );

  it.each(["unknown-proxy", "unknown-singleton"] as const)(
    "refuses %s despite a spoofed supported VERSION before quote/estimate/execution",
    async (runtime) => {
      const { app, calls } = fixture({ runtime });
      const response = await app.request(simulatePath, body(input), environment);
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({ error: { code: "unsupported_safe_runtime" } });
      expect(
        calls.some((call) => call.method === "eth_gasPrice" || call.method === "eth_estimateGas"),
      ).toBe(false);
      expect(executionCalls(calls)).toHaveLength(0);
    },
  );

  it("checks exact current-threshold packed count before expensive quote/estimate calls", async () => {
    const { app, calls } = fixture();
    const response = await app.request(
      simulatePath,
      body({ ...input, packedSignatures: `${packed}${packed.slice(2)}` }),
      environment,
    );
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: { code: "invalid_execution" } });
    expect(
      calls.some((call) => call.method === "eth_gasPrice" || call.method === "eth_estimateGas"),
    ).toBe(false);
  });

  it.each([{ result: falseResult }, { estimate: MAX_EXECUTION_GAS + 1n }])(
    "refuses a false result or an estimate beyond the cap (case %#)",
    async (options) => {
      const { app } = fixture(options);
      const response = await app.request(simulatePath, body(input), environment);
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({ error: { code: "invalid_execution" } });
    },
  );

  it("sanitizes provider failures without exposing RPC details or approvals", async () => {
    const { app } = fixture({ failAt: "eth_estimateGas" });
    const response = await app.request(simulatePath, body(input), environment);
    expect(response.status).toBe(502);
    const text = await response.text();
    expect(JSON.parse(text)).toMatchObject({ error: { code: "simulation_unavailable" } });
    expect(text).not.toMatch(/PRIVATE_PROVIDER_DETAIL|SECRET_KEY|rpc\.invalid|packedSignatures/);
    expect(text).not.toContain(packed);
  });

  it("bounds actual streamed simulation bodies before opening a provider", async () => {
    const { app, clientFactory } = fixture();
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(1_048_577));
      },
      cancel,
    });
    const init = {
      method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": "1" },
      body: stream,
      duplex: "half",
    };
    const response = await app.request(
      new Request(`https://safu.test${simulatePath}`, init),
      undefined,
      environment,
    );
    expect(response.status).toBe(413);
    expect(clientFactory).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("counts invalid simulation attempts before parsing, independently of the normal RPC bucket", async () => {
    const { app, clientFactory } = fixture();
    await Array.from({ length: 6 }).reduce<Promise<void>>(async (previous) => {
      await previous;
      expect((await app.request(simulatePath, body({}), environment)).status).toBe(400);
    }, Promise.resolve());
    expect((await app.request(simulatePath, body(input), environment)).status).toBe(429);
    expect(clientFactory).not.toHaveBeenCalled();
    await Array.from({ length: 30 }).reduce<Promise<void>>(async (previous) => {
      await previous;
      expect((await app.request(balancePath, {}, environment)).status).toBe(200);
    }, Promise.resolve());
    expect((await app.request(balancePath, {}, environment)).status).toBe(429);
    expect(
      (
        await app.request(
          simulatePath,
          {
            ...body(input),
            headers: { "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.2" },
          },
          environment,
        )
      ).status,
    ).toBe(200);
  });

  it("limits simulations to two active reads, preserving normal/discovery capacity and releasing cancelled slots", async () => {
    const { app, calls, clientFactory, discoveryFetch, aborted } = fixture({ holdQuote: true });
    // Passing an init object would make Hono clone these Requests again. Node 26
    // can lose abort propagation through an unreferenced intermediate Request.
    const controllers = [new AbortController(), new AbortController()];
    const requests = controllers.map((control) =>
      Promise.resolve(
        app.request(
          new Request(`https://safu.test${simulatePath}`, {
            ...body(input),
            signal: control.signal,
          }),
          undefined,
          environment,
        ),
      ),
    );
    try {
      await vi.waitFor(() =>
        expect(calls.filter((call) => call.method === "eth_gasPrice")).toHaveLength(2),
      );
      const before = clientFactory.mock.calls.length;
      expect((await app.request(simulatePath, body(input), environment)).status).toBe(429);
      expect(clientFactory).toHaveBeenCalledTimes(before);
      expect((await app.request(balancePath, {}, environment)).status).toBe(200);
      expect(
        (await app.request(`/api/discovery?chainId=31337&owner=${owner}`, {}, environment)).status,
      ).toBe(200);
      expect(discoveryFetch).toHaveBeenCalledOnce();
    } finally {
      controllers.forEach((control) => control.abort());
      await Promise.all(requests);
    }
    expect(aborted).toHaveLength(2);
    expect(calls.some((call) => call.method === "eth_estimateGas")).toBe(false);
    const control = new AbortController();
    const next = Promise.resolve(
      app.request(
        new Request(`https://safu.test${simulatePath}`, { ...body(input), signal: control.signal }),
        undefined,
        environment,
      ),
    );
    await vi.waitFor(() =>
      expect(calls.filter((call) => call.method === "eth_gasPrice")).toHaveLength(3),
    );
    control.abort();
    await next;
  });

  it.each([false, true])(
    "exposes schema-checked execution evidence without RPC writes (missing: %s)",
    async (missingTransaction) => {
      const { app, calls } = fixture({ missingTransaction });
      const response = await app.request(executionPath, {}, environment);
      expect(response.status).toBe(200);
      const result = executionLookupResponseSchema.parse(await response.json());
      expect(result.status).toBe(missingTransaction ? "pending" : "mined");
      expect(calls.map((call) => call.method)).toEqual(
        missingTransaction
          ? ["eth_chainId", "eth_getTransactionByHash"]
          : [
              "eth_chainId",
              "eth_getTransactionByHash",
              "eth_getTransactionReceipt",
              "eth_getBlockByNumber",
            ],
      );
    },
  );

  it("refuses unsupported execution queries/methods before provider selection, sanitizing lookup failures", async () => {
    const { app, clientFactory } = fixture();
    const rejected = await Promise.all(
      [
        executionPath + "&rpcUrl=https://untrusted.invalid",
        executionPath.replace("31337", "01"),
        executionPath.replace(txHash, "0x1234"),
      ].map((path) => app.request(path, {}, environment)),
    );
    expect(rejected.map((response) => response.status)).toEqual([400, 400, 400]);
    expect((await app.request(executionPath.replace("31337", "1"), {}, environment)).status).toBe(
      404,
    );
    expect((await app.request(executionPath, { method: "POST" }, environment)).status).toBe(404);
    expect(clientFactory).not.toHaveBeenCalled();
    const failing = fixture({ failAt: "eth_getTransactionByHash" });
    const response = await failing.app.request(executionPath, {}, environment);
    expect(response.status).toBe(502);
    expect(await response.text()).toBe(
      JSON.stringify({ error: { code: "rpc_read_failed", message: "RPC read failed" } }),
    );
  });
});
