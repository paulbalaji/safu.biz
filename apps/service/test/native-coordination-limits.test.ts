import { afterEach, afterAll, describe, expect, it } from "vitest";
import { writeFileSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { MAX_CALLDATA_BYTES } from "@safu/core";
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
