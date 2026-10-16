import { z } from "zod";
import { zeroAddress, type Hex } from "viem";
import { proposalSchema, safeTransactionSchema, type SafeProposal } from "./index.js";
import { proposalInspectionSchema } from "./rpc.js";
import { safeVersionSchema } from "./versions.js";
import { nativeBatchRuntimeProofSchema } from "./native-batch.js";

const address = z.lazy(() => safeTransactionSchema.shape.to);
const decimal = z.lazy(() => safeTransactionSchema.shape.nonce);
const hash = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/)
  .transform((value): Hex => `0x${value.slice(2).toLowerCase()}`);
// 128 KiB inner calldata, at most 256 EOA signatures, and bounded ABI headers.
export const MAX_EXECUTION_DATA_BYTES = 128 * 1024 + 256 * 65 + 1024;
export const executionDataSchema = z
  .string()
  .max(2 + MAX_EXECUTION_DATA_BYTES * 2)
  .regex(/^0x(?:[0-9a-fA-F]{2})*$/)
  .transform((value): Hex => `0x${value.slice(2).toLowerCase()}`);
const packed = z
  .string()
  .max(2 + 256 * 130)
  .regex(/^0x(?:[0-9a-fA-F]{130})+$/)
  .transform((value): Hex => `0x${value.slice(2).toLowerCase()}`);

/** Browser policy only; CLI preparation retains imported refund fields. */
export function browserExecutionPolicyReason(proposal: SafeProposal): string | undefined {
  const tx = proposal.transaction;
  if (tx.gasPrice !== "0" || tx.gasToken !== zeroAddress || tx.refundReceiver !== zeroAddress)
    return "Browser execution currently supports transactions without Safe gas refunds. You can still review, approve and download this proposal for another client.";
  return undefined;
}

export const browserSimulationRequestSchema = z
  .strictObject({
    proposal: z.lazy(() => proposalSchema),
    packedSignatures: packed,
    sender: address,
    outerGasLimit: decimal
      .pipe(
        z
          .string()
          .refine(
            (value) => BigInt(value) > 0n && BigInt(value) <= 16_777_216n,
            "Unsupported execution gas limit",
          ),
      )
      .optional(),
    outerGasPrice: decimal.optional(),
  })
  .superRefine((request, context) => {
    if ((request.outerGasLimit === undefined) !== (request.outerGasPrice === undefined))
      context.addIssue({
        code: "custom",
        path: ["outerGasLimit"],
        message: "Reviewed outer gas limit and price must be supplied together",
      });
    const reason = browserExecutionPolicyReason(request.proposal);
    if (reason)
      context.addIssue({ code: "custom", path: ["proposal", "transaction"], message: reason });
  });

const runtimeAttestation = z.strictObject({
  safe: address,
  version: safeVersionSchema,
  variant: z.enum(["Safe", "SafeL2"]),
  proxyCodeHash: hash,
  singleton: address,
  singletonCodeHash: hash,
  blockNumber: decimal,
});
export const browserSimulationResponseSchema = z
  .strictObject({
    state: proposalInspectionSchema,
    sender: address,
    data: executionDataSchema,
    gas: decimal.pipe(
      z
        .string()
        .refine(
          (value) => BigInt(value) > 0n && BigInt(value) <= 16_777_216n,
          "Unsupported execution gas limit",
        ),
    ),
    gasPrice: decimal,
    blockHash: hash,
    attestation: runtimeAttestation,
    nativeBatchRuntime: z.lazy(() => nativeBatchRuntimeProofSchema).optional(),
  })
  .superRefine((result, context) => {
    const helper = result.nativeBatchRuntime;
    const inspectedHelper = result.state.nativeBatchRuntime;
    if (
      (helper &&
        (helper.chainId !== result.state.chainId ||
          helper.blockNumber !== result.state.blockNumber ||
          helper.blockHash !== result.blockHash)) ||
      (inspectedHelper &&
        (!helper ||
          inspectedHelper.chainId !== helper.chainId ||
          inspectedHelper.address !== helper.address ||
          inspectedHelper.codeHash !== helper.codeHash ||
          inspectedHelper.blockNumber !== helper.blockNumber ||
          inspectedHelper.blockHash !== helper.blockHash))
    )
      context.addIssue({
        code: "custom",
        path: ["nativeBatchRuntime"],
        message: "Native batch runtime evidence does not match the simulation snapshot",
      });
    if (
      result.attestation.safe !== result.state.safe ||
      result.attestation.version !== result.state.version ||
      result.attestation.blockNumber !== result.state.blockNumber
    )
      context.addIssue({
        code: "custom",
        path: ["attestation"],
        message: "Runtime evidence does not match the account snapshot",
      });
    if (!result.state.nonceMatches)
      context.addIssue({
        code: "custom",
        path: ["state", "nonceMatches"],
        message: "Simulation requires a current nonce",
      });
  });
export type BrowserSimulationRequest = z.infer<typeof browserSimulationRequestSchema>;
export type BrowserSimulationResponse = z.infer<typeof browserSimulationResponseSchema>;

export const executionReferenceSchema = z.strictObject({
  chainId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  safe: address,
  transactionHash: hash,
});
const outcomeLog = z.strictObject({
  address,
  data: z
    .string()
    .max(130)
    .regex(/^0x(?:[0-9a-fA-F]{2})*$/)
    .transform((value): Hex => `0x${value.slice(2).toLowerCase()}`),
  topics: z.array(hash).max(4),
  removed: z.boolean().optional(),
});
const minedExecution = executionReferenceSchema.safeExtend({
  status: z.literal("mined"),
  transaction: z.strictObject({
    hash,
    from: address,
    to: address.nullable(),
    value: decimal,
    input: executionDataSchema,
    gas: decimal,
    gasPrice: decimal.optional(),
    blockNumber: decimal,
    blockHash: hash,
  }),
  receipt: z.strictObject({
    transactionHash: hash,
    status: z.enum(["success", "reverted"]),
    blockNumber: decimal,
    blockHash: hash,
    logs: z.array(outcomeLog).max(64),
  }),
});
export const executionLookupResponseSchema = z.discriminatedUnion("status", [
  executionReferenceSchema.safeExtend({ status: z.literal("pending") }),
  executionReferenceSchema.safeExtend({
    status: z.literal("unverified"),
    reason: z.enum(["inconsistent_receipt", "evidence_limit"]),
  }),
  minedExecution,
]);
export type ExecutionReference = z.infer<typeof executionReferenceSchema>;
export type ExecutionLookupResponse = z.infer<typeof executionLookupResponseSchema>;
