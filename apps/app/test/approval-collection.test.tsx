import { beforeAll, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  createProposal,
  proposalInspectionSchema,
  safeTypedData,
  type OwnerSignature,
  type ProposalInspectionSnapshot,
  type SafeProposal,
} from "@safu/core";
import { getAddress, numberToHex, zeroAddress, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { ApprovalCollection } from "../src/components/ApprovalCollection.js";

// Public local fixture keys. UI rows consume existing verified signatures; they
// must not infer another approval from the currently connected wallet.
const first = privateKeyToAccount(`0x${"11".repeat(32)}`);
const second = privateKeyToAccount(`0x${"22".repeat(32)}`);
const third = privateKeyToAccount(`0x${"33".repeat(32)}`);
const outsider = privateKeyToAccount(`0x${"44".repeat(32)}`);
const proposal = createProposal({
  chainId: 31337,
  safe: "0x1111111111111111111111111111111111111111",
  transaction: {
    to: outsider.address,
    value: "1",
    data: "0x",
    operation: 0,
    nonce: "0",
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
  },
});
const snapshot = proposalInspectionSchema.parse({
  chainId: proposal.chainId,
  safe: proposal.safe,
  blockNumber: "123",
  version: "1.5.0",
  nonce: "0",
  owners: [first.address, second.address, third.address],
  threshold: 2,
  contractHash: proposal.safeTxHash,
  nonceMatches: true,
});
let own: OwnerSignature;
let peer: OwnerSignature;
beforeAll(async () => {
  own = { owner: first.address, signature: await first.signTypedData(safeTypedData(proposal)) };
  peer = { owner: second.address, signature: await second.signTypedData(safeTypedData(proposal)) };
});
function row(markup: string, owner: Address): string {
  const match = new RegExp(`<li[^>]*data-owner="${owner}"[^>]*>[\\s\\S]*?</li>`).exec(markup);
  if (!match) throw new Error("Missing owner row");
  return match[0];
}
// Owner identities add nested native disclosures; locate the named parent's close.
function detailsEnd(markup: string, testId: string): number {
  const marker = `data-testid="${testId}"`;
  const position = markup.indexOf(marker);
  const start = markup.lastIndexOf("<details", position);
  if (position < 0 || start < 0 || markup.indexOf(">", start) < position)
    throw new Error("Missing named disclosure");
  let depth = 0;
  for (const tag of markup.slice(start).matchAll(/<\/?details\b[^>]*>/g)) {
    depth += tag[0].startsWith("</") ? -1 : 1;
    if (depth === 0) return start + tag.index;
  }
  throw new Error("Unclosed named disclosure");
}
function render(options: {
  proposal?: SafeProposal;
  onExportProposal?: (() => void) | undefined;
  disabled?: boolean;
  inspection?: ProposalInspectionSnapshot | undefined;
  ownSignature?: OwnerSignature | undefined;
  entries?: OwnerSignature[];
  connectedOwner?: Address | undefined;
  compact?: boolean;
}) {
  return renderToStaticMarkup(
    <ApprovalCollection
      proposal={options.proposal ?? proposal}
      onExportProposal={options.onExportProposal}
      disabled={options.disabled}
      inspection={options.inspection}
      ownSignature={options.ownSignature}
      entries={options.entries ?? []}
      connectedOwner={options.connectedOwner}
      compact={options.compact}
      onEntriesChange={() => {
        throw new Error("Rendering must not change the approval collection");
      }}
    />,
  );
}

describe("current-owner approval checklist", () => {
  it("keeps compact owner identities native and exact without changing standalone rows", () => {
    const compact = render({ inspection: snapshot, entries: [peer], compact: true });
    const compactOwner = row(compact, second.address);
    expect(compactOwner).toContain(
      `aria-label="Show full address for approval owner ${second.address}"`,
    );
    expect(compactOwner).toContain(
      `<code>${second.address.slice(0, 6)}…${second.address.slice(-4)}</code>`,
    );
    expect(compactOwner).toContain(`<code class="collection-owner-exact">${second.address}</code>`);
    expect(compactOwner).toContain("Imported approval · Current owner");
    expect(compactOwner).toContain(`aria-label="Remove imported approval from ${second.address}"`);
    const standalone = render({ inspection: snapshot, entries: [peer] });
    expect(row(standalone, second.address)).toContain(`<code>${second.address}</code>`);
    expect(standalone).not.toContain("collection-owner-address");
  });
  it("keeps colliding compact owner aliases visibly distinct", () => {
    const firstAlias = getAddress(`0x1234${"0".repeat(32)}abcd`);
    const secondAlias = getAddress(`0x1234${"1".repeat(32)}abcd`);
    const collision = render({
      inspection: { ...snapshot, owners: [firstAlias, secondAlias], threshold: 2 },
      compact: true,
    });
    for (const owner of [firstAlias, secondAlias]) {
      expect(row(collision, owner)).toContain(`<code>${owner}</code>`);
      expect(row(collision, owner)).toContain(
        `<code class="collection-owner-exact">${owner}</code>`,
      );
      expect(row(collision, owner)).toContain(
        `aria-label="Show full address for approval owner ${owner}"`,
      );
    }
    expect(collision).not.toContain("0x1234…");
  });
  it("names the collected/required count separately from unavailable ownership", () => {
    const checked = render({ inspection: snapshot, ownSignature: own });
    expect(checked).toContain(
      'role="group" aria-label="Collected current-owner approvals: 1; required: 2"',
    );
    expect(checked).toContain("Current owners checked at block 123. Threshold: 2 of 3.");
    const unknown = render({ ownSignature: own });
    expect(unknown).toContain('aria-label="Saved approvals: 1; current quorum unknown"');
    expect(unknown).toContain("current ownership and threshold are unknown");
    expect(unknown).not.toContain("Current owners checked at block");
  });
  it("joins the observed owners to collected approvals without counting a connected wallet", () => {
    const fetcher = vi.spyOn(globalThis, "fetch");
    try {
      const markup = render({
        inspection: snapshot,
        ownSignature: own,
        entries: [peer],
        connectedOwner: third.address,
      });
      expect(markup).toContain("Current owners (3)");
      expect(markup).toContain('id="approval-collection-heading">Approval files</h2>');
      expect(markup).toContain('data-testid="approval-count">2 / 2');
      expect(markup.match(/data-current-owner="true"/g)).toHaveLength(3);
      expect(markup.match(/data-testid="collected-approval"/g)).toHaveLength(2);
      expect(row(markup, first.address)).toContain("Approval collected");
      expect(row(markup, first.address)).toContain("Signed in this tab");
      expect(row(markup, third.address)).toContain("Not collected here");
      expect(row(markup, third.address)).toContain("Connected wallet");
      expect(row(markup, third.address)).not.toContain("Approval collected");
      expect(row(markup, second.address)).toContain('data-testid="remove-approval"');
      expect(row(markup, first.address)).not.toContain('data-testid="remove-approval"');
      expect(markup).toContain("Current owners checked at block 123. Threshold: 2 of 3.");
      expect(markup).toContain('aria-label="Collected current-owner approvals: 2; required: 2"');
      expect(markup).not.toContain("2 current-owner approvals checked against block");
      expect(markup).toContain("not signatures held elsewhere");
      expect(markup).toContain(
        'class="button button-light" data-testid="export-handoff" type="button"',
      );
      expect(markup).not.toContain('data-testid="export-handoff" type="button" disabled=""');
      expect(markup).toContain("Download transaction");
      expect(markup).toContain('class="text-button" data-testid="export-signature" type="button"');
      expect(markup).toContain("Approval files only");
      expect(markup).toContain("Includes the transaction and approvals checked at block 123");
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      fetcher.mockRestore();
    }
  });
  it("keeps the retained signature attributed to its actual owner after a wallet change", () => {
    for (const connectedOwner of [first.address, second.address, outsider.address]) {
      const markup = render({ inspection: snapshot, ownSignature: own, connectedOwner });
      expect(markup).toContain('id="approval-collection-heading">Collect approvals</h2>');
      expect(markup).toContain('data-testid="approval-count">1 / 2');
      expect(row(markup, first.address)).toContain("Signed in this tab");
      expect(row(markup, second.address)).not.toContain("Signed in this tab");
      expect(row(markup, second.address)).toContain("Not collected here");
      if (connectedOwner === outsider.address) {
        expect(markup).toContain('data-testid="connected-nonowner"');
        expect(markup).toContain("is not an owner in this snapshot");
        expect(markup).not.toContain(`data-owner="${outsider.address}"`);
      } else {
        expect(row(markup, connectedOwner)).toContain("Connected wallet");
      }
    }
  });
  it("separates removed-owner material while preserving stale nonce and removal semantics", () => {
    const changed = {
      ...snapshot,
      blockNumber: "124",
      nonce: "1",
      nonceMatches: false,
      owners: [first.address, third.address],
    };
    const markup = render({
      inspection: changed,
      ownSignature: own,
      entries: [peer],
      connectedOwner: second.address,
    });
    expect(markup).toContain('data-testid="approval-count">1 / 2');
    expect(markup).toContain("Excluded approvals");
    expect(row(markup, second.address)).toContain('data-current-owner="false"');
    expect(row(markup, second.address)).toContain(
      "Imported approval · Not a current owner; excluded",
    );
    expect(row(markup, second.address)).toContain('data-testid="remove-approval"');
    expect(row(markup, second.address)).not.toContain("Approval collected");
    expect(markup).toContain('data-testid="approval-stale"');
    expect(markup).toContain("Safe is currently at 1");
    expect(markup.match(/data-testid="collected-approval"/g)).toHaveLength(2);
    expect(row(markup, third.address)).toContain("Not collected here");
  });
  it("distinguishes queued approvals from consumed nonce material", () => {
    const queuedProposal = createProposal({
      chainId: proposal.chainId,
      safe: proposal.safe,
      transaction: { ...proposal.transaction, nonce: "1" },
    });
    const markup = renderToStaticMarkup(
      <ApprovalCollection
        proposal={queuedProposal}
        inspection={{
          ...snapshot,
          contractHash: queuedProposal.safeTxHash,
          nonceMatches: false,
        }}
        entries={[]}
        onEntriesChange={() => {
          throw new Error("Rendering must not change the approval collection");
        }}
      />,
    );
    expect(markup).toContain('data-testid="approval-queued"');
    expect(markup).toContain("Queued nonce 1");
    expect(markup).not.toContain('data-testid="approval-stale"');
  });
  it("keeps unknown current ownership unknown instead of manufacturing missing owners", () => {
    const markup = render({ ownSignature: own, entries: [peer], connectedOwner: second.address });
    expect(markup).toContain('data-testid="approval-count">2 saved');
    expect(markup).toContain("ownership and threshold are unknown");
    expect(markup).not.toContain('data-testid="owner-checklist"');
    expect(markup).not.toContain("Not collected here");
    expect(markup).not.toContain("Excluded approvals");
    expect(row(markup, first.address)).toContain("Ownership unknown");
    expect(row(markup, second.address)).toContain("Connected wallet");
    expect(markup).toContain("Connected wallet membership is unknown");
    expect(markup).toContain('data-testid="export-signature" type="button" disabled=""');
    expect(markup).toContain('data-testid="export-handoff" type="button" disabled=""');
  });
  it.each(["safe", "chain", "hash"])(
    "does not use a different %s snapshot to label current owners",
    (change) => {
      const wrong = {
        ...snapshot,
        ...(change === "safe"
          ? { safe: outsider.address }
          : change === "chain"
            ? { chainId: 1 }
            : { contractHash: `0x${"00".repeat(32)}` }),
      };
      const markup = render({ inspection: wrong, ownSignature: own });
      expect(markup).not.toContain('data-testid="owner-checklist"');
      expect(markup).not.toContain("Not collected here");
      expect(markup).toContain("Ownership unknown");
    },
  );
  it.each([6, 8])("makes a height-constrained %s-owner roster keyboard focusable", (count) => {
    const owners = Array.from({ length: count }, (_, index) =>
      getAddress(numberToHex(index + 1, { size: 20 })),
    );
    const markup = render({ inspection: { ...snapshot, owners } });
    expect(markup).toContain(
      'aria-label="Current owners and approvals collected here" tabindex="0"',
    );
  });
  it("contains the full256-owner roster in a collapsed keyboard-scrollable disclosure", () => {
    const owners = Array.from({ length: 256 }, (_, index) =>
      getAddress(numberToHex(index + 1, { size: 20 })),
    );
    const markup = render({ inspection: { ...snapshot, owners } });
    expect(markup).toContain("Current owners (256)");
    expect(markup.match(/data-current-owner="true"/g)).toHaveLength(256);
    expect(markup.match(/Not collected here/g)).toHaveLength(256);
    expect(markup).not.toMatch(/data-testid="owner-checklist"[^>]*open=/);
    expect(markup).toContain(
      'aria-label="Current owners and approvals collected here" tabindex="0"',
    );
    expect(markup).toContain(`<code>${owners[0]}</code>`);
    expect(markup).toContain(`<code>${owners[255]}</code>`);
  });
});

describe("approval file presentation", () => {
  it.each([false, true])(
    "keeps exceptional state outside optional management (compact=%s)",
    (compact) => {
      const markup = render({
        inspection: {
          ...snapshot,
          nonce: "1",
          nonceMatches: false,
          owners: [first.address, third.address],
        },
        entries: [peer],
        connectedOwner: second.address,
        compact,
      });
      const manage = markup.indexOf('data-testid="collection-manage"');
      for (const id of [
        "approval-stale",
        "connected-nonowner",
        "retained-approvals",
        "approval-snapshot",
      ])
        expect(markup.indexOf(`data-testid="${id}"`)).toBeLessThan(manage);
      expect(markup).not.toMatch(/data-testid="owner-checklist"[^>]*open=/);
      expect(markup).toContain("Not a current owner; excluded");
    },
  );
  it("places local file admission ahead of the optional owner roster without changing limits", () => {
    const markup = render({ inspection: snapshot, entries: [peer] });
    expect(markup).toContain('<label for="approval-files">Add approval files</label>');
    expect(markup.indexOf('data-testid="approval-files"')).toBeLessThan(
      markup.indexOf('data-testid="owner-checklist"'),
    );
    expect(markup).toContain("16 files, 1 MiB total and 256 entries");
    expect(markup).toContain("Simulation shares the proposal and approval quorum");
    expect(markup.indexOf('data-testid="export-handoff"')).toBeLessThan(
      markup.indexOf('data-testid="export-signature"'),
    );
    const rawDisclosure = markup.match(/<details\b[^>]*data-testid="collection-raw"[^>]*>/)?.[0];
    expect(rawDisclosure).toBeDefined();
    expect(rawDisclosure).not.toMatch(/\bopen=/);
  });
});

describe("compact Review approval tools", () => {
  it("keeps empty file actions mounted inside management without a second quorum summary", () => {
    const markup = render({ inspection: snapshot, compact: true });
    const manage = markup.indexOf('data-testid="collection-manage"');
    const end = detailsEnd(markup, "collection-manage");

    expect(markup).toContain('aria-label="Approval files and owners"');
    expect(markup).not.toContain('data-testid="approval-count"');
    expect(markup).not.toContain('data-testid="approval-snapshot"');
    expect(markup).not.toContain('id="approval-collection-heading"');
    expect(markup).not.toMatch(/data-testid="collection-manage"[^>]*open=/);
    expect(markup.indexOf('data-testid="approval-files"')).toBeGreaterThan(manage);
    expect(markup.indexOf('data-testid="export-handoff"')).toBeGreaterThan(manage);
    expect(markup.indexOf('data-testid="export-handoff"')).toBeLessThan(end);
    expect(markup).toContain('data-testid="export-handoff" type="button" disabled=""');
    expect(markup).toContain('data-testid="owner-checklist"');
  });

  it.each([false, true])(
    "keeps collected exports discoverable when quorum reached=%s",
    (reached) => {
      const markup = render({
        inspection: snapshot,
        compact: true,
        ownSignature: own,
        entries: reached ? [peer] : [],
      });
      const managementEnd = detailsEnd(markup, "collection-manage");

      expect(markup.indexOf('data-testid="export-handoff"')).toBeGreaterThan(managementEnd);
      expect(markup).not.toContain('data-testid="export-handoff" type="button" disabled=""');
      expect(markup).toContain("Download before leaving");
      expect(markup).toContain('data-testid="collection-raw"');
      expect(markup).not.toContain('data-testid="approval-count"');
    },
  );

  it("keeps unavailable ownership and retained exclusions visible ahead of optional controls", () => {
    const markup = render({ compact: true, ownSignature: own, entries: [peer] });
    const manage = markup.indexOf('data-testid="collection-manage"');

    expect(markup.indexOf('data-testid="approval-snapshot"')).toBeLessThan(manage);
    expect(markup.indexOf('data-testid="retained-approvals"')).toBeLessThan(manage);
    expect(markup).toContain("current ownership and threshold are unknown");
    expect(markup).toContain("Ownership unknown");
    expect(markup).toContain("Saved approvals remain in this tab. Current ownership is unknown.");
    expect(markup).not.toContain("Includes the transaction and approvals checked at block");
    expect(markup).not.toContain("0 / 2");
    expect(markup.indexOf('data-testid="export-saved-approvals"')).toBeLessThan(manage);
    expect(markup).not.toContain('data-testid="export-saved-approvals" type="button" disabled');
    expect(markup).toContain("Current ownership is unverified.");
  });
});

describe("Review sharing actions", () => {
  it.each(["zero", "unknown", "wrong-safe", "wrong-chain", "wrong-hash", "excluded"])(
    "keeps bare-only sharing outside management for %s",
    (state) => {
      const inspection =
        state === "unknown"
          ? undefined
          : {
              ...snapshot,
              ...(state === "wrong-safe" ? { safe: outsider.address } : {}),
              ...(state === "wrong-chain" ? { chainId: 1 } : {}),
              ...(state === "wrong-hash" ? { contractHash: numberToHex(0, { size: 32 }) } : {}),
              ...(state === "excluded" ? { owners: [first.address, third.address] } : {}),
            };
      const markup = render({
        compact: true,
        inspection,
        entries: state === "zero" ? [] : [peer],
        onExportProposal: () => {
          throw new Error("Rendering must not download a proposal");
        },
      });
      expect(markup.match(/data-testid="export-proposal"/g)).toHaveLength(1);
      expect(markup.indexOf('data-testid="export-proposal"')).toBeGreaterThan(
        detailsEnd(markup, "collection-manage"),
      );
      expect(markup).not.toContain('data-testid="export-handoff"');
      expect(markup).not.toContain('data-testid="export-signature"');
      expect(markup).not.toMatch(/<button[^>]*data-testid="export-proposal"[^>]*disabled/);
      const sharing = markup.match(
        /<div class="collection-actions collection-sharing"[^>]*>([\s\S]*?)<\/div>/,
      )?.[1];
      expect(sharing).toBeDefined();
      expect(sharing).not.toMatch(/<p(?:\s|>)/);
      expect(markup).not.toContain("Includes the transaction and approvals checked at block");
      if (state !== "zero") {
        expect(markup).toContain('data-testid="export-saved-approvals"');
        expect(markup).toContain("Current ownership is unverified.");
      }
    },
  );
  it.each(["partial", "full", "consumed", "disabled"])(
    "keeps checked exports and their original gates for %s",
    (state) => {
      const markup = render({
        compact: true,
        inspection:
          state === "consumed" ? { ...snapshot, nonce: "1", nonceMatches: false } : snapshot,
        ownSignature: own,
        entries: state === "full" ? [peer] : [],
        disabled: state === "disabled",
        onExportProposal: () => {
          throw new Error("Rendering must not download a proposal");
        },
      });
      expect(markup).toContain("Proposal + approvals");
      expect(markup).toContain(
        "<p>Includes the transaction and approvals checked at block 123. Download before leaving; ownership can change.</p>",
      );
      for (const testId of ["export-handoff", "export-signature"]) {
        const button = markup.match(new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>`))?.[0];
        expect(button).toBeDefined();
        expect(button?.includes('disabled=""')).toBe(state === "disabled");
        expect(markup.indexOf(`data-testid="${testId}"`)).toBeGreaterThan(
          detailsEnd(markup, "collection-manage"),
        );
      }
      expect(markup).not.toMatch(/<button[^>]*data-testid="export-proposal"[^>]*disabled/);
      expect(markup.match(/data-testid="export-proposal"/g)).toHaveLength(1);
      if (state === "consumed") expect(markup).toContain("consumed nonce");
    },
  );
  it("keeps queued checked bytes exportable without implying execution", async () => {
    const next = createProposal({
      chainId: proposal.chainId,
      safe: proposal.safe,
      transaction: { ...proposal.transaction, nonce: "1" },
    });
    const approval = {
      owner: first.address,
      signature: await first.signTypedData(safeTypedData(next)),
    };
    const markup = render({
      proposal: next,
      compact: true,
      inspection: { ...snapshot, contractHash: next.safeTxHash, nonceMatches: false },
      entries: [approval],
      onExportProposal: () => {
        throw new Error("Rendering must not download a proposal");
      },
    });
    expect(markup).toContain("Queued nonce 1");
    expect(markup).toContain("Collected approvals do not establish executability.");
    expect(markup).toContain('data-testid="export-handoff"');
    expect(markup).not.toContain('data-testid="export-handoff" type="button" disabled=""');
    expect(markup).not.toMatch(/<button[^>]*data-testid="export-proposal"[^>]*disabled/);
  });
});
