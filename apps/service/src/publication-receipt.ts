import {
  decodeFunctionData,
  keccak256,
  TransactionReceiptNotFoundError,
  toEventSelector,
  zeroAddress,
  type Hex,
} from "viem";
import { z } from "zod";
import {
  MAX_CALLDATA_BYTES,
  MAX_PUBLICATION_RECEIPT_LOGS,
  encodeProposalPublication,
  proposalSchema,
  publicationReferenceSchema,
  recoverProposalPublication,
  safeTransactionSchema,
} from "@safu/core";
import {
  encodeEoaSignaturePublication,
  eoaSignaturePublisherAbi,
  recoverEoaSignaturePublication,
} from "@safu/core/approval-publication";
import {
  attestPublisherDeployment,
  publisherDeploymentSchema,
  type PublisherDeployment,
} from "@safu/core/publication-coordination";
import type { PublicationBackendClient } from "./publication-client.js";
import { checkPublicationAnchor, type PublicationReadOptions } from "./publication-recovery.js";

export const publicationReceiptRequestSchema = z.strictObject({
  kind: z.enum(["proposal", "approval"]),
  proposal: proposalSchema,
  payer: safeTransactionSchema.shape.to.refine((address) => address !== zeroAddress),
  transactionHash: publicationReferenceSchema.shape.transactionHash,
  calldataHash: publicationReferenceSchema.shape.transactionHash,
});
export type PublicationReceiptRequest = z.infer<typeof publicationReceiptRequestSchema>;
const proposalTopic = toEventSelector("ProposalPublished(address,bytes32,bytes32,bytes)");
const approvalTopic = toEventSelector("EoaSignaturePublishedV1(address,bytes32,address,bytes)");
const MAX_INPUT_BYTES = MAX_CALLDATA_BYTES + 1024;

async function canonicalInput(request: PublicationReceiptRequest, data: Hex) {
  if (request.kind === "proposal") return encodeProposalPublication(request.proposal);
  const decoded = decodeFunctionData({ abi: eoaSignaturePublisherAbi, data });
  const [safe, safeTxHash, owner, signature] = decoded.args;
  if (safe !== request.proposal.safe || safeTxHash !== request.proposal.safeTxHash)
    throw new Error("Approval transaction does not match its proposal domain");
  return encodeEoaSignaturePublication(request.proposal, { owner, signature });
}

/** Monitor one accepted hash. This never resends, archives, signs or establishes finality. */
export async function readPublicationReceipt(
  input: unknown,
  deploymentInput: PublisherDeployment,
  client: PublicationBackendClient,
  options: PublicationReadOptions = {},
) {
  const request = publicationReceiptRequestSchema.parse(input);
  const deployment = publisherDeploymentSchema.parse(deploymentInput);
  if (request.proposal.chainId !== deployment.chainId) throw new Error("Publisher chain mismatch");
  const publisher =
    request.kind === "proposal" ? deployment.proposalPublisher : deployment.approvalPublisher;
  options.signal?.throwIfAborted();
  const attestation = await attestPublisherDeployment(deployment, client, options.signal);
  options.signal?.throwIfAborted();
  let receipt;
  try {
    receipt = await client.getTransactionReceipt({ hash: request.transactionHash });
  } catch (error) {
    options.signal?.throwIfAborted();
    if (error instanceof TransactionReceiptNotFoundError) return { status: "pending" as const };
    throw error;
  }
  options.signal?.throwIfAborted();
  const transaction = await client.getTransaction({ hash: request.transactionHash });
  options.signal?.throwIfAborted();
  const data = transaction.input;
  const sourceHash = publicationReferenceSchema.shape.transactionHash.parse(receipt.blockHash);
  if (
    transaction.hash.toLowerCase() !== request.transactionHash ||
    receipt.transactionHash.toLowerCase() !== request.transactionHash ||
    transaction.from.toLowerCase() !== request.payer.toLowerCase() ||
    transaction.to?.toLowerCase() !== publisher.address.toLowerCase() ||
    transaction.value !== 0n ||
    (transaction.chainId !== undefined && transaction.chainId !== deployment.chainId) ||
    typeof data !== "string" ||
    data.length > 2 + MAX_INPUT_BYTES * 2 ||
    !/^0x(?:[0-9a-fA-F]{2})+$/.test(data) ||
    keccak256(data) !== request.calldataHash ||
    sourceHash !== transaction.blockHash?.toLowerCase() ||
    receipt.blockNumber !== transaction.blockNumber ||
    receipt.from.toLowerCase() !== request.payer.toLowerCase() ||
    receipt.to?.toLowerCase() !== publisher.address.toLowerCase() ||
    receipt.blockNumber < BigInt(publisher.deploymentBlock)
  )
    throw new Error("Publication transaction or receipt differs from the accepted intent");
  if ((await canonicalInput(request, data)).toLowerCase() !== data.toLowerCase())
    throw new Error("Publication input is not its canonical proposal or approval call");
  options.signal?.throwIfAborted();
  const block = await client.getBlock({ blockNumber: receipt.blockNumber });
  options.signal?.throwIfAborted();
  if (block.number !== receipt.blockNumber || block.hash?.toLowerCase() !== sourceHash)
    throw new Error("Publication receipt is outside its canonical source block");
  const code = await client.getCode({
    address: publisher.address,
    blockNumber: receipt.blockNumber,
  });
  options.signal?.throwIfAborted();
  if (
    typeof code !== "string" ||
    code.length > 2 + 24_576 * 2 ||
    !/^0x(?:[0-9a-fA-F]{2})+$/.test(code) ||
    keccak256(code) !== publisher.runtimeHash
  )
    throw new Error("Publication source runtime differs from the configured publisher");
  const inclusion = {
    kind: request.kind,
    proposalHash: request.proposal.safeTxHash,
    blockNumber: receipt.blockNumber.toString(),
    blockHash: sourceHash,
  };
  let result;
  if (receipt.status === "reverted") {
    if (receipt.logs.length !== 0)
      throw new Error("Reverted publication receipt contains inconsistent logs");
    result = {
      status: "reverted" as const,
      transactionHash: request.transactionHash,
      ...inclusion,
    };
  } else {
    if (receipt.status !== "success" || receipt.logs.length > MAX_PUBLICATION_RECEIPT_LOGS)
      throw new Error("Publication receipt status or log count is unsupported");
    const topic = request.kind === "proposal" ? proposalTopic : approvalTopic;
    const candidates = receipt.logs.filter(
      (log) =>
        log.address.toLowerCase() === publisher.address.toLowerCase() &&
        log.topics[0]?.toLowerCase() === topic,
    );
    const selected = candidates[0];
    if (candidates.length !== 1 || !selected || selected.logIndex === null)
      throw new Error("Publication receipt must contain exactly one matching publisher event");
    const reference = publicationReferenceSchema.parse({
      chainId: deployment.chainId,
      publisher: publisher.address,
      transactionHash: request.transactionHash,
      logIndex: selected.logIndex,
    });
    const context = { reference, receipt, block };
    const approval =
      request.kind === "approval"
        ? await recoverEoaSignaturePublication({ ...context, proposal: request.proposal }, options)
        : undefined;
    if (approval) {
      const expected = await encodeEoaSignaturePublication(request.proposal, {
        owner: approval.owner,
        signature: approval.signature,
      });
      if (expected.toLowerCase() !== data.toLowerCase())
        throw new Error("Approval event differs from the accepted call");
    } else {
      const publication = recoverProposalPublication(context);
      if (
        encodeProposalPublication(publication.proposal) !==
        encodeProposalPublication(request.proposal)
      )
        throw new Error("Proposal event differs from the accepted call");
    }
    const confirmed =
      receipt.blockNumber + BigInt(deployment.policy.confirmations - 1) <=
      BigInt(attestation.observation.blockNumber);
    result = {
      status: confirmed ? ("included" as const) : ("included-not-confirmed" as const),
      ...inclusion,
      reference,
      ...(approval ? { approval: { owner: approval.owner, signature: approval.signature } } : {}),
    };
  }
  options.signal?.throwIfAborted();
  const current = await client.getBlock({ blockNumber: receipt.blockNumber });
  options.signal?.throwIfAborted();
  if (current.number !== receipt.blockNumber || current.hash?.toLowerCase() !== sourceHash)
    throw new Error("Publication source block changed during receipt recovery");
  await checkPublicationAnchor(attestation, client, options.signal);
  return result;
}
export type PublicationReceiptResponse = Awaited<ReturnType<typeof readPublicationReceipt>>;
