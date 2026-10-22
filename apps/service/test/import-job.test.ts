import * as core from "@safu/core";
import { zeroAddress } from "viem";
import { describe, expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    fetch() {
      throw new Error("Use actual workerd for DO adapter tests");
    }
  },
}));
import {
  ImportJobController,
  type ImportJobRecord,
  type ImportJobStorage,
} from "../src/import-job.js";

const scope = { chainId: 1, safe: "0x1111111111111111111111111111111111111111" };
const capability = "a0dd0792-fd54-4215-bd1f-a3955725883c";
function fixture(
  fetcher: typeof fetch = async () =>
    new Response(JSON.stringify({ count: 0, next: null, results: [] }), {
      headers: { "content-type": "application/json" },
    }),
) {
  let record: ImportJobRecord | undefined;
  let now = Date.now();
  let alarmAt: number | undefined;
  const values = {
    read: async () => structuredClone(record),
    write: async (value: ImportJobRecord) => {
      record = structuredClone(value);
    },
  };
  let gate = Promise.resolve();
  const storage: ImportJobStorage = {
    ...values,
    atomic: async (action) => {
      const previous = gate;
      let release = () => {};
      gate = new Promise<void>((resolve) => {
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
    clear: async () => {
      record = undefined;
      alarmAt = undefined;
    },
  };
  const admission = {
    register: async () => true,
    source: async () => now,
    release: async () => {},
  };
  const controller = new ImportJobController(storage, {}, fetcher, () => now, admission);
  return {
    controller,
    storage,
    admission,
    record: () => record,
    next: () => {
      now = alarmAt ?? now;
    },
    now: (value: number) => {
      now = value;
    },
    alarm: () => alarmAt,
    start: (
      purpose?: string,
      nonceFloor?: string,
      historyAnchors: readonly string[] = [],
      pendingPageLimit?: number,
    ) =>
      controller.fetch(
        new Request("https://job/start", {
          method: "POST",
          body: JSON.stringify({
            scope,
            capability,
            prefix: "eth",
            ...(purpose ? { purpose } : {}),
            ...(nonceFloor !== undefined ? { nonceFloor } : {}),
            ...(pendingPageLimit !== undefined ? { pendingPageLimit } : {}),
            ...(purpose === "visible-history-discovery" ? { historyAnchors } : {}),
          }),
        }),
      ),
    page: () =>
      controller.fetch(
        new Request("https://job/pages?kind=pending&offset=0", {
          headers: { authorization: `Bearer ${capability}` },
        }),
      ),
    transfers: () =>
      controller.fetch(
        new Request("https://job/transfers", {
          headers: { authorization: `Bearer ${capability}` },
        }),
      ),
    cancel: () =>
      controller.fetch(
        new Request("https://job/", {
          method: "DELETE",
          headers: { authorization: `Bearer ${capability}` },
        }),
      ),
  };
}
describe("durable Safe import job", () => {
  it("persists one source page per alarm and resumes a second controller", async () => {
    const fetcher = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify({ count: 0, next: null, results: [] }), {
          headers: { "content-type": "application/json" },
        }),
    );
    const f = fixture(fetcher);
    expect((await f.start()).status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(0);
    await f.controller.alarm();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(f.record()?.pages).toHaveLength(1);
    expect(f.record()?.queue).toEqual([{ kind: "history", offset: 0 }]);
    expect((await f.page()).status).toBe(200);
    f.next();
    const resumed = new ImportJobController(
      f.storage,
      {},
      fetcher,
      () => f.alarm() ?? Date.now(),
      f.admission,
    );
    await resumed.alarm();
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(f.record()?.state).toBe("complete");
  });
});

it("cancels a held source request and never admits its late result", async () => {
  let finish: ((value: Response) => void) | undefined;
  let signal: AbortSignal | null | undefined;
  const f = fixture(async (_input, init) => {
    signal = init?.signal;
    return new Promise<Response>((resolve) => {
      finish = resolve;
    });
  });
  await f.start();
  const running = f.controller.alarm();
  await vi.waitFor(() => expect(finish).toBeDefined());
  expect((await f.cancel()).status).toBe(204);
  expect(signal?.aborted).toBe(true);
  finish?.(
    new Response(JSON.stringify({ count: 0, next: null, results: [] }), {
      headers: { "content-type": "application/json" },
    }),
  );
  await running;
  expect(f.record()?.pages).toEqual([]);
  expect(f.record()?.state).toBe("cancelled");
  await f.controller.alarm();
  expect(f.record()?.pages).toEqual([]);
});

it.each([401, 403, 429, 500, 302])("stops without retrying source status %i", async (code) => {
  const fetcher = vi.fn<typeof fetch>(
    async () => new Response("provider-secret", { status: code }),
  );
  const f = fixture(fetcher);
  await f.start();
  await f.controller.alarm();
  await f.controller.alarm();
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(f.record()?.state).toBe("stopped");
  expect(JSON.stringify(await (await f.page()).json())).not.toContain("provider-secret");
});

it("expires and removes all persisted evidence", async () => {
  const f = fixture();
  await f.start();
  f.now((f.record()?.expires ?? 0) + 1);
  expect((await f.page()).status).toBe(410);
  expect(f.record()).toBeUndefined();
});

it("requires the exact opaque capability and rejects extra query keys before source work", async () => {
  const fetcher = vi.fn<typeof fetch>();
  const f = fixture(fetcher);
  await f.start();
  expect(
    (await f.controller.fetch(new Request("https://job/pages?kind=pending&offset=0"))).status,
  ).toBe(404);
  expect(
    (
      await f.controller.fetch(
        new Request("https://job/pages?kind=pending&offset=0&url=https://evil", {
          headers: { authorization: `Bearer ${capability}` },
        }),
      )
    ).status,
  ).toBe(400);
  expect(fetcher).toHaveBeenCalledTimes(0);
});

it("refuses admission without starting a job or source", async () => {
  const fetcher = vi.fn<typeof fetch>();
  const f = fixture(fetcher);
  f.admission.register = async () => false;
  expect((await f.start()).status).toBe(429);
  expect(f.record()).toBeUndefined();
  expect(fetcher).toHaveBeenCalledTimes(0);
});

it("reschedules coordinator contention without starting source and observes cancel during admission", async () => {
  const fetcher = vi.fn<typeof fetch>();
  const f = fixture(fetcher);
  await f.start();
  f.admission.source = async () => Date.now() + 2000;
  await f.controller.alarm();
  expect(fetcher).toHaveBeenCalledTimes(0);
  expect(f.record()?.lease).toBeUndefined();
  f.next();
  f.admission.source = async () => {
    await f.cancel();
    return 0;
  };
  await f.controller.alarm();
  expect(fetcher).toHaveBeenCalledTimes(0);
  expect(f.record()?.state).toBe("cancelled");
});

it("reclaims an interrupted persisted lease without parallel duplicate work", async () => {
  const fetcher = vi.fn<typeof fetch>(
    async () =>
      new Response(JSON.stringify({ next: null, results: [] }), {
        headers: { "content-type": "application/json" },
      }),
  );
  const f = fixture(fetcher);
  await f.start();
  const stored = f.record();
  if (!stored) throw new Error("Missing test job");
  await f.storage.write({
    ...stored,
    lease: { id: crypto.randomUUID(), until: Date.now() + 5000 },
  });
  await f.controller.alarm();
  expect(fetcher).toHaveBeenCalledTimes(0);
  f.next();
  await f.controller.alarm();
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("bounds streamed source bytes and stops queued category after timeout", async () => {
  vi.useFakeTimers();
  try {
    const fetcher = vi.fn<typeof fetch>(
      async (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("secret timeout")));
        }),
    );
    const f = fixture(fetcher);
    await f.start();
    const running = f.controller.alarm();
    await vi.advanceTimersByTimeAsync(3001);
    await running;
    expect(f.record()?.state).toBe("stopped");
    expect(fetcher).toHaveBeenCalledTimes(1);
    f.next();
    await f.controller.alarm();
    expect(fetcher).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("rejects overflowing source bodies before JSON normalization", async () => {
  let cancelled = false;
  const f = fixture(
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(1048577));
          },
          cancel() {
            cancelled = true;
          },
        }),
        { headers: { "content-type": "application/json" } },
      ),
  );
  await f.start();
  await f.controller.alarm();
  expect(cancelled).toBe(true);
  expect(f.record()?.state).toBe("stopped");
  expect(f.record()?.pages[0]?.status).toBe("unavailable");
});

function sourceRow(nonce = "0", history = false) {
  const proposal = core.createProposal({
    ...scope,
    transaction: {
      to: zeroAddress,
      value: "1",
      data: "0x",
      operation: 0,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce,
    },
  });
  return {
    safe: proposal.safe,
    ...proposal.transaction,
    safeTxHash: proposal.safeTxHash,
    confirmations: [],
    isExecuted: history,
    isSuccessful: null,
    transactionHash: null,
    blockNumber: null,
    submissionDate: "2026-10-16T12:00:00.000Z",
    executionDate: null,
  };
}
it("persists typed decoder evidence and preserves the raw page on a decoder failure", async () => {
  const raw = sourceRow();
  const f = fixture(async () => Response.json({ count: 1, next: null, results: [raw] }));
  const spy = vi.spyOn(core, "decodeProposal").mockImplementationOnce(() => {
    throw new Error("Untrusted decoder detail");
  });
  try {
    await f.start();
    await f.controller.alarm();
    expect(f.record()?.pages[0]?.rows[0]?.proposal.safeTxHash).toBe(raw.safeTxHash);
    expect(f.record()?.explanations).toEqual([{ hash: raw.safeTxHash }]);
    expect(JSON.stringify(f.record())).not.toContain("Untrusted decoder detail");
  } finally {
    spy.mockRestore();
  }
  const good = fixture(async () => Response.json({ count: 1, next: null, results: [raw] }));
  await good.start();
  await good.controller.alarm();
  const decoded = good.record()?.explanations[0]?.explanation;
  expect(decoded?.safeTxHash).toBe(raw.safeTxHash);
  expect(decoded?.transaction).toEqual(good.record()?.pages[0]?.rows[0]?.proposal.transaction);
});
it("caps alternating backfill at ten pages per kind and derives every source cursor locally", async () => {
  const ledger: { kind: string; offset: number }[] = [];
  const f = fixture(async (input, init) => {
    const url = new URL(String(input));
    const offset = Number(url.searchParams.get("offset"));
    const history = url.searchParams.get("executed") === "true";
    ledger.push({ kind: history ? "history" : "pending", offset });
    expect(url.origin).toBe("https://api.safe.global");
    expect(init?.redirect).toBe("manual");
    const next = new URL(url);
    next.searchParams.set("offset", String(offset + 2));
    return Response.json({
      count: 20,
      next: offset < 18 ? next.toString() : null,
      results: [sourceRow(String(offset), history), sourceRow(String(offset + 1), history)],
    });
  });
  await f.start();
  async function run(remaining: number): Promise<void> {
    if (remaining === 0) return;
    await f.controller.alarm();
    f.next();
    return run(remaining - 1);
  }
  await run(20);
  expect(f.record()?.state).toBe("complete");
  expect(f.record()?.pages).toHaveLength(20);
  for (const kind of ["pending", "history"])
    expect(ledger.filter((item) => item.kind === kind).map((item) => item.offset)).toEqual(
      Array.from({ length: 10 }, (_, i) => i * 2),
    );
});

it("releases global admission when a retained large page stops the next source reservation", async () => {
  const largeRows = [0, 1].map((nonce) => {
    const small = sourceRow(String(nonce));
    const p = core.createProposal({
      ...scope,
      transaction: {
        to: small.to,
        value: small.value,
        data: `0x${"ff".repeat(131072)}`,
        operation: small.operation,
        safeTxGas: small.safeTxGas,
        baseGas: small.baseGas,
        gasPrice: small.gasPrice,
        gasToken: small.gasToken,
        refundReceiver: small.refundReceiver,
        nonce: small.nonce,
      },
    });
    return { ...small, data: p.transaction.data, safeTxHash: p.safeTxHash };
  });
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({ count: 2, next: null, results: largeRows }),
  );
  const f = fixture(fetcher);
  const release = vi.fn(async () => {});
  f.admission.release = release;
  await f.start();
  await f.controller.alarm();
  expect(f.record()?.pages[0]?.rows).toHaveLength(2);
  expect(f.record()?.explanations.filter((item) => item.explanation)).toHaveLength(2);
  expect(f.record()?.state).toBe("running");
  expect(release).toHaveBeenCalledTimes(0);
  f.next();
  await f.controller.alarm();
  expect(f.record()?.state).toBe("stopped");
  expect(f.record()?.reason).toBe("storage_limit");
  expect(release).toHaveBeenCalledTimes(1);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(f.record()?.pages[0]?.rows.map((row) => row.proposal.safeTxHash)).toEqual(
    largeRows.map((row) => row.safeTxHash),
  );
});
it("does not release another controller's running lease when concurrent acquisition loses", async () => {
  let finish: ((response: Response) => void) | undefined;
  const fetcher = vi.fn<typeof fetch>(
    async () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const f = fixture(fetcher);
  const release = vi.fn(async () => {});
  f.admission.release = release;
  await f.start();
  const other = new ImportJobController(f.storage, {}, fetcher, Date.now, f.admission);
  const first = f.controller.alarm();
  const second = other.alarm();
  await vi.waitFor(() => expect(finish).toBeDefined());
  await second;
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(release).toHaveBeenCalledTimes(0);
  finish?.(Response.json({ count: 0, next: null, results: [] }));
  await first;
  expect(release).toHaveBeenCalledTimes(0);
  expect(f.record()?.state).toBe("running");
});

it.each([undefined, "visible-pending-refresh", "visible-incoming-transfers"])(
  "caps a repeatedly interrupted %s page at two persisted source attempts",
  async (purpose) => {
    const fetcher = vi.fn<typeof fetch>();
    const f = fixture(fetcher);
    const release = vi.fn(async () => {});
    f.admission.release = release;
    await f.start(purpose);
    const saved = f.record();
    if (!saved) throw new Error("Missing job");
    await f.storage.write({ ...saved, attempts: 2, lease: { id: crypto.randomUUID(), until: 0 } });
    await f.controller.alarm();
    expect(f.record()?.state).toBe("stopped");
    expect(f.record()?.reason).toBe("interrupted");
    expect(fetcher).toHaveBeenCalledTimes(0);
    expect(release).toHaveBeenCalledTimes(1);
  },
);
it("charges source attempts only after admission and clears retained payloads on explicit cancellation", async () => {
  const f = fixture(async () => Response.json({ count: 1, next: null, results: [sourceRow()] }));
  await f.start();
  f.admission.source = async () => Date.now() + 1000;
  await f.controller.alarm();
  expect(f.record()?.attempts).toBe(0);
  f.next();
  f.admission.source = async () => 0;
  await f.controller.alarm();
  expect(f.record()?.attempts).toBe(0);
  expect(f.record()?.pages[0]?.rows).toHaveLength(1);
  expect(f.record()?.explanations).toHaveLength(1);
  await f.cancel();
  expect(f.record()?.pages).toEqual([]);
  expect(f.record()?.explanations).toEqual([]);
  expect(f.record()?.state).toBe("cancelled");
  expect(f.record()?.generation).toBe(1);
});

describe("bounded selected-view import jobs", () => {
  it("stops History at an actual checkpoint overlap through shared admission without creating retention", async () => {
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      expect(url.searchParams.get("executed")).toBe("true");
      expect(url.searchParams.get("ordering")).toBe("-nonce,-created");
      expect(url.searchParams.get("offset")).toBe("0");
      url.searchParams.set("offset", "2");
      return Response.json({
        count: 4,
        next: url.toString(),
        results: [sourceRow("0", true), sourceRow("1", true)],
      });
    });
    const f = fixture(fetcher);
    const register = vi.spyOn(f.admission, "register");
    const source = vi.spyOn(f.admission, "source");
    expect(
      (await f.start("visible-history-discovery", undefined, [sourceRow("0", true).safeTxHash]))
        .status,
    ).toBe(200);
    expect(f.record()?.queue).toEqual([{ kind: "history", offset: 0 }]);
    await f.controller.alarm();
    expect(register).toHaveBeenCalledOnce();
    expect(source).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledOnce();
    expect(f.record()).toMatchObject({ state: "complete", queue: [] });
    expect(f.record()?.retention).toBeUndefined();
    expect(f.record()?.pages.map(({ kind, offset }) => ({ kind, offset }))).toEqual([
      { kind: "history", offset: 0 },
    ]);
    await f.controller.alarm();
    expect(fetcher).toHaveBeenCalledOnce();
    expect((await f.cancel()).status).toBe(204);
    expect(f.record()?.pages).toEqual([]);
  });
  it("shares admission but stops after pending zero even when the source advertises continuation", async () => {
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      const next = new URL(String(input));
      next.searchParams.set("offset", "2");
      return Response.json({
        count: 4,
        next: next.toString(),
        results: [sourceRow("0"), sourceRow("1")],
      });
    });
    const f = fixture(fetcher);
    const register = vi.spyOn(f.admission, "register");
    const source = vi.spyOn(f.admission, "source");
    expect((await f.start("visible-pending-refresh")).status).toBe(200);
    expect(f.record()?.queue).toEqual([{ kind: "pending", offset: 0 }]);
    await f.controller.alarm();
    expect(register).toHaveBeenCalledTimes(1);
    expect(source).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(f.record()?.queue).toEqual([]);
    expect(f.record()?.state).toBe("complete");
    await f.controller.alarm();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect((await f.start()).status).toBe(409);
    expect((await f.cancel()).status).toBe(204);
    expect(await (await f.page()).json()).toMatchObject({
      state: "cancelled",
      reason: "cancelled",
    });
    expect(f.record()?.pages).toEqual([]);
    expect(f.record()?.explanations).toEqual([]);
  });
  it("refuses unrecognized purposes before admission/source work", async () => {
    const f = fixture();
    const register = vi.spyOn(f.admission, "register");
    expect((await f.start("all-safes")).status).toBe(400);
    expect(register).not.toHaveBeenCalled();
    expect(f.record()).toBeUndefined();
  });
});

describe("one-page visible incoming transfer job", () => {
  it("shares admission, retains only the transfer page and clears it on cancellation", async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json({ count: 0, next: null, previous: null, results: [] }),
    );
    const f = fixture(fetcher);
    const register = vi.spyOn(f.admission, "register");
    const source = vi.spyOn(f.admission, "source");
    expect((await f.start("visible-incoming-transfers")).status).toBe(200);
    expect(f.record()?.queue).toEqual([{ kind: "incoming-transfers" }]);
    await f.controller.alarm();
    expect(register).toHaveBeenCalledTimes(1);
    expect(source).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[0]?.[0])).toContain(
      "/incoming-transfers/?limit=8&offset=0&erc721=false",
    );
    expect(f.record()).toMatchObject({
      state: "complete",
      queue: [],
      pages: [],
      explanations: [],
      transferPage: { status: "ok", rows: [] },
    });
    expect(await (await f.transfers()).json()).toMatchObject({
      state: "complete",
      page: { status: "ok", rows: [] },
    });
    expect((await f.page()).status).toBe(200);
    await f.cancel();
    expect(f.record()?.transferPage).toBeUndefined();
    expect(f.record()?.pages).toEqual([]);
    expect(f.record()?.explanations).toEqual([]);
  });

  it("does not expose transfer payloads through ordinary jobs or accept query injection", async () => {
    const f = fixture();
    await f.start();
    expect((await f.transfers()).status).toBe(404);
    expect(
      (
        await f.controller.fetch(
          new Request("https://job/transfers?url=https://evil", {
            headers: { authorization: `Bearer ${capability}` },
          }),
        )
      ).status,
    ).toBe(404);
  });
});

it("binds one filtered pending capture to its original nonce floor and fixed expiry", async () => {
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    expect(new URL(String(input)).searchParams.get("nonce__gte")).toBe("3");
    return Response.json({ count: 1, next: null, results: [sourceRow("3")] });
  });
  const f = fixture(fetcher);
  expect((await f.start("visible-pending-refresh", "3")).status).toBe(200);
  const expires = f.record()?.expires;
  await f.controller.alarm();
  expect(fetcher).toHaveBeenCalledOnce();
  expect(f.record()?.pages[0]).toMatchObject({
    nonceFloor: "3",
    kind: "pending",
    offset: 0,
    status: "ok",
  });
  expect(f.record()?.retention).toBeUndefined();
  expect((await f.start("visible-pending-refresh", "4")).status).toBe(409);
  expect(f.record()?.expires).toBe(expires);
  const other = fixture(fetcher);
  const register = vi.spyOn(other.admission, "register");
  expect((await other.start("visible-history-discovery", "3")).status).toBe(400);
  expect(register).not.toHaveBeenCalled();
});

it.each([2, 10])(
  "follows at most %i History source pages in the same capability and stops at its pre-window checkpoint",
  async (count) => {
    const offsets: number[] = [];
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      const offset = Number(url.searchParams.get("offset"));
      expect(url.searchParams.get("executed")).toBe("true");
      offsets.push(offset);
      url.searchParams.set("offset", String(offset + 2));
      return Response.json({
        count: 100,
        next: url.toString(),
        results: [sourceRow(String(30 - offset), true), sourceRow(String(29 - offset), true)],
      });
    });
    const f = fixture(fetcher);
    const anchor = sourceRow(String(30 - (count - 1) * 2), true).safeTxHash;
    expect((await f.start("visible-history-discovery", undefined, [anchor])).status).toBe(200);
    async function step(remaining: number): Promise<void> {
      await f.controller.alarm();
      if (remaining > 1) {
        f.next();
        await step(remaining - 1);
      }
    }
    await step(count);
    expect(offsets).toEqual(Array.from({ length: count }, (_, index) => index * 2));
    expect(f.record()).toMatchObject({
      state: "complete",
      discovery: "checkpoint_overlap",
      queue: [],
      historyAnchors: [anchor],
    });
    expect(f.record()?.pages).toHaveLength(count);
    expect(f.record()?.pages.every((page) => page.kind === "history")).toBe(true);
    expect(f.record()?.retention).toBeUndefined();
    await f.controller.alarm();
    expect(fetcher).toHaveBeenCalledTimes(count);
    const packet = await f.controller.fetch(
      new Request("https://job/pages?kind=history&offset=0", {
        headers: { authorization: `Bearer ${capability}` },
      }),
    );
    expect(await packet.json()).toMatchObject({
      state: "complete",
      discovery: "checkpoint_overlap",
      page: { kind: "history", offset: 0 },
    });
    expect(
      (await f.start("visible-history-discovery", undefined, [sourceRow("999", true).safeTxHash]))
        .status,
    ).toBe(409);
    expect((await f.cancel()).status).toBe(204);
    expect(f.record()?.pages).toEqual([]);
  },
);

it("reports a bounded incomplete window at ten pages despite the local terminal offset, without a hidden continuation", async () => {
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input));
    const offset = Number(url.searchParams.get("offset"));
    url.searchParams.set("offset", String(offset + 2));
    return Response.json({
      count: 100,
      next: url.toString(),
      results: [sourceRow(String(100 - offset), true), sourceRow(String(99 - offset), true)],
    });
  });
  const f = fixture(fetcher);
  expect((await f.start("visible-history-discovery")).status).toBe(200);
  async function step(index: number): Promise<void> {
    await f.controller.alarm();
    if (index < 9) {
      f.next();
      await step(index + 1);
    }
  }
  await step(0);
  expect(fetcher).toHaveBeenCalledTimes(10);
  expect(f.record()).toMatchObject({
    state: "complete",
    discovery: "bounded_incomplete",
    queue: [],
  });
  expect(f.record()?.pages.at(-1)).toMatchObject({ offset: 18, hasMore: true, nextOffset: null });
  await f.controller.alarm();
  expect(fetcher).toHaveBeenCalledTimes(10);
});

it("stops shifted duplicate History evidence after the validated head and exposes a failure rather than completion", async () => {
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input));
    url.searchParams.set("offset", String(Number(url.searchParams.get("offset")) + 2));
    return Response.json({
      count: 100,
      next: url.toString(),
      results: [sourceRow("9", true), sourceRow("8", true)],
    });
  });
  const f = fixture(fetcher);
  expect((await f.start("visible-history-discovery")).status).toBe(200);
  await f.controller.alarm();
  const head = structuredClone(f.record()?.pages[0]);
  f.next();
  await f.controller.alarm();
  expect(f.record()).toMatchObject({ state: "stopped", reason: "interrupted", queue: [] });
  expect(f.record()?.pages).toEqual([head]);
  expect(fetcher).toHaveBeenCalledTimes(2);
  const packet = await f.controller.fetch(
    new Request("https://job/pages?kind=history&offset=2", {
      headers: { authorization: `Bearer ${capability}` },
    }),
  );
  expect(await packet.json()).toMatchObject({ state: "stopped", discovery: "failure" });
  await f.controller.alarm();
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("finishes a persisted legacy one-page History job without expanding its source work after rollout", async () => {
  let release: ((response: Response) => void) | undefined;
  let requested: URL | undefined;
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    requested = new URL(String(input));
    return new Promise<Response>((resolve) => {
      release = resolve;
    });
  });
  const f = fixture(fetcher);
  const register = vi.spyOn(f.admission, "register");
  expect((await f.start()).status).toBe(200);
  const existing = f.record();
  if (!existing) throw new Error("Missing persisted job");
  const expires = existing.expires;
  // Model exactly the old worker's durable record, then let the new controller
  // resume it. New requests still cannot create this retired purpose.
  await f.storage.write({
    ...existing,
    purpose: "visible-history-refresh",
    queue: [{ kind: "history", offset: 0 }],
  });
  const resumed = new ImportJobController(f.storage, {}, fetcher, Date.now, f.admission);
  const running = resumed.alarm();
  await vi.waitFor(() => expect(release).toBeDefined());
  expect(f.record()?.purpose).toBe("visible-history-refresh");
  expect(requested?.searchParams.get("executed")).toBe("true");
  expect(requested?.searchParams.get("offset")).toBe("0");
  if (!requested || !release) throw new Error("Missing held legacy source request");
  const next = new URL(requested);
  next.searchParams.set("offset", "2");
  release(
    Response.json({
      count: 20,
      next: next.toString(),
      results: [sourceRow("9", true), sourceRow("8", true)],
    }),
  );
  await running;
  expect(f.record()).toMatchObject({
    purpose: "visible-history-refresh",
    state: "complete",
    expires,
    queue: [],
  });
  expect(f.record()?.pages).toHaveLength(1);
  expect(f.record()?.pages[0]).toMatchObject({
    kind: "history",
    offset: 0,
    hasMore: true,
    nextOffset: 2,
    status: "ok",
  });
  expect(f.record()?.pages[0]?.rows.map((record) => record.proposal.safeTxHash)).toEqual([
    sourceRow("9", true).safeTxHash,
    sourceRow("8", true).safeTxHash,
  ]);
  await resumed.alarm();
  expect(fetcher).toHaveBeenCalledOnce();
  expect((await f.start("visible-history-refresh")).status).toBe(400);
  expect(register).toHaveBeenCalledOnce();
  expect(f.record()?.expires).toBe(expires);
  expect(f.record()?.pages).toHaveLength(1);
});

it.each([2, 10])(
  "captures exactly the loaded %i-page Pending range under one fixed floor/expiry",
  async (limit) => {
    const offsets: number[] = [];
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      expect(url.searchParams.get("nonce__gte")).toBe("3");
      expect(url.searchParams.get("executed")).toBe("false");
      const offset = Number(url.searchParams.get("offset"));
      offsets.push(offset);
      url.searchParams.set("offset", String(offset + 2));
      return Response.json({
        count: 100,
        next: url.toString(),
        results: [sourceRow(String(3 + offset)), sourceRow(String(4 + offset))],
      });
    });
    const f = fixture(fetcher);
    expect((await f.start("visible-pending-refresh", "3", [], limit)).status).toBe(200);
    const expires = f.record()?.expires;
    await Array.from({ length: limit }, (_, index) => index).reduce<Promise<void>>(
      async (previous, index) => {
        await previous;
        await f.controller.alarm();
        // Completion schedules expiry cleanup, not another source page.
        if (index + 1 < limit) f.next();
      },
      Promise.resolve(),
    );
    await f.controller.alarm();
    expect(offsets).toEqual(Array.from({ length: limit }, (_, index) => index * 2));
    expect(f.record()).toMatchObject({
      state: "complete",
      pendingPageLimit: limit,
      expires,
      queue: [],
    });
    expect(
      f.record()?.pages.every((page) => page.nonceFloor === "3" && page.kind === "pending"),
    ).toBe(true);
    expect(f.record()?.pages.at(-1)?.hasMore).toBe(true);
    expect(f.record()?.retention).toBeUndefined();
    expect((await f.start("visible-pending-refresh", "3", [], limit === 2 ? 3 : 2)).status).toBe(
      409,
    );
    expect(f.record()?.expires).toBe(expires);
  },
);
