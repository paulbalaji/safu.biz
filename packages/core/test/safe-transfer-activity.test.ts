import { describe, expect, it, vi } from "vitest";
import { getAddress } from "viem";
import {
  normalizeSafeTransferActivityPage,
  SAFE_TRANSFER_ACTIVITY_LIMITS,
  SafeTransferActivityError,
  safeTransferActivityPageSchema,
} from "../src/safe-transfer-activity.js";

const safe = "0x1111111111111111111111111111111111111111";
const sender = "0x2222222222222222222222222222222222222222";
const token = getAddress("0xabcdefabcdefabcdefabcdefabcdefabcdefabcd");
const otherToken = getAddress("0xabcdefabcdefabcdefabcdefabcdefabcdefabce");
const stamp = "2026-10-18T01:00:00.000Z";
const query = { chainId: 31337, safe } as const;
const hash = `0x${"12".repeat(32)}` as const;
const secondHash = `0x${"34".repeat(32)}` as const;

function native(overrides: Record<string, unknown> = {}) {
  return {
    type: "ETHER_TRANSFER",
    executionDate: stamp,
    blockNumber: 42,
    transactionHash: hash,
    to: safe,
    from: sender,
    value: "1000000000000000000",
    tokenId: null,
    tokenAddress: null,
    transferId: `i${hash.slice(2)}0,2`,
    tokenInfo: null,
    ...overrides,
  };
}
function erc20(overrides: Record<string, unknown> = {}) {
  return {
    type: "ERC20_TRANSFER",
    executionDate: stamp,
    blockNumber: 43,
    transactionHash: secondHash,
    to: safe,
    from: sender,
    value: "1234567",
    tokenId: null,
    tokenAddress: token,
    transferId: `e${secondHash.slice(2)}12`,
    tokenInfo: {
      type: "ERC20",
      address: token,
      name: "Synthetic USD",
      symbol: "SUSD",
      decimals: 6,
      logoUri: "https://untrusted.invalid/token.png",
      trusted: false,
    },
    ...overrides,
  };
}
function source(
  results: unknown[] = [native(), erc20()],
  options: { count?: number; next?: string | null } = {},
) {
  return {
    count: options.count ?? results.length,
    next: options.next ?? null,
    previous: null,
    results,
  };
}

describe("Safe incoming transfer activity", () => {
  it("normalizes the public source serializer into distinct native and ERC20 rows", () => {
    const page = normalizeSafeTransferActivityPage(source(), query, stamp);
    expect(page).toEqual({
      schemaVersion: "safu.safe-transfer-activity.v1",
      ...query,
      source: "safe-transaction-service",
      retrievedAt: stamp,
      status: "ok",
      coverage: "newest-source-page",
      sourceCount: 2,
      rows: [
        {
          type: "native",
          transactionHash: hash,
          executionDate: stamp,
          blockNumber: "42",
          from: sender,
          to: safe,
          value: "1000000000000000000",
          identity: { kind: "trace", traceAddress: [0, 2] },
          token: null,
        },
        {
          type: "erc20",
          transactionHash: secondHash,
          executionDate: stamp,
          blockNumber: "43",
          from: sender,
          to: safe,
          value: "1234567",
          identity: { kind: "log", logIndex: 12 },
          token: {
            address: token,
            metadata: {
              source: "safe-transaction-service",
              name: "Synthetic USD",
              symbol: "SUSD",
              decimals: 6,
            },
          },
        },
      ],
      examined: 2,
      rejected: 0,
      unsupported: 0,
      duplicates: 0,
      conflicts: 0,
      hasMore: false,
      partial: false,
    });
    expect(safeTransferActivityPageSchema.parse(page)).toEqual(page);
    expect(
      safeTransferActivityPageSchema.safeParse({
        ...page,
        rows: page.rows.map((row, index) => (index === 0 ? { ...row, to: sender } : row)),
      }).success,
    ).toBe(false);
  });

  it("preserves self-transfers, a root trace, uint256 values, and distinct logs in one transaction", () => {
    const maximum = ((1n << 256n) - 1n).toString();
    const first = erc20({ transactionHash: hash, transferId: `e${hash.slice(2)}0` });
    const second = erc20({ transactionHash: hash, transferId: `e${hash.slice(2)}1` });
    const page = normalizeSafeTransferActivityPage(
      source([
        native({ from: safe, value: maximum, transferId: `i${hash.slice(2)}` }),
        first,
        second,
      ]),
      query,
      stamp,
    );
    expect(page.rows.map((row) => row.identity)).toEqual([
      { kind: "trace", traceAddress: [] },
      { kind: "log", logIndex: 0 },
      { kind: "log", logIndex: 1 },
    ]);
    expect(page.rows[0]).toMatchObject({ from: safe, value: maximum });
  });

  it("deduplicates exact rows but omits every member of a conflicting identity", () => {
    const duplicate = normalizeSafeTransferActivityPage(source([erc20(), erc20()]), query, stamp);
    expect(duplicate).toMatchObject({
      examined: 2,
      rows: [{ type: "erc20" }],
      duplicates: 1,
      conflicts: 0,
      partial: true,
    });
    const conflict = normalizeSafeTransferActivityPage(
      source([erc20(), erc20({ from: safe })]),
      query,
      stamp,
    );
    expect(conflict).toMatchObject({
      examined: 2,
      rows: [],
      duplicates: 0,
      conflicts: 2,
      partial: true,
    });
    const malformedConflict = normalizeSafeTransferActivityPage(
      source([erc20(), erc20({ value: "01" })]),
      query,
      stamp,
    );
    expect(malformedConflict).toMatchObject({
      examined: 2,
      rows: [],
      rejected: 0,
      conflicts: 2,
      partial: true,
    });
  });

  it("does not let conflicting advisory labels poison an otherwise identical transfer", () => {
    const page = normalizeSafeTransferActivityPage(
      source([erc20(), erc20({ tokenInfo: { ...erc20().tokenInfo, symbol: "OTHER" } })]),
      query,
      stamp,
    );
    expect(page).toMatchObject({ examined: 2, duplicates: 1, conflicts: 0, partial: true });
    expect(page.rows).toHaveLength(1);
    const row = page.rows[0];
    if (row?.type !== "erc20") throw new Error("Missing ERC20 fixture");
    expect(row.token.metadata).toBeNull();
  });

  it.each([
    ["wrong embedded hash", erc20({ transferId: `e${hash.slice(2)}12` })],
    ["wrong identity kind", erc20({ transferId: `i${secondHash.slice(2)}12` })],
    ["noncanonical log", erc20({ transferId: `e${secondHash.slice(2)}012` })],
    ["noncanonical trace", native({ transferId: `i${hash.slice(2)}0,01` })],
    ["wrong recipient", native({ to: sender })],
    ["token on native", native({ tokenAddress: token })],
    ["missing token on ERC20", erc20({ tokenAddress: null })],
    ["uint overflow", native({ value: (1n << 256n).toString() })],
    ["noncanonical uint", native({ value: "01" })],
  ])("rejects malformed supported row: %s", (_label, row) => {
    const page = normalizeSafeTransferActivityPage(source([row]), query, stamp);
    expect(page).toMatchObject({ rows: [], examined: 1, rejected: 1, partial: true });
  });

  it("omits ERC721 and unknown records without treating them as fungible transfers", () => {
    const page = normalizeSafeTransferActivityPage(
      source([
        { type: "ERC721_TRANSFER", attackerControlled: "ignored" },
        { type: "UNKNOWN", tokenInfo: "ignored" },
        native(),
      ]),
      query,
      stamp,
    );
    expect(page).toMatchObject({ examined: 3, unsupported: 2, rejected: 0, partial: true });
    expect(page.rows).toHaveLength(1);
  });

  it.each([
    ["address spoof", { ...erc20().tokenInfo, address: otherToken }],
    ["control text", { ...erc20().tokenInfo, symbol: "USD\u202eX" }],
    ["surrogate text", { ...erc20().tokenInfo, name: "bad\ud800text" }],
    ["oversized text", { ...erc20().tokenInfo, name: "é".repeat(80) }],
    ["bad decimals", { ...erc20().tokenInfo, decimals: 256 }],
  ])("keeps exact transfer identity while refusing advisory metadata: %s", (_label, tokenInfo) => {
    const page = normalizeSafeTransferActivityPage(source([erc20({ tokenInfo })]), query, stamp);
    expect(page.rows).toHaveLength(1);
    const row = page.rows[0];
    expect(row?.type).toBe("erc20");
    if (row?.type !== "erc20") throw new Error("Missing ERC20 fixture");
    if (_label === "address spoof") expect(row.token.metadata).toBeNull();
    else expect(row.token.metadata).not.toBeNull();
    expect(row.token.metadata).not.toMatchObject(
      _label.includes("decimals")
        ? { decimals: 256 }
        : { name: tokenInfo.name, symbol: tokenInfo.symbol },
    );
  });

  it("marks a valid first page with a source continuation as partial without following it", () => {
    const results = Array.from({ length: SAFE_TRANSFER_ACTIVITY_LIMITS.pageSize }, (_, index) =>
      erc20({ transferId: `e${secondHash.slice(2)}${index}` }),
    );
    const page = normalizeSafeTransferActivityPage(
      source(results, { count: 20, next: "https://source.invalid/next" }),
      query,
      stamp,
    );
    expect(page).toMatchObject({ sourceCount: 20, hasMore: true, partial: true, examined: 8 });
  });

  it("keeps an empty response scoped to the bounded source observation", () => {
    const page = normalizeSafeTransferActivityPage(source([]), query, stamp);
    expect(page).toMatchObject({
      status: "ok",
      coverage: "newest-source-page",
      sourceCount: 0,
      rows: [],
      examined: 0,
      hasMore: false,
      partial: false,
    });
  });

  it("roundtrips canonical log and trace identities across numeric boundaries", () => {
    const logIndexes = [0, 1, 9, 10, 255, 65_535, 2 ** 32, Number.MAX_SAFE_INTEGER];
    for (const logIndex of logIndexes) {
      const page = normalizeSafeTransferActivityPage(
        source([erc20({ transferId: `e${secondHash.slice(2)}${logIndex}` })]),
        query,
        stamp,
      );
      expect(page.rows[0]?.identity).toEqual({ kind: "log", logIndex });
      expect(page.rejected).toBe(0);
    }
    for (let depth = 0; depth <= SAFE_TRANSFER_ACTIVITY_LIMITS.traceDepth; depth += 1) {
      const traceAddress = Array.from({ length: depth }, (_, index) => index);
      const suffix = traceAddress.join(",");
      const page = normalizeSafeTransferActivityPage(
        source([native({ transferId: `i${hash.slice(2)}${suffix}` })]),
        query,
        stamp,
      );
      expect(page.rows[0]?.identity).toEqual({ kind: "trace", traceAddress });
      expect(page.rejected).toBe(0);
    }
  });

  it("keeps accounting invariant under every exact-duplicate multiplicity within the page cap", () => {
    for (let copies = 1; copies <= SAFE_TRANSFER_ACTIVITY_LIMITS.pageSize; copies += 1) {
      const page = normalizeSafeTransferActivityPage(
        source(Array.from({ length: copies }, () => erc20())),
        query,
        stamp,
      );
      expect(page.rows).toHaveLength(1);
      expect(page.duplicates).toBe(copies - 1);
      expect(page.examined).toBe(copies);
      expect(
        page.rows.length + page.rejected + page.unsupported + page.duplicates + page.conflicts,
      ).toBe(page.examined);
    }
  });

  it.each([
    source([], { count: 1 }),
    source([native()], { count: 0 }),
    { ...source(), previous: "https://source.invalid/previous" },
    source([native()], { count: 2, next: "https://source.invalid/next" }),
  ])("rejects inconsistent source pagination instead of claiming complete coverage", (input) => {
    expect(() => normalizeSafeTransferActivityPage(input, query, stamp)).toThrow(
      SafeTransferActivityError,
    );
  });

  it("prebounds source arrays before traversing hostile elements", () => {
    const access = vi.fn(() => {
      throw new Error("must not traverse");
    });
    const results = Array.from({ length: SAFE_TRANSFER_ACTIVITY_LIMITS.pageSize + 1 }, () => ({}));
    Object.defineProperty(results, "0", { get: access });
    expect(() =>
      normalizeSafeTransferActivityPage(
        { count: results.length, next: null, previous: null, results },
        query,
        stamp,
      ),
    ).toThrow(SafeTransferActivityError);
    expect(access).not.toHaveBeenCalled();
  });

  it("refuses invalid query checksums and output accounting", () => {
    const badChecksum = "0xAbcDefaBCdeFABCdefabCDeFAbCdeFABcDEFABcf";
    const page = normalizeSafeTransferActivityPage(source(), query, stamp);
    expect(() =>
      normalizeSafeTransferActivityPage(source(), { ...query, safe: badChecksum }, stamp),
    ).toThrow(SafeTransferActivityError);
    expect(safeTransferActivityPageSchema.safeParse({ ...page, rejected: 1 }).success).toBe(false);
    expect(safeTransferActivityPageSchema.safeParse({ ...page, partial: true }).success).toBe(
      false,
    );
  });
});

describe("public incoming references", () => {
  it("binds exact scope and separates log, root trace and nested trace identities", async () => {
    const { safeTransferActivityReferenceSchema: schema, safeTransferActivityReferenceKey: key } =
      await import("../src/safe-transfer-activity.js");
    const reference = schema.parse({
      ...query,
      transactionHash: `0x${"AB".repeat(32)}`,
      identity: { kind: "log", logIndex: 0 },
    });
    expect(reference.transactionHash).toBe(`0x${"ab".repeat(32)}`);
    expect(key(reference)).toBe(`${query.chainId}:${safe}:0x${"ab".repeat(32)}:log:0`);
    const variants = [
      reference,
      { ...reference, chainId: 1 },
      { ...reference, safe: sender },
      { ...reference, identity: { kind: "trace" as const, traceAddress: [] } },
      { ...reference, identity: { kind: "trace" as const, traceAddress: [0] } },
    ];
    expect(new Set(variants.map((variant) => key(schema.parse(variant)))).size).toBe(5);
    expect(schema.safeParse({ ...reference, owner: sender }).success).toBe(false);
  });

  it("uses the real source 512-byte identity boundary, not just trace depth", async () => {
    const { safeTransferActivityReferenceSchema: schema } =
      await import("../src/safe-transfer-activity.js");
    const suffix = [...Array.from({ length: 26 }, () => Number.MAX_SAFE_INTEGER), 99999];
    const rawId = `i${hash.slice(2)}${suffix.join(",")}`;
    expect(rawId.length).toBe(512);
    const page = normalizeSafeTransferActivityPage(
      source([native({ transferId: rawId })]),
      query,
      stamp,
    );
    expect(page.rows).toHaveLength(1);
    expect(
      schema.safeParse({
        ...query,
        transactionHash: hash,
        identity: { kind: "trace", traceAddress: suffix },
      }).success,
    ).toBe(true);
    expect(
      schema.safeParse({
        ...query,
        transactionHash: hash,
        identity: { kind: "trace", traceAddress: [...suffix.slice(0, -1), 100000] },
      }).success,
    ).toBe(false);
    expect(
      schema.safeParse({
        ...query,
        transactionHash: hash,
        identity: { kind: "trace", traceAddress: Array(33).fill(0) },
      }).success,
    ).toBe(false);
    expect(
      schema.safeParse({
        ...query,
        transactionHash: hash,
        identity: { kind: "log", logIndex: Number.MAX_SAFE_INTEGER + 1 },
      }).success,
    ).toBe(false);
  });
});
