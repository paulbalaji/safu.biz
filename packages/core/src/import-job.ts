import { z } from "zod";
import { safeImportQuerySchema, safeImportPageSchema, type SafeImportPage } from "./safe-import.js";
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
  "visible-history-discovery",
  "visible-incoming-transfers",
]);
export type ImportJobPurpose = z.infer<typeof importJobPurposeSchema>;
export const historyDiscoveryAnchorsSchema = z
  .array(z.string().regex(/^0x[0-9a-f]{64}$/))
  .max(2)
  .refine((hashes) => new Set(hashes).size === hashes.length, "Repeated History checkpoint hash");
export const historyDiscoveryOutcomeSchema = z.enum([
  "checkpoint_overlap",
  "source_end",
  "bounded_incomplete",
  "failure",
]);
export type HistoryDiscoveryOutcome = z.infer<typeof historyDiscoveryOutcomeSchema>;
export const pendingRefreshPageLimitSchema = z
  .number()
  .int()
  .min(1)
  .max(IMPORT_JOB_LIMITS.pagesPerKind);
export type PendingWindowOutcome = "source_end" | "loaded_range" | "failure";
export interface ActivityRefreshPages {
  pages: SafeImportPage[];
  pendingWindow?: {
    limit: number;
    outcome: PendingWindowOutcome;
    refusal?: Exclude<SafeImportPage["status"], "ok">;
  };
  discovery?: {
    outcome: HistoryDiscoveryOutcome;
    transport: "job" | "direct";
    refusal?: Exclude<SafeImportPage["status"], "ok">;
  };
}
/** One nonce-filtered prefix; identical proposal hashes never establish approval freshness. */
export function pendingRefreshStop(
  pages: readonly SafeImportPage[],
  limit: number,
  now: number,
): Exclude<PendingWindowOutcome, "failure"> | undefined {
  pendingRefreshPageLimitSchema.parse(limit);
  if (
    pages.length > limit ||
    new TextEncoder().encode(JSON.stringify(pages)).byteLength > IMPORT_JOB_LIMITS.storedBytes
  )
    throw new Error("Pending refresh window limit");
  const hashes = new Set<string>();
  for (const [index, page] of pages.entries()) {
    const previous = pages[index - 1];
    if (
      page.kind !== "pending" ||
      page.status !== "ok" ||
      page.rejected !== 0 ||
      page.duplicates !== 0 ||
      page.nonceFloor === undefined ||
      !Number.isFinite(Date.parse(page.retrievedAt)) ||
      Date.parse(page.retrievedAt) > now ||
      (index === 0
        ? page.offset !== 0
        : !previous ||
          previous.nextOffset !== page.offset ||
          previous.chainId !== page.chainId ||
          previous.safe !== page.safe ||
          previous.nonceFloor !== page.nonceFloor ||
          Date.parse(page.retrievedAt) < Date.parse(previous.retrievedAt))
    )
      throw new Error("Pending refresh context changed");
    for (const row of page.rows) {
      if (hashes.has(row.proposal.safeTxHash)) throw new Error("Pending refresh source shifted");
      hashes.add(row.proposal.safeTxHash);
    }
    if (!page.hasMore && page.nextOffset === null) {
      if (index !== pages.length - 1)
        throw new Error("Pending refresh continued beyond source end");
      return "source_end";
    }
  }
  return pages.length === limit ? "loaded_range" : undefined;
}
/** Exact same-window evidence only. A stop hint never verifies execution or quorum. */
export function historyDiscoveryStop(
  pages: readonly SafeImportPage[],
  anchors: readonly string[],
  now: number,
): Exclude<HistoryDiscoveryOutcome, "failure"> | undefined {
  historyDiscoveryAnchorsSchema.parse(anchors);
  if (pages.length > IMPORT_JOB_LIMITS.pagesPerKind)
    throw new Error("History discovery page limit");
  if (new TextEncoder().encode(JSON.stringify(pages)).byteLength > IMPORT_JOB_LIMITS.storedBytes)
    throw new Error("History discovery byte limit");
  const hashes = new Set<string>();
  for (const [index, page] of pages.entries()) {
    const previous = pages[index - 1];
    if (
      page.kind !== "history" ||
      page.status !== "ok" ||
      page.rejected !== 0 ||
      page.duplicates !== 0 ||
      page.nonceFloor !== undefined ||
      !Number.isFinite(Date.parse(page.retrievedAt)) ||
      Date.parse(page.retrievedAt) > now ||
      (index === 0
        ? page.offset !== 0
        : !previous ||
          previous.nextOffset !== page.offset ||
          previous.chainId !== page.chainId ||
          previous.safe !== page.safe ||
          Date.parse(page.retrievedAt) < Date.parse(previous.retrievedAt))
    )
      throw new Error("History discovery context changed");
    for (const row of page.rows) {
      if (hashes.has(row.proposal.safeTxHash)) throw new Error("History discovery source shifted");
      hashes.add(row.proposal.safeTxHash);
    }
    const stop = page.rows.some((row) => anchors.includes(row.proposal.safeTxHash))
      ? "checkpoint_overlap"
      : !page.hasMore && page.nextOffset === null
        ? "source_end"
        : undefined;
    if (stop) {
      if (index !== pages.length - 1) throw new Error("History discovery continued beyond stop");
      return stop;
    }
  }
  return pages.length === IMPORT_JOB_LIMITS.pagesPerKind ? "bounded_incomplete" : undefined;
}
export const importJobCreateSchema = importJobScopeSchema
  .extend({
    purpose: importJobPurposeSchema.optional(),
    nonceFloor: safeImportPageSchema.shape.nonceFloor,
    pendingPageLimit: pendingRefreshPageLimitSchema.optional(),
    historyAnchors: historyDiscoveryAnchorsSchema.optional(),
  })
  .refine(
    (value) =>
      value.pendingPageLimit === undefined ||
      (value.purpose === "visible-pending-refresh" && value.nonceFloor !== undefined),
    "A pending window requires its filtered pending purpose",
  )
  .refine(
    (value) => value.nonceFloor === undefined || value.purpose === "visible-pending-refresh",
    "A nonce floor requires a visible pending refresh",
  )
  .refine(
    (value) =>
      (value.purpose === "visible-history-discovery") === (value.historyAnchors !== undefined),
    "History discovery requires its explicit checkpoint hashes",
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
  .extend({
    page: safeImportPageSchema.optional(),
    pendingPageLimit: pendingRefreshPageLimitSchema.optional(),
    discovery: historyDiscoveryOutcomeSchema.optional(),
  })
  .superRefine((value, context) => {
    if (
      value.pendingPageLimit !== undefined &&
      (value.discovery !== undefined ||
        (value.page && (value.page.kind !== "pending" || value.page.nonceFloor === undefined)))
    )
      context.addIssue({
        code: "custom",
        message: "Pending window response requires its filtered Pending evidence",
      });
    if (value.discovery && value.state === "running")
      context.addIssue({ code: "custom", message: "Running discovery cannot claim a stop" });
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
