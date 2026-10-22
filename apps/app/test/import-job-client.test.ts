import { afterEach, describe, expect, it, vi } from "vitest";
import { createProposal, decodeProposal } from "@safu/core";
import { importJobScopeSchema } from "@safu/core/import-job";
import {
  safeImportQuerySchema,
  safeImportPageSchema,
  safeImportTransactionSchema,
  safeImportTransactionQuerySchema,
} from "@safu/core/safe-import";
import { createImportJobClient } from "../src/import-job-client.js";
const scope = importJobScopeSchema.parse({
  chainId: 1,
  safe: "0x1111111111111111111111111111111111111111",
});
const capability = "a0dd0792-fd54-4215-bd1f-a3955725883c";
const query = safeImportQuerySchema.parse({ ...scope, kind: "pending", offset: 0 });
function fixture() {
  const ledger: { path: string; method: string; headers: Headers }[] = [];
  let value: string | null = null;
  const storage = {
    getItem: () => value,
    setItem: (_key: string, text: string) => {
      value = text;
    },
  };
  const expiresAt = new Date(Date.now() + 600000).toISOString();
  const handle = { jobId: "aa".repeat(32), capability, scope, expiresAt };
  const status = { schemaVersion: "safu.import-job.v1", scope, expiresAt, state: "complete" };
  const page = {
    schemaVersion: "safu.safe-import.v1",
    ...query,
    source: "safe-transaction-service",
    retrievedAt: new Date().toISOString(),
    status: "ok",
    coverage: "source-page",
    rows: [],
    examined: 0,
    rejected: 0,
    duplicates: 0,
    nextOffset: null,
    hasMore: false,
  };
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    ledger.push({ path, method, headers: new Headers(init?.headers) });
    if (method === "POST") return Response.json(handle, { status: 201 });
    if (method === "DELETE") return new Response(null, { status: 204 });
    return Response.json({ ...status, page });
  });
  return {
    ledger,
    storage,
    handle,
    status,
    page,
    fetcher,
    saved: () => value,
    client: createImportJobClient(fetcher, { storage }),
  };
}
afterEach(() => vi.useRealTimers());
describe("tab-scoped durable import consumer", () => {
  it("reads one explicit pending hash without creating or changing retained job handles", async () => {
    const safeTxHash = `0x${"ab".repeat(32)}`;
    const observation = safeImportTransactionSchema.parse({
      schemaVersion: "safu.safe-import-transaction.v1",
      ...scope,
      safeTxHash,
      source: "safe-transaction-service",
      retrievedAt: new Date().toISOString(),
      status: "unsupported",
      row: null,
    });
    const fetcher = vi.fn<typeof fetch>(async () => Response.json(observation));
    const setItem = vi.fn();
    const client = createImportJobClient(fetcher, { storage: { getItem: () => null, setItem } });
    const result = await client.readPendingTransaction(
      { ...scope, safeTxHash: observation.safeTxHash },
      new AbortController().signal,
    );
    expect(result).toEqual(observation);
    expect(fetcher).toHaveBeenCalledOnce();
    const [path, init] = fetcher.mock.calls[0] ?? [];
    expect(String(path)).toBe(
      `/api/safe-import/transactions/${safeTxHash}?chainId=1&safe=${scope.safe}`,
    );
    expect(init?.method).toBeUndefined();
    expect(init?.redirect).toBe("error");
    expect(init?.cache).toBe("no-store");
    expect(new Headers(init?.headers).has("Authorization")).toBe(false);
    expect(setItem).not.toHaveBeenCalled();
  });
  it("refuses malformed observation dates, wrong context and excessive response bytes", async () => {
    const safeTxHash = `0x${"ab".repeat(32)}`;
    const transactionQuery = safeImportTransactionQuerySchema.parse({ ...scope, safeTxHash });
    const observation = {
      schemaVersion: "safu.safe-import-transaction.v1",
      ...transactionQuery,
      source: "safe-transaction-service",
      retrievedAt: new Date().toISOString(),
      status: "unavailable",
      row: null,
    };
    await [
      { ...observation, retrievedAt: undefined },
      { ...observation, chainId: 2 },
      { ...observation, safeTxHash: `0x${"cd".repeat(32)}` },
    ].reduce<Promise<void>>(async (previous, body) => {
      await previous;
      const client = createImportJobClient(
        vi.fn<typeof fetch>(async () => Response.json(body)),
        { storage: null },
      );
      await expect(
        client.readPendingTransaction(transactionQuery, new AbortController().signal),
      ).rejects.toThrow();
    }, Promise.resolve());
    const cancelled = vi.fn();
    const client = createImportJobClient(
      vi.fn<typeof fetch>(
        async () =>
          new Response(new ReadableStream({ cancel: cancelled }), {
            headers: {
              "Content-Type": "application/json",
              "Content-Length": String(1024 * 1024 + 1),
            },
          }),
      ),
      { storage: null },
    );
    await expect(
      client.readPendingTransaction(transactionQuery, new AbortController().signal),
    ).rejects.toThrow();
    expect(cancelled).toHaveBeenCalledOnce();
  });
  it("bounds a noncooperative source-detail fetch to the five-second client signal", async () => {
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
    const fetcher = vi.fn<typeof fetch>(() => new Promise(() => {}));
    try {
      const client = createImportJobClient(fetcher, { storage: null });
      const pending = client.readPendingTransaction(
        { ...scope, safeTxHash: `0x${"ab".repeat(32)}` },
        new AbortController().signal,
      );
      const rejected = expect(pending).rejects.toThrow();
      deadline.abort(new DOMException("Timed out", "TimeoutError"));
      await rejected;
      expect(timeout).toHaveBeenCalledWith(5000);
      expect(fetcher).toHaveBeenCalledOnce();
      expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    } finally {
      timeout.mockRestore();
    }
  });
  it("deduplicates concurrent categories to one Safe job and preserves exact page identity", async () => {
    const f = fixture();
    const signal = new AbortController().signal;
    const pages = await Promise.all([
      f.client.readImportJobPage(query, signal),
      f.client.readImportJobPage(query, signal),
    ]);
    expect(pages).toEqual([f.page, f.page]);
    expect(f.ledger.filter((call) => call.method === "POST")).toHaveLength(1);
    expect(
      f.ledger
        .filter((call) => call.method === "GET")
        .every((call) => call.headers.get("Authorization") === `Bearer ${capability}`),
    ).toBe(true);
    expect(f.ledger.every((call) => !call.path.includes(capability))).toBe(true);
    expect(f.saved()).toContain(capability);
    const restored = createImportJobClient(f.fetcher, { storage: f.storage });
    await restored.readImportJobPage(query, signal);
    expect(f.ledger.filter((call) => call.method === "POST")).toHaveLength(1);
  });
  it("view abort does not cancel durable creation and a later consumer reuses its handle", async () => {
    const f = fixture();
    let finish: ((response: Response) => void) | undefined;
    f.fetcher.mockImplementationOnce(
      async () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const controller = new AbortController();
    const read = f.client.readImportJobPage(query, controller.signal);
    const refused = expect(read).rejects.toThrow("Background import");
    await vi.waitFor(() => expect(finish).toBeDefined());
    controller.abort();
    await refused;
    finish?.(Response.json(f.handle));
    await f.client.readImportJobPage(query, new AbortController().signal);
    expect(f.fetcher.mock.calls.filter((call) => call[1]?.method === "POST")).toHaveLength(1);
    expect(f.fetcher.mock.calls.filter((call) => call[1]?.method === "DELETE")).toHaveLength(0);
  });
  it("explicit Clear deletes once even while create is held, forgets the handle and fences stale callers", async () => {
    const f = fixture();
    let finish: ((response: Response) => void) | undefined;
    f.fetcher.mockImplementationOnce(
      async () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const signal = new AbortController().signal;
    const old = f.client.readImportJobPage(query, signal);
    const refused = expect(old).rejects.toThrow();
    await vi.waitFor(() => expect(finish).toBeDefined());
    const clear = f.client.cancelImportJob(scope);
    finish?.(Response.json(f.handle));
    await clear;
    await refused;
    expect(f.fetcher.mock.calls.filter((call) => call[1]?.method === "DELETE")).toHaveLength(1);
    await f.client.readImportJobPage(query, signal);
    expect(f.fetcher.mock.calls.filter((call) => call[1]?.method === "POST")).toHaveLength(2);
  });
  it("stops polling immediately on a persisted source failure without retrying or exposing provider data", async () => {
    const f = fixture();
    f.fetcher.mockImplementation(async (_input, init) =>
      init?.method === "POST"
        ? Response.json(f.handle)
        : Response.json({
            ...f.status,
            state: "stopped",
            reason: "source_rate_limited",
            page: { ...f.page, status: "rate_limited" },
          }),
    );
    expect((await f.client.readImportJobPage(query, new AbortController().signal)).status).toBe(
      "rate_limited",
    );
    expect(f.fetcher).toHaveBeenCalledTimes(2);
  });
  it.each(["chain", "safe", "kind", "offset", "expiry"])(
    "refuses mismatched %s responses",
    async (field) => {
      const f = fixture();
      const page = {
        ...f.page,
        ...(field === "chain"
          ? { chainId: 2 }
          : field === "safe"
            ? { safe: "0x2222222222222222222222222222222222222222" }
            : field === "kind"
              ? { kind: "history" }
              : field === "offset"
                ? { offset: 2 }
                : {}),
      };
      f.fetcher.mockImplementation(async (_input, init) =>
        init?.method === "POST"
          ? Response.json(f.handle)
          : Response.json({
              ...f.status,
              page,
              ...(field === "expiry"
                ? { expiresAt: new Date(Date.now() + 1000).toISOString() }
                : {}),
            }),
      );
      await expect(f.client.readImportJobPage(query, new AbortController().signal)).rejects.toThrow(
        "Background import",
      );
    },
  );
  it("bounds polling and makes an aborted wait start no additional reads", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.fetcher.mockImplementation(async (_input, init) =>
      init?.method === "POST"
        ? Response.json(f.handle)
        : Response.json({ ...f.status, state: "running" }),
    );
    const controller = new AbortController();
    const read = f.client.readImportJobPage(query, controller.signal);
    const refused = expect(read).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(1001);
    const count = f.fetcher.mock.calls.length;
    controller.abort();
    await refused;
    await vi.advanceTimersByTimeAsync(30000);
    expect(f.fetcher.mock.calls.length).toBe(count);
  });
  it("never starts a background job for details alone; an existing job returns typed bound evidence", async () => {
    const f = fixture();
    const proposal = createProposal({
      ...scope,
      transaction: {
        to: scope.safe,
        value: "0",
        data: "0x",
        operation: 0,
        safeTxGas: "0",
        baseGas: "0",
        gasPrice: "0",
        gasToken: "0x0000000000000000000000000000000000000000",
        refundReceiver: "0x0000000000000000000000000000000000000000",
        nonce: "0",
      },
    });
    const signal = new AbortController().signal;
    expect(
      await f.client.readImportJobExplanation(scope, proposal.safeTxHash, signal),
    ).toBeUndefined();
    expect(f.fetcher).toHaveBeenCalledTimes(0);
    await f.client.readImportJobPage(query, signal);
    const explanation = decodeProposal(proposal);
    f.fetcher.mockImplementationOnce(async () =>
      Response.json({
        ...f.status,
        safeTxHash: proposal.safeTxHash,
        status: "available",
        explanation,
      }),
    );
    expect(await f.client.readImportJobExplanation(scope, proposal.safeTxHash, signal)).toEqual(
      explanation,
    );
  });
  it("continues with explicit memory-only warning when storage fails, never stores raw pages", async () => {
    const f = fixture();
    const storage = {
      getItem() {
        throw new Error("private storage detail");
      },
      setItem() {
        throw new Error("quota");
      },
    };
    const client = createImportJobClient(f.fetcher, { storage });
    await client.readImportJobPage(query, new AbortController().signal);
    expect(client.getImportJobPersistenceWarning()).toContain("Reloading may start a new import");
    expect(client.getImportJobPersistenceWarning()).not.toContain("private storage detail");
    await f.client.readImportJobPage(query, new AbortController().signal);
    expect(f.saved()).not.toContain("safe-import");
    expect(f.saved()).not.toContain("approvalCandidates");
  });
  it.each([undefined, "1", "1048577"])(
    "bounds actual Content-Length %s streams and cancels them",
    async (declared) => {
      const f = fixture();
      let cancelled = false;
      f.fetcher.mockImplementationOnce(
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
            {
              headers: {
                "content-type": "application/json",
                ...(declared ? { "content-length": declared } : {}),
              },
            },
          ),
      );
      await expect(f.client.readImportJobPage(query, new AbortController().signal)).rejects.toThrow(
        "Background import",
      );
      expect(cancelled).toBe(true);
      expect(f.fetcher).toHaveBeenCalledTimes(1);
    },
  );
  it("does not leak arbitrary error messages or retry transport failures", async () => {
    const f = fixture();
    f.fetcher.mockRejectedValue(new Error("https://secret-provider/key"));
    const error = await f.client
      .readImportJobPage(query, new AbortController().signal)
      .catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).not.toContain("secret-provider");
    expect(f.fetcher).toHaveBeenCalledTimes(1);
  });
});

it("caps session jobs at 32 exact scopes before any additional creation request", async () => {
  const handles = new Map<string, ReturnType<typeof importJobScopeSchema.parse>>();
  let creates = 0;
  const expiresAt = new Date(Date.now() + 600000).toISOString();
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    if (init?.method === "POST") {
      if (typeof init.body !== "string") throw new Error("Missing scope");
      const selected = importJobScopeSchema.parse(JSON.parse(init.body));
      const jobId = (++creates).toString(16).padStart(64, "0");
      handles.set(jobId, selected);
      return Response.json({ jobId, capability, scope: selected, expiresAt });
    }
    const url = new URL(String(input), "https://local");
    const selected = handles.get(url.pathname.split("/")[3] ?? "");
    if (!selected) throw new Error("Unexpected job");
    return Response.json({
      schemaVersion: "safu.import-job.v1",
      scope: selected,
      state: "complete",
      expiresAt,
      page: {
        schemaVersion: "safu.safe-import.v1",
        ...selected,
        kind: "pending",
        offset: 0,
        source: "safe-transaction-service",
        retrievedAt: new Date().toISOString(),
        status: "ok",
        coverage: "source-page",
        rows: [],
        examined: 0,
        rejected: 0,
        duplicates: 0,
        nextOffset: null,
        hasMore: false,
      },
    });
  });
  const client = createImportJobClient(fetcher, { storage: null });
  const queries = Array.from({ length: 33 }, (_, i) =>
    safeImportQuerySchema.parse({
      chainId: 1,
      safe: `0x${(i + 1).toString(16).padStart(40, "0")}`,
      kind: "pending",
      offset: 0,
    }),
  );
  await Promise.all(
    queries
      .slice(0, 32)
      .map((input) => client.readImportJobPage(input, new AbortController().signal)),
  );
  const extra = queries[32];
  if (!extra) throw new Error("Missing extra query");
  await expect(client.readImportJobPage(extra, new AbortController().signal)).rejects.toThrow(
    "Background import",
  );
  expect(creates).toBe(32);
});

describe("visible refresh capabilities", () => {
  it("reads fresh history zero from its own disposable capture while preserving a stale normal job", async () => {
    const f = fixture();
    const signal = new AbortController().signal;
    await f.client.readImportJobPage(query, signal);
    const saved = f.saved();
    const ephemeral = { ...f.handle, jobId: "dd".repeat(32) };
    const history = { ...f.page, kind: "history" };
    f.fetcher.mockImplementationOnce(async (_input, init) => {
      expect(JSON.parse(String(init?.body))).toEqual({
        ...scope,
        purpose: "visible-history-discovery",
        historyAnchors: [],
      });
      return Response.json(ephemeral, { status: 201 });
    });
    f.fetcher.mockImplementationOnce(async (input) => {
      expect(String(input)).toBe(`/api/import-jobs/${ephemeral.jobId}/pages?kind=history&offset=0`);
      return Response.json({ ...f.status, page: history, discovery: "source_end" });
    });
    expect(await f.client.refreshActivityPages(scope, signal, "history")).toEqual({
      pages: [history],
      discovery: { outcome: "source_end", transport: "job" },
    });
    expect(f.saved()).toBe(saved);
    expect(f.ledger.at(-1)?.path).toBe(`/api/import-jobs/${ephemeral.jobId}`);
    expect(f.ledger.at(-1)?.method).toBe("DELETE");
    await f.client.readImportJobPage(query, signal);
    expect(f.ledger.at(-1)?.path).toContain(f.handle.jobId);
  });
  it("refuses a pending response in a history capture and still deletes the exact capability", async () => {
    const f = fixture();
    await expect(
      f.client.refreshActivityPages(scope, new AbortController().signal, "history"),
    ).resolves.toEqual({ pages: [], discovery: { outcome: "failure", transport: "job" } });
    expect(f.ledger.map(({ method }) => method)).toEqual(["POST", "GET", "DELETE"]);
    expect(f.saved()).toBeNull();
  });
  it("deletes late history creation after navigation without any source-page polling", async () => {
    const f = fixture();
    let release: ((response: Response) => void) | undefined;
    f.fetcher.mockImplementationOnce(
      async () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const controller = new AbortController();
    const read = f.client.refreshActivityPages(scope, controller.signal, "history");
    const rejected = expect(read).rejects.toThrow();
    await vi.waitFor(() => expect(release).toBeDefined());
    controller.abort();
    release?.(Response.json(f.handle));
    await rejected;
    expect(f.ledger.map(({ method }) => method)).toEqual(["DELETE"]);
  });
  it("never creates a normal job from a missing known-page lookup", async () => {
    const f = fixture();
    expect(
      await f.client.readKnownPendingPage(scope, new AbortController().signal),
    ).toBeUndefined();
    expect(f.ledger).toEqual([]);
  });
  it("acquires and deletes only the ephemeral job while preserving the normal handle", async () => {
    const f = fixture();
    const signal = new AbortController().signal;
    await f.client.readImportJobPage(query, signal);
    const saved = f.saved();
    const ephemeral = { ...f.handle, jobId: "bb".repeat(32) };
    f.fetcher.mockImplementationOnce(async (_input, init) => {
      expect(JSON.parse(String(init?.body))).toEqual({
        ...scope,
        purpose: "visible-pending-refresh",
      });
      return Response.json(ephemeral, { status: 201 });
    });
    expect(await f.client.refreshActivityPages(scope, signal)).toEqual({ pages: [f.page] });
    expect(f.saved()).toBe(saved);
    expect(f.ledger.at(-1)?.path).toBe(`/api/import-jobs/${ephemeral.jobId}`);
    expect(f.ledger.at(-1)?.method).toBe("DELETE");
    await f.client.readKnownPendingPage(scope, signal);
    expect(f.ledger.at(-1)?.path).toContain(f.handle.jobId);
  });
  it("deletes a capability returned after navigation abort, without polling", async () => {
    const f = fixture();
    let release: ((response: Response) => void) | undefined;
    f.fetcher.mockImplementationOnce(
      async () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const controller = new AbortController();
    const pending = f.client.refreshActivityPages(scope, controller.signal);
    const refused = expect(pending).rejects.toThrow();
    await vi.waitFor(() => expect(release).toBeDefined());
    controller.abort();
    release?.(Response.json(f.handle));
    await refused;
    expect(f.ledger.map((entry) => entry.method)).toEqual(["DELETE"]);
  });

  it("reads and deletes a transfer-only capability without persisting or replacing normal work", async () => {
    const f = fixture();
    const signal = new AbortController().signal;
    await f.client.readImportJobPage(query, signal);
    const saved = f.saved();
    const ephemeral = { ...f.handle, jobId: "cc".repeat(32) };
    const transferPage = {
      schemaVersion: "safu.safe-transfer-activity.v1",
      ...scope,
      source: "safe-transaction-service",
      retrievedAt: new Date().toISOString(),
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
    };
    f.fetcher.mockImplementationOnce(async (_input, init) => {
      expect(JSON.parse(String(init?.body))).toEqual({
        ...scope,
        purpose: "visible-incoming-transfers",
      });
      return Response.json(ephemeral, { status: 201 });
    });
    f.fetcher.mockImplementationOnce(async (input) => {
      expect(String(input)).toBe(`/api/import-jobs/${ephemeral.jobId}/transfers`);
      return Response.json({ ...f.status, expiresAt: ephemeral.expiresAt, page: transferPage });
    });
    expect(await f.client.readIncomingTransferPage(scope, signal)).toEqual(transferPage);
    expect(f.saved()).toBe(saved);
    expect(f.ledger.at(-1)?.method).toBe("DELETE");
    expect(f.ledger.some((entry) => entry.path.includes("/pages?kind=history"))).toBe(false);
  });
});

it("requires exact filtered capture evidence and never sends a floor on History or ordinary imports", async () => {
  const f = fixture();
  const floor = "9007199254740993";
  f.fetcher.mockImplementationOnce(async (_input, init) => {
    expect(JSON.parse(String(init?.body))).toEqual({
      ...scope,
      purpose: "visible-pending-refresh",
      nonceFloor: floor,
    });
    return Response.json(f.handle);
  });
  f.fetcher.mockImplementationOnce(async () =>
    Response.json({ ...f.status, page: { ...f.page, nonceFloor: floor } }),
  );
  expect(
    await f.client.refreshActivityPages(scope, new AbortController().signal, "pending", floor),
  ).toEqual({ pages: [{ ...f.page, nonceFloor: floor }] });
  expect(f.ledger.map(({ method }) => method)).toEqual(["DELETE"]);
  const missing = fixture();
  await expect(
    missing.client.refreshActivityPages(scope, new AbortController().signal, "pending", floor),
  ).rejects.toThrow();
  expect(missing.ledger.map(({ method }) => method)).toEqual(["POST", "GET", "DELETE"]);
  const invalid = fixture();
  await expect(
    invalid.client.refreshActivityPages(scope, new AbortController().signal, "history", floor),
  ).rejects.toThrow();
  expect(invalid.ledger).toEqual([]);
});

it.each([
  "overlap",
  "precompleted",
  "changed-stop",
  "rejected-continuation",
  "rate_limited",
  "auth_required",
  "unavailable",
  "shifted",
  "foreign",
  "future",
] as const)("reads one bounded disposable History job with %s settlement", async (mode) => {
  const f = fixture();
  const at = new Date().toISOString();
  const source = (offset: number, nonces: number[]) =>
    safeImportPageSchema.parse({
      ...f.page,
      kind: "history",
      offset,
      retrievedAt: at,
      hasMore: true,
      nextOffset: offset + 2,
      examined: nonces.length,
      rows: nonces.map((nonce) => ({
        proposal: createProposal({
          ...scope,
          transaction: {
            to: scope.safe,
            value: "9007199254740993",
            data: "0x",
            operation: 0,
            safeTxGas: "0",
            baseGas: "0",
            gasPrice: "0",
            gasToken: scope.safe,
            refundReceiver: scope.safe,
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
          executionDate: "2099-01-01T00:00:00Z",
        },
      })),
    });
  const head = source(0, [9, 8]);
  const tail = source(2, [7, 6]);
  const anchor = tail.rows[1]?.proposal.safeTxHash;
  if (!anchor) throw new Error("Missing anchor");
  const calls: { method: string; path: string }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const method = init?.method ?? "GET";
    const path = String(input);
    calls.push({ method, path });
    if (method === "POST") {
      expect(JSON.parse(String(init?.body))).toEqual({
        ...scope,
        purpose: "visible-history-discovery",
        historyAnchors: [anchor],
      });
      return Response.json(f.handle);
    }
    if (method === "DELETE") return new Response(null, { status: 204 });
    const url = new URL(path, "https://fixture.invalid");
    expect(url.pathname).toBe(`/api/import-jobs/${f.handle.jobId}/pages`);
    if (url.searchParams.get("offset") === "0")
      return Response.json({
        ...f.status,
        page: head,
        ...(mode === "precompleted" || mode === "changed-stop"
          ? { state: "complete", discovery: "checkpoint_overlap" }
          : { state: "running" }),
      });
    expect(url.search).toBe("?kind=history&offset=2");
    const candidate =
      mode === "shifted"
        ? { ...tail, rows: head.rows }
        : mode === "foreign"
          ? { ...tail, chainId: 2 }
          : mode === "future"
            ? { ...tail, retrievedAt: "2099-01-01T00:00:00Z" }
            : mode === "rejected-continuation"
              ? { ...tail, rows: [], rejected: 2 }
              : tail;
    const refused = mode === "rate_limited" || mode === "auth_required" || mode === "unavailable";
    return Response.json({
      ...f.status,
      ...(refused ? { state: "stopped" } : {}),
      page: refused
        ? { ...tail, status: mode, rows: [], examined: 0, hasMore: false, nextOffset: null }
        : candidate,
      discovery: refused
        ? "failure"
        : mode === "changed-stop"
          ? "source_end"
          : "checkpoint_overlap",
    });
  };
  const client = createImportJobClient(fetcher, { storage: f.storage });
  const result = await client.refreshActivityPages(
    scope,
    new AbortController().signal,
    "history",
    undefined,
    [anchor],
  );
  expect(result).toEqual(
    mode === "overlap" || mode === "precompleted"
      ? { pages: [head, tail], discovery: { outcome: "checkpoint_overlap", transport: "job" } }
      : {
          pages: [head],
          discovery: {
            outcome: "failure",
            transport: "job",
            ...(mode === "rate_limited" || mode === "auth_required" || mode === "unavailable"
              ? { refusal: mode }
              : {}),
          },
        },
  );
  expect(calls).toEqual([
    { method: "POST", path: "/api/import-jobs" },
    { method: "GET", path: `/api/import-jobs/${f.handle.jobId}/pages?kind=history&offset=0` },
    { method: "GET", path: `/api/import-jobs/${f.handle.jobId}/pages?kind=history&offset=2` },
    { method: "DELETE", path: `/api/import-jobs/${f.handle.jobId}` },
  ]);
  expect(f.saved()).toBeNull();
  expect(head.rows[0]?.proposal.transaction.value).toBe("9007199254740993");
});

it("shares the original thirty-poll budget across the whole window and deletes the capability on exhaustion", async () => {
  vi.useFakeTimers();
  const f = fixture();
  const calls: string[] = [];
  const head = safeImportPageSchema.parse({
    ...f.page,
    kind: "history",
    hasMore: true,
    nextOffset: 2,
    examined: 2,
    rejected: 2,
  });
  // A clean head with two genuine canonical rows precedes the held continuation.
  const rows = [9, 8].map((nonce) => ({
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
        gasToken: scope.safe,
        refundReceiver: scope.safe,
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
      executionDate: null,
    },
  }));
  const clean = safeImportPageSchema.parse({ ...head, rejected: 0, rows });
  const client = createImportJobClient(
    async (input, init) => {
      const method = init?.method ?? "GET";
      const path = String(input);
      calls.push(`${method} ${path}`);
      if (method === "POST") return Response.json(f.handle);
      if (method === "DELETE") return new Response(null, { status: 204 });
      return Response.json({
        ...f.status,
        state: "running",
        ...(path.endsWith("offset=0") ? { page: clean } : {}),
      });
    },
    { storage: f.storage },
  );
  const read = client.refreshActivityPages(scope, new AbortController().signal, "history");
  await vi.advanceTimersByTimeAsync(30_000);
  expect(await read).toEqual({
    pages: [clean],
    discovery: { outcome: "failure", transport: "job" },
  });
  expect(calls.filter((path) => path.startsWith("GET "))).toHaveLength(30);
  expect(calls.filter((path) => path.endsWith("offset=0"))).toHaveLength(1);
  expect(calls.filter((path) => path.endsWith("offset=2"))).toHaveLength(29);
  expect(calls.at(-1)).toBe(`DELETE /api/import-jobs/${f.handle.jobId}`);
  expect(f.saved()).toBeNull();
});

it.each(["live", "precompleted", "foreign-floor", "shifted", "future", "rate_limited"] as const)(
  "reads only the admitted loaded Pending prefix with %s settlement",
  async (mode) => {
    const f = fixture();
    const at = Date.now();
    const source = (offset: number, nonces: number[]) =>
      safeImportPageSchema.parse({
        ...f.page,
        offset,
        nonceFloor: "9",
        retrievedAt: new Date(at).toISOString(),
        examined: nonces.length,
        hasMore: true,
        nextOffset: offset + 2,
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
              gasToken: "0x0000000000000000000000000000000000000000",
              refundReceiver: "0x0000000000000000000000000000000000000000",
              nonce: String(nonce),
            },
          }),
          approvalCandidates: [],
          examinedApprovals: 0,
          invalidApprovals: 0,
          unsupportedApprovals: 0,
          source: {
            isExecuted: false,
            isSuccessful: null,
            transactionHash: null,
            blockNumber: null,
            submissionDate: null,
            executionDate: null,
          },
        })),
      });
    const head = source(0, [9, 10]);
    let tail = source(2, [11, 12]);
    if (mode === "foreign-floor") tail = { ...tail, nonceFloor: "10" };
    if (mode === "shifted") tail = { ...tail, rows: head.rows };
    if (mode === "future") tail = { ...tail, retrievedAt: new Date(at + 60000).toISOString() };
    if (mode === "rate_limited")
      tail = safeImportPageSchema.parse({
        ...f.page,
        offset: 2,
        nonceFloor: "9",
        status: "rate_limited",
      });
    const calls: { method: string; path: string }[] = [];
    const fetcher: typeof fetch = async (input, init) => {
      const method = init?.method ?? "GET";
      const path = String(input);
      calls.push({ method, path });
      if (method === "POST") {
        expect(JSON.parse(String(init?.body))).toEqual({
          ...scope,
          purpose: "visible-pending-refresh",
          nonceFloor: "9",
          pendingPageLimit: 2,
        });
        return Response.json(f.handle);
      }
      if (method === "DELETE") return new Response(null, { status: 204 });
      expect(new Headers(init?.headers).get("Authorization")).toBe(`Bearer ${capability}`);
      const offset = Number(new URL(path, "https://fixture.invalid").searchParams.get("offset"));
      expect([0, 2]).toContain(offset);
      return Response.json({
        ...f.status,
        pendingPageLimit: 2,
        state:
          mode === "precompleted" || offset === 2
            ? mode === "rate_limited"
              ? "stopped"
              : "complete"
            : "running",
        page: offset === 0 ? head : tail,
      });
    };
    const client = createImportJobClient(fetcher, { storage: f.storage });
    const result = await client.refreshActivityPages(
      scope,
      new AbortController().signal,
      "pending",
      "9",
      [],
      undefined,
      2,
    );
    expect(calls.map(({ method }) => method)).toEqual(["POST", "GET", "GET", "DELETE"]);
    expect(f.saved()).toBeNull();
    if (mode === "live" || mode === "precompleted")
      expect(result).toEqual({
        pages: [head, tail],
        pendingWindow: { limit: 2, outcome: "loaded_range" },
      });
    else {
      expect(result.pages).toEqual([head]);
      expect(result.pendingWindow).toEqual({
        limit: 2,
        outcome: "failure",
        ...(mode === "rate_limited" ? { refusal: "rate_limited" } : {}),
      });
    }
  },
);

it.each(["complete", "running", "stopped"] as const)(
  "validates a precompleted three-page Pending job whose second response is %s",
  async (state) => {
    const f = fixture();
    const offsets: number[] = [];
    const proposal = createProposal({
      ...scope,
      transaction: {
        to: scope.safe,
        value: "0",
        data: "0x",
        operation: 0,
        safeTxGas: "0",
        baseGas: "0",
        gasPrice: "0",
        gasToken: "0x0000000000000000000000000000000000000000",
        refundReceiver: "0x0000000000000000000000000000000000000000",
        nonce: "9",
      },
    });
    const record = {
      proposal,
      approvalCandidates: [],
      examinedApprovals: 0,
      invalidApprovals: 0,
      unsupportedApprovals: 0,
      source: {
        isExecuted: false,
        isSuccessful: null,
        transactionHash: null,
        blockNumber: null,
        submissionDate: null,
        executionDate: null,
      },
    };
    const pages = [0, 2, 4].map((offset) =>
      safeImportPageSchema.parse({
        ...f.page,
        offset,
        nonceFloor: "9",
        hasMore: offset !== 4,
        nextOffset: offset === 4 ? null : offset + 2,
        examined: 2,
        rows: [9 + offset, 10 + offset].map((nonce) => ({
          ...record,
          proposal: createProposal({
            ...scope,
            transaction: { ...proposal.transaction, nonce: String(nonce) },
          }),
        })),
      }),
    );
    const fetcher: typeof fetch = async (input, init) => {
      if (init?.method === "POST") return Response.json(f.handle);
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      const offset = Number(
        new URL(String(input), "https://fixture.invalid").searchParams.get("offset"),
      );
      offsets.push(offset);
      return Response.json({
        ...f.status,
        state: offset === 2 ? state : "complete",
        pendingPageLimit: 3,
        page: pages.find((page) => page.offset === offset),
      });
    };
    const result = await createImportJobClient(fetcher, { storage: null }).refreshActivityPages(
      scope,
      new AbortController().signal,
      "pending",
      "9",
      [],
      undefined,
      3,
    );
    expect(offsets).toEqual(state === "complete" ? [0, 2, 4] : [0, 2]);
    expect(result.pages).toEqual(state === "complete" ? pages : pages.slice(0, 1));
    expect(result.pendingWindow).toEqual({
      limit: 3,
      outcome: state === "complete" ? "source_end" : "failure",
    });
  },
);
