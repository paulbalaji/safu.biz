import {
  decodeContractAbiCandidates,
  analyzeTransaction,
  isAdministrativeIntentKind,
  type TransactionAnalysis,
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
import { keccak256, zeroAddress } from "viem";

export type ActivityCallEvidence =
  | { kind: "contract"; evidence: ContractAbiEvidence; directoryEvidence?: FunctionSignatures }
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

/** Identity of encoded display evidence, not an independently executable proposal. */
export function nestedCallEvidenceKey(
  root: Pick<SafeProposal, "chainId" | "safe" | "safeTxHash">,
  call: TransactionAnalysis["explanation"]["root"],
): string {
  return `${root.chainId}:${root.safe}:${root.safeTxHash}:${call.path.join(".")}:${call.operation}:${call.to}:${call.value}:${keccak256(call.data)}`;
}

/** Only canonical immediate raw CALLs in a complete MultiSend are automatic. */
export function reviewNestedCalls(input: SafeProposal) {
  const analysis = analyzeTransaction(input);
  const { proposal, explanation } = analysis;
  const root = explanation.root;
  if (
    root.status === "incomplete" ||
    !root.candidates.some((candidate) => candidate.kind === "batch_candidate")
  )
    return [];
  const intents = analysis.intents;
  return (root.children ?? [])
    .filter(
      (call) =>
        call.path.length === 1 &&
        call.operation === 0 &&
        call.to !== zeroAddress &&
        call.status === "raw" &&
        call.selector !== null &&
        call.candidates.length === 0 &&
        !isAdministrativeIntentKind(
          intents.actions.find((action) => action.path.join(".") === call.path.join("."))?.kind,
        ),
    )
    .slice(0, 40)
    .map((call) => ({ call, key: nestedCallEvidenceKey(proposal, call) }));
}

/** Rebind the packet to the current canonical tree node, including its root/path identity. */
export function nestedFunctionCandidates(
  root: Pick<SafeProposal, "chainId" | "safe" | "safeTxHash">,
  call: TransactionAnalysis["explanation"]["root"],
  evidence: ReadonlyMap<string, ActivityCallEvidence> | undefined,
): ActivityFunctionCandidates | undefined {
  const item = evidence?.get(nestedCallEvidenceKey(root, call));
  if (!item || !("kind" in item)) return undefined;
  try {
    if (item.kind === "directory")
      return { kind: "directory", decoded: decodeFunctionCandidates(call.data, item.evidence) };
    if (item.kind === "contract")
      return {
        kind: "contract",
        decoded: decodeContractAbiCandidates(
          { chainId: root.chainId, address: call.to, data: call.data },
          item.evidence,
        ),
      };
    return undefined;
  } catch {
    return undefined;
  }
}
