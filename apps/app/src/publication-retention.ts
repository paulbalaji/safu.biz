import { keccak256 } from "viem";
import { z } from "zod";
import {
  encodeProposalEnvelope,
  MAX_PROPOSAL_ENVELOPE_BYTES,
  parseProposal,
  recoverProposalPublication,
  publicationReferenceSchema,
  type PublicationReference,
  type SafeProposal,
} from "@safu/core";
import { recoverPublishedEoaSignatures } from "@safu/core/approval-publication";
import { serializeProposalPublicationEvidence } from "@safu/core/publication-coordination";

const referencesSchema = z.strictObject({
  proposal: publicationReferenceSchema,
  approvals: z.array(publicationReferenceSchema).max(32),
});
const hash = publicationReferenceSchema.shape.transactionHash;
const evidenceSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("proposal"),
    value: z.strictObject({ reference: z.unknown(), receipt: z.unknown(), block: z.unknown() }),
  }),
  z.strictObject({ kind: z.literal("proposal-and-approvals"), value: z.unknown() }),
]);
const acknowledgementSchema = z.strictObject({
  recovery: z.object({
    schemaVersion: z.literal("safu.publication-recovery.v1"),
    proposal: z.unknown(),
    envelope: z
      .string()
      .max(2 + MAX_PROPOSAL_ENVELOPE_BYTES * 2)
      .regex(/^0x(?:[0-9a-fA-F]{2})+$/),
    envelopeHash: hash,
    references: referencesSchema,
    evidence: evidenceSchema,
  }),
  mirror: z.strictObject({
    envelopeHash: hash,
    evidenceHash: hash,
    envelopeKey: z.string().max(100),
    evidenceKey: z.string().max(100),
    bytes: z
      .number()
      .int()
      .positive()
      .max(1024 * 1024 + MAX_PROPOSAL_ENVELOPE_BYTES),
  }),
});
function sameReference(left: PublicationReference, right: PublicationReference) {
  return (
    left.chainId === right.chainId &&
    left.publisher === right.publisher &&
    left.transactionHash === right.transactionHash &&
    left.logIndex === right.logIndex
  );
}
export interface PublicationRetentionOptions {
  signal?: AbortSignal;
  yield?: () => Promise<void>;
}

/** A successful HTTP response is not an acknowledgement for a different proposal or object. */
export async function validatePublicationRetention(
  value: unknown,
  expectedProposal: SafeProposal,
  expectedReferences: {
    proposal: PublicationReference;
    approvals: PublicationReference[];
  },
  options: PublicationRetentionOptions = {},
) {
  const check = () => options.signal?.throwIfAborted();
  check();
  const expected = parseProposal(expectedProposal);
  check();
  const requested = referencesSchema.parse(expectedReferences);
  const acknowledgement = acknowledgementSchema.parse(value);
  const { recovery, mirror } = acknowledgement;
  check();
  const envelope = encodeProposalEnvelope(expected);
  const envelopeHash = keccak256(envelope);
  check();
  if (
    encodeProposalEnvelope(parseProposal(recovery.proposal)) !== envelope ||
    recovery.envelope.toLowerCase() !== envelope ||
    recovery.envelopeHash !== envelopeHash ||
    mirror.envelopeHash !== envelopeHash
  )
    throw new Error("Publication mirror acknowledgement differs from the requested proposal");
  const actualReferences = recovery.references;
  if (
    requested.proposal.chainId !== expected.chainId ||
    requested.approvals.some((reference) => reference.chainId !== expected.chainId) ||
    !sameReference(actualReferences.proposal, requested.proposal) ||
    actualReferences.approvals.length !== requested.approvals.length ||
    actualReferences.approvals.some((reference, index) => {
      const selected = requested.approvals[index];
      return !selected || !sameReference(reference, selected);
    })
  )
    throw new Error("Publication mirror acknowledgement differs from the requested references");
  let evidence:
    | { kind: "proposal"; value: ReturnType<typeof serializeProposalPublicationEvidence> }
    | {
        kind: "proposal-and-approvals";
        value: Awaited<ReturnType<typeof recoverPublishedEoaSignatures>>["evidence"];
      };
  if (recovery.evidence.kind === "proposal") {
    check();
    const portable = serializeProposalPublicationEvidence(recovery.evidence.value);
    check();
    if (
      encodeProposalEnvelope(recoverProposalPublication(portable).proposal) !== envelope ||
      actualReferences.approvals.length ||
      !sameReference(portable.reference, actualReferences.proposal)
    )
      throw new Error("Proposal mirror evidence differs from its acknowledged reference");
    evidence = { kind: "proposal" as const, value: portable };
  } else {
    check();
    const recovered = await recoverPublishedEoaSignatures(recovery.evidence.value, {
      ...(options.signal ? { signal: options.signal } : {}),
      yield: options.yield ?? (() => new Promise<void>((resolve) => setTimeout(resolve, 0))),
    });
    check();
    if (
      encodeProposalEnvelope(recovered.proposal) !== envelope ||
      !sameReference(recovered.evidence.references.proposal, actualReferences.proposal) ||
      recovered.evidence.references.approvals.length !== actualReferences.approvals.length ||
      recovered.evidence.references.approvals.some((reference, index) => {
        const requestedReference = actualReferences.approvals[index];
        return !requestedReference || !sameReference(reference, requestedReference);
      })
    )
      throw new Error(
        "Approval mirror evidence differs from its acknowledged proposal or references",
      );
    evidence = { kind: "proposal-and-approvals" as const, value: recovered.evidence };
  }
  check();
  const serialized = new TextEncoder().encode(
    JSON.stringify({
      schemaVersion: "safu.publication-archive.v1",
      envelopeHash,
      evidence,
    }),
  );
  check();
  if (
    serialized.byteLength > 1024 * 1024 ||
    keccak256(serialized) !== mirror.evidenceHash ||
    mirror.envelopeKey !== `publication/v1/envelopes/${envelopeHash.slice(2)}` ||
    mirror.evidenceKey !== `publication/v1/evidence/${mirror.evidenceHash.slice(2)}` ||
    mirror.bytes !== (envelope.length - 2) / 2 + serialized.byteLength
  )
    throw new Error("Publication mirror acknowledgement differs from its canonical archived bytes");
  check();
  return mirror;
}
