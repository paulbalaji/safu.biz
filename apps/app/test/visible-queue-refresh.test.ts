import { afterEach, describe, expect, it, vi } from "vitest";
import { safeImportPageSchema, type SafeImportPage } from "@safu/core/safe-import";
import {
  VisibleQueueRefresh,
  VISIBLE_QUEUE_FRESH_MS,
  recentQueueCheck,
} from "../src/visible-queue-refresh.js";
import {
  SAFE_ACTIVITY_KEY,
  loadSafeActivity,
  pendingActivityPage,
  removeSafeActivity,
  saveSafeActivityPage,
  type ActivityAccess,
} from "../src/safe-activity.js";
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
      const previous = gates.get(name) ?? Promise.resolve();
      let release = () => {};
      gates.set(
        name,
        new Promise((resolve) => {
          release = resolve;
        }),
      );
      await previous;
      try {
        options.signal.throwIfAborted();
        return await action();
      } finally {
        release();
      }
    },
  };
  const controller = new AbortController();
  const known = vi.fn(async (): Promise<SafeImportPage | undefined> => undefined);
  const acquire = vi.fn(async () => page("pending", now));
  const options = {
    storage,
    locks,
    signal: controller.signal,
    known,
    acquire,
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
    expect(result?.persisted).toBe(true);
    expect(f.acquire).toHaveBeenCalledTimes(1);
    expect(loadSafeActivity(f.storage).accounts[0]?.pages).toEqual([
      f.history,
      f.continuation,
      page("pending", now),
    ]);
    expect(JSON.parse(f.data.get(SAFE_ACTIVITY_KEY) ?? "null").schemaVersion).toBe(
      "safu.safe-activity.v4",
    );
    await f.run();
    expect(f.acquire).toHaveBeenCalledTimes(1);
  });
  it("reads a newer known capture without creating source work", async () => {
    const f = fixture();
    f.known.mockResolvedValue(page("pending", now));
    expect((await f.run())?.persisted).toBe(true);
    expect(f.acquire).not.toHaveBeenCalled();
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
    expect((await f.run())?.discarded).toBe("scope");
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
  it("fences a scope clear during acquisition without retaining a late result", async () => {
    const f = fixture();
    f.acquire.mockImplementation(async () => {
      await removeSafeActivity([], scope, { ...f.options, generation: "legacy" });
      return page("pending", now);
    });
    expect((await f.run())?.discarded).toBe("scope");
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
    expect(result?.persisted).toBe(false);
    expect(result?.transient).toEqual(page("pending", now));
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
    expect((await f.run())?.discarded).toBeDefined();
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
