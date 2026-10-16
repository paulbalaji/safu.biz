import { Icon } from "../Icon.js";
import "./SubmissionStatus.css";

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
}

const outcomes = {
  pending: {
    title: "Transaction submitted",
    detail:
      "Waiting for inclusion or a confirmed outcome. A transaction that is not found yet, or a status check that times out, does not establish failure.",
  },
  included: {
    title: "Safe execution verified",
    detail:
      "The included transaction contains the matching Safe success event. This verifies the Safe outcome, not every claimed token or balance change.",
  },
  "inner-failure": {
    title: "Safe execution failed",
    detail:
      "The outer transaction was included, but the Safe reported a matching execution failure. Network fees may still have been paid.",
  },
  reverted: {
    title: "Transaction reverted",
    detail:
      "The outer transaction reverted. Network fees may still have been paid. Inspect the transaction before preparing another attempt.",
  },
  unverified: {
    title: "Safe outcome unverified",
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
}: SubmissionStatusProps) {
  const outcome = outcomes[status];
  const parsedUrl = explorerUrl ? URL.parse(explorerUrl) : null;
  const safeExplorerUrl =
    parsedUrl?.protocol === "https:" && !parsedUrl.username && !parsedUrl.password
      ? parsedUrl.href
      : undefined;

  return (
    <section
      className={`submission-panel submission-${status}`}
      data-testid="submitted-transaction"
      aria-labelledby="submission-heading"
    >
      <div className="submission-heading">
        <div aria-live="polite" aria-atomic="true">
          <p className="eyebrow">SUBMITTED TRANSACTION</p>
          <h2 id="submission-heading" data-testid="submission-status">
            {outcome.title}
          </h2>
        </div>
        <span className="submission-chain">{chainName}</span>
      </div>
      <p className="submission-detail">{outcome.detail}</p>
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
              onFocus={(event) => event.currentTarget.select()}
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
            <dd>{blockNumber}</dd>
          </div>
        )}
      </dl>
      {message && <p className="submission-message">{message}</p>}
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
        {safeExplorerUrl && (
          <a href={safeExplorerUrl} target="_blank" rel="noopener noreferrer">
            View transaction <Icon name="arrowUpRight" />
          </a>
        )}
      </div>
      <p className="submission-footnote">
        Inclusion is not finality; the chain can reorganize. Keep this hash for follow-up. Status
        checks never resubmit the transaction.
      </p>
    </section>
  );
}
