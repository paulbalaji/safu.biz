import { z } from "zod";
import { keccak256, zeroAddress, type Hex } from "viem";
import {
  MAX_CALLDATA_BYTES,
  ownerSignatureSchema,
  parseProposal,
  safeTransactionSchema,
  type OwnerSignature,
} from "./index.js";
import { assertSafeEoaSignature, recoverSafeEoaSigner } from "./ecdsa.js";

export const SAFE_IMPORT_LIMITS = Object.freeze({
  pageSize: 2,
  pages: 10,
  maxOffset: 18,
  responseBytes: 1_048_576,
  confirmations: 256,
});
const chainId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const address = z
  .string()
  .length(42)
  .pipe(z.lazy(() => safeTransactionSchema.shape.to));
const nonzeroAddress = address.refine((value) => value !== zeroAddress);
const hash = z
  .string()
  .length(66)
  .regex(/^0x[0-9a-fA-F]{64}$/)
  .transform((value): Hex => `0x${value.slice(2).toLowerCase()}`);
const date = z
  .string()
  .max(40)
  .pipe(z.iso.datetime({ offset: true }));
const count = z.number().int().min(0).max(SAFE_IMPORT_LIMITS.confirmations);
const pageCount = z.number().int().min(0).max(SAFE_IMPORT_LIMITS.pageSize);
const offset = z
  .number()
  .int()
  .min(0)
  .max(SAFE_IMPORT_LIMITS.maxOffset)
  .refine((value) => value % SAFE_IMPORT_LIMITS.pageSize === 0);
const uint = z.lazy(() => safeTransactionSchema.shape.nonce);
const array = <T extends z.ZodType>(element: T, maximum: number) =>
  z
    .unknown()
    .refine((value) => Array.isArray(value) && value.length <= maximum, { abort: true })
    .pipe(z.array(element));

export const safeImportQuerySchema = z.strictObject({
  chainId,
  safe: nonzeroAddress,
  kind: z.enum(["pending", "history"]),
  offset: offset.default(0),
});
export type SafeImportQuery = z.infer<typeof safeImportQuerySchema>;

// Structural projection only: neither this schema nor stored index data grants
// cryptographic, historical, current-owner or nonce authority.
const proposalShape = z.strictObject({
  schemaVersion: z.literal("safu.proposal.v1"),
  chainId,
  safe: nonzeroAddress,
  transaction: z.lazy(() => safeTransactionSchema),
  safeTxHash: hash,
});
const candidate = z.unknown().transform((input, context) => {
  if (
    !object(input) ||
    typeof input.signature !== "string" ||
    input.signature.length !== 132 ||
    typeof input.owner !== "string" ||
    input.owner.length !== 42
  ) {
    context.addIssue({ code: "custom", message: "Invalid imported approval candidate" });
    return z.NEVER;
  }
  const parsed = ownerSignatureSchema.safeParse(input);
  if (!parsed.success || parsed.data.owner === zeroAddress) {
    context.addIssue({ code: "custom", message: "Invalid imported approval candidate" });
    return z.NEVER;
  }
  try {
    assertSafeEoaSignature(parsed.data.signature);
  } catch {
    context.addIssue({ code: "custom", message: "Invalid imported approval candidate" });
    return z.NEVER;
  }
  return parsed.data;
});
export const safeImportApprovalMetadataSchema = z.strictObject({
  owner: nonzeroAddress,
  signatureHash: hash,
  submissionDate: date,
});
export const safeImportRowSchema = z
  .strictObject({
    proposal: proposalShape,
    approvalCandidates: array(candidate, SAFE_IMPORT_LIMITS.confirmations),
    examinedApprovals: count,
    invalidApprovals: count,
    unsupportedApprovals: count,
    source: z.strictObject({
      isExecuted: z.boolean(),
      isSuccessful: z.boolean().nullable(),
      transactionHash: hash.nullable(),
      blockNumber: uint.nullable(),
      submissionDate: date.nullable(),
      executionDate: date.nullable(),
      proposer: nonzeroAddress.optional(),
      approvalMetadata: array(
        safeImportApprovalMetadataSchema,
        SAFE_IMPORT_LIMITS.confirmations,
      ).optional(),
    }),
  })
  .superRefine((row, context) => {
    if (
      row.approvalCandidates.length + row.invalidApprovals + row.unsupportedApprovals !==
      row.examinedApprovals
    )
      context.addIssue({ code: "custom", message: "Imported approval accounting disagrees" });
  });
export type SafeImportRow = z.infer<typeof safeImportRowSchema>;

export const safeImportTransactionQuerySchema = z.strictObject({
  chainId,
  safe: nonzeroAddress,
  safeTxHash: hash,
});
export type SafeImportTransactionQuery = z.infer<typeof safeImportTransactionQuerySchema>;
export const safeImportTransactionSchema = z
  .strictObject({
    schemaVersion: z.literal("safu.safe-import-transaction.v1"),
    ...safeImportTransactionQuerySchema.shape,
    source: z.literal("safe-transaction-service"),
    retrievedAt: date,
    status: z.enum(["ok", "unsupported", "unavailable", "rate_limited", "auth_required"]),
    row: safeImportRowSchema.nullable(),
  })
  .superRefine((value, context) => {
    if (
      (value.status === "ok") !== (value.row !== null) ||
      (value.row !== null &&
        (value.row.proposal.chainId !== value.chainId ||
          value.row.proposal.safe !== value.safe ||
          value.row.proposal.safeTxHash !== value.safeTxHash ||
          value.row.source.isExecuted))
    )
      context.addIssue({ code: "custom", message: "Imported transaction context disagrees" });
  });
export type SafeImportTransaction = z.infer<typeof safeImportTransactionSchema>;

export const safeImportPageSchema = z
  .strictObject({
    schemaVersion: z.literal("safu.safe-import.v1"),
    chainId,
    safe: nonzeroAddress,
    kind: z.enum(["pending", "history"]),
    /** Only a visible pending-head observation; never an ordinary offset cursor. */
    nonceFloor: uint.optional(),
    offset,
    source: z.literal("safe-transaction-service"),
    retrievedAt: date,
    status: z.enum(["ok", "unsupported", "unavailable", "rate_limited", "auth_required"]),
    coverage: z.literal("source-page"),
    rows: array(safeImportRowSchema, SAFE_IMPORT_LIMITS.pageSize),
    examined: pageCount,
    rejected: pageCount,
    duplicates: pageCount,
    nextOffset: offset.refine((value) => value > 0).nullable(),
    hasMore: z.boolean(),
  })
  .superRefine((page, context) => {
    const nonceFloor = page.nonceFloor;
    const expectedNext =
      page.hasMore && page.offset < SAFE_IMPORT_LIMITS.maxOffset
        ? page.offset + SAFE_IMPORT_LIMITS.pageSize
        : null;
    if (
      page.nextOffset !== expectedNext ||
      (nonceFloor !== undefined &&
        (page.kind !== "pending" ||
          page.offset !== 0 ||
          page.rows.some((row) => BigInt(row.proposal.transaction.nonce) < BigInt(nonceFloor)))) ||
      page.rows.length + page.rejected + page.duplicates !== page.examined ||
      (page.hasMore && page.examined !== SAFE_IMPORT_LIMITS.pageSize) ||
      (page.status !== "ok" && (page.examined !== 0 || page.hasMore)) ||
      new Set(page.rows.map((row) => row.proposal.safeTxHash)).size !== page.rows.length ||
      page.rows.some(
        (row) =>
          row.proposal.chainId !== page.chainId ||
          row.proposal.safe !== page.safe ||
          row.source.isExecuted !== (page.kind === "history"),
      )
    )
      context.addIssue({
        code: "custom",
        message: "Imported page context or accounting disagrees",
      });
  });
export type SafeImportPage = z.infer<typeof safeImportPageSchema>;

export class SafeImportError extends Error {
  readonly code = "invalid_safe_import";
  constructor() {
    super("Imported Safe activity is invalid or exceeds supported limits");
    this.name = "SafeImportError";
  }
}
function object(input: unknown): input is Record<string, unknown> {
  return input !== null && typeof input === "object" && !Array.isArray(input);
}
const rawRowSchema = z.object({
  safe: nonzeroAddress,
  to: address,
  value: uint,
  data: z
    .string()
    .max(2 + MAX_CALLDATA_BYTES * 2)
    .nullable(),
  operation: z.union([z.literal(0), z.literal(1)]),
  safeTxGas: uint,
  baseGas: uint,
  gasPrice: uint,
  gasToken: address.nullable(),
  refundReceiver: address.nullable(),
  nonce: uint,
  safeTxHash: hash,
  confirmations: array(z.unknown(), SAFE_IMPORT_LIMITS.confirmations),
  proposer: z.unknown().optional(),
  isExecuted: z.boolean(),
  isSuccessful: z.boolean().nullable(),
  transactionHash: hash.nullable(),
  blockNumber: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable(),
  submissionDate: date.nullable(),
  executionDate: date.nullable(),
});
const rawPageSchema = z.object({
  count: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  next: z.string().min(1).max(2048).nullable(),
  results: array(z.unknown(), SAFE_IMPORT_LIMITS.pageSize),
});

function normalizeSafeImportRow(
  inputRow: unknown,
  query: Pick<SafeImportQuery, "chainId" | "safe" | "kind">,
): SafeImportRow {
  const rawRow = rawRowSchema.parse(inputRow);
  if (rawRow.safe !== query.safe || rawRow.isExecuted !== (query.kind === "history"))
    throw new SafeImportError();
  const proposal = parseProposal({
    schemaVersion: "safu.proposal.v1",
    chainId: query.chainId,
    safe: rawRow.safe,
    safeTxHash: rawRow.safeTxHash,
    transaction: {
      to: rawRow.to,
      value: rawRow.value,
      data: rawRow.data ?? "0x",
      operation: rawRow.operation,
      safeTxGas: rawRow.safeTxGas,
      baseGas: rawRow.baseGas,
      gasPrice: rawRow.gasPrice,
      gasToken: rawRow.gasToken ?? zeroAddress,
      refundReceiver: rawRow.refundReceiver ?? zeroAddress,
      nonce: rawRow.nonce,
    },
  });
  const approvalCandidates: OwnerSignature[] = [];
  const importedApprovalMetadata: z.infer<typeof safeImportApprovalMetadataSchema>[] = [];
  let invalidApprovals = 0,
    unsupportedApprovals = 0;
  for (const confirmation of rawRow.confirmations) {
    if (
      !object(confirmation) ||
      typeof confirmation.signatureType !== "string" ||
      confirmation.signatureType.length > 40
    )
      invalidApprovals++;
    else if (confirmation.signatureType !== "EOA" && confirmation.signatureType !== "ETH_SIGN")
      unsupportedApprovals++;
    else {
      const parsed = candidate.safeParse({
        owner: confirmation.owner,
        signature: confirmation.signature,
      });
      if (parsed.success) {
        const v = parsed.data.signature.slice(-2);
        const native = v === "1f" || v === "20";
        if ((confirmation.signatureType === "ETH_SIGN") === native) {
          approvalCandidates.push(parsed.data);
          const submissionDate = date.safeParse(confirmation.submissionDate);
          if (submissionDate.success)
            importedApprovalMetadata.push({
              owner: parsed.data.owner,
              signatureHash: keccak256(parsed.data.signature),
              submissionDate: submissionDate.data,
            });
        } else invalidApprovals++;
      } else invalidApprovals++;
    }
  }
  const proposer = nonzeroAddress.safeParse(rawRow.proposer);
  return {
    proposal,
    approvalCandidates,
    examinedApprovals: rawRow.confirmations.length,
    invalidApprovals,
    unsupportedApprovals,
    source: {
      isExecuted: rawRow.isExecuted,
      isSuccessful: rawRow.isSuccessful,
      transactionHash: rawRow.transactionHash,
      blockNumber: rawRow.blockNumber?.toString() ?? null,
      submissionDate: rawRow.submissionDate,
      executionDate: rawRow.executionDate,
      ...(proposer.success ? { proposer: proposer.data } : {}),
      ...(importedApprovalMetadata.length > 0
        ? { approvalMetadata: importedApprovalMetadata }
        : {}),
    },
  };
}

/** One hash-bound pending observation; no pagination or authorization claim. */
export function normalizeSafeImportTransaction(
  input: unknown,
  queryInput: unknown,
  retrievedAt: string,
): SafeImportTransaction {
  try {
    const query = safeImportTransactionQuerySchema.parse(queryInput);
    const row = normalizeSafeImportRow(input, { ...query, kind: "pending" });
    return safeImportTransactionSchema.parse({
      schemaVersion: "safu.safe-import-transaction.v1",
      ...query,
      source: "safe-transaction-service",
      retrievedAt,
      status: "ok",
      row,
    });
  } catch {
    throw new SafeImportError();
  }
}

/** Normalize source rows, hashing their complete fields without recovering EOAs. */
export function normalizeSafeImportPage(
  input: unknown,
  queryInput: unknown,
  retrievedAt: string,
): SafeImportPage {
  try {
    const query = safeImportQuerySchema.parse(queryInput);
    const raw = rawPageSchema.parse(input);
    if (
      raw.count < query.offset + raw.results.length ||
      (raw.next !== null && raw.results.length !== SAFE_IMPORT_LIMITS.pageSize) ||
      (raw.next === null && raw.count > query.offset + raw.results.length)
    )
      throw new SafeImportError();
    const rows: SafeImportRow[] = [];
    const seen = new Set<string>();
    let rejected = 0,
      duplicates = 0;
    for (const inputRow of raw.results) {
      try {
        const row = normalizeSafeImportRow(inputRow, query);
        if (seen.has(row.proposal.safeTxHash)) {
          duplicates++;
          continue;
        }
        seen.add(row.proposal.safeTxHash);
        rows.push(row);
      } catch {
        rejected++;
      }
    }
    const hasMore = raw.next !== null;
    return safeImportPageSchema.parse({
      schemaVersion: "safu.safe-import.v1",
      ...query,
      source: "safe-transaction-service",
      retrievedAt,
      status: "ok",
      coverage: "source-page",
      rows,
      examined: raw.results.length,
      rejected,
      duplicates,
      hasMore,
      nextOffset:
        hasMore && query.offset < SAFE_IMPORT_LIMITS.maxOffset
          ? query.offset + SAFE_IMPORT_LIMITS.pageSize
          : null,
    });
  } catch {
    throw new SafeImportError();
  }
}

export interface SafeImportRecoveryOptions {
  signal?: { throwIfAborted(): void };
  /** Browser callers supply an abortable macrotask turn for real timer/event cancellation. */
  yield?: () => Promise<void>;
}
/** Verify every candidate before owner deduplication; makes no membership/quorum claim. */
export async function recoverSafeImportApprovals(
  input: unknown,
  options: SafeImportRecoveryOptions = {},
) {
  const signal = options.signal,
    yieldNext = options.yield;
  signal?.throwIfAborted();
  let row: SafeImportRow;
  try {
    row = safeImportRowSchema.parse(input);
    row.proposal = parseProposal(row.proposal);
  } catch {
    signal?.throwIfAborted();
    throw new SafeImportError();
  }
  signal?.throwIfAborted();
  const signatures = new Map<string, OwnerSignature>();
  let invalidApprovals = row.invalidApprovals,
    duplicates = 0;
  async function visit(index: number): Promise<void> {
    signal?.throwIfAborted();
    const entry = row.approvalCandidates[index];
    if (!entry) return;
    await yieldNext?.();
    signal?.throwIfAborted();
    let owner: string | undefined;
    try {
      owner = await recoverSafeEoaSigner(row.proposal.safeTxHash, entry.signature);
    } catch {
      signal?.throwIfAborted();
      invalidApprovals++;
    }
    signal?.throwIfAborted();
    if (owner !== undefined) {
      if (owner !== entry.owner) invalidApprovals++;
      else if (signatures.has(owner)) duplicates++;
      else signatures.set(owner, entry);
    }
    return visit(index + 1);
  }
  await visit(0);
  signal?.throwIfAborted();
  return {
    proposal: row.proposal,
    signatures: [...signatures.values()].sort((left, right) =>
      BigInt(left.owner) < BigInt(right.owner) ? -1 : 1,
    ),
    examinedApprovals: row.examinedApprovals,
    invalidApprovals,
    unsupportedApprovals: row.unsupportedApprovals,
    duplicates,
  };
}
