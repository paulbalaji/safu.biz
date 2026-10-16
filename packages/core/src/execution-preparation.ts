import { numberToHex, type Address, type Hex, type PublicClient } from "viem";
import { z } from "zod";
import {
  attestNativeBatchRuntime,
  requiresNativeBatchRuntime,
  type NativeBatchRuntimeProof,
} from "./native-batch.js";
import {
  attestSafeRuntime,
  type SafeRuntimeAttestation,
  type SafeRuntimeClient,
} from "./attestation.js";
import {
  parseProposal,
  safeTransactionSchema,
  validateAndPackSignatures,
  type OwnerSignature,
  type SafeProposal,
  type SafeRpcClient,
} from "./index.js";
import {
  encodeCanonicalExecuteTransaction,
  inspectCanonicalProposal,
  serializeProposalInspection,
  type CanonicalProposal,
} from "./rpc.js";
import {
  browserSimulationRequestSchema,
  browserSimulationResponseSchema,
  type BrowserSimulationResponse,
} from "./browser-execution.js";

export type SafeExecutionClient = SafeRpcClient &
  SafeRuntimeClient &
  Pick<PublicClient, "call" | "request" | "getGasPrice" | "getBlock">;

export class SafeExecutionPreparationError extends Error {
  readonly code = "invalid_execution";

  constructor(message: string) {
    super(message);
    this.name = "SafeExecutionPreparationError";
  }
}
export interface SafeExecutionOptions {
  gasLimit?: bigint;
  gasPrice?: bigint;
  /** Accepts AbortSignal without requiring DOM globals in the shared package. */
  signal?: { throwIfAborted(): void };
  requireRuntimeAttestation?: boolean;
}
export const MAX_EXECUTION_GAS = 16_777_216n;
const uint256 = z
  .bigint()
  .min(0n)
  .max((1n << 256n) - 1n);
const hashSchema = z.string().regex(/^0x[0-9a-fA-F]{64}$/);
const curveOrder = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const halfOrder = curveOrder / 2n;
const successResult = `0x${"0".repeat(63)}1`;

function check(options: SafeExecutionOptions) {
  options.signal?.throwIfAborted();
}
function validateOptions(options: SafeExecutionOptions) {
  check(options);
  if (options.gasPrice !== undefined && !uint256.safeParse(options.gasPrice).success)
    throw new SafeExecutionPreparationError("Outer gas price must be a uint256");
  if (
    options.gasLimit !== undefined &&
    (typeof options.gasLimit !== "bigint" ||
      options.gasLimit < 1n ||
      options.gasLimit > MAX_EXECUTION_GAS)
  )
    throw new SafeExecutionPreparationError(
      `Outer gas limit must be between 1 and ${MAX_EXECUTION_GAS}`,
    );
}

function packedQuorum(input: Hex, threshold: number): Hex {
  const parsed = z
    .string()
    .length(2 + threshold * 130, "Expected exactly the current threshold of packed EOA signatures")
    .regex(/^0x[0-9a-fA-F]+$/)
    .transform((value): Hex => `0x${value.slice(2).toLowerCase()}`)
    .safeParse(input);
  if (!parsed.success)
    throw new SafeExecutionPreparationError(
      "Expected exactly the current threshold of packed EOA signatures",
    );
  const packed = parsed.data;
  for (let offset = 2; offset < packed.length; offset += 130) {
    const r = BigInt(`0x${packed.slice(offset, offset + 64)}`);
    const s = BigInt(`0x${packed.slice(offset + 64, offset + 128)}`);
    const v = packed.slice(offset + 128, offset + 130);
    if (r === 0n || r >= curveOrder || s === 0n || s > halfOrder || (v !== "1b" && v !== "1c"))
      throw new SafeExecutionPreparationError(
        "Expected canonical low-s EIP-712 EOA signatures with v = 27 or 28",
      );
  }
  return packed;
}

async function prepare(
  proposal: CanonicalProposal,
  client: SafeExecutionClient,
  sender: Address,
  options: SafeExecutionOptions,
  signatures: (
    proposal: CanonicalProposal,
    state: Awaited<ReturnType<typeof inspectCanonicalProposal>>,
  ) => Promise<Hex>,
) {
  validateOptions(options);
  const gasLimit = options.gasLimit;
  const reviewedGasPrice = options.gasPrice;
  const requireRuntimeAttestation = options.requireRuntimeAttestation ?? false;
  const account = safeTransactionSchema.shape.to.parse(sender);
  let block: Awaited<ReturnType<SafeExecutionClient["getBlock"]>> | undefined;
  const guarded: SafeRpcClient = {
    getChainId: (...args) => {
      check(options);
      return client.getChainId(...args);
    },
    getBlockNumber: async (...args) => {
      check(options);
      const number = await client.getBlockNumber(...args);
      check(options);
      block = await client.getBlock({ blockNumber: number });
      check(options);
      if (
        block.number !== number ||
        !hashSchema.safeParse(block.hash).success ||
        !uint256.min(1n).safeParse(block.gasLimit).success
      )
        throw new SafeExecutionPreparationError("RPC did not return a valid pinned block");
      return number;
    },
    readContract: (args) => {
      check(options);
      return client.readContract(args);
    },
  };
  const state = await inspectCanonicalProposal(proposal, guarded);
  check(options);
  if (!state.nonceMatches || state.nonce !== BigInt(proposal.transaction.nonce))
    throw new SafeExecutionPreparationError(
      `Proposal nonce does not match the current Safe nonce (${state.nonce})`,
    );
  if (!block || block.number !== state.blockNumber || block.hash === null)
    throw new SafeExecutionPreparationError("Missing pinned block context");
  const blockHash = block.hash;
  const cap = block.gasLimit < MAX_EXECUTION_GAS ? block.gasLimit : MAX_EXECUTION_GAS;
  if (gasLimit !== undefined && gasLimit > cap)
    throw new SafeExecutionPreparationError("Outer gas limit exceeds the pinned block gas limit");
  let attestation: SafeRuntimeAttestation | undefined;
  let nativeBatchRuntime: NativeBatchRuntimeProof | undefined;
  if (requireRuntimeAttestation) {
    check(options);
    attestation = await attestSafeRuntime({
      client,
      safe: proposal.safe,
      expectedVersion: state.version,
      blockNumber: state.blockNumber,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    check(options);
    if (requiresNativeBatchRuntime(proposal)) {
      nativeBatchRuntime = await attestNativeBatchRuntime({
        client,
        chainId: state.chainId,
        blockNumber: state.blockNumber,
        blockHash,
        ...(options.signal ? { signal: options.signal } : {}),
      });
      check(options);
    }
  }
  const packed = await signatures(proposal, state);
  check(options);
  const data = encodeCanonicalExecuteTransaction(proposal, packed);
  check(options);
  const baseFee =
    block.baseFeePerGas === null || block.baseFeePerGas === undefined
      ? 0n
      : uint256.parse(block.baseFeePerGas);
  if (reviewedGasPrice !== undefined && reviewedGasPrice < baseFee)
    throw new SafeExecutionPreparationError(
      "Reviewed outer gas price is below the pinned block base fee. Simulate again for a fresh quote.",
    );
  const quotedGasPrice = reviewedGasPrice ?? uint256.parse(await client.getGasPrice());
  const gasPrice = quotedGasPrice < baseFee ? baseFee : quotedGasPrice;
  check(options);
  const request = {
    account,
    to: proposal.safe,
    data,
    value: 0n,
    gasPrice,
    blockNumber: state.blockNumber,
  };
  let gas = gasLimit;
  if (gas === undefined) {
    // viem 2.57.6 estimateGas drops its gas argument while formatting the RPC.
    // Send the read-only request directly so the node receives this hard ceiling.
    const rawEstimate = await client.request(
      {
        method: "eth_estimateGas",
        params: [
          {
            from: account,
            to: proposal.safe,
            data,
            value: "0x0",
            gas: numberToHex(cap),
            gasPrice: numberToHex(gasPrice),
          },
          numberToHex(state.blockNumber),
        ],
      },
      { retryCount: 0 },
    );
    const parsedEstimate = z
      .string()
      .regex(/^0x[0-9a-fA-F]{1,64}$/)
      .safeParse(rawEstimate);
    if (!parsedEstimate.success)
      throw new SafeExecutionPreparationError("RPC returned an invalid gas estimate");
    const estimate = BigInt(parsedEstimate.data);
    if (estimate < 1n || estimate > cap)
      throw new SafeExecutionPreparationError(
        "RPC gas estimate exceeds the supported gas limit or is zero",
      );
    check(options);
    const buffered = estimate + estimate / 4n + 50_000n;
    gas = buffered < cap ? buffered : cap;
  }
  check(options);
  const result = await client.call({ ...request, gas, batch: false });
  check(options);
  if (result.data !== successResult)
    throw new SafeExecutionPreparationError(
      "Safe simulation did not return success at the selected outer gas and gas price",
    );
  const finalBlock = await client.getBlock({ blockNumber: state.blockNumber });
  check(options);
  if (finalBlock.number !== state.blockNumber || finalBlock.hash !== blockHash)
    throw new SafeExecutionPreparationError(
      "Pinned block changed during Safe execution preparation",
    );
  return {
    data,
    state,
    gas,
    gasPrice,
    blockHash,
    ...(attestation ? { attestation } : {}),
    ...(nativeBatchRuntime ? { nativeBatchRuntime } : {}),
  };
}

/** Validate all supplied owner entries, then simulate the exact outer transaction plan. */
export async function prepareSafeExecution(
  proposal: SafeProposal,
  signatures: readonly OwnerSignature[],
  client: SafeExecutionClient,
  sender: Address,
  options: SafeExecutionOptions = {},
) {
  validateOptions(options);
  return prepare(
    freezeProposal(parseProposal(proposal)),
    client,
    sender,
    options,
    async (canonical, state) => {
      check(options);
      return validateAndPackSignatures(canonical, signatures, state.owners, state.threshold);
    },
  );
}

/** The Safe verifies sorted membership/quorum; this boundary accepts EIP-712 EOA wire format only. */
export async function simulatePackedSafeExecution(
  proposal: SafeProposal,
  packed: Hex,
  client: SafeExecutionClient,
  sender: Address,
  options: SafeExecutionOptions = {},
) {
  validateOptions(options);
  return prepare(
    freezeProposal(parseProposal(proposal)),
    client,
    sender,
    options,
    async (_canonical, state) => {
      check(options);
      return packedQuorum(packed, state.threshold);
    },
  );
}

function freezeProposal(proposal: SafeProposal): CanonicalProposal {
  return Object.freeze({ ...proposal, transaction: Object.freeze(proposal.transaction) });
}

export interface BrowserSafeExecutionOptions {
  signal?: SafeExecutionOptions["signal"];
}

/** Strict browser boundary: validates once before selecting any configured RPC client. */
export async function simulateBrowserSafeExecution(
  input: unknown,
  resolveClient: (chainId: number) => SafeExecutionClient,
  options: BrowserSafeExecutionOptions = {},
): Promise<BrowserSimulationResponse> {
  options.signal?.throwIfAborted();
  const request = browserSimulationRequestSchema.parse(input);
  const proposal = freezeProposal(request.proposal);
  const client = resolveClient(proposal.chainId);
  const result = await prepare(
    proposal,
    client,
    request.sender,
    {
      ...(options.signal ? { signal: options.signal } : {}),
      ...(request.outerGasLimit !== undefined ? { gasLimit: BigInt(request.outerGasLimit) } : {}),
      ...(request.outerGasPrice !== undefined ? { gasPrice: BigInt(request.outerGasPrice) } : {}),
      requireRuntimeAttestation: true,
    },
    async (_canonical, state) => packedQuorum(request.packedSignatures, state.threshold),
  );
  if (!result.attestation) throw new Error("Missing required runtime evidence");
  return browserSimulationResponseSchema.parse({
    state: serializeProposalInspection(result.state),
    sender: request.sender,
    data: result.data,
    gas: result.gas.toString(),
    gasPrice: result.gasPrice.toString(),
    blockHash: result.blockHash,
    ...(result.nativeBatchRuntime ? { nativeBatchRuntime: result.nativeBatchRuntime } : {}),
    attestation: {
      ...result.attestation,
      blockNumber: result.attestation.blockNumber.toString(),
    },
  });
}
