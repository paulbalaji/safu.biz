import { createHash } from "node:crypto";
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
  it("requires literal capture state and source-page continuation on exact-hash observations", () => {
    const row = page.rows[0];
    if (!row) throw new Error("Missing fixture row");
    const observation = {
      captureId: capture.captureId,
      captureState: "cancelled",
      expiresAt: capture.expiresAt,
      kind: page.kind,
      offset: page.offset,
      retrievedAt: page.retrievedAt,
      hasMore: true,
      record: { ...row, proposal: proposal.safeTxHash },
    };
    const packet = {
      schemaVersion: "safu.retained-transaction.v1",
      scope,
      proposal,
      offset: 0,
      observations: [observation],
      nextOffset: null,
    };
    expect(retainedTransactionReadSchema.parse(packet).observations[0]).toMatchObject({
      captureState: "cancelled",
      hasMore: true,
    });
    const { captureState: _captureState, ...withoutState } = observation;
    const { hasMore: _hasMore, ...withoutCoverage } = observation;
    expect(() =>
      retainedTransactionReadSchema.parse({ ...packet, observations: [withoutState] }),
    ).toThrow();
    expect(() =>
      retainedTransactionReadSchema.parse({ ...packet, observations: [withoutCoverage] }),
    ).toThrow();
    expect(() =>
      retainedTransactionReadSchema.parse({
        ...packet,
        observations: [{ ...observation, captureState: "unknown" }],
      }),
    ).toThrow();
    expect(() =>
      retainedTransactionReadSchema.parse({
        ...packet,
        observations: [{ ...observation, hasMore: "true" }],
      }),
    ).toThrow();
  });

  it("returns canonical page bytes and a native SHA-256 replay digest", async () => {
    // `shasum -a 256` over the normalized public fixture JSON, without a newline.
    const oracle = "0xc5327a520f75f665ec323e7b321bf7a501d8fbbe5663eb1e5e03b808135f9593";
    const { rows, ...metadata } = page;
    const reordered = { rows, ...metadata };
    const combined = await parseRetainedImportPageWithDigest(reordered);
    expect(combined).toEqual({ page, digest: oracle, byteLength: 1029 });
    expect(reordered).toEqual({ rows, ...metadata });
    expect(
      (await parseRetainedImportPageWithDigest({ ...page, retrievedAt: "2026-10-17T00:00:01Z" }))
        .digest,
    ).not.toBe(oracle);
  });

  it("normalizes maximum calldata and still binds both complete proposal hashes", async () => {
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
    const combined = await parseRetainedImportPageWithDigest(input);
    expect(combined.page.rows[0]?.proposal).toEqual(maximum);
    expect(combined.page.rows[1]?.proposal).toEqual(second);
    // `shasum -a 256` over all 526,019 normalized UTF-8 bytes, without a newline.
    expect(combined.digest).toBe(
      "0x30924cc0eb7abafbbe9b2de0446ba709670387a85d507bdcb7942db39ad98365",
    );
    expect(combined.byteLength).toBe(526019);
    expect(input).toEqual(before);
    const row = input.rows[1];
    if (!row) throw new Error("Missing fixture row");
    row.proposal.transaction.value = "2";
    await expect(parseRetainedImportPageWithDigest(input)).rejects.toThrow(/hash does not match/);
  });

  it.each(Array.from({ length: 96 }, (_, seed) => seed))(
    "matches an independent SHA-256 oracle across generated canonical pages and JSON escapes: seed %i",
    async (seed) => {
      const template = page.rows[0];
      if (!template) throw new Error("Missing fixture row");
      // Fixed valid-domain cases span empty calldata, SHA-256 block boundaries, both
      // page kinds, row counts, source claims and approval accounting, without a dependency.
      const kind = seed % 2 === 0 ? "pending" : "history";
      const rows = Array.from({ length: seed % 3 }, (_, index) => {
        const rowProposal = createProposal({
          ...scope,
          transaction: {
            ...proposal.transaction,
            nonce: String(seed * 2 + index),
            data: `0x${seed
              .toString(16)
              .padStart(2, "0")
              .repeat((seed * 137 + index) % 545)}`,
          },
        });
        const approvalCandidates = Array.from(
          { length: seed === 95 ? 256 : seed % 4 },
          (_candidate, candidate) => ({
            owner: numberToHex(candidate + 3, { size: 20 }),
            signature: `0x${"0".repeat(63)}1${"0".repeat(63)}11b`,
          }),
        );
        const examinedApprovals = Math.max(seed % 257, approvalCandidates.length);
        return {
          ...template,
          proposal: rowProposal,
          approvalCandidates,
          examinedApprovals,
          invalidApprovals: examinedApprovals - approvalCandidates.length,
          source: {
            ...template.source,
            isExecuted: kind === "history",
            isSuccessful: kind === "history" ? seed % 4 === 1 : null,
            blockNumber: kind === "history" ? String(seed) : null,
          },
        };
      });
      const normalized = safeImportPageSchema.parse({ ...page, kind, rows, examined: rows.length });
      // Escaped ASCII input is decoded before validation, and object key order
      // cannot change the normalized page's bytes or digest.
      const { rows: reorderedRows, ...metadata } = normalized;
      const input: unknown = JSON.parse(
        JSON.stringify({ rows: reorderedRows, ...metadata }).replace(
          "safe-transaction-service",
          "\\u0073afe-transaction-service",
        ),
      );
      const combined = await parseRetainedImportPageWithDigest(input);
      expect(combined.page).toEqual(normalized);
      const serialized = JSON.stringify(normalized);
      expect(combined.digest).toBe(
        `0x${createHash("sha256").update(serialized, "utf8").digest("hex")}`,
      );
      expect(combined.byteLength).toBe(Buffer.byteLength(serialized, "utf8"));
      expect(await parseRetainedImportPageWithDigest(combined.page)).toEqual(combined);
    },
  );

  it.each(["🌱", "é", "e\u0301", "\u2028", "\ud800"])(
    "refuses Unicode outside the canonical ASCII page domain: %j",
    async (text) => {
      await expect(parseRetainedImportPageWithDigest({ ...page, source: text })).rejects.toThrow();
      await expect(
        parseRetainedImportPageWithDigest({ ...page, retrievedAt: `2026-10-17T00:00:00${text}Z` }),
      ).rejects.toThrow();
      const input = structuredClone(page);
      const row = input.rows[0];
      if (!row) throw new Error("Missing fixture row");
      row.proposal.transaction.data = `0x${text}`;
      await expect(parseRetainedImportPageWithDigest(input)).rejects.toThrow();
    },
  );

  it.each([
    "signed-bytes",
    "hash",
    "signature",
    "checksum",
    "zero-owner",
    "accounting",
    "scope",
    "extra",
  ])("keeps combined parsing/digest refusal for %s", async (corruption) => {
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
    expect(
      (await parseRetainedImportPageWithDigest(input)).page.rows[0]?.approvalCandidates,
    ).toEqual(row.approvalCandidates);
    if (corruption === "signed-bytes") row.proposal.transaction.value = "2";
    else if (corruption === "hash") row.proposal.safeTxHash = numberToHex(1, { size: 32 });
    else if (corruption === "signature") candidate.signature = "0x00";
    else if (corruption === "checksum") candidate.owner = `0xaB${candidate.owner.slice(4)}`;
    else if (corruption === "zero-owner") candidate.owner = zeroAddress;
    else if (corruption === "accounting") row.examinedApprovals = 0;
    else if (corruption === "scope") input.chainId = 10;
    if (corruption === "extra") {
      await expect(parseRetainedImportPageWithDigest({ ...input, aliases: [] })).rejects.toThrow();
    } else {
      await expect(parseRetainedImportPageWithDigest(input)).rejects.toThrow();
    }
  });

  it("roundtrips exact proposal bytes and source claims through JSON", async () => {
    expect(parseRetainedImportPage(JSON.parse(JSON.stringify(page)))).toEqual(page);
    const { rows, ...metadata } = page;
    expect(await parseRetainedImportPageWithDigest({ rows, ...metadata })).toEqual(
      await parseRetainedImportPageWithDigest(page),
    );
    expect(
      (await parseRetainedImportPageWithDigest({ ...page, retrievedAt: "2026-10-17T00:00:01Z" }))
        .digest,
    ).not.toBe((await parseRetainedImportPageWithDigest(page)).digest);
    const altered = structuredClone(page);
    if (!altered.rows[0]) throw new Error("Missing row");
    altered.rows[0].proposal.transaction.value = "2";
    expect(() => parseRetainedImportPage(altered)).toThrow(/hash does not match/);
    altered.rows[0].proposal = { ...proposal, safeTxHash: numberToHex(1, { size: 32 }) };
    await expect(parseRetainedImportPageWithDigest(altered)).rejects.toThrow();
  });

  it("binds source claims and approval candidate bytes without changing the Safe hash", async () => {
    const original = await parseRetainedImportPageWithDigest(page);
    const input = structuredClone(page);
    const row = input.rows[0];
    if (!row) throw new Error("Missing fixture row");
    row.approvalCandidates = [
      {
        owner: getAddress("0xabcdefabcdefabcdefabcdefabcdefabcdef1234"),
        signature: `0x${"0".repeat(63)}1${"0".repeat(63)}11b`,
      },
    ];
    row.examinedApprovals = 1;
    const withCandidate = await parseRetainedImportPageWithDigest(input);
    expect(withCandidate.digest).not.toBe(original.digest);
    expect(withCandidate.page.rows[0]?.proposal.safeTxHash).toBe(proposal.safeTxHash);
    row.source.submissionDate = "2026-10-16T00:00:00Z";
    const withClaim = await parseRetainedImportPageWithDigest(input);
    expect(withClaim.digest).not.toBe(withCandidate.digest);
    expect(withClaim.page.rows[0]?.proposal.safeTxHash).toBe(proposal.safeTxHash);
    expect(withClaim.digest).toBe(
      `0x${createHash("sha256").update(JSON.stringify(withClaim.page), "utf8").digest("hex")}`,
    );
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
