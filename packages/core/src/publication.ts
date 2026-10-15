import {
  decodeAbiParameters,
  decodeEventLog,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionData,
  keccak256,
  parseAbi,
  parseAbiParameters,
  toEventSelector,
  zeroAddress,
  type Hex,
  type PublicClient,
} from "viem";
import { parseProposal, type SafeProposal } from "./index.js";
import { inspectProposal, type SafeRpcClient } from "./rpc.js";

// V1's immutable binary limit; parseProposal also enforces the SDK's payload policy.
export const MAX_PROPOSAL_ENVELOPE_BYTES = 128 * 1024 + 480;
export {
  MAX_PUBLICATION_RECEIPT_LOGS,
  MAX_PUBLICATION_RECEIPT_DATA_BYTES,
} from "./publication-evidence.js";

const envelopeParameters = parseAbiParameters(
  "uint8 formatVersion, uint256 chainId, address safe, bytes32 claimedSafeTxHash, address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, uint256 nonce",
);
const eventParameters = parseAbiParameters("bytes envelope");
export const proposalPublisherAbi = parseAbi([
  "struct SafeTx { address to; uint256 value; bytes data; uint8 operation; uint256 safeTxGas; uint256 baseGas; uint256 gasPrice; address gasToken; address refundReceiver; uint256 nonce; }",
  "function publishV1(address safe, bytes32 claimedSafeTxHash, SafeTx transaction)",
  "event ProposalPublished(address indexed safe, bytes32 indexed claimedSafeTxHash, bytes32 indexed envelopeHash, bytes envelope)",
]);
const eventTopic = toEventSelector("ProposalPublished(address,bytes32,bytes32,bytes)");
export { publicationReferenceSchema, type PublicationReference } from "./publication-evidence.js";
import {
  publicationReferenceSchema,
  receiptHeaderSchema,
  blockSchema,
  parsePublicationContext,
  boundedPublicationBytes as boundedBytes,
} from "./publication-evidence.js";

/** Canonical binary availability envelope; its hash is not the Safe authorization hash. */
export function encodeProposalEnvelope(input: unknown): Hex {
  const proposal = parseProposal(input);
  if (proposal.safe === zeroAddress) throw new Error("Published Safe must be nonzero");
  const tx = proposal.transaction;
  return encodeAbiParameters(envelopeParameters, [
    1,
    BigInt(proposal.chainId),
    proposal.safe,
    proposal.safeTxHash,
    tx.to,
    BigInt(tx.value),
    tx.data,
    tx.operation,
    BigInt(tx.safeTxGas),
    BigInt(tx.baseGas),
    BigInt(tx.gasPrice),
    tx.gasToken,
    tx.refundReceiver,
    BigInt(tx.nonce),
  ]);
}

export function decodeProposalEnvelope(input: unknown): SafeProposal {
  const bytes = boundedBytes(MAX_PROPOSAL_ENVELOPE_BYTES).parse(input);
  const [
    version,
    chainId,
    safe,
    claimedSafeTxHash,
    to,
    value,
    data,
    operation,
    safeTxGas,
    baseGas,
    gasPrice,
    gasToken,
    refundReceiver,
    nonce,
  ] = decodeAbiParameters(envelopeParameters, bytes);
  if (version !== 1) throw new Error("Unsupported proposal publication format");
  if (chainId > BigInt(Number.MAX_SAFE_INTEGER))
    throw new Error("Unsupported publication chain ID");
  const proposal = parseProposal({
    schemaVersion: "safu.proposal.v1",
    chainId: Number(chainId),
    safe,
    safeTxHash: claimedSafeTxHash,
    transaction: {
      to,
      value: value.toString(),
      data,
      operation,
      safeTxGas: safeTxGas.toString(),
      baseGas: baseGas.toString(),
      gasPrice: gasPrice.toString(),
      gasToken,
      refundReceiver,
      nonce: nonce.toString(),
    },
  });
  if (encodeProposalEnvelope(proposal) !== bytes)
    throw new Error("Proposal envelope is not canonically encoded");
  return proposal;
}

export function encodeProposalPublication(input: unknown): Hex {
  const proposal = parseProposal(input);
  // Enforce the same nonzero Safe and bounded canonical representation as recovery.
  encodeProposalEnvelope(proposal);
  const tx = proposal.transaction;
  return encodeFunctionData({
    abi: proposalPublisherAbi,
    functionName: "publishV1",
    args: [
      proposal.safe,
      proposal.safeTxHash,
      {
        ...tx,
        value: BigInt(tx.value),
        safeTxGas: BigInt(tx.safeTxGas),
        baseGas: BigInt(tx.baseGas),
        gasPrice: BigInt(tx.gasPrice),
        nonce: BigInt(tx.nonce),
      },
    ],
  });
}

/**
 * Recover one explicitly selected log, using a caller-supplied canonical header.
 * This checks RPC evidence consistency, not receipt proofs or chain finality.
 */
export function recoverProposalPublication(input: {
  reference: unknown;
  receipt: unknown;
  block: unknown;
}) {
  const { reference, block, selected } = parsePublicationContext(input);
  if (
    !selected ||
    selected.address !== reference.publisher ||
    selected.topics[0] !== eventTopic ||
    selected.topics.length !== 4
  )
    throw new Error("Selected log is not a proposal publication from the expected publisher");
  const event = decodeEventLog({
    abi: proposalPublisherAbi,
    eventName: "ProposalPublished",
    strict: true,
    data: selected.data,
    topics: [eventTopic, ...selected.topics.slice(1)],
  });
  const proposal = decodeProposalEnvelope(event.args.envelope);
  const envelopeHash = keccak256(event.args.envelope);
  const topics = encodeEventTopics({
    abi: proposalPublisherAbi,
    eventName: "ProposalPublished",
    args: { safe: proposal.safe, claimedSafeTxHash: proposal.safeTxHash, envelopeHash },
  });
  if (
    proposal.chainId !== reference.chainId ||
    event.args.safe !== proposal.safe ||
    event.args.claimedSafeTxHash !== proposal.safeTxHash ||
    event.args.envelopeHash !== envelopeHash ||
    selected.topics.length !== topics.length ||
    topics.some(
      (topic, index) => typeof topic !== "string" || topic.toLowerCase() !== selected.topics[index],
    ) ||
    selected.data !== encodeAbiParameters(eventParameters, [event.args.envelope])
  )
    throw new Error("Publication event does not match its canonical envelope and domain");
  return {
    proposal,
    envelopeHash,
    reference,
    inclusion: { blockNumber: block.number.toString(), blockHash: block.hash },
    status: "consistent-evidence" as const,
  };
}

export type PublicationClient = SafeRpcClient &
  Pick<PublicClient, "getTransactionReceipt" | "getBlock">;

/** Fresh RPC recovery. Stale/future proposals remain recoverable; this grants no authorization. */
export async function readPublishedProposal(
  input: unknown,
  client: PublicationClient,
  options: { signal?: { throwIfAborted(): void } } = {},
) {
  const reference = publicationReferenceSchema.parse(input);
  options.signal?.throwIfAborted();
  if ((await client.getChainId()) !== reference.chainId)
    throw new Error("Publication RPC chain mismatch");
  options.signal?.throwIfAborted();
  const receipt = await client.getTransactionReceipt({ hash: reference.transactionHash });
  options.signal?.throwIfAborted();
  const header = receiptHeaderSchema.parse(receipt);
  if (header.transactionHash !== reference.transactionHash)
    throw new Error("Publication receipt does not match its requested transaction");
  const block = await client.getBlock({ blockNumber: header.blockNumber });
  options.signal?.throwIfAborted();
  const publication = recoverProposalPublication({ reference, receipt, block });
  options.signal?.throwIfAborted();
  const guarded: SafeRpcClient = {
    getChainId: async (...args) => {
      options.signal?.throwIfAborted();
      return client.getChainId(...args);
    },
    getBlockNumber: async (...args) => {
      options.signal?.throwIfAborted();
      return client.getBlockNumber(...args);
    },
    readContract: async (args) => {
      options.signal?.throwIfAborted();
      return client.readContract(args);
    },
  };
  const inspection = await inspectProposal(publication.proposal, guarded);
  options.signal?.throwIfAborted();
  const currentHeader = await client.getBlock({ blockNumber: header.blockNumber });
  options.signal?.throwIfAborted();
  const currentBlock = blockSchema.parse(currentHeader);
  if (
    currentBlock.hash !== publication.inclusion.blockHash ||
    currentBlock.number !== header.blockNumber
  )
    throw new Error(
      "Publication block changed during recovery; read again without submitting anything",
    );
  options.signal?.throwIfAborted();
  return {
    ...publication,
    status: "included" as const,
    inspection,
    evidence: { reference, receipt, block },
  };
}
