import { afterEach, describe, expect, it, vi } from "vitest";
import { RETAINED_IMPORT_LIMITS as LIMITS } from "@safu/core/retained-imports";
import { numberToHex } from "viem";
import {
  RetainedImportAdmissionController,
  type RetainedImportAdmissionStorage,
  type RetainedImportCleanup,
} from "../src/retained-import-admission.js";

const started = Date.parse("2026-10-17T00:00:00Z");
const scope = (index = 1) => ({ chainId: 1, safe: numberToHex(index, { size: 20 }) });
const expiresAt = (time: number) => new Date(time).toISOString();
const signal = () => new AbortController().signal;
function fixture(
  cleanup?: RetainedImportCleanup,
  afterPersistence?: (phase: "write" | "alarm") => void,
) {
  let saved: unknown;
  let now = started;
  let alarmAt: number | undefined;
  let serial = Promise.resolve();
  const storage: RetainedImportAdmissionStorage = {
    atomic: async (action) => {
      const before = serial;
      let release = () => {};
      serial = new Promise<void>((resolve) => {
        release = resolve;
      });
      await before;
      let next = structuredClone(saved);
      let nextAlarm = alarmAt;
      try {
        const result = await action({
          read: async () => structuredClone(next),
          write: async (value) => {
            next = structuredClone(value);
            afterPersistence?.("write");
          },
          alarm: async (at) => {
            nextAlarm = at;
            afterPersistence?.("alarm");
          },
        });
        saved = next;
        alarmAt = nextAlarm;
        return result;
      } finally {
        release();
      }
    },
  };
  const controller = () => new RetainedImportAdmissionController(storage, cleanup, () => now);
  const reserve = (index = 1, expiry = now + LIMITS.ttlMs) =>
    controller().reserve({ scope: scope(index), expiresAt: expiresAt(expiry) }, signal());
  return {
    storage,
    controller,
    reserve,
    clock: (value: number) => {
      now = value;
    },
    saved: () => structuredClone(saved),
    corrupt: (value: unknown) => {
      saved = value;
    },
    alarm: () => alarmAt,
  };
}
function request(path: string, input: unknown) {
  return new Request(`https://admission${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});
function fakeDeadlines() {
  vi.useFakeTimers();
  vi.spyOn(AbortSignal, "timeout").mockImplementation((milliseconds) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), milliseconds);
    return controller.signal;
  });
}

describe("retained import fixed global admission", () => {
  it("reserves exactly 64 fixed scopes, survives restart and denies the 65th without clock eviction", async () => {
    const f = fixture();
    await Promise.all(
      Array.from({ length: 64 }, async (_, position) => {
        const record = await f.reserve(position + 1);
        expect(record.bytes).toBe(8 * 1024 * 1024);
        expect(record.reservationId).toMatch(/^[0-9a-f-]{36}$/);
        expect(await f.controller().confirm(record, signal())).toBe(true);
      }),
    );
    await expect(f.reserve(65)).rejects.toThrow("retained_admission_capacity");
    f.clock(started + LIMITS.ttlMs + 1);
    await expect(f.reserve(65)).rejects.toThrow("retained_admission_capacity");
    expect(JSON.stringify(f.saved()).length).toBeLessThan(32_768);
    await f.controller().alarm();
    await expect(f.reserve(65)).rejects.toThrow("retained_admission_capacity");
  });

  it("confirms only exact ID, canonical scope, fixed bytes and expiry; reads never extend TTL", async () => {
    const f = fixture();
    const record = await f.reserve();
    const before = f.saved();
    await Promise.all(
      [
        { ...record, scope: scope(2) },
        { ...record, scope: { ...record.scope, chainId: 2 } },
        { ...record, reservationId: crypto.randomUUID() },
        { ...record, bytes: record.bytes - 1 },
        { ...record, expiresAt: expiresAt(started + 1) },
        { ...record, ignored: true },
      ].map(async (invalid) => {
        expect(await f.controller().confirm(invalid, signal())).toBe(false);
      }),
    );
    expect(await f.controller().confirm(record, signal())).toBe(true);
    expect(f.saved()).toEqual(before);
    expect(f.alarm()).toBe(started + LIMITS.ttlMs);
    f.clock(started + LIMITS.ttlMs);
    expect(await f.controller().confirm(record, signal())).toBe(false);
    expect(f.saved()).toEqual(before);
  });

  it("reuses a scope reservation, permits monotonic renewal and refuses client quotas or invalid lifetime", async () => {
    const f = fixture();
    const first = await f.reserve(1, started + 1000);
    expect(await f.reserve(1, started + 500)).toEqual(first);
    const renewed = await f.reserve(1, started + 2000);
    expect(renewed.reservationId).toBe(first.reservationId);
    expect(renewed.expiresAt).toBe(expiresAt(started + 2000));
    expect(await f.controller().confirm(first, signal())).toBe(false);
    expect(await f.controller().confirm(renewed, signal())).toBe(true);
    await Promise.all(
      [started, started - 1, started + LIMITS.ttlMs + 1].map(async (expiry) => {
        await expect(f.reserve(2, expiry)).rejects.toThrow("invalid_retained_reservation_expiry");
      }),
    );
    const result = await f.controller().fetch(
      request("/internal/reservations", {
        scope: scope(2),
        expiresAt: first.expiresAt,
        bytes: 1,
      }),
    );
    expect(result.status).toBe(400);
    const again = await f.reserve();
    expect(again.reservationId).toBe(first.reservationId);
  });

  it("frees capacity only after trusted physical-empty acknowledgment, with at most two cleanups per alarm", async () => {
    const cleanup = vi.fn<RetainedImportCleanup>(async () => true);
    const f = fixture(cleanup);
    const first = await f.reserve(1, started + 1000);
    await f.reserve(2, started + 1000);
    await f.reserve(3, started + 1000);
    f.clock(started + 1000);
    expect(cleanup).not.toHaveBeenCalled();
    expect(await f.controller().confirm(first, signal())).toBe(false);
    await f.controller().alarm();
    expect(cleanup).toHaveBeenCalledTimes(2);
    expect(cleanup.mock.calls[0]?.[0]).toEqual(first);
    expect(f.alarm()).toBe(started + 1001);
    await f.controller().alarm();
    expect(cleanup).toHaveBeenCalledTimes(3);
    expect(f.alarm()).toBeUndefined();
    const replacement = await f.reserve();
    expect(replacement.reservationId).not.toBe(first.reservationId);
  });

  it("retains failed or lost-ack cleanup across restarts and persists bounded backoff", async () => {
    const cleanup = vi
      .fn<RetainedImportCleanup>()
      .mockRejectedValueOnce(new Error("lost acknowledgment"))
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true);
    const f = fixture(cleanup);
    await f.reserve(1, started + 1000);
    f.clock(started + 1000);
    await f.controller().alarm();
    expect(f.alarm()).toBe(started + 61_000);
    await f.controller().alarm();
    expect(cleanup).toHaveBeenCalledTimes(1);
    f.clock(started + 61_000);
    await f.controller().alarm();
    expect(cleanup).toHaveBeenCalledTimes(2);
    expect(f.alarm()).toBe(started + 181_000);
    f.clock(started + 181_000);
    await f.controller().alarm();
    expect(cleanup).toHaveBeenCalledTimes(3);
    expect(f.alarm()).toBeUndefined();
  });

  it("cannot free a reservation renewed while physical cleanup is in flight", async () => {
    let finish: (value: boolean) => void = () => {};
    const held = new Promise<boolean>((resolve) => {
      finish = resolve;
    });
    let notifyStarted = () => {};
    const startedCleanup = new Promise<void>((resolve) => {
      notifyStarted = resolve;
    });
    const f = fixture(async () => {
      notifyStarted();
      return held;
    });
    const old = await f.reserve(1, started + 1000);
    f.clock(started + 1000);
    const alarm = f.controller().alarm();
    await startedCleanup;
    const renewed = await f.reserve(1, started + 10_000);
    finish(true);
    await alarm;
    expect(renewed.reservationId).toBe(old.reservationId);
    expect(await f.controller().confirm(renewed, signal())).toBe(true);
    expect(f.alarm()).toBe(started + 10_000);
  });

  it("bounds a stalled cleanup and ignores late success", async () => {
    fakeDeadlines();
    let finish: (value: boolean) => void = () => {};
    const held = new Promise<boolean>((resolve) => {
      finish = resolve;
    });
    const f = fixture(async () => held);
    await f.reserve(1, started + 1000);
    f.clock(started + 1000);
    const alarm = f.controller().alarm();
    await vi.advanceTimersByTimeAsync(5001);
    await alarm;
    expect(f.alarm()).toBe(started + 61_000);
    const before = f.saved();
    finish(true);
    await Promise.resolve();
    expect(f.saved()).toEqual(before);
  });

  it("caps exponential cleanup retry at one hour without hot polling", async () => {
    const cleanup = vi.fn(async () => false);
    const f = fixture(cleanup);
    await f.reserve(1, started + 1000);
    let time = started + 1000;
    await Array.from({ length: 20 }).reduce<Promise<void>>(async (previous) => {
      await previous;
      f.clock(time);
      await f.controller().alarm();
      const next = f.alarm();
      expect(next).toBeGreaterThanOrEqual(time + 60_000);
      expect(next).toBeLessThanOrEqual(time + 3_600_000);
      time = next ?? time;
    }, Promise.resolve());
    expect(f.alarm()).toBe(time);
    expect(cleanup).toHaveBeenCalledTimes(20);
  });

  it("denies aborted requests, unavailable/corrupt storage and quota bypass shapes", async () => {
    const f = fixture();
    const aborted = new AbortController();
    aborted.abort();
    await expect(
      f
        .controller()
        .reserve({ scope: scope(), expiresAt: expiresAt(started + 1000) }, aborted.signal),
    ).rejects.toThrow();
    expect(await f.controller().confirm({}, signal())).toBe(false);
    expect(f.saved()).toBeUndefined();
    f.corrupt({ schemaVersion: "broken", reservations: [] });
    const response = await f
      .controller()
      .fetch(
        request("/internal/reservations", { scope: scope(), expiresAt: expiresAt(started + 1000) }),
      );
    expect(response.status).toBe(503);
    expect(await f.controller().confirm({}, signal())).toBe(false);
    const unavailable = new RetainedImportAdmissionController({
      atomic: async () => {
        throw new Error("unavailable");
      },
    });
    expect(await unavailable.confirm({}, signal())).toBe(false);
    expect(
      (
        await unavailable.fetch(
          request("/internal/reservations", {
            scope: scope(),
            expiresAt: expiresAt(started + 1000),
          }),
        )
      ).status,
    ).toBe(503);
  });

  it("fences an aborted reservation after an asynchronous storage read", async () => {
    let resume: () => void = () => {};
    let notifyRead: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const readStarted = new Promise<void>((resolve) => {
      notifyRead = resolve;
    });
    const write = vi.fn(async () => {});
    const alarm = vi.fn(async () => {});
    const storage: RetainedImportAdmissionStorage = {
      atomic: (action) =>
        action({
          read: async () => {
            notifyRead();
            await held;
            return undefined;
          },
          write,
          alarm,
        }),
    };
    const controller = new RetainedImportAdmissionController(storage, undefined, () => started);
    const abort = new AbortController();
    const reserved = controller.reserve(
      { scope: scope(), expiresAt: expiresAt(started + 1000) },
      abort.signal,
    );
    const refused = expect(reserved).rejects.toThrow();
    await readStarted;
    abort.abort();
    resume();
    await refused;
    expect(write).not.toHaveBeenCalled();
    expect(alarm).not.toHaveBeenCalled();
  });

  it.each([
    ["write", false],
    ["write", true],
    ["alarm", false],
    ["alarm", true],
  ] as const)("rolls back a cancelled reservation during %s (renewal=%s)", async (phase, renew) => {
    const abort = new AbortController();
    let armed = false;
    const f = fixture(undefined, (completed) => {
      if (armed && completed === phase) abort.abort();
    });
    if (renew) await f.reserve(1, started + 1000);
    const before = f.saved();
    const alarmBefore = f.alarm();
    armed = true;
    const response = await f.controller().fetch(
      new Request(
        request("/internal/reservations", {
          scope: scope(),
          expiresAt: expiresAt(started + LIMITS.ttlMs),
        }),
        { signal: abort.signal },
      ),
    );
    expect(response.status).toBe(408);
    // The HTTP deadline can settle before its transaction; serialize behind it.
    await f.storage.atomic(async () => {});
    expect(f.saved()).toEqual(before);
    expect(f.alarm()).toBe(alarmBefore);
  });

  it("keeps internal HTTP payloads bounded and aborts a stalled body", async () => {
    const f = fixture();
    expect((await f.controller().fetch(new Request("https://admission/reservations"))).status).toBe(
      404,
    );
    const response = await f
      .controller()
      .fetch(
        request("/internal/reservations", { scope: scope(), expiresAt: expiresAt(started + 1000) }),
      );
    expect(response.status).toBe(200);
    const record: unknown = await response.json();
    expect(
      (await f.controller().fetch(request("/internal/reservations/confirm", record))).status,
    ).toBe(200);
    const oversized = request("/internal/reservations", "a".repeat(3000));
    expect((await f.controller().fetch(oversized)).status).toBe(413);
    fakeDeadlines();
    const cancel = vi.fn();
    const stalledInit: RequestInit = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: new ReadableStream<Uint8Array>({ cancel }),
    };
    Reflect.set(stalledInit, "duplex", "half");
    const stalled = new Request("https://admission/internal/reservations", stalledInit);
    const pending = f.controller().fetch(stalled);
    await vi.advanceTimersByTimeAsync(5001);
    expect((await pending).status).toBe(503);
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
