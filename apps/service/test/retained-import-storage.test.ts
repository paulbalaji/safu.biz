import { describe, expect, it } from "vitest";
import { createProposal, type OwnerSignature } from "@safu/core";
import { safeImportPageSchema } from "@safu/core/safe-import";
import type { RetainedPageReference } from "@safu/core/retained-imports";
import { getAddress, zeroAddress } from "viem";
import { retainedImportStorage } from "../src/retained-import-storage.js";
import { RetainedImportController } from "../src/retained-imports.js";

// Model the native storage API's generic reads; records intentionally remain
// unknown so tests can exercise corrupt persisted data through the real adapter.
class MemoryTransaction implements DurableObjectTransaction {
  readonly records = new Map<string, unknown>();
  alarm: number | null = null;
  get<T>(key: string): Promise<T | undefined>;
  get<T>(keys: string[]): Promise<Map<string, T>>;
  async get<T>(key: string | string[]): Promise<T | undefined | Map<string, T>> {
    if (typeof key === "string") return structuredClone(this.records.get(key)) as T | undefined;
    return new Map(
      key
        .filter((entry) => this.records.has(entry))
        .map((entry) => [entry, structuredClone(this.records.get(entry)) as T]),
    );
  }
  async list<T>(): Promise<Map<string, T>> {
    return new Map([...this.records].map(([key, value]) => [key, structuredClone(value) as T]));
  }
  put<T>(key: string, value: T): Promise<void>;
  put<T>(entries: Record<string, T>): Promise<void>;
  async put(key: string | Record<string, unknown>, value?: unknown): Promise<void> {
    for (const [entry, stored] of typeof key === "string" ? [[key, value]] : Object.entries(key)) {
      if (typeof entry !== "string") throw new Error("Invalid fixture key");
      this.records.set(entry, structuredClone(stored));
    }
  }
  delete(key: string): Promise<boolean>;
  delete(keys: string[]): Promise<number>;
  async delete(key: string | string[]): Promise<boolean | number> {
    return typeof key === "string"
      ? this.records.delete(key)
      : key.filter((entry) => this.records.delete(entry)).length;
  }
  rollback(): void {
    throw new Error("Unexpected fixture rollback");
  }
  async getAlarm(): Promise<number | null> {
    return this.alarm;
  }
  async setAlarm(at: number | Date): Promise<void> {
    this.alarm = Number(at);
  }
  async deleteAlarm(): Promise<void> {
    this.alarm = null;
  }
}

const scope = { chainId: 1, safe: "0x1111111111111111111111111111111111111111" } as const;
const now = Date.parse("2026-10-17T00:00:00Z");
const captureId = "00000000-0000-4000-8000-000000000001";
const capability = "00000000-0000-4000-8000-000000000010";
const query = `chainId=1&safe=${scope.safe}`;
const proposal = (nonce: string) =>
  createProposal({
    ...scope,
    transaction: {
      to: "0x2222222222222222222222222222222222222222",
      value: "1",
      data: "0x",
      operation: 0,
      nonce,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
    },
  });
const selected = proposal("7"),
  neighbor = proposal("8");
const page = safeImportPageSchema.parse({
  schemaVersion: "safu.safe-import.v1",
  ...scope,
  kind: "pending",
  offset: 0,
  source: "safe-transaction-service",
  retrievedAt: new Date(now).toISOString(),
  status: "ok",
  coverage: "source-page",
  examined: 2,
  rejected: 0,
  duplicates: 0,
  nextOffset: null,
  hasMore: false,
  rows: [selected, neighbor].map((item) => ({
    proposal: item,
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
const pageWithApprovals = safeImportPageSchema.parse({
  ...page,
  rows: page.rows.map((row, index) =>
    index === 0
      ? {
          ...row,
          approvalCandidates: [
            {
              owner: getAddress("0xabcdefabcdefabcdefabcdefabcdefabcdef1234"),
              signature: `0x${"0".repeat(63)}1${"0".repeat(63)}11b`,
            },
          ],
          examinedApprovals: 1,
        }
      : row,
  ),
});
function corruptCandidate(candidate: OwnerSignature, corruption: "signature" | "checksum") {
  if (corruption === "signature") {
    candidate.signature = `0x${candidate.signature.slice(2, -2)}00`;
    return;
  }
  const index = candidate.owner.search(/[a-fA-F]/),
    character = candidate.owner[index];
  if (index < 2 || character === undefined) throw new Error("Missing checksum fixture character");
  const toggled =
    character === character.toUpperCase() ? character.toLowerCase() : character.toUpperCase();
  candidate.owner = `0x${candidate.owner.slice(2, index)}${toggled}${candidate.owner.slice(index + 1)}`;
}

async function fixture(sourcePage = page) {
  const database = new MemoryTransaction();
  const storage = retainedImportStorage({
    transaction: (action) => action(database),
    setAlarm: (at) => database.setAlarm(at),
    deleteAlarm: () => database.deleteAlarm(),
  });
  const controller = new RetainedImportController(
    storage,
    { confirm: async () => true },
    () => now,
  );
  const post = (path: string, body: unknown) =>
    controller.fetch(
      new Request(`https://archive${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${capability}` },
        body: JSON.stringify(body),
      }),
    );
  expect(
    (
      await post("/internal/captures", {
        scope,
        captureId,
        capability,
        reservationId: "00000000-0000-4000-8000-000000000020",
        expiresAt: "2026-10-24T00:00:00Z",
      })
    ).status,
  ).toBe(201);
  expect(
    (await post(`/internal/captures/${captureId}/pages`, { generation: 0, page: sourcePage }))
      .status,
  ).toBe(200);
  const read = (path: string) =>
    controller.fetch(
      new Request(`https://archive${path}${path.includes("?") ? "&" : "?"}${query}`),
    );
  return { database, storage, post, read };
}

describe("retained proposal storage validation boundaries", () => {
  it("refuses corrupt selected signed bytes on exact and page reads while unrelated exact evidence remains readable", async () => {
    const f = await fixture();
    const pagePath = `/captures/${captureId}?kind=pending&offset=0`;
    expect((await f.read(pagePath)).status).toBe(200);
    f.database.records.set(`retained-imports:proposal:${selected.safeTxHash}`, {
      ...selected,
      transaction: { ...selected.transaction, value: "2" },
    });
    expect((await f.read(`/transactions/${selected.safeTxHash}`)).ok).toBe(false);
    const pageRead = await f.read(pagePath);
    expect(pageRead.ok).toBe(false);
    const valid = await f.read(`/transactions/${neighbor.safeTxHash}`);
    expect(valid.status).toBe(200);
    expect(await valid.json()).toMatchObject({ proposal: neighbor });
  });

  it.each(["key", "scope"])(
    "still rejects a persisted proposal with a mismatched %s",
    async (mismatch) => {
      const f = await fixture();
      f.database.records.set(
        `retained-imports:proposal:${selected.safeTxHash}`,
        mismatch === "key" ? neighbor : { ...selected, safe: neighbor.transaction.to },
      );
      await expect(f.storage.read()).rejects.toThrow();
      expect((await f.read(`/transactions/${selected.safeTxHash}`)).ok).toBe(false);
    },
  );

  it.each(["signature", "checksum"] as const)(
    "refuses a corrupt selected approval %s without preventing unrelated exact reads",
    async (corruption) => {
      const f = await fixture(pageWithApprovals);
      const pagePath = `/captures/${captureId}?kind=pending&offset=0`;
      expect((await f.read(pagePath)).status).toBe(200);
      const key = `retained-imports:page:${captureId}:pending:0`;
      const stored = await f.database.get<RetainedPageReference>(key);
      const candidate = stored?.rows[0]?.approvalCandidates[0];
      if (!stored || !candidate) throw new Error("Missing stored approval fixture");
      corruptCandidate(candidate, corruption);
      f.database.records.set(key, stored);
      expect((await f.read(`/transactions/${selected.safeTxHash}`)).ok).toBe(false);
      expect((await f.read(pagePath)).ok).toBe(false);
      expect((await f.read(`/transactions/${neighbor.safeTxHash}`)).status).toBe(200);
    },
  );

  it.each(["capture-scope", "page-scope", "page-kind", "page-offset"])(
    "refuses persisted %s disagreement with the storage index/key",
    async (corruption) => {
      const f = await fixture();
      const key =
        corruption === "capture-scope"
          ? `retained-imports:capture:${captureId}`
          : `retained-imports:page:${captureId}:pending:0`;
      const stored = await f.database.get<Record<string, unknown>>(key);
      if (!stored) throw new Error("Missing stored metadata fixture");
      const changed =
        corruption === "capture-scope"
          ? { ...stored, scope: { ...scope, chainId: 2 } }
          : corruption === "page-scope"
            ? { ...stored, chainId: 2 }
            : corruption === "page-kind"
              ? { ...stored, kind: "history" }
              : { ...stored, offset: 2 };
      f.database.records.set(key, changed);
      await expect(f.storage.read()).rejects.toThrow();
      expect((await f.read(`/transactions/${selected.safeTxHash}`)).ok).toBe(false);
    },
  );

  it.each(["accounting", "zero-owner", "candidate-limit", "signature-size"])(
    "retains persisted approval %s validation",
    async (corruption) => {
      const f = await fixture(pageWithApprovals);
      const key = `retained-imports:page:${captureId}:pending:0`;
      const stored = await f.database.get<RetainedPageReference>(key);
      const row = stored?.rows[0],
        candidate = row?.approvalCandidates[0];
      if (!stored || !row || !candidate) throw new Error("Missing stored approval fixture");
      if (corruption === "accounting") row.examinedApprovals = 0;
      else if (corruption === "zero-owner") candidate.owner = zeroAddress;
      else if (corruption === "signature-size") candidate.signature = "0x00";
      else row.approvalCandidates = Array.from({ length: 257 }, () => ({ ...candidate }));
      f.database.records.set(key, stored);
      await expect(f.storage.read()).rejects.toThrow();
    },
  );

  it.each(["signature", "checksum"] as const)(
    "continues to reject an invalid incoming approval %s before storage changes",
    async (corruption) => {
      const f = await fixture(pageWithApprovals),
        before = structuredClone(f.database.records);
      const forged = structuredClone(pageWithApprovals),
        candidate = forged.rows[0]?.approvalCandidates[0];
      if (!candidate) throw new Error("Missing incoming approval fixture");
      corruptCandidate(candidate, corruption);
      expect(
        (await f.post(`/internal/captures/${captureId}/pages`, { generation: 0, page: forged }))
          .status,
      ).toBe(400);
      expect(f.database.records).toEqual(before);
      expect((await f.read(`/transactions/${selected.safeTxHash}`)).status).toBe(200);
    },
  );

  it("continues to reject forged incoming proposals without changing persisted evidence", async () => {
    const f = await fixture(),
      before = structuredClone(f.database.records);
    const forged = structuredClone(page);
    const row = forged.rows[0];
    if (!row) throw new Error("Missing fixture row");
    row.proposal.transaction.value = "2";
    expect(
      (await f.post(`/internal/captures/${captureId}/pages`, { generation: 0, page: forged }))
        .status,
    ).toBe(400);
    expect(f.database.records).toEqual(before);
    expect((await f.read(`/transactions/${selected.safeTxHash}`)).status).toBe(200);
  });
});
