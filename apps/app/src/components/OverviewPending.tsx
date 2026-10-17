import type { SafeStateSnapshot, SafeTokenSnapshot, SafeProposal } from "@safu/core";
import { buildRoute, safeRoute } from "../account-routes.js";
import { safeActivityRows, type SafeActivityAccount } from "../safe-activity.js";
import { summarizeTransaction } from "../transaction-summary.js";
import type { NativeCurrency } from "../proposals.js";
import { activityEvidenceKey, useActivityEvidence } from "../use-activity-evidence.js";
import { sourceDate, sourceDateDetails, submissionAge } from "../activity-dates.js";
import { useActivityDateNow } from "../use-activity-date-now.js";
import { Icon } from "../Icon.js";
import { useContacts } from "../contacts-context.js";

export function OverviewPending({
  safe,
  account,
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
  tokens: readonly SafeTokenSnapshot[];
  currency: NativeCurrency | undefined;
  importing: boolean;
  automaticEvidence: boolean;
  evidenceGeneration: string;
  onOpen(): void;
  onTransaction(hash: SafeProposal["safeTxHash"]): void;
}) {
  const contacts = useContacts();
  const scopedAccount =
    account?.chainId === safe.chainId && account.safe === safe.safe ? account : undefined;
  const rows = safeActivityRows(scopedAccount)
    .filter(
      ({ page, row }) =>
        page.kind === "pending" &&
        row.proposal.chainId === safe.chainId &&
        row.proposal.safe === safe.safe,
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
  const hasSnapshot = scopedAccount?.pages.some(
    (page) => page.kind === "pending" && page.status === "ok",
  );
  const importedAt = rows
    .map(({ page }) => page.retrievedAt)
    .sort()
    .at(-1);
  const next = rows.find(({ row }) => BigInt(row.proposal.transaction.nonce) >= BigInt(safe.nonce));
  const visibleRows = rows.slice(0, 3);
  const dateNow = useActivityDateNow(
    visibleRows.some(({ row }) => row.source.submissionDate !== null),
    true,
    `${safe.chainId}:${safe.safe}`,
  );
  const evidence = useActivityEvidence({
    active: automaticEvidence,
    scope: safe,
    generation: evidenceGeneration,
    proposals: visibleRows.map(({ row }) => row.proposal),
  });
  return (
    <aside className="overview-pending" aria-labelledby="overview-pending-heading">
      <div className="overview-section-heading">
        <h2 id="overview-pending-heading">
          Transactions <span className="overview-count">{rows.length}</span>
        </h2>
        <Icon name="transactions" size={18} />
      </div>
      {rows.length ? (
        <>
          <p
            className="overview-section-note"
            title={importedAt ? `Imported ${new Date(importedAt).toLocaleString()}` : undefined}
          >
            Pending when imported
          </p>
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
              const amount = summary.amount?.includes("base units") ? undefined : summary.amount;
              const context = summary.counterparty;
              const contact = context
                ? contacts.resolve(proposal.chainId, context.address)
                : undefined;
              const contextLabel =
                context?.basis === "delegatecall"
                  ? "Code at"
                  : context?.role === "recipient"
                    ? context.basis === "calldata"
                      ? "Decoded to"
                      : "To"
                    : context?.role === "approval"
                      ? "Approval to"
                      : context?.role === "operator"
                        ? "Decoded operator"
                        : "Target";
              const contextDescription = context
                ? `${contextLabel}: ${context.address}${contact ? ` · Saved contact: ${contact.name}` : ""}${summary.qualifiers.length ? ` · ${summary.qualifiers.join(" · ")}` : ""}`
                : undefined;
              return (
                <a
                  className="overview-pending-row"
                  key={proposal.safeTxHash}
                  href={buildRoute(safeRoute(safe, "transactions", "pending", proposal.safeTxHash))}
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
                  <span className="overview-pending-nonce">
                    #{proposal.transaction.nonce}
                    <small>
                      {nonce === BigInt(safe.nonce)
                        ? "Next"
                        : nonce > BigInt(safe.nonce)
                          ? "Queued"
                          : "Earlier nonce"}
                    </small>
                  </span>
                  <span className="overview-pending-meaning">
                    <span className="overview-pending-headline">
                      <strong>{summary.title}</strong> {amount && <span>{amount}</span>}
                    </span>
                    {context && (
                      <span
                        className="overview-pending-context"
                        data-testid="overview-counterparty"
                        title={contextDescription}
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
                    <small>
                      {row.approvalCandidates.length} approval{" "}
                      {row.approvalCandidates.length === 1 ? "candidate" : "candidates"}
                      {date.kind !== "unknown" && (
                        <>
                          {" · "}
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
                  </span>
                  <Icon name="arrowRight" size={16} />
                </a>
              );
            })}
          </div>
          {next && BigInt(next.row.proposal.transaction.nonce) > BigInt(safe.nonce) && (
            <div className="overview-attention">
              <strong>Earlier transaction required</strong>
              <p>
                The imported queue starts at #{next.row.proposal.transaction.nonce}. The Safe’s
                observed nonce is {safe.nonce}.
              </p>
            </div>
          )}
        </>
      ) : (
        <div className="overview-pending-empty">
          <strong>
            {importing
              ? "Importing transactions…"
              : hasSnapshot
                ? "No imported pending transactions"
                : "Queue unavailable"}
          </strong>
          <p>
            {importing
              ? "Your queue and history will appear automatically."
              : hasSnapshot
                ? "Open transactions to view history and import status."
                : "Open transactions to check import status."}
          </p>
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
