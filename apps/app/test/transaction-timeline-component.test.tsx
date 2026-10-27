import { createProposal, ownerSignatureSchema } from "@safu/core";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { keccak256, zeroAddress } from "viem";
import { TransactionTimeline } from "../src/components/TransactionTimeline.js";
import type { TimelineSource } from "../src/transaction-timeline.js";

const safe = "0x4444444444444444444444444444444444444444";
const actor = "0x1111111111111111111111111111111111111111";
const proposal = createProposal({
  chainId: 1,
  safe,
  transaction: {
    to: zeroAddress,
    value: "0",
    data: "0x",
    operation: 0,
    nonce: "7",
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
  },
});
const checked = ownerSignatureSchema.parse({
  owner: actor,
  signature: `0x${"11".repeat(64)}1b`,
});

function source(isSuccessful: boolean | null = null): TimelineSource {
  return {
    chainId: proposal.chainId,
    safe: proposal.safe,
    hash: proposal.safeTxHash,
    candidates: [],
    source: {
      isExecuted: true,
      isSuccessful,
      transactionHash: null,
      blockNumber: null,
      submissionDate: null,
      executionDate: null,
      proposer: actor,
      approvalMetadata: [],
    },
  };
}

describe("compact transaction timeline", () => {
  it("keeps a sole opened marker compact without empty metadata or a dangling description", () => {
    const input = { proposal, now: 0 };
    const before = JSON.stringify(input);
    const markup = renderToStaticMarkup(<TransactionTimeline compact input={input} />);
    expect(markup).toContain("Proposal opened");
    expect(markup).not.toContain("Time unavailable");
    expect(markup).not.toContain("Creation details unavailable");
    expect(markup).not.toContain("aria-describedby=");
    expect(JSON.stringify(input)).toBe(before);

    const activity = renderToStaticMarkup(<TransactionTimeline input={input} />);
    expect(activity).toContain("Time unavailable");
    expect(activity).toContain("Creation details unavailable");
    expect(activity).toContain("aria-describedby=");
  });

  it("retains missing times and provenance for compact imported creation records", () => {
    for (const hasProposer of [true, false]) {
      const evidence = source();
      evidence.source.proposer = hasProposer ? actor : undefined;
      evidence.source.isExecuted = false;
      const before = JSON.stringify(evidence);
      const markup = renderToStaticMarkup(
        <TransactionTimeline compact input={{ proposal, source: evidence, now: 0 }} />,
      );
      const inline = /<small id="([^"]+)">Time unavailable<\/small>/.exec(markup);
      expect(inline).not.toBeNull();
      expect(markup).toContain(`aria-describedby="${inline?.[1]}"`);
      expect(markup).toContain(hasProposer ? "Source record" : "Creation reported");
      expect(markup).not.toContain("Proposal opened");
      expect(JSON.stringify(evidence)).toBe(before);
    }
  });

  it("keeps missing creation details when an opened proposal has a checked signature", () => {
    const markup = renderToStaticMarkup(
      <TransactionTimeline compact input={{ proposal, checkedApprovals: [checked], now: 0 }} />,
    );
    expect(markup).toContain("Proposal opened");
    expect(markup).toContain("Creation details unavailable");
    expect(markup).toContain("Some event times are unavailable.");
    expect(markup).toContain("Signature checked");
    expect(markup).toContain("timeline-verified-signature");
    expect(markup.match(/aria-describedby=/g)).toHaveLength(2);
  });

  it("describes several missing times once without hiding reported events or their evidence", () => {
    const evidence = { ...source(), candidates: [checked] };
    const before = JSON.stringify(evidence);
    const markup = renderToStaticMarkup(
      <TransactionTimeline compact input={{ proposal, source: evidence, now: 0 }} />,
    );
    const notes = [...markup.matchAll(/<small id="([^"]+)" class="transaction-timeline-note">/g)];
    expect(notes).toHaveLength(1);
    const noteId = notes[0]?.[1];
    expect(noteId).toBeDefined();
    expect(markup.match(new RegExp(`aria-describedby="${noteId}"`, "g"))).toHaveLength(3);
    expect(markup.match(/Some event times are unavailable\./g)).toHaveLength(1);
    expect(markup).not.toContain("Time unavailable");
    expect(markup).toContain("Approval reported");
    expect(markup).toContain("Execution reported");
    expect(markup).toContain("Outcome not checked");
    expect(markup).toContain(`<code>${actor}</code>`);
    expect(markup).toContain("Check in Review");
    expect(JSON.stringify(evidence)).toBe(before);
  });

  it("preserves exact known source times and keeps future dates visible beside a missing-time note", () => {
    const now = Date.parse("2026-10-22T07:00:00.000Z");
    const known = "2026-10-21T12:34:56.000Z";
    const future = "2026-10-23T12:34:56.000Z";
    const evidence = source();
    evidence.candidates = [checked];
    evidence.source.submissionDate = known;
    evidence.source.executionDate = future;
    const mixed = renderToStaticMarkup(
      <TransactionTimeline input={{ proposal, source: evidence, now }} />,
    );
    expect(mixed).toContain(`<time dateTime="${known}"`);
    expect(mixed).toContain(` · ${known}"`);
    expect(mixed).toContain("Future source date");
    expect(mixed).toContain("Time unavailable");
    expect(mixed).not.toContain("Some event times are unavailable.");
    expect(mixed.match(/aria-describedby=/g)).toHaveLength(1);
    evidence.source.executionDate = known;
    evidence.source.approvalMetadata = [
      { owner: actor, signatureHash: keccak256(checked.signature), submissionDate: known },
    ];
    const allKnown = renderToStaticMarkup(
      <TransactionTimeline input={{ proposal, source: evidence, now }} />,
    );
    expect(allKnown.match(/<time dateTime=/g)).toHaveLength(3);
    expect(allKnown).not.toContain("Some event times are unavailable.");
    expect(allKnown).not.toContain("aria-describedby=");
  });

  it("qualifies actorless source creation while keeping an absent creation record explicit", () => {
    const evidence = source();
    evidence.source.proposer = undefined;
    evidence.source.isExecuted = false;
    const imported = renderToStaticMarkup(
      <TransactionTimeline input={{ proposal, source: evidence, now: 0 }} />,
    );
    expect(imported).toContain("Creation reported");
    expect(imported).not.toContain("Source record");
    expect(imported).not.toContain("Creation details unavailable");
    const opened = renderToStaticMarkup(<TransactionTimeline input={{ proposal, now: 0 }} />);
    expect(opened).toContain("Proposal opened");
    expect(opened).toContain("Creation details unavailable");
    expect(opened).not.toContain("Creation reported");
  });

  it("keeps one missing time inline for single-event imported and local proposals", () => {
    const evidence = source();
    evidence.source.proposer = undefined;
    evidence.source.isExecuted = false;
    for (const input of [
      { proposal, now: 0 },
      { proposal, source: evidence, now: 0 },
    ]) {
      const markup = renderToStaticMarkup(<TransactionTimeline input={input} />);
      const inline = /<small id="([^"]+)">Time unavailable<\/small>/.exec(markup);
      expect(inline).not.toBeNull();
      expect(markup).toContain(`aria-describedby="${inline?.[1]}"`);
      expect(markup).not.toContain("Some event times are unavailable.");
      expect(markup).not.toContain('class="transaction-timeline-note"');
    }
  });

  it("keeps a lone missing time beside its event in a mixed multi-event log", () => {
    const evidence = source();
    const known = "2026-10-21T12:34:56.000Z";
    evidence.source.submissionDate = known;
    evidence.source.executionDate = known;
    evidence.candidates = [checked];
    const markup = renderToStaticMarkup(
      <TransactionTimeline input={{ proposal, source: evidence, now: Date.parse(known) }} />,
    );
    const inline = /<small id="([^"]+)">Time unavailable<\/small>/.exec(markup);
    expect(inline).not.toBeNull();
    expect(markup).toContain(`aria-describedby="${inline?.[1]}"`);
    expect(markup.match(/<time dateTime=/g)).toHaveLength(2);
    expect(markup).toContain("Approval reported");
    expect(markup).not.toContain('class="transaction-timeline-note"');
  });

  it("keeps missing-time descriptions unique across logs and available to collapsed extra events", () => {
    const owners = Array.from({ length: 5 }, (_, index) =>
      ownerSignatureSchema.parse({
        owner: `0x${String(index + 1).padStart(40, "0")}`,
        signature: checked.signature,
      }),
    );
    const markup = renderToStaticMarkup(
      <>
        <TransactionTimeline input={{ proposal, checkedApprovals: owners, now: 0 }} />
        <TransactionTimeline input={{ proposal, checkedApprovals: owners, now: 0 }} />
      </>,
    );
    const notes = [...markup.matchAll(/<small id="([^"]+)" class="transaction-timeline-note">/g)];
    expect(notes).toHaveLength(2);
    expect(new Set(notes.map((match) => match[1])).size).toBe(2);
    for (const note of notes)
      expect(markup.match(new RegExp(`aria-describedby="${note[1]}"`, "g"))).toHaveLength(6);
    expect(markup.match(/<summary>2 more events<\/summary>/g)).toHaveLength(2);
    expect(markup.match(/<ol start="5">/g)).toHaveLength(2);
  });

  it("moves only routine source provenance inside the accessible actor disclosure", () => {
    const markup = renderToStaticMarkup(
      <TransactionTimeline compact input={{ proposal, source: source(), now: 0 }}>
        <button type="button">Primary action</button>
      </TransactionTimeline>,
    );

    expect(markup).toContain("transaction-timeline-compact");
    expect(markup).toContain('data-testid="compact-timeline-provenance"');
    expect(markup).toContain(`<code>${actor}</code>`);
    expect(markup.indexOf(`<code>${actor}</code>`)).toBeLessThan(markup.indexOf("Source record"));
    expect(markup.indexOf("Source record")).toBeLessThan(markup.indexOf("</details>"));
    expect(markup).not.toContain("sr-only");
    expect(markup.indexOf("Source record")).toBeLessThan(markup.indexOf("Primary action"));
  });

  it("keeps an excluded-owner signature warning visible", () => {
    const markup = renderToStaticMarkup(
      <TransactionTimeline
        compact
        input={{ proposal, checkedApprovals: [checked], currentOwners: [], now: 0 }}
      />,
    );

    expect(markup).toContain(
      '<small class="transaction-timeline-detail">Signature checked · not a current owner</small>',
    );
    expect(markup).not.toContain('data-testid="compact-timeline-provenance"');
  });

  it("moves a routine signature check inside the accessible actor disclosure", () => {
    const markup = renderToStaticMarkup(
      <TransactionTimeline
        compact
        input={{ proposal, checkedApprovals: [checked], currentOwners: [actor], now: 0 }}
      />,
    );

    expect(markup).toContain(`<code>${actor}</code>`);
    expect(markup.indexOf(`<code>${actor}</code>`)).toBeLessThan(
      markup.indexOf("Signature checked"),
    );
    expect(markup.indexOf("Signature checked")).toBeLessThan(markup.indexOf("</details>"));
    expect(markup).toContain('data-testid="compact-timeline-provenance"');
  });

  it("keeps a reported approval unverified while moving its routine instruction into evidence", () => {
    const markup = renderToStaticMarkup(
      <TransactionTimeline
        input={{ proposal, source: { ...source(), candidates: [checked] }, now: 0 }}
      />,
    );

    expect(markup).toContain("Approval reported");
    expect(markup).not.toContain(">Signed</h3>");
    expect(markup).toContain(`<code>${actor}</code>`);
    expect(markup.indexOf(`<code>${actor}</code>`)).toBeLessThan(markup.indexOf("Check in Review"));
    expect(markup.indexOf("Check in Review")).toBeLessThan(
      markup.indexOf("</details>", markup.indexOf("Check in Review")),
    );
    expect(markup).toContain('data-testid="timeline-provenance"');
    expect(markup).not.toContain(
      '<small class="transaction-timeline-detail">Check in Review</small>',
    );
  });

  it.each([
    [false, "Source reports failure"],
    [null, "Outcome not checked"],
  ] as const)("keeps the material source outcome visible for %s", (outcome, detail) => {
    const markup = renderToStaticMarkup(
      <TransactionTimeline compact input={{ proposal, source: source(outcome), now: 0 }} />,
    );

    expect(markup).toContain(`<small class="transaction-timeline-detail">${detail}</small>`);
  });
});
