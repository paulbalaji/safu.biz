import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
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
  EXECUTION_DETAIL_ENTRY_TRACER,
  readOwnedVerifiedExecutedTransaction,
  UnsupportedSafeRuntimeError,
  type SafeProposal,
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

function rawTrace(subject: SafeProposal = proposal) {
  return {
    kind: "safu.mined-entry-context.v1",
    faulted: false,
    collectorFault: false,
    error: null,
    blockHash,
    txHash: transactionHash,
    txIndex: 1,
    blockNumber: 7,
    from: executor.toLowerCase(),
    to: safe.toLowerCase(),
    input: subject === proposal ? input : encodeExecuteTransaction(subject, packed),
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
type OutcomeFixture =
  | "included"
  | "inner-failure"
  | "missing"
  | "ambiguous"
  | "wrong-hash"
  | "removed";
type Options = {
  legacyEvents?: boolean;
  proposal?: SafeProposal;
  outcome?: OutcomeFixture;
  freshOutcome?: OutcomeFixture;
  receiptStatus?: "0x0" | "0x1";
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
  let headerReads = 0,
    receiptReads = 0;
  const subject = options.proposal ?? proposal;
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
    input: subject === proposal ? input : encodeExecuteTransaction(subject, packed),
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
    topics: options.legacyEvents
      ? [toEventSelector("ExecutionSuccess(bytes32,uint256)")]
      : [toEventSelector("ExecutionSuccess(bytes32,uint256)"), subject.safeTxHash],
    data: options.legacyEvents
      ? subject.safeTxHash + numberToHex(0, { size: 32 }).slice(2)
      : numberToHex(0, { size: 32 }),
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
    status: options.receiptStatus ?? "0x1",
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
          if (method === "eth_getTransactionReceipt") {
            receiptReads += 1;
            const outcome =
              receiptReads === 1
                ? (options.outcome ?? "included")
                : (options.freshOutcome ?? options.outcome ?? "included");
            const failure = {
              ...log,
              topics: options.legacyEvents
                ? [toEventSelector("ExecutionFailure(bytes32,uint256)")]
                : [toEventSelector("ExecutionFailure(bytes32,uint256)"), subject.safeTxHash],
            };
            const logs =
              outcome === "missing"
                ? []
                : outcome === "ambiguous"
                  ? [log, failure]
                  : outcome === "wrong-hash"
                    ? [
                        options.legacyEvents
                          ? {
                              ...failure,
                              data: alternateHash + numberToHex(0, { size: 32 }).slice(2),
                            }
                          : { ...failure, topics: [failure.topics[0], alternateHash] },
                      ]
                    : outcome === "removed"
                      ? [{ ...failure, removed: true }]
                      : outcome === "inner-failure"
                        ? [failure]
                        : [log];
            return { ...receipt, logs };
          }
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
      return options.trace ? options.trace(rawTrace(subject)) : rawTrace(subject);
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
    expect(result.isSuccessful).toBe(true);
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

  it("returns executed inner failure only after the same fresh canonical outcome", async () => {
    const subject = createProposal({
      chainId: proposal.chainId,
      safe: proposal.safe,
      transaction: { ...proposal.transaction, safeTxGas: "100000" },
    });
    const { client, calls } = fixture({
      proposal: subject,
      outcome: "inner-failure",
      trace: (value) => ({ ...value, faulted: true }),
    });
    const result = await readOwnedVerifiedExecutedTransaction(
      subject,
      transactionHash,
      client,
      new AbortController().signal,
    );
    expect(result.isSuccessful).toBe(false);
    expect(result.proposal).toEqual(subject);
    expect(result.historicalThreshold).toBe(1);
    expect(calls).toHaveLength(9);
    expect(calls.filter((method) => method === "debug_traceTransaction")).toHaveLength(1);
    expect(calls.filter((method) => method === "eth_getTransactionReceipt")).toHaveLength(2);
  });
  it.each<Options>([
    { outcome: "missing" },
    { outcome: "ambiguous" },
    { outcome: "wrong-hash" },
    { outcome: "removed" },
    { outcome: "inner-failure", freshOutcome: "included" },
    { outcome: "included", freshOutcome: "inner-failure" },
  ])("refuses unavailable or disagreeing Safe outcomes (%j)", async (options) => {
    const { client } = fixture(options);
    await expect(
      readOwnedVerifiedExecutedTransaction(
        proposal,
        transactionHash,
        client,
        new AbortController().signal,
      ),
    ).rejects.toBeInstanceOf(ExecutionEvidenceUnavailable);
  });

  it.each([
    (value: ReturnType<typeof rawTrace>) => ({ ...value, faulted: true, collectorFault: true }),
    (value: ReturnType<typeof rawTrace>) => ({ ...value, faulted: true, entry: null }),
    (value: ReturnType<typeof rawTrace>) => ({ ...value, faulted: true, thresholdRead: null }),
  ])("never waives failed or incomplete witness collection for inner failure", async (trace) => {
    const { client } = fixture({ outcome: "inner-failure", trace });
    await expect(
      readOwnedVerifiedExecutedTransaction(
        proposal,
        transactionHash,
        client,
        new AbortController().signal,
      ),
    ).rejects.toBeInstanceOf(ExecutionEvidenceUnavailable);
  });
  it("keeps actual fixed-tracer witness and step-cap failures separate from EVM faults", () => {
    const method = z.custom<(log?: unknown, db?: unknown) => void>(
      (value) => typeof value === "function",
    );
    const schema = z
      .object({
        steps: z.number(),
        faulted: z.boolean(),
        collectorFault: z.boolean(),
        entry: z.unknown(),
        thresholdRead: z.unknown(),
        fault: method,
        step: method,
      })
      .passthrough();
    const make = () =>
      schema.parse(
        runInNewContext("(" + EXECUTION_DETAIL_ENTRY_TRACER + ")", {}, { timeout: 1000 }),
      );
    const evm = make();
    evm.fault();
    expect({ faulted: evm.faulted, collectorFault: evm.collectorFault }).toEqual({
      faulted: true,
      collectorFault: false,
    });
    const witness = make();
    expect(() =>
      witness.step(
        {
          contract: {
            getAddress: () => {
              throw new Error("controlled-witness");
            },
          },
        },
        {},
      ),
    ).toThrow("controlled-witness");
    expect({ faulted: witness.faulted, collectorFault: witness.collectorFault }).toEqual({
      faulted: false,
      collectorFault: true,
    });
    const capped = make();
    capped.steps = 50000;
    expect(() => capped.step({}, {})).toThrow("context-step-limit");
    expect({ faulted: capped.faulted, collectorFault: capped.collectorFault }).toEqual({
      faulted: false,
      collectorFault: true,
    });
  });
  it("still refuses a faulted trace for a reported successful Safe outcome", async () => {
    const { client } = fixture({ trace: (value) => ({ ...value, faulted: true }) });
    await expect(
      readOwnedVerifiedExecutedTransaction(
        proposal,
        transactionHash,
        client,
        new AbortController().signal,
      ),
    ).rejects.toBeInstanceOf(ExecutionEvidenceUnavailable);
  });
  it("does not relax entry-runtime attestation for an inner failure", async () => {
    const { client } = fixture({
      outcome: "inner-failure",
      trace: (value) => ({
        ...value,
        faulted: true,
        entry: { ...value.entry, singletonCode: "0x" + "00".repeat(110) },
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
  it("refuses an outer trace error even with a matching Safe failure log", async () => {
    const { client } = fixture({
      outcome: "inner-failure",
      trace: (value) => ({ ...value, error: "execution reverted", faulted: true }),
    });
    await expect(
      readOwnedVerifiedExecutedTransaction(
        proposal,
        transactionHash,
        client,
        new AbortController().signal,
      ),
    ).rejects.toBeInstanceOf(ExecutionEvidenceUnavailable);
  });
  it("does not turn an outer revert into executed inner failure", async () => {
    const { client, calls } = fixture({ outcome: "inner-failure", receiptStatus: "0x0" });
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

// New profile vectors are pinned released artifacts. These controlled packets do
// not stand in for the separately selected Geth/Worker/API Kit owned campaign.
function official130Runtime(name: "GnosisSafe" | "GnosisSafeL2" | "GnosisSafeProxy") {
  const vector = provenance.runtimes.find((r) => r.version === "1.3.0" && r.contract === name);
  if (!vector) throw new Error("Missing official1.3 runtime provenance");
  const artifactBytes = readFileSync(
    new URL(`../../../contracts/artifacts/safe-1.3.0/${name}.json`, import.meta.url),
  );
  if (createHash("sha256").update(artifactBytes).digest("hex") !== vector.artifactSha256)
    throw new Error("Changed official1.3 artifact");
  const code = z
    .object({ deployedBytecode: hex })
    .parse(JSON.parse(artifactBytes.toString())).deployedBytecode;
  if (keccak256(code) !== vector.runtimeCodeHash) throw new Error("Changed official1.3 runtime");
  return code;
}
function l2Trace(value: ReturnType<typeof rawTrace>, base = false) {
  return {
    ...value,
    entry: {
      ...value.entry,
      safeCode: official130Runtime("GnosisSafeProxy"),
      singletonCode: official130Runtime(base ? "GnosisSafe" : "GnosisSafeL2"),
    },
  };
}
describe("explicit owned SafeL2 1.3 entry profile", () => {
  it.each(["included", "inner-failure"] as const)(
    "decodes legacy %s with exact released runtime and nine reads",
    async (outcome) => {
      const subject =
        outcome === "inner-failure"
          ? createProposal({
              chainId: proposal.chainId,
              safe: proposal.safe,
              transaction: { ...proposal.transaction, safeTxGas: "100000" },
            })
          : proposal;
      const { client, calls } = fixture({
        proposal: subject,
        legacyEvents: true,
        outcome,
        trace: (value) => ({ ...l2Trace(value), faulted: outcome === "inner-failure" }),
      });
      const result = await readOwnedVerifiedExecutedTransaction(
        subject,
        transactionHash,
        client,
        new AbortController().signal,
        "safe-l2-1.3.0",
      );
      expect(result.isSuccessful).toBe(outcome === "included");
      expect(result.historicalThreshold).toBe(1);
      expect(result.proposal).toEqual(subject);
      expect(calls).toHaveLength(9);
      expect(calls.filter((m) => m === "debug_traceTransaction")).toHaveLength(1);
      expect(calls.filter((m) => m === "eth_getTransactionReceipt")).toHaveLength(2);
    },
  );
  it("does not auto-select1.3 from recognized bytes under the original1.5 profile", async () => {
    const { client } = fixture({ legacyEvents: true, trace: l2Trace });
    await expect(
      readOwnedVerifiedExecutedTransaction(
        proposal,
        transactionHash,
        client,
        new AbortController().signal,
      ),
    ).rejects.toBeInstanceOf(UnsupportedSafeRuntimeError);
  });
  it("does not accept1.5 bytes under the explicit1.3 profile", async () => {
    const { client } = fixture();
    await expect(
      readOwnedVerifiedExecutedTransaction(
        proposal,
        transactionHash,
        client,
        new AbortController().signal,
        "safe-l2-1.3.0",
      ),
    ).rejects.toBeInstanceOf(UnsupportedSafeRuntimeError);
  });
  it("refuses official base1.3 in the L2-only profile", async () => {
    const { client } = fixture({ legacyEvents: true, trace: (value) => l2Trace(value, true) });
    await expect(
      readOwnedVerifiedExecutedTransaction(
        proposal,
        transactionHash,
        client,
        new AbortController().signal,
        "safe-l2-1.3.0",
      ),
    ).rejects.toBeInstanceOf(ExecutionEvidenceUnavailable);
  });
  it.each<Options>([
    { legacyEvents: false },
    { outcome: "wrong-hash" },
    { outcome: "ambiguous" },
    { outcome: "missing" },
    { outcome: "removed" },
    { outcome: "inner-failure", freshOutcome: "included" },
    { finalHeaderHash: alternateHash },
    { trace: (value) => ({ ...l2Trace(value), collectorFault: true, faulted: true }) },
    { trace: (value) => ({ ...l2Trace(value), thresholdRead: null }) },
    {
      trace: (value) => ({
        ...l2Trace(value),
        entry: { ...l2Trace(value).entry, singletonCode: "0x" + "00".repeat(113) },
      }),
    },
  ])(
    "retains ABI, exact outcome, complete witness and canonical refusals (%j)",
    async (options) => {
      const { client } = fixture({ legacyEvents: true, trace: l2Trace, ...options });
      await expect(
        readOwnedVerifiedExecutedTransaction(
          proposal,
          transactionHash,
          client,
          new AbortController().signal,
          "safe-l2-1.3.0",
        ),
      ).rejects.toThrow();
    },
  );
});
