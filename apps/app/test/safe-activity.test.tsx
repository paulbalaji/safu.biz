import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createProposal, type SafeProposal } from "@safu/core";
import {
  recoverSafeImportApprovals,
  safeImportPageSchema,
  type SafeImportPage,
  type SafeImportRow,
} from "@safu/core/safe-import";
import { numberToHex, zeroAddress } from "viem";
import {
  loadSafeActivity,
  saveSafeActivityPage,
  removeSafeActivity,
  safeActivityRows,
  SAFE_ACTIVITY_KEY,
  MAX_SAFE_ACTIVITY_BYTES,
} from "../src/safe-activity.js";
import { saveSavedSafes, upsertSavedSafe, type SavedSafe } from "../src/saved-safes.js";
import { api } from "../src/api.js";
import { SafeActivity } from "../src/components/SafeActivity.js";

const safe = "0x1111111111111111111111111111111111111111";
const other = "0x2222222222222222222222222222222222222222";
function memory() {
  const data = new Map<string, string>();
  const storage = {
    getItem: vi.fn((key: string) => data.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      data.set(key, value);
    }),
  };
  return { data, storage };
}
function bookmarks(storage: ReturnType<typeof memory>["storage"], scopes = [{ chainId: 1, safe }]) {
  const saved = scopes.reduce<SavedSafe[]>(
    (entries, scope) => upsertSavedSafe(entries, { ...scope, name: "Treasury" }),
    [],
  );
  expect(saveSavedSafes(saved, storage).warning).toBeUndefined();
}
function row(
  input: Partial<Pick<SafeProposal, "chainId" | "safe">> = {},
  value = "7",
  data: `0x${string}` = "0x",
): SafeImportRow {
  return {
    proposal: createProposal({
      chainId: input.chainId ?? 1,
      safe: input.safe ?? safe,
      transaction: {
        to: other,
        value,
        data,
        operation: 0,
        safeTxGas: "0",
        baseGas: "0",
        gasPrice: "0",
        gasToken: zeroAddress,
        refundReceiver: zeroAddress,
        nonce: "7",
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
  };
}
function page(input: Partial<SafeImportPage> = {}): SafeImportPage {
  const kind = input.kind ?? "pending";
  const rows = input.rows ?? [
    { ...row(input), source: { ...row(input).source, isExecuted: kind === "history" } },
  ];
  return safeImportPageSchema.parse({
    schemaVersion: "safu.safe-import.v1",
    chainId: 1,
    safe,
    kind,
    offset: 0,
    source: "safe-transaction-service",
    retrievedAt: "2026-10-16T00:00:00Z",
    status: "ok",
    coverage: "source-page",
    rows,
    examined: rows.length,
    rejected: 0,
    duplicates: 0,
    nextOffset: null,
    hasMore: false,
    ...input,
  });
}
afterEach(() => vi.unstubAllGlobals());

describe("retained import snapshots", () => {
  it("roundtrips a source snapshot separately from authority-free bookmarks", () => {
    const { storage, data } = memory();
    bookmarks(storage);
    const source = page();
    const result = saveSafeActivityPage([], source, storage);
    expect(result.persisted).toBe(true);
    expect(loadSafeActivity(storage).accounts).toEqual(result.accounts);
    expect(JSON.parse(data.get("safu.saved-safes.v1") ?? "null")).toEqual({
      schemaVersion: "safu.saved-safes.v1",
      safes: [{ chainId: 1, safe, name: "Treasury" }],
    });
    expect(result.accounts[0]?.pages[0]).toEqual(source);
  });
  it("rereads persisted scopes before writes/removals without resurrecting another tab's deletion", () => {
    const { storage } = memory();
    bookmarks(storage, [
      { chainId: 1, safe },
      { chainId: 1, safe: other },
    ]);
    const tabA = saveSafeActivityPage([], page(), storage).accounts;
    const tabB = saveSafeActivityPage(tabA, page({ safe: other }), storage).accounts;
    const fresh = saveSafeActivityPage(tabA, page({ kind: "history" }), storage);
    expect(fresh.accounts.find((item) => item.safe === other)).toEqual(
      tabB.find((item) => item.safe === other),
    );
    removeSafeActivity(tabA, { chainId: 1, safe: other }, storage);
    expect(
      saveSafeActivityPage(tabB, page({ offset: 2 }), storage).accounts.map((item) => item.safe),
    ).toEqual([safe]);
  });
  it("discards a late page when the account was removed, without restoring its snapshot", () => {
    const { storage, data } = memory();
    bookmarks(storage);
    const initial = saveSafeActivityPage([], page(), storage);
    expect(saveSavedSafes([], storage).warning).toBeUndefined();
    removeSafeActivity(initial.accounts, { chainId: 1, safe }, storage);
    const before = data.get(SAFE_ACTIVITY_KEY);
    const late = saveSafeActivityPage(initial.accounts, page(), storage);
    expect(late.discarded).toBe(true);
    expect(late.transient).toBeUndefined();
    expect(late.accounts).toEqual([]);
    expect(data.get(SAFE_ACTIVITY_KEY)).toBe(before);
  });
  it("never replaces retained rows with an unavailable/limited/auth-required page", () => {
    const { storage, data } = memory();
    bookmarks(storage);
    const initial = saveSafeActivityPage([], page(), storage);
    const before = data.get(SAFE_ACTIVITY_KEY);
    for (const status of ["unavailable", "rate_limited", "auth_required", "unsupported"] as const) {
      const failed = page({ status, rows: [], examined: 0 });
      const result = saveSafeActivityPage(initial.accounts, failed, storage);
      expect(result.accounts).toEqual(initial.accounts);
      expect(result.transient).toEqual(failed);
      expect(data.get(SAFE_ACTIVITY_KEY)).toBe(before);
    }
  });
  it("bounds per-account pages and deduplicates display hashes without collapsing nonce competitors", () => {
    const { storage } = memory();
    bookmarks(storage);
    const first = row(),
      competitor = row({}, "8");
    const initial = saveSafeActivityPage([], page({ rows: [first, competitor] }), storage);
    const duplicate = saveSafeActivityPage(
      initial.accounts,
      page({ offset: 2, rows: [first] }),
      storage,
    );
    expect(safeActivityRows(duplicate.accounts[0])).toHaveLength(2);
    const moved = { ...first, source: { ...first.source, isExecuted: true } };
    const history = saveSafeActivityPage(
      duplicate.accounts,
      page({ kind: "history", rows: [moved], retrievedAt: "2026-10-16T01:00:00Z" }),
      storage,
    );
    const rows = safeActivityRows(history.accounts[0]);
    expect(
      rows.find((item) => item.row.proposal.safeTxHash === first.proposal.safeTxHash)?.page.kind,
    ).toBe("history");
    expect(
      rows.find((item) => item.row.proposal.safeTxHash === competitor.proposal.safeTxHash)?.page
        .kind,
    ).toBe("pending");
    expect(new Set(rows.map((item) => item.row.proposal.transaction.nonce))).toEqual(
      new Set(["7"]),
    );
  });
  it("keeps old persisted data on write quota failure and returns only the incoming transient page", () => {
    const { storage, data } = memory();
    bookmarks(storage);
    const initial = saveSafeActivityPage([], page(), storage);
    const before = data.get(SAFE_ACTIVITY_KEY);
    storage.setItem.mockImplementation(() => {
      throw new Error("quota");
    });
    const incoming = page({ kind: "history" });
    const failed = saveSafeActivityPage(initial.accounts, incoming, storage);
    expect(failed.persisted).toBe(false);
    expect(failed.warning).toMatch(/not saved/);
    expect(failed.accounts).toEqual(initial.accounts);
    expect(failed.transient).toEqual(incoming);
    expect(data.get(SAFE_ACTIVITY_KEY)).toBe(before);
    const cleared = removeSafeActivity(initial.accounts, { chainId: 1, safe }, storage);
    expect(cleared.accounts).toEqual([]);
    expect(cleared.warning).toMatch(/may remain/);
    expect(data.get(SAFE_ACTIVITY_KEY)).toBe(before);
  });
  it("does not overwrite unreadable or oversized storage and preserves the bounded session copy", () => {
    const { storage, data } = memory();
    bookmarks(storage);
    const session = saveSafeActivityPage([], page(), storage).accounts;
    for (const text of [
      "{broken",
      " ".repeat(MAX_SAFE_ACTIVITY_BYTES + 1),
      JSON.stringify({ schemaVersion: "other", pages: [] }),
    ]) {
      data.set(SAFE_ACTIVITY_KEY, text);
      expect(loadSafeActivity(storage).warning).toBeDefined();
      const result = saveSafeActivityPage(session, page({ kind: "history" }), storage);
      expect(result.accounts).toEqual(session);
      expect(result.warning).toBeDefined();
      expect(data.get(SAFE_ACTIVITY_KEY)).toBe(text);
    }
  });
  it("refuses over32 scopes or repeated pages on hydration before exposing rows", () => {
    const { storage, data } = memory();
    const pages = Array.from({ length: 33 }, (_, index) =>
      page({ safe: numberToHex(index + 1, { size: 20 }) }),
    );
    for (const invalid of [pages, [page(), page()]]) {
      data.set(
        SAFE_ACTIVITY_KEY,
        JSON.stringify({ schemaVersion: SAFE_ACTIVITY_KEY, pages: invalid }),
      );
      expect(loadSafeActivity(storage).accounts).toEqual([]);
      expect(loadSafeActivity(storage).warning).toBeDefined();
    }
  });
  it("enforces2MiB without silent eviction while preserving one bounded incoming page", () => {
    const { storage, data } = memory();
    bookmarks(storage);
    const large: `0x${string}` = `0x${"12".repeat(128 * 1024)}`;
    const sourceRows = [row({}, "7", large), row({}, "8", large)];
    let accounts = saveSafeActivityPage([], page({ rows: sourceRows }), storage).accounts;
    for (const offset of [2, 4] as const)
      accounts = saveSafeActivityPage(
        accounts,
        page({ rows: sourceRows, offset }),
        storage,
      ).accounts;
    const before = data.get(SAFE_ACTIVITY_KEY);
    const incoming = page({
      kind: "history",
      rows: sourceRows.map((item) => ({ ...item, source: { ...item.source, isExecuted: true } })),
    });
    const failed = saveSafeActivityPage(accounts, incoming, storage);
    expect(failed.persisted).toBe(false);
    expect(failed.accounts).toEqual(accounts);
    expect(failed.transient).toEqual(incoming);
    expect(data.get(SAFE_ACTIVITY_KEY)).toBe(before);
    expect(new TextEncoder().encode(before).byteLength).toBeLessThanOrEqual(
      MAX_SAFE_ACTIVITY_BYTES,
    );
  });
  it("hydrates shape only and leaves canonical hash validation to explicit Open", async () => {
    const { storage } = memory();
    bookmarks(storage);
    const original = row();
    const forged = {
      ...original,
      proposal: { ...original.proposal, safeTxHash: numberToHex(99, { size: 32 }) },
    };
    const result = saveSafeActivityPage([], page({ rows: [forged] }), storage);
    expect(loadSafeActivity(storage).accounts).toEqual(result.accounts);
    await expect(
      recoverSafeImportApprovals(forged, { signal: new AbortController().signal }),
    ).rejects.toThrow();
  });
});

describe("source page boundary and presentation", () => {
  it("binds the exact requested account/category/offset without accepting a neighboring page", async () => {
    const fetcher = vi.fn(async () => Response.json(page()));
    vi.stubGlobal("fetch", fetcher);
    const query = { chainId: 1, safe, kind: "pending", offset: 0 } satisfies Parameters<
      typeof api.safeImport
    >[0];
    expect(await api.safeImport(query, new AbortController().signal)).toEqual(page());
    expect(fetcher.mock.calls).toHaveLength(1);
    await [page({ safe: other }), page({ kind: "history" }), page({ offset: 2 })].reduce(
      async (previous, wrong) => {
        await previous;
        fetcher.mockImplementation(async () => Response.json(wrong));
        await expect(api.safeImport(query, new AbortController().signal)).rejects.toThrow(
          /do not match/,
        );
      },
      Promise.resolve(),
    );
    const before = fetcher.mock.calls.length;
    await expect(
      api.safeImport({ ...query, chainId: 0 }, new AbortController().signal),
    ).rejects.toThrow();
    expect(fetcher.mock.calls).toHaveLength(before);
  });
  it("does no source/wallet work on render and keeps source history read-only", () => {
    const unexpected = vi.fn(() => {
      throw new Error("Unexpected work");
    });
    vi.stubGlobal("fetch", unexpected);
    const history = page({
      kind: "history",
      rows: [
        {
          ...row(),
          source: {
            ...row().source,
            isExecuted: true,
            isSuccessful: true,
            transactionHash: numberToHex(1, { size: 32 }),
            blockNumber: "123",
          },
        },
      ],
    });
    const markup = renderToStaticMarkup(
      <SafeActivity
        scope={{ chainId: 1, safe }}
        account={{ chainId: 1, safe, pages: [history] }}
        busy={false}
        onReview={unexpected}
        onContinue={unexpected}
        onClear={unexpected}
      />,
    );
    expect(unexpected).not.toHaveBeenCalled();
    expect(markup).not.toContain('data-testid="open-imported-proposal"');
    expect(markup).toContain("Source reports success");
    expect(markup).toContain("not a checked receipt");
    expect(markup).toContain("not a complete account history");
    expect(markup).toContain("Public proposals and compatible approval records");
  });
  it("hides a neighboring account and exposes rejected/unsupported/unknown status without readiness claims", () => {
    const source = page({
      rows: [{ ...row(), unsupportedApprovals: 1, examinedApprovals: 1 }],
      rejected: 1,
      examined: 2,
    });
    const render = (scopeSafe: SafeProposal["safe"]) =>
      renderToStaticMarkup(
        <SafeActivity
          scope={{ chainId: 1, safe: scopeSafe }}
          account={{ chainId: 1, safe, pages: [source] }}
          busy={false}
          onReview={() => {}}
          onContinue={() => {}}
          onClear={() => {}}
        />,
      );
    const markup = render(safe);
    expect(markup).toContain('data-testid="open-imported-proposal"');
    expect(markup).toContain("unsupported approval records omitted");
    expect(markup).toContain("invalid source record was");
    expect(markup).not.toMatch(/ready to execute|quorum collected/i);
    expect(render(other)).not.toContain('data-testid="open-imported-proposal"');
  });
});
