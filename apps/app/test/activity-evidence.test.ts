import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  contractAbiEvidenceSchema,
  createProposal,
  normalizeContractAbi,
  type ContractAbiEvidence,
  type FunctionSignatures,
  type SafeProposal,
} from "@safu/core";
import { implementationAbiEvidenceSchema } from "@safu/core/implementation-abi";
import {
  encodeFunctionData,
  keccak256,
  parseAbi,
  toFunctionSelector,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { activityFunctionCandidate } from "../src/activity-interpretation.js";
import {
  ActivityEvidence,
  activityEvidenceKey,
  type ActivityEvidenceInput,
  type ActivityEvidenceLookups,
} from "../src/use-activity-evidence.js";

const safe = "0x1111111111111111111111111111111111111111";
const target = "0x2222222222222222222222222222222222222222";
const implementation = "0x3333333333333333333333333333333333333333";
const another = "0x4444444444444444444444444444444444444444";
const third = "0x5555555555555555555555555555555555555555";
const scope = { chainId: 1, safe } as const;
const blockHash: Hex = `0x${"ab".repeat(32)}`;
const runtime: Hex = "0x60006000";

function proposal(
  data: Hex,
  nonce = "0",
  address: Address = target,
  operation: 0 | 1 = 0,
  input: ActivityEvidenceInput["scope"] = scope,
): SafeProposal {
  return createProposal({
    ...input,
    transaction: {
      to: address,
      data,
      value: "0",
      operation,
      nonce,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
    },
  });
}

function contractEvidence(address: Address, signatures: string[]): ContractAbiEvidence {
  return contractAbiEvidenceSchema.parse({
    schemaVersion: "safu.contract-abi.v1",
    chainId: 1,
    address,
    blockNumber: "123",
    blockHash,
    runtimeCodeHash: keccak256(runtime),
    ...normalizeContractAbi(parseAbi(signatures.map((signature) => `function ${signature}`))),
    source: {
      provider: "sourcify",
      matchId: "1",
      runtimeMatch: "exact_match",
      retrievedAt: "2026-10-17T00:00:00Z",
    },
  });
}

function implementationEvidence(address: Address, signatures = ["claimRewards(uint256 epoch)"]) {
  const targetRuntime: Hex = `0x363d3d373d3d3d363d73${implementation.slice(2).toLowerCase()}5af43d82803e903d91602b57fd5bf3`;
  return implementationAbiEvidenceSchema.parse({
    schemaVersion: "safu.erc1167-implementation-abi.v1",
    chainId: 1,
    target: address,
    targetRuntimeCode: targetRuntime,
    targetRuntimeCodeHash: keccak256(targetRuntime),
    blockNumber: "123",
    blockHash,
    implementation,
    dispatch: "erc1167-canonical",
    implementationAbi: contractEvidence(implementation, signatures),
  });
}

function directory(selector: string, signatures: string[], complete = true): FunctionSignatures {
  return {
    schemaVersion: "safu.function-signatures.v1",
    selector,
    source: "4byte.directory",
    retrievedAt: "2026-10-17T00:00:00Z",
    complete,
    signatures: signatures.map((signature, index) => ({
      signature,
      sourceRecordId: String(index + 1),
    })),
  };
}

function lookups(overrides: Partial<ActivityEvidenceLookups> = {}) {
  return {
    contract: vi.fn(
      overrides.contract ??
        (async () => {
          throw new Error("Direct source unavailable");
        }),
    ),
    implementation: vi.fn(
      overrides.implementation ??
        (async () => {
          throw new Error("Implementation source unavailable");
        }),
    ),
    directory: vi.fn(
      overrides.directory ??
        (async () => {
          throw new Error("Directory unavailable");
        }),
    ),
  } satisfies ActivityEvidenceLookups;
}

function deferred<T>() {
  let resolve: ((value: T) => void) | undefined;
  let reject: ((reason?: unknown) => void) | undefined;
  const promise = new Promise<T>((complete, fail) => {
    resolve = complete;
    reject = fail;
  });
  return {
    promise,
    resolve(value: T) {
      if (!resolve) throw new Error("Missing resolver");
      resolve(value);
    },
    reject(reason?: unknown) {
      if (!reject) throw new Error("Missing rejecter");
      reject(reason);
    },
  };
}

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
afterEach(() => vi.useRealTimers());
const advance = async (milliseconds = 5000) => {
  await vi.advanceTimersByTimeAsync(milliseconds);
  await Promise.resolve();
};
const input = (proposals: SafeProposal[], extra: Partial<ActivityEvidenceInput> = {}) => ({
  active: true,
  scope,
  generation: "initial-import",
  proposals,
  ...extra,
});

describe("bounded activity ABI evidence", () => {
  it("reuses one direct target packet while rebinding each exact calldata", async () => {
    const abi = parseAbi(["function claimRewards(uint256 epoch)"]);
    const first = proposal(encodeFunctionData({ abi, functionName: "claimRewards", args: [1n] }));
    const second = proposal(
      encodeFunctionData({ abi, functionName: "claimRewards", args: [2n] }),
      "1",
    );
    const calls = lookups({
      contract: async () => contractEvidence(target, ["claimRewards(uint256 epoch)"]),
    });
    const publish = vi.fn();
    new ActivityEvidence(calls).update(input([first, second]), publish);
    await advance();
    expect(calls.contract).toHaveBeenCalledTimes(1);
    expect(calls.implementation).not.toHaveBeenCalled();
    expect(calls.directory).not.toHaveBeenCalled();
    const result = publish.mock.lastCall?.[0];
    const firstEvidence = result.get(activityEvidenceKey(first));
    const secondEvidence = result.get(activityEvidenceKey(second));
    expect(firstEvidence.kind).toBe("contract");
    expect(activityFunctionCandidate(first, firstEvidence)?.arguments[0]?.value).toBe("1");
    expect(activityFunctionCandidate(second, secondEvidence)?.arguments[0]?.value).toBe("2");
  });

  it("retains a target ABI that misses the first calldata but matches a later row", async () => {
    const first = proposal(toFunctionSelector("first()"));
    const second = proposal(toFunctionSelector("second()"), "1");
    const calls = lookups({
      contract: async () => contractEvidence(target, ["second()"]),
      directory: async (selector) => directory(selector, ["first()"]),
    });
    const publish = vi.fn();
    new ActivityEvidence(calls).update(input([first, second]), publish);
    await advance();
    expect(calls.contract).toHaveBeenCalledTimes(1);
    expect(calls.implementation).toHaveBeenCalledTimes(1);
    expect(calls.directory).toHaveBeenCalledTimes(1);
    const result = publish.mock.lastCall?.[0];
    expect(result.get(activityEvidenceKey(first))?.kind).toBe("directory");
    expect(result.get(activityEvidenceKey(second))?.kind).toBe("contract");
  });

  it("retains an implementation ABI that misses the first calldata but matches a later row", async () => {
    const first = proposal(toFunctionSelector("first()"));
    const second = proposal(toFunctionSelector("second()"), "1");
    const calls = lookups({
      implementation: async () => implementationEvidence(target, ["second()"]),
      directory: async (selector) => directory(selector, ["first()"]),
    });
    const publish = vi.fn();
    new ActivityEvidence(calls).update(input([first, second]), publish);
    await advance();
    expect(calls.contract).toHaveBeenCalledTimes(1);
    expect(calls.implementation).toHaveBeenCalledTimes(1);
    expect(calls.directory).toHaveBeenCalledTimes(1);
    const result = publish.mock.lastCall?.[0];
    expect(result.get(activityEvidenceKey(first))?.kind).toBe("directory");
    expect(result.get(activityEvidenceKey(second))?.kind).toBe("implementation");
  });

  it("runs direct then implementation sequentially and keeps clone evidence", async () => {
    const held = deferred<ContractAbiEvidence>();
    const row = proposal(
      encodeFunctionData({
        abi: parseAbi(["function claimRewards(uint256 epoch)"]),
        functionName: "claimRewards",
        args: [7n],
      }),
    );
    const calls = lookups({
      contract: () => held.promise,
      implementation: async () => implementationEvidence(target),
    });
    const publish = vi.fn();
    new ActivityEvidence(calls).update(input([row]), publish);
    await advance(0);
    expect(calls.contract).toHaveBeenCalledTimes(1);
    expect(calls.implementation).not.toHaveBeenCalled();
    held.reject(new Error("No direct source"));
    await advance(599);
    expect(calls.implementation).not.toHaveBeenCalled();
    await advance(1);
    expect(calls.implementation).toHaveBeenCalledTimes(1);
    expect(calls.directory).not.toHaveBeenCalled();
    const evidence = publish.mock.lastCall?.[0].get(activityEvidenceKey(row));
    expect(evidence.kind).toBe("implementation");
    expect(activityFunctionCandidate(row, evidence)?.signature).toBe("claimRewards(uint256)");
  });

  it("continues from a source ABI with no compatible function to implementation", async () => {
    const row = proposal(
      encodeFunctionData({
        abi: parseAbi(["function claimRewards(uint256 epoch)"]),
        functionName: "claimRewards",
        args: [7n],
      }),
    );
    const calls = lookups({
      contract: async () => contractEvidence(target, ["unrelated(address account)"]),
      implementation: async () => implementationEvidence(target),
    });
    const publish = vi.fn();
    new ActivityEvidence(calls).update(input([row]), publish);
    await advance();
    expect(calls.contract).toHaveBeenCalledTimes(1);
    expect(calls.implementation).toHaveBeenCalledTimes(1);
    expect(calls.directory).not.toHaveBeenCalled();
    expect(publish.mock.lastCall?.[0].get(activityEvidenceKey(row))?.kind).toBe("implementation");
  });

  it("uses directory evidence only after both source paths miss", async () => {
    const row = proposal(toFunctionSelector("unknown(uint256)"));
    const calls = lookups({
      directory: async (selector) => directory(selector, ["unknown(uint256)"]),
    });
    const publish = vi.fn();
    new ActivityEvidence(calls).update(input([row]), publish);
    await advance();
    expect(calls.contract).toHaveBeenCalledTimes(1);
    expect(calls.implementation).toHaveBeenCalledTimes(1);
    expect(calls.directory).toHaveBeenCalledTimes(1);
    expect(publish.mock.lastCall?.[0].get(activityEvidenceKey(row))?.kind).toBe("directory");
  });

  it("uses directory evidence after both valid source ABIs have no compatible function", async () => {
    const row = proposal(toFunctionSelector("unknown(uint256)"));
    const calls = lookups({
      contract: async () => contractEvidence(target, ["directOnly()"]),
      implementation: async () =>
        implementationAbiEvidenceSchema.parse({
          ...implementationEvidence(target),
          implementationAbi: contractEvidence(implementation, ["implementationOnly()"]),
        }),
      directory: async (selector) => directory(selector, ["unknown(uint256)"]),
    });
    const publish = vi.fn();
    new ActivityEvidence(calls).update(input([row]), publish);
    await advance();
    expect(calls.contract).toHaveBeenCalledTimes(1);
    expect(calls.implementation).toHaveBeenCalledTimes(1);
    expect(calls.directory).toHaveBeenCalledTimes(1);
    expect(publish.mock.lastCall?.[0].get(activityEvidenceKey(row))?.kind).toBe("directory");
  });

  it("does not replace valid ambiguous source evidence with directory guesses", async () => {
    const payload: Hex = `0x42966c68${"00".repeat(32)}`;
    const row = proposal(payload);
    const calls = lookups({
      contract: async () =>
        contractEvidence(target, [
          "burn(uint256 amount)",
          "collate_propagate_storage(bytes16 value)",
        ]),
    });
    const publish = vi.fn();
    new ActivityEvidence(calls).update(input([row]), publish);
    await advance();
    expect(calls.implementation).not.toHaveBeenCalled();
    expect(calls.directory).not.toHaveBeenCalled();
    const supplied = publish.mock.lastCall?.[0].get(activityEvidenceKey(row));
    expect(supplied.kind).toBe("contract");
    expect(activityFunctionCandidate(row, supplied)).toBeUndefined();
  });

  it("caps each generation at two targets, four ABI starts and two directory starts", async () => {
    const rows = ([target, another, third] as const).map((address, index) =>
      proposal(toFunctionSelector(`unknown${index}()`), String(index), address),
    );
    const calls = lookups({
      directory: async (selector) => directory(selector, []),
    });
    new ActivityEvidence(calls).update(input(rows), vi.fn());
    await advance(10_000);
    expect(calls.contract).toHaveBeenCalledTimes(2);
    expect(calls.implementation).toHaveBeenCalledTimes(2);
    expect(calls.directory).toHaveBeenCalledTimes(2);
    expect(new Set(calls.contract.mock.calls.map(([, address]) => address))).toEqual(
      new Set([target, another]),
    );
  });

  it("admits only pending root CALLs that remain unknown locally", async () => {
    const unknown = proposal(toFunctionSelector("unknown()"));
    const zero = proposal(toFunctionSelector("zero()"), "4", zeroAddress);
    const delegated = proposal(toFunctionSelector("delegated()"), "1", target, 1);
    const administrative = proposal(
      encodeFunctionData({
        abi: parseAbi(["function changeThreshold(uint256 threshold)"]),
        functionName: "changeThreshold",
        args: [2n],
      }),
      "2",
    );
    const known = proposal(
      encodeFunctionData({
        abi: parseAbi(["function transfer(address,uint256)"]),
        functionName: "transfer",
        args: [another, 1n],
      }),
      "3",
    );
    const calls = lookups({ contract: async () => contractEvidence(target, ["unknown()"]) });
    new ActivityEvidence(calls).update(
      input([delegated, administrative, known, zero, unknown]),
      vi.fn(),
    );
    await advance();
    expect(calls.contract).toHaveBeenCalledTimes(1);
    expect(calls.contract.mock.calls[0]?.[1]).toBe(target);
  });

  it("cancels old account and generation contexts and discards late evidence", async () => {
    const held = deferred<ContractAbiEvidence>();
    const first = proposal(toFunctionSelector("first()"));
    const second = proposal(toFunctionSelector("second()"), "1", another);
    const calls = lookups({
      contract: async (_chainId, address) =>
        address === target ? held.promise : contractEvidence(another, ["second()"]),
    });
    const controller = new ActivityEvidence(calls);
    const publish = vi.fn();
    controller.update(input([first]), publish);
    await advance(0);
    const firstSignal = calls.contract.mock.calls[0]?.[2];
    controller.update(input([second], { generation: "next-import" }), publish);
    expect(firstSignal?.aborted).toBe(true);
    await advance();
    const count = publish.mock.calls.length;
    held.resolve(contractEvidence(target, ["first()"]));
    await advance();
    expect(publish).toHaveBeenCalledTimes(count);
    expect(publish.mock.lastCall?.[0].get(activityEvidenceKey(second))?.kind).toBe("contract");
  });

  it("aborts a held lookup at the finite session deadline and starts no queued work", async () => {
    const held = deferred<ContractAbiEvidence>();
    const rows = [
      proposal(toFunctionSelector("first()")),
      proposal(toFunctionSelector("second()"), "1"),
    ];
    const calls = lookups({ contract: () => held.promise });
    new ActivityEvidence(calls).update(input(rows), vi.fn());
    await advance(0);
    const signal = calls.contract.mock.calls[0]?.[2];
    await advance(25_000);
    expect(signal?.aborted).toBe(true);
    held.resolve(contractEvidence(target, ["first()"]));
    await advance();
    expect(calls.contract).toHaveBeenCalledTimes(1);
    expect(calls.implementation).not.toHaveBeenCalled();
  });

  it("refuses oversized sets before work and does not retry exhausted evidence on rerender", async () => {
    const rows = Array.from({ length: 41 }, (_, index) =>
      proposal(toFunctionSelector("unknown()"), String(index)),
    );
    const calls = lookups();
    const controller = new ActivityEvidence(calls);
    controller.update(input(rows), vi.fn());
    await advance();
    expect(calls.contract).not.toHaveBeenCalled();
    const row = rows[0];
    if (!row) throw new Error("Missing row");
    controller.update(input([row]), vi.fn());
    await advance();
    controller.update(input([row]), vi.fn());
    await advance();
    expect(calls.contract).toHaveBeenCalledTimes(1);
    expect(calls.implementation).toHaveBeenCalledTimes(1);
    expect(calls.directory).toHaveBeenCalledTimes(1);
  });
});
