import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import type { ConfiguredChains } from "@safu/core";
import { buildRoute, safeRoute, type AccountRoute } from "../account-routes.js";
import {
  crossSafeInbox,
  INBOX_PAGE_SIZE,
  searchInbox,
  summarizeInboxPage,
} from "../cross-safe-inbox.js";
import type { SafeActivityAccount } from "../safe-activity.js";
import type { SavedSafe } from "../saved-safes.js";
import { sourceDate, sourceDateDetails, submissionAge } from "../activity-dates.js";
import { useActivityDateNow } from "../use-activity-date-now.js";
import { AddressIdentity } from "./AddressIdentity.js";
import { Icon } from "../Icon.js";
import "./CrossSafeInbox.css";

const coverageLabel = {
  missing: "No snapshot",
  partial: "Partial snapshot",
  unavailable: "Import unavailable",
  saved: "Snapshot saved",
};
function ImportedAt({ value, now }: { value: string | undefined; now: number }) {
  const date = sourceDate(value, now);
  if (date.kind === "unknown") return <span>Import date unavailable</span>;
  if (date.kind === "future") return <span title={date.iso}>Future import date</span>;
  return (
    <time dateTime={date.iso} title={`Imported ${sourceDateDetails(date.iso, now)} · ${date.iso}`}>
      Imported {submissionAge(date.iso, now, "compact")}
    </time>
  );
}

export function CrossSafeInbox({
  bookmarks,
  accounts,
  chains,
  unavailable,
  onOpen,
}: {
  bookmarks: readonly SavedSafe[];
  accounts: readonly SafeActivityAccount[];
  chains: ConfiguredChains["chains"];
  unavailable: boolean;
  onOpen(route: AccountRoute): void;
}) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusedRow = useRef<string | undefined>(undefined);
  const projection = useMemo(
    () => (unavailable ? { rows: [], coverage: [] } : crossSafeInbox(bookmarks, accounts)),
    [bookmarks, accounts, unavailable],
  );
  const matching = useMemo(() => searchInbox(projection.rows, query), [projection.rows, query]);
  const pages = Math.max(1, Math.ceil(matching.length / INBOX_PAGE_SIZE));
  const currentPage = Math.min(page, pages - 1);
  const visible = useMemo(
    () => matching.slice(currentPage * INBOX_PAGE_SIZE, (currentPage + 1) * INBOX_PAGE_SIZE),
    [matching, currentPage],
  );
  const summaries = useMemo(() => summarizeInboxPage(visible, chains), [visible, chains]);
  const now = useActivityDateNow(!unavailable, true, "cross-safe-inbox");
  const coverageGaps = (["missing", "partial", "unavailable"] as const).flatMap((status) => {
    const count = projection.coverage.filter((entry) => entry.status === status).length;
    return count ? [`${count} ${status}`] : [];
  });
  useEffect(() => {
    if (focusedRow.current && !visible.some((row) => row.key === focusedRow.current)) {
      if (document.activeElement === document.body) heading.current?.focus();
      focusedRow.current = undefined;
    }
  }, [visible]);
  const open = (event: MouseEvent<HTMLAnchorElement>, route: AccountRoute) => {
    if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onOpen(route);
  };
  const changePage = (next: number) => {
    setPage(next);
    heading.current?.focus();
  };
  return (
    <section
      className="cross-safe-inbox"
      aria-labelledby="inbox-heading"
      data-testid="cross-safe-inbox"
    >
      <div className="inbox-heading">
        <div>
          <p className="eyebrow">ACROSS YOUR SAFES</p>
          <h2 id="inbox-heading" ref={heading} tabIndex={-1}>
            Saved transactions
          </h2>
        </div>
        {!unavailable && (
          <span className="badge badge-numeric inbox-total" data-testid="inbox-total">
            {projection.rows.length} saved
          </span>
        )}
      </div>
      {unavailable ? (
        <p role="status" data-testid="inbox-unavailable">
          Saved snapshots unavailable. Resolve the storage notice before using the inbox.
        </p>
      ) : (
        <>
          <label className="inbox-search">
            <span className="sr-only">
              Search saved transactions by Safe, chain ID, nonce or hash
            </span>
            <input
              type="search"
              value={query}
              maxLength={160}
              placeholder="Search Safe, nonce or hash"
              data-testid="inbox-search"
              onChange={(event) => {
                setQuery(event.target.value);
                setPage(0);
              }}
            />
          </label>
          {visible.length ? (
            <div className="inbox-rows">
              {visible.map((entry, index) => {
                const { bookmark, row, page: source, key, alternatives } = entry;
                const route = safeRoute(
                  bookmark,
                  "transactions",
                  "pending",
                  row.proposal.safeTxHash,
                );
                const result = summaries[index];
                const summary = result?.kind === "analyzed" ? result.summary : undefined;
                const chain = chains.find((item) => item.chainId === bookmark.chainId);
                const displayName = bookmark.name.replace(/\s+/g, " ").trim().toLowerCase();
                const needsAddress = bookmarks.some(
                  (other) =>
                    other.id !== bookmark.id &&
                    other.chainId === bookmark.chainId &&
                    other.name.replace(/\s+/g, " ").trim().toLowerCase() === displayName,
                );
                return (
                  <a
                    className="inbox-row"
                    data-testid="inbox-row"
                    key={key}
                    href={buildRoute(route)}
                    onFocus={() => {
                      focusedRow.current = key;
                    }}
                    onClick={(event) => open(event, route)}
                  >
                    <span className="inbox-account" title={bookmark.safe}>
                      <strong>{bookmark.name}</strong>
                      <span>{chain?.name ?? `Chain ${bookmark.chainId}`}</span>
                      <span className="sr-only">{bookmark.safe}</span>
                      {needsAddress && <code aria-hidden="true">{bookmark.safe}</code>}
                    </span>
                    <span className="inbox-meaning">
                      <span className="inbox-title">
                        <span className="inbox-nonce">#{row.proposal.transaction.nonce}</span>
                        <strong>
                          {summary?.status === "invalid"
                            ? "Invalid stored proposal"
                            : (summary?.title ?? "Stored transaction")}
                        </strong>
                      </span>
                      {(summary?.amount || summary?.target) && (
                        <span className="inbox-call-details">
                          {summary.amount && <span className="inbox-amount">{summary.amount}</span>}
                          {summary.target && (
                            <span title={summary.target}>
                              <AddressIdentity
                                chainId={bookmark.chainId}
                                address={summary.target}
                                compact
                              />
                            </span>
                          )}
                        </span>
                      )}
                      {summary?.secondary && (
                        <small className="inbox-secondary" title={summary.secondary}>
                          {summary.secondaryCompact && summary.counterparty?.role === "target" ? (
                            <>
                              <span aria-hidden="true">{summary.secondaryCompact}</span>
                              <span className="sr-only">{summary.secondary}</span>
                            </>
                          ) : (
                            summary.secondary
                          )}
                        </small>
                      )}
                      {summary?.qualifiers
                        .filter(
                          (qualifier) =>
                            qualifier !== "Calldata interpretation; contract behavior unverified",
                        )
                        .map((qualifier) => (
                          <small key={qualifier}>{qualifier}</small>
                        ))}
                      {result?.kind === "deferred" && (
                        <small data-testid="inbox-deferred">Open to analyze</small>
                      )}
                      {summary?.status === "invalid" && (
                        <small>Open to inspect stored fields</small>
                      )}
                      {alternatives > 1 && (
                        <small className="inbox-conflict">
                          {alternatives} proposals at this nonce
                        </small>
                      )}
                    </span>
                    <span className="inbox-observation">
                      <ImportedAt value={source.retrievedAt} now={now} />
                      <Icon name="arrowRight" size={16} />
                    </span>
                  </a>
                );
              })}
            </div>
          ) : (
            <p className="empty-state inbox-empty" data-testid="inbox-empty">
              {query.trim()
                ? "No saved rows match this search."
                : "No transactions in saved queue snapshots."}
            </p>
          )}
          {pages > 1 && (
            <nav className="inbox-pagination" aria-label="Saved inbox pages">
              <button
                type="button"
                className="text-button"
                disabled={currentPage === 0}
                onClick={() => changePage(currentPage - 1)}
              >
                Previous
              </button>
              <span>
                Page {currentPage + 1} of {pages}
              </span>
              <button
                type="button"
                className="text-button"
                disabled={currentPage === pages - 1}
                onClick={() => changePage(currentPage + 1)}
              >
                Next
              </button>
            </nav>
          )}
          <details className="disclosure inbox-coverage">
            <summary>
              Snapshot coverage ·{" "}
              {coverageGaps.length ? coverageGaps.join(" · ") : "Snapshots saved"}
            </summary>
            <ul>
              {projection.coverage.map(({ bookmark, count, status, retrievedAt }) => {
                const route = safeRoute(bookmark, "transactions");
                return (
                  <li key={bookmark.id}>
                    <a href={buildRoute(route)} onClick={(event) => open(event, route)}>
                      {bookmark.name} ·{" "}
                      {chains.find((chain) => chain.chainId === bookmark.chainId)?.name ??
                        `Chain ${bookmark.chainId}`}
                    </a>
                    <span>
                      {coverageLabel[status]} · {count} pending rows saved
                    </span>
                    {retrievedAt && <ImportedAt value={retrievedAt} now={now} />}
                  </li>
                );
              })}
            </ul>
            <p>
              Only imported queue pages are included. Queue status may have changed since import;
              summaries do not confirm execution. Open a Safe’s queue for import status and
              controls.
            </p>
          </details>
        </>
      )}
    </section>
  );
}
