import { z } from "zod";
import { zeroAddress } from "viem";
import {
  MAX_OWNER_SIGNATURES,
  type OwnerSignature,
  type SafeProposal,
  ownerSignatureSchema,
  parseProposal,
  proposalInspectionSchema,
  proposalNonceRelation,
  proposalSchema,
  safeStateSchema,
  safeTransactionSchema,
} from "./index.js";
import { recoverSafeEoaSigner } from "./ecdsa.js";

/** Initial per-store profile; none of these limits is an account-wide reservation. */
export const NATIVE_COORDINATION_LIMITS = Object.freeze({
  requestBytes: 1024 * 1024,
  recordBytes: 1024 * 1024,
  storedBytes: 8 * 1024 * 1024,
  proposals: 256,
  proposalsPerSafe: 128,
  scopes: 16,
  confirmations: MAX_OWNER_SIGNATURES,
  metadataPage: 100,
  retentionMs: 7 * 24 * 60 * 60 * 1000,
  expiredIdentityMs: 24 * 60 * 60 * 1000,
  cleanupRecords: 16,
  observationMs: 10_000,
});

const time = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const nativeCoordinationScopeSchema = z.strictObject({
  chainId: safeStateSchema.shape.chainId,
  safe: safeStateSchema.shape.safe.refine((safe) => safe !== zeroAddress),
});
export const nativeCoordinationSubmissionSchema = z.strictObject({
  schemaVersion: z.literal("safu.native-submit.v1"),
  proposal: proposalSchema,
  confirmation: ownerSignatureSchema,
});
export const nativeCoordinationConfirmationSchema = z.strictObject({
  schemaVersion: z.literal("safu.native-confirm.v1"),
  scope: nativeCoordinationScopeSchema,
  safeTxHash: proposalSchema.shape.safeTxHash,
  confirmation: ownerSignatureSchema,
});

/** Explicit retained reference only. Each detail read must independently verify fresh inclusion. */
export const nativeExecutionReferenceSchema = z.strictObject({
  transactionHash: proposalSchema.shape.safeTxHash,
  attachedAt: time,
});
export const nativeExecutionAttachmentSchema = z.strictObject({
  schemaVersion: z.literal("safu.native-execution-reference.v1"),
  scope: nativeCoordinationScopeSchema,
  safeTxHash: proposalSchema.shape.safeTxHash,
  transactionHash: proposalSchema.shape.safeTxHash,
});
export const nativeExecutionAttachmentResultSchema = z.strictObject({
  schemaVersion: z.literal("safu.native-execution-reference-result.v1"),
  scope: nativeCoordinationScopeSchema,
  safeTxHash: proposalSchema.shape.safeTxHash,
  executionReference: nativeExecutionReferenceSchema,
  created: z.boolean(),
});

/** Admission-time evidence only; it grants no future signing/execution authority. */
export const nativeCoordinationObservationSchema = z.strictObject({
  observedAt: time,
  blockNumber: safeStateSchema.shape.blockNumber,
  version: safeStateSchema.shape.version,
  nonce: safeStateSchema.shape.nonce,
  threshold: safeStateSchema.shape.threshold,
  ownerCount: z.number().int().min(1).max(MAX_OWNER_SIGNATURES),
  nonceRelation: z.enum(["current", "queued"]),
});
export const nativeCoordinationStoredConfirmationSchema = z.strictObject({
  ...ownerSignatureSchema.shape,
  confirmedAt: time,
  observation: nativeCoordinationObservationSchema,
});
export const nativeCoordinationRecordSchema = z
  .strictObject({
    schemaVersion: z.literal("safu.native-proposal.v1"),
    proposal: proposalSchema,
    createdAt: time,
    expiresAt: time,
    executionReference: nativeExecutionReferenceSchema.optional(),
    confirmations: z
      .unknown()
      .refine(
        (value) =>
          Array.isArray(value) && value.length >= 1 && value.length <= MAX_OWNER_SIGNATURES,
        { abort: true },
      )
      .pipe(z.array(nativeCoordinationStoredConfirmationSchema)),
  })
  .superRefine((record, context) => {
    if (
      record.executionReference &&
      (record.executionReference.attachedAt < record.createdAt ||
        record.executionReference.attachedAt >= record.expiresAt)
    )
      context.addIssue({ code: "custom", message: "Native reference timestamp is invalid" });
    if (record.expiresAt - record.createdAt !== NATIVE_COORDINATION_LIMITS.retentionMs)
      context.addIssue({ code: "custom", message: "Native proposal expiry is not fixed" });
    if (
      new Set(record.confirmations.map(({ owner }) => owner)).size !== record.confirmations.length
    )
      context.addIssue({ code: "custom", message: "Native proposal repeats a confirmation owner" });
    for (const confirmation of record.confirmations)
      if (
        confirmation.confirmedAt < record.createdAt ||
        confirmation.confirmedAt >= record.expiresAt ||
        confirmation.observation.observedAt > confirmation.confirmedAt ||
        confirmation.confirmedAt - confirmation.observation.observedAt >
          NATIVE_COORDINATION_LIMITS.observationMs ||
        confirmation.observation.threshold > confirmation.observation.ownerCount ||
        proposalNonceRelation(record.proposal.transaction.nonce, confirmation.observation.nonce) !==
          confirmation.observation.nonceRelation
      )
        context.addIssue({ code: "custom", message: "Native confirmation observation is invalid" });
  });
export type NativeCoordinationScope = z.infer<typeof nativeCoordinationScopeSchema>;
export type NativeCoordinationSubmission = z.infer<typeof nativeCoordinationSubmissionSchema>;
export type NativeCoordinationConfirmation = z.infer<typeof nativeCoordinationConfirmationSchema>;
export type NativeCoordinationRecord = z.infer<typeof nativeCoordinationRecordSchema>;

export function nativeCoordinationBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

function nativeAdmissionInspection(proposal: SafeProposal, inspectionInput: unknown) {
  const inspection = proposalInspectionSchema.parse(inspectionInput);
  if (
    inspection.chainId !== proposal.chainId ||
    inspection.safe !== proposal.safe ||
    inspection.contractHash !== proposal.safeTxHash
  )
    throw new Error("Native admission inspection does not match the canonical proposal");
  const nonceRelation = proposalNonceRelation(proposal.transaction.nonce, inspection.nonce);
  if (nonceRelation === "stale") throw new Error("Native admission refuses a consumed nonce");
  if (inspection.nonceMatches !== (nonceRelation === "current"))
    throw new Error("Native admission inspection nonce evidence disagrees");
  return { inspection, nonceRelation };
}

function nativeAdmissionResult(
  proposal: SafeProposal,
  confirmation: OwnerSignature,
  { inspection, nonceRelation }: ReturnType<typeof nativeAdmissionInspection>,
  observedAt: number,
) {
  return {
    proposal,
    confirmation,
    observation: nativeCoordinationObservationSchema.parse({
      observedAt,
      blockNumber: inspection.blockNumber,
      version: inspection.version,
      nonce: inspection.nonce,
      threshold: inspection.threshold,
      ownerCount: inspection.owners.length,
      nonceRelation,
    }),
  };
}

/** One supported EOA recovery against a trusted, freshly obtained inspection. */
export async function validateNativeCoordinationAdmission(
  proposalInput: unknown,
  confirmationInput: unknown,
  inspectionInput: unknown,
  observedAt: number,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const proposal = parseProposal(proposalInput);
  nativeCoordinationScopeSchema.parse({ chainId: proposal.chainId, safe: proposal.safe });
  const confirmation = ownerSignatureSchema.parse(confirmationInput);
  const admission = nativeAdmissionInspection(proposal, inspectionInput);
  // These schemas already cloned and verified the canonical digest, signature and
  // bounded unique owners. Reuse the private EOA primitive without parsing and
  // hashing the complete proposal a second time through the public bulk boundary.
  if (!admission.inspection.owners.includes(confirmation.owner))
    throw new Error(`Signer is not a current Safe owner: ${confirmation.owner}`);
  const recovered = await recoverSafeEoaSigner(proposal.safeTxHash, confirmation.signature);
  if (recovered !== confirmation.owner)
    throw new Error(`Signature does not match proposal and owner: ${confirmation.owner}`);
  signal.throwIfAborted();
  return nativeAdmissionResult(proposal, confirmation, admission, observedAt);
}

/** Signature-only consumer boundary; recovered membership is admission evidence only. */
export async function recoverNativeCoordinationAdmission(
  proposalInput: unknown,
  signatureInput: unknown,
  inspectionInput: unknown,
  observedAt: number,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const proposal = parseProposal(proposalInput);
  nativeCoordinationScopeSchema.parse({ chainId: proposal.chainId, safe: proposal.safe });
  const signature = ownerSignatureSchema.shape.signature.parse(signatureInput);
  const admission = nativeAdmissionInspection(proposal, inspectionInput);
  const owner = await recoverSafeEoaSigner(proposal.safeTxHash, signature);
  if (!admission.inspection.owners.includes(owner))
    throw new Error(`Signer is not a current Safe owner: ${owner}`);
  signal.throwIfAborted();
  return nativeAdmissionResult(proposal, { owner, signature }, admission, observedAt);
}

const nativeInteger = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const nativeCoordinationCursorSchema = z.strictObject({
  revision: nativeInteger,
  offset: nativeInteger.max(NATIVE_COORDINATION_LIMITS.proposals),
  key: z.string().max(256),
  count: nativeInteger.max(NATIVE_COORDINATION_LIMITS.proposals),
  observedAt: nativeInteger,
});
export const nativeCoordinationQuerySchema = z.strictObject({
  scope: nativeCoordinationScopeSchema,
  nonceGte: safeTransactionSchema.shape.nonce.default("0"),
  limit: z.number().int().min(1).max(NATIVE_COORDINATION_LIMITS.metadataPage).default(20),
  cursor: nativeCoordinationCursorSchema.optional(),
});
export const nativeCoordinationListSchema = z.strictObject({
  schemaVersion: z.literal("safu.native-proposals.v1"),
  coverage: z.literal("retained-native-records"),
  scope: nativeCoordinationScopeSchema,
  observedAt: nativeInteger,
  count: nativeInteger.max(NATIVE_COORDINATION_LIMITS.proposals),
  revision: nativeInteger,
  results: z
    .array(
      z.strictObject({
        safeTxHash: proposalSchema.shape.safeTxHash,
        nonce: safeTransactionSchema.shape.nonce,
        createdAt: nativeInteger,
        expiresAt: nativeInteger,
        confirmations: nativeInteger.min(1).max(NATIVE_COORDINATION_LIMITS.confirmations),
      }),
    )
    .max(NATIVE_COORDINATION_LIMITS.metadataPage),
  next: nativeCoordinationCursorSchema.nullable(),
});
export const nativeCoordinationWriteSchema = z.strictObject({
  record: nativeCoordinationRecordSchema,
  created: z.boolean(),
  confirmationCreated: z.boolean(),
  observation: nativeCoordinationObservationSchema,
});
