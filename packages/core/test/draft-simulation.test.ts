import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeAbiParameters,
  numberToHex,
  toFunctionSelector,
  zeroAddress,
  type Hex,
} from "viem";
import { z } from "zod";
import { createProposal, safeAbi, type SafeProposal } from "../src/index.js";
import { browserSimulationResponseSchema } from "../src/browser-execution.js";
import {
  simulateDraftSafeTransaction,
  draftSimulationRequestSchema,
  draftSimulationResultSchema,
  validateDraftSimulationResult,
} from "../src/draft-simulation.js";
const SAFE = "0x1111111111111111111111111111111111111111";
const OWNER = "0x2222222222222222222222222222222222222222";
const OTHER = "0x3333333333333333333333333333333333333333";
const SINGLETON = "0x4444444444444444444444444444444444444444";
const HASH = `0x${"aa".repeat(32)}`;
function runtime(name: "Safe" | "SafeProxy") {
  return z
    .object({
      deployedBytecode: z
        .string()
        .regex(/^0x[0-9a-f]+$/)
        .transform((value): Hex => `0x${value.slice(2)}`),
    })
    .parse(
      JSON.parse(
        readFileSync(
          new URL(`../../../contracts/artifacts/safe-1.5.0/${name}.json`, import.meta.url),
          "utf8",
        ),
      ),
    ).deployedBytecode;
}
const proxy = runtime("SafeProxy"),
  singleton = runtime("Safe");
const word = (value: number | bigint) => numberToHex(value, { size: 32 });
function gate<T>() {
  let release: ((value: T) => void) | undefined;
  const promise = new Promise<T>((resolve) => {
    release = resolve;
  });
  return {
    promise,
    resolve(value: T) {
      if (!release) throw new Error("Gate is not initialized");
      release(value);
    },
  };
}
const make = (nonce = "7") =>
  createProposal({
    chainId: 31337,
    safe: SAFE,
    transaction: {
      to: OTHER,
      value: "19",
      data: "0x",
      operation: 0,
      safeTxGas: "23",
      baseGas: "29",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce,
    },
  });
function fixture(
  input: SafeProposal = make(),
  options: {
    result?: unknown;
    error?: unknown;
    senderCode?: Hex;
    unknownRuntime?: boolean;
    changedRuntime?: boolean;
    changedBlock?: boolean;
    threshold?: bigint;
    senderBalance?: bigint;
    chain?: number;
    changedChain?: boolean;
    hash?: Hex;
    onRequest?: (method: string, params: unknown) => void;
    waitForExecution?: Promise<Hex>;
  } = {},
) {
  const calls: { method: string; params: unknown }[] = [];
  let blocks = 0,
    chains = 0,
    proxyReads = 0;
  const client = createPublicClient({
    transport: custom(
      {
        request: async ({ method, params }) => {
          calls.push({ method, params });
          options.onRequest?.(method, params);
          if (method === "eth_chainId")
            return numberToHex(++chains > 1 && options.changedChain ? 1 : (options.chain ?? 31337));
          if (method === "eth_blockNumber") return "0x7b";
          if (method === "eth_getBlockByNumber")
            return {
              number: "0x7b",
              hash: ++blocks > 1 && options.changedBlock ? `0x${"bb".repeat(32)}` : HASH,
              gasLimit: "0x1c9c380",
              baseFeePerGas: "0x2",
              transactions: [],
            };
          if (method === "eth_getCode") {
            const [address] = z.tuple([z.string(), z.string()]).parse(params);
            if (address.toLowerCase() === OWNER.toLowerCase()) return options.senderCode ?? "0x";
            if (address.toLowerCase() === SAFE.toLowerCase())
              return ++proxyReads > 1 && options.changedRuntime
                ? "0x6000"
                : options.unknownRuntime
                  ? "0x6000"
                  : proxy;
            return singleton;
          }
          if (method === "eth_getStorageAt") return `0x${SINGLETON.slice(2).padStart(64, "0")}`;
          if (method === "eth_gasPrice") return "0x1";
          if (method === "eth_getBalance") {
            expect(params).toEqual([OWNER, "0x7b"]);
            return numberToHex(options.senderBalance ?? 10n ** 18n);
          }
          if (method !== "eth_call") throw new Error(`Unexpected ${method}`);
          const [call] = z
            .tuple([z.object({ data: z.string() }), z.string(), z.unknown().optional()])
            .parse(params);
          const selector = call.data.slice(0, 10);
          if (selector === toFunctionSelector("VERSION()"))
            return encodeAbiParameters([{ type: "string" }], ["1.5.0"]);
          if (selector === toFunctionSelector("nonce()")) return word(7);
          if (selector === toFunctionSelector("getThreshold()"))
            return word(options.threshold ?? 2n);
          if (selector === toFunctionSelector("getOwners()"))
            return encodeAbiParameters([{ type: "address[]" }], [[OWNER, OTHER]]);
          if (
            selector ===
            toFunctionSelector(
              "getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256)",
            )
          )
            return options.hash ?? input.safeTxHash;
          if (options.error !== undefined) throw options.error;
          if (options.waitForExecution) return options.waitForExecution;
          return options.result ?? word(1);
        },
      },
      { retryCount: 0 },
    ),
  });
  return { client, calls };
}
const signal = { throwIfAborted() {} };
const run = (options: Parameters<typeof fixture>[1] = {}, input = make(), extra = {}) => {
  const f = fixture(input, options);
  return {
    ...f,
    promise: simulateDraftSafeTransaction({ proposal: input, sender: OWNER, ...extra }, f.client, {
      signal,
    }),
  };
};

describe("separate advisory Safe draft simulation", () => {
  it("binds preview results to the complete requested proposal and selected owner", async () => {
    const result = await run().promise;
    const input = { proposal: make(), sender: OWNER };
    expect(validateDraftSimulationResult(input, result)).toEqual(result);
    const mutations = [
      { ...result, chainId: 1 },
      { ...result, safe: OTHER },
      { ...result, safeTxHash: word(1n) },
      { ...result, sender: OTHER },
      { ...result, data: `${result.data}00` },
      { ...result, outcome: "safe-failure" },
      {
        ...result,
        overrides: [
          ...result.overrides,
          { slot: word(5n), previous: word(7n), simulated: word(8n), reason: "queued_nonce" },
        ],
      },
    ];
    for (const mutation of mutations)
      expect(() => validateDraftSimulationResult(input, mutation)).toThrow();
    const queuedProposal = make("8");
    const queued = await run({}, queuedProposal, { assumeQueuedNonce: true }).promise;
    expect(
      validateDraftSimulationResult(
        { proposal: queuedProposal, sender: OWNER, assumeQueuedNonce: true },
        queued,
      ),
    ).toEqual(queued);
    expect(() =>
      validateDraftSimulationResult(
        { proposal: queuedProposal, sender: OWNER, assumeQueuedNonce: true },
        {
          ...queued,
          overrides: queued.overrides.map((change) =>
            change.reason === "queued_nonce" ? { ...change, simulated: word(9n) } : change,
          ),
        },
      ),
    ).toThrow();
  });
  it("accepts the exact maximum sender gas budget without changing sender balance", async () => {
    const result = await run({ senderBalance: 33_554_432n }).promise;
    expect(result.outcome).toBe("success");
    expect(result.assumptions.some((assumption) => /balance.*overrid/i.test(assumption))).toBe(
      false,
    );
  });
  it.each([0n, 33_554_431n])(
    "refuses an owner unable to fund the maximum simulation gas budget",
    async (senderBalance) => {
      const { promise, calls } = run({ senderBalance });
      await expect(promise).rejects.toMatchObject({
        code: "draft_unsupported",
        message: expect.stringContaining("maximum simulation gas budget"),
      });
      expect(calls.some((call) => call.method === "eth_getBalance")).toBe(true);
      expect(
        calls.some(
          (call) =>
            call.method === "eth_call" && z.array(z.unknown()).parse(call.params).length === 3,
        ),
      ).toBe(false);
    },
  );
  it("preserves all signed fields in a real Safe frame with only threshold stateDiff and an existing-owner simulation signature", async () => {
    const input = make();
    const original = JSON.stringify(input);
    const { promise, calls } = run({}, input);
    const result = await promise;
    expect(result).toMatchObject({
      authorization: "not-established",
      outcome: "success",
      chainId: 31337,
      safe: SAFE,
      safeTxHash: input.safeTxHash,
      blockHash: HASH,
      blockNumber: "123",
      sender: OWNER,
      gasLimit: "16777216",
      gasPrice: "2",
      assetChanges: "unavailable",
      overrides: [{ slot: word(4), previous: word(2), simulated: word(1), reason: "threshold" }],
    });
    const decoded = decodeFunctionData({ abi: safeAbi, data: result.data });
    expect(decoded.functionName).toBe("execTransaction");
    expect(decoded.args?.slice(0, 9)).toEqual([
      OTHER,
      19n,
      "0x",
      0,
      23n,
      29n,
      0n,
      zeroAddress,
      zeroAddress,
    ]);
    expect(decoded.args?.[9]).toBe(`0x${OWNER.slice(2).padStart(64, "0")}${"0".repeat(64)}01`);
    const execute = calls.filter(({ params }) =>
      JSON.stringify(params ?? []).includes("0x6a761202"),
    );
    expect(execute).toHaveLength(1);
    expect(execute[0]?.params).toEqual([
      { from: OWNER, to: SAFE, data: result.data, value: "0x0", gas: "0x1000000", gasPrice: "0x2" },
      "0x7b",
      { [SAFE]: { stateDiff: { [word(4)]: word(1) } } },
    ]);
    expect(calls.some(({ method }) => /send|sign|set|impersonate/i.test(method))).toBe(false);
    expect(JSON.stringify(input)).toBe(original);
    expect(browserSimulationResponseSchema.safeParse(result).success).toBe(false);
    expect(draftSimulationResultSchema.parse(JSON.parse(JSON.stringify(result)))).toEqual(result);
  });
  it("requires an explicit queued-nonce assumption and refuses stale nonce", async () => {
    await expect(run({}, make("8")).promise).rejects.toThrow("queued nonce requires");
    const result = await run({}, make("8"), { assumeQueuedNonce: true }).promise;
    expect(result.overrides).toContainEqual({
      slot: word(5),
      previous: word(7),
      simulated: word(8),
      reason: "queued_nonce",
    });
    expect(result.assumptions.join(" ")).toContain("earlier queued transactions are not applied");
    await expect(run({}, make("6"), { assumeQueuedNonce: true }).promise).rejects.toThrow(
      "stale nonce",
    );
  });
  it("requires no storage override for a one-owner threshold", async () => {
    const result = await run({ threshold: 1n }).promise;
    expect(result.overrides).toEqual([]);
    expect(result.assumptions).toHaveLength(1);
  });
  it.each([
    [word(0), "safe-failure"],
    [word(1), "success"],
  ] as const)("classifies exact boolean %s as %s", async (result, outcome) =>
    expect((await run({ result }).promise).outcome).toBe(outcome),
  );
  it.each(["0x", word(2), `${word(1)}00`, `0x${"aa".repeat(8193)}`])(
    "refuses invalid result %s",
    async (result) =>
      await expect(run({ result }).promise).rejects.toMatchObject({ code: "draft_rpc_failed" }),
  );
  it("distinguishes EVM guard revert evidence from provider failures without leaking details", async () => {
    const result = await run({
      error: { code: 3, message: "execution reverted", data: "0xdeadbeef" },
    }).promise;
    expect(result).toMatchObject({ outcome: "reverted", returnData: "0xdeadbeef" });
    await expect(
      run({ error: { code: 429, message: "secret provider url" } }).promise,
    ).rejects.toMatchObject({
      code: "draft_rpc_failed",
      message: "Draft simulation could not be completed by the RPC provider.",
    });
  });
  it.each([
    { unknownRuntime: true },
    { changedRuntime: true },
    { changedBlock: true },
    { changedChain: true },
    { chain: 1 },
    { senderCode: "0x6000" as Hex },
    { hash: word(99) },
  ])(
    "refuses invalid or changing context %j",
    async (options) => await expect(run(options).promise).rejects.toThrow(),
  );
  it("refuses nonowners, refunds, unbound extra evidence and forged canonical data before simulation", async () => {
    const input = make();
    const f = fixture(input);
    await Promise.all(
      [
        { proposal: input, sender: zeroAddress },
        { proposal: { ...input, safeTxHash: word(99) }, sender: OWNER },
        { proposal: input, sender: OWNER, overrides: { [SAFE]: { balance: word(1) } } },
        { proposal: input, sender: OWNER, packedSignatures: "0x01" },
      ].map((request) =>
        expect(simulateDraftSafeTransaction(request, f.client, { signal })).rejects.toThrow(),
      ),
    );
    const refund = createProposal({
      chainId: input.chainId,
      safe: input.safe,
      transaction: { ...input.transaction, gasPrice: "1" },
    });
    await expect(
      simulateDraftSafeTransaction({ proposal: refund, sender: OWNER }, f.client, { signal }),
    ).rejects.toMatchObject({ code: "draft_unsupported" });
    expect(
      draftSimulationRequestSchema.safeParse({
        proposal: input,
        sender: OWNER,
        assumeQueuedNonce: "yes",
      }).success,
    ).toBe(false);
  });
  it("does not start avoidable reads after cancellation or accept a late response", async () => {
    const controller = new AbortController();
    const f = fixture(make(), {
      onRequest(method) {
        if (method === "eth_gasPrice") controller.abort(new Error("cancelled"));
      },
    });
    await expect(
      simulateDraftSafeTransaction({ proposal: make(), sender: OWNER }, f.client, {
        signal: controller.signal,
      }),
    ).rejects.toThrow("cancelled");
    expect(f.calls.some(({ params }) => JSON.stringify(params ?? []).includes("0x6a761202"))).toBe(
      false,
    );
    const already = new AbortController();
    already.abort();
    const fresh = fixture();
    await expect(
      simulateDraftSafeTransaction({ proposal: make(), sender: OWNER }, fresh.client, {
        signal: already.signal,
      }),
    ).rejects.toThrow();
    expect(fresh.calls).toEqual([]);
  });
  it("discards a delayed execution response after context cancellation", async () => {
    const started = gate<void>();
    const delayed = gate<Hex>();
    const controller = new AbortController();
    const f = fixture(make(), {
      waitForExecution: delayed.promise,
      onRequest(method, params) {
        if (method === "eth_call" && JSON.stringify(params ?? []).includes("0x6a761202"))
          started.resolve();
      },
    });
    const pending = simulateDraftSafeTransaction({ proposal: make(), sender: OWNER }, f.client, {
      signal: controller.signal,
    });
    await started.promise;
    controller.abort(new Error("proposal changed"));
    delayed.resolve(word(1));
    await expect(pending).rejects.toThrow("proposal changed");
    expect(f.calls.filter(({ method }) => method === "eth_getCode")).toHaveLength(3);
  });
  it("rejects result packets that claim other or duplicate storage overrides", async () => {
    const result = await run().promise;
    const first = result.overrides[0];
    expect(first).toBeDefined();
    for (const overrides of [
      [{ ...first, slot: word(3) }],
      [{ ...first, simulated: word(0) }],
      [first, first],
    ])
      expect(draftSimulationResultSchema.safeParse({ ...result, overrides }).success).toBe(false);
  });
});
