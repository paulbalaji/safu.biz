import { expect, it } from "vitest";
import { zeroAddress } from "viem";
import { safeImportPageSchema } from "../src/safe-import.js";
import { createProposal, decodeProposal } from "../src/index.js";
import {
  importJobCreateSchema,
  importJobHandleSchema,
  importJobPageResponseSchema,
  importJobExplanationResponseSchema,
  importJobTransferResponseSchema,
  importJobPageQuerySchema,
  historyDiscoveryStop,
  pendingRefreshStop,
} from "../src/import-job.js";
const scope = { chainId: 1, safe: "0x1111111111111111111111111111111111111111" };
const status = {
  schemaVersion: "safu.import-job.v1",
  scope,
  state: "running",
  expiresAt: "2026-10-16T12:00:00.000Z",
};
it("bounds opaque handles and rejects unknown data, credentials and arbitrary endpoints", () => {
  const value = {
    jobId: "aa".repeat(32),
    capability: "a0dd0792-fd54-4215-bd1f-a3955725883c",
    scope,
    expiresAt: status.expiresAt,
  };
  expect(importJobHandleSchema.parse(value)).toEqual(value);
  for (const mutation of [
    { jobId: "../other" },
    { capability: "key" },
    { url: "https://provider" },
    { scope: { ...scope, rpc: "secret" } },
  ])
    expect(importJobHandleSchema.safeParse({ ...value, ...mutation }).success).toBe(false);
});
it("keeps one exact contextual page and strict local pagination", () => {
  for (let offset = 0; offset <= 18; offset += 2)
    expect(importJobPageQuerySchema.parse({ kind: "pending", offset }).offset).toBe(offset);
  for (const offset of [-2, 1, 20, "2", Infinity])
    expect(importJobPageQuerySchema.safeParse({ kind: "pending", offset }).success).toBe(false);
  const page = {
    schemaVersion: "safu.safe-import.v1",
    ...scope,
    kind: "pending",
    offset: 0,
    source: "safe-transaction-service",
    retrievedAt: status.expiresAt,
    status: "ok",
    coverage: "source-page",
    rows: [],
    examined: 0,
    rejected: 0,
    duplicates: 0,
    nextOffset: null,
    hasMore: false,
  };
  expect(importJobPageResponseSchema.safeParse({ ...status, page }).success).toBe(true);
  expect(
    importJobPageResponseSchema.safeParse({ ...status, page: { ...page, chainId: 2 } }).success,
  ).toBe(false);
  expect(importJobPageResponseSchema.safeParse({ ...status, pages: [page] }).success).toBe(false);
});
it("binds a typed explanation to the requested Safe/hash and availability", () => {
  const proposal = createProposal({
    ...scope,
    transaction: {
      to: zeroAddress,
      value: "0",
      data: "0x",
      operation: 0,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce: "0",
    },
  });
  const value = {
    ...status,
    safeTxHash: proposal.safeTxHash,
    status: "available",
    explanation: decodeProposal(proposal),
  };
  expect(importJobExplanationResponseSchema.safeParse(value).success).toBe(true);
  for (const mutation of [
    { status: "unavailable" },
    { safeTxHash: `0x${"00".repeat(32)}` },
    { scope: { ...scope, chainId: 2 } },
  ])
    expect(importJobExplanationResponseSchema.safeParse({ ...value, ...mutation }).success).toBe(
      false,
    );
});

it("binds explicit refresh purposes without weakening ordinary job scope", () => {
  expect(importJobCreateSchema.parse(scope)).toEqual(scope);
  expect(
    importJobCreateSchema.parse({
      ...scope,
      purpose: "visible-history-discovery",
      historyAnchors: [],
    }).purpose,
  ).toBe("visible-history-discovery");
  expect(
    importJobCreateSchema.parse({ ...scope, purpose: "visible-pending-refresh" }).purpose,
  ).toBe("visible-pending-refresh");
  expect(
    importJobCreateSchema.parse({ ...scope, purpose: "visible-incoming-transfers" }).purpose,
  ).toBe("visible-incoming-transfers");
  for (const data of [
    { purpose: "history" },
    { purpose: "visible-pending-refresh", offset: 2 },
    { purpose: "visible-pending-refresh", kind: "history" },
    { purpose: null },
  ])
    expect(importJobCreateSchema.safeParse({ ...scope, ...data }).success).toBe(false);
});

it("binds an incoming transfer page to the exact job scope", () => {
  const page = {
    schemaVersion: "safu.safe-transfer-activity.v1",
    ...scope,
    source: "safe-transaction-service",
    retrievedAt: status.expiresAt,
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
  expect(importJobTransferResponseSchema.safeParse({ ...status, page }).success).toBe(true);
  expect(
    importJobTransferResponseSchema.safeParse({ ...status, page: { ...page, chainId: 10 } })
      .success,
  ).toBe(false);
});

it("keeps nonce-floor precision and confines filtered evidence to bounded pending offsets", () => {
  const floors = ["0", "9007199254740993", ((1n << 256n) - 1n).toString()];
  for (const nonceFloor of floors) {
    const input = { ...scope, purpose: "visible-pending-refresh", nonceFloor };
    expect(importJobCreateSchema.parse(JSON.parse(JSON.stringify(input)))).toEqual(input);
    for (const purpose of [undefined, "visible-history-discovery", "visible-incoming-transfers"])
      expect(
        importJobCreateSchema.safeParse({
          ...scope,
          purpose,
          nonceFloor,
          ...(purpose === "visible-history-discovery" ? { historyAnchors: [] } : {}),
        }).success,
      ).toBe(false);
    for (const kind of ["pending", "history"])
      for (let offset = 0; offset <= 18; offset += 2) {
        const page = {
          schemaVersion: "safu.safe-import.v1",
          ...scope,
          kind,
          offset,
          nonceFloor,
          source: "safe-transaction-service",
          retrievedAt: status.expiresAt,
          status: "ok",
          coverage: "source-page",
          rows: [],
          examined: 0,
          rejected: 0,
          duplicates: 0,
          nextOffset: null,
          hasMore: false,
        };
        expect(importJobPageResponseSchema.safeParse({ ...status, page }).success).toBe(
          kind === "pending",
        );
      }
  }
  for (const nonceFloor of ["01", "-1", (1n << 256n).toString(), 3, null])
    expect(
      importJobCreateSchema.safeParse({ ...scope, purpose: "visible-pending-refresh", nonceFloor })
        .success,
    ).toBe(false);
});

it("validates a same-job History overlap, genuine end and bounded gap without changing evidence", () => {
  const at = "2026-10-17T12:00:00Z";
  function source(offset: number, nonces: number[], hasMore = true) {
    return safeImportPageSchema.parse({
      schemaVersion: "safu.safe-import.v1",
      ...scope,
      kind: "history",
      offset,
      source: "safe-transaction-service",
      retrievedAt: at,
      status: "ok",
      coverage: "source-page",
      rows: nonces.map((nonce) => ({
        proposal: createProposal({
          ...scope,
          transaction: {
            to: zeroAddress,
            value: "9007199254740993",
            data: "0x",
            operation: 0,
            safeTxGas: "0",
            baseGas: "0",
            gasPrice: "0",
            gasToken: zeroAddress,
            refundReceiver: zeroAddress,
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
      examined: nonces.length,
      rejected: 0,
      duplicates: 0,
      hasMore,
      nextOffset: hasMore && offset < 18 ? offset + 2 : null,
    });
  }
  const head = source(0, [9, 8]);
  const tail = source(2, [7, 6]);
  const anchor = tail.rows[1]?.proposal.safeTxHash;
  if (!anchor) throw new Error("Missing canonical anchor");
  const original = JSON.stringify([head, tail]);
  const now = Date.parse(at);
  expect(historyDiscoveryStop([head], [anchor], now)).toBeUndefined();
  expect(historyDiscoveryStop([head, tail], [anchor], now)).toBe("checkpoint_overlap");
  expect(JSON.stringify([head, tail])).toBe(original); // Future source-event dates remain qualified evidence.
  expect(historyDiscoveryStop([source(0, [9], false)], [], now)).toBe("source_end");
  const ten = Array.from({ length: 10 }, (_, index) =>
    source(index * 2, [30 - index * 2, 29 - index * 2]),
  );
  expect(ten.at(-1)).toMatchObject({ offset: 18, hasMore: true, nextOffset: null });
  expect(historyDiscoveryStop(ten, [], now)).toBe("bounded_incomplete");
  for (const invalid of [
    [head, { ...tail, chainId: 2 }],
    [head, { ...tail, offset: 4 }],
    [head, { ...tail, retrievedAt: "2026-10-17T11:59:00Z" }],
    [{ ...head, retrievedAt: "2026-10-17T12:00:01Z" }],
    [{ ...head, rejected: 1 }],
    [{ ...head, duplicates: 1 }],
    [head, source(2, [8, 7])],
    [...ten, source(18, [1], false)],
  ])
    expect(() => historyDiscoveryStop(invalid, [anchor], now)).toThrow();
  expect(() =>
    historyDiscoveryStop([head, tail], [head.rows[0]?.proposal.safeTxHash ?? anchor], now),
  ).toThrow();
});

it("refuses unbound, duplicated or oversized History stop hints and running completion claims", () => {
  const hash = `0x${"aa".repeat(32)}`;
  for (const data of [
    { purpose: "visible-history-discovery" },
    { purpose: "visible-history-discovery", historyAnchors: [hash, hash] },
    {
      purpose: "visible-history-discovery",
      historyAnchors: [hash, `0x${"bb".repeat(32)}`, `0x${"cc".repeat(32)}`],
    },
    { purpose: "visible-pending-refresh", historyAnchors: [] },
    { historyAnchors: [] },
  ])
    expect(importJobCreateSchema.safeParse({ ...scope, ...data }).success).toBe(false);
  expect(
    importJobPageResponseSchema.safeParse({ ...status, discovery: "source_end" }).success,
  ).toBe(false);
});

it("validates the loaded Pending prefix without stopping at unchanged head hashes", () => {
  const at = Date.parse("2026-10-17T12:00:00Z");
  const source = (offset: number, nonces: number[], hasMore = true) =>
    safeImportPageSchema.parse({
      schemaVersion: "safu.safe-import.v1",
      ...scope,
      kind: "pending",
      offset,
      nonceFloor: "9",
      source: "safe-transaction-service",
      retrievedAt: new Date(at).toISOString(),
      status: "ok",
      coverage: "source-page",
      examined: nonces.length,
      rejected: 0,
      duplicates: 0,
      hasMore,
      nextOffset: hasMore ? offset + 2 : null,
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
            gasToken: zeroAddress,
            refundReceiver: zeroAddress,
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
  const tail = source(2, [11, 12]);
  const before = JSON.stringify([head, tail]);
  expect(pendingRefreshStop([head], 2, at)).toBeUndefined();
  expect(pendingRefreshStop([head, tail], 2, at)).toBe("loaded_range");
  expect(pendingRefreshStop([head, source(2, [], false)], 2, at)).toBe("source_end");
  for (const wrong of [
    { ...tail, offset: 4 },
    { ...tail, nonceFloor: "8" },
    { ...tail, chainId: 10 },
    { ...tail, rows: head.rows },
    { ...tail, rejected: 1 },
    { ...tail, retrievedAt: new Date(at + 1).toISOString() },
  ])
    expect(() => pendingRefreshStop([head, wrong], 2, at)).toThrow();
  expect(() => pendingRefreshStop([head, tail], 1, at)).toThrow();
  expect(JSON.stringify([head, tail])).toBe(before);
});

it("binds a finite Pending page limit only to its explicit filtered job", () => {
  for (const pendingPageLimit of [1, 2, 10]) {
    const input = {
      ...scope,
      purpose: "visible-pending-refresh",
      nonceFloor: "9",
      pendingPageLimit,
    };
    expect(importJobCreateSchema.parse(JSON.parse(JSON.stringify(input)))).toEqual(input);
  }
  for (const pendingPageLimit of [0, 11, 1.5, "2", null])
    expect(
      importJobCreateSchema.safeParse({
        ...scope,
        purpose: "visible-pending-refresh",
        nonceFloor: "9",
        pendingPageLimit,
      }).success,
    ).toBe(false);
  for (const input of [
    { ...scope, pendingPageLimit: 2 },
    { ...scope, purpose: "visible-pending-refresh", pendingPageLimit: 2 },
    { ...scope, purpose: "visible-history-discovery", historyAnchors: [], pendingPageLimit: 2 },
  ])
    expect(importJobCreateSchema.safeParse(input).success).toBe(false);
});
