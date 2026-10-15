import { getAddress, type PublicClient } from "viem";
import { z } from "zod";
import { parseProposal, safeAbi, safeTransactionArgs, safeTransactionSchema } from "./index.js";
import { safeVersionSchema, SUPPORTED_SAFE_VERSIONS } from "./versions.js";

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

export const proposalInspectionSchema = safeStateSchema.safeExtend({
  contractHash: hashSchema,
  nonceMatches: z.boolean(),
});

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
export type SafeRpcClient = Pick<PublicClient, "getChainId" | "getBlockNumber" | "readContract">;
export type SafeState = Omit<SafeStateSnapshot, "blockNumber" | "nonce"> & {
  blockNumber: bigint;
  nonce: bigint;
};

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

export async function inspectProposal(input: unknown, client: SafeRpcClient) {
  const proposal = parseProposal(input);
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
