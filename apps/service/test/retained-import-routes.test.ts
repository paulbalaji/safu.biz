import { describe, expect, it, vi } from "vitest";
import { zeroAddress } from "viem";
import { createProposal } from "@safu/core";
import { retainedImportObjectName } from "@safu/core/retained-imports";
import { safeImportPageSchema } from "@safu/core/safe-import";
import { createApp } from "../src/index.js";
import { RetainedImportController, type RetainedImportArchive } from "../src/retained-imports.js";

const scope = { chainId: 31337, safe: "0x1111111111111111111111111111111111111111" } as const;
const captureId = "00000000-0000-4000-8000-000000000001";
const capability = "00000000-0000-4000-8000-000000000010";
const reservationId = "00000000-0000-4000-8000-000000000020";
const started = Date.parse("2026-10-17T00:00:00Z");
const query = `chainId=${scope.chainId}&safe=${scope.safe}`;
const bindings = {
  SAFU_RPC_URLS_JSON: JSON.stringify({
    "31337": { name: "Local", rpcUrl: "http://127.0.0.1:8545" },
  }),
};
const proposal = createProposal({
  ...scope,
  transaction: {
    to: "0x2222222222222222222222222222222222222222",
    value: "1",
    data: "0x",
    operation: 0,
    nonce: "0",
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
  },
});
const page = safeImportPageSchema.parse({
  schemaVersion: "safu.safe-import.v1",
  ...scope,
  kind: "pending",
  offset: 0,
  source: "safe-transaction-service",
  retrievedAt: new Date(started).toISOString(),
  status: "ok",
  coverage: "source-page",
  rows: [
    {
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
    },
  ],
  examined: 1,
  rejected: 0,
  duplicates: 0,
  nextOffset: null,
  hasMore: false,
});
async function fixture() {
  let stored: RetainedImportArchive | undefined;
  const write = vi.fn(async (next: RetainedImportArchive | undefined) => {
    stored = next;
  });
  const values = { read: async () => stored, write };
  const alarm = vi.fn(async () => {});
  const archive = new RetainedImportController(
    {
      ...values,
      captureFence: async (selectedId) =>
        structuredClone(stored?.captures.find((capture) => capture.captureId === selectedId)),
      atomic: (action) => action(values),
      alarm,
      nextExpiry: async () => {
        const next = Math.min(
          ...(stored?.captures.map((capture) => Date.parse(capture.expiresAt)) ?? []),
        );
        return Number.isFinite(next) ? next : undefined;
      },
    },
    { confirm: async () => true },
    () => started,
  );
  async function seed(path: string, body: unknown) {
    const response = await archive.fetch(
      new Request(`https://archive${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${capability}` },
        body: JSON.stringify(body),
      }),
    );
    if (!response.ok) throw new Error(`Fixture archive failed: ${response.status}`);
  }
  await seed("/internal/captures", {
    scope,
    captureId,
    capability,
    reservationId,
    expiresAt: "2026-10-24T00:00:00Z",
  });
  await seed(`/internal/captures/${captureId}/pages`, { generation: 0, page });
  write.mockClear();
  alarm.mockClear();
  const fetcher = vi.fn((request: Request) => archive.fetch(request));
  const getByName = vi.fn(() => ({ fetch: fetcher }));
  const source = vi.fn<typeof fetch>();
  const app = createApp({ safeImportFetch: source });
  return {
    app,
    env: { ...bindings, SAFE_IMPORT_ARCHIVES: { getByName } },
    archive,
    fetcher,
    getByName,
    write,
    alarm,
    source,
  };
}
const root = "/api/retained-imports";
const capturePath = `${root}/captures/${captureId}?${query}`;
const transactionPath = `${root}/transactions/${proposal.safeTxHash}?${query}`;

describe("retained public evidence HTTP boundary", () => {
  it("advertises retained recovery only with its read binding", async () => {
    const f = await fixture();
    const [enabled, disabled] = await Promise.all([
      f.app.request("/api/chains", {}, f.env),
      f.app.request("/api/chains", {}, bindings),
    ]);
    expect(enabled.headers.get("X-Safu-Retained-Imports")).toBe("1");
    expect(disabled.headers.get("X-Safu-Retained-Imports")).toBeNull();
    expect(await enabled.json()).toEqual(await disabled.json());
    expect(f.getByName).not.toHaveBeenCalled();
  });
  it("reads canonical captures/pages/exact hashes without writer capabilities or source work", async () => {
    const f = await fixture();
    await Promise.all(
      [`${root}/captures?${query}`, `${capturePath}&kind=pending`, transactionPath].map(
        async (path) => {
          const response = await f.app.request(
            path,
            { headers: { Authorization: "Bearer caller" } },
            f.env,
          );
          expect(response.status).toBe(200);
          expect(response.headers.get("Cache-Control")).toBe("no-store");
          const text = await response.text();
          expect(text).not.toContain(capability);
          expect(text).not.toContain(reservationId);
          expect(text).not.toContain("caller");
        },
      ),
    );
    expect(f.getByName.mock.calls).toEqual(Array(3).fill([retainedImportObjectName(scope)]));
    for (const [request] of f.fetcher.mock.calls) {
      expect(request.method).toBe("GET");
      expect(request.headers.get("Authorization")).toBeNull();
      expect(new URL(request.url).origin).toBe("https://retained.internal");
    }
    expect(f.write).not.toHaveBeenCalled();
    expect(f.alarm).not.toHaveBeenCalled();
    expect(f.source).not.toHaveBeenCalled();
  });
  it("defaults to unavailable without a configured archive and refuses unconfigured chains", async () => {
    const f = await fixture();
    expect((await f.app.request(transactionPath, {}, bindings)).status).toBe(503);
    expect((await f.app.request(transactionPath.replace("31337", "12345"), {}, f.env)).status).toBe(
      404,
    );
    expect(f.getByName).not.toHaveBeenCalled();
  });
  it.each([
    `${root}/captures?${query}&chainId=31337`,
    `${root}/captures?${query}&safe=${scope.safe}`,
    `${root}/captures?${query}&capability=${capability}`,
    `${root}/captures?${query}&kind=pending`,
    capturePath.replace(captureId, "arbitrary-object"),
    `${capturePath}&offset=0`,
    `${capturePath}&kind=pending&offset=1`,
    `${capturePath}&kind=pending&offset=00`,
    transactionPath.replace(proposal.safeTxHash, "0x1234"),
    `${transactionPath}&offset=1`,
    `${transactionPath}&offset=40`,
    `${transactionPath}&url=https://attacker.invalid`,
  ])("rejects invalid selectors before namespace access: %s", async (path) => {
    const f = await fixture();
    expect((await f.app.request(path, {}, f.env)).status).toBe(400);
    expect(f.getByName).not.toHaveBeenCalled();
  });
  it.each(["POST", "DELETE", "PUT"])("never forwards public %s to a writer", async (method) => {
    const f = await fixture();
    expect((await f.app.request(transactionPath, { method }, f.env)).status).toBe(404);
    expect(f.getByName).not.toHaveBeenCalled();
  });
  it.each([
    (body: Record<string, unknown>) => ({ ...body, scope: { ...scope, chainId: 1 } }),
    (body: Record<string, unknown>) => ({ ...body, offset: 2 }),
    (body: Record<string, unknown>) => ({
      ...body,
      proposal: { ...proposal, safeTxHash: `0x${"0".repeat(64)}` },
    }),
    (body: Record<string, unknown>) => ({
      ...body,
      proposal: { ...proposal, transaction: { ...proposal.transaction, value: "2" } },
    }),
    (body: Record<string, unknown>) => ({ ...body, capability }),
  ])("refuses malformed or context-mismatched stored evidence", async (mutate) => {
    const f = await fixture();
    const original: unknown = await (
      await f.archive.fetch(
        new Request(`https://archive/transactions/${proposal.safeTxHash}?${query}&offset=0`),
      )
    ).json();
    const body = zRecord(original);
    f.fetcher.mockImplementationOnce(async () => Response.json(mutate(body)));
    expect((await f.app.request(transactionPath, {}, f.env)).status).toBe(503);
  });
  it("refuses a different capture or page instead of returning neighboring evidence", async () => {
    const f = await fixture();
    const response = await f.archive.fetch(
      new Request(`https://archive/captures/${captureId}?${query}&kind=pending&offset=0`),
    );
    const body = zRecord(await response.json());
    f.fetcher.mockImplementationOnce(async () => Response.json(body));
    expect((await f.app.request(`${capturePath}&kind=history`, {}, f.env)).status).toBe(503);
    f.fetcher.mockImplementationOnce(async () => Response.json(body));
    expect(
      (await f.app.request(capturePath.replace(captureId, capability), {}, f.env)).status,
    ).toBe(503);
  });
  it.each([false, true])("bounds and cancels oversized bodies (declared=%s)", async (declared) => {
    const f = await fixture();
    const cancel = vi.fn();
    f.fetcher.mockImplementationOnce(
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              if (!declared) controller.enqueue(new Uint8Array(1024 * 1024 + 1));
            },
            cancel,
          }),
          { headers: declared ? { "Content-Length": String(1024 * 1024 + 1) } : {} },
        ),
    );
    expect((await f.app.request(transactionPath, {}, f.env)).status).toBe(503);
    expect(cancel).toHaveBeenCalledOnce();
  });
  it("sanitizes peer failures", async () => {
    const f = await fixture();
    f.fetcher.mockImplementationOnce(async () =>
      Response.json({ secret: "peer-key" }, { status: 500 }),
    );
    const failed = await f.app.request(transactionPath, {}, f.env);
    expect(failed.status).toBe(503);
    expect(await failed.text()).not.toContain("peer-key");
  });
  it("aborts stalled response bodies without starting source work", async () => {
    const f = await fixture();
    const controller = new AbortController();
    const cancel = vi.fn();
    let entered = () => {};
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    f.fetcher.mockImplementationOnce(async () => {
      entered();
      return new Response(new ReadableStream({ cancel }));
    });
    const request = f.app.request(transactionPath, { signal: controller.signal }, f.env);
    await ready;
    controller.abort();
    expect((await request).status).toBe(504);
    expect(cancel).toHaveBeenCalledOnce();
    expect(f.source).not.toHaveBeenCalled();
  });
});

function zRecord(input: unknown): Record<string, unknown> {
  if (input === null || typeof input !== "object" || Array.isArray(input))
    throw new Error("Expected object");
  return Object.fromEntries(Object.entries(input));
}
