import { afterEach, afterAll, describe, expect, it } from "vitest";
import { writeFileSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { MAX_CALLDATA_BYTES, type SafeProposal } from "@safu/core";
import type { Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  NATIVE_COORDINATION_LIMITS as LIMITS,
  nativeCoordinationBytes,
} from "@safu/core/native-coordination";
import { nativeCoordinationStore } from "../src/native-coordination-store.js";
import {
  CoordinationSqlite,
  coordinationInspection,
  coordinationProposal,
  coordinationSafe,
  coordinationSubmission,
} from "./native-coordination-sqlite.js";

const signal = () => new AbortController().signal;
const scope = { chainId: 31337, safe: coordinationSafe };
const close: (() => void)[] = [];
const measurements: Record<string, unknown>[] = [];
afterEach(() => {
  for (const action of close.splice(0).reverse()) action();
});
afterAll(() => {
  const output = process.env.SAFU_NATIVE_COORDINATION_LIMITS_REPORT;
  if (!output) return;
  if (!isAbsolute(output) || !relative(resolve("../.."), output).startsWith(".."))
    throw new Error("Report must be outside repository");
  writeFileSync(
    output,
    JSON.stringify(
      {
        scope: "Local Node26 SQLite; not Worker CPU/billing or production admission proof",
        measurements,
      },
      null,
      2,
    ) + "\n",
    { flag: "wx", mode: 0o600 },
  );
});
function fixture(file?: string) {
  const database = new CoordinationSqlite(file);
  close.push(() => database.close());
  const time = { now: 1_000_000 };
  const store = nativeCoordinationStore(database, {
    verifyExecution: async () => {
      throw new Error("Execution detail profile unavailable in this fixture.");
    },
    now: () => time.now,
    inspect: async (proposal) => coordinationInspection(proposal),
  });
  return { database, time, store };
}
function safeAt(index: number) {
  return `0x${BigInt(index + 100)
    .toString(16)
    .padStart(40, "0")}`;
}

describe("finite native coordination capacity", () => {
  it("supports100metadata rows, rejects129thperSafe and257thperStore without a partial record", async () => {
    const { database, store } = fixture(),
      beginning = performance.now(),
      cpu = process.cpuUsage();
    await Array.from({ length: LIMITS.proposalsPerSafe }).reduce<Promise<void>>(
      async (previous, _, index) => {
        await previous;
        await store.submit(
          await coordinationSubmission(coordinationProposal({ nonce: String(7 + index) })),
          signal(),
        );
      },
      Promise.resolve(),
    );
    const first = store.list({ scope, limit: 100 }, signal());
    expect(first.count).toBe(128);
    expect(first.results).toHaveLength(100);
    const second = store.list({ scope, limit: 100, cursor: first.next }, signal());
    expect(second.results).toHaveLength(28);
    expect(second.next).toBeNull();
    const refused = await coordinationSubmission(coordinationProposal({ nonce: "999" }));
    await expect(store.submit(refused, signal())).rejects.toMatchObject({
      status: 429,
      code: "native_storage_limit",
    });
    expect(() => store.get(scope, refused.proposal.safeTxHash, signal())).toThrow("missing");
    const other = safeAt(1);
    await Array.from({ length: LIMITS.proposalsPerSafe }).reduce<Promise<void>>(
      async (previous, _, index) => {
        await previous;
        await store.submit(
          await coordinationSubmission(coordinationProposal({ nonce: String(7 + index) }, other)),
          signal(),
        );
      },
      Promise.resolve(),
    );
    const overflow = await coordinationSubmission(coordinationProposal({}, safeAt(2)));
    await expect(store.submit(overflow, signal())).rejects.toMatchObject({
      status: 429,
      code: "native_storage_limit",
    });
    expect(() =>
      store.get({ ...scope, safe: safeAt(2) }, overflow.proposal.safeTxHash, signal()),
    ).toThrow("missing");
    const cpuUsed = process.cpuUsage(cpu);
    measurements.push({
      case: "256smallrecordsAnd100metadataPage",
      records: 256,
      pageRows: [100, 28],
      wallMs: performance.now() - beginning,
      cpuMicroseconds: cpuUsed.user + cpuUsed.system,
      sqlStatements: database.statements,
      sqlReturnedRows: database.returnedRows,
      perSafeRefusal: true,
      perStoreRefusal: true,
    });
  }, 20_000);
  it("bounds16Safe scopes and does not represent a per-store cap as Sybil fairness", async () => {
    const { store } = fixture();
    await Array.from({ length: LIMITS.scopes }).reduce<Promise<void>>(
      async (previous, _, index) => {
        await previous;
        await store.submit(
          await coordinationSubmission(coordinationProposal({}, safeAt(index))),
          signal(),
        );
      },
      Promise.resolve(),
    );
    const overflow = await coordinationSubmission(coordinationProposal({}, safeAt(16)));
    await expect(store.submit(overflow, signal())).rejects.toMatchObject({
      status: 429,
      code: "native_storage_limit",
    });
    expect(store.list({ scope: { ...scope, safe: safeAt(16) } }, signal()).count).toBe(0);
  });
  it("retains256confirmations at full record capacity without renewing identities or cleanup quotas", async () => {
    const directory = mkdtempSync(join(tmpdir(), "safu-native-full-")),
      file = join(directory, "store.sqlite");
    close.push(() => rmSync(directory, { recursive: true, force: true }));
    const database = new CoordinationSqlite(file);
    close.push(() => database.close());
    const owners = Array.from({ length: LIMITS.confirmations + 1 }, (_, index) =>
      privateKeyToAccount(
        `0x${BigInt(index + 1)
          .toString(16)
          .padStart(64, "0")}`,
      ),
    );
    const firstOwner = owners[0];
    if (!firstOwner) throw new Error("Missing full-store fixture owner");
    let currentOwners = owners.slice(0, LIMITS.confirmations).map(({ address }) => address);
    const time = { now: 1_000_000 };
    const store = nativeCoordinationStore(database, {
      verifyExecution: async () => {
        throw new Error("Execution detail profile unavailable in this fixture.");
      },
      now: () => time.now,
      inspect: async (proposal) => ({ ...coordinationInspection(proposal), owners: currentOwners }),
    });
    const schema = () =>
      database.connection
        .prepare("SELECT name,sql FROM sqlite_master WHERE name LIKE 'native_%' ORDER BY name")
        .all();
    const originalSchema = schema(),
      subjects: SafeProposal[] = [],
      started = performance.now();
    const maximumData: Hex = `0x${"ab".repeat(MAX_CALLDATA_BYTES)}`;
    // Thirty maximum payloads leave room for all256records and255extra confirmations
    // in this real serialized fixture; the byte ledger below must exceed97% of8MiB.
    await Array.from({ length: LIMITS.proposals }).reduce<Promise<void>>(
      async (previous, _, index) => {
        await previous;
        const proposal = coordinationProposal(
          {
            nonce: String(7 + LIMITS.proposalsPerSafe - 1 - (index % LIMITS.proposalsPerSafe)),
            ...(index < 30 ? { data: maximumData } : {}),
          },
          index < LIMITS.proposalsPerSafe ? coordinationSafe : safeAt(1),
        );
        subjects.push(proposal);
        await store.submit(
          {
            schemaVersion: "safu.native-submit.v1",
            proposal,
            confirmation: {
              owner: firstOwner.address,
              signature: await firstOwner.sign({ hash: proposal.safeTxHash }),
            },
          },
          signal(),
        );
      },
      Promise.resolve(),
    );
    const subject = subjects[0];
    if (!subject) throw new Error("Missing full-store fixture proposal");
    const original = store.get(scope, subject.safeTxHash, signal()),
      filledAt = performance.now(),
      confirmationStatements = database.statements;
    time.now += 50_000;
    await owners.slice(1, LIMITS.confirmations).reduce<Promise<void>>(async (previous, owner) => {
      await previous;
      await store.confirm(
        {
          schemaVersion: "safu.native-confirm.v1",
          scope,
          safeTxHash: subject.safeTxHash,
          confirmation: {
            owner: owner.address,
            signature: await owner.sign({ hash: subject.safeTxHash }),
          },
        },
        signal(),
      );
    }, Promise.resolve());
    const dense = store.get(scope, subject.safeTxHash, signal());
    expect(dense.confirmations).toHaveLength(LIMITS.confirmations);
    expect(dense.proposal).toEqual(subject);
    expect(dense.createdAt).toBe(original.createdAt);
    expect(dense.expiresAt).toBe(original.expiresAt);
    const retainedAt = performance.now(),
      retainedStatements = database.statements - confirmationStatements,
      detailStart = performance.now(),
      detailStatements = database.statements;
    expect(store.get(scope, subject.safeTxHash, signal())).toEqual(dense);
    const detailMs = performance.now() - detailStart,
      detailSqlStatements = database.statements - detailStatements,
      listStart = performance.now(),
      listStatements = database.statements,
      first = store.list({ scope, limit: 100 }, signal());
    expect(first.count).toBe(LIMITS.proposalsPerSafe);
    expect(first.results).toHaveLength(100);
    expect(first.results.find((row) => row.safeTxHash === subject.safeTxHash)?.confirmations).toBe(
      LIMITS.confirmations,
    );
    expect(nativeCoordinationBytes(first)).toBeLessThan(64 * 1024);
    const metadataMs = performance.now() - listStart,
      metadataSqlStatements = database.statements - listStatements;
    const canonical = () =>
      database.connection.prepare("SELECT * FROM native_coordination_proposals ORDER BY id").all();
    const beforeRefusals = canonical(),
      metaBefore = database.connection.prepare("SELECT * FROM native_coordination_meta").get();
    expect(beforeRefusals).toHaveLength(LIMITS.proposals);
    expect(metaBefore?.records).toBe(LIMITS.proposals);
    expect(metaBefore?.scopes).toBe(2);
    expect(metaBefore?.bytes).toBeGreaterThan(LIMITS.storedBytes * 0.97);
    expect(metaBefore?.bytes).toBeLessThanOrEqual(LIMITS.storedBytes);
    expect(metaBefore?.bytes).toBe(
      database.connection
        .prepare("SELECT SUM(bytes) AS bytes FROM native_coordination_proposals")
        .get()?.bytes,
    );
    time.now += 50_000;
    const retry = await store.confirm(
      {
        schemaVersion: "safu.native-confirm.v1",
        scope,
        safeTxHash: subject.safeTxHash,
        confirmation: {
          owner: firstOwner.address,
          signature: await firstOwner.sign({ hash: subject.safeTxHash }),
        },
      },
      signal(),
    );
    expect(retry.record).toEqual(dense);
    expect(retry.confirmationCreated).toBe(false);
    const overflow = coordinationProposal({}, safeAt(2));
    await expect(
      store.submit(
        {
          schemaVersion: "safu.native-submit.v1",
          proposal: overflow,
          confirmation: {
            owner: firstOwner.address,
            signature: await firstOwner.sign({ hash: overflow.safeTxHash }),
          },
        },
        signal(),
      ),
    ).rejects.toMatchObject({ status: 429, code: "native_storage_limit" });
    const joined = owners.at(-1);
    if (!joined) throw new Error("Missing joining full-store fixture owner");
    currentOwners = owners.slice(1).map(({ address }) => address);
    await expect(
      store.confirm(
        {
          schemaVersion: "safu.native-confirm.v1",
          scope,
          safeTxHash: subject.safeTxHash,
          confirmation: {
            owner: joined.address,
            signature: await joined.sign({ hash: subject.safeTxHash }),
          },
        },
        signal(),
      ),
    ).rejects.toMatchObject({ status: 429, code: "native_confirmation_limit" });
    expect(canonical()).toEqual(beforeRefusals);
    expect(database.connection.prepare("SELECT * FROM native_coordination_meta").get()).toEqual(
      metaBefore,
    );
    time.now = original.expiresAt;
    expect(() => store.get(scope, subject.safeTxHash, signal())).toThrow("native_proposal_expired");
    expect(store.list({ scope, limit: 100 }, signal()).count).toBe(0);
    time.now += LIMITS.expiredIdentityMs - 1;
    expect(store.cleanup(signal())).toEqual({ removed: 0, remaining: LIMITS.proposals });
    expect(canonical()).toEqual(beforeRefusals);
    time.now++;
    const physicalBytesAtCapacity = statSync(file).size,
      cleanupStart = performance.now(),
      cleanupStatements = database.statements,
      cleanupBatches = [];
    for (let remaining = LIMITS.proposals; remaining > 0; remaining -= LIMITS.cleanupRecords) {
      const result = store.cleanup(signal());
      expect(result).toEqual({
        removed: LIMITS.cleanupRecords,
        remaining: remaining - LIMITS.cleanupRecords,
      });
      expect(
        database.connection
          .prepare("SELECT COUNT(*) AS count FROM native_coordination_proposals")
          .get()?.count,
      ).toBe(result.remaining);
      cleanupBatches.push(result.removed);
    }
    expect(store.cleanup(signal())).toEqual({ removed: 0, remaining: 0 });
    expect(
      database.connection
        .prepare("SELECT records,bytes,scopes FROM native_coordination_meta")
        .get(),
    ).toEqual({ records: 0, bytes: 0, scopes: 0 });
    expect(
      database.connection.prepare("SELECT COUNT(*) AS count FROM native_coordination_scopes").get()
        ?.count,
    ).toBe(0);
    expect(schema()).toEqual(originalSchema);
    measurements.push({
      case: "256recordsNear8MiBWithOne256confirmationRecord",
      records: beforeRefusals.length,
      denseRecordConfirmations: dense.confirmations.length,
      maximumCalldataRecords: subjects.filter(
        (proposal) => proposal.transaction.data === maximumData,
      ).length,
      accountedJsonBytes: metaBefore?.bytes,
      detailResponseBytes: nativeCoordinationBytes(dense),
      metadataResponseBytes: nativeCoordinationBytes(first),
      physicalBytesAtCapacity,
      fillWallMs: filledAt - started,
      retainConfirmationsWallMs: retainedAt - filledAt,
      retainConfirmationSqlStatements: retainedStatements,
      detailMs,
      detailSqlStatements,
      metadataMs,
      metadataSqlStatements,
      cleanupWallMs: performance.now() - cleanupStart,
      cleanupSqlStatements: database.statements - cleanupStatements,
      cleanupBatches,
      sqlStatements: database.statements,
      sqlReturnedRows: database.returnedRows,
      note: "Real Node SQLite at record capacity and >97% byte occupancy with one maximum-confirmation record; not simultaneous maximum global confirmation density, Worker CPU, billed rows, HTTP latency or production admission proof. Direct assertion queries are excluded from adapter statement/returned-row counters.",
    });
  }, 20_000);
  it("preserves128KiBcalldata, measures a maximum write and refuses aggregate8MiB before insertion", async () => {
    const directory = mkdtempSync(join(tmpdir(), "safu-native-max-")),
      file = join(directory, "store.sqlite");
    close.push(() => rmSync(directory, { recursive: true, force: true }));
    const data: Hex = `0x${"ab".repeat(MAX_CALLDATA_BYTES)}`;
    const { database, store } = fixture(file),
      largest = await coordinationSubmission(coordinationProposal({ data })),
      start = performance.now(),
      cpu = process.cpuUsage(),
      before = database.statements;
    const accepted = await store.submit(largest, signal()),
      cpuUsed = process.cpuUsage(cpu);
    expect(accepted.record.proposal.transaction.data).toBe(data);
    expect(nativeCoordinationBytes(accepted.record)).toBeLessThanOrEqual(LIMITS.recordBytes);
    measurements.push({
      case: "128KiBcalldataOneConfirmation",
      calldataBytes: MAX_CALLDATA_BYTES,
      requestBytes: nativeCoordinationBytes(largest),
      recordBytes: nativeCoordinationBytes(accepted.record),
      wallMs: performance.now() - start,
      cpuMicroseconds: cpuUsed.user + cpuUsed.system,
      sqlStatements: database.statements - before,
    });
    let count = 1,
      refused = false;
    await Array.from({ length: LIMITS.proposalsPerSafe - 1 }).reduce<Promise<void>>(
      async (previous, _, position) => {
        await previous;
        if (refused) return;
        const index = position + 1;
        const submission = await coordinationSubmission(
          coordinationProposal({ data, nonce: String(7 + index) }),
        );
        try {
          await store.submit(submission, signal());
          count++;
        } catch (cause) {
          expect(cause).toMatchObject({ status: 429, code: "native_storage_limit" });
          expect(() => store.get(scope, submission.proposal.safeTxHash, signal())).toThrow(
            "missing",
          );
          refused = true;
        }
      },
      Promise.resolve(),
    );
    expect(refused).toBe(true);
    expect(count).toBeLessThan(128);
    const ledger = database.connection
      .prepare("SELECT records,bytes,scopes FROM native_coordination_meta")
      .get();
    expect(ledger?.records).toBe(count);
    expect(typeof ledger?.bytes).toBe("number");
    if (typeof ledger?.bytes !== "number") throw new Error("Missing byte ledger");
    expect(ledger.bytes).toBeLessThanOrEqual(LIMITS.storedBytes);
    const metadata = store.list({ scope, limit: 100 }, signal());
    expect(metadata.results).toHaveLength(count);
    expect(nativeCoordinationBytes(metadata)).toBeLessThan(64 * 1024);
    measurements.push({
      case: "8MiBmaximumPayloadCapacity",
      records: count,
      accountedJsonBytes: ledger.bytes,
      physicalSqliteFileBytes: statSync(file).size,
      metadataResponseBytes: nativeCoordinationBytes(metadata),
      sqlStatements: database.statements,
      sqlReturnedRows: database.returnedRows,
      note: "SQL returned rows/statements are measured; they are not Cloudflare billed row reads/writes",
    });
    expect(() => coordinationProposal({ data: `0x${data.slice(2)}ab` })).toThrow();
  }, 20_000);
  it("atomically caps256owner confirmations even after a new owner joins", async () => {
    const database = new CoordinationSqlite();
    close.push(() => database.close());
    const owners = Array.from({ length: LIMITS.confirmations + 1 }, (_, index) =>
      privateKeyToAccount(
        `0x${BigInt(index + 1)
          .toString(16)
          .padStart(64, "0")}`,
      ),
    );
    const subject = coordinationProposal();
    const store = nativeCoordinationStore(database, {
      verifyExecution: async () => {
        throw new Error("Execution detail profile unavailable in this fixture.");
      },
      now: () => 1_000_000,
      inspect: async (proposal) => ({
        ...coordinationInspection(proposal),
        owners: owners.slice(0, LIMITS.confirmations).map(({ address }) => address),
      }),
    });
    await owners.slice(0, LIMITS.confirmations).reduce<Promise<void>>(async (previous, owner) => {
      await previous;
      await store.submit(
        {
          schemaVersion: "safu.native-submit.v1",
          proposal: subject,
          confirmation: {
            owner: owner.address,
            signature: await owner.sign({ hash: subject.safeTxHash }),
          },
        },
        signal(),
      );
    }, Promise.resolve());
    const before = store.get(scope, subject.safeTxHash, signal());
    expect(before.confirmations).toHaveLength(256);
    const joined = owners.at(-1);
    if (!joined) throw new Error("Missing joining fixture owner");
    const rotated = nativeCoordinationStore(database, {
      verifyExecution: async () => {
        throw new Error("Execution detail profile unavailable in this fixture.");
      },
      now: () => 1_000_001,
      inspect: async (proposal) => ({
        ...coordinationInspection(proposal),
        owners: owners.slice(1).map(({ address }) => address),
      }),
    });
    await expect(
      rotated.submit(
        {
          schemaVersion: "safu.native-submit.v1",
          proposal: subject,
          confirmation: {
            owner: joined.address,
            signature: await joined.sign({ hash: subject.safeTxHash }),
          },
        },
        signal(),
      ),
    ).rejects.toMatchObject({ status: 429, code: "native_confirmation_limit" });
    expect(rotated.get(scope, subject.safeTxHash, signal())).toEqual(before);
  }, 20_000);
  it("cleans at most16expired identities and rolls back a canceled cleanup batch", async () => {
    const { database, store, time } = fixture();
    await Array.from({ length: 17 }).reduce<Promise<void>>(async (previous, _, index) => {
      await previous;
      await store.submit(
        await coordinationSubmission(coordinationProposal({ nonce: String(index + 7) })),
        signal(),
      );
    }, Promise.resolve());
    time.now += LIMITS.retentionMs + LIMITS.expiredIdentityMs;
    const aborted = new AbortController();
    database.afterStatement = (query) => {
      if (query.startsWith("DELETE FROM native_coordination_proposals")) aborted.abort();
    };
    expect(() => store.cleanup(aborted.signal)).toThrow();
    database.afterStatement = undefined;
    expect(store.cleanup(signal())).toEqual({ removed: 16, remaining: 1 });
    expect(store.cleanup(signal())).toEqual({ removed: 1, remaining: 0 });
    expect(
      database.connection.prepare("SELECT COUNT(*) AS count FROM native_coordination_scopes").get()
        ?.count,
    ).toBe(0);
    measurements.push({
      case: "cleanup",
      firstBatch: 16,
      secondBatch: 1,
      canceledBatchRolledBack: true,
    });
  });
});
