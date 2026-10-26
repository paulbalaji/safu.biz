import { z } from "zod";
import {
  decodeFunctionData,
  getAddress,
  BlockNotFoundError,
  TransactionReceiptNotFoundError,
  type Hex,
  type PublicClient,
} from "viem";
import {
  parseProposal,
  safeAbi,
  encodeExecuteTransaction,
  safeStateSchema,
  safeTransactionSchema,
  proposalSchema,
  type SafeProposal,
} from "./index.js";
import { readExecutionLookup, type ExecutionReadClient } from "./execution-outcome.js";
import { SafeReadError } from "./rpc.js";
import { executionReferenceSchema } from "./browser-execution.js";
import { readSafeExecutionOutcome } from "./execution.js";
import { attestSafeRuntime } from "./attestation.js";

/** Explicit owned-only first profile. This is not remote provider capability attestation. */
export const OWNED_EXECUTION_DETAIL_PROFILE = Object.freeze({
  chainId: 1337,
  maxHead: 64n,
  blockTransactions: 5,
  prefixTransactions: 2,
  transactionGas: 500000n,
  outerBytes: 4096,
  rpcCalls: 9,
  traceCalls: 1,
});
const integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const hash = z.custom<Hex>((v) => typeof v === "string" && /^0x[0-9a-fA-F]{64}$/.test(v));
const data = z.custom<Hex>((v) => typeof v === "string" && /^0x(?:[0-9a-fA-F]{2})*$/.test(v));
const address = z.lazy(() => safeStateSchema.shape.safe);
const traceSchema = z.strictObject({
  kind: z.literal("safu.mined-entry-context.v1"),
  faulted: z.boolean(),
  collectorFault: z.literal(false),
  error: z.null(),
  blockHash: hash,
  txHash: hash,
  txIndex: integer.max(2),
  blockNumber: integer.positive(),
  from: address,
  to: address,
  input: data.refine((v) => v.length <= 8194),
  value: z.literal("0"),
  entry: z.strictObject({
    safe: address,
    safeCode: data.refine((v) => v.length > 2 && v.length <= 344),
    slot0: hash,
    singleton: address,
    singletonCode: data.refine((v) => v.length > 2 && v.length <= 49154),
    threshold: hash,
    nonce: hash,
  }),
  thresholdRead: z.strictObject({ value: hash, depth: z.literal(2) }),
});
export const nativeExecutedTransactionDetailSchema = z.lazy(() =>
  z.strictObject({
    safe: address,
    ...safeTransactionSchema.shape,
    safeTxHash: proposalSchema.shape.safeTxHash,
    executionDate: z.string().datetime(),
    submissionDate: z.string().datetime(),
    modified: z.string().datetime(),
    blockNumber: integer.positive(),
    transactionHash: hash,
    executor: address,
    proposer: z.null(),
    proposedByDelegate: z.null(),
    isExecuted: z.literal(true),
    isSuccessful: z.boolean(),
    ethGasPrice: z
      .string()
      .regex(/^(0|[1-9][0-9]*)$/)
      .nullable(),
    maxFeePerGas: z.null(),
    maxPriorityFeePerGas: z.null(),
    gasUsed: z.null(),
    fee: z.null(),
    origin: z.literal(""),
    confirmationsRequired: integer.positive().max(256),
    trusted: z.literal(false),
    signatures: z.null(),
  }),
);
export const EXECUTION_DETAIL_ENTRY_TRACER = String.raw`{
 steps:0, entry:null, thresholdRead:null, faulted:false, collectorFault:false,
 fault:function(){this.faulted=true;},
 step:function(log,db){try{
  if(++this.steps>50000)throw new Error("context-step-limit");
  if(this.entry===null){
   var safe=log.contract.getAddress(),s0=toHex(db.getState(safe,toWord("0x00")));
   var singleton=toAddress("0x"+s0.slice(-40));
   this.entry={safe:toHex(safe),safeCode:toHex(db.getCode(safe)),slot0:s0,
    singleton:toHex(singleton),singletonCode:toHex(db.getCode(singleton)),
    threshold:toHex(db.getState(safe,toWord("0x04"))),nonce:toHex(db.getState(safe,toWord("0x05")))};
  }
  if(this.thresholdRead===null&&log.op.toString()==="SLOAD"&&
     toHex(log.contract.getAddress())===this.entry.safe&&log.stack.peek(0).toString(10)==="4"){
   this.thresholdRead={value:toHex(db.getState(log.contract.getAddress(),toWord("0x04"))),depth:log.getDepth()};
  }
  }catch(error){this.collectorFault=true;throw error;}
 },
 result:function(ctx){
  return {kind:"safu.mined-entry-context.v1",faulted:this.faulted,collectorFault:this.collectorFault,
   blockHash:typeof ctx.blockHash==="undefined"?null:toHex(ctx.blockHash),
   txHash:typeof ctx.txHash==="undefined"?null:toHex(ctx.txHash),
   txIndex:typeof ctx.txIndex==="number"?ctx.txIndex:null,
   blockNumber:typeof ctx.block==="number"?ctx.block:null,
   from:toHex(ctx.from),to:toHex(ctx.to),input:toHex(ctx.input),value:ctx.value.toString(10),
   error:typeof ctx.error==="string"?ctx.error:null,entry:this.entry,thresholdRead:this.thresholdRead};
 }
}`;
export type OwnedExecutionDetailClient = ExecutionReadClient &
  Pick<PublicClient, "getBlockNumber"> & {
    traceTransaction(hash: Hex, signal: AbortSignal): Promise<unknown>;
  };
export type VerifiedExecutedTransaction = {
  proposal: SafeProposal;
  transactionHash: Hex;
  executor: Hex;
  blockHash: Hex;
  blockNumber: number;
  blockTimestamp: string;
  historicalThreshold: number;
  isSuccessful: boolean;
  ethGasPrice: string | null;
};
export class ExecutionEvidenceUnavailable extends Error {
  constructor() {
    super("Execution evidence is unavailable.");
    this.name = "ExecutionEvidenceUnavailable";
  }
}
function requireFact(value: unknown): asserts value {
  if (!value) throw new ExecutionEvidenceUnavailable();
}
// Only pure local evidence decoding/validation is normalized here. This helper
// never surrounds a transport await or an abort check.
function evidence<T>(read: () => T): T {
  try {
    return read();
  } catch {
    throw new ExecutionEvidenceUnavailable();
  }
}
async function evidenceRead<T>(read: () => Promise<T>, signal: AbortSignal): Promise<T> {
  try {
    const value = await read();
    signal.throwIfAborted();
    return value;
  } catch (error) {
    signal.throwIfAborted();
    if (
      error instanceof z.ZodError ||
      error instanceof BlockNotFoundError ||
      error instanceof TransactionReceiptNotFoundError ||
      (error instanceof SafeReadError && error.code === "chain_mismatch")
    )
      throw new ExecutionEvidenceUnavailable();
    throw error;
  }
}

/** Execution is proven true; success or inner failure comes only from matching canonical outcomes.
 * Never returns pending/unexecuted, current quorum, finality, or cached execution truth. */
export async function readOwnedVerifiedExecutedTransaction(
  input: SafeProposal,
  transactionHashInput: Hex,
  client: OwnedExecutionDetailClient,
  signal: AbortSignal,
  runtimeProfile: "safe-1.5.0" | "safe-l2-1.3.0" = "safe-1.5.0",
): Promise<VerifiedExecutedTransaction> {
  const proposal = parseProposal(input),
    p = OWNED_EXECUTION_DETAIL_PROFILE;
  requireFact(runtimeProfile === "safe-1.5.0" || runtimeProfile === "safe-l2-1.3.0");
  const expectedVersion = runtimeProfile === "safe-l2-1.3.0" ? "1.3.0" : "1.5.0";
  const { transactionHash } = executionReferenceSchema.parse({
    chainId: proposal.chainId,
    safe: proposal.safe,
    transactionHash: transactionHashInput,
  });
  requireFact(proposal.chainId === p.chainId);
  signal.throwIfAborted();
  const lookup = await evidenceRead(
    () =>
      readExecutionLookup(
        { chainId: proposal.chainId, safe: proposal.safe, transactionHash },
        client,
        signal,
      ),
    signal,
  );
  requireFact(lookup.status === "mined");
  requireFact(lookup.receipt.status === "success");
  requireFact(
    lookup.transaction.hash === transactionHash &&
      lookup.transaction.to === proposal.safe &&
      lookup.transaction.value === "0",
  );
  requireFact(lookup.transaction.input.length <= 2 + p.outerBytes * 2);
  const decoded = evidence(() =>
    decodeFunctionData({ abi: safeAbi, data: lookup.transaction.input }),
  );
  requireFact(decoded.functionName === "execTransaction");
  const canonicalInput = evidence(() => encodeExecuteTransaction(proposal, decoded.args[9]));
  requireFact(canonicalInput === lookup.transaction.input);
  signal.throwIfAborted();
  const head = await client.getBlockNumber();
  requireFact(head <= p.maxHead);
  signal.throwIfAborted();
  const block = await evidenceRead(
    () => client.getBlock({ blockHash: lookup.transaction.blockHash, includeTransactions: true }),
    signal,
  );
  requireFact(
    block.hash === lookup.transaction.blockHash &&
      block.number === BigInt(lookup.transaction.blockNumber) &&
      block.number > 0n &&
      block.number <= head &&
      block.number <= BigInt(Number.MAX_SAFE_INTEGER),
  );
  requireFact(block.transactions.length > 0 && block.transactions.length <= p.blockTransactions);
  const index = block.transactions.findIndex((t) => t.hash === transactionHash);
  requireFact(index >= 0 && index <= p.prefixTransactions);
  for (const t of block.transactions)
    requireFact(t.gas <= p.transactionGas && t.input.length <= 2 + p.outerBytes * 2);
  const selected = block.transactions[index];
  requireFact(selected);
  requireFact(selected.to);
  const selectedTo = selected.to;
  requireFact(
    selected.hash === transactionHash &&
      evidence(() => getAddress(selectedTo)) === proposal.safe &&
      selected.value === 0n &&
      selected.input === lookup.transaction.input &&
      evidence(() => getAddress(selected.from)) === lookup.transaction.from,
  );
  signal.throwIfAborted();
  const rawTrace = await client.traceTransaction(transactionHash, signal);
  signal.throwIfAborted();
  const value = evidence(() => traceSchema.parse(rawTrace));
  requireFact(
    value.blockHash === block.hash &&
      value.txHash === transactionHash &&
      value.txIndex === index &&
      value.blockNumber === Number(block.number),
  );
  requireFact(
    value.from === lookup.transaction.from &&
      value.to === proposal.safe &&
      value.input === lookup.transaction.input &&
      value.entry.safe === proposal.safe,
  );
  requireFact(getAddress("0x" + value.entry.slot0.slice(-40)) === value.entry.singleton);
  requireFact(BigInt(value.entry.nonce) === BigInt(proposal.transaction.nonce));
  requireFact(value.thresholdRead.value === value.entry.threshold);
  const threshold = BigInt(value.entry.threshold);
  requireFact(threshold > 0n && threshold <= 256n);
  const attestation = await attestSafeRuntime({
    safe: proposal.safe,
    expectedVersion,
    blockNumber: block.number,
    signal,
    client: {
      getCode: async (parameters) => {
        requireFact(parameters.blockNumber === block.number);
        const target = getAddress(parameters.address);
        if (target === proposal.safe) return value.entry.safeCode;
        if (target === value.entry.singleton) return value.entry.singletonCode;
        throw new Error("execution_evidence_unavailable");
      },
      getStorageAt: async (parameters) => {
        requireFact(
          parameters.blockNumber === block.number &&
            getAddress(parameters.address) === proposal.safe &&
            parameters.slot === "0x0",
        );
        return value.entry.slot0;
      },
    },
  });
  requireFact(runtimeProfile !== "safe-l2-1.3.0" || attestation.variant === "SafeL2");
  const lookupReceipt = {
    ...lookup.receipt,
    logs: lookup.receipt.logs.map(({ removed, ...log }) =>
      removed === undefined ? log : { ...log, removed },
    ),
  };
  const outcome = evidence(() =>
    readSafeExecutionOutcome(proposal, attestation.version, lookupReceipt),
  );
  requireFact(outcome.status === "included" || outcome.status === "inner-failure");
  // A handled inner VM fault may produce Safe ExecutionFailure while the outer
  // receipt and trace context succeed. Success retains the original no-fault gate.
  requireFact(!value.faulted || outcome.status === "inner-failure");
  signal.throwIfAborted();
  const fresh = await evidenceRead(
    () => client.getTransactionReceipt({ hash: transactionHash }),
    signal,
  );
  requireFact(
    fresh.transactionHash === transactionHash &&
      fresh.blockHash === block.hash &&
      fresh.blockNumber === block.number &&
      fresh.transactionIndex === index &&
      fresh.status === "success",
  );
  const freshOutcome = evidence(() =>
    readSafeExecutionOutcome(proposal, attestation.version, fresh),
  );
  requireFact(freshOutcome.status === outcome.status);
  signal.throwIfAborted();
  const canonical = await evidenceRead(
    () => client.getBlock({ blockNumber: block.number, includeTransactions: false }),
    signal,
  );
  requireFact(
    canonical.hash === block.hash &&
      canonical.number === block.number &&
      canonical.timestamp === block.timestamp,
  );
  signal.throwIfAborted();
  return {
    proposal,
    transactionHash,
    executor: lookup.transaction.from,
    blockHash: block.hash,
    blockNumber: Number(block.number),
    blockTimestamp: block.timestamp.toString(),
    historicalThreshold: Number(threshold),
    isSuccessful: outcome.status === "included",
    ethGasPrice: lookup.transaction.gasPrice ?? null,
  };
}
