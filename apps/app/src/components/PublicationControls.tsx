import type { OwnerSignature, SafeProposal } from "@safu/core";
import type { PublicationPlan, PublisherDeployment } from "@safu/core/publication-coordination";
import type { PublicationSubmission } from "../publication-submission.js";
import "./PublicationControls.css";

export interface PublicationControlsProps {
  proposal: SafeProposal;
  deployment?: PublisherDeployment | undefined;
  signature?: OwnerSignature | undefined;
  plan?: PublicationPlan | undefined;
  attempt?: PublicationSubmission | undefined;
  payer?: string | undefined;
  busy: boolean;
  error?: string | undefined;
  message?: string | undefined;
  onPrepare(kind: "proposal" | "approval"): void;
  onConfirm(): void;
  onCancelPlan(): void;
  onCheckAttempt?: (() => void) | undefined;
  onAcknowledgeAttempt?: (() => void) | undefined;
}
export function PublicationControls(props: PublicationControlsProps) {
  if (!props.deployment) return null;
  const { plan, attempt, busy } = props;
  const disabled = busy || attempt !== undefined || !props.payer;
  const active =
    busy || plan !== undefined || attempt !== undefined || !!props.error || !!props.message;
  const content = (
    <>
      <p>
        Publish this proposal or an existing approval so another client can recover it. Your wallet
        pays the network fee. Publication does not execute the Safe transaction.
      </p>
      {props.payer && (
        <p className="field-note">
          Fee payer <code>{props.payer}</code>
        </p>
      )}
      {!props.payer && (
        <p className="field-note">
          Connect a wallet on this network to pay publication fees. It does not need to be a Safe
          owner.
        </p>
      )}
      {attempt ? (
        <div className="publication-attempt" data-testid="publication-attempt">
          <strong className={`badge${attempt.status === "submitted" ? "" : " badge-warning"}`}>
            {attempt.status === "submitted"
              ? "Publication submitted"
              : "Publication outcome unknown"}
          </strong>
          <p>
            {attempt.kind === "proposal" ? "Proposal" : "Approval"} · network {attempt.chainId}
          </p>
          {attempt.status === "submitted" ? (
            <code data-testid="publication-accepted-hash">{attempt.transactionHash}</code>
          ) : (
            <p>
              Check your wallet before starting another attempt. Safu will not resend it
              automatically.
            </p>
          )}
          <div className="publication-buttons">
            {props.onCheckAttempt && (
              <button
                type="button"
                className="button button-light"
                disabled={busy}
                onClick={props.onCheckAttempt}
              >
                Check publication
              </button>
            )}
            {props.onAcknowledgeAttempt && (
              <button
                type="button"
                className="text-button"
                disabled={busy}
                onClick={props.onAcknowledgeAttempt}
              >
                Acknowledge after checking wallet
              </button>
            )}
          </div>
        </div>
      ) : plan ? (
        <div className="publication-plan" data-testid="publication-plan">
          <strong>{plan.kind === "proposal" ? "Publish proposal" : "Share approval"}</strong>
          <dl className="facts">
            <div>
              <dt>Publisher</dt>
              <dd>
                <code>{plan.to}</code>
              </dd>
            </div>
            <div>
              <dt>Gas limit</dt>
              <dd>
                <code>{plan.gasLimit}</code>
              </dd>
            </div>
            <div>
              <dt>Native value</dt>
              <dd>
                <code>0</code>
              </dd>
            </div>
          </dl>
          <p className="field-note">
            The full {plan.kind === "proposal" ? "transaction payload" : "owner signature"} will be
            public. A published executable quorum can be used by another executor. Your wallet shows
            the network fee before you confirm.
          </p>
          <div className="publication-buttons">
            <button
              type="button"
              className="button button-dark"
              disabled={disabled}
              data-testid="confirm-publication"
              onClick={props.onConfirm}
            >
              Confirm publication in wallet
            </button>
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={props.onCancelPlan}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="publication-buttons">
          <button
            type="button"
            className="button button-light"
            disabled={disabled}
            data-testid="prepare-proposal-publication"
            onClick={() => props.onPrepare("proposal")}
          >
            Publish proposal
          </button>
          <button
            type="button"
            className="button button-light"
            disabled={disabled || !props.signature}
            data-testid="prepare-approval-publication"
            onClick={() => props.onPrepare("approval")}
          >
            Share approval
          </button>
        </div>
      )}
      {props.message && <p role="status">{props.message}</p>}
      {props.error && (
        <p className="inline-error" role="alert">
          {props.error}
        </p>
      )}
    </>
  );
  return (
    <section
      className="publication-controls panel"
      data-testid="publication-controls"
      aria-busy={busy}
    >
      {active ? (
        <>
          <div className="publication-controls-heading">
            <h2>Share onchain</h2>
            <span className="badge">Public records</span>
          </div>
          {content}
        </>
      ) : (
        <details className="disclosure publication-options" data-testid="publication-options">
          <summary>
            <span>Share onchain</span>
            <span className="disclosure-meta">Public records · network fee</span>
          </summary>
          <div className="publication-content">{content}</div>
        </details>
      )}
    </section>
  );
}
