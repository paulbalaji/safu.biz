import {
  decodeEventLog,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionData,
  parseAbi,
  toEventSelector,
  zeroAddress,
  type Address,
} from "viem";
import { z } from "zod";
import {
  ownerSignatureSchema,
  parseProposal,
  type OwnerSignature,
  type SafeProposal,
} from "./index.js";
import { recoverCanonicalEoaSigner } from "./ecdsa.js";
import {
  blockSchema,
  parsePublicationContext,
  parsePublicationReceipt,
  publicationReferenceSchema,
  type PublicationReference,
} from "./publication-evidence.js";
import { recoverProposalPublication, type PublicationClient } from "./publication.js";
import { inspectProposal, serializeProposalInspection, type SafeRpcClient } from "./rpc.js";

export const MAX_APPROVAL_PUBLICATION_RECEIPTS = 32;
export const MAX_APPROVAL_PUBLICATION_LOGS = 256;
export const MAX_APPROVAL_RECEIPT_DATA_BYTES = 3 * 1024 * 1024;
export const MAX_APPROVAL_EVIDENCE_BYTES = 1024 * 1024;
const UINT256_MAX = (1n << 256n) - 1n;
const EVIDENCE_VERSION = "safu.approval-evidence.v1";
export const eoaSignaturePublisherAbi = parseAbi([
  "function publishV1(address safe, bytes32 claimedSafeTxHash, address claimedOwner, bytes signature)",
  "event EoaSignaturePublishedV1(address indexed safe, bytes32 indexed claimedSafeTxHash, address indexed claimedOwner, bytes signature)",
]);
const eventTopic = toEventSelector("EoaSignaturePublishedV1(address,bytes32,address,bytes)");
const signatureParameters = [{ type: "bytes" }] as const;
const referenceIdentity = (reference: PublicationReference) =>
  `${reference.chainId}:${reference.transactionHash}:${reference.logIndex}`;

export const approvalReferencesSchema = z
  .strictObject({
    proposal: publicationReferenceSchema,
    approvals: z
      .unknown()
      .refine(
        (value) =>
          Array.isArray(value) &&
          value.length >= 1 &&
          value.length <= MAX_APPROVAL_PUBLICATION_LOGS,
        { error: "Select between 1 and 256 approval logs", abort: true },
      )
      .pipe(z.array(publicationReferenceSchema)),
  })
  .superRefine((manifest, context) => {
    const seen = new Set<string>([referenceIdentity(manifest.proposal)]);
    for (const reference of manifest.approvals) {
      const identity = referenceIdentity(reference);
      if (reference.chainId !== manifest.proposal.chainId || seen.has(identity))
        context.addIssue({
          code: "custom",
          message: "Approval references have mixed chains or duplicates",
        });
      seen.add(identity);
    }
    if (
      new Set(manifest.approvals.map((reference) => reference.transactionHash)).size >
      MAX_APPROVAL_PUBLICATION_RECEIPTS
    )
      context.addIssue({
        code: "custom",
        message: "At most 32 distinct approval receipts are supported",
      });
  });
export type ApprovalReferences = z.infer<typeof approvalReferencesSchema>;
export interface ApprovalReadOptions {
  signal?: { throwIfAborted(): void };
  /** Combined consumers supply a macrotask yield so their deadline can fire between records. */
  yield?: () => Promise<void>;
}
type Context = ReturnType<typeof parsePublicationContext>;
type Receipt = ReturnType<typeof parsePublicationReceipt>["receipt"];
type Block = z.infer<typeof blockSchema>;

function jsonEvidenceEntry(receipt: Receipt, block: Block) {
  if (receipt.blockNumber > UINT256_MAX || block.number > UINT256_MAX)
    throw new Error("Publication block number exceeds uint256");
  return {
    receipt: {
      ...receipt,
      blockNumber: receipt.blockNumber.toString(),
      logs: receipt.logs.map((log) => ({ ...log, blockNumber: log.blockNumber.toString() })),
    },
    block: { hash: block.hash, number: block.number.toString() },
  };
}
type EvidenceEntry = ReturnType<typeof jsonEvidenceEntry>;
export interface ApprovalPublicationEvidence {
  schemaVersion: "safu.approval-evidence.v1";
  references: ApprovalReferences;
  receipts: EvidenceEntry[];
}

function canonicalProposal(input: unknown) {
  const proposal = parseProposal(input);
  if (proposal.safe === zeroAddress) throw new Error("Published Safe must be nonzero");
  return proposal;
}
async function validateSignature(
  proposal: SafeProposal,
  input: unknown,
  options: ApprovalReadOptions,
) {
  options.signal?.throwIfAborted();
  const signature = ownerSignatureSchema.parse(input);
  if (signature.owner === zeroAddress) throw new Error("Published claimed owner must be nonzero");
  const recovered = await recoverCanonicalEoaSigner(proposal.safeTxHash, signature.signature);
  options.signal?.throwIfAborted();
  if (recovered !== signature.owner)
    throw new Error("Published signature does not match the complete proposal and claimed owner");
  return signature;
}

/** Publish an existing canonical EOA signature, without asserting current membership. */
export async function encodeEoaSignaturePublication(
  proposalInput: unknown,
  signatureInput: unknown,
) {
  const proposal = canonicalProposal(proposalInput);
  const signature = await validateSignature(proposal, signatureInput, {});
  return encodeFunctionData({
    abi: eoaSignaturePublisherAbi,
    functionName: "publishV1",
    args: [proposal.safe, proposal.safeTxHash, signature.owner, signature.signature],
  });
}

async function recoverCanonicalPublication(
  proposal: SafeProposal,
  reference: PublicationReference,
  context: Context,
  options: ApprovalReadOptions,
) {
  options.signal?.throwIfAborted();
  const selected = context.receipt.logs.find((log) => log.logIndex === reference.logIndex);
  if (
    reference.chainId !== proposal.chainId ||
    reference.transactionHash !== context.receipt.transactionHash ||
    !selected ||
    selected.address !== reference.publisher ||
    selected.topics.length !== 4 ||
    selected.topics[0] !== eventTopic
  )
    throw new Error(
      "Selected log is not an EOA signature publication from the expected publisher and chain",
    );
  // Fixed dynamic shape: offset 32, length 65, 96 padded payload bytes. Preflight
  // before viem decoding prevents attacker-selected offsets/length allocations.
  if (
    selected.data.length !== 322 ||
    selected.data.slice(2, 66) !== "20".padStart(64, "0") ||
    selected.data.slice(66, 130) !== "41".padStart(64, "0")
  )
    throw new Error("Signature publication is not canonically encoded");
  const event = decodeEventLog({
    abi: eoaSignaturePublisherAbi,
    eventName: "EoaSignaturePublishedV1",
    strict: true,
    topics: [eventTopic, ...selected.topics.slice(1)],
    data: selected.data,
  });
  const topics = encodeEventTopics({
    abi: eoaSignaturePublisherAbi,
    eventName: "EoaSignaturePublishedV1",
    args: {
      safe: proposal.safe,
      claimedSafeTxHash: proposal.safeTxHash,
      claimedOwner: event.args.claimedOwner,
    },
  });
  if (
    event.args.safe !== proposal.safe ||
    event.args.claimedSafeTxHash !== proposal.safeTxHash ||
    topics.some(
      (topic, index) => typeof topic !== "string" || topic.toLowerCase() !== selected.topics[index],
    ) ||
    selected.data !== encodeAbiParameters(signatureParameters, [event.args.signature])
  )
    throw new Error("Signature publication does not match its canonical proposal and domain");
  const signature = await validateSignature(
    proposal,
    { owner: event.args.claimedOwner, signature: event.args.signature },
    options,
  );
  return {
    ...signature,
    reference,
    inclusion: { blockNumber: context.block.number.toString(), blockHash: context.block.hash },
    status: "consistent-evidence" as const,
  };
}

/** Selected source consistency and cryptographic validity only, never current ownership. */
export async function recoverEoaSignaturePublication(
  input: {
    proposal: unknown;
    reference: unknown;
    receipt: unknown;
    block: unknown;
  },
  options: ApprovalReadOptions = {},
) {
  options.signal?.throwIfAborted();
  const parsed = z
    .strictObject({
      proposal: z.unknown(),
      reference: z.unknown(),
      receipt: z.unknown(),
      block: z.unknown(),
    })
    .parse(input);
  const proposal = canonicalProposal(parsed.proposal);
  const context = parsePublicationContext(parsed);
  const evidence = {
    reference: context.reference,
    ...jsonEvidenceEntry(context.receipt, context.block),
  };
  if (JSON.stringify(evidence).length > MAX_APPROVAL_EVIDENCE_BYTES)
    throw new Error("Approval evidence exceeds 1 MiB");
  const publication = await recoverCanonicalPublication(
    proposal,
    context.reference,
    context,
    options,
  );
  options.signal?.throwIfAborted();
  return { ...publication, evidence };
}

function evidenceCollector(references: ApprovalReferences) {
  const expected = new Map<string, PublicationReference>();
  for (const reference of [references.proposal, ...references.approvals])
    expected.set(reference.transactionHash, reference);
  const contexts = new Map<string, Context>();
  const evidence: ApprovalPublicationEvidence = {
    schemaVersion: EVIDENCE_VERSION,
    references,
    receipts: [],
  };
  let dataBytes = 0;
  // All normalized fields are ASCII. Count each bounded receipt serialization
  // before appending; never construct an oversized aggregate JSON string.
  let outputBytes = JSON.stringify(evidence).length;
  function append(input: { receipt: unknown; block: unknown }) {
    const parsed = parsePublicationReceipt(input.receipt);
    const reference = expected.get(parsed.receipt.transactionHash);
    if (!reference || contexts.has(parsed.receipt.transactionHash))
      throw new Error("Approval evidence contains an unexpected or duplicate receipt");
    const context = parsePublicationContext({ ...input, receipt: parsed.receipt, reference });
    dataBytes += context.dataBytes;
    if (dataBytes > MAX_APPROVAL_RECEIPT_DATA_BYTES)
      throw new Error("Approval receipts exceed the aggregate 3 MiB data budget");
    const entry = jsonEvidenceEntry(context.receipt, context.block);
    outputBytes += JSON.stringify(entry).length + (evidence.receipts.length ? 1 : 0);
    if (outputBytes > MAX_APPROVAL_EVIDENCE_BYTES)
      throw new Error("Approval evidence exceeds 1 MiB");
    contexts.set(parsed.receipt.transactionHash, context);
    evidence.receipts.push(entry);
  }
  function finish() {
    if (contexts.size !== expected.size)
      throw new Error("Approval evidence is missing a referenced receipt");
    return { evidence, contexts };
  }
  return { expected, append, finish };
}

async function recoverCollection(
  references: ApprovalReferences,
  collection: ReturnType<ReturnType<typeof evidenceCollector>["finish"]>,
  options: ApprovalReadOptions,
) {
  options.signal?.throwIfAborted();
  const proposalContext = collection.contexts.get(references.proposal.transactionHash);
  if (!proposalContext) throw new Error("Missing proposal publication evidence");
  const original = recoverProposalPublication({
    reference: references.proposal,
    receipt: proposalContext.receipt,
    block: proposalContext.block,
  });
  const publications: Awaited<ReturnType<typeof recoverCanonicalPublication>>[] = [];
  const owners = new Set<Address>();
  async function recoverNext(index: number): Promise<void> {
    const reference = references.approvals[index];
    if (!reference) return;
    options.signal?.throwIfAborted();
    const context = collection.contexts.get(reference.transactionHash);
    if (!context) throw new Error("Missing approval publication evidence");
    const publication = await recoverCanonicalPublication(
      original.proposal,
      reference,
      context,
      options,
    );
    options.signal?.throwIfAborted();
    if (owners.has(publication.owner)) throw new Error("Duplicate recovered approval owner");
    owners.add(publication.owner);
    publications.push(publication);
    if (options.yield) {
      options.signal?.throwIfAborted();
      await options.yield();
      options.signal?.throwIfAborted();
    }
    return recoverNext(index + 1);
  }
  await recoverNext(0);
  const signatures: OwnerSignature[] = publications
    .map(({ owner, signature }) => ({ owner, signature }))
    .sort((left, right) => (BigInt(left.owner) < BigInt(right.owner) ? -1 : 1));
  return {
    proposal: original.proposal,
    envelopeHash: original.envelopeHash,
    proposalPublication: { reference: original.reference, inclusion: original.inclusion },
    signatures,
    publications,
    evidence: collection.evidence,
  };
}

/** Offline evidence remains unauthenticated history, with no current-state assertion. */
export async function recoverPublishedEoaSignatures(
  input: unknown,
  options: ApprovalReadOptions = {},
) {
  options.signal?.throwIfAborted();
  const parsed = z
    .strictObject({
      schemaVersion: z.literal(EVIDENCE_VERSION),
      references: approvalReferencesSchema,
      receipts: z
        .unknown()
        .refine(
          (value) =>
            Array.isArray(value) &&
            value.length >= 1 &&
            value.length <= MAX_APPROVAL_PUBLICATION_RECEIPTS + 1,
          { error: "Select at most 33 publication receipts", abort: true },
        )
        .pipe(z.array(z.strictObject({ receipt: z.unknown(), block: z.unknown() }))),
    })
    .parse(input);
  const collector = evidenceCollector(parsed.references);
  for (const entry of parsed.receipts) {
    options.signal?.throwIfAborted();
    collector.append(entry);
  }
  const recovered = await recoverCollection(parsed.references, collector.finish(), options);
  options.signal?.throwIfAborted();
  return {
    ...recovered,
    historyStatus: "unverified-offline" as const,
    currentStateStatus: "unverified-offline" as const,
  };
}

/** Explicit bounded receipt references, one fresh oracle, then every source height rechecked. */
export async function readPublishedEoaSignatures(
  input: unknown,
  client: PublicationClient,
  options: ApprovalReadOptions = {},
) {
  options.signal?.throwIfAborted();
  const references = approvalReferencesSchema.parse(input);
  const collector = evidenceCollector(references);
  const chain = client.getChainId.bind(client);
  const receipt = client.getTransactionReceipt.bind(client);
  const block = client.getBlock.bind(client);
  const blockNumber = client.getBlockNumber.bind(client);
  const readContract = client.readContract.bind(client);
  const check = () => options.signal?.throwIfAborted();
  check();
  if ((await chain()) !== references.proposal.chainId)
    throw new Error("Publication RPC chain mismatch");
  check();
  const headers = new Map<bigint, Block>();
  const sources = [...collector.expected.values()];
  async function readNextReceipt(index: number): Promise<void> {
    const reference = sources[index];
    if (!reference) return;
    check();
    const fetched = await receipt({ hash: reference.transactionHash });
    check();
    // Clone before the next await, so a mutable client response cannot alter history.
    const parsed = parsePublicationReceipt(fetched).receipt;
    if (parsed.transactionHash !== reference.transactionHash)
      throw new Error("Publication receipt does not match its requested transaction");
    if (parsed.blockNumber > UINT256_MAX)
      throw new Error("Publication block number exceeds uint256");
    let header = headers.get(parsed.blockNumber);
    if (!header) {
      check();
      const fetchedHeader = await block({ blockNumber: parsed.blockNumber });
      check();
      header = blockSchema.parse(fetchedHeader);
      headers.set(parsed.blockNumber, header);
    }
    check();
    collector.append({ receipt: parsed, block: header });
    return readNextReceipt(index + 1);
  }
  await readNextReceipt(0);
  const recovered = await recoverCollection(references, collector.finish(), options);
  check();
  const guarded: SafeRpcClient = {
    getChainId: async (...args) => {
      check();
      const result = await chain(...args);
      check();
      return result;
    },
    getBlockNumber: async (...args) => {
      check();
      const result = await blockNumber(...args);
      check();
      return result;
    },
    readContract: async (args) => {
      check();
      const result = await readContract(args);
      check();
      return result;
    },
  };
  const observation = await inspectProposal(recovered.proposal, guarded);
  check();
  const sourceHeaders = [...headers];
  async function recheckNextHeader(index: number): Promise<void> {
    const entry = sourceHeaders[index];
    if (!entry) return;
    const [height, header] = entry;
    check();
    const fetched = await block({ blockNumber: height });
    check();
    const current = blockSchema.parse(fetched);
    if (current.number !== height || current.hash !== header.hash)
      throw new Error(
        "Publication block changed during recovery; read again without submitting anything",
      );
    return recheckNextHeader(index + 1);
  }
  await recheckNextHeader(0);
  check();
  const currentOwners = new Set(observation.owners);
  return {
    ...recovered,
    publications: recovered.publications.map((publication) => ({
      ...publication,
      currentOwner: currentOwners.has(publication.owner),
    })),
    historyStatus: "rpc-consistent" as const,
    currentStateStatus: "observed" as const,
    inspection: serializeProposalInspection(observation),
  };
}
