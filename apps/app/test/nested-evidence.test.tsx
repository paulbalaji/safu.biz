import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  analyzeTransaction,
  createProposal,
  decodeProposal,
  contractAbiEvidenceSchema,
  normalizeContractAbi,
  type FunctionSignatures,
} from "@safu/core";
import { encodeFunctionData, keccak256, parseAbi, toFunctionSelector, zeroAddress } from "viem";
import {
  ActivityEvidence,
  type ActivityEvidenceInput,
  type ActivityEvidenceLookups,
  type ActivityEvidenceMap,
} from "../src/use-activity-evidence.js";
import { nestedFunctionCandidates, reviewNestedCalls } from "../src/activity-interpretation.js";
import { TransactionExplanation } from "../src/components/TransactionExplanation.js";
import { ContractAbiCandidates } from "../src/components/ContractAbiCandidates.js";
import { FunctionSignatureCandidates } from "../src/components/FunctionSignatureCandidates.js";
import {
  nestedProposal,
  nestedSafe,
  nestedTarget,
  packedNestedBatch,
  packedNestedCall,
} from "./nested-decoding-fixture.js";

const signature = "claimRewards(address,address,bytes)";
const claim = (bytes: `0x${string}` = "0x1234") =>
  encodeFunctionData({
    abi: parseAbi(["function claimRewards(address,address,bytes)"]),
    args: [nestedSafe, nestedTarget, bytes],
  });
const packet: FunctionSignatures = {
  schemaVersion: "safu.function-signatures.v1",
  selector: "0x5d0b5205",
  source: "4byte.directory",
  retrievedAt: "2026-10-18T00:00:00Z",
  complete: true,
  signatures: [{ signature, sourceRecordId: "1187006" }],
};
function lookups(directory = async (_selector: string, _signal: AbortSignal) => packet) {
  return {
    contract: vi.fn(async () => {
      throw new Error("No automatic child ABI");
    }),
    implementation: vi.fn(async () => {
      throw new Error("No child proxy resolution");
    }),
    directory: vi.fn(directory),
  } satisfies ActivityEvidenceLookups;
}
const input = (
  proposal: ReturnType<typeof nestedProposal>,
  extra: Partial<ActivityEvidenceInput> = {},
): ActivityEvidenceInput => ({
  active: true,
  scope: { chainId: 1, safe: nestedSafe },
  generation: "generation:epoch",
  proposals: [proposal],
  nestedReview: true,
  ...extra,
});
const advance = () => vi.advanceTimersByTimeAsync(3000);
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("decodes independently packed children and rebinds one packet to distinct exact bytes", async () => {
  const proposal = nestedProposal([packedNestedCall(claim()), packedNestedCall(claim("0xabcd"))]);
  const calls = lookups();
  const publish = vi.fn();
  new ActivityEvidence(calls).update(input(proposal), publish);
  await advance();
  expect(calls.directory).toHaveBeenCalledExactlyOnceWith("0x5d0b5205", expect.any(AbortSignal));
  expect(calls.contract).not.toHaveBeenCalled();
  expect(calls.implementation).not.toHaveBeenCalled();
  const map: ActivityEvidenceMap = publish.mock.lastCall?.[0];
  expect(
    reviewNestedCalls(proposal).map(
      ({ call }) =>
        nestedFunctionCandidates(proposal, call, map)?.decoded.candidates[0]?.arguments[2]?.value,
    ),
  ).toEqual(["0x1234", "0xabcd"]);
  expect(decodeProposal(proposal).root.children?.map((call) => call.path)).toEqual([[0], [1]]);
});

it("refuses cross-root/path/target/operation/value/calldata binding without pretending children are proposals", () => {
  const proposal = nestedProposal([packedNestedCall(claim())]);
  const [entry] = reviewNestedCalls(proposal);
  if (!entry) throw new Error("Missing child");
  const map: ActivityEvidenceMap = new Map([[entry.key, { kind: "directory", evidence: packet }]]);
  const changed: Array<typeof entry.call> = [
    { ...entry.call, path: [1] },
    { ...entry.call, to: nestedSafe },
    { ...entry.call, operation: 1 as const },
    { ...entry.call, value: "1" },
    { ...entry.call, data: claim("0x01") },
  ];
  for (const call of changed) expect(nestedFunctionCandidates(proposal, call, map)).toBeUndefined();
  expect(
    nestedFunctionCandidates(nestedProposal([packedNestedCall(claim())], "8"), entry.call, map),
  ).toBeUndefined();
  expect(nestedFunctionCandidates({ ...proposal, chainId: 2 }, entry.call, map)).toBeUndefined();
  expect(
    nestedFunctionCandidates({ ...proposal, safe: nestedTarget }, entry.call, map),
  ).toBeUndefined();
  expect(() =>
    reviewNestedCalls({ ...proposal, transaction: { ...proposal.transaction, data: "0x" } }),
  ).toThrow();
});

it("retains full calldata refusal, incomplete packets and collision ambiguity", () => {
  const proposal = nestedProposal([packedNestedCall(claim()), packedNestedCall(`${claim()}00`)]);
  const entries = reviewNestedCalls(proposal);
  const map: ActivityEvidenceMap = new Map(
    entries.map(({ key }) => [key, { kind: "directory", evidence: packet }]),
  );
  expect(
    entries.map(
      ({ call }) => nestedFunctionCandidates(proposal, call, map)?.decoded.candidates.length,
    ),
  ).toEqual([1, 0]);
  const first = entries[0];
  if (!first) throw new Error("Missing child");
  const incomplete: ActivityEvidenceMap = new Map([
    [first.key, { kind: "directory", evidence: { ...packet, complete: false } }],
  ]);
  expect(nestedFunctionCandidates(proposal, first.call, incomplete)?.decoded.complete).toBe(false);
  // Public selector collision: the zero word fits both full argument encodings.
  const collision: FunctionSignatures = {
    ...packet,
    selector: "0x42966c68",
    signatures: [
      { signature: "burn(uint256)", sourceRecordId: "1" },
      { signature: "collate_propagate_storage(bytes16)", sourceRecordId: "2" },
    ],
  };
  const data = `0x42966c68${"0".repeat(64)}` as const;
  const canonical = nestedProposal([packedNestedCall(data)]);
  const node = reviewNestedCalls(canonical)[0];
  if (!node) throw new Error("Missing child");
  expect(
    nestedFunctionCandidates(
      canonical,
      node.call,
      new Map([[node.key, { kind: "directory", evidence: collision }]]),
    )?.decoded.candidates,
  ).toHaveLength(2);
});

it("skips built-in/admin/zero/delegate/deeper children and refuses an incomplete parent", () => {
  const transfer = encodeFunctionData({
    abi: parseAbi(["function transfer(address,uint256)"]),
    args: [nestedSafe, 1n],
  });
  const admin = encodeFunctionData({
    abi: parseAbi(["function transferOwnership(address)"]),
    args: [nestedTarget],
  });
  const proposal = nestedProposal([
    packedNestedCall(transfer),
    packedNestedCall(admin),
    packedNestedCall(claim(), zeroAddress),
    packedNestedCall(claim(), nestedTarget, 1),
    packedNestedCall(packedNestedBatch([packedNestedCall(claim())])),
    packedNestedCall(claim()),
  ]);
  expect(reviewNestedCalls(proposal).map(({ call }) => call.path)).toEqual([[5]]);
  const malformed = nestedProposal([packedNestedCall(claim()), "00"]);
  expect(decodeProposal(malformed).root.status).toBe("incomplete");
  expect(reviewNestedCalls(malformed)).toEqual([]);
});

it("caps selected child rows at40 while preserving encoded paths", () => {
  for (const count of [1, 2, 39, 40, 41, 80, 127]) {
    const proposal = nestedProposal(
      Array.from({ length: count }, () => packedNestedCall(toFunctionSelector("first()"))),
    );
    expect(reviewNestedCalls(proposal).map(({ call }) => call.path[0])).toEqual(
      Array.from({ length: Math.min(40, count) }, (_, index) => index),
    );
  }
});

it("does not bypass the128-node tree cap or the single selected Review input", async () => {
  const proposal = nestedProposal(
    Array.from({ length: 128 }, () => packedNestedCall(toFunctionSelector("first()"))),
  );
  expect(reviewNestedCalls(proposal)).toEqual([]);
  const calls = lookups();
  const publish = vi.fn();
  const one = nestedProposal([packedNestedCall(claim())]);
  new ActivityEvidence(calls).update(input(one, { proposals: [one, one] }), publish);
  await advance();
  expect(calls.directory).not.toHaveBeenCalled();
});

it("shares spent generation directory capacity with ordinary activity and never replenishes on new proposal", async () => {
  const calls = lookups(async (selector) => ({ ...packet, selector, signatures: [] }));
  const controller = new ActivityEvidence(calls);
  const publish = vi.fn();
  const batch = nestedProposal([
    packedNestedCall(toFunctionSelector("first()")),
    packedNestedCall(toFunctionSelector("second()")),
    packedNestedCall(claim()),
  ]);
  const root = createProposal({
    chainId: batch.chainId,
    safe: batch.safe,
    transaction: {
      ...batch.transaction,
      to: nestedTarget,
      operation: 0,
      data: toFunctionSelector("first()"),
    },
  });
  controller.update(input(root, { nestedReview: false }), publish);
  await advance();
  controller.update(input(batch), publish);
  await advance();
  expect(calls.directory.mock.calls.map(([selector]) => selector)).toEqual([
    toFunctionSelector("first()"),
    toFunctionSelector("second()"),
  ]);
  controller.stop();
  await vi.advanceTimersByTimeAsync(120_000);
  controller.update(input(nestedProposal([packedNestedCall(claim())], "8")), publish);
  await advance();
  expect(calls.directory).toHaveBeenCalledTimes(2);
});

it("aborts old work, discards late packets and retains the active deadline across root replacements", async () => {
  let finish: ((value: FunctionSignatures) => void) | undefined;
  const calls = lookups(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const controller = new ActivityEvidence(calls);
  const publish = vi.fn();
  const proposal = nestedProposal([packedNestedCall(claim())]);
  controller.update(input(proposal), publish);
  await vi.advanceTimersByTimeAsync(20_000);
  const oldSignal = calls.directory.mock.calls[0]?.[1];
  expect(oldSignal?.aborted).toBe(false);
  controller.update(
    input(nestedProposal([packedNestedCall(toFunctionSelector("second()"))], "8")),
    publish,
  );
  expect(oldSignal?.aborted).toBe(true);
  finish?.(packet);
  await vi.advanceTimersByTimeAsync(5001);
  expect(calls.directory.mock.calls[1]?.[1].aborted).toBe(true);
  expect([...publish.mock.calls].flatMap(([value]) => [...value.values()])).toEqual([]);
  controller.stop();
});

it("keeps the inactive controller request-free and reuses completed evidence on resume", async () => {
  const calls = lookups(async () => packet);
  const controller = new ActivityEvidence(calls);
  const publish = vi.fn();
  const proposal = nestedProposal([packedNestedCall(claim())]);
  controller.update(input(proposal, { active: false }), publish);
  await advance();
  expect(calls.directory).not.toHaveBeenCalled();
  controller.update(input(proposal), publish);
  await advance();
  controller.update(input(proposal, { active: false }), publish);
  await vi.advanceTimersByTimeAsync(120_000);
  controller.update(input(proposal), publish);
  await advance();
  expect(calls.directory).toHaveBeenCalledTimes(1);
  controller.stop();
});

it("consumes a failed optional lookup without retrying or altering the canonical proposal", async () => {
  const calls = lookups(async () => {
    throw new Error("Unavailable directory");
  });
  const controller = new ActivityEvidence(calls);
  const publish = vi.fn();
  const proposal = nestedProposal([packedNestedCall(claim())]);
  const before = JSON.stringify(proposal);
  controller.update(input(proposal), publish);
  await advance();
  controller.update(input(proposal), publish);
  await advance();
  expect(calls.directory).toHaveBeenCalledTimes(1);
  expect(publish.mock.lastCall?.[0].size).toBe(0);
  expect(JSON.stringify(proposal)).toBe(before);
  controller.stop();
});

it("aborts paused work and ignores its late packet while a later session uses only remaining capacity", async () => {
  let finish: ((value: FunctionSignatures) => void) | undefined;
  const calls = lookups(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const controller = new ActivityEvidence(calls);
  const publish = vi.fn();
  const proposal = nestedProposal([packedNestedCall(claim())]);
  controller.update(input(proposal), publish);
  await vi.advanceTimersByTimeAsync(20_000);
  const oldSignal = calls.directory.mock.calls[0]?.[1];
  controller.update(input(proposal, { active: false }), publish);
  expect(oldSignal?.aborted).toBe(true);
  finish?.(packet);
  await vi.advanceTimersByTimeAsync(120_000);
  controller.update(
    input(nestedProposal([packedNestedCall(toFunctionSelector("second()"))], "8")),
    publish,
  );
  await advance();
  expect(calls.directory).toHaveBeenCalledTimes(2);
  expect(calls.directory.mock.calls[1]?.[1].aborted).toBe(false);
  expect([...publish.mock.calls].flatMap(([value]) => [...value.values()])).toEqual([]);
  await vi.advanceTimersByTimeAsync(22_001);
  expect(calls.directory.mock.calls[1]?.[1].aborted).toBe(true);
  controller.stop();
  controller.update(
    input(nestedProposal([packedNestedCall(toFunctionSelector("third()"))], "9")),
    publish,
  );
  await advance();
  expect(calls.directory).toHaveBeenCalledTimes(2);
  controller.stop();
});

it("retains shared minute admission and scope/generation separation", async () => {
  const admission = { starts: Array.from({ length: 6 }, () => Date.now()) };
  const calls = lookups();
  const controller = new ActivityEvidence(calls, new Map(), admission);
  const publish = vi.fn();
  controller.update(input(nestedProposal([packedNestedCall(claim())])), publish);
  await vi.advanceTimersByTimeAsync(25_001);
  expect(calls.directory).not.toHaveBeenCalled();
  controller.stop();
  await vi.advanceTimersByTimeAsync(60_000);
  controller.update(input(nestedProposal([packedNestedCall(claim())])), publish);
  await advance();
  expect(calls.directory).toHaveBeenCalledTimes(1);
  controller.update(
    input(nestedProposal([packedNestedCall(claim())]), { scope: { chainId: 2, safe: nestedSafe } }),
    publish,
  );
  await advance();
  expect(calls.directory).toHaveBeenCalledTimes(1);
  expect(publish.mock.lastCall?.[0].size).toBe(0);
});

it("labels closed child summaries and reuses evidence in manual presentation without effects", () => {
  const proposal = nestedProposal([packedNestedCall(claim())]);
  const entries = reviewNestedCalls(proposal);
  const map: ActivityEvidenceMap = new Map(
    entries.map(({ key }) => [key, { kind: "directory", evidence: packet }]),
  );
  const html = renderToStaticMarkup(
    <TransactionExplanation
      explanation={analyzeTransaction(proposal).explanation}
      nestedEvidence={map}
    />,
  );
  expect(html).toContain("claimRewards");
  expect(html).toContain("Directory candidate");
  expect(html).not.toContain('class="explanation-child" open');
  const details = renderToStaticMarkup(
    <FunctionSignatureCandidates data={claim()} chainId={1} evidence={packet} />,
  );
  expect(details).toContain(signature);
  expect(details).toContain("Unverified function candidates");
  expect(details).toContain("0x1234");
  expect(details).toContain(
    'aria-label="Argument 3 (bytes). Select exact value to copy.">0x1234</pre>',
  );
  expect(details.match(/class="decoded-argument-value"/g)).toHaveLength(3);
  expect(
    details.match(/class="decoded-argument-disclosure decoded-argument-address"/g),
  ).toHaveLength(2);
  for (const [index, address] of [nestedSafe, nestedTarget].entries()) {
    expect(details).toContain(
      `aria-label="Show full address for ${address}. Argument ${index + 1} (address)"`,
    );
    expect(details).toContain(`>${address}</pre>`);
  }
});

it("strong manual ABI evidence keeps exact target binding and prevents directory-only naming", () => {
  const proposal = nestedProposal([packedNestedCall(claim())]);
  const entry = reviewNestedCalls(proposal)[0];
  if (!entry) throw new Error("Missing child");
  const abi = contractAbiEvidenceSchema.parse({
    schemaVersion: "safu.contract-abi.v1",
    chainId: 1,
    address: nestedTarget,
    blockNumber: "1",
    blockHash: `0x${"ab".repeat(32)}`,
    runtimeCodeHash: keccak256("0x6000"),
    ...normalizeContractAbi(parseAbi([`function ${signature}`])),
    source: {
      provider: "sourcify",
      matchId: "1",
      runtimeMatch: "exact_match",
      retrievedAt: packet.retrievedAt,
    },
  });
  const map: ActivityEvidenceMap = new Map([[entry.key, { kind: "contract", evidence: abi }]]);
  const html = renderToStaticMarkup(
    <TransactionExplanation
      explanation={analyzeTransaction(proposal).explanation}
      nestedEvidence={map}
    />,
  );
  expect(html).toContain("Target ABI candidate");
  expect(html).not.toContain("Directory candidate");
  const reopened = renderToStaticMarkup(
    <ContractAbiCandidates
      chainId={1}
      proposalHash={proposal.safeTxHash}
      call={entry.call}
      observedEvidence={abi}
    />,
  );
  expect(reopened).toContain('data-testid="contract-abi-result"');
  expect(reopened).toContain("Refresh contract ABI");
  expect(reopened).toContain(signature);
  const refused = renderToStaticMarkup(
    <ContractAbiCandidates
      chainId={1}
      proposalHash={proposal.safeTxHash}
      call={entry.call}
      observedEvidence={{ ...abi, address: nestedSafe }}
    />,
  );
  expect(refused).not.toContain('data-testid="contract-abi-result"');
  expect(
    nestedFunctionCandidates(
      proposal,
      entry.call,
      new Map([[entry.key, { kind: "contract", evidence: { ...abi, address: nestedSafe } }]]),
    ),
  ).toBeUndefined();
});
