import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import {
  approvalReferencesSchema,
  encodeEoaSignaturePublication,
  eoaSignaturePublisherAbi,
  readPublishedEoaSignatures,
  recoverEoaSignaturePublication,
  recoverPublishedEoaSignatures,
} from "@safu/core/approval-publication";
import {
  inspectProposal,
  MAX_PUBLICATION_RECEIPT_LOGS,
  ownerSignatureSchema,
  parseProposal,
  publicationReferenceSchema,
  serializeProposalInspection,
  type OwnerSignature,
  type SafeProposal,
} from "@safu/core";
import { getAbiItem, toEventSelector, TransactionReceiptNotFoundError } from "viem";
import { localAccount } from "./runtime.js";
import { submittedTransactionHash } from "./errors.js";
import { localPublicationUrl, publicationClient } from "./publication-transport.js";

const MAX_FILE_BYTES = 1024 * 1024;
const MAX_RESULT_BYTES = 3 * MAX_FILE_BYTES;
const MAX_LOCAL_PUBLICATION_GAS = 16_777_216n;

/** Bound actual reads as well as stat size, including a file growing after stat. */
export async function readApprovalJson(filename: string, signal: AbortSignal): Promise<unknown> {
  signal.throwIfAborted();
  const metadata = await stat(filename);
  signal.throwIfAborted();
  if (!metadata.isFile()) throw new Error("Approval inputs must be regular JSON files");
  if (metadata.size > MAX_FILE_BYTES) throw new Error("Input file exceeds 1 MiB");
  const chunks: Uint8Array[] = [];
  let size = 0;
  const stream = createReadStream(filename, { highWaterMark: 65_536, signal });
  for await (const chunk of stream) {
    signal.throwIfAborted();
    if (!(chunk instanceof Uint8Array)) throw new Error("Could not read the approval input");
    if (chunk.byteLength > MAX_FILE_BYTES - size) throw new Error("Input file exceeds 1 MiB");
    chunks.push(chunk);
    size += chunk.byteLength;
  }
  signal.throwIfAborted();
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size));
  } catch {
    throw new Error("Input file is not valid UTF-8 encoded data");
  }
  return JSON.parse(text);
}

export function onePublishedSignature(input: unknown): OwnerSignature {
  if (!Array.isArray(input) || input.length !== 1)
    throw new Error("Expected an approval JSON array containing exactly one existing signature");
  return ownerSignatureSchema.parse(input[0]);
}

export function approvalResultJson(input: unknown): string {
  const text = `${JSON.stringify(input, (_, value: unknown) => (typeof value === "bigint" ? value.toString() : value), 2)}\n`;
  if (Buffer.byteLength(text, "utf8") > MAX_RESULT_BYTES)
    throw new Error("Approval publication result exceeds 3 MiB");
  return text;
}

export async function importPublishedApprovals(
  input: unknown,
  rpcUrl: string,
  signal: AbortSignal,
) {
  const references = approvalReferencesSchema.parse(input);
  signal.throwIfAborted();
  return readPublishedEoaSignatures(references, publicationClient(rpcUrl, signal), {
    signal,
    yield: () => setTimeout(0, undefined, { signal }),
  });
}

export async function recoverApprovalsFile(input: unknown, signal: AbortSignal) {
  signal.throwIfAborted();
  return recoverPublishedEoaSignatures(input, {
    signal,
    yield: () => setTimeout(0, undefined, { signal }),
  });
}

/** Publishes data only. The relayer signs one outer local transaction, never a Safe approval. */
export async function publishLocalApproval(
  input: SafeProposal,
  signature: OwnerSignature,
  publisherInput: string,
  rpcUrl: string,
  readPrivateKey: () => string,
  signal: AbortSignal,
) {
  const localUrl = localPublicationUrl(rpcUrl);
  const proposal = parseProposal(input);
  const requested = ownerSignatureSchema.parse(signature);
  const publisher = publicationReferenceSchema.shape.publisher.parse(publisherInput);
  if (proposal.chainId !== 31337)
    throw new Error("Local approval publication requires proposal chain ID 31337");
  const data = await encodeEoaSignaturePublication(proposal, requested);
  signal.throwIfAborted();
  const client = publicationClient(localUrl, signal);
  if ((await client.getChainId()) !== 31337)
    throw new Error("Local approval publication requires RPC chain ID 31337");
  signal.throwIfAborted();
  if (!/^anvil\//i.test(await client.request({ method: "web3_clientVersion" })))
    throw new Error("Local approval publication requires an Anvil node");
  signal.throwIfAborted();
  const before = await inspectProposal(proposal, client);
  signal.throwIfAborted();
  if (before.contractHash !== proposal.safeTxHash)
    throw new Error("The Safe hash oracle does not match this proposal");
  // No ambient key read or account construction occurs until URL/node/domain checks pass.
  const account = localAccount(readPrivateKey());
  const estimate = await client.estimateGas({
    account: account.address,
    to: publisher,
    data,
    value: 0n,
  });
  signal.throwIfAborted();
  const gas = estimate + estimate / 5n + 10_000n;
  if (estimate <= 0n || gas > MAX_LOCAL_PUBLICATION_GAS)
    throw new Error("Approval publication exceeds the local transaction gas budget");
  const gasPrice = await client.getGasPrice();
  signal.throwIfAborted();
  const nonce = await client.getTransactionCount({ address: account.address, blockTag: "pending" });
  signal.throwIfAborted();
  if (!Number.isSafeInteger(nonce) || nonce < 0) throw new Error("Invalid local relayer nonce");
  const serialized = await account.signTransaction({
    chainId: 31337,
    to: publisher,
    data,
    value: 0n,
    gas,
    gasPrice,
    nonce,
    type: "legacy",
  });
  signal.throwIfAborted();
  // Pinned viem buildRequest and HTTP both use retryCount0. No wallet action, fill,
  // nonce-manager retry or fallback can issue a second send after an ambiguous result.
  const transactionHash = submittedTransactionHash(
    await client.request(
      { method: "eth_sendRawTransaction", params: [serialized] },
      { retryCount: 0 },
    ),
  );
  process.stderr.write(`Submitted local approval publication ${transactionHash}\n`);
  signal.throwIfAborted();
  // Only an absent receipt is pending. Provider failures fail closed with the
  // accepted hash retained on stderr, and the operation's original deadline
  // cancels both the current read and the next polling delay.
  const readReceipt = async (): ReturnType<typeof client.getTransactionReceipt> => {
    signal.throwIfAborted();
    try {
      return await client.getTransactionReceipt({ hash: transactionHash });
    } catch (error) {
      if (!(error instanceof TransactionReceiptNotFoundError)) throw error;
    }
    await setTimeout(100, undefined, { signal });
    return readReceipt();
  };
  const receipt = await readReceipt();
  signal.throwIfAborted();
  if (receipt.status !== "success")
    throw new Error(
      "Approval publication reverted; inspect the accepted transaction before retrying",
    );
  if (receipt.logs.length > MAX_PUBLICATION_RECEIPT_LOGS)
    throw new Error("Publication receipt has too many logs");
  const topic = toEventSelector(
    getAbiItem({ abi: eoaSignaturePublisherAbi, name: "EoaSignaturePublishedV1" }),
  );
  const selected = receipt.logs.filter(
    (log) =>
      log.address.toLowerCase() === publisher.toLowerCase() &&
      log.topics[0]?.toLowerCase() === topic,
  );
  if (selected.length !== 1)
    throw new Error(
      "Expected exactly one approval publication event; inspect the accepted transaction before retrying",
    );
  const event = selected[0];
  if (!event) throw new Error("Missing approval publication event");
  const reference = publicationReferenceSchema.parse({
    chainId: 31337,
    publisher,
    transactionHash,
    logIndex: event.logIndex,
  });
  const block = await client.getBlock({ blockNumber: receipt.blockNumber });
  signal.throwIfAborted();
  const recovered = await recoverEoaSignaturePublication(
    { proposal, reference, receipt, block },
    { signal },
  );
  signal.throwIfAborted();
  if (recovered.owner !== requested.owner || recovered.signature !== requested.signature)
    throw new Error(
      "Publication does not contain the requested signature; inspect the accepted transaction before retrying",
    );
  const inspection = await inspectProposal(proposal, client);
  signal.throwIfAborted();
  if (inspection.contractHash !== proposal.safeTxHash)
    throw new Error("The Safe hash oracle does not match this proposal");
  const rechecked = await client.getBlock({ blockNumber: receipt.blockNumber });
  signal.throwIfAborted();
  if (
    rechecked.number !== block.number ||
    rechecked.hash?.toLowerCase() !== block.hash?.toLowerCase()
  )
    throw new Error(
      "Approval publication block changed; inspect the accepted transaction before retrying",
    );
  return {
    proposal,
    signature: { owner: recovered.owner, signature: recovered.signature },
    reference,
    inclusion: recovered.inclusion,
    evidence: recovered.evidence,
    historyStatus: "rpc-consistent",
    currentStateStatus: "observed",
    currentOwner: inspection.owners.includes(recovered.owner),
    inspection: serializeProposalInspection(inspection),
    gasUsed: receipt.gasUsed.toString(),
  };
}
