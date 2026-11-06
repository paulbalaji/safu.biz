import {
  publicationHistoryScopeSchema,
  scanPublishedProposals,
  scanPublishedEoaSignatures,
  type PublishedProposalsPage,
} from "@safu/core/publication-history";
import { createOperationYield } from "../src/operation-yield.js";
import { recoveryRpcClient } from "./rpc.js";

export type DiscoveredProposal = PublishedProposalsPage["publications"][number];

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
