import {
  decodeAbiParameters,
  encodeAbiParameters,
  encodeFunctionData,
  parseAbi,
  parseUnits,
  stringToHex,
  zeroAddress,
  type EIP1193Parameters,
  type Hex,
  type PublicClient,
  type PublicRpcSchema,
} from "viem";
import { z } from "zod";
import { createProposal, safeTransactionSchema, type SafeProposal } from "./index.js";
import { SafeReadError, safeStateSchema } from "./rpc.js";

const addressSchema = z
  .lazy(() => safeTransactionSchema.shape.to)
  .refine((address) => address !== zeroAddress, "Expected a nonzero address");
const hashSchema = z
  .string()
  .length(66)
  .regex(/^0x[0-9a-fA-F]{64}$/)
  .transform((value): Hex => `0x${value.slice(2).toLowerCase()}`);
const decimalsSchema = z.number().int().min(0).max(36);
const symbolSchema = z
  .string()
  .min(1)
  .max(64)
  .pipe(
    z
      .string()
      .refine(
        (symbol) =>
          symbol.trim() === symbol &&
          !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(symbol) &&
          stringToHex(symbol).length <= 2 + 64 * 2,
        "Expected bounded display text without control or directional formatting characters",
      ),
  );

export const safeTokenReferenceSchema = z.strictObject({
  chainId: z.lazy(() => safeStateSchema.shape.chainId),
  safe: addressSchema,
  token: addressSchema,
});
export const safeTokenSnapshotSchema = safeTokenReferenceSchema.extend({
  blockNumber: z.lazy(() => safeTransactionSchema.shape.nonce),
  blockHash: hashSchema,
  balance: z.lazy(() => safeTransactionSchema.shape.value).nullable(),
  decimals: decimalsSchema.nullable(),
  symbol: symbolSchema.nullable(),
});
export type SafeTokenReference = z.infer<typeof safeTokenReferenceSchema>;
export type SafeTokenSnapshot = z.infer<typeof safeTokenSnapshotSchema>;
export type SafeTokenClient = Pick<PublicClient, "request">;
export interface SafeTokenReadOptions {
  /** Stops subsequent work; the supplied transport owns cancellation of in-flight RPC. */
  signal?: { throwIfAborted(): void };
}

const quantitySchema = z
  .string()
  .max(66)
  .pipe(z.string().regex(/^0x(?:0|[1-9a-fA-F][0-9a-fA-F]*)$/))
  .transform((value) => BigInt(value));
// Select and validate the header fields we use, without decoding its transaction list.
const headerSchema = z.object({ number: quantitySchema, hash: hashSchema });
const tokenAbi = parseAbi(["function transfer(address recipient, uint256 amount) returns (bool)"]);
const MAX_UINT256 = (1n << 256n) - 1n;
type TokenRequest = Extract<
  EIP1193Parameters<PublicRpcSchema>,
  { method: "eth_chainId" | "eth_getBlockByNumber" | "eth_call" }
>;

function boundedHex(value: unknown, maxBytes: number): Hex | null {
  if (
    typeof value !== "string" ||
    value.length > 2 + maxBytes * 2 ||
    !/^0x(?:[0-9a-fA-F]{2})*$/.test(value)
  )
    return null;
  return `0x${value.slice(2).toLowerCase()}`;
}

function word(value: Hex | null): bigint | null {
  return value?.length === 66 ? BigInt(value) : null;
}

function decodeSymbol(value: Hex | null): string | null {
  if (value === null || value.length < 130) return null;
  // Check dynamic offsets and length before letting an ABI decoder use either.
  const offset = BigInt(`0x${value.slice(2, 66)}`);
  const length = BigInt(`0x${value.slice(66, 130)}`);
  if (offset !== 32n || length < 1n || length > 64n) return null;
  if (value.length !== 2 + (64 + Math.ceil(Number(length) / 32) * 32) * 2) return null;
  try {
    const [decoded] = decodeAbiParameters([{ type: "string" }], value);
    if (
      !symbolSchema.safeParse(decoded).success ||
      encodeAbiParameters([{ type: "string" }], [decoded]) !== value
    )
      return null;
    return decoded;
  } catch {
    return null;
  }
}

// Only recognizable EVM execution errors make an optional field unavailable.
// Transport, timeout, rate/auth and block-context failures must stop queued reads.
function isExecutionFailure(error: unknown): boolean {
  let current = error;
  for (let depth = 0; depth < 6; depth++) {
    if (typeof current !== "object" || current === null) return false;
    const code = "code" in current ? current.code : undefined;
    const message = "message" in current ? current.message : undefined;
    if (
      code === 3 ||
      (code === -32000 &&
        typeof message === "string" &&
        /^(?:execution reverted|out of gas)(?:$|:)/i.test(message))
    )
      return true;
    current = "cause" in current ? current.cause : undefined;
  }
  return false;
}

/**
 * Reads untrusted standard-shaped fields, not token identity or transfer behavior.
 * At most six sequential RPCs; fixed raw eth_call requests cannot follow CCIP URLs.
 * The caller must bound response streams (4 KiB suffices for each call), redirects,
 * deadlines and in-flight cancellation. Headers need their separate normal limit.
 */
export async function readSafeToken(
  input: unknown,
  client: SafeTokenClient,
  options: SafeTokenReadOptions = {},
): Promise<SafeTokenSnapshot> {
  const signal = options.signal;
  const check = () => signal?.throwIfAborted();
  check();
  const reference = safeTokenReferenceSchema.parse(input);
  const rawRequest = client.request.bind(client);
  async function request(parameters: TokenRequest): Promise<unknown> {
    check();
    try {
      const result = await rawRequest(parameters, { retryCount: 0 });
      check();
      return result;
    } catch (error) {
      check();
      throw error;
    }
  }
  const chain = await request({ method: "eth_chainId" });
  if (quantitySchema.parse(chain) !== BigInt(reference.chainId))
    throw new SafeReadError("chain_mismatch", "RPC chain does not match the requested chain");
  const first = await request({ method: "eth_getBlockByNumber", params: ["latest", false] });
  check();
  const header = headerSchema.parse(first);
  const blockNumber: Hex = `0x${header.number.toString(16)}`;

  async function call(data: Hex, maxBytes: number): Promise<Hex | null> {
    check();
    try {
      const result = await request({
        method: "eth_call",
        params: [
          { from: reference.safe, to: reference.token, data, value: "0x0", gas: "0x186a0" },
          { blockHash: header.hash, requireCanonical: true },
        ],
      });
      check();
      return boundedHex(result, maxBytes);
    } catch (error) {
      check();
      if (!isExecutionFailure(error)) throw error;
      // An execution failure is unavailable, never an assumed zero.
      return null;
    }
  }

  // The fixed balanceOf argument is the requested Safe, never the RPC payer.
  const balance = word(
    await call(`0x70a08231${reference.safe.slice(2).toLowerCase().padStart(64, "0")}`, 32),
  );
  const rawDecimals = word(await call("0x313ce567", 32));
  const tokenSymbol = decodeSymbol(await call("0x95d89b41", 128));
  check();
  const last = await request({ method: "eth_getBlockByNumber", params: [blockNumber, false] });
  check();
  const finalHeader = headerSchema.parse(last);
  if (finalHeader.number !== header.number || finalHeader.hash !== header.hash)
    throw new Error("The token read block changed; refresh before using this snapshot");
  check();
  return safeTokenSnapshotSchema.parse({
    ...reference,
    blockNumber: header.number.toString(),
    blockHash: header.hash,
    balance: balance?.toString() ?? null,
    decimals: rawDecimals !== null && rawDecimals <= 36n ? Number(rawDecimals) : null,
    symbol: tokenSymbol,
  });
}

const transferInputSchema = z.strictObject({
  safe: z.lazy(() => safeStateSchema),
  token: safeTokenSnapshotSchema,
  recipient: addressSchema,
  amount: z
    .string()
    .max(115)
    .pipe(z.string().regex(/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/)),
});
export type TokenTransferInput = z.input<typeof transferInputSchema>;

/**
 * Constructs an ordinary CALL proposal, not evidence that the target is ERC-20.
 * Observed units/metadata and balance are not current authority or a transfer guarantee:
 * upgrades, hooks, fees, rebases, false returns and no returns remain possible.
 * A Safe success event alone does not establish token movement.
 */
export function createTokenTransferProposal(input: TokenTransferInput): SafeProposal {
  const { safe, token, recipient, amount } = transferInputSchema.parse(input);
  if (safe.chainId !== token.chainId || safe.safe !== token.safe)
    throw new Error("The token snapshot does not match the selected Safe and chain");
  if (token.decimals === null || token.balance === null)
    throw new Error("Refresh supported token decimals and balance before preparing a transfer");
  if ((amount.split(".")[1]?.length ?? 0) > token.decimals)
    throw new Error("The amount has more fractional digits than the observed token decimals");
  const baseUnits = parseUnits(amount, token.decimals);
  if (baseUnits <= 0n || baseUnits > MAX_UINT256)
    throw new Error("The transfer amount must be positive and fit uint256");
  return createProposal({
    chainId: safe.chainId,
    safe: safe.safe,
    transaction: {
      to: token.token,
      value: "0",
      data: encodeFunctionData({
        abi: tokenAbi,
        functionName: "transfer",
        args: [recipient, baseUnits],
      }),
      operation: 0,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce: safe.nonce,
    },
  });
}
