import { describe, expect, it, vi } from "vitest";
import { hashTypedData, numberToHex, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createProposal, safeTypedData } from "../src/index.js";
import {
  normalizeSafeImportPage,
  normalizeSafeImportTransaction,
  safeImportTransactionSchema,
  recoverSafeImportApprovals,
  safeImportPageSchema,
  safeImportQuerySchema,
  safeImportRowSchema,
  SAFE_IMPORT_LIMITS,
  SafeImportError,
} from "../src/safe-import.js";

const safe = "0x1111111111111111111111111111111111111111";
const other = "0x2222222222222222222222222222222222222222";
const stamp = "2026-10-16T12:00:00.000Z";
const query = { chainId: 31337, safe, kind: "pending", offset: 0 } as const;
const alice = privateKeyToAccount(numberToHex(1, { size: 32 }));
const bob = privateKeyToAccount(numberToHex(2, { size: 32 }));
const base = createProposal({
  chainId: query.chainId,
  safe,
  transaction: {
    to: other,
    value: "7",
    data: "0x010203",
    operation: 0,
    safeTxGas: "17",
    baseGas: "18",
    gasPrice: "19",
    gasToken: other,
    refundReceiver: alice.address,
    nonce: "3",
  },
});
function rawRow(proposal = base, confirmations: unknown[] = []) {
  return {
    safe: proposal.safe,
    ...proposal.transaction,
    safeTxHash: proposal.safeTxHash,
    confirmations,
    isExecuted: false,
    isSuccessful: null,
    transactionHash: null,
    blockNumber: null,
    submissionDate: stamp,
    executionDate: null,
    origin: "ignored",
    dataDecoded: { ignored: "untrusted" },
  };
}
function page(rows: unknown[] = [rawRow()], count = rows.length, next: string | null = null) {
  return { count, next, previous: "ignored", results: rows };
}
function normalized(confirmations: unknown[] = []) {
  const row = normalizeSafeImportPage(page([rawRow(base, confirmations)]), query, stamp).rows[0];
  if (!row) throw new Error("Missing test row");
  return row;
}
async function approval(account = alice, proposal = base) {
  return {
    owner: account.address,
    signature: await account.signTypedData(safeTypedData(proposal)),
    signatureType: "EOA",
  };
}
async function nativeApproval(account = alice, proposal = base) {
  const signature = await account.signMessage({ message: { raw: proposal.safeTxHash } });
  return {
    owner: account.address,
    signature: `0x${signature.slice(2, -2)}${(
      Number.parseInt(signature.slice(-2), 16) + 4
    ).toString(16)}`,
    signatureType: "ETH_SIGN",
  } as const;
}
const a = await approval();
const b = await approval(bob);
const nativeA = await nativeApproval();
const aSignatureHash = "0x49e8d329aefc88138ec219e281024b48ec154d87efb1dc6b8dd45418f1695119";
const bSignatureHash = "0xaa289921b7e6200383667876049fca510a08cb9c577940938ad64673c5f9b1c9";
const nativeASignatureHash = "0xd7e57c3f98b2a4f4dae4e333959906b862c5094a5bea6d25a4f1e06fce4b0841";

describe("one hash-bound pending source observation", () => {
  const selected = { chainId: query.chainId, safe, safeTxHash: base.safeTxHash };
  it("shares full canonical fields and preserves approval accounting without claiming quorum", async () => {
    const observed = normalizeSafeImportTransaction(
      rawRow(base, [
        a,
        b,
        a,
        { ...b, signatureType: "CONTRACT_SIGNATURE" },
        { ...b, signature: "0x" },
      ]),
      selected,
      stamp,
    );
    expect(observed.row?.proposal).toEqual(base);
    expect(observed.row).toMatchObject({
      examinedApprovals: 5,
      invalidApprovals: 1,
      unsupportedApprovals: 1,
    });
    expect(observed.row?.approvalCandidates).toHaveLength(3);
    expect((await recoverSafeImportApprovals(observed.row)).signatures).toHaveLength(2);
    expect(JSON.stringify(observed)).not.toMatch(/quorum|confirmationsRequired|ignored/);
  });
  it("refuses other Safe, chain, hash, executed rows and forged signed fields", () => {
    const fields = Object.keys(base.transaction);
    for (const patch of [
      { safe: other },
      { safeTxHash: `0x${"ab".repeat(32)}` },
      { isExecuted: true },
      ...fields.map((field) => ({
        [field]:
          field === "operation"
            ? 1
            : field === "data"
              ? "0xab"
              : field === "to" || field === "gasToken" || field === "refundReceiver"
                ? safe
                : "987",
      })),
    ]) {
      expect(() =>
        normalizeSafeImportTransaction({ ...rawRow(), ...patch }, selected, stamp),
      ).toThrow(SafeImportError);
    }
    expect(() =>
      normalizeSafeImportTransaction(rawRow(), { ...selected, chainId: 1 }, stamp),
    ).toThrow(SafeImportError);
  });
  it("requires observation dates and consistent status, scope and row", () => {
    const observed = normalizeSafeImportTransaction(rawRow(), selected, stamp);
    expect(
      safeImportTransactionSchema.safeParse({ ...observed, retrievedAt: undefined }).success,
    ).toBe(false);
    expect(
      safeImportTransactionSchema.safeParse({ ...observed, status: "unavailable" }).success,
    ).toBe(false);
    expect(safeImportTransactionSchema.safeParse({ ...observed, row: null }).success).toBe(false);
    expect(safeImportTransactionSchema.safeParse({ ...observed, safe: other }).success).toBe(false);
    expect(() =>
      normalizeSafeImportTransaction(
        rawRow(
          base,
          Array.from({ length: 257 }, () => a),
        ),
        selected,
        stamp,
      ),
    ).toThrow(SafeImportError);
  });
});

describe("source snapshot canonicalization", () => {
  it("retains every signed field and only whitelisted source claims, JSON-safe", () => {
    const result = normalizeSafeImportPage(page(), query, stamp);
    expect(result.rows[0]?.proposal).toEqual(base);
    expect(result.rows[0]?.source).toEqual({
      isExecuted: false,
      isSuccessful: null,
      transactionHash: null,
      blockNumber: null,
      submissionDate: stamp,
      executionDate: null,
    });
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
    expect(JSON.stringify(result)).not.toContain("ignored");
  });
  it("binds optional source dates to exact accepted signatures using fixed Keccak fixtures", async () => {
    expect(a.signature).toBe(
      "0x29157ac6fb46516c096e77c34d008a3d9471f831b5ade937c2fd29cba26a8f8f67f881ec167460d65acb3ff2d561c25dd8110c2b1f580604cf3a734dee7197ec1b",
    );
    expect(a.signature).toHaveLength(132);
    const bDate = "2026-10-16T12:01:00.000Z";
    const nativeDate = "2026-10-16T12:02:00.000Z";
    const typedDate = "2026-10-16T12:03:00.000Z";
    const conflictingDate = "2026-10-16T12:04:00.000Z";
    const input = [
      { ...a, signatureType: "APPROVED_HASH", submissionDate: stamp },
      { ...a, owner: "malformed", submissionDate: stamp },
      { ...b, submissionDate: bDate },
      { ...nativeA, submissionDate: nativeDate },
      { ...a, submissionDate: typedDate },
      { ...a, submissionDate: conflictingDate },
    ];
    const result = normalizeSafeImportPage(
      page([{ ...rawRow(base, input), proposer: bob.address }]),
      query,
      stamp,
    );
    const row = result.rows[0];
    expect(row?.source).toMatchObject({
      proposer: bob.address,
      approvalMetadata: [
        { owner: bob.address, signatureHash: bSignatureHash, submissionDate: bDate },
        {
          owner: alice.address,
          signatureHash: nativeASignatureHash,
          submissionDate: nativeDate,
        },
        { owner: alice.address, signatureHash: aSignatureHash, submissionDate: typedDate },
        { owner: alice.address, signatureHash: aSignatureHash, submissionDate: conflictingDate },
      ],
    });
    expect(row).toMatchObject({
      examinedApprovals: 6,
      invalidApprovals: 1,
      unsupportedApprovals: 1,
    });
    const recovered = await recoverSafeImportApprovals(row);
    expect(recovered).toMatchObject({
      examinedApprovals: 6,
      invalidApprovals: 1,
      unsupportedApprovals: 1,
      duplicates: 2,
    });
    for (const signature of recovered.signatures) {
      const signatureHash =
        signature.signature === nativeA.signature ? nativeASignatureHash : bSignatureHash;
      expect(row?.source.approvalMetadata).toContainEqual({
        owner: signature.owner,
        signatureHash,
        submissionDate: signature.owner === alice.address ? nativeDate : bDate,
      });
    }
  });
  it("omits malformed optional attribution without rejecting or changing approval accounting", async () => {
    await Promise.all(
      [undefined, null, zeroAddress, "malformed"].map(async (proposer) => {
        const result = normalizeSafeImportPage(
          page([
            {
              ...rawRow(base, [
                { ...a, submissionDate: undefined },
                { ...b, submissionDate: null },
                { ...nativeA, submissionDate: "not-a-date" },
              ]),
              proposer,
            },
          ]),
          query,
          stamp,
        );
        const row = result.rows[0];
        expect(row?.source).not.toHaveProperty("proposer");
        expect(row?.source).not.toHaveProperty("approvalMetadata");
        expect(row).toMatchObject({
          examinedApprovals: 3,
          invalidApprovals: 0,
          unsupportedApprovals: 0,
        });
        expect((await recoverSafeImportApprovals(row)).signatures).toHaveLength(2);
      }),
    );
  });
  it("hydrates legacy pages and bounds a maximum optional-metadata page", async () => {
    const legacy = JSON.parse(JSON.stringify(normalizeSafeImportPage(page(), query, stamp)));
    expect(legacy.rows[0].source).not.toHaveProperty("proposer");
    expect(legacy.rows[0].source).not.toHaveProperty("approvalMetadata");
    expect(safeImportPageSchema.parse(legacy)).toEqual(legacy);

    const timestamped = Array.from({ length: 256 }, () => ({ ...a, submissionDate: stamp }));
    const competing = createProposal({
      chainId: base.chainId,
      safe: base.safe,
      transaction: { ...base.transaction, value: "8" },
    });
    const competingApproval = await approval(alice, competing);
    const competingTimestamped = Array.from({ length: 256 }, () => ({
      ...competingApproval,
      submissionDate: stamp,
    }));
    const maximum = normalizeSafeImportPage(
      page(
        [
          { ...rawRow(base, timestamped), proposer: bob.address },
          { ...rawRow(competing, competingTimestamped), proposer: alice.address },
        ],
        2,
      ),
      query,
      stamp,
    );
    expect(maximum.rows).toHaveLength(2);
    expect(maximum.rows[0]?.approvalCandidates).toHaveLength(256);
    expect(maximum.rows[0]?.source.approvalMetadata).toHaveLength(256);
    expect(Buffer.byteLength(JSON.stringify(maximum))).toBeLessThan(
      SAFE_IMPORT_LIMITS.responseBytes,
    );
    const maximumRow = maximum.rows[0];
    const firstMetadata = maximumRow?.source.approvalMetadata?.[0];
    if (!maximumRow || !firstMetadata) throw new Error("Missing maximum metadata fixture");
    const oversized = structuredClone(maximumRow);
    oversized.source.approvalMetadata?.push(firstMetadata);
    expect(safeImportRowSchema.safeParse(oversized).success).toBe(false);
  });
  it("roundtrips generated uint256/byte/domain values through an independent typed hash oracle", () => {
    for (let i = 0; i < 40; i++) {
      const value = ((1n << BigInt((i * 37) % 256)) - 1n).toString();
      const proposal = createProposal({
        chainId: i + 1,
        safe,
        transaction: {
          ...base.transaction,
          value,
          safeTxGas: value,
          baseGas: String(i),
          gasPrice: value,
          nonce: String(i * 17),
          operation: i % 2 === 0 ? 0 : 1,
          data: `0x${"ab".repeat(i)}`,
        },
      });
      const direct = hashTypedData({
        domain: { chainId: BigInt(i + 1), verifyingContract: safe },
        types: {
          SafeTx: [
            { name: "to", type: "address" },
            { name: "value", type: "uint256" },
            { name: "data", type: "bytes" },
            { name: "operation", type: "uint8" },
            { name: "safeTxGas", type: "uint256" },
            { name: "baseGas", type: "uint256" },
            { name: "gasPrice", type: "uint256" },
            { name: "gasToken", type: "address" },
            { name: "refundReceiver", type: "address" },
            { name: "nonce", type: "uint256" },
          ],
        },
        primaryType: "SafeTx",
        message: {
          ...proposal.transaction,
          value: BigInt(value),
          safeTxGas: BigInt(value),
          baseGas: BigInt(i),
          gasPrice: BigInt(value),
          nonce: BigInt(i * 17),
        },
      });
      expect(proposal.safeTxHash).toBe(direct);
      const result = normalizeSafeImportPage(
        page([rawRow(proposal)]),
        { ...query, chainId: i + 1 },
        stamp,
      );
      expect(result.rows[0]?.proposal).toEqual(proposal);
      expect(safeImportPageSchema.parse(result)).toEqual(result);
    }
  });
  it.each([
    ["to", alice.address],
    ["value", "8"],
    ["data", "0x010204"],
    ["operation", 1],
    ["safeTxGas", "18"],
    ["baseGas", "19"],
    ["gasPrice", "20"],
    ["gasToken", zeroAddress],
    ["refundReceiver", zeroAddress],
    ["nonce", "4"],
    ["safe", other],
    ["safeTxHash", numberToHex(9, { size: 32 })],
  ])("rejects a claimed hash after signed field %s changes", (field, value) => {
    const result = normalizeSafeImportPage(page([{ ...rawRow(), [field]: value }]), query, stamp);
    expect(result.rows).toEqual([]);
    expect(result.rejected).toBe(1);
  });
  it("rejects wrong chain domain and missing signed fields; does not default numeric values", () => {
    expect(normalizeSafeImportPage(page(), { ...query, chainId: 1 }, stamp).rejected).toBe(1);
    for (const field of Object.keys(base.transaction)) {
      const row: Record<string, unknown> = rawRow();
      delete row[field];
      expect(normalizeSafeImportPage(page([row]), query, stamp).rejected).toBe(1);
    }
  });
  it("allows only the explicit three nullable field normalizations", () => {
    const proposal = createProposal({
      chainId: base.chainId,
      safe: base.safe,
      transaction: {
        ...base.transaction,
        data: "0x",
        gasToken: zeroAddress,
        refundReceiver: zeroAddress,
      },
    });
    const result = normalizeSafeImportPage(
      page([{ ...rawRow(proposal), data: null, gasToken: null, refundReceiver: null }]),
      query,
      stamp,
    );
    expect(result.rows[0]?.proposal).toEqual(proposal);
  });
  it("retains a valid neighbor, competing nonce proposals, and counts exact duplicates", () => {
    const competing = createProposal({
      chainId: base.chainId,
      safe: base.safe,
      transaction: { ...base.transaction, value: "8" },
    });
    expect(
      normalizeSafeImportPage(page([rawRow(), rawRow(competing)]), query, stamp).rows.map(
        (row) => row.proposal.safeTxHash,
      ),
    ).toEqual([base.safeTxHash, competing.safeTxHash]);
    const duplicate = normalizeSafeImportPage(page([rawRow(), rawRow()]), query, stamp);
    expect(duplicate.rows).toHaveLength(1);
    expect(duplicate.duplicates).toBe(1);
    const partial = normalizeSafeImportPage(page([{}, rawRow()]), query, stamp);
    expect(partial.rows).toHaveLength(1);
    expect(partial.rejected).toBe(1);
  });
  it("treats executed records as source claims, not receipt evidence or current authority", () => {
    const result = normalizeSafeImportPage(
      page([
        {
          ...rawRow(),
          isExecuted: true,
          isSuccessful: false,
          transactionHash: numberToHex(2, { size: 32 }),
          blockNumber: 42,
          executionDate: stamp,
        },
      ]),
      { ...query, kind: "history" },
      stamp,
    );
    expect(result.rows[0]?.source.blockNumber).toBe("42");
    expect(result.rows[0]?.source.isSuccessful).toBe(false);
    expect(normalizeSafeImportPage(page(), { ...query, kind: "history" }, stamp).rejected).toBe(1);
  });
  it("caps source pages locally even if more records are advertised", () => {
    const raw = page([rawRow(), rawRow()], 100, "https://source.invalid/untrusted");
    expect(normalizeSafeImportPage(raw, query, stamp)).toMatchObject({
      nextOffset: 2,
      hasMore: true,
    });
    for (let current = 0; current < 18; current += 2) {
      const result = normalizeSafeImportPage(raw, { ...query, offset: current }, stamp);
      expect(safeImportPageSchema.parse(result).nextOffset).toBe(current + 2);
    }
    expect(normalizeSafeImportPage(raw, { ...query, offset: 18 }, stamp)).toMatchObject({
      nextOffset: null,
      hasMore: true,
    });
    expect(() => normalizeSafeImportPage(page([], 1), query, stamp)).toThrow(SafeImportError);
    expect(() => normalizeSafeImportPage(page([rawRow()], 1, "x"), query, stamp)).toThrow(
      SafeImportError,
    );
    expect(() => normalizeSafeImportPage(page([], 0), { ...query, offset: 2 }, stamp)).toThrow(
      SafeImportError,
    );
  });
  it.each(["01", "-1", "1.0", "", "9".repeat(79)])(
    "refuses malformed numeric value %j before hashing",
    (value) => {
      expect(normalizeSafeImportPage(page([{ ...rawRow(), value }]), query, stamp).rejected).toBe(
        1,
      );
    },
  );
  it("prebounds page/confirmation arrays before traversing hostile elements", () => {
    const access = vi.fn(() => {
      throw new Error("must not traverse");
    });
    const oversized = Array.from({ length: 3 }, () => ({}));
    Object.defineProperty(oversized, "0", { get: access });
    expect(() =>
      normalizeSafeImportPage({ count: 3, next: null, results: oversized }, query, stamp),
    ).toThrow(SafeImportError);
    const confirmations = Array.from({ length: 257 }, () => ({}));
    Object.defineProperty(confirmations, "0", { get: access });
    expect(
      normalizeSafeImportPage(page([rawRow(base, confirmations)]), query, stamp).rejected,
    ).toBe(1);
    expect(access).not.toHaveBeenCalled();
  });
  it("strict cheap hydration binds page context/accounting but does not pretend to rehash", async () => {
    const snapshot = normalizeSafeImportPage(page(), query, stamp);
    const row = normalized();
    row.proposal.safeTxHash = numberToHex(99, { size: 32 });
    expect(safeImportRowSchema.safeParse(row).success).toBe(true);
    await expect(recoverSafeImportApprovals(row)).rejects.toThrow(SafeImportError);
    expect(safeImportPageSchema.safeParse({ ...snapshot, safe: other }).success).toBe(false);
    expect(safeImportPageSchema.safeParse({ ...snapshot, examined: 0 }).success).toBe(false);
    expect(safeImportPageSchema.safeParse({ ...snapshot, unexpected: true }).success).toBe(false);
    for (const offset of [0, 2, 4, 6, 8, 10, 12, 14, 16, 18])
      expect(safeImportQuerySchema.safeParse({ ...query, offset }).success).toBe(true);
    for (const offset of [-2, 1, 3, 17, 20, 0.5])
      expect(safeImportQuerySchema.safeParse({ ...query, offset }).success).toBe(false);
  });
});

describe("explicit imported EOA approval recovery", () => {
  it("verifies genuine approvals and sorts/deduplicates only after checking every candidate", async () => {
    const row = normalized([b, a, a, { ...b, owner: alice.address }]);
    const result = await recoverSafeImportApprovals(row);
    expect(result.signatures.map((record) => record.owner)).toEqual(
      [alice.address, bob.address].sort((left, right) => (BigInt(left) < BigInt(right) ? -1 : 1)),
    );
    expect(result).toMatchObject({
      examinedApprovals: 4,
      invalidApprovals: 1,
      unsupportedApprovals: 0,
      duplicates: 1,
    });
    expect(result.proposal).toEqual(base);
  });
  it.each(["CONTRACT_SIGNATURE", "APPROVED_HASH", "P256", "UNKNOWN"])(
    "never converts or recovers unsupported %s",
    async (signatureType) => {
      const row = normalized([{ ...a, signatureType }]);
      expect(row.approvalCandidates).toEqual([]);
      expect(await recoverSafeImportApprovals(row)).toMatchObject({
        signatures: [],
        unsupportedApprovals: 1,
        invalidApprovals: 0,
      });
    },
  );
  it("matches supported source labels to original wire bytes and hydrates native approvals", async () => {
    const native = nativeA;
    const row = normalized([native, b]);
    const roundtrip = safeImportRowSchema.parse(JSON.parse(JSON.stringify(row)));
    const recovered = await recoverSafeImportApprovals(roundtrip);
    expect(recovered.signatures).toHaveLength(2);
    expect(recovered.signatures.find((entry) => entry.owner === alice.address)?.signature).toBe(
      native.signature,
    );
    expect(recovered.invalidApprovals).toBe(0);
    for (const bad of [
      { ...native, signatureType: "EOA" },
      { ...a, signatureType: "ETH_SIGN" },
    ]) {
      const refused = normalized([bad]);
      expect(refused.approvalCandidates).toEqual([]);
      expect(refused.invalidApprovals).toBe(1);
      expect(refused.unsupportedApprovals).toBe(0);
    }
    const all = await recoverSafeImportApprovals(
      normalized([native, a, { ...b, signatureType: "ETH_SIGN", signature: native.signature }]),
    );
    expect(all.signatures).toHaveLength(1);
    expect(all.signatures[0]?.signature).toBe(native.signature);
    expect(all.duplicates).toBe(1);
    expect(all.invalidApprovals).toBe(1);
    expect(all.unsupportedApprovals).toBe(0);
  });
  it("distinguishes malformed syntax, unsupported mode and cryptographic owner/domain mismatches", async () => {
    const otherDomain = await approval(
      alice,
      createProposal({ chainId: 1, safe: base.safe, transaction: base.transaction }),
    );
    const highS = `0x${a.signature.slice(2, 66)}${"f".repeat(64)}1b`;
    const row = normalized([
      {},
      { ...a, signature: "0x" },
      { ...a, signature: `${a.signature.slice(0, -2)}1f` },
      { ...a, signature: highS },
      otherDomain,
      { ...b, owner: alice.address },
      a,
    ]);
    expect(row).toMatchObject({ examinedApprovals: 7, invalidApprovals: 4 });
    expect(await recoverSafeImportApprovals(row)).toMatchObject({
      invalidApprovals: 6,
      signatures: [{ owner: alice.address, signature: a.signature }],
    });
  });
  it("does not infer current membership, nonce readiness or quorum from source signatures", async () => {
    const result = await recoverSafeImportApprovals(normalized([a, b]));
    expect(result.signatures).toHaveLength(2);
    expect(result).not.toHaveProperty("owners");
    expect(result).not.toHaveProperty("threshold");
    expect(result).not.toHaveProperty("nonceMatches");
  });
  it("snapshots candidate/proposal values before the first await", async () => {
    const row = normalized([a, b]);
    let first = true;
    const result = await recoverSafeImportApprovals(row, {
      yield: async () => {
        if (!first) return;
        first = false;
        row.proposal.transaction.value = "999";
        row.approvalCandidates.splice(0);
      },
    });
    expect(result.proposal).toEqual(base);
    expect(result.signatures).toHaveLength(2);
  });
  it("stops queued cryptographic work on a real event-loop cancellation without returning partial state", async () => {
    const controller = new AbortController();
    let yields = 0;
    const deadline = setTimeout(() => controller.abort(new Error("cancelled test action")), 0);
    try {
      await expect(
        recoverSafeImportApprovals(normalized(Array.from({ length: 256 }, () => a)), {
          signal: controller.signal,
          yield: () => {
            yields++;
            return new Promise<void>((resolve) => setTimeout(resolve, 0));
          },
        }),
      ).rejects.toThrow("cancelled test action");
      expect(yields).toBe(1);
    } finally {
      clearTimeout(deadline);
    }
  });
});
