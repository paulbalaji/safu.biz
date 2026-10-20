import { describe, expect, it } from "vitest";
import { chainLogoPath, nativeAssetLogoPath, tokenLogoPath } from "./logo-catalog.js";

const configuredChains = [
  [1, "ethereum"],
  [8453, "base"],
  [42161, "arbitrum-one"],
  [10, "optimism"],
  [137, "polygon"],
  [56, "binance-smart-chain"],
  [43114, "avalanche"],
  [100, "gnosis"],
  [999, "hyper-evm"],
  [4663, "robinhood"],
  [143, "monad"],
  [130, "unichain"],
  [59144, "linea"],
  [534352, "scroll"],
  [324, "zksync"],
  [5000, "mantle"],
  [146, "sonic"],
  [80094, "berachain"],
  [57073, "ink"],
  [480, "world"],
  [1868, "soneium"],
  [9745, "plasma"],
  [747474, "katana"],
  [81457, "blast"],
  [11155111, "ethereum"],
  [84532, "base"],
  [421614, "arbitrum-one"],
  [11155420, "optimism"],
  [80002, "polygon"],
  [998, "hyper-evm"],
  [46630, "robinhood"],
] as const;

describe("logo catalog", () => {
  it("maps every configured chain ID to a fixed local asset", () => {
    expect(configuredChains).toHaveLength(31);
    for (const [chainId, slug] of configuredChains) {
      expect(chainLogoPath(chainId)).toBe(`/logos/chains/${slug}.svg`);
    }
    expect(chainLogoPath(0)).toBeUndefined();
    expect(chainLogoPath(31337)).toBeUndefined();
    expect(chainLogoPath(Number.NaN)).toBeUndefined();
  });

  it("uses the Ethereum mark for ETH-native chains instead of their chain marks", () => {
    const ethereumNative = [
      1, 8453, 42161, 10, 4663, 130, 59144, 534352, 324, 57073, 480, 1868, 747474, 81457, 11155111,
      84532, 421614, 11155420, 46630,
    ];
    for (const chainId of ethereumNative) {
      expect(nativeAssetLogoPath(chainId)).toBe("/logos/chains/ethereum.svg");
    }
    for (const [chainId, slug] of [
      [137, "polygon"],
      [56, "binance-smart-chain"],
      [43114, "avalanche"],
      [999, "hyper-evm"],
      [143, "monad"],
      [5000, "mantle"],
      [146, "sonic"],
      [80094, "berachain"],
      [9745, "plasma"],
      [80002, "polygon"],
      [998, "hyper-evm"],
    ] as const) {
      expect(nativeAssetLogoPath(chainId)).toBe(`/logos/chains/${slug}.svg`);
    }
    expect(nativeAssetLogoPath(8453)).not.toBe(chainLogoPath(8453));
    expect(nativeAssetLogoPath(42161)).not.toBe(chainLogoPath(42161));
    // This asset set contains the Gnosis chain mark, not a verified xDAI currency mark.
    expect(nativeAssetLogoPath(100)).toBeUndefined();
    expect(nativeAssetLogoPath(31337)).toBeUndefined();
  });

  it("selects token artwork only by exact chain and contract", () => {
    const hyper = "0x93A2Db22B7c736B341C32Ff666307F4a9ED910F5";
    const dai = "0x6B175474E89094C44Da98b954EedeAC495271d0F";
    const ethereumWeth = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
    const baseWeth = "0x4200000000000000000000000000000000000006";
    expect(tokenLogoPath(1, hyper)).toBe("/logos/tokens/hyper-ethereum.svg");
    expect(tokenLogoPath(1, hyper.toLowerCase())).toBe("/logos/tokens/hyper-ethereum.svg");
    expect(tokenLogoPath(1, dai)).toBe("/logos/tokens/dai.svg");
    expect(tokenLogoPath(1, ethereumWeth)).toBe("/logos/tokens/eth.svg");
    expect(tokenLogoPath(8453, baseWeth)).toBe("/logos/tokens/eth.svg");
    expect(tokenLogoPath(8453, dai)).toBeUndefined();
    expect(tokenLogoPath(10, baseWeth)).toBeUndefined();
    expect(tokenLogoPath(1, "0x6B175474E89094C44Da98b954EedeAC495271d0E")).toBeUndefined();
    expect(tokenLogoPath(8453, hyper)).toBeUndefined();
    expect(tokenLogoPath(1, "0x93A2Db22B7c736B341C32Ff666307F4a9ED910F4")).toBeUndefined();
    expect(tokenLogoPath(1, "HYPER")).toBeUndefined();
    expect(tokenLogoPath(1, "DAI")).toBeUndefined();
    expect(tokenLogoPath(8453, "WETH")).toBeUndefined();
    expect(tokenLogoPath(1, "__proto__")).toBeUndefined();
  });
});
