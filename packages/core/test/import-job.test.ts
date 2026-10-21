import { expect, it } from "vitest";
import { zeroAddress } from "viem";
import { createProposal, decodeProposal } from "../src/index.js";
import {
  importJobCreateSchema,
  importJobHandleSchema,
  importJobPageResponseSchema,
  importJobExplanationResponseSchema,
  importJobTransferResponseSchema,
  importJobPageQuerySchema,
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

it("accepts only the exact one-page refresh purpose without weakening ordinary job scope", () => {
  expect(importJobCreateSchema.parse(scope)).toEqual(scope);
  expect(
    importJobCreateSchema.parse({ ...scope, purpose: "visible-history-refresh" }).purpose,
  ).toBe("visible-history-refresh");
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

it("keeps nonce-floor precision and confines filtered evidence to pending page zero", () => {
  const floors = ["0", "9007199254740993", ((1n << 256n) - 1n).toString()];
  for (const nonceFloor of floors) {
    const input = { ...scope, purpose: "visible-pending-refresh", nonceFloor };
    expect(importJobCreateSchema.parse(JSON.parse(JSON.stringify(input)))).toEqual(input);
    for (const purpose of [undefined, "visible-history-refresh", "visible-incoming-transfers"])
      expect(importJobCreateSchema.safeParse({ ...scope, purpose, nonceFloor }).success).toBe(
        false,
      );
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
          kind === "pending" && offset === 0,
        );
      }
  }
  for (const nonceFloor of ["01", "-1", (1n << 256n).toString(), 3, null])
    expect(
      importJobCreateSchema.safeParse({ ...scope, purpose: "visible-pending-refresh", nonceFloor })
        .success,
    ).toBe(false);
});
