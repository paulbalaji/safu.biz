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
      className="recovery-evidence panel"
      data-testid="recovery-evidence"
      aria-labelledby="recovery-evidence-heading"
    >
      <div className="recovery-evidence-heading">
        <h2 id="recovery-evidence-heading">Recovered from evidence</h2>
        <span className="badge badge-warning" data-testid="recovery-history-status">
          History unverified
        </span>
      </div>
      <p>
        The proposal and signatures were checked locally. These receipt records do not prove
        canonical chain history or finality. The account check and approval collection show current
        owner eligibility separately.
      </p>
      <details className="disclosure" data-testid="recovery-evidence-details">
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
        <dl className="facts">
          <div>
            <dt>Network ID</dt>
            <dd>
              <code>{references.proposal.chainId}</code>
            </dd>
          </div>
          <div>
            <dt>Proposal publication block (from evidence)</dt>
            <dd>
              <code>{recovery.proposalPublication.inclusion.blockNumber}</code>
            </dd>
          </div>
          <div>
            <dt>Proposal publication block hash (from evidence)</dt>
            <dd>
              <code>{recovery.proposalPublication.inclusion.blockHash}</code>
            </dd>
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
              <span className="badge">{index === 0 ? "Proposal" : `Approval ${index}`}</span>
              <dl className="facts">
                <div>
                  <dt>Publisher</dt>
                  <dd>
                    <code>{reference.publisher}</code>
                  </dd>
                </div>
                <div>
                  <dt>Transaction</dt>
                  <dd>
                    <code>{reference.transactionHash}</code>
                  </dd>
                </div>
                <div>
                  <dt>Log index</dt>
                  <dd>
                    <code>{reference.logIndex}</code>
                  </dd>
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
