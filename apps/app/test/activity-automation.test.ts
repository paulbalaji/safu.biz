import { describe, expect, it } from "vitest";
import { numberToHex } from "viem";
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
import type { SafeActivityResult } from "../src/safe-activity.js";

const scopes = Array.from({ length: 32 }, (_, index) => ({
  chainId: 1,
  safe: numberToHex(index + 1, { size: 20 }),
}));
const scope = scopes[0];
if (!scope) throw new Error("Missing fixture scope");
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
