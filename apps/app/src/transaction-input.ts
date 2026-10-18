import { parseProposal, type OwnerSignature, type SafeProposal } from "@safu/core";
import type { recoverPublishedEoaSignatures } from "@safu/core/approval-publication";
import { AppError, MAX_JSON_BYTES } from "./api.js";
import { createOperationYield } from "./operation-yield.js";
import {
  PROPOSAL_APPROVAL_HANDOFF_SCHEMA_VERSION,
  parseProposalApprovalHandoff,
} from "./proposal-approval-handoff.js";

type RecoveredEvidence = Awaited<ReturnType<typeof recoverPublishedEoaSignatures>>;
export type TransactionInputRecovery = Pick<
  RecoveredEvidence,
  "evidence" | "signatures" | "proposalPublication" | "historyStatus" | "currentStateStatus"
>;
export interface RecoveredTransactionInput {
  proposal: SafeProposal;
  /** Parsed only. App inspection must verify these against fresh current owners before admission. */
  approvals?: OwnerSignature[];
  recovery?: TransactionInputRecovery;
}
export interface TransactionInputOptions {
  signal: AbortSignal;
  yield?: () => Promise<void>;
}

/** Local cryptographic recovery; offline receipts never establish chain history or authority. */
export async function recoverTransactionInput(
  text: string,
  options: TransactionInputOptions,
): Promise<RecoveredTransactionInput> {
  const signal = options.signal;
  signal.throwIfAborted();
  if (text.length > MAX_JSON_BYTES || new TextEncoder().encode(text).byteLength > MAX_JSON_BYTES)
    throw new AppError("Transaction files must be 1 MiB or smaller.");
  signal.throwIfAborted();
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    throw new AppError("This transaction file is not valid JSON.");
  }
  signal.throwIfAborted();
  const version =
    typeof input === "object" && input !== null && "schemaVersion" in input
      ? input.schemaVersion
      : undefined;
  if (version === "safu.proposal.v1") {
    try {
      const proposal = parseProposal(input);
      signal.throwIfAborted();
      return { proposal };
    } catch {
      signal.throwIfAborted();
      throw new AppError(
        "This is not a valid Safu proposal. Check every field and the transaction hash.",
      );
    }
  }
  if (version === PROPOSAL_APPROVAL_HANDOFF_SCHEMA_VERSION) {
    try {
      const handoff = parseProposalApprovalHandoff(input);
      signal.throwIfAborted();
      return { proposal: handoff.proposal, approvals: handoff.approvals };
    } catch {
      signal.throwIfAborted();
      throw new AppError(
        "This proposal and approvals handoff is invalid. Check the complete file.",
      );
    }
  }
  if (version !== "safu.approval-evidence.v1")
    throw new AppError(
      "Open a canonical Safu proposal, proposal and approvals handoff, or combined approval evidence file.",
    );

  const turns = createOperationYield(signal, options.yield);
  signal.throwIfAborted();
  try {
    const { recoverPublishedEoaSignatures: recover } =
      await import("@safu/core/approval-publication");
    signal.throwIfAborted();
    const recovered = await recover(input, {
      signal,
      yield: turns.next,
    });
    signal.throwIfAborted();
    return {
      proposal: recovered.proposal,
      recovery: {
        evidence: recovered.evidence,
        signatures: recovered.signatures,
        proposalPublication: recovered.proposalPublication,
        historyStatus: recovered.historyStatus,
        currentStateStatus: recovered.currentStateStatus,
      },
    };
  } catch {
    signal.throwIfAborted();
    throw new AppError(
      "This combined approval evidence could not be recovered. Check the complete evidence file.",
    );
  } finally {
    turns.close();
  }
}
