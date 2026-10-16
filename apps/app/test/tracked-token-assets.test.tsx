import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ComponentProps } from "react";
import type { SafeTokenSnapshot } from "@safu/core";
import { TrackedTokens } from "../src/components/TrackedTokens.js";
import { TokenDiscovery } from "../src/components/TokenDiscovery.js";
import { useAssetsVisible, useAssetTokenReads } from "../src/assets-automation.js";

vi.mock("../src/assets-automation.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/assets-automation.js")>();
  return { ...actual, useAssetsVisible: vi.fn(() => true), useAssetTokenReads: vi.fn(() => ({})) };
});
vi.mock("../src/components/TokenDiscovery.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/components/TokenDiscovery.js")>();
  return { ...actual, TokenDiscovery: vi.fn(actual.TokenDiscovery) };
});
const safe = "0x1111111111111111111111111111111111111111";
const token = "0x2222222222222222222222222222222222222222";
const snapshot: SafeTokenSnapshot = {
  chainId: 1,
  safe,
  token,
  blockNumber: "123",
  blockHash: `0x${"ab".repeat(32)}`,
  balance: "1234567",
  decimals: 6,
  symbol: "LOCAL",
};
type Props = ComponentProps<typeof TrackedTokens>;
function props(): Props {
  return {
    safe: {
      chainId: 1,
      safe,
      version: "1.5.0",
      nonce: "7",
      blockNumber: "123",
      owners: [safe],
      threshold: 1,
    },
    disabled: false,
    onSend: vi.fn(),
    preferences: { records: [{ chainId: 1, safe, token }], warning: undefined, mutate: vi.fn() },
    readCache: { results: {} },
    nativeAsset: {
      snapshot: { chainId: 1, safe, blockNumber: "123", balance: "1000000000000000001" },
      currency: { nativeCurrencySymbol: "ETH", nativeCurrencyDecimals: 18 },
      status: "ready",
      onSend: vi.fn(),
    },
  };
}
function markup(input = props()) {
  return renderToStaticMarkup(<TrackedTokens {...input} />);
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(useAssetsVisible).mockReturnValue(true);
  vi.mocked(useAssetTokenReads).mockReturnValue({ [token]: { snapshot } });
});
describe("observed Safe asset table", () => {
  it("keeps exact native and token amounts in one semantic table with accessible full contract context", () => {
    const html = markup();
    expect(html).toContain(
      '<table class="tracked-token-table" aria-label="Observed asset balances">',
    );
    expect(html).toContain('data-testid="native-asset-balance">1.000000000000000001 ETH');
    expect(html).toContain('data-testid="token-balance">1.234567');
    expect(html).toContain("1000000000000000001 base units");
    expect(html).toContain("1234567 base units.");
    expect(html).toContain(`aria-label="Token contract ${token}"`);
    expect(html).toContain(`<code>${token}</code>`);
    expect(html).toContain("Contract-reported symbol.");
    expect(html).toContain("Observed at block 123");
    expect(html).toContain('data-testid="send-token"');
    expect(html).toContain('data-testid="remove-token"');
  });
  it("defaults to active while hidden sections and document visibility disable both automatic read consumers", () => {
    markup();
    expect(vi.mocked(useAssetTokenReads).mock.lastCall?.[4]).toBe(true);
    expect(vi.mocked(TokenDiscovery).mock.lastCall?.[0].visible).toBe(true);
    const input = props();
    input.active = false;
    expect(markup(input)).toMatch(/data-testid="send-native-asset"[^>]*disabled/);
    expect(vi.mocked(useAssetTokenReads).mock.lastCall?.[4]).toBe(false);
    expect(vi.mocked(TokenDiscovery).mock.lastCall?.[0].visible).toBe(false);
    vi.mocked(useAssetsVisible).mockReturnValue(false);
    markup();
    expect(vi.mocked(useAssetTokenReads).mock.lastCall?.[4]).toBe(false);
    expect(vi.mocked(TokenDiscovery).mock.lastCall?.[0].visible).toBe(false);
  });
  it.each(["loading", "unavailable"] as const)(
    "never turns %s native observations into a zero balance",
    (status) => {
      const input = props();
      expect(input.nativeAsset).toBeDefined();
      input.nativeAsset = {
        currency: { nativeCurrencySymbol: "ETH", nativeCurrencyDecimals: 18 },
        status,
        onSend: vi.fn(),
      };
      const html = markup(input);
      expect(html).toContain(
        `data-testid="native-asset-balance">${status === "loading" ? "Loading…" : "Unavailable"}`,
      );
      expect(html).not.toMatch(/data-testid="native-asset-balance">0/);
      expect(html).not.toMatch(/data-testid="send-native-asset"[^>]*disabled/);
    },
  );
  it.each([
    { chainId: 2, safe },
    { chainId: 1, safe: token },
  ] as const)("does not display a native observation from another Safe or chain", (context) => {
    const input = props();
    input.nativeAsset = {
      currency: { nativeCurrencySymbol: "ETH", nativeCurrencyDecimals: 18 },
      status: "ready",
      onSend: vi.fn(),
      snapshot: { ...context, blockNumber: "123", balance: "987654321" },
    };
    const html = markup(input);
    expect(html).toContain('data-testid="native-asset-balance">Unavailable');
    expect(html).not.toContain("987654321");
  });
  it("preserves genuine token zero and unusable-metadata refusal instead of inventing precision", () => {
    vi.mocked(useAssetTokenReads).mockReturnValue({
      [token]: { snapshot: { ...snapshot, balance: "0" } },
    });
    expect(markup()).toContain('data-testid="token-balance">0');
    vi.mocked(useAssetTokenReads).mockReturnValue({
      [token]: { snapshot: { ...snapshot, decimals: null } },
    });
    const html = markup();
    expect(html).toContain("Balance or supported decimals could not be read.");
    expect(html).toMatch(/data-testid="send-token"[^>]*disabled/);
  });
  it("keeps existing callers without native props usable and never invokes action callbacks during rendering", () => {
    const input = props();
    const nativeSend = input.nativeAsset?.onSend;
    markup(input);
    expect(input.onSend).not.toHaveBeenCalled();
    expect(nativeSend).not.toHaveBeenCalled();
    input.nativeAsset = undefined;
    expect(markup(input)).not.toContain('data-testid="native-asset-row"');
  });
});
