import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ComponentProps } from "react";
import type { SafeTokenSnapshot } from "@safu/core";
import { TrackedTokens } from "../src/components/TrackedTokens.js";
import { assetBalanceLabel } from "../src/asset-format.js";
import { TokenDiscovery } from "../src/components/TokenDiscovery.js";
import { useAssetsVisible, useAssetTokenReadState } from "../src/assets-automation.js";
import { useAssetPrices } from "../src/asset-prices.js";

vi.mock("../src/assets-automation.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/assets-automation.js")>();
  return {
    ...actual,
    useAssetsVisible: vi.fn(() => true),
    useAssetTokenReadState: vi.fn(() => ({
      results: {},
      displayResults: {},
      refreshing: false,
    })),
  };
});
vi.mock("../src/components/TokenDiscovery.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/components/TokenDiscovery.js")>();
  return { ...actual, TokenDiscovery: vi.fn(actual.TokenDiscovery) };
});
vi.mock("../src/asset-prices.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/asset-prices.js")>();
  return { ...actual, useAssetPrices: vi.fn(() => ({ quotes: [], refreshing: false })) };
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
  vi.mocked(useAssetTokenReadState).mockReturnValue({
    results: { [token]: { snapshot } },
    displayResults: { [token]: { snapshot } },
    refreshing: false,
  });
});
describe("observed Safe asset table", () => {
  it("keeps compact native and token amounts in one table with exact balances and source context in details", () => {
    const html = markup();
    expect(html).toContain(
      '<table class="tracked-token-table" aria-label="Observed asset balances">',
    );
    expect(html).toContain('data-testid="native-asset-balance">1 ETH');
    expect(html).toContain('data-testid="token-balance">1.2345');
    expect(html).toContain("1000000000000000001 base units");
    expect(html).toContain("1234567 base units.");
    expect(html).toContain(`aria-label="Details for LOCAL ${token}"`);
    expect(html).toContain('<p data-testid="native-exact-balance">1.000000000000000001 ETH</p>');
    expect(html).toContain('<p data-testid="token-exact-balance">1.234567</p>');
    expect(html).not.toContain("HOLDINGS");
    expect(html).not.toContain("Track an asset");
    expect(html).toContain(`<code>${token}</code>`);
    expect(html).toContain("Contract-reported symbol.");
    expect(html).toContain("Observed at block 123");
    expect(html).toContain('data-testid="send-token"');
    expect(html).toContain('data-testid="remove-token"');
    const summary = html.match(/<tr data-testid="token-row"[^>]*>[\s\S]*?<\/tr>/)?.[0];
    expect(summary).toContain('aria-expanded="false"');
    expect(summary).toContain(`aria-controls="asset-details-1-${safe}-${token}"`);
    expect(summary).not.toContain("1234567 base units");
    const details = html.match(
      new RegExp(
        `<tr data-testid="asset-details-row" data-token="${token}"[^>]*>[\\s\\S]*?<\\/tr>`,
      ),
    )?.[0];
    expect(details).toContain('hidden=""');
    expect(details).toContain('colSpan="3"');
    expect(details).toContain("1234567 base units.");
  });
  it("defaults to active while hidden sections and document visibility disable both automatic read consumers", () => {
    markup();
    expect(vi.mocked(useAssetTokenReadState).mock.lastCall?.[4]).toBe(true);
    expect(vi.mocked(TokenDiscovery).mock.lastCall?.[0].visible).toBe(true);
    const input = props();
    input.active = false;
    expect(markup(input)).toMatch(/data-testid="send-native-asset"[^>]*disabled/);
    expect(vi.mocked(useAssetTokenReadState).mock.lastCall?.[4]).toBe(false);
    expect(vi.mocked(TokenDiscovery).mock.lastCall?.[0].visible).toBe(false);
    vi.mocked(useAssetsVisible).mockReturnValue(false);
    markup();
    expect(vi.mocked(useAssetTokenReadState).mock.lastCall?.[4]).toBe(false);
    expect(vi.mocked(TokenDiscovery).mock.lastCall?.[0].visible).toBe(false);
  });
  it("defers only an initial native-only price read while discovery coverage is pending", () => {
    const withoutTracked = props();
    withoutTracked.preferences = { records: [], warning: undefined, mutate: vi.fn() };
    markup(withoutTracked);
    expect(vi.mocked(useAssetPrices).mock.lastCall?.[3]).toBe(false);
    markup();
    expect(vi.mocked(useAssetPrices).mock.lastCall?.[3]).toBe(true);
  });
  it("keeps same-Safe settled display values during refresh without making them actionable", () => {
    vi.mocked(useAssetTokenReadState).mockReturnValue({
      results: {},
      displayResults: { [token]: { snapshot } },
      refreshing: true,
    });
    vi.mocked(useAssetPrices).mockReturnValue({ quotes: [], refreshing: true });
    const input = props();
    const renderAside = vi.fn(() => null);
    input.renderAside = renderAside;
    const native = input.nativeAsset;
    if (!native) throw new Error("Missing native fixture");
    input.nativeAsset = { ...native, status: "refreshing" };
    const html = markup(input);
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('data-testid="native-asset-balance">1 ETH');
    expect(html).toContain('data-testid="token-balance">1.2345');
    expect(html).toMatch(/data-testid="send-native-asset"[^>]*disabled/);
    expect(html).toMatch(/data-testid="send-token"[^>]*disabled/);
    expect(renderAside).toHaveBeenCalledWith([snapshot]);
    expect(html).not.toContain("Loading…");
    expect(html).not.toContain("Unavailable");
  });
  it("uses neutral loading geometry before the first scoped observation", () => {
    vi.mocked(useAssetTokenReadState).mockReturnValue({
      results: {},
      displayResults: {},
      refreshing: true,
    });
    const input = props();
    const native = input.nativeAsset;
    if (!native) throw new Error("Missing native fixture");
    input.nativeAsset = {
      currency: native.currency,
      status: "loading",
      onSend: native.onSend,
    };
    const html = markup(input);
    expect(html).toContain("loading-placeholder");
    expect(html).toContain("Loading native balance");
    expect(html).toContain("Loading token balance");
    expect(html).not.toContain("Loading…");
    expect(html).not.toContain("Unavailable");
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
      expect(html).toContain('data-testid="native-asset-balance"');
      expect(html).toContain(status === "loading" ? "Loading native balance" : "Unavailable");
      expect(html).not.toMatch(/data-testid="native-asset-balance">0/);
      expect(html).toMatch(/data-testid="send-native-asset"[^>]*disabled/);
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
    vi.mocked(useAssetTokenReadState).mockReturnValue({
      results: { [token]: { snapshot: { ...snapshot, balance: "0" } } },
      displayResults: { [token]: { snapshot: { ...snapshot, balance: "0" } } },
      refreshing: false,
    });
    expect(markup()).toContain('data-testid="token-balance">0');
    vi.mocked(useAssetTokenReadState).mockReturnValue({
      results: { [token]: { snapshot: { ...snapshot, decimals: null } } },
      displayResults: { [token]: { snapshot: { ...snapshot, decimals: null } } },
      refreshing: false,
    });
    const html = markup();
    expect(html).toContain("Balance or decimals unavailable.");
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

describe("visible holdings discovery context", () => {
  const observed = () => vi.mocked(TokenDiscovery).mock.lastCall?.[0].hasVisibleHoldings;
  it("uses the actually displayed positive current token or native observation without invoking actions", () => {
    const input = props();
    input.nativeAsset = undefined;
    markup(input);
    expect(observed()).toBe(true);
    expect(input.onSend).not.toHaveBeenCalled();
    vi.mocked(useAssetTokenReadState).mockReturnValue({
      results: {},
      displayResults: {},
      refreshing: false,
    });
    markup();
    expect(observed()).toBe(true);
  });
  const uninformativeSnapshots: readonly SafeTokenSnapshot[] = [
    { ...snapshot, balance: "0" },
    { ...snapshot, balance: null },
    { ...snapshot, decimals: null },
    { ...snapshot, chainId: 2 },
    { ...snapshot, safe: token },
    { ...snapshot, token: safe },
  ];
  it.each(uninformativeSnapshots)(
    "preserves the empty-result hint for zero, unusable or other-scope rows: %j",
    (observation) => {
      vi.mocked(useAssetTokenReadState).mockReturnValue({
        results: { [token]: { snapshot: observation } },
        displayResults: { [token]: { snapshot: observation } },
        refreshing: false,
      });
      const input = props();
      input.nativeAsset = undefined;
      markup(input);
      expect(observed()).toBe(false);
    },
  );
  it("does not count retained refresh values or observations outside displayed holdings", () => {
    vi.mocked(useAssetTokenReadState).mockReturnValue({
      results: {},
      displayResults: { [token]: { snapshot } },
      refreshing: true,
    });
    const input = props();
    input.nativeAsset = undefined;
    markup(input);
    expect(observed()).toBe(false);
    input.preferences = { records: [], warning: undefined, mutate: vi.fn() };
    vi.mocked(useAssetTokenReadState).mockReturnValue({
      results: { [token]: { snapshot } },
      displayResults: { [token]: { snapshot } },
      refreshing: false,
    });
    markup(input);
    expect(observed()).toBe(false);
  });
  it("keeps zero or unavailable native-only portfolios informative", () => {
    const input = props();
    input.preferences = { records: [], warning: undefined, mutate: vi.fn() };
    const native = input.nativeAsset;
    if (!native || !native.snapshot) throw new Error("Missing native fixture");
    input.nativeAsset = { ...native, snapshot: { ...native.snapshot, balance: "0" } };
    markup(input);
    expect(observed()).toBe(false);
    input.nativeAsset = { ...native, status: "unavailable" };
    markup(input);
    expect(observed()).toBe(false);
  });
});

describe("asset balance display", () => {
  it.each([
    ["0", 18, "0"],
    ["1", 18, "<0.000001"],
    ["1000000000000", 18, "0.000001"],
    ["1234567890123456789", 18, "1.2345"],
    ["589695323984173189158981", 18, "589,695.323"],
    [
      "123456789012345678901234567890000000000000000000000000000000000000000000000000",
      18,
      "123,456,789,012,345,678,901,234,567,890,000,000,000,000,000,000,000,000,000,000",
    ],
    ["1234500000", 6, "1,234.5"],
    ["999999", 6, "0.999999"],
    ["42", 0, "42"],
  ] as const)(
    "formats %s base units at %s decimals without floating-point loss",
    (units, decimals, expected) => {
      expect(assetBalanceLabel(units, decimals)).toBe(expected);
    },
  );
});
