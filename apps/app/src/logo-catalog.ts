const chainLogos = new Map<number, string>([
  [1, "/logos/chains/ethereum.svg"],
  [8453, "/logos/chains/base.svg"],
  [42161, "/logos/chains/arbitrum-one.svg"],
  [10, "/logos/chains/optimism.svg"],
  [137, "/logos/chains/polygon.svg"],
  [56, "/logos/chains/binance-smart-chain.svg"],
  [43114, "/logos/chains/avalanche.svg"],
  [100, "/logos/chains/gnosis.svg"],
  [999, "/logos/chains/hyper-evm.svg"],
  [4663, "/logos/chains/robinhood.svg"],
  [143, "/logos/chains/monad.svg"],
  [130, "/logos/chains/unichain.svg"],
  [59144, "/logos/chains/linea.svg"],
  [534352, "/logos/chains/scroll.svg"],
  [324, "/logos/chains/zksync.svg"],
  [5000, "/logos/chains/mantle.svg"],
  [146, "/logos/chains/sonic.svg"],
  [80094, "/logos/chains/berachain.svg"],
  [57073, "/logos/chains/ink.svg"],
  [480, "/logos/chains/world.svg"],
  [1868, "/logos/chains/soneium.svg"],
  [9745, "/logos/chains/plasma.svg"],
  [747474, "/logos/chains/katana.svg"],
  [81457, "/logos/chains/blast.svg"],
  [11155111, "/logos/chains/ethereum.svg"],
  [84532, "/logos/chains/base.svg"],
  [421614, "/logos/chains/arbitrum-one.svg"],
  [11155420, "/logos/chains/optimism.svg"],
  [80002, "/logos/chains/polygon.svg"],
  [998, "/logos/chains/hyper-evm.svg"],
  [46630, "/logos/chains/robinhood.svg"],
]);

const ETHEREUM_MARK = "/logos/chains/ethereum.svg";

const nativeAssetLogos = new Map<number, string>([
  [1, ETHEREUM_MARK],
  [8453, ETHEREUM_MARK],
  [42161, ETHEREUM_MARK],
  [10, ETHEREUM_MARK],
  [137, "/logos/chains/polygon.svg"],
  [56, "/logos/chains/binance-smart-chain.svg"],
  [43114, "/logos/chains/avalanche.svg"],
  [999, "/logos/chains/hyper-evm.svg"],
  [4663, ETHEREUM_MARK],
  [143, "/logos/chains/monad.svg"],
  [130, ETHEREUM_MARK],
  [59144, ETHEREUM_MARK],
  [534352, ETHEREUM_MARK],
  [324, ETHEREUM_MARK],
  [5000, "/logos/chains/mantle.svg"],
  [146, "/logos/chains/sonic.svg"],
  [80094, "/logos/chains/berachain.svg"],
  [57073, ETHEREUM_MARK],
  [480, ETHEREUM_MARK],
  [1868, ETHEREUM_MARK],
  [9745, "/logos/chains/plasma.svg"],
  [747474, ETHEREUM_MARK],
  [81457, ETHEREUM_MARK],
  [11155111, ETHEREUM_MARK],
  [84532, ETHEREUM_MARK],
  [421614, ETHEREUM_MARK],
  [11155420, ETHEREUM_MARK],
  [80002, "/logos/chains/polygon.svg"],
  [998, "/logos/chains/hyper-evm.svg"],
  [46630, ETHEREUM_MARK],
]);

const tokenLogos = new Map<string, string>([
  ["1:0x93a2db22b7c736b341c32ff666307f4a9ed910f5", "/logos/tokens/hyper-ethereum.svg"],
  ["1:0x6b175474e89094c44da98b954eedeac495271d0f", "/logos/tokens/dai.svg"],
  ["1:0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2", "/logos/tokens/eth.svg"],
  ["8453:0x4200000000000000000000000000000000000006", "/logos/tokens/eth.svg"],
]);

/** Curated artwork for an exact configured chain. It is presentation, not chain authority. */
export function chainLogoPath(chainId: number): string | undefined {
  return chainLogos.get(chainId);
}

/**
 * Curated artwork for an exact chain's native currency. ETH-native chains deliberately use the
 * Ethereum mark rather than their chain mark. Unsupported currency identities remain text-only.
 */
export function nativeAssetLogoPath(chainId: number): string | undefined {
  return nativeAssetLogos.get(chainId);
}

/** Curated artwork for one exact chain and token contract pair. Symbols never select artwork. */
export function tokenLogoPath(chainId: number, token: string): string | undefined {
  if (!/^0x[0-9a-fA-F]{40}$/.test(token)) return undefined;
  return tokenLogos.get(`${chainId}:${token.toLowerCase()}`);
}
