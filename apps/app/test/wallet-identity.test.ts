import { describe, expect, it, vi } from "vitest";
import { getAddress, type EIP1193Provider } from "viem";
import { z } from "zod";
import { walletIdentity, walletMessage } from "../src/wallet.js";

const accountA = getAddress("0x1111111111111111111111111111111111111111");
const accountB = getAddress("0x2222222222222222222222222222222222222222");
function deferred<T>() {
  let release: ((value: T) => void) | undefined;
  const promise = new Promise<T>((resolve) => {
    release = resolve;
  });
  return {
    promise,
    resolve(value: T) {
      if (!release) throw new Error("Missing resolver");
      release(value);
    },
  };
}
function fixture(reply: (method: string) => Promise<unknown>) {
  const methods: string[] = [];
  const request = vi.fn();
  request.mockImplementation(async (input: unknown): Promise<unknown> => {
    const { method } = z.object({ method: z.string() }).parse(input);
    methods.push(method);
    return reply(method);
  });
  const provider: EIP1193Provider = { request, on: vi.fn(), removeListener: vi.fn() };
  return { provider, methods };
}

describe("wallet identity chain fence", () => {
  it("serializes three reads and compares parsed chain IDs", async () => {
    const first = deferred<string>();
    const accounts = deferred<string[]>();
    let chains = 0;
    const f = fixture(async (method) => {
      if (method === "eth_accounts") return accounts.promise;
      if (method === "eth_chainId") return ++chains === 1 ? first.promise : "0x07A69";
      throw new Error("Unexpected method");
    });
    const result = walletIdentity(f.provider);
    expect(f.methods).toEqual(["eth_chainId"]);
    first.resolve("0x7a69");
    await vi.waitFor(() => expect(f.methods).toEqual(["eth_chainId", "eth_accounts"]));
    accounts.resolve([accountA]);
    await expect(result).resolves.toEqual({ account: accountA, chainId: 31337 });
    expect(f.methods).toEqual(["eth_chainId", "eth_accounts", "eth_chainId"]);
  });

  it("refuses the old-account/new-chain composite during a held account read", async () => {
    let state = { account: accountA, chain: "0x1" };
    const observed = [{ ...state }];
    const accounts = deferred<string[]>();
    const entered = deferred<string>();
    const f = fixture(async (method) => {
      if (method === "eth_chainId") return state.chain;
      if (method === "eth_accounts") {
        entered.resolve(state.account);
        return accounts.promise;
      }
      throw new Error("Unexpected method");
    });
    const result = expect(walletIdentity(f.provider)).rejects.toThrow(
      "The wallet network changed while checking its identity.",
    );
    const captured = await entered.promise;
    state = { account: accountB, chain: "0x7a69" };
    observed.push({ ...state });
    accounts.resolve([captured]);
    await result;
    expect(observed).toEqual([
      { account: accountA, chain: "0x1" },
      { account: accountB, chain: "0x7a69" },
    ]);
    expect(f.methods).toEqual(["eth_chainId", "eth_accounts", "eth_chainId"]);
  });

  it("refuses a transition before a held final chain response", async () => {
    const closing = deferred<string>();
    let chains = 0;
    const f = fixture(async (method) => {
      if (method === "eth_accounts") return [accountA];
      return ++chains === 1 ? "0x1" : closing.promise;
    });
    const result = expect(walletIdentity(f.provider)).rejects.toThrow(/network changed/);
    await vi.waitFor(() => expect(f.methods).toHaveLength(3));
    closing.resolve("0x7a69");
    await result;
    expect(f.methods).toHaveLength(3);
  });

  it.each(["first", "last"] as const)(
    "refuses an invalid %s chain without retry",
    async (phase) => {
      let chains = 0;
      const f = fixture(async (method) => {
        if (method === "eth_accounts") return [accountA];
        chains++;
        return chains === (phase === "first" ? 1 : 2) ? "0x20000000000000" : "0x1";
      });
      await expect(walletIdentity(f.provider)).rejects.toThrow(/invalid account or network/);
      expect(f.methods).toHaveLength(phase === "first" ? 1 : 3);
    },
  );

  it.each([
    { label: "disconnected", accounts: [], message: /disconnected/ },
    { label: "invalid address", accounts: ["bad address"], message: /invalid account/ },
    { label: "too many accounts", accounts: Array.from({ length: 257 }, () => accountA) },
    { label: "malformed accounts", accounts: accountA },
  ])("refuses $label before a closing chain read", async ({ accounts, message }) => {
    const f = fixture(async (method) => (method === "eth_chainId" ? "0x1" : accounts));
    const result = walletIdentity(f.provider);
    if (message) await expect(result).rejects.toThrow(message);
    else await expect(result).rejects.toThrow();
    expect(f.methods).toEqual(["eth_chainId", "eth_accounts"]);
  });

  it.each([1, 2, 3])(
    "does not retry a rejected read %s or expose its raw error",
    async (failAt) => {
      let reads = 0;
      const f = fixture(async (method) => {
        if (++reads === failAt) throw new Error("private-provider-detail");
        return method === "eth_chainId" ? "0x1" : [accountA];
      });
      const failure = await walletIdentity(f.provider).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(Error);
      expect(walletMessage(failure, "connect")).not.toContain("private-provider-detail");
      expect(walletMessage(failure, "sign")).not.toContain("private-provider-detail");
      expect(f.methods).toHaveLength(failAt);
    },
  );

  it("samples a changed account on a stable chain without claiming an account lock", async () => {
    const f = fixture(async (method) => (method === "eth_chainId" ? "0x1" : [accountB]));
    await expect(walletIdentity(f.provider)).resolves.toEqual({ account: accountB, chainId: 1 });
    expect(f.methods).toHaveLength(3);
  });

  it("documents that an ABA chain transition is not an atomic snapshot", async () => {
    let state = { account: accountA, chain: "0x1" };
    const observed = [{ ...state }];
    const f = fixture(async (method) => {
      if (method === "eth_chainId") return state.chain;
      state = { account: accountB, chain: "0x7a69" };
      observed.push({ ...state });
      const captured = state.account;
      state = { account: accountA, chain: "0x1" };
      observed.push({ ...state });
      return [captured];
    });
    const identity = await walletIdentity(f.provider);
    expect(identity).toEqual({ account: accountB, chainId: 1 });
    expect(
      observed.some(
        (entry) =>
          entry.account === identity.account && Number(BigInt(entry.chain)) === identity.chainId,
      ),
    ).toBe(false);
    expect(f.methods).toHaveLength(3);
  });
});
