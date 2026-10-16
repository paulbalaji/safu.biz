import { getAddress, isAddress, zeroAddress, type Hex } from "viem";
import { z } from "zod";

export const MAX_PUBLICATION_RECEIPT_LOGS = 256;
export const MAX_PUBLICATION_RECEIPT_DATA_BYTES = 1_048_576;
const MAX_PUBLICATION_LOG_BYTES = 128 * 1024 + 480 + 64;
const addressSchema = z
  .string()
  .length(42)
  .pipe(
    z
      .string()
      .refine((value) => isAddress(value, { strict: true }), "Invalid address or checksum")
      .transform((value) => getAddress(value)),
  );
const hashSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/)
  .transform((value): Hex => `0x${value.slice(2).toLowerCase()}`);
export function boundedPublicationBytes(maximum: number) {
  return z
    .string()
    .max(2 + maximum * 2)
    .pipe(z.string().regex(/^0x(?:[0-9a-fA-F]{2})*$/))
    .transform((value): Hex => `0x${value.slice(2).toLowerCase()}`);
}
export const publicationReferenceSchema = z.strictObject({
  chainId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  publisher: addressSchema.refine((value) => value !== zeroAddress, "Publisher must be nonzero"),
  transactionHash: hashSchema,
  logIndex: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});
export type PublicationReference = z.infer<typeof publicationReferenceSchema>;
export const receiptHeaderSchema = z.object({
  transactionHash: hashSchema,
  blockHash: hashSchema,
  blockNumber: z.union([
    z.bigint().nonnegative(),
    z
      .string()
      .max(78)
      .regex(/^(0|[1-9][0-9]*)$/)
      .transform((value) => BigInt(value)),
  ]),
  status: z.literal("success"),
  logs: z.unknown(),
});
export const blockSchema = z.object({
  hash: hashSchema,
  number: receiptHeaderSchema.shape.blockNumber,
});
const logSchema = z.object({
  address: addressSchema,
  topics: z
    .unknown()
    .refine((value) => Array.isArray(value) && value.length <= 4, {
      error: "Publication logs support at most four topics",
      abort: true,
    })
    .pipe(z.array(hashSchema)),
  data: boundedPublicationBytes(MAX_PUBLICATION_LOG_BYTES),
  removed: z.literal(false),
  transactionHash: hashSchema,
  blockHash: hashSchema,
  blockNumber: receiptHeaderSchema.shape.blockNumber,
  logIndex: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});

/** Internal: clone only bounded receipt fields, checking every provided log. */
export function parsePublicationReceipt(input: unknown) {
  const receipt = receiptHeaderSchema.parse(input);
  if (!Array.isArray(receipt.logs) || receipt.logs.length > MAX_PUBLICATION_RECEIPT_LOGS)
    throw new Error("Publication receipt exceeds the supported log count");
  const seen = new Set<number>();
  let dataBytes = 0;
  const logs: z.infer<typeof logSchema>[] = [];
  for (const raw of receipt.logs) {
    const log = logSchema.parse(raw);
    dataBytes += (log.data.length - 2) / 2;
    if (dataBytes > MAX_PUBLICATION_RECEIPT_DATA_BYTES)
      throw new Error("Publication receipt exceeds the supported data budget");
    if (
      log.transactionHash !== receipt.transactionHash ||
      log.blockHash !== receipt.blockHash ||
      log.blockNumber !== receipt.blockNumber ||
      seen.has(log.logIndex)
    )
      throw new Error("Publication log has inconsistent or duplicate inclusion context");
    seen.add(log.logIndex);
    logs.push(log);
  }
  return { receipt: { ...receipt, logs }, dataBytes };
}

/** Internal shared inclusion discipline; selected-event claims remain caller validated. */
export function parsePublicationContext(input: {
  reference: unknown;
  receipt: unknown;
  block: unknown;
}) {
  const reference = publicationReferenceSchema.parse(input.reference);
  const header = receiptHeaderSchema.parse(input.receipt);
  const block = blockSchema.parse(input.block);
  if (
    header.transactionHash !== reference.transactionHash ||
    header.blockHash !== block.hash ||
    header.blockNumber !== block.number
  )
    throw new Error(
      "Publication receipt does not match its requested transaction and canonical block",
    );
  const { receipt, dataBytes } = parsePublicationReceipt(header);
  return {
    reference,
    receipt,
    block,
    dataBytes,
    selected: receipt.logs.find((log) => log.logIndex === reference.logIndex),
  };
}
