import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { WalletLogo } from "./WalletLogo.js";

describe("curated wallet artwork", () => {
  it.each([
    ["io.rabby", "rabby"],
    ["app.keplr", "keplr"],
    ["com.okex.wallet", "okx"],
    ["app.phantom", "phantom"],
    ["io.metamask", "metamask"],
    ["com.coinbase.wallet", "coinbase"],
  ])("renders local artwork for the exact announced %s name", (rdns, asset) => {
    const html = renderToStaticMarkup(<WalletLogo kind="announced" rdns={rdns} />);
    expect(html).toContain(`src="/wallets/${asset}.svg"`);
    expect(html).toContain('alt=""');
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain("<svg");
  });

  it.each([
    undefined,
    "unknown.wallet",
    "io.rabby.attacker.example",
    "https://attacker.example/logo.svg",
    "data:image/svg+xml,<svg onload='alert(1)'/>",
    "__proto__",
    "toString",
  ])("uses the generic vector for unrecognised metadata (%s)", (rdns) => {
    const html = renderToStaticMarkup(<WalletLogo kind="announced" rdns={rdns} />);
    expect(html).toContain("<svg");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("attacker");
    expect(html).not.toContain("onload");
  });

  it("keeps the legacy provider generic even if passed a recognised name", () => {
    const html = renderToStaticMarkup(<WalletLogo kind="legacy" rdns="io.rabby" />);
    expect(html).toContain("<svg");
    expect(html).not.toContain("<img");
  });
});
