import {
  readSafeExtensions,
  safeExtensionsReferenceSchema,
  safeExtensionsObservationSchema,
  SAFE_EXTENSIONS_LIMITS,
  type SafeExtensionsClient,
} from "@safu/core";
import { z } from "zod";

const chainKey = z
  .string()
  .max(16)
  .regex(/^[1-9][0-9]*$/)
  .transform(Number);
export const safeExtensionsQuerySchema = z
  .strictObject({
    chainId: z.tuple([chainKey]).transform(([value]) => value),
    address: z.tuple([z.string()]).transform(([value]) => value),
    version: z.tuple([safeExtensionsReferenceSchema.shape.version]).transform(([value]) => value),
  })
  .transform(({ chainId, address, version }) => ({ chainId, safe: address, version }))
  .pipe(safeExtensionsReferenceSchema);

/** Caller owns the existing RPC admission bucket, configured client and five-second abort deadline. */
export async function readSafeExtensionsResponse(
  reference: unknown,
  client: SafeExtensionsClient,
  signal: AbortSignal,
): Promise<Response> {
  signal.throwIfAborted();
  const observation = safeExtensionsObservationSchema.parse(
    await readSafeExtensions(reference, client, { signal }),
  );
  signal.throwIfAborted();
  const body = JSON.stringify(observation);
  if (new TextEncoder().encode(body).length > SAFE_EXTENSIONS_LIMITS.responseBytes)
    throw new Error("Safe extension response exceeds its bound");
  return new Response(body, {
    headers: { "Content-Type": "application/json; charset=UTF-8", "Cache-Control": "no-store" },
  });
}
