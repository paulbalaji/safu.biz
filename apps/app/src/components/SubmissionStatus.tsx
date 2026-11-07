import { Icon } from "../Icon.js";
import { selectTextAfterFocus } from "../text-selection.js";
import "./SubmissionStatus.css";

export const restoredSubmissionMessage =
  "Restored reference only. The original reviewed execution plan is unavailable in this page; check your wallet and transaction details.";
export const missingSubmissionPlanMessage =
  "This saved hash has no original reviewed execution plan in this page. The lookup cannot verify its Safe intent; inspect the transaction in your wallet.";

export interface SubmissionStatusProps {
  chainName: string;
  transactionHash: string;
  safe: string;
  status: "pending" | "included" | "inner-failure" | "reverted" | "unverified";
  blockNumber?: string | undefined;
  explorerUrl?: string | undefined;
  message?: string | undefined;
  checking: boolean;
  monitoring?: boolean;
  onCheck: () => void;
  onAcknowledge?: (() => void) | undefined;
  acknowledgeDisabled?: boolean | undefined;
}

const outcomes = {
  pending: {
    title: "Transaction submitted",
    summary: "Not yet confirmed. A missing transaction does not establish failure.",
    detail:
      "Waiting for inclusion or a confirmed outcome. A transaction that is not found yet, or a status check that times out, does not establish failure.",
  },
  included: {
    title: "Safe execution verified",
    summary: "Matching Safe success event checked; asset effects are not verified.",
    detail:
      "The included transaction contains the matching Safe success event. This verifies the Safe outcome, not every claimed token or balance change.",
  },
  "inner-failure": {
    title: "Safe execution failed",
    summary: undefined,
    detail:
      "The outer transaction was included, but the Safe reported a matching execution failure. Network fees may still have been paid.",
  },
  reverted: {
    title: "Transaction reverted",
    summary: undefined,
    detail:
      "The outer transaction reverted. Network fees may still have been paid. Inspect the transaction before preparing another attempt.",
  },
  unverified: {
    title: "Safe outcome unverified",
    summary: "Safe outcome unknown. Inclusion alone does not establish success.",
    detail:
      "The available transaction evidence does not verify this Safe’s execution outcome. Do not treat an included transaction alone as successful execution.",
  },
} as const;

export function SubmissionStatus({
  chainName,
  transactionHash,
  safe,
  status,
  blockNumber,
  explorerUrl,
  message,
  checking,
  monitoring = false,
  onCheck,
  onAcknowledge,
  acknowledgeDisabled = false,
}: SubmissionStatusProps) {
  const outcome = outcomes[status];
  const routineMessage =
    message === restoredSubmissionMessage || message === missingSubmissionPlanMessage;
  const parsedUrl = explorerUrl ? URL.parse(explorerUrl) : null;
  const safeExplorerUrl =
    parsedUrl?.protocol === "https:" && !parsedUrl.username && !parsedUrl.password
      ? parsedUrl.href
      : undefined;

  return (
    <section
      className={`submission-panel submission-reference submission-${status}`}
      data-testid="submitted-transaction"
      aria-labelledby="submission-heading"
    >
      <div className="submission-heading">
        <div aria-live="polite" aria-atomic="true">
          <h2 id="submission-heading" data-testid="submission-status">
            {outcome.title}
          </h2>
        </div>
        <span className="badge submission-chain">{chainName}</span>
      </div>
      <p className="submission-detail">{outcome.summary ?? outcome.detail}</p>
      <dl className="submission-context">
        <div>
          <dt>Transaction hash</dt>
          <dd>
            <textarea
              className="submission-hash"
              data-testid="submission-hash"
              aria-label="Submitted transaction hash. Select to copy."
              value={transactionHash}
              readOnly
              rows={2}
              spellCheck={false}
              onFocus={(event) => selectTextAfterFocus(event.currentTarget)}
              onClick={(event) => event.currentTarget.select()}
            />
          </dd>
        </div>
        <div>
          <dt>Safe account</dt>
          <dd>
            <code>{safe}</code>
          </dd>
        </div>
        {blockNumber && (
          <div>
            <dt>Inclusion block</dt>
            <dd>
              <code>{blockNumber}</code>
            </dd>
          </div>
        )}
      </dl>
      {message && !routineMessage && <p className="submission-message">{message}</p>}
      {monitoring && status === "pending" && (
        <p className="submission-message" role="status" data-testid="automatic-submission-status">
          Checking for inclusion automatically while this page is visible.
        </p>
      )}
      <div className="submission-actions">
        <button
          type="button"
          className="button button-light"
          data-testid="check-submission"
          disabled={checking}
          aria-busy={checking}
          onClick={onCheck}
        >
          <Icon name="refresh" />{" "}
          {checking ? "Checking status…" : monitoring ? "Check now" : "Check status"}
        </button>
        {onAcknowledge && (
          <button
            type="button"
            className="text-button"
            data-testid="acknowledge-submission"
            disabled={acknowledgeDisabled}
            onClick={onAcknowledge}
          >
            I have saved this hash; clear this reference
          </button>
        )}
        {safeExplorerUrl && (
          <a href={safeExplorerUrl} target="_blank" rel="noopener noreferrer">
            View transaction <Icon name="arrowUpRight" />
          </a>
        )}
      </div>
      <div className="submission-reference-footer">
        <details className="disclosure submission-reference-details">
          <summary>Reference details</summary>
          {outcome.summary && <p>{outcome.detail}</p>}
          {routineMessage && <p>{message}</p>}
          <p>This reference stays with its original Safe and network when you switch accounts.</p>
          <p>
            Inclusion is not finality; the chain can reorganize. Keep this hash for follow-up.
            Status checks never resubmit the transaction.
          </p>
        </details>
        <p className="submission-footnote">Inclusion is not final. Status checks never resubmit.</p>
      </div>
    </section>
  );
}
