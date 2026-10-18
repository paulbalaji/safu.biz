import {
  MAX_OWNER_SIGNATURES,
  ownerSignatureSchema,
  proposalSchema,
  validateOwnerSignatures,
  type OwnerSignature,
  type ProposalInspectionSnapshot,
  type SafeProposal,
} from "@safu/core";
import { z } from "zod";
import { assertApprovalInspection } from "./proposals.js";

export const PROPOSAL_APPROVAL_HANDOFF_SCHEMA_VERSION = "safu.proposal-approvals.v1";

const approvalsSchema = z
  .array(ownerSignatureSchema)
  .min(1, "A handoff needs at least one owner approval")
  .max(MAX_OWNER_SIGNATURES)
  .superRefine((approvals, context) => {
    const owners = new Set<string>();
    for (const [index, approval] of approvals.entries()) {
      if (owners.has(approval.owner))
        context.addIssue({
          code: "custom",
          path: [index, "owner"],
          message: "Each owner may appear only once",
        });
      owners.add(approval.owner);
    }
  });

export const proposalApprovalHandoffSchema = z.strictObject({
  schemaVersion: z.literal(PROPOSAL_APPROVAL_HANDOFF_SCHEMA_VERSION),
  proposal: proposalSchema,
  approvals: approvalsSchema,
});

export interface ProposalApprovalHandoff {
  schemaVersion: typeof PROPOSAL_APPROVAL_HANDOFF_SCHEMA_VERSION;
  proposal: SafeProposal;
  approvals: OwnerSignature[];
}

function byOwner(left: OwnerSignature, right: OwnerSignature) {
  return BigInt(left.owner) < BigInt(right.owner) ? -1 : 1;
}

/** Canonical app handoff. Callers must verify owner authority against fresh Safe state. */
export function parseProposalApprovalHandoff(input: unknown): ProposalApprovalHandoff {
  const parsed = proposalApprovalHandoffSchema.parse(input);
  return { ...parsed, approvals: [...parsed.approvals].sort(byOwner) };
}

/** Build from signatures already verified for the displayed account snapshot. */
export function createProposalApprovalHandoff(
  proposal: SafeProposal,
  approvals: readonly OwnerSignature[],
): ProposalApprovalHandoff {
  return parseProposalApprovalHandoff({
    schemaVersion: PROPOSAL_APPROVAL_HANDOFF_SCHEMA_VERSION,
    proposal,
    approvals,
  });
}

/** Fresh inspection is the authority boundary; the file itself grants no owner status. */
export async function verifyProposalApprovalHandoff(
  proposal: SafeProposal,
  approvals: readonly OwnerSignature[],
  inspection: ProposalInspectionSnapshot,
): Promise<OwnerSignature[]> {
  assertApprovalInspection(proposal, inspection);
  return validateOwnerSignatures(proposal, approvals, inspection.owners);
}
