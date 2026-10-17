import {
  encodeFunctionData,
  getAddress,
  isAddress,
  parseAbi,
  zeroAddress,
  type Address,
} from "viem";
import { z } from "zod";
import { createProposal, proposalSchema, type SafeProposal } from "./index.js";
import { MAX_SAFE_OWNERS, safeStateSchema, type SafeStateSnapshot } from "./rpc.js";

export const SAFE_OWNER_SENTINEL = "0x0000000000000000000000000000000000000001" as const;

const addressSchema = z
  .string()
  .length(42)
  .refine((value) => isAddress(value, { strict: true }), "Invalid address or checksum")
  .transform((value) => getAddress(value));
const thresholdSchema = z.number().int().min(1).max(MAX_SAFE_OWNERS);

export const safeGovernanceChangeSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("add_owner"),
    owner: addressSchema,
    threshold: thresholdSchema,
  }),
  z.strictObject({
    kind: z.literal("remove_owner"),
    owner: addressSchema,
    threshold: thresholdSchema,
  }),
  z.strictObject({
    kind: z.literal("replace_owner"),
    owner: addressSchema,
    replacement: addressSchema,
  }),
  z.strictObject({ kind: z.literal("change_threshold"), threshold: thresholdSchema }),
]);

export type SafeGovernanceChange = z.infer<typeof safeGovernanceChangeSchema>;

export const safeGovernancePlanSchema = z.strictObject({
  proposal: z.lazy(() => proposalSchema),
  change: safeGovernanceChangeSchema,
  basis: z.lazy(() => safeStateSchema),
});

export interface SafeGovernancePlan {
  proposal: SafeProposal;
  change: SafeGovernanceChange;
  basis: SafeStateSnapshot;
}

export class SafeGovernanceBasisError extends Error {
  constructor(message = "The Safe owner policy changed after this request was prepared") {
    super(message);
    this.name = "SafeGovernanceBasisError";
  }
}

const ownerManagerAbi = parseAbi([
  "function addOwnerWithThreshold(address owner, uint256 threshold)",
  "function removeOwner(address prevOwner, address owner, uint256 threshold)",
  "function swapOwner(address prevOwner, address oldOwner, address newOwner)",
  "function changeThreshold(uint256 threshold)",
]);

function refuseReservedOwner(owner: Address, safe: Address) {
  if (owner === zeroAddress) throw new Error("Owner cannot be the zero address");
  if (owner === SAFE_OWNER_SENTINEL) throw new Error("Owner cannot be the Safe owner sentinel");
  if (owner === safe) throw new Error("The Safe cannot be its own owner");
}

function predecessorFor(owners: Address[], index: number): Address {
  if (index === 0) return SAFE_OWNER_SENTINEL;
  const predecessor = owners[index - 1];
  if (predecessor === undefined) throw new Error("Could not derive the preceding Safe owner");
  return predecessor;
}

function requestedData(state: SafeStateSnapshot, change: SafeGovernanceChange) {
  if (change.kind === "add_owner") {
    refuseReservedOwner(change.owner, state.safe);
    if (state.owners.includes(change.owner)) throw new Error("Address is already a Safe owner");
    if (state.owners.length >= MAX_SAFE_OWNERS)
      throw new Error(`Safe owner count cannot exceed ${MAX_SAFE_OWNERS}`);
    if (change.threshold > state.owners.length + 1)
      throw new Error("Threshold exceeds the resulting owner count");
    return encodeFunctionData({
      abi: ownerManagerAbi,
      functionName: "addOwnerWithThreshold",
      args: [change.owner, BigInt(change.threshold)],
    });
  }
  if (change.kind === "remove_owner") {
    refuseReservedOwner(change.owner, state.safe);
    const index = state.owners.indexOf(change.owner);
    if (index < 0) throw new Error("Address is not a current Safe owner");
    if (state.owners.length === 1) throw new Error("A Safe must retain at least one owner");
    if (change.threshold > state.owners.length - 1)
      throw new Error("Threshold exceeds the resulting owner count");
    return encodeFunctionData({
      abi: ownerManagerAbi,
      functionName: "removeOwner",
      args: [predecessorFor(state.owners, index), change.owner, BigInt(change.threshold)],
    });
  }
  if (change.kind === "replace_owner") {
    refuseReservedOwner(change.owner, state.safe);
    refuseReservedOwner(change.replacement, state.safe);
    const index = state.owners.indexOf(change.owner);
    if (index < 0) throw new Error("Address is not a current Safe owner");
    if (change.replacement === change.owner) throw new Error("Replacement owner must be different");
    if (state.owners.includes(change.replacement))
      throw new Error("Replacement is already a Safe owner");
    return encodeFunctionData({
      abi: ownerManagerAbi,
      functionName: "swapOwner",
      args: [predecessorFor(state.owners, index), change.owner, change.replacement],
    });
  }
  if (change.threshold > state.owners.length)
    throw new Error("Threshold exceeds the current owner count");
  if (change.threshold === state.threshold)
    throw new Error("Threshold is already set to this value");
  return encodeFunctionData({
    abi: ownerManagerAbi,
    functionName: "changeThreshold",
    args: [BigInt(change.threshold)],
  });
}

/** Compose one exact Safe self-call from a fresh, ordered owner snapshot. */
export function createSafeGovernancePlan(input: {
  state: unknown;
  change: unknown;
}): SafeGovernancePlan {
  const state = safeStateSchema.parse(input.state);
  const change = safeGovernanceChangeSchema.parse(input.change);
  for (const owner of state.owners) refuseReservedOwner(owner, state.safe);
  const proposal = createProposal({
    chainId: state.chainId,
    safe: state.safe,
    transaction: {
      to: state.safe,
      value: "0",
      data: requestedData(state, change),
      operation: 0,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce: state.nonce,
    },
  });
  return safeGovernancePlanSchema.parse({ proposal, change, basis: state });
}

function sameBasis(left: SafeStateSnapshot, right: SafeStateSnapshot) {
  return (
    left.chainId === right.chainId &&
    left.safe === right.safe &&
    left.version === right.version &&
    left.nonce === right.nonce &&
    left.threshold === right.threshold &&
    left.owners.length === right.owners.length &&
    left.owners.every((owner, index) => owner === right.owners[index])
  );
}

/** Refuse any semantic basis drift before checking that the stored request still recomposes exactly. */
export function assertSafeGovernanceBasis(
  planInput: SafeGovernancePlan,
  stateInput: unknown,
): SafeStateSnapshot {
  const plan = safeGovernancePlanSchema.parse(planInput);
  const state = safeStateSchema.parse(stateInput);
  if (!sameBasis(plan.basis, state)) throw new SafeGovernanceBasisError();
  const recomposed = createSafeGovernancePlan({ state, change: plan.change });
  if (
    recomposed.proposal.safeTxHash !== plan.proposal.safeTxHash ||
    recomposed.proposal.transaction.data !== plan.proposal.transaction.data ||
    recomposed.proposal.transaction.to !== plan.proposal.transaction.to
  )
    throw new SafeGovernanceBasisError("The stored owner-policy request is inconsistent");
  return state;
}
