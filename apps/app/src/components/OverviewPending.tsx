import { Fragment, useId } from "react";
import type { SafeStateSnapshot, SafeTokenSnapshot, SafeProposal } from "@safu/core";
import { buildRoute, safeRoute } from "../account-routes.js";
import {
  safeActivityRows,
  isActivePending,
  pendingActivityWindow,
  activityPages,
  type SafeActivityAccount,
  type ActivityGeneration,
  type ActivityScopeState,
} from "../safe-activity.js";
import { summarizePendingPreview, type PendingPreviewFailure } from "../pending-preview-summary.js";
import { summarizeTransaction, transactionCounterpartyLabel } from "../transaction-summary.js";
import type { NativeCurrency } from "../proposals.js";
import { activityEvidenceKey, useActivityEvidence } from "../use-activity-evidence.js";
import { sourceDate, sourceDateDetails, submissionAge } from "../activity-dates.js";
import { useActivityDateNow } from "../use-activity-date-now.js";
import { Icon } from "../Icon.js";
import { useContacts } from "../contacts-context.js";
import { NativeAssetLogo, TokenLogo } from "./AssetLogo.js";

export function OverviewPending({
  safe,
  account,
  generation,
  refreshState,
  refreshFailure,
  tokens,
  currency,
  importing,
  automaticEvidence,
  evidenceGeneration,
  onOpen,
  onTransaction,
}: {
  safe: SafeStateSnapshot;
  account: SafeActivityAccount | undefined;
  generation?: ActivityGeneration | undefined;
  refreshState?: ActivityScopeState | undefined;
  refreshFailure?: PendingPreviewFailure | undefined;
  tokens: readonly SafeTokenSnapshot[];
  currency: NativeCurrency | undefined;
  importing: boolean;
  automaticEvidence: boolean;
  evidenceGeneration: string;
  onOpen(): void;
  onTransaction(hash: SafeProposal["safeTxHash"]): void;
}) {
  const contacts = useContacts();
  const descriptionPrefix = useId();
  const scopedAccount =
    account?.chainId === safe.chainId && account.safe === safe.safe ? account : undefined;
  const pendingWindow = pendingActivityWindow(
    { accounts: scopedAccount ? [scopedAccount] : [] },
    safe,
  );
  const rows = safeActivityRows(scopedAccount)
    .filter(
      (item) =>
        isActivePending(item, safe.nonce, pendingWindow) &&
        item.row.proposal.chainId === safe.chainId &&
        item.row.proposal.safe === safe.safe,
    )
    .sort((left, right) => {
      const leftEarlier = BigInt(left.row.proposal.transaction.nonce) < BigInt(safe.nonce);
      const rightEarlier = BigInt(right.row.proposal.transaction.nonce) < BigInt(safe.nonce);
      if (leftEarlier !== rightEarlier) return leftEarlier ? 1 : -1;
      const difference =
        BigInt(left.row.proposal.transaction.nonce) - BigInt(right.row.proposal.transaction.nonce);
      return difference < 0n
        ? -1
        : difference > 0n
          ? 1
          : left.row.proposal.safeTxHash.localeCompare(right.row.proposal.safeTxHash);
    });
  const visibleRows = rows.slice(0, 3);
  const observedNonce = BigInt(safe.nonce);
  const visibleUpcomingNonces = [
    ...new Set(
      visibleRows
        .map(({ row }) => row.proposal.transaction.nonce)
        .filter((nonce) => BigInt(nonce) >= observedNonce),
    ),
  ].sort((left, right) => {
    const difference = BigInt(left) - BigInt(right);
    return difference < 0n ? -1 : difference > 0n ? 1 : 0;
  });
  const proposalHashesByNonce = new Map<string, Set<SafeProposal["safeTxHash"]>>();
  for (const { row } of rows) {
    const nonce = row.proposal.transaction.nonce;
    const hashes = proposalHashesByNonce.get(nonce) ?? new Set<SafeProposal["safeTxHash"]>();
    hashes.add(row.proposal.safeTxHash);
    proposalHashesByNonce.set(nonce, hashes);
  }
  const competingNonce = visibleUpcomingNonces.find(
    (nonce) => (proposalHashesByNonce.get(nonce)?.size ?? 0) > 1,
  );
  const competingProposalCount = competingNonce
    ? (proposalHashesByNonce.get(competingNonce)?.size ?? 0)
    : 0;
  let firstGap: { start: bigint; end: bigint } | undefined;
  let expectedNonce = observedNonce;
  for (const nonceText of visibleUpcomingNonces) {
    const nonce = BigInt(nonceText);
    if (nonce > expectedNonce) {
      firstGap = { start: expectedNonce, end: nonce - 1n };
      break;
    }
    if (nonce === expectedNonce) expectedNonce += 1n;
  }
  const queueContext = [
    competingNonce && competingProposalCount > 1
      ? `${competingProposalCount} proposals at #${competingNonce}`
      : undefined,
    firstGap
      ? `#${firstGap.start}${firstGap.start === firstGap.end ? "" : `–${firstGap.end}`} not in imported queue`
      : undefined,
    firstGap?.start === observedNonce ? `observed nonce #${safe.nonce}` : undefined,
  ].filter((part): part is string => part !== undefined);
  const importClockContext = activityPages(scopedAccount)
    .filter((page) => page.kind === "pending")
    .map((page) => page.retrievedAt)
    .join(",");
  const dateNow = useActivityDateNow(
    activityPages(scopedAccount).some((page) => page.kind === "pending" && page.status === "ok") ||
      visibleRows.some(({ row }) => row.source.submissionDate !== null),
    true,
    `${safe.chainId}:${safe.safe}:${importClockContext}:${refreshFailure?.checkedAt ?? refreshState?.pendingRefresh?.checkedAt ?? ""}`,
  );
  const snapshot = summarizePendingPreview({
    scope: safe,
    account: scopedAccount,
    rowCount: rows.length,
    generation,
    state: refreshState,
    failure: refreshFailure,
    now: dateNow,
  });
  const hasSnapshot = snapshot.hasSnapshot;
  const { evidence } = useActivityEvidence({
    active: automaticEvidence,
    scope: safe,
    generation: evidenceGeneration,
    proposals: visibleRows.map(({ row }) => row.proposal),
  });
  return (
    <aside className="overview-pending" aria-labelledby="overview-pending-heading">
      <div className="overview-section-heading">
        <h2 id="overview-pending-heading">
          Transactions {hasSnapshot && <span className="badge badge-numeric">{rows.length}</span>}
        </h2>
      </div>
      {snapshot.snapshotAt && (
        <p className="overview-section-note" data-testid="overview-pending-coverage">
          {snapshot.previewLabel && `${snapshot.previewLabel} · `}
          {snapshot.failureLabel && `${snapshot.failureLabel} · `}
          <time
            dateTime={snapshot.snapshotAt}
            aria-label={`Source snapshot retrieved: ${snapshot.snapshotAt}`}
            title={`Source snapshot retrieved: ${sourceDateDetails(snapshot.snapshotAt, dateNow)} · ${snapshot.snapshotAt}`}
          >
            {snapshot.ageKind === "known"
              ? snapshot.mixed
                ? "Oldest import "
                : snapshot.failureLabel
                  ? "Last import "
                  : "Imported "
              : ""}
            {snapshot.age}
          </time>
          {` · ${snapshot.sourceLabel}`}
        </p>
      )}
      {rows.length ? (
        <>
          <div className="overview-pending-list">
            {visibleRows.map(({ row }) => {
              const proposal = row.proposal;
              const date = sourceDate(row.source.submissionDate, dateNow);
              const summary = summarizeTransaction(proposal, {
                nativeCurrency: currency,
                tokens,
                functionEvidence: evidence.get(activityEvidenceKey(proposal)),
              });
              const nonce = BigInt(proposal.transaction.nonce);
              const showCandidates =
                row.approvalCandidates.length > 0 ||
                row.invalidApprovals > 0 ||
                row.unsupportedApprovals > 0;
              const approvalsDescriptionId = `${descriptionPrefix}-${proposal.safeTxHash}-approvals`;
              const amount = summary.amount?.includes("base units") ? undefined : summary.amount;
              const amountLogo =
                summary.assetIdentity?.kind === "native" ? (
                  <NativeAssetLogo chainId={summary.assetIdentity.chainId} />
                ) : summary.assetIdentity?.kind === "token" ? (
                  <TokenLogo
                    chainId={summary.assetIdentity.chainId}
                    token={summary.assetIdentity.token}
                  />
                ) : null;
              const context = summary.counterparty;
              const contact = context
                ? contacts.resolve(proposal.chainId, context.address)
                : undefined;
              const contextLabel = context ? transactionCounterpartyLabel(context) : "Target";
              const contextDescription = context
                ? `${contextLabel}: ${context.address}${contact ? ` · Saved contact: ${contact.name}` : ""}${summary.qualifiers.length ? ` · ${summary.qualifiers.join(" · ")}` : ""}`
                : undefined;
              return (
                <Fragment key={proposal.safeTxHash}>
                  <a
                    className="overview-pending-row"
                    aria-describedby={approvalsDescriptionId}
                    href={buildRoute(
                      safeRoute(safe, "transactions", "pending", proposal.safeTxHash),
                    )}
                    onClick={(event) => {
                      if (
                        event.button ||
                        event.metaKey ||
                        event.ctrlKey ||
                        event.shiftKey ||
                        event.altKey
                      )
                        return;
                      event.preventDefault();
                      onTransaction(proposal.safeTxHash);
                    }}
                  >
                    <span className="tx-row">
                      <span className="tx-row-nonce">
                        <span>#{proposal.transaction.nonce}</span>
                        <small className="overview-pending-state">
                          {nonce === BigInt(safe.nonce)
                            ? "Next"
                            : nonce > BigInt(safe.nonce)
                              ? "Queued"
                              : "Earlier nonce"}
                        </small>
                      </span>
                      <span className="overview-pending-headline tx-row-title">
                        {summary.title}
                      </span>
                      {amount && (
                        <span className="overview-pending-amount">
                          {amountLogo}
                          <span>{amount}</span>
                        </span>
                      )}
                      {context && (
                        <span
                          className="overview-pending-context"
                          data-testid="overview-counterparty"
                        >
                          <span className="overview-counterparty-role">{contextLabel}</span>
                          <span className="overview-counterparty-identity">
                            {contact?.name ??
                              `${context.address.slice(0, 6)}…${context.address.slice(-4)}`}
                          </span>
                          {contact && <small className="contact-provenance">Saved</small>}
                          <span className="sr-only">{contextDescription}</span>
                        </span>
                      )}
                      {(showCandidates || date.kind !== "unknown") && (
                        <small className="tx-row-meta">
                          {showCandidates && (
                            <>
                              {row.approvalCandidates.length} approval{" "}
                              {row.approvalCandidates.length === 1 ? "candidate" : "candidates"}
                            </>
                          )}
                          {date.kind !== "unknown" && (
                            <>
                              {showCandidates && " · "}
                              <time
                                dateTime={date.iso}
                                aria-label={`Source-reported submission: ${date.iso}`}
                                title={`Source-reported submission: ${sourceDateDetails(date.iso, dateNow)} · ${date.iso}`}
                              >
                                {submissionAge(date.iso, dateNow, "compact")}
                              </time>
                            </>
                          )}
                        </small>
                      )}
                      <Icon name="arrowRight" size={16} />
                    </span>
                  </a>
                  <span className="sr-only" id={approvalsDescriptionId}>
                    {row.approvalCandidates.length} imported approval candidates; not verified until
                    Review. {row.invalidApprovals} invalid and {row.unsupportedApprovals}{" "}
                    unsupported source records omitted.
                  </span>
                </Fragment>
              );
            })}
          </div>
          {queueContext.length > 0 && (
            <p className="overview-queue-context" data-testid="overview-queue-context">
              {queueContext.join(" · ")}.
            </p>
          )}
        </>
      ) : (
        <div className="overview-pending-empty empty-state">
          <strong>
            {importing
              ? "Importing transactions…"
              : hasSnapshot
                ? "No imported pending transactions"
                : "Queue unavailable"}
          </strong>
          {importing && <p>Your queue and history will appear automatically.</p>}
        </div>
      )}
      <button
        className="text-button overview-queue-link"
        type="button"
        data-testid="overview-open-transactions"
        onClick={onOpen}
      >
        Open transactions <Icon name="arrowRight" size={16} />
      </button>
    </aside>
  );
}
