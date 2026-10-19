import { retainedImportStorage } from "../src/retained-import-storage.js";
import { createHash } from "node:crypto";
import type { SafeProposal } from "@safu/core";
import type {
  RetainedCaptureStart,
  RetainedImportScope,
  RetainedPageReference,
} from "@safu/core/retained-imports";

export interface LegacyStoredPage {
  digest: string;
  bytes: number;
  page: RetainedPageReference;
}
export interface LegacyRetainedCapture extends RetainedCaptureStart {
  startedAt: string;
  generation: number;
  state: "partial" | "complete" | "cancelled";
  bytes: number;
  pages: LegacyStoredPage[];
}
export interface LegacyRetainedImportArchive {
  scope: RetainedImportScope;
  captures: LegacyRetainedCapture[];
  proposals: SafeProposal[];
}
interface LegacyValues {
  read(): Promise<LegacyRetainedImportArchive | undefined>;
  write(value: LegacyRetainedImportArchive | undefined): Promise<void>;
}
export interface LegacyStorage extends LegacyValues {
  atomic<T>(action: (values: LegacyValues) => Promise<T>): Promise<T>;
  captureFence(
    captureId: string,
  ): ReturnType<ReturnType<typeof memoryRetainedStorage>["storage"]["captureFence"]>;
  nextExpiry(): ReturnType<ReturnType<typeof memoryRetainedStorage>["storage"]["nextExpiry"]>;
}
const encodedBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
const sha256 = (value: unknown) =>
  `0x${createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex")}`;
const captureKey = (captureId: string) => `retained-imports:capture:${captureId}`;
const pageKey = (captureId: string, page: { kind: string; offset: number }) =>
  `retained-imports:page:${captureId}:${page.kind}:${page.offset}`;
const proposalKey = (hash: string) => `retained-imports:proposal:${hash}`;
const observationsKey = (hash: string) => `retained-imports:observations:${hash}`;
const indexKey = "retained-imports:index:v2";

/** Test-only projection of the v2 records into the pre-cut logical archive shape. */
export function legacyArchive(database: MemoryRetainedDatabase) {
  const index = structuredClone(database.records.get(indexKey)) as
    | {
        scope: RetainedImportScope;
        captures: { captureId: string }[];
        proposals: { safeTxHash: string }[];
      }
    | undefined;
  if (!index) return undefined;
  const captures = index.captures.map(({ captureId }) => {
    const capture = structuredClone(database.records.get(captureKey(captureId))) as Omit<
      LegacyRetainedCapture,
      "pages"
    > & {
      pages: {
        kind: string;
        offset: number;
        digest: string;
        pageBytes: number;
      }[];
    };
    return {
      ...capture,
      pages: capture.pages.map((metadata) => ({
        digest: metadata.digest,
        bytes: metadata.pageBytes,
        page: structuredClone(
          database.records.get(pageKey(captureId, metadata)),
        ) as RetainedPageReference,
      })),
    };
  });
  const proposals = index.proposals.map(
    ({ safeTxHash }) =>
      structuredClone(database.records.get(proposalKey(safeTxHash))) as SafeProposal,
  );
  return { scope: index.scope, captures, proposals } satisfies LegacyRetainedImportArchive;
}

/** Test-only raw writer for corruption and rollback controls; never used by product code. */
function writeLegacyArchive(
  database: MemoryRetainedDatabase,
  archive: LegacyRetainedImportArchive | undefined,
) {
  database.records.clear();
  if (!archive) return;
  const entries = new Map<string, unknown>();
  const observations = new Map<
    string,
    { schemaVersion: "safu.retained-observations.v1"; safeTxHash: string; references: unknown[] }
  >();
  const captures = archive.captures.map((capture) => {
    const pages = capture.pages.map(({ digest, bytes: pageBytes, page }) => {
      entries.set(pageKey(capture.captureId, page), structuredClone(page));
      page.rows.forEach((row, rowIndex) => {
        const saved = observations.get(row.proposal) ?? {
          schemaVersion: "safu.retained-observations.v1",
          safeTxHash: row.proposal,
          references: [],
        };
        saved.references.push({
          captureId: capture.captureId,
          kind: page.kind,
          offset: page.offset,
          rowIndex,
        });
        observations.set(row.proposal, saved);
      });
      return {
        kind: page.kind,
        offset: page.offset,
        retrievedAt: page.retrievedAt,
        status: page.status,
        rows: page.rows.length,
        hasMore: page.hasMore,
        nextOffset: page.nextOffset,
        digest,
        referenceDigest: sha256(page),
        pageBytes,
        recordBytes: encodedBytes(page),
      };
    });
    const stored = { ...capture, pages };
    entries.set(captureKey(capture.captureId), stored);
    return {
      captureId: capture.captureId,
      recordBytes: encodedBytes(stored),
      pageRecordsBytes: pages.reduce((total, page) => total + page.recordBytes, 0),
    };
  });
  const proposals = archive.proposals.map((proposal) => {
    const observed = observations.get(proposal.safeTxHash) ?? {
      schemaVersion: "safu.retained-observations.v1" as const,
      safeTxHash: proposal.safeTxHash,
      references: [],
    };
    entries.set(proposalKey(proposal.safeTxHash), structuredClone(proposal));
    entries.set(observationsKey(proposal.safeTxHash), observed);
    return {
      safeTxHash: proposal.safeTxHash,
      proposalBytes: encodedBytes(proposal),
      observationsBytes: encodedBytes(observed),
    };
  });
  const projection = {
    schemaVersion: "safu.retained-import-index.v2" as const,
    scope: archive.scope,
    captures,
    proposals,
  };
  const recordBytes =
    captures.reduce((total, capture) => total + capture.recordBytes + capture.pageRecordsBytes, 0) +
    proposals.reduce(
      (total, proposal) => total + proposal.proposalBytes + proposal.observationsBytes,
      0,
    );
  let storedBytes = 1;
  let complete = false;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const next = encodedBytes({ ...projection, storedBytes }) + recordBytes;
    if (next === storedBytes) {
      complete = true;
      break;
    }
    storedBytes = next;
  }
  if (!complete) throw new Error("Retained test byte ledger did not converge");
  entries.set(indexKey, { ...projection, storedBytes });
  for (const [key, value] of entries) database.records.set(key, structuredClone(value));
}

async function validateStoredGraph(
  storage: ReturnType<typeof retainedImportStorage>,
  database: MemoryRetainedDatabase,
) {
  const archive = legacyArchive(database);
  if (!archive) return;
  const now = Math.max(0, ...archive.captures.map(({ startedAt }) => Date.parse(startedAt)));
  await storage.list(archive.scope, now);
  await Promise.all(
    archive.captures.map(async (capture) => {
      await storage.capture(archive.scope, capture.captureId, undefined, now);
      await Promise.all(
        capture.pages.map(({ page }) =>
          storage.capture(
            archive.scope,
            capture.captureId,
            { kind: page.kind, offset: page.offset },
            now,
          ),
        ),
      );
    }),
  );
  const validateObservations = async (hash: string, offset = 0): Promise<void> => {
    const result = await storage.transaction(archive.scope, hash, offset, now);
    if (result.nextOffset !== null && result.nextOffset !== undefined)
      await validateObservations(hash, result.nextOffset);
  };
  await Promise.all(archive.proposals.map(({ safeTxHash }) => validateObservations(safeTxHash)));
}

export function legacyStorage(
  database: MemoryRetainedDatabase,
  storage: ReturnType<typeof retainedImportStorage>,
): LegacyStorage {
  const read = async () => {
    await validateStoredGraph(storage, database);
    return structuredClone(legacyArchive(database));
  };
  const write = async (value: LegacyRetainedImportArchive | undefined) => {
    const before = structuredClone(database.records);
    try {
      writeLegacyArchive(database, structuredClone(value));
      await validateStoredGraph(storage, database);
    } catch (error) {
      database.records.clear();
      for (const [key, saved] of before) database.records.set(key, saved);
      throw error;
    }
  };
  const values: LegacyValues = {
    read,
    write,
  };
  return {
    ...values,
    atomic: async (action) => {
      const before = structuredClone(database.records);
      try {
        return await action(values);
      } catch (error) {
        database.records.clear();
        for (const [key, value] of before) database.records.set(key, value);
        throw error;
      }
    },
    captureFence: (captureId) => storage.captureFence(captureId),
    nextExpiry: () => storage.nextExpiry(),
  };
}

/** Transactional in-memory Durable Object storage used only by focused tests. */
export class MemoryRetainedDatabase implements DurableObjectTransaction {
  readonly records = new Map<string, unknown>();
  readonly reads: string[][] = [];
  readonly writes: string[][] = [];
  readonly deletes: string[][] = [];
  transformRead: ((key: string, value: unknown) => unknown) | undefined;
  beforeGet: ((keys: readonly string[]) => Promise<void>) | undefined;
  afterPut: ((keys: readonly string[]) => Promise<void>) | undefined;
  afterDelete: ((keys: readonly string[]) => Promise<void>) | undefined;
  alarm: number | null = null;
  private value(key: string): unknown {
    const value: unknown = structuredClone(this.records.get(key));
    return this.transformRead ? this.transformRead(key, value) : value;
  }
  get<T>(key: string): Promise<T | undefined>;
  get<T>(keys: string[]): Promise<Map<string, T>>;
  async get<T>(key: string | string[]): Promise<T | undefined | Map<string, T>> {
    const keys = typeof key === "string" ? [key] : [...key];
    await this.beforeGet?.(keys);
    this.reads.push(keys);
    if (typeof key === "string") return this.value(key) as T | undefined;
    return new Map(
      key
        .filter((entry) => this.records.has(entry))
        .map((entry) => [entry, this.value(entry) as T]),
    );
  }
  async list<T>(): Promise<Map<string, T>> {
    return new Map([...this.records].map(([key, value]) => [key, structuredClone(value) as T]));
  }
  put<T>(key: string, value: T): Promise<void>;
  put<T>(entries: Record<string, T>): Promise<void>;
  async put(key: string | Record<string, unknown>, value?: unknown): Promise<void> {
    const entries = typeof key === "string" ? { [key]: value } : key;
    this.writes.push(Object.keys(entries));
    for (const [entry, stored] of Object.entries(entries))
      this.records.set(entry, structuredClone(stored));
    await this.afterPut?.(Object.keys(entries));
  }
  delete(key: string): Promise<boolean>;
  delete(keys: string[]): Promise<number>;
  async delete(key: string | string[]): Promise<boolean | number> {
    const keys = typeof key === "string" ? [key] : [...key];
    this.deletes.push(keys);
    if (typeof key === "string") {
      const deleted = this.records.delete(key);
      await this.afterDelete?.(keys);
      return deleted;
    }
    const deleted = keys.filter((entry) => this.records.delete(entry)).length;
    await this.afterDelete?.(keys);
    return deleted;
  }
  rollback(): void {
    throw new Error("Unexpected fixture rollback");
  }
  async getAlarm(): Promise<number | null> {
    return this.alarm;
  }
  async setAlarm(at: number | Date): Promise<void> {
    this.alarm = Number(at);
  }
  async deleteAlarm(): Promise<void> {
    this.alarm = null;
  }
}

export function memoryRetainedStorage() {
  const database = new MemoryRetainedDatabase();
  const storage = retainedImportStorage({
    transaction: async (action) => {
      const before = structuredClone(database.records);
      try {
        return await action(database);
      } catch (error) {
        database.records.clear();
        for (const [key, value] of before) database.records.set(key, value);
        throw error;
      }
    },
    setAlarm: (at) => database.setAlarm(at),
    deleteAlarm: () => database.deleteAlarm(),
  });
  return { database, storage };
}

export function retainedCaptureRecords(database: MemoryRetainedDatabase) {
  return [...database.records.entries()]
    .filter(([key]) => key.startsWith("retained-imports:capture:"))
    .map(([, value]) => {
      const capture = structuredClone(value) as {
        state: string;
        generation: number;
        pages: { kind: string; offset: number; rows: number }[];
      };
      return {
        ...capture,
        pages: capture.pages.map((page) => ({ page: { ...page, rows: Array(page.rows) } })),
      };
    });
}
