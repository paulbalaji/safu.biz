import {
  ownerSignatureSchema,
  assertCanonicalEoaSignature,
  safeTypedData,
  validateOwnerSignatures,
  type SafeProposal,
  type ProposalInspectionSnapshot,
} from "@safu/core";
import { createClient, custom, getAddress, type Address, type EIP1193Provider } from "viem";
import { signTypedData } from "viem/actions";
import { z } from "zod";
import { AppError } from "./api.js";
import { assertApprovalInspection } from "./proposals.js";

export interface WalletIdentity {
  account: Address;
  chainId: number;
}
const accountsSchema = z.array(z.string()).max(256);
const chainSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]+$/)
  .transform((value) => Number(BigInt(value)))
  .refine((value) => Number.isSafeInteger(value) && value > 0);
const invalidIdentityMessage =
  "Your wallet returned an invalid account or network. Reconnect it and try again.";

export async function walletIdentity(provider: EIP1193Provider): Promise<WalletIdentity> {
  // Fence simple network transitions around the account read. This is not an
  // atomic snapshot: events and the caller's current-context checks still apply.
  const before = chainSchema.safeParse(await provider.request({ method: "eth_chainId" }));
  if (!before.success) throw new AppError(invalidIdentityMessage);
  const accounts = await provider.request({ method: "eth_accounts" });
  const first = accountsSchema.parse(accounts)[0];
  if (!first) throw new AppError("Your wallet is disconnected. Connect an owner account.");
  let account: Address;
  try {
    account = getAddress(first);
  } catch {
    throw new AppError(invalidIdentityMessage);
  }
  const after = chainSchema.safeParse(await provider.request({ method: "eth_chainId" }));
  if (!after.success) throw new AppError(invalidIdentityMessage);
  if (before.data !== after.data)
    throw new AppError(
      "The wallet network changed while checking its identity. Reconnect and try again.",
    );
  return { account, chainId: after.data };
}

export function assertWallet(
  expected: WalletIdentity,
  actual: WalletIdentity,
  proposal: SafeProposal,
  inspection: ProposalInspectionSnapshot,
) {
  if (expected.account !== actual.account || expected.chainId !== actual.chainId)
    throw new AppError("The wallet account or network changed. Reconnect before signing.");
  if (actual.chainId !== proposal.chainId)
    throw new AppError(
      `Switch your wallet to chain ${proposal.chainId}, then reconnect. Safu will not switch networks automatically.`,
    );
  if (!inspection.owners.includes(actual.account))
    throw new AppError("The connected account is not a current owner of this Safe.");
}

export interface SignContext {
  provider: EIP1193Provider;
  proposal: SafeProposal;
  wallet: WalletIdentity;
  inspect: () => Promise<ProposalInspectionSnapshot>;
  isCurrent: () => boolean;
}

export async function signOwnerProposal(context: SignContext) {
  const ensureCurrent = () => {
    if (!context.isCurrent())
      throw new AppError("The proposal or wallet changed. This signing result was discarded.");
  };
  ensureCurrent();
  const before = await context.inspect();
  ensureCurrent();
  assertApprovalInspection(context.proposal, before);
  assertWallet(context.wallet, await walletIdentity(context.provider), context.proposal, before);
  ensureCurrent();
  const wallet = createClient({ transport: custom(context.provider, { retryCount: 0 }) });
  const raw = await signTypedData(wallet, {
    account: context.wallet.account,
    ...safeTypedData(context.proposal),
  });
  ensureCurrent();
  // Owner state can change while the wallet prompt is open. Recheck it before exporting approval.
  const after = await context.inspect();
  ensureCurrent();
  assertApprovalInspection(context.proposal, after);
  assertWallet(context.wallet, await walletIdentity(context.provider), context.proposal, after);
  const signature = ownerSignatureSchema.parse({ owner: context.wallet.account, signature: raw });
  // A typed-data request must return its own scheme, even though imported approvals
  // may independently use Safe's native prefixed-hash mode.
  assertCanonicalEoaSignature(signature.signature);
  await validateOwnerSignatures(context.proposal, [signature], after.owners);
  ensureCurrent();
  return { signature, inspection: after };
}

export function walletMessage(error: unknown, action: "connect" | "sign"): string {
  if (error instanceof AppError) return error.message;
  let current = error;
  for (let depth = 0; depth < 6 && typeof current === "object" && current !== null; depth++) {
    if ("code" in current && current.code === 4001)
      return action === "sign"
        ? "Signing was declined. No approval was saved."
        : "Wallet connection was declined.";
    current = "cause" in current ? current.cause : undefined;
  }
  return action === "sign"
    ? "The wallet could not produce a valid approval. No signing fallback was attempted."
    : "Could not connect your owner wallet. Check the wallet and try again.";
}
