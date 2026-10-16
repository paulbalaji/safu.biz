import { discoveryChainPrefixes, safeTransactionSchema } from "@safu/core";

export function safeWalletUrl(chainId: number, address: string): string | undefined {
  if (!Number.isSafeInteger(chainId) || chainId <= 0) return undefined;
  const prefix = discoveryChainPrefixes[chainId];
  if (prefix === undefined) return undefined;
  const safe = safeTransactionSchema.shape.to.safeParse(address);
  if (!safe.success) return undefined;
  return `https://app.safe.global/home?safe=${prefix}:${safe.data}`;
}
