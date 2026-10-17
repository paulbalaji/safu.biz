import { describe, expect, it } from "vitest";
import { zeroAddress, numberToHex } from "viem";
import { createProposal } from "./index.js";
import { safeImportPageSchema } from "./safe-import.js";
import {
  RETAINED_IMPORT_LIMITS as LIMITS,
  parseRetainedImportPage,
  retainedCaptureDescriptorSchema,
  retainedCaptureListSchema,
  retainedImportObjectName,
  retainedImportPageDigest,
  retainedTransactionReadSchema,
} from "./retained-imports.js";
const scope = { chainId: 1, safe: "0x1111111111111111111111111111111111111111" };
const proposal = createProposal({
  ...scope,
  transaction: {
    to: "0x2222222222222222222222222222222222222222",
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
const page = safeImportPageSchema.parse({
  schemaVersion: "safu.safe-import.v1",
  ...scope,
  kind: "pending",
  offset: 0,
  source: "safe-transaction-service",
  retrievedAt: "2026-10-17T00:00:00Z",
  status: "ok",
  coverage: "source-page",
  examined: 1,
  rejected: 0,
  duplicates: 0,
  nextOffset: null,
  hasMore: false,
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
});
const capture = {
  captureId: "00000000-0000-4000-8000-000000000001",
  startedAt: "2026-10-17T00:00:00Z",
  expiresAt: "2026-10-24T00:00:00Z",
  generation: 0,
  state: "partial",
  pages: [],
};

describe("retained public import schemas", () => {
  it("roundtrips exact proposal bytes and source claims through JSON", () => {
    expect(parseRetainedImportPage(JSON.parse(JSON.stringify(page)))).toEqual(page);
    const { rows, ...metadata } = page;
    expect(retainedImportPageDigest({ rows, ...metadata })).toBe(retainedImportPageDigest(page));
    expect(retainedImportPageDigest({ ...page, retrievedAt: "2026-10-17T00:00:01Z" })).not.toBe(
      retainedImportPageDigest(page),
    );
    const altered = structuredClone(page);
    if (!altered.rows[0]) throw new Error("Missing row");
    altered.rows[0].proposal.transaction.value = "2";
    expect(() => parseRetainedImportPage(altered)).toThrow(/hash does not match/);
    altered.rows[0].proposal = { ...proposal, safeTxHash: numberToHex(1, { size: 32 }) };
    expect(() => retainedImportPageDigest(altered)).toThrow();
  });
  it("binds names to a canonical configured scope and rejects private workspace data", () => {
    expect(retainedImportObjectName(scope)).toBe(`retained-imports-v1:1:${scope.safe}`);
    expect(() => retainedImportObjectName({ ...scope, name: "Private treasury" })).toThrow();
    expect(() => parseRetainedImportPage({ ...page, aliases: [] })).toThrow();
    expect(() => retainedImportObjectName({ ...scope, safe: zeroAddress })).toThrow();
    expect(() => retainedImportObjectName({ ...scope, chainId: 0 })).toThrow();
  });
  it("bounds capture lifetime and hides writer capabilities in public envelopes", () => {
    expect(retainedCaptureDescriptorSchema.parse(capture)).toEqual(capture);
    expect(() =>
      retainedCaptureDescriptorSchema.parse({ ...capture, expiresAt: "2026-10-24T00:00:00.001Z" }),
    ).toThrow(/lifetime/);
    expect(() =>
      retainedCaptureDescriptorSchema.parse({ ...capture, expiresAt: capture.startedAt }),
    ).toThrow();
    expect(() =>
      retainedCaptureListSchema.parse({
        schemaVersion: "safu.retained-captures.v1",
        scope,
        captures: [{ ...capture, capability: crypto.randomUUID() }],
      }),
    ).toThrow();
    expect(() =>
      retainedCaptureListSchema.parse({
        schemaVersion: "safu.retained-captures.v1",
        scope,
        captures: Array.from({ length: LIMITS.captures + 1 }, () => capture),
      }),
    ).toThrow();
  });
  it("refuses a cross-Safe transaction packet even when its proposal is canonical", () => {
    expect(() =>
      retainedTransactionReadSchema.parse({
        schemaVersion: "safu.retained-transaction.v1",
        scope: { ...scope, chainId: 10 },
        proposal,
        observations: [],
        nextOffset: null,
      }),
    ).toThrow(/context/);
  });
});
