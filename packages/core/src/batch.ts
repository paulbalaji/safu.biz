import { concatHex, encodeFunctionData, encodePacked, zeroAddress } from "viem";
import { z } from "zod";
import { createProposal, multiSendAbi, safeTransactionSchema, type SafeProposal } from "./index.js";
import { NATIVE_BATCH_HELPER } from "./native-batch.js";

export const BATCH_LIMITS = Object.freeze({
  minActions: 2,
  maxActions: 8,
  actionDataBytes: 8192,
  calldataBytes: 16 * 1024,
});

const address = safeTransactionSchema.shape.to.refine(
  (value) => value !== zeroAddress,
  "A batch needs nonzero addresses",
);
const actionSchema = z.strictObject({
  to: address,
  value: safeTransactionSchema.shape.value,
  data: z
    .string()
    .max(2 + BATCH_LIMITS.actionDataBytes * 2)
    .pipe(safeTransactionSchema.shape.data),
  operation: z.literal(0),
});
export type BatchAction = z.infer<typeof actionSchema>;
export interface BatchProposal {
  proposal: SafeProposal;
  actions: BatchAction[];
  /** Sum of attached native base units; excludes token amounts and execution gas. */
  total: string;
}

// Snapshot own data fields only. No inherited values, accessors or caller iterators.
function fields(input: unknown, names: readonly string[]): Record<string, unknown> {
  if (
    input === null ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.getPrototypeOf(input) !== Object.prototype
  )
    throw new Error("Expected a plain batch object");
  const keys = Reflect.ownKeys(input);
  if (
    keys.length !== names.length ||
    keys.some((key) => typeof key !== "string" || !names.includes(key))
  )
    throw new Error("Unexpected or missing batch field");
  const result: Record<string, unknown> = {};
  for (const name of names) {
    const property = Object.getOwnPropertyDescriptor(input, name);
    if (!property || !("value" in property))
      throw new Error("Batch fields must be data properties");
    result[name] = property.value;
  }
  return result;
}

/** One bounded CALL, shared with single-action Builder imports. */
export function parseBatchAction(input: unknown): BatchAction {
  const row = fields(input, ["to", "value", "data", "operation"]);
  if (
    typeof row.to !== "string" ||
    row.to.length !== 42 ||
    typeof row.value !== "string" ||
    row.value.length > 78 ||
    typeof row.data !== "string" ||
    row.data.length > 2 + BATCH_LIMITS.actionDataBytes * 2
  )
    throw new Error("Batch action field limit exceeded");
  return actionSchema.parse(row);
}

/** Ordered CALL entries only. Unknown calldata remains bytes, never inferred authority. */
export function parseBatchActions(input: unknown): BatchAction[] {
  if (!Array.isArray(input) || Object.getPrototypeOf(input) !== Array.prototype)
    throw new Error("Expected a batch action array");
  const length: unknown = Object.getOwnPropertyDescriptor(input, "length")?.value;
  if (
    typeof length !== "number" ||
    !Number.isInteger(length) ||
    length < BATCH_LIMITS.minActions ||
    length > BATCH_LIMITS.maxActions
  )
    throw new Error("Expected 2 to 8 batch actions");
  if (Reflect.ownKeys(input).length !== length + 1)
    throw new Error("Unexpected batch array properties");
  const actions: BatchAction[] = [];
  let packedBytes = 0;
  let total = 0n;
  for (let index = 0; index < length; index++) {
    const property = Object.getOwnPropertyDescriptor(input, String(index));
    if (!property || !("value" in property)) throw new Error("Missing batch action data");
    const action = parseBatchAction(property.value);
    packedBytes += 85 + (action.data.length - 2) / 2;
    // Selector, dynamic offset, length word and padded packed entries.
    if (68 + Math.ceil(packedBytes / 32) * 32 > BATCH_LIMITS.calldataBytes)
      throw new Error("Batch calldata exceeds 16 KiB");
    total += BigInt(action.value);
    if (total > (1n << 256n) - 1n) throw new Error("Batch native total exceeds uint256");
    actions.push(action);
  }
  return actions;
}

/** One canonical proposal and pinned CALL-only helper; runtime proof remains separate. */
export function createBatchProposal(input: unknown): BatchProposal {
  const snapshot = fields(input, ["chainId", "safe", "nonce", "actions"]);
  if (
    typeof snapshot.safe !== "string" ||
    snapshot.safe.length !== 42 ||
    typeof snapshot.nonce !== "string" ||
    snapshot.nonce.length > 78
  )
    throw new Error("Batch context field limit exceeded");
  const context = z
    .strictObject({
      chainId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
      safe: address,
      nonce: safeTransactionSchema.shape.nonce,
      actions: z.unknown(),
    })
    .parse(snapshot);
  const actions = parseBatchActions(context.actions);
  const packed = concatHex(
    actions.map((action) =>
      encodePacked(
        ["uint8", "address", "uint256", "uint256", "bytes"],
        [0, action.to, BigInt(action.value), BigInt((action.data.length - 2) / 2), action.data],
      ),
    ),
  );
  const data = encodeFunctionData({ abi: multiSendAbi, functionName: "multiSend", args: [packed] });
  const proposal = createProposal({
    chainId: context.chainId,
    safe: context.safe,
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
      nonce: context.nonce,
    },
  });
  return {
    proposal,
    actions,
    total: actions.reduce((sum, action) => sum + BigInt(action.value), 0n).toString(),
  };
}
