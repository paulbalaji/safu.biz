import { encodeFunctionData, getAddress, type Hex, type PublicClient } from "viem";
import { z } from "zod";
import {
  parseProposal,
  safeAbi,
  safeTransactionArgs,
  safeTransactionSchema,
  type SafeProposal,
} from "./index.js";
import { safeVersionSchema, SUPPORTED_SAFE_VERSIONS } from "./versions.js";
import { nativeBatchRuntimeProofSchema } from "./native-batch.js";

export const MAX_SAFE_OWNERS = 256;
const chainIdSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const addressSchema = z.lazy(() => safeTransactionSchema.shape.to);
const decimalSchema = z.lazy(() => safeTransactionSchema.shape.nonce);
const hashSchema = z.string().regex(/^0x[0-9a-f]{64}$/);

export const safeStateSchema = z
  .strictObject({
    chainId: chainIdSchema,
    safe: addressSchema,
    blockNumber: decimalSchema,
    version: safeVersionSchema,
    nonce: decimalSchema,
    owners: z.array(addressSchema).min(1).max(MAX_SAFE_OWNERS),
    threshold: z.number().int().min(1).max(MAX_SAFE_OWNERS),
  })
  .refine((state) => state.threshold <= state.owners.length, "Threshold exceeds owner count")
  .refine((state) => new Set(state.owners).size === state.owners.length, "Duplicate Safe owners");

export const proposalInspectionSchema = safeStateSchema
  .safeExtend({
    contractHash: hashSchema,
    nonceMatches: z.boolean(),
    nativeBatchRuntime: z.lazy(() => nativeBatchRuntimeProofSchema).optional(),
  })
  .refine(
    (state) =>
      state.nativeBatchRuntime === undefined ||
      (state.nativeBatchRuntime.chainId === state.chainId &&
        state.nativeBatchRuntime.blockNumber === state.blockNumber),
    "Native batch runtime evidence does not match the account snapshot",
  );

export const configuredChainsSchema = z.strictObject({
  chains: z
    .array(
      z.strictObject({
        chainId: chainIdSchema,
        name: z.string().min(1).max(80),
        nativeCurrencySymbol: z.string().min(1).max(16),
        nativeCurrencyDecimals: z.number().int().min(0).max(36),
      }),
    )
    .max(32),
});

export const apiErrorSchema = z.strictObject({
  error: z.strictObject({ code: z.string(), message: z.string() }),
});

export type SafeStateSnapshot = z.infer<typeof safeStateSchema>;
export type ProposalInspectionSnapshot = z.infer<typeof proposalInspectionSchema>;
export type ConfiguredChains = z.infer<typeof configuredChainsSchema>;
export type ProposalNonceRelation = "stale" | "current" | "queued";
export type SafeRpcClient = Pick<PublicClient, "getChainId" | "getBlockNumber" | "readContract">;
export type SafeState = Omit<SafeStateSnapshot, "blockNumber" | "nonce"> & {
  blockNumber: bigint;
  nonce: bigint;
};

/** Classify a canonical proposal nonce against a freshly observed Safe nonce. */
export function proposalNonceRelation(
  proposalNonce: SafeProposal["transaction"]["nonce"],
  currentSafeNonce: SafeStateSnapshot["nonce"],
): ProposalNonceRelation {
  const proposed = BigInt(decimalSchema.parse(proposalNonce));
  const current = BigInt(decimalSchema.parse(currentSafeNonce));
  return proposed < current ? "stale" : proposed === current ? "current" : "queued";
}

export class SafeReadError extends Error {
  constructor(
    readonly code: "chain_mismatch" | "unsupported_safe" | "invalid_safe_state" | "hash_mismatch",
    message: string,
  ) {
    super(message);
    this.name = "SafeReadError";
  }
}

const safeReferenceSchema = z.strictObject({ chainId: chainIdSchema, safe: addressSchema });

export async function readSafeState(
  input: z.input<typeof safeReferenceSchema>,
  client: SafeRpcClient,
): Promise<SafeState> {
  const reference = safeReferenceSchema.parse(input);
  if ((await client.getChainId()) !== reference.chainId) {
    throw new SafeReadError("chain_mismatch", "RPC chain does not match the requested chain");
  }
  const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
  const at = { address: reference.safe, abi: safeAbi, blockNumber };
  const [version, nonce, owners, threshold] = await Promise.all([
    client.readContract({ ...at, functionName: "VERSION" }),
    client.readContract({ ...at, functionName: "nonce" }),
    client.readContract({ ...at, functionName: "getOwners" }),
    client.readContract({ ...at, functionName: "getThreshold" }),
  ]);
  if (!safeVersionSchema.safeParse(version).success) {
    throw new SafeReadError(
      "unsupported_safe",
      `Unsupported Safe version; supported versions: ${SUPPORTED_SAFE_VERSIONS.join(", ")}`,
    );
  }
  if (
    owners.length < 1 ||
    owners.length > MAX_SAFE_OWNERS ||
    threshold < 1n ||
    threshold > BigInt(MAX_SAFE_OWNERS)
  ) {
    throw new SafeReadError("invalid_safe_state", "Invalid or unsupported Safe threshold");
  }
  const parsed = safeStateSchema.safeParse({
    ...reference,
    version,
    blockNumber: blockNumber.toString(),
    nonce: nonce.toString(),
    owners: owners.map((owner) => getAddress(owner)),
    threshold: Number(threshold),
  });
  if (!parsed.success)
    throw new SafeReadError("invalid_safe_state", "Invalid or unsupported Safe state");
  return { ...parsed.data, blockNumber, nonce };
}

/** Module-internal composition type; public entry points must first parse a fresh local clone. */
export type CanonicalProposal = Readonly<Omit<SafeProposal, "transaction">> & {
  readonly transaction: Readonly<SafeProposal["transaction"]>;
};

/** Internal only: proposal was already canonically checked by the public entry point. */
export function encodeCanonicalExecuteTransaction(
  proposal: CanonicalProposal,
  packedSignatures: Hex,
): Hex {
  const signatures = safeTransactionSchema.shape.data.parse(packedSignatures);
  if (signatures === "0x" || (signatures.length - 2) % 130 !== 0)
    throw new Error("Expected packed 65-byte EOA signatures");
  return encodeFunctionData({
    abi: safeAbi,
    functionName: "execTransaction",
    args: [...safeTransactionArgs(proposal.transaction), signatures],
  });
}

export async function inspectProposal(input: unknown, client: SafeRpcClient) {
  const parsed = parseProposal(input);
  const proposal = Object.freeze({ ...parsed, transaction: Object.freeze(parsed.transaction) });
  return inspectCanonicalProposal(proposal, client);
}

/** Internal only: retain the public wrapper's canonical parse without rehashing calldata. */
export async function inspectCanonicalProposal(proposal: CanonicalProposal, client: SafeRpcClient) {
  const state = await readSafeState({ chainId: proposal.chainId, safe: proposal.safe }, client);
  const contractHash = await client.readContract({
    address: proposal.safe,
    abi: safeAbi,
    blockNumber: state.blockNumber,
    functionName: "getTransactionHash",
    args: [...safeTransactionArgs(proposal.transaction), BigInt(proposal.transaction.nonce)],
  });
  if (contractHash.toLowerCase() !== proposal.safeTxHash) {
    throw new SafeReadError("hash_mismatch", "Contract and local Safe hashes disagree");
  }
  return {
    ...state,
    contractHash: proposal.safeTxHash,
    nonceMatches: state.nonce === BigInt(proposal.transaction.nonce),
  };
}

export function serializeSafeState(state: SafeState): SafeStateSnapshot {
  return safeStateSchema.parse({
    ...state,
    blockNumber: state.blockNumber.toString(),
    nonce: state.nonce.toString(),
  });
}

export function serializeProposalInspection(
  state: Awaited<ReturnType<typeof inspectProposal>>,
): ProposalInspectionSnapshot {
  return proposalInspectionSchema.parse({
    ...state,
    blockNumber: state.blockNumber.toString(),
    nonce: state.nonce.toString(),
  });
}
