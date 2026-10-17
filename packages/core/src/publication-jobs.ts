import { z } from "zod";
import { proposalSchema, safeTransactionSchema } from "./index.js";
import { publicationReferenceSchema } from "./publication-evidence.js";

export const PUBLICATION_JOB_LIMITS = Object.freeze({
  scopes: 16,
  objects: 64,
  archiveBytes: 16 * 1024 * 1024,
  storedBytes: 1024 * 1024,
  responseBytes: 1024 * 1024,
  recordsPerRead: 2,
  ttlMs: 600_000,
  intervalMs: 1000,
  operationMs: 30_000,
});
const hash = z
  .string()
  .length(66)
  .regex(/^0x[0-9a-f]{64}$/);
const height = safeTransactionSchema.shape.nonce;
export const publicationJobSelectionSchema = z.strictObject({
  transactionHash: hash,
  logIndex: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});
export const publicationJobScopeSchema = z.strictObject({
  chainId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  safe: safeTransactionSchema.shape.to,
  proposal: publicationJobSelectionSchema.optional(),
  fromBlock: height.optional(),
});
export type PublicationJobScope = z.infer<typeof publicationJobScopeSchema>;
export const publicationJobIdSchema = z.uuid();
const date = z
  .string()
  .max(40)
  .pipe(z.iso.datetime({ offset: true }));
export const publicationJobHandleSchema = z.strictObject({
  schemaVersion: z.literal("safu.publication-job.v1"),
  jobId: publicationJobIdSchema,
  scope: publicationJobScopeSchema,
  expiresAt: date,
});
export type PublicationJobHandle = z.infer<typeof publicationJobHandleSchema>;
export const publicationJobPageQuerySchema = z.strictObject({
  offset: z.number().int().min(0).max(PUBLICATION_JOB_LIMITS.objects),
});
export const publicationJobReasonSchema = z.enum([
  "source_unavailable",
  "archive_unavailable",
  "storage_limit",
  "page_limit",
  "interrupted",
  "cancelled",
  "expired",
  "window_limit",
  "reorg",
]);
export type PublicationJobReason = z.infer<typeof publicationJobReasonSchema>;
const inclusion = z.strictObject({ blockNumber: height, blockHash: hash });
export const publicationJobRecordSchema = z.strictObject({
  proposal: proposalSchema,
  proposalReference: publicationReferenceSchema,
  approvals: z.array(publicationReferenceSchema).max(32),
  inclusion,
  envelopeHash: hash,
  evidenceHash: hash,
  status: z.literal("retained-candidate"),
});
export type PublicationJobRecord = z.infer<typeof publicationJobRecordSchema>;
export const publicationJobResponseSchema = publicationJobHandleSchema
  .extend({
    state: z.enum(["running", "complete", "stopped", "cancelled", "reorg"]),
    reason: publicationJobReasonSchema.optional(),
    coverage: z.strictObject({
      status: z.literal("rpc-reported-range"),
      fromBlock: height,
      toBlock: height,
      nextFromBlock: height.nullable(),
      anchor: inclusion.optional(),
      complete: z.boolean(),
    }),
    offset: publicationJobPageQuerySchema.shape.offset,
    nextOffset: publicationJobPageQuerySchema.shape.offset.nullable(),
    records: z.array(publicationJobRecordSchema).max(PUBLICATION_JOB_LIMITS.recordsPerRead),
  })
  .superRefine((value, context) => {
    const from = height.safeParse(value.coverage.fromBlock);
    const to = height.safeParse(value.coverage.toBlock);
    const validRange = from.success && to.success && BigInt(from.data) <= BigInt(to.data);
    const validRecords = value.records.every(
      (record) =>
        record.proposal.chainId === value.scope.chainId &&
        record.proposal.safe === value.scope.safe &&
        record.proposalReference.chainId === value.scope.chainId &&
        record.approvals.every((reference) => reference.chainId === value.scope.chainId) &&
        (!value.scope.proposal ||
          (record.proposalReference.transactionHash === value.scope.proposal.transactionHash &&
            record.proposalReference.logIndex === value.scope.proposal.logIndex)),
    );
    const complete = value.state === "complete";
    const validComplete =
      value.coverage.complete === complete &&
      (!complete ||
        (to.success &&
          value.coverage.anchor?.blockNumber === to.data &&
          (BigInt(to.data) === (1n << 256n) - 1n
            ? value.coverage.nextFromBlock === null
            : value.coverage.nextFromBlock === (BigInt(to.data) + 1n).toString())));
    if (!validRange || !validRecords || !validComplete)
      context.addIssue({
        code: "custom",
        message: "Publication job response scope or coverage disagrees",
      });
  });
export type PublicationJobResponse = z.infer<typeof publicationJobResponseSchema>;
