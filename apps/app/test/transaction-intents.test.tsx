import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createProposal, decodeFunctionCandidates, type FunctionCandidates } from "@safu/core";
import { encodeFunctionData, parseAbi, zeroAddress, type Hex } from "viem";
import { summarizeTransaction } from "../src/transaction-summary.js";
import { TransactionIntentActions } from "../src/components/TransactionIntentActions.js";
import { SafeActivityDetails } from "../src/components/SafeActivityDetails.js";
import { activityFunctionCandidate } from "../src/activity-interpretation.js";

const safe = "0x1111111111111111111111111111111111111111";
const target = "0x2222222222222222222222222222222222222222";
const owner = "0x3333333333333333333333333333333333333333";
const abi = parseAbi([
  "function swapOwner(address prevOwner,address oldOwner,address newOwner)",
  "function claimRewards(uint256 epoch)",
]);
const proposal = (data: Hex, operation: 0 | 1 = 0, value = "0") =>
  createProposal({
    chainId: 1,
    safe,
    transaction: {
      to: target,
      value,
      data,
      operation,
      nonce: "7",
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
    },
  });
const call = proposal(encodeFunctionData({ abi, functionName: "claimRewards", args: [123n] }));
const directory = decodeFunctionCandidates(call.transaction.data, {
  schemaVersion: "safu.function-signatures.v1",
  source: "4byte.directory",
  selector: call.transaction.data.slice(0, 10),
  retrievedAt: "2026-10-17T00:00:00Z",
  complete: true,
  signatures: [{ signature: "claimRewards(uint256)", sourceRecordId: "1" }],
});

describe("shared advisory transaction meanings", () => {
  it("gives Safe administrative encodings a consistent summary and named intent without asserting target identity", () => {
    const input = proposal(
      encodeFunctionData({ abi, functionName: "swapOwner", args: [zeroAddress, target, owner] }),
    );
    expect(summarizeTransaction(input)).toMatchObject({
      title: "Replace Safe owner",
      status: "candidate",
    });
    const html = renderToStaticMarkup(<SafeActivityDetails id="details" proposal={input} />);
    expect(html).toContain("Replace Safe owner");
    expect(html).toContain(`Replace ${target} with ${owner}`);
    expect(html).toContain("target identity is unverified");
    expect(html).toContain('data-testid="activity-transaction-data"');
    expect(html).not.toContain('data-testid="transaction-explanation"');
    expect(html).toContain(input.safeTxHash);
  });
  it("presents compatible generic methods and exact arguments from the same evidence", () => {
    expect(summarizeTransaction(call, { functionEvidence: directory })).toMatchObject({
      title: "claimRewards",
      secondary: "claimRewards(uint256)",
      status: "candidate",
    });
    const html = renderToStaticMarkup(
      <SafeActivityDetails id="details" proposal={call} functionEvidence={directory} />,
    );
    expect(html).toContain("Directory candidate");
    expect(html).toContain("Argument 1");
    expect(html).toContain("123");
    expect(html).toContain("4byte.directory");
    expect(html).toContain("effects and current authority are unverified");
  });
  it("rederives argument values from actual bytes instead of trusting supplied candidate values", () => {
    const forged = structuredClone(directory);
    const argument = forged.candidates[0]?.arguments[0];
    if (!argument) throw new Error("Missing argument fixture");
    argument.value = "999";
    expect(activityFunctionCandidate(call, forged)?.arguments[0]?.value).toBe("123");
  });
  it.each([
    { ...directory, calldataHash: `0x${"ab".repeat(32)}` },
    { ...directory, selector: "0xdeadbeef" },
    { ...directory, complete: false },
    {
      ...directory,
      candidates: [{ signature: "wrongMethod(uint256)", sourceRecordId: "1", arguments: [] }],
    },
  ] satisfies FunctionCandidates[])(
    "refuses mismatched, incomplete or nonmatching display evidence",
    (evidence) => {
      expect(activityFunctionCandidate(call, evidence)).toBeUndefined();
      expect(summarizeTransaction(call, { functionEvidence: evidence }).title).toBe(
        "Contract call",
      );
      expect(
        renderToStaticMarkup(
          <TransactionIntentActions proposal={call} functionEvidence={evidence} />,
        ),
      ).toBe("");
    },
  );
  it("retains genuine selector collisions rather than choosing the first candidate", () => {
    const bothInput = proposal(`0x42966c68${"00".repeat(32)}`);
    const both = decodeFunctionCandidates(bothInput.transaction.data, {
      schemaVersion: "safu.function-signatures.v1",
      source: "4byte.directory",
      selector: "0x42966c68",
      retrievedAt: "2026-10-17T00:00:00Z",
      complete: true,
      signatures: [
        { signature: "burn(uint256)", sourceRecordId: "1" },
        { signature: "collate_propagate_storage(bytes16)", sourceRecordId: "2" },
      ],
    });
    expect(both.candidates).toHaveLength(2);
    expect(activityFunctionCandidate(bothInput, both)).toBeUndefined();
  });
  it("keeps delegatecall explicit despite a recognizable method", () => {
    const input = proposal(call.transaction.data, 1);
    expect(summarizeTransaction(input, { functionEvidence: directory }).title).toBe("Delegatecall");
    expect(
      renderToStaticMarkup(
        <TransactionIntentActions proposal={input} functionEvidence={directory} />,
      ),
    ).toContain("Delegatecall: claimRewards");
  });
  it.each([0, 1] as const)(
    "keeps nonzero native value visible for admin and directory operation %s",
    (operation) => {
      const admin = proposal(
        encodeFunctionData({ abi, functionName: "swapOwner", args: [zeroAddress, target, owner] }),
        operation,
        "1000000000000000000",
      );
      const generic = proposal(call.transaction.data, operation, "1000000000000000000");
      for (const input of [admin, generic]) {
        const html = renderToStaticMarkup(
          <TransactionIntentActions
            proposal={input}
            functionEvidence={directory}
            currency={{ nativeCurrencySymbol: "ETH", nativeCurrencyDecimals: 18 }}
          />,
        );
        expect(html).toContain('data-testid="intent-native-value"');
        expect(html).toContain("1 ETH");
        expect(html.indexOf('data-testid="intent-native-value"')).toBeLessThan(
          html.indexOf("<details"),
        );
        expect(html).toContain(
          operation === 1 ? "Raw value (not forwarded)" : "Attached native value",
        );
      }
    },
  );
});
