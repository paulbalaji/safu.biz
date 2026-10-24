import { describe, expect, it } from "vitest";
import { numberToHex, zeroAddress } from "viem";
import { createProposal } from "@safu/core";
import {
  SAFE_IMPORT_LIMITS,
  safeImportPageSchema,
  type SafeImportPage,
} from "@safu/core/safe-import";
import {
  ActivityAutomation,
  automaticContinuationQuery,
  loadedPendingPageLimit,
} from "../src/activity-automation.js";
import type { SafeActivityAccount, SafeActivityResult } from "../src/safe-activity.js";

const scopes = Array.from({ length: 32 }, (_, index) => ({
  chainId: 1,
  safe: numberToHex(index + 1, { size: 20 }),
}));
if (!scopes[0]) throw new Error("Missing fixture scope");
const scope = scopes[0];
const stored = (): SafeActivityResult => ({ accounts: [], generation: "legacy", scopes: [] });
function sourcePage(
  input: Partial<Omit<SafeImportPage, "offset" | "nextOffset">> & {
    offset?: number;
    nextOffset?: number | null;
  } = {},
): SafeImportPage {
  const ok = input.status === undefined || input.status === "ok";
  const offset = input.offset ?? 0;
  return safeImportPageSchema.parse({
    schemaVersion: "safu.safe-import.v1",
    ...scope,
    kind: "history",
    offset,
    source: "safe-transaction-service",
    retrievedAt: "2026-10-16T00:00:00Z",
    status: "ok",
    coverage: "source-page",
    rows: [],
    examined: ok ? SAFE_IMPORT_LIMITS.pageSize : 0,
    rejected: ok ? SAFE_IMPORT_LIMITS.pageSize : 0,
    duplicates: 0,
    nextOffset:
      ok && offset < SAFE_IMPORT_LIMITS.maxOffset ? offset + SAFE_IMPORT_LIMITS.pageSize : null,
    hasMore: ok,
    ...input,
  });
}
describe("finite initial activity scheduling", () => {
  it("drains exactly 64 queries for 32 Safes in eight bounded groups", () => {
    const queue = new ActivityAutomation();
    queue.enqueueInitial(scopes, stored());
    const tasks = [];
    for (let group = 0; group < 8; group++) {
      const batch = queue.take();
      expect(batch).toHaveLength(8);
      expect(new Set(batch.map((task) => task.query.safe)).size).toBe(4);
      expect(queue.take()).toEqual([]);
      tasks.push(...batch);
      queue.settle(true);
    }
    expect(tasks).toHaveLength(64);
    expect(new Set(tasks.map((task) => `${task.query.safe}:${task.query.kind}`)).size).toBe(64);
    expect(tasks.every((task) => task.query.offset === 0)).toBe(true);
    queue.enqueueInitial(scopes, stored());
    expect(queue.take()).toEqual([]);
  });
  it("resumes paused finite work once and omits categories already retained", () => {
    const queue = new ActivityAutomation();
    queue.enqueueInitial([scope], stored());
    const paused = queue.take();
    queue.defer(paused);
    const updated = stored();
    updated.accounts = [
      {
        ...scope,
        entries: [sourcePage({ kind: "pending" })].map((page) => ({
          role: "ordinary" as const,
          page,
        })),
      },
    ];
    queue.enqueueInitial([scope], updated);
    expect(queue.take().map((task) => task.query.kind)).toEqual(["history"]);
    queue.settle(true);
    queue.enqueueInitial([scope], updated);
    expect(queue.take()).toEqual([]);
  });
  it("retains failed manual cursor attempts without bootstrapping another category", () => {
    const queue = new ActivityAutomation();
    const fence = { generation: "legacy", scopeEpoch: "legacy" };
    const query = { ...scope, kind: "pending" as const, offset: 2 };
    queue.recordAttempt(query, fence);
    queue.pauseScope(scope, fence);
    expect(queue.wasAttempted(query, fence)).toBe(true);
    expect(queue.wasAttempted({ ...query, offset: 4 }, fence)).toBe(false);
    queue.enqueueInitial([scope], stored());
    expect(queue.take()).toEqual([]);
    queue.retry(scope);
    queue.enqueueInitial([scope], stored());
    expect(queue.take()).toHaveLength(2);
  });
  it("records only an attempted initial failure at its exact fence and clears it on explicit recovery", () => {
    const queue = new ActivityAutomation();
    const fence = { generation: "legacy", scopeEpoch: "legacy" };
    const query = { ...scope, kind: "history" as const, offset: 0 };
    queue.recordInitialFailure(query, fence);
    expect(queue.hasInitialFailure(query, fence)).toBe(false);
    queue.enqueueInitial([scope], stored());
    const tasks = queue.take();
    queue.recordInitialFailure(query, fence);
    queue.settle(false);
    expect(queue.hasInitialFailure(query, fence)).toBe(true);
    expect(queue.hasInitialFailure({ ...query, offset: 2 }, fence)).toBe(false);
    expect(queue.hasInitialFailure({ ...query, kind: "pending" }, fence)).toBe(false);
    expect(queue.hasInitialFailure({ ...query, safe: zeroAddress }, fence)).toBe(false);
    expect(queue.hasInitialFailure(query, { ...fence, generation: "new-generation" })).toBe(false);
    expect(queue.hasInitialFailure(query, { ...fence, scopeEpoch: "new-epoch" })).toBe(false);
    expect(tasks.every((task) => !("initialFailure" in task))).toBe(true);
    queue.retry(scope);
    expect(queue.hasInitialFailure(query, fence)).toBe(false);
    queue.recordAttempt(query, fence);
    queue.pauseScope(scope, fence);
    expect(queue.hasInitialFailure(query, fence)).toBe(false);
    queue.recordInitialFailure(query, fence);
    queue.pauseScope(scope, fence);
    expect(queue.hasInitialFailure(query, fence)).toBe(false);
    queue.recordInitialFailure(query, fence);
    queue.defer([{ query, fence }]);
    expect(queue.hasInitialFailure(query, fence)).toBe(false);
    queue.recordAttempt(query, fence);
    queue.recordInitialFailure(query, fence);
    queue.forget(scope);
    expect(queue.hasInitialFailure(query, fence)).toBe(false);
  });
  it("never starts while foreground work is active and copies returned tasks", () => {
    const queue = new ActivityAutomation();
    queue.enqueueInitial([scope], stored());
    expect(queue.take(true)).toEqual([]);
    const pending = queue.pending()[0];
    if (!pending) throw new Error("Missing pending task");
    pending.query.offset = 2;
    pending.fence.scopeEpoch = "00000000-0000-4000-8000-000000000001";
    expect(queue.pending()[0]?.query.offset).toBe(0);
    expect(queue.pending()[0]?.fence.scopeEpoch).toBe("legacy");
  });
  it("does not automatically retry cancelled/refused groups or retained failure categories", () => {
    const queue = new ActivityAutomation();
    queue.enqueueInitial(scopes, stored());
    queue.take();
    queue.cancel();
    expect(queue.pending()).toEqual([]);
    queue.enqueueInitial([scope], stored());
    expect(queue.take()).toEqual([]);
    queue.retry(scope);
    queue.enqueueInitial([scope], stored());
    expect(queue.take()).toHaveLength(2);
    queue.settle(false);
    const snapshot = stored();
    snapshot.accounts = [
      {
        ...scope,
        entries: [
          sourcePage({
            kind: "pending",
            status: "auth_required",
            nextOffset: null,
            hasMore: false,
          }),
        ].map((page) => ({ role: "ordinary" as const, page })),
      },
    ];
    const fresh = new ActivityAutomation();
    fresh.enqueueInitial([scope], snapshot);
    expect(fresh.take().map((task) => task.query.kind)).toEqual(["history"]);
  });
  it("respects persisted Clear across new queue instances and only resumes at the new fence", () => {
    const snapshot = stored();
    snapshot.scopes = [
      { ...scope, epoch: "00000000-0000-4000-8000-000000000001", automatic: false },
    ];
    const queue = new ActivityAutomation();
    queue.enqueueInitial([scope], snapshot);
    expect(queue.take()).toEqual([]);
    snapshot.scopes[0] = {
      ...scope,
      epoch: "00000000-0000-4000-8000-000000000002",
      automatic: true,
    };
    queue.enqueueInitial([scope], snapshot);
    expect(queue.take().map((task) => task.fence.scopeEpoch)).toEqual([
      "00000000-0000-4000-8000-000000000002",
      "00000000-0000-4000-8000-000000000002",
    ]);
  });
  it("never refreshes a retained category, including a continuation without page zero", () => {
    const queue = new ActivityAutomation(),
      snapshot = stored();
    snapshot.accounts = [
      {
        ...scope,
        entries: [sourcePage({ offset: 2 })].map((page) => ({ role: "ordinary" as const, page })),
      },
    ];
    queue.enqueueInitial([scope], snapshot);
    expect(queue.take().map((task) => task.query.kind)).toEqual(["pending"]);
  });
  it("refuses unreadable storage or more than32 scopes before mutating the queue", () => {
    const queue = new ActivityAutomation();
    expect(() => queue.enqueueInitial([scope], { accounts: [], warning: "unreadable" })).toThrow(
      /storage/,
    );
    expect(() => queue.enqueueInitial([...scopes, scope], stored())).toThrow(/32/);
    expect(queue.pending()).toEqual([]);
  });
});
describe("bounded scroll continuation", () => {
  it.each(["pending", "history"] as const)(
    "continues %s through the shared cap without refreshing page zero",
    (kind) => {
      const pages: SafeImportPage[] = [];
      for (let index = 0; index < SAFE_IMPORT_LIMITS.pages; index++) {
        pages.push(
          sourcePage({
            kind,
            offset: index * SAFE_IMPORT_LIMITS.pageSize,
            nextOffset:
              index + 1 < SAFE_IMPORT_LIMITS.pages
                ? (index + 1) * SAFE_IMPORT_LIMITS.pageSize
                : null,
          }),
        );
        const next = automaticContinuationQuery(
          scope,
          kind,
          { ...scope, entries: pages.map((page) => ({ role: "ordinary" as const, page })) },
          stored(),
        );
        expect(next?.offset).toBe(
          index + 1 < SAFE_IMPORT_LIMITS.pages
            ? (index + 1) * SAFE_IMPORT_LIMITS.pageSize
            : undefined,
        );
      }
    },
  );
  it("stops on a failure, cleared scope, unknown fence, other scope or cursor repetition", () => {
    const account = {
      ...scope,
      entries: [sourcePage()].map((page) => ({ role: "ordinary" as const, page })),
    };
    const cleared = stored();
    cleared.scopes = [{ ...scope, epoch: "legacy", automatic: false }];
    expect(automaticContinuationQuery(scope, "history", account, cleared)).toBeUndefined();
    expect(automaticContinuationQuery(scope, "history", account, { accounts: [] })).toBeUndefined();
    expect(
      automaticContinuationQuery({ ...scope, chainId: 2 }, "history", account, stored()),
    ).toBeUndefined();
    expect(
      automaticContinuationQuery(
        scope,
        "history",
        {
          ...scope,
          entries: [
            ...account.entries.map(({ page }) => page),
            sourcePage({ offset: 2, status: "rate_limited", nextOffset: null, hasMore: false }),
          ].map((page) => ({ role: "ordinary" as const, page })),
        },
        stored(),
      ),
    ).toBeUndefined();
    const repeated = sourcePage();
    Reflect.set(repeated, "nextOffset", 0);
    expect(
      automaticContinuationQuery(
        scope,
        "history",
        { ...scope, entries: [repeated].map((page) => ({ role: "ordinary" as const, page })) },
        stored(),
      ),
    ).toBeUndefined();
  });
});

describe("History head cursor isolation", () => {
  it("never continues an old ordinary window from a separately observed History head", () => {
    const original = sourcePage({ rejected: 0, duplicates: 2 });
    const continuation = sourcePage({ offset: 2, rejected: 0, duplicates: 2 });
    const head = sourcePage({ rejected: 0, duplicates: 2, retrievedAt: "2026-10-17T00:00:00Z" });
    const account = {
      ...scope,
      entries: [
        { role: "ordinary" as const, page: original },
        { role: "ordinary" as const, page: continuation },
        { role: "latest-history-head" as const, page: head },
      ],
    };
    expect(automaticContinuationQuery(scope, "history", account, stored())).toBeUndefined();
    expect(
      automaticContinuationQuery(
        scope,
        "history",
        {
          ...scope,
          entries: [
            { role: "retained-history", page: original },
            { role: "retained-history", page: continuation },
            { role: "ordinary", page: head },
          ],
        },
        stored(),
      ),
    ).toEqual({ ...scope, kind: "history", offset: 2 });
  });
});

describe("nonce-filtered head cursor isolation", () => {
  it("never sends a filtered next offset to the ordinary capture, and resumes after explicit ordinary import", () => {
    const ordinary = sourcePage({ kind: "pending", rejected: 0, duplicates: 2 });
    const filtered = sourcePage({
      kind: "pending",
      nonceFloor: "7",
      rejected: 0,
      duplicates: 2,
      retrievedAt: "2026-10-17T00:00:00Z",
    });
    const account = {
      ...scope,
      entries: [ordinary, filtered].map((page) => ({ role: "ordinary" as const, page })),
    };
    expect(automaticContinuationQuery(scope, "pending", account, stored())).toBeUndefined();
    const resumed = { ...ordinary, retrievedAt: filtered.retrievedAt };
    expect(
      automaticContinuationQuery(
        scope,
        "pending",
        {
          ...scope,
          entries: [filtered, resumed].map((page) => ({ role: "ordinary" as const, page })),
        },
        stored(),
      ),
    ).toEqual({ ...scope, kind: "pending", offset: 2 });
  });
});

it("bounds Queue refresh by the loaded contiguous prefix, never detached offsets", () => {
  const prefix = [0, 2, 4].map((offset) =>
    sourcePage({
      kind: "pending",
      offset,
      hasMore: true,
      nextOffset: offset + 2,
      examined: 2,
      rejected: 0,
      duplicates: 2,
    }),
  );
  const account = {
    ...scope,
    entries: prefix.map((page) => ({ role: "ordinary" as const, page })),
  };
  expect(loadedPendingPageLimit(account)).toBe(3);
  expect(
    loadedPendingPageLimit({
      ...account,
      entries: [account.entries[0], account.entries[2]].filter((entry) => entry !== undefined),
    }),
  ).toBe(1);
  expect(loadedPendingPageLimit(undefined)).toBe(1);
});

describe("visible Pending tail catch-up", () => {
  function pending(nonces: number[], offset = 0, floor?: string) {
    return sourcePage({
      kind: "pending",
      offset,
      rejected: 0,
      duplicates: 0,
      examined: nonces.length,
      hasMore: nonces.length === SAFE_IMPORT_LIMITS.pageSize,
      nextOffset:
        nonces.length === SAFE_IMPORT_LIMITS.pageSize && offset < SAFE_IMPORT_LIMITS.maxOffset
          ? offset + SAFE_IMPORT_LIMITS.pageSize
          : null,
      ...(floor === undefined ? {} : { nonceFloor: floor }),
      rows: nonces.map((nonce) => ({
        proposal: createProposal({
          ...scope,
          transaction: {
            to: scope.safe,
            value: "0",
            data: "0x",
            operation: 0,
            safeTxGas: "0",
            baseGas: "0",
            gasPrice: "0",
            gasToken: zeroAddress,
            refundReceiver: zeroAddress,
            nonce: String(nonce),
          },
        }),
        approvalCandidates: [],
        examinedApprovals: 0,
        invalidApprovals: 0,
        unsupportedApprovals: 0,
        source: {
          isExecuted: false,
          isSuccessful: null,
          transactionHash: null,
          blockNumber: null,
          submissionDate: null,
          executionDate: null,
        },
      })),
    });
  }
  function account(): SafeActivityAccount {
    return {
      ...scope,
      entries: [
        ...[pending([9, 10]), pending([12, 13], 2)].map((page) => ({
          role: "ordinary" as const,
          page,
        })),
        ...[pending([9, 10], 0, "9"), pending([11, 12], 2, "9")].map((page) => ({
          role: "latest-pending-window" as const,
          page,
        })),
      ],
    };
  }
  it("adds exactly one page for the active omitted ordinary tail, deduping repeated observations", () => {
    const current = account();
    expect(loadedPendingPageLimit(current, "9")).toBe(3);
    const tail = current.entries[1];
    if (!tail) throw new Error("Missing tail fixture");
    current.entries.push({ ...tail, role: "retained-pending" });
    expect(loadedPendingPageLimit(current, "9")).toBe(3);
    expect(loadedPendingPageLimit(current)).toBe(2);
    expect(loadedPendingPageLimit(current, "10")).toBe(2);
  });
  it("catches up to a retained-only Pending tail", () => {
    const current = account();
    current.entries = current.entries.filter(({ role }) => role !== "ordinary");
    current.entries.push({ role: "retained-pending", page: pending([13], 4, "9") });
    expect(loadedPendingPageLimit(current, "9")).toBe(3);
  });
  it.each(["covered", "consumed", "history", "executed", "detached", "future-tail"] as const)(
    "does not grow for a %s tail",
    (mode) => {
      const current = account();
      const tail = current.entries[1];
      if (!tail) throw new Error("Missing tail fixture");
      const row = tail.page.rows[1];
      if (!row) throw new Error("Missing tail row");
      if (mode === "covered")
        current.entries.push({ role: "latest-pending-window", page: pending([13, 14], 4, "9") });
      if (mode === "consumed") {
        current.entries = current.entries.filter(({ role }) => role !== "latest-pending-window");
        current.entries.push(
          ...[pending([14, 15], 0, "14"), pending([16, 17], 2, "14")].map((page) => ({
            role: "latest-pending-window" as const,
            page,
          })),
        );
      }
      if (mode === "history")
        current.entries.push({
          role: "retained-history",
          page: sourcePage({
            kind: "history",
            examined: 1,
            rejected: 0,
            hasMore: false,
            nextOffset: null,
            rows: [{ ...row, source: { ...row.source, isExecuted: true } }],
            retrievedAt: "2026-10-17T00:00:00Z",
          }),
        });
      if (mode === "executed")
        tail.page.rows[1] = { ...row, source: { ...row.source, isExecuted: true } };
      if (mode === "detached") tail.page.offset = 6;
      if (mode === "future-tail") tail.page.retrievedAt = "9999-01-01T00:00:00Z";
      expect(loadedPendingPageLimit(current, mode === "consumed" ? "14" : "9")).toBe(
        mode === "covered" ? 3 : 2,
      );
    },
  );
  it("keeps a legitimate known hash eligible when its latest observation is detached", () => {
    const current = account();
    current.entries.push({
      role: "ordinary",
      page: {
        ...pending([13, 14], 6),
        retrievedAt: "2026-10-17T00:00:00Z",
      },
    });
    expect(loadedPendingPageLimit(current, "9")).toBe(3);
  });
  it.each(["source-end", "failed", "missing", "future", "mixed-floor"] as const)(
    "does not infer growth from %s window evidence",
    (mode) => {
      const current = account();
      const tail = current.entries.at(-1);
      if (!tail) throw new Error("Missing window fixture");
      if (mode === "source-end") {
        tail.page.hasMore = false;
        tail.page.nextOffset = null;
      }
      if (mode === "failed") tail.page.status = "unavailable";
      if (mode === "missing") tail.page.offset = 4;
      if (mode === "future") tail.page.retrievedAt = "9999-01-01T00:00:00Z";
      if (mode === "mixed-floor") tail.page.nonceFloor = "10";
      expect(loadedPendingPageLimit(current, "9")).toBe(2);
    },
  );
  it("never admits an eleventh page or offset20", () => {
    const current = account();
    current.entries = [
      { role: "ordinary", page: pending([99, 100]) },
      ...Array.from({ length: 10 }, (_, index) => ({
        role: "latest-pending-window" as const,
        page: pending([9 + index * 2, 10 + index * 2], index * 2, "9"),
      })),
    ];
    const limit = loadedPendingPageLimit(current, "9");
    expect(limit).toBe(10);
    expect(Array.from({ length: limit }, (_, index) => index * 2)).not.toContain(20);
  });
});
