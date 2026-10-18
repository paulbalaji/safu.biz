import { describe, expect, it, vi } from "vitest";
import {
  safeTransferActivityPageSchema,
  type SafeTransferActivityPage,
} from "@safu/core/safe-transfer-activity";
import {
  IncomingTransferController,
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

describe("incoming transfer observation controller", () => {
  it("admits one exact scoped page", async () => {
    const load = vi.fn().mockResolvedValue(page());
    const controller = new IncomingTransferController();
    expect(await controller.read(query, load)).toEqual(page());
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
    const controller = new IncomingTransferController();
    const old = controller.read(query, oldLoad);
    const newer = page({ chainId: 10, safe: other });
    expect(await controller.read({ chainId: 10, safe: other }, async () => newer)).toEqual(newer);
    expect(oldLoad.mock.calls[0]?.[1].aborted).toBe(true);
    releaseOld?.(page());
    expect(await old).toBeUndefined();
  });

  it("fences a held response after hiding or route cleanup", async () => {
    let release: ((value: SafeTransferActivityPage) => void) | undefined;
    const controller = new IncomingTransferController();
    const pending = controller.read(
      query,
      () => new Promise<SafeTransferActivityPage>((resolve) => (release = resolve)),
    );
    controller.cancel();
    release?.(page());
    expect(await pending).toBeUndefined();
  });

  it("refuses a mismatched or malformed page without exposing parser details", async () => {
    const controller = new IncomingTransferController();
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
    expect(await new IncomingTransferController().read(query, load, parent.signal)).toBeUndefined();
    expect(load).not.toHaveBeenCalled();
  });
});
