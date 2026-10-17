import {
  publicationRequestSchema,
  validatePublicationPlan,
  type PublicationPlan,
  type PublicationRequest,
  type PublisherDeployment,
} from "@safu/core/publication-coordination";
import { keccak256, numberToHex, type EIP1193Provider, type Hex } from "viem";
import { z } from "zod";
import { AppError } from "./api.js";
import { walletIdentity, type WalletIdentity } from "./wallet.js";
import type { PublicationJournal, PublicationSubmission } from "./publication-submission.js";

export interface BrowserPublicationContext {
  provider: EIP1193Provider;
  wallet: WalletIdentity;
  deployment: PublisherDeployment;
  request: PublicationRequest;
  prepare(request: PublicationRequest): Promise<unknown>;
  isCurrent(): boolean;
}
export class PublicationSubmissionError extends AppError {
  constructor(readonly kind: "rejected" | "unknown") {
    super(
      kind === "rejected"
        ? "Publication was declined in your wallet. Your owner approval is unchanged."
        : "The wallet did not return a usable publication hash. It may have submitted. Check your wallet before trying again.",
    );
  }
}
function ensureCurrent(context: BrowserPublicationContext) {
  if (!context.isCurrent())
    throw new AppError(
      "The proposal, publication configuration or wallet changed. Check publication again.",
    );
}
async function assertPayer(context: BrowserPublicationContext) {
  const actual = await walletIdentity(context.provider);
  ensureCurrent(context);
  if (
    actual.account !== context.wallet.account ||
    actual.chainId !== context.wallet.chainId ||
    actual.chainId !== context.request.proposal.chainId ||
    actual.account !== context.request.payer
  )
    throw new AppError(
      "Connect the selected fee-paying wallet on the proposal network before publishing.",
    );
}
function requestOf(plan: PublicationPlan): PublicationRequest {
  return publicationRequestSchema.parse({
    kind: plan.kind,
    proposal: plan.proposal,
    payer: plan.payer,
    ...(plan.kind === "approval" ? { signature: plan.signature } : {}),
  });
}
function captured(context: BrowserPublicationContext): BrowserPublicationContext {
  ensureCurrent(context);
  return {
    ...context,
    wallet: { ...context.wallet },
    request: publicationRequestSchema.parse(context.request),
    deployment: structuredClone(context.deployment),
  };
}
export async function prepareBrowserPublication(
  input: BrowserPublicationContext,
): Promise<PublicationPlan> {
  const context = captured(input);
  await assertPayer(context);
  const plan = await validatePublicationPlan(
    await context.prepare(context.request),
    context.deployment,
  );
  ensureCurrent(context);
  if (JSON.stringify(requestOf(plan)) !== JSON.stringify(context.request))
    throw new AppError("The publication plan does not match the requested proposal and payer.");
  await assertPayer(context);
  return plan;
}
function material(plan: PublicationPlan) {
  return JSON.stringify({
    request: requestOf(plan),
    deployment: plan.deployment,
    to: plan.to,
    data: plan.data,
    value: plan.value,
    gasLimit: plan.gasLimit,
  });
}
function rejected(error: unknown) {
  let current = error;
  for (let depth = 0; depth < 6 && typeof current === "object" && current !== null; depth++) {
    if ("code" in current && current.code === 4001) return true;
    current = "cause" in current ? current.cause : undefined;
  }
  return false;
}
const hashSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/)
  .transform((value): Hex => `0x${value.slice(2).toLowerCase()}`);

/** Caller holds the shared wallet mutex until the actual wallet request settles. */
export async function submitBrowserPublication(
  input: BrowserPublicationContext,
  reviewed: PublicationPlan,
  journal: PublicationJournal,
  onAccepted?: (record: PublicationSubmission) => void,
): Promise<
  | { status: "changed"; plan: PublicationPlan }
  | {
      status: "submitted";
      plan: PublicationPlan;
      transactionHash: Hex;
      persistenceWarning?: string;
    }
> {
  const context = captured(input);
  if (journal.read())
    throw new AppError("Resolve the previous publication attempt before publishing again.");
  const checked = await validatePublicationPlan(reviewed, context.deployment);
  const plan = await prepareBrowserPublication(context);
  ensureCurrent(context);
  if (material(plan) !== material(checked)) return { status: "changed", plan };
  await assertPayer(context);
  if (journal.read())
    throw new AppError("A publication attempt is already unresolved. Check its status first.");
  const pending: PublicationSubmission = {
    schemaVersion: "safu.publication-submission.v1",
    status: "wallet-pending",
    kind: plan.kind,
    chainId: plan.proposal.chainId,
    safe: plan.proposal.safe,
    safeTxHash: plan.proposal.safeTxHash,
    calldataHash: keccak256(plan.data),
    payer: plan.payer,
    publisher: plan.to,
  };
  // Refuse submission if its recovery hint cannot be persisted first.
  journal.write(pending);
  let returned: unknown;
  try {
    returned = await context.provider.request({
      method: "eth_sendTransaction",
      params: [
        {
          from: plan.payer,
          to: plan.to,
          data: plan.data,
          value: "0x0",
          gas: numberToHex(BigInt(plan.gasLimit)),
          chainId: numberToHex(plan.proposal.chainId),
        },
      ],
    });
  } catch (error) {
    if (rejected(error)) {
      journal.write(undefined);
      throw new PublicationSubmissionError("rejected");
    }
    throw new PublicationSubmissionError("unknown");
  }
  const parsed = hashSchema.safeParse(returned);
  if (!parsed.success) throw new PublicationSubmissionError("unknown");
  const accepted: PublicationSubmission = {
    ...pending,
    status: "submitted",
    transactionHash: parsed.data,
  };
  let persistenceWarning: string | undefined;
  try {
    journal.write(accepted);
  } catch {
    persistenceWarning =
      "Copy the accepted publication hash before leaving. Its reference could not be saved in this tab.";
  }
  // Even after navigation, an accepted hash belongs to the original submitted context.
  try {
    onAccepted?.(accepted);
  } catch {
    persistenceWarning =
      "The publication was accepted. Copy its hash before leaving; the current view could not retain the reference.";
  }
  return {
    status: "submitted",
    plan,
    transactionHash: parsed.data,
    ...(persistenceWarning ? { persistenceWarning } : {}),
  };
}
