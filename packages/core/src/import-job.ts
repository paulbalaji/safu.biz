import { z } from "zod";
import { safeImportQuerySchema, safeImportPageSchema } from "./safe-import.js";
import { decodingEvidenceSchema } from "./decoding-evidence.js";
import { safeTransferActivityPageSchema } from "./safe-transfer-activity.js";

export const IMPORT_JOB_LIMITS = Object.freeze({
  ttlMs: 600_000,
  storedBytes: 2 * 1024 * 1024,
  responseBytes: 1024 * 1024,
  pagesPerKind: 10,
  scopes: 32,
  intervalMs: 600,
});
export const importJobScopeSchema = safeImportQuerySchema.pick({ chainId: true, safe: true });
export type ImportJobScope = z.infer<typeof importJobScopeSchema>;
/** Omission preserves the ordinary bounded full capture. */
export const importJobPurposeSchema = z.enum([
  "visible-pending-refresh",
  "visible-history-refresh",
  "visible-incoming-transfers",
]);
export type ImportJobPurpose = z.infer<typeof importJobPurposeSchema>;
export const importJobCreateSchema = importJobScopeSchema
  .extend({
    purpose: importJobPurposeSchema.optional(),
    nonceFloor: safeImportPageSchema.shape.nonceFloor,
  })
  .refine(
    (value) => value.nonceFloor === undefined || value.purpose === "visible-pending-refresh",
    "A nonce floor requires a visible pending refresh",
  );
export const importJobIdSchema = z
  .string()
  .length(64)
  .regex(/^[0-9a-f]{64}$/);
export const importJobCapabilitySchema = z.uuid();
const date = z
  .string()
  .max(40)
  .pipe(z.iso.datetime({ offset: true }));
const hash = z
  .string()
  .length(66)
  .regex(/^0x[0-9a-f]{64}$/);
export const importJobHandleSchema = z.strictObject({
  jobId: importJobIdSchema,
  capability: importJobCapabilitySchema,
  scope: importJobScopeSchema,
  expiresAt: date,
});
export type ImportJobHandle = z.infer<typeof importJobHandleSchema>;
export const importJobStateSchema = z.enum(["running", "complete", "stopped", "cancelled"]);
export const importJobReasonSchema = z.enum([
  "source_unavailable",
  "source_rate_limited",
  "source_auth_required",
  "source_unsupported",
  "storage_limit",
  "expired",
  "cancelled",
  "interrupted",
]);
const status = z.strictObject({
  schemaVersion: z.literal("safu.import-job.v1"),
  scope: importJobScopeSchema,
  state: importJobStateSchema,
  expiresAt: date,
  reason: importJobReasonSchema.optional(),
});
export const importJobPageQuerySchema = safeImportQuerySchema.pick({ kind: true, offset: true });
export const importJobPageResponseSchema = status
  .extend({ page: safeImportPageSchema.optional() })
  .superRefine((value, context) => {
    if (
      value.page &&
      (value.page.chainId !== value.scope.chainId || value.page.safe !== value.scope.safe)
    )
      context.addIssue({ code: "custom", message: "Import job page scope disagrees" });
  });
export type ImportJobPageResponse = z.infer<typeof importJobPageResponseSchema>;
export const importJobTransferResponseSchema = status
  .extend({ page: safeTransferActivityPageSchema.optional() })
  .superRefine((value, context) => {
    if (
      value.page &&
      (value.page.chainId !== value.scope.chainId || value.page.safe !== value.scope.safe)
    )
      context.addIssue({ code: "custom", message: "Import job transfer scope disagrees" });
  });
export type ImportJobTransferResponse = z.infer<typeof importJobTransferResponseSchema>;
export const importJobExplanationQuerySchema = z.strictObject({ hash });
export const importJobExplanationResponseSchema = status
  .extend({
    safeTxHash: hash,
    status: z.enum(["available", "unavailable", "pending"]),
    explanation: decodingEvidenceSchema.optional(),
  })
  .superRefine((value, context) => {
    if (
      (value.status === "available") !== (value.explanation !== undefined) ||
      (value.explanation &&
        (value.explanation.chainId !== value.scope.chainId ||
          value.explanation.safe !== value.scope.safe ||
          value.explanation.safeTxHash !== value.safeTxHash))
    )
      context.addIssue({ code: "custom", message: "Import job explanation context disagrees" });
  });
export type ImportJobExplanationResponse = z.infer<typeof importJobExplanationResponseSchema>;
