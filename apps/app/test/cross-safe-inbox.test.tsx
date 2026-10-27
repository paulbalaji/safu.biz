import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { encodeFunctionData, parseAbi } from "viem";
import {
  crossSafeInbox,
  searchInbox,
  summarizeInboxPage,
  INBOX_PAGE_SIZE,
} from "../src/cross-safe-inbox.js";
import { CrossSafeInbox } from "../src/components/CrossSafeInbox.js";
import {
  inboxBookmark,
  inboxFixture,
  inboxPage,
  inboxRow,
  inboxStore,
  inboxNow,
} from "./cross-safe-inbox-fixture.js";

import { loadSafeActivity, MAX_SAFE_ACTIVITY_BYTES } from "../src/safe-activity.js";

const chains = [
  { chainId: 1, name: "Ethereum", nativeCurrencySymbol: "ETH", nativeCurrencyDecimals: 18 },
];
describe("local cross-Safe observations", () => {
  it("joins exact saved scopes, retains nonce alternatives and deduplicates across history first", () => {
    const a = inboxBookmark(0),
      b = inboxBookmark(0, 8453),
      removed = inboxBookmark(1);
    const original = inboxRow(a),
      alternative = inboxRow(a, 0, "0x", "8");
    const newer = { ...original, source: { ...original.source, isExecuted: true } };
    const { store } = inboxStore([
      inboxPage(a, [original, alternative]),
      inboxPage(a, [newer], { kind: "history" }),
      inboxPage(b, [inboxRow(b)]),
      inboxPage(removed, [inboxRow(removed)]),
    ]);
    const result = crossSafeInbox([a, b], store.accounts);
    expect(result.rows).toHaveLength(2);
    expect(result.rows.map((entry) => entry.bookmark.chainId)).toEqual([1, 8453]);
    expect(result.rows[0]?.row.proposal.safeTxHash).toBe(alternative.proposal.safeTxHash);
    expect(new Set(result.rows.map((entry) => entry.key)).size).toBe(2);
    const stale = {
      chainId: a.chainId,
      safe: a.safe,
      entries: [inboxPage(a, [original, alternative])].map((page) => ({
        role: "ordinary" as const,
        page,
      })),
    };
    expect(crossSafeInbox([a], [stale]).rows.map((entry) => entry.alternatives)).toEqual([2, 2]);
  });
  it("keeps newer pending observation, partial gaps/errors and empty/missing scopes explicit", () => {
    const a = inboxBookmark(0),
      missing = inboxBookmark(1),
      empty = inboxBookmark(2);
    const row = inboxRow(a);
    const { store } = inboxStore([
      inboxPage(a, [{ ...row, source: { ...row.source, isExecuted: true } }], {
        kind: "history",
        retrievedAt: "2026-10-16T12:00:00Z",
      }),
      inboxPage(a, [row], { offset: 2 }),
      inboxPage(empty, []),
    ]);
    expect(
      crossSafeInbox([a, missing, empty], store.accounts).coverage.map((entry) => [
        entry.status,
        entry.count,
      ]),
    ).toEqual([
      ["partial", 1],
      ["missing", 0],
      ["saved", 0],
    ]);
    for (const status of ["unsupported", "unavailable", "rate_limited", "auth_required"] as const) {
      const failed = inboxStore([inboxPage(a, [], { status })]);
      expect(crossSafeInbox([a], failed.store.accounts).coverage[0]?.status).toBe("unavailable");
    }
  });
  it("marks contradictory retained continuation pages as partial", () => {
    const safe = inboxBookmark(0);
    const first = inboxPage(safe, [inboxRow(safe, 0)], {
      retrievedAt: "2026-10-17T12:00:00Z",
    });
    const olderContinuation = inboxPage(safe, [inboxRow(safe, 2)], {
      offset: 2,
      retrievedAt: "2026-10-16T12:00:00Z",
    });
    const { store } = inboxStore([first, olderContinuation]);
    const result = crossSafeInbox([safe], store.accounts);
    expect(result.rows.map(({ row }) => row.proposal.transaction.nonce)).toEqual(["0", "2"]);
    expect(result.coverage[0]?.status).toBe("partial");
    const consistent = inboxStore([
      inboxPage(safe, [inboxRow(safe, 0), inboxRow(safe, 1)], {
        hasMore: true,
        nextOffset: 2,
      }),
      olderContinuation,
    ]);
    expect(crossSafeInbox([safe], consistent.store.accounts).coverage[0]?.status).toBe("saved");
  });
  it("searches references without changing source rows or nonce ordering", () => {
    const fixture = inboxFixture();
    const before = JSON.stringify(fixture.store);
    const projected = crossSafeInbox(fixture.bookmarks, fixture.store.accounts);
    expect(projected.rows).toHaveLength(14);
    expect(searchInbox(projected.rows, "treasury 2")).toHaveLength(2);
    expect(searchInbox(projected.rows, "8453")).toHaveLength(2);
    expect(
      searchInbox(projected.rows, fixture.rows[0]?.proposal.safeTxHash ?? "missing"),
    ).toHaveLength(1);
    expect(searchInbox(projected.rows, "unmatched")).toEqual([]);
    expect(JSON.stringify(fixture.store)).toBe(before);
  });
  it("limits page summary work at exact call/page boundaries and refuses small forged hashes", () => {
    const a = inboxBookmark(0);
    const pages = Array.from({ length: 4 }, (_, index) =>
      inboxPage(
        a,
        [
          inboxRow(a, index * 2, `0x${"00".repeat(4096)}`),
          inboxRow(a, index * 2 + 1, `0x${"00".repeat(4096)}`),
        ],
        { offset: index * 2 },
      ),
    );
    const rows = crossSafeInbox([a], inboxStore(pages).store.accounts).rows;
    const result = summarizeInboxPage(rows, chains);
    expect(result.map((entry) => entry.kind)).toEqual([
      "analyzed",
      "analyzed",
      "analyzed",
      "analyzed",
      "deferred",
      "deferred",
      "deferred",
      "deferred",
    ]);
    expect(
      summarizeInboxPage(rows.slice(4), chains).every((entry) => entry.kind === "analyzed"),
    ).toBe(true);
    const fixture = inboxFixture();
    const tail = crossSafeInbox(fixture.bookmarks, fixture.store.accounts).rows.slice(
      INBOX_PAGE_SIZE,
    );
    expect(summarizeInboxPage(tail, chains)).toMatchObject([
      { kind: "deferred" },
      { kind: "analyzed", summary: { status: "invalid" } },
    ]);
    const large = tail[0];
    expect(large).toBeDefined();
    if (!large) throw new Error("Missing large fixture");
    const forged = {
      ...large,
      row: {
        ...large.row,
        proposal: { ...large.row.proposal, safeTxHash: fixture.invalid.proposal.safeTxHash },
      },
    };
    expect(summarizeInboxPage([forged], chains)).toEqual([{ kind: "deferred" }]);
    expect(forged.row.proposal.transaction.data).toBe(fixture.large.proposal.transaction.data);
  });
  it("resets display budgets on filtering and respects a one-byte page excess", () => {
    const safe = inboxBookmark(0);
    const rows = [4096, 4096, 4096, 4095, 1, 1, 0].map((bytes, nonce) =>
      inboxRow(safe, nonce, `0x${"00".repeat(bytes)}`),
    );
    const pages = Array.from({ length: 4 }, (_, index) =>
      inboxPage(safe, rows.slice(index * 2, index * 2 + 2), { offset: index * 2 }),
    );
    const projected = crossSafeInbox([safe], inboxStore(pages).store.accounts).rows;
    expect(summarizeInboxPage(projected, chains).map((entry) => entry.kind)).toEqual([
      "analyzed",
      "analyzed",
      "analyzed",
      "analyzed",
      "analyzed",
      "deferred",
      "analyzed",
    ]);
    expect(
      summarizeInboxPage(searchInbox(projected, "#5"), chains).map((entry) => entry.kind),
    ).toEqual(["analyzed"]);
  });
  it("projects the bounded 32-Safe / 1280-row store without hidden-row summaries", () => {
    const bookmarks = Array.from({ length: 32 }, (_, index) => inboxBookmark(index));
    const pages = bookmarks.flatMap((safe) =>
      (["pending", "history"] as const).flatMap((kind) =>
        Array.from({ length: 10 }, (_, index) =>
          inboxPage(
            safe,
            [
              inboxRow(safe, index * 2 + (kind === "history" ? 100 : 0)),
              inboxRow(safe, index * 2 + 1 + (kind === "history" ? 100 : 0)),
            ].map((row) => ({ ...row, source: { ...row.source, isExecuted: kind === "history" } })),
            { kind, offset: index * 2, hasMore: index === 9, nextOffset: null },
          ),
        ),
      ),
    );
    const { store, raw } = inboxStore(pages);
    expect(new TextEncoder().encode(raw).length).toBeLessThan(MAX_SAFE_ACTIVITY_BYTES);
    const projected = crossSafeInbox(Object.freeze(bookmarks), Object.freeze(store.accounts));
    expect(projected.coverage).toHaveLength(32);
    expect(projected.rows).toHaveLength(640);
    expect(projected.coverage.every((entry) => entry.status === "partial")).toBe(true);
    expect(summarizeInboxPage(projected.rows, chains)).toHaveLength(12);
    const renamed = bookmarks.map((bookmark) => ({
      ...bookmark,
      name: `<img src=x> ${bookmark.name}`,
    }));
    expect(crossSafeInbox(renamed, store.accounts).rows.map((entry) => entry.key)).toEqual(
      projected.rows.map((entry) => entry.key),
    );
    expect(crossSafeInbox(bookmarks.slice(1), store.accounts).rows).toHaveLength(620);
  });
  it("leaves malformed, oversized and invalid-date storage at the existing unreadable boundary", () => {
    const fixture = inboxFixture();
    for (const raw of [
      "{bad",
      " ".repeat(MAX_SAFE_ACTIVITY_BYTES + 1),
      fixture.raw.replace("2026-10-17T11:58:00Z", "invalid-date"),
    ]) {
      const write = vi.fn();
      const result = loadSafeActivity({ getItem: () => raw, setItem: write });
      expect(result.warning).toBeDefined();
      expect(result.unreadable?.raw).toBe(raw);
      expect(result.accounts).toEqual([]);
      expect(write).not.toHaveBeenCalled();
    }
  });
  it("keeps future retrieval dates explicit and escapes labels without changing links", () => {
    const fixture = inboxFixture();
    const clock = vi.spyOn(Date, "now").mockReturnValue(inboxNow);
    try {
      const html = renderToStaticMarkup(
        <CrossSafeInbox
          bookmarks={[{ ...fixture.second, name: '<img src=x onerror="alert(1)">' }]}
          accounts={fixture.store.accounts}
          chains={chains}
          unavailable={false}
          onOpen={() => {
            throw new Error("SSR must not navigate");
          }}
        />,
      );
      expect(html).toContain("Future import date");
      expect(html).toContain("&lt;img");
      expect(html).not.toContain("<img src=x");
      expect(html).toContain(
        `/safes/8453/${fixture.second.safe}/transactions/${fixture.large.proposal.safeTxHash}`,
      );
      expect(html).toContain("Open to analyze");
      expect(html).toContain("Invalid stored proposal");
    } finally {
      clock.mockRestore();
    }
  });
  it("renders the same compact module summary with its full accessible identity", () => {
    const bookmark = inboxBookmark(0);
    const module = "0x3333333333333333333333333333333333333333";
    const data = encodeFunctionData({
      abi: parseAbi(["function disableModule(address prevModule,address module)"]),
      functionName: "disableModule",
      args: ["0x2222222222222222222222222222222222222222", module],
    });
    const { store } = inboxStore([inboxPage(bookmark, [inboxRow(bookmark, 0, data, "0")])]);
    const html = renderToStaticMarkup(
      <CrossSafeInbox
        bookmarks={[bookmark]}
        accounts={store.accounts}
        chains={chains}
        unavailable={false}
        onOpen={() => {
          throw new Error("SSR must not navigate");
        }}
      />,
    );
    expect(html).toContain("Disable Safe module");
    expect(html).toContain(
      `<small class="inbox-secondary" title="Module: ${module}"><span aria-hidden="true">Module: 0x3333…3333</span><span class="sr-only">Module: ${module}</span></small>`,
    );
    expect(html).not.toContain("prevModule:");
  });

  it.each([
    {
      data: encodeFunctionData({
        abi: parseAbi(["function approve(address,uint256)"]),
        functionName: "approve",
        args: ["0x3333333333333333333333333333333333333333", (1n << 256n) - 1n],
      }),
      secondary: `${(1n << 256n) - 1n} units or token ID · 0x3333333333333333333333333333333333333333`,
    },
    {
      data: encodeFunctionData({
        abi: parseAbi(["function safeTransferFrom(address,address,uint256)"]),
        functionName: "safeTransferFrom",
        args: [
          "0x1111111111111111111111111111111111111111",
          "0x3333333333333333333333333333333333333333",
          9007199254740993n,
        ],
      }),
      secondary: "Token #9007199254740993 · To 0x3333333333333333333333333333333333333333",
    },
  ])(
    "keeps the inbox counterparty and exact quantity visible: $secondary",
    ({ data, secondary }) => {
      const bookmark = inboxBookmark(0);
      const { store } = inboxStore([inboxPage(bookmark, [inboxRow(bookmark, 0, data, "0")])]);
      const before = JSON.stringify(store);
      const onOpen = vi.fn();
      const fetcher = vi.spyOn(globalThis, "fetch");
      try {
        const html = renderToStaticMarkup(
          <CrossSafeInbox
            bookmarks={[bookmark]}
            accounts={store.accounts}
            chains={chains}
            unavailable={false}
            onOpen={onOpen}
          />,
        );
        expect(html).toContain(
          `<small class="inbox-secondary" title="${secondary}">${secondary}</small>`,
        );
        expect(html).toContain("Queue status may have changed since import");
        expect(JSON.stringify(store)).toBe(before);
        expect(onOpen).not.toHaveBeenCalled();
        expect(fetcher).not.toHaveBeenCalled();
      } finally {
        fetcher.mockRestore();
      }
    },
  );

  it("preserves incomplete calldata flags in compact summaries", () => {
    const safe = inboxBookmark(0);
    const { store } = inboxStore([inboxPage(safe, [inboxRow(safe, 0, "0x8d80ff0a")])]);
    const html = renderToStaticMarkup(
      <CrossSafeInbox
        bookmarks={[safe]}
        accounts={store.accounts}
        chains={chains}
        unavailable={false}
        onOpen={() => {
          throw new Error("SSR must not navigate");
        }}
      />,
    );
    expect(html).toContain("Incomplete or malformed calldata");
    expect(html).not.toContain("decoded calls");
  });
  it.each([
    { label: "distinct names", names: ["Treasury Main", "Operations"], showAddress: false },
    { label: "whitespace aliases", names: ["Treasury Main", "Treasury  Main"], showAddress: true },
    { label: "same address fragments", names: ["Treasury", "treasury"], showAddress: true },
  ] as const)("keeps exact source identity for $label", ({ names, showAddress }) => {
    const safes = [
      "0x1111000000000000000000000000000000001111",
      "0x1111000000000000000000000000000000011111",
    ] as const;
    const bookmarks = safes.map((safe, index) => {
      const name = names[index];
      if (name === undefined) throw new Error("Missing test Safe label");
      return { ...inboxBookmark(index), id: `1:${safe}`, safe, name };
    });
    const { store } = inboxStore(
      bookmarks.map((bookmark) => inboxPage(bookmark, [inboxRow(bookmark)])),
    );
    const before = JSON.stringify(store);
    const onOpen = vi.fn();
    const fetcher = vi.spyOn(globalThis, "fetch");
    try {
      const html = renderToStaticMarkup(
        <CrossSafeInbox
          bookmarks={bookmarks}
          accounts={store.accounts}
          chains={chains}
          unavailable={false}
          onOpen={onOpen}
        />,
      );
      const accounts = html
        .split('<span class="inbox-account"')
        .slice(1)
        .map((block) => block.split('<span class="inbox-meaning">')[0] ?? "");
      expect(accounts).toHaveLength(2);
      for (const [index, account] of accounts.entries()) {
        const safe = safes[index];
        expect(account).toContain(`title="${safe}"`);
        expect(account).toContain(`<span class="sr-only">${safe}</span>`);
        const visible = [...account.matchAll(/<code aria-hidden="true">([^<]+)<\/code>/g)].map(
          (match) => match[1],
        );
        expect(visible).toEqual(showAddress ? [safe] : []);
        expect(html).toContain(`/safes/1/${safe}/transactions/`);
      }
      expect(JSON.stringify(store)).toBe(before);
      expect(onOpen).not.toHaveBeenCalled();
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      fetcher.mockRestore();
    }
  });

  it("shows source-qualified links and hides stale arrays when storage is unavailable", () => {
    const fixture = inboxFixture();
    const props = {
      bookmarks: fixture.bookmarks,
      accounts: fixture.store.accounts,
      chains,
      unavailable: false,
      onOpen: vi.fn(),
    };
    const html = renderToStaticMarkup(<CrossSafeInbox {...props} />);
    expect(html.match(/data-testid="inbox-row"/g)).toHaveLength(12);
    expect(html).toContain("Queue status may have changed since import");
    expect(html).toContain("2 proposals at this nonce");
    expect(html).toContain("No snapshot");
    expect(html).toContain("Partial snapshot");
    expect(html).toContain(`/safes/1/${fixture.first.safe}/transactions/`);
    expect(html).not.toMatch(/needs your approval|ready to|quorum|blocked by/i);
    const unavailable = renderToStaticMarkup(<CrossSafeInbox {...props} unavailable />);
    expect(unavailable).toContain("Saved snapshots unavailable");
    expect(unavailable).not.toContain('data-testid="inbox-row"');
    expect(unavailable).not.toContain("No transactions in saved queue snapshots");
    expect(props.onOpen).not.toHaveBeenCalled();
  });
});
