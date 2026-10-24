import { afterEach, describe, expect, it, vi } from "vitest";
import { createProposal, safeTypedData, type SafeStateSnapshot } from "@safu/core";
import { zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { ActivityRefreshPages } from "@safu/core/import-job";
import {
  safeImportPageSchema,
  type SafeImportPage,
  type SafeImportQuery,
} from "@safu/core/safe-import";
import {
  VisibleQueueRefresh,
  VISIBLE_QUEUE_FRESH_MS,
  recentQueueCheck,
  VISIBLE_ACTIVITY_REFRESH_MS,
  watchVisibleActivity,
  acceptsActivityState,
} from "../src/visible-queue-refresh.js";
import {
  SAFE_ACTIVITY_KEY,
  loadSafeActivity,
  activityPage,
  activityRefreshFence,
  safeActivityRows,
  pendingActivityPage,
  ordinaryActivityPages,
  removeSafeActivity,
  saveSafeActivityPage,
  type ActivityAccess,
  type ActivityFence,
} from "../src/safe-activity.js";
import { ActivityAutomation, automaticContinuationQuery } from "../src/activity-automation.js";
import { createImportJobClient } from "../src/import-job-client.js";
import { saveSavedSafes, upsertSavedSafe } from "../src/saved-safes.js";

const scope = { chainId: 1, safe: "0x1111111111111111111111111111111111111111" as const };
const now = Date.parse("2026-10-17T12:00:00Z");
function page(
  kind: "pending" | "history" = "pending",
  at = now - VISIBLE_QUEUE_FRESH_MS,
): SafeImportPage {
  return safeImportPageSchema.parse({
    schemaVersion: "safu.safe-import.v1",
    ...scope,
    kind,
    offset: 0,
    source: "safe-transaction-service",
    retrievedAt: new Date(at).toISOString(),
    status: "ok",
    coverage: "source-page",
    rows: [],
    examined: 0,
    rejected: 0,
    duplicates: 0,
    nextOffset: null,
    hasMore: false,
  });
}
function executedPage(nonces: number[], at: number, offset = 0, hasMore = nonces.length === 2) {
  return safeImportPageSchema.parse({
    ...page("history", at),
    examined: nonces.length,
    offset,
    hasMore,
    nextOffset: hasMore && offset < 18 ? offset + 2 : null,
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
        isExecuted: true,
        isSuccessful: null,
        transactionHash: null,
        blockNumber: null,
        submissionDate: null,
        executionDate: new Date(at - 1000).toISOString(),
      },
    })),
  });
}

function fixture() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: vi.fn((key: string, value: string) => {
      data.set(key, value);
    }),
  };
  saveSavedSafes(upsertSavedSafe([], { ...scope, name: "Treasury" }), storage);
  const history = page("history");
  const continuation = { ...page(), offset: 2 };
  data.set(
    SAFE_ACTIVITY_KEY,
    JSON.stringify({
      schemaVersion: "safu.safe-activity.v3",
      generation: "legacy",
      scopes: [],
      pages: [page(), history, continuation],
    }),
  );
  const gates = new Map<string, Promise<void>>();
  const locks: NonNullable<ActivityAccess["locks"]> = {
    async request(name, options, action) {
      const previous = gates.get(name);
      if (options.ifAvailable) {
        expect("signal" in options).toBe(false);
        if (previous) return action(null);
      }
      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      gates.set(name, gate);
      await previous;
      try {
        options.signal?.throwIfAborted();
        return await action({ name, mode: "exclusive" });
      } finally {
        if (gates.get(name) === gate) gates.delete(name);
        release();
      }
    },
  };
  const controller = new AbortController();
  const known = vi.fn(async (): Promise<SafeImportPage | undefined> => undefined);
  const acquire = vi.fn(
    async (
      ..._args: [
        scope: Pick<SafeImportPage, "chainId" | "safe">,
        signal: AbortSignal,
        nonceFloor?: string,
        historyAnchors?: readonly string[],
        caller?: AbortSignal,
      ]
    ) => page("pending", now),
  );
  const options = {
    storage,
    locks,
    signal: controller.signal,
    known,
    acquire: async (
      ...args: [
        scope: Pick<SafeImportPage, "chainId" | "safe">,
        signal: AbortSignal,
        nonceFloor?: string,
        historyAnchors?: readonly string[],
        caller?: AbortSignal,
      ]
    ): Promise<ActivityRefreshPages> => {
      const next = await acquire(...args);
      return next.kind === "pending"
        ? { pages: [next] }
        : {
            pages: [next],
            discovery: {
              outcome: !next.hasMore ? "source_end" : "bounded_incomplete",
              transport: "direct",
            },
          };
    },
    now: () => now,
    monotonic: () => 1000,
  };
  return {
    storage,
    data,
    controller,
    options,
    history,
    continuation,
    acquire,
    known,
    run: () => new VisibleQueueRefresh().run(scope, options),
  };
}
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("selected visible queue freshness", () => {
  it("commits one nonempty History head while preserving known observations and the ordinary cursor", async () => {
    const f = fixture();
    const original = executedPage([6, 5], now - VISIBLE_QUEUE_FRESH_MS);
    f.data.set(
      SAFE_ACTIVITY_KEY,
      JSON.stringify({
        schemaVersion: "safu.safe-activity.v4",
        generation: "legacy",
        scopes: [],
        pages: [page(), original],
      }),
    );
    const fresh = executedPage([9, 8], now);
    f.acquire.mockResolvedValue(fresh);
    const queue = new VisibleQueueRefresh();
    const writes = f.storage.setItem.mock.calls.length;
    const result = await queue.run(scope, { ...f.options, kind: "history", recurrent: true });
    expect(result?.kind).toBe("page");
    if (result?.kind !== "page") throw new Error("Missing History result");
    expect(result.result.persisted).toBe(true);
    expect(
      result.result.accounts[0]?.entries.filter((entry) => entry.page.kind === "history"),
    ).toEqual([
      { role: "ordinary", page: original },
      { role: "latest-history-head", page: fresh },
    ]);
    expect(
      safeActivityRows(result.result.accounts[0], undefined, "history")
        .map(({ row }) => row.proposal.transaction.nonce)
        .sort(),
    ).toEqual(["5", "6", "8", "9"]);
    expect(f.storage.setItem.mock.calls.length - writes).toBe(2); // One v6 checkpoint admission plus one atomic window.
    expect(f.known).not.toHaveBeenCalled();
    expect(f.acquire).toHaveBeenCalledExactlyOnceWith(
      scope,
      expect.any(AbortSignal),
      undefined,
      original.rows.map((row) => row.proposal.safeTxHash),
      f.controller.signal,
    );
    expect(
      await queue.run(scope, { ...f.options, kind: "history", recurrent: true }),
    ).toBeUndefined();
    expect(f.acquire).toHaveBeenCalledOnce();
  });
  it("returns fixed failure metadata only after one fenced persistence", async () => {
    const f = fixture();
    f.acquire.mockResolvedValue({ ...page("pending", now), status: "unavailable" });
    const writes = f.storage.setItem.mock.calls.length;
    const baseFence = activityRefreshFence(loadSafeActivity(f.storage), scope, "pending");
    const result = await f.run();
    expect(result).toEqual({
      kind: "failure",
      failure: {
        ...scope,
        generation: "legacy",
        scopeEpoch: "legacy",
        checkedAt: now,
        outcome: "unavailable",
        baseFence,
      },
    });
    expect(loadSafeActivity(f.storage).scopes?.[0]?.pendingRefresh).toEqual({
      checkedAt: now,
      outcome: "unavailable",
    });
    expect(pendingActivityPage(loadSafeActivity(f.storage), scope)).toEqual(page());
    expect(f.storage.setItem.mock.calls.length - writes).toBe(1);
    expect(f.known).toHaveBeenCalledOnce();
    expect(f.acquire).toHaveBeenCalledOnce();
  });
  it("rejects failure persistence once without returning display metadata or retrying", async () => {
    const f = fixture();
    f.acquire.mockResolvedValue({ ...page("pending", now), status: "unavailable" });
    const before = f.data.get(SAFE_ACTIVITY_KEY);
    f.storage.setItem.mockImplementation(() => {
      throw new Error("Synthetic storage refusal");
    });
    f.storage.setItem.mockClear();
    await expect(f.run()).rejects.toThrow(/Snapshot storage could not be locked/);
    expect(f.storage.setItem).toHaveBeenCalledOnce();
    expect(f.data.get(SAFE_ACTIVITY_KEY)).toBe(before);
    expect(f.acquire).toHaveBeenCalledOnce();
  });
  it.each(["known", "acquire"] as const)(
    "maps operational %s rejection to fixed unavailable metadata without raw errors",
    async (phase) => {
      const f = fixture();
      const original = new Error("Untrusted source reason must not enter display metadata");
      f[phase].mockRejectedValue(original);
      const writes = f.storage.setItem.mock.calls.length;
      const result = await f.run();
      expect(result?.kind).toBe("failure");
      expect(result).toMatchObject({ failure: { outcome: "unavailable", checkedAt: now } });
      expect(JSON.stringify(result)).not.toContain(original.message);
      expect(f.storage.setItem.mock.calls.length - writes).toBe(1);
      expect(f.known).toHaveBeenCalledOnce();
      expect(f.acquire).toHaveBeenCalledTimes(phase === "known" ? 0 : 1);
      await f.run();
      expect(f.known).toHaveBeenCalledOnce();
    },
  );
  it.each(["known", "acquire"] as const)(
    "rejects cancellation during %s without metadata or a persistence write",
    async (phase) => {
      const f = fixture();
      const before = f.data.get(SAFE_ACTIVITY_KEY);
      f[phase].mockImplementation(async () => {
        f.controller.abort();
        throw new Error("Cancelled source operation");
      });
      const writes = f.storage.setItem.mock.calls.length;
      await expect(f.run()).rejects.toThrow();
      expect(f.data.get(SAFE_ACTIVITY_KEY)).toBe(before);
      expect(f.storage.setItem.mock.calls.length).toBe(writes);
      expect(f.acquire).toHaveBeenCalledTimes(phase === "known" ? 0 : 1);
    },
  );
  it("rejects a same-time page replacement before publishing an unavailable result", async () => {
    const f = fixture();
    f.acquire.mockImplementation(async () => {
      const stored = JSON.parse(f.data.get(SAFE_ACTIVITY_KEY) ?? "null");
      stored.pages[0] = { ...page(), examined: 1, duplicates: 1 };
      f.data.set(SAFE_ACTIVITY_KEY, JSON.stringify(stored));
      return { ...page("pending", now), status: "unavailable" };
    });
    const writes = f.storage.setItem.mock.calls.length;
    await expect(f.run()).rejects.toThrow(/changed/);
    expect(f.storage.setItem.mock.calls.length).toBe(writes);
    expect(loadSafeActivity(f.storage).scopes?.[0]?.pendingRefresh).toBeUndefined();
  });

  it.each(["generation", "epoch", "bookmark"] as const)(
    "rejects a %s change during a failed acquisition without writing failure metadata",
    async (change) => {
      const f = fixture();
      let writesAfterChange = 0;
      let sourceAfterChange: string | undefined;
      f.acquire.mockImplementation(async () => {
        const stored = loadSafeActivity(f.storage);
        if (change === "bookmark") saveSavedSafes([], f.storage);
        else
          f.data.set(
            SAFE_ACTIVITY_KEY,
            JSON.stringify({
              schemaVersion: "safu.safe-activity.v4",
              generation:
                change === "generation"
                  ? "11111111-1111-4111-8111-111111111111"
                  : stored.generation,
              scopes:
                change === "epoch"
                  ? [{ ...scope, epoch: "11111111-1111-4111-8111-111111111111", automatic: true }]
                  : stored.scopes,
              pages: stored.accounts.flatMap((account) =>
                account.entries.map(({ page: snapshot }) => snapshot),
              ),
            }),
          );
        writesAfterChange = f.storage.setItem.mock.calls.length;
        sourceAfterChange = f.data.get(SAFE_ACTIVITY_KEY);
        throw new Error("Source unavailable after context changed");
      });
      await expect(f.run()).rejects.toThrow();
      expect(f.storage.setItem.mock.calls.length).toBe(writesAfterChange);
      expect(f.data.get(SAFE_ACTIVITY_KEY)).toBe(sourceAfterChange);
      expect(loadSafeActivity(f.storage).scopes?.some((state) => state.pendingRefresh)).not.toBe(
        true,
      );
      expect(f.acquire).toHaveBeenCalledOnce();
    },
  );

  it("uses the exact fifteen-minute edge and never trusts future/nonfinite clocks", () => {
    expect(recentQueueCheck(now - VISIBLE_QUEUE_FRESH_MS + 1, now)).toBe(true);
    for (const at of [now - VISIBLE_QUEUE_FRESH_MS, now + 1, Infinity, NaN])
      expect(recentQueueCheck(at, now)).toBe(false);
  });
  it("replaces only stale pending zero and preserves history/continuation bytes", async () => {
    const f = fixture();
    const currentSafe = { ...scope, owners: [scope.safe] };
    const result = await new VisibleQueueRefresh().run(currentSafe, f.options);
    expect(f.known).toHaveBeenCalledWith(scope, expect.any(AbortSignal));
    expect(f.acquire).toHaveBeenCalledWith(scope, expect.any(AbortSignal));
    expect(result).toMatchObject({ kind: "page", result: { persisted: true } });
    expect(f.acquire).toHaveBeenCalledTimes(1);
    expect(
      loadSafeActivity(f.storage).accounts[0]?.entries.map(({ page: snapshot }) => snapshot),
    ).toEqual([f.history, f.continuation, page("pending", now)]);
    expect(JSON.parse(f.data.get(SAFE_ACTIVITY_KEY) ?? "null").schemaVersion).toBe(
      "safu.safe-activity.v7",
    );
    await f.run();
    expect(f.acquire).toHaveBeenCalledTimes(1);
  });
  it("reads a newer known capture without creating source work", async () => {
    const f = fixture();
    f.known.mockResolvedValue(page("pending", now));
    expect(await f.run()).toMatchObject({ kind: "page", result: { persisted: true } });
    expect(f.acquire).not.toHaveBeenCalled();
  });
  it("does not reuse a duplicated known Pending head as a fresh observation", async () => {
    const f = fixture();
    f.known.mockResolvedValue(
      safeImportPageSchema.parse({ ...page("pending", now), examined: 1, duplicates: 1 }),
    );
    f.acquire.mockResolvedValue({ ...page("pending", now), status: "unavailable" });
    const before = loadSafeActivity(f.storage).accounts;
    expect(await f.run()).toMatchObject({
      kind: "failure",
      failure: { outcome: "unavailable" },
    });
    expect(f.acquire).toHaveBeenCalledOnce();
    expect(loadSafeActivity(f.storage).accounts).toEqual(before);
    expect(pendingActivityPage(loadSafeActivity(f.storage), scope)).toEqual(page());
    expect(loadSafeActivity(f.storage).scopes?.[0]?.pendingRefresh?.outcome).toBe("unavailable");
  });
  it("refuses a duplicated one-page Pending job without advancing freshness or clearing its failure", async () => {
    const f = fixture();
    const initial = loadSafeActivity(f.storage);
    f.data.set(
      SAFE_ACTIVITY_KEY,
      JSON.stringify({
        schemaVersion: "safu.safe-activity.v7",
        generation: "legacy",
        scopes: [
          {
            ...scope,
            epoch: "legacy",
            automatic: true,
            pendingRefresh: { checkedAt: now - VISIBLE_QUEUE_FRESH_MS, outcome: "unavailable" },
          },
        ],
        entries: initial.accounts.flatMap((account) => account.entries),
      }),
    );
    const before = loadSafeActivity(f.storage).accounts;
    const duplicate = safeImportPageSchema.parse({
      ...page("pending", now),
      nonceFloor: "9",
      examined: 2,
      duplicates: 2,
      hasMore: true,
      nextOffset: 2,
    });
    const handle = {
      scope,
      jobId: "cd".repeat(32),
      capability: "350fd1a5-532a-4bb3-940e-bce9d605570b",
      expiresAt: new Date(now + 600000).toISOString(),
    };
    const methods: string[] = [];
    const fetcher: typeof fetch = async (_input, init) => {
      const method = init?.method ?? "GET";
      methods.push(method);
      if (method === "POST") {
        expect(JSON.parse(String(init?.body))).toEqual({
          ...scope,
          purpose: "visible-pending-refresh",
          nonceFloor: "9",
        });
        return Response.json(handle);
      }
      if (method === "DELETE") return new Response(null, { status: 204 });
      return Response.json({
        schemaVersion: "safu.import-job.v1",
        scope,
        state: "complete",
        expiresAt: handle.expiresAt,
        page: duplicate,
      });
    };
    const client = createImportJobClient(fetcher, { storage: null });
    const refresh = new VisibleQueueRefresh();
    const options = {
      ...f.options,
      recurrent: true,
      onAdmitted: async () => "9",
      acquire: (
        input: Parameters<typeof client.refreshActivityPages>[0],
        signal: AbortSignal,
        floor?: string,
      ) => client.refreshActivityPages(input, signal, "pending", floor),
    };
    expect(await refresh.run(scope, options)).toMatchObject({
      kind: "failure",
      failure: { outcome: "partial", checkedAt: now },
    });
    const stored = loadSafeActivity(f.storage);
    expect(stored.accounts).toEqual(before);
    expect(pendingActivityPage(stored, scope)).toEqual(page());
    expect(stored.scopes?.[0]?.pendingRefresh).toEqual({ checkedAt: now, outcome: "partial" });
    expect(methods).toEqual(["POST", "GET", "DELETE"]);
    expect(await refresh.run(scope, { ...options, now: () => now + 60000 })).toBeUndefined();
    expect(methods).toEqual(["POST", "GET", "DELETE"]);
  });
  it("discards an old selected account's late page while the newly selected account refreshes", async () => {
    const f = fixture();
    const otherScope = { ...scope, safe: "0x2222222222222222222222222222222222222222" as const };
    saveSavedSafes(
      upsertSavedSafe(upsertSavedSafe([], { ...scope, name: "First" }), {
        ...otherScope,
        name: "Second",
      }),
      f.storage,
    );
    const otherPending = { ...page(), ...otherScope };
    f.data.set(
      SAFE_ACTIVITY_KEY,
      JSON.stringify({
        schemaVersion: "safu.safe-activity.v3",
        generation: "legacy",
        scopes: [],
        pages: [page(), f.history, otherPending, { ...f.history, ...otherScope }],
      }),
    );
    let finishOld: (snapshot: SafeImportPage) => void = () => {};
    let started: () => void = () => {};
    const acquiring = new Promise<void>((resolve) => {
      started = resolve;
    });
    const refresh = new VisibleQueueRefresh();
    const old = refresh.run(scope, {
      ...f.options,
      acquire: async () => {
        started();
        return {
          pages: [
            await new Promise<SafeImportPage>((resolve) => {
              finishOld = resolve;
            }),
          ],
        };
      },
    });
    const rejectedOld = expect(old).rejects.toThrow("Selected account changed");
    await acquiring;
    f.controller.abort(new DOMException("Selected account changed", "AbortError"));
    const fresh = { ...page("pending", now), ...otherScope };
    const writes = f.storage.setItem.mock.calls.length;
    expect(
      await refresh.run(otherScope, {
        ...f.options,
        signal: new AbortController().signal,
        acquire: async () => ({ pages: [fresh] }),
      }),
    ).toMatchObject({ kind: "page", result: { persisted: true } });
    finishOld(page("pending", now));
    await rejectedOld;
    const stored = loadSafeActivity(f.storage);
    expect(activityPage(stored, scope, "pending")).toEqual(page());
    expect(activityPage(stored, otherScope, "pending")).toEqual(fresh);
    expect(stored.scopes?.some((state) => state.pendingRefresh)).not.toBe(true);
    expect(f.storage.setItem.mock.calls.length - writes).toBe(1);
  });
  it("makes fresh visits request-free", async () => {
    const f = fixture();
    f.data.set(
      SAFE_ACTIVITY_KEY,
      JSON.stringify({
        schemaVersion: "safu.safe-activity.v1",
        pages: [page("pending", now - 1), f.history],
      }),
    );
    await f.run();
    expect(f.known).not.toHaveBeenCalled();
    expect(f.acquire).not.toHaveBeenCalled();
  });
  it.each(["unavailable", "rate_limited", "auth_required", "unsupported", "partial"] as const)(
    "preserves old success and coalesces persisted %s refusals across instances",
    async (outcome) => {
      const f = fixture();
      const next =
        outcome === "partial"
          ? { ...page("pending", now), examined: 1, rejected: 1 }
          : { ...page("pending", now), status: outcome };
      f.acquire.mockResolvedValue(safeImportPageSchema.parse(next));
      await f.run();
      await f.run();
      expect(f.acquire).toHaveBeenCalledTimes(1);
      expect(pendingActivityPage(loadSafeActivity(f.storage), scope)).toEqual(page());
      expect(loadSafeActivity(f.storage).scopes?.[0]?.pendingRefresh).toEqual({
        checkedAt: now,
        outcome,
      });
    },
  );
  it("keeps a same-generation peer replacement when an old acquisition completes", async () => {
    const f = fixture();
    const replacement = page("pending", now - 2);
    f.acquire.mockImplementation(async () => {
      await saveSafeActivityPage([], replacement, { ...f.options, generation: "legacy" });
      return page("pending", now);
    });
    expect(await f.run()).toMatchObject({ kind: "page", result: { discarded: "scope" } });
    expect(pendingActivityPage(loadSafeActivity(f.storage), scope)).toEqual(replacement);
  });
  it("rechecks the exact page after known-job lookup before starting avoidable source work", async () => {
    const f = fixture();
    const replacement = page("pending", now - 2);
    f.known.mockImplementation(async () => {
      await saveSafeActivityPage([], replacement, { ...f.options, generation: "legacy" });
      return undefined;
    });
    await expect(f.run()).rejects.toThrow(/changed/);
    expect(f.acquire).not.toHaveBeenCalled();
    expect(pendingActivityPage(loadSafeActivity(f.storage), scope)).toEqual(replacement);
  });
  it("coalesces concurrent tabs under the per-scope lock and rechecks stored freshness", async () => {
    const f = fixture();
    await Promise.all([f.run(), f.run()]);
    expect(f.acquire).toHaveBeenCalledTimes(1);
  });
  it("settles a contended automatic tab before the owner releases without reading or penalizing its next cycle", async () => {
    const f = fixture();
    const owner = new AbortController();
    let release: (() => void) | undefined;
    let admitted: (() => void) | undefined;
    const ready = new Promise<void>((resolve) => {
      admitted = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const primary = new VisibleQueueRefresh().run(scope, {
      ...f.options,
      signal: owner.signal,
      onAdmitted: async () => {
        admitted?.();
        await held;
      },
    });
    const cancelled = expect(primary).rejects.toThrow("Owner navigation");
    await ready;
    const before = f.data.get(SAFE_ACTIVITY_KEY);
    const reads = vi.spyOn(f.storage, "getItem");
    f.storage.setItem.mockClear();
    const observe = vi.fn(async () => {});
    const peer = new VisibleQueueRefresh();
    let settled = false;
    const contender = peer.run(scope, { ...f.options, onAdmitted: observe }).then((result) => {
      settled = true;
      return result;
    });
    try {
      await vi.waitFor(() => expect(settled).toBe(true));
      await expect(contender).resolves.toBeUndefined();
      expect(reads).not.toHaveBeenCalled();
      expect(observe).not.toHaveBeenCalled();
      expect(f.known).not.toHaveBeenCalled();
      expect(f.acquire).not.toHaveBeenCalled();
      expect(f.storage.setItem).not.toHaveBeenCalled();
      expect(f.data.get(SAFE_ACTIVITY_KEY)).toBe(before);
    } finally {
      owner.abort(new Error("Owner navigation"));
      release?.();
    }
    await cancelled;
    await expect(peer.run(scope, { ...f.options, onAdmitted: observe })).resolves.toMatchObject({
      kind: "page",
      result: { persisted: true },
    });
    expect(observe).toHaveBeenCalledOnce();
    expect(f.known).toHaveBeenCalledOnce();
    expect(f.acquire).toHaveBeenCalledOnce();
  });
  it("checks cancellation inside a granted nonblocking callback before reading or observing", async () => {
    const f = fixture();
    const reads = vi.spyOn(f.storage, "getItem");
    const observe = vi.fn(async () => {});
    f.storage.setItem.mockClear();
    await expect(
      new VisibleQueueRefresh().run(scope, {
        ...f.options,
        onAdmitted: observe,
        locks: {
          async request(name, options, action) {
            expect(options).toEqual({ mode: "exclusive", ifAvailable: true });
            f.controller.abort(new Error("Navigation before grant"));
            return action({ name, mode: "exclusive" });
          },
        },
      }),
    ).rejects.toThrow("Navigation before grant");
    expect(reads).not.toHaveBeenCalled();
    expect(observe).not.toHaveBeenCalled();
    expect(f.known).not.toHaveBeenCalled();
    expect(f.acquire).not.toHaveBeenCalled();
    expect(f.storage.setItem).not.toHaveBeenCalled();
  });
  it("fences a scope clear during acquisition without retaining a late result", async () => {
    const f = fixture();
    f.acquire.mockImplementation(async () => {
      await removeSafeActivity([], scope, { ...f.options, generation: "legacy" });
      return page("pending", now);
    });
    expect(await f.run()).toMatchObject({ kind: "page", result: { discarded: "scope" } });
    expect(loadSafeActivity(f.storage).accounts).toEqual([]);
  });
  it("aborts before commit and does not record a cooldown for navigation", async () => {
    const f = fixture();
    const before = f.data.get(SAFE_ACTIVITY_KEY);
    f.acquire.mockImplementation(async () => {
      f.controller.abort();
      return page("pending", now);
    });
    await expect(f.run()).rejects.toThrow();
    expect(f.data.get(SAFE_ACTIVITY_KEY)).toBe(before);
  });
  it("retains a useful unsaved response for the existing download guard", async () => {
    const f = fixture();
    f.storage.setItem.mockImplementation(() => {
      throw new Error("quota");
    });
    const result = await f.run();
    expect(result).toMatchObject({
      kind: "page",
      result: { persisted: false, transientPages: [page("pending", now)] },
    });
    expect(pendingActivityPage(loadSafeActivity(f.storage), scope)).toEqual(page());
  });
  it("gives missing-category imports priority and never writes during v3 hydration", async () => {
    const f = fixture();
    f.data.set(
      SAFE_ACTIVITY_KEY,
      JSON.stringify({
        schemaVersion: "safu.safe-activity.v3",
        generation: "legacy",
        scopes: [],
        pages: [page()],
      }),
    );
    f.storage.setItem.mockClear();
    await f.run();
    expect(f.acquire).not.toHaveBeenCalled();
    expect(f.storage.setItem).not.toHaveBeenCalled();
  });
  it("refreshes a retained Pending head after the missing History bootstrap fails, without retrying History", async () => {
    const f = fixture();
    f.data.set(
      SAFE_ACTIVITY_KEY,
      JSON.stringify({
        schemaVersion: "safu.safe-activity.v3",
        generation: "legacy",
        scopes: [],
        pages: [page()],
      }),
    );
    const queue = new ActivityAutomation();
    const initial = loadSafeActivity(f.storage);
    queue.enqueueInitial([scope], initial);
    const task = queue.take()[0];
    if (!task) throw new Error("Missing History bootstrap");
    expect(task.query.kind).toBe("history");
    const initialFailure = vi.fn((query: SafeImportQuery, fence: ActivityFence) =>
      queue.hasInitialFailure(query, fence),
    );
    const refresh = new VisibleQueueRefresh();
    expect(
      await refresh.run(scope, { ...f.options, recurrent: true, initialFailure }),
    ).toBeUndefined();
    expect(f.acquire).not.toHaveBeenCalled();
    queue.recordInitialFailure(task.query, task.fence);
    queue.settle(false);
    const result = await refresh.run(scope, { ...f.options, recurrent: true, initialFailure });
    expect(result?.kind).toBe("page");
    expect(initialFailure).toHaveBeenLastCalledWith(
      { ...scope, kind: "history", offset: 0 },
      { generation: "legacy", scopeEpoch: "legacy" },
    );
    expect(pendingActivityPage(loadSafeActivity(f.storage), scope)).toEqual(page("pending", now));
    expect(activityPage(loadSafeActivity(f.storage), scope, "history")).toBeUndefined();
    expect(f.acquire).toHaveBeenCalledOnce();
    expect(
      await refresh.run(scope, { ...f.options, recurrent: true, initialFailure }),
    ).toBeUndefined();
    expect(f.acquire).toHaveBeenCalledOnce();
    queue.enqueueInitial([scope], loadSafeActivity(f.storage));
    expect(queue.take()).toEqual([]);
  });
  it.each(["generation", "epoch", "manual", "cooldown"] as const)(
    "does not let %s evidence bypass initial priority or the existing refusal cooldown",
    async (mode) => {
      const f = fixture();
      f.data.set(
        SAFE_ACTIVITY_KEY,
        JSON.stringify({
          schemaVersion: "safu.safe-activity.v4",
          generation: "legacy",
          scopes: [
            {
              ...scope,
              epoch: "legacy",
              automatic: true,
              ...(mode === "cooldown"
                ? { pendingRefresh: { checkedAt: now, outcome: "unavailable" } }
                : {}),
            },
          ],
          pages: [page()],
        }),
      );
      const queue = new ActivityAutomation();
      queue.enqueueInitial([scope], loadSafeActivity(f.storage));
      const task = queue.take()[0];
      if (!task) throw new Error("Missing bootstrap");
      if (mode === "manual") queue.pauseScope(scope, task.fence);
      else
        queue.recordInitialFailure(task.query, {
          ...task.fence,
          ...(mode === "generation" ? { generation: "other-generation" } : {}),
          ...(mode === "epoch" ? { scopeEpoch: "other-epoch" } : {}),
        });
      queue.settle(false);
      await new VisibleQueueRefresh().run(scope, {
        ...f.options,
        recurrent: true,
        initialFailure: (query, fence) => queue.hasInitialFailure(query, fence),
      });
      expect(f.acquire).not.toHaveBeenCalled();
      expect(pendingActivityPage(loadSafeActivity(f.storage), scope)).toEqual(page());
    },
  );
  it("future cooldown clocks grant no freshness and a non-newer response cannot replace the page", async () => {
    const f = fixture();
    const previous = page("pending", now + 1);
    f.data.set(
      SAFE_ACTIVITY_KEY,
      JSON.stringify({
        schemaVersion: "safu.safe-activity.v4",
        generation: "legacy",
        pages: [previous, f.history],
        scopes: [
          {
            ...scope,
            epoch: "legacy",
            automatic: true,
            pendingRefresh: { checkedAt: now + 1, outcome: "unavailable" },
          },
        ],
      }),
    );
    await f.run();
    expect(f.acquire).toHaveBeenCalledTimes(1);
    expect(pendingActivityPage(loadSafeActivity(f.storage), scope)).toEqual(previous);
    expect(loadSafeActivity(f.storage).scopes?.[0]?.pendingRefresh?.outcome).toBe("partial");
  });
  it("a removed and re-added bookmark cannot revive an old acquisition", async () => {
    const f = fixture();
    f.acquire.mockImplementation(async () => {
      saveSavedSafes([], f.storage);
      await removeSafeActivity([], scope, { ...f.options, generation: "legacy" });
      saveSavedSafes(upsertSavedSafe([], { ...scope, name: "Treasury again" }), f.storage);
      return page("pending", now);
    });
    const result = await f.run();
    expect(result?.kind).toBe("page");
    if (result?.kind !== "page") throw new Error("Discarded page result missing");
    expect(result.result.discarded).toBeDefined();
    expect(loadSafeActivity(f.storage).accounts).toEqual([]);
    expect(loadSafeActivity(f.storage).generation).not.toBe("legacy");
  });
  it("session latch suppresses a failure even if cooldown persistence fails", async () => {
    const f = fixture();
    const scheduler = new VisibleQueueRefresh();
    f.acquire.mockRejectedValue(new Error("network"));
    f.storage.setItem.mockImplementation(() => {
      throw new Error("quota");
    });
    await expect(scheduler.run(scope, f.options)).rejects.toThrow();
    await scheduler.run(scope, f.options);
    expect(f.acquire).toHaveBeenCalledTimes(1);
  });
});

describe("recurrent selected-account synchronization", () => {
  it("refreshes history zero at sixty seconds and leaves exact other pages and partial pagination intact", async () => {
    const f = fixture();
    const fresh = executedPage([9, 8], now);
    f.acquire.mockResolvedValue(fresh);
    const before = loadSafeActivity(f.storage)
      .accounts[0]?.entries.map(({ page: snapshot }) => snapshot)
      .filter((p) => p.kind === "pending");
    const history = { ...f.options, kind: "history" as const, recurrent: true };
    await new VisibleQueueRefresh().run(scope, history);
    const stored = loadSafeActivity(f.storage);
    expect(
      stored.accounts[0]?.entries
        .map(({ page: snapshot }) => snapshot)
        .filter((p) => p.kind === "pending"),
    ).toEqual(before);
    expect(activityPage(stored, scope, "history")).toEqual(fresh);
    expect(
      stored.accounts[0]?.entries.find(
        (entry) => entry.role === "ordinary" && entry.page.kind === "history",
      )?.page,
    ).toEqual(f.history);
    expect(f.acquire).toHaveBeenCalledOnce();
    // A new controller/tab must use persisted freshness, not an instance-only cache.
    await new VisibleQueueRefresh().run(scope, history);
    expect(f.acquire).toHaveBeenCalledOnce();
    vi.setSystemTime(now + VISIBLE_ACTIVITY_REFRESH_MS);
    f.acquire.mockResolvedValue(page("history", now + VISIBLE_ACTIVITY_REFRESH_MS));
    await new VisibleQueueRefresh().run(scope, { ...history, now: Date.now });
    expect(f.acquire).toHaveBeenCalledTimes(2);
  });

  it("persists a history refusal for fifteen minutes without suppressing a pending refresh", async () => {
    const f = fixture();
    f.acquire.mockResolvedValue({ ...page("history", now), status: "rate_limited" });
    const options = { ...f.options, kind: "history" as const, recurrent: true };
    const before = loadSafeActivity(f.storage).accounts;
    expect(await new VisibleQueueRefresh().run(scope, options)).toMatchObject({ kind: "failure" });
    expect(loadSafeActivity(f.storage).accounts).toEqual(before);
    expect(loadSafeActivity(f.storage).scopes?.[0]?.historyRefresh).toEqual({
      checkedAt: now,
      outcome: "rate_limited",
    });
    await new VisibleQueueRefresh().run(scope, { ...options, now: () => now + 60_000 });
    expect(f.acquire).toHaveBeenCalledOnce();
    f.acquire.mockResolvedValue(page("pending", now));
    await new VisibleQueueRefresh().run(scope, { ...f.options, recurrent: true });
    expect(f.acquire).toHaveBeenCalledTimes(2);
    expect(loadSafeActivity(f.storage).scopes?.[0]?.historyRefresh?.outcome).toBe("rate_limited");
  });

  it("does not let held history cross a replacement-page fence", async () => {
    const f = fixture();
    f.acquire.mockImplementation(async () => {
      const stored = loadSafeActivity(f.storage);
      await saveSafeActivityPage(stored.accounts, page("history", now - 1000), {
        ...f.options,
        generation: "legacy",
      });
      return page("history", now);
    });
    const result = await new VisibleQueueRefresh().run(scope, {
      ...f.options,
      kind: "history",
      recurrent: true,
    });
    expect(result).toMatchObject({ kind: "page", result: { discarded: "scope" } });
    expect(
      loadSafeActivity(f.storage)
        .accounts[0]?.entries.map(({ page: snapshot }) => snapshot)
        .find((p) => p.kind === "history")?.retrievedAt,
    ).toBe(new Date(now - 1000).toISOString());
  });

  it("lets navigation resume a cancelled acquisition without imposing a source-refusal cooldown", async () => {
    const f = fixture();
    const controller = new VisibleQueueRefresh();
    f.acquire.mockImplementationOnce(async () => {
      f.controller.abort();
      return page("pending", now);
    });
    await expect(controller.run(scope, { ...f.options, recurrent: true })).rejects.toThrow();
    await controller.run(scope, {
      ...f.options,
      signal: new AbortController().signal,
      recurrent: true,
    });
    expect(f.acquire).toHaveBeenCalledTimes(2);
  });

  it("has two idle cycles sixty seconds after settlement, coalesces focus and stops all work on disposal", async () => {
    vi.useFakeTimers();
    const focus = new EventTarget();
    const lifetime = new AbortController();
    let release: (() => void) | undefined;
    const run = vi.fn(
      async () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    watchVisibleActivity(run, lifetime.signal, focus);
    expect(run).toHaveBeenCalledOnce();
    focus.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(run).toHaveBeenCalledOnce();
    release?.();
    await vi.advanceTimersByTimeAsync(59_999);
    expect(run).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(2);
    release?.();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(run).toHaveBeenCalledTimes(3);
    lifetime.abort();
    release?.();
    focus.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(600_000);
    expect(run).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("refresh admission observation and timeout ownership", () => {
  it("observes the Safe before a held history source and preserves source progress after a failed observation", async () => {
    const f = fixture();
    const order: string[] = [];
    let release: (() => void) | undefined;
    const onAdmitted = vi.fn(async () => {
      order.push("safe");
    });
    f.acquire.mockImplementationOnce(async () => {
      order.push("history");
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return page("history", now);
    });
    const read = new VisibleQueueRefresh().run(scope, {
      ...f.options,
      kind: "history",
      recurrent: true,
      onAdmitted,
    });
    await vi.waitFor(() => expect(release).toBeDefined());
    expect(order).toEqual(["safe", "history"]);
    expect(
      loadSafeActivity(f.storage)
        .accounts[0]?.entries.map(({ page: snapshot }) => snapshot)
        .find((p) => p.kind === "history")?.retrievedAt,
    ).not.toBe(new Date(now).toISOString());
    release?.();
    await expect(read).resolves.toMatchObject({ kind: "page", result: { persisted: true } });
    expect(onAdmitted).toHaveBeenCalledOnce();
  });
  it("retains the fifteen-minute attempt throttle for deadline aborts", async () => {
    const f = fixture();
    const controller = new VisibleQueueRefresh();
    const deadline = new AbortController();
    f.acquire.mockImplementationOnce(async () => {
      deadline.abort(new DOMException("Deadline", "TimeoutError"));
      return page("pending", now);
    });
    await expect(
      controller.run(scope, { ...f.options, deadline: deadline.signal, recurrent: true }),
    ).rejects.toThrow();
    await controller.run(scope, {
      ...f.options,
      signal: new AbortController().signal,
      recurrent: true,
    });
    expect(f.acquire).toHaveBeenCalledOnce();
  });
});

it("checks every admission against the latest displayed Safe instead of a captured earlier-cycle state", () => {
  const initial: SafeStateSnapshot = {
    ...scope,
    blockNumber: "80",
    nonce: "3",
    version: "1.3.0",
    owners: [scope.safe],
    threshold: 1,
  };
  const accepted = { ...initial, blockNumber: "100", nonce: "10" };
  expect(acceptsActivityState(initial, accepted)).toBe(true);
  const stale = { ...initial, blockNumber: "90", nonce: "3" };
  expect(acceptsActivityState(initial, stale)).toBe(true); // Why the old captured comparison is insufficient.
  expect(acceptsActivityState(accepted, stale)).toBe(false);
  expect(acceptsActivityState(accepted, { ...accepted, chainId: 2 })).toBe(false);
  expect(acceptsActivityState(undefined, accepted)).toBe(false);
});

it("allows a fresh admission next cycle after refusing a stale Safe observation without spending a source attempt", async () => {
  const f = fixture();
  const controller = new VisibleQueueRefresh();
  const displayed: SafeStateSnapshot = {
    ...scope,
    blockNumber: "100",
    nonce: "10",
    version: "1.3.0",
    owners: [scope.safe],
    threshold: 1,
  };
  const onAdmitted = vi.fn(async () => {
    if (!acceptsActivityState(displayed, { ...displayed, blockNumber: "90", nonce: "3" }))
      throw new Error("Stale display observation");
    return "3";
  });
  await expect(
    controller.run(scope, { ...f.options, recurrent: true, onAdmitted }),
  ).rejects.toThrow("Stale display observation");
  expect(f.acquire).not.toHaveBeenCalled();
  vi.setSystemTime(now + 60_000);
  onAdmitted.mockImplementationOnce(async () => {
    const fresh = { ...displayed, blockNumber: "101", nonce: "11" };
    expect(acceptsActivityState(displayed, fresh)).toBe(true);
    return fresh.nonce;
  });
  f.acquire.mockResolvedValue({ ...page("pending", now + 60_000), nonceFloor: "11" });
  await expect(
    controller.run(scope, { ...f.options, now: Date.now, recurrent: true, onAdmitted }),
  ).resolves.toMatchObject({ kind: "page", result: { persisted: true } });
  expect(f.acquire).toHaveBeenCalledOnce();
  expect(f.acquire).toHaveBeenCalledWith(scope, expect.any(AbortSignal), "11");
});

it("does not reuse an unfiltered normal capture as evidence for a filtered head", async () => {
  const f = fixture();
  f.known.mockResolvedValue(page("pending", now));
  f.acquire.mockResolvedValue({ ...page("pending", now), nonceFloor: "7" });
  await new VisibleQueueRefresh().run(scope, {
    ...f.options,
    recurrent: true,
    onAdmitted: async () => "7",
  });
  expect(f.acquire).toHaveBeenCalledWith(scope, expect.any(AbortSignal), "7");
  expect(
    loadSafeActivity(f.storage)
      .accounts[0]?.entries.map(({ page: snapshot }) => snapshot)
      .filter((p) => p.kind === "pending" && p.offset === 0),
  ).toHaveLength(2);
});

it.each([true, false])(
  "discovers the missing seventh only through the same-job History continuation (retained pending: %s)",
  async (pendingSeventh) => {
    const f = fixture();
    const oldHead = executedPage([6, 5], now - VISIBLE_QUEUE_FRESH_MS);
    const oldTail = executedPage([4, 3], now - VISIBLE_QUEUE_FRESH_MS, 2);
    const pending = (nonces: number[], offset = 0) =>
      safeImportPageSchema.parse({
        ...executedPage(nonces, now - VISIBLE_QUEUE_FRESH_MS, offset),
        kind: "pending",
        rows: executedPage(nonces, now - VISIBLE_QUEUE_FRESH_MS, offset).rows.map((row) => ({
          ...row,
          source: { ...row.source, isExecuted: false, executionDate: null },
        })),
      });
    const originals = [
      oldHead,
      oldTail,
      pending([9, 8]),
      ...(pendingSeventh ? [pending([7], 2)] : []),
    ];
    f.data.set(
      SAFE_ACTIVITY_KEY,
      JSON.stringify({
        schemaVersion: "safu.safe-activity.v5",
        generation: "legacy",
        scopes: [],
        entries: originals.map((snapshotValue) => ({ role: "ordinary", page: snapshotValue })),
      }),
    );
    const originalBytes = originals.map((snapshotValue) => JSON.stringify(snapshotValue));
    const before = safeActivityRows(loadSafeActivity(f.storage).accounts[0]).find(
      ({ row }) => row.proposal.transaction.nonce === "7",
    );
    expect(before?.page.kind).toBe(pendingSeventh ? "pending" : undefined);
    const head = executedPage([9, 8], now);
    const continuation = executedPage([7, 6], now, 2);
    const acquire = vi.fn<Parameters<VisibleQueueRefresh["run"]>[1]["acquire"]>(
      async (_scope, signal, floor, anchors) => {
        signal.throwIfAborted();
        expect(_scope).toEqual(scope);
        expect(floor).toBeUndefined();
        expect(anchors).toEqual(oldHead.rows.map((row) => row.proposal.safeTxHash));
        expect(
          safeActivityRows(loadSafeActivity(f.storage).accounts[0], undefined, "history").some(
            ({ row }) => row.proposal.transaction.nonce === "7",
          ),
        ).toBe(false);
        return {
          pages: [head, continuation],
          discovery: { outcome: "checkpoint_overlap", transport: "job" },
        };
      },
    );
    const result = await new VisibleQueueRefresh().run(scope, {
      ...f.options,
      kind: "history",
      acquire,
    });
    expect(result?.kind).toBe("page");
    if (result?.kind !== "page") throw new Error("Missing window");
    expect(result.result.persisted).toBe(true);
    expect(acquire).toHaveBeenCalledOnce();
    expect(f.known).not.toHaveBeenCalled();
    const account = result.result.accounts[0];
    expect(
      account?.entries
        .filter(({ role }) => role === "ordinary")
        .map(({ page: snapshotValue }) => JSON.stringify(snapshotValue)),
    ).toEqual(originalBytes);
    expect(account?.entries.filter(({ role }) => role === "latest-history-head")).toEqual([
      { role: "latest-history-head", page: head },
    ]);
    expect(account?.entries.filter(({ role }) => role === "retained-history")).toEqual([
      { role: "retained-history", page: continuation },
    ]);
    const seventh = safeActivityRows(account, undefined, "history").find(
      ({ row }) => row.proposal.transaction.nonce === "7",
    );
    expect(seventh?.page).toEqual(continuation);
    expect(seventh?.row).toEqual(continuation.rows[0]);
    expect(seventh?.row.source.isExecuted).toBe(true);
    expect(seventh?.row.approvalCandidates).toEqual([]);
    expect(result.result.scopes?.[0]?.historyDiscovery).toEqual({
      checkpoint: {
        hashes: head.rows.map((row) => row.proposal.safeTxHash),
        observation: { kind: "history", offset: 0, retrievedAt: head.retrievedAt },
      },
    });
    expect(originals.map((snapshotValue) => JSON.stringify(snapshotValue))).toEqual(originalBytes);
  },
);

it("records duplicated History evidence as partial without replacing its head/checkpoint or bypassing the refusal cooldown", async () => {
  const f = fixture();
  const original = loadSafeActivity(f.storage).accounts;
  const duplicated = safeImportPageSchema.parse({
    ...page("history", now),
    examined: 2,
    duplicates: 2,
    hasMore: true,
    nextOffset: 2,
  });
  f.acquire.mockResolvedValue(duplicated);
  const refresh = new VisibleQueueRefresh();
  const options = { ...f.options, kind: "history" as const, recurrent: true };
  expect(await refresh.run(scope, options)).toMatchObject({
    kind: "failure",
    failure: { outcome: "partial" },
  });
  const stored = loadSafeActivity(f.storage);
  expect(stored.accounts).toEqual(original);
  expect(stored.scopes?.[0]?.historyDiscovery).toEqual({
    checkpoint: {
      hashes: [],
      observation: { kind: "history", offset: 0, retrievedAt: f.history.retrievedAt },
    },
    gap: { checkedAt: now, outcome: "failure" },
  });
  expect(stored.scopes?.[0]?.historyRefresh?.outcome).toBe("partial");
  await refresh.run(scope, { ...options, now: () => now + 60_000 });
  expect(f.acquire).toHaveBeenCalledOnce();
});

it.each([
  "deadline",
  "caller-timeout",
  "caller-navigation",
  "clear",
  "replacement",
  "pending-peer",
] as const)(
  "keeps accepted History pages download-only only for the owned cycle deadline: %s",
  async (mode) => {
    const f = fixture();
    const history = executedPage([6, 5], now - VISIBLE_QUEUE_FRESH_MS);
    f.data.set(
      SAFE_ACTIVITY_KEY,
      JSON.stringify({
        schemaVersion: "safu.safe-activity.v4",
        generation: "legacy",
        scopes: [],
        pages: [page(), history],
      }),
    );
    const deadline = new AbortController();
    const head = executedPage([9, 8], now);
    const handle = {
      jobId: "aa".repeat(32),
      capability: "a0dd0792-fd54-4215-bd1f-a3955725883c",
      scope,
      expiresAt: new Date(now + 600000).toISOString(),
    };
    const ledger: string[] = [];
    let tailStarted = () => {};
    const held = new Promise<void>((resolve) => {
      tailStarted = resolve;
    });
    const client = createImportJobClient(async (input, init) => {
      const path = String(input);
      const method = init?.method ?? "GET";
      ledger.push(`${method} ${path}`);
      if (method === "POST") return Response.json(handle);
      if (method === "DELETE") return new Response(null, { status: 204 });
      if (path.endsWith("offset=0"))
        return Response.json({
          schemaVersion: "safu.import-job.v1",
          scope,
          expiresAt: handle.expiresAt,
          state: "running",
          page: head,
        });
      expect(path.endsWith("offset=2")).toBe(true);
      const active = init?.signal;
      if (!active) throw new Error("Missing bounded request signal");
      tailStarted();
      return new Promise<Response>((_resolve, reject) => {
        active.addEventListener("abort", () => reject(active.reason), { once: true });
      });
    });
    // Same ordering as App: the cycle deadline exists before admission/Safe work;
    // the client creates its own later deadline only once the job starts.
    const run = new VisibleQueueRefresh().run(scope, {
      ...f.options,
      deadline: deadline.signal,
      kind: "history",
      recurrent: true,
      onAdmitted: async () => "10",
      acquire: (selected, signal, floor, anchors, caller) =>
        client.refreshActivityPages(selected, signal, "history", floor, anchors, caller),
    });
    await held;
    if (mode === "clear") f.data.delete(SAFE_ACTIVITY_KEY);
    if (mode === "replacement")
      await saveSafeActivityPage(
        loadSafeActivity(f.storage).accounts,
        executedPage([8, 7], now - 1),
        { storage: f.storage, locks: f.options.locks, generation: "legacy" },
      );
    if (mode === "pending-peer")
      await saveSafeActivityPage(loadSafeActivity(f.storage).accounts, page("pending", now - 1), {
        storage: f.storage,
        locks: f.options.locks,
        generation: "legacy",
      });
    const before = f.data.get(SAFE_ACTIVITY_KEY);
    const current = loadSafeActivity(f.storage);
    f.storage.setItem.mockClear();
    if (mode === "caller-timeout" || mode === "caller-navigation") {
      const reason = new DOMException(
        "Caller left",
        mode === "caller-timeout" ? "TimeoutError" : "AbortError",
      );
      const rejected = expect(run).rejects.toBe(reason);
      f.controller.abort(reason);
      await rejected;
    } else {
      deadline.abort(new DOMException("Cycle elapsed", "TimeoutError"));
      const result = await run;
      if (mode === "clear" || mode === "replacement") expect(result).toBeUndefined();
      else {
        expect(result?.kind).toBe("page");
        if (result?.kind !== "page") throw new Error("Missing bounded recovery");
        expect(result.result).toMatchObject({
          persisted: false,
          downloadOnly: true,
          transientPages: [head],
          accounts: current.accounts,
          recoveryFence: {
            generation: current.generation,
            refreshFence: activityRefreshFence(current, scope, "history"),
          },
        });
        expect(result.result.scopes?.[0]?.historyDiscovery?.checkpoint?.hashes).toEqual(
          history.rows.map((row) => row.proposal.safeTxHash),
        );
      }
    }
    expect(f.storage.setItem).not.toHaveBeenCalled();
    expect(f.data.get(SAFE_ACTIVITY_KEY)).toBe(before);
    expect(ledger).toEqual([
      "POST /api/import-jobs",
      `GET /api/import-jobs/${handle.jobId}/pages?kind=history&offset=0`,
      `GET /api/import-jobs/${handle.jobId}/pages?kind=history&offset=2`,
      `DELETE /api/import-jobs/${handle.jobId}`,
    ]);
  },
);

it.each(["rate_limited", "auth_required", "unavailable"] as const)(
  "preserves the fifteen-minute cooldown after a valid head and %s continuation",
  async (refusal) => {
    const f = fixture();
    const history = executedPage([6, 5], now - VISIBLE_QUEUE_FRESH_MS);
    f.data.set(
      SAFE_ACTIVITY_KEY,
      JSON.stringify({
        schemaVersion: "safu.safe-activity.v4",
        generation: "legacy",
        scopes: [],
        pages: [page(), history],
      }),
    );
    const head = executedPage([9, 8], now);
    const acquire = vi.fn(async (): Promise<ActivityRefreshPages> => ({
      pages: [head],
      discovery: { outcome: "failure", transport: "job", refusal },
    }));
    const refresh = new VisibleQueueRefresh();
    const options = { ...f.options, kind: "history" as const, recurrent: true, acquire };
    expect(await refresh.run(scope, options)).toMatchObject({
      kind: "page",
      result: { persisted: true },
    });
    const checkpoint = loadSafeActivity(f.storage).scopes?.[0]?.historyDiscovery?.checkpoint;
    expect(checkpoint?.hashes).toEqual(history.rows.map((row) => row.proposal.safeTxHash));
    expect(loadSafeActivity(f.storage).scopes?.[0]?.historyRefresh).toEqual({
      checkedAt: now,
      outcome: refusal,
    });
    vi.setSystemTime(now + 60_000);
    await refresh.run(scope, { ...options, now: () => now + 60_000, monotonic: () => 61_000 });
    expect(acquire).toHaveBeenCalledOnce();
    vi.setSystemTime(now + VISIBLE_QUEUE_FRESH_MS);
    await refresh.run(scope, {
      ...options,
      now: () => now + VISIBLE_QUEUE_FRESH_MS,
      monotonic: () => 901_000,
    });
    expect(acquire).toHaveBeenCalledTimes(2);
    expect(loadSafeActivity(f.storage).scopes?.[0]?.historyDiscovery?.checkpoint).toEqual(
      checkpoint,
    );
  },
);

describe("loaded visible Queue window consumer", () => {
  function pending(nonces: number[], at: number, offset = 0) {
    const source = executedPage(nonces, at, offset);
    return safeImportPageSchema.parse({
      ...source,
      kind: "pending",
      rows: source.rows.map((row) => ({
        ...row,
        source: { ...row.source, isExecuted: false, executionDate: null },
      })),
    });
  }
  function setup() {
    const f = fixture();
    const prior = [
      pending([9, 10], now - VISIBLE_QUEUE_FRESH_MS),
      pending([12, 13], now - VISIBLE_QUEUE_FRESH_MS, 2),
      f.history,
    ];
    f.data.set(
      SAFE_ACTIVITY_KEY,
      JSON.stringify({
        schemaVersion: "safu.safe-activity.v6",
        generation: "legacy",
        scopes: [],
        entries: prior.map((snapshot) => ({ role: "ordinary", page: snapshot })),
      }),
    );
    const head = { ...pending([9, 10], now), nonceFloor: "9" };
    const tail = { ...pending([11, 12], now, 2), nonceFloor: "9" };
    const calls: { method: string; offset?: string | null }[] = [];
    const handle = {
      scope,
      jobId: "cd".repeat(32),
      capability: "350fd1a5-532a-4bb3-940e-bce9d605570b",
      expiresAt: new Date(now + 600000).toISOString(),
    };
    return { ...f, prior, head, tail, calls, handle };
  }
  it.each([false, true])(
    "refreshes loaded tails only for active Queue, not Overview (loaded: %s)",
    async (loadedPending) => {
      const f = setup();
      const original = JSON.stringify(f.prior);
      const fetcher: typeof fetch = async (input, init) => {
        const method = init?.method ?? "GET";
        const offset = new URL(String(input), "https://fixture.invalid").searchParams.get("offset");
        f.calls.push({ method, offset });
        if (method === "POST") {
          expect(JSON.parse(String(init?.body))).toEqual({
            ...scope,
            purpose: "visible-pending-refresh",
            nonceFloor: "9",
            ...(loadedPending ? { pendingPageLimit: 2 } : {}),
          });
          return Response.json(f.handle);
        }
        if (method === "DELETE") return new Response(null, { status: 204 });
        return Response.json({
          schemaVersion: "safu.import-job.v1",
          scope,
          state: "complete",
          expiresAt: f.handle.expiresAt,
          ...(loadedPending ? { pendingPageLimit: 2 } : {}),
          page: offset === "2" ? f.tail : f.head,
        });
      };
      const client = createImportJobClient(fetcher, { storage: null });
      const result = await new VisibleQueueRefresh().run(scope, {
        ...f.options,
        recurrent: true,
        loadedPending,
        onAdmitted: async () => "9",
        acquire: (input, signal, floor, anchors, caller, limit) =>
          client.refreshActivityPages(input, signal, "pending", floor, anchors, caller, limit),
      });
      expect(result).toMatchObject({ kind: "page", result: { persisted: true } });
      expect(f.calls.filter(({ method }) => method === "GET").map(({ offset }) => offset)).toEqual(
        loadedPending ? ["0", "2"] : ["0"],
      );
      expect(f.calls.map(({ method }) => method)).toEqual(
        loadedPending ? ["POST", "GET", "GET", "DELETE"] : ["POST", "GET", "DELETE"],
      );
      const rows = safeActivityRows(loadSafeActivity(f.storage).accounts[0]);
      expect(rows.some(({ row }) => row.proposal.transaction.nonce === "11")).toBe(loadedPending);
      if (loadedPending)
        expect(rows.find(({ row }) => row.proposal.transaction.nonce === "11")?.page).toEqual(
          f.tail,
        );
      expect(JSON.stringify(f.prior)).toBe(original);
    },
  );
  it("catches up one visible displaced tail on the next cadence and keeps the achieved depth", async () => {
    const f = setup();
    const ordinary = JSON.stringify(ordinaryActivityPages(loadSafeActivity(f.storage).accounts[0]));
    const owner = privateKeyToAccount(`0x${"11".repeat(32)}`);
    const candidate = pending([13, 14], now, 4).rows[0];
    if (!candidate) throw new Error("Missing tail proposal");
    const approval = {
      owner: owner.address,
      signature: await owner.signTypedData(safeTypedData(candidate.proposal)),
    };
    let cycle = 0;
    let limit = 0;
    const limits: number[] = [];
    const offsets: string[] = [];
    const methods: string[] = [];
    const fetcher: typeof fetch = async (input, init) => {
      const method = init?.method ?? "GET";
      methods.push(method);
      const at = now + cycle * VISIBLE_QUEUE_FRESH_MS;
      const handle = { ...f.handle, expiresAt: new Date(at + 600000).toISOString() };
      if (method === "POST") {
        const body = JSON.parse(String(init?.body));
        expect(body).toEqual({
          ...scope,
          purpose: "visible-pending-refresh",
          nonceFloor: "9",
          pendingPageLimit: cycle === 0 ? 2 : 3,
        });
        limit = body.pendingPageLimit;
        limits.push(limit);
        return Response.json(handle);
      }
      if (method === "DELETE") return new Response(null, { status: 204 });
      const offset = new URL(String(input), "https://fixture.invalid").searchParams.get("offset");
      offsets.push(`${cycle}:${offset}`);
      const snapshot = {
        ...pending(
          offset === "0" ? [9, 10] : offset === "2" ? [11, 12] : [13, 14],
          at,
          Number(offset),
        ),
        nonceFloor: "9",
      };
      if (offset === "4")
        snapshot.rows = snapshot.rows.map((row) =>
          row.proposal.safeTxHash === candidate.proposal.safeTxHash
            ? {
                ...row,
                approvalCandidates: [approval],
                examinedApprovals: 1,
              }
            : row,
        );
      return Response.json({
        schemaVersion: "safu.import-job.v1",
        scope,
        state: "complete",
        expiresAt: handle.expiresAt,
        pendingPageLimit: limit,
        page: snapshot,
      });
    };
    const client = createImportJobClient(fetcher, { storage: null });
    const refresh = new VisibleQueueRefresh();
    const options = {
      ...f.options,
      recurrent: true,
      loadedPending: true,
      now: Date.now,
      monotonic: Date.now,
      onAdmitted: async () => "9",
      acquire: (
        input: Parameters<typeof client.refreshActivityPages>[0],
        signal: AbortSignal,
        floor?: string,
        anchors?: readonly string[],
        caller?: AbortSignal,
        pageLimit?: number,
      ) => client.refreshActivityPages(input, signal, "pending", floor, anchors, caller, pageLimit),
    };
    expect(await refresh.run(scope, options)).toMatchObject({
      kind: "page",
      result: { persisted: true },
    });
    const first = loadSafeActivity(f.storage);
    expect(
      safeActivityRows(first.accounts[0]).find(
        ({ row }) => row.proposal.safeTxHash === candidate.proposal.safeTxHash,
      )?.row.approvalCandidates,
    ).toEqual([]);
    expect(automaticContinuationQuery(scope, "pending", first.accounts[0], first)).toBeUndefined();
    cycle = 1;
    vi.setSystemTime(now + VISIBLE_QUEUE_FRESH_MS);
    expect(await refresh.run(scope, options)).toMatchObject({
      kind: "page",
      result: { persisted: true },
    });
    const second = loadSafeActivity(f.storage);
    const tail = safeActivityRows(second.accounts[0]).find(
      ({ row }) => row.proposal.safeTxHash === candidate.proposal.safeTxHash,
    );
    expect(tail?.row.proposal).toEqual(candidate.proposal);
    expect(tail?.row.approvalCandidates).toEqual([approval]);
    expect(tail?.page.offset).toBe(4);
    expect(tail?.page.retrievedAt).toBe(new Date(now + VISIBLE_QUEUE_FRESH_MS).toISOString());
    cycle = 2;
    vi.setSystemTime(now + 2 * VISIBLE_QUEUE_FRESH_MS);
    expect(await refresh.run(scope, options)).toMatchObject({
      kind: "page",
      result: { persisted: true },
    });
    const final = loadSafeActivity(f.storage);
    expect(limits).toEqual([2, 3, 3]);
    expect(methods).toEqual([
      "POST",
      "GET",
      "GET",
      "DELETE",
      "POST",
      "GET",
      "GET",
      "GET",
      "DELETE",
      "POST",
      "GET",
      "GET",
      "GET",
      "DELETE",
    ]);
    expect(offsets).toEqual(["0:0", "0:2", "1:0", "1:2", "1:4", "2:0", "2:2", "2:4"]);
    expect(JSON.stringify(ordinaryActivityPages(final.accounts[0]))).toBe(ordinary);
    expect(automaticContinuationQuery(scope, "pending", final.accounts[0], final)).toBeUndefined();
  });
  it("preserves the whole old window and failure cooldown after a later source refusal", async () => {
    const f = setup();
    const before = JSON.stringify(loadSafeActivity(f.storage).accounts);
    const acquire = vi.fn(async () => ({
      pages: [f.head],
      pendingWindow: { limit: 2, outcome: "failure" as const, refusal: "rate_limited" as const },
    }));
    const onAdmitted = vi.fn(async () => "9");
    const controller = new VisibleQueueRefresh();
    const options = {
      ...f.options,
      acquire,
      onAdmitted,
      recurrent: true,
      loadedPending: true,
      now: Date.now,
      monotonic: Date.now,
    };
    const result = await controller.run(scope, options);
    expect(result).toMatchObject({
      kind: "page",
      result: { downloadOnly: true, transientPages: [f.head] },
    });
    expect(JSON.stringify(loadSafeActivity(f.storage).accounts)).toBe(before);
    vi.setSystemTime(now + 60000);
    expect(await controller.run(scope, options)).toBeUndefined();
    expect(acquire).toHaveBeenCalledOnce();
    expect(onAdmitted).toHaveBeenCalledOnce();
    vi.setSystemTime(now + VISIBLE_QUEUE_FRESH_MS);
    await controller.run(scope, options);
    expect(acquire).toHaveBeenCalledTimes(2);
    expect(onAdmitted).toHaveBeenCalledTimes(2);
  });
  it.each(["operation", "caller", "cleared"] as const)(
    "distinguishes the actual owner deadline from %s cancellation after a valid head",
    async (mode) => {
      const f = setup();
      const deadline = new AbortController();
      const caller = new AbortController();
      let reached = () => {};
      const tailStarted = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const fetcher: typeof fetch = async (input, init) => {
        const method = init?.method ?? "GET";
        const offset = new URL(String(input), "https://fixture.invalid").searchParams.get("offset");
        f.calls.push({ method, offset });
        if (method === "POST") return Response.json(f.handle);
        if (method === "DELETE") return new Response(null, { status: 204 });
        if (offset === "0")
          return Response.json({
            schemaVersion: "safu.import-job.v1",
            scope,
            state: "running",
            pendingPageLimit: 2,
            expiresAt: f.handle.expiresAt,
            page: f.head,
          });
        reached();
        return new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          if (!signal) throw new Error("Missing operation signal");
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      };
      const client = createImportJobClient(fetcher, { storage: null });
      const result = new VisibleQueueRefresh().run(scope, {
        ...f.options,
        signal: caller.signal,
        deadline: deadline.signal,
        recurrent: true,
        loadedPending: true,
        onAdmitted: async () => "9",
        acquire: (input, signal, floor, anchors, original, limit) =>
          client.refreshActivityPages(input, signal, "pending", floor, anchors, original, limit),
      });
      const observed = result.then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      await tailStarted;
      if (mode === "cleared")
        f.data.set(
          SAFE_ACTIVITY_KEY,
          JSON.stringify({
            schemaVersion: "safu.safe-activity.v7",
            generation: crypto.randomUUID(),
            entries: [],
            scopes: [],
          }),
        );
      const before = f.data.get(SAFE_ACTIVITY_KEY);
      f.storage.setItem.mockClear();
      if (mode === "caller")
        caller.abort(new DOMException("Navigation timeout-shaped reason", "TimeoutError"));
      else deadline.abort(new DOMException("Whole-cycle deadline", "TimeoutError"));
      const outcome = await observed;
      if (mode === "operation") {
        expect(outcome).toMatchObject({
          value: {
            kind: "page",
            result: { persisted: false, downloadOnly: true, transientPages: [f.head] },
          },
        });
      } else if (mode === "caller") expect("error" in outcome).toBe(true);
      else expect(outcome).toEqual({ value: undefined });
      expect(f.data.get(SAFE_ACTIVITY_KEY)).toBe(before);
      expect(f.storage.setItem).not.toHaveBeenCalled();
      expect(f.calls.map(({ method }) => method)).toEqual(["POST", "GET", "GET", "DELETE"]);
    },
  );
});
