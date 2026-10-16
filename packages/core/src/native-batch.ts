import {
  concatHex,
  encodeFunctionData,
  encodePacked,
  keccak256,
  zeroAddress,
  type Hex,
  type PublicClient,
} from "viem";
import { z } from "zod";
import { createProposal, multiSendAbi, safeTransactionSchema, type SafeProposal } from "./index.js";

export const NATIVE_BATCH_HELPER = Object.freeze({
  address: "0x9641d764fc13c8B624c04430C7356C1C7C8102e2",
  codeHash: "0xecd5bd14a08c5d2122379900b2f272bdf107a7e92423c10dd5fe3254386c9939",
  runtimeBytes: 410,
} as const);
export const NATIVE_BATCH_LIMITS = Object.freeze({
  minPayments: 2,
  maxPayments: 8,
  maxCalldataBytes: 772,
});
const chainIdSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const addressSchema = z
  .string()
  .length(42)
  .pipe(z.lazy(() => safeTransactionSchema.shape.to));
const decimalSchema = z
  .string()
  .max(78)
  .pipe(z.lazy(() => safeTransactionSchema.shape.nonce));
const hashSchema = z
  .string()
  .length(66)
  .regex(/^0x[0-9a-fA-F]{64}$/)
  .transform((value): Hex => `0x${value.slice(2).toLowerCase()}`);
const uint256Max = (1n << 256n) - 1n;

export const nativeBatchPaymentSchema = z.strictObject({
  to: addressSchema.refine(
    (value) => value !== zeroAddress,
    "A native payment needs a nonzero recipient",
  ),
  value: decimalSchema.pipe(
    z.string().refine((value) => BigInt(value) > 0n, "A native payment must be positive"),
  ),
});
export type NativeBatchPayment = z.infer<typeof nativeBatchPaymentSchema>;
const inputSchema = z.strictObject({
  chainId: chainIdSchema,
  safe: addressSchema.refine((value) => value !== zeroAddress, "A batch needs a nonzero Safe"),
  nonce: decimalSchema,
  // Snapshot a single bounded length using indexed reads, never a caller's iterator.
  payments: z
    .unknown()
    .transform((value, context) => {
      const length = Array.isArray(value) ? value.length : undefined;
      if (
        !Array.isArray(value) ||
        typeof length !== "number" ||
        !Number.isInteger(length) ||
        length < 2 ||
        length > 8
      ) {
        context.addIssue({ code: "custom", message: "Expected 2 to 8 native payments" });
        return z.NEVER;
      }
      const snapshot: unknown[] = [];
      for (let i = 0; i < length; i++) snapshot.push(value[i]);
      return snapshot;
    })
    .pipe(z.array(nativeBatchPaymentSchema)),
});
export interface NativeBatchProposal {
  proposal: SafeProposal;
  payments: NativeBatchPayment[];
  total: string;
}

/** Ordered CALL-only native payments; recipient code can still execute. */
export function createNativeBatchProposal(input: unknown): NativeBatchProposal {
  const parsed = inputSchema.parse(input);
  let total = 0n;
  for (const payment of parsed.payments) {
    total += BigInt(payment.value);
    if (total > uint256Max) throw new Error("Native batch total exceeds uint256");
  }
  const transactions = concatHex(
    parsed.payments.map((payment) =>
      encodePacked(
        ["uint8", "address", "uint256", "uint256"],
        [0, payment.to, BigInt(payment.value), 0n],
      ),
    ),
  );
  const data = encodeFunctionData({
    abi: multiSendAbi,
    functionName: "multiSend",
    args: [transactions],
  });
  const proposal = createProposal({
    chainId: parsed.chainId,
    safe: parsed.safe,
    transaction: {
      to: NATIVE_BATCH_HELPER.address,
      value: "0",
      data,
      operation: 1,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce: parsed.nonce,
    },
  });
  return { proposal, payments: parsed.payments, total: total.toString() };
}

/** Signed target policy also covers imported proposals, independently of decoded intent. */
export function requiresNativeBatchRuntime(proposal: Pick<SafeProposal, "transaction">): boolean {
  return (
    proposal.transaction.operation === 1 &&
    proposal.transaction.to.toLowerCase() === NATIVE_BATCH_HELPER.address.toLowerCase()
  );
}

export const nativeBatchRuntimeProofSchema = z.strictObject({
  chainId: chainIdSchema,
  address: addressSchema.pipe(z.literal(NATIVE_BATCH_HELPER.address)),
  codeHash: hashSchema.pipe(z.literal(NATIVE_BATCH_HELPER.codeHash)),
  blockNumber: decimalSchema,
  blockHash: hashSchema,
});
export type NativeBatchRuntimeProof = z.infer<typeof nativeBatchRuntimeProofSchema>;
export type NativeBatchRuntimeClient = Pick<PublicClient, "request">;
export interface NativeBatchRuntimeInput {
  client: NativeBatchRuntimeClient;
  chainId: number;
  blockNumber: bigint;
  blockHash: Hex;
  signal?: { throwIfAborted(): void };
}
export class UnsupportedNativeBatchRuntimeError extends Error {
  readonly code = "unsupported_batch_runtime";
  constructor() {
    super("The required native batch helper runtime could not be verified at this snapshot");
    this.name = "UnsupportedNativeBatchRuntimeError";
  }
}

/** Caller has checked the chain and must recheck the source header after its reads. */
export async function attestNativeBatchRuntime(
  input: NativeBatchRuntimeInput,
): Promise<NativeBatchRuntimeProof> {
  input.signal?.throwIfAborted();
  const context = nativeBatchRuntimeProofSchema.parse({
    chainId: input.chainId,
    address: NATIVE_BATCH_HELPER.address,
    codeHash: NATIVE_BATCH_HELPER.codeHash,
    blockNumber: z.bigint().min(0n).max(uint256Max).parse(input.blockNumber).toString(),
    blockHash: input.blockHash,
  });
  const client = input.client;
  const signal = input.signal;
  signal?.throwIfAborted();
  const code = await client.request(
    {
      method: "eth_getCode",
      params: [context.address, { blockHash: context.blockHash, requireCanonical: true }],
    },
    { retryCount: 0 },
  );
  signal?.throwIfAborted();
  const bounded = z
    .string()
    .length(2 + NATIVE_BATCH_HELPER.runtimeBytes * 2)
    .pipe(
      z
        .string()
        .regex(/^0x[0-9a-fA-F]+$/)
        .transform((value): Hex => `0x${value.slice(2)}`),
    )
    .safeParse(code);
  if (!bounded.success || keccak256(bounded.data) !== NATIVE_BATCH_HELPER.codeHash)
    throw new UnsupportedNativeBatchRuntimeError();
  return context;
}

/** Proof is contextual evidence only; proposal validity and current quorum remain separate. */
export function assertNativeBatchRuntimeProof(
  proposal: SafeProposal,
  context: { chainId: number; blockNumber: string; blockHash?: Hex },
  proof: unknown | undefined,
): NativeBatchRuntimeProof | undefined {
  if (!requiresNativeBatchRuntime(proposal)) {
    if (proof !== undefined) throw new UnsupportedNativeBatchRuntimeError();
    return undefined;
  }
  const parsed = nativeBatchRuntimeProofSchema.safeParse(proof);
  if (
    !parsed.success ||
    parsed.data.chainId !== proposal.chainId ||
    parsed.data.chainId !== context.chainId ||
    parsed.data.blockNumber !== context.blockNumber ||
    (context.blockHash !== undefined && parsed.data.blockHash !== context.blockHash.toLowerCase())
  )
    throw new UnsupportedNativeBatchRuntimeError();
  return parsed.data;
}
