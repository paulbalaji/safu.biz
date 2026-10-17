import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createProposal, type SafeStateSnapshot } from "@safu/core";
import { safeImportPageSchema } from "@safu/core/safe-import";
import { zeroAddress } from "viem";
import { OverviewPending } from "../src/components/OverviewPending.js";
const safe = "0x1111111111111111111111111111111111111111";
const target = "0x2222222222222222222222222222222222222222";
const state: SafeStateSnapshot = {
  chainId: 1,
  safe,
  nonce: "7",
  version: "1.5.0",
  owners: [target],
  threshold: 1,
  blockNumber: "123",
};
function page(
  nonces: number[],
  status: "ok" | "unsupported" = "ok",
  submissionDate: string | null = null,
) {
  return safeImportPageSchema.parse({
    schemaVersion: "safu.safe-import.v1",
    chainId: 1,
    safe,
    kind: "pending",
    offset: 0,
    source: "safe-transaction-service",
    retrievedAt: "2026-10-17T12:00:00Z",
    status,
    coverage: "source-page",
    examined: nonces.length,
    rejected: 0,
    duplicates: 0,
    hasMore: false,
    nextOffset: null,
    rows: nonces.map((nonce) => ({
      proposal: createProposal({
        chainId: 1,
        safe,
        transaction: {
          to: target,
          value: "1000000000000000000",
          data: "0x",
          operation: 0,
          nonce: String(nonce),
          safeTxGas: "0",
          baseGas: "0",
          gasPrice: "0",
          gasToken: zeroAddress,
          refundReceiver: zeroAddress,
        },
      }),
      approvalCandidates: [],
      examinedApprovals: 0,
      invalidApprovals: 0,
      unsupportedApprovals: 0,
      source: {
        isExecuted: false,
        isSuccessful: null,
        transactionHash: null,
        blockNumber: null,
        submissionDate,
        executionDate: null,
      },
    })),
  });
}
function render(pages = [page([7, 8])], importing = false, selected = state) {
  return renderToStaticMarkup(
    <OverviewPending
      safe={selected}
      account={{ chainId: 1, safe, pages }}
      tokens={[]}
      currency={{ nativeCurrencySymbol: "ETH", nativeCurrencyDecimals: 18 }}
      importing={importing}
      automaticEvidence={false}
      evidenceGeneration="test"
      onOpen={() => {}}
      onTransaction={() => {}}
    />,
  );
}
describe("overview pending actions", () => {
  it.each([
    ["2026-10-17T11:58:00Z", "2m ago"],
    ["2026-10-18T12:00:00Z", "Future source date"],
  ])("qualifies the source date %s without replacing exact transaction context", (date, age) => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-10-17T12:00:00Z"));
    try {
      const markup = render([page([7], "ok", date)]);
      expect(markup).toContain(age);
      expect(markup).toContain(`dateTime="${date}"`);
      expect(markup).toContain("Source-reported submission:");
      expect(markup).toContain("0 approval candidates");
      expect(markup).toContain("Pending when imported");
      expect(markup).not.toContain("Ready to execute");
    } finally {
      clock.mockRestore();
    }
  });
  it("omits unavailable dates from the compact preview", () => {
    expect(render([page([7])])).not.toContain("<time");
  });
  it("prioritizes the observed next nonce and upcoming work over stale imported nonces", () => {
    const markup = render([page([4, 3]), page([2, 9]), page([8, 7])]);
    expect(markup).toContain("#7");
    expect(markup).toContain("#8");
    expect(markup).toContain("#9");
    expect(markup).not.toContain("#2");
    expect(markup.indexOf("#7")).toBeLessThan(markup.indexOf("#8"));
  });
  it("provides canonical transaction deep links and decoded native amounts without lookups", () => {
    const fetcher = vi.spyOn(globalThis, "fetch");
    try {
      const source = page([7]);
      const proposal = source.rows[0]?.proposal;
      expect(proposal).toBeDefined();
      const markup = render([source]);
      expect(markup).toContain(`/safes/1/${safe}/transactions/${proposal?.safeTxHash}`);
      expect(markup).toContain("Native transfer");
      expect(markup).toContain("1 ETH");
      expect(markup).toContain("0 approval candidates");
      expect(markup).not.toContain("Ready to execute");
      expect(markup).not.toContain("overview-attention");
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      fetcher.mockRestore();
    }
  });
  it("keeps nonce gaps factual and qualified by the observed state", () => {
    expect(render([page([9])])).toContain(
      "The imported queue starts at #9. The Safe’s observed nonce is 7.",
    );
  });
  it("distinguishes imported empty, unavailable and still importing", () => {
    expect(render([page([])])).toContain("No imported pending transactions");
    expect(render([page([], "unsupported")])).toContain("Queue unavailable");
    expect(render([], true)).toContain("Importing transactions…");
  });
  it("does not reuse another chain’s queue or claim it is empty", () => {
    const markup = render([page([7])], false, { ...state, chainId: 10 });
    expect(markup).toContain("Queue unavailable");
    expect(markup).not.toContain("#7");
  });
});
