import { z } from "zod";
import { safeTransactionSchema } from "./index.js";
import { safeStateSchema } from "./rpc.js";

// Observed Safe Config coverage, 2026-10-15. These are candidate indexes only.
// https://safe-config.safe.global/api/v1/chains/?limit=100
export const discoveryChainPrefixes: Readonly<Record<number, string>> = {
  1: "eth",
  8453: "base",
  42161: "arb1",
  10: "oeth",
  137: "pol",
  56: "bnb",
  43114: "avax",
  100: "gno",
  999: "hyper",
  4663: "robinhood",
  143: "monad",
  130: "unichain",
  59144: "linea",
  534352: "scr",
  324: "zksync",
  5000: "mantle",
  146: "sonic",
  80094: "berachain",
  57073: "ink",
  480: "wc",
  9745: "plasma",
  747474: "katana",
  11155111: "sep",
  84532: "basesep",
  46630: "robinhood-testnet",
};

const address = z.lazy(() => safeTransactionSchema.shape.to);
const chainId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const DISCOVERY_PAGE_SIZE = 20;
export const MAX_DISCOVERY_OFFSET = 10_000;
const offset = z.number().int().min(0).max(MAX_DISCOVERY_OFFSET);

export const discoveryResponseSchema = z
  .strictObject({
    owner: address,
    chainId,
    status: z.enum(["ok", "unsupported", "unavailable", "rate_limited"]),
    safes: z.array(address).max(DISCOVERY_PAGE_SIZE),
    nextOffset: offset.nullable(),
  })
  .superRefine((response, context) => {
    if (response.status !== "ok" && (response.safes.length || response.nextOffset !== null)) {
      context.addIssue({
        code: "custom",
        message: "Unavailable discovery cannot contain candidates",
      });
    }
    if (new Set(response.safes).size !== response.safes.length) {
      context.addIssue({ code: "custom", message: "Duplicate discovery candidates" });
    }
  });
export type DiscoveryResponse = z.infer<typeof discoveryResponseSchema>;

export const discoveryChainsSchema = z
  .strictObject({
    chainIds: z.array(chainId).max(32),
  })
  .refine(
    (result) => new Set(result.chainIds).size === result.chainIds.length,
    "Duplicate chain IDs",
  );

const reference = z.strictObject({ chainId, safe: address });
export const importVerifyRequestSchema = z
  .strictObject({
    owner: address,
    safes: z.array(reference).min(1).max(4),
  })
  .refine(
    (request) =>
      new Set(request.safes.map((safe) => `${safe.chainId}:${safe.safe}`)).size ===
      request.safes.length,
    "Duplicate import references",
  );
const importResultSchema = z.discriminatedUnion("status", [
  z.strictObject({ ...reference.shape, status: z.literal("verified"), state: safeStateSchema }),
  z.strictObject({
    ...reference.shape,
    status: z.enum(["not_owner", "unsupported", "unavailable"]),
  }),
]);
export const importVerifyResponseSchema = z
  .strictObject({
    owner: address,
    results: z.array(importResultSchema).min(1).max(4),
  })
  .superRefine((response, context) => {
    for (const result of response.results) {
      if (
        result.status === "verified" &&
        (result.state.safe !== result.safe ||
          result.state.chainId !== result.chainId ||
          !result.state.owners.includes(response.owner))
      ) {
        context.addIssue({
          code: "custom",
          message: "Verified state must match the imported account and owner",
        });
      }
    }
  });
export type ImportVerifyResponse = z.infer<typeof importVerifyResponseSchema>;
