import { numberToHex, zeroAddress, type Hex } from "viem";
import { z } from "zod";
import { proposalSchema, safeTransactionSchema } from "./index.js";
import { attestSafeRuntime } from "./attestation.js";
import { browserExecutionPolicyReason, executionDataSchema } from "./browser-execution.js";
import { MAX_EXECUTION_GAS, type SafeExecutionClient } from "./execution-preparation.js";
import {
  inspectCanonicalProposal,
  encodeCanonicalExecuteTransaction,
  type SafeRpcClient,
} from "./rpc.js";
import { safeVersionSchema } from "./versions.js";
import { attestNativeBatchRuntime, requiresNativeBatchRuntime } from "./native-batch.js";

const address = z.lazy(() => safeTransactionSchema.shape.to);
const decimal = z.lazy(() => safeTransactionSchema.shape.nonce);
const uint256 = z
  .bigint()
  .min(0n)
  .max((1n << 256n) - 1n);
const word = z
  .string()
  .regex(/^0x[0-9a-f]{64}$/)
  .transform((value): Hex => `0x${value.slice(2)}`);
const returned = z
  .string()
  .max(2 + 8192 * 2)
  .regex(/^0x(?:[0-9a-fA-F]{2})*$/)
  .transform((value): Hex => `0x${value.slice(2).toLowerCase()}`);
export const draftSimulationRequestSchema = z.strictObject({
  proposal: z.lazy(() => proposalSchema),
  sender: address,
  assumeQueuedNonce: z.boolean().default(false),
});
const override = z
  .strictObject({
    slot: word,
    previous: word,
    simulated: word,
    reason: z.enum(["threshold", "queued_nonce"]),
  })
  .refine(
    (change) =>
      change.reason === "threshold"
        ? change.slot === numberToHex(4, { size: 32 }) &&
          BigInt(change.previous) > 1n &&
          change.simulated === numberToHex(1, { size: 32 })
        : change.slot === numberToHex(5, { size: 32 }) &&
          BigInt(change.simulated) > BigInt(change.previous),
    "Unsupported draft storage assumption",
  );
/** Deliberately incompatible with browserSimulationResponseSchema and execution preparation. */
export const draftSimulationResultSchema = z
  .strictObject({
    schemaVersion: z.literal("safu.draft-simulation.v1"),
    authorization: z.literal("not-established"),
    chainId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    safe: address,
    safeTxHash: word,
    blockNumber: decimal,
    blockHash: word,
    sender: address,
    gasLimit: decimal.refine((value) => BigInt(value) > 0n && BigInt(value) <= MAX_EXECUTION_GAS),
    gasPrice: decimal,
    data: executionDataSchema,
    overrides: z
      .array(override)
      .max(2)
      .refine(
        (changes) => new Set(changes.map((change) => change.reason)).size === changes.length,
        "Duplicate draft storage assumption",
      ),
    assumptions: z.array(z.string().max(256)).max(4),
    outcome: z.enum(["success", "safe-failure", "reverted"]),
    returnData: returned,
    assetChanges: z.literal("unavailable"),
    runtime: z.strictObject({
      version: safeVersionSchema,
      variant: z.enum(["Safe", "SafeL2"]),
      proxyCodeHash: word,
      singleton: address,
      singletonCodeHash: word,
    }),
  })
  .refine(
    (result) =>
      result.outcome === "reverted" ||
      result.returnData === numberToHex(result.outcome === "success" ? 1n : 0n, { size: 32 }),
    "Draft outcome does not match returned Safe boolean",
  );
export type DraftSimulationRequest = z.infer<typeof draftSimulationRequestSchema>;
export type DraftSimulationResult = z.infer<typeof draftSimulationResultSchema>;
export interface DraftSimulationOptions {
  /** The caller must also bind this deadline to its transport, including in-flight requests. */
  signal: { throwIfAborted(): void };
}
export class DraftSimulationError extends Error {
  constructor(
    readonly code: "draft_unsupported" | "draft_context_changed" | "draft_rpc_failed",
    message: string,
  ) {
    super(message);
    this.name = "DraftSimulationError";
  }
}
const THRESHOLD_SLOT = numberToHex(4, { size: 32 });
const NONCE_SLOT = numberToHex(5, { size: 32 });
const asWord = (value: bigint) => numberToHex(value, { size: 32 });
const draftSignature = (sender: string): Hex =>
  `0x${sender.slice(2).padStart(64, "0")}${"0".repeat(64)}01`;

/** Bind advisory API evidence to its complete canonical request before rendering. */
export function validateDraftSimulationResult(
  input: unknown,
  output: unknown,
): DraftSimulationResult {
  const request = draftSimulationRequestSchema.parse(input);
  const result = draftSimulationResultSchema.parse(output);
  const queued = result.overrides.find((change) => change.reason === "queued_nonce");
  if (
    result.chainId !== request.proposal.chainId ||
    result.safe !== request.proposal.safe ||
    result.safeTxHash !== request.proposal.safeTxHash ||
    result.sender !== request.sender ||
    result.data !==
      encodeCanonicalExecuteTransaction(request.proposal, draftSignature(request.sender)) ||
    (queued !== undefined &&
      (!request.assumeQueuedNonce ||
        BigInt(queued.simulated) !== BigInt(request.proposal.transaction.nonce)))
  )
    throw new DraftSimulationError(
      "draft_context_changed",
      "Draft preview did not match the canonical request.",
    );
  return result;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
/** Inspect a finite provider/viem cause chain; transport failures are never called EVM reverts. */
function revertData(error: unknown): Hex | undefined {
  const seen = new Set<unknown>();
  let current = error;
  for (let depth = 0; depth < 8 && record(current) && !seen.has(current); depth++) {
    seen.add(current);
    const message = typeof current.message === "string" ? current.message : "";
    if (
      current.code === 3 ||
      (current.code === -32000 && /^execution reverted(?:\b|:)/i.test(message))
    ) {
      const parsed = returned.safeParse(current.data ?? "0x");
      if (parsed.success) return parsed.data;
      return undefined;
    }
    current = current.cause;
  }
  return undefined;
}

function assumptionsFor(request: DraftSimulationRequest, threshold: number, nonce: bigint) {
  const overrides: z.infer<typeof override>[] = [];
  const assumptions = [
    "The selected current owner is impersonated for this draft; no owner approval is established.",
  ];
  if (threshold > 1) {
    overrides.push({
      slot: THRESHOLD_SLOT,
      previous: asWord(BigInt(threshold)),
      simulated: asWord(1n),
      reason: "threshold",
    });
    assumptions.push(`The Safe threshold is simulated as 1 instead of ${threshold}.`);
  }
  const proposed = BigInt(request.proposal.transaction.nonce);
  if (proposed < nonce || (proposed > nonce && !request.assumeQueuedNonce))
    throw new DraftSimulationError(
      "draft_unsupported",
      "A stale nonce cannot be simulated; a queued nonce requires an explicit draft assumption.",
    );
  if (proposed > nonce) {
    overrides.push({
      slot: NONCE_SLOT,
      previous: asWord(nonce),
      simulated: asWord(proposed),
      reason: "queued_nonce",
    });
    assumptions.push(
      "The queued nonce is assumed against current state; earlier queued transactions are not applied.",
    );
  }
  return { overrides, assumptions };
}

/**
 * Simulate exact execTransaction bytes with narrowly disclosed draft assumptions.
 * No signatures are accepted and no authorization or executable plan is returned.
 * Work is finite; caller cancellation and an aborting, deadline-bounded transport
 * are required. This routine never sends a transaction or changes persistent state.
 */
export async function simulateDraftSafeTransaction(
  input: unknown,
  client: SafeExecutionClient,
  options: DraftSimulationOptions,
): Promise<DraftSimulationResult> {
  options.signal.throwIfAborted();
  const request = draftSimulationRequestSchema.parse(input);
  const proposal = Object.freeze({
    ...request.proposal,
    transaction: Object.freeze(request.proposal.transaction),
  });
  const policy = browserExecutionPolicyReason(proposal);
  if (policy)
    throw new DraftSimulationError(
      "draft_unsupported",
      "Draft simulation currently requires zero Safe refund settings.",
    );
  let block: Awaited<ReturnType<SafeExecutionClient["getBlock"]>> | undefined;
  const guarded: SafeRpcClient = {
    getChainId: () => {
      options.signal.throwIfAborted();
      return client.getChainId();
    },
    getBlockNumber: async (...args) => {
      options.signal.throwIfAborted();
      const number = await client.getBlockNumber(...args);
      options.signal.throwIfAborted();
      block = await client.getBlock({ blockNumber: number });
      options.signal.throwIfAborted();
      if (
        block.number !== number ||
        !word.safeParse(block.hash).success ||
        !uint256.min(1n).safeParse(block.gasLimit).success
      )
        throw new DraftSimulationError("draft_rpc_failed", "Missing valid pinned block context.");
      return number;
    },
    readContract: (args) => {
      options.signal.throwIfAborted();
      return client.readContract(args);
    },
  };
  const state = await inspectCanonicalProposal(proposal, guarded);
  options.signal.throwIfAborted();
  if (!state.owners.includes(request.sender) || request.sender === zeroAddress)
    throw new DraftSimulationError(
      "draft_unsupported",
      "Draft sender must be a current Safe owner.",
    );
  const senderCode = await client.getCode({
    address: request.sender,
    blockNumber: state.blockNumber,
  });
  options.signal.throwIfAborted();
  if (senderCode !== undefined && senderCode !== "0x")
    throw new DraftSimulationError(
      "draft_unsupported",
      "Draft simulation currently requires an owner with no deployed code.",
    );
  if (
    !block ||
    block.number !== state.blockNumber ||
    !word.safeParse(block.hash).success ||
    block.gasLimit < 1n
  )
    throw new DraftSimulationError("draft_rpc_failed", "Missing valid pinned block context.");
  const runtime = await attestSafeRuntime({
    client,
    safe: proposal.safe,
    expectedVersion: state.version,
    blockNumber: state.blockNumber,
    signal: options.signal,
  });
  options.signal.throwIfAborted();
  if (requiresNativeBatchRuntime(proposal)) {
    await attestNativeBatchRuntime({
      client,
      chainId: state.chainId,
      blockNumber: state.blockNumber,
      blockHash: word.parse(block.hash),
      signal: options.signal,
    });
    options.signal.throwIfAborted();
  }
  const { overrides, assumptions } = assumptionsFor(request, state.threshold, state.nonce);
  // Safe's v=1 prevalidated signature requires msg.sender to equal this existing owner.
  // It is simulation-only and never passed to EOA approval parsing or quorum preparation.
  const simulatedSignature = draftSignature(request.sender);
  const data = encodeCanonicalExecuteTransaction(proposal, simulatedSignature);
  const gasLimit = block.gasLimit < MAX_EXECUTION_GAS ? block.gasLimit : MAX_EXECUTION_GAS;
  const quote = await client.getGasPrice();
  options.signal.throwIfAborted();
  if (!uint256.safeParse(quote).success || !uint256.safeParse(block.baseFeePerGas ?? 0n).success)
    throw new DraftSimulationError(
      "draft_rpc_failed",
      "RPC returned an invalid gas price context.",
    );
  const gasPrice = quote > (block.baseFeePerGas ?? 0n) ? quote : (block.baseFeePerGas ?? 0n);
  const rawBalance = await client.request(
    {
      method: "eth_getBalance",
      params: [request.sender, numberToHex(state.blockNumber)],
    },
    { retryCount: 0 },
  );
  options.signal.throwIfAborted();
  const senderBalance = z
    .string()
    .max(66)
    .regex(/^0x(?:0|[1-9a-fA-F][0-9a-fA-F]*)$/)
    .safeParse(rawBalance);
  if (!senderBalance.success)
    throw new DraftSimulationError("draft_rpc_failed", "Missing valid pinned sender balance.");
  if (BigInt(senderBalance.data) < gasLimit * gasPrice)
    throw new DraftSimulationError(
      "draft_unsupported",
      "The selected owner cannot fund the maximum simulation gas budget. Choose another current owner; no balance is overridden.",
    );
  const stateDiff: Record<Hex, Hex> = {};
  for (const change of overrides) stateDiff[change.slot] = change.simulated;
  let result: Hex;
  let outcome: DraftSimulationResult["outcome"];
  try {
    const raw = await client.request(
      {
        method: "eth_call",
        params: [
          {
            from: request.sender,
            to: proposal.safe,
            data,
            value: "0x0",
            gas: numberToHex(gasLimit),
            gasPrice: numberToHex(gasPrice),
          },
          numberToHex(state.blockNumber),
          { [proposal.safe]: { stateDiff } },
        ],
      },
      { retryCount: 0 },
    );
    options.signal.throwIfAborted();
    result = returned.parse(raw);
    if (result === asWord(1n)) outcome = "success";
    else if (result === asWord(0n)) outcome = "safe-failure";
    else
      throw new DraftSimulationError(
        "draft_rpc_failed",
        "Safe simulation returned an invalid boolean result.",
      );
  } catch (error) {
    options.signal.throwIfAborted();
    const reverted = revertData(error);
    if (reverted === undefined) {
      if (error instanceof DraftSimulationError) throw error;
      throw new DraftSimulationError(
        "draft_rpc_failed",
        "Draft simulation could not be completed by the RPC provider.",
      );
    }
    result = reverted;
    outcome = "reverted";
  }
  const finalRuntime = await attestSafeRuntime({
    client,
    safe: proposal.safe,
    expectedVersion: state.version,
    blockNumber: state.blockNumber,
    signal: options.signal,
  });
  options.signal.throwIfAborted();
  const finalBlock = await client.getBlock({ blockNumber: state.blockNumber });
  options.signal.throwIfAborted();
  const finalChain = await client.getChainId();
  options.signal.throwIfAborted();
  if (
    finalChain !== proposal.chainId ||
    finalBlock.number !== block.number ||
    finalBlock.hash !== block.hash ||
    finalRuntime.proxyCodeHash !== runtime.proxyCodeHash ||
    finalRuntime.singleton !== runtime.singleton ||
    finalRuntime.singletonCodeHash !== runtime.singletonCodeHash
  )
    throw new DraftSimulationError(
      "draft_context_changed",
      "Chain, canonical block or Safe runtime changed during draft simulation.",
    );
  return draftSimulationResultSchema.parse({
    schemaVersion: "safu.draft-simulation.v1",
    authorization: "not-established",
    chainId: proposal.chainId,
    safe: proposal.safe,
    safeTxHash: proposal.safeTxHash,
    blockNumber: state.blockNumber.toString(),
    blockHash: block.hash,
    sender: request.sender,
    gasLimit: gasLimit.toString(),
    gasPrice: gasPrice.toString(),
    data,
    overrides,
    assumptions,
    outcome,
    returnData: result,
    assetChanges: "unavailable",
    runtime: {
      version: runtime.version,
      variant: runtime.variant,
      proxyCodeHash: runtime.proxyCodeHash,
      singleton: runtime.singleton,
      singletonCodeHash: runtime.singletonCodeHash,
    },
  });
}
