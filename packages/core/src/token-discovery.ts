import { stringToHex, zeroAddress } from "viem";
import { z } from "zod";
import { safeTransactionSchema } from "./index.js";

export const TOKEN_DISCOVERY_LIMITS = Object.freeze({
  entries: 8,
  pages: 3,
  pageKeyBytes: 512,
  symbolBytes: 64,
});

const chainId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const address = z.lazy(() =>
  safeTransactionSchema.shape.to.refine(
    (value) => value !== zeroAddress,
    "Expected a nonzero address",
  ),
);
const text = (bytes: number) =>
  z
    .string()
    .max(bytes)
    .pipe(
      z
        .string()
        .min(1)
        .refine(
          (value) =>
            !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value) &&
            stringToHex(value).length <= 2 + bytes * 2,
          "Invalid bounded text",
        ),
    );
const pageKey = text(TOKEN_DISCOVERY_LIMITS.pageKeyBytes);
export const tokenDiscoverySymbolSchema = z
  .string()
  .max(TOKEN_DISCOVERY_LIMITS.symbolBytes)
  .transform((value) => value.trim())
  .pipe(text(TOKEN_DISCOVERY_LIMITS.symbolBytes));

export const tokenDiscoveryQuerySchema = z.strictObject({
  chainId,
  safe: address,
  pageKey: pageKey.optional(),
});
export type TokenDiscoveryQuery = z.infer<typeof tokenDiscoveryQuerySchema>;

const count = z.number().int().min(0).max(TOKEN_DISCOVERY_LIMITS.entries);
const response = z
  .strictObject({
    chainId,
    safe: address,
    source: z.literal("alchemy-token-api"),
    retrievedAt: z.string().max(40).pipe(z.iso.datetime()),
    candidates: z
      .array(z.strictObject({ token: address, symbol: tokenDiscoverySymbolSchema.nullable() }))
      .max(TOKEN_DISCOVERY_LIMITS.entries),
    nextPageKey: pageKey.nullable(),
    examined: count,
    skipped: z.strictObject({
      zeroBalance: count,
      failedBalance: count,
      invalidEntry: count,
      duplicate: count,
    }),
    labelsIncomplete: z.boolean(),
  })
  .superRefine((page, context) => {
    if (
      page.candidates.length +
        Object.values(page.skipped).reduce((sum, value) => sum + value, 0) !==
      page.examined
    )
      context.addIssue({
        code: "custom",
        message: "Token discovery accounting does not match examined records",
      });
    if (
      new Set(page.candidates.map((candidate) => candidate.token)).size !== page.candidates.length
    )
      context.addIssue({ code: "custom", message: "Duplicate token suggestions" });
  });

// A Zod array max does not stop element parsing. Bound the shallow envelope and
// each retained string before walking candidates or running their refinements.
export const tokenDiscoveryResponseSchema = z.unknown().transform((input, context) => {
  if (
    input === null ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    !("candidates" in input) ||
    !Array.isArray(input.candidates) ||
    input.candidates.length > TOKEN_DISCOVERY_LIMITS.entries
  ) {
    context.addIssue({ code: "custom", message: "Invalid token discovery response envelope" });
    return z.NEVER;
  }
  const candidates: unknown[] = [];
  const length = input.candidates.length;
  for (let index = 0; index < length; index += 1) {
    const candidate: unknown = input.candidates[index];
    if (
      candidate === null ||
      typeof candidate !== "object" ||
      Array.isArray(candidate) ||
      !("token" in candidate) ||
      typeof candidate.token !== "string" ||
      candidate.token.length !== 42 ||
      !("symbol" in candidate) ||
      (candidate.symbol !== null &&
        (typeof candidate.symbol !== "string" ||
          candidate.symbol.length > TOKEN_DISCOVERY_LIMITS.symbolBytes))
    ) {
      context.addIssue({ code: "custom", message: "Invalid token discovery candidate" });
      return z.NEVER;
    }
    candidates.push(candidate);
  }
  const parsed = response.safeParse({ ...input, candidates });
  if (!parsed.success) {
    context.addIssue({ code: "custom", message: "Invalid token discovery response" });
    return z.NEVER;
  }
  return parsed.data;
});
export type TokenDiscoveryPage = z.infer<typeof tokenDiscoveryResponseSchema>;
