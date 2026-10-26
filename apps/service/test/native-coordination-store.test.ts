import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { nativeExecutionAttachmentSchema } from "@safu/core/native-coordination";
import { NATIVE_COORDINATION_LIMITS as LIMITS } from "@safu/core/native-coordination";
import { nativeCoordinationStore } from "../src/native-coordination-store.js";
import {
  CoordinationSqlite,
  coordinationInspection,
  coordinationOwners,
  coordinationProposal,
  coordinationSafe,
  coordinationSubmission,
} from "./native-coordination-sqlite.js";

const signal = () => new AbortController().signal;
const scope = { chainId: 31337, safe: coordinationSafe };
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const release of cleanup.splice(0).reverse()) release();
});
type ExecutionVerifier = Parameters<typeof nativeCoordinationStore>[1]["verifyExecution"];
function fixture(
  path?: string,
  verifyExecution: ExecutionVerifier = async () => {
    throw new Error("Execution detail profile unavailable in this fixture.");
  },
) {
  const database = new CoordinationSqlite(path);
  cleanup.push(() => database.close());
  const time = { now: 1_000_000 };
  const inspect = vi.fn(async (proposal: Parameters<typeof coordinationInspection>[0]) =>
    coordinationInspection(proposal),
  );
  const store = nativeCoordinationStore(database, {
    verifyExecution,
    now: () => time.now,
    inspect,
  });
  return { database, time, inspect, store };
}
const ticks = async () => {
  await Array.from({ length: 10 }).reduce<Promise<void>>(async (previous) => {
    await previous;
    await Promise.resolve();
  }, Promise.resolve());
};

describe("transactional native coordination store", () => {
  it("survives disk restart with exact proposal/owner bytes and an unchanged retry expiry", async () => {
    const directory = mkdtempSync(join(tmpdir(), "safu-native-store-")),
      file = join(directory, "store.sqlite");
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
    const first = fixture(file),
      submission = await coordinationSubmission();
    const admitted = await first.store.submit(submission, signal());
    expect(admitted.created).toBe(true);
    first.time.now += 50_000;
    expect((await first.store.submit(submission, signal())).record).toEqual(admitted.record);
    const statements = first.database.statements;
    const second = fixture(file);
    expect(second.store.get(scope, submission.proposal.safeTxHash, signal())).toEqual(
      admitted.record,
    );
    const confirmation = await coordinationSubmission(submission.proposal, 1);
    second.time.now = first.time.now;
    const merged = await second.store.confirm(
      {
        schemaVersion: "safu.native-confirm.v1",
        scope,
        safeTxHash: submission.proposal.safeTxHash,
        confirmation: confirmation.confirmation,
      },
      signal(),
    );
    expect(merged.created).toBe(false);
    expect(merged.confirmationCreated).toBe(true);
    expect(merged.record.confirmations.map(({ signature }) => signature).sort()).toEqual(
      [submission.confirmation.signature, confirmation.confirmation.signature].sort(),
    );
    expect(merged.record.proposal).toEqual(submission.proposal);
    expect(merged.record.expiresAt).toBe(admitted.record.expiresAt);
    expect(second.store.list({ scope }, signal())).toMatchObject({
      count: 1,
      coverage: "retained-native-records",
      results: [{ confirmations: 2 }],
    });
    expect(first.database.statements).toBe(statements);
    expect(statSync(file).size).toBeGreaterThan(0);
  });
  it("atomically merges simultaneous owners and retains distinct same-nonce competitors", async () => {
    const { store } = fixture(),
      initial = await coordinationSubmission();
    await store.submit(initial, signal());
    const [a, b] = await Promise.all([
      coordinationSubmission(initial.proposal, 1),
      coordinationSubmission(initial.proposal, 2),
    ]);
    await Promise.all(
      [a, b].map(({ confirmation }) =>
        store.confirm(
          {
            schemaVersion: "safu.native-confirm.v1",
            scope,
            safeTxHash: initial.proposal.safeTxHash,
            confirmation,
          },
          signal(),
        ),
      ),
    );
    const record = store.get(scope, initial.proposal.safeTxHash, signal());
    expect(record.confirmations).toHaveLength(3);
    const competing = await coordinationSubmission(
      coordinationProposal({ value: "9", operation: 1 }),
    );
    await store.submit(competing, signal());
    const listing = store.list({ scope }, signal());
    expect(listing.count).toBe(2);
    expect(listing.results.map(({ nonce }) => nonce)).toEqual(["7", "7"]);
    expect(new Set(listing.results.map(({ safeTxHash }) => safeTxHash)).size).toBe(2);
  });
  it("refuses alternative valid same-owner signature without changing the record", async () => {
    const { store } = fixture(),
      submission = await coordinationSubmission(),
      owner = coordinationOwners[0];
    if (!owner) throw new Error("Missing fixture owner");
    const accepted = await store.submit(submission, signal());
    const signed = await owner.signMessage({ message: { raw: submission.proposal.safeTxHash } });
    const signature = `0x${signed.slice(2, 130)}${signed.endsWith("1b") ? "1f" : "20"}`;
    await expect(
      store.submit({ ...submission, confirmation: { owner: owner.address, signature } }, signal()),
    ).rejects.toMatchObject({ status: 409, code: "native_confirmation_conflict" });
    expect(store.get(scope, submission.proposal.safeTxHash, signal())).toEqual(accepted.record);
  });
  it("rolls back SQLite partial writes, aborts and observation expiry after insert", async () => {
    const { database, store, time } = fixture(),
      submission = await coordinationSubmission();
    database.afterStatement = (query) => {
      if (query.startsWith("INSERT INTO native_coordination_scopes"))
        throw new Error("Synthetic storage failure");
    };
    await expect(store.submit(submission, signal())).rejects.toThrow("Synthetic storage failure");
    database.afterStatement = undefined;
    expect(store.list({ scope }, signal()).count).toBe(0);
    const controller = new AbortController();
    database.afterStatement = (query) => {
      if (query.startsWith("INSERT INTO native_coordination_proposals")) controller.abort();
    };
    await expect(store.submit(submission, controller.signal)).rejects.toThrow();
    database.afterStatement = undefined;
    expect(store.list({ scope }, signal()).count).toBe(0);
    database.afterStatement = (query) => {
      if (query.startsWith("INSERT INTO native_coordination_proposals"))
        time.now += LIMITS.observationMs + 1;
    };
    await expect(store.submit(submission, signal())).rejects.toMatchObject({
      status: 409,
      code: "native_observation_expired",
    });
    database.afterStatement = undefined;
    expect(store.list({ scope }, signal()).count).toBe(0);
    expect(database.rollbacks).toBe(3);
    await expect(store.submit(submission, signal())).resolves.toMatchObject({ created: true });
  });
  it("settles canceled callers promptly, retains raw occupancy and never commits late inspection", async () => {
    const database = new CoordinationSqlite();
    cleanup.push(() => database.close());
    const releases: (() => void)[] = [],
      inspect = vi.fn(async (subject: Parameters<typeof coordinationInspection>[0]) => {
        await new Promise<void>((resolve) => releases.push(resolve));
        return coordinationInspection(subject);
      });
    const store = nativeCoordinationStore(database, {
      verifyExecution: async () => {
        throw new Error("Execution detail profile unavailable in this fixture.");
      },
      now: () => 1_000_000,
      inspect,
    });
    const submission = await coordinationSubmission(),
      first = new AbortController(),
      second = new AbortController();
    const a = store.submit(submission, first.signal),
      b = store.submit(submission, second.signal);
    const aRejected = expect(a).rejects.toThrow(),
      bRejected = expect(b).rejects.toThrow();
    await ticks();
    first.abort();
    second.abort();
    await Promise.all([aRejected, bRejected]);
    await expect(store.submit(submission, signal())).rejects.toMatchObject({ status: 429 });
    expect(inspect).toHaveBeenCalledTimes(2);
    for (const release of releases) release();
    await ticks();
    expect(store.list({ scope }, signal()).count).toBe(0);
    const c = store.submit(submission, signal());
    await ticks();
    releases.at(-1)?.();
    await c;
    expect(store.list({ scope }, signal()).count).toBe(1);
  });
  it("expires without renewal, retains finite identity, cleans bounded records and permits a new window", async () => {
    const { store, time } = fixture(),
      submission = await coordinationSubmission(),
      first = await store.submit(submission, signal());
    time.now = first.record.expiresAt;
    expect(() => store.get(scope, submission.proposal.safeTxHash, signal())).toThrow("expired");
    await expect(store.submit(submission, signal())).rejects.toMatchObject({ status: 410 });
    expect(store.list({ scope }, signal()).count).toBe(0);
    expect(store.cleanup(signal())).toEqual({ removed: 0, remaining: 1 });
    time.now += LIMITS.expiredIdentityMs;
    expect(store.cleanup(signal())).toEqual({ removed: 1, remaining: 0 });
    const renewed = await store.submit(submission, signal());
    expect(renewed.created).toBe(true);
    expect(renewed.record.createdAt).toBe(time.now);
    expect(renewed.record.expiresAt).toBe(time.now + LIMITS.retentionMs);
  });
  it("refuses wrong scope/hash, stale owner/nonce, unsupported wire fields and corrupt storage", async () => {
    const { store, database, inspect } = fixture(),
      submission = await coordinationSubmission();
    expect(() =>
      store.get({ ...scope, chainId: 1 }, submission.proposal.safeTxHash, signal()),
    ).toThrow("missing");
    await expect(store.submit({ ...submission, delegate: true }, signal())).rejects.toThrow();
    expect(inspect).not.toHaveBeenCalled();
    inspect.mockImplementationOnce(async (subject) => ({
      ...coordinationInspection(subject),
      nonce: "8",
      nonceMatches: false,
    }));
    await expect(store.submit(submission, signal())).rejects.toThrow("consumed");
    inspect.mockImplementationOnce(async (subject) => ({
      ...coordinationInspection(subject),
      owners: [coordinationOwners[1]?.address ?? coordinationSafe],
      threshold: 1,
    }));
    await expect(store.submit(submission, signal())).rejects.toThrow("current Safe owner");
    await store.submit(submission, signal());
    database.sql.exec("UPDATE native_coordination_proposals SET bytes=bytes+1");
    expect(() => store.get(scope, submission.proposal.safeTxHash, signal())).toThrow(
      "native_storage_invalid",
    );
  });
  it("keeps uint256 nonce ordering exact and refuses changed or expired pagination", async () => {
    const { store, time } = fixture(),
      nonces = ["7", "10", "9007199254740993", ((1n << 256n) - 1n).toString()];
    await nonces.reduce<Promise<void>>(async (previous, nonce) => {
      await previous;
      await store.submit(await coordinationSubmission(coordinationProposal({ nonce })), signal());
    }, Promise.resolve());
    const page = store.list({ scope, limit: 2 }, signal());
    expect(page.results.map(({ nonce }) => nonce)).toEqual([...nonces].reverse().slice(0, 2));
    const next = store.list({ scope, limit: 2, cursor: page.next }, signal());
    expect(next.results.map(({ nonce }) => nonce)).toEqual(["10", "7"]);
    expect(next.next).toBeNull();
    await store.submit(
      await coordinationSubmission(coordinationProposal({ nonce: "11" })),
      signal(),
    );
    expect(() => store.list({ scope, limit: 2, cursor: page.next }, signal())).toThrow(
      "cursor_stale",
    );
    const fresh = store.list({ scope, limit: 2 }, signal());
    time.now += LIMITS.retentionMs;
    expect(() => store.list({ scope, limit: 2, cursor: fresh.next }, signal())).toThrow(
      "cursor_stale",
    );
    expect(() => store.list({ scope, executed: false }, signal())).toThrow();
    expect(() => store.list({ scope, nonceGte: (1n << 256n).toString() }, signal())).toThrow();
    expect(() => store.list({ scope, limit: 101 }, signal())).toThrow();
  });
  it("merges signature-only and declared-owner confirmations atomically with exact retry nonrenewal", async () => {
    const { store, time } = fixture(),
      first = await coordinationSubmission();
    const original = await store.submit(first, signal());
    const [second, third] = await Promise.all([
      coordinationSubmission(first.proposal, 1),
      coordinationSubmission(first.proposal, 2),
    ]);
    await Promise.all([
      store.confirmSignature(
        { scope, safeTxHash: first.proposal.safeTxHash, signature: second.confirmation.signature },
        signal(),
      ),
      store.confirm(
        {
          schemaVersion: "safu.native-confirm.v1",
          scope,
          safeTxHash: first.proposal.safeTxHash,
          confirmation: third.confirmation,
        },
        signal(),
      ),
    ]);
    const merged = store.get(scope, first.proposal.safeTxHash, signal());
    expect(
      merged.confirmations.map((value) => ({ owner: value.owner, signature: value.signature })),
    ).toEqual(
      [first.confirmation, second.confirmation, third.confirmation].sort((a, b) =>
        a.owner.localeCompare(b.owner),
      ),
    );
    time.now += 1000;
    const retried = await store.confirmSignature(
      { scope, safeTxHash: first.proposal.safeTxHash, signature: second.confirmation.signature },
      signal(),
    );
    expect(retried).toMatchObject({ created: false, confirmationCreated: false, record: merged });
    expect(retried.record.expiresAt).toBe(original.record.expiresAt);
  });
  it("retains shared raw inspection occupancy and original rows after canceled signature-only writes", async () => {
    const f = fixture(),
      first = await coordinationSubmission();
    const original = await f.store.submit(first, signal());
    const second = await coordinationSubmission(first.proposal, 1),
      releases: (() => void)[] = [];
    f.inspect.mockImplementation(async (proposal) => {
      await new Promise<void>((resolve) => releases.push(resolve));
      return coordinationInspection(proposal);
    });
    const a = new AbortController(),
      b = new AbortController();
    const input = {
      scope,
      safeTxHash: first.proposal.safeTxHash,
      signature: second.confirmation.signature,
    };
    const pending = [
      f.store.confirmSignature(input, a.signal),
      f.store.confirmSignature(input, b.signal),
    ];
    const refused = pending.map((value) => expect(value).rejects.toThrow());
    await ticks();
    a.abort();
    b.abort();
    await Promise.all(refused);
    await expect(f.store.confirmSignature(input, signal())).rejects.toMatchObject({
      status: 429,
      code: "native_admission_busy",
    });
    expect(f.inspect).toHaveBeenCalledTimes(3);
    for (const release of releases) release();
    await ticks();
    expect(f.store.get(scope, first.proposal.safeTxHash, signal())).toEqual(original.record);
    f.inspect.mockImplementation(async (proposal) => coordinationInspection(proposal));
    expect((await f.store.confirmSignature(input, signal())).confirmationCreated).toBe(true);
  });
  it("refuses missing/expired/consumed/wrong-owner signature-only confirmations without mutating canonical rows", async () => {
    const f = fixture(),
      first = await coordinationSubmission(),
      other = await coordinationSubmission(coordinationProposal({ value: "99" }), 1);
    await expect(
      f.store.confirmSignature(
        { scope, safeTxHash: first.proposal.safeTxHash, signature: first.confirmation.signature },
        signal(),
      ),
    ).rejects.toMatchObject({ status: 404 });
    expect(f.inspect).not.toHaveBeenCalled();
    const original = await f.store.submit(first, signal());
    await expect(
      f.store.confirmSignature(
        { scope, safeTxHash: first.proposal.safeTxHash, signature: other.confirmation.signature },
        signal(),
      ),
    ).rejects.toThrow();
    f.inspect.mockImplementationOnce(async (proposal) => ({
      ...coordinationInspection(proposal),
      nonce: "8",
      nonceMatches: false,
    }));
    await expect(
      f.store.confirmSignature(
        { scope, safeTxHash: first.proposal.safeTxHash, signature: first.confirmation.signature },
        signal(),
      ),
    ).rejects.toThrow("consumed");
    expect(f.store.get(scope, first.proposal.safeTxHash, signal())).toEqual(original.record);
    f.time.now = original.record.expiresAt;
    await expect(
      f.store.confirmSignature(
        { scope, safeTxHash: first.proposal.safeTxHash, signature: first.confirmation.signature },
        signal(),
      ),
    ).rejects.toMatchObject({ status: 410 });
    expect(
      f.database.connection.prepare("SELECT revision,records FROM native_coordination_meta").get(),
    ).toMatchObject({ revision: 1, records: 1 });
  });
});

// Storage tests inject proof results deliberately; genuine Core/Geth/APIKit proof is a separate owned fixture.
const executionHash = "0x" + "44".repeat(32);
const executionHashSchema = nativeExecutionAttachmentSchema.shape.transactionHash;
const storageProof: ExecutionVerifier = async (proposal, transactionHash) => ({
  proposal,
  transactionHash,
  executor: coordinationSafe,
  blockHash: executionHashSchema.parse("0x" + "55".repeat(32)),
  blockNumber: 4,
  blockTimestamp: "1000",
  historicalThreshold: 2,
  isSuccessful: true,
  ethGasPrice: null,
});
function attachment(proposal: Parameters<typeof coordinationInspection>[0]) {
  return nativeExecutionAttachmentSchema.parse({
    schemaVersion: "safu.native-execution-reference.v1",
    scope,
    safeTxHash: proposal.safeTxHash,
    transactionHash: executionHash,
  });
}
describe("explicit execution reference persistence and freshness", () => {
  it("attaches once, retries idempotently and verifies GET without renewing record expiry/revision", async () => {
    const directory = mkdtempSync(join(tmpdir(), "safu-native-reference-")),
      file = join(directory, "record.sqlite");
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
    const verify = vi.fn<ExecutionVerifier>(storageProof),
      f = fixture(file, verify),
      submission = await coordinationSubmission();
    const before = await f.store.submit(submission, signal()),
      meta = f.store.list({ scope }, signal());
    f.time.now += 1;
    const first = await f.store.attachExecutionReference(attachment(submission.proposal), signal());
    expect(first.created).toBe(true);
    const attached = f.store.get(scope, submission.proposal.safeTxHash, signal());
    expect(attached.expiresAt).toBe(before.record.expiresAt);
    expect(attached.confirmations).toEqual(before.record.confirmations);
    expect(f.store.list({ scope }, signal()).revision).toBe(meta.revision + 1);
    f.time.now += 1;
    expect(
      (await f.store.attachExecutionReference(attachment(submission.proposal), signal())).created,
    ).toBe(false);
    expect(f.store.get(scope, submission.proposal.safeTxHash, signal())).toEqual(attached);
    const verified = await f.store.verifyExistingExecution(
      scope,
      submission.proposal.safeTxHash,
      signal(),
    );
    expect(verified.record).toEqual(attached);
    expect(f.store.list({ scope }, signal()).revision).toBe(meta.revision + 1);
    expect(verify).toHaveBeenCalledTimes(3);
    const reopened = fixture(file, storageProof);
    reopened.time.now = f.time.now;
    expect(reopened.store.get(scope, submission.proposal.safeTxHash, signal())).toEqual(attached);
  });
  it("preserves an attached reference during a later valid owner confirmation", async () => {
    const f = fixture(undefined, storageProof),
      submission = await coordinationSubmission();
    await f.store.submit(submission, signal());
    await f.store.attachExecutionReference(attachment(submission.proposal), signal());
    const before = f.store.get(scope, submission.proposal.safeTxHash, signal());
    const next = await coordinationSubmission(submission.proposal, 1);
    await f.store.confirm(
      {
        schemaVersion: "safu.native-confirm.v1",
        scope,
        safeTxHash: submission.proposal.safeTxHash,
        confirmation: next.confirmation,
      },
      signal(),
    );
    const after = f.store.get(scope, submission.proposal.safeTxHash, signal());
    expect(after.confirmations).toHaveLength(2);
    expect(after.executionReference).toEqual(before.executionReference);
    expect(after.expiresAt).toBe(before.expiresAt);
  });
  it("rejects a distinct second hash before verification and leaves the retained reference unchanged", async () => {
    const verify = vi.fn<ExecutionVerifier>(storageProof),
      f = fixture(undefined, verify),
      submission = await coordinationSubmission();
    await f.store.submit(submission, signal());
    const request = attachment(submission.proposal);
    await f.store.attachExecutionReference(request, signal());
    const prior = f.store.get(scope, submission.proposal.safeTxHash, signal());
    await expect(
      f.store.attachExecutionReference(
        { ...request, transactionHash: "0x" + "66".repeat(32) },
        signal(),
      ),
    ).rejects.toMatchObject({ code: "native_reference_conflict" });
    expect(verify).toHaveBeenCalledTimes(1);
    expect(f.store.get(scope, submission.proposal.safeTxHash, signal())).toEqual(prior);
  });
  it("refuses a same-record confirmation change while reference verification is held", async () => {
    const gate: { release?: () => void } = {};
    const held = new Promise<void>((resolve) => {
      gate.release = resolve;
    });
    const verify = vi.fn<ExecutionVerifier>(async (...args) => {
      await held;
      return storageProof(...args);
    });
    const f = fixture(undefined, verify),
      submission = await coordinationSubmission();
    await f.store.submit(submission, signal());
    const pending = f.store.attachExecutionReference(attachment(submission.proposal), signal());
    try {
      await ticks();
      expect(verify).toHaveBeenCalledTimes(1);
      const extra = await coordinationSubmission(submission.proposal, 1);
      await f.store.confirm(
        {
          schemaVersion: "safu.native-confirm.v1",
          scope,
          safeTxHash: submission.proposal.safeTxHash,
          confirmation: extra.confirmation,
        },
        signal(),
      );
    } finally {
      gate.release?.();
    }
    await expect(pending).rejects.toMatchObject({ code: "native_reference_stale" });
    expect(
      f.store.get(scope, submission.proposal.safeTxHash, signal()).executionReference,
    ).toBeUndefined();
  });
  it("does not attach or renew expiry when the existing row expires during verification", async () => {
    const gate: { release?: () => void } = {};
    const held = new Promise<void>((resolve) => {
      gate.release = resolve;
    });
    const verify: ExecutionVerifier = async (...args) => {
      await held;
      return storageProof(...args);
    };
    const f = fixture(undefined, verify),
      submission = await coordinationSubmission();
    const initial = await f.store.submit(submission, signal()),
      meta = f.store.list({ scope }, signal());
    const pending = f.store.attachExecutionReference(attachment(submission.proposal), signal());
    try {
      await ticks();
      f.time.now = initial.record.expiresAt;
    } finally {
      gate.release?.();
    }
    await expect(pending).rejects.toMatchObject({ code: "native_proposal_expired" });
    expect(f.store.list({ scope }, signal()).revision).toBe(meta.revision);
    const rows = f.database.sql.exec("SELECT record FROM native_coordination_proposals").toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.record).toBe(JSON.stringify(initial.record));
  });
  it("keeps unattached or missing compatibility detail unsupported without verification", async () => {
    const verify = vi.fn<ExecutionVerifier>(storageProof),
      f = fixture(undefined, verify),
      submission = await coordinationSubmission();
    await f.store.submit(submission, signal());
    await expect(
      f.store.verifyExistingExecution(scope, submission.proposal.safeTxHash, signal()),
    ).rejects.toMatchObject({ status: 501 });
    await expect(
      f.store.verifyExistingExecution(scope, "0x" + "77".repeat(32), signal()),
    ).rejects.toMatchObject({ status: 501 });
    expect(verify).not.toHaveBeenCalled();
  });
});
