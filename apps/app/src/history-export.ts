import { proposalSchema, safeTransactionSchema } from "@safu/core";
import {
  SAFE_IMPORT_LIMITS,
  safeImportPageSchema,
  safeImportRowSchema,
  type SafeImportPage,
} from "@safu/core/safe-import";
import {
  SAFE_TRANSFER_ACTIVITY_LIMITS,
  safeTransferActivityPageSchema,
  safeTransferActivityQuerySchema,
  safeTransferActivityReferenceKey,
  safeTransferActivityRowSchema,
  type SafeTransferActivityPage,
  type SafeTransferActivityQuery,
} from "@safu/core/safe-transfer-activity";
import { z } from "zod";
import type { HistoryRecord } from "./history-feed.js";
import { normalizeHistoryFilter, type HistoryFilter } from "./history-filter.js";
import {
  activityObservationKey,
  safeActivityEntrySchema,
  type SafeActivityEntry,
} from "./safe-activity.js";

export const OBSERVED_HISTORY_EXPORT_VERSION = "safu.observed-history.v2";
export const OBSERVED_HISTORY_EXPORT_MAX_RECORDS =
  SAFE_IMPORT_LIMITS.pages * 2 * SAFE_IMPORT_LIMITS.pageSize +
  SAFE_TRANSFER_ACTIVITY_LIMITS.pageSize;
export const OBSERVED_HISTORY_EXPORT_MAX_BYTES = 8 * 1024 * 1024;

const date = z
  .string()
  .max(40)
  .pipe(z.iso.datetime({ offset: true }));
const hash = z.string().regex(/^0x[0-9a-f]{64}$/);
const uint = safeTransactionSchema.shape.nonce;
const address = safeTransactionSchema.shape.to;
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const pageStatus = z.enum(["ok", "unsupported", "unavailable", "rate_limited", "auth_required"]);
const observationRole = z.enum([
  "ordinary",
  "latest-history-head",
  "retained-history",
  "transient",
]);
type HistoryExportObservation = SafeActivityEntry | { role: "transient"; page: SafeImportPage };

const filterSchema = z
  .strictObject({
    kind: z.enum(["multisig", "incoming"]).optional(),
    query: z.string().min(1).max(256).optional(),
  })
  .refine((filter) => filter.kind !== undefined || filter.query !== undefined);

const multisigCoverageSchema = z.strictObject({
  role: observationRole,
  kind: z.literal("history"),
  offset: z.number().int().min(0).max(SAFE_IMPORT_LIMITS.maxOffset),
  source: z.literal("safe-transaction-service"),
  retrievedAt: date,
  status: pageStatus,
  coverage: z.literal("source-page"),
  examined: z.number().int().min(0).max(SAFE_IMPORT_LIMITS.pageSize),
  rejected: z.number().int().min(0).max(SAFE_IMPORT_LIMITS.pageSize),
  duplicates: z.number().int().min(0).max(SAFE_IMPORT_LIMITS.pageSize),
  nextOffset: z.number().int().positive().max(SAFE_IMPORT_LIMITS.maxOffset).nullable(),
  hasMore: z.boolean(),
});

const incomingCoveragePageSchema = z.strictObject({
  source: z.literal("safe-transaction-service"),
  retrievedAt: date,
  status: pageStatus,
  coverage: z.literal("newest-source-page"),
  sourceCount: count.nullable(),
  examined: z.number().int().min(0).max(SAFE_TRANSFER_ACTIVITY_LIMITS.pageSize),
  rejected: z.number().int().min(0).max(SAFE_TRANSFER_ACTIVITY_LIMITS.pageSize),
  unsupported: z.number().int().min(0).max(SAFE_TRANSFER_ACTIVITY_LIMITS.pageSize),
  duplicates: z.number().int().min(0).max(SAFE_TRANSFER_ACTIVITY_LIMITS.pageSize),
  conflicts: z.number().int().min(0).max(SAFE_TRANSFER_ACTIVITY_LIMITS.pageSize),
  hasMore: z.boolean(),
  partial: z.boolean(),
});

const incomingCoverageSchema = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("idle") }),
  z.strictObject({ state: z.literal("loading") }),
  z.strictObject({ state: z.literal("error") }),
  z.strictObject({
    state: z.literal("ready"),
    stale: z.boolean(),
    refreshing: z.boolean(),
    page: incomingCoveragePageSchema,
  }),
]);

const approvalMetadataSchema = z.strictObject({
  owner: address,
  signatureHash: hash,
  submissionDate: date,
});
const multisigSourceSchema = z.strictObject({
  isExecuted: z.boolean(),
  isSuccessful: z.boolean().nullable(),
  transactionHash: hash.nullable(),
  blockNumber: uint.nullable(),
  submissionDate: date.nullable(),
  executionDate: date.nullable(),
  proposer: address.optional(),
  approvalMetadata: z
    .array(approvalMetadataSchema)
    .max(SAFE_IMPORT_LIMITS.confirmations)
    .optional(),
});

const multisigRecordSchema = z.strictObject({
  kind: z.literal("multisig"),
  identity: z.strictObject({
    kind: z.literal("safe-transaction"),
    safeTxHash: hash,
  }),
  proposal: proposalSchema,
  source: multisigSourceSchema,
  approvals: z.strictObject({
    examined: z.number().int().min(0).max(SAFE_IMPORT_LIMITS.confirmations),
    invalid: z.number().int().min(0).max(SAFE_IMPORT_LIMITS.confirmations),
    unsupported: z.number().int().min(0).max(SAFE_IMPORT_LIMITS.confirmations),
  }),
  sourcePage: z.strictObject({
    role: observationRole,
    offset: multisigCoverageSchema.shape.offset,
    retrievedAt: date,
  }),
});

const incomingRecordSchema = z.strictObject({
  kind: z.literal("incoming"),
  identity: z.strictObject({
    kind: z.literal("incoming-transfer"),
    transactionHash: hash,
    sourceIdentity: z.union([
      z.strictObject({ kind: z.literal("log"), logIndex: count }),
      z.strictObject({
        kind: z.literal("trace"),
        traceAddress: z.array(count).max(SAFE_TRANSFER_ACTIVITY_LIMITS.traceDepth),
      }),
    ]),
  }),
  transfer: safeTransferActivityRowSchema,
  sourcePage: z.strictObject({ retrievedAt: date }),
});

const recordSchema = z.discriminatedUnion("kind", [multisigRecordSchema, incomingRecordSchema]);

export const observedHistoryExportSchema = z
  .strictObject({
    schemaVersion: z.literal(OBSERVED_HISTORY_EXPORT_VERSION),
    scope: safeTransferActivityQuerySchema,
    filter: filterSchema.nullable(),
    browserExportedAt: date,
    browserExportedAtAuthority: z.literal("untrusted-browser-clock"),
    completeAccountHistory: z.literal(false),
    coverage: z.strictObject({
      multisig: z.array(multisigCoverageSchema).max(SAFE_IMPORT_LIMITS.pages * 2),
      multisigLatestAttempt: multisigCoverageSchema.nullable(),
      incoming: incomingCoverageSchema,
    }),
    records: z.array(recordSchema).max(OBSERVED_HISTORY_EXPORT_MAX_RECORDS),
  })
  .superRefine((output, context) => {
    const observations = new Set<string>();
    for (const page of output.coverage.multisig) {
      const identity = `${page.offset}:${page.retrievedAt}`;
      if (observations.has(identity))
        context.addIssue({
          code: "custom",
          path: ["coverage", "multisig"],
          message: "Duplicate observation",
        });
      observations.add(identity);
    }
    const identities = new Set<string>();
    for (const [index, record] of output.records.entries()) {
      if (
        record.kind === "multisig" &&
        !output.coverage.multisig.some(
          (page) =>
            page.role === record.sourcePage.role &&
            page.offset === record.sourcePage.offset &&
            page.retrievedAt === record.sourcePage.retrievedAt,
        )
      )
        context.addIssue({
          code: "custom",
          path: ["records", index],
          message: "Unobserved source page",
        });
      if (
        record.kind === "multisig" &&
        (record.proposal.chainId !== output.scope.chainId ||
          record.proposal.safe !== output.scope.safe)
      )
        context.addIssue({ code: "custom", path: ["records", index], message: "Foreign proposal" });
      if (record.kind === "incoming" && record.transfer.to !== output.scope.safe)
        context.addIssue({ code: "custom", path: ["records", index], message: "Foreign transfer" });
      const identity =
        record.kind === "multisig"
          ? `multisig:${record.identity.safeTxHash}`
          : `incoming:${record.identity.transactionHash}:${record.identity.sourceIdentity.kind}:${
              record.identity.sourceIdentity.kind === "log"
                ? record.identity.sourceIdentity.logIndex
                : record.identity.sourceIdentity.traceAddress.join(",")
            }`;
      if (identities.has(identity))
        context.addIssue({ code: "custom", path: ["records", index], message: "Duplicate record" });
      identities.add(identity);
    }
  });

export type ObservedHistoryExport = z.infer<typeof observedHistoryExportSchema>;
export type HistoryExportIncomingState =
  | { kind: "idle" | "loading" | "error" }
  | {
      kind: "ready";
      page: SafeTransferActivityPage;
      stale: boolean;
      refreshing: boolean;
    };

export class ObservedHistoryExportError extends Error {
  constructor(message = "Observed History could not be exported.") {
    super(message);
    this.name = "ObservedHistoryExportError";
  }
}

function same(left: unknown, right: unknown) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function multisigCoverage(
  page: SafeImportPage,
  role: SafeActivityEntry["role"] | "transient" = "transient",
) {
  const {
    kind,
    offset,
    source,
    retrievedAt,
    status,
    coverage,
    examined,
    rejected,
    duplicates,
    nextOffset,
    hasMore,
  } = page;
  return {
    role: observationRole.parse(role),
    kind,
    offset,
    source,
    retrievedAt,
    status,
    coverage,
    examined,
    rejected,
    duplicates,
    nextOffset,
    hasMore,
  };
}

function incomingCoverage(page: SafeTransferActivityPage) {
  const {
    source,
    retrievedAt,
    status,
    coverage,
    sourceCount,
    examined,
    rejected,
    unsupported,
    duplicates,
    conflicts,
    hasMore,
    partial,
  } = page;
  return {
    source,
    retrievedAt,
    status,
    coverage,
    sourceCount,
    examined,
    rejected,
    unsupported,
    duplicates,
    conflicts,
    hasMore,
    partial,
  };
}

function canonicalIncomingState(state: HistoryExportIncomingState) {
  if (state.kind !== "ready") return { state: state.kind } as const;
  const page = safeTransferActivityPageSchema.parse(state.page);
  return {
    state: "ready" as const,
    stale: state.stale,
    refreshing: state.refreshing,
    page: incomingCoverage(page),
  };
}

export function createObservedHistoryExport(input: {
  scope: SafeTransferActivityQuery;
  filter?: HistoryFilter | undefined;
  browserExportedAt: string;
  multisigObservations: readonly HistoryExportObservation[];
  multisigLatestAttempt?: SafeImportPage | undefined;
  incomingState: HistoryExportIncomingState;
  records: readonly HistoryRecord[];
}): ObservedHistoryExport {
  if (input.records.length > OBSERVED_HISTORY_EXPORT_MAX_RECORDS)
    throw new ObservedHistoryExportError("Too many observed History records to export.");
  if (input.multisigObservations.length > SAFE_IMPORT_LIMITS.pages * 2)
    throw new ObservedHistoryExportError("Too many observed History source pages to export.");
  try {
    const scope = safeTransferActivityQuerySchema.parse(input.scope);
    const filter = normalizeHistoryFilter(input.filter) ?? null;
    const observations = input.multisigObservations.map((entry) =>
      entry.role === "transient"
        ? z.strictObject({ role: z.literal("transient"), page: safeImportPageSchema }).parse(entry)
        : safeActivityEntrySchema.parse(entry),
    );
    const pages = observations.map(({ page }) => page);
    if (
      pages.some(
        (page) =>
          page.kind !== "history" || page.chainId !== scope.chainId || page.safe !== scope.safe,
      )
    )
      throw new ObservedHistoryExportError();
    const pageByIdentity = new Map(
      observations.map((entry) => [activityObservationKey(entry.page), entry]),
    );
    if (pageByIdentity.size !== pages.length) throw new ObservedHistoryExportError();
    const latestAttempt = input.multisigLatestAttempt
      ? safeImportPageSchema.parse(input.multisigLatestAttempt)
      : undefined;
    if (
      latestAttempt &&
      (latestAttempt.kind !== "history" ||
        latestAttempt.chainId !== scope.chainId ||
        latestAttempt.safe !== scope.safe ||
        latestAttempt.status === "ok")
    )
      throw new ObservedHistoryExportError();

    const incomingPage =
      input.incomingState.kind === "ready"
        ? safeTransferActivityPageSchema.parse(input.incomingState.page)
        : undefined;
    if (
      incomingPage &&
      (incomingPage.chainId !== scope.chainId || incomingPage.safe !== scope.safe)
    )
      throw new ObservedHistoryExportError();

    const records = input.records.map((record) => {
      if (record.kind === "multisig") {
        const page = safeImportPageSchema.parse(record.page);
        const row = safeImportRowSchema.parse(record.row);
        const current = pageByIdentity.get(activityObservationKey(page));
        const currentPage = current?.page;
        const observed = currentPage?.rows.find(
          (candidate) => candidate.proposal.safeTxHash === row.proposal.safeTxHash,
        );
        if (
          !current ||
          !currentPage ||
          !same(currentPage, page) ||
          !observed ||
          !same(observed, row)
        )
          throw new ObservedHistoryExportError();
        return {
          kind: "multisig" as const,
          identity: {
            kind: "safe-transaction" as const,
            safeTxHash: row.proposal.safeTxHash,
          },
          proposal: row.proposal,
          source: row.source,
          approvals: {
            examined: row.examinedApprovals,
            invalid: row.invalidApprovals,
            unsupported: row.unsupportedApprovals,
          },
          sourcePage: { role: current.role, offset: page.offset, retrievedAt: page.retrievedAt },
        };
      }
      const transfer = safeTransferActivityRowSchema.parse(record.transfer);
      const reference = {
        ...scope,
        transactionHash: transfer.transactionHash,
        identity: transfer.identity,
      };
      const observed = incomingPage?.rows.find(
        (candidate) =>
          safeTransferActivityReferenceKey({
            ...scope,
            transactionHash: candidate.transactionHash,
            identity: candidate.identity,
          }) === safeTransferActivityReferenceKey(reference),
      );
      if (!incomingPage || incomingPage.status !== "ok" || !observed || !same(observed, transfer))
        throw new ObservedHistoryExportError();
      return {
        kind: "incoming" as const,
        identity: {
          kind: "incoming-transfer" as const,
          transactionHash: transfer.transactionHash,
          sourceIdentity: transfer.identity,
        },
        transfer,
        sourcePage: { retrievedAt: incomingPage.retrievedAt },
      };
    });

    const output = observedHistoryExportSchema.parse({
      schemaVersion: OBSERVED_HISTORY_EXPORT_VERSION,
      scope,
      filter,
      browserExportedAt: input.browserExportedAt,
      browserExportedAtAuthority: "untrusted-browser-clock",
      completeAccountHistory: false,
      coverage: {
        multisig: observations.map(({ page, role }) => multisigCoverage(page, role)),
        multisigLatestAttempt: latestAttempt ? multisigCoverage(latestAttempt) : null,
        incoming: canonicalIncomingState(input.incomingState),
      },
      records,
    });
    if (
      new TextEncoder().encode(JSON.stringify(output)).byteLength >
      OBSERVED_HISTORY_EXPORT_MAX_BYTES
    )
      throw new ObservedHistoryExportError("Observed History exceeds the 8 MiB export limit.");
    return output;
  } catch (failure) {
    if (failure instanceof ObservedHistoryExportError) throw failure;
    throw new ObservedHistoryExportError();
  }
}
