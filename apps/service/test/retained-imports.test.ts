import { describe, expect, it, vi } from "vitest";
import { createProposal, type SafeProposal } from "@safu/core";
import {
  RETAINED_IMPORT_LIMITS as LIMITS,
  retainedCaptureReadSchema,
  retainedTransactionReadSchema,
  type RetainedCaptureStart,
} from "@safu/core/retained-imports";
import { safeImportPageSchema, type SafeImportPage } from "@safu/core/safe-import";
import { numberToHex, zeroAddress, type Hex } from "viem";
import {
  RetainedImportController,
  type RetainedImportArchive,
  type RetainedImportStorage,
} from "../src/retained-imports.js";

const scope = { chainId: 1, safe: "0x1111111111111111111111111111111111111111" } as const;
const other = "0x2222222222222222222222222222222222222222";
const started = Date.parse("2026-10-17T00:00:00Z");
const captures = [
  "00000000-0000-4000-8000-000000000001",
  "00000000-0000-4000-8000-000000000002",
  "00000000-0000-4000-8000-000000000003",
];
function proposal(nonce = 7, data: Hex = "0x"): SafeProposal {
  return createProposal({
    ...scope,
    transaction: {
      to: other,
      value: "1",
      data,
      operation: 0,
      nonce: String(nonce),
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
    },
  });
}
function page(
  kind: "pending" | "history" = "pending",
  offset = 0,
  rows = [proposal()],
  hasMore = false,
): SafeImportPage {
  return safeImportPageSchema.parse({
    schemaVersion: "safu.safe-import.v1",
    ...scope,
    kind,
    offset,
    source: "safe-transaction-service",
    retrievedAt: new Date(started + offset).toISOString(),
    status: "ok",
    coverage: "source-page",
    rows: rows.map((item) => ({
      proposal: item,
      approvalCandidates: [],
      examinedApprovals: 0,
      invalidApprovals: 0,
      unsupportedApprovals: 0,
      source: {
        isExecuted: kind === "history",
        isSuccessful: null,
        transactionHash: null,
        blockNumber: null,
        submissionDate: null,
        executionDate: null,
      },
    })),
    examined: rows.length,
    rejected: 0,
    duplicates: 0,
    nextOffset: hasMore && offset < 18 ? offset + 2 : null,
    hasMore,
  });
}
function request(path: string, body?: unknown, capability?: string, signal?: AbortSignal) {
  return new Request(`https://archive${path}`, {
    method: body === undefined ? "GET" : "POST",
    ...(signal ? { signal } : {}),
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(capability ? { authorization: `Bearer ${capability}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
function fixture() {
  let state: RetainedImportArchive | undefined;
  let now = started;
  let alarmAt: number | undefined;
  const write = vi.fn(async (value: RetainedImportArchive | undefined) => {
    state = structuredClone(value);
  });
  const read = vi.fn(async () => structuredClone(state));
  const fence = vi.fn(async (captureId: string) =>
    structuredClone(state?.captures.find((capture) => capture.captureId === captureId)),
  );
  const values = { read, write };
  let serial = Promise.resolve();
  const storage: RetainedImportStorage = {
    captureFence: fence,
    nextExpiry: async () => {
      const next = Math.min(
        ...(state?.captures.map((capture) => Date.parse(capture.expiresAt)) ?? []),
      );
      return Number.isFinite(next) ? next : undefined;
    },
    ...values,
    atomic: async (action) => {
      const previous = serial;
      let release = () => {};
      serial = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await action(values);
      } finally {
        release();
      }
    },
    alarm: async (at) => {
      alarmAt = at;
    },
  };
  const admission = { confirm: vi.fn(async () => true) };
  const controller = new RetainedImportController(storage, admission, () => now);
  const start = (index = 0): RetainedCaptureStart => {
    const captureId = captures[index];
    if (!captureId) throw new Error("Missing capture ID");
    return {
      scope,
      captureId,
      capability: "00000000-0000-4000-8000-000000000010",
      reservationId: "00000000-0000-4000-8000-000000000020",
      expiresAt: new Date(now + LIMITS.ttlMs).toISOString(),
    };
  };
  const sendPage = (input: RetainedCaptureStart, source: unknown = page(), generation = 0) =>
    controller.fetch(
      request(
        `/internal/captures/${input.captureId}/pages`,
        { generation, page: source },
        input.capability,
      ),
    );
  const readPage = (input: RetainedCaptureStart, kind = "pending", offset = 0) =>
    controller.fetch(
      request(
        `/captures/${input.captureId}?chainId=1&safe=${scope.safe}&kind=${kind}&offset=${offset}`,
      ),
    );
  const hashRead = (input = proposal(), offset = 0) =>
    controller.fetch(
      request(`/transactions/${input.safeTxHash}?chainId=1&safe=${scope.safe}&offset=${offset}`),
    );
  return {
    controller,
    storage,
    admission,
    start,
    sendPage,
    readPage,
    hashRead,
    write,
    read,
    fence,
    state: () => structuredClone(state),
    alarm: () => alarmAt,
    now: (value: number) => {
      now = value;
    },
    begin: (input = start()) => controller.fetch(request("/internal/captures", input)),
  };
}

describe("retained public import archive", () => {
  it.each([
    { cause: "missing", expected: 404 },
    { cause: "capability", expected: 404 },
    { cause: "expiry", expected: 410 },
    { cause: "generation", expected: 409 },
    { cause: "complete", expected: 409 },
    { cause: "cancelled", expected: 409 },
  ])(
    "refuses a known $cause fence before hashing or loading payloads",
    async ({ cause, expected }) => {
      const f = fixture(),
        input = f.start();
      await f.begin(input);
      const capture = f.state()?.captures[0];
      if (!capture) throw new Error("Missing fence fixture");
      f.fence.mockResolvedValueOnce(
        cause === "missing"
          ? undefined
          : {
              ...capture,
              capability:
                cause === "capability"
                  ? "00000000-0000-4000-8000-000000000099"
                  : capture.capability,
              expiresAt: ["capability", "expiry"].includes(cause)
                ? new Date(started).toISOString()
                : capture.expiresAt,
              generation: ["capability", "expiry", "generation"].includes(cause) ? 1 : 0,
              state:
                cause === "complete"
                  ? "complete"
                  : cause === "generation"
                    ? "partial"
                    : "cancelled",
            },
      );
      f.fence.mockClear();
      f.read.mockClear();
      f.write.mockClear();
      // Structurally valid but invalid canonical hash: an early fence refusal
      // must take precedence over the later full proposal hash check.
      const source = page();
      const row = source.rows[0];
      if (!row) throw new Error("Missing hash fixture");
      row.proposal.transaction.value = "2";
      const digest = vi.spyOn(crypto.subtle, "digest");
      try {
        expect((await f.sendPage(input, source)).status).toBe(expected);
        expect(f.fence).toHaveBeenCalledExactlyOnceWith(input.captureId);
        expect(f.read).not.toHaveBeenCalled();
        expect(f.write).not.toHaveBeenCalled();
        expect(digest).not.toHaveBeenCalled();
      } finally {
        digest.mockRestore();
      }
    },
  );

  it("preserves malformed-envelope precedence and validates the full hash after a valid fence", async () => {
    const f = fixture(),
      input = f.start();
    await f.begin(input);
    f.fence.mockClear();
    f.read.mockClear();
    f.write.mockClear();
    expect((await f.sendPage(input, { malformed: true }, 1)).status).toBe(400);
    expect(f.fence).not.toHaveBeenCalled();
    const source = page(),
      row = source.rows[0];
    if (!row) throw new Error("Missing fresh hash fixture");
    row.proposal.transaction.value = "2";
    expect((await f.sendPage(input, source)).status).toBe(400);
    expect(f.fence).toHaveBeenCalledExactlyOnceWith(input.captureId);
    expect(f.read).not.toHaveBeenCalled();
    expect(f.write).not.toHaveBeenCalled();
    expect(f.state()?.proposals).toEqual([]);
  });

  it("stops an aborted append after a held metadata preflight", async () => {
    const f = fixture(),
      input = f.start();
    await f.begin(input);
    const capture = f.state()?.captures[0];
    let markReading = () => {},
      releaseRead = () => {};
    const reading = new Promise<void>((resolve) => {
      markReading = resolve;
    });
    const held = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    f.fence.mockImplementationOnce(async () => {
      markReading();
      await held;
      return capture;
    });
    f.read.mockClear();
    f.write.mockClear();
    const control = new AbortController(),
      digest = vi.spyOn(crypto.subtle, "digest");
    try {
      const pending = f.controller.fetch(
        request(
          `/internal/captures/${input.captureId}/pages`,
          { generation: 0, page: page() },
          input.capability,
          control.signal,
        ),
      );
      await reading;
      control.abort();
      releaseRead();
      expect((await pending).ok).toBe(false);
      expect(digest).not.toHaveBeenCalled();
      expect(f.read).not.toHaveBeenCalled();
      expect(f.write).not.toHaveBeenCalled();
    } finally {
      releaseRead();
      digest.mockRestore();
    }
  });

  it("deduplicates canonical proposals across immutable source captures and survives a controller restart", async () => {
    const f = fixture(),
      first = f.start(),
      second = f.start(1);
    expect((await f.begin(first)).status).toBe(201);
    expect((await f.sendPage(first)).status).toBe(200);
    expect((await f.begin(second)).status).toBe(201);
    const historical = page("history");
    expect((await f.sendPage(second, historical)).status).toBe(200);
    expect(f.state()?.proposals).toEqual([proposal()]);
    expect(f.state()?.captures.map((capture) => capture.pages[0]?.page.rows[0]?.proposal)).toEqual([
      proposal().safeTxHash,
      proposal().safeTxHash,
    ]);
    const restarted = new RetainedImportController(f.storage, f.admission, () => started + 1000);
    const restored = retainedTransactionReadSchema.parse(
      await (
        await restarted.fetch(
          request(`/transactions/${proposal().safeTxHash}?chainId=1&safe=${scope.safe}`),
        )
      ).json(),
    );
    expect(restored.proposal).toEqual(proposal());
    expect(restored.observations.map((observation) => observation.kind)).toEqual([
      "pending",
      "history",
    ]);
    expect(
      retainedCaptureReadSchema.parse(await (await f.readPage(second, "history")).json()).page,
    ).toEqual(historical);
    const publicText = JSON.stringify(restored);
    expect(publicText).not.toContain(first.capability);
    expect(publicText).not.toContain(first.reservationId);
    expect(f.admission.confirm).toHaveBeenCalledWith(
      {
        scope,
        reservationId: first.reservationId,
        expiresAt: first.expiresAt,
        bytes: LIMITS.storedBytes,
      },
      expect.any(AbortSignal),
    );
  });

  it("replays identical pages without writes, refuses replacements and preserves capture-local cursors", async () => {
    const f = fixture(),
      first = f.start(),
      second = f.start(1);
    await f.begin(first);
    const firstPage = page("pending", 0, [proposal(7), proposal(8)], true);
    expect((await f.sendPage(first, firstPage)).status).toBe(200);
    const writes = f.write.mock.calls.length;
    expect((await f.sendPage(first, firstPage)).status).toBe(200);
    expect(f.write).toHaveBeenCalledTimes(writes);
    expect(
      (await f.sendPage(first, { ...firstPage, retrievedAt: new Date(started + 1).toISOString() }))
        .status,
    ).toBe(409);
    await f.begin(second);
    expect((await f.sendPage(second, page("pending", 2))).status).toBe(409);
    expect((await f.readPage(second)).status).toBe(404);
    expect((await f.sendPage(first, page("pending", 2))).status).toBe(200);
    expect(retainedCaptureReadSchema.parse(await (await f.readPage(first)).json()).page).toEqual(
      firstPage,
    );
  });

  it("paginates source observations without combining their captures", async () => {
    const f = fixture(),
      first = f.start(),
      second = f.start(1);
    await f.begin(first);
    await f.sendPage(first, page("pending", 0, [proposal(7), proposal(8)], true));
    await f.sendPage(first, page("pending", 2, [proposal(7)]));
    await f.begin(second);
    await f.sendPage(second, page("history"));
    const firstRead = retainedTransactionReadSchema.parse(await (await f.hashRead()).json());
    expect(firstRead.offset).toBe(0);
    expect(firstRead.nextOffset).toBe(2);
    expect(firstRead.observations.map((entry) => [entry.captureId, entry.offset])).toEqual([
      [first.captureId, 0],
      [first.captureId, 2],
    ]);
    const nextRead = retainedTransactionReadSchema.parse(
      await (await f.hashRead(proposal(), 2)).json(),
    );
    expect(nextRead.nextOffset).toBeNull();
    expect(nextRead.observations.map((entry) => entry.captureId)).toEqual([second.captureId]);
    expect((await f.hashRead(proposal(), 4)).status).toBe(404);
  });

  it("rejects oversized and invalid UTF8 bodies without touching retained state", async () => {
    const f = fixture(),
      capture = f.start();
    await f.begin(capture);
    const before = f.state();
    const path = `https://archive/internal/captures/${capture.captureId}/pages`;
    expect(
      (
        await f.controller.fetch(
          new Request(path, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "content-length": String(LIMITS.requestBytes + 1),
            },
            body: "{}",
          }),
        )
      ).status,
    ).toBe(413);
    expect(
      (
        await f.controller.fetch(
          new Request(path, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: "x".repeat(LIMITS.requestBytes + 1),
          }),
        )
      ).status,
    ).toBe(413);
    expect(
      (
        await f.controller.fetch(
          new Request(path, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: new Uint8Array([255]),
          }),
        )
      ).status,
    ).toBe(400);
    expect(f.state()).toEqual(before);
  });

  it("fences writes after cancellation and seal while retaining already committed public observations", async () => {
    const f = fixture(),
      first = f.start(),
      second = f.start(1);
    await f.begin(first);
    await f.sendPage(first, page("pending", 0, [proposal(), proposal(8)], true));
    const cancelled = await f.controller.fetch(
      request(`/internal/captures/${first.captureId}/cancel`, { generation: 0 }, first.capability),
    );
    expect(retainedCaptureReadSchema.parse(await cancelled.json()).capture).toMatchObject({
      generation: 1,
      state: "cancelled",
    });
    expect((await f.sendPage(first, page("history"))).status).toBe(409);
    const cancelledTransaction = await f.hashRead();
    expect(cancelledTransaction.status).toBe(200);
    const cancelledEvidence = retainedTransactionReadSchema.parse(
      await cancelledTransaction.json(),
    );
    expect(cancelledEvidence.observations[0]).toMatchObject({
      captureState: "cancelled",
      hasMore: true,
    });
    await f.begin(second);
    await f.sendPage(second, page("pending", 0, [proposal(), proposal(8)], true));
    expect(
      (
        await f.controller.fetch(
          request(
            `/internal/captures/${second.captureId}/seal`,
            { generation: 0 },
            second.capability,
          ),
        )
      ).status,
    ).toBe(200);
    expect((await f.sendPage(second, page("history"), 1)).status).toBe(409);
    expect((await f.readPage(second)).status).toBe(200);
    const completeTransaction = await f.hashRead();
    expect(completeTransaction.status).toBe(200);
    const completeEvidence = retainedTransactionReadSchema.parse(await completeTransaction.json());
    expect(completeEvidence.observations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          captureId: second.captureId,
          captureState: "complete",
          hasMore: true,
        }),
      ]),
    );
  });

  it.each(["seal", "cancel"])(
    "does not commit an aborted %s after a held storage read",
    async (operation) => {
      const f = fixture(),
        capture = f.start();
      await f.begin(capture);
      await f.sendPage(capture, page("pending", 0, [proposal(7), proposal(8)], true));
      const before = f.state(),
        writes = f.write.mock.calls.length;
      let markReading = () => {},
        releaseRead = () => {};
      const reading = new Promise<void>((resolve) => {
        markReading = resolve;
      });
      const held = new Promise<void>((resolve) => {
        releaseRead = resolve;
      });
      const atomic = vi.spyOn(f.storage, "atomic").mockImplementationOnce(async (action) =>
        action({
          read: async () => {
            markReading();
            await held;
            return f.storage.read();
          },
          write: f.write,
        }),
      );
      const control = new AbortController();
      const pending = f.controller.fetch(
        request(
          `/internal/captures/${capture.captureId}/${operation}`,
          { generation: 0 },
          capture.capability,
          control.signal,
        ),
      );
      await reading;
      control.abort();
      releaseRead();
      const result = await pending;
      atomic.mockRestore();
      expect(result.ok).toBe(false);
      expect(f.write).toHaveBeenCalledTimes(writes);
      expect(f.state()).toEqual(before);
      expect((await f.hashRead()).status).toBe(200);
      expect((await f.sendPage(capture, page("pending", 2, [proposal(9)]))).status).toBe(200);
    },
  );

  it.each(["abort", "seal", "cancel", "expiry"])(
    "rechecks %s after a held native page digest before committing",
    async (operation) => {
      const f = fixture(),
        capture = f.start();
      await f.begin(capture);
      const digest = crypto.subtle.digest.bind(crypto.subtle);
      let markDigest = () => {},
        releaseDigest = () => {};
      const digesting = new Promise<void>((resolve) => {
        markDigest = resolve;
      });
      const held = new Promise<void>((resolve) => {
        releaseDigest = resolve;
      });
      const nativeDigest = vi
        .spyOn(crypto.subtle, "digest")
        .mockImplementationOnce(async (algorithm, data) => {
          markDigest();
          await held;
          return digest(algorithm, data);
        });
      try {
        const control = new AbortController();
        const pending = f.controller.fetch(
          request(
            `/internal/captures/${capture.captureId}/pages`,
            { generation: 0, page: page() },
            capture.capability,
            control.signal,
          ),
        );
        await digesting;
        expect(f.fence).toHaveBeenCalledExactlyOnceWith(capture.captureId);
        if (operation === "abort") control.abort();
        else if (operation === "expiry") f.now(Date.parse(capture.expiresAt));
        else
          expect(
            (
              await f.controller.fetch(
                request(
                  `/internal/captures/${capture.captureId}/${operation}`,
                  { generation: 0 },
                  capture.capability,
                ),
              )
            ).status,
          ).toBe(200);
        const before = f.state(),
          writes = f.write.mock.calls.length;
        releaseDigest();
        const result = await pending;
        if (operation === "abort") expect(result.ok).toBe(false);
        else expect(result.status).toBe(operation === "expiry" ? 410 : 409);
        expect(f.write).toHaveBeenCalledTimes(writes);
        expect(f.state()).toEqual(before);
        expect(f.state()?.proposals).toEqual([]);
      } finally {
        releaseDigest();
        nativeDigest.mockRestore();
      }
    },
  );

  it.each(["digest", "storage"])("preserves retained state after a %s failure", async (failure) => {
    const f = fixture(),
      capture = f.start();
    await f.begin(capture);
    const before = f.state(),
      writes = f.write.mock.calls.length;
    const nativeDigest =
      failure === "digest"
        ? vi.spyOn(crypto.subtle, "digest").mockRejectedValueOnce(new Error("Native digest failed"))
        : undefined;
    if (failure === "storage") f.write.mockRejectedValueOnce(new Error("Storage write failed"));
    try {
      expect((await f.sendPage(capture)).status).toBe(503);
      expect(f.state()).toEqual(before);
      expect(f.write).toHaveBeenCalledTimes(writes + (failure === "storage" ? 1 : 0));
    } finally {
      nativeDigest?.mockRestore();
    }
    expect((await f.sendPage(capture)).status).toBe(200);
  });

  it("does not extend retention through reads or duplicate starts and cleans expired references", async () => {
    const f = fixture(),
      first = f.start();
    await f.begin(first);
    await f.sendPage(first);
    const before = f.state(),
      writes = f.write.mock.calls.length,
      alarmAt = f.alarm();
    f.now(started + LIMITS.ttlMs - 1);
    expect((await f.hashRead()).status).toBe(200);
    expect(f.state()).toEqual(before);
    expect(f.write).toHaveBeenCalledTimes(writes);
    expect(f.alarm()).toBe(alarmAt);
    expect((await f.begin(first)).status).toBe(201);
    expect(f.state()?.captures[0]?.expiresAt).toBe(first.expiresAt);
    f.now(started + LIMITS.ttlMs);
    expect((await f.hashRead()).status).toBe(410);
    expect((await f.sendPage(first, page("history"))).status).toBe(410);
    await f.controller.alarm();
    expect(f.state()).toBeUndefined();
    expect(f.alarm()).toBeUndefined();
  });

  it("cleans an expired matching reservation with one atomic evidence read", async () => {
    const f = fixture(),
      first = f.start();
    await f.begin(first);
    await f.sendPage(first);
    await f.begin(f.start(1));
    f.now(Date.parse(first.expiresAt));
    f.read.mockClear();
    const writes = f.write.mock.calls.length;
    expect(await f.controller.cleanupReservation(first, new AbortController().signal)).toBe(true);
    expect(f.read).toHaveBeenCalledTimes(1);
    expect(f.write).toHaveBeenCalledTimes(writes + 1);
    expect(f.state()).toBeUndefined();
    expect(f.alarm()).toBeUndefined();
  });

  it.each(["unexpired", "scope", "reservation", "later-capture"] as const)(
    "preserves evidence when reservation cleanup refuses %s",
    async (reason) => {
      const f = fixture(),
        first = f.start();
      await f.begin(first);
      await f.sendPage(first);
      const reservation = { ...first };
      if (reason === "later-capture") {
        f.now(started + 1000);
        await f.begin(f.start(1));
      }
      if (reason !== "unexpired") f.now(Date.parse(first.expiresAt));
      if (reason === "scope") reservation.scope = { ...scope, chainId: 2 };
      if (reason === "reservation")
        reservation.reservationId = "00000000-0000-4000-8000-000000000099";
      const before = f.state(),
        writes = f.write.mock.calls.length,
        alarmAt = f.alarm();
      expect(await f.controller.cleanupReservation(reservation, new AbortController().signal)).toBe(
        false,
      );
      expect(f.state()).toEqual(before);
      expect(f.write).toHaveBeenCalledTimes(writes);
      expect(f.alarm()).toBe(alarmAt);
    },
  );

  it("does not clean a reservation cancelled while its evidence read is held", async () => {
    const f = fixture(),
      first = f.start(),
      control = new AbortController();
    await f.begin(first);
    await f.sendPage(first);
    f.now(Date.parse(first.expiresAt));
    const before = f.state(),
      writes = f.write.mock.calls.length;
    f.read.mockImplementationOnce(async () => {
      control.abort(new Error("cleanup cancelled"));
      return before;
    });
    await expect(f.controller.cleanupReservation(first, control.signal)).rejects.toThrow(
      "cleanup cancelled",
    );
    expect(f.state()).toEqual(before);
    expect(f.write).toHaveBeenCalledTimes(writes);
  });

  it("leaves physical orphan checks to the object when no logical archive exists", async () => {
    const f = fixture(),
      first = f.start();
    f.now(Date.parse(first.expiresAt));
    expect(await f.controller.cleanupReservation(first, new AbortController().signal)).toBe(true);
    expect(f.write).not.toHaveBeenCalled();
  });

  it("rejects a third live capture without evicting earlier evidence", async () => {
    const f = fixture();
    await f.begin(f.start());
    await f.sendPage(f.start());
    await f.begin(f.start(1));
    const before = f.state();
    expect((await f.begin(f.start(2))).status).toBe(409);
    expect(f.state()).toEqual(before);
    expect((await f.hashRead()).status).toBe(200);
  });

  it("caps capture bytes atomically without discarding preceding pages", async () => {
    const f = fixture(),
      capture = f.start();
    await f.begin(capture);
    const data: Hex = `0x${"ab".repeat(120_000)}`;
    await [0, 2, 4, 6].reduce<Promise<void>>(async (previous, offset) => {
      await previous;
      const result = await f.sendPage(
        capture,
        page("pending", offset, [proposal(offset + 1, data), proposal(offset + 2, data)], true),
      );
      expect(result.status).toBe(200);
    }, Promise.resolve());
    const before = f.state();
    expect(
      (await f.sendPage(capture, page("pending", 8, [proposal(9, data), proposal(10, data)], true)))
        .status,
    ).toBe(413);
    expect(f.state()).toEqual(before);
    expect(f.state()?.captures[0]?.bytes).toBeLessThanOrEqual(LIMITS.captureBytes);
    expect(new TextEncoder().encode(JSON.stringify(f.state())).byteLength).toBeLessThan(
      LIMITS.storedBytes,
    );
    expect((await f.readPage(capture)).status).toBe(200);
  });

  it("refuses wrong capabilities, scope mismatches, forged hashes and workspace payloads", async () => {
    const f = fixture(),
      capture = f.start();
    await f.begin(capture);
    const before = f.state();
    expect(
      (
        await f.controller.fetch(
          request(
            `/internal/captures/${capture.captureId}/pages`,
            { generation: 0, page: page() },
            crypto.randomUUID(),
          ),
        )
      ).status,
    ).toBe(404);
    const forged = page();
    const candidate = forged.rows[0];
    if (!candidate) throw new Error("Missing row");
    candidate.proposal.safeTxHash = numberToHex(2, { size: 32 });
    expect((await f.sendPage(capture, forged)).status).toBe(400);
    expect((await f.begin({ ...capture, scope: { chainId: 10, safe: scope.safe } })).status).toBe(
      409,
    );
    expect(
      (await f.controller.fetch(request("/internal/captures", { ...capture, alias: "Private" })))
        .status,
    ).toBe(400);
    expect((await f.sendPage(capture, { ...page(), providerUrl: "secret" })).status).toBe(400);
    expect(f.state()).toEqual(before);
  });

  it("requires fixed global admission and rejects invalid lifetimes without admitting storage", async () => {
    const f = fixture(),
      capture = f.start();
    const denied = new RetainedImportController(f.storage, undefined, () => started);
    expect((await denied.fetch(request("/internal/captures", capture))).status).toBe(429);
    expect(f.state()).toBeUndefined();
    expect(
      (await f.begin({ ...capture, expiresAt: new Date(started + LIMITS.ttlMs + 1).toISOString() }))
        .status,
    ).toBe(400);
    expect((await f.begin({ ...capture, expiresAt: new Date(started).toISOString() })).status).toBe(
      400,
    );
    expect(f.admission.confirm).not.toHaveBeenCalled();
  });

  it("discards a late held page after cancellation", async () => {
    const f = fixture(),
      capture = f.start();
    await f.begin(capture);
    let complete: ((body: Uint8Array) => void) | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        complete = (chunk) => {
          controller.enqueue(chunk);
          controller.close();
        };
      },
    });
    const init = {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${capture.capability}`,
      },
      body,
      duplex: "half",
    };
    const pending = f.controller.fetch(
      new Request(`https://archive/internal/captures/${capture.captureId}/pages`, init),
    );
    expect(
      (
        await f.controller.fetch(
          request(
            `/internal/captures/${capture.captureId}/cancel`,
            { generation: 0 },
            capture.capability,
          ),
        )
      ).status,
    ).toBe(200);
    if (!complete) throw new Error("Missing body controller");
    complete(new TextEncoder().encode(JSON.stringify({ generation: 0, page: page() })));
    expect((await pending).status).toBe(409);
    expect(f.state()?.proposals).toEqual([]);
  });

  it("stops a reservation confirmation at its deadline even if the dependency ignores cancellation", async () => {
    vi.useFakeTimers();
    try {
      const f = fixture(),
        capture = f.start();
      let finish: ((value: boolean) => void) | undefined;
      const admission = {
        confirm: vi.fn(
          () =>
            new Promise<boolean>((resolve) => {
              finish = resolve;
            }),
        ),
      };
      const deadline = new AbortController();
      vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
      const controller = new RetainedImportController(f.storage, admission, () => started);
      const waiting = controller.fetch(request("/internal/captures", capture));
      await vi.waitFor(() => expect(admission.confirm).toHaveBeenCalledTimes(1));
      deadline.abort(new Error("deadline"));
      expect((await waiting).status).toBe(408);
      finish?.(true);
      await Promise.resolve();
      expect(f.state()).toBeUndefined();
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });

  it.each([
    "offset=1e0",
    "offset=0x0",
    "offset=-1",
    "offset=2&offset=0",
    "offset=0&provider=https://secret",
  ])("rejects noncanonical queries %s", async (extra) => {
    const f = fixture(),
      capture = f.start();
    await f.begin(capture);
    await f.sendPage(capture);
    const writes = f.write.mock.calls.length;
    expect(
      (
        await f.controller.fetch(
          request(`/transactions/${proposal().safeTxHash}?chainId=1&safe=${scope.safe}&${extra}`),
        )
      ).status,
    ).toBe(400);
    expect(f.write).toHaveBeenCalledTimes(writes);
  });
});
