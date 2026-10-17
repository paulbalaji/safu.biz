import { useEffect, useMemo, useState } from "react";
import {
  decodeProposal,
  explainTransactionIntents,
  isAdministrativeIntentKind,
  parseProposal,
  type SafeProposal,
  type ProposalExplanation,
} from "@safu/core";
import { api } from "../api.js";
import type { NativeCurrency } from "../proposals.js";
import {
  activityFunctionCandidate,
  type ActivityCallEvidence,
} from "../activity-interpretation.js";
import { TransactionIntentActions } from "./TransactionIntentActions.js";
import { TransactionExplanation } from "./TransactionExplanation.js";
import { TransactionFields } from "./TransactionFields.js";
import "./SafeActivityDetails.css";

export function SafeActivityDetails({
  id,
  proposal,
  currency,
  functionEvidence,
}: {
  id: string;
  proposal: SafeProposal;
  currency?: NativeCurrency | undefined;
  functionEvidence?: ActivityCallEvidence | undefined;
}) {
  // Shape-only snapshots are rebound to canonical bytes before any interpretation.
  const canonical = useMemo(() => {
    try {
      return parseProposal(proposal);
    } catch {
      return undefined;
    }
  }, [proposal]);
  const intent = useMemo(
    () => (canonical ? explainTransactionIntents(canonical).actions[0] : undefined),
    [canonical],
  );
  const semantic = Boolean(
    isAdministrativeIntentKind(intent?.kind) ||
    (canonical && activityFunctionCandidate(canonical, functionEvidence)),
  );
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
      {loading && <p role="status">Preparing transaction details…</p>}
      {canonical && (semantic || intent?.kind === "batch") && (
        <TransactionIntentActions
          proposal={canonical}
          functionEvidence={functionEvidence}
          currency={currency}
        />
      )}
      {explanation && !semantic ? (
        <TransactionExplanation
          explanation={explanation}
          nativeCurrency={currency}
          allowLookups={false}
          compact
          variant="activity"
        />
      ) : !loading && !semantic ? (
        <p
          className="safe-activity-details-refusal"
          role="alert"
          data-testid="activity-details-refusal"
        >
          Cannot decode these stored fields as a canonical proposal. Raw transaction data is
          available below.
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
