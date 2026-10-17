import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { getAddress } from "viem";
import { SafePicker, type SafePickerProps } from "../src/components/SafePicker.js";
import { upsertSavedSafe, type SavedSafe } from "../src/saved-safes.js";
const address = getAddress("0x1111111111111111111111111111111111111111");
const other = getAddress("0x2222222222222222222222222222222222222222");
const safes = upsertSavedSafe(
  upsertSavedSafe([], { chainId: 1, safe: address, name: "Treasury" }),
  { chainId: 8453, safe: address, name: "Treasury" },
);
function render(changes: Partial<SafePickerProps> = {}) {
  const action = () => {
    throw new Error("Rendering must not select, query or connect");
  };
  return renderToStaticMarkup(
    <SafePicker
      safes={safes}
      chains={[
        { chainId: 1, name: "Ethereum", nativeCurrencySymbol: "ETH", nativeCurrencyDecimals: 18 },
        { chainId: 8453, name: "Base", nativeCurrencySymbol: "ETH", nativeCurrencyDecimals: 18 },
      ]}
      currentChainId={1}
      currentSafe={address}
      onClose={action}
      onSelect={action}
      onConfirm={action}
      {...changes}
    />,
  );
}
function row(markup: string, saved: SavedSafe) {
  const found = new RegExp(`<button[^>]*data-safe-id="${saved.id}"[^>]*>[\\s\\S]*?</button>`).exec(
    markup,
  )?.[0];
  if (!found) throw new Error("Missing saved account row");
  return found;
}
describe("saved Safe picker", () => {
  it("disambiguates the same name/address on two networks and marks identity using both fields", () => {
    const markup = render();
    const first = safes[0];
    const second = safes[1];
    if (!first || !second) throw new Error("Missing fixture Safe");
    expect(row(markup, first)).toContain("Ethereum");
    expect(row(markup, second)).toContain("Base");
    expect(row(markup, first)).toContain('aria-current="true"');
    expect(row(markup, second)).not.toContain('aria-current="true"');
    expect(markup.match(/0x1111…1111/g)).toHaveLength(2);
    expect(markup).toContain('popover="auto" role="dialog"');
    expect(markup).not.toContain('aria-modal="true"');
    expect(markup).not.toMatch(/owner|quorum|balance|pending transaction/i);
  });
  it("uses the supplied current route even when it is not a saved bookmark", () => {
    expect(render({ currentSafe: other })).not.toContain('aria-current="true"');
    expect(render({ currentChainId: 42161 })).not.toContain('aria-current="true"');
  });
  it("labels a bounded local search without changing the initial selection or dialog focus", () => {
    const markup = render();
    expect(markup).toContain('<label for="safe-picker-search">Search saved Safes</label>');
    expect(markup).toContain('placeholder="Name, network or address"');
    expect(markup).toContain('type="search"');
    expect(markup).toContain('maxLength="128"');
    expect(markup).toContain('value=""');
    expect(markup).not.toContain('data-testid="clear-safe-picker-search"');
    expect(markup.match(/data-testid="safe-picker-option"/g)).toHaveLength(2);
    expect(markup.match(/autofocus=""/g)).toHaveLength(1);
  });
  it("renders current bookmark names, escapes printable markup and labels unsupported networks", () => {
    const bookmarks = upsertSavedSafe([], {
      chainId: 31338,
      safe: address,
      name: "<img src=x onerror=alert(1)>",
    });
    const markup = render({ safes: bookmarks });
    expect(markup).toContain("Chain 31338");
    expect(markup).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(markup).not.toContain("<img");
  });
  it("keeps an undownloaded collection confirmation inline with explicit stay/switch actions", () => {
    const markup = render({ pendingId: safes[1]?.id });
    expect(markup).toContain('data-testid="safe-picker-confirm"');
    expect(markup).toContain('data-testid="stay-on-safe"');
    expect(markup).toContain('data-testid="switch-safe"');
    expect(markup).toContain("clears the approvals collected here");
    expect(markup).toContain("Base");
    expect(markup).toContain(address);
    expect(markup).not.toContain("Ethereum");
    expect(markup).not.toContain('data-testid="safe-picker-option"');
    expect(markup).not.toContain('data-testid="safe-picker-search"');
  });
  it("does not keep a stale deleted confirmation target or invent a saved-account list", () => {
    const markup = render({
      safes: [],
      pendingId: safes[0]?.id,
      warning: "That Safe was removed from this browser. Choose another account.",
    });
    expect(markup).not.toContain('data-testid="switch-safe"');
    expect(markup).toContain("No saved Safes");
    expect(markup).toContain('role="status"');
  });
  it("renders all32 bounded bookmarks without fetching or selecting any of them", () => {
    const fetcher = vi.spyOn(globalThis, "fetch");
    try {
      const bookmarks = Array.from({ length: 32 }, (_, position) => ({
        chainId: position + 1,
        safe: address,
        name: `Account ${position}`,
        id: `${position + 1}:${address}`,
      }));
      const markup = render({ safes: bookmarks });
      expect(markup.match(/data-testid="safe-picker-option"/g)).toHaveLength(32);
      expect(markup).toContain('aria-label="Saved Safe accounts" tabindex="0"');
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      fetcher.mockRestore();
    }
  });
});
