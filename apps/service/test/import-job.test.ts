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
  const storage: ImportJobStorage = {
    ...values,
    atomic: async (action) => action(values),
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
    start: () =>
      controller.fetch(
        new Request("https://job/start", {
          method: "POST",
          body: JSON.stringify({ scope, capability, prefix: "eth" }),
        }),
      ),
    page: () =>
      controller.fetch(
        new Request("https://job/pages?kind=pending&offset=0", {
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
