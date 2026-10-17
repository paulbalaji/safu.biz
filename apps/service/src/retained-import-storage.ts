import { z } from "zod";
import { ownerSignatureSchema, proposalSchema } from "@safu/core";
import { SAFE_IMPORT_LIMITS } from "@safu/core/safe-import";
import { zeroAddress, type Address } from "viem";
import {
  RETAINED_IMPORT_LIMITS as LIMITS,
  retainedCaptureIdSchema,
  retainedCaptureStartSchema,
  retainedImportScopeSchema,
  retainedImportRowReferenceSchema,
  retainedPageQuerySchema,
  retainedPageReferenceSchema,
  retainedProposalHashSchema,
} from "@safu/core/retained-imports";
import type {
  RetainedCapture,
  RetainedImportArchive,
  RetainedImportStorage,
} from "./retained-imports.js";

type Database = Pick<DurableObjectStorage, "get" | "put" | "delete">;
// Ingress admits canonical proposals, while public page/exact reads recheck the
// selected proposal hashes. Structural storage validation avoids rehashing every
// unrelated proposal on each transaction and alarm-scheduling read.
const storedProposalSchema = z.strictObject(proposalSchema.shape);
const INDEX = "retained-imports:index:v1";
const bounded = <T extends z.ZodType>(schema: T, maximum: number) =>
  z
    .unknown()
    .refine((value) => Array.isArray(value) && value.length <= maximum, { abort: true })
    .pipe(z.array(schema));
// Stored candidates were normalized at admission. Preserve their bounded field
// grammar and casing without rebuilding address checksums or EOA checks for
// unrelated observations. Selected public responses use the full core schemas.
const storedCandidateSchema = z.strictObject({
  owner: z
    .string()
    .length(42)
    .regex(/^0x[0-9a-fA-F]{40}$/)
    .refine((value) => value !== zeroAddress)
    .transform((value): Address => `0x${value.slice(2)}`),
  signature: ownerSignatureSchema.shape.signature,
});
const storedRowSchema = retainedImportRowReferenceSchema.safeExtend({
  approvalCandidates: bounded(storedCandidateSchema, SAFE_IMPORT_LIMITS.confirmations),
});
const storedPageSchema = retainedPageReferenceSchema.safeExtend({
  rows: bounded(storedRowSchema, SAFE_IMPORT_LIMITS.pageSize),
});
const indexSchema = z.strictObject({
  schemaVersion: z.literal("safu.retained-import-index.v1"),
  scope: retainedImportScopeSchema,
  captures: bounded(retainedCaptureIdSchema, LIMITS.captures),
  proposals: bounded(retainedProposalHashSchema, LIMITS.proposals),
});
const captureSchema = z.strictObject({
  ...retainedCaptureStartSchema.shape,
  startedAt: z.iso.datetime(),
  generation: z
    .number()
    .int()
    .nonnegative()
    .max(Number.MAX_SAFE_INTEGER - 1),
  state: z.enum(["partial", "complete", "cancelled"]),
  bytes: z.number().int().nonnegative().max(LIMITS.captureBytes),
  pages: bounded(
    z.strictObject({
      ...retainedPageQuerySchema.shape,
      digest: retainedProposalHashSchema,
      bytes: z.number().int().nonnegative().max(LIMITS.requestBytes),
    }),
    LIMITS.pagesPerCapture,
  ),
});
const captureKey = (id: string) => `retained-imports:capture:${id}`;
const proposalKey = (hash: string) => `retained-imports:proposal:${hash}`;
const pageKey = (captureId: string, page: { kind: string; offset: number }) =>
  `retained-imports:page:${captureId}:${page.kind}:${page.offset}`;
const encodedBytes = (input: unknown) => new TextEncoder().encode(JSON.stringify(input)).byteLength;
async function index(database: Database) {
  const stored = await database.get<unknown>(INDEX);
  return stored === undefined ? undefined : indexSchema.parse(stored);
}
function required(values: Map<string, unknown>, key: string) {
  const value = values.get(key);
  if (value === undefined) throw new Error("Retained import storage record is missing");
  return value;
}
async function captures(database: Database, ids: readonly string[]) {
  if (!ids.length) return [];
  const values = await database.get<unknown>(ids.map(captureKey));
  return ids.map((id) => {
    const capture = captureSchema.parse(required(values, captureKey(id)));
    if (capture.captureId !== id) throw new Error("Retained capture storage key disagrees");
    return capture;
  });
}
async function read(database: Database): Promise<RetainedImportArchive | undefined> {
  const saved = await index(database);
  if (!saved) return undefined;
  const metadata = await captures(database, saved.captures);
  const keys = [
    ...saved.proposals.map(proposalKey),
    ...metadata.flatMap((capture) => capture.pages.map((page) => pageKey(capture.captureId, page))),
  ];
  // At most 120 records; the index and two capture records were read separately.
  const values = keys.length ? await database.get<unknown>(keys) : new Map<string, unknown>();
  const proposals = saved.proposals.map((hash) => {
    const proposal = storedProposalSchema.parse(required(values, proposalKey(hash)));
    if (
      proposal.safeTxHash !== hash ||
      proposal.chainId !== saved.scope.chainId ||
      proposal.safe !== saved.scope.safe
    )
      throw new Error("Retained proposal storage key disagrees");
    return proposal;
  });
  const retained: RetainedCapture[] = metadata.map((capture) => {
    if (capture.scope.chainId !== saved.scope.chainId || capture.scope.safe !== saved.scope.safe)
      throw new Error("Retained capture storage scope disagrees");
    return {
      ...capture,
      pages: capture.pages.map(({ kind, offset, digest, bytes }) => {
        const page = storedPageSchema.parse(
          required(values, pageKey(capture.captureId, { kind, offset })),
        );
        if (
          page.kind !== kind ||
          page.offset !== offset ||
          page.chainId !== saved.scope.chainId ||
          page.safe !== saved.scope.safe
        )
          throw new Error("Retained page storage key or scope disagrees");
        return { digest, bytes, page };
      }),
    };
  });
  const state = { scope: saved.scope, captures: retained, proposals };
  if (encodedBytes(state) > LIMITS.storedBytes) throw new Error("Retained import storage limit");
  return state;
}
async function write(database: Database, state: RetainedImportArchive | undefined): Promise<void> {
  const previous = await index(database);
  const oldCaptures = previous ? await captures(database, previous.captures) : [];
  const oldKeys = [
    INDEX,
    ...(previous?.proposals.map(proposalKey) ?? []),
    ...oldCaptures.flatMap((capture) => [
      captureKey(capture.captureId),
      ...capture.pages.map((page) => pageKey(capture.captureId, page)),
    ]),
  ];
  if (!state) {
    await database.delete(oldKeys);
    return;
  }
  if (encodedBytes(state) > LIMITS.storedBytes) throw new Error("Retained import storage limit");
  const metadata = indexSchema.parse({
    schemaVersion: "safu.retained-import-index.v1",
    scope: state.scope,
    captures: state.captures.map((capture) => capture.captureId),
    proposals: state.proposals.map((proposal) => proposal.safeTxHash),
  });
  const entries: Record<string, unknown> = { [INDEX]: metadata };
  for (const capture of state.captures) {
    entries[captureKey(capture.captureId)] = captureSchema.parse({
      ...capture,
      pages: capture.pages.map(({ digest, bytes, page }) => ({
        digest,
        bytes,
        kind: page.kind,
        offset: page.offset,
      })),
    });
    for (const { page } of capture.pages)
      entries[pageKey(capture.captureId, page)] = storedPageSchema.parse(page);
  }
  for (const proposal of state.proposals)
    entries[proposalKey(proposal.safeTxHash)] = storedProposalSchema.parse(proposal);
  // Never put the aggregate 8 MiB state into one SQLite KV value (provider limit: 2 MB).
  // Proposal, page-reference and capture-metadata records are each comfortably below 1 MiB.
  if (Object.values(entries).some((value) => encodedBytes(value) > LIMITS.requestBytes))
    throw new Error("Retained import storage record limit");
  await database.put(entries);
  const removed = oldKeys.filter((key) => !(key in entries));
  if (removed.length) await database.delete(removed);
}

/** Atomic, bounded records in SQLite-backed DO KV; no production binding is activated here. */
export function retainedImportStorage(
  storage: Pick<DurableObjectStorage, "transaction" | "setAlarm" | "deleteAlarm">,
): RetainedImportStorage {
  return {
    read: () => storage.transaction(read),
    write: (value) => storage.transaction((transaction) => write(transaction, value)),
    atomic: (action) =>
      storage.transaction((transaction) =>
        action({
          read: () => read(transaction),
          write: (value) => write(transaction, value),
        }),
      ),
    alarm: async (at) => {
      if (at === undefined) await storage.deleteAlarm();
      else await storage.setAlarm(at);
    },
  };
}
