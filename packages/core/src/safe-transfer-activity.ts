import { getAddress, isAddress, stringToHex, zeroAddress, type Address, type Hex } from "viem";
import { z } from "zod";

export const SAFE_TRANSFER_ACTIVITY_LIMITS = Object.freeze({
  pageSize: 8,
  responseBytes: 256 * 1024,
  tokenNameBytes: 128,
  tokenSymbolBytes: 64,
  traceDepth: 32,
  transferIdBytes: 512,
});

const UINT256_MAX = (1n << 256n) - 1n;
const chainId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const address = z
  .string()
  .length(42)
  .refine((value) => isAddress(value, { strict: true }), "Invalid address or checksum")
  .transform((value) => getAddress(value));
const nonzeroAddress = address.refine((value) => value !== zeroAddress, "Expected nonzero address");
const hash = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/, "Expected a 32-byte hash")
  .transform((value): Hex => `0x${value.slice(2).toLowerCase()}`);
const uint256 = z
  .string()
  .max(78)
  .regex(/^(0|[1-9][0-9]*)$/, "Expected a canonical unsigned decimal integer")
  .refine((value) => BigInt(value) <= UINT256_MAX, "Integer exceeds uint256");
const date = z
  .string()
  .max(40)
  .pipe(z.iso.datetime({ offset: true }));
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const boundedText = (maximum: number) =>
  z
    .string()
    .max(maximum)
    .transform((value) => value.trim())
    .pipe(
      z
        .string()
        .min(1)
        .refine(
          (value) =>
            !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value) &&
            stringToHex(value).length <= 2 + maximum * 2,
          "Invalid bounded source text",
        ),
    );

export const safeTransferActivityQuerySchema = z.strictObject({
  chainId,
  safe: nonzeroAddress,
});
export type SafeTransferActivityQuery = z.infer<typeof safeTransferActivityQuerySchema>;

const sourceMetadataSchema = z.strictObject({
  source: z.literal("safe-transaction-service"),
  name: boundedText(SAFE_TRANSFER_ACTIVITY_LIMITS.tokenNameBytes).nullable(),
  symbol: boundedText(SAFE_TRANSFER_ACTIVITY_LIMITS.tokenSymbolBytes).nullable(),
  decimals: z.number().int().min(0).max(255).nullable(),
});

const commonRow = {
  transactionHash: hash,
  executionDate: date,
  blockNumber: uint256,
  from: address,
  to: nonzeroAddress,
  value: uint256,
};
const logIdentitySchema = z.strictObject({
  kind: z.literal("log"),
  logIndex: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});
const traceIdentitySchema = z.strictObject({
  kind: z.literal("trace"),
  traceAddress: z
    .array(z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER))
    .max(SAFE_TRANSFER_ACTIVITY_LIMITS.traceDepth),
});
export const safeTransferActivityIdentitySchema = z.discriminatedUnion("kind", [
  logIdentitySchema,
  traceIdentitySchema,
]);
export type SafeTransferActivityIdentity = z.infer<typeof safeTransferActivityIdentitySchema>;

/** A public source identity, never a Safe proposal or execution authorization. */
export const safeTransferActivityReferenceSchema = z
  .strictObject({
    ...safeTransferActivityQuerySchema.shape,
    transactionHash: hash,
    identity: safeTransferActivityIdentitySchema,
  })
  .refine(
    ({ identity }) =>
      65 +
        (identity.kind === "log" ? String(identity.logIndex) : identity.traceAddress.join(","))
          .length <=
      SAFE_TRANSFER_ACTIVITY_LIMITS.transferIdBytes,
    "Reference exceeds the source transfer identity bound",
  );
export type SafeTransferActivityReference = z.infer<typeof safeTransferActivityReferenceSchema>;

export function safeTransferActivityReferenceKey(input: SafeTransferActivityReference): string {
  const reference = safeTransferActivityReferenceSchema.parse(input);
  return `${reference.chainId}:${reference.safe}:${reference.transactionHash}:${reference.identity.kind}:${
    reference.identity.kind === "log"
      ? reference.identity.logIndex
      : reference.identity.traceAddress.join(",")
  }`;
}

const nativeRowSchema = z.strictObject({
  ...commonRow,
  type: z.literal("native"),
  identity: traceIdentitySchema,
  token: z.null(),
});
const erc20RowSchema = z.strictObject({
  ...commonRow,
  type: z.literal("erc20"),
  identity: logIdentitySchema,
  token: z.strictObject({
    address: nonzeroAddress,
    metadata: sourceMetadataSchema.nullable(),
  }),
});
export const safeTransferActivityRowSchema = z.discriminatedUnion("type", [
  nativeRowSchema,
  erc20RowSchema,
]);
export type SafeTransferActivityRow = z.infer<typeof safeTransferActivityRowSchema>;

const pageStatus = z.enum(["ok", "unsupported", "unavailable", "rate_limited", "auth_required"]);
export const safeTransferActivityPageSchema = z
  .strictObject({
    schemaVersion: z.literal("safu.safe-transfer-activity.v1"),
    chainId,
    safe: nonzeroAddress,
    source: z.literal("safe-transaction-service"),
    retrievedAt: date,
    status: pageStatus,
    coverage: z.literal("newest-source-page"),
    sourceCount: count.nullable(),
    rows: z.array(safeTransferActivityRowSchema).max(SAFE_TRANSFER_ACTIVITY_LIMITS.pageSize),
    examined: z.number().int().min(0).max(SAFE_TRANSFER_ACTIVITY_LIMITS.pageSize),
    rejected: z.number().int().min(0).max(SAFE_TRANSFER_ACTIVITY_LIMITS.pageSize),
    unsupported: z.number().int().min(0).max(SAFE_TRANSFER_ACTIVITY_LIMITS.pageSize),
    duplicates: z.number().int().min(0).max(SAFE_TRANSFER_ACTIVITY_LIMITS.pageSize),
    conflicts: z.number().int().min(0).max(SAFE_TRANSFER_ACTIVITY_LIMITS.pageSize),
    hasMore: z.boolean(),
    partial: z.boolean(),
  })
  .superRefine((page, context) => {
    const omitted = page.rejected + page.unsupported + page.duplicates + page.conflicts;
    const expectedPartial = page.status !== "ok" || page.hasMore || omitted > 0;
    if (
      page.rows.length + omitted !== page.examined ||
      page.partial !== expectedPartial ||
      new Set(page.rows.map(identityKey)).size !== page.rows.length ||
      page.rows.some((row) => row.to !== page.safe) ||
      (page.status === "ok" &&
        (page.sourceCount === null ||
          page.sourceCount < page.examined ||
          page.hasMore !== page.sourceCount > page.examined)) ||
      (page.status !== "ok" &&
        (page.sourceCount !== null ||
          page.rows.length !== 0 ||
          page.examined !== 0 ||
          omitted !== 0 ||
          page.hasMore))
    )
      context.addIssue({ code: "custom", message: "Transfer activity accounting disagrees" });
  });
export type SafeTransferActivityPage = z.infer<typeof safeTransferActivityPageSchema>;

export class SafeTransferActivityError extends Error {
  readonly code = "invalid_safe_transfer_activity";
  constructor() {
    super("Safe transfer activity is invalid or exceeds supported limits");
    this.name = "SafeTransferActivityError";
  }
}

const rawEnvelopeSchema = z.object({
  count,
  next: z.string().min(1).max(2048).nullable(),
  previous: z.string().min(1).max(2048).nullable(),
  results: z.array(z.unknown()).max(SAFE_TRANSFER_ACTIVITY_LIMITS.pageSize),
});
const rawSupportedRowSchema = z.object({
  type: z.enum(["ETHER_TRANSFER", "ERC20_TRANSFER"]),
  executionDate: date,
  blockNumber: count,
  transactionHash: hash,
  to: nonzeroAddress,
  from: address,
  value: uint256,
  tokenId: z.null(),
  tokenAddress: address.nullable(),
  transferId: z.string().max(SAFE_TRANSFER_ACTIVITY_LIMITS.transferIdBytes),
  tokenInfo: z.unknown().nullable().optional(),
});
const rawTokenInfoEnvelope = z.object({
  type: z.literal("ERC20"),
  address: nonzeroAddress,
  name: z.unknown().optional(),
  symbol: z.unknown().optional(),
  decimals: z.unknown().optional(),
});

function identityKey(row: SafeTransferActivityRow): string {
  return `${row.transactionHash}:${row.identity.kind}:${
    row.identity.kind === "log" ? row.identity.logIndex : row.identity.traceAddress.join(",")
  }`;
}

function activityFingerprint(row: SafeTransferActivityRow): string {
  return JSON.stringify(
    row.type === "erc20" ? { ...row, token: { ...row.token, metadata: null } } : row,
  );
}

function parseIdentity(
  transferId: string,
  type: "ETHER_TRANSFER" | "ERC20_TRANSFER",
  transactionHash: Hex,
): SafeTransferActivityIdentity | undefined {
  const expectedPrefix = type === "ERC20_TRANSFER" ? "e" : "i";
  if (transferId[0] !== expectedPrefix) return;
  const embedded = transferId.slice(1, 65);
  if (!/^[0-9a-fA-F]{64}$/.test(embedded) || `0x${embedded.toLowerCase()}` !== transactionHash)
    return;
  const suffix = transferId.slice(65);
  if (type === "ERC20_TRANSFER") {
    if (!/^(0|[1-9][0-9]*)$/.test(suffix)) return;
    const logIndex = Number(suffix);
    if (!Number.isSafeInteger(logIndex)) return;
    return { kind: "log", logIndex };
  }
  if (suffix === "") return { kind: "trace", traceAddress: [] };
  const parts = suffix.split(",");
  if (
    parts.length > SAFE_TRANSFER_ACTIVITY_LIMITS.traceDepth ||
    parts.some((part) => !/^(0|[1-9][0-9]*)$/.test(part))
  )
    return;
  const traceAddress = parts.map(Number);
  if (traceAddress.some((part) => !Number.isSafeInteger(part))) return;
  return { kind: "trace", traceAddress };
}

function parseMetadata(input: unknown, token: Address) {
  const parsed = rawTokenInfoEnvelope.safeParse(input);
  if (!parsed.success || parsed.data.address !== token) return null;
  const name = boundedText(SAFE_TRANSFER_ACTIVITY_LIMITS.tokenNameBytes).safeParse(
    parsed.data.name,
  );
  const symbol = boundedText(SAFE_TRANSFER_ACTIVITY_LIMITS.tokenSymbolBytes).safeParse(
    parsed.data.symbol,
  );
  const decimals = z.number().int().min(0).max(255).safeParse(parsed.data.decimals);
  if (!name.success && !symbol.success && !decimals.success) return null;
  return {
    source: "safe-transaction-service" as const,
    name: name.success ? name.data : null,
    symbol: symbol.success ? symbol.data : null,
    decimals: decimals.success ? decimals.data : null,
  };
}

function parseSupportedRow(
  input: unknown,
  query: SafeTransferActivityQuery,
): SafeTransferActivityRow | undefined {
  const parsed = rawSupportedRowSchema.safeParse(input);
  if (!parsed.success || parsed.data.to !== query.safe) return;
  const raw = parsed.data;
  const identity = parseIdentity(raw.transferId, raw.type, raw.transactionHash);
  if (!identity) return;
  const common = {
    transactionHash: raw.transactionHash,
    executionDate: raw.executionDate,
    blockNumber: String(raw.blockNumber),
    from: raw.from,
    to: raw.to,
    value: raw.value,
  };
  if (raw.type === "ETHER_TRANSFER") {
    if (identity.kind !== "trace" || raw.tokenAddress !== null) return;
    return { ...common, type: "native", identity, token: null };
  }
  if (identity.kind !== "log" || raw.tokenAddress === null || raw.tokenAddress === zeroAddress)
    return;
  return {
    ...common,
    type: "erc20",
    identity,
    token: {
      address: raw.tokenAddress,
      metadata: parseMetadata(raw.tokenInfo, raw.tokenAddress),
    },
  };
}

function sourceIdentityKey(input: unknown): string | undefined {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return;
  const parsed = z
    .object({
      type: z.enum(["ETHER_TRANSFER", "ERC20_TRANSFER"]),
      transactionHash: hash,
      transferId: z.string().max(SAFE_TRANSFER_ACTIVITY_LIMITS.transferIdBytes),
    })
    .safeParse(input);
  if (!parsed.success) return;
  const identity = parseIdentity(
    parsed.data.transferId,
    parsed.data.type,
    parsed.data.transactionHash,
  );
  if (!identity) return;
  return `${parsed.data.transactionHash}:${identity.kind}:${
    identity.kind === "log" ? identity.logIndex : identity.traceAddress.join(",")
  }`;
}

/** Normalize one source-reported newest transfer page without granting receipt or balance authority. */
export function normalizeSafeTransferActivityPage(
  input: unknown,
  queryInput: unknown,
  retrievedAt: string,
): SafeTransferActivityPage {
  try {
    const query = safeTransferActivityQuerySchema.parse(queryInput);
    if (
      input === null ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      !("results" in input) ||
      !Array.isArray(input.results) ||
      input.results.length > SAFE_TRANSFER_ACTIVITY_LIMITS.pageSize
    )
      throw new SafeTransferActivityError();
    const raw = rawEnvelopeSchema.parse(input);
    if (
      raw.previous !== null ||
      raw.count < raw.results.length ||
      (raw.next !== null) !== raw.count > raw.results.length ||
      (raw.next !== null && raw.results.length !== SAFE_TRANSFER_ACTIVITY_LIMITS.pageSize)
    )
      throw new SafeTransferActivityError();

    let rejected = 0;
    let unsupported = 0;
    const groups = new Map<
      string,
      { first: number; rows: Array<SafeTransferActivityRow | undefined> }
    >();
    raw.results.forEach((entry, index) => {
      if (
        entry !== null &&
        typeof entry === "object" &&
        !Array.isArray(entry) &&
        "type" in entry &&
        (entry.type === "ERC721_TRANSFER" || entry.type === "UNKNOWN")
      ) {
        unsupported += 1;
        return;
      }
      const key = sourceIdentityKey(entry);
      if (!key) {
        rejected += 1;
        return;
      }
      const row = parseSupportedRow(entry, query);
      const group = groups.get(key);
      if (group) group.rows.push(row);
      else groups.set(key, { first: index, rows: [row] });
    });

    let duplicates = 0;
    let conflicts = 0;
    const rows: Array<{ first: number; row: SafeTransferActivityRow }> = [];
    for (const group of groups.values()) {
      const [first, ...rest] = group.rows;
      if (!first) {
        if (rest.length === 0) rejected += 1;
        else conflicts += group.rows.length;
        continue;
      }
      if (rest.some((row) => row === undefined)) {
        conflicts += group.rows.length;
        continue;
      }
      const fingerprint = activityFingerprint(first);
      if (!rest.every((row) => row !== undefined && activityFingerprint(row) === fingerprint)) {
        conflicts += group.rows.length;
        continue;
      }
      duplicates += rest.length;
      const row =
        first.type === "erc20" &&
        rest.some((candidate) => JSON.stringify(candidate) !== JSON.stringify(first))
          ? { ...first, token: { ...first.token, metadata: null } }
          : first;
      rows.push({ first: group.first, row });
    }
    rows.sort((a, b) => a.first - b.first);
    const hasMore = raw.next !== null;
    const omitted = rejected + unsupported + duplicates + conflicts;
    return safeTransferActivityPageSchema.parse({
      schemaVersion: "safu.safe-transfer-activity.v1",
      ...query,
      source: "safe-transaction-service",
      retrievedAt,
      status: "ok",
      coverage: "newest-source-page",
      sourceCount: raw.count,
      rows: rows.map(({ row }) => row),
      examined: raw.results.length,
      rejected,
      unsupported,
      duplicates,
      conflicts,
      hasMore,
      partial: hasMore || omitted > 0,
    });
  } catch (error) {
    if (error instanceof SafeTransferActivityError) throw error;
    throw new SafeTransferActivityError();
  }
}
