import {
  parseProposal,
  proposalSchema,
  ownerSignatureSchema,
  safeTransactionSchema,
  validateOwnerSignatures,
  encodeProposalEnvelope,
  publicationReferenceSchema,
  recoverProposalPublication,
  type SafeProposal,
} from "@safu/core";
import { publisherDeploymentSchema } from "@safu/core/publication-coordination";
import { z } from "zod";
import { keccak256 } from "viem";
import { recoverPublishedEoaSignatures } from "@safu/core/approval-publication";
import { createOperationYield } from "./operation-yield.js";
import { AppError } from "./api.js";

const recordSchema = z.strictObject({
  proposal: proposalSchema,
  proposalReference: publicationReferenceSchema,
  approvals: z.array(publicationReferenceSchema).max(256),
  envelopeHash: proposalSchema.shape.safeTxHash,
  inclusion: z
    .strictObject({
      blockNumber: safeTransactionSchema.shape.nonce,
      blockHash: proposalSchema.shape.safeTxHash,
    })
    .optional(),
  evidenceHash: proposalSchema.shape.safeTxHash.optional(),
  evidence: z.unknown().optional(),
  signatures: z.array(ownerSignatureSchema).max(256).optional(),
});
export type PublishedRecord = z.infer<typeof recordSchema>;

/** A Safe hash identifies a candidate; receipt recovery and fresh inspection remain separate. */
export function findPublishedTransaction(
  records: readonly PublishedRecord[],
  scope: Pick<SafeProposal, "chainId" | "safe" | "safeTxHash">,
): PublishedRecord | undefined {
  return records.find(
    (record) =>
      record.proposal.chainId === scope.chainId &&
      record.proposal.safe === scope.safe &&
      record.proposal.safeTxHash === scope.safeTxHash,
  );
}

/** Bucket/job records are candidates. Canonical bytes and signature validity grant no current authority. */
export async function parsePublicationRecord(
  input: unknown,
  deploymentInput: unknown,
  signal: AbortSignal,
): Promise<PublishedRecord> {
  signal.throwIfAborted();
  if (new TextEncoder().encode(JSON.stringify(input)).byteLength > 1024 * 1024)
    throw new AppError("Publication records must be 1 MiB or smaller.");
  const deployment = publisherDeploymentSchema.parse(deploymentInput);
  const record = recordSchema.parse(input);
  const proposal = parseProposal(record.proposal);
  if (
    proposal.chainId !== deployment.chainId ||
    record.proposalReference.chainId !== deployment.chainId ||
    record.proposalReference.publisher !== deployment.proposalPublisher.address ||
    record.envelopeHash !== keccak256(encodeProposalEnvelope(proposal))
  )
    throw new AppError(
      "The discovered publication does not match its canonical envelope and deployment.",
    );
  if (
    record.inclusion &&
    BigInt(record.inclusion.blockNumber) < BigInt(deployment.proposalPublisher.deploymentBlock)
  )
    throw new AppError("Publication inclusion predates the configured publisher deployment.");
  const seen = new Set<string>();
  for (const reference of record.approvals) {
    const identity = `${reference.transactionHash}:${reference.logIndex}`;
    if (
      reference.chainId !== deployment.chainId ||
      reference.publisher !== deployment.approvalPublisher.address ||
      seen.has(identity)
    )
      throw new AppError(
        "Discovered approval references have an invalid publisher, chain or duplicate.",
      );
    seen.add(identity);
  }
  const turns = createOperationYield(signal);
  try {
    const signatures = record.signatures ?? [];
    // Validate sequentially and yield between records so cancellation stops queued crypto.
    const owners = new Set<string>();
    async function validateNext(index: number): Promise<void> {
      signal.throwIfAborted();
      const signature = signatures[index];
      if (!signature) return;
      if (owners.has(signature.owner))
        throw new AppError("Discovered approvals contain duplicate owners.");
      owners.add(signature.owner);
      await validateOwnerSignatures(proposal, [signature], [signature.owner]);
      await turns.next();
      await validateNext(index + 1);
    }
    await validateNext(0);
    if (record.evidence !== undefined) {
      const evidence = z
        .strictObject({ kind: z.enum(["proposal", "proposal-and-approvals"]), value: z.unknown() })
        .parse(record.evidence);
      if (evidence.kind === "proposal") {
        const entry = z
          .strictObject({
            reference: publicationReferenceSchema,
            receipt: z.unknown(),
            block: z.unknown(),
          })
          .parse(evidence.value);
        const recovered = recoverProposalPublication(entry);
        if (
          recovered.proposal.safeTxHash !== proposal.safeTxHash ||
          JSON.stringify(recovered.reference) !== JSON.stringify(record.proposalReference)
        )
          throw new AppError(
            "Publication evidence does not match the discovered proposal reference.",
          );
      } else {
        const recovered = await recoverPublishedEoaSignatures(evidence.value, {
          signal,
          yield: turns.next,
        });
        if (
          recovered.proposal.safeTxHash !== proposal.safeTxHash ||
          JSON.stringify(recovered.evidence.references) !==
            JSON.stringify({ proposal: record.proposalReference, approvals: record.approvals })
        )
          throw new AppError(
            "Publication evidence does not match the discovered proposal and approvals.",
          );
        const identities = (entries: typeof signatures) =>
          entries.map((entry) => `${entry.owner}:${entry.signature}`).sort();
        if (
          JSON.stringify(identities(recovered.signatures)) !==
          JSON.stringify(identities(signatures))
        )
          throw new AppError("Discovered approvals differ from the retained evidence.");
      }
    }
    signal.throwIfAborted();
    return { ...record, proposal };
  } finally {
    turns.close();
  }
}
