import { describe, expect, it } from "vitest";
import { createProposal, createTokenTransferProposal, type SafeStateSnapshot } from "@safu/core";
import { getAddress, zeroAddress, type Address, type Hex } from "viem";
import { callProposal } from "../src/proposals.js";
import {
  assertSendAgainCall,
  classifySendAgain,
  prepareSendAgain,
  type SendAgainCandidate,
} from "../src/send-again.js";

const safe = getAddress("0x1111111111111111111111111111111111111111");
const recipient = getAddress("0x2222222222222222222222222222222222222222");
const token = getAddress("0x3333333333333333333333333333333333333333");
const currency = { chainId: 31337, nativeCurrencySymbol: "ETH", nativeCurrencyDecimals: 18 };
const state: SafeStateSnapshot = {
  chainId: 31337,
  safe,
  version: "1.5.0",
  blockNumber: "44",
  nonce: "19",
  owners: [recipient],
  threshold: 1,
};

function literalTransfer(to: Address, amount: bigint): Hex {
  return `0xa9059cbb${to.slice(2).toLowerCase().padStart(64, "0")}${amount.toString(16).padStart(64, "0")}`;
}
function proposal(input: { to?: Address; value?: string; data?: Hex; operation?: 0 | 1 }) {
  return createProposal({
    chainId: state.chainId,
    safe,
    transaction: {
      to: input.to ?? token,
      value: input.value ?? "0",
      data: input.data ?? "0x",
      operation: input.operation ?? 0,
      safeTxGas: "7",
      baseGas: "8",
      gasPrice: "9",
      gasToken: recipient,
      refundReceiver: recipient,
      nonce: "3",
    },
  });
}
function snapshot(decimals: number) {
  return {
    chainId: state.chainId,
    safe,
    token,
    blockNumber: "43",
    blockHash: `0x${"ab".repeat(32)}` as Hex,
    balance: ((1n << 256n) - 1n).toString(),
    decimals,
    symbol: "UNIT",
  };
}
function required<T>(value: T | undefined): T {
  expect(value).toBeDefined();
  if (value === undefined) throw new Error("Expected test fixture value");
  return value;
}

describe("History Send again", () => {
  it("classifies copied canonical native fields and ignores historical nonce and refund fields", () => {
    const source = proposal({ to: recipient, value: "1000000000000000001" });
    const candidate = classifySendAgain(source);
    expect(candidate).toEqual({
      kind: "native",
      chainId: 31337,
      safe,
      sourceHash: source.safeTxHash,
      recipient,
      value: "1000000000000000001",
    });
    expect(Object.isFrozen(candidate)).toBe(true);
    const prefill = required(prepareSendAgain(required(candidate), currency, []));
    expect(prefill?.draft.amount).toBe("1.000000000000000001");
    const fresh = callProposal(state, prefill.draft, currency);
    expect(assertSendAgainCall(prefill, fresh).transaction.nonce).toBe(state.nonce);
    expect(fresh.transaction.safeTxGas).toBe("0");
    expect(fresh.transaction.gasToken).toBe(zeroAddress);
  });

  it.each([0, 1, 6, 18, 36])(
    "roundtrips the full uint256 transfer integer at %i observed decimals",
    (decimals) => {
      const amount = (1n << 256n) - 1n;
      const data = literalTransfer(recipient, amount);
      const source = proposal({ data });
      const candidate = classifySendAgain(source);
      expect(candidate).toEqual({
        kind: "token-shaped",
        chainId: 31337,
        safe,
        sourceHash: source.safeTxHash,
        token,
        recipient,
        baseUnits: amount.toString(),
        data,
      });
      const prefill = required(
        prepareSendAgain(required(candidate), currency, [snapshot(decimals)]),
      );
      const prefillToken = required(prefill.token);
      const fresh = createTokenTransferProposal({
        safe: state,
        token: prefillToken,
        recipient: prefill.draft.to,
        amount: prefill.draft.amount,
      });
      expect(fresh.transaction.data).toBe(data);
      expect(assertSendAgainCall(prefill, fresh)).toEqual(fresh);
    },
  );

  it("copies immutable scalars instead of retaining mutable source or snapshot objects", () => {
    const source = structuredClone(proposal({ data: literalTransfer(recipient, 1234567n) }));
    const candidate = classifySendAgain(source) as Extract<
      SendAgainCandidate,
      { kind: "token-shaped" }
    >;
    const metadata = snapshot(6);
    const prefill = prepareSendAgain(candidate, currency, [metadata]);
    source.transaction.data = "0x";
    metadata.decimals = 18;
    expect(candidate.data).toBe(literalTransfer(recipient, 1234567n));
    expect(prefill?.draft.amount).toBe("1.234567");
    expect(prefill?.token?.decimals).toBe(6);
  });

  it.each([
    proposal({ to: recipient, value: "0" }),
    proposal({ to: safe, value: "1" }),
    proposal({ to: zeroAddress, value: "1" }),
    proposal({ to: zeroAddress, data: literalTransfer(recipient, 1n) }),
    proposal({ to: recipient, value: "1", operation: 1 }),
    proposal({ value: "1", data: literalTransfer(recipient, 1n) }),
    proposal({ data: literalTransfer(zeroAddress, 1n) }),
    proposal({ data: literalTransfer(safe, 1n) }),
    proposal({ data: literalTransfer(recipient, 0n) }),
    proposal({ data: `${literalTransfer(recipient, 1n)}00` }),
    proposal({ data: "0x095ea7b3" }),
  ])("refuses ineligible, malformed, or ambiguous call shape %#", (source) => {
    expect(classifySendAgain(source)).toBeUndefined();
  });

  it("requires one complete latest available observed token snapshot in the same scope", () => {
    const candidate = required(
      classifySendAgain(proposal({ data: literalTransfer(recipient, 1234567n) })),
    );
    const matching = snapshot(6);
    for (const snapshots of [
      [],
      [matching, matching],
      [{ ...matching, safe: recipient }],
      [{ ...matching, token: recipient }],
      [{ ...matching, balance: null }],
      [{ ...matching, decimals: null }],
      Array.from({ length: 33 }, () => matching),
    ])
      expect(prepareSendAgain(candidate, currency, snapshots)).toBeUndefined();
    expect(prepareSendAgain(candidate, currency, [matching])?.draft.amount).toBe("1.234567");
    expect(prepareSendAgain(candidate, { ...currency, chainId: 1 }, [matching])).toBeUndefined();
  });

  it("fails closed if the newly constructed call changes any bound field or fee field", () => {
    const candidate = required(classifySendAgain(proposal({ to: recipient, value: "1" })));
    const prefill = required(prepareSendAgain(candidate, currency, []));
    const valid = callProposal(state, prefill.draft, currency);
    expect(() => assertSendAgainCall(prefill, proposal({ to: token, value: "1" }))).toThrow(
      /no longer matches/,
    );
    expect(() => assertSendAgainCall(prefill, valid)).not.toThrow();
  });
});
