import { parseProposal } from "@safu/core";
import {
  recoverSafeImportApprovals,
  safeImportRowSchema,
  safeImportPageSchema,
  safeImportTransactionSchema,
  type SafeImportTransaction,
  type SafeImportTransactionQuery,
} from "@safu/core/safe-import";
import { createOperationYield } from "./operation-yield.js";

/** Local canonical/EOA recovery only; callers must separately inspect current Safe authority. */
export async function recoverActivityInput(input: unknown, signal: AbortSignal) {
  signal.throwIfAborted();
  const turns = createOperationYield(signal);
  try {
    const recovered = await recoverSafeImportApprovals(input, { signal, yield: turns.next });
    signal.throwIfAborted();
    return recovered;
  } finally {
    turns.close();
  }
}

/** An optional source observation never replaces retained evidence or fresh Safe authority. */
export async function refreshActivityInput(
  input: unknown,
  retainedAt: string,
  signal: AbortSignal,
  refresh: (
    query: SafeImportTransactionQuery,
    signal: AbortSignal,
  ) => Promise<SafeImportTransaction>,
  options: { now?: () => number; beforeRecovery?: () => Promise<void> } = {},
) {
  const now = options.now ?? Date.now;
  signal.throwIfAborted();
  const original = safeImportRowSchema.parse(input);
  original.proposal = parseProposal(original.proposal);
  safeImportPageSchema.shape.retrievedAt.parse(retainedAt);
  if (original.source.isExecuted) throw new Error("Only pending proposals can refresh approvals");
  let row = original;
  let retrievedAt = retainedAt;
  let sourceRefresh: SafeImportTransaction["status"] = "unavailable";
  try {
    const observation = safeImportTransactionSchema.parse(
      await refresh(
        {
          chainId: original.proposal.chainId,
          safe: original.proposal.safe,
          safeTxHash: original.proposal.safeTxHash,
        },
        signal,
      ),
    );
    signal.throwIfAborted();
    if (
      observation.chainId !== original.proposal.chainId ||
      observation.safe !== original.proposal.safe ||
      observation.safeTxHash !== original.proposal.safeTxHash
    )
      throw new Error("The source observation identifies another proposal");
    sourceRefresh = observation.status;
    if (observation.status === "ok" && observation.row !== null) {
      const proposal = parseProposal(observation.row.proposal);
      if (
        JSON.stringify(proposal) !== JSON.stringify(original.proposal) ||
        Date.parse(observation.retrievedAt) <= Date.parse(retainedAt) ||
        Date.parse(observation.retrievedAt) > now()
      )
        throw new Error("The source observation does not match the retained proposal");
      row = { ...observation.row, proposal };
      retrievedAt = observation.retrievedAt;
    }
  } catch {
    // A source failure permits retained review. Navigation cancellation permits no admission.
    signal.throwIfAborted();
    sourceRefresh = "unavailable";
  }
  signal.throwIfAborted();
  await options.beforeRecovery?.();
  signal.throwIfAborted();
  const recovered = await recoverActivityInput(row, signal);
  signal.throwIfAborted();
  return { ...recovered, row, retrievedAt, retainedAt, sourceRefresh };
}
