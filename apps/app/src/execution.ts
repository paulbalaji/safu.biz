import {
  MAX_OWNER_SIGNATURES,
  browserExecutionPolicyReason,
  browserSimulationRequestSchema,
  browserSimulationResponseSchema,
  encodeExecuteTransaction,
  ownerSignatureSchema,
  parseProposal,
  proposalInspectionSchema,
  validateAndPackSignatures,
  type BrowserSimulationRequest,
  type BrowserSimulationResponse,
  type OwnerSignature,
  type ProposalInspectionSnapshot,
  type SafeProposal,
} from "@safu/core";
import { numberToHex, type EIP1193Provider, type Hex } from "viem";
import { z } from "zod";
import { assertNativeBatchRuntimeProof } from "@safu/core/native-batch";
import { AppError } from "./api.js";
import { assertInspection } from "./proposals.js";
import { walletIdentity, type WalletIdentity } from "./wallet.js";

export interface BrowserExecutionContext {
  provider: EIP1193Provider;
  wallet: WalletIdentity;
  proposal: SafeProposal;
  signatures: readonly OwnerSignature[];
  inspect: () => Promise<ProposalInspectionSnapshot>;
  simulate: (body: BrowserSimulationRequest) => Promise<BrowserSimulationResponse>;
  isCurrent: () => boolean;
}
export interface BrowserExecutionPlan {
  proposal: SafeProposal;
  signatures: readonly OwnerSignature[];
  packedSignatures: Hex;
  simulation: BrowserSimulationResponse;
}

export class WalletSubmissionError extends AppError {
  constructor(readonly kind: "rejected" | "unknown") {
    super(
      kind === "rejected"
        ? "Transaction submission was declined in your wallet."
        : "The wallet did not return a valid transaction hash. Check your wallet before trying again.",
    );
    this.name = "WalletSubmissionError";
  }
}

function ensureCurrent(context: Pick<BrowserExecutionContext, "isCurrent">) {
  if (!context.isCurrent())
    throw new AppError("The proposal, approvals or wallet changed. Simulate execution again.");
}
function assertExecutor(expected: WalletIdentity, actual: WalletIdentity, proposal: SafeProposal) {
  // Any payer can execute a genuine owner quorum. Owner signing has a separate guard.
  if (
    expected.account !== actual.account ||
    expected.chainId !== actual.chainId ||
    actual.chainId !== proposal.chainId
  )
    throw new AppError(
      "The wallet account or network changed. Connect the expected account on this proposal's chain before executing.",
    );
}
function snapshot(context: BrowserExecutionContext) {
  ensureCurrent(context);
  if (!Array.isArray(context.signatures) || context.signatures.length > MAX_OWNER_SIGNATURES)
    throw new AppError(`At most ${MAX_OWNER_SIGNATURES} owner approvals are supported.`);
  try {
    return {
      ...context,
      wallet: { ...context.wallet },
      proposal: parseProposal(context.proposal),
      signatures: context.signatures.map((entry) => ownerSignatureSchema.parse(entry)),
    };
  } catch {
    throw new AppError("The proposal or approvals are invalid. Review the original files again.");
  }
}
async function pack(
  proposal: SafeProposal,
  signatures: readonly OwnerSignature[],
  state: ProposalInspectionSnapshot,
) {
  try {
    const packed = await validateAndPackSignatures(
      proposal,
      signatures,
      state.owners,
      state.threshold,
    );
    // Recovery can fill the microtask queue. Let queued account/navigation events
    // run before the caller checks context and starts another RPC/wallet phase.
    await new Promise<void>((done) => setTimeout(done, 0));
    return packed;
  } catch {
    throw new AppError(
      "The approvals do not form a valid current-owner quorum. Check every approval and simulate again.",
    );
  }
}

export async function prepareBrowserExecution(
  input: BrowserExecutionContext,
  outerFrame?: { gasLimit: string; gasPrice: string },
): Promise<BrowserExecutionPlan> {
  // Capture mutable caller data before the first wallet/network await.
  const context = snapshot(input);
  const { proposal, signatures, wallet } = context;
  const policy = browserExecutionPolicyReason(proposal);
  if (policy) throw new AppError(policy);
  assertExecutor(wallet, await walletIdentity(context.provider), proposal);
  ensureCurrent(context);
  const checked = proposalInspectionSchema.safeParse(await context.inspect());
  ensureCurrent(context);
  if (!checked.success) throw new AppError("Safu returned an invalid execution account snapshot.");
  assertInspection(proposal, checked.data);
  try {
    assertNativeBatchRuntimeProof(
      proposal,
      { chainId: checked.data.chainId, blockNumber: checked.data.blockNumber },
      checked.data.nativeBatchRuntime,
    );
  } catch {
    throw new AppError("The batch helper code could not be verified for this account check.");
  }
  const packedSignatures = await pack(proposal, signatures, checked.data);
  ensureCurrent(context);
  const request = browserSimulationRequestSchema.parse({
    proposal,
    packedSignatures,
    sender: wallet.account,
    ...(outerFrame
      ? { outerGasLimit: outerFrame.gasLimit, outerGasPrice: outerFrame.gasPrice }
      : {}),
  });
  const response = browserSimulationResponseSchema.safeParse(await context.simulate(request));
  ensureCurrent(context);
  if (!response.success) throw new AppError("Safu returned an invalid execution simulation.");
  const simulation = response.data;
  if (
    outerFrame &&
    (simulation.gas !== outerFrame.gasLimit || simulation.gasPrice !== outerFrame.gasPrice)
  )
    throw new AppError(
      "The simulation does not match the reviewed outer gas limit and price. Simulate again.",
    );
  assertInspection(proposal, simulation.state);
  try {
    assertNativeBatchRuntimeProof(
      proposal,
      {
        chainId: simulation.state.chainId,
        blockNumber: simulation.state.blockNumber,
        blockHash: simulation.blockHash,
      },
      simulation.nativeBatchRuntime,
    );
  } catch {
    throw new AppError(
      "The batch helper code does not match this execution simulation. Simulate again.",
    );
  }
  if (
    simulation.sender !== wallet.account ||
    simulation.data !== encodeExecuteTransaction(proposal, packedSignatures)
  )
    throw new AppError("The simulation does not match the reviewed sender and exact transaction.");
  const freshPacked = await pack(proposal, signatures, simulation.state);
  ensureCurrent(context);
  if (freshPacked !== packedSignatures)
    throw new AppError("The current Safe quorum changed during simulation. Simulate again.");
  assertExecutor(wallet, await walletIdentity(context.provider), proposal);
  ensureCurrent(context);
  return { proposal, signatures, packedSignatures, simulation };
}

function material(plan: BrowserExecutionPlan): string {
  const { state, attestation } = plan.simulation;
  return JSON.stringify({
    chainId: plan.proposal.chainId,
    safe: plan.proposal.safe,
    safeTxHash: plan.proposal.safeTxHash,
    packed: plan.packedSignatures,
    data: plan.simulation.data,
    sender: plan.simulation.sender,
    gas: plan.simulation.gas,
    gasPrice: plan.simulation.gasPrice,
    version: state.version,
    owners: [...state.owners].sort(),
    threshold: state.threshold,
    runtime: {
      safe: attestation.safe,
      version: attestation.version,
      variant: attestation.variant,
      proxyCodeHash: attestation.proxyCodeHash,
      singleton: attestation.singleton,
      singletonCodeHash: attestation.singletonCodeHash,
    },
    nativeBatchRuntime: plan.simulation.nativeBatchRuntime
      ? {
          address: plan.simulation.nativeBatchRuntime.address,
          codeHash: plan.simulation.nativeBatchRuntime.codeHash,
        }
      : undefined,
  });
}
function declined(error: unknown): boolean {
  let current = error;
  for (let depth = 0; depth < 6 && typeof current === "object" && current !== null; depth++) {
    if ("code" in current && current.code === 4001) return true;
    current = "cause" in current ? current.cause : undefined;
  }
  return false;
}
const transactionHashSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/)
  .transform((value): Hex => `0x${value.slice(2).toLowerCase()}`);

/**
 * The caller owns the global wallet request mutex and pending-attempt persistence.
 * No timer unlock, retry or alternate send method is performed here.
 */
export async function submitBrowserExecution(
  input: BrowserExecutionContext,
  reviewedPlan: BrowserExecutionPlan,
  onBeforeSend: (freshPlan: BrowserExecutionPlan) => void,
): Promise<
  | { status: "changed"; plan: BrowserExecutionPlan }
  | { status: "submitted"; plan: BrowserExecutionPlan; transactionHash: Hex }
> {
  const context = snapshot(input);
  const reviewed = material(reviewedPlan);
  const plan = await prepareBrowserExecution(context, {
    gasLimit: reviewedPlan.simulation.gas,
    gasPrice: reviewedPlan.simulation.gasPrice,
  });
  ensureCurrent(context);
  if (material(plan) !== reviewed) return { status: "changed", plan };
  assertExecutor(context.wallet, await walletIdentity(context.provider), plan.proposal);
  ensureCurrent(context);
  const transaction = {
    from: plan.simulation.sender,
    to: plan.proposal.safe,
    data: plan.simulation.data,
    value: "0x0",
    gas: numberToHex(BigInt(plan.simulation.gas)),
    gasPrice: numberToHex(BigInt(plan.simulation.gasPrice)),
    chainId: numberToHex(plan.proposal.chainId),
    type: "0x0",
  } as const;
  onBeforeSend(plan);
  let returned: unknown;
  try {
    returned = await context.provider.request({
      method: "eth_sendTransaction",
      params: [transaction],
    });
  } catch (error) {
    throw new WalletSubmissionError(declined(error) ? "rejected" : "unknown");
  }
  const hash = transactionHashSchema.safeParse(returned);
  if (!hash.success) throw new WalletSubmissionError("unknown");
  // A late hash can represent a broadcast transaction. Never discard it merely
  // because the current view/account changed while the wallet prompt was open.
  return { status: "submitted", plan, transactionHash: hash.data };
}
