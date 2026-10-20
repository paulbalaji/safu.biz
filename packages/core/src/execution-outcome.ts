import {
  BlockNotFoundError,
  toEventSelector,
  TransactionNotFoundError,
  TransactionReceiptNotFoundError,
  type PublicClient,
} from "viem";
import {
  executionLookupResponseSchema,
  executionReferenceSchema,
  MAX_EXECUTION_DATA_BYTES,
  type ExecutionLookupResponse,
  type ExecutionReference,
} from "./browser-execution.js";
import { SafeReadError } from "./rpc.js";

export type ExecutionReadClient = Pick<
  PublicClient,
  "getChainId" | "getTransaction" | "getTransactionReceipt" | "getBlock"
>;

const outcomeTopics = new Set<string>([
  toEventSelector("ExecutionSuccess(bytes32,uint256)"),
  toEventSelector("ExecutionFailure(bytes32,uint256)"),
]);

/** Read RPC evidence only. The consumer must compare its captured submission context. */
export async function readExecutionLookup(
  input: ExecutionReference,
  client: ExecutionReadClient,
  signal?: AbortSignal,
): Promise<ExecutionLookupResponse> {
  const reference = executionReferenceSchema.parse(input);
  const unverified = (reason: "inconsistent_receipt" | "evidence_limit") =>
    executionLookupResponseSchema.parse({ ...reference, status: "unverified", reason });
  const pending = () => executionLookupResponseSchema.parse({ ...reference, status: "pending" });
  signal?.throwIfAborted();
  const chainId = await client.getChainId();
  signal?.throwIfAborted();
  if (chainId !== reference.chainId)
    throw new SafeReadError("chain_mismatch", "RPC chain does not match the requested chain");

  let transaction;
  try {
    transaction = await client.getTransaction({ hash: reference.transactionHash });
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof TransactionNotFoundError) return pending();
    throw error;
  }
  signal?.throwIfAborted();
  if (transaction.hash.toLowerCase() !== reference.transactionHash)
    return unverified("inconsistent_receipt");
  if (transaction.blockNumber === null || transaction.blockHash === null) return pending();
  if (transaction.input.length > 2 + MAX_EXECUTION_DATA_BYTES * 2)
    return unverified("evidence_limit");

  let receipt;
  try {
    receipt = await client.getTransactionReceipt({ hash: reference.transactionHash });
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof TransactionReceiptNotFoundError) return pending();
    throw error;
  }
  signal?.throwIfAborted();
  if (
    receipt.transactionHash.toLowerCase() !== reference.transactionHash ||
    receipt.blockNumber !== transaction.blockNumber ||
    receipt.blockHash.toLowerCase() !== transaction.blockHash.toLowerCase()
  )
    return unverified("inconsistent_receipt");

  let block;
  try {
    block = await client.getBlock({ blockNumber: receipt.blockNumber });
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof BlockNotFoundError) return unverified("inconsistent_receipt");
    throw error;
  }
  signal?.throwIfAborted();
  if (
    block.number !== receipt.blockNumber ||
    block.hash?.toLowerCase() !== receipt.blockHash.toLowerCase()
  )
    return unverified("inconsistent_receipt");

  const logs = [];
  for (const log of receipt.logs) {
    signal?.throwIfAborted();
    const topic = log.topics[0];
    if (
      log.address.toLowerCase() !== reference.safe.toLowerCase() ||
      !topic ||
      !outcomeTopics.has(topic.toLowerCase())
    )
      continue;
    if (
      log.transactionHash?.toLowerCase() !== reference.transactionHash ||
      log.blockNumber !== receipt.blockNumber ||
      log.blockHash?.toLowerCase() !== receipt.blockHash.toLowerCase()
    )
      return unverified("inconsistent_receipt");
    if (logs.length >= 64 || log.topics.length > 4 || log.data.length > 130)
      return unverified("evidence_limit");
    logs.push({
      address: log.address,
      data: log.data,
      topics: log.topics,
      ...(log.removed === undefined ? {} : { removed: log.removed }),
    });
  }
  return executionLookupResponseSchema.parse({
    ...reference,
    status: "mined",
    transaction: {
      hash: transaction.hash,
      from: transaction.from,
      to: transaction.to,
      value: transaction.value.toString(),
      input: transaction.input,
      gas: transaction.gas.toString(),
      ...(transaction.gasPrice === undefined ? {} : { gasPrice: transaction.gasPrice.toString() }),
      blockNumber: transaction.blockNumber.toString(),
      blockHash: transaction.blockHash,
    },
    receipt: {
      transactionHash: receipt.transactionHash,
      status: receipt.status,
      blockNumber: receipt.blockNumber.toString(),
      blockHash: receipt.blockHash,
      logs,
    },
  });
}
