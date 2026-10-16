import { useEffect, useId, useRef, useState } from "react";
import { formatUnits } from "viem";
import type { ConfiguredChains } from "@safu/core";
import {
  SAFE_IMPORT_LIMITS,
  safeImportQuerySchema,
  type SafeImportPage,
  type SafeImportQuery,
  type SafeImportRow,
} from "@safu/core/safe-import";
import { activityScope, safeActivityRows, type SafeActivityAccount } from "../safe-activity.js";
import { downloadJson } from "../proposals.js";
import { SafeActivityDetails } from "./SafeActivityDetails.js";
import "./SafeActivity.css";

export interface ActivityReviewFeedback {
  chainId: number;
  safe: SafeImportPage["safe"];
  hash: SafeImportRow["proposal"]["safeTxHash"];
  status: "pending" | "error";
  message: string;
}

interface Props {
  layout?: "embedded" | "transactions";
  scope: Pick<SafeImportQuery, "chainId" | "safe">;
  account?: SafeActivityAccount | undefined;
  transient?: SafeImportPage | undefined;
  busy: boolean;
  importing?: boolean;
  currency?:
    | Pick<
        ConfiguredChains["chains"][number],
        "chainId" | "nativeCurrencySymbol" | "nativeCurrencyDecimals"
      >
    | undefined;
  warning?: string | undefined;
  paused: boolean;
  reviewFeedback?: ActivityReviewFeedback | undefined;
  onCancelReview?(): void;
  onContinue(kind: SafeImportQuery["kind"], offset: SafeImportQuery["offset"]): void;
  /** Supplied only for successful, enabled, fenced next pages. */
  automaticOffsets?: Partial<Record<SafeImportQuery["kind"], number>> | undefined;
  automationEpoch?: string | undefined;
  onAutoContinue?(kind: SafeImportQuery["kind"], offset: number): void;
  onReview(row: SafeImportRow, page: SafeImportPage): void;
  onClear(): void;
  onExportTransient(page: SafeImportPage): void;
}
const unavailable = {
  unsupported: "This network has no supported Safe index for transaction import.",
  unavailable: "The source could not return this page. Previously imported records are unchanged.",
  rate_limited: "The source limit was reached. Wait before requesting another page.",
  auth_required: "The source requires API access. Previously imported records are unchanged.",
};

export function SafeActivity(props: Props) {
  return <ScopedSafeActivity key={activityScope(props.scope)} {...props} />;
}
function ScopedSafeActivity({
  layout = "embedded",
  scope,
  account,
  transient,
  busy,
  importing = false,
  currency,
  warning,
  paused,
  reviewFeedback,
  onCancelReview,
  onContinue,
  automaticOffsets,
  automationEpoch,
  onAutoContinue,
  onReview,
  onClear,
  onExportTransient,
}: Props) {
  const tabsId = useId();
  const [selectedKind, setSelectedKind] = useState<SafeImportQuery["kind"]>("pending");
  const tabs = useRef<Partial<Record<SafeImportQuery["kind"], HTMLButtonElement | null>>>({});
  const [downloadError, setDownloadError] = useState<string>();
  const [expandedHash, setExpandedHash] = useState<SafeImportRow["proposal"]["safeTxHash"]>();
  const moreButtons = useRef<Partial<Record<SafeImportQuery["kind"], HTMLButtonElement | null>>>(
    {},
  );
  const automaticAttempts = useRef({ epoch: "", keys: new Set<string>() });
  const pagination = useRef<{ paused: boolean; kind: SafeImportQuery["kind"] | undefined }>({
    paused: busy || importing || paused,
    kind: layout === "transactions" ? selectedKind : undefined,
  });
  pagination.current = {
    paused: busy || importing || paused,
    kind: layout === "transactions" ? selectedKind : undefined,
  };
  useEffect(() => {
    if (
      busy ||
      importing ||
      paused ||
      !onAutoContinue ||
      typeof IntersectionObserver === "undefined"
    )
      return;
    const epoch = automationEpoch ?? "legacy";
    if (automaticAttempts.current.epoch !== epoch)
      automaticAttempts.current = { epoch, keys: new Set<string>() };
    const observers: IntersectionObserver[] = [];
    for (const kind of ["pending", "history"] as const) {
      if (layout === "transactions" && selectedKind !== kind) continue;
      const button = moreButtons.current[kind];
      const offset = automaticOffsets?.[kind];
      if (
        !button ||
        offset === undefined ||
        offset === 0 ||
        !safeImportQuerySchema.safeParse({ chainId: scope.chainId, safe: scope.safe, kind, offset })
          .success
      )
        continue;
      const key = `${kind}:${offset}`;
      if (automaticAttempts.current.keys.has(key)) continue;
      const observer = new IntersectionObserver((entries) => {
        if (
          pagination.current.paused ||
          (pagination.current.kind !== undefined && pagination.current.kind !== kind) ||
          automaticAttempts.current.epoch !== epoch ||
          !entries.some((entry) => entry.isIntersecting) ||
          button.disabled ||
          automaticAttempts.current.keys.has(key)
        )
          return;
        automaticAttempts.current.keys.add(key);
        observer.disconnect();
        onAutoContinue(kind, offset);
      });
      observer.observe(button);
      observers.push(observer);
    }
    return () => {
      for (const observer of observers) observer.disconnect();
    };
  }, [
    automaticOffsets,
    automationEpoch,
    busy,
    importing,
    paused,
    onAutoContinue,
    scope,
    layout,
    selectedKind,
  ]);
  const current = account && activityScope(account) === activityScope(scope) ? account : undefined;
  const localPage =
    transient && activityScope(transient) === activityScope(scope) ? transient : undefined;
  const pages = [...(current?.pages ?? [])];
  if (localPage?.status === "ok") {
    const index = pages.findIndex(
      (page) => page.kind === localPage.kind && page.offset === localPage.offset,
    );
    if (index < 0) pages.push(localPage);
    else pages[index] = localPage;
  }
  const displayed = safeActivityRows({ ...scope, pages });
  function selectKind(kind: SafeImportQuery["kind"]) {
    if (kind === selectedKind) return;
    setSelectedKind(kind);
    setExpandedHash(undefined);
  }
  useEffect(() => {
    if (expandedHash && !displayed.some(({ row }) => row.proposal.safeTxHash === expandedHash))
      setExpandedHash(undefined);
  }, [displayed, expandedHash]);
  function backup(page: SafeImportPage) {
    try {
      downloadJson(
        `safu-source-${scope.chainId}-${scope.safe}-${page.kind}-${page.offset}.json`,
        page,
        0,
      );
      setDownloadError(undefined);
      onExportTransient(page);
    } catch {
      setDownloadError("Could not start the source snapshot download. Please try again.");
    }
  }
  return (
    <section
      className={`safe-activity${layout === "transactions" ? " safe-activity-transactions" : ""}`}
      data-testid="safe-activity"
      data-chain-id={scope.chainId}
      data-safe={scope.safe}
      aria-labelledby="safe-activity-heading"
      aria-busy={busy || importing}
    >
      <div className="safe-activity-heading">
        <h2 id="safe-activity-heading">
          {layout === "transactions" ? "Transactions" : "Imported transactions"}
        </h2>
        {(current || localPage) && (
          <button
            className="text-button"
            data-testid="clear-safe-activity"
            disabled={busy}
            onClick={onClear}
          >
            Clear snapshot
          </button>
        )}
      </div>
      <p className="safe-activity-note">
        Recent Safe index pages, kept in this browser. Existing pages are not refreshed
        automatically.
      </p>
      {warning && (
        <p className="message" role="status" data-testid="safe-activity-warning">
          {warning}
        </p>
      )}
      {localPage?.status === "ok" && (
        <p className="safe-activity-note">
          This source page is kept only in this tab. A requested download does not confirm the file
          was saved.
        </p>
      )}
      {downloadError && (
        <p className="message error-message" role="alert">
          {downloadError}
        </p>
      )}
      {layout === "transactions" && (
        <div className="safe-activity-tabs" role="tablist" aria-label="Transaction categories">
          {(["pending", "history"] as const).map((kind) => (
            <button
              key={kind}
              ref={(button) => {
                tabs.current[kind] = button;
              }}
              id={`${tabsId}-${kind}`}
              type="button"
              role="tab"
              data-testid={`activity-tab-${kind}`}
              aria-selected={selectedKind === kind}
              aria-controls={`${tabsId}-panel-${kind}`}
              tabIndex={selectedKind === kind ? 0 : -1}
              onClick={() => selectKind(kind)}
              onKeyDown={(event) => {
                const next =
                  event.key === "Home"
                    ? "pending"
                    : event.key === "End"
                      ? "history"
                      : event.key === "ArrowLeft" || event.key === "ArrowRight"
                        ? kind === "pending"
                          ? "history"
                          : "pending"
                        : undefined;
                if (!next) return;
                event.preventDefault();
                selectKind(next);
                tabs.current[next]?.focus();
              }}
            >
              {kind === "pending" ? "Queue" : "History"}
              <span
                aria-label={`${displayed.filter((item) => item.page.kind === kind).length} retained records`}
              >
                {displayed.filter((item) => item.page.kind === kind).length}
              </span>
            </button>
          ))}
        </div>
      )}
      {(["pending", "history"] as const).map((kind) => {
        const sourcePages = pages
          .filter((page) => page.kind === kind)
          .sort((a, b) => a.offset - b.offset);
        const latest = sourcePages.filter((page) => page.status === "ok").at(-1);
        const lastAttempt = sourcePages.at(-1);
        const failure =
          localPage?.kind === kind && localPage.status !== "ok"
            ? localPage
            : lastAttempt?.status !== "ok"
              ? lastAttempt
              : undefined;
        const rows = displayed.filter((item) => item.page.kind === kind);
        const rejected = sourcePages.reduce((count, page) => count + page.rejected, 0);
        const duplicates = sourcePages.reduce((count, page) => count + page.duplicates, 0);
        const next = failure?.offset ?? latest?.nextOffset ?? (sourcePages.length ? null : 0);
        return (
          <section
            className="safe-activity-category"
            key={kind}
            data-testid={`safe-activity-${kind}`}
            hidden={layout === "transactions" && selectedKind !== kind}
            id={layout === "transactions" ? `${tabsId}-panel-${kind}` : undefined}
            role={layout === "transactions" ? "tabpanel" : undefined}
            aria-labelledby={layout === "transactions" ? `${tabsId}-${kind}` : undefined}
            tabIndex={layout === "transactions" ? 0 : undefined}
          >
            <div className="safe-activity-category-heading">
              <h3>{kind === "pending" ? "Imported proposals" : "Recent multisig history"}</h3>
              <span className="quiet-badge">
                {kind === "pending" ? "Pending when imported" : "Source reports"}
              </span>
            </div>
            {failure && failure.status !== "ok" && (
              <p className="safe-activity-status" role="status">
                {unavailable[failure.status]}
              </p>
            )}
            {!latest && (
              <p className="safe-activity-status">
                {failure ? "This category was not imported." : "Transactions not imported."}
              </p>
            )}
            {latest && (
              <p className="safe-activity-source" data-testid="safe-activity-source">
                Safe Transaction Service · imported{" "}
                <time dateTime={latest.retrievedAt}>
                  {new Date(latest.retrievedAt).toLocaleString()}
                </time>
                . Partial source pages; not a complete account history.
              </p>
            )}
            {rejected > 0 && (
              <p className="safe-activity-status">
                {rejected} invalid source {rejected === 1 ? "record was" : "records were"} omitted.
              </p>
            )}
            {duplicates > 0 && (
              <p className="safe-activity-status">
                {duplicates} duplicate source {duplicates === 1 ? "record was" : "records were"}{" "}
                omitted.
              </p>
            )}
            {latest && rows.length === 0 && (
              <p className="safe-activity-status">
                No {kind === "pending" ? "proposals" : "multisig records"} in the retained source
                pages.
              </p>
            )}
            <ol className="safe-activity-list">
              {rows.map(({ row, page }) => {
                const feedback =
                  reviewFeedback?.chainId === scope.chainId &&
                  reviewFeedback.safe === scope.safe &&
                  reviewFeedback.hash === row.proposal.safeTxHash
                    ? reviewFeedback
                    : undefined;
                const expanded = expandedHash === row.proposal.safeTxHash;
                const detailsId = `activity-calldata-${scope.chainId}-${scope.safe}-${row.proposal.safeTxHash}`;
                const feedbackId = `activity-review-${scope.chainId}-${scope.safe}-${row.proposal.safeTxHash}`;
                return (
                  <li
                    key={row.proposal.safeTxHash}
                    data-testid="safe-activity-row"
                    data-proposal-hash={row.proposal.safeTxHash}
                  >
                    <div className="safe-activity-transaction">
                      <strong className="safe-activity-nonce">
                        Nonce {row.proposal.transaction.nonce}
                      </strong>
                      <span className="safe-activity-value">
                        {row.proposal.transaction.operation === 1
                          ? "Raw value field"
                          : "Native value"}{" "}
                        {currency?.chainId === scope.chainId
                          ? `${formatUnits(BigInt(row.proposal.transaction.value), currency.nativeCurrencyDecimals)} ${currency.nativeCurrencySymbol}`
                          : `${row.proposal.transaction.value} base units`}
                      </span>
                      <span className="safe-activity-kind">
                        {row.proposal.transaction.operation === 1
                          ? "Delegate call"
                          : row.proposal.transaction.data === "0x"
                            ? "Native call"
                            : "Contract call"}
                      </span>
                      <code className="safe-activity-target">{row.proposal.transaction.to}</code>
                      {layout === "transactions" && (
                        <>
                          <span className="safe-activity-candidates">
                            {row.approvalCandidates.length} approval{" "}
                            {row.approvalCandidates.length === 1 ? "candidate" : "candidates"}
                          </span>
                          <span className="safe-activity-reported-status">
                            {kind === "pending"
                              ? "Pending when imported"
                              : row.source.isSuccessful === true
                                ? "Reported success"
                                : row.source.isSuccessful === false
                                  ? "Reported failure"
                                  : "Reported execution"}
                          </span>
                        </>
                      )}
                      <details className="safe-activity-row-details">
                        <summary>Source details</summary>
                        <p>Safe transaction hash</p>
                        <code>{row.proposal.safeTxHash}</code>
                        <p>
                          {row.approvalCandidates.length} compatible approval{" "}
                          {row.approvalCandidates.length === 1 ? "candidate" : "candidates"}; not
                          verified until Review.
                        </p>
                        {(row.invalidApprovals > 0 || row.unsupportedApprovals > 0) && (
                          <p>
                            {row.invalidApprovals} invalid and {row.unsupportedApprovals}{" "}
                            unsupported approval records omitted. They do not count toward approval.
                          </p>
                        )}
                        {kind === "history" && (
                          <>
                            <p>
                              {row.source.isSuccessful === true
                                ? "Source reports success."
                                : row.source.isSuccessful === false
                                  ? "Source reports failure."
                                  : "Source reports execution without an outcome."}{" "}
                              This is not a checked receipt, asset effect or finality proof.
                            </p>
                            {row.source.transactionHash && (
                              <>
                                <p>Reported transaction hash</p>
                                <code>{row.source.transactionHash}</code>
                              </>
                            )}
                            {row.source.blockNumber && (
                              <p>Reported block {row.source.blockNumber}</p>
                            )}
                          </>
                        )}
                      </details>
                      <button
                        type="button"
                        className="text-button safe-activity-details-toggle"
                        data-testid="toggle-activity-details"
                        aria-expanded={expanded}
                        aria-controls={expanded ? detailsId : undefined}
                        aria-label={`${expanded ? "Hide calldata details" : "Calldata details"} for nonce ${row.proposal.transaction.nonce}`}
                        onClick={() =>
                          setExpandedHash(expanded ? undefined : row.proposal.safeTxHash)
                        }
                      >
                        {expanded ? "Hide calldata details" : "Calldata details"}
                      </button>
                    </div>
                    {kind === "pending" && (
                      <div className="safe-activity-review-action">
                        {feedback && (
                          <p
                            id={feedbackId}
                            className={
                              feedback.status === "error"
                                ? "safe-activity-review-error"
                                : "safe-activity-review-pending"
                            }
                            role={feedback.status === "error" ? "alert" : "status"}
                            data-testid={
                              feedback.status === "error"
                                ? "activity-review-error"
                                : "activity-review-pending"
                            }
                          >
                            {feedback.message}
                          </p>
                        )}
                        <button
                          className="button button-light"
                          data-testid="open-imported-proposal"
                          aria-describedby={feedback ? feedbackId : undefined}
                          disabled={busy}
                          onClick={() => onReview(row, page)}
                        >
                          Review
                        </button>
                        {feedback?.status === "pending" && onCancelReview && (
                          <button
                            className="text-button"
                            data-testid="cancel-imported-proposal"
                            onClick={onCancelReview}
                          >
                            Cancel check
                          </button>
                        )}
                      </div>
                    )}
                    {expanded && (
                      <SafeActivityDetails
                        id={detailsId}
                        proposal={row.proposal}
                        currency={currency?.chainId === scope.chainId ? currency : undefined}
                      />
                    )}
                  </li>
                );
              })}
            </ol>
            <div className="safe-activity-page-actions">
              {next !== null && failure?.status !== "unsupported" && (
                <button
                  ref={(button) => {
                    moreButtons.current[kind] = button;
                  }}
                  className="text-button"
                  data-testid={`continue-safe-activity-${kind}`}
                  disabled={busy || importing || paused}
                  onClick={() => onContinue(kind, next)}
                >
                  {latest ? "More" : "Import"}{" "}
                  {kind === "pending" ? "proposals" : "multisig history"}
                </button>
              )}
              {latest?.hasMore && latest.nextOffset === null && (
                <p className="safe-activity-status">
                  More records exist. The {SAFE_IMPORT_LIMITS.pages}-page import limit has been
                  reached.
                </p>
              )}
              {localPage?.kind === kind && localPage.status === "ok" && (
                <button className="text-button" onClick={() => backup(localPage)}>
                  Download source snapshot
                </button>
              )}
            </div>
          </section>
        );
      })}
      <details className="safe-activity-retention">
        <summary>Source, coverage and local storage</summary>
        <p>
          Public proposals and compatible approval records remain in this browser until you clear
          the snapshot or remove the Safe. Browser storage may be cleared independently. Download
          checked proposals and approvals from Review before relying on this copy.
        </p>
        <p>
          Review checks the full proposal and supported signatures locally, then reads fresh Safe
          state. Source dates, execution labels and approval candidates do not establish current
          owners, nonce, quorum, effects or finality. Incoming transfers and module activity are
          outside these multisig pages.
        </p>
        <p>
          A source snapshot download preserves index data for reference; it is not onchain receipt
          evidence or an approval file.
        </p>
      </details>
    </section>
  );
}
