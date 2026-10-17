import { useEffect, useMemo, useState } from "react";
import {
  decodeProposal,
  parseProposal,
  type SafeProposal,
  type ProposalExplanation,
} from "@safu/core";
import { api } from "../api.js";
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
  // Shape-only snapshots are rebound to canonical bytes before any interpretation.
  const canonical = useMemo(() => {
    try {
      return parseProposal(proposal);
    } catch {
      return undefined;
    }
  }, [proposal]);
  const key = canonical
    ? `${canonical.chainId}:${canonical.safe}:${canonical.safeTxHash}`
    : undefined;
  const background = api.backgroundImportsAvailable();
  const localExplanation = useMemo(() => {
    if (!canonical || background) return undefined;
    try {
      return decodeProposal(canonical);
    } catch {
      return undefined;
    }
  }, [key, background]);
  const [result, setResult] = useState<{ key: string; explanation: ProposalExplanation }>();
  const [settled, setSettled] = useState<string>();
  useEffect(() => {
    if (!canonical || !key || !background) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]);
    const local = () => decodeProposal(canonical);
    void api
      .importedExplanation(canonical, signal)
      .catch(() => (signal.aborted ? undefined : local()))
      .then((explanation) => {
        if (controller.signal.aborted) return;
        setResult({ key, explanation: explanation ?? local() });
        setSettled(key);
      })
      .catch(() => {
        if (!controller.signal.aborted) setSettled(key);
      });
    return () => controller.abort();
  }, [key, background]);
  const explanation =
    localExplanation ?? (result && result.key === key ? result.explanation : undefined);
  const loading = background && key !== undefined && settled !== key;
  return (
    <div className="safe-activity-details" id={id} data-testid="activity-calldata-details">
      <p className="safe-activity-details-note">
        Calldata interpretation only. Source execution reports, asset effects and current approvals
        are unverified.
      </p>
      {loading && <p role="status">Preparing transaction details…</p>}
      {explanation ? (
        <TransactionExplanation
          explanation={explanation}
          nativeCurrency={currency}
          allowLookups={false}
        />
      ) : !loading ? (
        <p
          className="safe-activity-details-refusal"
          role="alert"
          data-testid="activity-details-refusal"
        >
          Calldata interpretation unavailable. These stored fields do not form a valid canonical
          proposal. Raw fields remain below; this does not verify the source record.
        </p>
      ) : null}
      {proposal.transaction.operation === 1 && (
        <p className="delegate-note">
          Delegatecall runs target code using the Safe’s storage. Review its target and complete
          calldata before approving.
        </p>
      )}
      <details className="safe-activity-transaction-data" data-testid="activity-transaction-data">
        <summary>Transaction data</summary>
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
        <TransactionFields proposal={proposal} showDelegateWarning={false} />
      </details>
    </div>
  );
}
