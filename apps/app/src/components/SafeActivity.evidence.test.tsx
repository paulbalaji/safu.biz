import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createProposal } from "@safu/core";
import { safeImportPageSchema, type SafeImportPage } from "@safu/core/safe-import";
import { safeTransferActivityReferenceSchema } from "@safu/core/safe-transfer-activity";
import { zeroAddress } from "viem";
import type { ComponentProps } from "react";
import type { ActivityEvidenceInput } from "../use-activity-evidence.js";
import { SafeActivity } from "./SafeActivity.js";

const capture = vi.hoisted(() =>
  vi.fn((_input: ActivityEvidenceInput) => ({
    evidence: new Map(),
    status: new Map(),
    recover: () => {},
  })),
);
vi.mock("../use-activity-evidence.js", async (original) => ({
  ...(await original<typeof import("../use-activity-evidence.js")>()),
  useActivityEvidence: capture,
}));
const safe = "0x1111111111111111111111111111111111111111";
const target = "0x2222222222222222222222222222222222222222";
const scope = { chainId: 1, safe } as const;
function page(kind: SafeImportPage["kind"], nonce: string, offset = 0) {
  return safeImportPageSchema.parse({
    schemaVersion: "safu.safe-import.v1",
    ...scope,
    kind,
    offset,
    source: "safe-transaction-service",
    retrievedAt: "2026-10-17T00:00:00Z",
    status: "ok",
    coverage: "source-page",
    rows: [
      {
        proposal: createProposal({
          ...scope,
          transaction: {
            to: target,
            value: "0",
            data: "0x5d0b5205",
            operation: 0,
            nonce,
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
          isExecuted: kind === "history",
          isSuccessful: null,
          transactionHash: null,
          blockNumber: null,
          submissionDate: null,
          executionDate: kind === "history" ? `2026-10-0${nonce}T00:00:00Z` : null,
        },
      },
    ],
    examined: 1,
    rejected: 0,
    duplicates: 0,
    hasMore: false,
    nextOffset: null,
  });
}
const pages = [page("pending", "7"), page("history", "1"), page("history", "2", 2)];
const base: ComponentProps<typeof SafeActivity> = {
  layout: "transactions",
  active: true,
  automaticEvidence: true,
  selectedKind: "history",
  scope,
  account: { ...scope, pages },
  automationEpoch: "generation:1",
  busy: false,
  paused: false,
  onContinue: () => {},
  onClear: () => {},
  onReview: () => {},
  onExportTransient: () => {},
};
function render(extra: Partial<ComponentProps<typeof SafeActivity>> = {}) {
  const html = renderToStaticMarkup(<SafeActivity {...base} {...extra} />);
  const input = capture.mock.lastCall?.[0];
  if (!input) throw new Error("Missing actual component evidence input");
  return { html, input };
}
beforeEach(() => capture.mockClear());

describe("visible Activity selector consumers", () => {
  it("automatically considers only displayed History multisig rows in newest-first order", () => {
    const original = JSON.stringify(pages);
    const { input, html } = render();
    expect(input.active).toBe(true);
    expect(input.proposals.map((proposal) => proposal.transaction.nonce)).toEqual(["2", "1"]);
    expect(input.generation).toBe("generation:1");
    expect(html).toContain("Source reports execution without an outcome.");
    expect(html).toContain("not a checked receipt, asset effect or finality proof");
    expect(JSON.stringify(pages)).toBe(original);
  });
  it("uses the exact History filter and excludes hidden incoming-only and no-match results", () => {
    expect(
      render({ selectedHistoryFilter: { query: "#1" } }).input.proposals.map(
        (p) => p.transaction.nonce,
      ),
    ).toEqual(["1"]);
    expect(render({ selectedHistoryFilter: { kind: "incoming" } }).input.proposals).toEqual([]);
    expect(render({ selectedHistoryFilter: { query: "#99" } }).input.proposals).toEqual([]);
  });
  it("narrows direct detail to the exact proposal and never treats incoming identity as a proposal", () => {
    const selected = pages[1]?.rows[0]?.proposal;
    if (!selected) throw new Error("Missing History fixture");
    expect(render({ selectedHash: selected.safeTxHash }).input.proposals).toEqual([selected]);
    const reference = safeTransferActivityReferenceSchema.parse({
      ...scope,
      transactionHash: `0x${"ab".repeat(32)}`,
      identity: { kind: "log", logIndex: 0 },
    });
    expect(render({ selectedIncoming: reference }).input.proposals).toEqual([]);
    expect(
      render({ selectedKind: "pending" }).input.proposals.map((p) => p.transaction.nonce),
    ).toEqual(["7"]);
  });
  it.each([
    { active: false },
    { automaticEvidence: false },
    { automaticEvidence: undefined },
    { busy: true },
    { importing: true },
    { paused: true },
    { layout: "embedded" as const },
  ])("does not start optional work when its consumer is blocked: %j", (extra) => {
    expect(render(extra).input.active).toBe(false);
  });
});
