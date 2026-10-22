import { describe, expect, it } from "vitest";
import { createProposal } from "@safu/core";
import { safeImportPageSchema } from "@safu/core/safe-import";
import { summarizePendingPreview } from "../src/pending-preview-summary.js";

const scope = { chainId: 1, safe: "0x1111111111111111111111111111111111111111" as const };
const now = Date.parse("2026-10-21T12:00:00Z");
function page(
  options: {
    offset?: number;
    more?: boolean;
    rejected?: number;
    duplicates?: number;
    at?: number;
    kind?: "pending" | "history";
  } = {},
) {
  const offset = options.offset ?? 0;
  const duplicates = options.duplicates ?? (options.more ? 2 : 0);
  const rejected = options.rejected ?? 0;
  return safeImportPageSchema.parse({
    schemaVersion: "safu.safe-import.v1",
    ...scope,
    kind: options.kind ?? "pending",
    offset,
    source: "safe-transaction-service",
    retrievedAt: new Date(options.at ?? now - 8 * 60_000).toISOString(),
    status: "ok",
    coverage: "source-page",
    rows: [],
    examined: rejected + duplicates,
    rejected,
    duplicates,
    hasMore: options.more ?? false,
    nextOffset: options.more && offset < 18 ? offset + 2 : null,
  });
}
const summary = (
  pages = [page()],
  overrides: Partial<Parameters<typeof summarizePendingPreview>[0]> = {},
) =>
  summarizePendingPreview({
    scope,
    account: {
      ...scope,
      entries: pages.map((snapshot) => ({ role: "ordinary" as const, page: snapshot })),
    },
    rowCount: 0,
    generation: "legacy",
    now,
    ...overrides,
  });

describe("pending preview source display", () => {
  it("keeps retrieval age for a successful empty page without inventing pending rows", () => {
    expect(summary()).toMatchObject({
      hasSnapshot: true,
      age: "8m ago",
      snapshotAt: page().retrievedAt,
      sourceLabel: "Source snapshot",
      partial: false,
    });
    expect(summary().previewLabel).toBeUndefined();
  });
  it("labels only actual preview truncation without converting imported count to upstream total", () => {
    expect(summary(undefined, { rowCount: 8 }).previewLabel).toBe("Showing 3 of 8 imported");
    for (const rowCount of [0, 1, 3])
      expect(summary(undefined, { rowCount }).previewLabel).toBeUndefined();
  });
  it("distinguishes unresolved and resolved retained continuations", () => {
    const first = page({ more: true });
    expect(summary([first]).partial).toBe(true);
    expect(summary([first, page({ offset: 2 })])).toMatchObject({
      partial: false,
      sourceLabel: "Source snapshots",
    });
    expect(summary([first, page({ offset: 4 })]).partial).toBe(true);
    expect(summary([page({ offset: 2 })]).partial).toBe(true);
  });
  it("keeps capped, rejected and detached old continuation observations partial", () => {
    expect(
      summary(Array.from({ length: 10 }, (_, index) => page({ offset: index * 2, more: true })))
        .partial,
    ).toBe(true);
    expect(summary([page({ rejected: 1 })]).partial).toBe(true);
    expect(summary([page(), page({ offset: 2 })]).partial).toBe(true);
    expect(summary([page({ duplicates: 1 })]).partial).toBe(false);
  });
  it("uses oldest successful pending import rather than newer history or row visibility", () => {
    const oldest = page({ more: true, at: now - 18 * 60_000 });
    expect(
      summary([oldest, page({ offset: 2 }), page({ kind: "history", at: now })]),
    ).toMatchObject({ age: "18m ago", mixed: true, snapshotAt: oldest.retrievedAt });
    expect(summary([page({ kind: "history" })]).hasSnapshot).toBe(false);
  });
  it("includes the additional filtered head in clocks within the existing twenty-page store", () => {
    const ordinary = Array.from({ length: 10 }, (_, index) => page({ offset: index * 2 }));
    const history = Array.from({ length: 9 }, (_, index) =>
      page({ kind: "history", offset: index * 2 }),
    );
    const head = safeImportPageSchema.parse({ ...page({ at: now }), nonceFloor: "7" });
    const pages = [...ordinary, ...history, head];
    const before = JSON.stringify(pages);
    expect(pages).toHaveLength(20);
    expect(summary(pages)).toMatchObject({
      hasSnapshot: true,
      snapshotAt: ordinary[0]?.retrievedAt,
      age: "8m ago",
      mixed: true,
      partial: true,
      sourceLabel: "Partial source import",
    });
    expect(JSON.stringify(pages)).toBe(before);
  });
  it("does not borrow another account's snapshot or refresh status", () => {
    expect(summary(undefined, { scope: { ...scope, chainId: 10 } }).hasSnapshot).toBe(false);
    expect(
      summary(undefined, {
        scope: { ...scope, safe: "0x2222222222222222222222222222222222222222" },
      }).hasSnapshot,
    ).toBe(false);
    expect(
      summary(undefined, {
        state: {
          chainId: 10,
          safe: scope.safe,
          epoch: "legacy",
          automatic: true,
          pendingRefresh: { checkedAt: now, outcome: "unavailable" },
        },
      }).failureLabel,
    ).toBeUndefined();
  });
  it.each([
    ["unavailable", "Refresh unavailable"],
    ["rate_limited", "Refresh rate limited"],
    ["auth_required", "Refresh needs source authentication"],
    ["unsupported", "Refresh unsupported"],
    ["partial", "Refresh incomplete"],
  ] as const)(
    "shows recorded %s without replacing the last successful empty snapshot",
    (outcome, label) => {
      expect(
        summary(undefined, {
          state: {
            ...scope,
            epoch: "legacy",
            automatic: true,
            pendingRefresh: { checkedAt: now, outcome },
          },
        }),
      ).toMatchObject({ hasSnapshot: true, age: "8m ago", failureLabel: label, failedAt: now });
    },
  );
  it("accepts a local failure only for the exact parsed base page and generation/epoch", () => {
    const base = page();
    const failure = {
      ...scope,
      generation: "legacy" as const,
      scopeEpoch: "legacy" as const,
      page: base,
      checkedAt: now,
      outcome: "unavailable" as const,
    };
    expect(summary([base], { failure }).failureLabel).toBe("Refresh unavailable");
    // Same timestamp, different parsed observation must not inherit the event.
    expect(
      summary([{ ...base, duplicates: 1, examined: 1 }], { failure }).failureLabel,
    ).toBeUndefined();
    expect(
      summary([base], { failure, generation: "11111111-1111-4111-8111-111111111111" }).failureLabel,
    ).toBeUndefined();
    expect(
      summary([base], {
        failure,
        state: { ...scope, epoch: "11111111-1111-4111-8111-111111111111", automatic: true },
      }).failureLabel,
    ).toBeUndefined();
  });
  it("does not treat future or unknown clocks as fresh and ignores future refusal timestamps", () => {
    expect(summary([page({ at: now + 60_000 })]).age).toBe("Import timestamp in future");
    expect(summary(undefined, { now: NaN }).age).toBe("Import time unavailable");
    expect(
      summary(undefined, {
        state: {
          ...scope,
          epoch: "legacy",
          automatic: true,
          pendingRefresh: { checkedAt: now + 1, outcome: "unavailable" },
        },
      }).failureLabel,
    ).toBeUndefined();
  });
  it("leaves all retained source bytes unchanged", () => {
    const pages = [page({ more: true }), page({ offset: 2 })];
    const before = JSON.stringify(pages);
    summary(pages);
    expect(JSON.stringify(pages)).toBe(before);
  });
});

it("includes each exact loaded Queue window date without claiming complete queue coverage", () => {
  const head = safeImportPageSchema.parse({
    ...page(),
    nonceFloor: "9",
    examined: 2,
    hasMore: true,
    nextOffset: 2,
    rows: [9, 10].map((nonce) => ({
      proposal: createProposal({
        ...scope,
        transaction: {
          to: scope.safe,
          value: "0",
          data: "0x",
          operation: 0,
          safeTxGas: "0",
          baseGas: "0",
          gasPrice: "0",
          gasToken: "0x0000000000000000000000000000000000000000",
          refundReceiver: "0x0000000000000000000000000000000000000000",
          nonce: String(nonce),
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
        submissionDate: null,
        executionDate: null,
      },
    })),
  });
  const tail = { ...page({ offset: 2, at: now - 30000 }), nonceFloor: "9" };
  const result = summary([], {
    account: {
      ...scope,
      entries: [head, tail].map((snapshot) => ({
        role: "latest-pending-window" as const,
        page: snapshot,
      })),
    },
  });
  expect(result.hasSnapshot).toBe(true);
  expect(result.mixed).toBe(true);
  expect(result.partial).toBe(true);
  expect(result.snapshotAt).toBe(head.retrievedAt);
});
