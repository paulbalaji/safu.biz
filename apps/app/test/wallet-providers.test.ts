import { describe, expect, it, vi } from "vitest";
import type { EIP1193Provider } from "viem";
import {
  discoverWallets,
  listenToWallet,
  preservesImportOwner,
  MAX_INSTALLED_WALLETS,
  type WalletDiscoverySnapshot,
} from "../src/wallet-providers.js";

const uuid = (index: number) => `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;
function wallet() {
  const request = vi.fn();
  const on = vi.fn();
  const remove = vi.fn();
  const provider: EIP1193Provider = { request, on, removeListener: remove };
  return { provider, request, on, remove };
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

  it("snapshots an announcement provider accessor exactly once before retaining the validated object", () => {
    const test = setup();
    const a = wallet();
    let reads = 0;
    const detail = {
      info: info(1),
      get provider() {
        reads++;
        return reads === 1 ? a.provider : null;
      },
    };
    test.target.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail }));
    expect(reads).toBe(1);
    expect(test.snapshot().wallets[0]?.provider).toBe(a.provider);
  });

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

describe("injected wallet event hooks", () => {
  it("reads each hook once, binds its original receiver and detaches the exact callbacks", () => {
    const mocked = wallet();
    const changed = vi.fn();
    const disconnected = vi.fn();
    const failed = vi.fn();
    const getOn = vi.fn(() => mocked.on);
    const getRemove = vi.fn(() => mocked.remove);
    Object.defineProperty(mocked.provider, "on", { get: getOn });
    Object.defineProperty(mocked.provider, "removeListener", { get: getRemove });
    const stop = listenToWallet(mocked.provider, changed, disconnected, failed);
    expect(mocked.on.mock.calls.map(([event]) => event)).toEqual([
      "accountsChanged",
      "chainChanged",
      "disconnect",
    ]);
    expect(mocked.on.mock.contexts).toEqual([mocked.provider, mocked.provider, mocked.provider]);
    const accountListener: unknown = mocked.on.mock.calls[0]?.[1];
    const disconnectListener: unknown = mocked.on.mock.calls[2]?.[1];
    const chainListener: unknown = mocked.on.mock.calls[1]?.[1];
    expect(typeof accountListener).toBe("function");
    expect(typeof disconnectListener).toBe("function");
    if (typeof accountListener === "function") accountListener();
    if (typeof disconnectListener === "function") disconnectListener();
    expect(changed).toHaveBeenCalledExactlyOnceWith("accountsChanged", undefined);
    if (typeof chainListener === "function") chainListener("0x1");
    expect(changed).toHaveBeenLastCalledWith("chainChanged", "0x1");
    expect(disconnected).toHaveBeenCalledOnce();
    stop();
    stop();
    expect(mocked.remove.mock.calls).toEqual(mocked.on.mock.calls);
    expect(mocked.remove.mock.contexts).toEqual([
      mocked.provider,
      mocked.provider,
      mocked.provider,
    ]);
    expect(getOn).toHaveBeenCalledOnce();
    expect(getRemove).toHaveBeenCalledOnce();
    if (typeof accountListener === "function") accountListener();
    expect(changed).toHaveBeenCalledTimes(2);
    expect(failed).not.toHaveBeenCalled();
  });

  it.each(["on", "removeListener"] as const)(
    "reports a throwing %s getter without letting it escape",
    (hook) => {
      const mocked = wallet();
      const failed = vi.fn();
      Object.defineProperty(mocked.provider, hook, {
        get() {
          throw new Error("private hook failure");
        },
      });
      const stop = listenToWallet(mocked.provider, vi.fn(), vi.fn(), failed);
      expect(failed).toHaveBeenCalledExactlyOnceWith();
      expect(mocked.on).not.toHaveBeenCalled();
      stop();
      expect(failed).toHaveBeenCalledOnce();
    },
  );

  it("cleans a partially registered throwing setup and leaves even retained callbacks inert", () => {
    const mocked = wallet();
    const changed = vi.fn();
    const failed = vi.fn();
    mocked.on
      .mockImplementationOnce(() => undefined)
      .mockImplementationOnce(() => {
        throw new Error("registration failed after side effect");
      });
    const stop = listenToWallet(mocked.provider, changed, vi.fn(), failed);
    expect(mocked.remove.mock.calls).toEqual(mocked.on.mock.calls);
    expect(mocked.on).toHaveBeenCalledTimes(2);
    expect(failed).toHaveBeenCalledOnce();
    const listener: unknown = mocked.on.mock.calls[0]?.[1];
    if (typeof listener === "function") listener();
    expect(changed).not.toHaveBeenCalled();
    stop();
    expect(mocked.remove).toHaveBeenCalledTimes(2);
  });

  it("continues all cleanup attempts after a throw and deactivates callbacks before cleanup runs", () => {
    const mocked = wallet();
    const changed = vi.fn();
    const failed = vi.fn();
    const stop = listenToWallet(mocked.provider, changed, vi.fn(), failed);
    const listener: unknown = mocked.on.mock.calls[0]?.[1];
    mocked.remove.mockImplementationOnce(() => {
      if (typeof listener === "function") listener();
      throw new Error("cleanup failed");
    });
    expect(() => stop()).not.toThrow();
    expect(mocked.remove).toHaveBeenCalledTimes(3);
    expect(changed).not.toHaveBeenCalled();
    expect(failed).toHaveBeenCalledOnce();
    if (typeof listener === "function") listener();
    expect(changed).not.toHaveBeenCalled();
  });

  it("does not invent notifications, provider requests or fallback for a wallet without paired hooks", () => {
    const mocked = wallet();
    const failed = vi.fn();
    Object.defineProperty(mocked.provider, "on", { value: undefined });
    const stop = listenToWallet(mocked.provider, vi.fn(), vi.fn(), failed);
    stop();
    expect(mocked.request).not.toHaveBeenCalled();
    expect(mocked.remove).not.toHaveBeenCalled();
    expect(failed).not.toHaveBeenCalled();
  });
});

describe("discovery-only wallet notification context", () => {
  const owner = "0x52908400098527886E0F7030069857D2E4169EE7";
  const other = "0x1111111111111111111111111111111111111111";
  it("preserves a normalized unchanged first account without mutating its payload", () => {
    const payload = [owner.toLowerCase(), other];
    expect(preservesImportOwner("accountsChanged", payload, owner)).toBe(true);
    expect(payload).toEqual([owner.toLowerCase(), other]);
    expect(preservesImportOwner("accountsChanged", [other, owner], owner)).toBe(false);
  });
  it.each([
    undefined,
    null,
    [],
    "0x1",
    {},
    [other],
    [owner, 1],
    [owner, "bad"],
    ["0x52908400098527886e0F7030069857D2E4169EE7"],
    Array.from({ length: 257 }, () => owner),
  ])("drops empty, changed, malformed or excessive account notification %j", (payload) => {
    expect(preservesImportOwner("accountsChanged", payload, owner)).toBe(false);
  });
  it("checks the whole bounded account array, including its final neighbor", () => {
    const full = Array.from({ length: 256 }, () => owner);
    expect(preservesImportOwner("accountsChanged", full, owner)).toBe(true);
    full[255] = "malformed";
    expect(preservesImportOwner("accountsChanged", full, owner)).toBe(false);
  });
  it("refuses a throwing account payload so transaction invalidation can still run", () => {
    const payload = [owner];
    Object.defineProperty(payload, "0", {
      get() {
        throw new Error("Untrusted event data");
      },
    });
    expect(preservesImportOwner("accountsChanged", payload, owner)).toBe(false);
  });
  it("refuses excessive event shapes before walking elements or matching their text", () => {
    const payload = Array.from({ length: 257 }, () => owner);
    const read = vi.fn(() => owner);
    Object.defineProperty(payload, "0", { get: read });
    expect(preservesImportOwner("accountsChanged", payload, owner)).toBe(false);
    expect(read).not.toHaveBeenCalled();
    const oversized = `0x${"1".repeat(1_000_000)}`;
    const match = vi.spyOn(RegExp.prototype, "test");
    try {
      expect(preservesImportOwner("chainChanged", oversized, owner)).toBe(false);
      expect(match.mock.calls.some(([value]) => value === oversized)).toBe(false);
    } finally {
      match.mockRestore();
    }
  });
  it.each(["0x1", "0x7a69", "0x1fffffffffffff", "0x" + "0".repeat(63) + "1"])(
    "preserves only import context for a well-formed chain notification %s",
    (payload) => {
      expect(preservesImportOwner("chainChanged", payload, owner)).toBe(true);
    },
  );
  it.each([
    undefined,
    null,
    1,
    [],
    {},
    "",
    "1",
    "0x",
    "0x0",
    "0x-1",
    "0x20000000000000",
    "0x" + "1".repeat(65),
    "0x1\n",
  ])("drops malformed/out-of-range chain notification %j without throwing", (payload) => {
    expect(preservesImportOwner("chainChanged", payload, owner)).toBe(false);
  });
});
