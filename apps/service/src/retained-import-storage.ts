import { z } from "zod";
import {
  MAX_CALLDATA_BYTES,
  ownerSignatureSchema,
  parseProposal,
  proposalSchema,
} from "@safu/core";
import { SAFE_IMPORT_LIMITS, safeImportApprovalMetadataSchema } from "@safu/core/safe-import";
import {
  RETAINED_IMPORT_LIMITS as LIMITS,
  parseRetainedImportPageWithDigest,
  retainedCaptureDescriptorSchema,
  retainedCaptureIdSchema,
  retainedCaptureStartSchema,
  retainedImportRowReferenceSchema,
  retainedImportScopeSchema,
  retainedPageQuerySchema,
  retainedPageReferenceSchema,
  retainedProposalHashSchema,
  type RetainedCaptureDescriptor,
  type RetainedImportScope,
  type RetainedPageReference,
} from "@safu/core/retained-imports";
import { safeImportPageSchema, type SafeImportPage } from "@safu/core/safe-import";
import { bytesToHex, zeroAddress, type Address, type Hex } from "viem";
import {
  ArchiveFailure,
  type CaptureFence,
  type CaptureResult,
  type RetainedImportStorage,
} from "./retained-imports.js";

type Database = Pick<DurableObjectStorage, "get" | "put" | "delete">;
const INDEX = "retained-imports:index:v2";
const encoder = new TextEncoder();
const bounded = <T extends z.ZodType>(schema: T, maximum: number) =>
  z
    .unknown()
    .refine((value) => Array.isArray(value) && value.length <= maximum, { abort: true })
    .pipe(z.array(schema));
const bytes = (value: unknown) => encoder.encode(JSON.stringify(value)).byteLength;
const recordBytes = z.number().int().positive().max(LIMITS.requestBytes);

export const SNAPSHOT_METADATA_ADDRESS_PROOF_LIMIT =
  LIMITS.captures *
  LIMITS.pagesPerCapture *
  SAFE_IMPORT_LIMITS.pageSize *
  SAFE_IMPORT_LIMITS.confirmations;

/** Memoize only canonical outputs already proved by the shared owner schema. */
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
const snapshotRowSchema = storedRowSchema.safeExtend({
  source: storedRowSchema.shape.source.safeExtend({
    approvalMetadata: bounded(
      snapshotApprovalMetadataSchema,
      SAFE_IMPORT_LIMITS.confirmations,
    ).optional(),
  }),
});
const snapshotPageSchema = retainedPageReferenceSchema.safeExtend({
  rows: bounded(snapshotRowSchema, SAFE_IMPORT_LIMITS.pageSize),
});

const captureIndexSchema = z.strictObject({
  captureId: retainedCaptureIdSchema,
  recordBytes,
  pageRecordsBytes: z.number().int().nonnegative().max(LIMITS.storedBytes),
});
const proposalIndexSchema = z.strictObject({
  safeTxHash: retainedProposalHashSchema,
  proposalBytes: recordBytes,
  observationsBytes: recordBytes,
});
const indexSchema = z
  .strictObject({
    schemaVersion: z.literal("safu.retained-import-index.v2"),
    scope: retainedImportScopeSchema,
    captures: bounded(captureIndexSchema, LIMITS.captures),
    proposals: bounded(proposalIndexSchema, LIMITS.proposals),
    storedBytes: z.number().int().positive().max(LIMITS.storedBytes),
  })
  .superRefine((value, ctx) => {
    if (new Set(value.captures.map(({ captureId }) => captureId)).size !== value.captures.length)
      ctx.addIssue({ code: "custom", message: "Retained capture index repeats" });
    if (
      new Set(value.proposals.map(({ safeTxHash }) => safeTxHash)).size !== value.proposals.length
    )
      ctx.addIssue({ code: "custom", message: "Retained proposal index repeats" });
  });
type StoredIndex = z.infer<typeof indexSchema>;

const pageMetadataSchema = z.strictObject({
  ...retainedPageQuerySchema.shape,
  retrievedAt: z.iso.datetime(),
  status: z.enum(["ok", "unavailable", "rate_limited", "auth_required", "unsupported"]),
  rows: z.number().int().min(0).max(SAFE_IMPORT_LIMITS.pageSize),
  hasMore: z.boolean(),
  nextOffset: safeImportPageSchema.shape.nextOffset,
  digest: retainedProposalHashSchema,
  referenceDigest: retainedProposalHashSchema,
  pageBytes: z.number().int().nonnegative().max(LIMITS.requestBytes),
  recordBytes,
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
  pages: bounded(pageMetadataSchema, LIMITS.pagesPerCapture),
});
type StoredCapture = z.infer<typeof captureSchema>;

const observationReferenceSchema = z.strictObject({
  captureId: retainedCaptureIdSchema,
  ...retainedPageQuerySchema.shape,
  rowIndex: z.number().int().min(0).max(1),
});
const observationsSchema = z.strictObject({
  schemaVersion: z.literal("safu.retained-observations.v1"),
  safeTxHash: retainedProposalHashSchema,
  references: bounded(observationReferenceSchema, LIMITS.observations),
});
type StoredObservations = z.infer<typeof observationsSchema>;

const storedProposalSchema = z.strictObject(proposalSchema.shape).safeExtend({
  transaction: proposalSchema.shape.transaction.safeExtend({
    data: z.custom<Hex>(
      (value) =>
        typeof value === "string" &&
        value.length <= 2 + MAX_CALLDATA_BYTES * 2 &&
        value.length % 2 === 0 &&
        /^0x[0-9a-f]*(?![\s\S])/.test(value),
    ),
  }),
});

const captureKey = (captureId: string) => `retained-imports:capture:${captureId}`;
const pageKey = (captureId: string, page: { kind: string; offset: number }) =>
  `retained-imports:page:${captureId}:${page.kind}:${page.offset}`;
const proposalKey = (hash: string) => `retained-imports:proposal:${hash}`;
const observationsKey = (hash: string) => `retained-imports:observations:${hash}`;
const sameScope = (left: RetainedImportScope, right: RetainedImportScope) =>
  left.chainId === right.chainId && left.safe === right.safe;
const indexProjection = (value: Omit<StoredIndex, "storedBytes"> | StoredIndex) => ({
  schemaVersion: value.schemaVersion,
  scope: value.scope,
  captures: value.captures,
  proposals: value.proposals,
});
const indexedRecordBytes = (value: Omit<StoredIndex, "storedBytes"> | StoredIndex) =>
  value.captures.reduce((total, entry) => total + entry.recordBytes + entry.pageRecordsBytes, 0) +
  value.proposals.reduce(
    (total, entry) => total + entry.proposalBytes + entry.observationsBytes,
    0,
  );
const measuredBytes = (value: StoredIndex) => bytes(value) + indexedRecordBytes(value);
function completeIndex(value: Omit<StoredIndex, "storedBytes">): StoredIndex {
  let storedBytes = 1;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = { ...value, storedBytes };
    const next = bytes(candidate) + indexedRecordBytes(value);
    if (next === storedBytes) {
      if (storedBytes > LIMITS.storedBytes) throw new ArchiveFailure(413, "retained_storage_limit");
      return indexSchema.parse(candidate);
    }
    storedBytes = next;
  }
  throw new Error("Retained import byte ledger did not converge");
}
async function readIndex(database: Database): Promise<StoredIndex | undefined> {
  const raw = await database.get<unknown>(INDEX);
  if (raw === undefined) return undefined;
  const value = indexSchema.parse(raw);
  if (measuredBytes(value) !== value.storedBytes)
    throw new Error("Retained import byte ledger disagrees");
  return value;
}
async function selectedRecord(database: Database, key: string, expectedBytes: number) {
  if (
    !Number.isSafeInteger(expectedBytes) ||
    expectedBytes < 1 ||
    expectedBytes > LIMITS.requestBytes
  )
    throw new Error("Retained import record bound is invalid");
  const raw = await database.get<unknown>(key);
  if (raw === undefined || bytes(raw) !== expectedBytes)
    throw new Error("Retained import storage record is missing or changed");
  return raw;
}
async function readCaptures(database: Database, index: StoredIndex): Promise<StoredCapture[]> {
  if (!index.captures.length) return [];
  const keys = index.captures.map(({ captureId }) => captureKey(captureId));
  const raw = await database.get<unknown>(keys);
  return index.captures.map((entry) => {
    if (entry.recordBytes > LIMITS.requestBytes)
      throw new Error("Retained capture record bound is invalid");
    const value = raw.get(captureKey(entry.captureId));
    if (value === undefined || bytes(value) !== entry.recordBytes)
      throw new Error("Retained capture storage record is missing or changed");
    const capture = captureSchema.parse(value);
    if (capture.captureId !== entry.captureId || !sameScope(capture.scope, index.scope))
      throw new Error("Retained capture storage identity disagrees");
    return capture;
  });
}
function descriptor(capture: StoredCapture): RetainedCaptureDescriptor {
  return retainedCaptureDescriptorSchema.parse({
    captureId: capture.captureId,
    startedAt: capture.startedAt,
    expiresAt: capture.expiresAt,
    generation: capture.generation,
    state: capture.state,
    pages: capture.pages.map(({ kind, offset, retrievedAt, status, rows, hasMore }) => ({
      kind,
      offset,
      retrievedAt,
      status,
      rows,
      hasMore,
    })),
  });
}
function liveCaptures(captures: readonly StoredCapture[], now: number) {
  return captures.filter((capture) => Date.parse(capture.expiresAt) > now);
}
function visible(
  index: StoredIndex | undefined,
  captures: readonly StoredCapture[],
  scope: RetainedImportScope,
  now: number,
) {
  if (!index || !sameScope(index.scope, scope))
    throw new ArchiveFailure(404, "retained_evidence_unavailable");
  const live = liveCaptures(captures, now);
  if (!live.length) throw new ArchiveFailure(410, "retained_capture_expired");
  return live;
}
function assertFence(
  capture: StoredCapture | undefined,
  generation: number,
  authorization: string | null,
  now: number,
): asserts capture is StoredCapture {
  if (!capture || authorization !== `Bearer ${capture.capability}`)
    throw new ArchiveFailure(404, "retained_capture_unavailable");
  if (Date.parse(capture.expiresAt) <= now)
    throw new ArchiveFailure(410, "retained_capture_expired");
  if (capture.generation !== generation || capture.state !== "partial")
    throw new ArchiveFailure(409, "retained_generation_conflict");
}
async function digestValue(value: unknown) {
  return bytesToHex(
    new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(JSON.stringify(value)))),
  );
}
async function pageMetadata(
  page: SafeImportPage,
  digest: string,
  pageBytes: number,
  stored: unknown,
) {
  return pageMetadataSchema.parse({
    kind: page.kind,
    offset: page.offset,
    retrievedAt: page.retrievedAt,
    status: page.status,
    rows: page.rows.length,
    hasMore: page.hasMore,
    nextOffset: page.nextOffset,
    digest,
    referenceDigest: await digestValue(stored),
    pageBytes,
    recordBytes: bytes(stored),
  });
}
function replaceCaptureIndex(index: StoredIndex, capture: StoredCapture, size: number) {
  return {
    ...indexProjection(index),
    captures: index.captures.map((entry) =>
      entry.captureId === capture.captureId
        ? {
            captureId: capture.captureId,
            recordBytes: size,
            pageRecordsBytes: capture.pages.reduce((total, page) => total + page.recordBytes, 0),
          }
        : entry,
    ),
  };
}
function replaceProposalIndex(
  entries: readonly z.infer<typeof proposalIndexSchema>[],
  next: z.infer<typeof proposalIndexSchema>,
) {
  const position = entries.findIndex(({ safeTxHash }) => safeTxHash === next.safeTxHash);
  return position < 0
    ? [...entries, next]
    : entries.map((entry, index) => (index === position ? next : entry));
}
async function loadStoredProposal(database: Database, index: StoredIndex, hash: string) {
  const entry = index.proposals.find(({ safeTxHash }) => safeTxHash === hash);
  if (!entry) throw new Error("Retained proposal index is missing");
  const proposal = storedProposalSchema.parse(
    await selectedRecord(database, proposalKey(hash), entry.proposalBytes),
  );
  return proposal;
}
function assertProposalIdentity(
  proposal: SafeImportPage["rows"][number]["proposal"],
  index: StoredIndex,
  hash: string,
) {
  if (
    proposal.safeTxHash !== hash ||
    proposal.chainId !== index.scope.chainId ||
    proposal.safe !== index.scope.safe
  )
    throw new Error("Retained proposal storage identity disagrees");
}
async function loadProposal(database: Database, index: StoredIndex, hash: string) {
  const proposal = parseProposal(await loadStoredProposal(database, index, hash));
  assertProposalIdentity(proposal, index, hash);
  return proposal;
}
async function loadObservations(database: Database, entry: z.infer<typeof proposalIndexSchema>) {
  const value = observationsSchema.parse(
    await selectedRecord(database, observationsKey(entry.safeTxHash), entry.observationsBytes),
  );
  if (value.safeTxHash !== entry.safeTxHash)
    throw new Error("Retained observation storage identity disagrees");
  return value;
}
async function hydratePage(
  database: Database,
  index: StoredIndex,
  capture: StoredCapture,
  metadata: z.infer<typeof pageMetadataSchema>,
): Promise<{ page: SafeImportPage; reference: RetainedPageReference }> {
  const reference = snapshotPageSchema.parse(
    await selectedRecord(database, pageKey(capture.captureId, metadata), metadata.recordBytes),
  );
  if (
    reference.kind !== metadata.kind ||
    reference.offset !== metadata.offset ||
    reference.retrievedAt !== metadata.retrievedAt ||
    reference.status !== metadata.status ||
    reference.rows.length !== metadata.rows ||
    reference.hasMore !== metadata.hasMore ||
    reference.nextOffset !== metadata.nextOffset ||
    reference.chainId !== index.scope.chainId ||
    reference.safe !== index.scope.safe
  )
    throw new Error("Retained page storage identity disagrees");
  const proposals = await Promise.all(
    // The complete reconstructed page below performs canonical validation once.
    reference.rows.map(({ proposal }) => loadStoredProposal(database, index, proposal)),
  );
  const { page, digest, byteLength } = await parseRetainedImportPageWithDigest({
    ...reference,
    rows: reference.rows.map((row, position) => ({ ...row, proposal: proposals[position] })),
  });
  for (const [position, row] of reference.rows.entries()) {
    const proposal = page.rows[position]?.proposal;
    if (!proposal) throw new Error("Retained page proposal is missing");
    assertProposalIdentity(proposal, index, row.proposal);
  }
  if (digest !== metadata.digest || byteLength !== metadata.pageBytes)
    throw new Error("Retained page digest disagrees");
  return { page, reference };
}

async function hydrateObservationReference(
  database: Database,
  index: StoredIndex,
  capture: StoredCapture,
  metadata: z.infer<typeof pageMetadataSchema>,
) {
  const reference = snapshotPageSchema.parse(
    await selectedRecord(database, pageKey(capture.captureId, metadata), metadata.recordBytes),
  );
  if (
    reference.kind !== metadata.kind ||
    reference.offset !== metadata.offset ||
    reference.retrievedAt !== metadata.retrievedAt ||
    reference.status !== metadata.status ||
    reference.rows.length !== metadata.rows ||
    reference.hasMore !== metadata.hasMore ||
    reference.nextOffset !== metadata.nextOffset ||
    reference.chainId !== index.scope.chainId ||
    reference.safe !== index.scope.safe
  )
    throw new Error("Retained page storage identity disagrees");
  if ((await digestValue(reference)) !== metadata.referenceDigest)
    throw new Error("Retained page reference digest disagrees");
  return reference;
}

function assertObservationReferences(
  captures: readonly StoredCapture[],
  observations: StoredObservations,
) {
  const capturesById = new Map(captures.map((capture) => [capture.captureId, capture]));
  for (const reference of observations.references) {
    const capture = capturesById.get(reference.captureId);
    const page = capture?.pages.find(
      ({ kind, offset }) => kind === reference.kind && offset === reference.offset,
    );
    if (!page || reference.rowIndex >= page.rows)
      throw new Error("Retained observation references unknown evidence");
  }
}

async function pruneExpired(
  database: Database,
  now: number,
  signal?: AbortSignal,
): Promise<StoredIndex | undefined> {
  signal?.throwIfAborted();
  const index = await readIndex(database);
  signal?.throwIfAborted();
  if (!index) return undefined;
  const captures = await readCaptures(database, index);
  signal?.throwIfAborted();
  const live = liveCaptures(captures, now);
  if (live.length === captures.length) return index;
  const liveIds = new Set(live.map(({ captureId }) => captureId));
  const deleted: string[] = [];
  for (const capture of captures)
    if (!liveIds.has(capture.captureId))
      deleted.push(
        captureKey(capture.captureId),
        ...capture.pages.map((page) => pageKey(capture.captureId, page)),
      );
  const loadedObservations = await Promise.all(
    index.proposals.map(async (entry) => ({
      entry,
      observations: await loadObservations(database, entry),
    })),
  );
  const proposals: z.infer<typeof proposalIndexSchema>[] = [];
  const changed: Record<string, unknown> = {};
  for (const { entry, observations } of loadedObservations) {
    assertObservationReferences(captures, observations);
    const references = observations.references.filter(({ captureId }) => liveIds.has(captureId));
    if (!references.length) {
      deleted.push(proposalKey(entry.safeTxHash), observationsKey(entry.safeTxHash));
      continue;
    }
    if (references.length === observations.references.length) {
      proposals.push(entry);
      continue;
    }
    const next = observationsSchema.parse({ ...observations, references });
    changed[observationsKey(entry.safeTxHash)] = next;
    proposals.push({ ...entry, observationsBytes: bytes(next) });
  }
  if (!live.length) {
    deleted.push(INDEX);
    signal?.throwIfAborted();
    if (deleted.length) await database.delete(deleted);
    signal?.throwIfAborted();
    return undefined;
  }
  const next = completeIndex({
    schemaVersion: "safu.retained-import-index.v2",
    scope: index.scope,
    captures: index.captures.filter(({ captureId }) => liveIds.has(captureId)),
    proposals,
  });
  changed[INDEX] = next;
  signal?.throwIfAborted();
  await database.put(changed);
  signal?.throwIfAborted();
  if (deleted.length) await database.delete(deleted);
  signal?.throwIfAborted();
  return next;
}

async function create(
  database: Database,
  input: z.infer<typeof retainedCaptureStartSchema>,
  now: () => number,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const existingIndex = await readIndex(database);
  signal.throwIfAborted();
  if (existingIndex && !sameScope(existingIndex.scope, input.scope))
    throw new ArchiveFailure(409, "retained_scope_conflict");
  const index = await pruneExpired(database, now(), signal);
  signal.throwIfAborted();
  const captures = index ? await readCaptures(database, index) : [];
  signal.throwIfAborted();
  const existing = captures.find(({ captureId }) => captureId === input.captureId);
  if (existing) {
    const expected = retainedCaptureStartSchema.parse({
      scope: existing.scope,
      captureId: existing.captureId,
      capability: existing.capability,
      reservationId: existing.reservationId,
      expiresAt: existing.expiresAt,
    });
    if (JSON.stringify(expected) !== JSON.stringify(input))
      throw new ArchiveFailure(409, "retained_capture_conflict");
    signal.throwIfAborted();
    if (Date.parse(existing.expiresAt) <= now())
      throw new ArchiveFailure(410, "retained_capture_expired");
    return descriptor(existing);
  }
  const commitTime = now();
  if (Date.parse(input.expiresAt) <= commitTime || captures.length >= LIMITS.captures)
    throw new ArchiveFailure(409, "retained_capture_limit");
  const capture = captureSchema.parse({
    ...input,
    startedAt: new Date(commitTime).toISOString(),
    generation: 0,
    state: "partial",
    bytes: 0,
    pages: [],
  });
  const size = bytes(capture);
  const next = completeIndex({
    schemaVersion: "safu.retained-import-index.v2",
    scope: input.scope,
    captures: [
      ...(index?.captures ?? []),
      { captureId: input.captureId, recordBytes: size, pageRecordsBytes: 0 },
    ],
    proposals: index?.proposals ?? [],
  });
  signal.throwIfAborted();
  if (Date.parse(input.expiresAt) <= now()) throw new ArchiveFailure(409, "retained_capture_limit");
  await database.put({ [captureKey(input.captureId)]: capture, [INDEX]: next });
  signal.throwIfAborted();
  if (Date.parse(input.expiresAt) <= now()) throw new ArchiveFailure(409, "retained_capture_limit");
  return descriptor(capture);
}

type CanonicalAppend = Omit<Parameters<RetainedImportStorage["append"]>[0], "page"> & {
  page: SafeImportPage;
  digest: string;
  pageBytes: number;
};

async function append(database: Database, input: CanonicalAppend): Promise<CaptureResult> {
  const index = await readIndex(database);
  input.signal.throwIfAborted();
  if (!index) throw new ArchiveFailure(404, "retained_capture_unavailable");
  const captures = await readCaptures(database, index);
  input.signal.throwIfAborted();
  const capture = captures.find(({ captureId }) => captureId === input.captureId);
  assertFence(capture, input.generation, input.authorization, input.now());
  if (!sameScope(index.scope, input.page)) throw new ArchiveFailure(409, "retained_scope_conflict");
  const existing = capture.pages.find(
    ({ kind, offset }) => kind === input.page.kind && offset === input.page.offset,
  );
  if (existing) {
    if (existing.digest !== input.digest) throw new ArchiveFailure(409, "retained_page_conflict");
    await hydratePage(database, index, capture, existing);
    return { scope: index.scope, capture: descriptor(capture) };
  }
  const previous = capture.pages.filter(({ kind }) => kind === input.page.kind).at(-1);
  if (
    (!previous && input.page.offset !== 0) ||
    (previous && previous.nextOffset !== input.page.offset)
  )
    throw new ArchiveFailure(409, "retained_cursor_conflict");
  if (
    capture.pages.length >= LIMITS.pagesPerCapture ||
    capture.pages.reduce((total, page) => total + page.rows, 0) + input.page.rows.length >
      LIMITS.rowsPerCapture
  )
    throw new ArchiveFailure(409, "retained_row_limit");
  if (capture.bytes + input.pageBytes > LIMITS.captureBytes)
    throw new ArchiveFailure(413, "retained_capture_bytes");

  const reference = retainedPageReferenceSchema.parse({
    ...input.page,
    rows: input.page.rows.map((row) => ({ ...row, proposal: row.proposal.safeTxHash })),
  });
  const pageMeta = await pageMetadata(input.page, input.digest, input.pageBytes, reference);
  const writes: Record<string, unknown> = { [pageKey(capture.captureId, pageMeta)]: reference };
  const pageHashes = input.page.rows.map(({ proposal }) => proposal.safeTxHash);
  if (new Set(pageHashes).size !== pageHashes.length)
    throw new ArchiveFailure(409, "retained_proposal_conflict");
  const loaded = await Promise.all(
    input.page.rows.map(async (row) => {
      const prior = index.proposals.find(
        ({ safeTxHash }) => safeTxHash === row.proposal.safeTxHash,
      );
      if (!prior) return { row, prior: undefined, saved: undefined, observations: undefined };
      return {
        row,
        prior,
        saved: await loadProposal(database, index, row.proposal.safeTxHash),
        observations: await loadObservations(database, prior),
      };
    }),
  );
  let proposals = [...index.proposals];
  for (const [
    rowIndex,
    { row, prior, saved, observations: loadedReferences },
  ] of loaded.entries()) {
    const hash = row.proposal.safeTxHash;
    let proposalSize: number;
    let observations: StoredObservations;
    if (prior) {
      if (!saved || !loadedReferences || JSON.stringify(saved) !== JSON.stringify(row.proposal))
        throw new ArchiveFailure(409, "retained_proposal_conflict");
      proposalSize = prior.proposalBytes;
      observations = loadedReferences;
    } else {
      if (proposals.length >= LIMITS.proposals)
        throw new ArchiveFailure(413, "retained_storage_limit");
      // The private admission wrapper already used the shared canonical parser.
      const proposal = row.proposal;
      proposalSize = bytes(proposal);
      writes[proposalKey(hash)] = proposal;
      observations = observationsSchema.parse({
        schemaVersion: "safu.retained-observations.v1",
        safeTxHash: hash,
        references: [],
      });
    }
    if (observations.references.length >= LIMITS.observations)
      throw new ArchiveFailure(413, "retained_storage_limit");
    const nextObservations = observationsSchema.parse({
      ...observations,
      references: [
        ...observations.references,
        {
          captureId: capture.captureId,
          kind: input.page.kind,
          offset: input.page.offset,
          rowIndex,
        },
      ],
    });
    const observationsSize = bytes(nextObservations);
    writes[observationsKey(hash)] = nextObservations;
    proposals = replaceProposalIndex(proposals, {
      safeTxHash: hash,
      proposalBytes: proposalSize,
      observationsBytes: observationsSize,
    });
  }
  const updated = captureSchema.parse({
    ...capture,
    bytes: capture.bytes + input.pageBytes,
    pages: [...capture.pages, pageMeta],
  });
  writes[captureKey(capture.captureId)] = updated;
  const next = completeIndex({
    ...replaceCaptureIndex(index, updated, bytes(updated)),
    proposals,
  });
  writes[INDEX] = next;
  input.signal.throwIfAborted();
  assertFence(capture, input.generation, input.authorization, input.now());
  await database.put(writes);
  input.signal.throwIfAborted();
  assertFence(capture, input.generation, input.authorization, input.now());
  return { scope: index.scope, capture: descriptor(updated) };
}

async function finish(
  database: Database,
  input: Parameters<RetainedImportStorage["finish"]>[0],
): Promise<CaptureResult> {
  const index = await readIndex(database);
  input.signal.throwIfAborted();
  if (!index) throw new ArchiveFailure(404, "retained_capture_unavailable");
  const captures = await readCaptures(database, index);
  input.signal.throwIfAborted();
  const capture = captures.find(({ captureId }) => captureId === input.captureId);
  assertFence(capture, input.generation, input.authorization, input.now());
  const updated = captureSchema.parse({
    ...capture,
    state: input.cancel ? "cancelled" : "complete",
    generation: capture.generation + 1,
  });
  const next = completeIndex(replaceCaptureIndex(index, updated, bytes(updated)));
  input.signal.throwIfAborted();
  assertFence(capture, input.generation, input.authorization, input.now());
  await database.put({ [captureKey(capture.captureId)]: updated, [INDEX]: next });
  input.signal.throwIfAborted();
  assertFence(capture, input.generation, input.authorization, input.now());
  return { scope: index.scope, capture: descriptor(updated) };
}

async function list(database: Database, scope: RetainedImportScope, now: number) {
  const index = await readIndex(database);
  const captures = index ? await readCaptures(database, index) : [];
  return {
    schemaVersion: "safu.retained-captures.v1" as const,
    scope,
    captures: visible(index, captures, scope, now).map(descriptor),
  };
}
async function readCapture(
  database: Database,
  scope: RetainedImportScope,
  captureId: string,
  selected: z.input<typeof retainedPageQuerySchema> | undefined,
  now: number,
) {
  const index = await readIndex(database);
  if (!index) throw new ArchiveFailure(404, "retained_evidence_unavailable");
  const captures = await readCaptures(database, index);
  const chosen = visible(index, captures, scope, now).find(
    (entry) => entry.captureId === captureId,
  );
  if (!chosen) throw new ArchiveFailure(404, "retained_capture_unavailable");
  const result: {
    schemaVersion: "safu.retained-capture.v1";
    scope: RetainedImportScope;
    capture: RetainedCaptureDescriptor;
    page?: SafeImportPage;
  } = { schemaVersion: "safu.retained-capture.v1", scope, capture: descriptor(chosen) };
  if (selected) {
    const metadata = chosen.pages.find(
      ({ kind, offset }) => kind === selected.kind && offset === selected.offset,
    );
    if (!metadata) throw new ArchiveFailure(404, "retained_page_unavailable");
    result.page = (await hydratePage(database, index, chosen, metadata)).page;
  }
  return result;
}
async function transaction(
  database: Database,
  scope: RetainedImportScope,
  hash: string,
  offset: number,
  now: number,
) {
  const index = await readIndex(database);
  if (!index) throw new ArchiveFailure(404, "retained_evidence_unavailable");
  const captures = await readCaptures(database, index);
  const live = visible(index, captures, scope, now);
  const proposalEntry = index.proposals.find(({ safeTxHash }) => safeTxHash === hash);
  if (!proposalEntry) throw new ArchiveFailure(404, "retained_transaction_unavailable");
  const proposal = await loadProposal(database, index, hash);
  const observations = await loadObservations(database, proposalEntry);
  assertObservationReferences(captures, observations);
  const liveById = new Map(live.map((entry) => [entry.captureId, entry]));
  const references = observations.references.filter(({ captureId }) => liveById.has(captureId));
  if (offset >= references.length)
    throw new ArchiveFailure(404, "retained_observation_unavailable");
  const selected = references.slice(offset, offset + LIMITS.observationsPerResponse);
  const records = await Promise.all(
    selected.map(async (reference) => {
      const retained = liveById.get(reference.captureId);
      if (!retained) throw new Error("Retained observation capture is missing");
      const metadata = retained.pages.find(
        ({ kind, offset: pageOffset }) =>
          kind === reference.kind && pageOffset === reference.offset,
      );
      if (!metadata) throw new Error("Retained observation page is missing");
      const page = await hydrateObservationReference(database, index, retained, metadata);
      const record = page.rows[reference.rowIndex];
      if (!record || record.proposal !== hash)
        throw new Error("Retained observation row disagrees");
      return {
        captureId: retained.captureId,
        captureState: retained.state,
        expiresAt: retained.expiresAt,
        kind: page.kind,
        offset: page.offset,
        retrievedAt: page.retrievedAt,
        hasMore: page.hasMore,
        record,
      };
    }),
  );
  return {
    schemaVersion: "safu.retained-transaction.v1" as const,
    scope,
    proposal,
    offset,
    observations: records,
    nextOffset:
      offset + LIMITS.observationsPerResponse < references.length
        ? offset + LIMITS.observationsPerResponse
        : null,
  };
}

async function cleanupReservation(
  database: Database,
  reservation: Parameters<RetainedImportStorage["cleanupReservation"]>[0],
  now: number,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  if (Date.parse(reservation.expiresAt) > now) return false;
  const index = await readIndex(database);
  signal.throwIfAborted();
  if (!index) return true;
  const captures = await readCaptures(database, index);
  signal.throwIfAborted();
  if (
    !sameScope(index.scope, reservation.scope) ||
    captures.some(
      (capture) =>
        capture.reservationId !== reservation.reservationId ||
        Date.parse(capture.expiresAt) > Date.parse(reservation.expiresAt),
    )
  )
    return false;
  const keys = [
    INDEX,
    ...captures.flatMap((entry) => [
      captureKey(entry.captureId),
      ...entry.pages.map((page) => pageKey(entry.captureId, page)),
    ]),
    ...index.proposals.flatMap(({ safeTxHash }) => [
      proposalKey(safeTxHash),
      observationsKey(safeTxHash),
    ]),
  ];
  signal.throwIfAborted();
  await database.delete(keys);
  signal.throwIfAborted();
  return true;
}
async function nextExpiry(database: Database) {
  const index = await readIndex(database);
  if (!index) return undefined;
  const captures = await readCaptures(database, index);
  const expiries = captures.map(({ expiresAt }) => Date.parse(expiresAt));
  return expiries.length ? Math.min(...expiries) : undefined;
}
async function captureFence(
  database: Database,
  captureId: string,
): Promise<CaptureFence | undefined> {
  const index = await readIndex(database);
  if (!index || !index.captures.some((entry) => entry.captureId === captureId)) return undefined;
  const captures = await readCaptures(database, index);
  const capture = captures.find((entry) => entry.captureId === captureId);
  if (!capture) throw new Error("Retained capture storage record is missing");
  return {
    capability: capture.capability,
    expiresAt: capture.expiresAt,
    generation: capture.generation,
    state: capture.state,
  };
}

/** Atomic targeted records in SQLite-backed DO KV; no production binding is activated here. */
export function retainedImportStorage(
  storage: Pick<DurableObjectStorage, "transaction" | "setAlarm" | "deleteAlarm">,
): RetainedImportStorage {
  return {
    create: (input, now, signal) =>
      storage.transaction((database) => create(database, input, now, signal)),
    append: async ({ captureId, generation, authorization, now, page: rawPage, signal }) => {
      signal.throwIfAborted();
      // Parsing clones the untrusted page before its first await. Keep the result
      // private; neither caller-supplied digests nor mutable proof flags enter storage.
      const {
        page,
        digest,
        byteLength: pageBytes,
      } = await parseRetainedImportPageWithDigest(rawPage);
      signal.throwIfAborted();
      return storage.transaction((database) =>
        append(database, {
          captureId,
          generation,
          authorization,
          now,
          page,
          digest,
          pageBytes,
          signal,
        }),
      );
    },
    finish: (input) => storage.transaction((database) => finish(database, input)),
    list: (scope, now) => storage.transaction((database) => list(database, scope, now)),
    capture: (scope, captureId, selected, now) =>
      storage.transaction((database) => readCapture(database, scope, captureId, selected, now)),
    transaction: (scope, hash, offset, now) =>
      storage.transaction((database) => transaction(database, scope, hash, offset, now)),
    cleanupReservation: (reservation, now, signal) =>
      storage.transaction((database) => cleanupReservation(database, reservation, now, signal)),
    expire: (now) => storage.transaction((database) => pruneExpired(database, now)).then(() => {}),
    captureFence: (captureId) =>
      storage.transaction((database) => captureFence(database, captureId)),
    nextExpiry: () => storage.transaction(nextExpiry),
    alarm: async (at) => {
      if (at === undefined) await storage.deleteAlarm();
      else await storage.setAlarm(at);
    },
  };
}
