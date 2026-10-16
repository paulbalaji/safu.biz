import { getAddress, zeroAddress, type Address, type Hex } from "viem";
import { z } from "zod";
import {
  contractAbiEvidenceSchema,
  decodeContractAbiCandidates,
  type ContractAbiCandidates,
} from "./contract-abi.js";
import { safeTransactionSchema } from "./index.js";

export const EIP1967_IMPLEMENTATION_SLOT =
  "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";

const wordSchema = z
  .string()
  .length(66)
  .pipe(z.string().regex(/^0x[0-9a-fA-F]{64}$/))
  .transform((value): Hex => `0x${value.slice(2).toLowerCase()}`);
const chainIdSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const addressSchema = z.lazy(() => safeTransactionSchema.shape.to);
const nonzeroAddressSchema = addressSchema.refine((value) => value !== zeroAddress);

/** Observe the low 160 bits only; this does not establish proxy dispatch. */
export function implementationAddressFromSlot(slotWord: unknown): Address {
  const word = wordSchema.parse(slotWord);
  return getAddress(`0x${word.slice(-40)}`);
}

/** Separate from direct-target ABI evidence: this packet cannot seed composition. */
export const implementationAbiEvidenceSchema = z
  .strictObject({
    schemaVersion: z.literal("safu.implementation-abi.v1"),
    chainId: chainIdSchema,
    target: nonzeroAddressSchema,
    targetRuntimeCodeHash: wordSchema,
    blockNumber: z.lazy(() => safeTransactionSchema.shape.nonce),
    blockHash: wordSchema,
    slot: z.literal(EIP1967_IMPLEMENTATION_SLOT),
    slotWord: wordSchema,
    implementation: nonzeroAddressSchema,
    dispatch: z.literal("unverified"),
    implementationAbi: contractAbiEvidenceSchema,
  })
  .transform((evidence, ctx) => {
    if (
      evidence.target === evidence.implementation ||
      implementationAddressFromSlot(evidence.slotWord) !== evidence.implementation ||
      evidence.implementationAbi.chainId !== evidence.chainId ||
      evidence.implementationAbi.address !== evidence.implementation ||
      evidence.implementationAbi.blockNumber !== evidence.blockNumber ||
      evidence.implementationAbi.blockHash !== evidence.blockHash
    )
      ctx.addIssue({
        code: "custom",
        message: "Implementation ABI evidence does not match its slot, target or block",
      });
    return evidence;
  });
export type ImplementationAbiEvidence = z.infer<typeof implementationAbiEvidenceSchema>;

export interface ImplementationAbiCandidates {
  evidence: ImplementationAbiEvidence;
  /** The decoded address is the observed implementation, never the signed target. */
  decoded: ContractAbiCandidates;
}

const contextSchema = z.strictObject({
  chainId: chainIdSchema,
  address: addressSchema,
  data: z.lazy(() => safeTransactionSchema.shape.data),
});

/** Conditional interpretations only; the caller must qualify execution context. */
export function decodeImplementationAbiCandidates(
  contextInput: unknown,
  evidenceInput: unknown,
): ImplementationAbiCandidates {
  const context = contextSchema.parse(contextInput);
  const evidence = implementationAbiEvidenceSchema.parse(evidenceInput);
  if (context.chainId !== evidence.chainId || context.address !== evidence.target)
    throw new Error("Implementation ABI evidence does not match the expected chain and target");
  return {
    evidence,
    decoded: decodeContractAbiCandidates(
      { chainId: context.chainId, address: evidence.implementation, data: context.data },
      evidence.implementationAbi,
    ),
  };
}
