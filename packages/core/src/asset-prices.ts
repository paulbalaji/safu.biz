import { getAddress, isAddress, zeroAddress } from "viem";
import { z } from "zod";

export const ASSET_PRICE_LIMITS = Object.freeze({ tokens: 16, maxAgeMs: 15 * 60_000 });
const chainId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const address = z
  .string()
  .length(42)
  .refine((value) => isAddress(value, { strict: false }) && value.toLowerCase() !== zeroAddress)
  .transform((value) => getAddress(value.toLowerCase()));
const timestamp = z.string().max(40).pipe(z.iso.datetime());
export const assetPriceUsdSchema = z
  .string()
  .max(80)
  .regex(/^(?:0|[1-9][0-9]{0,39})(?:\.[0-9]{1,36})?$/)
  .refine((value) => /[1-9]/.test(value), "Price must be positive");

export const assetPricesRequestSchema = z
  .strictObject({
    chainId,
    tokens: z.array(address).max(ASSET_PRICE_LIMITS.tokens),
    native: z.boolean(),
  })
  .refine((value) => value.native || value.tokens.length > 0, "No assets requested")
  .refine((value) => new Set(value.tokens).size === value.tokens.length, "Duplicate tokens");
export type AssetPricesRequest = z.infer<typeof assetPricesRequestSchema>;

const quote = z
  .strictObject({
    token: address.nullable(),
    usd: assetPriceUsdSchema.nullable(),
    observedAt: timestamp.nullable(),
  })
  .refine((value) => (value.usd === null) === (value.observedAt === null));
const response = z
  .strictObject({
    chainId,
    source: z.literal("alchemy-prices-api"),
    retrievedAt: timestamp,
    quotes: z
      .array(quote)
      .min(1)
      .max(ASSET_PRICE_LIMITS.tokens + 1),
  })
  .refine(
    (value) => new Set(value.quotes.map((entry) => entry.token)).size === value.quotes.length,
  );

// Bound the envelope before parsing nested external records.
export const assetPricesResponseSchema = z.unknown().transform((input, context) => {
  if (
    input === null ||
    typeof input !== "object" ||
    !("quotes" in input) ||
    !Array.isArray(input.quotes) ||
    input.quotes.length > ASSET_PRICE_LIMITS.tokens + 1
  ) {
    context.addIssue({ code: "custom", message: "Invalid price response envelope" });
    return z.NEVER;
  }
  const parsed = response.safeParse(input);
  if (!parsed.success) {
    context.addIssue({ code: "custom", message: "Invalid price response" });
    return z.NEVER;
  }
  return parsed.data;
});
export type AssetPricesResponse = z.infer<typeof assetPricesResponseSchema>;
