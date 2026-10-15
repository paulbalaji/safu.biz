import { describe, expect, it, vi } from "vitest";
import type { EIP1193Provider } from "viem";
import {
  discoverWallets,
  MAX_INSTALLED_WALLETS,
  type WalletDiscoverySnapshot,
} from "../src/wallet-providers.js";

const uuid = (index: number) => `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;
function wallet() {
  const request = vi.fn();
  const provider: EIP1193Provider = { request, on: vi.fn(), removeListener: vi.fn() };
  return { provider, request };
}
function setup(legacy?: unknown) {
  const target = new EventTarget();
  let snapshot: WalletDiscoverySnapshot = { wallets: [] };
  const discovery = discoverWallets(
    target,
    () => legacy,
    (next) => {
      snapshot = next;
    },
  );
  function announce(provider: unknown, info: unknown) {
    target.dispatchEvent(
      new CustomEvent("eip6963:announceProvider", { detail: { provider, info } }),
    );
  }
  return { target, discovery, announce, snapshot: () => snapshot };
}
const info = (index: number, name = `Wallet ${index}`) => ({
  uuid: uuid(index),
  name,
  rdns: "org.example.wallet",
  icon: "https://untrusted.example/icon.svg",
});

describe("installed wallet discovery", () => {
  it("discovers without permissions, keeps distinct announced providers and labels conflicting legacy separately", () => {
    const a = wallet();
    const b = wallet();
    const legacy = wallet();
    const test = setup(legacy.provider);
    test.target.addEventListener("eip6963:requestProvider", () => {
      test.announce(a.provider, info(1));
      test.announce(b.provider, info(2));
    });
    test.discovery.request();
    expect(test.snapshot().wallets.map((entry) => [entry.name, entry.provider])).toEqual([
      ["Wallet 1", a.provider],
      ["Wallet 2", b.provider],
      ["Legacy browser wallet", legacy.provider],
    ]);
    for (const entry of [a, b, legacy]) expect(entry.request).not.toHaveBeenCalled();
    expect(test.snapshot().wallets[2]?.kind).toBe("legacy");
  });

  it("deduplicates the same provider, upgrades a late legacy announcement without changing its identity, and never overwrites a conflicting UUID", () => {
    const a = wallet();
    const other = wallet();
    const test = setup(a.provider);
    test.discovery.request();
    const first = test.snapshot().wallets[0];
    test.announce(a.provider, info(1, "Announced A"));
    for (let index = 1; index <= 40; index++) test.announce(a.provider, info(index));
    test.announce(other.provider, info(1, "Impersonator"));
    expect(test.snapshot().wallets).toHaveLength(1);
    expect(test.snapshot().wallets[0]).toMatchObject({
      id: first?.id,
      provider: a.provider,
      name: "Announced A",
      kind: "announced",
    });
    expect(test.snapshot().warning).toMatch(/Conflicting/);
    expect(a.request).not.toHaveBeenCalled();
    expect(other.request).not.toHaveBeenCalled();
  });

  it("bounds unique provider growth and repeated refreshes while retaining the first identities", () => {
    const test = setup();
    const providers = Array.from({ length: 48 }, wallet);
    test.target.addEventListener("eip6963:requestProvider", () => {
      providers.forEach(({ provider }, index) => test.announce(provider, info(index)));
    });
    test.discovery.request();
    const first = test.snapshot().wallets;
    for (let count = 0; count < 4; count++) test.discovery.request();
    expect(test.snapshot().wallets).toEqual(first);
    expect(first).toHaveLength(MAX_INSTALLED_WALLETS);
    expect(new Set(first.map((entry) => entry.id)).size).toBe(MAX_INSTALLED_WALLETS);
    expect(test.snapshot().warning).toMatch(/first 16/);
    for (const provider of providers) expect(provider.request).not.toHaveBeenCalled();
  });

  it("does not access remote, SVG, oversized, or throwing icon metadata", () => {
    const test = setup();
    const a = wallet();
    const icon = vi.fn(() => {
      throw new Error("must not read icon");
    });
    const metadata = {
      ...info(1),
      get icon() {
        return icon();
      },
    };
    test.announce(a.provider, metadata);
    expect(icon).not.toHaveBeenCalled();
    expect(test.snapshot().wallets[0]?.name).toBe("Wallet 1");
    expect(test.snapshot().wallets[0]).not.toHaveProperty("icon");
    expect(test.snapshot().warning).toBeUndefined();
  });

  it.each([
    null,
    {},
    { ...info(1), uuid: "invalid" },
    { ...info(1), name: "x".repeat(81) },
    { ...info(1), rdns: "x".repeat(256) },
    { ...info(1), name: "\u202eevil" },
    { ...info(1), name: "\u0000name" },
    { ...info(1), name: "   " },
  ])(
    "refuses malformed or misleading text metadata without changing discovered identities (%j)",
    (metadata) => {
      const test = setup();
      const a = wallet();
      test.announce(a.provider, metadata);
      expect(test.snapshot().wallets).toEqual([]);
      expect(test.snapshot().warning).toMatch(/could not be displayed/);
    },
  );

  it("handles throwing external objects and unavailable legacy access without crashing", () => {
    const test = setup();
    test.announce(
      {
        get request() {
          throw new Error("private injected failure");
        },
      },
      info(1),
    );
    expect(test.snapshot()).toEqual({
      wallets: [],
      warning: expect.stringMatching(/could not be displayed/),
    });
    const discovery = discoverWallets(
      new EventTarget(),
      () => {
        throw new Error("secret");
      },
      (next) => {
        expect(next.warning).toMatch(/legacy browser wallet is unavailable/);
        expect(next.warning).not.toMatch(/secret/);
      },
    );
    discovery.request();
  });

  it("releases the announcement listener on stop and never requests or adds providers afterward", () => {
    const test = setup();
    const a = wallet();
    const request = vi.fn();
    test.target.addEventListener("eip6963:requestProvider", request);
    test.discovery.stop();
    test.discovery.stop();
    test.discovery.request();
    test.announce(a.provider, info(1));
    expect(request).not.toHaveBeenCalled();
    expect(test.snapshot().wallets).toEqual([]);
  });
});
