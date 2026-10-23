import { afterEach, describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  encodeFunctionData,
  formatUnits,
  getAddress,
  parseAbi,
  type Hex,
  type EIP1193Provider,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { explainTransactionIntents, safeTypedData } from "@safu/core";
import { createBatchProposal, type BatchAction } from "@safu/core/batch";
import {
  createNativeBatchProposal,
  NATIVE_BATCH_HELPER,
  type NativeBatchRuntimeProof,
} from "@safu/core/native-batch";
import { nativeAmount } from "../src/proposals.js";
import { api } from "../src/api.js";
import { signOwnerProposal } from "../src/wallet.js";
import { NativeBatchReview, NativeBatchProof } from "../src/components/NativeBatch.js";
import { BatchComposer } from "../src/components/BatchComposer.js";
import { initialBatchDraft } from "../src/batch-draft.js";
import { ContactsProvider } from "../src/contacts-context.js";
const safe = "0x1111111111111111111111111111111111111111";
const recipient = "0x2222222222222222222222222222222222222222";
const hash: Hex = `0x${"12".repeat(32)}`;
const currency = { nativeCurrencySymbol: "ETH", nativeCurrencyDecimals: 18 };
const batch = createNativeBatchProposal({
  chainId: 31337,
  safe,
  nonce: "7",
  payments: [
    { to: recipient, value: "1" },
    { to: safe, value: "2000000000000000000" },
  ],
});
const proof: NativeBatchRuntimeProof = {
  chainId: 31337,
  address: NATIVE_BATCH_HELPER.address,
  codeHash: NATIVE_BATCH_HELPER.codeHash,
  blockNumber: "123",
  blockHash: hash,
};
const inspection = {
  chainId: 31337,
  safe,
  version: "1.5.0",
  nonce: "7",
  owners: [safe],
  threshold: 1,
  blockNumber: "123",
  contractHash: batch.proposal.safeTxHash,
  nonceMatches: true,
};
afterEach(() => vi.unstubAllGlobals());
describe("native batch form boundaries", () => {
  it.each(["missing", "invalid"])(
    "discards a successful wallet signature when post-sign helper evidence is %s",
    async (failure) => {
      // Public synthetic local test account; no external provider or device.
      const owner = privateKeyToAccount(`0x${"11".repeat(32)}`);
      const signature = await owner.signTypedData(safeTypedData(batch.proposal));
      const current = { ...inspection, owners: [owner.address] };
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(Response.json({ ...current, nativeBatchRuntime: proof }))
        .mockResolvedValueOnce(
          Response.json({
            ...current,
            ...(failure === "invalid"
              ? { nativeBatchRuntime: { ...proof, blockNumber: "124" } }
              : {}),
          }),
        );
      vi.stubGlobal("fetch", fetch);
      const request = vi
        .fn()
        .mockResolvedValueOnce("0x7a69")
        .mockResolvedValueOnce([owner.address])
        .mockResolvedValueOnce("0x7a69")
        .mockResolvedValueOnce(signature);
      const provider: EIP1193Provider = { request, on: vi.fn(), removeListener: vi.fn() };
      const retained = vi.fn();
      const pending = signOwnerProposal({
        provider,
        proposal: batch.proposal,
        wallet: { account: owner.address, chainId: 31337 },
        inspect: () => api.inspect(batch.proposal, new AbortController().signal),
        isCurrent: () => true,
      }).then(retained);
      await expect(pending).rejects.toThrow(
        failure === "missing" ? "batch helper code" : "unexpected account data",
      );
      expect(retained).not.toHaveBeenCalled();
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(request.mock.calls.map(([call]) => call.method)).toEqual([
        "eth_chainId",
        "eth_accounts",
        "eth_chainId",
        "eth_signTypedData_v4",
      ]);
    },
  );
  it("keeps inspection proof requirements bound to the request captured before await", async () => {
    let release: ((response: Response) => void) | undefined;
    const fetch = vi.fn(
      () =>
        new Promise<Response>((done) => {
          release = done;
        }),
    );
    vi.stubGlobal("fetch", fetch);
    const caller = structuredClone(batch.proposal);
    const pending = api.inspect(caller, new AbortController().signal);
    caller.transaction.to = recipient;
    if (!release) throw new Error("No pending inspection");
    release(Response.json(inspection));
    await expect(pending).rejects.toThrow("batch helper code");
    expect(fetch).toHaveBeenCalledOnce();
  });
  it("converts the complete configured decimal domain exactly without rounding", () => {
    for (let decimals = 0; decimals <= 36; decimals++) {
      const context = { nativeCurrencySymbol: "TEST", nativeCurrencyDecimals: decimals };
      expect(nativeAmount("0", context)).toBe("0");
      const amount = decimals === 0 ? "2" : `2.${"0".repeat(decimals - 1)}1`;
      expect(nativeAmount(amount, context)).toBe(
        (2n * 10n ** BigInt(decimals) + (decimals ? 1n : 0n)).toString(),
      );
      expect(formatUnits(BigInt(nativeAmount(amount, context)), decimals)).toBe(amount);
      expect(() => nativeAmount(`0.${"0".repeat(decimals)}1`, context)).toThrow("decimal places");
    }
  });
  it.each(["-1", "1e6", "01", ".5", "1.", " 1", "1\n", "NaN", "Infinity"])(
    "refuses ambiguous text %s",
    (amount) => expect(() => nativeAmount(amount, currency)).toThrow(),
  );
  it("starts with two stable rows and renders no wallet or network work", () => {
    const unexpected = () => {
      throw new Error("Unexpected action");
    };
    vi.stubGlobal("fetch", unexpected);
    const initial = initialBatchDraft();
    expect(new Set(initial.rows.map((row) => row.id)).size).toBe(2);
    const html = renderToStaticMarkup(
      <BatchComposer
        draft={initial}
        importInitiallyOpen={false}
        safe={{
          ...inspection,
          safe: batch.proposal.safe,
          owners: [batch.proposal.safe],
          version: "1.5.0",
        }}
        cache={{ results: {} }}
        tokenRevision="0:0"
        currency={currency}
        disabled={false}
        onChange={unexpected}
        onReview={unexpected}
        onSingleImport={unexpected}
      />,
    );
    expect(html.match(/data-testid="native-payment-row"/g)).toHaveLength(2);
    expect(html).toContain("Complete the amounts");
    expect(html).not.toContain("maxLength");
  });
  it.each([
    { target: recipient, value: "0", compact: true, quiet: true },
    { target: recipient, value: "1", compact: true, quiet: false },
    { target: recipient, value: (2n ** 256n - 1n).toString(), compact: true, quiet: false },
    { target: "0x123", value: "00", compact: false, quiet: false },
    { target: `0x${"z".repeat(40)}`, value: "-1", compact: false, quiet: false },
    { target: "", value: "", compact: false, quiet: false },
  ])(
    "keeps exact raw fields accessible while quieting only clean zero: $target/$value",
    ({ target, value, compact, quiet }) => {
      const unexpected = () => {
        throw new Error("Unexpected action");
      };
      vi.stubGlobal("fetch", unexpected);
      const draft = initialBatchDraft();
      draft.rows[0] = { id: 1, revision: 0, kind: "raw", target, value, data: "0xdeadbeef" };
      const before = structuredClone(draft);
      const html = renderToStaticMarkup(
        <BatchComposer
          draft={draft}
          importInitiallyOpen={false}
          safe={{
            ...inspection,
            version: "1.5.0",
            safe: batch.proposal.safe,
            owners: [batch.proposal.safe],
          }}
          cache={{ results: {} }}
          tokenRevision="0:0"
          currency={currency}
          disabled={false}
          onChange={unexpected}
          onReview={unexpected}
          onSingleImport={unexpected}
        />,
      );
      const summary = /<button[^>]*data-testid="edit-batch-action"[^>]*>([\s\S]*?)<\/button>/.exec(
        html,
      )?.[1];
      expect(summary).toBeDefined();
      expect(summary).toContain(target || "Enter target");
      expect(summary).toContain(`${value} native base units`);
      expect(summary).toContain("4 calldata bytes");
      expect(summary).toContain("Edit action");
      expect(summary?.includes('class="sr-only batch-raw-target-full"')).toBe(compact);
      expect(summary?.includes('aria-hidden="true"')).toBe(compact);
      if (compact) expect(summary).toContain(`${target.slice(0, 6)}…${target.slice(-4)}`);
      expect(summary?.includes('class="batch-raw-value sr-only"')).toBe(quiet);
      expect(summary).not.toMatch(/<(?:button|input|a)\b/);
      expect(draft).toEqual(before);
    },
  );
  it("shows full ordered identities, requested totals and snapshot-qualified code evidence", () => {
    const html = renderToStaticMarkup(
      <>
        <NativeBatchReview
          actions={batch.payments.map((payment) => ({ ...payment, data: "0x", operation: 0 }))}
          proposal={batch.proposal}
          total={batch.total}
          currency={currency}
        />
        <NativeBatchProof proof={proof} />
      </>,
    );
    expect(html.indexOf(recipient)).toBeLessThan(html.indexOf(safe));
    expect(html).toContain("2000000000000000000");
    expect(html).toContain("2.000000000000000001 ETH");
    expect(html).toContain(NATIVE_BATCH_HELPER.codeHash);
    expect(html).toContain("not a guarantee");
    expect(html).toContain("not Safe authority");
  });
  it("distinguishes saved contacts with identical compact prefixes and suffixes in exact disclosure", () => {
    const first = getAddress("0x123456000000000000000000000000000000abcd");
    const second = getAddress("0x123456111111111111111111111111111111abcd");
    const distinct = createNativeBatchProposal({
      chainId: 31337,
      safe,
      nonce: "7",
      payments: [
        { to: first, value: "1" },
        { to: second, value: "2" },
      ],
    });
    vi.stubGlobal("window", {
      localStorage: {
        getItem: () =>
          JSON.stringify({
            schemaVersion: "safu.contacts.v1",
            contacts: [
              { chainId: 31337, address: first, name: "First saved recipient" },
              { chainId: 31337, address: second, name: "Second saved recipient" },
            ],
          }),
      },
    });
    const html = renderToStaticMarkup(
      <ContactsProvider>
        <NativeBatchReview
          actions={distinct.payments.map((payment) => ({ ...payment, data: "0x", operation: 0 }))}
          proposal={distinct.proposal}
          total={distinct.total}
          currency={currency}
        />
      </ContactsProvider>,
    );
    expect(html).toContain("Saved · First saved recipient");
    expect(html).toContain("Saved · Second saved recipient");
    expect(html).toContain(first);
    expect(html).toContain(second);
  });
  it.each([
    {
      data: encodeFunctionData({
        abi: parseAbi(["function removeOwner(address prevOwner,address owner,uint256 threshold)"]),
        functionName: "removeOwner",
        args: [recipient, safe, 1n],
      }),
      title: "Remove Safe owner",
      warning: "Safe configuration request",
    },
    {
      data: encodeFunctionData({
        abi: parseAbi(["function renounceOwnership()"]),
        functionName: "renounceOwnership",
      }),
      title: "Request ownership renunciation",
      warning: "Renunciation requested",
    },
  ])("binds $title to its outer row after a nested batch", (critical) => {
    const nested = createBatchProposal({
      chainId: 31337,
      safe,
      nonce: "7",
      actions: [
        { to: recipient, value: "0", data: "0x", operation: 0 },
        { to: recipient, value: "1", data: "0x", operation: 0 },
      ],
    });
    const actions: BatchAction[] = [
      {
        to: NATIVE_BATCH_HELPER.address,
        value: "0",
        data: nested.proposal.transaction.data,
        operation: 0,
      },
      {
        to: safe,
        value: "0",
        data: critical.data,
        operation: 0,
      },
    ];
    const outer = createBatchProposal({ chainId: 31337, safe, nonce: "7", actions });
    const html = renderToStaticMarkup(<NativeBatchReview {...outer} currency={currency} />);
    const second = /<li[^>]*data-payment-index="1"[^>]*>([\s\S]*?)<\/li>/.exec(html)?.[1];
    expect(second).toBeDefined();
    const summary = /<summary>([\s\S]*?)<\/summary>/.exec(second ?? "")?.[1];
    expect(summary).toContain(critical.title);
    expect(summary).toContain(critical.warning);
    expect(summary).not.toContain("Send native asset");
    if (critical.title === "Remove Safe owner") {
      expect(second).toContain('class="decoded-arguments"');
      expect(second?.match(/class="decoded-argument-value"/g)).toHaveLength(3);
      for (const [index, address] of [recipient, safe].entries()) {
        expect(second).toContain(
          `aria-label="Show full address for ${address}. ${index === 0 ? "prevOwner" : "owner"}, argument ${index + 1} (address)"`,
        );
        expect(second).toContain(`>${address}</pre>`);
      }
      expect(second).toContain(
        'aria-label="threshold, argument 3 (uint256). Select exact value to copy.">1</pre>',
      );
    }
  });
  it("discloses bounded incomplete decoding while preserving every exact action", () => {
    let nested = createBatchProposal({
      chainId: 31337,
      safe,
      nonce: "7",
      actions: [
        { to: recipient, value: "1", data: "0x", operation: 0 },
        { to: recipient, value: "2", data: "0x", operation: 0 },
      ],
    });
    for (let depth = 0; depth < 5; depth++) {
      nested = createBatchProposal({
        chainId: 31337,
        safe,
        nonce: "7",
        actions: [
          {
            to: NATIVE_BATCH_HELPER.address,
            value: "0",
            data: nested.proposal.transaction.data,
            operation: 0,
          },
          { to: recipient, value: "1", data: "0x", operation: 0 },
        ],
      });
    }
    expect(explainTransactionIntents(nested.proposal).structuralComplete).toBe(false);
    const html = renderToStaticMarkup(<NativeBatchReview {...nested} currency={currency} />);
    expect(html).toContain('data-testid="batch-incomplete-decoding"');
    expect(html).toContain(nested.actions[0]?.data);
    expect(html.match(/data-testid="native-batch-payment"/g)).toHaveLength(2);
  });
  it.each([
    { nativeBatchRuntime: undefined, error: "batch helper code" },
    { nativeBatchRuntime: { ...proof, chainId: 1 }, error: "unexpected account data" },
    { nativeBatchRuntime: { ...proof, blockNumber: "124" }, error: "unexpected account data" },
  ])(
    "refuses missing or wrong-context imported batch proof ($error)",
    async ({ nativeBatchRuntime, error }) => {
      vi.stubGlobal("fetch", async () =>
        Response.json({ ...inspection, ...(nativeBatchRuntime ? { nativeBatchRuntime } : {}) }),
      );
      await expect(api.inspect(batch.proposal, new AbortController().signal)).rejects.toThrow(
        error,
      );
    },
  );
  it("admits an imported batch only with context-bound helper evidence", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ ...inspection, nativeBatchRuntime: proof }));
    expect(
      (await api.inspect(batch.proposal, new AbortController().signal)).nativeBatchRuntime,
    ).toEqual(proof);
  });
});
