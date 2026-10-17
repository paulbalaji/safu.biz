import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { describe, expect, it, vi, afterEach } from "vitest";
import {
  createPublicClient,
  custom,
  encodeAbiParameters,
  toFunctionSelector,
  zeroAddress,
  type Hex,
} from "viem";
import { z } from "zod";
import {
  createProposal,
  draftSimulationResultSchema,
  browserSimulationResponseSchema,
} from "@safu/core";
import { createApp } from "../src/index.js";

const safe = "0x4444444444444444444444444444444444444444";
const owner = "0x1111111111111111111111111111111111111111";
const singleton = "0x6666666666666666666666666666666666666666";
const hash: Hex = `0x${"ab".repeat(32)}`;
const word = (value: bigint) => encodeAbiParameters([{ type: "uint256" }], [value]);
const proposal = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    to: owner,
    value: "1",
    data: "0x",
    operation: 0,
    nonce: "7",
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
  },
});
const env = {
  SAFU_RPC_URLS_JSON: JSON.stringify({
    "31337": { name: "Local", rpcUrl: "http://127.0.0.1:8545" },
  }),
};
function runtime(name: string) {
  return z
    .object({ deployedBytecode: z.string() })
    .parse(
      JSON.parse(
        readFileSync(
          new URL(`../../../contracts/artifacts/safe-1.5.0/${name}.json`, import.meta.url),
          "utf8",
        ),
      ),
    ).deployedBytecode;
}
const code = { Safe: runtime("Safe"), SafeProxy: runtime("SafeProxy") };
const body = (value: unknown) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(value),
});
const input = { proposal, sender: owner };

function fixture(options: { fail?: boolean; hold?: boolean; contextChange?: boolean } = {}) {
  const calls: string[] = [];
  const signals: AbortSignal[] = [];
  let blockReads = 0;
  const clientFactory = vi.fn((_chain: unknown, signal: AbortSignal) =>
    createPublicClient({
      transport: custom(
        {
          request: async ({ method, params }) => {
            calls.push(method);
            if (method === "eth_chainId") return "0x7a69";
            if (method === "eth_blockNumber") return "0x7b";
            if (method === "eth_getBalance") return "0xde0b6b3a7640000";
            if (method === "eth_getBlockByNumber") {
              blockReads++;
              return {
                number: "0x7b",
                hash: options.contextChange && blockReads > 1 ? `0x${"cd".repeat(32)}` : hash,
                gasLimit: "0x1c9c380",
                transactions: [],
              };
            }
            if (method === "eth_getCode") {
              const [address] = z.tuple([z.string(), z.string()]).parse(params);
              return address.toLowerCase() === owner
                ? "0x"
                : address.toLowerCase() === safe
                  ? code.SafeProxy
                  : code.Safe;
            }
            if (method === "eth_getStorageAt") return `0x${"0".repeat(24)}${singleton.slice(2)}`;
            if (method === "eth_gasPrice") {
              if (options.fail) throw new Error("PRIVATE_RPC_URL/SECRET_KEY");
              if (options.hold)
                return new Promise((_resolve, reject) => {
                  const stop = () => {
                    signals.push(signal);
                    reject(signal.reason);
                  };
                  if (signal.aborted) stop();
                  else signal.addEventListener("abort", stop, { once: true });
                });
              return "0x1";
            }
            if (method !== "eth_call") throw new Error(`Unexpected ${method}`);
            const args = z.array(z.unknown()).parse(params);
            const call = z.object({ data: z.string() }).parse(args[0]);
            expect(args[1]).toBe("0x7b");
            if (call.data.startsWith(toFunctionSelector("VERSION()")))
              return encodeAbiParameters([{ type: "string" }], ["1.5.0"]);
            if (call.data.startsWith(toFunctionSelector("nonce()"))) return word(7n);
            if (call.data.startsWith(toFunctionSelector("getOwners()")))
              return encodeAbiParameters([{ type: "address[]" }], [[owner, singleton]]);
            if (call.data.startsWith(toFunctionSelector("getThreshold()"))) return word(2n);
            if (
              call.data.startsWith(
                toFunctionSelector(
                  "getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256)",
                ),
              )
            )
              return proposal.safeTxHash;
            expect(args).toHaveLength(3);
            expect(
              call.data.startsWith(
                toFunctionSelector(
                  "execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)",
                ),
              ),
            ).toBe(true);
            return word(1n);
          },
        },
        { retryCount: 0 },
      ),
    }),
  );
  return { app: createApp({ clientFactory, now: () => 0 }), calls, signals, clientFactory };
}
afterEach(() => vi.useRealTimers());

describe("unsigned draft simulation service boundary", () => {
  it("uses the configured private client and separate non-authorizing result, without wallet or write methods", async () => {
    const { app, calls } = fixture();
    const response = await app.request("/api/proposal/simulate-draft", body(input), env);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const result = draftSimulationResultSchema.parse(await response.json());
    expect(result.authorization).toBe("not-established");
    expect(result.outcome).toBe("success");
    expect(result.overrides.map((item) => item.reason)).toEqual(["threshold"]);
    expect(browserSimulationResponseSchema.safeParse(result).success).toBe(false);
    expect(calls.some((method) => /send|sign|set|impersonate/i.test(method))).toBe(false);
  });
  it.each([
    { ...input, signatures: [] },
    { ...input, stateOverrides: {} },
    { ...input, proposal: { ...proposal, safeTxHash: hash } },
  ])("refuses unknown or invalid evidence before opening a provider", async (value) => {
    const { app, clientFactory } = fixture();
    const response = await app.request("/api/proposal/simulate-draft", body(value), env);
    expect(response.status).toBe(400);
    expect(clientFactory).not.toHaveBeenCalled();
  });
  it("refuses unsupported chains before constructing an RPC client", async () => {
    const { app, clientFactory } = fixture();
    const response = await app.request("/api/proposal/simulate-draft", body(input), {});
    expect(response.status).toBe(404);
    expect(clientFactory).not.toHaveBeenCalled();
  });
  it("sanitizes provider failures and refuses changed canonical context", async () => {
    const failed = await fixture({ fail: true }).app.request(
      "/api/proposal/simulate-draft",
      body(input),
      env,
    );
    expect(failed.status).toBe(502);
    expect(await failed.text()).not.toMatch(/SECRET|PRIVATE_RPC/);
    const changed = await fixture({ contextChange: true }).app.request(
      "/api/proposal/simulate-draft",
      body(input),
      env,
    );
    expect(changed.status).toBe(409);
    expect(await changed.json()).toMatchObject({ error: { code: "draft_context_changed" } });
  });
  it("shares the six-per-minute simulation budget with quorum simulation", async () => {
    const { app, clientFactory } = fixture();
    async function consume(remaining: number): Promise<void> {
      if (remaining === 0) return;
      expect((await app.request("/api/proposal/simulate-draft", body(input), env)).status).toBe(
        200,
      );
      await consume(remaining - 1);
    }
    await consume(6);
    const calls = clientFactory.mock.calls.length;
    const response = await app.request("/api/proposal/simulate", body({}), env);
    expect(response.status).toBe(429);
    expect(clientFactory.mock.calls).toHaveLength(calls);
  });
  it("bounds concurrency and aborts hanging transport before starting follow-up work", async () => {
    vi.useFakeTimers();
    const { app, signals, calls } = fixture({ hold: true });
    const first = app.request("/api/proposal/simulate-draft", body(input), env);
    const second = app.request("/api/proposal/simulate-draft", body(input), env);
    await vi.advanceTimersByTimeAsync(1);
    expect((await app.request("/api/proposal/simulate-draft", body(input), env)).status).toBe(429);
    const before = calls.length;
    await vi.advanceTimersByTimeAsync(10_000);
    const results = await Promise.all([first, second]);
    expect(results.map((response) => response.status)).toEqual([504, 504]);
    expect(signals).toHaveLength(2);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(calls).toHaveLength(before);
  });
});
