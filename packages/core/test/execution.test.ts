import { describe, expect, it } from "vitest";
import {
  concatHex,
  encodeAbiParameters,
  numberToHex,
  toEventSelector,
  zeroAddress,
  type Hex,
} from "viem";
import {
  assertSafeExecutionReceipt,
  createProposal,
  SUPPORTED_SAFE_VERSIONS,
  type SafeExecutionReceipt,
  type SafeVersion,
} from "../src/index.js";

const safe = "0x4444444444444444444444444444444444444444";
const transactionHash: Hex = `0x${"11".repeat(32)}`;
const proposal = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    to: zeroAddress,
    value: "0",
    data: "0x",
    operation: 0,
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
    nonce: "7",
  },
});
type EvidenceLog = SafeExecutionReceipt["logs"][number];

// Layouts are constructed directly from the pinned release event declarations,
// rather than encoded using the implementation's selected ABI.
function log(
  version: SafeVersion,
  outcome: "ExecutionSuccess" | "ExecutionFailure" = "ExecutionSuccess",
  hash: Hex = proposal.safeTxHash,
): EvidenceLog {
  const signature = toEventSelector(`${outcome}(bytes32,uint256)`);
  if (version === "1.3.0")
    return {
      address: safe,
      topics: [signature],
      data: concatHex([hash, numberToHex(123n, { size: 32 })]),
    };
  return {
    address: safe,
    topics: [signature, hash],
    data: encodeAbiParameters([{ type: "uint256" }], [123n]),
  };
}
function receipt(
  logs: readonly EvidenceLog[],
  status: SafeExecutionReceipt["status"] = "success",
): SafeExecutionReceipt {
  return { status, transactionHash, logs };
}

describe.each(SUPPORTED_SAFE_VERSIONS)("Safe %s execution receipt", (version) => {
  it("accepts exactly one matching outcome from the selected Safe", () => {
    expect(() =>
      assertSafeExecutionReceipt(proposal, version, receipt([log(version)])),
    ).not.toThrow();
  });

  it("refuses the opposite release's event layout", () => {
    const wrongVersion = version === "1.3.0" ? "1.4.1" : "1.3.0";
    expect(() =>
      assertSafeExecutionReceipt(proposal, version, receipt([log(wrongVersion)])),
    ).toThrow(/success evidence/);
  });

  it("refuses missing success, reverted receipt, removed logs and another transaction hash", () => {
    expect(() => assertSafeExecutionReceipt(proposal, version, receipt([]))).toThrow(
      /success evidence/,
    );
    expect(() =>
      assertSafeExecutionReceipt(proposal, version, receipt([log(version)], "reverted")),
    ).toThrow(/success evidence/);
    expect(() =>
      assertSafeExecutionReceipt(proposal, version, receipt([{ ...log(version), removed: true }])),
    ).toThrow(/success evidence/);
    expect(() =>
      assertSafeExecutionReceipt(
        proposal,
        version,
        receipt([log(version, "ExecutionSuccess", transactionHash)]),
      ),
    ).toThrow(/success evidence/);
  });

  it("refuses matching events emitted by another address", () => {
    expect(() =>
      assertSafeExecutionReceipt(
        proposal,
        version,
        receipt([{ ...log(version), address: zeroAddress }]),
      ),
    ).toThrow(/success evidence/);
  });

  it("refuses inner failure even when the outer receipt succeeds", () => {
    expect(() =>
      assertSafeExecutionReceipt(proposal, version, receipt([log(version, "ExecutionFailure")])),
    ).toThrow(/success evidence/);
    expect(() =>
      assertSafeExecutionReceipt(
        proposal,
        version,
        receipt([log(version), log(version, "ExecutionFailure")]),
      ),
    ).toThrow(/success evidence/);
  });

  it("refuses extra matching success events and trailing event data", () => {
    const success = log(version);
    expect(() =>
      assertSafeExecutionReceipt(proposal, version, receipt([success, success])),
    ).toThrow(/success evidence/);
    expect(() =>
      assertSafeExecutionReceipt(
        proposal,
        version,
        receipt([{ ...success, data: concatHex([success.data, "0x00"]) }]),
      ),
    ).toThrow(/success evidence/);
  });
});
