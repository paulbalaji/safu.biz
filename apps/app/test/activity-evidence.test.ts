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
  getAddress,
  keccak256,
  parseAbi,
  toFunctionSelector,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { AppError } from "../src/api.js";
import { summarizeTransaction } from "../src/transaction-summary.js";
import { activityFunctionCandidate } from "../src/activity-interpretation.js";
import {
  ActivityEvidence,
  activityEvidenceKey,
  type ActivityEvidenceInput,
  type ActivityEvidenceLookups,
  type ActivityEvidenceStatuses,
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

  it("uses remaining selector budget for claimRewards beyond the two ABI targets", async () => {
    const signature = "claimRewards(address,address,bytes)";
    const data = encodeFunctionData({
      abi: parseAbi([`function ${signature}`]),
      functionName: "claimRewards",
      args: [target, another, "0x1234"],
    });
    expect(data.slice(0, 10)).toBe("0x5d0b5205");
    const rows = [
      proposal(toFunctionSelector("first()")),
      proposal(toFunctionSelector("second()"), "1", another),
      proposal(data, "2", third),
      proposal(`${data}00`, "3", third),
    ];
    const calls = lookups({
      contract: async (_chainId, address) =>
        contractEvidence(address, [address === target ? "first()" : "second()"]),
      directory: async (selector) => directory(selector, [signature]),
    });
    const publish = vi.fn();
    const controller = new ActivityEvidence(calls);
    controller.update(input(rows), publish);
    await advance();
    expect(calls.contract).toHaveBeenCalledTimes(2);
    expect(calls.implementation).not.toHaveBeenCalled();
    expect(calls.directory).toHaveBeenCalledExactlyOnceWith("0x5d0b5205", expect.any(AbortSignal));
    const claim = rows[2];
    const malformed = rows[3];
    if (!claim || !malformed) throw new Error("Missing claim fixtures");
    const result = publish.mock.lastCall?.[0];
    expect(activityFunctionCandidate(claim, result.get(activityEvidenceKey(claim)))).toMatchObject({
      signature,
      arguments: [{ value: target }, { value: another }, { value: "0x1234" }],
    });
    expect(
      activityFunctionCandidate(malformed, result.get(activityEvidenceKey(malformed))),
    ).toBeUndefined();
    controller.update(input(rows), publish);
    await advance();
    expect(calls.directory).toHaveBeenCalledTimes(1);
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

  it("shares the generation budget across visible tab selections and aborts a paused selector", async () => {
    const first = proposal(toFunctionSelector("first()"));
    const second = proposal(toFunctionSelector("second()"), "1", another);
    const history = proposal(toFunctionSelector("unknown()"), "2", third);
    const held = deferred<FunctionSignatures>();
    const calls = lookups({
      contract: async (_chainId, address) =>
        contractEvidence(address, [address === target ? "first()" : "second()"]),
      directory: () => held.promise,
    });
    const publish = vi.fn();
    const controller = new ActivityEvidence(calls);
    controller.update(input([first, second]), publish);
    await advance();
    controller.update(input([history]), publish);
    await advance();
    expect(calls.contract).toHaveBeenCalledTimes(2);
    expect(calls.directory).toHaveBeenCalledTimes(1);
    const signal = calls.directory.mock.calls[0]?.[1];
    controller.update(input([history], { active: false }), publish);
    expect(signal?.aborted).toBe(true);
    expect(publish.mock.lastCall?.[0].size).toBe(0);
    const count = publish.mock.calls.length;
    held.resolve(directory(history.transaction.data.slice(0, 10), ["unknown()"]));
    await advance();
    expect(publish).toHaveBeenCalledTimes(count);
    controller.update(input([history]), publish);
    await advance();
    expect(calls.directory).toHaveBeenCalledTimes(1);
    expect(calls.contract).toHaveBeenCalledTimes(2);
    expect(publish.mock.lastCall?.[0].size).toBe(0);
  });

  it("cancels a held hidden-row lookup on selection change without extending its deadline", async () => {
    const first = proposal(toFunctionSelector("first()"));
    const second = proposal(toFunctionSelector("second()"), "1", another);
    const held = deferred<ContractAbiEvidence>();
    const nextHeld = deferred<ContractAbiEvidence>();
    const calls = lookups({
      contract: (_chainId, address) => (address === target ? held.promise : nextHeld.promise),
    });
    const controller = new ActivityEvidence(calls);
    const publish = vi.fn();
    controller.update(input([first]), publish);
    await advance(20_000);
    const oldSignal = calls.contract.mock.calls[0]?.[2];
    controller.update(input([second]), publish);
    expect(oldSignal?.aborted).toBe(true);
    await advance(0);
    expect(calls.contract).toHaveBeenCalledTimes(2);
    const newSignal = calls.contract.mock.calls[1]?.[2];
    await advance(5_000);
    expect(newSignal?.aborted).toBe(true);
    const count = publish.mock.calls.length;
    held.resolve(contractEvidence(target, ["first()"]));
    nextHeld.resolve(contractEvidence(another, ["second()"]));
    await advance();
    expect(publish).toHaveBeenCalledTimes(count);
    expect(calls.implementation).not.toHaveBeenCalled();
    expect(calls.directory).not.toHaveBeenCalled();
  });

  it("remounts with a new active deadline but never replenishes generation attempts", async () => {
    const first = proposal(toFunctionSelector("first()"));
    const second = proposal(toFunctionSelector("second()"), "1", another);
    const oldHeld = deferred<ContractAbiEvidence>();
    const newHeld = deferred<ContractAbiEvidence>();
    const calls = lookups({
      contract: (_chainId, address) => (address === target ? oldHeld.promise : newHeld.promise),
      directory: async (selector) => directory(selector, []),
    });
    const contexts: NonNullable<ConstructorParameters<typeof ActivityEvidence>[1]> = new Map();
    const admission = { starts: [] as number[] };
    const oldPublish = vi.fn();
    const oldController = new ActivityEvidence(calls, contexts, admission);
    oldController.update(input([first]), oldPublish);
    await advance(20_000);
    oldController.stop();
    expect(calls.contract.mock.calls[0]?.[2].aborted).toBe(true);
    const oldCount = oldPublish.mock.calls.length;
    await advance(120_000);
    const current = new ActivityEvidence(calls, contexts, admission);
    const publish = vi.fn();
    current.update(input([second]), publish);
    await advance(5_000);
    expect(calls.contract).toHaveBeenCalledTimes(2);
    expect(calls.contract.mock.calls[1]?.[2].aborted).toBe(false);
    oldHeld.resolve(contractEvidence(target, ["first()"]));
    await advance(0);
    expect(oldPublish).toHaveBeenCalledTimes(oldCount);
    await advance(20_000);
    expect(calls.contract.mock.calls[1]?.[2].aborted).toBe(true);
    current.stop();
    newHeld.resolve(contractEvidence(another, ["second()"]));
    await advance(0);
    const next = new ActivityEvidence(calls, contexts, admission);
    const rows = ["third()", "fourth()", "fifth()"].map((signature, index) =>
      proposal(toFunctionSelector(signature), String(index + 2), third),
    );
    next.update(input(rows), vi.fn());
    await advance();
    // Both ABI targets stay spent; remaining selector capacity still works later.
    expect(calls.contract).toHaveBeenCalledTimes(2);
    expect(calls.directory).toHaveBeenCalledTimes(2);
    expect(calls.implementation).not.toHaveBeenCalled();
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

describe("deliberate activity decoding recovery", () => {
  it("recovers a spent transient miss into the shared named primary row without changing fields", async () => {
    const data = encodeFunctionData({
      abi: parseAbi(["function claimRewards(address recipient,address token,bytes data)"]),
      functionName: "claimRewards",
      args: [safe, another, `0x${"12".repeat(128)}`],
    });
    const row = proposal(data);
    const original = structuredClone(row);
    let directAttempts = 0;
    let implementationAttempts = 0;
    const calls = lookups({
      contract: async () => {
        directAttempts++;
        throw new AppError(
          "fixed refusal",
          directAttempts === 1 ? "busy" : "contract_abi_not_found",
        );
      },
      implementation: async () => {
        implementationAttempts++;
        if (implementationAttempts === 1) throw new AppError("fixed refusal", "busy");
        return implementationEvidence(target, [
          "claimRewards(address recipient,address token,bytes data)",
        ]);
      },
    });
    const publish = vi.fn();
    const statuses = vi.fn<(value: ActivityEvidenceStatuses) => void>();
    const controller = new ActivityEvidence(calls);
    controller.update(input([row]), publish, statuses);
    await advance();
    expect(
      summarizeTransaction(row, {
        functionEvidence: publish.mock.lastCall?.[0].get(activityEvidenceKey(row)),
      }).title,
    ).toBe("Contract call");
    expect(statuses.mock.lastCall?.[0].get(activityEvidenceKey(row))).toMatchObject({
      pending: false,
      canRecover: true,
      message: "Decoding lookup capacity was busy. Try decoding again.",
    });
    controller.update(input([row]), publish, statuses);
    await advance();
    expect(calls.contract).toHaveBeenCalledTimes(1);
    controller.recover(activityEvidenceKey(row));
    await advance();
    const evidence = publish.mock.lastCall?.[0].get(activityEvidenceKey(row));
    expect(evidence.kind).toBe("implementation");
    expect(summarizeTransaction(row, { functionEvidence: evidence }).title).toBe("claimRewards");
    expect(activityFunctionCandidate(row, evidence)?.arguments).toMatchObject([
      { name: "recipient", value: safe },
      { name: "token", value: another },
      { name: "data", value: `0x${"12".repeat(128)}` },
    ]);
    expect(row).toEqual(original);
    expect(calls.contract).toHaveBeenCalledTimes(2);
    expect(calls.implementation).toHaveBeenCalledTimes(2);
    expect(calls.directory).toHaveBeenCalledTimes(1);
    expect(calls.implementation.mock.lastCall?.[3]).toBe(true);
    controller.recover(activityEvidenceKey(row));
    await advance();
    expect(calls.contract).toHaveBeenCalledTimes(2);
    expect(calls.implementation).toHaveBeenCalledTimes(2);
  });

  it("recovers a third selector only deliberately and never farms the automatic generation budget", async () => {
    const rows = ["first()", "second()", "claim(address,uint256)"].map((signature, index) =>
      proposal(
        index === 2
          ? encodeFunctionData({
              abi: parseAbi(["function claim(address,uint256)"]),
              functionName: "claim",
              args: [another, 7n],
            })
          : toFunctionSelector(signature),
        String(index),
      ),
    );
    const selected = rows[2];
    if (!selected) throw new Error("Missing selected fixture");
    const calls = lookups({
      directory: async (selector) =>
        directory(selector, selector === "0xaad3ec96" ? ["claim(address,uint256)"] : []),
    });
    const controller = new ActivityEvidence(calls);
    const publish = vi.fn();
    controller.update(input(rows), publish);
    await advance();
    expect(calls.contract).toHaveBeenCalledTimes(1);
    expect(calls.implementation).toHaveBeenCalledTimes(1);
    expect(calls.directory).toHaveBeenCalledTimes(2);
    expect(publish.mock.lastCall?.[0].get(activityEvidenceKey(selected))).toBeUndefined();
    controller.update(input([selected]), publish);
    await advance();
    expect(calls.directory).toHaveBeenCalledTimes(2);
    // Stable source misses are not reloaded. Only the unattempted directory stage remains.
    calls.contract.mockRejectedValue(new AppError("No source", "contract_abi_not_found"));
    calls.implementation.mockRejectedValue(new AppError("No source", "contract_abi_not_found"));
    await advance(60_000);
    controller.recover(activityEvidenceKey(selected));
    await advance();
    expect(calls.directory).toHaveBeenCalledTimes(3);
    const evidence = publish.mock.lastCall?.[0].get(activityEvidenceKey(selected));
    expect(summarizeTransaction(selected, { functionEvidence: evidence }).title).toBe("claim");
    const count = calls.directory.mock.calls.length;
    controller.update(input(rows), publish);
    await advance();
    expect(calls.directory).toHaveBeenCalledTimes(count);
  });

  it("reuses stable404 and successful no-match ABI stages rather than fetching them again", async () => {
    const row = proposal(
      encodeFunctionData({
        abi: parseAbi(["function redeem(address,uint256)"]),
        functionName: "redeem",
        args: [another, 9n],
      }),
    );
    let directoryAttempts = 0;
    const calls = lookups({
      contract: async () => {
        throw new AppError("Missing", "contract_abi_not_found");
      },
      implementation: async () => implementationEvidence(target, ["unrelated()"]),
      directory: async (selector) => {
        directoryAttempts++;
        if (directoryAttempts === 1) throw new AppError("Busy", "signature_lookup_rate_limited");
        return directory(selector, ["redeem(address,uint256)"]);
      },
    });
    const controller = new ActivityEvidence(calls);
    const publish = vi.fn();
    controller.update(input([row]), publish);
    await advance();
    controller.recover(activityEvidenceKey(row));
    await advance();
    expect(calls.contract).toHaveBeenCalledTimes(1);
    expect(calls.implementation).toHaveBeenCalledTimes(1);
    expect(calls.directory).toHaveBeenCalledTimes(2);
    expect(
      summarizeTransaction(row, {
        functionEvidence: publish.mock.lastCall?.[0].get(activityEvidenceKey(row)),
      }).title,
    ).toBe("redeem");
    expect(calls.directory.mock.lastCall?.[2]).toBe(true);
  });

  it("stops at the shared six-start minute fence without queuing a later retry", async () => {
    const row = proposal(toFunctionSelector("unknown()"));
    const calls = lookups();
    const controller = new ActivityEvidence(calls);
    const statuses = vi.fn<(value: ActivityEvidenceStatuses) => void>();
    controller.update(input([row]), vi.fn(), statuses);
    await advance();
    controller.recover(activityEvidenceKey(row));
    await advance();
    expect(calls.contract).toHaveBeenCalledTimes(2);
    expect(calls.implementation).toHaveBeenCalledTimes(2);
    expect(calls.directory).toHaveBeenCalledTimes(2);
    controller.recover(activityEvidenceKey(row));
    await advance(61_000);
    expect(calls.contract).toHaveBeenCalledTimes(2);
    expect(calls.implementation).toHaveBeenCalledTimes(2);
    expect(calls.directory).toHaveBeenCalledTimes(2);
    expect(statuses.mock.lastCall?.[0].get(activityEvidenceKey(row))?.pending).toBe(false);
  });

  it("cancels selected recovery on scope/hash changes and discards late evidence", async () => {
    const first = proposal(toFunctionSelector("unknown()"));
    const second = proposal(toFunctionSelector("unknown()"), "1");
    const held = deferred<ContractAbiEvidence>();
    let attempt = 0;
    const calls = lookups({
      contract: async () => {
        attempt++;
        if (attempt === 1) throw new AppError("Busy", "busy");
        return held.promise;
      },
    });
    const controller = new ActivityEvidence(calls);
    const publish = vi.fn();
    controller.update(input([first]), publish);
    await advance();
    controller.recover(activityEvidenceKey(first));
    await advance(0);
    const signal = calls.contract.mock.lastCall?.[2];
    expect(signal?.aborted).toBe(false);
    controller.update(input([second], { active: false }), publish);
    expect(signal?.aborted).toBe(true);
    const count = publish.mock.calls.length;
    held.resolve(contractEvidence(target, ["unknown()"]));
    await advance();
    expect(publish).toHaveBeenCalledTimes(count);
    controller.recover(activityEvidenceKey(first));
    await advance();
    expect(calls.contract).toHaveBeenCalledTimes(2);
  });

  it("keeps a finite recovery deadline even when a source ignores cancellation", async () => {
    const row = proposal(toFunctionSelector("unknown()"));
    const held = deferred<ContractAbiEvidence>();
    let attempt = 0;
    const calls = lookups({
      contract: async () => {
        attempt++;
        if (attempt === 1) throw new Error("Unavailable");
        return held.promise;
      },
    });
    const statuses = vi.fn<(value: ActivityEvidenceStatuses) => void>();
    const publish = vi.fn();
    const controller = new ActivityEvidence(calls);
    controller.update(input([row]), publish, statuses);
    await advance();
    controller.recover(activityEvidenceKey(row));
    await advance(25_000);
    expect(calls.contract.mock.lastCall?.[2].aborted).toBe(true);
    expect(statuses.mock.lastCall?.[0].get(activityEvidenceKey(row))).toMatchObject({
      pending: false,
      canRecover: true,
    });
    const count = publish.mock.calls.length;
    held.resolve(contractEvidence(target, ["unknown()"]));
    await advance();
    expect(publish).toHaveBeenCalledTimes(count);
    expect(calls.implementation).toHaveBeenCalledTimes(1);
  });

  it("never replaces ambiguous or incomplete evidence with a guessed unique directory result", async () => {
    const row = proposal(`0x42966c68${"00".repeat(32)}`);
    const calls = lookups({
      contract: async () =>
        contractEvidence(target, [
          "burn(uint256 amount)",
          "collate_propagate_storage(bytes16 value)",
        ]),
      directory: async (selector) => directory(selector, ["burn(uint256)"]),
    });
    const controller = new ActivityEvidence(calls);
    const statuses = vi.fn<(value: ActivityEvidenceStatuses) => void>();
    const publish = vi.fn();
    controller.update(input([row]), publish, statuses);
    await advance();
    expect(statuses.mock.lastCall?.[0].get(activityEvidenceKey(row))?.message).toContain(
      "More than one",
    );
    expect(statuses.mock.lastCall?.[0].get(activityEvidenceKey(row))?.canRecover).toBe(false);
    controller.recover(activityEvidenceKey(row));
    await advance();
    expect(calls.contract).toHaveBeenCalledTimes(1);
    expect(calls.directory).not.toHaveBeenCalled();
    expect(
      summarizeTransaction(row, {
        functionEvidence: publish.mock.lastCall?.[0].get(activityEvidenceKey(row)),
      }).title,
    ).toBe("Contract call");
  });
});

describe("recovery scope and retained evidence limits", () => {
  it("refuses a ninth retained target without new work or replenishing automatic targets", async () => {
    const rows = Array.from({ length: 9 }, (_, index) =>
      proposal(
        toFunctionSelector("unknown()"),
        String(index),
        getAddress(`0x${(index + 100).toString(16).padStart(40, "0")}`),
      ),
    );
    const calls = lookups({
      contract: async (_chain, address, _signal, refresh) => {
        if (!refresh) throw new AppError("Missing", "contract_abi_not_found");
        return contractEvidence(address, ["unknown()"]);
      },
      implementation: async () => {
        throw new AppError("Missing", "contract_abi_not_found");
      },
    });
    const controller = new ActivityEvidence(calls);
    const publish = vi.fn();
    const statuses = vi.fn<(value: ActivityEvidenceStatuses) => void>();
    controller.update(input(rows), publish, statuses);
    await advance();
    expect(calls.contract).toHaveBeenCalledTimes(2);
    expect(calls.implementation).toHaveBeenCalledTimes(2);
    await rows.slice(2, 8).reduce(async (previous, row) => {
      await previous;
      await advance(60_000);
      controller.update(input([row]), publish, statuses);
      await advance(0);
      controller.recover(activityEvidenceKey(row));
      await advance(1_000);
      expect(
        summarizeTransaction(row, {
          functionEvidence: publish.mock.lastCall?.[0].get(activityEvidenceKey(row)),
        }).title,
      ).toBe("unknown");
    }, Promise.resolve());
    const ninth = rows[8];
    if (!ninth) throw new Error("Missing ninth fixture");
    controller.update(input([ninth]), publish, statuses);
    await advance(0);
    expect(statuses.mock.lastCall?.[0].get(activityEvidenceKey(ninth))).toMatchObject({
      canRecover: false,
      message: "This account's decoding evidence limit was reached.",
    });
    const count =
      calls.contract.mock.calls.length +
      calls.implementation.mock.calls.length +
      calls.directory.mock.calls.length;
    controller.recover(activityEvidenceKey(ninth));
    controller.update(input(rows), publish, statuses);
    await advance();
    expect(
      calls.contract.mock.calls.length +
        calls.implementation.mock.calls.length +
        calls.directory.mock.calls.length,
    ).toBe(count);
    expect(calls.contract).toHaveBeenCalledTimes(8);
    expect(calls.implementation).toHaveBeenCalledTimes(2);
  });

  it("refuses stale or modified proposal keys and late recovery completion after a hash selection change", async () => {
    const row = proposal(toFunctionSelector("unknown()"));
    const changed = proposal(toFunctionSelector("unknown()"), "1");
    const held = deferred<ContractAbiEvidence>();
    let attempt = 0;
    const calls = lookups({
      contract: async () => {
        attempt++;
        if (attempt === 1) throw new Error("Unavailable");
        return held.promise;
      },
    });
    const controller = new ActivityEvidence(calls);
    const publish = vi.fn();
    controller.update(input([row]), publish);
    await advance();
    controller.recover(activityEvidenceKey(changed));
    await advance(0);
    expect(calls.contract).toHaveBeenCalledTimes(1);
    controller.recover(activityEvidenceKey(row));
    await advance(0);
    const signal = calls.contract.mock.lastCall?.[2];
    controller.update(input([changed]), publish);
    await advance(0);
    expect(signal?.aborted).toBe(true);
    const count = publish.mock.calls.length;
    held.resolve(contractEvidence(target, ["unknown()"]));
    await advance();
    expect(publish.mock.calls.length).toBe(count);
    expect(publish.mock.lastCall?.[0].get(activityEvidenceKey(changed))).toBeUndefined();
    controller.recover(activityEvidenceKey(row));
    await advance();
    expect(calls.contract).toHaveBeenCalledTimes(2);
  });

  it("invalidates an old controller when another owner replaces the shared account generation", async () => {
    const row = proposal(toFunctionSelector("unknown()"));
    const contexts: NonNullable<ConstructorParameters<typeof ActivityEvidence>[1]> = new Map();
    const admission = { starts: [] as number[] };
    const calls = lookups();
    const oldController = new ActivityEvidence(calls, contexts, admission);
    oldController.update(input([row]), vi.fn());
    await advance();
    const next = new ActivityEvidence(calls, contexts, admission);
    next.update(input([row], { generation: "next-generation" }), vi.fn());
    await advance();
    const count = calls.contract.mock.calls.length;
    oldController.recover(activityEvidenceKey(row));
    await advance();
    expect(calls.contract).toHaveBeenCalledTimes(count);
  });
});

describe("recovery dispatch ownership", () => {
  it("coalesces two recovery clicks and preserves600ms dispatch spacing", async () => {
    const row = proposal(toFunctionSelector("unknown()"));
    const times: number[] = [];
    const failure = async () => {
      times.push(Date.now());
      throw new Error("Unavailable");
    };
    const calls = lookups({ contract: failure, implementation: failure, directory: failure });
    const controller = new ActivityEvidence(calls);
    controller.update(input([row]), vi.fn());
    await advance();
    controller.recover(activityEvidenceKey(row));
    controller.recover(activityEvidenceKey(row));
    await advance(0);
    expect(times).toHaveLength(4);
    await advance(599);
    expect(times).toHaveLength(4);
    await advance(1);
    expect(times).toHaveLength(5);
    await advance(600);
    expect(times).toHaveLength(6);
    expect(
      times.every((time, index) => index === 0 || time - (times[index - 1] ?? time) >= 600),
    ).toBe(true);
    await advance(60_000);
    expect(times).toHaveLength(6);
  });

  it("does not downgrade incomplete ABI evidence to a directory guess", async () => {
    const row = proposal(toFunctionSelector("unknown()"));
    const calls = lookups({
      contract: async () =>
        contractAbiEvidenceSchema.parse({
          ...contractEvidence(target, ["unknown()"]),
          complete: false,
          issues: ["Some ABI functions were malformed or unsupported."],
        }),
      directory: async (selector) => directory(selector, ["unknown()"]),
    });
    const statuses = vi.fn<(value: ActivityEvidenceStatuses) => void>();
    const controller = new ActivityEvidence(calls);
    const publish = vi.fn();
    controller.update(input([row]), publish, statuses);
    await advance();
    expect(statuses.mock.lastCall?.[0].get(activityEvidenceKey(row))).toMatchObject({
      canRecover: false,
      message: "Decoding evidence is incomplete. Review the original transaction.",
    });
    controller.recover(activityEvidenceKey(row));
    await advance();
    expect(calls.contract).toHaveBeenCalledTimes(1);
    expect(calls.directory).not.toHaveBeenCalled();
    expect(
      summarizeTransaction(row, {
        functionEvidence: publish.mock.lastCall?.[0].get(activityEvidenceKey(row)),
      }).title,
    ).toBe("Contract call");
  });
});

it("shares the manual minute fence across different mounted Safe accounts", async () => {
  const first = proposal(toFunctionSelector("unknown()"));
  const otherScope: ActivityEvidenceInput["scope"] = { chainId: 1, safe: another };
  const second = proposal(toFunctionSelector("unknown()"), "0", target, 0, otherScope);
  const contexts: NonNullable<ConstructorParameters<typeof ActivityEvidence>[1]> = new Map();
  const admission = { starts: [] as number[] };
  const calls = lookups();
  const firstOwner = new ActivityEvidence(calls, contexts, admission);
  const secondOwner = new ActivityEvidence(calls, contexts, admission);
  firstOwner.update(input([first]), vi.fn());
  await advance();
  secondOwner.update(input([second], { scope: otherScope }), vi.fn());
  await advance();
  expect(calls.contract).toHaveBeenCalledTimes(2);
  expect(calls.implementation).toHaveBeenCalledTimes(2);
  expect(calls.directory).toHaveBeenCalledTimes(2);
  firstOwner.recover(activityEvidenceKey(first));
  secondOwner.recover(activityEvidenceKey(second));
  await advance(60_000);
  expect(calls.contract).toHaveBeenCalledTimes(2);
  expect(calls.implementation).toHaveBeenCalledTimes(2);
  expect(calls.directory).toHaveBeenCalledTimes(2);
});

it("clears both evidence and status when the32-account context limit refuses a new scope", async () => {
  const contexts: NonNullable<ConstructorParameters<typeof ActivityEvidence>[1]> = new Map();
  const calls = lookups();
  const statuses = vi.fn<(value: ActivityEvidenceStatuses) => void>();
  const publish = vi.fn();
  const row = proposal(toFunctionSelector("unknown()"));
  const controller = new ActivityEvidence(calls, contexts);
  controller.update(input([row]), publish, statuses);
  await advance();
  expect(statuses.mock.lastCall?.[0].size).toBe(1);
  const filler = new ActivityEvidence(calls, contexts);
  for (let index = 0; index < 31; index++) {
    filler.update(
      input([], {
        scope: {
          chainId: 1,
          safe: getAddress(`0x${(index + 2000).toString(16).padStart(40, "0")}`),
        },
      }),
      () => {},
    );
  }
  const count = calls.contract.mock.calls.length;
  controller.update(input([], { scope: { chainId: 1, safe: another } }), publish, statuses);
  expect(publish.mock.lastCall?.[0].size).toBe(0);
  expect(statuses.mock.lastCall?.[0].size).toBe(0);
  controller.recover(activityEvidenceKey(row));
  await advance();
  expect(calls.contract).toHaveBeenCalledTimes(count);
});

it("does not publish a held old generation when its terminal deadline fires after another owner replaces the context", async () => {
  const row = proposal(toFunctionSelector("unknown()"));
  const held = deferred<ContractAbiEvidence>();
  const contexts: NonNullable<ConstructorParameters<typeof ActivityEvidence>[1]> = new Map();
  let attempt = 0;
  const calls = lookups({
    contract: async () => {
      attempt++;
      if (attempt === 1) return held.promise;
      throw new Error("Unavailable");
    },
  });
  const oldPublish = vi.fn();
  const oldStatus = vi.fn<(value: ActivityEvidenceStatuses) => void>();
  const oldOwner = new ActivityEvidence(calls, contexts);
  oldOwner.update(input([row]), oldPublish, oldStatus);
  await advance(0);
  const publications = oldPublish.mock.calls.length;
  const statuses = oldStatus.mock.calls.length;
  const nextOwner = new ActivityEvidence(calls, contexts);
  nextOwner.update(input([row], { generation: "replacement-generation" }), vi.fn());
  await advance(25_000);
  expect(oldPublish).toHaveBeenCalledTimes(publications);
  expect(oldStatus).toHaveBeenCalledTimes(statuses);
  held.resolve(contractEvidence(target, ["unknown()"]));
  await advance();
  expect(oldPublish).toHaveBeenCalledTimes(publications);
  expect(oldStatus).toHaveBeenCalledTimes(statuses);
});
