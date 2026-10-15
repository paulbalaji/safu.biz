import type { PublicClient } from "viem";
import { z } from "zod";
import { SafeReadError, safeStateSchema } from "./rpc.js";

export const safeBalanceSchema = z.strictObject({
  chainId: z.lazy(() => safeStateSchema.shape.chainId),
  safe: z.lazy(() => safeStateSchema.shape.safe),
  blockNumber: z.lazy(() => safeStateSchema.shape.blockNumber),
  balance: z.lazy(() => safeStateSchema.shape.nonce),
});

export type SafeBalanceSnapshot = z.infer<typeof safeBalanceSchema>;
export type SafeBalanceClient = Pick<PublicClient, "getChainId" | "getBlockNumber" | "getBalance">;
const referenceSchema = safeBalanceSchema.pick({ chainId: true, safe: true });

export async function readSafeBalance(
  input: z.input<typeof referenceSchema>,
  client: SafeBalanceClient,
): Promise<SafeBalanceSnapshot> {
  const reference = referenceSchema.parse(input);
  if ((await client.getChainId()) !== reference.chainId)
    throw new SafeReadError("chain_mismatch", "RPC chain does not match the requested chain");
  const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
  const balance = await client.getBalance({ address: reference.safe, blockNumber });
  return safeBalanceSchema.parse({
    ...reference,
    blockNumber: blockNumber.toString(),
    balance: balance.toString(),
  });
}
