import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  createPublicClient,
  custom,
  getAddress,
  isHex,
  keccak256,
  numberToHex,
  toEventSelector,
  zeroAddress,
  type Hex,
} from "viem";
import {
  createProposal,
  encodeExecuteTransaction,
  ExecutionEvidenceUnavailable,
  readOwnedVerifiedExecutedTransaction,
  UnsupportedSafeRuntimeError,
} from "../src/index.js";

// Controlled RPC evidence tests. Actual contract execution and Geth tracing are
// qualified separately by the owned consumer, rather than inferred from mocks.
const hex = z.custom<Hex>((value) => isHex(value, { strict: true }));
const provenance = z
  .object({
    runtimes: z.array(
      z.object({
        version: z.string(),
        contract: z.string(),
        runtimeCodeHash: hex,
        artifactSha256: z.string(),
        runtime: hex.optional(),
      }),
    ),
  })
  .parse(
    JSON.parse(
      readFileSync(
        new URL("../../../docs/contracts-runtime-provenance.json", import.meta.url),
        "utf8",
      ),
    ),
  );
const proxy = provenance.runtimes.find(
  (entry) => entry.version === "1.5.0" && entry.contract === "SafeProxy",
);
const singleton = provenance.runtimes.find(
  (entry) => entry.version === "1.5.0" && entry.contract === "Safe",
);
if (!proxy?.runtime || !singleton) throw new Error("Missing official runtime provenance");
const bytes = readFileSync(
  new URL("../../../contracts/artifacts/safe-1.5.0/Safe.json", import.meta.url),
);
if (createHash("sha256").update(bytes).digest("hex") !== singleton.artifactSha256)
  throw new Error("Changed official Safe artifact");
const runtime = z
  .object({ deployedBytecode: hex })
  .parse(JSON.parse(bytes.toString())).deployedBytecode;
if (
  keccak256(runtime) !== singleton.runtimeCodeHash ||
  keccak256(proxy.runtime) !== proxy.runtimeCodeHash
)
  throw new Error("Changed official runtime vector");
const proxyCode = proxy.runtime;
const safe = getAddress("0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
const implementation = getAddress("0x2222222222222222222222222222222222222222");
const executor = getAddress("0x3333333333333333333333333333333333333333");
const recipient = getAddress("0x4444444444444444444444444444444444444444");
const blockHash = numberToHex(7, { size: 32 });
const transactionHash = numberToHex(8, { size: 32 });
const alternateHash = numberToHex(9, { size: 32 });
const proposal = createProposal({
  chainId: 1337,
  safe,
  transaction: {
    to: recipient,
    value: "1",
    data: "0x",
    operation: 0,
    nonce: "1",
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
  },
});
const packed: Hex = numberToHex(27, { size: 65 });
const input = encodeExecuteTransaction(proposal, packed);

function rawTrace() {
  return {
    kind: "safu.mined-entry-context.v1",
    faulted: false,
    error: null,
    blockHash,
    txHash: transactionHash,
    txIndex: 1,
    blockNumber: 7,
    from: executor.toLowerCase(),
    to: safe.toLowerCase(),
    input,
    value: "0",
    entry: {
      safe: safe.toLowerCase(),
      safeCode: proxyCode,
      slot0: numberToHex(BigInt(implementation), { size: 32 }),
      singleton: implementation,
      singletonCode: runtime,
      threshold: numberToHex(1, { size: 32 }),
      nonce: numberToHex(1, { size: 32 }),
    },
    thresholdRead: { value: numberToHex(1, { size: 32 }), depth: 2 },
  };
}
type Options = {
  trace?: (trace: ReturnType<typeof rawTrace>) => unknown;
  head?: bigint;
  targetIndex?: number;
  blockTransactions?: number;
  prefixGas?: bigint;
  finalHeaderHash?: Hex;
  afterTrace?: () => void;
};
function fixture(options: Options = {}) {
  const calls: string[] = [];
  let headerReads = 0;
  const targetIndex = options.targetIndex ?? 1;
  const tx = {
    hash: transactionHash,
    blockHash,
    blockNumber: "0x7",
    transactionIndex: numberToHex(targetIndex),
    from: executor.toLowerCase(),
    to: safe.toLowerCase(),
    gas: numberToHex(500000),
    gasPrice: "0x2",
    input,
    nonce: "0x1",
    value: "0x0",
    type: "0x0",
    v: "0x1b",
    r: "0x1",
    s: "0x1",
  };
  const log = {
    address: safe.toLowerCase(),
    blockHash,
    blockNumber: "0x7",
    transactionHash,
    transactionIndex: numberToHex(targetIndex),
    logIndex: "0x0",
    removed: false,
    topics: [toEventSelector("ExecutionSuccess(bytes32,uint256)"), proposal.safeTxHash],
    data: numberToHex(0, { size: 32 }),
  };
  const receipt = {
    transactionHash,
    transactionIndex: numberToHex(targetIndex),
    blockHash,
    blockNumber: "0x7",
    from: executor,
    to: safe,
    contractAddress: null,
    cumulativeGasUsed: "0x10000",
    gasUsed: "0x10000",
    effectiveGasPrice: "0x2",
    logs: [log],
    logsBloom: "0x" + "00".repeat(256),
    status: "0x1",
    type: "0x0",
  };
  const header = {
    hash: blockHash,
    number: "0x7",
    timestamp: "0x64",
    parentHash: alternateHash,
    gasLimit: "0x1c9c380",
    gasUsed: "0x20000",
    baseFeePerGas: "0x1",
    difficulty: "0x0",
    extraData: "0x",
    logsBloom: receipt.logsBloom,
    miner: zeroAddress,
    mixHash: alternateHash,
    nonce: "0x0000000000000000",
    receiptsRoot: alternateHash,
    sha3Uncles: alternateHash,
    size: "0x100",
    stateRoot: alternateHash,
    transactionsRoot: alternateHash,
    uncles: [],
  };
  const transactions = Array.from(
    { length: options.blockTransactions ?? targetIndex + 1 },
    (_, index) =>
      index === targetIndex
        ? tx
        : {
            ...tx,
            hash: numberToHex(100 + index, { size: 32 }),
            transactionIndex: numberToHex(index),
            gas: numberToHex(options.prefixGas ?? 21000n),
            to: recipient,
            input: "0x",
          },
  );
  const rpc = createPublicClient({
    cacheTime: 0,
    transport: custom(
      {
        request: async ({ method }) => {
          calls.push(method);
          if (method === "eth_chainId") return "0x539";
          if (method === "eth_getTransactionByHash") return tx;
          if (method === "eth_getTransactionReceipt") return receipt;
          if (method === "eth_blockNumber") return numberToHex(options.head ?? 10n);
          if (method === "eth_getBlockByHash") return { ...header, transactions };
          if (method === "eth_getBlockByNumber") {
            headerReads += 1;
            return {
              ...header,
              hash: headerReads > 1 ? (options.finalHeaderHash ?? blockHash) : blockHash,
              transactions: [],
            };
          }
          throw new Error("Unexpected RPC method: " + method);
        },
      },
      { retryCount: 0 },
    ),
  });
  const client = Object.assign(rpc, {
    traceTransaction: async (_hash: Hex, signal: AbortSignal) => {
      signal.throwIfAborted();
      calls.push("debug_traceTransaction");
      options.afterTrace?.();
      return options.trace ? options.trace(rawTrace()) : rawTrace();
    },
  });
  return { client, calls };
}

describe("owned transaction entry evidence", () => {
  it("loads through the public Core entry and uses entry threshold without end-state reads", async () => {
    const { client, calls } = fixture();
    const result = await readOwnedVerifiedExecutedTransaction(
      proposal,
      transactionHash,
      client,
      new AbortController().signal,
    );
    expect(result.historicalThreshold).toBe(1);
    expect(result.blockHash).toBe(blockHash);
    expect(result.proposal).toEqual(proposal);
    expect(calls).toEqual([
      "eth_chainId",
      "eth_getTransactionByHash",
      "eth_getTransactionReceipt",
      "eth_getBlockByNumber",
      "eth_blockNumber",
      "eth_getBlockByHash",
      "debug_traceTransaction",
      "eth_getTransactionReceipt",
      "eth_getBlockByNumber",
    ]);
  });
  it.each([
    (trace: ReturnType<typeof rawTrace>) => ({ ...trace, blockHash: null }),
    (trace: ReturnType<typeof rawTrace>) => ({ ...trace, txHash: alternateHash }),
    (trace: ReturnType<typeof rawTrace>) => ({ ...trace, txIndex: 0 }),
  ])("refuses unqualified mined context before final evidence reads", async (change) => {
    const { client, calls } = fixture({ trace: change });
    await expect(
      readOwnedVerifiedExecutedTransaction(
        proposal,
        transactionHash,
        client,
        new AbortController().signal,
      ),
    ).rejects.toBeInstanceOf(ExecutionEvidenceUnavailable);
    expect(calls.filter((method) => method === "eth_getTransactionReceipt")).toHaveLength(1);
  });
  it("refuses a fake singleton at entry even when the receipt claims success", async () => {
    const { client } = fixture({
      trace: (trace) => ({
        ...trace,
        entry: { ...trace.entry, singletonCode: "0x" + "00".repeat(110) },
      }),
    });
    await expect(
      readOwnedVerifiedExecutedTransaction(
        proposal,
        transactionHash,
        client,
        new AbortController().signal,
      ),
    ).rejects.toBeInstanceOf(UnsupportedSafeRuntimeError);
  });
  it("refuses a same-height replacement observed after tracing", async () => {
    const { client } = fixture({ finalHeaderHash: alternateHash });
    await expect(
      readOwnedVerifiedExecutedTransaction(
        proposal,
        transactionHash,
        client,
        new AbortController().signal,
      ),
    ).rejects.toBeInstanceOf(ExecutionEvidenceUnavailable);
  });
  it.each<Options>([
    { head: 65n },
    { targetIndex: 3 },
    { blockTransactions: 6 },
    { prefixGas: 500001n },
  ])("refuses work outside the owned profile before tracing", async (options) => {
    const { client, calls } = fixture(options);
    await expect(
      readOwnedVerifiedExecutedTransaction(
        proposal,
        transactionHash,
        client,
        new AbortController().signal,
      ),
    ).rejects.toBeInstanceOf(ExecutionEvidenceUnavailable);
    expect(calls).not.toContain("debug_traceTransaction");
  });
  it("starts no RPC after an abort delivered with the trace result", async () => {
    const controller = new AbortController();
    const { client, calls } = fixture({ afterTrace: () => controller.abort() });
    await expect(
      readOwnedVerifiedExecutedTransaction(proposal, transactionHash, client, controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(calls.at(-1)).toBe("debug_traceTransaction");
    expect(calls.filter((method) => method === "eth_getTransactionReceipt")).toHaveLength(1);
  });
});
