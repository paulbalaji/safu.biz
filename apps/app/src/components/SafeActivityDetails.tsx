import { useMemo } from "react";
import { decodeProposal, type SafeProposal } from "@safu/core";
import type { NativeCurrency } from "../proposals.js";
import { TransactionExplanation } from "./TransactionExplanation.js";
import { TransactionFields } from "./TransactionFields.js";
import "./SafeActivityDetails.css";

export function SafeActivityDetails({
  id,
  proposal,
  currency,
}: {
  id: string;
  proposal: SafeProposal;
  currency?: NativeCurrency | undefined;
}) {
  // Hydrated source rows have shape validation only. Bind interpretation to the
  // complete canonical proposal, never to a claimed hash or source description.
  const explanation = useMemo(() => {
    try {
      return decodeProposal(proposal);
    } catch {
      return undefined;
    }
  }, [proposal]);
  return (
    <div className="safe-activity-details" id={id} data-testid="activity-calldata-details">
      <p className="safe-activity-details-note">
        Local calldata interpretation only. Source execution reports, asset effects and current
        approvals are unverified.
      </p>
      <dl className="safe-activity-details-context">
        <div>
          <dt>Chain ID</dt>
          <dd data-testid="activity-details-chain">{proposal.chainId}</dd>
        </div>
        <div>
          <dt>Safe</dt>
          <dd data-testid="activity-details-safe">{proposal.safe}</dd>
        </div>
        <div>
          <dt>Stored Safe transaction hash</dt>
          <dd data-testid="activity-details-hash">{proposal.safeTxHash}</dd>
        </div>
      </dl>
      {explanation ? (
        <TransactionExplanation
          explanation={explanation}
          nativeCurrency={currency}
          allowLookups={false}
        />
      ) : (
        <p
          className="safe-activity-details-refusal"
          role="alert"
          data-testid="activity-details-refusal"
        >
          Calldata interpretation unavailable. These stored fields do not form a valid canonical
          proposal. Raw fields remain below; this does not verify the source record.
        </p>
      )}
      <TransactionFields proposal={proposal} />
    </div>
  );
}
