import { describe, expect, it } from "vitest";
import {
  createProposal,
  type ProposalInspectionSnapshot,
  type SafeStateSnapshot,
} from "@safu/core";
import { getAddress, zeroAddress } from "viem";
import { MAX_JSON_BYTES } from "../src/api.js";
import {
  assertApprovalInspection,
  assertInspection,
  callProposal,
  safeAddress,
} from "../src/proposals.js";
import { recoverTransactionInput } from "../src/transaction-input.js";
import { assertWallet, walletMessage } from "../src/wallet.js";

const owner = getAddress("0x1234567890123456789012345678901234567890");
const other = getAddress("0x2222222222222222222222222222222222222222");
const safe: SafeStateSnapshot = {
  chainId: 31337,
  safe: getAddress("0x4444444444444444444444444444444444444444"),
  blockNumber: "123",
  version: "1.5.0",
  nonce: "7",
  owners: [owner],
  threshold: 1,
};
const proposal = callProposal(
  safe,
  { to: other, amount: "1.000000000000000001", data: "0x1234" },
  { nativeCurrencySymbol: "ETH", nativeCurrencyDecimals: 18 },
);
const inspection: ProposalInspectionSnapshot = {
  ...safe,
  contractHash: proposal.safeTxHash,
  nonceMatches: true,
};

describe("browser proposal boundaries", () => {
  it("preserves an exact ETH amount and current nonce without decimal rounding", () => {
    expect(proposal.transaction.value).toBe("1000000000000000001");
    expect(proposal.transaction.nonce).toBe("7");
    expect(proposal.transaction.data).toBe("0x1234");
    expect(proposal.transaction.operation).toBe(0);
    expect(proposal.transaction.refundReceiver).toBe(zeroAddress);
  });
  it.each(["0.0000000000000000001", "-1", "1e3", "01", ".1", "Infinity"])(
    "refuses ambiguous or unrepresentable ETH input %s",
    (amount) => {
      expect(() =>
        callProposal(
          safe,
          { to: other, amount, data: "0x" },
          { nativeCurrencySymbol: "ETH", nativeCurrencyDecimals: 18 },
        ),
      ).toThrow(/ETH amount/);
    },
  );
  it.each(["POL", "HYPE", "BNB"])("uses configured native currency %s", (nativeCurrencySymbol) => {
    const currency = { nativeCurrencySymbol, nativeCurrencyDecimals: 18 };
    expect(
      callProposal(safe, { to: other, amount: "0.5", data: "0x" }, currency).transaction.value,
    ).toBe("500000000000000000");
    expect(() => callProposal(safe, { to: other, amount: "-1", data: "0x" }, currency)).toThrow(
      nativeCurrencySymbol,
    );
  });
  it("uses configured precision without silently rounding", () => {
    const currency = { nativeCurrencySymbol: "TEST", nativeCurrencyDecimals: 6 };
    expect(
      callProposal(safe, { to: other, amount: "1.000001", data: "0x" }, currency).transaction.value,
    ).toBe("1000001");
    expect(() =>
      callProposal(safe, { to: other, amount: "1.0000001", data: "0x" }, currency),
    ).toThrow(/6 decimal/);
  });
  it("refuses a mixed-case checksum before normalizing the Safe address", () => {
    const checksummed = getAddress("0x52908400098527886e0f7030069857d2e4169ee7");
    expect(safeAddress(checksummed.toLowerCase())).toBe(checksummed);
    expect(() => safeAddress(checksummed.replace("E", "e"))).toThrow(/checksum/);
  });
  it("imports advanced signed fields intact and rejects any forged hash", async () => {
    const advanced = createProposal({
      chainId: safe.chainId,
      safe: safe.safe,
      transaction: {
        ...proposal.transaction,
        operation: 1,
        safeTxGas: "200",
        baseGas: "300",
        gasPrice: "400",
        gasToken: owner,
        refundReceiver: other,
      },
    });
    expect(
      (
        await recoverTransactionInput(JSON.stringify(advanced), {
          signal: new AbortController().signal,
        })
      ).proposal,
    ).toEqual(advanced);
    await expect(
      recoverTransactionInput(
        JSON.stringify({ ...advanced, transaction: { ...advanced.transaction, baseGas: "301" } }),
        { signal: new AbortController().signal },
      ),
    ).rejects.toThrow(/hash/);
  });
  it("bounds pasted input by UTF-8 bytes", async () => {
    await expect(
      recoverTransactionInput(" ".repeat(MAX_JSON_BYTES + 1), {
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow(/1 MiB/);
    await expect(
      recoverTransactionInput("é".repeat(MAX_JSON_BYTES / 2 + 1), {
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow(/1 MiB/);
  });
  it("refuses wrong Safe/hash/chain and inconsistent or stale nonce inspection", () => {
    for (const changed of [
      { safe: other },
      { chainId: 1 },
      { contractHash: `0x${"00".repeat(32)}` },
      { nonceMatches: false },
      { nonce: "8" },
    ]) {
      expect(() => assertInspection(proposal, { ...inspection, ...changed })).toThrow();
    }
    expect(() => assertInspection(proposal, inspection)).not.toThrow();
  });
  it("permits a queued approval inspection but refuses consumed and mismatched proposals", () => {
    expect(
      assertApprovalInspection(proposal, { ...inspection, nonce: "6", nonceMatches: false }),
    ).toBe("queued");
    expect(assertApprovalInspection(proposal, inspection)).toBe("current");
    expect(assertApprovalInspection(proposal, { ...inspection, nonceMatches: false })).toBe(
      "current",
    );
    expect(() =>
      assertApprovalInspection(proposal, { ...inspection, nonce: "8", nonceMatches: false }),
    ).toThrow(/advanced/);
    expect(() =>
      assertApprovalInspection(proposal, { ...inspection, contractHash: `0x${"00".repeat(32)}` }),
    ).toThrow(/does not match/);
  });
  it("requires the same wallet identity, proposal chain and current ownership", () => {
    const wallet = { account: owner, chainId: safe.chainId };
    expect(() => assertWallet(wallet, wallet, proposal, inspection)).not.toThrow();
    expect(() => assertWallet(wallet, { ...wallet, account: other }, proposal, inspection)).toThrow(
      /changed/,
    );
    expect(() => assertWallet(wallet, { ...wallet, chainId: 1 }, proposal, inspection)).toThrow(
      /changed/,
    );
    expect(() =>
      assertWallet({ ...wallet, chainId: 1 }, { ...wallet, chainId: 1 }, proposal, inspection),
    ).toThrow(/Switch/);
    expect(() =>
      assertWallet(wallet, wallet, proposal, { ...inspection, owners: [other] }),
    ).toThrow(/current owner/);
  });
  it("reports user rejection without suggesting or selecting another signing method", () => {
    expect(walletMessage({ cause: { code: 4001 } }, "sign")).toBe(
      "Signing was declined. No approval was saved.",
    );
    expect(walletMessage(new Error("sensitive provider detail"), "sign")).not.toContain(
      "sensitive",
    );
  });
});
