import { useId, type ReactNode } from "react";
import { Icon } from "../Icon.js";
import {
  transactionTimeline,
  type TimelineInput,
  type TimelineEvent,
} from "../transaction-timeline.js";
import { AddressIdentity } from "./AddressIdentity.js";
import "./TransactionTimeline.css";

const eventTime = new Intl.DateTimeFormat("en-GB", { dateStyle: "short", timeStyle: "short" });
const exactEventTime = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeStyle: "long" });

export function TransactionTimeline({
  input,
  progress,
  compact = false,
  children,
}: {
  input: TimelineInput;
  progress?: { collected: number; threshold: number } | undefined;
  compact?: boolean | undefined;
  children?: ReactNode;
}) {
  const heading = useId();
  const events = transactionTimeline(input);
  const missingTimeId = `${heading}-missing-time`;
  const repeatedMissingTimes = events.filter((entry) => entry.date.kind === "unknown").length > 1;
  function event(entry: TimelineEvent) {
    const compactOpenedPlaceholder =
      compact &&
      events.length === 1 &&
      entry.kind === "proposal" &&
      entry.label === "Proposal opened" &&
      entry.actor === undefined &&
      entry.date.kind === "unknown" &&
      entry.detail === "Creation details unavailable";
    const actorlessSourceCreation =
      entry.kind === "proposal" && entry.actor === undefined && entry.detail === "Source record";
    const routineActorDetail =
      entry.actor !== undefined &&
      (entry.detail === "Source record" ||
        entry.detail === "Signature checked" ||
        entry.detail === "Check in Review");
    const ownLabel =
      entry.ownApproval && entry.actor
        ? `Owner signature verified for ${entry.actor.slice(0, 6)}…${entry.actor.slice(-4)}.`
        : undefined;
    return (
      <li
        key={entry.id}
        className={`transaction-timeline-event${entry.ownApproval ? " approval-success" : ""}${entry.tone ? ` timeline-${entry.tone}` : ""}`}
        data-testid={entry.kind === "signed" ? "timeline-verified-signature" : "timeline-event"}
        aria-describedby={
          entry.date.kind === "unknown" && !compactOpenedPlaceholder ? missingTimeId : undefined
        }
      >
        <span className="transaction-timeline-marker" aria-hidden="true">
          <Icon
            name={
              entry.kind === "proposal"
                ? "plus"
                : entry.kind === "submitted"
                  ? "arrowUpRight"
                  : entry.kind === "outcome"
                    ? "transactions"
                    : entry.kind === "signed"
                      ? "check"
                      : "import"
            }
          />
        </span>
        <div className="transaction-timeline-content">
          <div className="transaction-timeline-title">
            <div className="transaction-timeline-heading">
              <h3 aria-label={ownLabel}>
                {actorlessSourceCreation ? "Creation reported" : entry.label}
              </h3>
              {entry.actor && (
                <details className="transaction-timeline-actor" title={entry.actor}>
                  <summary aria-label={`Show full address for ${entry.actor}`}>
                    <AddressIdentity
                      chainId={input.proposal.chainId}
                      address={entry.actor}
                      compact
                    />
                    <Icon name="chevronDown" size={12} />
                  </summary>
                  <code>{entry.actor}</code>
                  {routineActorDetail && (
                    <small
                      className="transaction-timeline-actor-detail"
                      data-testid={compact ? "compact-timeline-provenance" : "timeline-provenance"}
                    >
                      {entry.detail}
                    </small>
                  )}
                </details>
              )}
            </div>
            {entry.date.kind === "known" ? (
              <time
                dateTime={entry.date.iso}
                title={`Source-reported time · ${exactEventTime.format(entry.date.milliseconds)} · ${entry.date.iso}`}
              >
                {eventTime.format(entry.date.milliseconds)}
              </time>
            ) : entry.date.kind === "future" ? (
              <small>Future source date</small>
            ) : !repeatedMissingTimes && !compactOpenedPlaceholder ? (
              <small id={missingTimeId}>Time unavailable</small>
            ) : null}
          </div>
          {entry.detail &&
            !routineActorDetail &&
            !actorlessSourceCreation &&
            !compactOpenedPlaceholder && (
              <small className="transaction-timeline-detail">{entry.detail}</small>
            )}
          {entry.transactionHash && (
            <details className="disclosure transaction-timeline-hash">
              <summary>Transaction hash</summary>
              <code>{entry.transactionHash}</code>
            </details>
          )}
        </div>
      </li>
    );
  }
  return (
    <section
      className={`transaction-timeline${compact ? " transaction-timeline-compact" : ""}`}
      aria-labelledby={heading}
      data-testid="transaction-timeline"
    >
      <header>
        <h2 id={heading}>Audit log</h2>
        {progress && (
          <span
            className="quiet-badge badge-numeric"
            aria-label={`${progress.collected} of ${progress.threshold} current-owner approvals`}
          >
            {progress.collected}/{progress.threshold}
          </span>
        )}
      </header>
      <ol>{events.slice(0, 4).map(event)}</ol>
      {events.length > 4 && (
        <details className="disclosure transaction-timeline-more">
          <summary>{events.length - 4} more events</summary>
          <ol start={5}>{events.slice(4).map(event)}</ol>
        </details>
      )}
      {repeatedMissingTimes && (
        <small id={missingTimeId} className="transaction-timeline-note">
          Some event times are unavailable.
        </small>
      )}
      {children}
    </section>
  );
}
