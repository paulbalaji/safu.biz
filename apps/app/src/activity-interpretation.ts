import {
  decodeContractAbiCandidates,
  decodeFunctionCandidates,
  type ContractAbiCandidates,
  type ContractAbiEvidence,
  type FunctionCandidates,
  type FunctionSignatures,
  type SafeProposal,
} from "@safu/core";
import {
  decodeImplementationAbiCandidates,
  type ImplementationAbiEvidence,
} from "@safu/core/implementation-abi";
import { keccak256 } from "viem";

export type ActivityCallEvidence =
  | { kind: "contract"; evidence: ContractAbiEvidence }
  | { kind: "implementation"; evidence: ImplementationAbiEvidence }
  | { kind: "directory"; evidence: FunctionSignatures }
  | FunctionCandidates;

export type ActivityFunctionCandidates =
  | { kind: "contract"; decoded: ContractAbiCandidates }
  | { kind: "implementation"; decoded: ContractAbiCandidates }
  | { kind: "directory"; decoded: FunctionCandidates };

/** Rebind optional display evidence to the exact chain, target and calldata on every read. */
export function activityFunctionCandidates(
  proposal: SafeProposal,
  evidence?: ActivityCallEvidence,
): ActivityFunctionCandidates | undefined {
  if (!evidence) return undefined;
  try {
    if (!("kind" in evidence)) {
      if (evidence.calldataHash !== keccak256(proposal.transaction.data)) return undefined;
      return {
        kind: "directory",
        decoded: decodeFunctionCandidates(proposal.transaction.data, {
          schemaVersion: "safu.function-signatures.v1",
          selector: evidence.selector,
          source: evidence.source,
          retrievedAt: evidence.retrievedAt,
          complete: evidence.complete,
          signatures: evidence.candidates.map(({ signature, sourceRecordId }) => ({
            signature,
            sourceRecordId,
          })),
        }),
      };
    }
    if (evidence.kind === "directory")
      return {
        kind: evidence.kind,
        decoded: decodeFunctionCandidates(proposal.transaction.data, evidence.evidence),
      };
    const context = {
      chainId: proposal.chainId,
      address: proposal.transaction.to,
      data: proposal.transaction.data,
    };
    if (evidence.kind === "contract")
      return {
        kind: evidence.kind,
        decoded: decodeContractAbiCandidates(context, evidence.evidence),
      };
    return {
      kind: evidence.kind,
      decoded: decodeImplementationAbiCandidates(context, evidence.evidence).decoded,
    };
  } catch {
    return undefined;
  }
}

/** Only a complete unique match may name an otherwise unknown row. */
export function activityFunctionCandidate(proposal: SafeProposal, evidence?: ActivityCallEvidence) {
  const checked = activityFunctionCandidates(proposal, evidence);
  return checked?.decoded.complete && checked.decoded.candidates.length === 1
    ? checked.decoded.candidates[0]
    : undefined;
}
