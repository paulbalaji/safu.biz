import { z } from "zod";
import { safeTransactionSchema } from "./index.js";
import { safeStateSchema } from "./rpc.js";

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
