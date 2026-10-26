import {
  concatHex,
  getAddress,
  hashTypedData,
  isAddress,
  parseAbi,
  type Address,
  type Hex,
} from "viem";
import { z } from "zod";
import { encodeCanonicalExecuteTransaction } from "./rpc.js";
import { assertSafeEoaSignature, recoverSafeEoaSigner } from "./ecdsa.js";
export { assertCanonicalEoaSignature, assertSafeEoaSignature } from "./ecdsa.js";

export {
  decodeFunctionCandidates,
  functionSelectorSchema,
  functionSignaturesSchema,
  FUNCTION_SIGNATURE_LIMITS,
  type FunctionSignatures,
  type FunctionCandidates,
  type FunctionCandidate,
  type FunctionArgumentValue,
} from "./function-signatures.js";

export {
  contractAbiEvidenceSchema,
  normalizeContractAbi,
  decodeContractAbiCandidates,
  CONTRACT_ABI_LIMITS,
  type ContractAbiEvidence,
  type ContractAbiCandidates,
  type NormalizedContractAbi,
} from "./contract-abi.js";

export {
  encodeProposalEnvelope,
  decodeProposalEnvelope,
  encodeProposalPublication,
  recoverProposalPublication,
  readPublishedProposal,
  proposalPublisherAbi,
  publicationReferenceSchema,
  MAX_PROPOSAL_ENVELOPE_BYTES,
  MAX_PUBLICATION_RECEIPT_LOGS,
  MAX_PUBLICATION_RECEIPT_DATA_BYTES,
  type PublicationReference,
  type PublicationClient,
} from "./publication.js";

export {
  decodeProposal,
  DECODING_LIMITS,
  type ProposalExplanation,
  type CallExplanation,
  type CallCandidate,
  type DecodedArgument,
  type DecodingIssue,
} from "./decoding.js";

export {
  DISCOVERY_PAGE_SIZE,
  discoveryChainPrefixes,
  MAX_DISCOVERY_OFFSET,
  discoveryResponseSchema,
  discoveryChainsSchema,
  importVerifyRequestSchema,
  importVerifyResponseSchema,
  type DiscoveryResponse,
  type ImportVerifyResponse,
} from "./discovery.js";

export {
  analyzeTransaction,
  type TransactionAnalysis,
  explainTransactionIntents,
  isAdministrativeIntentKind,
  type TransactionIntents,
  type TransactionIntentAction,
  type TransactionIntentKind,
} from "./transaction-intents.js";

export { SUPPORTED_SAFE_VERSIONS, safeVersionSchema, type SafeVersion } from "./versions.js";
export {
  assertSafeExecutionReceipt,
  readSafeExecutionOutcome,
  safeExecutionEventsAbi,
  type SafeExecutionReceipt,
  type SafeExecutionOutcome,
} from "./execution.js";

export { readExecutionLookup, type ExecutionReadClient } from "./execution-outcome.js";

export {
  prepareSafeExecution,
  simulatePackedSafeExecution,
  simulateBrowserSafeExecution,
  type BrowserSafeExecutionOptions,
  SafeExecutionPreparationError,
  MAX_EXECUTION_GAS,
  type SafeExecutionClient,
  type SafeExecutionOptions,
} from "./execution-preparation.js";

export {
  attestSafeRuntime,
  UnsupportedSafeRuntimeError,
  type SafeRuntimeClient,
  type SafeRuntimeAttestation,
  type SafeRuntimeAttestationInput,
} from "./attestation.js";

export {
  browserExecutionPolicyReason,
  browserSimulationRequestSchema,
  browserSimulationResponseSchema,
  executionReferenceSchema,
  executionLookupResponseSchema,
  executionDataSchema,
  MAX_EXECUTION_DATA_BYTES,
  type BrowserSimulationRequest,
  type BrowserSimulationResponse,
  type ExecutionReference,
  type ExecutionLookupResponse,
} from "./browser-execution.js";

export {
  interpretStandardRevert,
  MAX_STANDARD_REVERT_DATA_BYTES,
  MAX_STANDARD_REVERT_REASON_BYTES,
  type StandardRevertReason,
} from "./revert-reason.js";

export {
  apiErrorSchema,
  configuredChainsSchema,
  inspectProposal,
  MAX_SAFE_OWNERS,
  proposalInspectionSchema,
  proposalNonceRelation,
  readSafeState,
  SafeReadError,
  safeStateSchema,
  serializeProposalInspection,
  serializeSafeState,
  type ConfiguredChains,
  type ProposalInspectionSnapshot,
  type ProposalNonceRelation,
  type SafeRpcClient,
  type SafeState,
  type SafeStateSnapshot,
} from "./rpc.js";

export {
  readSafeBalance,
  safeBalanceSchema,
  type SafeBalanceClient,
  type SafeBalanceSnapshot,
} from "./balance.js";

export {
  readSafeToken,
  safeTokenReferenceSchema,
  safeTokenSnapshotSchema,
  createTokenTransferProposal,
  type SafeTokenReference,
  type SafeTokenSnapshot,
  type SafeTokenClient,
  type SafeTokenReadOptions,
  type TokenTransferInput,
} from "./tokens.js";

const UINT256_MAX = (1n << 256n) - 1n;
export const MAX_CALLDATA_BYTES = 128 * 1024;
export const MAX_OWNER_SIGNATURES = 256;

const addressSchema = z
  .string()
  .length(42)
  .pipe(
    z
      .string()
      .refine((value) => isAddress(value, { strict: true }), "Invalid address or checksum")
      .transform((value) => getAddress(value)),
  );

const uint256Schema = z
  .string()
  .max(78)
  .regex(/^(0|[1-9][0-9]*)$/, "Expected a canonical unsigned decimal integer")
  .refine(
    (value) =>
      value.length <= 78 && /^(0|[1-9][0-9]*)$/.test(value) && BigInt(value) <= UINT256_MAX,
    {
      message: "Integer exceeds uint256",
    },
  );

const bytesSchema = z
  .string()
  .max(2 + MAX_CALLDATA_BYTES * 2)
  .regex(/^0x(?:[0-9a-fA-F]{2})*$/, "Expected even-length hex bytes")
  .transform((value): Hex => `0x${value.slice(2).toLowerCase()}`);

const hashSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/, "Expected a 32-byte hash")
  .transform((value): Hex => `0x${value.slice(2).toLowerCase()}`);

export const safeTransactionSchema = z.strictObject({
  to: addressSchema,
  value: uint256Schema,
  data: bytesSchema,
  operation: z.union([z.literal(0), z.literal(1)]),
  safeTxGas: uint256Schema,
  baseGas: uint256Schema,
  gasPrice: uint256Schema,
  gasToken: addressSchema,
  refundReceiver: addressSchema,
  nonce: uint256Schema,
});

export type SafeTransaction = z.infer<typeof safeTransactionSchema>;

const proposalInputSchema = z.strictObject({
  chainId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  safe: addressSchema,
  transaction: safeTransactionSchema,
});

type ProposalInput = z.infer<typeof proposalInputSchema>;
type ProposalSource = z.input<typeof proposalInputSchema>;

const safeTypes = {
  SafeTx: [
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "data", type: "bytes" },
    { name: "operation", type: "uint8" },
    { name: "safeTxGas", type: "uint256" },
    { name: "baseGas", type: "uint256" },
    { name: "gasPrice", type: "uint256" },
    { name: "gasToken", type: "address" },
    { name: "refundReceiver", type: "address" },
    { name: "nonce", type: "uint256" },
  ],
} as const;

function typedData(input: ProposalInput) {
  const transaction = input.transaction;
  return {
    domain: { chainId: input.chainId, verifyingContract: input.safe },
    types: safeTypes,
    primaryType: "SafeTx",
    message: {
      ...transaction,
      value: BigInt(transaction.value),
      safeTxGas: BigInt(transaction.safeTxGas),
      baseGas: BigInt(transaction.baseGas),
      gasPrice: BigInt(transaction.gasPrice),
      nonce: BigInt(transaction.nonce),
    },
  } as const;
}

export const proposalSchema = z
  .strictObject({
    schemaVersion: z.literal("safu.proposal.v1"),
    ...proposalInputSchema.shape,
    safeTxHash: hashSchema,
  })
  .superRefine((proposal, context) => {
    // Zod may run object refinements after a child refinement failed. Avoid
    // feeding malformed numeric strings or addresses into the hashing library.
    const input = proposalInputSchema.safeParse({
      chainId: proposal.chainId,
      safe: proposal.safe,
      transaction: proposal.transaction,
    });
    if (!input.success) return;
    if (hashTypedData(typedData(input.data)) !== proposal.safeTxHash) {
      context.addIssue({
        code: "custom",
        path: ["safeTxHash"],
        message: "Safe transaction hash does not match the proposal",
      });
    }
  });

export type SafeProposal = z.infer<typeof proposalSchema>;

export function hashSafeTransaction(input: ProposalSource): Hex {
  return hashTypedData(typedData(proposalInputSchema.parse(input)));
}

export function createProposal(input: ProposalSource): SafeProposal {
  const parsed = proposalInputSchema.parse(input);
  return {
    schemaVersion: "safu.proposal.v1",
    ...parsed,
    safeTxHash: hashTypedData(typedData(parsed)),
  };
}

export function parseProposal(input: unknown): SafeProposal {
  return proposalSchema.parse(input);
}

export function safeTypedData(proposal: SafeProposal) {
  return typedData(parseProposal(proposal));
}

export const safeAbi = parseAbi([
  "function VERSION() view returns (string)",
  "function nonce() view returns (uint256)",
  "function getOwners() view returns (address[])",
  "function getThreshold() view returns (uint256)",
  "function getTransactionHash(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, uint256 _nonce) view returns (bytes32)",
  "function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address payable refundReceiver, bytes signatures) payable returns (bool success)",
  "event ExecutionSuccess(bytes32 indexed txHash, uint256 payment)",
  "event ExecutionFailure(bytes32 indexed txHash, uint256 payment)",
]);

export const multiSendAbi = parseAbi(["function multiSend(bytes transactions) payable"]);

export const ownerSignatureSchema = z.strictObject({
  owner: addressSchema,
  signature: z
    .string()
    .regex(/^0x[0-9a-fA-F]{130}$/, "Expected a 65-byte EOA signature")
    .transform((value): Hex => `0x${value.slice(2).toLowerCase()}`),
});

export type OwnerSignature = z.infer<typeof ownerSignatureSchema>;

const currentOwnersSchema = z
  .array(addressSchema)
  .min(1, "Current Safe must have at least one owner")
  .max(MAX_OWNER_SIGNATURES, `At most ${MAX_OWNER_SIGNATURES} current Safe owners are supported`)
  .refine((owners) => new Set(owners).size === owners.length, "Current owners contain duplicates");

function parseCurrentOwners(input: readonly Address[]): Address[] {
  if (Array.isArray(input) && input.length > MAX_OWNER_SIGNATURES)
    throw new Error(`At most ${MAX_OWNER_SIGNATURES} current Safe owners are supported`);
  return currentOwnersSchema.parse(input);
}

/** Validate a complete collection without requiring or granting a quorum. */
export async function validateOwnerSignatures(
  proposal: SafeProposal,
  signatures: readonly OwnerSignature[],
  currentOwners: readonly Address[],
  yieldControl?: () => Promise<void>,
): Promise<OwnerSignature[]> {
  // parseProposal independently recomputes the complete EIP-712 digest. Recover
  // against that verified hash once, rather than rehashing calldata per owner.
  const canonical = parseProposal(proposal);
  const owners = parseCurrentOwners(currentOwners);
  const ownerSet = new Set(owners);
  if (Array.isArray(signatures) && signatures.length > MAX_OWNER_SIGNATURES)
    throw new Error(`At most ${MAX_OWNER_SIGNATURES} owner signatures are supported`);
  const entries = z
    .array(ownerSignatureSchema)
    .max(MAX_OWNER_SIGNATURES, `At most ${MAX_OWNER_SIGNATURES} owner signatures are supported`)
    .parse(signatures);
  if (entries.length > owners.length) throw new Error("Too many signatures");

  const seen = new Set<Address>();
  for (const entry of entries) {
    if (!ownerSet.has(entry.owner))
      throw new Error(`Signer is not a current Safe owner: ${entry.owner}`);
    if (seen.has(entry.owner)) throw new Error(`Duplicate signer: ${entry.owner}`);
    assertSafeEoaSignature(entry.signature);
    seen.add(entry.owner);
  }
  async function recover(entry: OwnerSignature) {
    const recovered = await recoverSafeEoaSigner(canonical.safeTxHash, entry.signature);
    if (getAddress(recovered) !== entry.owner) {
      throw new Error(`Signature does not match proposal and owner: ${entry.owner}`);
    }
  }
  if (yieldControl === undefined) await Promise.all(entries.map(recover));
  else {
    // Full collection preflight above still runs once, including duplicates that
    // cross a batch boundary. Callers may stop queued recovery by rejecting a yield.
    const batchSize = 16;
    const yieldBetweenBatches = yieldControl;
    async function recoverBatch(offset: number): Promise<void> {
      await Promise.all(entries.slice(offset, offset + batchSize).map(recover));
      if (offset + batchSize >= entries.length) return;
      await yieldBetweenBatches();
      return recoverBatch(offset + batchSize);
    }
    await recoverBatch(0);
  }
  return entries.sort((left, right) => (BigInt(left.owner) < BigInt(right.owner) ? -1 : 1));
}

/** Validate every supplied signature against current owners, then pack the quorum. */
export async function validateAndPackSignatures(
  proposal: SafeProposal,
  signatures: readonly OwnerSignature[],
  currentOwners: readonly Address[],
  threshold: number,
): Promise<Hex> {
  const owners = parseCurrentOwners(currentOwners);
  if (!Number.isSafeInteger(threshold) || threshold < 1 || threshold > owners.length) {
    throw new Error("Invalid current Safe threshold");
  }
  const validated = await validateOwnerSignatures(proposal, signatures, owners);
  if (validated.length < threshold)
    throw new Error("Insufficient signatures for current threshold");
  return concatHex(validated.slice(0, threshold).map((entry) => entry.signature));
}

/** Canonical Safe execution arguments; Safe's hash call appends the nonce. */
export function safeTransactionArgs(input: SafeTransaction) {
  const transaction = safeTransactionSchema.parse(input);
  return [
    transaction.to,
    BigInt(transaction.value),
    transaction.data,
    transaction.operation,
    BigInt(transaction.safeTxGas),
    BigInt(transaction.baseGas),
    BigInt(transaction.gasPrice),
    transaction.gasToken,
    transaction.refundReceiver,
  ] as const;
}

export function encodeExecuteTransaction(proposal: SafeProposal, packedSignatures: Hex): Hex {
  return encodeCanonicalExecuteTransaction(parseProposal(proposal), packedSignatures);
}
export {
  SAFE_OWNER_SENTINEL,
  SafeGovernanceBasisError,
  safeGovernanceChangeSchema,
  safeGovernancePlanSchema,
  createSafeGovernancePlan,
  assertSafeGovernanceBasis,
  type SafeGovernanceChange,
  type SafeGovernancePlan,
} from "./safe-governance.js";
export { createSafeCancellationProposal, isSafeCancellationProposal } from "./safe-cancellation.js";
export {
  draftSimulationRequestSchema,
  draftSimulationResultSchema,
  simulateDraftSafeTransaction,
  validateDraftSimulationResult,
  DraftSimulationError,
  type DraftSimulationRequest,
  type DraftSimulationResult,
} from "./draft-simulation.js";

export {
  safeExtensionsReferenceSchema,
  safeExtensionsObservationSchema,
  SAFE_EXTENSIONS_LIMITS,
  readSafeExtensions,
  type SafeExtensionsReference,
  type SafeExtensionsObservation,
  type SafeExtensionsClient,
  type SafeExtensionsReadOptions,
} from "./safe-extensions.js";

export {
  ExecutionEvidenceUnavailable,
  readOwnedVerifiedExecutedTransaction,
  nativeExecutedTransactionDetailSchema,
  EXECUTION_DETAIL_ENTRY_TRACER,
  OWNED_EXECUTION_DETAIL_PROFILE,
  type OwnedExecutionDetailClient,
  type VerifiedExecutedTransaction,
} from "./execution-entry.js";
