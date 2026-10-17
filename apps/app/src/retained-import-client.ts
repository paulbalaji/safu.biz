import { parseProposal, type OwnerSignature } from "@safu/core";
import {
  retainedImportScopeSchema,
  retainedProposalHashSchema,
  retainedTransactionQuerySchema,
  retainedTransactionReadSchema,
} from "@safu/core/retained-imports";
import { recoverActivityInput } from "./activity-input.js";

export type RetainedTransaction = ReturnType<typeof retainedTransactionReadSchema.parse>;
export interface RetainedTransactionSelection {
  chainId: number;
  safe: string;
  hash: string;
  offset?: number;
}

/** Rebind retained observations to the exact requested canonical proposal, never source labels. */
export function parseRetainedTransaction(
  input: unknown,
  selection: RetainedTransactionSelection,
  now = Date.now(),
): RetainedTransaction {
  const scope = retainedImportScopeSchema.parse({
    chainId: selection.chainId,
    safe: selection.safe,
  });
  const hash = retainedProposalHashSchema.parse(selection.hash);
  const { offset } = retainedTransactionQuerySchema.parse({ offset: selection.offset });
  const result = retainedTransactionReadSchema.parse(input);
  const proposal = parseProposal(result.proposal);
  const identities = result.observations.map(
    (entry) => `${entry.captureId}:${entry.kind}:${entry.offset}`,
  );
  if (
    !Number.isFinite(now) ||
    result.scope.chainId !== scope.chainId ||
    result.scope.safe !== scope.safe ||
    proposal.safeTxHash !== hash ||
    result.offset !== offset ||
    new Set(identities).size !== identities.length ||
    result.observations.some((entry) => {
      const expires = Date.parse(entry.expiresAt);
      return expires <= now || Date.parse(entry.retrievedAt) >= expires;
    })
  )
    throw new Error("Retained transaction evidence does not match this link or has expired.");
  return { ...result, proposal };
}

/** EOA recovery is local; current ownership, nonce and quorum remain the ordinary review's job. */
export async function recoverRetainedTransaction(
  input: RetainedTransaction,
  signal: AbortSignal,
  now = Date.now(),
) {
  signal.throwIfAborted();
  const evidence = parseRetainedTransaction(
    input,
    { ...input.scope, hash: input.proposal.safeTxHash, offset: input.offset },
    now,
  );
  const signatures = new Map<string, OwnerSignature>();
  let invalidApprovals = 0;
  let unsupportedApprovals = 0;
  await evidence.observations.reduce<Promise<void>>(async (previous, observation) => {
    await previous;
    signal.throwIfAborted();
    const recovered = await recoverActivityInput(
      { ...observation.record, proposal: evidence.proposal },
      signal,
    );
    signal.throwIfAborted();
    for (const signature of recovered.signatures) {
      if (!signatures.has(signature.owner)) signatures.set(signature.owner, signature);
    }
    invalidApprovals += recovered.invalidApprovals;
    unsupportedApprovals += recovered.unsupportedApprovals;
  }, Promise.resolve());
  return {
    proposal: evidence.proposal,
    signatures: [...signatures.values()].sort((a, b) => a.owner.localeCompare(b.owner)),
    invalidApprovals,
    unsupportedApprovals,
  };
}
