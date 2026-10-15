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
        onReview={unexpected}
      />,
    );
    expect(markup).not.toContain('id="contract-function"');
    expect(markup).toContain("Look up ABI");
  });
});
