import { bytesToHex, type Hex } from "viem";
import { z } from "zod";
import { parseProposal, proposalSchema } from "./index.js";
import {
  safeImportPageSchema,
  safeImportQuerySchema,
  safeImportRowSchema,
  type SafeImportPage,
} from "./safe-import.js";

export const RETAINED_IMPORT_LIMITS = Object.freeze({
  ttlMs: 7 * 24 * 60 * 60 * 1000,
  captures: 2,
  pagesPerCapture: 20,
  rowsPerCapture: 40,
  proposals: 80,
  captureBytes: 2 * 1024 * 1024,
  storedBytes: 8 * 1024 * 1024,
  requestBytes: 1024 * 1024,
  responseBytes: 1024 * 1024,
  scopes: 64,
  observationsPerResponse: 2,
  observations: 40,
});
const hash = z
  .string()
  .regex(/^0x[0-9a-f]{64}$/)
  .transform((value): Hex => `0x${value.slice(2)}`);
const date = z.string().max(40).pipe(z.iso.datetime());
const generation = z
  .number()
  .int()
  .nonnegative()
  .max(Number.MAX_SAFE_INTEGER - 1);
const bounded = <T extends z.ZodType>(schema: T, maximum: number) =>
  z
    .unknown()
    .refine((value) => Array.isArray(value) && value.length <= maximum, { abort: true })
    .pipe(z.array(schema));
export const retainedImportScopeSchema = safeImportQuerySchema.pick({ chainId: true, safe: true });
export type RetainedImportScope = z.infer<typeof retainedImportScopeSchema>;
export const retainedCaptureIdSchema = z.uuid();
const retainedCaptureStateSchema = z.enum(["partial", "complete", "cancelled"]);
export const retainedCaptureStartSchema = z.strictObject({
  scope: retainedImportScopeSchema,
  captureId: retainedCaptureIdSchema,
  capability: z.uuid(),
  reservationId: z.uuid(),
  expiresAt: date,
});
export type RetainedCaptureStart = z.infer<typeof retainedCaptureStartSchema>;
export const retainedPageWriteSchema = z.strictObject({ generation, page: safeImportPageSchema });
export const retainedCaptureFenceSchema = z.strictObject({ generation });
export const retainedPageQuerySchema = safeImportQuerySchema.pick({ kind: true, offset: true });
export const retainedTransactionQuerySchema = z.strictObject({
  offset: z
    .number()
    .int()
    .nonnegative()
    .max(RETAINED_IMPORT_LIMITS.observations - 2)
    .refine((value) => value % RETAINED_IMPORT_LIMITS.observationsPerResponse === 0)
    .default(0),
});
export const retainedProposalHashSchema = hash;
export const retainedImportRowReferenceSchema = z
  .strictObject({
    ...safeImportRowSchema.shape,
    proposal: hash,
  })
  .superRefine((row, ctx) => {
    if (
      row.approvalCandidates.length + row.invalidApprovals + row.unsupportedApprovals !==
      row.examinedApprovals
    )
      ctx.addIssue({ code: "custom", message: "Retained approval accounting disagrees" });
  });
export type RetainedImportRowReference = z.infer<typeof retainedImportRowReferenceSchema>;
export const retainedPageReferenceSchema = z.strictObject({
  ...safeImportPageSchema.shape,
  rows: bounded(retainedImportRowReferenceSchema, 2),
});
export type RetainedPageReference = z.infer<typeof retainedPageReferenceSchema>;
export const retainedCaptureDescriptorSchema = z
  .strictObject({
    captureId: retainedCaptureIdSchema,
    startedAt: date,
    expiresAt: date,
    generation,
    state: retainedCaptureStateSchema,
    pages: bounded(
      z.strictObject({
        kind: z.enum(["pending", "history"]),
        offset: safeImportQuerySchema.shape.offset,
        retrievedAt: date,
        status: safeImportPageSchema.shape.status,
        rows: z.number().int().min(0).max(2),
        hasMore: z.boolean(),
      }),
      RETAINED_IMPORT_LIMITS.pagesPerCapture,
    ),
  })
  .superRefine((capture, ctx) => {
    const started = Date.parse(capture.startedAt);
    const expires = Date.parse(capture.expiresAt);
    if (expires <= started || expires > started + RETAINED_IMPORT_LIMITS.ttlMs)
      ctx.addIssue({
        code: "custom",
        message: "Retained capture lifetime exceeds its fixed limit",
      });
    if (
      capture.pages.reduce((count, page) => count + page.rows, 0) >
      RETAINED_IMPORT_LIMITS.rowsPerCapture
    )
      ctx.addIssue({ code: "custom", message: "Retained capture row limit" });
    const keys = capture.pages.map((page) => `${page.kind}:${page.offset}`);
    if (new Set(keys).size !== keys.length)
      ctx.addIssue({ code: "custom", message: "Retained capture repeats a page" });
  });
export type RetainedCaptureDescriptor = z.infer<typeof retainedCaptureDescriptorSchema>;
export const retainedCaptureListSchema = z
  .strictObject({
    schemaVersion: z.literal("safu.retained-captures.v1"),
    scope: retainedImportScopeSchema,
    captures: bounded(retainedCaptureDescriptorSchema, RETAINED_IMPORT_LIMITS.captures),
  })
  .superRefine((value, ctx) => {
    if (new Set(value.captures.map((capture) => capture.captureId)).size !== value.captures.length)
      ctx.addIssue({ code: "custom", message: "Retained capture IDs repeat" });
  });
export const retainedCaptureReadSchema = z
  .strictObject({
    schemaVersion: z.literal("safu.retained-capture.v1"),
    scope: retainedImportScopeSchema,
    capture: retainedCaptureDescriptorSchema,
    page: safeImportPageSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (
      value.page &&
      (value.page.chainId !== value.scope.chainId || value.page.safe !== value.scope.safe)
    )
      ctx.addIssue({ code: "custom", message: "Retained page scope disagrees" });
  });
export const retainedTransactionReadSchema = z
  .strictObject({
    schemaVersion: z.literal("safu.retained-transaction.v1"),
    scope: retainedImportScopeSchema,
    proposal: proposalSchema,
    offset: retainedTransactionQuerySchema.shape.offset,
    observations: bounded(
      z.strictObject({
        captureId: retainedCaptureIdSchema,
        captureState: retainedCaptureStateSchema,
        expiresAt: date,
        kind: z.enum(["pending", "history"]),
        offset: safeImportQuerySchema.shape.offset,
        retrievedAt: date,
        hasMore: safeImportPageSchema.shape.hasMore,
        record: retainedImportRowReferenceSchema,
      }),
      RETAINED_IMPORT_LIMITS.observationsPerResponse,
    ),
    nextOffset: retainedTransactionQuerySchema.shape.offset.nullable(),
  })
  .superRefine((value, ctx) => {
    if (
      value.proposal.chainId !== value.scope.chainId ||
      value.proposal.safe !== value.scope.safe ||
      value.observations.length === 0 ||
      value.observations.some(
        (entry) =>
          entry.record.proposal !== value.proposal.safeTxHash ||
          entry.record.source.isExecuted !== (entry.kind === "history"),
      ) ||
      (value.nextOffset !== null &&
        (value.observations.length !== RETAINED_IMPORT_LIMITS.observationsPerResponse ||
          value.nextOffset !== value.offset + RETAINED_IMPORT_LIMITS.observationsPerResponse))
    )
      ctx.addIssue({ code: "custom", message: "Retained transaction context disagrees" });
  });

/** Only canonical source-import pages can enter the retained proposal collection. */
export function parseRetainedImportPage(input: unknown): SafeImportPage {
  const page = safeImportPageSchema.parse(input);
  for (const row of page.rows) parseProposal(row.proposal);
  return page;
}

/** SHA-256 replay digest of the normalized source page, including its source claims. */
export async function parseRetainedImportPageWithDigest(input: unknown) {
  const page = parseRetainedImportPage(input);
  const bytes = new TextEncoder().encode(JSON.stringify(page));
  const digest = bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
  return { page, digest, byteLength: bytes.byteLength };
}

export function retainedImportObjectName(input: unknown): string {
  const scope = retainedImportScopeSchema.parse(input);
  return `retained-imports-v1:${scope.chainId}:${scope.safe.toLowerCase()}`;
}
