import { safeTransactionSchema, SafeReadError } from "@safu/core";
import {
  tokenDiscoveryQuerySchema,
  tokenDiscoveryResponseSchema,
  tokenDiscoverySymbolSchema,
  TOKEN_DISCOVERY_LIMITS,
  type TokenDiscoveryPage,
} from "@safu/core/token-discovery";
import { z } from "zod";
import { zeroAddress } from "viem";

const INDEX_BYTES = 32 * 1024;
const METADATA_BYTES = 4096;
const UPSTREAM_TIMEOUT_MS = 5000;
const tokenAddress = safeTransactionSchema.shape.to.refine((value) => value !== zeroAddress);
const balance = z
  .string()
  .max(66)
  .pipe(z.string().regex(/^0x[0-9a-fA-F]{1,64}$/));
const supported = new Set([
  1, 8453, 42161, 10, 137, 56, 43114, 100, 999, 4663, 143, 130, 59144, 534352, 324, 80094, 57073,
  480, 1868, 81457, 11155111, 84532, 421614, 11155420, 80002, 998, 46630,
]);
const unsupported = new Set([5000, 146, 9745, 747474]);

export function supportsTokenDiscovery(chainId: number, rpcUrl: string): boolean {
  if (unsupported.has(chainId)) return false;
  if (supported.has(chainId)) return true;
  // The existing server-only loopback configuration supports owned dev fixtures.
  const url = new URL(rpcUrl);
  return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}

export class TokenDiscoveryError extends Error {
  readonly code = "token_discovery_unavailable";
  readonly status = 502;
  constructor() {
    super("Token suggestions are unavailable. You can still track a token by address.");
  }
}
function object(input: unknown): input is Record<string, unknown> {
  return input !== null && typeof input === "object" && !Array.isArray(input);
}

/** One explicitly requested index page; caller holds shared admission/deadline. */
export async function discoverTokens(
  input: unknown,
  options: { rpcUrl: string; signal: AbortSignal; fetcher: typeof fetch; now: () => number },
): Promise<TokenDiscoveryPage> {
  const query = tokenDiscoveryQuerySchema.parse(input);
  const { signal } = options;
  signal.throwIfAborted();
  let id = 0;
  async function rpc(
    method: "eth_chainId" | "alchemy_getTokenBalances" | "alchemy_getTokenMetadata",
    params: unknown[],
    limit: number,
    parent: AbortSignal = signal,
  ): Promise<unknown> {
    parent.throwIfAborted();
    const requestId = ++id;
    const timeout = new AbortController();
    const requestSignal = AbortSignal.any([parent, timeout.signal]);
    const timer = setTimeout(() => timeout.abort(), UPSTREAM_TIMEOUT_MS);
    let onAbort: (() => void) | undefined;
    async function work(): Promise<unknown> {
      const response = await options.fetcher.call(globalThis, options.rpcUrl, {
        method: "POST",
        redirect: "manual",
        signal: requestSignal,
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params }),
      });
      if (requestSignal.aborted) {
        await response.body?.cancel();
        requestSignal.throwIfAborted();
      }
      const declared = response.headers.get("content-length");
      if (
        !response.ok ||
        response.redirected ||
        response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !==
          "application/json" ||
        (declared !== null && (!/^[0-9]+$/.test(declared) || Number(declared) > limit))
      ) {
        await response.body?.cancel();
        throw new TokenDiscoveryError();
      }
      if (!response.body) throw new TokenDiscoveryError();
      const bytes = new Uint8Array(limit);
      let length = 0;
      await response.body.pipeTo(
        new WritableStream<Uint8Array>({
          write(chunk) {
            if (chunk.byteLength > limit - length) throw new TokenDiscoveryError();
            bytes.set(chunk, length);
            length += chunk.byteLength;
          },
        }),
        { signal: requestSignal },
      );
      requestSignal.throwIfAborted();
      const packet: unknown = JSON.parse(
        new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
          bytes.subarray(0, length),
        ),
      );
      if (
        !object(packet) ||
        packet.jsonrpc !== "2.0" ||
        packet.id !== requestId ||
        !("result" in packet) ||
        "error" in packet
      )
        throw new TokenDiscoveryError();
      return packet.result;
    }
    try {
      return await Promise.race([
        work(),
        new Promise<never>((_, reject) => {
          onAbort = () => reject(new TokenDiscoveryError());
          requestSignal.addEventListener("abort", onAbort, { once: true });
          if (requestSignal.aborted) onAbort();
        }),
      ]);
    } finally {
      clearTimeout(timer);
      if (onAbort) requestSignal.removeEventListener("abort", onAbort);
    }
  }

  try {
    const chain = await rpc("eth_chainId", [], METADATA_BYTES);
    signal.throwIfAborted();
    const parsedChain = balance.parse(chain);
    if (BigInt(parsedChain) !== BigInt(query.chainId))
      throw new SafeReadError("chain_mismatch", "RPC chain does not match the requested chain");
    const index = await rpc(
      "alchemy_getTokenBalances",
      [
        query.safe,
        "erc20",
        {
          maxCount: TOKEN_DISCOVERY_LIMITS.entries,
          ...(query.pageKey === undefined ? {} : { pageKey: query.pageKey }),
        },
      ],
      INDEX_BYTES,
    );
    signal.throwIfAborted();
    if (
      !object(index) ||
      !Array.isArray(index.tokenBalances) ||
      index.tokenBalances.length > TOKEN_DISCOVERY_LIMITS.entries
    )
      throw new TokenDiscoveryError();
    if (safeTransactionSchema.shape.to.parse(index.address) !== query.safe)
      throw new TokenDiscoveryError();
    const nextPageKey = tokenDiscoveryQuerySchema.shape.pageKey
      .unwrap()
      .nullable()
      .parse(index.pageKey ?? null);
    const candidates: TokenDiscoveryPage["candidates"] = [];
    const skipped = { zeroBalance: 0, failedBalance: 0, invalidEntry: 0, duplicate: 0 };
    const seen = new Set<string>();
    const examined = index.tokenBalances.length;
    for (let position = 0; position < examined; position += 1) {
      const record: unknown = index.tokenBalances[position];
      const token = tokenAddress.safeParse(object(record) ? record.contractAddress : undefined);
      if (!object(record) || !token.success) {
        skipped.invalidEntry++;
        continue;
      }
      const amount = balance.safeParse(record.tokenBalance);
      if ((record.error !== undefined && record.error !== null) || !amount.success) {
        skipped.failedBalance++;
        continue;
      }
      if (BigInt(amount.data) === 0n) {
        skipped.zeroBalance++;
        continue;
      }
      if (seen.has(token.data)) {
        skipped.duplicate++;
        continue;
      }
      seen.add(token.data);
      candidates.push({ token: token.data, symbol: null });
    }
    signal.throwIfAborted();
    const labels = new AbortController();
    const labelSignal = AbortSignal.any([signal, labels.signal]);
    let next = 0;
    let labelsIncomplete = false;
    async function worker(): Promise<void> {
      if (next < candidates.length && !labels.signal.aborted) {
        signal.throwIfAborted();
        const candidate = candidates[next++];
        if (!candidate) return;
        try {
          const metadata = await rpc(
            "alchemy_getTokenMetadata",
            [candidate.token],
            METADATA_BYTES,
            labelSignal,
          );
          signal.throwIfAborted();
          if (labels.signal.aborted) return;
          if (!object(metadata)) throw new TokenDiscoveryError();
          const parsed = tokenDiscoverySymbolSchema.safeParse(metadata.symbol);
          candidate.symbol = parsed.success ? parsed.data : null;
        } catch {
          signal.throwIfAborted();
          labelsIncomplete = true;
          labels.abort();
        }
        return worker();
      }
    }
    await Promise.all([worker(), worker()]);
    signal.throwIfAborted();
    return tokenDiscoveryResponseSchema.parse({
      chainId: query.chainId,
      safe: query.safe,
      source: "alchemy-token-api",
      retrievedAt: new Date(options.now()).toISOString(),
      candidates,
      nextPageKey,
      examined,
      skipped,
      labelsIncomplete,
    });
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof SafeReadError) throw error;
    throw new TokenDiscoveryError();
  }
}
