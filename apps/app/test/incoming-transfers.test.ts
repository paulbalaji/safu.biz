import { describe, expect, it, vi } from "vitest";
import {
  safeTransferActivityPageSchema,
  type SafeTransferActivityPage,
} from "@safu/core/safe-transfer-activity";
import {
  IncomingTransferController,
  IncomingTransferObservationCache,
  IncomingTransferReadError,
} from "../src/incoming-transfers.js";

const safe = "0x1111111111111111111111111111111111111111";
const other = "0x2222222222222222222222222222222222222222";
const query = { chainId: 1, safe } as const;
function page(overrides: Partial<SafeTransferActivityPage> = {}) {
  return safeTransferActivityPageSchema.parse({
    schemaVersion: "safu.safe-transfer-activity.v1",
    ...query,
    source: "safe-transaction-service",
    retrievedAt: "2026-10-18T01:00:00Z",
    status: "ok",
    coverage: "newest-source-page",
    sourceCount: 0,
    rows: [],
    examined: 0,
    rejected: 0,
    unsupported: 0,
    duplicates: 0,
    conflicts: 0,
    hasMore: false,
    partial: false,
    ...overrides,
  });
}
function failed(status: "unavailable" | "rate_limited") {
  return page({
    status,
    sourceCount: null,
    rows: [],
    examined: 0,
    hasMore: false,
    partial: true,
  });
}

describe("incoming transfer observation controller", () => {
  it("admits one exact scoped page", async () => {
    const load = vi.fn().mockResolvedValue(page());
    const controller = new IncomingTransferController(new IncomingTransferObservationCache());
    expect(await controller.read(query, load)).toEqual({ page: page(), stale: false });
    expect(load).toHaveBeenCalledTimes(1);
    expect(load.mock.calls[0]?.[0]).toEqual(query);
    expect(load.mock.calls[0]?.[1]).toBeInstanceOf(AbortSignal);
  });

  it("fences a held old-account response after a new scoped read", async () => {
    let releaseOld: ((value: SafeTransferActivityPage) => void) | undefined;
    const oldLoad = vi.fn(
      (_query, signal: AbortSignal) =>
        new Promise<SafeTransferActivityPage>((resolve) => {
          expect(signal.aborted).toBe(false);
          releaseOld = resolve;
        }),
    );
    const controller = new IncomingTransferController(new IncomingTransferObservationCache());
    const old = controller.read(query, oldLoad);
    const newer = page({ chainId: 10, safe: other });
    expect(await controller.read({ chainId: 10, safe: other }, async () => newer)).toEqual({
      page: newer,
      stale: false,
    });
    expect(oldLoad.mock.calls[0]?.[1].aborted).toBe(true);
    releaseOld?.(page());
    expect(await old).toBeUndefined();
  });

  it("fences a held response after hiding or route cleanup", async () => {
    let release: ((value: SafeTransferActivityPage) => void) | undefined;
    const controller = new IncomingTransferController(new IncomingTransferObservationCache());
    const pending = controller.read(
      query,
      () => new Promise<SafeTransferActivityPage>((resolve) => (release = resolve)),
    );
    controller.cancel();
    release?.(page());
    expect(await pending).toBeUndefined();
  });

  it("refuses a mismatched or malformed page without exposing parser details", async () => {
    const controller = new IncomingTransferController(new IncomingTransferObservationCache());
    await expect(controller.read(query, async () => page({ chainId: 10 }))).rejects.toEqual(
      new IncomingTransferReadError(),
    );
    await expect(
      controller.read(query, async () => ({ providerError: "SECRET" }) as never),
    ).rejects.toEqual(new IncomingTransferReadError());
  });

  it("does not start when its parent is already inactive", async () => {
    const parent = new AbortController();
    parent.abort();
    const load = vi.fn();
    expect(
      await new IncomingTransferController(new IncomingTransferObservationCache()).read(
        query,
        load,
        parent.signal,
      ),
    ).toBeUndefined();
    expect(load).not.toHaveBeenCalled();
  });

  it("coalesces one scoped load, keeps it fresh for sixty seconds and refreshes on the next read", async () => {
    let now = 0;
    let release: ((value: SafeTransferActivityPage) => void) | undefined;
    const cache = new IncomingTransferObservationCache(() => now);
    const load = vi.fn(
      () => new Promise<SafeTransferActivityPage>((resolve) => (release = resolve)),
    );
    const first = cache.read(query, load, new AbortController().signal);
    const second = cache.read(query, load, new AbortController().signal);
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    release?.(page());
    await expect(Promise.all([first, second])).resolves.toEqual([
      { page: page(), stale: false },
      { page: page(), stale: false },
    ]);
    now = 59_999;
    await cache.read(query, load, new AbortController().signal);
    expect(load).toHaveBeenCalledTimes(1);
    now = 60_000;
    load.mockResolvedValueOnce(page({ retrievedAt: "2026-10-18T01:15:00Z" }));
    await cache.read(query, load, new AbortController().signal);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("retains a successful page during the bounded failure cooldown without retrying", async () => {
    let now = 0;
    const cache = new IncomingTransferObservationCache(() => now);
    const load = vi.fn().mockResolvedValueOnce(page()).mockRejectedValue(new Error("private"));
    await cache.read(query, load, new AbortController().signal);
    now = 900_000;
    await expect(cache.read(query, load, new AbortController().signal)).resolves.toEqual({
      page: page(),
      stale: true,
    });
    now += 59_999;
    await cache.read(query, load, new AbortController().signal);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it.each(["unavailable", "rate_limited"] as const)(
    "keeps successful rows when a refresh returns structured %s",
    async (status) => {
      let now = 0;
      const cache = new IncomingTransferObservationCache(() => now);
      const successful = page();
      const load = vi.fn().mockResolvedValueOnce(successful).mockResolvedValueOnce(failed(status));
      await cache.read(query, load, new AbortController().signal);
      now = 900_000;
      await expect(cache.read(query, load, new AbortController().signal)).resolves.toEqual({
        page: successful,
        stale: true,
      });
      now += 59_999;
      await cache.read(query, load, new AbortController().signal);
      expect(load).toHaveBeenCalledTimes(2);
    },
  );

  it("shows an initial structured failure but retries only on eligible entry after cooldown", async () => {
    let now = 0;
    const cache = new IncomingTransferObservationCache(() => now);
    const load = vi.fn().mockResolvedValueOnce(failed("unavailable")).mockResolvedValueOnce(page());
    await expect(cache.read(query, load, new AbortController().signal)).resolves.toEqual({
      page: failed("unavailable"),
      stale: false,
    });
    now = 59_999;
    await cache.read(query, load, new AbortController().signal);
    expect(load).toHaveBeenCalledTimes(1);
    now = 60_000;
    await expect(cache.read(query, load, new AbortController().signal)).resolves.toEqual({
      page: page(),
      stale: false,
    });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("does not replace a complete successful page with an omitted-row partial page", async () => {
    let now = 0;
    const cache = new IncomingTransferObservationCache(() => now);
    const complete = page();
    const partial = page({ sourceCount: 1, examined: 1, rejected: 1, partial: true });
    const load = vi.fn().mockResolvedValueOnce(complete).mockResolvedValueOnce(partial);
    await cache.read(query, load, new AbortController().signal);
    now = 900_000;
    await expect(cache.read(query, load, new AbortController().signal)).resolves.toEqual({
      page: complete,
      stale: true,
    });
  });

  it("accepts a clean newest page with more source rows after an old complete page", async () => {
    let now = 0;
    const cache = new IncomingTransferObservationCache(() => now);
    const cleanMore = page({
      sourceCount: 9,
      rows: [
        {
          type: "native",
          transactionHash: `0x${"12".repeat(32)}`,
          executionDate: "2026-10-18T02:00:00Z",
          blockNumber: "42",
          from: other,
          to: safe,
          value: "1",
          identity: { kind: "trace", traceAddress: [] },
          token: null,
        },
      ],
      examined: 1,
      hasMore: true,
      partial: true,
    });
    const load = vi.fn().mockResolvedValueOnce(page()).mockResolvedValueOnce(cleanMore);
    await cache.read(query, load, new AbortController().signal);
    now = 900_000;
    await expect(cache.read(query, load, new AbortController().signal)).resolves.toEqual({
      page: cleanMore,
      stale: false,
    });
  });

  it("aborts shared work only after its final observer leaves", async () => {
    const cache = new IncomingTransferObservationCache();
    let sourceSignal: AbortSignal | undefined;
    const load = vi.fn(
      (_query, signal: AbortSignal) =>
        new Promise<SafeTransferActivityPage>(() => {
          sourceSignal = signal;
        }),
    );
    const firstSignal = new AbortController();
    const secondSignal = new AbortController();
    const first = cache.read(query, load, firstSignal.signal);
    const second = cache.read(query, load, secondSignal.signal);
    await vi.waitFor(() => expect(sourceSignal).toBeDefined());
    firstSignal.abort();
    await expect(first).rejects.toThrow("unavailable");
    expect(sourceSignal?.aborted).toBe(false);
    secondSignal.abort();
    await expect(second).rejects.toThrow("unavailable");
    expect(sourceSignal?.aborted).toBe(true);
  });

  it("keeps a replacement cached when cancelled cleanup settles while it is pending", async () => {
    const cache = new IncomingTransferObservationCache();
    const releases: ((value: SafeTransferActivityPage) => void)[] = [];
    const load = vi.fn(
      () => new Promise<SafeTransferActivityPage>((resolve) => releases.push(resolve)),
    );
    const oldSignal = new AbortController();
    const old = cache.read(query, load, oldSignal.signal);
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    oldSignal.abort();
    await expect(old).rejects.toThrow("unavailable");
    const fresh = cache.read(query, load, new AbortController().signal);
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    const newer = page({ retrievedAt: "2026-10-18T02:00:00Z" });
    releases[0]?.(page());
    await Promise.resolve();
    releases[1]?.(newer);
    await expect(fresh).resolves.toEqual({ page: newer, stale: false });
    expect(cache.peek(query)).toEqual({ page: newer, stale: false });
    await expect(cache.read(query, load, new AbortController().signal)).resolves.toEqual({
      page: newer,
      stale: false,
    });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("refuses a thirty-third live scope before starting more source work", async () => {
    const cache = new IncomingTransferObservationCache();
    const load = vi.fn(() => new Promise<SafeTransferActivityPage>(() => {}));
    const controllers = Array.from({ length: 32 }, () => new AbortController());
    const reads = controllers.map((controller, index) =>
      cache.read(
        {
          chainId: 1,
          safe: `0x${(index + 1).toString(16).padStart(40, "0")}`,
        },
        load,
        controller.signal,
      ),
    );
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(32));
    await expect(
      cache.read({ chainId: 1, safe: `0x${"ff".repeat(20)}` }, load, new AbortController().signal),
    ).rejects.toThrow("unavailable");
    expect(load).toHaveBeenCalledTimes(32);
    for (const controller of controllers) controller.abort();
    await Promise.allSettled(reads);
  });
});
