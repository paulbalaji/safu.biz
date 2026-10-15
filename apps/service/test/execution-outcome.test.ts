import { describe, expect, it } from "vitest";
import { createPublicClient, custom, toEventSelector } from "viem";
import { executionReferenceSchema, MAX_EXECUTION_DATA_BYTES } from "@safu/core";
import { readExecutionLookup } from "../src/execution-outcome.js";

const safe = "0x4444444444444444444444444444444444444444";
const sender = "0x1111111111111111111111111111111111111111";
const foreign = "0x2222222222222222222222222222222222222222";
const hash = `0x${"ab".repeat(32)}`;
const blockHash = `0x${"cd".repeat(32)}`;
const otherHash = `0x${"ef".repeat(32)}`;
const successTopic = toEventSelector("ExecutionSuccess(bytes32,uint256)");
const failureTopic = toEventSelector("ExecutionFailure(bytes32,uint256)");
const reference = executionReferenceSchema.parse({ chainId: 31337, safe, transactionHash: hash });

function outcomeLog(overrides: Record<string, unknown> = {}) {
  return {
    address: safe,
    data: `0x${"0".repeat(64)}`,
    topics: [successTopic, hash],
    blockNumber: "0x7b",
    blockHash,
    transactionHash: hash,
    transactionIndex: "0x0",
    logIndex: "0x0",
    removed: false,
    ...overrides,
  };
}
function fixture(
  options: {
    chainId?: string;
    missingTransaction?: boolean;
    missingReceipt?: boolean;
    missingBlock?: boolean;
    transaction?: Record<string, unknown>;
    receipt?: Record<string, unknown>;
    block?: Record<string, unknown>;
    failAt?: string;
    onMethod?: (method: string) => void;
  } = {},
) {
  const methods: string[] = [];
  const client = createPublicClient({
    transport: custom(
      {
        request: async ({ method }) => {
          methods.push(method);
          options.onMethod?.(method);
          if (method === options.failAt) throw new Error("Provider unavailable");
          if (method === "eth_chainId") return options.chainId ?? "0x7a69";
          if (method === "eth_getTransactionByHash")
            return options.missingTransaction
              ? null
              : {
                  hash,
                  from: sender,
                  to: safe,
                  value: "0x0",
                  input: "0x1234",
                  gas: "0x249f0",
                  gasPrice: "0xa",
                  blockNumber: "0x7b",
                  blockHash,
                  transactionIndex: "0x0",
                  nonce: "0x1",
                  type: "0x0",
                  v: "0x1b",
                  r: "0x1",
                  s: "0x1",
                  ...options.transaction,
                };
          if (method === "eth_getTransactionReceipt")
            return options.missingReceipt
              ? null
              : {
                  transactionHash: hash,
                  from: sender,
                  to: safe,
                  blockNumber: "0x7b",
                  blockHash,
                  status: "0x1",
                  logs: [outcomeLog()],
                  gasUsed: "0x10000",
                  cumulativeGasUsed: "0x10000",
                  effectiveGasPrice: "0xa",
                  transactionIndex: "0x0",
                  logsBloom: `0x${"00".repeat(256)}`,
                  contractAddress: null,
                  type: "0x0",
                  ...options.receipt,
                };
          if (method === "eth_getBlockByNumber")
            return options.missingBlock
              ? null
              : {
                  number: "0x7b",
                  hash: blockHash,
                  transactions: [],
                  gasLimit: "0x1c9c380",
                  gasUsed: "0x10000",
                  timestamp: "0x1",
                  ...options.block,
                };
          throw new Error("Unexpected RPC method");
        },
      },
      { retryCount: 0 },
    ),
  });
  return { client, methods };
}

const minedMethods = [
  "eth_chainId",
  "eth_getTransactionByHash",
  "eth_getTransactionReceipt",
  "eth_getBlockByNumber",
];

describe("execution RPC evidence", () => {
  it("projects a canonical mined transaction without claiming a Safe outcome", async () => {
    const { client, methods } = fixture();
    const result = await readExecutionLookup(reference, client);
    expect(result).toEqual({
      ...reference,
      status: "mined",
      transaction: {
        hash,
        from: sender,
        to: safe,
        input: "0x1234",
        value: "0",
        gas: "150000",
        gasPrice: "10",
        blockNumber: "123",
        blockHash,
      },
      receipt: {
        transactionHash: hash,
        status: "success",
        blockNumber: "123",
        blockHash,
        logs: [
          {
            address: safe,
            data: `0x${"0".repeat(64)}`,
            topics: [successTopic, hash],
            removed: false,
          },
        ],
      },
    });
    expect(methods).toEqual(minedMethods);
  });

  it.each([
    { missingTransaction: true },
    { transaction: { blockNumber: null, blockHash: null } },
    { missingReceipt: true },
  ])(
    "reports genuinely absent or not-yet-receipted transactions as pending: %j",
    async (options) => {
      const { client, methods } = fixture(options);
      expect(await readExecutionLookup(reference, client)).toEqual({
        ...reference,
        status: "pending",
      });
      expect(methods).not.toContain("eth_getBlockByNumber");
    },
  );

  it.each(minedMethods)(
    "propagates provider failures from %s instead of reporting pending",
    async (failAt) => {
      const { client, methods } = fixture({ failAt });
      await expect(readExecutionLookup(reference, client)).rejects.toThrow("Provider unavailable");
      expect(methods.at(-1)).toBe(failAt);
    },
  );

  it("refuses a wrong RPC chain before any transaction request", async () => {
    const { client, methods } = fixture({ chainId: "0x1" });
    await expect(readExecutionLookup(reference, client)).rejects.toThrow(
      "RPC chain does not match",
    );
    expect(methods).toEqual(["eth_chainId"]);
  });

  it.each([
    { transaction: { hash: otherHash } },
    { receipt: { transactionHash: otherHash } },
    { receipt: { blockNumber: "0x7c" } },
    { receipt: { blockHash: otherHash } },
    { block: { number: "0x7c" } },
    { block: { hash: otherHash } },
  ])("does not turn inconsistent/reorganized evidence into a mined result: %j", async (options) => {
    const { client } = fixture(options);
    expect(await readExecutionLookup(reference, client)).toEqual({
      ...reference,
      status: "unverified",
      reason: "inconsistent_receipt",
    });
  });

  it("reports a disappeared canonical block as inconsistent evidence rather than a failed Safe", async () => {
    const { client } = fixture({ missingBlock: true });
    expect(await readExecutionLookup(reference, client)).toEqual({
      ...reference,
      status: "unverified",
      reason: "inconsistent_receipt",
    });
  });

  it.each([{ transactionHash: otherHash }, { blockNumber: "0x7c" }, { blockHash: otherHash }])(
    "refuses a matching event whose RPC inclusion metadata contradicts its receipt: %j",
    async (changes) => {
      const { client } = fixture({ receipt: { logs: [outcomeLog(changes)] } });
      expect(await readExecutionLookup(reference, client)).toEqual({
        ...reference,
        status: "unverified",
        reason: "inconsistent_receipt",
      });
    },
  );

  it("preserves foreign recipient/sender/calldata and reverted receipts for independent comparison", async () => {
    const { client } = fixture({
      transaction: { to: foreign, from: foreign, input: "0xDEADBEEF", value: "0x7" },
      receipt: { status: "0x0", logs: [] },
    });
    expect(await readExecutionLookup(reference, client)).toMatchObject({
      safe,
      status: "mined",
      transaction: { to: foreign, from: foreign, input: "0xdeadbeef", value: "7" },
      receipt: { status: "reverted", logs: [] },
    });
  });

  it("keeps duplicates, removed events and malformed bounded event shapes, filtering only Safe/outcome topics", async () => {
    const kept = [
      outcomeLog(),
      outcomeLog(),
      outcomeLog({ removed: true }),
      outcomeLog({ topics: [failureTopic], data: "0x1234" }),
      outcomeLog({
        topics: [successTopic.toUpperCase().replace("0X", "0x"), hash],
        data: "0xABCD",
      }),
    ];
    const { client } = fixture({
      receipt: {
        logs: [outcomeLog({ address: foreign }), outcomeLog({ topics: [otherHash] }), ...kept],
      },
    });
    const result = await readExecutionLookup(reference, client);
    expect(result.status).toBe("mined");
    if (result.status !== "mined") throw new Error("Expected evidence projection");
    expect(result.receipt.logs).toHaveLength(5);
    expect(result.receipt.logs[2]?.removed).toBe(true);
    expect(result.receipt.logs[3]).toMatchObject({ topics: [failureTopic], data: "0x1234" });
    expect(result.receipt.logs[4]).toMatchObject({ topics: [successTopic, hash], data: "0xabcd" });
  });

  it.each([
    { logs: Array.from({ length: 65 }, () => outcomeLog()) },
    { logs: [outcomeLog({ data: `0x${"ff".repeat(65)}` })] },
    { logs: [outcomeLog({ topics: [successTopic, hash, hash, hash, hash] })] },
  ])("refuses oversized evidence instead of truncating it", async ({ logs }) => {
    const { client } = fixture({ receipt: { logs } });
    expect(await readExecutionLookup(reference, client)).toEqual({
      ...reference,
      status: "unverified",
      reason: "evidence_limit",
    });
  });

  it("accepts all 64 bounded matching logs", async () => {
    const { client } = fixture({
      receipt: { logs: Array.from({ length: 64 }, () => outcomeLog()) },
    });
    const result = await readExecutionLookup(reference, client);
    if (result.status !== "mined") throw new Error("Expected bounded evidence");
    expect(result.receipt.logs).toHaveLength(64);
  });

  it("accepts the exact calldata bound, a contract-creation recipient and absent optional gas price", async () => {
    const input = `0x${"ff".repeat(MAX_EXECUTION_DATA_BYTES)}`;
    const { client } = fixture({
      transaction: { input, to: null, gasPrice: undefined },
      receipt: { logs: [] },
    });
    const result = await readExecutionLookup(reference, client);
    if (result.status !== "mined") throw new Error("Expected complete bounded projection");
    expect(result.transaction.input).toBe(input);
    expect(result.transaction.to).toBeNull();
    expect(result.transaction).not.toHaveProperty("gasPrice");
    expect(result.receipt.logs).toEqual([]);
  });

  it("refuses oversized transaction calldata before issuing a receipt read", async () => {
    const { client, methods } = fixture({
      transaction: { input: `0x${"ff".repeat(MAX_EXECUTION_DATA_BYTES + 1)}` },
    });
    expect(await readExecutionLookup(reference, client)).toEqual({
      ...reference,
      status: "unverified",
      reason: "evidence_limit",
    });
    expect(methods).toEqual(["eth_chainId", "eth_getTransactionByHash"]);
  });

  it.each(minedMethods)("stops queued work if aborted during %s", async (phase) => {
    const control = new AbortController();
    const { client, methods } = fixture({
      onMethod: (method) => {
        if (method === phase) control.abort();
      },
    });
    await expect(readExecutionLookup(reference, client, control.signal)).rejects.toThrow();
    expect(methods.at(-1)).toBe(phase);
  });

  it("does not start RPC work when already cancelled", async () => {
    const control = new AbortController();
    control.abort();
    const { client, methods } = fixture();
    await expect(readExecutionLookup(reference, client, control.signal)).rejects.toThrow();
    expect(methods).toEqual([]);
  });
});
