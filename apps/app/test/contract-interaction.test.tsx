import { describe, expect, it } from "vitest";
import type { Hex } from "viem";
import { renderToStaticMarkup } from "react-dom/server";
import {
  normalizeContractAbi,
  contractAbiEvidenceSchema,
  createProposal,
  decodeProposal,
  type ContractAbiEvidence,
} from "@safu/core";
import { encodeContractCall } from "@safu/core/contract-call";
import { ContractAbiCandidates } from "../src/components/ContractAbiCandidates.js";
import { ContractInteraction } from "../src/components/ContractInteraction.js";
import { emptyContractDraft } from "../src/contract-draft.js";
import { functionArgumentText } from "../src/function-argument.js";

const safe = "0x1111111111111111111111111111111111111111";
const target = "0x2222222222222222222222222222222222222222";
const hash: Hex = `0x${"11".repeat(32)}`;
const evidence = contractAbiEvidenceSchema.parse({
  ...normalizeContractAbi([
    {
      type: "function",
      name: "changeMetadata",
      inputs: [
        { name: "nextDecimals", type: "uint8" },
        { name: "nextSymbol", type: "string" },
      ],
    },
  ]),
  schemaVersion: "safu.contract-abi.v1",
  chainId: 31337,
  address: target,
  blockNumber: "123",
  blockHash: hash,
  runtimeCodeHash: hash,
  source: {
    provider: "sourcify",
    matchId: "1",
    runtimeMatch: "exact_match",
    retrievedAt: "2026-10-15T00:00:00Z",
  },
});
const encoded = encodeContractCall(
  {
    chainId: 31337,
    address: target,
    signature: "changeMetadata(uint8,string)",
    values: ["8", "NEXT"],
  },
  evidence,
);
const proposal = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    to: target,
    value: "0",
    data: encoded.data,
    operation: 0,
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: "0x0000000000000000000000000000000000000000",
    refundReceiver: "0x0000000000000000000000000000000000000000",
    nonce: "0",
  },
});
const call = decodeProposal(proposal).root;
function renderSeed(seed: ContractAbiEvidence, path: number[] = []) {
  return renderToStaticMarkup(
    <ContractAbiCandidates
      chainId={31337}
      proposalHash={proposal.safeTxHash}
      call={{ ...call, path }}
      frozenEvidence={seed}
    />,
  );
}

describe("contract form review evidence boundary", () => {
  it("preserves nested JSON layout and distinguishes literal escapes from encoded controls", () => {
    expect(functionArgumentText({ type: "string", value: "\\u202e" })).toBe('"\\\\u202e"');
    expect(functionArgumentText({ type: "string", value: "\u202e" })).toBe('"\\u202e"');
    expect(functionArgumentText({ type: "string[]", value: ["\u202e", "a\nb"] })).toBe(
      '[\n  "\\u202e",\n  "a\\nb"\n]',
    );
    expect(functionArgumentText({ type: "uint256", value: "123" })).toBe("123");
    expect(functionArgumentText({ type: "bool", value: false })).toBe("false");
  });
  it("shows text as quoted data with visible control and direction-format escapes", () => {
    const value = "amount=\u202e4321\u202c\u0000\nEND\u{e0001}\u0085\u2028\u2029";
    const next = encodeContractCall(
      {
        chainId: 31337,
        address: target,
        signature: "changeMetadata(uint8,string)",
        values: ["8", value],
      },
      evidence,
    );
    const nextProposal = createProposal({
      chainId: proposal.chainId,
      safe: proposal.safe,
      transaction: { ...proposal.transaction, data: next.data },
    });
    const markup = renderToStaticMarkup(
      <ContractAbiCandidates
        chainId={31337}
        proposalHash={nextProposal.safeTxHash}
        call={decodeProposal(nextProposal).root}
        frozenEvidence={next.evidence}
      />,
    );
    expect(markup).toContain(
      "&quot;amount=\\u202e4321\\u202c\\u0000\\nEND\\udb40\\udc01\\u0085\\u2028\\u2029&quot;",
    );
    for (const point of [0, 0x202c, 0x202e, 0xe0001, 0x85, 0x2028, 0x2029])
      expect(markup).not.toContain(String.fromCodePoint(point));
    expect(next.arguments[1]?.value).toBe(value);
    expect(next.data).not.toContain("\\u202e");
  });
  it("uses the same exact-value disclosures for a frozen ABI's named address and bytes", () => {
    const seed = contractAbiEvidenceSchema.parse({
      ...evidence,
      ...normalizeContractAbi([
        {
          type: "function",
          name: "claimRewards",
          inputs: [
            { name: "account", type: "address" },
            { name: "payload", type: "bytes" },
          ],
        },
      ]),
    });
    const payload = `0x${"ab".repeat(128)}`;
    const next = encodeContractCall(
      {
        chainId: 31337,
        address: target,
        signature: "claimRewards(address,bytes)",
        values: [safe, payload],
      },
      seed,
    );
    const nextProposal = createProposal({
      chainId: proposal.chainId,
      safe: proposal.safe,
      transaction: { ...proposal.transaction, data: next.data },
    });
    const markup = renderToStaticMarkup(
      <ContractAbiCandidates
        chainId={31337}
        proposalHash={nextProposal.safeTxHash}
        call={decodeProposal(nextProposal).root}
        frozenEvidence={next.evidence}
      />,
    );
    expect(markup).toContain(
      `aria-label="Show full address for ${safe}. account, argument 1 (address)"`,
    );
    expect(markup).toContain(`>${safe}</pre>`);
    expect(markup).toContain(">account <code>address</code>");
    expect(markup).toContain("128 bytes · Show full value");
    expect(markup).toContain(`>${payload}</pre>`);
    expect(markup).toContain('<details class="decoded-argument-disclosure intent-argument-value">');
    expect(markup).not.toContain('data-testid="lookup-contract-abi"');
    expect(markup).toContain("not its behavior or the transaction");
  });
  it("distinguishes equal sibling values and repeated ABI labels without changing exact data", () => {
    const seed = contractAbiEvidenceSchema.parse({
      ...evidence,
      ...normalizeContractAbi([
        {
          type: "function",
          name: "compare",
          inputs: [
            { name: "account", type: "address" },
            { name: "account", type: "address" },
            { name: "left", type: "bytes" },
            { name: "right", type: "bytes" },
            { name: "count", type: "uint256" },
          ],
        },
      ]),
    });
    const payload = `0x${"ab".repeat(128)}`;
    const next = encodeContractCall(
      {
        chainId: 31337,
        address: target,
        signature: "compare(address,address,bytes,bytes,uint256)",
        values: [safe, safe, payload, payload, "7"],
      },
      seed,
    );
    const nextProposal = createProposal({
      chainId: proposal.chainId,
      safe: proposal.safe,
      transaction: { ...proposal.transaction, data: next.data },
    });
    const markup = renderToStaticMarkup(
      <ContractAbiCandidates
        chainId={31337}
        proposalHash={nextProposal.safeTxHash}
        call={decodeProposal(nextProposal).root}
        frozenEvidence={next.evidence}
      />,
    );
    for (const index of [1, 2]) {
      expect(markup).toContain(
        `aria-label="Show full address for ${safe}. account, argument ${index} (address)"`,
      );
      expect(markup).toContain(
        `aria-label="account, argument ${index} (address). Select exact value to copy."`,
      );
    }
    for (const [label, index] of [
      ["left", 3],
      ["right", 4],
    ]) {
      expect(markup).toContain(
        `aria-label="${label}, argument ${index} (bytes). 128 bytes · Show full value"`,
      );
      expect(markup).toContain(
        `aria-label="${label}, argument ${index} (bytes). Select exact value to copy."`,
      );
    }
    expect(markup).toContain(
      'aria-label="count, argument 5 (uint256). Select exact value to copy.">7</pre>',
    );
    expect(markup.split(`>${safe}</pre>`)).toHaveLength(3);
    expect(markup.split(`>${payload}</pre>`)).toHaveLength(3);
    expect(markup).not.toContain('class="decoded-argument-disclosure" open');
    expect(markup).toContain("not its behavior or the transaction");
    expect(markup).not.toContain('data-testid="lookup-contract-abi"');
  });
  it("locally decodes the composed calldata from frozen evidence without requiring another lookup", () => {
    const markup = renderSeed(encoded.evidence);
    expect(markup).toContain('data-testid="contract-abi-result"');
    expect(markup).toContain("nextDecimals");
    expect(markup).toContain("NEXT");
    expect(markup).toContain("123");
    expect(markup).not.toContain('data-testid="lookup-contract-abi"');
    expect(markup).toContain("Edit the transaction to refresh it.");
  });
  it("refuses a frozen association for another chain or address without blocking raw review", () => {
    expect(renderSeed({ ...evidence, chainId: 1 })).not.toContain(
      'data-testid="contract-abi-result"',
    );
    expect(renderSeed({ ...evidence, address: safe })).not.toContain(
      'data-testid="contract-abi-result"',
    );
  });
  it("does not project a root form association into nested unverified batch calls", () => {
    expect(renderSeed(evidence, [0])).not.toContain('data-testid="contract-abi-result"');
  });
  it("does not call lookup or navigation handlers during an empty form render", () => {
    const unexpected = () => {
      throw new Error("Unexpected form action");
    };
    const markup = renderToStaticMarkup(
      <ContractInteraction
        safe={{
          chainId: 31337,
          safe,
          version: "1.5.0",
          blockNumber: "123",
          nonce: "0",
          owners: [safe],
          threshold: 1,
        }}
        draft={emptyContractDraft()}
        disabled={false}
        onChange={unexpected}
        onLookupResult={unexpected}
        onReview={unexpected}
      />,
    );
    expect(markup).not.toContain('id="contract-function"');
    expect(markup).toContain("Look up ABI");
  });
});
