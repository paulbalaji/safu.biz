import { keccak256, zeroAddress, type Hex, type PublicClient } from "viem";
import { z } from "zod";
import {
  MAX_CALLDATA_BYTES,
  ownerSignatureSchema,
  proposalSchema,
  safeAbi,
  safeTransactionArgs,
  safeTransactionSchema,
} from "./index.js";
import { encodeProposalPublication, recoverProposalPublication } from "./publication.js";
import { encodeEoaSignaturePublication } from "./approval-publication.js";
import { parsePublicationContext } from "./publication-evidence.js";

const UINT256_MAX = (1n << 256n) - 1n;
export const MAX_PUBLICATION_GAS = 16_777_216n;
export const MAX_PROPOSAL_PUBLICATION_EVIDENCE_BYTES = 1024 * 1024;
const decimal = safeTransactionSchema.shape.nonce;
const address = safeTransactionSchema.shape.to.refine(
  (value) => value !== zeroAddress,
  "Publication addresses must be nonzero",
);
const hash = z
  .string()
  .length(66)
  .regex(/^0x[0-9a-fA-F]{64}$/)
  .transform((value): Hex => `0x${value.slice(2).toLowerCase()}`);
const publisher = z.strictObject({
  address,
  runtimeHash: hash,
  deploymentBlock: decimal,
  deploymentBlockHash: hash,
});

/** The caller supplies this configured trust root; it must not come from a public request. */
export const publisherDeploymentSchema = z
  .strictObject({
    schemaVersion: z.literal("safu.publishers.v1"),
    chainId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    proposalPublisher: publisher,
    approvalPublisher: publisher,
    policy: z.strictObject({
      confirmations: z.number().int().min(1).max(256),
      maxBlocksPerJob: z.number().int().min(1).max(2000),
    }),
  })
  .refine(
    (value) => value.proposalPublisher.address !== value.approvalPublisher.address,
    "Proposal and approval publishers must have distinct addresses",
  )
  .refine(
    (value) =>
      value.proposalPublisher.deploymentBlock !== value.approvalPublisher.deploymentBlock ||
      value.proposalPublisher.deploymentBlockHash === value.approvalPublisher.deploymentBlockHash,
    "Publishers deployed at the same height must share its block hash",
  );
export type PublisherDeployment = z.infer<typeof publisherDeploymentSchema>;

const requestFields = { proposal: proposalSchema, payer: address };
export const publicationRequestSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("proposal"), ...requestFields }),
  z.strictObject({
    kind: z.literal("approval"),
    ...requestFields,
    signature: ownerSignatureSchema,
  }),
]);
export type PublicationRequest = z.infer<typeof publicationRequestSchema>;

const observationSchema = z.strictObject({ blockNumber: decimal, blockHash: hash });
const planFields = {
  schemaVersion: z.literal("safu.publication-plan.v1"),
  deployment: publisherDeploymentSchema,
  to: address,
  data: z
    .string()
    .max(2 + (MAX_CALLDATA_BYTES + 1024) * 2)
    .regex(/^0x(?:[0-9a-fA-F]{2})+$/)
    .transform((value): Hex => `0x${value.slice(2).toLowerCase()}`),
  value: z.literal("0"),
  gasLimit: decimal.pipe(
    z
      .string()
      .refine(
        (value) => BigInt(value) > 0n && BigInt(value) <= MAX_PUBLICATION_GAS,
        "Publication gas limit exceeds the supported budget",
      ),
  ),
  observation: observationSchema,
};
export const publicationPlanSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("proposal"), ...requestFields, ...planFields }),
  z.strictObject({
    kind: z.literal("approval"),
    ...requestFields,
    signature: ownerSignatureSchema,
    ...planFields,
  }),
]);
export type PublicationPlan = z.infer<typeof publicationPlanSchema>;
export type PublisherDeploymentClient = Pick<
  PublicClient,
  "getChainId" | "getBlockNumber" | "getBlock" | "getCode"
>;
export type PublicationCoordinationClient = PublisherDeploymentClient &
  Pick<PublicClient, "readContract" | "estimateGas">;
export interface PublicationReadOptions {
  signal?: { throwIfAborted(): void };
}
export class PublicationCoordinationError extends Error {
  readonly code = "invalid_publication";
  constructor(message: string) {
    super(message);
    this.name = "PublicationCoordinationError";
  }
}
function fail(message: string): never {
  throw new PublicationCoordinationError(message);
}
function height(value: unknown): bigint {
  if (typeof value !== "bigint" || value < 0n || value > UINT256_MAX)
    fail("Publication block height is invalid");
  return value;
}
async function readHeader(
  client: Pick<PublicClient, "getBlock">,
  blockNumber: bigint,
  signal: PublicationReadOptions["signal"],
) {
  signal?.throwIfAborted();
  const header = await client.getBlock({ blockNumber });
  signal?.throwIfAborted();
  if (height(header.number) !== blockNumber)
    fail("Publication header does not match the requested height");
  return { blockNumber: blockNumber.toString(), blockHash: hash.parse(header.hash) };
}
function requireDeploymentHeight(deployment: PublisherDeployment, blockNumber: bigint) {
  for (const entry of [deployment.proposalPublisher, deployment.approvalPublisher]) {
    if (BigInt(entry.deploymentBlock) > blockNumber)
      fail("Publisher deployment is after the observation block");
  }
}

/** Exact code and anchor consistency with this RPC, never consensus or finality proof. */
export async function attestPublisherDeployment(
  input: unknown,
  client: PublisherDeploymentClient,
  signal?: PublicationReadOptions["signal"],
) {
  const deployment = publisherDeploymentSchema.parse(input);
  signal?.throwIfAborted();
  if ((await client.getChainId()) !== deployment.chainId)
    fail("Publisher RPC chain does not match the configured deployment");
  signal?.throwIfAborted();
  const blockNumber = height(await client.getBlockNumber({ cacheTime: 0 }));
  signal?.throwIfAborted();
  requireDeploymentHeight(deployment, blockNumber);
  const observation = await readHeader(client, blockNumber, signal);
  const anchors = new Map<string, string>();
  async function attest(entry: PublisherDeployment["proposalPublisher"]) {
    signal?.throwIfAborted();
    const code = await client.getCode({ address: entry.address, blockNumber });
    signal?.throwIfAborted();
    if (
      typeof code !== "string" ||
      code.length > 2 + 24_576 * 2 ||
      !/^0x(?:[0-9a-fA-F]{2})+$/.test(code) ||
      keccak256(code) !== entry.runtimeHash
    )
      fail("Publisher runtime does not match the configured deployment");
    let anchorHash = anchors.get(entry.deploymentBlock);
    if (anchorHash === undefined) {
      const anchor = await readHeader(client, BigInt(entry.deploymentBlock), signal);
      anchorHash = anchor.blockHash;
      anchors.set(entry.deploymentBlock, anchorHash);
    }
    if (anchorHash !== entry.deploymentBlockHash)
      fail("Publisher deployment block no longer matches its configured anchor");
  }
  await attest(deployment.proposalPublisher);
  await attest(deployment.approvalPublisher);
  const current = await readHeader(client, blockNumber, signal);
  if (current.blockHash !== observation.blockHash)
    fail("Publication observation block changed during publisher attestation");
  return { deployment, observation, status: "runtime-and-anchor-matched" as const };
}
export type PublisherDeploymentAttestation = Awaited<ReturnType<typeof attestPublisherDeployment>>;

async function publicationCall(request: PublicationRequest, deployment: PublisherDeployment) {
  if (request.proposal.chainId !== deployment.chainId)
    fail("Publication proposal and configured deployment have different chains");
  return request.kind === "proposal"
    ? {
        to: deployment.proposalPublisher.address,
        data: encodeProposalPublication(request.proposal),
      }
    : {
        to: deployment.approvalPublisher.address,
        data: await encodeEoaSignaturePublication(request.proposal, request.signature),
      };
}

/** Recompute all transaction identity from a separately configured deployment. No RPC or write. */
export async function validatePublicationPlan(input: unknown, expectedDeployment: unknown) {
  const plan = publicationPlanSchema.parse(input);
  const deployment = publisherDeploymentSchema.parse(expectedDeployment);
  if (JSON.stringify(plan.deployment) !== JSON.stringify(deployment))
    fail("Publication plan does not match the configured deployment");
  requireDeploymentHeight(deployment, BigInt(plan.observation.blockNumber));
  for (const entry of [deployment.proposalPublisher, deployment.approvalPublisher]) {
    if (
      entry.deploymentBlock === plan.observation.blockNumber &&
      entry.deploymentBlockHash !== plan.observation.blockHash
    )
      fail("Publication observation contradicts the configured deployment anchor");
  }
  const call = await publicationCall(plan, deployment);
  if (plan.to !== call.to || plan.data !== call.data)
    fail("Publication plan calldata or target differs from its canonical request");
  return plan;
}

/** Prepare a zero-value publication; nonce, owner membership and quorum grant no publication authority. */
export async function preparePublication(
  input: unknown,
  deploymentInput: unknown,
  client: PublicationCoordinationClient,
  options: PublicationReadOptions = {},
): Promise<PublicationPlan> {
  const request = publicationRequestSchema.parse(input);
  const deployment = publisherDeploymentSchema.parse(deploymentInput);
  options.signal?.throwIfAborted();
  const call = await publicationCall(request, deployment);
  options.signal?.throwIfAborted();
  const { observation } = await attestPublisherDeployment(deployment, client, options.signal);
  const blockNumber = BigInt(observation.blockNumber);
  options.signal?.throwIfAborted();
  const oracle = await client.readContract({
    address: request.proposal.safe,
    abi: safeAbi,
    functionName: "getTransactionHash",
    args: [
      ...safeTransactionArgs(request.proposal.transaction),
      BigInt(request.proposal.transaction.nonce),
    ],
    blockNumber,
  });
  options.signal?.throwIfAborted();
  if (hash.parse(oracle) !== request.proposal.safeTxHash)
    fail("Safe hash oracle does not match the publication proposal");
  const estimate = height(
    await client.estimateGas({ account: request.payer, ...call, value: 0n, blockNumber }),
  );
  options.signal?.throwIfAborted();
  if (estimate === 0n) fail("Publication gas estimate must be positive");
  const gasLimit = estimate + estimate / 5n + 10_000n;
  if (gasLimit > MAX_PUBLICATION_GAS) fail("Publication exceeds the transaction gas budget");
  const current = await readHeader(client, blockNumber, options.signal);
  if (current.blockHash !== observation.blockHash)
    fail("Publication observation block changed during preparation");
  const plan = await validatePublicationPlan(
    {
      schemaVersion: "safu.publication-plan.v1",
      ...request,
      deployment,
      ...call,
      value: "0",
      gasLimit: gasLimit.toString(),
      observation,
    },
    deployment,
  );
  options.signal?.throwIfAborted();
  return plan;
}

/** Portable, bounded selected-event evidence; unrelated RPC metadata is never serialized. */
export function serializeProposalPublicationEvidence(input: {
  reference: unknown;
  receipt: unknown;
  block: unknown;
}) {
  recoverProposalPublication(input);
  const { reference, receipt, block } = parsePublicationContext(input);
  height(block.number);
  const evidence = {
    reference,
    receipt: {
      ...receipt,
      blockNumber: receipt.blockNumber.toString(),
      logs: receipt.logs.map((log) => ({ ...log, blockNumber: log.blockNumber.toString() })),
    },
    block: { hash: block.hash, number: block.number.toString() },
  };
  // All retained fields are bounded ASCII; each character is one UTF-8 byte.
  if (JSON.stringify(evidence).length > MAX_PROPOSAL_PUBLICATION_EVIDENCE_BYTES)
    fail("Portable proposal publication evidence exceeds 1 MiB");
  return evidence;
}
export type ProposalPublicationEvidence = ReturnType<typeof serializeProposalPublicationEvidence>;
