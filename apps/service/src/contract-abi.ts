import {
  contractAbiEvidenceSchema,
  normalizeContractAbi,
  safeTransactionSchema,
  type ContractAbiEvidence,
} from "@safu/core";
import {
  EIP1967_IMPLEMENTATION_SLOT,
  implementationAddressFromErc1167Runtime,
  implementationAddressFromSlot,
  implementationAbiEvidenceSchema,
  type ImplementationAbiEvidence,
} from "@safu/core/implementation-abi";
import {
  createClient,
  http,
  keccak256,
  zeroAddress,
  type EIP1193Parameters,
  type Hex,
  type PublicClient,
  type PublicRpcSchema,
} from "viem";
import { z } from "zod";

const MAX_SOURCE_BYTES = 256 * 1024;
const MAX_RPC_BYTES = 1024 * 1024;
const MAX_CODE_BYTES = 64 * 1024;
const MAX_RATE_ENTRIES = 512;
const SOURCE_TIMEOUT_MS = 3000;
const addressSchema = safeTransactionSchema.shape.to.refine((value) => value !== zeroAddress);
export const contractAbiReferenceSchema = z.strictObject({
  chainId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  address: addressSchema,
  mode: z.literal("implementation").optional(),
});
export type ContractAbiReference = z.infer<typeof contractAbiReferenceSchema>;
export type ContractAbiClient = Pick<PublicClient, "request">;
type AbiRequest = Extract<
  EIP1193Parameters<PublicRpcSchema>,
  { method: "eth_chainId" | "eth_getBlockByNumber" | "eth_getCode" | "eth_getStorageAt" }
>;
const quantitySchema = z
  .string()
  .max(66)
  .pipe(z.string().regex(/^0x(?:0|[1-9a-fA-F][0-9a-fA-F]*)$/))
  .transform((value) => BigInt(value));
const hashSchema = z
  .string()
  .length(66)
  .regex(/^0x[0-9a-fA-F]{64}$/)
  .transform((value): Hex => `0x${value.slice(2).toLowerCase()}`);
const headerSchema = z.object({ number: quantitySchema, hash: hashSchema });
const codeSchema = z
  .string()
  .max(2 + MAX_CODE_BYTES * 2)
  .pipe(z.string().regex(/^0x(?:[0-9a-fA-F]{2})+$/))
  .transform((value): Hex => `0x${value.slice(2).toLowerCase()}`);
const sourceSchema = z.object({
  chainId: z
    .string()
    .max(16)
    .regex(/^[1-9][0-9]*$/),
  address: addressSchema,
  matchId: z
    .string()
    .max(20)
    .regex(/^(0|[1-9][0-9]*)$/),
  runtimeMatch: z.enum(["exact_match", "match"]),
  verifiedAt: z.string().max(40).pipe(z.iso.datetime()).optional(),
  runtimeBytecode: z.object({ onchainBytecode: codeSchema }),
  abi: z.unknown(),
});

export class ContractAbiLookupError extends Error {
  constructor(
    readonly status: 404 | 409 | 429 | 502 | 504,
    readonly code:
      | "contract_abi_unavailable"
      | "contract_abi_not_found"
      | "contract_abi_code_mismatch"
      | "contract_abi_rate_limited"
      | "contract_abi_timeout",
    message: string,
  ) {
    super(message);
  }
}
const unavailable = () =>
  new ContractAbiLookupError(
    502,
    "contract_abi_unavailable",
    "Contract ABI lookup is unavailable. The original transaction is still available.",
  );
const rateLimited = () =>
  new ContractAbiLookupError(
    429,
    "contract_abi_rate_limited",
    "Too many contract ABI lookups. Try again shortly; the original transaction is still available.",
  );
const timedOut = () =>
  new ContractAbiLookupError(
    504,
    "contract_abi_timeout",
    "Contract ABI lookup timed out. The original transaction is still available.",
  );

/** Raw requests preserve EIP-1898 and cannot invoke CCIP, calls or writes. */
export function createContractAbiClient(rpcUrl: string, signal: AbortSignal): ContractAbiClient {
  return createClient({
    transport: http(rpcUrl, {
      timeout: 5000,
      retryCount: 0,
      maxResponseBodySize: MAX_RPC_BYTES,
      fetchOptions: { signal, redirect: "manual" },
      methods: {
        include: ["eth_chainId", "eth_getBlockByNumber", "eth_getCode", "eth_getStorageAt"],
      },
      onFetchResponse: async (response) => {
        const declared = response.headers.get("content-length");
        if (
          response.redirected ||
          (response.status >= 300 && response.status < 400) ||
          (declared !== null && (!/^[0-9]+$/.test(declared) || Number(declared) > MAX_RPC_BYTES))
        ) {
          await response.body?.cancel();
          throw new Error("ABI RPC response is unavailable");
        }
      },
    }),
  });
}

/** Caller must hold the existing shared RPC admission slot and its whole-action deadline. */
export function createContractAbiLookup(options: { fetcher: typeof fetch; now: () => number }) {
  let active = false;
  let cooldownUntil = 0;
  const starts: number[] = [];
  const rates = new Map<string, { start: number; count: number }>();
  return async (
    input: ContractAbiReference,
    ip: string,
    signal: AbortSignal,
    clientFactory: (signal: AbortSignal) => ContractAbiClient,
  ): Promise<ContractAbiEvidence | ImplementationAbiEvidence> => {
    signal.throwIfAborted();
    const reference = contractAbiReferenceSchema.parse(input);
    const time = options.now();
    const previous = rates.get(ip);
    if (previous && time - previous.start < 60_000 && previous.count >= 6) throw rateLimited();
    if (!rates.has(ip) && rates.size >= MAX_RATE_ENTRIES) {
      const oldest = rates.keys().next().value;
      if (oldest !== undefined) rates.delete(oldest);
    }
    rates.set(
      ip,
      previous && time - previous.start < 60_000
        ? { start: previous.start, count: previous.count + 1 }
        : { start: time, count: 1 },
    );
    while (starts.length && time - (starts[0] ?? time) >= 1000) starts.shift();
    if (active || starts.length >= 2 || cooldownUntil > time) throw rateLimited();
    active = true;
    let abortListener: (() => void) | undefined;
    async function readSource(sourceAddress: string) {
      const sourceController = new AbortController();
      const abortSource = () => sourceController.abort();
      signal.addEventListener("abort", abortSource, { once: true });
      if (signal.aborted) sourceController.abort();
      let sourceTimer: ReturnType<typeof setTimeout> | undefined;
      let sourceAbortListener: (() => void) | undefined;
      async function fetchSource() {
        sourceController.signal.throwIfAborted();
        starts.push(options.now());
        const url = new URL(
          `https://sourcify.dev/server/v2/contract/${reference.chainId}/${sourceAddress}`,
        );
        url.searchParams.set("fields", "abi,runtimeBytecode.onchainBytecode");
        const response = await options.fetcher.call(globalThis, url, {
          method: "GET",
          signal: sourceController.signal,
          redirect: "manual",
          headers: { Accept: "application/json" },
        });
        if (sourceController.signal.aborted) {
          await response.body?.cancel();
          sourceController.signal.throwIfAborted();
        }
        if (response.status === 404) {
          await response.body?.cancel();
          throw new ContractAbiLookupError(
            404,
            "contract_abi_not_found",
            reference.mode === "implementation"
              ? "Sourcify has no verified contract record for the observed implementation address. The call remains unknown."
              : "Sourcify has no verified contract record for this address. The call remains unknown.",
          );
        }
        if (response.status === 429 || response.status >= 500) {
          const value = response.headers.get("retry-after");
          const seconds =
            value !== null && /^[0-9]+$/.test(value) ? Number(value) * 1000 : undefined;
          const date = value === null ? Number.NaN : Date.parse(value);
          const wait = seconds ?? (Number.isFinite(date) ? date - options.now() : 1000);
          cooldownUntil = options.now() + Math.max(1000, Math.min(wait, 3_600_000));
        }
        if (response.status === 429) {
          await response.body?.cancel();
          throw rateLimited();
        }
        const declared = response.headers.get("content-length");
        if (
          !response.ok ||
          response.redirected ||
          response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !==
            "application/json" ||
          (declared !== null && (!/^[0-9]+$/.test(declared) || Number(declared) > MAX_SOURCE_BYTES))
        ) {
          await response.body?.cancel();
          throw unavailable();
        }
        if (!response.body) throw unavailable();
        const bytes = new Uint8Array(MAX_SOURCE_BYTES);
        let size = 0;
        await response.body.pipeTo(
          new WritableStream<Uint8Array>({
            write(chunk) {
              if (chunk.byteLength > MAX_SOURCE_BYTES - size) throw unavailable();
              bytes.set(chunk, size);
              size += chunk.byteLength;
            },
          }),
          { signal: sourceController.signal },
        );
        sourceController.signal.throwIfAborted();
        return sourceSchema.parse(
          JSON.parse(
            new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
              bytes.subarray(0, size),
            ),
          ),
        );
      }
      let source: z.infer<typeof sourceSchema>;
      try {
        source = await Promise.race([
          fetchSource(),
          new Promise<never>((_, reject) => {
            sourceAbortListener = () => reject(unavailable());
            sourceController.signal.addEventListener("abort", sourceAbortListener, {
              once: true,
            });
            if (sourceController.signal.aborted) sourceAbortListener();
            sourceTimer = setTimeout(() => {
              reject(timedOut());
              sourceController.abort();
            }, SOURCE_TIMEOUT_MS);
          }),
        ]);
      } finally {
        clearTimeout(sourceTimer);
        if (sourceAbortListener)
          sourceController.signal.removeEventListener("abort", sourceAbortListener);
        signal.removeEventListener("abort", abortSource);
      }
      signal.throwIfAborted();
      if (source.chainId !== String(reference.chainId) || source.address !== sourceAddress)
        throw unavailable();
      if (source.abi === null)
        throw new ContractAbiLookupError(
          404,
          "contract_abi_not_found",
          reference.mode === "implementation"
            ? "Sourcify has no usable ABI for the observed implementation address. The call remains unknown."
            : "Sourcify has no usable ABI for this address. The call remains unknown.",
        );
      const normalized = normalizeContractAbi(source.abi);
      signal.throwIfAborted();
      return { source, normalized };
    }
    async function work(): Promise<ContractAbiEvidence | ImplementationAbiEvidence> {
      const implementationMode = reference.mode === "implementation";
      // Preserve direct lookup's source-first miss and its four-request success path.
      const direct = implementationMode ? undefined : await readSource(reference.address);
      const client = clientFactory(signal);
      const raw = client.request.bind(client);
      async function request(parameters: AbiRequest): Promise<unknown> {
        signal.throwIfAborted();
        const result = await raw(parameters, { retryCount: 0, signal });
        signal.throwIfAborted();
        return result;
      }
      if (
        quantitySchema.parse(await request({ method: "eth_chainId" })) !== BigInt(reference.chainId)
      )
        throw unavailable();
      const header = headerSchema.parse(
        await request({ method: "eth_getBlockByNumber", params: ["latest", false] }),
      );
      const targetResult = await request({
        method: "eth_getCode",
        params: [reference.address, { blockHash: header.hash, requireCanonical: true }],
      });
      const unresolved = () =>
        new ContractAbiLookupError(
          404,
          "contract_abi_not_found",
          "An implementation ABI could not be resolved from this target at the inspected block. The call remains unknown.",
        );
      if (implementationMode && targetResult === "0x") throw unresolved();
      const targetCode = codeSchema.parse(targetResult);
      let implementation = reference.address;
      let slotWord: Hex | undefined;
      let canonicalClone = false;
      let code = targetCode;
      if (implementationMode) {
        if (targetCode.startsWith("0xef0100")) throw unresolved();
        try {
          implementation = implementationAddressFromErc1167Runtime(targetCode);
          canonicalClone = true;
        } catch {
          slotWord = hashSchema.parse(
            await request({
              method: "eth_getStorageAt",
              params: [
                reference.address,
                EIP1967_IMPLEMENTATION_SLOT,
                { blockHash: header.hash, requireCanonical: true },
              ],
            }),
          );
          implementation = implementationAddressFromSlot(slotWord);
        }
        if (implementation === zeroAddress || implementation === reference.address)
          throw unresolved();
        const implementationResult = await request({
          method: "eth_getCode",
          params: [implementation, { blockHash: header.hash, requireCanonical: true }],
        });
        if (implementationResult === "0x") throw unresolved();
        code = codeSchema.parse(implementationResult);
        if (code.startsWith("0xef0100")) throw unresolved();
      }
      const { source, normalized } = direct ?? (await readSource(implementation));
      if (code !== source.runtimeBytecode.onchainBytecode)
        throw new ContractAbiLookupError(
          409,
          "contract_abi_code_mismatch",
          "The inspected code differs from Sourcify’s stored runtime. This ABI cannot explain the call.",
        );
      const finalHeader = headerSchema.parse(
        await request({
          method: "eth_getBlockByNumber",
          params: [`0x${header.number.toString(16)}`, false],
        }),
      );
      if (finalHeader.number !== header.number || finalHeader.hash !== header.hash)
        throw unavailable();
      signal.throwIfAborted();
      const evidence = contractAbiEvidenceSchema.parse({
        schemaVersion: "safu.contract-abi.v1",
        chainId: reference.chainId,
        address: implementation,
        blockNumber: header.number.toString(),
        blockHash: header.hash,
        runtimeCodeHash: keccak256(code),
        ...normalized,
        source: {
          provider: "sourcify",
          matchId: source.matchId,
          runtimeMatch: source.runtimeMatch,
          ...(source.verifiedAt === undefined ? {} : { verifiedAt: source.verifiedAt }),
          retrievedAt: new Date(options.now()).toISOString(),
        },
      });
      return implementationMode
        ? implementationAbiEvidenceSchema.parse(
            canonicalClone
              ? {
                  schemaVersion: "safu.erc1167-implementation-abi.v1",
                  chainId: reference.chainId,
                  target: reference.address,
                  targetRuntimeCode: targetCode,
                  targetRuntimeCodeHash: keccak256(targetCode),
                  blockNumber: header.number.toString(),
                  blockHash: header.hash,
                  implementation,
                  dispatch: "erc1167-canonical",
                  implementationAbi: evidence,
                }
              : {
                  schemaVersion: "safu.implementation-abi.v1",
                  chainId: reference.chainId,
                  target: reference.address,
                  targetRuntimeCodeHash: keccak256(targetCode),
                  blockNumber: header.number.toString(),
                  blockHash: header.hash,
                  slot: EIP1967_IMPLEMENTATION_SLOT,
                  slotWord,
                  implementation,
                  dispatch: "unverified",
                  implementationAbi: evidence,
                },
          )
        : evidence;
    }
    try {
      return await Promise.race([
        work(),
        new Promise<never>((_, reject) => {
          abortListener = () => reject(unavailable());
          signal.addEventListener("abort", abortListener, { once: true });
          if (signal.aborted) abortListener();
        }),
      ]);
    } catch (error) {
      if (error instanceof ContractAbiLookupError) throw error;
      throw unavailable();
    } finally {
      if (abortListener) signal.removeEventListener("abort", abortListener);
      active = false;
    }
  };
}
