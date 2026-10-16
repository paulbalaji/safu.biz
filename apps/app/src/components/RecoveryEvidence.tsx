import { useState } from "react";
import { Icon } from "../Icon.js";
import { downloadJson } from "../proposals.js";
import type { TransactionInputRecovery } from "../transaction-input.js";
import "./RecoveryEvidence.css";

export function RecoveryEvidence({
  proposalHash,
  recovery,
}: {
  proposalHash: string;
  recovery: TransactionInputRecovery;
}) {
  const [error, setError] = useState<string>();
  const references = recovery.evidence.references;
  const publishers = [
    ...new Set([
      references.proposal.publisher,
      ...references.approvals.map((reference) => reference.publisher),
    ]),
  ];
  function download() {
    try {
      downloadJson(`safu-evidence-${proposalHash.slice(2, 10)}.json`, recovery.evidence, 0);
      setError(undefined);
    } catch {
      setError("Could not start the evidence download. Please try again.");
    }
  }
  return (
    <section
      className="recovery-evidence"
      data-testid="recovery-evidence"
      aria-labelledby="recovery-evidence-heading"
    >
      <div className="recovery-evidence-heading">
        <h2 id="recovery-evidence-heading">Recovered from evidence</h2>
        <span className="quiet-badge" data-testid="recovery-history-status">
          History unverified
        </span>
      </div>
      <p>
        The proposal and signatures were checked locally. These receipt records do not prove
        canonical chain history or finality. The account check and approval collection below show
        current owner eligibility separately.
      </p>
      <details data-testid="recovery-evidence-details">
        <summary>
          {references.approvals.length} approval{" "}
          {references.approvals.length === 1 ? "reference" : "references"} ·{" "}
          {recovery.evidence.receipts.length} receipt{" "}
          {recovery.evidence.receipts.length === 1 ? "record" : "records"}
        </summary>
        <p>
          Publisher contracts are untrusted sources, not owner authority. Their code has not been
          verified by this recovery.
        </p>
        <dl>
          <div>
            <dt>Network ID</dt>
            <dd>{references.proposal.chainId}</dd>
          </div>
          <div>
            <dt>Proposal publication block (from evidence)</dt>
            <dd>{recovery.proposalPublication.inclusion.blockNumber}</dd>
          </div>
          <div>
            <dt>Proposal publication block hash (from evidence)</dt>
            <dd>{recovery.proposalPublication.inclusion.blockHash}</dd>
          </div>
        </dl>
        <h3>Publishers</h3>
        <ul className="recovery-publishers">
          {publishers.map((publisher) => (
            <li key={publisher}>
              <code>{publisher}</code>
            </li>
          ))}
        </ul>
        <h3>Selected publication references</h3>
        <ol
          className="recovery-references"
          tabIndex={0}
          aria-label="Selected publication references"
        >
          {[references.proposal, ...references.approvals].map((reference, index) => (
            <li key={`${reference.publisher}:${reference.transactionHash}:${reference.logIndex}`}>
              <span>{index === 0 ? "Proposal" : `Approval ${index}`}</span>
              <dl>
                <div>
                  <dt>Publisher</dt>
                  <dd>{reference.publisher}</dd>
                </div>
                <div>
                  <dt>Transaction</dt>
                  <dd>{reference.transactionHash}</dd>
                </div>
                <div>
                  <dt>Log index</dt>
                  <dd>{reference.logIndex}</dd>
                </div>
              </dl>
            </li>
          ))}
        </ol>
      </details>
      <button
        className="text-button"
        type="button"
        data-testid="export-recovery-evidence"
        onClick={download}
      >
        Download evidence <Icon name="arrowDown" />
      </button>
      <p className="field-note">
        Kept only in this tab for this transaction. Save the downloaded file before leaving or
        reloading.
      </p>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
