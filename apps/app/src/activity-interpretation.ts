import { decodeFunctionCandidates, type FunctionCandidates, type SafeProposal } from "@safu/core";
import { keccak256 } from "viem";

/** Rebind optional display evidence to the exact bytes; never accept supplied argument values. */
export function activityFunctionCandidate(proposal: SafeProposal, evidence?: FunctionCandidates) {
  if (!evidence?.complete || evidence.calldataHash !== keccak256(proposal.transaction.data))
    return undefined;
  try {
    const checked = decodeFunctionCandidates(proposal.transaction.data, {
      schemaVersion: "safu.function-signatures.v1",
      selector: evidence.selector,
      source: evidence.source,
      retrievedAt: evidence.retrievedAt,
      complete: evidence.complete,
      signatures: evidence.candidates.map(({ signature, sourceRecordId }) => ({
        signature,
        sourceRecordId,
      })),
    });
    return checked.complete && checked.candidates.length === 1 ? checked.candidates[0] : undefined;
  } catch {
    return undefined;
  }
}
