import { describe, expect, it, vi, afterEach } from "vitest";
import { createProposal } from "@safu/core";
import {
  importJobHandleSchema,
  importJobPageResponseSchema,
  importJobTransferResponseSchema,
} from "@safu/core/import-job";
import { retainedCaptureReadSchema, RETAINED_IMPORT_LIMITS } from "@safu/core/retained-imports";
import { zeroAddress } from "viem";
vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    fetch() {
      throw new Error("Use actual workerd for Durable Object adapter checks");
    }
  },
}));
import {
  ImportJobController,
  type ImportJobRecord,
  type ImportJobStorage,
} from "../src/import-job.js";
import {
  RetainedImportController,
  type RetainedImportArchive,
  type RetainedImportStorage,
} from "../src/retained-imports.js";
import {
  retainedImportTransport,
  newRetainedImportCursor,
  type RetainedImportTransport,
} from "../src/retained-import-client.js";

const started = Date.parse("2026-10-17T00:00:00Z");
const scope = { chainId: 1, safe: "0x1111111111111111111111111111111111111111" } as const;
const capability = "00000000-0000-4000-8000-000000000010";
const reservationId = "00000000-0000-4000-8000-000000000020";
const proposal = createProposal({
  ...scope,
  transaction: {
    to: zeroAddress,
    value: "1",
    data: "0x",
    operation: 0,
    nonce: "7",
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
  },
});
function held<T>() {
  let finish: (value: T) => void = () => {};
  const promise = new Promise<T>((resolve) => {
    finish = resolve;
  });
  return { promise, finish };
}
function fixture(enabled = true) {
  let now = started;
  let job: ImportJobRecord | undefined;
  let archived: RetainedImportArchive | undefined;
  let alarmAt = now;
  const tasks: Promise<void>[] = [];
  const waitUntil = (task: Promise<void>) => {
    tasks.push(task);
  };
  let gate = Promise.resolve();
  const values = {
    read: async () => structuredClone(job),
    write: async (value: ImportJobRecord) => {
      job = structuredClone(value);
    },
  };
  const storage: ImportJobStorage = {
    ...values,
    atomic: async (action) => {
      const previous = gate;
      const release = held<void>();
      gate = release.promise;
      await previous;
      try {
        return await action(values);
      } finally {
        release.finish();
      }
    },
    alarm: async (at) => {
      alarmAt = at;
    },
    clear: async () => {
      job = undefined;
    },
  };
  const archiveValues = {
    read: async () => structuredClone(archived),
    write: async (value: RetainedImportArchive | undefined) => {
      archived = structuredClone(value);
    },
  };
  const archiveStorage: RetainedImportStorage = {
    captureFence: async (captureId) =>
      structuredClone(archived?.captures.find((capture) => capture.captureId === captureId)),
    nextExpiry: async () => {
      const next = Math.min(
        ...(archived?.captures.map((capture) => Date.parse(capture.expiresAt)) ?? []),
      );
      return Number.isFinite(next) ? next : undefined;
    },
    ...archiveValues,
    atomic: (action) => action(archiveValues),
    alarm: async () => {},
  };
  const archive = new RetainedImportController(
    archiveStorage,
    { confirm: async () => true },
    () => now,
  );
  const send = async (path: string, input: unknown, signal: AbortSignal, token?: string) => {
    const response = await archive.fetch(
      new Request(`https://archive${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(input),
        signal,
      }),
    );
    if (!response.ok) throw new Error(`Archive refusal ${response.status}`);
    return retainedCaptureReadSchema.parse(await response.json());
  };
  const transport = {
    reserve: vi.fn<RetainedImportTransport["reserve"]>(async (requestedScope, expiresAt) => {
      expect(job?.pages.length).toBeGreaterThan(0);
      expect(job?.explanations[0]?.explanation).toBeDefined();
      return {
        scope: requestedScope,
        expiresAt,
        reservationId,
        bytes: RETAINED_IMPORT_LIMITS.storedBytes,
      };
    }),
    begin: vi.fn<RetainedImportTransport["begin"]>((input, signal) =>
      send("/internal/captures", input, signal),
    ),
    page: vi.fn<RetainedImportTransport["page"]>((_scope, cursor, page, signal) => {
      expect(
        job?.pages.some((saved) => saved.kind === page.kind && saved.offset === page.offset),
      ).toBe(true);
      return send(
        `/internal/captures/${cursor.captureId}/pages`,
        { generation: cursor.generation, page },
        signal,
        cursor.capability,
      );
    }),
    finish: vi.fn<RetainedImportTransport["finish"]>((_scope, cursor, cancel, signal) =>
      send(
        `/internal/captures/${cursor.captureId}/${cancel ? "cancel" : "seal"}`,
        { generation: cursor.generation },
        signal,
        cursor.capability,
      ),
    ),
  };
  const fetcher = vi.fn<typeof fetch>(async (input) =>
    Response.json({
      count: 1,
      next: null,
      results: [
        {
          safe: scope.safe,
          ...proposal.transaction,
          safeTxHash: proposal.safeTxHash,
          confirmations: [],
          isExecuted: new URL(String(input)).searchParams.get("executed") === "true",
          isSuccessful: null,
          transactionHash: null,
          blockNumber: null,
          submissionDate: null,
          executionDate: null,
        },
      ],
    }),
  );
  const admission = {
    register: async () => true,
    source: async () => now,
    release: async () => {},
  };
  const make = () =>
    new ImportJobController(storage, {}, fetcher, () => now, admission, "0".repeat(64), {
      waitUntil,
      ...(enabled ? { retentionTransport: transport } : {}),
    });
  let controller = make();
  const start = (purpose?: ImportJobRecord["purpose"]) =>
    controller.fetch(
      new Request("https://job/start", {
        method: "POST",
        body: JSON.stringify({ scope, capability, prefix: "eth", ...(purpose ? { purpose } : {}) }),
      }),
    );
  const page = () =>
    controller.fetch(
      new Request("https://job/pages?kind=pending&offset=0", {
        headers: { authorization: `Bearer ${capability}` },
      }),
    );
  const cancel = () =>
    controller.fetch(
      new Request("https://job/", {
        method: "DELETE",
        headers: { authorization: `Bearer ${capability}` },
      }),
    );
  async function flush(remaining = 25): Promise<void> {
    if (!tasks.length) return;
    expect(remaining).toBeGreaterThan(0);
    await Promise.all(tasks.splice(0));
    return flush(remaining - 1);
  }
  return {
    get controller() {
      return controller;
    },
    make,
    newJob: async () => {
      await storage.clear();
      controller = make();
    },
    storage,
    transport,
    archive: () => archived,
    job: () => job,
    fetcher,
    start,
    page,
    cancel,
    flush,
    tasks,
    alarm: () => alarmAt,
    next: () => {
      now = alarmAt;
    },
    now: (time: number) => {
      now = time;
    },
  };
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

function namespace(
  handler: (request: Request) => Promise<Response>,
  names: string[],
): DurableObjectNamespace {
  const id = (name: string): DurableObjectId => ({
    name,
    toString: () => name,
    equals: (other) => other.toString() === name,
  });
  const stub = (objectId: DurableObjectId): DurableObjectStub => ({
    id: objectId,
    fetch: (input, init) => handler(new Request(input, init)),
    connect() {
      throw new Error("No sockets in the synthetic binding fixture");
    },
  });
  const binding: DurableObjectNamespace = {
    newUniqueId: () => id(crypto.randomUUID()),
    idFromName: id,
    idFromString: id,
    get: stub,
    getByName: (name) => {
      names.push(name);
      return stub(id(name));
    },
    jurisdiction: () => binding,
  };
  return binding;
}

describe("trusted retained import transport", () => {
  it("uses deterministic binding names and keeps private capture capability in internal writes", async () => {
    const names: string[] = [];
    const requests: Request[] = [];
    const cursor = { ...newRetainedImportCursor(started), reservationId };
    const descriptor = {
      schemaVersion: "safu.retained-capture.v1",
      scope,
      capture: {
        captureId: cursor.captureId,
        startedAt: new Date(started).toISOString(),
        expiresAt: cursor.expiresAt,
        generation: 0,
        state: "partial",
        pages: [],
      },
    };
    const archives = namespace(async (request) => {
      requests.push(request);
      return Response.json(descriptor);
    }, names);
    const admissions = namespace(
      async () =>
        Response.json({
          scope,
          reservationId,
          expiresAt: cursor.expiresAt,
          bytes: RETAINED_IMPORT_LIMITS.storedBytes,
        }),
      names,
    );
    expect(retainedImportTransport({ SAFE_IMPORT_ARCHIVES: archives })).toBeUndefined();
    const transport = retainedImportTransport({
      SAFE_IMPORT_ARCHIVES: archives,
      SAFE_IMPORT_ARCHIVE_ADMISSION: admissions,
    });
    if (!transport) throw new Error("Missing transport");
    expect(
      await transport.reserve(scope, cursor.expiresAt, new AbortController().signal),
    ).toMatchObject({ scope, reservationId });
    await transport.begin(
      {
        scope,
        reservationId,
        captureId: cursor.captureId,
        capability: cursor.capability,
        expiresAt: cursor.expiresAt,
      },
      new AbortController().signal,
    );
    await transport.finish(scope, cursor, true, new AbortController().signal);
    expect(names).toEqual([
      "retained-import-admission-v1",
      `retained-imports-v1:1:${scope.safe}`,
      `retained-imports-v1:1:${scope.safe}`,
    ]);
    expect(new URL(requests[0]?.url ?? "").pathname).toBe("/internal/captures");
    expect(await requests[0]?.json()).toMatchObject({
      capability: cursor.capability,
      reservationId,
    });
    expect(requests[1]?.headers.get("authorization")).toBe(`Bearer ${cursor.capability}`);
    expect(await requests[1]?.json()).toEqual({ generation: 0 });
  });

  it("refuses oversized streamed internal responses and cancels their body", async () => {
    const cancelled = vi.fn();
    const names: string[] = [];
    const archives = namespace(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array(8193));
            },
            cancel: cancelled,
          }),
        ),
      names,
    );
    const transport = retainedImportTransport({
      SAFE_IMPORT_ARCHIVES: archives,
      SAFE_IMPORT_ARCHIVE_ADMISSION: archives,
    });
    if (!transport) throw new Error("Missing transport");
    const cursor = newRetainedImportCursor(started);
    await expect(
      transport.begin(
        {
          scope,
          captureId: cursor.captureId,
          capability: cursor.capability,
          expiresAt: cursor.expiresAt,
          reservationId,
        },
        new AbortController().signal,
      ),
    ).rejects.toThrow("response limit");
    expect(cancelled).toHaveBeenCalledTimes(1);
  });

  it("aborts a stalled internal response stream without leaving queued work", async () => {
    const cancelled = vi.fn();
    const stream = new ReadableStream<Uint8Array>({ cancel: cancelled });
    const archives = namespace(async () => new Response(stream), []);
    const transport = retainedImportTransport({
      SAFE_IMPORT_ARCHIVES: archives,
      SAFE_IMPORT_ARCHIVE_ADMISSION: archives,
    });
    if (!transport) throw new Error("Missing transport");
    const cursor = newRetainedImportCursor(started);
    const controller = new AbortController();
    const pending = transport.begin(
      {
        scope,
        captureId: cursor.captureId,
        capability: cursor.capability,
        expiresAt: cursor.expiresAt,
        reservationId,
      },
      controller.signal,
    );
    const refused = expect(pending).rejects.toThrow();
    await vi.waitFor(() => expect(stream.locked).toBe(true));
    controller.abort();
    await refused;
    await vi.waitFor(() => expect(cancelled).toHaveBeenCalledTimes(1));
  });
});

describe("optional source-job retention ingress", () => {
  it("keeps both full-import capture slots available across automatic pending refreshes", async () => {
    const f = fixture();
    const completeFullImport = async () => {
      expect((await f.start()).status).toBe(200);
      await f.controller.alarm();
      await f.flush();
      f.next();
      await f.controller.alarm();
      await f.flush();
      expect(f.job()?.state).toBe("complete");
      expect(f.job()?.pages).toHaveLength(2);
    };
    await completeFullImport();
    expect(f.job()?.retention?.state).toBe("complete");
    const first = structuredClone(f.archive()?.captures[0]);
    expect(first?.pages).toHaveLength(2);
    expect((await f.cancel()).status).toBe(204);
    await f.flush();
    const completeRefresh = async (index: number): Promise<void> => {
      if (index > 3) return;
      await f.newJob();
      f.now(started + index * 15 * 60_000);
      expect((await f.start("visible-pending-refresh")).status).toBe(200);
      await f.controller.alarm();
      await f.flush();
      expect(f.job()?.state).toBe("complete");
      expect(f.job()?.pages).toHaveLength(1);
      expect((await f.cancel()).status).toBe(204);
      await f.flush();
      await completeRefresh(index + 1);
    };
    await completeRefresh(1);
    await f.newJob();
    await completeFullImport();
    expect(f.job()?.retention?.state).toBe("complete");
    expect(f.archive()?.captures).toHaveLength(2);
    expect(f.archive()?.captures[0]).toEqual(first);
    expect(f.archive()?.captures[1]?.pages).toHaveLength(2);
    expect(f.transport.reserve).toHaveBeenCalledTimes(2);
    expect((await f.cancel()).status).toBe(204);
    await f.flush();
    await f.newJob();
    await completeFullImport();
    expect(f.job()?.retention?.state).toBe("disabled");
    expect(f.archive()?.captures).toHaveLength(2);
    expect(f.archive()?.captures[0]).toEqual(first);
    expect(f.transport.reserve).toHaveBeenCalledTimes(3);
    expect(f.fetcher).toHaveBeenCalledTimes(9);
  });

  it("skips absent bindings and keeps the strict V1 source API unchanged", async () => {
    expect(retainedImportTransport({})).toBeUndefined();
    const f = fixture(false);
    importJobHandleSchema.parse(await (await f.start()).json());
    await f.controller.alarm();
    const response = importJobPageResponseSchema.parse(await (await f.page()).json());
    expect(response.page?.rows[0]?.proposal).toEqual(proposal);
    expect(f.job()?.retention).toBeUndefined();
    expect(f.tasks).toHaveLength(0);
    expect(f.transport.reserve).not.toHaveBeenCalled();
  });

  it("keeps a partial visible refresh private without consuming a retained capture", async () => {
    const f = fixture();
    f.fetcher.mockImplementation(async (input) => {
      const next = new URL(String(input));
      next.searchParams.set("offset", "2");
      const second = createProposal({
        ...scope,
        transaction: { ...proposal.transaction, nonce: "8" },
      });
      return Response.json({
        count: 3,
        next: next.toString(),
        results: [proposal, second].map((item) => ({
          safe: scope.safe,
          ...item.transaction,
          safeTxHash: item.safeTxHash,
          confirmations: [],
          isExecuted: false,
          isSuccessful: null,
          transactionHash: null,
          blockNumber: null,
          submissionDate: null,
          executionDate: null,
        })),
      });
    });
    await f.start("visible-pending-refresh");
    await f.controller.alarm();
    const response = importJobPageResponseSchema.parse(await (await f.page()).json());
    expect(response).toMatchObject({
      state: "complete",
      page: { kind: "pending", offset: 0, status: "ok", hasMore: true, rejected: 0 },
    });
    await f.flush();
    expect(f.job()?.retention).toBeUndefined();
    expect(f.archive()).toBeUndefined();
    expect(f.job()?.queue).toEqual([]);
    expect(f.fetcher).toHaveBeenCalledTimes(1);
    for (const operation of Object.values(f.transport)) expect(operation).not.toHaveBeenCalled();
    expect((await f.cancel()).status).toBe(204);
    await f.flush();
    expect(f.job()?.pages).toEqual([]);
    expect(f.archive()).toBeUndefined();
    expect(f.transport.finish).not.toHaveBeenCalled();
  });

  it("cancels a full import held before seal without removing its committed public page", async () => {
    const f = fixture();
    const wait = held<void>();
    const finish = f.transport.finish.getMockImplementation();
    if (!finish) throw new Error("Missing finish implementation");
    let sealingSignal: AbortSignal | undefined;
    let sealSettled = false;
    f.transport.finish.mockImplementation(async (...args) => {
      if (!args[2]) {
        sealingSignal = args[3];
        await wait.promise;
      }
      try {
        return await finish(...args);
      } finally {
        if (!args[2]) sealSettled = true;
      }
    });
    await f.start();
    await f.controller.alarm();
    await f.flush();
    f.next();
    await f.controller.alarm();
    await vi.waitFor(() => expect(f.transport.finish).toHaveBeenCalledTimes(1));
    const committed = structuredClone(f.archive()?.captures[0]?.pages);
    expect(committed).toHaveLength(2);
    expect((await f.cancel()).status).toBe(204);
    expect(sealingSignal?.aborted).toBe(true);
    await f.flush();
    expect(f.archive()?.captures[0]).toMatchObject({ state: "cancelled", generation: 1 });
    expect(f.archive()?.captures[0]?.pages).toEqual(committed);
    wait.finish();
    await vi.waitFor(() => expect(sealSettled).toBe(true));
    expect(f.archive()?.captures[0]).toMatchObject({ state: "cancelled", generation: 1 });
    expect(f.archive()?.captures[0]?.pages).toEqual(committed);
    expect(f.job()?.pages).toEqual([]);
    expect(f.fetcher).toHaveBeenCalledTimes(2);
    expect(f.transport.finish.mock.calls.map((call) => call[2])).toEqual([false, true]);
  });

  it.each(
    (["absent", "refused", "timeout"] as const).flatMap((mode) =>
      ([undefined, "visible-pending-refresh"] as const).map((purpose) => ({ mode, purpose })),
    ),
  )("keeps $purpose source work usable with $mode retention", async ({ mode, purpose }) => {
    if (mode === "timeout") fakeDeadlines();
    const f = fixture(mode !== "absent");
    if (mode === "refused") f.transport.reserve.mockRejectedValue(new Error("archive quota"));
    if (mode === "timeout") {
      const wait = held<never>();
      f.transport.reserve.mockImplementation(async () => wait.promise);
    }
    await f.start(purpose);
    await f.controller.alarm();
    const page = importJobPageResponseSchema.parse(await (await f.page()).json());
    expect(page.state).toBe(purpose ? "complete" : "running");
    expect(page.page?.rows[0]?.proposal).toEqual(proposal);
    if (mode === "timeout") await vi.advanceTimersByTimeAsync(5001);
    await f.flush();
    if (purpose === undefined) {
      f.next();
      await f.controller.alarm();
      await f.flush();
    }
    expect(f.job()?.state).toBe("complete");
    expect(f.job()?.queue).toEqual([]);
    expect(f.job()?.retention?.state).toBe(mode === "absent" || purpose ? undefined : "disabled");
    expect(f.transport.reserve).toHaveBeenCalledTimes(mode === "absent" || purpose ? 0 : 1);
    expect(f.fetcher).toHaveBeenCalledTimes(purpose ? 1 : 2);
    expect((await f.cancel()).status).toBe(204);
    await f.flush();
    expect(f.fetcher).toHaveBeenCalledTimes(purpose ? 1 : 2);
    expect(f.job()?.pages).toEqual([]);
  });

  it.each(["native", "erc20"] as const)(
    "keeps %s incoming evidence private to its source job with retention configured",
    async (type) => {
      const f = fixture();
      const hash = `0x${"12".repeat(32)}`;
      f.fetcher.mockImplementation(async (input) => {
        const url = new URL(String(input));
        expect(url.pathname).toBe(`/tx-service/eth/api/v1/safes/${scope.safe}/incoming-transfers/`);
        expect([...url.searchParams]).toEqual([
          ["limit", "8"],
          ["offset", "0"],
          ["erc721", "false"],
        ]);
        return Response.json({
          count: 1,
          next: null,
          previous: null,
          results: [
            {
              type: type === "native" ? "ETHER_TRANSFER" : "ERC20_TRANSFER",
              executionDate: new Date(started).toISOString(),
              blockNumber: 42,
              transactionHash: hash,
              from: "0x2222222222222222222222222222222222222222",
              to: scope.safe,
              value: "9",
              tokenId: null,
              tokenAddress: type === "erc20" ? "0x3333333333333333333333333333333333333333" : null,
              transferId: type === "erc20" ? `e${hash.slice(2)}7` : `i${hash.slice(2)}`,
              tokenInfo: null,
            },
          ],
        });
      });
      expect((await f.start("visible-incoming-transfers")).status).toBe(200);
      await f.controller.alarm();
      await f.flush();
      const response = await f.controller.fetch(
        new Request("https://job/transfers", {
          headers: { authorization: `Bearer ${capability}` },
        }),
      );
      const result = importJobTransferResponseSchema.parse(await response.json());
      expect(result).toMatchObject({
        state: "complete",
        page: { status: "ok", ...scope, partial: false },
      });
      expect(result.page?.rows).toHaveLength(1);
      expect(result.page?.rows[0]).toMatchObject({ type, transactionHash: hash, value: "9" });
      expect(f.job()?.pages).toEqual([]);
      expect(f.job()?.explanations).toEqual([]);
      expect(f.job()?.queue).toEqual([]);
      expect(f.alarm()).toBe(f.job()?.expires);
      expect(f.fetcher).toHaveBeenCalledTimes(1);
      expect((await f.cancel()).status).toBe(204);
      await f.flush();
      expect(f.job()?.transferPage).toBeUndefined();
      for (const operation of Object.values(f.transport)) expect(operation).not.toHaveBeenCalled();
      expect(f.archive()).toBeUndefined();
    },
  );

  it("skips all-empty terminal jobs without consuming retention capacity", async () => {
    const f = fixture();
    f.fetcher.mockImplementation(async () => Response.json({ count: 0, next: null, results: [] }));
    await f.start();
    await f.controller.alarm();
    await f.flush();
    f.next();
    await f.controller.alarm();
    await f.flush();
    expect(f.job()?.state).toBe("complete");
    expect(f.job()?.reason).toBeUndefined();
    expect(f.job()?.pages).toHaveLength(2);
    expect(f.job()?.retention?.state).toBe("pending");
    expect(f.alarm()).toBe(f.job()?.expires);
    expect(f.transport.reserve).not.toHaveBeenCalled();
    expect(f.transport.begin).not.toHaveBeenCalled();
    expect(f.archive()).toBeUndefined();
  });

  it.each([401, 429, 500])(
    "does not allocate retention for an empty failed source response %i",
    async (status) => {
      const f = fixture();
      f.fetcher.mockResolvedValue(new Response(null, { status }));
      await f.start();
      await f.controller.alarm();
      await f.flush();
      expect(f.job()?.state).toBe("stopped");
      expect(f.job()?.pages).toHaveLength(1);
      expect(f.job()?.retention?.state).toBe("pending");
      expect(f.transport.reserve).not.toHaveBeenCalled();
      expect(f.transport.begin).not.toHaveBeenCalled();
    },
  );

  it("waits for first history evidence then replays the earlier empty pending page", async () => {
    const f = fixture();
    f.fetcher.mockResolvedValueOnce(Response.json({ count: 0, next: null, results: [] }));
    await f.start();
    await f.controller.alarm();
    await f.flush();
    expect(f.transport.reserve).not.toHaveBeenCalled();
    f.next();
    await f.controller.alarm();
    await f.flush();
    expect(f.job()?.retention).toMatchObject({ pages: 2, state: "complete" });
    expect(
      f
        .archive()
        ?.captures[0]?.pages.map((item) => ({ kind: item.page.kind, rows: item.page.rows.length })),
    ).toEqual([
      { kind: "pending", rows: 0 },
      { kind: "history", rows: 1 },
    ]);
  });

  it("commits source/evidence first, resumes the same private capture after restart and seals ordered pages", async () => {
    const f = fixture();
    await f.start();
    await f.controller.alarm();
    const response = importJobPageResponseSchema.parse(await (await f.page()).json());
    expect(response.page?.rows[0]?.proposal).toEqual(proposal);
    await f.flush();
    const firstCursor = f.job()?.retention;
    expect(firstCursor?.pages).toBe(1);
    expect(firstCursor?.state).toBe("partial");
    expect(JSON.stringify(response)).not.toContain(firstCursor?.captureId);
    expect(JSON.stringify(response)).not.toContain(firstCursor?.capability);
    f.next();
    await f.make().alarm();
    await f.flush();
    expect(f.job()?.state).toBe("complete");
    expect(f.job()?.retention).toMatchObject({
      captureId: firstCursor?.captureId,
      pages: 2,
      state: "complete",
      generation: 1,
    });
    expect(f.archive()?.captures[0]?.pages.map((item) => item.page.kind)).toEqual([
      "pending",
      "history",
    ]);
    expect(f.transport.reserve).toHaveBeenCalledTimes(1);
    expect(f.transport.begin).toHaveBeenCalledTimes(1);
    expect(f.transport.page).toHaveBeenCalledTimes(2);
    expect(f.transport.finish).toHaveBeenCalledTimes(1);
  });

  it("does not let a stale sink failure disable another controller's completed capture", async () => {
    const f = fixture();
    let fail = () => {};
    const failed = new Promise<never>((_resolve, reject) => {
      fail = () => reject(new Error("old sink failure"));
    });
    f.transport.page.mockImplementationOnce(async () => failed);
    await f.start();
    await f.controller.alarm();
    await vi.waitFor(() => expect(f.transport.page).toHaveBeenCalledTimes(1));
    f.next();
    await f.make().alarm();
    await vi.waitFor(() => expect(f.job()?.retention?.state).toBe("complete"));
    fail();
    await f.flush();
    expect(f.job()?.retention).toMatchObject({ state: "complete", pages: 2, generation: 1 });
    expect(f.job()?.state).toBe("complete");
    expect(f.job()?.pages).toHaveLength(2);
    expect(f.archive()?.captures[0]?.state).toBe("complete");
  });

  it("quota failure disables only retention and never changes source status or later pages", async () => {
    const f = fixture();
    f.transport.reserve.mockRejectedValue(new Error("private quota detail"));
    await f.start();
    await f.controller.alarm();
    await f.flush();
    expect(f.job()?.retention?.state).toBe("disabled");
    expect(f.job()?.state).toBe("running");
    expect(f.job()?.reason).toBeUndefined();
    expect(f.job()?.pages).toHaveLength(1);
    f.next();
    await f.controller.alarm();
    await f.flush();
    expect(f.job()?.state).toBe("complete");
    expect(f.job()?.pages).toHaveLength(2);
    expect(f.transport.reserve).toHaveBeenCalledTimes(1);
    expect(f.alarm()).toBe(f.job()?.expires);
    const publicPage = await (await f.page()).json();
    importJobPageResponseSchema.parse(publicPage);
    expect(JSON.stringify(publicPage)).not.toContain("private quota detail");
  });

  it("coalesces a held archive sink while subsequent source pages complete independently", async () => {
    const f = fixture();
    const wait = held<void>();
    const begin = f.transport.begin.getMockImplementation();
    if (!begin) throw new Error("Missing begin implementation");
    f.transport.begin.mockImplementation(async (...input) => {
      await wait.promise;
      return begin(...input);
    });
    await f.start();
    await f.controller.alarm();
    await vi.waitFor(() => expect(f.transport.begin).toHaveBeenCalledTimes(1));
    f.next();
    await f.controller.alarm();
    expect(f.fetcher).toHaveBeenCalledTimes(2);
    expect(f.job()?.state).toBe("complete");
    expect(f.job()?.pages).toHaveLength(2);
    expect(f.tasks).toHaveLength(1);
    expect(f.transport.page).not.toHaveBeenCalled();
    wait.finish();
    await f.flush();
    expect(f.job()?.retention?.pages).toBe(2);
    expect(f.job()?.retention?.state).toBe("complete");
    expect(f.archive()?.captures).toHaveLength(1);
  });

  it("aborts a held archive page and independently fences the capture on cancellation", async () => {
    const f = fixture();
    const wait = held<void>();
    const append = f.transport.page.getMockImplementation();
    if (!append) throw new Error("Missing page implementation");
    let activeSignal: AbortSignal | undefined;
    f.transport.page.mockImplementation(async (...input) => {
      activeSignal = input[3];
      await wait.promise;
      return append(...input);
    });
    await f.start();
    await f.controller.alarm();
    await vi.waitFor(() => expect(f.transport.page).toHaveBeenCalledTimes(1));
    expect((await f.cancel()).status).toBe(204);
    expect(activeSignal?.aborted).toBe(true);
    await f.flush();
    expect(f.archive()?.captures[0]).toMatchObject({ state: "cancelled", generation: 1 });
    expect(f.archive()?.captures[0]?.pages).toEqual([]);
    wait.finish();
    await Promise.resolve();
    expect(f.job()?.state).toBe("cancelled");
    expect(f.job()?.pages).toEqual([]);
    expect(f.job()?.explanations).toEqual([]);
    expect(f.alarm()).toBe(f.job()?.expires);
  });

  it("never restores a cancelled job from a late begin acknowledgment", async () => {
    const f = fixture();
    const wait = held<void>();
    const begin = f.transport.begin.getMockImplementation();
    if (!begin) throw new Error("Missing begin implementation");
    f.transport.begin.mockImplementation(async (input) => {
      const result = await begin(input, new AbortController().signal);
      await wait.promise;
      return result;
    });
    await f.start();
    await f.controller.alarm();
    await vi.waitFor(() => expect(f.archive()?.captures).toHaveLength(1));
    await f.cancel();
    await f.flush();
    expect(f.archive()?.captures[0]?.state).toBe("cancelled");
    wait.finish();
    await vi.waitFor(() => expect(f.transport.finish).toHaveBeenCalledTimes(2));
    await f.flush();
    expect(f.job()?.state).toBe("cancelled");
    expect(f.job()?.pages).toEqual([]);
    expect(f.transport.page).not.toHaveBeenCalled();
  });

  it("bounds an uncooperative archive sink at five seconds without holding source progress", async () => {
    fakeDeadlines();
    const f = fixture();
    const wait = held<never>();
    f.transport.reserve.mockImplementation(async () => wait.promise);
    await f.start();
    await f.controller.alarm();
    await vi.advanceTimersByTimeAsync(0);
    f.next();
    await f.controller.alarm();
    expect(f.job()?.state).toBe("complete");
    expect(f.job()?.pages).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(5001);
    await f.flush();
    expect(f.job()?.retention?.state).toBe("disabled");
    expect(f.transport.reserve).toHaveBeenCalledTimes(1);
    importJobPageResponseSchema.parse(await (await f.page()).json());
  });

  it.each(["complete", "stopped"] as const)(
    "recovers terminal %s retention after a crash without refetching source",
    async (terminal) => {
      const f = fixture();
      await f.start();
      await f.controller.alarm();
      await f.flush();
      if (terminal === "stopped")
        f.fetcher.mockResolvedValueOnce(new Response(null, { status: 500 }));
      const wait = held<void>();
      const append = f.transport.page.getMockImplementation();
      if (!append) throw new Error("Missing page implementation");
      f.transport.page.mockImplementationOnce(async (...input) => {
        await wait.promise;
        return append(...input);
      });
      f.next();
      const terminalAt = f.alarm();
      await f.controller.alarm();
      await vi.waitFor(() => expect(f.transport.page).toHaveBeenCalledTimes(2));
      try {
        expect(f.job()?.state).toBe(terminal);
        expect(f.job()?.retention?.pages).toBe(1);
        expect(f.alarm()).toBeGreaterThan(terminalAt);
        expect(f.alarm()).toBeLessThanOrEqual(terminalAt + 5000);
        expect(f.alarm()).toBeLessThan(f.job()?.expires ?? 0);
        const persistedAlarm = f.alarm();
        await f.page();
        expect(f.alarm()).toBe(persistedAlarm);
        f.next();
        await f.make().alarm();
        await vi.waitFor(() => expect(f.job()?.retention?.state).toBe("complete"));
      } finally {
        wait.finish();
        await f.flush();
      }
      expect(f.job()?.state).toBe(terminal);
      expect(f.job()?.reason).toBe(terminal === "stopped" ? "source_unavailable" : undefined);
      expect(f.job()?.pages).toHaveLength(2);
      expect(f.archive()?.captures[0]?.pages).toHaveLength(2);
      expect(f.archive()?.captures[0]?.state).toBe("complete");
      expect(f.fetcher).toHaveBeenCalledTimes(2);
      f.next();
      await f.make().alarm();
      await f.flush();
      expect(f.alarm()).toBe(f.job()?.expires);
      expect(f.fetcher).toHaveBeenCalledTimes(2);
    },
  );

  it("replays the first unacknowledged immutable page after a controller restart", async () => {
    const f = fixture();
    await f.start();
    await f.controller.alarm();
    await f.flush();
    const saved = f.job();
    if (!saved?.retention) throw new Error("Missing retained cursor");
    await f.storage.write({ ...saved, retention: { ...saved.retention, pages: 0 } });
    f.next();
    await f.make().alarm();
    await f.flush();
    expect(f.job()?.retention).toMatchObject({ pages: 2, state: "complete" });
    expect(f.archive()?.captures).toHaveLength(1);
    expect(f.archive()?.captures[0]?.pages).toHaveLength(2);
    expect(f.transport.page.mock.calls.map((call) => call[2].kind)).toEqual([
      "pending",
      "pending",
      "history",
    ]);
  });
});
