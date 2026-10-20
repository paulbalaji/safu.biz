import { describe, expect, it, vi } from "vitest";
import { safeTypedData, type ProposalInspectionSnapshot, type SafeStateSnapshot } from "@safu/core";
import { privateKeyToAccount } from "viem/accounts";
import { getAddress, type EIP1193Provider } from "viem";
import { callProposal } from "../src/proposals.js";
import { signOwnerProposal } from "../src/wallet.js";

// Public synthetic key used only by this isolated test wallet.
const owner = privateKeyToAccount(`0x${"11".repeat(32)}`);
const safe: SafeStateSnapshot = {
  chainId: 31337,
  safe: getAddress("0x4444444444444444444444444444444444444444"),
  blockNumber: "123",
  version: "1.5.0",
  nonce: "7",
  owners: [owner.address],
  threshold: 1,
};
const proposal = callProposal(
  safe,
  { to: owner.address, amount: "0", data: "0x" },
  { nativeCurrencySymbol: "ETH", nativeCurrencyDecimals: 18 },
);
const inspection: ProposalInspectionSnapshot = {
  ...safe,
  contractHash: proposal.safeTxHash,
  nonceMatches: true,
};
const wallet = { account: owner.address, chainId: safe.chainId };

function provider() {
  const request = vi.fn();
  const injected: EIP1193Provider = { request, on: vi.fn(), removeListener: vi.fn() };
  return { injected, request };
}

async function approvalProvider() {
  const mocked = provider();
  const raw = await owner.signTypedData(safeTypedData(proposal));
  mocked.request
    .mockResolvedValueOnce("0x7a69")
    .mockResolvedValueOnce([owner.address])
    .mockResolvedValueOnce("0x7a69")
    .mockResolvedValueOnce(raw)
    .mockResolvedValueOnce("0x7a69")
    .mockResolvedValueOnce([owner.address])
    .mockResolvedValueOnce("0x7a69");
  return mocked;
}

describe("wallet approval context", () => {
  it.each(["before prompt", "after prompt"] as const)(
    "refuses a network transition %s without signing fallback",
    async (phase) => {
      const mocked = provider();
      const raw = await owner.signTypedData(safeTypedData(proposal));
      let chainReads = 0;
      mocked.request.mockImplementation(async ({ method }: { method: string }) => {
        if (method === "eth_accounts") return [owner.address];
        if (method === "eth_chainId")
          return ++chainReads === (phase === "before prompt" ? 2 : 4) ? "0x1" : "0x7a69";
        if (method === "eth_signTypedData_v4") return raw;
        throw new Error("Unexpected wallet method");
      });
      const inspect = vi.fn(async () => inspection);
      await expect(
        signOwnerProposal({
          provider: mocked.injected,
          proposal,
          wallet,
          inspect,
          isCurrent: () => true,
        }),
      ).rejects.toThrow(/network changed while checking/);
      expect(inspect).toHaveBeenCalledTimes(phase === "before prompt" ? 1 : 2);
      expect(mocked.request.mock.calls.map(([request]) => request.method)).toEqual(
        phase === "before prompt"
          ? ["eth_chainId", "eth_accounts", "eth_chainId"]
          : [
              "eth_chainId",
              "eth_accounts",
              "eth_chainId",
              "eth_signTypedData_v4",
              "eth_chainId",
              "eth_accounts",
              "eth_chainId",
            ],
      );
    },
  );
  it("does not contact the wallet when inspection is stale", async () => {
    const mocked = provider();
    await expect(
      signOwnerProposal({
        provider: mocked.injected,
        proposal,
        wallet,
        inspect: async () => ({ ...inspection, nonce: "8", nonceMatches: false }),
        isCurrent: () => true,
      }),
    ).rejects.toThrow(/nonce/);
    expect(mocked.request).not.toHaveBeenCalled();
  });
  it("does not contact the wallet after proposal invalidation during inspection", async () => {
    const mocked = provider();
    let current = true;
    await expect(
      signOwnerProposal({
        provider: mocked.injected,
        proposal,
        wallet,
        inspect: async () => {
          current = false;
          return inspection;
        },
        isCurrent: () => current,
      }),
    ).rejects.toThrow(/discarded/);
    expect(mocked.request).not.toHaveBeenCalled();
  });
  it("verifies a real EIP-712 owner signature and rechecks after the wallet prompt", async () => {
    const mocked = await approvalProvider();
    const inspect = vi.fn(async () => inspection);
    const result = await signOwnerProposal({
      provider: mocked.injected,
      proposal,
      wallet,
      inspect,
      isCurrent: () => true,
    });
    expect(result.signature.owner).toBe(owner.address);
    expect(inspect).toHaveBeenCalledTimes(2);
    expect(mocked.request.mock.calls.map(([request]) => request.method)).toEqual([
      "eth_chainId",
      "eth_accounts",
      "eth_chainId",
      "eth_signTypedData_v4",
      "eth_chainId",
      "eth_accounts",
      "eth_chainId",
    ]);
  });
  it("signs a queued proposal and accepts it becoming current during the wallet prompt", async () => {
    const mocked = await approvalProvider();
    const inspect = vi
      .fn(async () => inspection)
      .mockResolvedValueOnce({ ...inspection, nonce: "6", nonceMatches: false })
      .mockResolvedValueOnce(inspection);
    const result = await signOwnerProposal({
      provider: mocked.injected,
      proposal,
      wallet,
      inspect,
      isCurrent: () => true,
    });
    expect(result.signature.owner).toBe(owner.address);
    expect(result.inspection.nonce).toBe("7");
    expect(inspect).toHaveBeenCalledTimes(2);
  });
  it("refuses a native prefixed-hash approval returned from typed signing without another method", async () => {
    const mocked = provider();
    const raw = await owner.signMessage({ message: { raw: proposal.safeTxHash } });
    const native = `0x${raw.slice(2, -2)}${(Number.parseInt(raw.slice(-2), 16) + 4).toString(16)}`;
    mocked.request
      .mockResolvedValueOnce("0x7a69")
      .mockResolvedValueOnce([owner.address])
      .mockResolvedValueOnce("0x7a69")
      .mockResolvedValueOnce(native)
      .mockResolvedValueOnce("0x7a69")
      .mockResolvedValueOnce([owner.address])
      .mockResolvedValueOnce("0x7a69");
    const inspect = vi.fn(async () => inspection);
    await expect(
      signOwnerProposal({
        provider: mocked.injected,
        proposal,
        wallet,
        inspect,
        isCurrent: () => true,
      }),
    ).rejects.toThrow(/EIP-712/);
    expect(inspect).toHaveBeenCalledTimes(2);
    expect(mocked.request.mock.calls.map(([request]) => request.method)).toEqual([
      "eth_chainId",
      "eth_accounts",
      "eth_chainId",
      "eth_signTypedData_v4",
      "eth_chainId",
      "eth_accounts",
      "eth_chainId",
    ]);
  });
  it("discards a completed wallet result after proposal invalidation", async () => {
    const mocked = await approvalProvider();
    const inspect = vi.fn(async () => inspection);
    await expect(
      signOwnerProposal({
        provider: mocked.injected,
        proposal,
        wallet,
        inspect,
        isCurrent: () =>
          !mocked.request.mock.calls.some(([request]) => request.method === "eth_signTypedData_v4"),
      }),
    ).rejects.toThrow(/discarded/);
    expect(inspect).toHaveBeenCalledTimes(1);
    expect(
      mocked.request.mock.calls.filter(([request]) => request.method === "eth_signTypedData_v4"),
    ).toHaveLength(1);
  });
  it("refuses an approval if its owner was removed while the wallet prompt was open", async () => {
    const mocked = await approvalProvider();
    const inspect = vi
      .fn(async () => inspection)
      .mockResolvedValueOnce(inspection)
      .mockResolvedValueOnce({ ...inspection, owners: [safe.safe] });
    await expect(
      signOwnerProposal({
        provider: mocked.injected,
        proposal,
        wallet,
        inspect,
        isCurrent: () => true,
      }),
    ).rejects.toThrow(/current owner/);
  });
  it("discards an otherwise valid signature if the nonce changes during the prompt", async () => {
    const mocked = await approvalProvider();
    const inspect = vi
      .fn(async () => inspection)
      .mockResolvedValueOnce({ ...inspection, nonce: "6", nonceMatches: false })
      .mockResolvedValueOnce({ ...inspection, nonce: "8", nonceMatches: false });
    await expect(
      signOwnerProposal({
        provider: mocked.injected,
        proposal,
        wallet,
        inspect,
        isCurrent: () => true,
      }),
    ).rejects.toThrow(/nonce/);
    expect(
      mocked.request.mock.calls.filter(([request]) => request.method === "eth_signTypedData_v4"),
    ).toHaveLength(1);
  });
});
