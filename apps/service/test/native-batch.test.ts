import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPublicClient, custom, encodeAbiParameters, toFunctionSelector } from "viem";
import { z } from "zod";
import {
  createProposal,
  proposalInspectionSchema,
  type SafeProposal,
  type SafeTransaction,
} from "@safu/core";
import { createNativeBatchProposal, NATIVE_BATCH_HELPER } from "@safu/core/native-batch";
import { createApp } from "../src/index.js";

const safe = "0x4444444444444444444444444444444444444444";
const owner = "0x1111111111111111111111111111111111111111";
const recipient = "0x2222222222222222222222222222222222222222";
const blockHash = `0x${"ab".repeat(32)}`;
const otherBlockHash = `0x${"cd".repeat(32)}`;
const batch = createNativeBatchProposal({
  chainId: 31337,
  safe,
  nonce: "7",
  payments: [
    { to: owner, value: "1" },
    { to: recipient, value: "2" },
  ],
}).proposal;
const runtime = z
  .object({ deployedBytecode: z.string() })
  .parse(
    JSON.parse(
      readFileSync(
        new URL("../../../contracts/artifacts/safe-1.4.1/MultiSendCallOnly.json", import.meta.url),
        "utf8",
      ),
    ),
  ).deployedBytecode;
const environment = {
  SAFU_RPC_URLS_JSON: JSON.stringify({
    "31337": { name: "Owned local fixture", rpcUrl: "http://127.0.0.1:8545" },
  }),
};
const post = (proposal: unknown, signal?: AbortSignal) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(proposal),
  ...(signal ? { signal } : {}),
});

function fixture(
  proposal: SafeProposal = batch,
  options: {
    chainId?: number;
    code?: unknown;
    fail?: "header" | "code";
    badHeader?: "number" | "hash";
    reorg?: boolean;
    holdOnce?: "header" | "code";
  } = {},
) {
  const calls: { method: string; params: unknown }[] = [];
  const signals: AbortSignal[] = [];
  let headers = 0;
  let held = false;
  const clientFactory = vi.fn((_chain: unknown, signal: AbortSignal) => {
    signals.push(signal);
    return createPublicClient({
      transport: custom(
        {
          request: async ({ method, params }) => {
            calls.push({ method, params });
            const stage =
              method === "eth_getBlockByNumber"
                ? "header"
                : method === "eth_getCode"
                  ? "code"
                  : undefined;
            if (stage !== undefined && options.fail === stage)
              throw new Error("PRIVATE_BATCH_PROVIDER_DETAIL https://provider.invalid/private");
            if (stage !== undefined && options.holdOnce === stage && !held) {
              held = true;
              await new Promise<never>((_resolve, reject) => {
                const stop = () => reject(signal.reason);
                signal.addEventListener("abort", stop, { once: true });
                if (signal.aborted) stop();
              });
            }
            if (method === "eth_chainId") return `0x${(options.chainId ?? 31337).toString(16)}`;
            if (method === "eth_blockNumber") return "0x7b";
            if (method === "eth_getBlockByNumber") {
              headers += 1;
              expect(params).toEqual(["0x7b", false]);
              return {
                number: options.badHeader === "number" ? "0x7c" : "0x7b",
                hash:
                  options.badHeader === "hash"
                    ? "0x1234"
                    : options.reorg && headers > 1
                      ? otherBlockHash
                      : blockHash,
                gasLimit: "0x1c9c380",
                transactions: [],
              };
            }
            if (method === "eth_getCode") {
              expect(params).toEqual([
                NATIVE_BATCH_HELPER.address,
                { blockHash, requireCanonical: true },
              ]);
              return options.code === undefined ? runtime : options.code;
            }
            if (method !== "eth_call") throw new Error(`Unexpected RPC method ${method}`);
            const [call, at] = z.tuple([z.object({ data: z.string() }), z.string()]).parse(params);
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
            return encodeAbiParameters([{ type: "bytes32" }], [proposal.safeTxHash]);
          },
        },
        { retryCount: 0 },
      ),
    });
  });
  return { app: createApp({ clientFactory }), calls, clientFactory, signals };
}

afterEach(() => vi.useRealTimers());

describe("fixed batch helper inspection before approval", () => {
  it("adds one hash-pinned code proof and two headers to the ordinary seven-read inspection", async () => {
    const { app, calls } = fixture();
    const response = await app.request("/api/proposal/inspect", post(batch), environment);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const inspection = proposalInspectionSchema.parse(await response.json());
    expect(inspection).toMatchObject({
      chainId: 31337,
      safe,
      nonceMatches: true,
      contractHash: batch.safeTxHash,
      nativeBatchRuntime: {
        chainId: 31337,
        address: NATIVE_BATCH_HELPER.address,
        codeHash: NATIVE_BATCH_HELPER.codeHash,
        blockNumber: "123",
        blockHash,
      },
    });
    expect(calls).toHaveLength(10);
    expect(calls.slice(-3).map((call) => call.method)).toEqual([
      "eth_getBlockByNumber",
      "eth_getCode",
      "eth_getBlockByNumber",
    ]);
    expect(calls.filter((call) => call.method === "eth_chainId")).toHaveLength(1);
  });

  it.each([
    { to: owner, operation: 0 },
    { to: NATIVE_BATCH_HELPER.address, operation: 0 },
    { to: recipient, operation: 1 },
  ] satisfies Pick<SafeTransaction, "to" | "operation">[])(
    "does not add helper work to another signed target/operation: %j",
    async (fields) => {
      const ordinary = createProposal({
        chainId: batch.chainId,
        safe: batch.safe,
        transaction: { ...batch.transaction, ...fields },
      });
      const { app, calls } = fixture(ordinary);
      const response = await app.request("/api/proposal/inspect", post(ordinary), environment);
      expect(response.status).toBe(200);
      expect(await response.json()).not.toHaveProperty("nativeBatchRuntime");
      expect(calls).toHaveLength(7);
      expect(calls.some((call) => call.method === "eth_getCode")).toBe(false);
    },
  );

  it("also checks the same signed target in an arbitrary imported proposal, without a guided flag", async () => {
    const imported = createProposal({
      chainId: batch.chainId,
      safe: batch.safe,
      transaction: { ...batch.transaction, data: "0x", safeTxGas: "1" },
    });
    const { app, calls } = fixture(imported);
    const response = await app.request("/api/proposal/inspect", post(imported), environment);
    expect(response.status).toBe(200);
    expect(await response.json()).toHaveProperty(
      "nativeBatchRuntime.codeHash",
      NATIVE_BATCH_HELPER.codeHash,
    );
    expect(calls.filter((call) => call.method === "eth_getCode")).toHaveLength(1);
  });

  it.each(["0x", "0x6000", `0x00${runtime.slice(4)}`, `${runtime}00`, "0x1", "not code", null])(
    "refuses unavailable or nonofficial code before admitting an inspection: %s",
    async (code) => {
      const { app, calls } = fixture(batch, { code });
      const response = await app.request("/api/proposal/inspect", post(batch), environment);
      expect(response.status).toBe(422);
      expect(await response.json()).toEqual({
        error: {
          code: "unsupported_batch_runtime",
          message:
            "The batch helper is not recognized on this network. Use a single payment instead.",
        },
      });
      expect(calls).toHaveLength(9);
    },
  );

  it.each(["number", "hash"] as const)(
    "refuses a malformed %s header without querying code",
    async (badHeader) => {
      const { app, calls } = fixture(batch, { badHeader });
      const response = await app.request("/api/proposal/inspect", post(batch), environment);
      expect(response.status).toBe(502);
      expect(await response.json()).toEqual({
        error: { code: "rpc_read_failed", message: "RPC read failed" },
      });
      expect(calls.filter((call) => call.method === "eth_getCode")).toHaveLength(0);
    },
  );

  it("refuses a changed block rather than returning old helper evidence", async () => {
    const { app, calls } = fixture(batch, { reorg: true });
    const response = await app.request("/api/proposal/inspect", post(batch), environment);
    expect(response.status).toBe(502);
    expect(calls).toHaveLength(10);
    expect(await response.json()).not.toHaveProperty("nativeBatchRuntime");
  });

  it.each(["header", "code"] as const)(
    "sanitizes upstream %s failures without retrying",
    async (fail) => {
      const { app, calls } = fixture(batch, { fail });
      const response = await app.request("/api/proposal/inspect", post(batch), environment);
      expect(response.status).toBe(502);
      const packet: unknown = await response.json();
      expect(packet).toEqual({ error: { code: "rpc_read_failed", message: "RPC read failed" } });
      expect(JSON.stringify(packet)).not.toMatch(/PRIVATE_BATCH|provider\.invalid/);
      expect(
        calls.filter(
          (call) => call.method === (fail === "header" ? "eth_getBlockByNumber" : "eth_getCode"),
        ),
      ).toHaveLength(1);
    },
  );

  it("stops before helper work for a wrong chain", async () => {
    const { app, calls } = fixture(batch, { chainId: 1 });
    const response = await app.request("/api/proposal/inspect", post(batch), environment);
    expect(response.status).toBe(502);
    expect(calls.map((call) => call.method)).toEqual(["eth_chainId"]);
  });

  it.each(["header", "code"] as const)(
    "deadline aborts held %s work and releases admission",
    async (holdOnce) => {
      vi.useFakeTimers();
      const { app, calls, signals } = fixture(batch, { holdOnce });
      const pending = app.request("/api/proposal/inspect", post(batch), environment);
      await vi.advanceTimersByTimeAsync(10_001);
      const response = await pending;
      expect(response.status).toBe(504);
      expect(signals[0]?.aborted).toBe(true);
      const beforeNext = calls.length;
      expect(beforeNext).toBe(holdOnce === "header" ? 8 : 9);
      expect(calls.some((call) => call.method === "eth_estimateGas")).toBe(false);
      const next = await app.request("/api/proposal/inspect", post(batch), environment);
      expect(next.status).toBe(200);
      expect(calls.length - beforeNext).toBe(10);
    },
  );
});
