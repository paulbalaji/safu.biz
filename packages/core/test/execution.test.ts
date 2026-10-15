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

import { readSafeExecutionOutcome, type SafeExecutionOutcome } from "../src/execution.js";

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

it.each(["https://rpc.example/private-value\u001b[2J", `0x${"z".repeat(64)}`, undefined])(
  "does not reflect an unvalidated failed-receipt transaction reference",
  (reference) => {
    const evidence = { status: "reverted" as const, transactionHash, logs: [] };
    Object.defineProperty(evidence, "transactionHash", { value: reference });
    expect(() => assertSafeExecutionReceipt(proposal, "1.5.0", evidence)).toThrow(
      "Safe execution failed or success evidence is missing; inspect the submitted transaction before retrying",
    );
  },
);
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

// SafeL2 inherits these exact outcome declarations from its corresponding base
// release; the version, not the implementation's L2 label, selects this layout.
describe.each(SUPPORTED_SAFE_VERSIONS)("Safe %s structured outcome (base and L2)", (version) => {
  const success = log(version);
  const failure = log(version, "ExecutionFailure");
  const otherHash = log(version, "ExecutionSuccess", transactionHash);
  const otherFailure = log(version, "ExecutionFailure", transactionHash);
  const wrongLayout = log(version === "1.3.0" ? "1.4.1" : "1.3.0");
  const cases: {
    name: string;
    logs: readonly EvidenceLog[];
    outer?: SafeExecutionReceipt["status"];
    expected: SafeExecutionOutcome;
  }[] = [
    { name: "one success", logs: [success], expected: { status: "included" } },
    { name: "one inner failure", logs: [failure], expected: { status: "inner-failure" } },
    { name: "outer revert", logs: [], outer: "reverted", expected: { status: "reverted" } },
    {
      name: "outer revert overrides unexpected logs",
      logs: [success],
      outer: "reverted",
      expected: { status: "reverted" },
    },
    {
      name: "missing outcome",
      logs: [],
      expected: { status: "unverified", reason: "missing_outcome" },
    },
    {
      name: "wrong Safe",
      logs: [{ ...success, address: zeroAddress }],
      expected: { status: "unverified", reason: "missing_outcome" },
    },
    {
      name: "wrong hash",
      logs: [otherHash],
      expected: { status: "unverified", reason: "missing_outcome" },
    },
    {
      name: "wrong failure hash",
      logs: [otherFailure],
      expected: { status: "unverified", reason: "missing_outcome" },
    },
    {
      name: "unrelated valid hash ignored",
      logs: [otherHash, otherFailure, success],
      expected: { status: "included" },
    },
    {
      name: "unrelated hash does not mask failure",
      logs: [otherHash, failure],
      expected: { status: "inner-failure" },
    },
    {
      name: "unrelated Safe malformed log ignored",
      logs: [{ ...success, address: zeroAddress, data: "0x" }, success],
      expected: { status: "included" },
    },
    {
      name: "wrong release layout",
      logs: [wrongLayout],
      expected: { status: "unverified", reason: "malformed_outcome" },
    },
    {
      name: "duplicate success",
      logs: [success, success],
      expected: { status: "unverified", reason: "ambiguous_outcome" },
    },
    {
      name: "duplicate failure",
      logs: [failure, failure],
      expected: { status: "unverified", reason: "ambiguous_outcome" },
    },
    {
      name: "contradictory success then failure",
      logs: [success, failure],
      expected: { status: "unverified", reason: "ambiguous_outcome" },
    },
    {
      name: "contradictory failure then success",
      logs: [failure, success],
      expected: { status: "unverified", reason: "ambiguous_outcome" },
    },
    {
      name: "removed success",
      logs: [{ ...success, removed: true }],
      expected: { status: "unverified", reason: "malformed_outcome" },
    },
    {
      name: "removed failure",
      logs: [{ ...failure, removed: true }],
      expected: { status: "unverified", reason: "malformed_outcome" },
    },
    {
      name: "removed unrelated hash is not valid evidence",
      logs: [{ ...otherHash, removed: true }, success],
      expected: { status: "unverified", reason: "malformed_outcome" },
    },
    {
      name: "trailing data",
      logs: [{ ...success, data: concatHex([success.data, "0x00"]) }],
      expected: { status: "unverified", reason: "malformed_outcome" },
    },
    {
      name: "missing data",
      logs: [{ ...success, data: "0x" }],
      expected: { status: "unverified", reason: "malformed_outcome" },
    },
    {
      name: "same-length nonhex data",
      logs: [{ ...success, data: `0xgg${success.data.slice(4)}` }],
      expected: { status: "unverified", reason: "malformed_outcome" },
    },
    {
      name: "extra topic",
      logs: [{ ...success, topics: [...success.topics, transactionHash] }],
      expected: { status: "unverified", reason: "malformed_outcome" },
    },
    {
      name: "malformed outcome after success",
      logs: [success, { ...failure, data: "0x" }],
      expected: { status: "unverified", reason: "malformed_outcome" },
    },
    {
      name: "malformed outcome before success",
      logs: [{ ...failure, data: "0x" }, success],
      expected: { status: "unverified", reason: "malformed_outcome" },
    },
    {
      name: "malformed address",
      logs: [{ ...success, address: "0x00" }],
      expected: { status: "unverified", reason: "invalid_receipt" },
    },
  ];
  it.each(cases)(
    "classifies $name without claiming effects or finality",
    ({ logs, outer, expected }) => {
      const evidence = receipt(logs, outer ?? "success");
      expect(readSafeExecutionOutcome(proposal, version, evidence)).toEqual(expected);
      if (expected.status === "included") {
        expect(() => assertSafeExecutionReceipt(proposal, version, evidence)).not.toThrow();
      } else {
        expect(() => assertSafeExecutionReceipt(proposal, version, evidence)).toThrow(
          `Safe execution failed or success evidence is missing; inspect ${transactionHash} before retrying`,
        );
      }
    },
  );

  it("does not classify an unknown outer status as a definite revert", () => {
    const evidence = receipt([success]);
    Object.defineProperty(evidence, "status", { value: "pending" });
    expect(readSafeExecutionOutcome(proposal, version, evidence)).toEqual({
      status: "unverified",
      reason: "invalid_receipt",
    });
    expect(() => assertSafeExecutionReceipt(proposal, version, evidence)).toThrow(transactionHash);
  });

  it("treats mixed-case hex topics as the same evidence for success and conflicts", () => {
    const uppercase = (entry: EvidenceLog): EvidenceLog => ({
      ...entry,
      topics: entry.topics.map((topic): Hex => `0x${topic.slice(2).toUpperCase()}`),
    });
    expect(readSafeExecutionOutcome(proposal, version, receipt([uppercase(success)]))).toEqual({
      status: "included",
    });
    expect(
      readSafeExecutionOutcome(proposal, version, receipt([success, uppercase(success)])),
    ).toEqual({ status: "unverified", reason: "ambiguous_outcome" });
    expect(
      readSafeExecutionOutcome(proposal, version, receipt([success, uppercase(failure)])),
    ).toEqual({ status: "unverified", reason: "ambiguous_outcome" });
    expect(() =>
      assertSafeExecutionReceipt(proposal, version, receipt([success, uppercase(failure)])),
    ).toThrow(transactionHash);
  });

  it("keeps canonical proposal/hash validation before accepting any receipt status", () => {
    const forged = { ...proposal, safeTxHash: transactionHash };
    expect(() => readSafeExecutionOutcome(forged, version, receipt([success]))).toThrow();
    expect(() => readSafeExecutionOutcome(forged, version, receipt([], "reverted"))).toThrow();
  });
});
