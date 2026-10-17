import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createProposal, type FunctionSignatures, type SafeProposal } from "@safu/core";
import { encodeFunctionData, parseAbi, toFunctionSelector, zeroAddress, type Hex } from "viem";
import {
  ActivityEvidence,
  activityEvidenceKey,
  type ActivityEvidenceInput,
} from "../src/use-activity-evidence.js";

const safe = "0x1111111111111111111111111111111111111111";
const target = "0x2222222222222222222222222222222222222222";
const scope = { chainId: 1, safe } as const;
function proposal(
  data: Hex,
  nonce = "0",
  input: ActivityEvidenceInput["scope"] = scope,
): SafeProposal {
  return createProposal({
    ...input,
    transaction: {
      to: target,
      data,
      value: "0",
      operation: 0,
      nonce,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
    },
  });
}
const data = (signature: string) => toFunctionSelector(signature);
function evidence(selector: string, signatures: string[], complete = true): FunctionSignatures {
  return {
    schemaVersion: "safu.function-signatures.v1",
    selector,
    source: "4byte.directory",
    retrievedAt: "2026-10-17T00:00:00Z",
    signatures: signatures.map((signature, index) => ({
      signature,
      sourceRecordId: String(index),
    })),
    complete,
  };
}
function gate<T>() {
  let resolve: ((value: T) => void) | undefined;
  const promise = new Promise<T>((finish) => {
    resolve = finish;
  });
  return {
    promise,
    resolve(value: T) {
      if (!resolve) throw new Error("Missing resolver");
      resolve(value);
    },
  };
}
beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
afterEach(() => vi.useRealTimers());
const turn = async () => {
  await new Promise<void>((resolve) => setImmediate(resolve));
  await vi.advanceTimersByTimeAsync(3000);
};
const input = (proposals: SafeProposal[], extra: Partial<ActivityEvidenceInput> = {}) => ({
  active: true,
  scope,
  generation: "initial-import",
  proposals,
  ...extra,
});

describe("finite activity selector evidence", () => {
  it("fetches distinct unknown selectors sequentially and spends failed attempts toward the four-selector cap", async () => {
    const first = gate<FunctionSignatures>();
    const proposals = Array.from({ length: 7 }, (_, index) =>
      proposal(data(`action${index}()`), String(index)),
    );
    const lookup = vi.fn(async (selector: string) => {
      if (selector === proposals[0]?.transaction.data) return first.promise;
      throw new Error("Directory unavailable");
    });
    const publish = vi.fn();
    const enrichment = new ActivityEvidence(lookup);
    enrichment.update(input(proposals), publish);
    await turn();
    expect(lookup).toHaveBeenCalledTimes(1);
    const firstProposal = proposals[0];
    if (!firstProposal) throw new Error("Missing proposal");
    const selector = firstProposal.transaction.data;
    first.resolve(evidence(selector, ["action0()"]));
    await turn();
    expect(lookup).toHaveBeenCalledTimes(4);
    enrichment.update(input([...proposals]), publish);
    await turn();
    expect(lookup).toHaveBeenCalledTimes(4);
    expect(publish.mock.lastCall?.[0].get(activityEvidenceKey(firstProposal))?.candidates).toEqual([
      { signature: "action0()", sourceRecordId: "0", arguments: [] },
    ]);
  });

  it("deduplicates a selector while decoding each exact calldata independently", async () => {
    const abi = parseAbi(["function action(uint256 amount)"]);
    const first = proposal(encodeFunctionData({ abi, functionName: "action", args: [1n] }));
    const second = proposal(encodeFunctionData({ abi, functionName: "action", args: [2n] }), "1");
    const truncated = proposal(data("action(uint256)"), "2");
    const selector = first.transaction.data.slice(0, 10);
    const lookup = vi.fn(async () => evidence(selector, ["action(uint256)"]));
    const publish = vi.fn();
    const enrichment = new ActivityEvidence(lookup);
    const before = JSON.stringify([first, second, truncated]);
    enrichment.update(input([first, second, truncated]), publish);
    await turn();
    expect(lookup).toHaveBeenCalledTimes(1);
    const result = publish.mock.lastCall?.[0];
    expect(result.get(activityEvidenceKey(first)).candidates[0]?.arguments[0]?.value).toBe("1");
    expect(result.get(activityEvidenceKey(second)).candidates[0]?.arguments[0]?.value).toBe("2");
    expect(result.get(activityEvidenceKey(truncated)).candidates).toEqual([]);
    expect(JSON.stringify([first, second, truncated])).toBe(before);
  });

  it("preserves collisions and incomplete evidence instead of electing a function", async () => {
    // Publicly known selector collision, with both uint256 and bytes16 accepting the same zero word.
    const payload: Hex = `0x42966c68${"0".repeat(64)}`;
    expect(toFunctionSelector("burn(uint256)")).toBe("0x42966c68");
    expect(toFunctionSelector("collate_propagate_storage(bytes16)")).toBe("0x42966c68");
    const proposalInput = proposal(payload);
    const enrichment = new ActivityEvidence(async () =>
      evidence("0x42966c68", ["burn(uint256)", "collate_propagate_storage(bytes16)"], false),
    );
    const publish = vi.fn();
    enrichment.update(input([proposalInput]), publish);
    await turn();
    const result = publish.mock.lastCall?.[0].get(activityEvidenceKey(proposalInput));
    expect(result.complete).toBe(false);
    expect(result.candidates.map((entry: { signature: string }) => entry.signature)).toEqual([
      "burn(uint256)",
      "collate_propagate_storage(bytes16)",
    ]);
  });

  it("aborts queued work on inactivity and discards late results even when a lookup ignores cancellation", async () => {
    const held = gate<FunctionSignatures>();
    const rows = [proposal(data("first()")), proposal(data("second()"), "1")];
    const lookup = vi.fn((_selector: string, _signal: AbortSignal) => held.promise);
    const enrichment = new ActivityEvidence(lookup);
    const publish = vi.fn();
    enrichment.update(input(rows), publish);
    await turn();
    enrichment.update(input(rows, { active: false }), publish);
    expect(lookup.mock.calls[0]?.[1].aborted).toBe(true);
    const published = publish.mock.calls.length;
    held.resolve(evidence(data("first()"), ["first()"]));
    await turn();
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledTimes(published);
    enrichment.update(input(rows), publish);
    await turn();
    expect(lookup.mock.calls.map(([selector]) => selector)).toEqual([
      data("first()"),
      data("second()"),
    ]);
  });

  it("isolates account changes and starts fresh only for a new import generation", async () => {
    const held = gate<FunctionSignatures>();
    const first = proposal(data("first()"));
    const otherScope = { chainId: 1, safe: target } as const;
    const second = proposal(data("second()"), "1", otherScope);
    const lookup = vi.fn(async (selector: string) => {
      if (selector === data("first()")) return held.promise;
      return evidence(selector, ["second()"]);
    });
    const enrichment = new ActivityEvidence(lookup);
    const publish = vi.fn();
    enrichment.update(input([first]), publish);
    await turn();
    enrichment.update(input([second], { scope: otherScope }), publish);
    await turn();
    held.resolve(evidence(data("first()"), ["first()"]));
    await turn();
    const result = publish.mock.lastCall?.[0];
    expect([...result.keys()]).toEqual([activityEvidenceKey(second)]);
    enrichment.update(input([first]), publish);
    await turn();
    expect(lookup).toHaveBeenCalledTimes(2);
    enrichment.update(input([first], { generation: "next-import" }), publish);
    await turn();
    expect(lookup).toHaveBeenCalledTimes(3);
  });

  it("adds newly imported rows without cancelling the current request or retrying existing selectors", async () => {
    const held = gate<FunctionSignatures>();
    const first = proposal(data("first()"));
    const second = proposal(data("second()"), "1");
    const lookup = vi.fn(async (selector: string, _signal: AbortSignal) =>
      selector === data("first()") ? held.promise : evidence(selector, ["second()"]),
    );
    const enrichment = new ActivityEvidence(lookup);
    const publish = vi.fn();
    enrichment.update(input([first]), publish);
    await turn();
    enrichment.update(input([first, second]), publish);
    expect(lookup.mock.calls[0]?.[1].aborted).toBe(false);
    held.resolve(evidence(data("first()"), ["first()"]));
    await turn();
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(publish.mock.lastCall?.[0].size).toBe(2);
  });

  it("interprets Safe administrative calls locally without spending a directory attempt", async () => {
    const administrative = proposal(
      encodeFunctionData({
        abi: parseAbi(["function changeThreshold(uint256 threshold)"]),
        functionName: "changeThreshold",
        args: [2n],
      }),
    );
    const lookup = vi.fn(async (selector: string) => evidence(selector, []));
    const enrichment = new ActivityEvidence(lookup);
    const publish = vi.fn();
    enrichment.update(input([administrative]), publish);
    await turn();
    expect(lookup).not.toHaveBeenCalled();
    expect(publish.mock.lastCall?.[0].size).toBe(0);
  });

  it("skips built-ins, invalid proposals, wrong scopes and malformed evidence", async () => {
    const transfer = proposal(
      encodeFunctionData({
        abi: parseAbi(["function transfer(address,uint256)"]),
        functionName: "transfer",
        args: [target, 1n],
      }),
    );
    const forged = { ...proposal(data("forged()")), safeTxHash: transfer.safeTxHash };
    const differentScope = proposal(data("another()"), "1", { chainId: 1, safe: target });
    const unknown = proposal(data("unknown()"), "2");
    const lookup = vi.fn(async (_selector: string) =>
      evidence(data("different()"), ["different()"]),
    );
    const enrichment = new ActivityEvidence(lookup);
    const publish = vi.fn();
    enrichment.update(input([transfer, forged, differentScope, unknown]), publish);
    await turn();
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup.mock.calls[0]?.[0]).toBe(data("unknown()"));
    expect(publish.mock.lastCall?.[0].size).toBe(0);
  });

  it("spaces requests under the service start limit and cancels a scheduled start", async () => {
    const lookup = vi.fn(async (selector: string) => evidence(selector, []));
    const enrichment = new ActivityEvidence(lookup);
    const rows = [proposal(data("first()")), proposal(data("second()"), "1")];
    const publish = vi.fn();
    enrichment.update(input(rows), publish);
    await vi.advanceTimersByTimeAsync(0);
    expect(lookup).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(599);
    expect(lookup).toHaveBeenCalledTimes(1);
    enrichment.stop();
    await vi.advanceTimersByTimeAsync(1000);
    expect(lookup).toHaveBeenCalledTimes(1);
    enrichment.update(input(rows), publish);
    await vi.advanceTimersByTimeAsync(0);
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it("refuses oversized row sets before starting work and cancels unmounted work before its first attempt", async () => {
    const rows = Array.from({ length: 41 }, (_, index) => proposal(data("first()"), String(index)));
    const lookup = vi.fn(async () => evidence(data("first()"), ["first()"]));
    const enrichment = new ActivityEvidence(lookup);
    const publish = vi.fn();
    enrichment.update(input(rows), publish);
    const row = rows[0];
    if (!row) throw new Error("Missing row");
    enrichment.update(input([row]), publish);
    enrichment.stop();
    await turn();
    expect(lookup).not.toHaveBeenCalled();
    enrichment.update(input([row]), publish);
    await turn();
    expect(lookup).toHaveBeenCalledTimes(1);
  });
  it("shares second and minute admission across remounted account controllers", async () => {
    const admission = { starts: [] as number[] };
    const lookup = vi.fn(async (selector: string) => evidence(selector, []));
    const controllers = Array.from({ length: 8 }, (_, index) => {
      const account: ActivityEvidenceInput["scope"] = { chainId: index + 1, safe };
      const controller = new ActivityEvidence(lookup, new Map(), admission);
      controller.update(
        input([proposal(data(`account${index}()`), "0", account)], { scope: account }),
        vi.fn(),
      );
      return controller;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(lookup).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(599);
    expect(lookup).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2401);
    expect(lookup).toHaveBeenCalledTimes(6);
    await vi.advanceTimersByTimeAsync(56_999);
    expect(lookup).toHaveBeenCalledTimes(6);
    await vi.advanceTimersByTimeAsync(1);
    expect(lookup).toHaveBeenCalledTimes(7);
    controllers.forEach((controller) => controller.stop());
    await vi.advanceTimersByTimeAsync(1000);
    expect(lookup).toHaveBeenCalledTimes(7);
  });
});

it("does not spend external lookup attempts on recognized ownership or role requests", async () => {
  const accessAbi = parseAbi([
    "function transferOwnership(address newOwner)",
    "function renounceOwnership()",
    "function acceptOwnership()",
    "function grantRole(bytes32 role,address account)",
    "function revokeRole(bytes32 role,address account)",
    "function renounceRole(bytes32 role,address callerConfirmation)",
  ]);
  const role: Hex = `0x${"ab".repeat(32)}`;
  const proposals = [
    proposal(
      encodeFunctionData({ abi: accessAbi, functionName: "transferOwnership", args: [target] }),
    ),
    proposal(encodeFunctionData({ abi: accessAbi, functionName: "renounceOwnership" })),
    proposal(encodeFunctionData({ abi: accessAbi, functionName: "acceptOwnership" })),
    ...(["grantRole", "revokeRole", "renounceRole"] as const).map((functionName) =>
      proposal(encodeFunctionData({ abi: accessAbi, functionName, args: [role, target] })),
    ),
  ];
  const lookup = vi.fn(async (selector: string) => {
    throw new Error(`No lookup for built-in requests: ${selector}`);
  });
  const enrichment = new ActivityEvidence(lookup);
  enrichment.update(input(proposals), vi.fn());
  await turn();
  expect(lookup).not.toHaveBeenCalled();
  const unknown = proposal(data("unrecognizedRequest()"), "7");
  enrichment.update(input([...proposals, unknown]), vi.fn());
  await turn();
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(lookup.mock.calls[0]?.[0]).toBe(unknown.transaction.data);
});
