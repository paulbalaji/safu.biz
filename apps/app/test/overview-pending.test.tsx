import { describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  createProposal,
  type SafeProposal,
  type SafeStateSnapshot,
  type SafeTokenSnapshot,
} from "@safu/core";
import { safeImportPageSchema } from "@safu/core/safe-import";
import { encodeFunctionData, getAddress, numberToHex, parseAbi, zeroAddress } from "viem";
import { OverviewPending } from "../src/components/OverviewPending.js";
import { ContactsProvider } from "../src/contacts-context.js";
import { contactSchema, type Contact } from "../src/contacts.js";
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
  nonces: readonly (number | string)[],
  status: "ok" | "unsupported" = "ok",
  submissionDate: string | null = null,
  transaction: Partial<SafeProposal["transaction"]> = {},
  options: {
    kind?: "pending" | "history";
    retrievedAt?: string;
    hasMore?: boolean;
  } = {},
) {
  return safeImportPageSchema.parse({
    schemaVersion: "safu.safe-import.v1",
    chainId: 1,
    safe,
    kind: options.kind ?? "pending",
    offset: 0,
    source: "safe-transaction-service",
    retrievedAt: options.retrievedAt ?? "2026-10-17T12:00:00Z",
    status,
    coverage: "source-page",
    examined: nonces.length,
    rejected: 0,
    duplicates: 0,
    hasMore: options.hasMore ?? false,
    nextOffset: options.hasMore ? nonces.length : null,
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
          ...transaction,
        },
      }),
      approvalCandidates: [],
      examinedApprovals: 0,
      invalidApprovals: 0,
      unsupportedApprovals: 0,
      source: {
        isExecuted: options.kind === "history",
        isSuccessful: options.kind === "history" ? true : null,
        transactionHash: null,
        blockNumber: null,
        submissionDate,
        executionDate: null,
      },
    })),
  });
}
function render(
  pages = [page([7, 8])],
  importing = false,
  selected = state,
  contacts?: Contact[],
  tokens: SafeTokenSnapshot[] = [],
  status: Pick<
    ComponentProps<typeof OverviewPending>,
    "generation" | "refreshState" | "refreshFailure"
  > = {},
) {
  const pending = (
    <OverviewPending
      safe={selected}
      {...status}
      account={{
        chainId: 1,
        safe,
        entries: pages.map((snapshot) => ({ role: "ordinary", page: snapshot })),
      }}
      tokens={tokens}
      currency={{ nativeCurrencySymbol: "ETH", nativeCurrencyDecimals: 18 }}
      importing={importing}
      automaticEvidence={false}
      evidenceGeneration="test"
      onOpen={() => {}}
      onTransaction={() => {}}
    />
  );
  if (!contacts) return renderToStaticMarkup(pending);
  vi.stubGlobal("window", {
    localStorage: {
      getItem: () => JSON.stringify({ schemaVersion: "safu.contacts.v1", contacts }),
    },
  });
  try {
    return renderToStaticMarkup(<ContactsProvider>{pending}</ContactsProvider>);
  } finally {
    vi.unstubAllGlobals();
  }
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
      expect(markup).toContain("0 imported approval candidates; not verified until Review.");
      expect(markup).toContain("Imported &lt;1m ago");
      expect(markup).toContain("Source snapshot");
      expect(markup).not.toContain("Pending when imported");
      expect(markup).not.toContain("Ready to execute");
    } finally {
      clock.mockRestore();
    }
  });
  it.each([
    { candidates: 0, invalid: 0, unsupported: 0, visible: false },
    { candidates: 1, invalid: 0, unsupported: 0, visible: true },
    { candidates: 2, invalid: 0, unsupported: 0, visible: true },
    { candidates: 0, invalid: 1, unsupported: 0, visible: true },
    { candidates: 0, invalid: 0, unsupported: 1, visible: true },
  ])("quiets only clean-zero source candidates: $candidates/$invalid/$unsupported", (mode) => {
    const initial = page([7]);
    const source = safeImportPageSchema.parse({
      ...initial,
      rows: initial.rows.map((row) => ({
        ...row,
        approvalCandidates: Array.from({ length: mode.candidates }, (_, index) => ({
          owner: getAddress(numberToHex(index + 2, { size: 20 })),
          signature: `0x${"01".repeat(64)}1b`,
        })),
        examinedApprovals: mode.candidates + mode.invalid + mode.unsupported,
        invalidApprovals: mode.invalid,
        unsupportedApprovals: mode.unsupported,
      })),
    });
    const before = JSON.stringify(source);
    const fetcher = vi.spyOn(globalThis, "fetch");
    try {
      const markup = render([source]);
      const visibleMeta = markup.match(/<small class="tx-row-meta">([\s\S]*?)<\/small>/)?.[1];
      if (mode.visible) {
        expect(visibleMeta).toBe(
          `${mode.candidates} approval ${mode.candidates === 1 ? "candidate" : "candidates"}`,
        );
      } else expect(visibleMeta).toBeUndefined();
      const descriptionId = markup.match(
        /class="overview-pending-row"[^>]*aria-describedby="([^"]+)"/,
      )?.[1];
      expect(descriptionId).toBeDefined();
      expect(markup).toContain(
        `</a><span class="sr-only" id="${descriptionId}">${mode.candidates} imported approval candidates; not verified until Review. ${mode.invalid} invalid and ${mode.unsupported} unsupported source records omitted.</span>`,
      );
      const link = markup.match(/<a class="overview-pending-row"[\s\S]*?<\/a>/)?.[0];
      expect(link).toBeDefined();
      expect(link).not.toContain(`id="${descriptionId}"`);
      expect(link).not.toContain("not verified until Review");
      expect(link).not.toMatch(/<(?:button|input|select|textarea|summary)\b/);
      expect(markup).not.toContain("Ready to execute");
      expect(markup).not.toContain("current-owner approvals");
      expect(JSON.stringify(source)).toBe(before);
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      fetcher.mockRestore();
    }
  });
  it("keeps clean-zero dates visible without a separator and descriptions unique", () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-10-17T12:00:00Z"));
    try {
      const known = page([7], "ok", "2026-10-17T11:58:00Z");
      const future = page([8], "ok", "2026-10-18T12:00:00Z");
      const markup = render([known, future, page([9])]);
      const metadata = [...markup.matchAll(/<small class="tx-row-meta">([\s\S]*?)<\/small>/g)].map(
        (match) => match[1],
      );
      expect(metadata).toHaveLength(2);
      for (const text of metadata) expect(text).toMatch(/^<time /);
      expect(markup).toMatch(/datetime="2026-10-17T11:58:00Z"/i);
      expect(markup).toMatch(/datetime="2026-10-18T12:00:00Z"/i);
      expect(markup).toContain("Future source date");
      expect(markup).toContain("2m ago");
      const ids = [
        ...markup.matchAll(/class="overview-pending-row"[^>]*aria-describedby="([^"]+)"/g),
      ].map((match) => match[1]);
      expect(ids).toHaveLength(3);
      expect(new Set(ids).size).toBe(3);
      for (const id of ids) expect(markup.match(new RegExp(`id="${id}"`, "g"))).toHaveLength(1);
    } finally {
      clock.mockRestore();
    }
  });
  it("keeps the normal retrieval note concise without dropping exact time or source scope", () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-10-17T12:08:00Z"));
    try {
      const markup = render([page([7])]);
      expect(markup).toContain("Imported 8m ago</time> · Source snapshot");
      expect(markup).toContain('dateTime="2026-10-17T12:00:00Z"');
      expect(markup).toContain("Source snapshot retrieved: 2026-10-17T12:00:00Z");
      expect(markup).not.toContain("Pending when imported");
      expect(markup).toContain("Open transactions");
    } finally {
      clock.mockRestore();
    }
  });
  it("keeps import time separate from unavailable source submission dates", () => {
    const markup = render([page([7])]);
    expect(markup).not.toContain("Source-reported submission:");
    expect(markup).toContain("Source snapshot retrieved:");
  });
  it("shows a failed automatic refresh after successful empty without claiming an empty current queue", () => {
    const markup = render([page([])], false, state, undefined, [], {
      generation: "legacy",
      refreshState: {
        chainId: 1,
        safe,
        epoch: "legacy",
        automatic: true,
        pendingRefresh: { checkedAt: Date.now(), outcome: "unavailable" },
      },
    });
    expect(markup).toContain("No imported pending transactions");
    expect(markup).toContain("Refresh unavailable");
    expect(markup).toContain("Last import");
    expect(markup).toContain('dateTime="2026-10-17T12:00:00Z"');
    expect(markup).not.toContain("No pending transactions");
  });
  it("prioritizes the observed next nonce and upcoming work over stale imported nonces", () => {
    const markup = render([page([4, 3]), page([2, 9]), page([8, 7])]);
    expect(markup).toContain("#7");
    expect(markup).toContain("#8");
    expect(markup).toContain("#9");
    expect(markup).not.toContain("#2");
    expect(markup.indexOf("#7")).toBeLessThan(markup.indexOf("#8"));
    expect(markup).not.toContain("overview-queue-context");
  });
  it("provides canonical transaction deep links and decoded native amounts without lookups", () => {
    const fetcher = vi.spyOn(globalThis, "fetch");
    try {
      const source = page([7]);
      const proposal = source.rows[0]?.proposal;
      expect(proposal).toBeDefined();
      const markup = render([source]);
      expect(markup).toContain(`/safes/1/${safe}/transactions/${proposal?.safeTxHash}`);
      expect(markup).toContain('class="overview-pending-headline tx-row-title">Send</span>');
      expect(markup).toContain("1 ETH");
      expect(markup).toContain('src="/logos/chains/ethereum.svg"');
      expect(markup).toContain('class="overview-pending-amount"');
      expect(markup).toContain("1 ETH");
      expect(markup).toContain(`class="sr-only">To: ${target}</span>`);
      expect(markup).not.toContain(`title="To: ${target}`);
      expect(markup).toContain("0x2222…2222");
      expect(markup).not.toMatch(/class="overview-pending-row"[^>]*title=/);
      expect(markup).toContain("0 imported approval candidates; not verified until Review.");
      expect(markup).not.toContain("Ready to execute");
      expect(markup).not.toContain("overview-attention");
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      fetcher.mockRestore();
    }
  });
  it("selects token artwork from the exact chain and contract rather than its symbol", () => {
    const hyper = getAddress("0x93a2db22b7c736b341c32ff666307f4a9ed910f5");
    const source = page([7], "ok", null, {
      to: hyper,
      data: encodeFunctionData({
        abi: parseAbi(["function transfer(address,uint256)"]),
        functionName: "transfer",
        args: [target, 1_000_000_000_000_000_000n],
      }),
    });
    const markup = render([source], false, state, undefined, [
      {
        chainId: 1,
        safe,
        token: hyper,
        blockNumber: "123",
        blockHash: `0x${"ab".repeat(32)}`,
        balance: "1000000000000000000",
        symbol: "SPOOF",
        decimals: 18,
      },
    ]);
    expect(markup).toContain('src="/logos/tokens/hyper-ethereum.svg"');
    expect(markup).toContain("1 SPOOF");
  });
  it("keeps nonce gaps factual and qualified by the observed state", () => {
    expect(render([page([9])])).toContain("#7–8 not in imported queue · observed nonce #7.");
  });
  it("explains distinct same-nonce proposals after canonical-hash observation deduplication", () => {
    const otherTarget = getAddress(numberToHex(3, { size: 20 }));
    const first = page([7], "ok", null, { to: target }, { retrievedAt: "2026-10-17T10:00:00Z" });
    const latestFirst = page(
      [7],
      "ok",
      null,
      { to: target },
      { retrievedAt: "2026-10-17T12:00:00Z" },
    );
    const second = page([7], "ok", null, { to: otherTarget });
    const markup = render([first, second, latestFirst]);
    expect(markup).toContain("2 proposals at #7.");
    expect(markup).not.toContain("3 proposals at #7");
    for (const proposal of [latestFirst.rows[0]?.proposal, second.rows[0]?.proposal]) {
      expect(proposal).toBeDefined();
      expect(markup).toContain(`/transactions/${proposal?.safeTxHash}`);
    }
  });
  it("lets a latest history observation remove its matching pending hash without hiding an alternative", () => {
    const otherTarget = getAddress(numberToHex(3, { size: 20 }));
    const pending = page([7], "ok", null, { to: target }, { retrievedAt: "2026-10-17T10:00:00Z" });
    const history = page(
      [7],
      "ok",
      null,
      { to: target },
      { kind: "history", retrievedAt: "2026-10-17T12:00:00Z" },
    );
    const alternative = page([7], "ok", null, { to: otherTarget });
    const markup = render([pending, history, alternative]);
    expect(markup).not.toContain(`/transactions/${pending.rows[0]?.proposal.safeTxHash}`);
    expect(markup).toContain(`/transactions/${alternative.rows[0]?.proposal.safeTxHash}`);
    expect(markup).not.toContain("proposals at #7");
  });
  it("counts alternatives beyond the three-row preview without rendering a fourth link", () => {
    const alternatives = Array.from({ length: 4 }, (_, index) =>
      page([7], "ok", null, { to: getAddress(numberToHex(index + 2, { size: 20 })) }),
    );
    const markup = render(alternatives);
    expect(markup).toContain("4 proposals at #7.");
    expect(markup.match(/class="overview-pending-row"/g)).toHaveLength(3);
    const visible = alternatives
      .map((source) => source.rows[0]?.proposal.safeTxHash)
      .sort()
      .slice(0, 3);
    const hidden = alternatives
      .map((source) => source.rows[0]?.proposal.safeTxHash)
      .sort()
      .at(3);
    for (const hash of visible) expect(markup).toContain(`/transactions/${hash}`);
    expect(markup).not.toContain(`/transactions/${hidden}`);
  });
  it("sorts nonce 9 before 10 and reports only the first interior preview gap", () => {
    const markup = render([page([10, 7]), page([9])]);
    expect(markup.indexOf("#7")).toBeLessThan(markup.indexOf("#9"));
    expect(markup.indexOf("#9")).toBeLessThan(markup.indexOf("#10"));
    expect(markup).toContain("#8 not in imported queue.");
    expect(markup).not.toContain("observed nonce #7");
  });
  it("scopes a gap to the imported queue when history contains that nonce", () => {
    const history = page([8], "ok", null, {}, { kind: "history" });
    const markup = render([page([7, 9]), history]);
    expect(history.rows).toHaveLength(1);
    expect(markup).toContain("#8 not in imported queue.");
    expect(markup).not.toContain("not in imported snapshots");
  });
  it("keeps contiguous and stale-only previews free of inferred gap context", () => {
    expect(render([page([7, 8]), page([9])])).not.toContain("overview-queue-context");
    expect(render([page([4, 5]), page([6])])).not.toContain("overview-queue-context");
  });
  it("formats a very large leading interval with bigint endpoints and no enumeration", () => {
    const nonce = "340282366920938463463374607431768211455";
    const markup = render([page([nonce])]);
    expect(markup).toContain(
      "#7–340282366920938463463374607431768211454 not in imported queue · observed nonce #7.",
    );
    expect(markup.match(/not in imported queue/g)).toHaveLength(1);
  });
  it("keeps partial source coverage qualified and does not mutate retained snapshots", () => {
    const source = page([7, 9], "ok", null, { to: target }, { hasMore: true });
    const alternative = page([7], "ok", null, {
      to: getAddress(numberToHex(3, { size: 20 })),
    });
    const pages = [source, alternative];
    const before = JSON.stringify(pages);
    const markup = render(pages);
    expect(markup).toContain("2 proposals at #7 · #8 not in imported queue.");
    expect(markup).not.toContain("Ready to execute");
    expect(JSON.stringify(pages)).toBe(before);
  });
  it("shows an observed zero while keeping unavailable and loading counts unknown", () => {
    const empty = render([page([])]);
    expect(empty).toContain("No imported pending transactions");
    expect(empty).toContain('class="badge badge-numeric">0</span>');
    expect(empty).toContain("Source snapshot");
    expect(empty).not.toContain("Open transactions to view history and import status.");
    expect(empty.match(/Open transactions/g)).toHaveLength(1);
    const unavailable = render([page([], "unsupported")]);
    expect(unavailable).toContain("Queue unavailable");
    expect(unavailable).not.toContain('class="badge badge-numeric"');
    expect(unavailable).not.toContain("Open transactions to check import status.");
    expect(unavailable.match(/Open transactions/g)).toHaveLength(1);
    const importing = render([], true);
    expect(importing).toContain("Importing transactions…");
    expect(importing).toContain("Your queue and history will appear automatically.");
    expect(importing).not.toContain('class="badge badge-numeric"');
    expect(render([page([])], true)).toContain('class="badge badge-numeric">0</span>');
  });
  it.each([{ nonces: [] }, { nonces: [7, 8] }])(
    "retains the observed count after a failed refresh: $nonces",
    ({ nonces }) => {
      const source = page(nonces);
      const before = JSON.stringify(source);
      const markup = render([source], false, state, undefined, [], {
        generation: "legacy",
        refreshState: {
          chainId: 1,
          safe,
          epoch: "legacy",
          automatic: true,
          pendingRefresh: { checkedAt: Date.now(), outcome: "unavailable" },
        },
      });
      expect(markup).toContain(`class="badge badge-numeric">${nonces.length}</span>`);
      expect(markup).toContain("Refresh unavailable");
      expect(markup).toContain("Last import");
      expect(JSON.stringify(source)).toBe(before);
    },
  );
  it("does not infer a Queue count from a History-only snapshot", () => {
    const markup = render([page([7], "ok", null, {}, { kind: "history" })]);
    expect(markup).toContain("Queue unavailable");
    expect(markup).not.toContain('class="badge badge-numeric"');
  });
  it("does not reuse another chain’s queue or claim it is empty", () => {
    const markup = render([page([7])], false, { ...state, chainId: 10 });
    expect(markup).toContain("Queue unavailable");
    expect(markup).not.toContain("#7");
    expect(markup).not.toContain('class="badge badge-numeric"');
  });
  it("does not reuse queue context after the selected Safe changes", () => {
    const otherSafe = getAddress(numberToHex(4, { size: 20 }));
    const markup = render([page([9])], false, { ...state, safe: otherSafe });
    expect(markup).toContain("Queue unavailable");
    expect(markup).not.toContain("not in imported queue");
    expect(markup).not.toContain('class="badge badge-numeric"');
  });
  it("resolves only the exact chain and address and qualifies saved names without replacing canonical context", () => {
    const wrong: Contact[] = [
      { chainId: 10, address: target, name: "Other chain" },
      { chainId: 1, address: safe, name: "Other address" },
    ];
    const absent = render([page([7])], false, state, wrong);
    expect(absent).toContain("0x2222…2222");
    expect(absent).not.toContain("Other chain");
    expect(absent).not.toContain("Other address");
    expect(absent).not.toContain("contact-provenance");
    const named = render([page([7])], false, state, [
      ...wrong,
      { chainId: 1, address: target, name: "Payroll <advisory>" },
    ]);
    expect(named).toContain("Payroll &lt;advisory&gt;");
    expect(named).toContain('contact-provenance">Saved');
    expect(named).toContain(`To: ${target} · Saved contact: Payroll &lt;advisory&gt;`);
    expect(named).toContain("1 ETH");
    expect(named).not.toContain("Other chain");
  });
  it("retains the canonical checksum address when a saved contact entered it in lowercase", () => {
    const address = getAddress("0x52908400098527886e0f7030069857d2e4169ee7");
    const contact = contactSchema.parse({
      chainId: 1,
      address: address.toLowerCase(),
      name: "Checksummed contact",
    });
    const markup = render([page([7], "ok", null, { to: address })], false, state, [contact]);
    expect(markup).toContain(`To: ${address} · Saved contact: Checksummed contact`);
    expect(markup).toContain('contact-provenance">Saved');
  });
  it.each([
    { data: "0x", operation: 1, label: "Code at", qualifier: "Runs target code" },
    {
      data: "0xa9059cbb",
      operation: 0,
      label: "Target",
      qualifier: "Incomplete or malformed calldata",
    },
    {
      data: encodeFunctionData({
        abi: parseAbi(["function approve(address,uint256)"]),
        functionName: "approve",
        args: [target, 1n],
      }),
      operation: 0,
      label: "Approval to",
      qualifier: "ERC-20 allowance or ERC-721 token approval",
    },
  ] satisfies {
    data: SafeProposal["transaction"]["data"];
    operation: 0 | 1;
    label: string;
    qualifier: string;
  }[])(
    "keeps $label visibly distinct and retains $qualifier",
    ({ data, operation, label, qualifier }) => {
      const markup = render([page([7], "ok", null, { data, operation })]);
      expect(markup).toContain(`overview-counterparty-role">${label}`);
      expect(markup).toContain(qualifier);
      expect(markup).toContain(target);
    },
  );
});

describe("Overview counterparty labels", () => {
  it.each([
    {
      data: encodeFunctionData({
        abi: parseAbi(["function transfer(address,uint256)"]),
        functionName: "transfer",
        args: [target, 7n],
      }),
      label: "Decoded to",
    },
    {
      data: encodeFunctionData({
        abi: parseAbi(["function setApprovalForAll(address,bool)"]),
        functionName: "setApprovalForAll",
        args: [target, false],
      }),
      label: "Decoded operator",
    },
    {
      data: encodeFunctionData({
        abi: parseAbi(["function safeTransferFrom(address,address,uint256)"]),
        functionName: "safeTransferFrom",
        args: [safe, target, 9007199254740993n],
      }),
      label: "Decoded to",
    },
  ])(
    "keeps $label consistent with the transaction row without changing proposal data",
    ({ data, label }) => {
      const pages = [page([7], "ok", null, { data })];
      const before = JSON.stringify(pages);
      const html = render(pages);
      expect(html).toContain(`overview-counterparty-role">${label}`);
      expect(html).toContain(`${label}: ${target}`);
      expect(html).toContain("0x2222…2222");
      expect(JSON.stringify(pages)).toBe(before);
    },
  );
});

describe("active preview count from observed Safe nonce", () => {
  it("does not count consumed imports while preserving both current-nonce competitors", () => {
    const first = page([6, 7]);
    const other = page([7], "ok", undefined, { value: "2" });
    const markup = render([first, { ...other, offset: 2 }]);
    expect(markup).toContain('class="badge badge-numeric">2</span>');
    expect(markup).not.toContain(`/transactions/${first.rows[0]?.proposal.safeTxHash}`);
    expect(markup).toContain(`/transactions/${first.rows[1]?.proposal.safeTxHash}`);
    expect(markup).toContain(`/transactions/${other.rows[0]?.proposal.safeTxHash}`);
  });
});

it("does not keep a withdrawn current-nonce proposal active after a complete filtered empty observation", () => {
  const original = page([7]);
  const before = JSON.stringify(original);
  const empty = { ...page([]), nonceFloor: "7", retrievedAt: "2026-10-18T00:00:00Z" };
  const html = render([original, empty]);
  expect(html).toContain('class="badge badge-numeric">0</span>');
  expect(html).not.toContain(`/transactions/${original.rows[0]?.proposal.safeTxHash}`);
  expect(html).toContain("Partial source import");
  expect(JSON.stringify(original)).toBe(before);
});
