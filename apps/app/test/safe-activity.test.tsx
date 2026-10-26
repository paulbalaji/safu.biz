import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createProposal, type SafeProposal } from "@safu/core";
import {
  recoverSafeImportApprovals,
  safeImportPageSchema,
  type SafeImportPage,
  type SafeImportRow,
} from "@safu/core/safe-import";
import { encodeFunctionData, numberToHex, parseAbi, zeroAddress, type Address } from "viem";
import { ContactsProvider } from "../src/contacts-context.js";
import type { Contact } from "../src/contacts.js";
import {
  loadSafeActivity,
  matchesRetainedActivityPages,
  captureActivityGeneration,
  checkActivityGeneration,
  admitSafeActivity,
  resetUnreadableSafeActivity,
  activityRawBackup,
  SAFE_ACTIVITY_LOCK,
  type ActivityMutation,
  saveSafeActivityPage,
  saveHistoryDiscoveryPages,
  savePendingWindowPages,
  latestPendingWindow,
  admitHistoryDiscovery,
  removeSafeActivity,
  safeActivityRows,
  activityPage,
  activityRefreshFence,
  captureSafeActivityWindow,
  checkSafeActivityWindow,
  ordinaryActivityPages,
  isActivePending,
  SAFE_ACTIVITY_KEY,
  MAX_SAFE_ACTIVITY_BYTES,
  captureSafeActivityFence,
  checkSafeActivityFence,
  admitSafeActivityScope,
  enableSafeActivityAutomation,
  safeActivityScopeState,
  readSafeActivityPages,
  type SafeActivityAccount,
} from "../src/safe-activity.js";
import { saveSavedSafes, upsertSavedSafe, type SavedSafe } from "../src/saved-safes.js";
import { buildRoute, parseRoute, safeRoute } from "../src/account-routes.js";
import { api } from "../src/api.js";
import { SafeActivity } from "../src/components/SafeActivity.js";

const safe: Address = "0x1111111111111111111111111111111111111111";
const other: Address = "0x2222222222222222222222222222222222222222";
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
function mutation(storage: ReturnType<typeof memory>["storage"]): ActivityMutation {
  return {
    storage,
    generation: "legacy",
    locks: {
      async request(name, options, action) {
        expect(name).toBe(SAFE_ACTIVITY_LOCK);
        if (options.ifAvailable) throw new Error("Expected a queued persistence lock");
        options.signal.throwIfAborted();
        return action({ name, mode: "exclusive" });
      },
    },
  };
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
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("preserves duplicated ordinary source evidence but never admits it as a fresh Pending head", async () => {
  const { storage, data } = memory();
  bookmarks(storage);
  const partial = page({ examined: 2, duplicates: 1 });
  const initial = await saveSafeActivityPage([], partial, mutation(storage));
  expect(initial.persisted).toBe(true);
  const clean = page({ nonceFloor: "7", retrievedAt: "2026-10-17T00:00:00Z" });
  const previous = await saveSafeActivityPage(initial.accounts, clean, mutation(storage));
  const scope = { chainId: 1, safe };
  const refusal = { checkedAt: Date.parse("2026-10-17T00:00:00Z"), outcome: "unavailable" };
  data.set(
    SAFE_ACTIVITY_KEY,
    JSON.stringify({
      schemaVersion: "safu.safe-activity.v7",
      generation: "legacy",
      entries: previous.accounts.flatMap((account) => account.entries),
      scopes: [{ ...scope, epoch: "legacy", automatic: true, pendingRefresh: refusal }],
    }),
  );
  const before = data.get(SAFE_ACTIVITY_KEY);
  const writes = storage.setItem.mock.calls.length;
  const duplicate = page({
    nonceFloor: "7",
    retrievedAt: "2026-10-18T00:00:00Z",
    examined: 2,
    duplicates: 1,
  });
  const result = await saveSafeActivityPage(previous.accounts, duplicate, {
    ...mutation(storage),
    refreshFence: activityRefreshFence(loadSafeActivity(storage), scope, "pending"),
  });
  expect(result).toMatchObject({ persisted: false, skipped: "existing" });
  expect(data.get(SAFE_ACTIVITY_KEY)).toBe(before);
  expect(storage.setItem.mock.calls.length).toBe(writes);
  const stored = loadSafeActivity(storage);
  expect(latestPendingWindow(stored.accounts[0])).toEqual([clean]);
  expect(ordinaryActivityPages(stored.accounts[0])).toEqual([partial]);
  expect(stored.scopes?.[0]?.pendingRefresh).toEqual(refusal);
});

describe("bounded History observations", () => {
  const scope = { chainId: 1, safe };
  const oldAt = "2026-10-16T00:00:00Z";
  const freshAt = "2026-10-17T12:00:00Z";
  function observed(
    kind: "pending" | "history",
    nonces: number[],
    retrievedAt = oldAt,
    offset = 0,
  ) {
    return page({
      kind,
      offset,
      retrievedAt,
      hasMore: nonces.length === 2,
      nextOffset: nonces.length === 2 && offset < 18 ? offset + 2 : null,
      rows: nonces.map((nonce) => {
        const original = row({}, String(nonce));
        return {
          ...original,
          proposal: createProposal({
            ...scope,
            transaction: { ...original.proposal.transaction, nonce: String(nonce) },
          }),
          source: {
            ...original.source,
            isExecuted: kind === "history",
            executionDate:
              kind === "history"
                ? retrievedAt === oldAt
                  ? "2026-10-15T12:00:00Z"
                  : "2026-10-17T11:59:00Z"
                : null,
          },
        };
      }),
    });
  }
  function refresh(storage: ReturnType<typeof memory>["storage"]) {
    return {
      ...mutation(storage),
      refreshKind: "history" as const,
      refreshFence: activityRefreshFence(loadSafeActivity(storage), scope, "history"),
    };
  }

  it.each([true, false])(
    "keeps known History after a three-execution burst without discovering unobserved rows (pending seventh: %s)",
    async (pendingSeventh) => {
      const { storage } = memory();
      bookmarks(storage);
      const original = [
        observed("history", [6, 5]),
        observed("history", [4, 3], oldAt, 2),
        observed("pending", [9, 8]),
        ...(pendingSeventh ? [observed("pending", [7], oldAt, 2)] : []),
      ];
      let result = await original.reduce(
        async (previous, source) =>
          saveSafeActivityPage((await previous).accounts, source, mutation(storage)),
        Promise.resolve({ accounts: [], persisted: false } as Awaited<
          ReturnType<typeof saveSafeActivityPage>
        >),
      );
      const originalBytes = original.map((source) => JSON.stringify(source));
      const fresh = observed("history", [9, 8], freshAt);
      result = await saveSafeActivityPage(result.accounts, fresh, refresh(storage));
      expect(result.persisted).toBe(true);
      const account = result.accounts[0];
      expect(account?.entries.filter(({ role }) => role === "latest-history-head")).toEqual([
        { role: "latest-history-head", page: fresh },
      ]);
      expect(ordinaryActivityPages(account).map((source) => JSON.stringify(source))).toEqual(
        originalBytes,
      );
      expect(
        safeActivityRows(account)
          .filter(({ page: snapshot }) => snapshot.kind === "history")
          .map(({ row: record }) => record.proposal.transaction.nonce)
          .sort(),
      ).toEqual(["3", "4", "5", "6", "8", "9"]);
      const seventh = safeActivityRows(account).find(
        ({ row: record }) => record.proposal.transaction.nonce === "7",
      );
      if (pendingSeventh) {
        expect(seventh?.page.kind).toBe("pending");
        expect(seventh?.row.source.isExecuted).toBe(false);
        if (!seventh) throw new Error("Missing retained pending evidence");
        expect(isActivePending(seventh, "10")).toBe(false);
      } else expect(seventh).toBeUndefined();
      expect(fresh.rows.map((record) => record.proposal.transaction.nonce)).toEqual(["9", "8"]);
      expect(original.map((source) => JSON.stringify(source))).toEqual(originalBytes);
    },
  );

  it("retains the last History observation when only a pending copy survives, without accumulating unchanged heads", async () => {
    const { storage } = memory();
    bookmarks(storage);
    let result = await saveSafeActivityPage([], observed("history", [6, 5]), mutation(storage));
    result = await saveSafeActivityPage(
      result.accounts,
      observed("pending", [8, 7]),
      mutation(storage),
    );
    const firstHead = observed("history", [8, 7], freshAt);
    result = await saveSafeActivityPage(result.accounts, firstHead, refresh(storage));
    const next = observed("history", [10, 9], "2026-10-17T12:01:00Z");
    result = await saveSafeActivityPage(result.accounts, next, refresh(storage));
    expect(result.accounts[0]?.entries.find(({ role }) => role === "retained-history")).toEqual({
      role: "retained-history",
      page: firstHead,
    });
    const count = result.accounts[0]?.entries.length;
    expect(count).toBeDefined();
    if (count === undefined) throw new Error("Missing retained account");
    result = await ["2026-10-17T12:02:00Z", "2026-10-17T12:03:00Z"].reduce(async (previous, at) => {
      const saved = await previous;
      return saveSafeActivityPage(saved.accounts, { ...next, retrievedAt: at }, refresh(storage));
    }, Promise.resolve(result));
    expect(result.accounts[0]?.entries).toHaveLength(count);
    expect(
      safeActivityRows(result.accounts[0]).find(
        ({ row: record }) => record.proposal.transaction.nonce === "7",
      )?.page.kind,
    ).toBe("history");
    expect(
      result.accounts[0]?.entries.find(({ role }) => role === "retained-history")?.page,
    ).toEqual(firstHead);
  });

  it("keeps a retained History observation visible when a newer pending page reports the same exact hash", async () => {
    const { storage } = memory();
    bookmarks(storage);
    let result = await saveSafeActivityPage([], observed("history", [6, 5]), mutation(storage));
    const head = observed("history", [8, 7], freshAt);
    result = await saveSafeActivityPage(result.accounts, head, refresh(storage));
    result = await saveSafeActivityPage(
      result.accounts,
      observed("history", [10, 9], "2026-10-17T12:01:00Z"),
      refresh(storage),
    );
    const pending = observed("pending", [8, 7], "2026-10-17T12:02:00Z");
    result = await saveSafeActivityPage(result.accounts, pending, mutation(storage));
    const account = result.accounts[0];
    const hash = head.rows[0]?.proposal.safeTxHash;
    expect(hash).toBeDefined();
    expect(
      safeActivityRows(account).find(({ row: record }) => record.proposal.safeTxHash === hash)
        ?.page,
    ).toEqual(pending);
    const history = safeActivityRows(account, undefined, "history").find(
      ({ row: record }) => record.proposal.safeTxHash === hash,
    );
    expect(history?.page).toEqual(head);
    expect(history?.row.source.isExecuted).toBe(true);
    expect(pending.rows[0]?.source.isExecuted).toBe(false);
    expect(account?.entries.find(({ role }) => role === "retained-history")?.page).toEqual(head);
    const html = renderToStaticMarkup(
      <SafeActivity
        scope={scope}
        account={account}
        selectedKind="history"
        selectedHash={hash}
        layout="transactions"
        busy={false}
        paused
        currentNonce="11"
        onReview={() => {}}
        onContinue={() => {}}
        onClear={() => {}}
        onExportTransient={() => {}}
      />,
    );
    expect(html).toContain(hash);
    expect(html).toContain("Source reports");
    expect(html.match(/data-testid="safe-activity-row"/g)).toHaveLength(1);
    expect(html.match(/<section[^>]*data-testid="safe-activity-pending"[^>]*>/)?.[0]).toContain(
      'hidden=""',
    );
    expect(html.match(/<section[^>]*data-testid="safe-activity-history"[^>]*>/)?.[0]).not.toContain(
      'hidden=""',
    );
    expect(html).not.toContain('data-testid="open-imported-proposal"');
    const canonical = buildRoute(safeRoute(scope, "transactions", "history", hash));
    const cold = parseRoute(canonical);
    expect(cold).toMatchObject({ kind: "account", transactionKind: "pending", hash });
    const historyOnly = {
      ...scope,
      entries: account?.entries.filter((entry) => entry.page.kind === "history") ?? [],
    };
    const coldHtml = renderToStaticMarkup(
      <SafeActivity
        scope={scope}
        account={historyOnly}
        selectedKind="pending"
        selectedHash={hash}
        layout="transactions"
        busy={false}
        paused
        onReview={() => {}}
        onContinue={() => {}}
        onClear={() => {}}
        onExportTransient={() => {}}
      />,
    );
    expect(coldHtml).not.toContain('data-testid="transaction-unavailable"');
    expect(coldHtml.match(/data-testid="safe-activity-row"/g)).toHaveLength(1);
    expect(
      coldHtml.match(/<section[^>]*data-testid="safe-activity-history"[^>]*>/)?.[0],
    ).not.toContain('hidden=""');
    const pendingHtml = renderToStaticMarkup(
      <SafeActivity
        scope={scope}
        account={account}
        selectedKind="pending"
        selectedHash={hash}
        layout="transactions"
        busy={false}
        paused
        onReview={() => {}}
        onContinue={() => {}}
        onClear={() => {}}
        onExportTransient={() => {}}
      />,
    );
    expect(pendingHtml.match(/data-testid="safe-activity-row"/g)).toHaveLength(1);
    expect(
      pendingHtml.match(/<section[^>]*data-testid="safe-activity-history"[^>]*>/)?.[0],
    ).toContain('hidden=""');
    expect(pendingHtml).toContain('data-testid="open-imported-proposal"');
    expect(
      account?.entries.find(({ page: snapshot }) => snapshot.kind === "pending")?.page,
    ).toEqual(pending);
  });

  it("resolves a cold canonical hash to newer History instead of reopening its older pending copy", async () => {
    const { storage } = memory();
    bookmarks(storage);
    let result = await saveSafeActivityPage([], observed("history", [6, 5]), mutation(storage));
    const pending = observed("pending", [8, 7]);
    result = await saveSafeActivityPage(result.accounts, pending, mutation(storage));
    const source = observed("history", [8, 7], freshAt);
    const history = {
      ...source,
      rows: source.rows.map((record) => ({
        ...record,
        source: { ...record.source, isSuccessful: true },
      })),
    };
    result = await saveSafeActivityPage(result.accounts, history, refresh(storage));
    const selected = history.rows[0];
    if (!selected) throw new Error("Missing History fixture");
    const route = parseRoute(
      buildRoute(safeRoute(scope, "transactions", "history", selected.proposal.safeTxHash)),
    );
    if (route.kind !== "account") throw new Error("Missing canonical account route");
    expect(route.transactionKind).toBe("pending");
    const html = renderToStaticMarkup(
      <SafeActivity
        scope={scope}
        account={result.accounts[0]}
        selectedKind={route.transactionKind}
        selectedHash={route.hash}
        layout="transactions"
        currency={{ chainId: 1, nativeCurrencySymbol: "ETH", nativeCurrencyDecimals: 18 }}
        busy={false}
        paused
        onReview={() => {}}
        onSendAgain={() => {}}
        onContinue={() => {}}
        onClear={() => {}}
        onExportTransient={() => {}}
      />,
    );
    expect(html.match(/data-testid="safe-activity-row"/g)).toHaveLength(1);
    expect(html.match(/<section[^>]*data-testid="safe-activity-pending"[^>]*>/)?.[0]).toContain(
      'hidden=""',
    );
    expect(html.match(/<section[^>]*data-testid="safe-activity-history"[^>]*>/)?.[0]).not.toContain(
      'hidden=""',
    );
    expect(html).toContain("Source reports success.");
    expect(html).toContain("Send again");
    expect(html).not.toContain('data-testid="open-imported-proposal"');
    expect(
      result.accounts[0]?.entries.find((entry) => entry.page.kind === "pending")?.page,
    ).toEqual(pending);
    expect(
      safeActivityRows(result.accounts[0]).find(
        (item) => item.row.proposal.safeTxHash === route.hash,
      )?.page,
    ).toEqual(history);
  });

  it.each([
    ["pending retained", { role: "retained-history", page: observed("pending", [8, 7]) }],
    ["pending head", { role: "latest-history-head", page: observed("pending", [8, 7]) }],
    ["offset head", { role: "latest-history-head", page: observed("history", [8, 7], freshAt, 2) }],
    [
      "partial head",
      {
        role: "latest-history-head",
        page: page({
          kind: "history",
          rows: observed("history", [8]).rows,
          examined: 2,
          rejected: 1,
        }),
      },
    ],
    [
      "unavailable archive",
      {
        role: "retained-history",
        page: page({ kind: "history", status: "unavailable", rows: [], examined: 0 }),
      },
    ],
  ])("refuses invalid v5 role context without changing recoverable bytes (%s)", (_name, entry) => {
    const { storage, data } = memory();
    const raw = JSON.stringify({
      schemaVersion: "safu.safe-activity.v5",
      generation: "legacy",
      scopes: [],
      entries: [entry],
    });
    data.set(SAFE_ACTIVITY_KEY, raw);
    expect(loadSafeActivity(storage)).toMatchObject({ accounts: [], unreadable: { raw } });
    expect(data.get(SAFE_ACTIVITY_KEY)).toBe(raw);
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it("preserves partial ordinary History evidence when archived, but refuses a future or partial refresh head", async () => {
    const { storage, data } = memory();
    bookmarks(storage);
    const partial = page({
      kind: "history",
      rows: observed("history", [6]).rows,
      examined: 2,
      rejected: 1,
    });
    let result = await saveSafeActivityPage([], partial, mutation(storage));
    const original = data.get(SAFE_ACTIVITY_KEY);
    await [
      observed("history", [8, 7], "2099-01-01T00:00:00Z"),
      { ...partial, retrievedAt: freshAt },
    ].reduce(async (previous, candidate) => {
      await previous;
      const refused = await saveSafeActivityPage(result.accounts, candidate, refresh(storage));
      expect(refused.persisted).toBe(false);
      expect(refused.skipped).toBe("existing");
      expect(data.get(SAFE_ACTIVITY_KEY)).toBe(original);
    }, Promise.resolve());
    result = await saveSafeActivityPage(
      result.accounts,
      observed("history", [8, 7], freshAt),
      mutation(storage),
    );
    expect(result.persisted).toBe(true);
    expect(
      result.accounts[0]?.entries.find(({ role }) => role === "retained-history")?.page,
    ).toEqual(partial);
    expect(loadSafeActivity(storage).unreadable).toBeUndefined();
  });

  it("charges an identical ordinary/head observation once and fences a late refresh across role promotion", async () => {
    const { storage, data } = memory();
    bookmarks(storage);
    let result = await saveSafeActivityPage([], observed("history", [6, 5]), mutation(storage));
    const head = observed("history", [9, 8], freshAt);
    result = await saveSafeActivityPage(result.accounts, head, refresh(storage));
    const staleFence = refresh(storage);
    result = await saveSafeActivityPage(result.accounts, head, mutation(storage));
    expect(result.persisted).toBe(true);
    expect(
      result.accounts[0]?.entries.filter(({ page: snapshot }) => snapshot.retrievedAt === freshAt),
    ).toEqual([{ role: "ordinary", page: head }]);
    expect(result.accounts[0]?.entries.some(({ role }) => role === "latest-history-head")).toBe(
      false,
    );
    expect(activityPage(result, scope, "history")).toEqual(head);
    expect(
      result.accounts[0]?.entries
        .find(({ role }) => role === "retained-history")
        ?.page.rows.map(({ proposal }) => proposal.transaction.nonce),
    ).toEqual(["6", "5"]);
    const bytes = data.get(SAFE_ACTIVITY_KEY);
    const late = await saveSafeActivityPage(
      result.accounts,
      observed("history", [11, 10], "2026-10-17T12:02:00Z"),
      staleFence,
    );
    expect(late.discarded).toBe("scope");
    expect(late.persisted).toBe(false);
    expect(data.get(SAFE_ACTIVITY_KEY)).toBe(bytes);
  });

  it("preserves an identical already ordinary head and its continuation without duplicate storage charges", async () => {
    const { storage } = memory();
    bookmarks(storage);
    const head = observed("history", [6, 5]);
    const continuation = observed("history", [4, 3], oldAt, 2);
    let result = await saveSafeActivityPage([], head, mutation(storage));
    result = await saveSafeActivityPage(result.accounts, continuation, mutation(storage));
    const fence = activityRefreshFence(result, scope, "history");
    result = await saveSafeActivityPage(result.accounts, head, mutation(storage));
    expect(result.persisted).toBe(true);
    expect(result.accounts[0]?.entries).toHaveLength(2);
    expect(ordinaryActivityPages(result.accounts[0])).toEqual([continuation, head]);
    expect(activityRefreshFence(result, scope, "history")).toBe(fence);
  });

  it("starts a new ordinary History window without stitching old continuation offsets", async () => {
    const { storage } = memory();
    bookmarks(storage);
    const original = [observed("history", [6, 5]), observed("history", [4, 3], oldAt, 2)];
    let result = await saveSafeActivityPage([], original[0], mutation(storage));
    result = await saveSafeActivityPage(result.accounts, original[1], mutation(storage));
    const head = observed("history", [9, 8], freshAt);
    result = await saveSafeActivityPage(result.accounts, head, mutation(storage));
    expect(result.persisted).toBe(true);
    expect(ordinaryActivityPages(result.accounts[0])).toEqual([head]);
    expect(
      result.accounts[0]?.entries
        .filter(({ role }) => role === "retained-history")
        .map(({ page: snapshot }) => snapshot),
    ).toEqual(original);
    expect(
      safeActivityRows(result.accounts[0], undefined, "history")
        .map(({ row: record }) => record.proposal.transaction.nonce)
        .sort(),
    ).toEqual(["3", "4", "5", "6", "8", "9"]);
    const html = renderToStaticMarkup(
      <SafeActivity
        scope={scope}
        account={result.accounts[0]}
        layout="transactions"
        selectedKind="history"
        busy={false}
        paused
        onReview={() => {}}
        onContinue={() => {}}
        onClear={() => {}}
        onExportTransient={() => {}}
      />,
    );
    expect(html).toContain("More");
    expect(html).toContain("multisig history");
    expect(original.map((source) => source.offset)).toEqual([0, 2]);
  });

  it("discards an old ordinary continuation response after another tab restarts History", async () => {
    const { storage, data } = memory();
    bookmarks(storage);
    let result = await saveSafeActivityPage([], observed("history", [6, 5]), mutation(storage));
    const query = { ...scope, kind: "history" as const, offset: 2 };
    const scopeFence = await captureSafeActivityFence(scope, mutation(storage));
    const admitted = await captureSafeActivityWindow(query, scopeFence, mutation(storage));
    result = await saveSafeActivityPage(
      result.accounts,
      observed("history", [9, 8], freshAt),
      mutation(storage),
    );
    const bytes = data.get(SAFE_ACTIVITY_KEY);
    storage.setItem.mockClear();
    const late = await saveSafeActivityPage(
      result.accounts,
      observed("history", [4, 3], oldAt, 2),
      { ...mutation(storage), ...admitted },
    );
    expect(late).toMatchObject({ persisted: false, discarded: "scope" });
    expect(late.transientPages).toBeUndefined();
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(data.get(SAFE_ACTIVITY_KEY)).toBe(bytes);
    expect(ordinaryActivityPages(late.accounts[0]).map((source) => source.offset)).toEqual([0]);
    await expect(checkSafeActivityWindow(query, admitted, mutation(storage))).rejects.toThrow(
      "ordinary import window changed",
    );
  });

  it.each(["clear", "reset"] as const)(
    "preserves %s classification when an ordinary continuation is obsolete",
    async (operation) => {
      const { storage, data } = memory();
      bookmarks(storage);
      const result = await saveSafeActivityPage([], observed("history", [6, 5]), mutation(storage));
      const query = { ...scope, kind: "history" as const };
      const admitted = await captureSafeActivityWindow(
        query,
        await captureSafeActivityFence(scope, mutation(storage)),
        mutation(storage),
      );
      if (operation === "clear")
        await removeSafeActivity(result.accounts, scope, mutation(storage));
      else
        data.set(
          SAFE_ACTIVITY_KEY,
          JSON.stringify({
            schemaVersion: "safu.safe-activity.v5",
            generation: "11111111-1111-4111-8111-111111111111",
            entries: [],
            scopes: [],
          }),
        );
      const bytes = data.get(SAFE_ACTIVITY_KEY);
      storage.setItem.mockClear();
      const late = await saveSafeActivityPage(
        result.accounts,
        observed("history", [4, 3], oldAt, 2),
        { ...mutation(storage), ...admitted },
      );
      expect(late.discarded).toBe(operation === "clear" ? "scope" : "generation");
      expect(late.persisted).toBe(false);
      expect(late.transientPages).toBeUndefined();
      expect(late.accounts).toEqual([]);
      expect(data.get(SAFE_ACTIVITY_KEY)).toBe(bytes);
      expect(storage.setItem).not.toHaveBeenCalled();
    },
  );

  it("stops a queued old continuation before source work when History changes during the original pace", async () => {
    vi.useFakeTimers();
    const { storage } = memory();
    bookmarks(storage);
    let result = await saveSafeActivityPage([], observed("history", [6, 5]), mutation(storage));
    const query = { ...scope, kind: "history" as const, offset: 2 };
    const admitted = await captureSafeActivityWindow(
      query,
      await captureSafeActivityFence(scope, mutation(storage)),
      mutation(storage),
    );
    const source = vi.spyOn(api, "safeImport");
    const onPage = vi.fn(() => true);
    const pending = readSafeActivityPages([query], {
      signal: new AbortController().signal,
      onStart: () => checkSafeActivityWindow(query, admitted, mutation(storage)),
      onPage,
    });
    const refused = expect(pending).rejects.toThrow("ordinary import window changed");
    await vi.advanceTimersByTimeAsync(599);
    result = await saveSafeActivityPage(
      result.accounts,
      observed("history", [9, 8], freshAt),
      mutation(storage),
    );
    expect(result.persisted).toBe(true);
    expect(source).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await refused;
    expect(source).not.toHaveBeenCalled();
    expect(onPage).not.toHaveBeenCalled();
  });

  it("refuses a changed body with the same observation identity atomically", async () => {
    const { storage, data } = memory();
    bookmarks(storage);
    const original = observed("history", [6, 5]);
    const first = await saveSafeActivityPage([], original, mutation(storage));
    const bytes = data.get(SAFE_ACTIVITY_KEY);
    storage.setItem.mockClear();
    const changed = observed("history", [99, 98]);
    const result = await saveSafeActivityPage(first.accounts, changed, mutation(storage));
    expect(result.persisted).toBe(false);
    expect(result.transientPages).toEqual([changed]);
    expect(result.warning).toContain("changed without a new retrieval identity");
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(data.get(SAFE_ACTIVITY_KEY)).toBe(bytes);
    expect(
      safeActivityRows(result.accounts[0], [changed]).map(
        ({ row: record }) => record.proposal.transaction.nonce,
      ),
    ).toEqual(["6", "5"]);
  });

  it("preserves all old bytes and persisted age on repeated full-capacity head refusal, while exposing an unsaved recovery page", async () => {
    const { storage, data } = memory();
    bookmarks(storage);
    const sources = (["pending", "history"] as const).flatMap((kind, group) =>
      Array.from({ length: 10 }, (_, index) =>
        observed(kind, [group * 20 + index * 2, group * 20 + index * 2 + 1], oldAt, index * 2),
      ),
    );
    let result = await sources.reduce(
      async (previous, source) =>
        saveSafeActivityPage((await previous).accounts, source, mutation(storage)),
      Promise.resolve({ accounts: [], persisted: false } as Awaited<
        ReturnType<typeof saveSafeActivityPage>
      >),
    );
    const bytes = data.get(SAFE_ACTIVITY_KEY);
    const original = JSON.stringify(result.accounts);
    storage.setItem.mockClear();
    const fresh = observed("history", [41, 40], freshAt);
    await [freshAt, "2026-10-17T12:01:00Z"].reduce(async (previous, at) => {
      await previous;
      result = await saveSafeActivityPage(
        result.accounts,
        { ...fresh, retrievedAt: at },
        refresh(storage),
      );
      expect(result.persisted).toBe(false);
      expect(result.transientPages?.[0]?.retrievedAt).toBe(at);
      expect(result.warning).toContain("download it before continuing");
      expect(JSON.stringify(result.accounts)).toBe(original);
      expect(data.get(SAFE_ACTIVITY_KEY)).toBe(bytes);
      expect(activityPage(loadSafeActivity(storage), scope, "history")?.retrievedAt).toBe(oldAt);
    }, Promise.resolve());
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(result.accounts[0]?.entries).toHaveLength(20);
    expect(safeActivityRows(result.accounts[0], [fresh])).toHaveLength(42);
    const html = renderToStaticMarkup(
      <SafeActivity
        scope={scope}
        account={result.accounts[0]}
        transient={[fresh]}
        warning={result.warning}
        busy={false}
        paused
        onReview={() => {}}
        onContinue={() => {}}
        onClear={() => {}}
        onExportTransient={() => {}}
      />,
    );
    expect(html).toContain("kept only in this tab");
    expect(html).toContain("Download source snapshot");
  });

  it("hydrates v4 without writes and migrates exact source fields, epochs and ordinary cursors on the next mutation", async () => {
    const { storage, data } = memory();
    bookmarks(storage);
    const pages = [observed("history", [6, 5]), observed("history", [4, 3], oldAt, 2)];
    const scopes = [
      {
        ...scope,
        epoch: "11111111-1111-4111-8111-111111111111",
        automatic: false,
        historyRefresh: { checkedAt: Date.parse(freshAt), outcome: "unavailable" },
      },
    ];
    const text = JSON.stringify({
      schemaVersion: "safu.safe-activity.v4",
      generation: "11111111-1111-4111-8111-111111111111",
      scopes,
      pages,
    });
    data.set(SAFE_ACTIVITY_KEY, text);
    storage.setItem.mockClear();
    const loaded = loadSafeActivity(storage);
    expect(loaded.accounts[0]?.entries).toEqual(
      pages.map((snapshot) => ({ role: "ordinary", page: snapshot })),
    );
    expect(loaded.scopes).toEqual(scopes);
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(data.get(SAFE_ACTIVITY_KEY)).toBe(text);
    const fence = await captureSafeActivityFence(scope, mutation(storage));
    const saved = await saveSafeActivityPage(
      loaded.accounts,
      observed("pending", [9, 8], freshAt),
      { ...mutation(storage), ...fence },
    );
    expect(saved.persisted).toBe(true);
    expect(saved.scopes).toEqual(scopes);
    expect(
      ordinaryActivityPages(saved.accounts[0])
        .filter((snapshot) => snapshot.kind === "history")
        .map((snapshot) => JSON.stringify(snapshot)),
    ).toEqual(pages.map((snapshot) => JSON.stringify(snapshot)));
    expect(JSON.parse(data.get(SAFE_ACTIVITY_KEY) ?? "null").schemaVersion).toBe(
      "safu.safe-activity.v7",
    );
  });
});

describe("scope-fenced automatic import", () => {
  it.each(["safu.safe-activity.v1", "safu.safe-activity.v2"])(
    "hydrates %s without migration writes",
    (schemaVersion) => {
      const { storage, data } = memory();
      const pages = [page()];
      data.set(
        SAFE_ACTIVITY_KEY,
        JSON.stringify({
          schemaVersion,
          pages,
          ...(schemaVersion.endsWith("v2") ? { generation: "legacy" } : {}),
        }),
      );
      expect(
        loadSafeActivity(storage).accounts[0]?.entries.map(({ page: snapshot }) => snapshot),
      ).toEqual(pages);
      expect(loadSafeActivity(storage).scopes).toEqual([]);
      expect(storage.setItem).not.toHaveBeenCalled();
    },
  );
  it("Clear survives reload and fences old writes and admission before storage events", async () => {
    const { storage, data } = memory();
    bookmarks(storage);
    const scope = { chainId: 1, safe };
    const access = mutation(storage);
    const fence = await captureSafeActivityFence(scope, access);
    const first = await saveSafeActivityPage([], page(), { ...access, ...fence });
    const cleared = await removeSafeActivity(first.accounts, scope, { ...access, ...fence });
    const reloaded = loadSafeActivity(storage);
    expect(reloaded.accounts).toEqual([]);
    expect(safeActivityScopeState(reloaded, scope).automatic).toBe(false);
    expect(safeActivityScopeState(reloaded, scope).epoch).not.toBe(fence.scopeEpoch);
    const before = data.get(SAFE_ACTIVITY_KEY);
    const late = await saveSafeActivityPage(first.accounts, page(), { ...access, ...fence });
    expect(late.discarded).toBe("scope");
    expect(late.transientPages).toBeUndefined();
    expect(data.get(SAFE_ACTIVITY_KEY)).toBe(before);
    const admit = vi.fn();
    await expect(admitSafeActivityScope(scope, fence, admit, access)).rejects.toThrow(/changed/);
    expect(admit).not.toHaveBeenCalled();
    expect(cleared.generation).toBe("legacy");
  });
  it("explicit Import resumes only the chosen scope without rewriting unrelated source pages", async () => {
    const { storage, data } = memory();
    bookmarks(storage, [
      { chainId: 1, safe },
      { chainId: 1, safe: other },
    ]);
    const access = mutation(storage),
      scope = { chainId: 1, safe };
    const first = await saveSafeActivityPage([], page(), access);
    const both = await saveSafeActivityPage(first.accounts, page({ safe: other }), access);
    const unrelated = JSON.stringify(both.accounts.find((account) => account.safe === other));
    await removeSafeActivity(both.accounts, scope, access);
    const old = await captureSafeActivityFence(scope, access);
    const resumed = await enableSafeActivityAutomation(scope, { ...access, ...old });
    expect(resumed.scopeEpoch).not.toBe(old.scopeEpoch);
    expect(safeActivityScopeState(loadSafeActivity(storage), scope).automatic).toBe(true);
    expect(
      JSON.stringify(loadSafeActivity(storage).accounts.find((account) => account.safe === other)),
    ).toBe(unrelated);
    const before = data.get(SAFE_ACTIVITY_KEY);
    await expect(enableSafeActivityAutomation(scope, { ...access, ...old })).rejects.toThrow(
      /changed/,
    );
    expect(data.get(SAFE_ACTIVITY_KEY)).toBe(before);
    await checkSafeActivityFence(scope, resumed, access);
    const accepted = await saveSafeActivityPage([], page(), {
      ...access,
      ...resumed,
      initialOnly: true,
    });
    expect(accepted.persisted).toBe(true);
  });
  it("remove/re-add of identical bookmarks and pages cannot recreate an old valid fence", async () => {
    const { storage } = memory();
    bookmarks(storage);
    const access = mutation(storage),
      scope = { chainId: 1, safe };
    const fence = await captureSafeActivityFence(scope, access);
    const first = await saveSafeActivityPage([], page(), { ...access, ...fence });
    saveSavedSafes([], storage);
    const removed = await removeSafeActivity(first.accounts, scope, { ...access, ...fence });
    expect(removed.generation).not.toBe(fence.generation);
    bookmarks(storage);
    const nextFence = await captureSafeActivityFence(scope, access);
    const next = await saveSafeActivityPage([], page(), { ...access, ...nextFence });
    expect(next.accounts).toEqual(first.accounts);
    const late = await saveSafeActivityPage(first.accounts, page({ kind: "history" }), {
      ...access,
      ...fence,
    });
    expect(late.discarded).toBe("generation");
    expect(late.transientPages).toBeUndefined();
    await expect(checkSafeActivityFence(scope, fence, access)).rejects.toThrow(/changed/);
  });
  it("does not automatically retry a retained initial error or append another initial into a continuation", async () => {
    const { storage, data } = memory();
    bookmarks(storage);
    const access = mutation(storage);
    const failed = await saveSafeActivityPage(
      [],
      page({ status: "auth_required", rows: [], examined: 0 }),
      access,
    );
    const before = data.get(SAFE_ACTIVITY_KEY);
    const duplicate = await saveSafeActivityPage([], page(), { ...access, initialOnly: true });
    expect(duplicate.skipped).toBe("existing");
    expect(data.get(SAFE_ACTIVITY_KEY)).toBe(before);
    expect(duplicate.accounts).toEqual(failed.accounts);
    const continuation = await saveSafeActivityPage(
      [],
      page({ kind: "history", offset: 2 }),
      access,
    );
    const late = await saveSafeActivityPage([], page({ kind: "history" }), {
      ...access,
      initialOnly: true,
    });
    expect(late.skipped).toBe("existing");
    expect(late.accounts).toEqual(continuation.accounts);
  });
  it("keeps a failed-lock/read incoming capability but never makes an unlocked write", async () => {
    vi.stubGlobal("navigator", {});
    const { storage, data } = memory();
    bookmarks(storage);
    const pageValue = page();
    const unavailable = { storage, generation: "legacy" as const, initialOnly: true };
    const noLock = await saveSafeActivityPage([], pageValue, unavailable);
    expect(noLock.transientPages).toEqual([pageValue]);
    expect(data.has(SAFE_ACTIVITY_KEY)).toBe(false);
    await expect(captureSafeActivityFence({ chainId: 1, safe }, unavailable)).rejects.toThrow(
      /lock/,
    );
    const options = mutation(storage);
    storage.getItem.mockImplementation((key) => {
      if (key === SAFE_ACTIVITY_KEY) throw new Error("blocked");
      return data.get(key) ?? null;
    });
    const readFailed = await saveSafeActivityPage([], pageValue, options);
    expect(readFailed.transientPages).toEqual([pageValue]);
    expect(readFailed.warning).toMatch(/only in this tab/);
    expect(data.has(SAFE_ACTIVITY_KEY)).toBe(false);
  });
  it("preserves a Clear fence even when a later operation cannot acquire the lock", async () => {
    vi.stubGlobal("navigator", {});
    const { storage } = memory();
    bookmarks(storage);
    const scope = { chainId: 1, safe },
      options = mutation(storage);
    const fence = await captureSafeActivityFence(scope, options);
    await removeSafeActivity([], scope, options);
    const refused = await saveSafeActivityPage([], page(), { storage, ...fence });
    expect(refused.discarded).toBe("scope");
    expect(refused.transientPages).toBeUndefined();
  });
});

describe("retained import snapshots", () => {
  it("keeps the first initial category and its continuations when a duplicate finishes late", async () => {
    const { storage, data } = memory();
    bookmarks(storage);
    const options = { ...mutation(storage), initialOnly: true };
    const first = await saveSafeActivityPage([], page(), options);
    const continued = await saveSafeActivityPage(
      first.accounts,
      page({ offset: 2 }),
      mutation(storage),
    );
    const before = data.get(SAFE_ACTIVITY_KEY);
    const late = await saveSafeActivityPage([], page({ rows: [row({}, "99")] }), options);
    expect(late.accounts).toEqual(continued.accounts);
    expect(data.get(SAFE_ACTIVITY_KEY)).toBe(before);
  });
  it("roundtrips a source snapshot separately from authority-free bookmarks", async () => {
    const { storage, data } = memory();
    bookmarks(storage);
    const source = page();
    const result = await saveSafeActivityPage([], source, mutation(storage));
    expect(result.persisted).toBe(true);
    expect(loadSafeActivity(storage).accounts).toEqual(result.accounts);
    expect(JSON.parse(data.get("safu.saved-safes.v1") ?? "null")).toEqual({
      schemaVersion: "safu.saved-safes.v1",
      safes: [{ chainId: 1, safe, name: "Treasury" }],
    });
    expect(result.accounts[0]?.entries.map(({ page: snapshot }) => snapshot)[0]).toEqual(source);
  });
  it("rereads persisted scopes before writes/removals without resurrecting another tab's deletion", async () => {
    const { storage } = memory();
    bookmarks(storage, [
      { chainId: 1, safe },
      { chainId: 1, safe: other },
    ]);
    const tabA = (await saveSafeActivityPage([], page(), mutation(storage))).accounts;
    const tabB = (await saveSafeActivityPage(tabA, page({ safe: other }), mutation(storage)))
      .accounts;
    const fresh = await saveSafeActivityPage(tabA, page({ kind: "history" }), mutation(storage));
    expect(fresh.accounts.find((item) => item.safe === other)).toEqual(
      tabB.find((item) => item.safe === other),
    );
    await removeSafeActivity(tabA, { chainId: 1, safe: other }, mutation(storage));
    expect(
      (await saveSafeActivityPage(tabB, page({ offset: 2 }), mutation(storage))).accounts.map(
        (item) => item.safe,
      ),
    ).toEqual([safe]);
  });
  it("discards a late page when the account was removed, without restoring its snapshot", async () => {
    const { storage, data } = memory();
    bookmarks(storage);
    const initial = await saveSafeActivityPage([], page(), mutation(storage));
    expect(saveSavedSafes([], storage).warning).toBeUndefined();
    await removeSafeActivity(initial.accounts, { chainId: 1, safe }, mutation(storage));
    const before = data.get(SAFE_ACTIVITY_KEY);
    const late = await saveSafeActivityPage(initial.accounts, page(), mutation(storage));
    expect(late.discarded).toBe("generation");
    expect(late.transientPages).toBeUndefined();
    expect(late.accounts).toEqual([]);
    expect(data.get(SAFE_ACTIVITY_KEY)).toBe(before);
  });
  it("never replaces retained rows with an unavailable/limited/auth-required page", async () => {
    const { storage, data } = memory();
    bookmarks(storage);
    const initial = await saveSafeActivityPage([], page(), mutation(storage));
    const before = data.get(SAFE_ACTIVITY_KEY);
    await (["unavailable", "rate_limited", "auth_required", "unsupported"] as const).reduce<
      Promise<void>
    >(async (previous, status) => {
      await previous;
      const failed = page({ status, rows: [], examined: 0 });
      const result = await saveSafeActivityPage(initial.accounts, failed, mutation(storage));
      expect(result.accounts).toEqual(initial.accounts);
      expect(result.transientPages).toEqual([failed]);
      expect(data.get(SAFE_ACTIVITY_KEY)).toBe(before);
    }, Promise.resolve());
  });
  it("bounds per-account pages and deduplicates display hashes without collapsing nonce competitors", async () => {
    const { storage } = memory();
    bookmarks(storage);
    const first = row(),
      competitor = row({}, "8");
    const initial = await saveSafeActivityPage(
      [],
      page({ rows: [first, competitor] }),
      mutation(storage),
    );
    const duplicate = await saveSafeActivityPage(
      initial.accounts,
      page({ offset: 2, rows: [first] }),
      mutation(storage),
    );
    expect(safeActivityRows(duplicate.accounts[0])).toHaveLength(2);
    const moved = { ...first, source: { ...first.source, isExecuted: true } };
    const history = await saveSafeActivityPage(
      duplicate.accounts,
      page({ kind: "history", rows: [moved], retrievedAt: "2026-10-16T01:00:00Z" }),
      mutation(storage),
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
  it("rechecks orphan membership after acquisition and preserves freshly saved pages", async () => {
    const { storage, data } = memory();
    bookmarks(storage, [
      { chainId: 1, safe },
      { chainId: 1, safe: other },
    ]);
    const initial = await saveSafeActivityPage([], page({ safe: other }), mutation(storage));
    bookmarks(storage, []);
    let release: (() => void) | undefined;
    const gate = new Promise<void>((finish) => {
      release = finish;
    });
    const options: ActivityMutation & { intent: "orphan-cleanup" } = {
      ...mutation(storage),
      intent: "orphan-cleanup",
      locks: {
        async request(name, supplied, action) {
          if (supplied.ifAvailable) throw new Error("Expected a queued persistence lock");
          await gate;
          supplied.signal.throwIfAborted();
          return action({ name, mode: "exclusive" });
        },
      },
    };
    const pending = removeSafeActivity(initial.accounts, { chainId: 1, safe: other }, options);
    bookmarks(storage, [{ chainId: 1, safe: other }]);
    const fresh = await saveSafeActivityPage(
      initial.accounts,
      page({ safe: other, kind: "history" }),
      mutation(storage),
    );
    const before = data.get(SAFE_ACTIVITY_KEY);
    storage.setItem.mockClear();
    expect(release).toBeDefined();
    release?.();
    const result = await pending;
    expect(result.accounts).toEqual(fresh.accounts);
    expect(result.accounts[0]?.entries.map(({ page: snapshot }) => snapshot)).toHaveLength(2);
    expect(data.get(SAFE_ACTIVITY_KEY)).toBe(before);
    expect(storage.setItem).not.toHaveBeenCalled();
    const explicit = await removeSafeActivity(
      result.accounts,
      { chainId: 1, safe: other },
      mutation(storage),
    );
    expect(explicit.accounts).toEqual([]);
    expect(storage.setItem).toHaveBeenCalledTimes(1);
  });

  it("refuses orphan cleanup on unreadable bookmarks without clearing stored or tab accounts", async () => {
    const { storage, data } = memory();
    bookmarks(storage);
    const initial = await saveSafeActivityPage([], page(), mutation(storage));
    const before = data.get(SAFE_ACTIVITY_KEY);
    data.set("safu.saved-safes.v1", "{broken");
    storage.setItem.mockClear();
    const options: ActivityMutation & { intent: "orphan-cleanup" } = {
      ...mutation(storage),
      intent: "orphan-cleanup",
    };
    const result = await removeSafeActivity(initial.accounts, { chainId: 1, safe }, options);
    expect(result.accounts).toEqual(initial.accounts);
    expect(result.warning).toMatch(/bookmarks.*checked/i);
    expect(data.get(SAFE_ACTIVITY_KEY)).toBe(before);
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it("retains tab accounts when an automatic cleanup lock cannot be acquired", async () => {
    const { storage, data } = memory();
    bookmarks(storage);
    const initial = await saveSafeActivityPage([], page(), mutation(storage));
    const before = data.get(SAFE_ACTIVITY_KEY);
    storage.setItem.mockClear();
    const options: ActivityMutation & { intent: "orphan-cleanup" } = {
      ...mutation(storage),
      intent: "orphan-cleanup",
      locks: {
        async request() {
          throw new Error("unavailable");
        },
      },
    };
    const result = await removeSafeActivity(initial.accounts, { chainId: 1, safe }, options);
    expect(result.accounts).toEqual(initial.accounts);
    expect(result.warning).toMatch(/cleanup/i);
    expect(data.get(SAFE_ACTIVITY_KEY)).toBe(before);
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it("keeps old persisted data on write quota failure and returns only the incoming transient page", async () => {
    const { storage, data } = memory();
    bookmarks(storage);
    const initial = await saveSafeActivityPage([], page(), mutation(storage));
    const before = data.get(SAFE_ACTIVITY_KEY);
    storage.setItem.mockImplementation(() => {
      throw new Error("quota");
    });
    const incoming = page({ kind: "history" });
    const failed = await saveSafeActivityPage(initial.accounts, incoming, mutation(storage));
    expect(failed.persisted).toBe(false);
    expect(failed.warning).toMatch(/kept only in this tab/);
    expect(failed.accounts).toEqual(initial.accounts);
    expect(failed.transientPages).toEqual([incoming]);
    expect(data.get(SAFE_ACTIVITY_KEY)).toBe(before);
    const cleared = await removeSafeActivity(
      initial.accounts,
      { chainId: 1, safe },
      mutation(storage),
    );
    expect(cleared.accounts).toEqual([]);
    expect(cleared.warning).toMatch(/may remain/);
    expect(data.get(SAFE_ACTIVITY_KEY)).toBe(before);
  });
  it("retains the actionable local capacity hint without reflecting arbitrary storage errors", async () => {
    const { storage, data } = memory();
    bookmarks(storage);
    const pages = Array.from({ length: 32 }, (_, index) =>
      page({ safe: numberToHex(index + 100, { size: 20 }) }),
    );
    data.set(SAFE_ACTIVITY_KEY, JSON.stringify({ schemaVersion: SAFE_ACTIVITY_KEY, pages }));
    const session = loadSafeActivity(storage).accounts;
    const before = data.get(SAFE_ACTIVITY_KEY);
    const full = await saveSafeActivityPage(session, page(), mutation(storage));
    expect(full.warning).toContain(
      "There is room for snapshots from 32 Safes. Clear a snapshot first.",
    );
    expect(full.transientPages).toEqual([page()]);
    expect(data.get(SAFE_ACTIVITY_KEY)).toBe(before);
    data.delete(SAFE_ACTIVITY_KEY);
    storage.setItem.mockImplementation(() => {
      throw new Error("private arbitrary diagnostic");
    });
    const failed = await saveSafeActivityPage([], page(), mutation(storage));
    expect(failed.warning).toMatch(/kept only in this tab/);
    expect(failed.warning).not.toContain("private arbitrary diagnostic");
  });

  it("does not overwrite unreadable or oversized storage and preserves the bounded session copy", async () => {
    const { storage, data } = memory();
    bookmarks(storage);
    const session = (await saveSafeActivityPage([], page(), mutation(storage))).accounts;
    await [
      "{broken",
      " ".repeat(MAX_SAFE_ACTIVITY_BYTES + 1),
      JSON.stringify({ schemaVersion: "other", pages: [] }),
    ].reduce<Promise<void>>(async (previous, text) => {
      await previous;
      data.set(SAFE_ACTIVITY_KEY, text);
      expect(loadSafeActivity(storage).warning).toBeDefined();
      const result = await saveSafeActivityPage(
        session,
        page({ kind: "history" }),
        mutation(storage),
      );
      expect(result.accounts).toEqual(session);
      expect(result.warning).toBeDefined();
      expect(data.get(SAFE_ACTIVITY_KEY)).toBe(text);
    }, Promise.resolve());
  });
  it("refuses over32 scopes or repeated pages on hydration before exposing rows", async () => {
    const { storage, data } = memory();
    const pages = Array.from({ length: 33 }, (_, index) =>
      page({ safe: numberToHex(index + 1, { size: 20 }) }),
    );
    for (const invalid of [pages, [page(), page()], Array.from({ length: 100_000 }, () => null)]) {
      data.set(
        SAFE_ACTIVITY_KEY,
        JSON.stringify({ schemaVersion: SAFE_ACTIVITY_KEY, pages: invalid }),
      );
      expect(loadSafeActivity(storage).accounts).toEqual([]);
      expect(loadSafeActivity(storage).warning).toBeDefined();
    }
  });
  it("enforces2MiB without silent eviction while preserving one bounded incoming page", async () => {
    const { storage, data } = memory();
    bookmarks(storage);
    const large: `0x${string}` = `0x${"12".repeat(128 * 1024)}`;
    const sourceRows = [row({}, "7", large), row({}, "8", large)];
    let accounts = (await saveSafeActivityPage([], page({ rows: sourceRows }), mutation(storage)))
      .accounts;
    await ([2, 4] as const).reduce<Promise<void>>(async (previous, offset) => {
      await previous;
      accounts = (
        await saveSafeActivityPage(accounts, page({ rows: sourceRows, offset }), mutation(storage))
      ).accounts;
    }, Promise.resolve());
    const before = data.get(SAFE_ACTIVITY_KEY);
    const incoming = page({
      kind: "history",
      rows: sourceRows.map((item) => ({ ...item, source: { ...item.source, isExecuted: true } })),
    });
    const failed = await saveSafeActivityPage(accounts, incoming, mutation(storage));
    expect(failed.persisted).toBe(false);
    expect(failed.accounts).toEqual(accounts);
    expect(failed.transientPages).toEqual([incoming]);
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
    const result = await saveSafeActivityPage([], page({ rows: [forged] }), mutation(storage));
    expect(loadSafeActivity(storage).accounts).toEqual(result.accounts);
    await expect(
      recoverSafeImportApprovals(forged, { signal: new AbortController().signal }),
    ).rejects.toThrow();
  });
});

describe("source page boundary and presentation", () => {
  it("shows submission ages without changing Queue nonce/competitor ordering or latest-observation selection", () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-10-17T12:00:00Z"));
    const older = row({}, "1");
    const competing = row({}, "2");
    const later = {
      ...row({}, "3"),
      proposal: createProposal({
        chainId: 1,
        safe,
        transaction: { ...row().proposal.transaction, nonce: "8" },
      }),
    };
    const latest = {
      ...older,
      source: { ...older.source, submissionDate: "2026-10-17T11:59:00Z" },
    };
    const account = {
      chainId: 1,
      safe,
      entries: [
        page({ rows: [later, older] }),
        page({ offset: 2, rows: [competing, latest], retrievedAt: "2026-10-17T12:00:00Z" }),
      ].map((snapshot) => ({ role: "ordinary" as const, page: snapshot })),
    };
    const markup = renderToStaticMarkup(
      <SafeActivity
        layout="transactions"
        scope={{ chainId: 1, safe }}
        account={account}
        busy={false}
        paused={false}
        onReview={() => {}}
        onContinue={() => {}}
        onClear={() => {}}
        onExportTransient={() => {}}
      />,
    );
    const hashes = [older, competing].map(({ proposal }) => proposal.safeTxHash).sort();
    expect(markup.indexOf(`data-proposal-hash="${hashes[0]}"`)).toBeLessThan(
      markup.indexOf(`data-proposal-hash="${hashes[1]}"`),
    );
    expect(markup.indexOf(`data-proposal-hash="${hashes[1]}"`)).toBeLessThan(
      markup.indexOf(`data-proposal-hash="${later.proposal.safeTxHash}"`),
    );
    expect(markup).toContain("1m ago");
    expect(markup).toMatch(/datetime="2026-10-17T11:59:00Z"/i);
    expect(markup).toContain("Source-reported submission time");
    expect(markup).toContain("Source-reported submission date unavailable.");
  });

  it("groups source History dates, keeping unknown dates separate without inventing an execution date", () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-10-17T12:00:00Z"));
    const known = {
      ...row({}, "1"),
      source: { ...row().source, isExecuted: true, executionDate: "2026-10-16T12:00:00Z" },
    };
    const unknown = {
      ...row({}, "2"),
      source: { ...row().source, isExecuted: true, submissionDate: "2026-10-15T12:00:00Z" },
    };
    const account = {
      chainId: 1,
      safe,
      entries: [page({ kind: "history", rows: [unknown, known] })].map((snapshot) => ({
        role: "ordinary" as const,
        page: snapshot,
      })),
    };
    const render = (detail: boolean, embedded: boolean) =>
      renderToStaticMarkup(
        <SafeActivity
          layout={embedded ? "embedded" : "transactions"}
          selectedKind="history"
          selectedHash={detail ? known.proposal.safeTxHash : undefined}
          scope={{ chainId: 1, safe }}
          account={account}
          busy={false}
          paused={false}
          onReview={() => {}}
          onContinue={() => {}}
          onClear={() => {}}
          onExportTransient={() => {}}
        />,
      );
    const markup = render(false, false);
    expect(markup).toContain("Source dates · local time");
    expect(markup).toContain("Execution date unavailable");
    expect(markup).toContain("Source-reported execution date unavailable.");
    expect(markup.indexOf(`data-proposal-hash="${known.proposal.safeTxHash}"`)).toBeLessThan(
      markup.indexOf(`data-proposal-hash="${unknown.proposal.safeTxHash}"`),
    );
    expect(markup).toContain("Source-reported execution");
    expect(render(true, false)).not.toContain("safe-activity-date-divider");
    expect(render(false, true)).not.toContain("safe-activity-date-divider");
    expect(render(false, true)).not.toContain("Source dates · local time");
  });

  it.each(["clean-zero", "nonzero", "omitted-zero"] as const)(
    "keeps exact accessible source evidence while quieting only %s metadata",
    (mode) => {
      const candidate: SafeImportRow["approvalCandidates"][number] = {
        owner: other,
        signature: `0x${"01".repeat(64)}1b`,
      };
      const record = {
        ...row(),
        approvalCandidates: mode === "nonzero" ? [candidate] : [],
        examinedApprovals: mode === "clean-zero" ? 0 : 1,
        unsupportedApprovals: mode === "omitted-zero" ? 1 : 0,
      };
      const source = page({ rows: [record] });
      const before = JSON.stringify(source);
      const fetcher = vi.spyOn(globalThis, "fetch");
      const markup = renderToStaticMarkup(
        <SafeActivity
          layout="transactions"
          scope={{ chainId: 1, safe }}
          account={{ chainId: 1, safe, entries: [{ role: "ordinary", page: source }] }}
          busy={false}
          paused={false}
          onReview={() => {}}
          onContinue={() => {}}
          onClear={() => {}}
          onExportTransient={() => {}}
        />,
      );
      const badge = markup.match(/<span class="safe-activity-candidates[^>]*>/)?.[0];
      expect(badge).toBeDefined();
      expect(badge).toContain(`data-empty="${mode === "clean-zero"}"`);
      expect(badge).toContain(`data-omitted="${mode === "omitted-zero"}"`);
      if (mode === "clean-zero") expect(badge).toContain('aria-hidden="true"');
      else expect(badge).not.toContain('aria-hidden="true"');
      expect(markup).toContain(
        `${mode === "nonzero" ? 1 : 0} imported approval candidates; not verified until Review.`,
      );
      expect(markup).toContain(
        `${mode === "omitted-zero" ? 1 : 0} unsupported source records omitted.`,
      );
      expect(markup).toContain("Source-reported submission date unavailable.");
      expect(markup).toContain('<span aria-hidden="true">—</span>');
      const described = markup.match(
        /data-testid="toggle-activity-summary" aria-describedby="([^"]+)"/,
      )?.[1];
      expect(described).toBeDefined();
      expect(described).toContain("-approvals");
      expect(described).toContain("-source-date");
      for (const id of described?.split(" ") ?? []) {
        expect(markup.split(`id="${id}"`)).toHaveLength(2);
      }
      // The referenced description remains outside the visually hidden badge.
      expect(markup).toMatch(
        /<span>[01]<\/span><\/span><span class="sr-only" id="[^"]+-approvals">/,
      );
      expect(markup).toContain("Signatures, current owners and quorum are checked in Review.");
      expect(JSON.stringify(source)).toBe(before);
      expect(fetcher).not.toHaveBeenCalled();
    },
  );
  it("keeps known and future source dates distinct with unique unknown descriptions", () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-10-17T12:00:00Z"));
    const records = [null, "2026-10-17T11:59:00Z", "2026-10-18T12:00:00Z", null].map(
      (date, index) => ({
        ...row({}, String(index + 1)),
        source: { ...row().source, submissionDate: date },
      }),
    );
    const snapshots = [
      page({ rows: records.slice(0, 2), hasMore: true, nextOffset: 2 }),
      page({ rows: records.slice(2), offset: 2 }),
    ];
    const markup = renderToStaticMarkup(
      <SafeActivity
        layout="transactions"
        scope={{ chainId: 1, safe }}
        account={{
          chainId: 1,
          safe,
          entries: snapshots.map((snapshot) => ({ role: "ordinary", page: snapshot })),
        }}
        busy={false}
        paused={false}
        onReview={() => {}}
        onContinue={() => {}}
        onClear={() => {}}
        onExportTransient={() => {}}
      />,
    );
    expect(markup).toMatch(/datetime="2026-10-17T11:59:00Z"/i);
    expect(markup).toMatch(/datetime="2026-10-18T12:00:00Z"/i);
    expect(markup).toContain("Future source date");
    expect(markup).toContain("1m ago");
    const descriptions = [...markup.matchAll(/id="([^"]+-source-date)"/g)].map((match) => match[1]);
    expect(descriptions).toHaveLength(2);
    expect(new Set(descriptions).size).toBe(2);
    const summaryDescriptions = [
      ...markup.matchAll(/data-testid="toggle-activity-summary" aria-describedby="([^"]+)"/g),
    ].flatMap((match) => match[1]?.split(" ") ?? []);
    for (const id of descriptions) expect(summaryDescriptions).toContain(id);
    expect(markup.match(/Source-reported submission date unavailable\./g)).toHaveLength(2);
  });
  it("retains failed category status across reload without fabricating an empty successful import", async () => {
    const { storage } = memory();
    bookmarks(storage);
    const failed = page({ status: "auth_required", rows: [], examined: 0 });
    const result = await saveSafeActivityPage([], failed, mutation(storage));
    expect(result.persisted).toBe(true);
    const account = loadSafeActivity(storage).accounts[0];
    const markup = renderToStaticMarkup(
      <SafeActivity
        scope={{ chainId: 1, safe }}
        account={account}
        busy={false}
        paused={false}
        onReview={() => {}}
        onContinue={() => {}}
        onClear={() => {}}
        onExportTransient={() => {}}
      />,
    );
    expect(markup).toContain("source requires API access");
    expect(markup).toContain("category was not imported");
    expect(markup).not.toContain("No proposals in the retained");
  });
  it.each([
    "none",
    "history-only",
    "neighbor",
    "unsupported",
    "unavailable",
    "rate_limited",
    "auth_required",
  ] as const)("does not label an unobserved Queue as zero: %s", (mode) => {
    const snapshots =
      mode === "none"
        ? []
        : mode === "history-only"
          ? [page({ kind: "history", rows: [], examined: 0 })]
          : mode === "neighbor"
            ? [page({ safe: other })]
            : [page({ status: mode, rows: [], examined: 0 })];
    const markup = renderToStaticMarkup(
      <SafeActivity
        layout="transactions"
        scope={{ chainId: 1, safe }}
        account={{
          chainId: 1,
          safe: mode === "neighbor" ? other : safe,
          entries: snapshots.map((snapshot) => ({ role: "ordinary" as const, page: snapshot })),
        }}
        busy={false}
        paused={false}
        onReview={() => {}}
        onContinue={() => {}}
        onClear={() => {}}
        onExportTransient={() => {}}
      />,
    );
    const tab = /<button[^>]*data-testid="activity-tab-pending"[^>]*>[\s\S]*?<\/button>/.exec(
      markup,
    )?.[0];
    const id = /aria-describedby="([^"]+)"/.exec(tab ?? "")?.[1];
    expect(id).toBeDefined();
    expect(markup.split(`id="${id}"`)).toHaveLength(2);
    expect(markup).toContain(
      `<span id="${id}" class="sr-only">Queue count is unavailable from the imported snapshots for this Safe.</span>`,
    );
    expect(tab).not.toContain("Queue count is unavailable");
    expect(tab).not.toContain("active imported proposals");
  });
  it("keeps an observed empty Pending count without claiming complete account coverage", () => {
    const markup = renderToStaticMarkup(
      <SafeActivity
        layout="transactions"
        scope={{ chainId: 1, safe }}
        account={{
          chainId: 1,
          safe,
          entries: [{ role: "ordinary", page: page({ rows: [], examined: 0 }) }],
        }}
        busy={false}
        paused={false}
        onReview={() => {}}
        onContinue={() => {}}
        onClear={() => {}}
        onExportTransient={() => {}}
      />,
    );
    expect(markup).toContain('aria-label="0 active imported proposals"');
    expect(markup).not.toContain("queue-count-unavailable");
    expect(markup).toContain("Snapshots may be stale or incomplete");
  });
  it.each(["unsupported", "unavailable", "rate_limited", "auth_required"] as const)(
    "keeps the cached positive Queue count after a failed observation: %s",
    async (status) => {
      const { storage } = memory();
      bookmarks(storage);
      const initial = await saveSafeActivityPage(
        [],
        page({ rows: [row({}, "1"), row({}, "2")] }),
        mutation(storage),
      );
      const failure = await saveSafeActivityPage(
        initial.accounts,
        page({ status, rows: [], examined: 0 }),
        mutation(storage),
      );
      const exact = JSON.stringify(failure.accounts);
      const markup = renderToStaticMarkup(
        <SafeActivity
          layout="transactions"
          scope={{ chainId: 1, safe }}
          account={failure.accounts[0]}
          transient={failure.transientPages}
          warning={failure.warning}
          currentNonce="7"
          busy={false}
          paused={false}
          onReview={() => {}}
          onContinue={() => {}}
          onClear={() => {}}
          onExportTransient={() => {}}
        />,
      );
      expect(markup).toContain('aria-label="2 active imported proposals"');
      expect(markup).not.toContain("queue-count-unavailable");
      expect(JSON.stringify(failure.accounts)).toBe(exact);
      expect(failure.accounts).toEqual(initial.accounts);
    },
  );
  it("formats signed native values only using the matching configured chain", async () => {
    const account: SafeActivityAccount = {
      chainId: 1,
      safe,
      entries: [page()].map((snapshot) => ({ role: "ordinary" as const, page: snapshot })),
    };
    const render = (chainId: number) =>
      renderToStaticMarkup(
        <SafeActivity
          scope={{ chainId: 1, safe }}
          account={account}
          currency={{ chainId, nativeCurrencyDecimals: 18, nativeCurrencySymbol: "ETH" }}
          busy={false}
          paused={false}
          onReview={() => {}}
          onContinue={() => {}}
          onClear={() => {}}
          onExportTransient={() => {}}
        />,
      );
    expect(render(1)).toContain("0.000000000000000007 ETH");
    expect(render(8453)).toContain("7 base units");
    expect(render(8453)).not.toContain(" ETH");
  });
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
  it("does no source/wallet work on render and keeps source history read-only", async () => {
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
        account={{
          chainId: 1,
          safe,
          entries: [history].map((snapshot) => ({ role: "ordinary" as const, page: snapshot })),
        }}
        busy={false}
        paused={false}
        onReview={unexpected}
        onContinue={unexpected}
        onClear={unexpected}
        onExportTransient={unexpected}
      />,
    );
    expect(unexpected).not.toHaveBeenCalled();
    expect(markup).not.toContain('data-testid="open-imported-proposal"');
    expect(markup).toContain("Source reports success");
    expect(markup).toContain("not a checked receipt");
    expect(markup).toContain("Snapshots may be stale or incomplete");
    expect(markup).toContain("Saved in this browser");
    expect(markup).toContain("Incoming transfers are a separate recent source observation");
  });
  it("hides a neighboring account and exposes rejected/unsupported/unknown status without readiness claims", async () => {
    const source = page({
      rows: [{ ...row(), unsupportedApprovals: 1, examinedApprovals: 1 }],
      rejected: 1,
      examined: 2,
    });
    const render = (scopeSafe: SafeProposal["safe"]) =>
      renderToStaticMarkup(
        <SafeActivity
          scope={{ chainId: 1, safe: scopeSafe }}
          account={{
            chainId: 1,
            safe,
            entries: [source].map((snapshot) => ({ role: "ordinary" as const, page: snapshot })),
          }}
          busy={false}
          paused={false}
          onReview={() => {}}
          onContinue={() => {}}
          onClear={() => {}}
          onExportTransient={() => {}}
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

describe("explicit source import work", () => {
  const pending = { chainId: 1, safe, kind: "pending", offset: 0 } satisfies Parameters<
    typeof readSafeActivityPages
  >[0][number];
  const queries = [pending, { chainId: 1, safe, kind: "history", offset: 0 }] satisfies Parameters<
    typeof readSafeActivityPages
  >[0];
  it("paces one source request at a time, including the first start, and never crawls next pages", async () => {
    vi.useFakeTimers();
    const starts: number[] = [];
    const source = vi.spyOn(api, "safeImport").mockImplementation(async (query) => {
      starts.push(Date.now());
      return page({ ...query });
    });
    const accepted = vi.fn(() => true);
    const result = readSafeActivityPages(queries, {
      signal: new AbortController().signal,
      onPage: accepted,
    });
    await vi.advanceTimersByTimeAsync(599);
    expect(source).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(source).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(600);
    expect(await result).toEqual({ completed: 2, stopped: false });
    const [first, second] = starts;
    if (first === undefined || second === undefined) throw new Error("Missing request start");
    expect(second - first).toBeGreaterThanOrEqual(600);
    await vi.advanceTimersByTimeAsync(5000);
    expect(source).toHaveBeenCalledTimes(2);
    expect(accepted).toHaveBeenCalledTimes(2);
  });
  it("stops queued work on source limits or a consumer storage refusal", async () => {
    vi.useFakeTimers();
    const source = vi
      .spyOn(api, "safeImport")
      .mockResolvedValue(page({ status: "rate_limited", rows: [], examined: 0 }));
    const result = readSafeActivityPages(queries, {
      signal: new AbortController().signal,
      onPage: () => true,
    });
    await vi.advanceTimersByTimeAsync(600);
    expect(await result).toEqual({ completed: 1, stopped: true });
    source.mockResolvedValue(page());
    const refused = readSafeActivityPages(queries, {
      signal: new AbortController().signal,
      onPage: () => false,
    });
    await vi.advanceTimersByTimeAsync(600);
    expect(await refused).toEqual({ completed: 1, stopped: true });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(source).toHaveBeenCalledTimes(2);
  });
  it("discards a late source result after cancellation before persistence or another start", async () => {
    vi.useFakeTimers();
    let finish: ((page: SafeImportPage) => void) | undefined;
    const source = vi.spyOn(api, "safeImport").mockImplementation(
      () =>
        new Promise((done) => {
          finish = done;
        }),
    );
    const controller = new AbortController();
    const accepted = vi.fn(() => true);
    const result = readSafeActivityPages(queries, { signal: controller.signal, onPage: accepted });
    const failure = expect(result).rejects.toThrow("Cancelled source import");
    await vi.advanceTimersByTimeAsync(600);
    controller.abort(new Error("Cancelled source import"));
    if (!finish) throw new Error("Missing held response");
    finish(page());
    await failure;
    await vi.advanceTimersByTimeAsync(6000);
    expect(source).toHaveBeenCalledOnce();
    expect(accepted).not.toHaveBeenCalled();
  });
  it("refuses excessive groups and distinct-page/scope violations before requesting a source", async () => {
    const source = vi.spyOn(api, "safeImport");
    const options = { signal: new AbortController().signal, onPage: () => true };
    await expect(
      readSafeActivityPages(
        Array.from({ length: 9 }, () => pending),
        options,
      ),
    ).rejects.toThrow();
    await expect(readSafeActivityPages([pending, pending], options)).rejects.toThrow();
    await expect(
      readSafeActivityPages(
        Array.from({ length: 5 }, (_, index) => ({ ...pending, chainId: index + 1 })),
        options,
      ),
    ).rejects.toThrow();
    expect(source).not.toHaveBeenCalled();
  });
});

describe("generation-fenced snapshot repair", () => {
  it("hydrates valid v1 without writes, then preserves every page in explicit v7 roles", async () => {
    const { storage, data } = memory();
    bookmarks(storage, [
      { chainId: 1, safe },
      { chainId: 1, safe: other },
    ]);
    const original = [page(), page({ safe: other })];
    const text = JSON.stringify({ schemaVersion: SAFE_ACTIVITY_KEY, pages: original });
    data.set(SAFE_ACTIVITY_KEY, text);
    storage.setItem.mockClear();
    const loaded = loadSafeActivity(storage);
    expect(loaded.generation).toBe("legacy");
    expect(
      loaded.accounts.flatMap((account) => account.entries.map(({ page: snapshot }) => snapshot)),
    ).toEqual(original);
    expect(storage.setItem).not.toHaveBeenCalled();
    const options = mutation(storage);
    expect(await captureActivityGeneration(options)).toBe("legacy");
    await checkActivityGeneration("legacy", options);
    expect(storage.setItem).not.toHaveBeenCalled();
    const result = await saveSafeActivityPage(loaded.accounts, page({ kind: "history" }), options);
    expect(result.persisted).toBe(true);
    expect(JSON.parse(data.get(SAFE_ACTIVITY_KEY) ?? "null")).toEqual({
      schemaVersion: "safu.safe-activity.v7",
      generation: "legacy",
      scopes: [],
      entries: [original[0], page({ kind: "history" }), original[1]].map((snapshot) => ({
        role: "ordinary",
        page: snapshot,
      })),
    });
    expect(await captureActivityGeneration(options)).toBe("legacy");
  });

  it("writes only an empty fresh epoch after exact unreadable confirmation", async () => {
    const { storage, data } = memory();
    bookmarks(storage);
    data.set("tracked-token-fixture", "unchanged");
    data.set("submitted-reference-fixture", "accepted hash");
    data.set(SAFE_ACTIVITY_KEY, "{broken");
    const unrelated = [...data].filter(([key]) => key !== SAFE_ACTIVITY_KEY);
    const options = mutation(storage);
    expect(loadSafeActivity(storage).unreadable?.raw).toBe("{broken");
    const result = await resetUnreadableSafeActivity("{broken", options);
    expect(result.status).toBe("reset");
    const loaded = loadSafeActivity(storage);
    expect(loaded.generation).not.toBe("legacy");
    expect(loaded.generation).toMatch(/^[0-9a-f-]{36}$/);
    expect(loaded.accounts).toEqual([]);
    expect([...data].filter(([key]) => key !== SAFE_ACTIVITY_KEY)).toEqual(unrelated);
    expect(safeActivityScopeState(loaded, { chainId: 1, safe }).automatic).toBe(false);
    const fence = await captureSafeActivityFence({ chainId: 1, safe }, options);
    const resumed = await enableSafeActivityAutomation(
      { chainId: 1, safe },
      { ...options, ...fence },
    );
    const incoming = await saveSafeActivityPage([], page(), { ...options, ...resumed });
    expect(incoming.persisted).toBe(true);
    expect(loadSafeActivity(storage).accounts).toEqual(incoming.accounts);
    expect(loadSafeActivity(storage).generation).toBe(loaded.generation);
  });

  it.each(["changed unreadable", "repaired"])(
    "refuses stale confirmation after %s bytes",
    async (mode) => {
      const { storage, data } = memory();
      const current =
        mode === "repaired"
          ? JSON.stringify({ schemaVersion: SAFE_ACTIVITY_KEY, pages: [page()] })
          : "{different";
      data.set(SAFE_ACTIVITY_KEY, current);
      const result = await resetUnreadableSafeActivity("{old", mutation(storage));
      expect(result.status).toBe("changed");
      expect(data.get(SAFE_ACTIVITY_KEY)).toBe(current);
      expect(storage.setItem).not.toHaveBeenCalled();
    },
  );

  it("does not reset even exact bytes that are already a valid v1 store", async () => {
    const { storage, data } = memory();
    const text = JSON.stringify({ schemaVersion: SAFE_ACTIVITY_KEY, pages: [page()] });
    data.set(SAFE_ACTIVITY_KEY, text);
    expect((await resetUnreadableSafeActivity(text, mutation(storage))).status).toBe("changed");
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it("refuses inaccessible confirmation and preserves bytes on a failed write", async () => {
    const { storage, data } = memory();
    data.set(SAFE_ACTIVITY_KEY, "{broken");
    const original = storage.getItem.getMockImplementation();
    storage.getItem.mockImplementation(() => {
      throw new Error("denied");
    });
    expect(loadSafeActivity(storage).unreadable?.raw).toBeUndefined();
    expect((await resetUnreadableSafeActivity("{broken", mutation(storage))).status).toBe("failed");
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(original).toBeDefined();
    storage.getItem.mockImplementation((key) => data.get(key) ?? null);
    storage.setItem.mockImplementation(() => {
      throw new Error("quota");
    });
    expect((await resetUnreadableSafeActivity("{broken", mutation(storage))).status).toBe("failed");
    expect(data.get(SAFE_ACTIVITY_KEY)).toBe("{broken");
  });

  it("distinguishes successful write with failed readback from unchanged data", async () => {
    const { storage, data } = memory();
    data.set(SAFE_ACTIVITY_KEY, "{broken");
    let reads = 0;
    storage.getItem.mockImplementation((key) => {
      if (key === SAFE_ACTIVITY_KEY && ++reads === 2) throw new Error("readback denied");
      return data.get(key) ?? null;
    });
    const result = await resetUnreadableSafeActivity("{broken", mutation(storage));
    expect(result.status).toBe("unconfirmed");
    if (result.status !== "reset")
      expect(result.message).toMatch(/written but could not be confirmed/);
    expect(data.get(SAFE_ACTIVITY_KEY)).not.toBe("{broken");
  });

  it("discarding an obsolete epoch is different from an unknown fence or removed Safe", async () => {
    const { storage, data } = memory();
    bookmarks(storage);
    const options = mutation(storage);
    const generation = await captureActivityGeneration(options);
    data.set(SAFE_ACTIVITY_KEY, "{broken");
    const unknown = await saveSafeActivityPage([], page(), { ...options, generation });
    expect(unknown.transientPages).toEqual([page()]);
    expect(unknown.discarded).toBeUndefined();
    expect(data.get(SAFE_ACTIVITY_KEY)).toBe("{broken");
    await resetUnreadableSafeActivity("{broken", options);
    const marker = data.get(SAFE_ACTIVITY_KEY);
    const stale = await saveSafeActivityPage([], page(), { ...options, generation });
    expect(stale.discarded).toBe("generation");
    expect(stale.transientPages).toBeUndefined();
    expect(stale.warning).toMatch(/snapshots changed/i);
    expect(data.get(SAFE_ACTIVITY_KEY)).toBe(marker);
    const admit = vi.fn();
    await expect(admitSafeActivity(generation, admit, options)).rejects.toThrow(
      /snapshots changed/i,
    );
    expect(admit).not.toHaveBeenCalled();
  });

  it("refuses avoidable source/admission work without a lock API, while retaining returned records", async () => {
    vi.stubGlobal("navigator", {});
    const { storage } = memory();
    bookmarks(storage);
    await expect(captureActivityGeneration({ storage })).rejects.toThrow(/could not be locked/);
    const result = await saveSafeActivityPage([], page(), { storage, generation: "legacy" });
    expect(result.persisted).toBe(false);
    expect(result.transientPages).toEqual([page()]);
    expect(storage.setItem).toHaveBeenCalledTimes(1); // bookmark setup only
    const admit = vi.fn();
    await expect(admitSafeActivity("legacy", admit, { storage })).rejects.toThrow();
    expect(admit).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("bounds a queued lock and observes caller cancellation before any mutation", async () => {
    vi.useFakeTimers();
    const { storage } = memory();
    bookmarks(storage);
    const waiting: NonNullable<ActivityMutation["locks"]> = {
      request(_name, options, _action) {
        if (options.ifAvailable) throw new Error("Expected a queued persistence lock");
        const signal = options.signal;
        return new Promise((_finish, fail) =>
          signal.addEventListener("abort", () => fail(signal.reason), {
            once: true,
          }),
        );
      },
    };
    // AbortSignal.timeout is a native timer; use a caller-controlled deadline here.
    const control = new AbortController();
    const pending = captureActivityGeneration({ storage, locks: waiting, signal: control.signal });
    const rejected = expect(pending).rejects.toThrow("stop waiting");
    control.abort(new Error("stop waiting"));
    await rejected;
    expect(storage.setItem).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("keeps admission synchronous inside the same exclusive resource as mutations", async () => {
    const { storage } = memory();
    bookmarks(storage);
    let held = false;
    const options: ActivityMutation = {
      storage,
      generation: "legacy",
      locks: {
        async request(name, supplied, action) {
          expect(name).toBe(SAFE_ACTIVITY_LOCK);
          expect(supplied.mode).toBe("exclusive");
          expect(supplied.ifAvailable).toBeUndefined();
          held = true;
          try {
            return action({ name, mode: "exclusive" });
          } finally {
            held = false;
          }
        },
      },
    };
    await admitSafeActivity("legacy", () => expect(held).toBe(true), options);
    storage.setItem.mockImplementation(() => expect(held).toBe(true));
    await saveSafeActivityPage([], page(), options);
  });

  it("exports raw text exactly only when well-formed and within actual UTF8 bounds", async () => {
    const vectors = [
      "",
      "{broken",
      "\u0000\n\r",
      "é",
      "世界",
      "😀",
      "\ud800",
      "\udfff",
      "x\ud800y",
      "\ud83d\ude00",
    ];
    await vectors.reduce<Promise<void>>(async (previous, value) => {
      await previous;
      const roundtrip = new TextDecoder().decode(new TextEncoder().encode(value));
      expect(activityRawBackup(value).available).toBe(roundtrip === value);
      if (activityRawBackup(value).available) expect(await new Blob([value]).text()).toBe(value);
    }, Promise.resolve());
    expect(activityRawBackup("é".repeat(MAX_SAFE_ACTIVITY_BYTES / 2)).available).toBe(true);
    expect(activityRawBackup("é".repeat(MAX_SAFE_ACTIVITY_BYTES / 2 + 1)).available).toBe(false);
    expect(activityRawBackup("x".repeat(MAX_SAFE_ACTIVITY_BYTES + 1)).available).toBe(false);
  });
});

it("retains a returned page when its lock deadline expires, without making an unlocked write", async () => {
  const { storage } = memory();
  bookmarks(storage);
  const locks: NonNullable<ActivityMutation["locks"]> = {
    request(_name, options, _action) {
      if (options.ifAvailable) throw new Error("Expected a queued persistence lock");
      const signal = options.signal;
      return new Promise((_done, fail) =>
        signal.addEventListener("abort", () => fail(signal.reason), { once: true }),
      );
    },
  };
  const result = await saveSafeActivityPage([], page(), { storage, generation: "legacy", locks });
  expect(result.persisted).toBe(false);
  expect(result.transientPages).toEqual([page()]);
  expect(result.discarded).toBeUndefined();
  expect(storage.setItem).toHaveBeenCalledTimes(1);
});

describe("Activity action placement", () => {
  it.each([
    { kind: "pending", currentNonce: "6", success: null, busy: false, action: "prepare-rejection" },
    { kind: "pending", currentNonce: "7", success: null, busy: true, action: "prepare-rejection" },
    { kind: "pending", currentNonce: "8", success: null, busy: false, action: undefined },
    { kind: "pending", currentNonce: undefined, success: null, busy: false, action: undefined },
    { kind: "history", currentNonce: "8", success: true, busy: false, action: "send-again" },
    { kind: "history", currentNonce: "8", success: false, busy: false, action: undefined },
  ] as const)(
    "keeps $kind/$currentNonce/$success actions outside evidence with existing guards",
    ({ kind, currentNonce, success, busy, action }) => {
      const record = row();
      record.source = { ...record.source, isExecuted: kind === "history", isSuccessful: success };
      const observed = page({ kind, rows: [record] });
      const html = renderToStaticMarkup(
        <SafeActivity
          layout="transactions"
          selectedKind={kind}
          selectedHash={record.proposal.safeTxHash}
          scope={{ chainId: 1, safe }}
          account={{
            chainId: 1,
            safe,
            entries: [observed].map((snapshot) => ({ role: "ordinary" as const, page: snapshot })),
          }}
          busy={busy}
          paused={false}
          currentNonce={currentNonce}
          currency={{ chainId: 1, nativeCurrencySymbol: "ETH", nativeCurrencyDecimals: 18 }}
          onReview={() => {}}
          onContinue={() => {}}
          onClear={() => {}}
          onExportTransient={() => {}}
          onSendAgain={() => {}}
          onReject={() => {}}
        />,
      );
      const timeline = html.indexOf('data-testid="transaction-timeline"');
      const end = html.indexOf("</section>", timeline);
      const actions = html.indexOf('class="safe-activity-row-actions"');
      expect(timeline).toBeGreaterThan(0);
      expect(actions).toBeGreaterThan(0);
      expect(end).toBeGreaterThan(timeline);
      expect(actions).toBeLessThan(timeline);
      expect(html.match(/class="safe-activity-row-actions"/g)).toHaveLength(1);
      expect(html.slice(timeline, end)).not.toContain('data-testid="send-again"');
      expect(html.slice(timeline, end)).not.toContain('data-testid="prepare-rejection"');
      if (action) {
        expect(html.indexOf(`data-testid="${action}"`)).toBeGreaterThan(actions);
        expect(html).toContain('aria-label="Transaction actions"');
        if (busy) expect(html).toMatch(/data-testid="prepare-rejection"[^>]*disabled=""/);
      } else {
        expect(html).not.toContain('data-testid="send-again"');
        expect(html).not.toContain('data-testid="prepare-rejection"');
      }
    },
  );
});

describe("transaction presentation authority", () => {
  it.each([true, false, null])("keeps a reported History outcome qualified (%s)", (outcome) => {
    const original = row();
    const record = {
      ...original,
      source: {
        ...original.source,
        isExecuted: true,
        isSuccessful: outcome,
        executionDate: "2026-10-17T11:59:00Z",
      },
    };
    const fetcher = vi.spyOn(globalThis, "fetch");
    const html = renderToStaticMarkup(
      <SafeActivity
        layout="transactions"
        selectedKind="history"
        scope={{ chainId: 1, safe }}
        account={{
          chainId: 1,
          safe,
          entries: [page({ kind: "history", rows: [record] })].map((snapshot) => ({
            role: "ordinary" as const,
            page: snapshot,
          })),
        }}
        busy={false}
        paused={false}
        onReview={() => {}}
        onContinue={() => {}}
        onClear={() => {}}
        onExportTransient={() => {}}
      />,
    );
    expect(html).toContain(
      outcome === true
        ? "Reported success"
        : outcome === false
          ? "Reported failure"
          : "Reported execution",
    );
    expect(html).toContain('class="safe-activity-time tx-row-meta"');
    expect(html).toContain("Source-reported execution time: 2026-10-17T11:59:00Z");
    expect(html).toContain("not a checked receipt, asset effect or finality proof");
    expect(html).not.toContain('data-testid="open-imported-proposal"');
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("puts the only expanded Review action beside rejection while retaining source uncertainty", () => {
    const record = row();
    const onReview = vi.fn();
    const fetcher = vi.spyOn(globalThis, "fetch");
    const html = renderToStaticMarkup(
      <SafeActivity
        layout="transactions"
        selectedKind="pending"
        selectedHash={record.proposal.safeTxHash}
        scope={{ chainId: 1, safe }}
        currentNonce="7"
        account={{
          chainId: 1,
          safe,
          entries: [page({ rows: [record] })].map((snapshot) => ({
            role: "ordinary" as const,
            page: snapshot,
          })),
        }}
        busy={true}
        paused={false}
        onReview={onReview}
        onReject={() => {}}
        onContinue={() => {}}
        onClear={() => {}}
        onExportTransient={() => {}}
      />,
    );
    const audit = html.indexOf('class="transaction-approval-candidates"');
    const actions = html.indexOf('class="safe-activity-row-actions"', audit);
    expect(html.match(/data-testid="open-imported-proposal"/g)).toHaveLength(1);
    expect(html.indexOf('data-testid="open-imported-proposal"')).toBeGreaterThan(actions);
    expect(html.indexOf('data-testid="prepare-rejection"')).toBeGreaterThan(actions);
    expect(html).toMatch(/data-testid="open-imported-proposal"[^>]*disabled=""/);
    expect(html).toContain(
      "Source-reported activity. Signatures and execution are unverified here.",
    );
    expect(html).toContain(record.proposal.safeTxHash);
    expect(onReview).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("Transaction summary hierarchy", () => {
  it("keeps pending freshness in Source details and the exact source time accessible", () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-10-17T12:00:00Z"));
    const record = row();
    record.source.submissionDate = "2026-10-17T11:59:00Z";
    const html = renderToStaticMarkup(
      <SafeActivity
        layout="transactions"
        scope={{ chainId: 1, safe }}
        account={{
          chainId: 1,
          safe,
          entries: [page({ rows: [record] })].map((snapshot) => ({
            role: "ordinary" as const,
            page: snapshot,
          })),
        }}
        busy={false}
        paused={false}
        onReview={() => {}}
        onContinue={() => {}}
        onClear={() => {}}
        onExportTransient={() => {}}
      />,
    );
    const summaryStart = html.indexOf('data-testid="toggle-activity-summary"');
    const summary = html.slice(summaryStart, html.indexOf("</a>", summaryStart));
    expect(summary).toContain("1m ago");
    expect(summary).not.toContain("Submitted");
    expect(summary).not.toContain("Pending when imported");
    expect(summary).toContain('aria-label="Source-reported submission time: 2026-10-17T11:59:00Z"');
    expect(html).toContain("Pending when imported. This snapshot may be stale or incomplete.");
    expect(html.indexOf('data-testid="activity-source-panel"')).toBeLessThan(
      html.indexOf('data-testid="safe-activity-pending"'),
    );
    expect(html).toContain('data-testid="clear-safe-activity"');
  });

  it("links each closed Source trigger to its own mounted evidence panel", () => {
    const html = renderToStaticMarkup(
      <>
        {[safe, other].map((address) => (
          <SafeActivity
            key={address}
            layout="transactions"
            scope={{ chainId: 1, safe: address }}
            account={{
              chainId: 1,
              safe: address,
              entries: [page({ safe: address, rows: [row({ safe: address })] })].map(
                (snapshot) => ({
                  role: "ordinary" as const,
                  page: snapshot,
                }),
              ),
            }}
            busy={false}
            paused={false}
            onReview={() => {}}
            onContinue={() => {}}
            onClear={() => {}}
            onExportTransient={() => {}}
          />
        ))}
      </>,
    );
    const triggers = [
      ...html.matchAll(/<button\b[^>]*data-testid="toggle-activity-source"[^>]*>/g),
    ];
    expect(triggers).toHaveLength(2);
    const panels = new Set<string>();
    for (const [trigger] of triggers) {
      const panelId = /aria-controls="([^"]+)"/.exec(trigger)?.[1];
      const triggerId = /\bid="([^"]+)"/.exec(trigger)?.[1];
      if (!panelId || !triggerId) throw new Error("Source trigger is missing its panel identity");
      expect(trigger).toContain('type="button"');
      expect(trigger).toContain('aria-expanded="false"');
      expect(panels.has(panelId)).toBe(false);
      panels.add(panelId);
      const panelStart = html.indexOf(`<div id="${panelId}"`);
      expect(panelStart).toBeGreaterThanOrEqual(0);
      const panel = html.slice(panelStart, html.indexOf(">", panelStart) + 1);
      expect(panel).toContain('data-testid="activity-source-panel"');
      expect(panel).toContain('role="region"');
      expect(panel).toContain(`aria-labelledby="${triggerId}"`);
      expect(panel).toContain('hidden=""');
    }
    expect(html.match(/class="disclosure safe-activity-import-records"/g)).toHaveLength(2);
    expect(html.match(/data-testid="clear-safe-activity"/g)).toHaveLength(2);
  });

  it.each([undefined, { kind: "multisig" as const, query: "#7" }])(
    "keeps History filters initially collapsed and active selection discoverable (%j)",
    (filter) => {
      const html = renderToStaticMarkup(
        <SafeActivity
          layout="transactions"
          selectedKind="history"
          selectedHistoryFilter={filter}
          onHistoryFilterChange={() => {}}
          scope={{ chainId: 1, safe }}
          account={{
            chainId: 1,
            safe,
            entries: [page({ kind: "history" })].map((snapshot) => ({
              role: "ordinary" as const,
              page: snapshot,
            })),
          }}
          busy={false}
          paused={false}
          onReview={() => {}}
          onContinue={() => {}}
          onClear={() => {}}
          onExportTransient={() => {}}
        />,
      );
      const toggleStart = html.indexOf('data-testid="toggle-history-filter"');
      const toggle = html.slice(toggleStart, html.indexOf("</button>", toggleStart));
      expect(toggle).toContain('aria-expanded="false"');
      expect(toggle).toContain(`aria-pressed="${filter !== undefined}"`);
      expect(html).not.toContain('data-testid="history-filter"');
      expect(html).toContain('data-testid="download-observed-history"');
      expect(html).toContain("not complete account history");
      expect(html).toContain("Review checks signatures and fresh Safe state");
    },
  );
});

describe("label-first transaction counterparties", () => {
  const recipient: Address = "0x3333333333333333333333333333333333333333";
  const tokenId = 9007199254740993n;
  const maximum = (1n << 256n) - 1n;
  const tokenAbi = parseAbi([
    "function approve(address,uint256)",
    "function transferFrom(address,address,uint256)",
    "function setApprovalForAll(address,bool)",
    "function safeTransferFrom(address,address,uint256)",
    "function safeTransferFrom(address,address,uint256,uint256,bytes)",
    "function safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)",
  ]);
  function renderCounterparty(
    data: `0x${string}`,
    contacts: Contact[] = [],
    kind: "pending" | "history" = "pending",
    layout: "transactions" | "embedded" = "transactions",
  ) {
    const record = row({}, "0", data);
    record.source.isExecuted = kind === "history";
    record.source.isSuccessful = kind === "history" ? false : null;
    const before = JSON.stringify(record);
    vi.stubGlobal("window", {
      localStorage: {
        getItem: () => JSON.stringify({ schemaVersion: "safu.contacts.v1", contacts }),
      },
    });
    const html = renderToStaticMarkup(
      <ContactsProvider>
        <SafeActivity
          layout={layout}
          selectedKind={kind}
          scope={{ chainId: 1, safe }}
          account={{
            chainId: 1,
            safe,
            entries: [page({ kind, rows: [record] })].map((snapshot) => ({
              role: "ordinary" as const,
              page: snapshot,
            })),
          }}
          busy={false}
          paused={false}
          onReview={() => {}}
          onContinue={() => {}}
          onClear={() => {}}
          onExportTransient={() => {}}
        />
      </ContactsProvider>,
    );
    expect(JSON.stringify(record)).toBe(before);
    return html;
  }
  it.each([
    {
      data: encodeFunctionData({
        abi: tokenAbi,
        functionName: "approve",
        args: [recipient, maximum],
      }),
      label: "Approval to",
      quantity: `${maximum} units or token ID`,
    },
    {
      data: encodeFunctionData({
        abi: tokenAbi,
        functionName: "transferFrom",
        args: [safe, recipient, tokenId],
      }),
      label: "Decoded to",
      quantity: `${tokenId} units or token ID`,
    },
    {
      data: encodeFunctionData({
        abi: tokenAbi,
        functionName: "setApprovalForAll",
        args: [recipient, true],
      }),
      label: "Decoded operator",
      quantity: "Enable operator",
    },
    {
      data: encodeFunctionData({
        abi: tokenAbi,
        functionName: "setApprovalForAll",
        args: [recipient, false],
      }),
      label: "Decoded operator",
      quantity: "Revoke operator",
    },
    {
      data: encodeFunctionData({
        abi: tokenAbi,
        functionName: "safeTransferFrom",
        args: [safe, recipient, tokenId],
      }),
      label: "Decoded to",
      quantity: `Token #${tokenId}`,
    },
    {
      data: encodeFunctionData({
        abi: tokenAbi,
        functionName: "safeTransferFrom",
        args: [safe, recipient, tokenId, 11n, "0x"],
      }),
      label: "Decoded to",
      quantity: `11 units of #${tokenId}`,
    },
    {
      data: encodeFunctionData({
        abi: tokenAbi,
        functionName: "safeBatchTransferFrom",
        args: [safe, recipient, [tokenId, 7n], [11n, 19n], "0x"],
      }),
      label: "Decoded to",
      quantity: "2 token IDs",
    },
  ])(
    "keeps $label and $quantity visible, exact and distinct from verified approvals",
    ({ data, label, quantity }) => {
      const fetcher = vi.spyOn(globalThis, "fetch");
      const html = renderCounterparty(data);
      const targetStart = html.indexOf('class="safe-activity-target"');
      const visible = html.slice(
        html.indexOf(">", targetStart) + 1,
        html.indexOf('<span class="sr-only"', targetStart),
      );
      expect(visible).toContain(label === "Decoded to" ? "To" : label);
      expect(visible).toContain("0x3333…3333");
      expect(visible).not.toContain(recipient);
      expect(html).toContain(quantity);
      if (!quantity.endsWith("operator")) expect(visible).toContain(quantity);
      expect(html).toContain(`${label}: ${recipient}`);
      expect(html).toContain("0 imported approval candidates; not verified until Review.");
      expect(fetcher).not.toHaveBeenCalled();
    },
  );
  it("binds advisory names to the chain without replacing the canonical recipient or reported outcome", () => {
    const data = encodeFunctionData({
      abi: tokenAbi,
      functionName: "approve",
      args: [recipient, 7n],
    });
    const contacts: Contact[] = [
      { chainId: 10, address: recipient, name: "Other chain" },
      { chainId: 1, address: other, name: "Other address" },
      { chainId: 1, address: recipient, name: "Treasury <advisory>" },
    ];
    const html = renderCounterparty(data, contacts, "history");
    expect(html).toContain("Treasury &lt;advisory&gt;");
    expect(html).toContain("Saved contact: Treasury &lt;advisory&gt;");
    expect(html).toContain(`${recipient} · Saved contact:`);
    expect(html).toContain("7 units or token ID");
    expect(html).toContain("Reported failure");
    expect(html).not.toContain("Other chain");
    expect(html).not.toContain("Other address");
    const unmatched = renderCounterparty(data, contacts.slice(0, 2));
    expect(unmatched).not.toContain("contact-provenance");
    expect(unmatched).toContain("0x3333…3333");
  });
  it("retains the existing full secondary in the embedded consumer", () => {
    const data = encodeFunctionData({
      abi: tokenAbi,
      functionName: "approve",
      args: [recipient, 7n],
    });
    const html = renderCounterparty(data, [], "pending", "embedded");
    expect(html).toContain(`7 units or token ID · ${recipient}`);
    expect(html).not.toContain(`Approval to: ${recipient}`);
  });
});

describe("observed-nonce active Queue", () => {
  it("excludes consumed-nonce competitors without suppressing different hashes at the current nonce", () => {
    const old = row({}, "1");
    const current = {
      ...row({}, "2"),
      proposal: createProposal({
        chainId: 1,
        safe,
        transaction: { ...row().proposal.transaction, nonce: "8" },
      }),
    };
    const competitor = {
      ...current,
      proposal: createProposal({
        chainId: 1,
        safe,
        transaction: { ...current.proposal.transaction, value: "3" },
      }),
    };
    const executedCompetitor = {
      ...old,
      proposal: createProposal({
        chainId: 1,
        safe,
        transaction: { ...old.proposal.transaction, value: "9" },
      }),
      source: { ...old.source, isExecuted: true },
    };
    const account = {
      chainId: 1,
      safe,
      entries: [
        page({ rows: [old, current] }),
        page({ offset: 2, rows: [competitor] }),
        page({ kind: "history", rows: [executedCompetitor], retrievedAt: "2026-10-17T00:00:00Z" }),
      ].map((snapshot) => ({ role: "ordinary" as const, page: snapshot })),
    };
    const exact = JSON.stringify(account);
    expect(
      safeActivityRows(account)
        .filter((item) => isActivePending(item, "8"))
        .map(({ row: record }) => record.proposal.safeTxHash),
    ).toEqual([current.proposal.safeTxHash, competitor.proposal.safeTxHash]);
    expect(JSON.stringify(account)).toBe(exact);
    const properties = {
      scope: { chainId: 1, safe },
      account,
      currentNonce: "8",
      busy: false,
      paused: false,
      onReview() {},
      onContinue() {},
      onClear() {},
      onExportTransient() {},
    };
    const list = renderToStaticMarkup(
      <SafeActivity {...properties} layout="transactions" selectedKind="pending" />,
    );
    expect(list).toContain("Earlier proposal records");
    expect(list).toContain(`/transactions/${old.proposal.safeTxHash}`);
    expect(list).not.toContain(`data-proposal-hash="${old.proposal.safeTxHash}"`);
    expect(list).toContain(`data-proposal-hash="${current.proposal.safeTxHash}"`);
    expect(list).toContain(`data-proposal-hash="${competitor.proposal.safeTxHash}"`);
    const direct = renderToStaticMarkup(
      <SafeActivity
        {...properties}
        layout="transactions"
        selectedKind="pending"
        selectedHash={old.proposal.safeTxHash}
      />,
    );
    expect(direct).toContain(`data-proposal-hash="${old.proposal.safeTxHash}"`);
    expect(direct).toContain("Older nonce");
  });
});

describe("ordinary and nonce-filtered query identities", () => {
  function filtered(nonce: string, retrievedAt: string) {
    const original = row();
    const record = {
      ...original,
      proposal: createProposal({
        chainId: 1,
        safe,
        transaction: { ...original.proposal.transaction, nonce },
      }),
    };
    return page({ nonceFloor: nonce, retrievedAt, rows: [record] });
  }
  it("retains ordinary evidence once, replaces the prior floor and resumes an explicit ordinary head", async () => {
    const { storage } = memory();
    bookmarks(storage);
    const ordinary = page();
    const original = JSON.stringify(ordinary);
    let stored = await saveSafeActivityPage([], ordinary, mutation(storage));
    stored = await saveSafeActivityPage(
      stored.accounts,
      filtered("8", "2026-10-17T00:00:00Z"),
      mutation(storage),
    );
    expect(stored.accounts[0]?.entries.map(({ page: snapshot }) => snapshot)).toHaveLength(2);
    stored = await saveSafeActivityPage(
      stored.accounts,
      filtered("9", "2026-10-18T00:00:00Z"),
      mutation(storage),
    );
    expect(stored.accounts[0]?.entries.map(({ page: snapshot }) => snapshot)).toHaveLength(3);
    expect(
      stored.accounts[0]?.entries.find((entry) => entry.role === "retained-pending")?.page
        .nonceFloor,
    ).toBe("8");
    expect(
      stored.accounts[0]?.entries
        .map(({ page: snapshot }) => snapshot)
        .filter((p) => p.nonceFloor !== undefined)
        .map((p) => p.nonceFloor),
    ).toEqual(["9", "8"]);
    expect(
      JSON.stringify(
        stored.accounts[0]?.entries
          .map(({ page: snapshot }) => snapshot)
          .find((p) => p.nonceFloor === undefined),
      ),
    ).toBe(original);
    const resumed = { ...ordinary, retrievedAt: "2026-10-18T00:00:00Z" };
    stored = await saveSafeActivityPage(stored.accounts, resumed, mutation(storage));
    expect(
      stored.accounts[0]?.entries
        .map(({ page: snapshot }) => snapshot)
        .filter((p) => p.nonceFloor === undefined),
    ).toEqual([resumed]);
    expect(JSON.stringify(ordinary)).toBe(original);
  });
  it("keeps the existing twenty-page quota and recovers an unsaved filtered response without erasing evidence", async () => {
    const { storage } = memory();
    bookmarks(storage);
    let stored = await saveSafeActivityPage([], page(), mutation(storage));
    const queries = (["pending", "history"] as const).flatMap((kind) =>
      Array.from({ length: 10 }, (_, index) => ({ kind, offset: index * 2 })),
    );
    stored = await queries.reduce(
      async (previous, query) =>
        saveSafeActivityPage((await previous).accounts, page(query), mutation(storage)),
      Promise.resolve(stored),
    );

    const before = JSON.stringify(loadSafeActivity(storage));
    const fresh = filtered("8", "2026-10-17T00:00:00Z");
    const result = await saveSafeActivityPage(stored.accounts, fresh, mutation(storage));
    expect(result.persisted).toBe(false);
    expect(result.transientPages).toEqual([fresh]);
    expect(result.warning).toMatch(/kept only in this tab/);
    expect(JSON.stringify(loadSafeActivity(storage))).toBe(before);
    expect(
      loadSafeActivity(storage).accounts[0]?.entries.map(({ page: snapshot }) => snapshot),
    ).toHaveLength(20);
  });
});

it("uses complete current-head membership only within its observed scope, time and nonce window", () => {
  const record = row();
  const previous = page({ rows: [record] });
  const item = { row: record, page: previous };
  const head = page({
    rows: [],
    examined: 0,
    nonceFloor: "7",
    retrievedAt: "2026-10-17T00:00:00Z",
  });
  const before = JSON.stringify(previous);
  expect(isActivePending(item, "7", [head])).toBe(false);
  expect(isActivePending(item, "7", [{ ...head, hasMore: true }])).toBe(true);
  expect(
    isActivePending({ ...item, page: { ...previous, retrievedAt: "2026-10-18T00:00:00Z" } }, "7", [
      head,
    ]),
  ).toBe(true);
  expect(isActivePending(item, "7", [{ ...head, chainId: 2 }])).toBe(true);
  expect(isActivePending(item, "7", [{ ...head, nonceFloor: "8" }])).toBe(true);
  expect(JSON.stringify(previous)).toBe(before);
});

it.each(["absent", "present", "partial"] as const)(
  "keeps rejection eligibility consistent with %s current-head cancellation evidence",
  (membership) => {
    const proposal = row();
    const cancellation = {
      ...proposal,
      proposal: createProposal({
        chainId: 1,
        safe,
        transaction: { ...proposal.proposal.transaction, to: safe, value: "0" },
      }),
    };
    const ordinary = page({ rows: [cancellation] });
    const head = page({
      nonceFloor: "7",
      retrievedAt: "2026-10-17T00:00:00Z",
      rows: membership === "present" ? [proposal, cancellation] : [proposal],
      examined: membership === "absent" ? 1 : 2,
      duplicates: membership === "partial" ? 1 : 0,
      hasMore: membership === "partial",
      nextOffset: membership === "partial" ? 2 : null,
    });
    const account = {
      chainId: 1,
      safe,
      entries: [ordinary, head].map((snapshot) => ({ role: "ordinary" as const, page: snapshot })),
    };
    const before = JSON.stringify(account);
    const html = renderToStaticMarkup(
      <SafeActivity
        scope={{ chainId: 1, safe }}
        account={account}
        layout="transactions"
        selectedKind="pending"
        selectedHash={proposal.proposal.safeTxHash}
        currentNonce="7"
        busy={false}
        paused={false}
        onReview={() => {}}
        onReject={() => {}}
        onContinue={() => {}}
        onClear={() => {}}
        onExportTransient={() => {}}
      />,
    );
    if (membership === "absent") {
      expect(html).toContain('data-testid="prepare-rejection"');
      expect(html).toContain(`/transactions/${cancellation.proposal.safeTxHash}`);
      expect(html).not.toContain(`data-proposal-hash="${cancellation.proposal.safeTxHash}"`);
    } else {
      expect(html).not.toContain('data-testid="prepare-rejection"');
      expect(
        safeActivityRows(account).some(
          (item) =>
            isActivePending(item, "7", [head]) &&
            item.row.proposal.safeTxHash === cancellation.proposal.safeTxHash,
        ),
      ).toBe(true);
    }
    expect(html).toContain(`data-proposal-hash="${proposal.proposal.safeTxHash}"`);
    expect(JSON.stringify(account)).toBe(before);
  },
);

describe("atomic History discovery checkpoint", () => {
  const scope = { chainId: 1, safe };
  const now = Date.parse("2026-10-17T12:00:00Z");
  const oldAt = "2026-10-16T12:00:00Z";
  function source(nonces: number[], offset = 0, retrievedAt = oldAt, hasMore = true) {
    return page({
      kind: "history",
      offset,
      retrievedAt,
      hasMore,
      nextOffset: hasMore && offset < 18 ? offset + 2 : null,
      rows: nonces.map((nonce) => {
        const input = row({}, "9007199254740993");
        return {
          ...input,
          proposal: createProposal({
            ...scope,
            transaction: { ...input.proposal.transaction, nonce: String(nonce) },
          }),
          source: { ...input.source, isExecuted: true, executionDate: "2099-01-01T00:00:00Z" },
        };
      }),
    });
  }
  function setup(full = false) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const f = memory();
    bookmarks(f.storage);
    const head = source([6, 5]);
    const pages = full
      ? Array.from({ length: 10 }, (_, index) =>
          source([26 - index * 2, 25 - index * 2], index * 2),
        )
      : [head, source([4, 3], 2)];
    const pending = (full ? pages : [source([9, 8])]).map((snapshot) =>
      page({
        ...snapshot,
        kind: "pending",
        rows: snapshot.rows.map((record) => ({
          ...record,
          source: { ...record.source, isExecuted: false, executionDate: null },
        })),
      }),
    );
    const originals = [...pages, ...pending];
    f.data.set(
      SAFE_ACTIVITY_KEY,
      JSON.stringify({
        schemaVersion: "safu.safe-activity.v5",
        generation: "legacy",
        entries: originals.map((snapshotValue) => ({ role: "ordinary", page: snapshotValue })),
        scopes: [],
      }),
    );
    return { ...f, originals, oldHead: pages[0] ?? head };
  }
  async function admit(f: ReturnType<typeof setup>) {
    const options = {
      ...mutation(f.storage),
      refreshKind: "history" as const,
      refreshFence: activityRefreshFence(loadSafeActivity(f.storage), scope, "history"),
    };
    const anchor = await admitHistoryDiscovery(scope, options);
    return { ...options, refreshFence: anchor.refreshFence };
  }
  it("hydrates v5 without writes and seeds v7 only at actual admission, preserving exact ordinary pages", async () => {
    const f = setup();
    const original = f.data.get(SAFE_ACTIVITY_KEY);
    f.storage.setItem.mockClear();
    expect(loadSafeActivity(f.storage).warning).toBeUndefined();
    expect(f.storage.setItem).not.toHaveBeenCalled();
    await admit(f);
    const stored = JSON.parse(f.data.get(SAFE_ACTIVITY_KEY) ?? "null");
    expect(stored.schemaVersion).toBe("safu.safe-activity.v7");
    expect(f.storage.setItem).toHaveBeenCalledOnce();
    expect(stored.entries).toEqual(
      f.originals.map((snapshotValue) => ({ role: "ordinary", page: snapshotValue })),
    );
    expect(JSON.parse(original ?? "null").entries).toEqual(stored.entries);
    expect(stored.scopes[0].historyDiscovery).toEqual({
      checkpoint: {
        hashes: f.oldHead.rows.map((recordValue) => recordValue.proposal.safeTxHash),
        observation: { kind: "history", offset: 0, retrievedAt: oldAt },
      },
    });
  });
  it("does not turn a capped partial head into the next cycle's successful anchor", async () => {
    const f = setup();
    const options = await admit(f);
    const checkpoint = loadSafeActivity(f.storage).scopes?.[0]?.historyDiscovery?.checkpoint;
    const pages = Array.from({ length: 10 }, (_, index) =>
      source([50 - index * 2, 49 - index * 2], index * 2, new Date(now).toISOString()),
    );
    const result = await saveHistoryDiscoveryPages(
      loadSafeActivity(f.storage).accounts,
      { pages, discovery: { outcome: "bounded_incomplete", transport: "job" } },
      options,
    );
    expect(result.persisted).toBe(true);
    expect(result.scopes?.[0]?.historyDiscovery).toEqual({
      checkpoint,
      gap: { checkedAt: now, outcome: "bounded_incomplete" },
    });
    expect(
      result.accounts[0]?.entries
        .filter(({ role }) => role === "ordinary")
        .map(({ page: snapshotValue }) => snapshotValue),
    ).toEqual(f.originals);
    const nextOptions = await admit(f);
    expect(loadSafeActivity(f.storage).scopes?.[0]?.historyDiscovery?.checkpoint).toEqual(
      checkpoint,
    );
    vi.setSystemTime(now + 60_000);
    const repeatedPages = pages.map((snapshotValue) => ({
      ...snapshotValue,
      retrievedAt: new Date(now + 60_000).toISOString(),
    }));
    const repeated = await saveHistoryDiscoveryPages(
      result.accounts,
      { pages: repeatedPages, discovery: { outcome: "bounded_incomplete", transport: "job" } },
      nextOptions,
    );
    expect(repeated.persisted).toBe(true);
    expect(repeated.accounts[0]?.entries).toHaveLength(result.accounts[0]?.entries.length ?? -1);
    expect(repeated.scopes?.[0]?.historyDiscovery?.checkpoint).toEqual(checkpoint);
    expect(
      repeatedPages.every((snapshotValue) =>
        repeated.accounts[0]?.entries.some(
          (entry) => JSON.stringify(entry.page) === JSON.stringify(snapshotValue),
        ),
      ),
    ).toBe(true);
    expect(
      repeated.accounts[0]?.entries
        .filter(({ role }) => role === "ordinary")
        .map(({ page: snapshotValue }) => snapshotValue),
    ).toEqual(f.originals);
    const finalOptions = await admit(f);
    const later = source([50, 49], 0, new Date(now + 120_000).toISOString());
    vi.setSystemTime(now + 120_000);
    await expect(
      saveHistoryDiscoveryPages(
        repeated.accounts,
        { pages: [later], discovery: { outcome: "checkpoint_overlap", transport: "job" } },
        finalOptions,
      ),
    ).resolves.toMatchObject({ persisted: false, transientPages: [later] });
    expect(loadSafeActivity(f.storage).scopes?.[0]?.historyDiscovery?.checkpoint).toEqual(
      checkpoint,
    );
  });
  it.each(["capacity", "quota"] as const)(
    "keeps old bytes/checkpoint on %s refusal and preserves every exact new page for download",
    async (failure) => {
      const f = setup(failure === "capacity");
      const options = await admit(f);
      const before = f.data.get(SAFE_ACTIVITY_KEY);
      const checkpoint = loadSafeActivity(f.storage).scopes?.[0]?.historyDiscovery?.checkpoint;
      const overlap = f.oldHead.rows[0];
      if (!overlap) throw new Error("Missing anchor");
      const head = source([90, 89], 0, new Date(now).toISOString());
      const continuation = page({
        ...source([88, 87], 2, new Date(now).toISOString()),
        rows: [source([88, 87], 2, new Date(now).toISOString()).rows[0], overlap].filter(
          (recordValue) => recordValue !== undefined,
        ),
      });
      if (failure === "quota")
        f.storage.setItem.mockImplementation(() => {
          throw new Error("Synthetic quota");
        });
      const result = await saveHistoryDiscoveryPages(
        loadSafeActivity(f.storage).accounts,
        {
          pages: [head, continuation],
          discovery: { outcome: "checkpoint_overlap", transport: "job" },
        },
        options,
      );
      expect(result.persisted).toBe(false);
      expect(result.transientPages).toEqual([head, continuation]);
      expect(f.data.get(SAFE_ACTIVITY_KEY)).toBe(before);
      expect(loadSafeActivity(f.storage).scopes?.[0]?.historyDiscovery?.checkpoint).toEqual(
        checkpoint,
      );
      expect(result.warning).toMatch(/download/i);
      const again = await saveHistoryDiscoveryPages(
        result.accounts,
        {
          pages: [head, continuation],
          discovery: { outcome: "checkpoint_overlap", transport: "job" },
        },
        options,
      );
      expect(again.persisted).toBe(false);
      expect(again.transientPages).toEqual([head, continuation]);
      expect(f.data.get(SAFE_ACTIVITY_KEY)).toBe(before);
    },
  );
  it("rejects shifted, foreign or future retrievals and a replaced ordinary-window fence without checkpoint advancement", async () => {
    const f = setup();
    const options = await admit(f);
    const before = f.data.get(SAFE_ACTIVITY_KEY);
    const head = source([9, 8], 0, new Date(now).toISOString());
    const tail = source([7, 6], 2, new Date(now).toISOString());
    await [
      { ...tail, safe: other },
      { ...tail, retrievedAt: "2099-01-01T00:00:00Z" },
      { ...tail, rows: head.rows },
    ].reduce<Promise<void>>(async (previous, bad) => {
      await previous;
      await expect(
        saveHistoryDiscoveryPages(
          loadSafeActivity(f.storage).accounts,
          { pages: [head, bad], discovery: { outcome: "checkpoint_overlap", transport: "job" } },
          options,
        ),
      ).rejects.toThrow();
    }, Promise.resolve());
    expect(f.data.get(SAFE_ACTIVITY_KEY)).toBe(before);
    await saveSafeActivityPage(
      loadSafeActivity(f.storage).accounts,
      source([8, 7], 0, new Date(now - 1000).toISOString()),
      mutation(f.storage),
    );
    const replacement = f.data.get(SAFE_ACTIVITY_KEY);
    expect(
      await saveHistoryDiscoveryPages(
        loadSafeActivity(f.storage).accounts,
        { pages: [head, tail], discovery: { outcome: "checkpoint_overlap", transport: "job" } },
        options,
      ),
    ).toMatchObject({ persisted: false, discarded: "scope" });
    expect(f.data.get(SAFE_ACTIVITY_KEY)).toBe(replacement);
  });
});

it("acknowledges only every exact retained page in order, including an empty terminal observation", () => {
  const head = page({ kind: "history" });
  const terminal = page({
    kind: "history",
    offset: 2,
    rows: [],
    examined: 0,
    hasMore: false,
    nextOffset: null,
  });
  const window = [head, terminal];
  expect(matchesRetainedActivityPages(window, [...window])).toBe(true);
  expect(matchesRetainedActivityPages([head], [head])).toBe(true);
  expect(matchesRetainedActivityPages(window, [head])).toBe(false);
  expect(matchesRetainedActivityPages(window, [terminal])).toBe(false);
  expect(matchesRetainedActivityPages(window, [terminal, head])).toBe(false);
  expect(matchesRetainedActivityPages(window, [head, safeImportPageSchema.parse(terminal)])).toBe(
    false,
  );
  const replacement = page({ kind: "history", retrievedAt: "2026-10-22T10:00:00Z" });
  expect(matchesRetainedActivityPages([replacement, terminal], window)).toBe(false);
  expect(matchesRetainedActivityPages([], [])).toBe(false);
});

describe("atomic loaded Queue window observations", () => {
  const at = Date.parse("2026-10-21T12:00:00Z");
  const scope = { chainId: 1, safe };
  function pending(
    nonces: number[],
    offset: number,
    stamp: number,
    filtered = true,
    hasMore = true,
  ) {
    return page({
      offset,
      retrievedAt: new Date(stamp).toISOString(),
      ...(filtered ? { nonceFloor: "9" } : {}),
      hasMore,
      nextOffset: hasMore && offset < 18 ? offset + 2 : null,
      rows: nonces.map((nonce) => {
        const original = row();
        return {
          ...original,
          proposal: createProposal({
            ...scope,
            transaction: { ...original.proposal.transaction, nonce: String(nonce) },
          }),
        };
      }),
    });
  }
  function setup() {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at + 120000);
    const f = memory();
    bookmarks(f.storage);
    const originals = [
      pending([9, 10], 0, at - 60000, false),
      pending([12, 13], 2, at - 60000, false),
      page({ kind: "history" }),
    ];
    f.data.set(
      SAFE_ACTIVITY_KEY,
      JSON.stringify({
        schemaVersion: "safu.safe-activity.v6",
        generation: "legacy",
        entries: originals.map((snapshot) => ({ role: "ordinary", page: snapshot })),
        scopes: [],
      }),
    );
    const stored = loadSafeActivity(f.storage);
    return {
      ...f,
      originals,
      stored,
      options: () => ({
        ...mutation(f.storage),
        refreshFence: activityRefreshFence(loadSafeActivity(f.storage), scope, "pending"),
      }),
    };
  }
  it("updates reported tail candidates and discovers an unknown hash without changing exact ordinary/History bytes", async () => {
    const f = setup();
    const original = JSON.stringify(f.originals);
    const head = pending([9, 10], 0, at);
    const tail = pending([11, 12], 2, at + 1);
    const candidate = { owner: other, signature: `0x${"01".repeat(64)}1b` };
    const enriched = safeImportPageSchema.parse({
      ...tail,
      rows: tail.rows.map((record) =>
        record.proposal.transaction.nonce === "12"
          ? { ...record, approvalCandidates: [candidate], examinedApprovals: 1 }
          : record,
      ),
    });
    expect(
      safeActivityRows(f.stored.accounts[0]).some(
        ({ row: record }) => record.proposal.transaction.nonce === "11",
      ),
    ).toBe(false);
    const saved = await savePendingWindowPages(
      f.stored.accounts,
      { pages: [head, enriched], pendingWindow: { limit: 2, outcome: "loaded_range" } },
      f.options(),
    );
    expect(saved.persisted).toBe(true);
    expect(ordinaryActivityPages(saved.accounts[0])).toEqual(f.originals);
    expect(latestPendingWindow(saved.accounts[0])).toEqual([head, enriched]);
    const rows = safeActivityRows(saved.accounts[0]);
    expect(
      rows.find(({ row: record }) => record.proposal.transaction.nonce === "11")?.page,
    ).toEqual(enriched);
    expect(
      rows.find(({ row: record }) => record.proposal.transaction.nonce === "12")?.row
        .approvalCandidates,
    ).toEqual([candidate]);
    expect(
      rows.find(({ row: record }) => record.proposal.transaction.nonce === "13"),
    ).toBeDefined();
    expect(JSON.stringify(f.originals)).toBe(original);
    expect(JSON.parse(f.data.get(SAFE_ACTIVITY_KEY) ?? "null").schemaVersion).toBe(
      "safu.safe-activity.v7",
    );
    const fenced = activityRefreshFence(saved, scope, "pending");
    const changedTail = structuredClone(saved);
    const peerTail = changedTail.accounts[0]?.entries.find(
      ({ role, page: snapshot }) => role === "latest-pending-window" && snapshot.offset === 2,
    );
    if (!peerTail) throw new Error("Missing retained tail");
    peerTail.page = { ...peerTail.page, retrievedAt: new Date(at + 2).toISOString() };
    expect(activityRefreshFence(changedTail, scope, "pending")).not.toBe(fenced);
    const next = [pending([9, 10], 0, at + 60000), pending([14, 15], 2, at + 60001)];
    const shifted = await savePendingWindowPages(
      saved.accounts,
      { pages: next, pendingWindow: { limit: 2, outcome: "loaded_range" } },
      f.options(),
    );
    expect(shifted.persisted).toBe(true);
    expect(
      shifted.accounts[0]?.entries.some(
        ({ role, page: snapshot }) =>
          role === "retained-pending" &&
          snapshot.rows.some((record) => record.proposal.transaction.nonce === "11"),
      ),
    ).toBe(true);
    expect(
      safeActivityRows(shifted.accounts[0]).find(
        ({ row: record }) => record.proposal.transaction.nonce === "11",
      ),
    ).toBeDefined();
  });
  it("keeps a later refusal download-only with old window bytes/freshness and the normal failure cooldown", async () => {
    const f = setup();
    const pages = [pending([9, 10], 0, at), pending([11, 12], 2, at + 1)];
    const saved = await savePendingWindowPages(
      f.stored.accounts,
      { pages, pendingWindow: { limit: 2, outcome: "loaded_range" } },
      f.options(),
    );
    const before = JSON.stringify(saved.accounts);
    const received = [pending([9, 10], 0, at + 60000)];
    const failure = await savePendingWindowPages(
      saved.accounts,
      { pages: received, pendingWindow: { limit: 2, outcome: "failure", refusal: "rate_limited" } },
      f.options(),
    );
    expect(JSON.stringify(loadSafeActivity(f.storage).accounts)).toBe(before);
    expect(failure.transientPages).toEqual(received);
    expect(failure.downloadOnly).toBe(true);
    expect(failure.scopes?.find((state) => state.safe === safe)?.pendingRefresh).toEqual({
      checkedAt: at + 120000,
      outcome: "rate_limited",
    });
  });
  it("does not grow storage for repeated stable windows or replace the last Pending reference with History", async () => {
    const f = setup();
    const observedPending = pending([11, 12], 2, at);
    const history = page({
      kind: "history",
      rows: observedPending.rows.map((record) => ({
        ...record,
        source: { ...record.source, isExecuted: true },
      })),
    });
    f.data.set(
      SAFE_ACTIVITY_KEY,
      JSON.stringify({
        schemaVersion: "safu.safe-activity.v6",
        generation: "legacy",
        scopes: [],
        entries: [...f.originals.slice(0, 2), history].map((snapshot) => ({
          role: "ordinary",
          page: snapshot,
        })),
      }),
    );
    let current = loadSafeActivity(f.storage);
    const size = current.accounts[0]?.entries.length;
    if (size === undefined) throw new Error("Missing stored account");
    await [at, at + 30000, at + 60000].reduce<Promise<void>>(async (previous, stamp) => {
      await previous;
      const pages = [pending([9, 10], 0, stamp), pending([11, 12], 2, stamp + 1)];
      const saved = await savePendingWindowPages(
        current.accounts,
        { pages, pendingWindow: { limit: 2, outcome: "loaded_range" } },
        f.options(),
      );
      expect(saved.persisted).toBe(true);
      expect(saved.accounts[0]?.entries).toHaveLength(size + 2);
      current = saved;
    }, Promise.resolve());
    const shifted = await savePendingWindowPages(
      current.accounts,
      {
        pages: [pending([9, 10], 0, at + 90000), pending([14, 15], 2, at + 90001)],
        pendingWindow: { limit: 2, outcome: "loaded_range" },
      },
      f.options(),
    );
    expect(shifted.persisted).toBe(true);
    const archived = shifted.accounts[0]?.entries.find(({ role }) => role === "retained-pending");
    expect(archived?.page.rows.map((record) => record.proposal.transaction.nonce)).toEqual([
      "11",
      "12",
    ]);
    expect(
      ordinaryActivityPages(shifted.accounts[0]).find((snapshot) => snapshot.kind === "history"),
    ).toEqual(history);
  });
  it("does not infer absence from a loaded-range prefix but accepts exact whole-window source end", () => {
    const ordinary = pending([13], 0, at - 60000, false, false);
    const record = ordinary.rows[0];
    if (!record) throw new Error("Missing old observation");
    const head = pending([9, 10], 0, at);
    const tail = pending([11, 12], 2, at + 1);
    expect(isActivePending({ row: record, page: ordinary }, "9", [head, tail])).toBe(true);
    const terminal = pending([], 4, at + 2, true, false);
    expect(isActivePending({ row: record, page: ordinary }, "9", [head, tail, terminal])).toBe(
      false,
    );
    expect(
      isActivePending({ row: record, page: ordinary }, "9", [
        head,
        { ...tail, nonceFloor: "10" },
        terminal,
      ]),
    ).toBe(true);
  });
  it("hydrates a real v6 filtered singleton without a write and keeps it out of ordinary cursors", () => {
    const f = setup();
    const prior = pending([9, 10], 0, at);
    const raw = JSON.stringify({
      schemaVersion: "safu.safe-activity.v6",
      generation: "legacy",
      scopes: [],
      entries: [{ role: "ordinary", page: prior }],
    });
    f.data.set(SAFE_ACTIVITY_KEY, raw);
    f.storage.setItem.mockClear();
    const hydrated = loadSafeActivity(f.storage);
    expect(hydrated.warning).toBeUndefined();
    expect(latestPendingWindow(hydrated.accounts[0])).toEqual([prior]);
    expect(ordinaryActivityPages(hydrated.accounts[0])).toEqual([]);
    expect(f.storage.setItem).not.toHaveBeenCalled();
    expect(f.data.get(SAFE_ACTIVITY_KEY)).toBe(raw);
    f.data.set(
      SAFE_ACTIVITY_KEY,
      JSON.stringify({
        schemaVersion: "safu.safe-activity.v6",
        generation: "legacy",
        scopes: [],
        entries: [{ role: "latest-pending-window", page: prior }],
      }),
    );
    expect(loadSafeActivity(f.storage).warning).toBeDefined();
  });
  it.each([1, 2, 3, 4, 5, 6])(
    "keeps a genuine v%i filtered singleton readable without changing its source bytes",
    (version) => {
      const f = setup();
      const prior = pending([9, 10], 0, at);
      const raw = JSON.stringify({
        schemaVersion: `safu.safe-activity.v${version}`,
        ...(version > 1 ? { generation: "legacy" } : {}),
        ...(version > 2 ? { scopes: [] } : {}),
        ...(version > 4 ? { entries: [{ role: "ordinary", page: prior }] } : { pages: [prior] }),
      });
      f.data.set(SAFE_ACTIVITY_KEY, raw);
      f.storage.setItem.mockClear();
      const hydrated = loadSafeActivity(f.storage);
      expect(hydrated.warning).toBeUndefined();
      expect(latestPendingWindow(hydrated.accounts[0])).toEqual([prior]);
      expect(ordinaryActivityPages(hydrated.accounts[0])).toEqual([]);
      expect(f.storage.setItem).not.toHaveBeenCalled();
      expect(f.data.get(SAFE_ACTIVITY_KEY)).toBe(raw);
    },
  );
  it("discards a held whole-window response after a peer replaces its admitted window", async () => {
    const f = setup();
    const first = [pending([9, 10], 0, at), pending([11, 12], 2, at + 1)];
    const saved = await savePendingWindowPages(
      f.stored.accounts,
      { pages: first, pendingWindow: { limit: 2, outcome: "loaded_range" } },
      f.options(),
    );
    const heldOptions = f.options();
    const peerPages = [pending([9, 10], 0, at + 60000), pending([14, 15], 2, at + 60001)];
    const peer = await savePendingWindowPages(
      saved.accounts,
      { pages: peerPages, pendingWindow: { limit: 2, outcome: "loaded_range" } },
      f.options(),
    );
    expect(peer.persisted).toBe(true);
    const peerRaw = f.data.get(SAFE_ACTIVITY_KEY);
    const late = await savePendingWindowPages(
      saved.accounts,
      {
        pages: [pending([9, 10], 0, at + 90000), pending([16, 17], 2, at + 90001)],
        pendingWindow: { limit: 2, outcome: "loaded_range" },
      },
      heldOptions,
    );
    expect(late.persisted).toBe(false);
    expect(late.discarded).toBe("scope");
    expect(late.transientPages).toBeUndefined();
    expect(f.data.get(SAFE_ACTIVITY_KEY)).toBe(peerRaw);
    expect(latestPendingWindow(loadSafeActivity(f.storage).accounts[0])).toEqual(peerPages);
  });
  it.each(["quota", "lock"] as const)(
    "keeps a refused partial window download-only after %s metadata failure",
    async (mode) => {
      const f = setup();
      const raw = f.data.get(SAFE_ACTIVITY_KEY);
      const received = [pending([9, 10], 0, at)];
      const options = f.options();
      if (mode === "quota")
        f.storage.setItem.mockImplementation(() => {
          throw new Error("QuotaExceededError");
        });
      const result = await savePendingWindowPages(
        f.stored.accounts,
        {
          pages: received,
          pendingWindow: { limit: 2, outcome: "failure", refusal: "rate_limited" },
        },
        mode === "lock"
          ? {
              ...options,
              locks: {
                request: async () => {
                  throw new Error("Lock unavailable");
                },
              },
            }
          : options,
      );
      expect(result.persisted).toBe(false);
      expect(result.downloadOnly).toBe(true);
      expect(result.transientPages).toEqual(received);
      expect(f.data.get(SAFE_ACTIVITY_KEY)).toBe(raw);
      expect(result.accounts).toEqual(f.stored.accounts);
    },
  );
  it.each([1, 2, 3, 4])(
    "does not reinterpret a forged v%i filtered continuation as a new window",
    (version) => {
      const f = setup();
      const raw = JSON.stringify({
        schemaVersion: `safu.safe-activity.v${version}`,
        ...(version > 1 ? { generation: "legacy" } : {}),
        ...(version > 2 ? { scopes: [] } : {}),
        pages: [pending([9, 10], 0, at), pending([11, 12], 2, at + 1)],
      });
      f.data.set(SAFE_ACTIVITY_KEY, raw);
      f.storage.setItem.mockClear();
      expect(loadSafeActivity(f.storage).warning).toBeDefined();
      expect(f.data.get(SAFE_ACTIVITY_KEY)).toBe(raw);
      expect(f.storage.setItem).not.toHaveBeenCalled();
    },
  );
  it("atomically refuses new pending pages at the unchanged physical-page quota", async () => {
    const f = setup();
    const originalHistory = f.originals[2];
    const originalAccount = f.stored.accounts[0];
    if (!originalHistory || !originalAccount) throw new Error("Missing source fixture");
    const entries = [
      ...originalAccount.entries,
      ...Array.from({ length: 17 }, (_, index) => ({
        role: "retained-history" as const,
        page: { ...originalHistory, retrievedAt: new Date(at - 120000 - index).toISOString() },
      })),
    ];
    f.data.set(
      SAFE_ACTIVITY_KEY,
      JSON.stringify({
        schemaVersion: "safu.safe-activity.v6",
        generation: "legacy",
        scopes: [],
        entries,
      }),
    );
    const raw = f.data.get(SAFE_ACTIVITY_KEY);
    const before = loadSafeActivity(f.storage);
    expect(before.warning).toBeUndefined();
    const pages = [pending([9, 10], 0, at), pending([11, 12], 2, at + 1)];
    const result = await savePendingWindowPages(
      before.accounts,
      { pages, pendingWindow: { limit: 2, outcome: "loaded_range" } },
      f.options(),
    );
    expect(result.persisted).toBe(false);
    expect(result.transientPages).toEqual(pages);
    expect(result.warning).toBeDefined();
    expect(f.data.get(SAFE_ACTIVITY_KEY)).toBe(raw);
    expect(loadSafeActivity(f.storage).accounts).toEqual(before.accounts);
  });
});
