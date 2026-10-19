import { describe, expect, it, vi } from "vitest";
import { createProposal, type SafeProposal } from "@safu/core";
import {
  RETAINED_IMPORT_LIMITS as LIMITS,
  parseRetainedImportPageWithDigest,
} from "@safu/core/retained-imports";
import { safeImportPageSchema, type SafeImportPage } from "@safu/core/safe-import";
import { zeroAddress } from "viem";
import { RetainedImportController } from "../src/retained-imports.js";
import { memoryRetainedStorage } from "./retained-import-storage-memory.js";

const INDEX = "retained-imports:index:v2";
const scope = { chainId: 1, safe: "0x1111111111111111111111111111111111111111" } as const;
const started = Date.parse("2026-10-17T00:00:00Z");
const captureIds = [
  "00000000-0000-4000-8000-000000000001",
  "00000000-0000-4000-8000-000000000002",
] as const;
const capability = "00000000-0000-4000-8000-000000000010";
const reservationId = "00000000-0000-4000-8000-000000000020";
const encodedBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
function proposal(nonce: number): SafeProposal {
  return createProposal({
    ...scope,
    transaction: {
      to: "0x2222222222222222222222222222222222222222",
      value: "1",
      data: "0x",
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
function page(rows: SafeProposal[], kind: "pending" | "history" = "pending"): SafeImportPage {
  return safeImportPageSchema.parse({
    schemaVersion: "safu.safe-import.v1",
    ...scope,
    kind,
    offset: 0,
    source: "safe-transaction-service",
    retrievedAt: new Date(started).toISOString(),
    status: "ok",
    coverage: "source-page",
    examined: rows.length,
    rejected: 0,
    duplicates: 0,
    nextOffset: null,
    hasMore: false,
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
  });
}
function fixture() {
  let now = started;
  const { database, storage } = memoryRetainedStorage();
  const controller = new RetainedImportController(
    storage,
    { confirm: async () => true },
    () => now,
  );
  const capture = (position: 0 | 1, expiresAt = started + LIMITS.ttlMs) => ({
    scope,
    captureId: captureIds[position],
    capability,
    reservationId,
    expiresAt: new Date(expiresAt).toISOString(),
  });
  async function post(path: string, body: unknown, token = capability, signal?: AbortSignal) {
    return controller.fetch(
      new Request(`https://archive${path}`, {
        method: "POST",
        ...(signal ? { signal } : {}),
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      }),
    );
  }
  const begin = (position: 0 | 1, expiresAt?: number) =>
    post("/internal/captures", capture(position, expiresAt));
  const append = (position: 0 | 1, source: SafeImportPage) =>
    post(`/internal/captures/${captureIds[position]}/pages`, { generation: 0, page: source });
  const query = `chainId=1&safe=${scope.safe}`;
  return {
    database,
    storage,
    controller,
    capture,
    post,
    begin,
    append,
    read: (path: string) =>
      controller.fetch(
        new Request(`https://archive${path}${path.includes("?") ? "&" : "?"}${query}`),
      ),
    now: (value: number) => {
      now = value;
    },
  };
}
function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}
function assertLedger(records: Map<string, unknown>) {
  const index = structuredClone(records.get(INDEX)) as {
    schemaVersion: string;
    scope: unknown;
    captures: { captureId: string; recordBytes: number; pageRecordsBytes: number }[];
    proposals: { safeTxHash: string; proposalBytes: number; observationsBytes: number }[];
    storedBytes: number;
  };
  const expected =
    encodedBytes(index) +
    index.captures.reduce((total, entry) => {
      const value = records.get(`retained-imports:capture:${entry.captureId}`);
      expect(encodedBytes(value)).toBe(entry.recordBytes);
      const capture = value as { pages: { kind: string; offset: number; recordBytes: number }[] };
      const pageBytes = capture.pages.reduce((subtotal, pageMetadata) => {
        const pageValue = records.get(
          `retained-imports:page:${entry.captureId}:${pageMetadata.kind}:${pageMetadata.offset}`,
        );
        expect(encodedBytes(pageValue)).toBe(pageMetadata.recordBytes);
        return subtotal + encodedBytes(pageValue);
      }, 0);
      expect(entry.pageRecordsBytes).toBe(pageBytes);
      return total + encodedBytes(value) + pageBytes;
    }, 0) +
    index.proposals.reduce((total, entry) => {
      const proposalValue = records.get(`retained-imports:proposal:${entry.safeTxHash}`);
      const observationValue = records.get(`retained-imports:observations:${entry.safeTxHash}`);
      expect(encodedBytes(proposalValue)).toBe(entry.proposalBytes);
      expect(encodedBytes(observationValue)).toBe(entry.observationsBytes);
      return total + encodedBytes(proposalValue) + encodedBytes(observationValue);
    }, 0);
  expect(index.storedBytes).toBe(expected);
  expect(index.storedBytes).toBeLessThanOrEqual(LIMITS.storedBytes);
}

describe("retained import targeted storage", () => {
  it("derives stored bytes and replay identity from the canonical page, not caller digest fields", async () => {
    const f = fixture();
    await f.begin(0);
    const source = page([proposal(7), proposal(8)]);
    const expected = await parseRetainedImportPageWithDigest(source);
    const input = {
      captureId: captureIds[0],
      generation: 0,
      authorization: `Bearer ${capability}`,
      now: () => started,
      page: source,
      signal: new AbortController().signal,
      digest: `0x${"00".repeat(32)}`,
      pageBytes: 0,
    };
    await f.storage.append(input);
    const after = structuredClone(f.database.records);
    const replay = { ...input, digest: `0x${"ff".repeat(32)}`, pageBytes: 1 };
    await f.storage.append(replay);
    expect(f.database.records).toEqual(after);
    const capture = await f.database.get<{ pages: { digest: string; pageBytes: number }[] }>(
      `retained-imports:capture:${captureIds[0]}`,
    );
    expect(capture?.pages[0]).toMatchObject({
      digest: expected.digest,
      pageBytes: expected.byteLength,
    });
    const response = await f.read(`/captures/${captureIds[0]}?kind=pending&offset=0`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ page: expected.page });
    expect(
      JSON.stringify(
        (await f.storage.capture(scope, captureIds[0], { kind: "pending", offset: 0 }, started))
          .page,
      ),
    ).toBe(JSON.stringify(expected.page));
    assertLedger(f.database.records);
  });

  it.each(["hash", "checksum", "last-candidate", "metadata"] as const)(
    "refuses direct storage admission with invalid %s without writing",
    async (invalid) => {
      const f = fixture();
      await f.begin(0);
      const source = page([proposal(7), proposal(8)]);
      const last = source.rows[1];
      if (!last) throw new Error("Missing second row");
      const raw = {
        ...source,
        rows: [
          source.rows[0],
          {
            ...last,
            ...(invalid === "hash"
              ? { proposal: { ...last.proposal, safeTxHash: `0x${"ff".repeat(32)}` } }
              : {}),
            ...(invalid === "checksum"
              ? {
                  proposal: {
                    ...last.proposal,
                    safe: "0x52908400098527886e0F7030069857D2E4169EE7",
                  },
                }
              : {}),
            ...(invalid === "last-candidate"
              ? {
                  examinedApprovals: 1,
                  approvalCandidates: [{ owner: scope.safe, signature: "0x01" }],
                }
              : {}),
            ...(invalid === "metadata"
              ? {
                  source: {
                    ...last.source,
                    approvalMetadata: [
                      {
                        owner: scope.safe,
                        signatureHash: "0x01",
                        submissionDate: new Date(started).toISOString(),
                      },
                    ],
                  },
                }
              : {}),
          },
        ],
      };
      const before = structuredClone(f.database.records);
      await expect(
        f.storage.append({
          captureId: captureIds[0],
          generation: 0,
          authorization: `Bearer ${capability}`,
          now: () => started,
          page: raw,
          signal: new AbortController().signal,
        }),
      ).rejects.toThrow();
      expect(f.database.records).toEqual(before);
    },
  );

  it("owns the canonical page and admission context before awaiting its digest", async () => {
    const f = fixture();
    await f.begin(0);
    const source = page([proposal(7)]);
    const expected = await parseRetainedImportPageWithDigest(source);
    const entered = deferred();
    const release = deferred();
    const original = crypto.subtle.digest.bind(crypto.subtle);
    const digest = vi
      .spyOn(crypto.subtle, "digest")
      .mockImplementationOnce(async (algorithm, data) => {
        entered.resolve();
        await release.promise;
        return original(algorithm, data);
      });
    const input = {
      captureId: String(captureIds[0]),
      generation: 0,
      authorization: `Bearer ${capability}`,
      now: () => started,
      page: source,
      signal: new AbortController().signal,
    };
    const pending = f.storage.append(input);
    try {
      await entered.promise;
      source.rows.length = 0;
      source.safe = "0x2222222222222222222222222222222222222222";
      input.captureId = captureIds[1];
      input.generation = 99;
      input.authorization = "Bearer different";
      release.resolve();
      await pending;
      const result = await f.storage.capture(
        scope,
        captureIds[0],
        { kind: "pending", offset: 0 },
        started,
      );
      expect(result.page).toEqual(expected.page);
      assertLedger(f.database.records);
    } finally {
      release.resolve();
      digest.mockRestore();
    }
  });

  it.each(["abort", "expiry"] as const)("refuses %s occurring during digest work", async (stop) => {
    const f = fixture();
    await f.begin(0);
    let now = started;
    const abort = new AbortController();
    const entered = deferred();
    const release = deferred();
    const original = crypto.subtle.digest.bind(crypto.subtle);
    const digest = vi
      .spyOn(crypto.subtle, "digest")
      .mockImplementationOnce(async (algorithm, data) => {
        entered.resolve();
        await release.promise;
        return original(algorithm, data);
      });
    const before = structuredClone(f.database.records);
    const pending = f.storage.append({
      captureId: captureIds[0],
      generation: 0,
      authorization: `Bearer ${capability}`,
      now: () => now,
      page: page([proposal(7)]),
      signal: abort.signal,
    });
    const refusal = expect(pending).rejects.toThrow();
    try {
      await entered.promise;
      if (stop === "abort") abort.abort();
      else now += LIMITS.ttlMs;
      release.resolve();
      await refusal;
      expect(f.database.records).toEqual(before);
    } finally {
      release.resolve();
      digest.mockRestore();
    }
  });

  it.each(["exact", "above"] as const)(
    "%s declared stored-byte limit is enforced by the actual v2 index reader",
    async (boundary) => {
      const { database, storage } = memoryRetainedStorage();
      const captureId = "00000000-0000-4000-8000-000000000099";
      const target = LIMITS.storedBytes + (boundary === "above" ? 1 : 0);
      let pageRecordsBytes = target - 1;
      let raw: Record<string, unknown> | undefined;
      for (let attempt = 0; attempt < 10; attempt += 1) {
        const projection = {
          schemaVersion: "safu.retained-import-index.v2",
          scope,
          captures: [{ captureId, recordBytes: 1, pageRecordsBytes }],
          proposals: [],
        };
        raw = { ...projection, storedBytes: target };
        const next = target - encodedBytes(raw) - 1;
        if (next === pageRecordsBytes) break;
        pageRecordsBytes = next;
      }
      if (!raw) throw new Error("Missing exact stored-byte boundary fixture");
      expect(encodedBytes(raw) + 1 + pageRecordsBytes).toBe(target);
      database.records.set(INDEX, raw);
      const read = storage.captureFence("00000000-0000-4000-8000-000000000098");
      if (boundary === "exact") expect(await read).toBeUndefined();
      else await expect(read).rejects.toThrow();
    },
  );

  it("keeps one canonical proposal and page body with referenced observations", async () => {
    const f = fixture();
    const shared = proposal(7);
    await f.begin(0);
    await f.append(0, page([shared]));
    assertLedger(f.database.records);
    await f.begin(1);
    await f.append(1, page([shared], "history"));
    assertLedger(f.database.records);
    expect(
      [...f.database.records.keys()].filter((key) => key.startsWith("retained-imports:proposal:")),
    ).toHaveLength(1);
    expect(
      [...f.database.records.keys()].filter((key) => key.startsWith("retained-imports:page:")),
    ).toHaveLength(2);
    const observations = [...f.database.records.entries()].find(([key]) =>
      key.startsWith("retained-imports:observations:"),
    )?.[1] as { references: unknown[] };
    expect(observations.references).toHaveLength(2);
  });

  it("reads only capture metadata for lists and only selected page dependencies for a page", async () => {
    const f = fixture();
    const selected = proposal(7),
      unrelated = proposal(8);
    await f.begin(0);
    await f.append(0, page([selected]));
    await f.begin(1);
    await f.append(1, page([unrelated], "history"));
    f.database.reads.length = 0;
    expect((await f.read("/captures")).status).toBe(200);
    const listKeys = f.database.reads.flat();
    expect(listKeys).toContain(INDEX);
    expect(listKeys.filter((key) => key.startsWith("retained-imports:capture:"))).toHaveLength(2);
    expect(listKeys.some((key) => key.startsWith("retained-imports:page:"))).toBe(false);
    expect(listKeys.some((key) => key.startsWith("retained-imports:proposal:"))).toBe(false);

    f.database.reads.length = 0;
    expect((await f.read(`/captures/${captureIds[0]}?kind=pending&offset=0`)).status).toBe(200);
    const pageKeys = f.database.reads.flat();
    expect(pageKeys).toContain(`retained-imports:page:${captureIds[0]}:pending:0`);
    expect(pageKeys).toContain(`retained-imports:proposal:${selected.safeTxHash}`);
    expect(pageKeys).not.toContain(`retained-imports:proposal:${unrelated.safeTxHash}`);
  });

  it("loads only the selected proposal observations and their bounded page references", async () => {
    const f = fixture();
    const selected = proposal(7),
      unrelated = proposal(8);
    await f.begin(0);
    await f.append(0, page([selected, unrelated]));
    f.database.reads.length = 0;
    expect((await f.read(`/transactions/${selected.safeTxHash}?offset=0`)).status).toBe(200);
    const keys = f.database.reads.flat();
    expect(keys).toContain(`retained-imports:observations:${selected.safeTxHash}`);
    expect(keys).not.toContain(`retained-imports:observations:${unrelated.safeTxHash}`);
    expect(keys).not.toContain(`retained-imports:proposal:${unrelated.safeTxHash}`);
  });

  it.each(["size", "scope", "digest", "reference"] as const)(
    "refuses selected %s disagreement without returning partial evidence",
    async (kind) => {
      const f = fixture();
      const selected = proposal(7);
      await f.begin(0);
      await f.append(0, page([selected]));
      if (kind === "size") {
        const index = f.database.records.get(INDEX) as {
          proposals: { proposalBytes: number }[];
          storedBytes: number;
        };
        const next = structuredClone(index);
        const proposalEntry = next.proposals[0];
        if (!proposalEntry) throw new Error("Missing proposal size fixture");
        proposalEntry.proposalBytes += 1;
        next.storedBytes += 1;
        f.database.records.set(INDEX, next);
      } else if (kind === "scope") {
        const key = `retained-imports:proposal:${selected.safeTxHash}`;
        const saved = f.database.records.get(key) as SafeProposal;
        f.database.records.set(key, { ...saved, chainId: 2 });
      } else if (kind === "digest") {
        const key = `retained-imports:capture:${captureIds[0]}`;
        const saved = structuredClone(f.database.records.get(key)) as {
          pages: { referenceDigest: string }[];
        };
        const firstPage = saved.pages[0];
        if (!firstPage) throw new Error("Missing page digest fixture");
        firstPage.referenceDigest = `0x${"f".repeat(64)}`;
        f.database.records.set(key, saved);
      } else {
        const key = `retained-imports:observations:${selected.safeTxHash}`;
        const saved = structuredClone(f.database.records.get(key)) as {
          references: { rowIndex: number }[];
        };
        const firstReference = saved.references[0];
        if (!firstReference) throw new Error("Missing observation reference fixture");
        firstReference.rowIndex = 1;
        f.database.records.set(key, saved);
      }
      expect((await f.read(`/transactions/${selected.safeTxHash}?offset=0`)).status).toBe(
        kind === "scope" ? 400 : 503,
      );
    },
  );

  it("expires one capture by metadata and retains shared proposal bodies for live observations", async () => {
    const f = fixture();
    const shared = proposal(7);
    await f.begin(0, started + 1000);
    await f.append(0, page([shared]));
    await f.begin(1, started + 2000);
    await f.append(1, page([shared], "history"));
    f.database.reads.length = 0;
    f.now(started + 1000);
    await f.controller.alarm();
    assertLedger(f.database.records);
    expect(f.database.records.has(`retained-imports:capture:${captureIds[0]}`)).toBe(false);
    expect(f.database.records.has(`retained-imports:capture:${captureIds[1]}`)).toBe(true);
    expect(f.database.records.has(`retained-imports:proposal:${shared.safeTxHash}`)).toBe(true);
    const readKeys = f.database.reads.flat();
    expect(readKeys.some((key) => key.startsWith("retained-imports:page:"))).toBe(false);
    expect(readKeys.some((key) => key.startsWith("retained-imports:proposal:"))).toBe(false);
  });

  it("rejects a forged proposal hash without changing the byte ledger", async () => {
    const f = fixture();
    const selected = proposal(7);
    await f.begin(0);
    await f.append(0, page([selected]));
    const before = structuredClone(f.database.records);
    const conflicting = { ...selected, transaction: { ...selected.transaction, value: "2" } };
    const forged = safeImportPageSchema.parse({
      ...page([selected]),
      kind: "history",
      rows: [{ ...page([selected], "history").rows[0], proposal: conflicting }],
    });
    expect((await f.append(0, forged)).status).toBe(400);
    expect(f.database.records).toEqual(before);
  });

  it.each(
    (["create", "append", "finish"] as const).flatMap((operation) =>
      (["abort", "expiry"] as const).map((transition) => ({ operation, transition })),
    ),
  )(
    "does not commit $operation after a held storage read crosses $transition",
    async ({ operation, transition }) => {
      const f = fixture(),
        control = new AbortController();
      if (operation !== "create") await f.begin(0);
      const before = structuredClone(f.database.records),
        writes = f.database.writes.length,
        deletes = f.database.deletes.length;
      let entered = () => {},
        release = () => {};
      const held = new Promise<void>((resolve) => {
          entered = resolve;
        }),
        wait = new Promise<void>((resolve) => {
          release = resolve;
        });
      let indexReads = 0;
      f.database.beforeGet = async (keys) => {
        if (!keys.includes(INDEX)) return;
        indexReads += 1;
        if (indexReads !== (operation === "append" ? 2 : 1)) return;
        entered();
        await wait;
      };
      const pending =
        operation === "create"
          ? f.post("/internal/captures", f.capture(0), capability, control.signal)
          : operation === "append"
            ? f.post(
                `/internal/captures/${captureIds[0]}/pages`,
                { generation: 0, page: page([proposal(7)]) },
                capability,
                control.signal,
              )
            : f.post(
                `/internal/captures/${captureIds[0]}/seal`,
                { generation: 0 },
                capability,
                control.signal,
              );
      await held;
      if (transition === "abort") control.abort(new Error("synthetic abort"));
      else f.now(started + LIMITS.ttlMs);
      release();
      const result = await pending;
      f.database.beforeGet = undefined;
      expect(result.ok).toBe(false);
      expect(f.database.records).toEqual(before);
      expect(f.database.writes).toHaveLength(writes);
      expect(f.database.deletes).toHaveLength(deletes);
    },
  );

  it.each(["create", "append", "finish"] as const)(
    "rolls back the real %s transaction when persistence fails after put",
    async (operation) => {
      const f = fixture();
      if (operation !== "create") await f.begin(0);
      const before = structuredClone(f.database.records);
      f.database.afterPut = async () => {
        throw new Error("synthetic post-put failure");
      };
      const result =
        operation === "create"
          ? await f.begin(0)
          : operation === "append"
            ? await f.append(0, page([proposal(7)]))
            : await f.post(`/internal/captures/${captureIds[0]}/seal`, { generation: 0 });
      f.database.afterPut = undefined;
      expect(result.status).toBe(503);
      expect(f.database.records).toEqual(before);
    },
  );

  it("rolls back real expiry puts and deletes when the delete step fails", async () => {
    const f = fixture();
    await f.begin(0, started + 1000);
    await f.append(0, page([proposal(7)]));
    await f.begin(1, started + 2000);
    await f.append(1, page([proposal(7)], "history"));
    const before = structuredClone(f.database.records);
    f.database.afterDelete = async () => {
      throw new Error("synthetic post-delete failure");
    };
    f.now(started + 1000);
    await expect(f.controller.alarm()).rejects.toThrow("synthetic post-delete failure");
    f.database.afterDelete = undefined;
    expect(f.database.records).toEqual(before);
  });
});
