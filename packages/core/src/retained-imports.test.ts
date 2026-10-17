import { describe, expect, it } from "vitest";
import { zeroAddress, numberToHex, getAddress } from "viem";
import { createProposal } from "./index.js";
import { safeImportPageSchema } from "./safe-import.js";
import {
  RETAINED_IMPORT_LIMITS as LIMITS,
  parseRetainedImportPage,
  parseRetainedImportPageWithDigest,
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
  it("returns the canonical page and the existing digest, independently checked with Foundry cast", () => {
    // `cast keccak` over the UTF-8 bytes of this normalized public fixture JSON.
    const oracle = "0xe0c46f891dadaac4a0a73dc3f432614db7f1278dc50eea9e33b777f90a5965d2";
    const { rows, ...metadata } = page;
    const reordered = { rows, ...metadata };
    const combined = parseRetainedImportPageWithDigest(reordered);
    expect(combined).toEqual({ page, digest: oracle });
    expect(combined.digest).toBe(retainedImportPageDigest(reordered));
    expect(reordered).toEqual({ rows, ...metadata });
    expect(
      parseRetainedImportPageWithDigest({ ...page, retrievedAt: "2026-10-17T00:00:01Z" }).digest,
    ).not.toBe(oracle);
  });

  it("normalizes maximum calldata and still binds both complete proposal hashes", () => {
    const maximum = createProposal({
      ...scope,
      transaction: { ...proposal.transaction, data: `0x${"ab".repeat(128 * 1024)}` },
    });
    const second = createProposal({
      ...scope,
      transaction: { ...maximum.transaction, nonce: "8" },
    });
    const template = page.rows[0];
    if (!template) throw new Error("Missing fixture row");
    const input = {
      ...page,
      examined: 2,
      rows: [maximum, second].map((item) => ({
        ...template,
        proposal: {
          ...item,
          transaction: {
            ...item.transaction,
            data: `0x${item.transaction.data.slice(2).toUpperCase()}`,
          },
        },
      })),
    };
    const before = structuredClone(input);
    const combined = parseRetainedImportPageWithDigest(input);
    expect(combined.page.rows[0]?.proposal).toEqual(maximum);
    expect(combined.page.rows[1]?.proposal).toEqual(second);
    expect(combined.digest).toBe(retainedImportPageDigest(input));
    expect(input).toEqual(before);
    const row = input.rows[1];
    if (!row) throw new Error("Missing fixture row");
    row.proposal.transaction.value = "2";
    expect(() => parseRetainedImportPageWithDigest(input)).toThrow(/hash does not match/);
  });

  it.each([
    "signed-bytes",
    "hash",
    "signature",
    "checksum",
    "zero-owner",
    "accounting",
    "scope",
    "extra",
  ])("keeps combined parsing/digest refusal for %s", (corruption) => {
    const input = {
      ...structuredClone(page),
      rows: page.rows.map((row) => ({
        ...structuredClone(row),
        examinedApprovals: 1,
        approvalCandidates: [
          {
            owner: getAddress("0xabcdefabcdefabcdefabcdefabcdefabcdef1234"),
            signature: `0x${"0".repeat(63)}1${"0".repeat(63)}11b`,
          },
        ],
      })),
    };
    const row = input.rows[0],
      candidate = row?.approvalCandidates[0];
    if (!row || !candidate) throw new Error("Missing fixture row");
    expect(parseRetainedImportPageWithDigest(input).page.rows[0]?.approvalCandidates).toEqual(
      row.approvalCandidates,
    );
    if (corruption === "signed-bytes") row.proposal.transaction.value = "2";
    else if (corruption === "hash") row.proposal.safeTxHash = numberToHex(1, { size: 32 });
    else if (corruption === "signature") candidate.signature = "0x00";
    else if (corruption === "checksum") candidate.owner = `0xaB${candidate.owner.slice(4)}`;
    else if (corruption === "zero-owner") candidate.owner = zeroAddress;
    else if (corruption === "accounting") row.examinedApprovals = 0;
    else if (corruption === "scope") input.chainId = 10;
    if (corruption === "extra") {
      expect(() => parseRetainedImportPageWithDigest({ ...input, aliases: [] })).toThrow();
    } else {
      expect(() => parseRetainedImportPageWithDigest(input)).toThrow();
      expect(() => retainedImportPageDigest(input)).toThrow();
    }
  });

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
