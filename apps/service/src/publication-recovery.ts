import { keccak256, type Hex } from "viem";
import { z } from "zod";
import {
  encodeProposalEnvelope,
  readPublishedProposal,
  recoverProposalPublication,
  serializeProposalInspection,
} from "@safu/core";
import {
  readPublishedEoaSignatures,
  recoverPublishedEoaSignatures,
} from "@safu/core/approval-publication";
import {
  attestPublisherDeployment,
  publisherDeploymentSchema,
  type PublisherDeployment,
  serializeProposalPublicationEvidence,
} from "@safu/core/publication-coordination";
import type { PublicationBackendClient } from "./publication-client.js";

const hash = z
  .string()
  .length(66)
  .regex(/^0x[0-9a-fA-F]{64}$/)
  .transform((v): Hex => `0x${v.slice(2).toLowerCase()}`);
export const publicationSelectionSchema = z.strictObject({
  transactionHash: hash,
  logIndex: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});
export const publicationRecoveryRequestSchema = z
  .strictObject({
    chainId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    proposal: publicationSelectionSchema,
    approvals: z
      .unknown()
      .refine((value) => Array.isArray(value) && value.length <= 32, {
        error: "Select at most 32 approval logs",
        abort: true,
      })
      .pipe(z.array(publicationSelectionSchema))
      .default([]),
  })
  .superRefine((request, context) => {
    const seen = new Set<string>();
    for (const reference of [request.proposal, ...request.approvals]) {
      const identity = `${reference.transactionHash}:${reference.logIndex}`;
      if (seen.has(identity))
        context.addIssue({ code: "custom", message: "Duplicate publication reference" });
      seen.add(identity);
    }
  });
export type PublicationRecoveryRequest = z.infer<typeof publicationRecoveryRequestSchema>;
export interface PublicationReadOptions {
  signal?: AbortSignal;
  yield?: () => Promise<void>;
}
const verifiedRecovery = Symbol("verified-publication-recovery");
export const MAX_PUBLICATION_ARCHIVE_BYTES = 1024 * 1024;

export type PortablePublicationEvidence =
  | { kind: "proposal"; value: ReturnType<typeof serializeProposalPublicationEvidence> }
  | {
      kind: "proposal-and-approvals";
      value: Awaited<ReturnType<typeof readPublishedEoaSignatures>>["evidence"];
    };

export async function checkPublicationAnchor(
  attestation: Awaited<ReturnType<typeof attestPublisherDeployment>>,
  client: Pick<PublicationBackendClient, "getBlock">,
  signal?: AbortSignal,
) {
  const expected = new Map<string, string>([
    [attestation.observation.blockNumber, attestation.observation.blockHash],
    [
      attestation.deployment.proposalPublisher.deploymentBlock,
      attestation.deployment.proposalPublisher.deploymentBlockHash,
    ],
    [
      attestation.deployment.approvalPublisher.deploymentBlock,
      attestation.deployment.approvalPublisher.deploymentBlockHash,
    ],
  ]);
  const anchors = [...expected];
  async function next(index: number): Promise<void> {
    const entry = anchors[index];
    if (!entry) return;
    const [number, expectedHash] = entry;
    signal?.throwIfAborted();
    const block = await client.getBlock({ blockNumber: BigInt(number) });
    signal?.throwIfAborted();
    if (block.number !== BigInt(number) || block.hash?.toLowerCase() !== expectedHash.toLowerCase())
      throw new Error("Publisher deployment or observation anchor changed");
    return next(index + 1);
  }
  await next(0);
}

/** Configured exact references only. The backend never receives signing material or submits. */
export async function recoverPublication(
  input: unknown,
  deploymentInput: PublisherDeployment,
  client: PublicationBackendClient,
  options: PublicationReadOptions = {},
) {
  const request = publicationRecoveryRequestSchema.parse(input);
  const deployment = publisherDeploymentSchema.parse(deploymentInput);
  if (request.chainId !== deployment.chainId) throw new Error("Publisher chain mismatch");
  const references = {
    proposal: {
      ...request.proposal,
      chainId: request.chainId,
      publisher: deployment.proposalPublisher.address,
    },
    approvals: request.approvals.map((reference) => ({
      ...reference,
      chainId: request.chainId,
      publisher: deployment.approvalPublisher.address,
    })),
  };
  options.signal?.throwIfAborted();
  const attestation = await attestPublisherDeployment(deployment, client, options.signal);
  const recovered = references.approvals.length
    ? await readPublishedEoaSignatures(references, client, options)
    : await readPublishedProposal(references.proposal, client, options);
  options.signal?.throwIfAborted();
  const evidence: PortablePublicationEvidence =
    "publications" in recovered
      ? { kind: "proposal-and-approvals", value: recovered.evidence }
      : { kind: "proposal", value: serializeProposalPublicationEvidence(recovered.evidence) };
  // Replaying the portable bytes makes the archive independent of raw RPC response objects.
  const offline = await recoverPortablePublication(evidence, options);
  const envelope = encodeProposalEnvelope(offline.proposal);
  const envelopeHash = keccak256(envelope);
  const sourceInclusions =
    "publications" in recovered
      ? [recovered.proposalPublication, ...recovered.publications]
      : [recovered];
  const confirmedEnd =
    BigInt(attestation.observation.blockNumber) - BigInt(deployment.policy.confirmations - 1);
  for (const entry of sourceInclusions) {
    const publisher =
      entry.reference.publisher === deployment.proposalPublisher.address
        ? deployment.proposalPublisher
        : deployment.approvalPublisher;
    if (
      BigInt(entry.inclusion.blockNumber) < BigInt(publisher.deploymentBlock) ||
      BigInt(entry.inclusion.blockNumber) > confirmedEnd
    )
      throw new Error("Publication is outside its configured confirmed deployment range");
  }
  await checkPublicationAnchor(attestation, client, options.signal);
  const result = {
    schemaVersion: "safu.publication-recovery.v1" as const,
    proposal: offline.proposal,
    envelope,
    envelopeHash,
    references,
    publications: "publications" in recovered ? recovered.publications : [],
    inspection:
      "publications" in recovered
        ? recovered.inspection
        : serializeProposalInspection(recovered.inspection),
    attestation,
    evidence,
    historyStatus: "rpc-consistent-confirmed" as const,
    [verifiedRecovery]: true as const,
  };
  return result;
}
export type VerifiedPublicationRecovery = Awaited<ReturnType<typeof recoverPublication>>;
export function assertVerifiedPublication(input: VerifiedPublicationRecovery) {
  if (input[verifiedRecovery] !== true)
    throw new Error("Only reconstructed chain evidence can be mirrored");
}

/** Offline evidence is a candidate; no cached receipt can establish current inclusion or quorum. */
export async function recoverPortablePublication(
  evidenceInput: unknown,
  options: PublicationReadOptions = {},
) {
  options.signal?.throwIfAborted();
  const evidence = z
    .discriminatedUnion("kind", [
      z.strictObject({
        kind: z.literal("proposal"),
        value: z.strictObject({ reference: z.unknown(), receipt: z.unknown(), block: z.unknown() }),
      }),
      z.strictObject({ kind: z.literal("proposal-and-approvals"), value: z.unknown() }),
    ])
    .parse(evidenceInput);
  if (evidence.kind === "proposal") {
    const portable = serializeProposalPublicationEvidence(evidence.value);
    const recovered = recoverProposalPublication(portable);
    return {
      proposal: recovered.proposal,
      publications: [],
      evidence: { kind: "proposal" as const, value: portable },
      historyStatus: "unverified-offline" as const,
    };
  }
  const recovered = await recoverPublishedEoaSignatures(evidence.value, options);
  options.signal?.throwIfAborted();
  return {
    proposal: recovered.proposal,
    publications: recovered.publications,
    evidence: { kind: "proposal-and-approvals" as const, value: recovered.evidence },
    historyStatus: "unverified-offline" as const,
  };
}
