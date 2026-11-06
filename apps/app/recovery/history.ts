import {
  publicationHistoryScopeSchema,
  scanPublishedProposals,
  scanPublishedEoaSignatures,
  type PublishedProposalsPage,
} from "@safu/core/publication-history";
import type { SafeProposal } from "@safu/core";
import { parseRoute } from "../src/account-routes.js";
import { createOperationYield } from "../src/operation-yield.js";
import { recoveryRpcClient } from "./rpc.js";

export type DiscoveredProposal = PublishedProposalsPage["publications"][number];
export type RecoveryLinkTarget = Pick<SafeProposal, "chainId" | "safe" | "safeTxHash">;
export const MAX_RECOVERY_LINK_LENGTH = 2048;

export function parseRecoveryLink(input: string): RecoveryLinkTarget {
  try {
    if (input.length > MAX_RECOVERY_LINK_LENGTH) throw new Error("Link is too long");
    let path = input.trim();
    if (path.includes("\\") || /\s/u.test(path)) throw new Error("Invalid link");
    if (!path.startsWith("/")) {
      if (!/^https?:\/\//i.test(path)) throw new Error("Invalid protocol");
      const url = new URL(path);
      const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
      if (
        (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
        url.username ||
        url.password ||
        url.search
      )
        throw new Error("Invalid link origin");
      const start = path.indexOf("/", path.indexOf("://") + 3);
      if (start < 0) throw new Error("Missing transaction path");
      path = path.slice(start);
      if (path !== `${url.pathname}${url.search}${url.hash}`) throw new Error("Noncanonical path");
    }
    const route = parseRoute(path);
    if (route.kind !== "account" || route.section !== "transactions" || !route.hash)
      throw new Error("Missing Safe transaction hash");
    return { chainId: route.chainId, safe: route.safe, safeTxHash: route.hash };
  } catch {
    throw new Error(
      "Use a Safu transaction path or HTTPS (loopback HTTP) link without credentials or query parameters.",
    );
  }
}

export function matchesRecoveryLink(
  target: RecoveryLinkTarget | undefined,
  proposal: SafeProposal,
) {
  return (
    !target ||
    (target.chainId === proposal.chainId &&
      target.safe.toLowerCase() === proposal.safe.toLowerCase() &&
      target.safeTxHash.toLowerCase() === proposal.safeTxHash.toLowerCase())
  );
}

/** One explicit range, never an inbox or proof of complete history. */
export async function readRecoveryHistory(
  input: unknown,
  rpc: string,
  signal: AbortSignal,
  selected?: DiscoveredProposal,
) {
  const turns = createOperationYield(signal);
  try {
    signal.throwIfAborted();
    const scope = publicationHistoryScopeSchema.parse(input);
    const client = recoveryRpcClient(rpc, signal, "history");
    const options = { signal, yield: turns.next };
    const page = selected
      ? await scanPublishedEoaSignatures(
          { scope, proposalReference: selected.reference },
          client,
          options,
        )
      : await scanPublishedProposals(scope, client, options);
    signal.throwIfAborted();
    if (selected && "proposal" in page && page.proposal.safeTxHash !== selected.proposal.safeTxHash)
      throw new Error("Selected publication changed");
    return page;
  } catch {
    throw new Error(
      "Publication range could not be recovered. Check the scope, endpoint and limits. No successful page or coverage was retained.",
    );
  } finally {
    turns.close();
  }
}
