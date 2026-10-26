import { createPublicClient, http } from "viem";
import { z } from "zod";
import type { ConfiguredChains } from "@safu/core";
export const MAX_BODY_BYTES = 1024 * 1024;
export interface RpcBindings {
  ALCHEMY_API_KEY?: string;
  SAFU_RPC_URLS_JSON?: string;
}
// IDs and native currency metadata match pinned viem/chains; hostnames match Alchemy.
export const alchemyChains = [
  {
    chainId: 1,
    name: "Ethereum",
    nativeCurrencySymbol: "ETH",
    nativeCurrencyDecimals: 18,
    slug: "eth-mainnet",
  },
  {
    chainId: 8453,
    name: "Base",
    nativeCurrencySymbol: "ETH",
    nativeCurrencyDecimals: 18,
    slug: "base-mainnet",
  },
  {
    chainId: 42161,
    name: "Arbitrum One",
    nativeCurrencySymbol: "ETH",
    nativeCurrencyDecimals: 18,
    slug: "arb-mainnet",
  },
  {
    chainId: 10,
    name: "OP Mainnet",
    nativeCurrencySymbol: "ETH",
    nativeCurrencyDecimals: 18,
    slug: "opt-mainnet",
  },
  {
    chainId: 137,
    name: "Polygon",
    nativeCurrencySymbol: "POL",
    nativeCurrencyDecimals: 18,
    slug: "polygon-mainnet",
  },
  {
    chainId: 56,
    name: "BNB Smart Chain",
    nativeCurrencySymbol: "BNB",
    nativeCurrencyDecimals: 18,
    slug: "bnb-mainnet",
  },
  {
    chainId: 43114,
    name: "Avalanche",
    nativeCurrencySymbol: "AVAX",
    nativeCurrencyDecimals: 18,
    slug: "avax-mainnet",
  },
  {
    chainId: 100,
    name: "Gnosis",
    nativeCurrencySymbol: "XDAI",
    nativeCurrencyDecimals: 18,
    slug: "gnosis-mainnet",
  },
  {
    chainId: 999,
    name: "HyperEVM",
    nativeCurrencySymbol: "HYPE",
    nativeCurrencyDecimals: 18,
    slug: "hyperliquid-mainnet",
  },
  {
    chainId: 4663,
    name: "Robinhood Chain",
    nativeCurrencySymbol: "ETH",
    nativeCurrencyDecimals: 18,
    slug: "robinhood-mainnet",
  },
  {
    chainId: 143,
    name: "Monad",
    nativeCurrencySymbol: "MON",
    nativeCurrencyDecimals: 18,
    slug: "monad-mainnet",
  },
  {
    chainId: 130,
    name: "Unichain",
    nativeCurrencySymbol: "ETH",
    nativeCurrencyDecimals: 18,
    slug: "unichain-mainnet",
  },
  {
    chainId: 59144,
    name: "Linea Mainnet",
    nativeCurrencySymbol: "ETH",
    nativeCurrencyDecimals: 18,
    slug: "linea-mainnet",
  },
  {
    chainId: 534352,
    name: "Scroll",
    nativeCurrencySymbol: "ETH",
    nativeCurrencyDecimals: 18,
    slug: "scroll-mainnet",
  },
  {
    chainId: 324,
    name: "ZKsync Era",
    nativeCurrencySymbol: "ETH",
    nativeCurrencyDecimals: 18,
    slug: "zksync-mainnet",
  },
  {
    chainId: 5000,
    name: "Mantle",
    nativeCurrencySymbol: "MNT",
    nativeCurrencyDecimals: 18,
    slug: "mantle-mainnet",
  },
  {
    chainId: 146,
    name: "Sonic",
    nativeCurrencySymbol: "S",
    nativeCurrencyDecimals: 18,
    slug: "sonic-mainnet",
  },
  {
    chainId: 80094,
    name: "Berachain",
    nativeCurrencySymbol: "BERA",
    nativeCurrencyDecimals: 18,
    slug: "berachain-mainnet",
  },
  {
    chainId: 57073,
    name: "Ink",
    nativeCurrencySymbol: "ETH",
    nativeCurrencyDecimals: 18,
    slug: "ink-mainnet",
  },
  {
    chainId: 480,
    name: "World Chain",
    nativeCurrencySymbol: "ETH",
    nativeCurrencyDecimals: 18,
    slug: "worldchain-mainnet",
  },
  {
    chainId: 1868,
    name: "Soneium Mainnet",
    nativeCurrencySymbol: "ETH",
    nativeCurrencyDecimals: 18,
    slug: "soneium-mainnet",
  },
  {
    chainId: 9745,
    name: "Plasma",
    nativeCurrencySymbol: "XPL",
    nativeCurrencyDecimals: 18,
    slug: "plasma-mainnet",
  },
  {
    chainId: 747474,
    name: "Katana",
    nativeCurrencySymbol: "ETH",
    nativeCurrencyDecimals: 18,
    slug: "katana-mainnet",
  },
  {
    chainId: 81457,
    name: "Blast",
    nativeCurrencySymbol: "ETH",
    nativeCurrencyDecimals: 18,
    slug: "blast-mainnet",
  },
  {
    chainId: 11155111,
    name: "Sepolia",
    nativeCurrencySymbol: "ETH",
    nativeCurrencyDecimals: 18,
    slug: "eth-sepolia",
  },
  {
    chainId: 84532,
    name: "Base Sepolia",
    nativeCurrencySymbol: "ETH",
    nativeCurrencyDecimals: 18,
    slug: "base-sepolia",
  },
  {
    chainId: 421614,
    name: "Arbitrum Sepolia",
    nativeCurrencySymbol: "ETH",
    nativeCurrencyDecimals: 18,
    slug: "arb-sepolia",
  },
  {
    chainId: 11155420,
    name: "OP Sepolia",
    nativeCurrencySymbol: "ETH",
    nativeCurrencyDecimals: 18,
    slug: "opt-sepolia",
  },
  {
    chainId: 80002,
    name: "Polygon Amoy",
    nativeCurrencySymbol: "POL",
    nativeCurrencyDecimals: 18,
    slug: "polygon-amoy",
  },
  {
    chainId: 998,
    name: "Hyperliquid EVM Testnet",
    nativeCurrencySymbol: "HYPE",
    nativeCurrencyDecimals: 18,
    slug: "hyperliquid-testnet",
  },
  {
    chainId: 46630,
    name: "Robinhood Chain Testnet",
    nativeCurrencySymbol: "ETH",
    nativeCurrencyDecimals: 18,
    slug: "robinhood-testnet",
  },
] as const;
export const supportedChains = alchemyChains.map(publicMetadata);

export function publicMetadata(chain: ConfiguredChains["chains"][number]) {
  return {
    chainId: chain.chainId,
    name: chain.name,
    nativeCurrencySymbol: chain.nativeCurrencySymbol,
    nativeCurrencyDecimals: chain.nativeCurrencyDecimals,
  };
}

export const chainKey = z
  .string()
  .regex(/^[1-9][0-9]*$/)
  .refine((value) => Number.isSafeInteger(Number(value)));
const rpcUrlSchema = z
  .string()
  .max(2048)
  .url()
  .pipe(
    z.string().refine((value) => {
      const url = new URL(value);
      return (
        ["http:", "https:"].includes(url.protocol) &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
      );
    }),
  );
const configurationSchema = z
  .record(
    chainKey,
    z.strictObject({
      name: z.string().trim().min(1).max(80),
      rpcUrl: rpcUrlSchema,
      nativeCurrencySymbol: z.string().min(1).max(16).default("ETH"),
      nativeCurrencyDecimals: z.number().int().min(0).max(36).default(18),
    }),
  )
  .refine((value) => Object.keys(value).length <= 32);

export type ConfiguredChain = ConfiguredChains["chains"][number] & { rpcUrl: string };
export class ApiError extends Error {
  constructor(
    readonly status:
      | 401
      | 403
      | 405
      | 400
      | 404
      | 409
      | 413
      | 415
      | 422
      | 429
      | 501
      | 502
      | 503
      | 504,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function configuredChains(bindings: RpcBindings): ConfiguredChain[] {
  const source = bindings.SAFU_RPC_URLS_JSON ?? "{}";
  if (source.length > 32768)
    throw new ApiError(503, "configuration_unavailable", "Service configuration is unavailable");
  let input: unknown;
  try {
    input = JSON.parse(source);
  } catch {
    throw new ApiError(503, "configuration_unavailable", "Service configuration is unavailable");
  }
  const parsed = configurationSchema.safeParse(input);
  if (!parsed.success)
    throw new ApiError(503, "configuration_unavailable", "Service configuration is unavailable");
  const key = bindings.ALCHEMY_API_KEY;
  if (key !== undefined && !/^[A-Za-z0-9_-]{1,256}$/.test(key)) {
    throw new ApiError(503, "configuration_unavailable", "Service configuration is unavailable");
  }
  const production =
    key === undefined
      ? []
      : alchemyChains.map(
          ({ chainId, name, slug, nativeCurrencySymbol, nativeCurrencyDecimals }) => ({
            chainId,
            name,
            nativeCurrencySymbol,
            nativeCurrencyDecimals,
            rpcUrl: `https://${slug}.g.alchemy.com/v2/${key}`,
          }),
        );
  const local = Object.entries(parsed.data).map(([id, chain]) => ({
    chainId: Number(id),
    ...chain,
  }));
  if (
    production.length + local.length > 32 ||
    local.some((chain) => production.some((entry) => entry.chainId === chain.chainId))
  ) {
    throw new ApiError(503, "configuration_unavailable", "Service configuration is unavailable");
  }
  return [...production, ...local];
}

export const createRpcClient = (chain: ConfiguredChain, signal: AbortSignal) =>
  createPublicClient({
    ccipRead: false,
    transport: http(chain.rpcUrl, {
      timeout: 5000,
      retryCount: 0,
      maxResponseBodySize: MAX_BODY_BYTES,
      onFetchResponse: async (response) => {
        // viem's declared-size fast refusal runs before obtaining a reader.
        // Cancel that body explicitly; its streamed-size path already cancels.
        if (Number(response.headers.get("content-length")) > MAX_BODY_BYTES) {
          await response.body?.cancel();
          throw new Error("RPC response exceeds size limit");
        }
      },
      fetchOptions: { signal, redirect: "manual" },
      methods: {
        include: [
          "eth_chainId",
          "eth_blockNumber",
          "eth_getBalance",
          "eth_call",
          "eth_getCode",
          "eth_getStorageAt",
          "eth_estimateGas",
          "eth_gasPrice",
          "eth_getBlockByNumber",
          "eth_getBlockByHash",
          "eth_getTransactionByHash",
          "eth_getTransactionReceipt",
        ],
      },
    }),
  });
