import { z } from "zod";
import { MAX_CALLDATA_BYTES, ownerSignatureSchema, proposalSchema } from "@safu/core";
import { SAFE_IMPORT_LIMITS, safeImportApprovalMetadataSchema } from "@safu/core/safe-import";
import { zeroAddress, type Address, type Hex } from "viem";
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
import { retainedArchiveByteLength } from "./retained-import-bytes.js";

type Database = Pick<DurableObjectStorage, "get" | "put" | "delete">;
// Ingress admits canonical proposals, while public page/exact reads recheck the
// selected proposal hashes. Structural storage validation avoids rehashing every
// unrelated proposal on each transaction and alarm-scheduling read.
const storedProposalSchema = z.strictObject(proposalSchema.shape);
// Stored calldata is already normalized at ingress. Preserve its bytes without
// rebuilding every unrelated transaction's large hex string on each read.
const storedProposalReadSchema = storedProposalSchema.safeExtend({
  transaction: storedProposalSchema.shape.transaction.safeExtend({
    data: z.custom<Hex>(
      (value) =>
        typeof value === "string" &&
        value.length <= 2 + MAX_CALLDATA_BYTES * 2 &&
        value.length % 2 === 0 &&
        /^0x[0-9a-f]*(?![\s\S])/.test(value),
    ),
  }),
});
const INDEX = "retained-imports:index:v1";
const bounded = <T extends z.ZodType>(schema: T, maximum: number) =>
  z
    .unknown()
    .refine((value) => Array.isArray(value) && value.length <= maximum, { abort: true })
    .pipe(z.array(schema));
export const SNAPSHOT_METADATA_ADDRESS_PROOF_LIMIT =
  LIMITS.captures *
  LIMITS.pagesPerCapture *
  SAFE_IMPORT_LIMITS.pageSize *
  SAFE_IMPORT_LIMITS.confirmations;

/**
 * Memoizes only canonical outputs already proved by the full shared address
 * schema. Exact canonical strings may skip repeating pure address normalization;
 * misses and noncanonical inputs always use that schema.
 */
export function createSnapshotMetadataAddressSchema(
  maximum = SNAPSHOT_METADATA_ADDRESS_PROOF_LIMIT,
) {
  if (!Number.isSafeInteger(maximum) || maximum < 1)
    throw new Error("Snapshot metadata address proof limit must be a positive safe integer");
  const proofs = new Set<Address>();
  return z
    .union([
      z.custom<Address>((value) => typeof value === "string" && proofs.has(value as Address)),
      safeImportApprovalMetadataSchema.shape.owner,
    ])
    .transform((value) => {
      if (!proofs.has(value)) {
        if (proofs.size >= maximum) {
          const oldest = proofs.values().next().value;
          if (oldest !== undefined) proofs.delete(oldest);
        }
        proofs.add(value);
      }
      return value;
    });
}
const snapshotMetadataAddressSchema = createSnapshotMetadataAddressSchema();
const snapshotApprovalMetadataSchema = safeImportApprovalMetadataSchema.safeExtend({
  owner: snapshotMetadataAddressSchema,
});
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
// SQLite returns plain data objects. Atomic snapshots can keep a candidate's
// identity only when its exact own data fields already equal the strict parser's
// output; the entire graph is frozen before the callback can observe it. Other
// shapes still use that parser, including signature normalization and key checks.
function canonicalStoredCandidate(value: unknown): value is z.infer<typeof storedCandidateSchema> {
  if (
    value === null ||
    typeof value !== "object" ||
    Object.getPrototypeOf(value) !== Object.prototype
  )
    return false;
  const keys = Reflect.ownKeys(value);
  if (keys.length !== 2 || keys[0] !== "owner" || keys[1] !== "signature") return false;
  const owner = Object.getOwnPropertyDescriptor(value, "owner"),
    signature = Object.getOwnPropertyDescriptor(value, "signature");
  if (
    !owner ||
    !signature ||
    !owner.enumerable ||
    !signature.enumerable ||
    !owner.configurable ||
    !signature.configurable ||
    !owner.writable ||
    !signature.writable
  )
    return false;
  const address: unknown = owner.value,
    bytes: unknown = signature.value;
  return (
    typeof address === "string" &&
    address.length === 42 &&
    address !== zeroAddress &&
    /^0x[0-9a-fA-F]{40}(?![\s\S])/.test(address) &&
    typeof bytes === "string" &&
    bytes.length === 132 &&
    /^0x[0-9a-f]{130}(?![\s\S])/.test(bytes)
  );
}
const storedRowSchema = retainedImportRowReferenceSchema.safeExtend({
  approvalCandidates: bounded(storedCandidateSchema, SAFE_IMPORT_LIMITS.confirmations),
});
const storedPageSchema = retainedPageReferenceSchema.safeExtend({
  rows: bounded(storedRowSchema, SAFE_IMPORT_LIMITS.pageSize),
});
const snapshotRowSchema = storedRowSchema.safeExtend({
  source: storedRowSchema.shape.source.safeExtend({
    approvalMetadata: bounded(
      snapshotApprovalMetadataSchema,
      SAFE_IMPORT_LIMITS.confirmations,
    ).optional(),
  }),
  approvalCandidates: bounded(
    z.union([
      z.custom<z.infer<typeof storedCandidateSchema>>(canonicalStoredCandidate),
      storedCandidateSchema,
    ]),
    SAFE_IMPORT_LIMITS.confirmations,
  ),
});
const snapshotPageSchema = storedPageSchema.safeExtend({
  rows: bounded(snapshotRowSchema, SAFE_IMPORT_LIMITS.pageSize),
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
async function read(
  database: Database,
  immutableSnapshot = false,
): Promise<RetainedImportArchive | undefined> {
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
    const proposal = storedProposalReadSchema.parse(required(values, proposalKey(hash)));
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
        const page = (immutableSnapshot ? snapshotPageSchema : storedPageSchema).parse(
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
  if (retainedArchiveByteLength(state, proposals, retained) > LIMITS.storedBytes)
    throw new Error("Retained import storage limit");
  return state;
}
function captureMetadata(capture: RetainedCapture) {
  return captureSchema.parse({
    ...capture,
    pages: capture.pages.map(({ digest, bytes, page }) => ({
      digest,
      bytes,
      kind: page.kind,
      offset: page.offset,
    })),
  });
}
function archiveKeys(state: RetainedImportArchive) {
  return [
    INDEX,
    ...state.proposals.map((proposal) => proposalKey(proposal.safeTxHash)),
    ...state.captures.flatMap((capture) => [
      captureKey(capture.captureId),
      ...capture.pages.map(({ page }) => pageKey(capture.captureId, page)),
    ]),
  ];
}
// Only transaction-local validated objects may be skipped by identity. Freezing
// their complete graph makes an in-place change fail rather than disappear from
// the delta. Nothing is retained across storage transactions or requests.
function freezeSnapshot<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeSnapshot(child);
    Object.freeze(value);
  }
  return value;
}
interface Snapshot {
  state: RetainedImportArchive | undefined;
}
async function write(
  database: Database,
  state: RetainedImportArchive | undefined,
  snapshot?: Snapshot,
): Promise<void> {
  const previous = snapshot ? undefined : await index(database);
  const oldCaptures = previous ? await captures(database, previous.captures) : [];
  const original = snapshot?.state;
  const oldKeys = snapshot
    ? original
      ? archiveKeys(original)
      : []
    : [
        INDEX,
        ...(previous?.proposals.map(proposalKey) ?? []),
        ...oldCaptures.flatMap((capture) => [
          captureKey(capture.captureId),
          ...capture.pages.map((page) => pageKey(capture.captureId, page)),
        ]),
      ];
  if (!state) {
    if (oldKeys.length) await database.delete(oldKeys);
    return;
  }
  const metadata = indexSchema.parse({
    schemaVersion: "safu.retained-import-index.v1",
    scope: state.scope,
    captures: state.captures.map((capture) => capture.captureId),
    proposals: state.proposals.map((proposal) => proposal.safeTxHash),
  });
  const entries: Record<string, unknown> = {};
  if (
    !original ||
    original.scope.chainId !== state.scope.chainId ||
    original.scope.safe !== state.scope.safe ||
    original.captures.length !== state.captures.length ||
    original.proposals.length !== state.proposals.length ||
    original.captures.some(
      (capture, position) => capture.captureId !== state.captures[position]?.captureId,
    ) ||
    original.proposals.some(
      (proposal, position) => proposal.safeTxHash !== state.proposals[position]?.safeTxHash,
    )
  )
    entries[INDEX] = metadata;
  const oldCaptureObjects = new Map(
    original?.captures.map((capture) => [capture.captureId, capture]),
  );
  const oldPages = new Map(
    original?.captures.flatMap((capture) =>
      capture.pages.map(({ page }) => [pageKey(capture.captureId, page), page] as const),
    ),
  );
  const oldProposals = new Map(
    original?.proposals.map((proposal) => [proposal.safeTxHash, proposal]),
  );
  for (const capture of state.captures) {
    if (oldCaptureObjects.get(capture.captureId) !== capture)
      entries[captureKey(capture.captureId)] = captureMetadata(capture);
    for (const { page } of capture.pages) {
      const key = pageKey(capture.captureId, page);
      if (oldPages.get(key) !== page) entries[key] = storedPageSchema.parse(page);
    }
  }
  for (const proposal of state.proposals)
    if (oldProposals.get(proposal.safeTxHash) !== proposal)
      entries[proposalKey(proposal.safeTxHash)] = storedProposalSchema.parse(proposal);
  // Changed raw write inputs are counted natively: validation returns different
  // objects, while only the immutable original transaction identities match.
  if (
    retainedArchiveByteLength(state, original?.proposals ?? [], original?.captures ?? []) >
    LIMITS.storedBytes
  )
    throw new Error("Retained import storage limit");
  // Never put the aggregate 8 MiB state into one SQLite KV value (provider limit: 2 MB).
  // Proposal, page-reference and capture-metadata records are each comfortably below 1 MiB.
  if (Object.values(entries).some((value) => encodedBytes(value) > LIMITS.requestBytes))
    throw new Error("Retained import storage record limit");
  if (Object.keys(entries).length) await database.put(entries);
  const nextKeys = new Set(archiveKeys(state));
  const removed = oldKeys.filter((key) => !nextKeys.has(key));
  if (removed.length) await database.delete(removed);
}
function transactionValues(database: Database) {
  let snapshot: Snapshot | undefined;
  return {
    read: async () => {
      const state = freezeSnapshot(await read(database, true));
      snapshot = { state };
      return state;
    },
    write: async (state: RetainedImportArchive | undefined) => {
      await write(database, state, snapshot);
      // A second operation must observe the database state after this write.
      snapshot = undefined;
    },
  };
}
async function nextExpiry(database: Database): Promise<number | undefined> {
  const saved = await index(database);
  if (!saved) return undefined;
  const metadata = await captures(database, saved.captures);
  let next = Infinity;
  for (const capture of metadata) {
    if (capture.scope.chainId !== saved.scope.chainId || capture.scope.safe !== saved.scope.safe)
      throw new Error("Retained capture storage scope disagrees");
    next = Math.min(next, Date.parse(capture.expiresAt));
  }
  return Number.isFinite(next) ? next : undefined;
}
async function captureFence(database: Database, captureId: string) {
  const saved = await index(database);
  if (!saved || !saved.captures.includes(captureId)) return undefined;
  const [capture] = await captures(database, [captureId]);
  if (!capture) throw new Error("Retained capture storage record is missing");
  if (capture.scope.chainId !== saved.scope.chainId || capture.scope.safe !== saved.scope.safe)
    throw new Error("Retained capture storage scope disagrees");
  return {
    capability: capture.capability,
    expiresAt: capture.expiresAt,
    generation: capture.generation,
    state: capture.state,
  };
}

/** Atomic, bounded records in SQLite-backed DO KV; no production binding is activated here. */
export function retainedImportStorage(
  storage: Pick<DurableObjectStorage, "transaction" | "setAlarm" | "deleteAlarm">,
): RetainedImportStorage {
  return {
    read: () => storage.transaction(read),
    write: (value) => storage.transaction((transaction) => write(transaction, value)),
    atomic: (action) =>
      storage.transaction((transaction) => action(transactionValues(transaction))),
    captureFence: (captureId) =>
      storage.transaction((transaction) => captureFence(transaction, captureId)),
    nextExpiry: () => storage.transaction(nextExpiry),
    alarm: async (at) => {
      if (at === undefined) await storage.deleteAlarm();
      else await storage.setAlarm(at);
    },
  };
}
