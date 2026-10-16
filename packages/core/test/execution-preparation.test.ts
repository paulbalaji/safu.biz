import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  concatHex,
  createPublicClient,
  custom,
  encodeAbiParameters,
  numberToHex,
  toFunctionSelector,
  zeroAddress,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { z } from "zod";
import {
  createProposal,
  MAX_EXECUTION_GAS,
  SafeExecutionPreparationError,
  prepareSafeExecution,
  safeTypedData,
  simulatePackedSafeExecution,
  simulateBrowserSafeExecution,
  encodeExecuteTransaction,
  inspectProposal,
  SUPPORTED_SAFE_VERSIONS,
  type OwnerSignature,
  type SafeProposal,
  type BrowserSimulationRequest,
} from "../src/index.js";

import {
  createNativeBatchProposal,
  NATIVE_BATCH_HELPER,
  UnsupportedNativeBatchRuntimeError,
} from "../src/native-batch.js";
import { browserSimulationResponseSchema } from "../src/browser-execution.js";

const alice = privateKeyToAccount(`0x${"11".repeat(32)}`);
const bob = privateKeyToAccount(`0x${"22".repeat(32)}`);
const safe = "0x4444444444444444444444444444444444444444";
const sender = "0x5555555555555555555555555555555555555555";
const blockHash: Hex = `0x${"ab".repeat(32)}`;
const singleton = "0x6666666666666666666666666666666666666666";
function officialRuntime(name: "Safe" | "SafeProxy"): Hex {
  return z
    .object({
      deployedBytecode: z
        .string()
        .regex(/^0x[0-9a-fA-F]+$/)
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
const trueResult: Hex = `0x${"0".repeat(63)}1`;
const proposal = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    to: zeroAddress,
    value: "0",
    data: "0x",
    operation: 0,
    safeTxGas: "10000",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
    nonce: "7",
  },
});
let signatures: OwnerSignature[];
let packed: Hex;
beforeAll(async () => {
  signatures = await Promise.all(
    [alice, bob].map(async (account) => ({
      owner: account.address,
      signature: await account.signTypedData(safeTypedData(proposal)),
    })),
  );
  packed = concatHex(
    [...signatures]
      .sort((a, b) => (BigInt(a.owner) < BigInt(b.owner) ? -1 : 1))
      .map((entry) => entry.signature),
  );
});

type RpcCall = { method: string; params: unknown };
function fixture(
  options: {
    version?: string;
    helperCode?: string;
    helperAbort?: () => void;
    waitForChainId?: Promise<Hex>;
    chainId?: number;
    nonce?: bigint;
    threshold?: bigint;
    hash?: Hex;
    blockHash?: Hex | null;
    changedHash?: boolean;
    blockNumber?: string;
    gasCap?: bigint;
    estimate?: bigint;
    estimateRaw?: unknown;
    gasPrice?: bigint;
    baseFee?: bigint;
    result?: Hex;
    runtime?: "official" | "unknown";
    transportRetryCount?: number;
    onRequest?: (method: string, params: unknown) => void;
  } = {},
) {
  const calls: RpcCall[] = [];
  let blockReads = 0;
  const client = createPublicClient({
    transport: custom(
      {
        request: async ({ method, params }) => {
          calls.push({ method, params });
          options.onRequest?.(method, params);
          if (method === "eth_chainId")
            return options.waitForChainId ?? numberToHex(options.chainId ?? 31337);
          if (method === "eth_blockNumber") return "0x7b";
          if (method === "eth_getBlockByNumber") {
            blockReads++;
            return {
              number: options.blockNumber ?? "0x7b",
              hash:
                blockReads > 1 && options.changedHash
                  ? `0x${"cd".repeat(32)}`
                  : options.blockHash === undefined
                    ? blockHash
                    : options.blockHash,
              gasLimit: numberToHex(options.gasCap ?? 30_000_000n),
              ...(options.baseFee !== undefined
                ? { baseFeePerGas: numberToHex(options.baseFee) }
                : {}),
              transactions: [],
            };
          }
          if (method === "eth_gasPrice") return numberToHex(options.gasPrice ?? 2_000_000_000n);
          if (
            method === "eth_getCode" &&
            Array.isArray(params) &&
            params[0] === NATIVE_BATCH_HELPER.address
          ) {
            options.helperAbort?.();
            return options.helperCode ?? "0x";
          }
          if (method === "eth_getCode" && options.runtime) {
            const [address] = z.tuple([z.string(), z.string()]).parse(params);
            return options.runtime === "unknown"
              ? "0x6000"
              : officialRuntime(address === safe ? "SafeProxy" : "Safe");
          }
          if (method === "eth_getStorageAt" && options.runtime)
            return `0x${"00".repeat(12)}${singleton.slice(2)}`;
          if (method === "eth_estimateGas")
            return Object.hasOwn(options, "estimateRaw")
              ? options.estimateRaw
              : numberToHex(options.estimate ?? 100_000n);
          if (method !== "eth_call") throw new Error(`Unexpected method ${method}`);
          const [call] = z.tuple([z.object({ data: z.string() }), z.string()]).parse(params);
          const selector = call.data.slice(0, 10);
          if (selector === toFunctionSelector("VERSION()"))
            return encodeAbiParameters([{ type: "string" }], [options.version ?? "1.5.0"]);
          if (selector === toFunctionSelector("nonce()"))
            return encodeAbiParameters([{ type: "uint256" }], [options.nonce ?? 7n]);
          if (selector === toFunctionSelector("getOwners()"))
            return encodeAbiParameters([{ type: "address[]" }], [[alice.address, bob.address]]);
          if (selector === toFunctionSelector("getThreshold()"))
            return encodeAbiParameters([{ type: "uint256" }], [options.threshold ?? 2n]);
          if (
            selector ===
            toFunctionSelector(
              "getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256)",
            )
          )
            return encodeAbiParameters(
              [{ type: "bytes32" }],
              [options.hash ?? proposal.safeTxHash],
            );
          return options.result ?? trueResult;
        },
      },
      { retryCount: options.transportRetryCount ?? 0, retryDelay: 0 },
    ),
  });
  return { client, calls };
}
const executionCalls = (calls: RpcCall[]) =>
  calls.filter(
    (call) => call.method === "eth_call" && JSON.stringify(call.params).includes("0x6a761202"),
  );
const signal = (aborted: () => boolean) => ({
  throwIfAborted() {
    if (aborted()) throw new Error("Cancelled test action");
  },
});

describe("shared exact-context Safe execution preparation", () => {
  it("composes required official runtime attestation with one pinned inspection", async () => {
    const { client, calls } = fixture({ runtime: "official" });
    const result = await simulatePackedSafeExecution(proposal, packed, client, sender, {
      requireRuntimeAttestation: true,
    });
    expect(result.attestation).toMatchObject({
      safe,
      singleton,
      version: "1.5.0",
      variant: "Safe",
      blockNumber: 123n,
      singletonCodeHash: "0xdda019cbd7c867a533a2a86e5c53434fdc50b13122b5a5ddb4a8df61b31c20f2",
    });
    expect(calls.filter((call) => call.method === "eth_chainId")).toHaveLength(1);
    expect(calls.filter((call) => call.method === "eth_blockNumber")).toHaveLength(1);
    expect(
      calls.filter((call) => call.method === "eth_getCode").map((call) => call.params),
    ).toEqual([
      [safe, "0x7b"],
      [singleton, "0x7b"],
    ]);
    expect(calls.find((call) => call.method === "eth_getStorageAt")?.params).toEqual([
      safe,
      "0x0",
      "0x7b",
    ]);
    expect(calls.findIndex((call) => call.method === "eth_gasPrice")).toBeGreaterThan(
      calls.findLastIndex((call) => call.method === "eth_getCode"),
    );
    const changed = fixture({ runtime: "official", changedHash: true });
    await expect(
      simulatePackedSafeExecution(proposal, packed, changed.client, sender, {
        requireRuntimeAttestation: true,
      }),
    ).rejects.toThrow(/Pinned block changed/);
  });

  it("refuses an unknown runtime before quoting, estimating or simulating", async () => {
    const { client, calls } = fixture({ runtime: "unknown" });
    await expect(
      simulatePackedSafeExecution(proposal, packed, client, sender, {
        requireRuntimeAttestation: true,
      }),
    ).rejects.toThrow(/proxy runtime/);
    expect(
      calls.some((call) =>
        ["eth_gasPrice", "eth_estimateGas", "eth_getStorageAt"].includes(call.method),
      ),
    ).toBe(false);
    expect(executionCalls(calls)).toEqual([]);
  });

  it("stops attestation before queued reads when the action is cancelled", async () => {
    let cancelled = false;
    const { client, calls } = fixture({
      runtime: "official",
      onRequest(method) {
        if (method === "eth_getCode") cancelled = true;
      },
    });
    await expect(
      simulatePackedSafeExecution(proposal, packed, client, sender, {
        requireRuntimeAttestation: true,
        signal: signal(() => cancelled),
      }),
    ).rejects.toThrow(/Cancelled/);
    expect(calls.at(-1)?.method).toBe("eth_getCode");
  });

  it.each(SUPPORTED_SAFE_VERSIONS)(
    "pins the complete %s plan and all authority reads",
    async (version) => {
      const { client, calls } = fixture({ version });
      const before = JSON.stringify(proposal);
      const result = await prepareSafeExecution(proposal, signatures, client, sender);
      expect(result).toMatchObject({
        gas: 175_000n,
        gasPrice: 2_000_000_000n,
        blockHash,
        state: { version, blockNumber: 123n, nonce: 7n },
      });
      expect(JSON.stringify(proposal)).toBe(before);
      expect(calls.filter((call) => call.method === "eth_chainId")).toHaveLength(1);
      expect(calls.filter((call) => call.method === "eth_blockNumber")).toHaveLength(1);
      for (const call of calls.filter(
        (rpcCall) => rpcCall.method === "eth_call" || rpcCall.method === "eth_estimateGas",
      ))
        expect(z.array(z.unknown()).parse(call.params)[1]).toBe("0x7b");
      const expected = {
        from: sender,
        to: safe,
        data: result.data,
        value: "0x0",
        gasPrice: "0x77359400",
      };
      expect(calls.find((call) => call.method === "eth_estimateGas")?.params).toEqual([
        { ...expected, gas: numberToHex(MAX_EXECUTION_GAS) },
        "0x7b",
      ]);
      expect(executionCalls(calls)[0]?.params).toEqual([{ ...expected, gas: "0x2ab98" }, "0x7b"]);
    },
  );

  it("uses an explicit bounded gas limit without estimating and caps automatic gas", async () => {
    const explicit = fixture();
    expect(
      (
        await prepareSafeExecution(proposal, signatures, explicit.client, sender, {
          gasLimit: 1_000_000n,
        })
      ).gas,
    ).toBe(1_000_000n);
    expect(explicit.calls.some((call) => call.method === "eth_estimateGas")).toBe(false);
    const capped = fixture({ gasCap: 120_000n });
    expect((await prepareSafeExecution(proposal, signatures, capped.client, sender)).gas).toBe(
      120_000n,
    );
    expect(
      z
        .array(z.unknown())
        .parse(capped.calls.find((call) => call.method === "eth_estimateGas")?.params)[0],
    ).toMatchObject({ gas: "0x1d4c0" });
    const transactionCap = fixture({ estimate: MAX_EXECUTION_GAS });
    expect(
      (await prepareSafeExecution(proposal, signatures, transactionCap.client, sender)).gas,
    ).toBe(MAX_EXECUTION_GAS);
    await expect(
      prepareSafeExecution(proposal, signatures, capped.client, sender, { gasLimit: 120_001n }),
    ).rejects.toThrow(/block gas limit/);
  });

  it.each([0n, -1n, MAX_EXECUTION_GAS + 1n])(
    "rejects outer gas %s before RPC",
    async (gasLimit) => {
      const { client, calls } = fixture();
      await expect(
        prepareSafeExecution(proposal, signatures, client, sender, { gasLimit }),
      ).rejects.toThrow(/gas limit/);
      expect(calls).toEqual([]);
    },
  );

  it.each([
    "0x",
    "0x01",
    `0x${"0".repeat(64)}`,
    `${trueResult}00`,
    `0x${"0".repeat(63)}2`,
  ] as Hex[])("refuses a noncanonical successful return %s", async (result) => {
    const { client } = fixture({ result });
    await expect(prepareSafeExecution(proposal, signatures, client, sender)).rejects.toThrow(
      /simulation did not return success/,
    );
  });

  it("refuses invalid excess signatures before gas quoting or execution RPC", async () => {
    const { client, calls } = fixture({ threshold: 1n });
    const invalid = signatures.map((entry) => ({
      ...entry,
      signature: signatures[0]?.signature ?? "0x",
    }));
    await expect(prepareSafeExecution(proposal, invalid, client, sender)).rejects.toThrow(
      /does not match/,
    );
    expect(calls.some((call) => ["eth_gasPrice", "eth_estimateGas"].includes(call.method))).toBe(
      false,
    );
    expect(executionCalls(calls)).toEqual([]);
  });

  it.each([
    { chainId: 1 },
    { nonce: 8n },
    { hash: `0x${"ff".repeat(32)}` as Hex },
    { blockHash: null },
    { blockNumber: "0x7c" },
    { gasCap: 0n },
    { changedHash: true },
  ])("rejects a mismatched or missing chain/snapshot/block context %#", async (options) => {
    const { client } = fixture(options);
    await expect(prepareSafeExecution(proposal, signatures, client, sender)).rejects.toThrow();
  });

  it("does not start queued RPC phases after cancellation", async () => {
    await Promise.all(
      [
        "eth_chainId",
        "eth_blockNumber",
        "eth_getBlockByNumber",
        "eth_gasPrice",
        "eth_estimateGas",
      ].map(async (stopAt) => {
        let cancelled = false;
        const { client, calls } = fixture({
          onRequest(method) {
            if (method === stopAt) cancelled = true;
          },
        });
        await expect(
          prepareSafeExecution(proposal, signatures, client, sender, {
            signal: signal(() => cancelled),
          }),
        ).rejects.toThrow(/Cancelled/);
        expect(calls.at(-1)?.method).toBe(stopAt);
      }),
    );
    const { client, calls } = fixture();
    await expect(
      prepareSafeExecution(proposal, signatures, client, sender, { signal: signal(() => true) }),
    ).rejects.toThrow(/Cancelled/);
    expect(calls).toEqual([]);
  });

  it("checks fee/estimate quantities before the exact simulation", async () => {
    const invalidPrice = fixture({ gasPrice: 1n << 256n });
    await expect(
      prepareSafeExecution(proposal, signatures, invalidPrice.client, sender),
    ).rejects.toThrow();
    expect(executionCalls(invalidPrice.calls)).toEqual([]);
    const invalidEstimate = fixture({ estimate: 0n });
    await expect(
      prepareSafeExecution(proposal, signatures, invalidEstimate.client, sender),
    ).rejects.toThrow();
    expect(executionCalls(invalidEstimate.calls)).toEqual([]);
  });

  it.each(["0x0", "0x1000001", "0xgg", "0x", "0x" + "ff".repeat(33), 100_000, null])(
    "refuses invalid or over-cap estimate %s before the execution call",
    async (estimateRaw) => {
      const { client, calls } = fixture({ estimateRaw });
      await expect(
        prepareSafeExecution(proposal, signatures, client, sender),
      ).rejects.toBeInstanceOf(SafeExecutionPreparationError);
      expect(executionCalls(calls)).toEqual([]);
    },
  );

  it("keeps upstream provider errors distinct from controlled preparation refusals", async () => {
    const { client, calls } = fixture({
      transportRetryCount: 2,
      onRequest(method) {
        if (method === "eth_estimateGas") throw new Error("SYNTHETIC_PROVIDER_FAILURE");
      },
    });
    await expect(
      prepareSafeExecution(proposal, signatures, client, sender),
    ).rejects.not.toBeInstanceOf(SafeExecutionPreparationError);
    expect(calls.filter((call) => call.method === "eth_estimateGas")).toHaveLength(1);
    expect(executionCalls(calls)).toEqual([]);
    const refused = fixture({ result: "0x" });
    await expect(
      prepareSafeExecution(proposal, signatures, refused.client, sender),
    ).rejects.toMatchObject({ name: "SafeExecutionPreparationError", code: "invalid_execution" });
  });

  it("preserves mixed/native quorum bytes through shared and browser packed simulation", async () => {
    await Promise.all(
      [false, true].map(async (nativeOnly) => {
        const records = await Promise.all(
          [alice, bob].map(async (account, index) => {
            const raw =
              nativeOnly || index === 1
                ? await account.signMessage({ message: { raw: proposal.safeTxHash } })
                : await account.signTypedData(safeTypedData(proposal));
            const signature: Hex =
              nativeOnly || index === 1
                ? `0x${raw.slice(2, -2)}${(Number.parseInt(raw.slice(-2), 16) + 4).toString(16)}`
                : raw;
            return { owner: account.address, signature };
          }),
        );
        const expected = concatHex(
          records
            .sort((a, b) => (BigInt(a.owner) < BigInt(b.owner) ? -1 : 1))
            .map((entry) => entry.signature),
        );
        const shared = fixture();
        expect((await prepareSafeExecution(proposal, records, shared.client, sender)).data).toBe(
          encodeExecuteTransaction(proposal, expected),
        );
        const browser = fixture({ runtime: "official" });
        const response = await simulateBrowserSafeExecution(
          { proposal, sender, packedSignatures: expected },
          () => browser.client,
        );
        expect(browserSimulationResponseSchema.parse(response).data).toBe(
          encodeExecuteTransaction(proposal, expected),
        );
        expect(executionCalls(browser.calls)).toHaveLength(1);
        expect(
          executionCalls(browser.calls).every((call) =>
            JSON.stringify(call.params).includes(expected.slice(2)),
          ),
        ).toBe(true);
      }),
    );
  });
  it("accepts only an exact strict EOA quorum wire format before contract verification", async () => {
    const good = fixture();
    expect(
      (await simulatePackedSafeExecution(proposal, packed, good.client, sender)).data,
    ).toContain(packed.slice(2));
    const order = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
    const first = packed.slice(2, 132);
    const invalid: Hex[] = [
      "0x",
      `0x${first}`,
      `${packed}${first}`,
      `0x${"00".repeat(32)}${packed.slice(66)}`,
      `0x${order.toString(16)}${packed.slice(66)}`,
      `0x${packed.slice(2, 66)}${"ff".repeat(32)}${packed.slice(130)}`,
      `0x${packed.slice(2, 130)}1d${packed.slice(132)}`,
    ];
    await Promise.all(
      invalid.map(async (wire) => {
        const { client, calls } = fixture();
        await expect(simulatePackedSafeExecution(proposal, wire, client, sender)).rejects.toThrow();
        expect(calls.some((call) => call.method === "eth_gasPrice")).toBe(false);
        expect(executionCalls(calls)).toEqual([]);
      }),
    );
  });
});

describe("one-boundary browser simulation composition", () => {
  it("resolves only the parsed chain and returns a validated serialized attested context", async () => {
    const { client } = fixture({ runtime: "official" });
    const resolve = vi.fn(() => client);
    const result = await simulateBrowserSafeExecution(
      { proposal, sender, packedSignatures: packed },
      resolve,
    );
    expect(resolve.mock.calls).toEqual([[31337]]);
    expect(result).toMatchObject({
      sender,
      gas: "175000",
      gasPrice: "2000000000",
      blockHash,
      state: {
        chainId: 31337,
        safe,
        nonce: "7",
        blockNumber: "123",
        contractHash: proposal.safeTxHash,
      },
      attestation: { safe, singleton, version: "1.5.0", blockNumber: "123" },
      data: encodeExecuteTransaction(proposal, packed),
    });
  });

  it("rechecks the reviewed gas frame without querying a moving estimate or price", async () => {
    const { client, calls } = fixture({
      runtime: "official",
      gasPrice: 9_000_000_000n,
      estimate: 900_000n,
    });
    const result = await simulateBrowserSafeExecution(
      {
        proposal,
        sender,
        packedSignatures: packed,
        outerGasLimit: "175000",
        outerGasPrice: "2000000000",
      },
      () => client,
    );
    expect(result.gas).toBe("175000");
    expect(result.gasPrice).toBe("2000000000");
    expect(calls.some((call) => ["eth_gasPrice", "eth_estimateGas"].includes(call.method))).toBe(
      false,
    );
    expect(executionCalls(calls)).toHaveLength(1);
    expect(executionCalls(calls)[0]?.params).toMatchObject([
      { gas: "0x2ab98", gasPrice: "0x77359400", value: "0x0" },
      "0x7b",
    ]);
  });

  it("raises a fresh quote to the pinned base fee and rechecks exactly that price", async () => {
    const { client, calls } = fixture({
      runtime: "official",
      baseFee: 3_000_000_000n,
      gasPrice: 2_000_000_000n,
    });
    const result = await simulateBrowserSafeExecution(
      { proposal, sender, packedSignatures: packed },
      () => client,
    );
    expect(result.gasPrice).toBe("3000000000");
    const prices = calls.filter(
      (call) => call.method === "eth_estimateGas" || executionCalls([call]).length,
    );
    expect(prices).toHaveLength(2);
    for (const call of prices)
      expect(call.params).toMatchObject([{ gasPrice: "0xb2d05e00" }, "0x7b"]);
  });

  it("refuses an obsolete reviewed price below the pinned base fee without changing it", async () => {
    const { client, calls } = fixture({ runtime: "official", baseFee: 3_000_000_000n });
    await expect(
      simulateBrowserSafeExecution(
        {
          proposal,
          sender,
          packedSignatures: packed,
          outerGasLimit: "175000",
          outerGasPrice: "2000000000",
        },
        () => client,
      ),
    ).rejects.toThrow(/below the pinned block base fee/);
    expect(executionCalls(calls)).toEqual([]);
    expect(calls.some((call) => ["eth_gasPrice", "eth_estimateGas"].includes(call.method))).toBe(
      false,
    );
  });

  it("refuses incomplete or unbounded outer frames before selecting a client", async () => {
    const { client, calls } = fixture({ runtime: "official" });
    const resolve = vi.fn(() => client);
    await Promise.all(
      [
        { outerGasLimit: "175000" },
        { outerGasPrice: "2000000000" },
        { outerGasLimit: "0", outerGasPrice: "1" },
        { outerGasLimit: "16777217", outerGasPrice: "1" },
        { outerGasLimit: "175000", outerGasPrice: (1n << 256n).toString() },
        { outerGasLimit: "175000", outerGasPrice: "-1" },
      ].map((frame) =>
        expect(
          simulateBrowserSafeExecution(
            { proposal, sender, packedSignatures: packed, ...frame },
            resolve,
          ),
        ).rejects.toThrow(),
      ),
    );
    expect(resolve).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it("validates malformed/forged/browser-policy inputs before calling the resolver", async () => {
    const { client, calls } = fixture({ runtime: "official" });
    const resolve = vi.fn(() => client);
    const refund = createProposal({
      chainId: proposal.chainId,
      safe: proposal.safe,
      transaction: { ...proposal.transaction, gasPrice: "1" },
    });
    const invalid = [
      {
        proposal: { ...proposal, safeTxHash: `0x${"00".repeat(32)}` },
        sender,
        packedSignatures: packed,
      },
      {
        proposal: { ...proposal, transaction: { ...proposal.transaction, value: "NaN" } },
        sender,
        packedSignatures: packed,
      },
      { proposal: refund, sender, packedSignatures: packed },
      { proposal, sender, packedSignatures: "0x" },
      { proposal, sender, packedSignatures: packed, requireRuntimeAttestation: false },
    ];
    await Promise.all(
      invalid.map((input) =>
        expect(simulateBrowserSafeExecution(input, resolve)).rejects.toThrow(),
      ),
    );
    expect(resolve).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it("unconditionally requires runtime recognition without an options downgrade", async () => {
    const { client, calls } = fixture({ runtime: "unknown" });
    await expect(
      simulateBrowserSafeExecution({ proposal, sender, packedSignatures: packed }, () => client),
    ).rejects.toThrow(/proxy runtime/);
    expect(calls.some((call) => ["eth_gasPrice", "eth_estimateGas"].includes(call.method))).toBe(
      false,
    );
  });

  it("isolates the canonical clone before the client resolver can mutate caller input", async () => {
    const request: BrowserSimulationRequest = {
      proposal: { ...proposal, transaction: { ...proposal.transaction } },
      sender,
      packedSignatures: packed,
    };
    const { client } = fixture({ runtime: "official" });
    const result = await simulateBrowserSafeExecution(request, () => {
      request.proposal.transaction.to = zeroAddress;
      request.proposal.transaction.value = "999";
      request.proposal.chainId = 1;
      request.sender = safe;
      request.packedSignatures = "0x";
      return client;
    });
    expect(result.state.chainId).toBe(31337);
    expect(result.sender).toBe(sender);
    expect(result.data).toBe(encodeExecuteTransaction(proposal, packed));
  });

  it.each(["browser", "packed", "owners"] as const)(
    "keeps the captured proposal unchanged during a held RPC (%s)",
    async (mode) => {
      let resume: (() => void) | undefined;
      const waiting = new Promise<Hex>((resolve) => {
        resume = () => resolve("0x7a69");
      });
      const { client, calls } = fixture({ runtime: "official", waitForChainId: waiting });
      const request: BrowserSimulationRequest = {
        proposal: { ...proposal, transaction: { ...proposal.transaction } },
        sender,
        packedSignatures: packed,
      };
      const pending =
        mode === "browser"
          ? simulateBrowserSafeExecution(request, () => client)
          : mode === "packed"
            ? simulatePackedSafeExecution(
                request.proposal,
                request.packedSignatures,
                client,
                request.sender,
                { requireRuntimeAttestation: true },
              )
            : prepareSafeExecution(request.proposal, signatures, client, request.sender);
      await vi.waitFor(() =>
        expect(calls.some((call) => call.method === "eth_chainId")).toBe(true),
      );
      Object.assign(request.proposal, {
        chainId: 1,
        safe: zeroAddress,
        safeTxHash: `0x${"ff".repeat(32)}`,
      });
      Object.assign(request.proposal.transaction, {
        to: zeroAddress,
        value: "999",
        data: "0xffff",
        operation: 1,
        nonce: "999",
        safeTxGas: "123",
        baseGas: "456",
        gasPrice: "1",
        gasToken: safe,
        refundReceiver: safe,
      });
      request.sender = safe;
      request.packedSignatures = "0x";
      if (!resume) throw new Error("Missing held RPC resolver");
      resume();
      expect((await pending).data).toBe(encodeExecuteTransaction(proposal, packed));
    },
  );

  it("retains public standalone canonical hash refusal before any RPC or encoding", async () => {
    const { client, calls } = fixture();
    const forged = { ...proposal, safeTxHash: `0x${"ff".repeat(32)}` } satisfies SafeProposal;
    await expect(inspectProposal(forged, client)).rejects.toThrow(/hash/);
    await expect(simulatePackedSafeExecution(forged, packed, client, sender)).rejects.toThrow(
      /hash/,
    );
    await expect(prepareSafeExecution(forged, signatures, client, sender)).rejects.toThrow(/hash/);
    expect(() => encodeExecuteTransaction(forged, packed)).toThrow(/hash/);
    expect(calls).toEqual([]);
  });

  it("cancels before parsing or resolving a browser request", async () => {
    const { client } = fixture();
    const resolve = vi.fn(() => client);
    await expect(
      simulateBrowserSafeExecution(null, resolve, { signal: signal(() => true) }),
    ).rejects.toThrow(/Cancelled/);
    expect(resolve).not.toHaveBeenCalled();
  });
});

const nativeBatch = createNativeBatchProposal({
  chainId: 31337,
  safe,
  nonce: "7",
  payments: [
    { to: sender, value: "1" },
    { to: singleton, value: "2" },
  ],
}).proposal;
const helperRuntime = z
  .object({ deployedBytecode: z.string().transform((value): Hex => `0x${value.slice(2)}`) })
  .parse(
    JSON.parse(
      readFileSync(
        new URL("../../../contracts/artifacts/safe-1.4.1/MultiSendCallOnly.json", import.meta.url),
        "utf8",
      ),
    ),
  ).deployedBytecode;
describe("native batch execution runtime gate", () => {
  it("checks helper after Safe runtime and before estimate/call with hash-pinned wire", async () => {
    const { client, calls } = fixture({
      runtime: "official",
      helperCode: helperRuntime,
      hash: nativeBatch.safeTxHash,
    });
    const response = await simulateBrowserSafeExecution(
      { proposal: nativeBatch, packedSignatures: packed, sender },
      () => client,
    );
    expect(response.nativeBatchRuntime).toEqual({
      chainId: 31337,
      address: NATIVE_BATCH_HELPER.address,
      codeHash: NATIVE_BATCH_HELPER.codeHash,
      blockNumber: "123",
      blockHash,
    });
    const code = calls.filter((c) => c.method === "eth_getCode");
    expect(code).toHaveLength(3);
    expect(code[2]?.params).toEqual([
      NATIVE_BATCH_HELPER.address,
      { blockHash, requireCanonical: true },
    ]);
    const helperIndex = calls.findIndex((c) => c === code[2]);
    expect(calls.findIndex((c) => c.method === "eth_estimateGas")).toBeGreaterThan(helperIndex);
    expect(calls.filter((c) => c.method === "eth_getBlockByNumber")).toHaveLength(2);
    expect(
      browserSimulationResponseSchema.safeParse({
        ...response,
        nativeBatchRuntime: { ...response.nativeBatchRuntime, blockHash: `0x${"cd".repeat(32)}` },
      }).success,
    ).toBe(false);
    expect(
      browserSimulationResponseSchema.safeParse({
        ...response,
        state: {
          ...response.state,
          nativeBatchRuntime: { ...response.nativeBatchRuntime, blockHash: `0x${"cd".repeat(32)}` },
        },
      }).success,
    ).toBe(false);
  });
  it.each(["0x", helperRuntime.slice(0, -2) + "00"] as const)(
    "refuses missing/mutated helper before fees, estimates, simulation",
    async (helperCode) => {
      const { client, calls } = fixture({
        runtime: "official",
        helperCode,
        hash: nativeBatch.safeTxHash,
      });
      await expect(
        simulatePackedSafeExecution(nativeBatch, packed, client, sender, {
          requireRuntimeAttestation: true,
        }),
      ).rejects.toBeInstanceOf(UnsupportedNativeBatchRuntimeError);
      expect(calls.some((c) => c.method === "eth_gasPrice" || c.method === "eth_estimateGas")).toBe(
        false,
      );
      expect(executionCalls(calls)).toHaveLength(0);
    },
  );
  it("stops queued execution work when cancelled while reading helper code", async () => {
    let aborted = false;
    const { client, calls } = fixture({
      runtime: "official",
      helperCode: helperRuntime,
      hash: nativeBatch.safeTxHash,
      helperAbort: () => {
        aborted = true;
      },
    });
    await expect(
      simulatePackedSafeExecution(nativeBatch, packed, client, sender, {
        requireRuntimeAttestation: true,
        signal: signal(() => aborted),
      }),
    ).rejects.toThrow("Cancelled");
    expect(calls.some((c) => c.method === "eth_estimateGas" || c.method === "eth_gasPrice")).toBe(
      false,
    );
    expect(executionCalls(calls)).toHaveLength(0);
  });
  it("retains final reorg refusal after successful helper evidence", async () => {
    const { client } = fixture({
      runtime: "official",
      helperCode: helperRuntime,
      hash: nativeBatch.safeTxHash,
      changedHash: true,
    });
    await expect(
      simulatePackedSafeExecution(nativeBatch, packed, client, sender, {
        requireRuntimeAttestation: true,
      }),
    ).rejects.toThrow("Pinned block changed");
  });
  it("leaves CLI opt-out and other imported targets unchanged", async () => {
    const { client, calls } = fixture({ hash: nativeBatch.safeTxHash });
    const result = await simulatePackedSafeExecution(nativeBatch, packed, client, sender);
    expect(result.nativeBatchRuntime).toBeUndefined();
    expect(calls.some((c) => c.method === "eth_getCode")).toBe(false);
    const normal = fixture({ runtime: "official" });
    await simulatePackedSafeExecution(proposal, packed, normal.client, sender, {
      requireRuntimeAttestation: true,
    });
    expect(normal.calls.filter((c) => c.method === "eth_getCode")).toHaveLength(2);
  });
});
