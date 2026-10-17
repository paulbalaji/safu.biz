import { decodeProposal, parseProposal, type SafeTokenReference } from "@safu/core";
import type { SafeImportPage } from "@safu/core/safe-import";
import { safeActivityRows, type SafeActivityAccount } from "./safe-activity.js";
import { MAX_TRACKED_TOKENS } from "./tracked-tokens.js";

/** One finite display-only allowance per selected Safe/import generation. */
export class QueueTokenTargets {
  private readonly admitted = new Set<string>();

  select(input: {
    scope: Pick<SafeTokenReference, "chainId" | "safe">;
    account: SafeActivityAccount | undefined;
    transient: SafeImportPage | undefined;
    kind: SafeImportPage["kind"];
    hash: string | undefined;
  }): SafeTokenReference[] {
    const matches = (scope: Pick<SafeTokenReference, "chainId" | "safe">) =>
      scope.chainId === input.scope.chainId && scope.safe === input.scope.safe;
    const pages = [...(input.account && matches(input.account) ? input.account.pages : [])];
    const transient = input.transient;
    if (transient && matches(transient) && transient.status === "ok") {
      const index = pages.findIndex(
        (page) => page.kind === transient.kind && page.offset === transient.offset,
      );
      if (index < 0) pages.push(transient);
      else pages[index] = transient;
    }
    const rows = safeActivityRows({ ...input.scope, pages })
      .filter(({ page, row }) =>
        input.hash ? row.proposal.safeTxHash === input.hash : page.kind === input.kind,
      )
      .slice(0, 40)
      .flatMap(({ row, page }) => {
        try {
          const proposal = parseProposal(row.proposal);
          return matches(proposal) ? [{ proposal, kind: page.kind }] : [];
        } catch {
          return [];
        }
      })
      .sort((a, b) =>
        a.kind === "pending" && b.kind === "pending"
          ? BigInt(a.proposal.transaction.nonce) < BigInt(b.proposal.transaction.nonce)
            ? -1
            : BigInt(a.proposal.transaction.nonce) > BigInt(b.proposal.transaction.nonce)
              ? 1
              : a.proposal.safeTxHash.localeCompare(b.proposal.safeTxHash)
          : 0,
      );
    const targets = new Map<string, SafeTokenReference>();
    for (const { proposal } of rows) {
      if (proposal.transaction.operation !== 0) continue;
      const root = decodeProposal(proposal).root;
      if (
        root.status === "incomplete" ||
        root.candidates.length !== 1 ||
        root.candidates[0]?.signature !== "transfer(address,uint256)"
      )
        continue;
      const token = proposal.transaction.to;
      if (!this.admitted.has(token)) {
        if (this.admitted.size >= MAX_TRACKED_TOKENS) continue;
        this.admitted.add(token);
      }
      targets.set(token, { ...input.scope, token });
    }
    return [...targets.values()];
  }
}
