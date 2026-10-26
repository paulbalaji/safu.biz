import { useEffect, useId, useMemo, useRef, useState, type MouseEvent } from "react";
import { formatUnits } from "viem";
import {
  isSafeCancellationProposal,
  type ConfiguredChains,
  type SafeTokenSnapshot,
  type SafeTokenReference,
  type SafeProposal,
} from "@safu/core";
import {
  SAFE_IMPORT_LIMITS,
  safeImportQuerySchema,
  type SafeImportPage,
  type SafeImportQuery,
  type SafeImportRow,
} from "@safu/core/safe-import";
import {
  activityScope,
  activityPage,
  activityPages,
  pendingActivityWindow,
  ordinaryActivityPages,
  activityObservationKey,
  safeActivityRows,
  isActivePending,
  type ActivityScopeState,
  type SafeActivityAccount,
} from "../safe-activity.js";
import { downloadJson } from "../proposals.js";
import { buildRoute, safeRoute, type TransactionKind } from "../account-routes.js";
import { useActivityEvidence, activityEvidenceKey } from "../use-activity-evidence.js";
import { summarizeTransaction, transactionCounterpartyLabel } from "../transaction-summary.js";
import { useActivityDateNow } from "../use-activity-date-now.js";
import { sourceDate, sourceDateDetails, submissionAge } from "../activity-dates.js";
import { SafeActivityDetails, createActivityExplanationReader } from "./SafeActivityDetails.js";
import { NativeAssetLogo, TokenLogo } from "./AssetLogo.js";
import { AddressIdentity } from "./AddressIdentity.js";
import { TransactionTimeline } from "./TransactionTimeline.js";
import { Icon } from "../Icon.js";
import {
  IncomingTransfersView,
  IncomingTransferRow,
  useIncomingTransfers,
} from "./IncomingTransfers.js";
import { historyFeed, matchesIncomingReference, type HistoryRecord } from "../history-feed.js";
import { incomingRoute } from "../account-routes.js";
import {
  safeTransferActivityReferenceKey,
  type SafeTransferActivityReference,
} from "@safu/core/safe-transfer-activity";
import type { IncomingTransferLoader } from "../incoming-transfers.js";
import { useContacts } from "../contacts-context.js";
import {
  filterHistoryRecords,
  normalizeHistoryFilter,
  type HistoryFilter,
} from "../history-filter.js";
import { createObservedHistoryExport } from "../history-export.js";
import { classifySendAgain, prepareSendAgain } from "../send-again.js";
import "./SafeActivity.css";

const activityClock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });

export interface ActivityReviewFeedback {
  chainId: number;
  safe: SafeImportPage["safe"];
  hash: SafeImportRow["proposal"]["safeTxHash"];
  status: "pending" | "error";
  message: string;
}

interface Props {
  refreshState?: ActivityScopeState | undefined;
  refreshNote?: string | undefined;
  layout?: "embedded" | "transactions";
  active?: boolean | undefined;
  automaticEvidence?: boolean | undefined;
  currentNonce?: string | undefined;
  selectedKind?: TransactionKind | undefined;
  selectedHash?: SafeImportRow["proposal"]["safeTxHash"] | undefined;
  selectedOwner?: SafeImportPage["safe"] | undefined;
  selectedIncoming?: SafeTransferActivityReference | undefined;
  selectedHistoryFilter?: HistoryFilter | undefined;
  onHistoryFilterChange?(filter: HistoryFilter | undefined): void;
  onSelectIncoming?(reference: SafeTransferActivityReference): void;
  tokenSnapshots?: readonly SafeTokenSnapshot[] | undefined;
  pendingTokenReads?: readonly SafeTokenReference[] | undefined;
  onSelectKind?(kind: TransactionKind): void;
  onSelectTransaction?(
    kind: TransactionKind,
    hash?: SafeImportRow["proposal"]["safeTxHash"],
    owner?: SafeImportPage["safe"],
  ): void;
  scope: Pick<SafeImportQuery, "chainId" | "safe">;
  account?: SafeActivityAccount | undefined;
  transient?: readonly SafeImportPage[] | undefined;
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
  onSendAgain?(row: SafeImportRow, page: SafeImportPage): void;
  onReject?(row: SafeImportRow, page: SafeImportPage): void;
  onClear(): void;
  onExportTransient(pages: readonly SafeImportPage[]): void;
  incomingTransfers?: IncomingTransferLoader | undefined;
  incomingTransfersActive?: boolean | undefined;
}
const unavailable = {
  unsupported: "This network has no supported Safe index for transaction import.",
  unavailable: "The source could not return this page. Previously imported records are unchanged.",
  rate_limited: "The source limit was reached. Wait before requesting another page.",
  auth_required: "The source requires API access. Previously imported records are unchanged.",
};

function queuePosition(nonce: string, currentNonce?: string) {
  if (currentNonce === undefined) return;
  if (BigInt(nonce) < BigInt(currentNonce)) return "Older nonce";
  return BigInt(nonce) === BigInt(currentNonce) ? "Next" : "Queued";
}

function approvalGroups(candidates: SafeImportRow["approvalCandidates"]) {
  const groups = new Map<SafeImportPage["safe"], SafeImportRow["approvalCandidates"]>();
  for (const candidate of candidates) {
    const existing = groups.get(candidate.owner);
    if (existing) existing.push(candidate);
    else groups.set(candidate.owner, [candidate]);
  }
  return groups;
}

export function SafeActivity(props: Props) {
  return <ScopedSafeActivity key={activityScope(props.scope)} {...props} />;
}
function ScopedSafeActivity({
  refreshState,
  refreshNote,
  layout = "embedded",
  active = true,
  automaticEvidence = false,
  currentNonce,
  selectedKind: routedKind,
  selectedHash,
  selectedOwner,
  selectedIncoming,
  selectedHistoryFilter,
  onHistoryFilterChange,
  onSelectIncoming,
  tokenSnapshots,
  pendingTokenReads,
  onSelectKind,
  onSelectTransaction,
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
  onSendAgain,
  onReject,
  onClear,
  onExportTransient,
  incomingTransfers,
  incomingTransfersActive = true,
}: Props) {
  const tabsId = useId();
  const hasTabs =
    layout === "transactions" && selectedHash === undefined && selectedIncoming === undefined;
  const [localKind, setSelectedKind] = useState<SafeImportQuery["kind"]>("pending");
  const selectedKind = routedKind ?? localKind;
  const contactBook = useContacts();
  const contacts = contactBook.forChain(scope.chainId);
  const [historyQueryDraft, setHistoryQueryDraft] = useState(selectedHistoryFilter?.query ?? "");
  const [historyFilterOpen, setHistoryFilterOpen] = useState(false);
  const historyFilterTrigger = useRef<HTMLButtonElement>(null);
  const historySearch = useRef<HTMLInputElement>(null);
  const [sourceOpen, setSourceOpen] = useState(false);
  const [historyFilterError, setHistoryFilterError] = useState<string>();
  const [historyExportError, setHistoryExportError] = useState<string>();
  useEffect(() => {
    setHistoryQueryDraft(selectedHistoryFilter?.query ?? "");
    setHistoryFilterError(undefined);
    setHistoryExportError(undefined);
  }, [selectedHistoryFilter]);
  const applyHistoryFilter = (filter: HistoryFilter | undefined) => {
    let normalized: HistoryFilter | undefined;
    try {
      normalized = normalizeHistoryFilter(filter);
    } catch {
      setHistoryFilterError("History search is invalid or too long.");
      return;
    }
    onHistoryFilterChange?.(normalized);
    setHistoryFilterError(undefined);
  };
  const incomingState = useIncomingTransfers({
    scope,
    load: incomingTransfers,
    active:
      layout === "transactions" &&
      active &&
      incomingTransfersActive &&
      selectedKind === "history" &&
      !selectedHash &&
      !busy &&
      !importing &&
      !paused,
  });
  const incomingRows =
    incomingState.kind === "ready" && incomingState.page.status === "ok"
      ? incomingState.page.rows
      : [];
  const incomingKey =
    selectedIncoming &&
    selectedIncoming.chainId === scope.chainId &&
    selectedIncoming.safe === scope.safe
      ? safeTransferActivityReferenceKey(selectedIncoming)
      : undefined;
  const priorIncoming = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!incomingKey && priorIncoming.current) {
      const target = Array.from(
        document.querySelectorAll<HTMLAnchorElement>("[data-incoming-key]"),
      ).find((link) => link.dataset.incomingKey === priorIncoming.current);
      target?.focus();
    }
    priorIncoming.current = selectedIncoming
      ? buildRoute(incomingRoute(selectedIncoming))
      : undefined;
  }, [incomingKey, selectedIncoming]);

  const dateNow = useActivityDateNow(
    active && layout === "transactions",
    selectedKind === "pending" && selectedHash === undefined,
    `${activityScope(scope)}:${selectedKind}:${selectedHash ?? ""}`,
  );
  const tabs = useRef<Partial<Record<SafeImportQuery["kind"], HTMLButtonElement | null>>>({});
  const [downloadError, setDownloadError] = useState<string>();
  const expansionView = JSON.stringify([
    active,
    selectedKind,
    selectedHash,
    incomingKey,
    selectedHistoryFilter?.kind,
    selectedHistoryFilter?.query,
  ]);
  const [expansion, setExpansion] = useState<{
    view: string;
    hashes: ReadonlySet<SafeProposal["safeTxHash"]>;
  }>(() => ({ view: expansionView, hashes: new Set() }));
  const explanationAdmission = useMemo(() => createActivityExplanationReader(), []);
  const explanationReader = useMemo(
    () => ({
      read: (proposal: SafeProposal, signal: AbortSignal) =>
        explanationAdmission.read(proposal, signal, expansionView),
    }),
    [explanationAdmission, expansionView],
  );
  useEffect(
    () => () => explanationAdmission.clear(expansionView),
    [explanationAdmission, expansionView],
  );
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
      selectedHash !== undefined ||
      selectedIncoming !== undefined ||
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
    selectedHash,
    selectedIncoming,
  ]);
  const current = account && activityScope(account) === activityScope(scope) ? account : undefined;
  const localPages = useMemo(() => {
    const pages = transient ?? [];
    return pages.filter((page) => activityScope(page) === activityScope(scope));
  }, [transient, scope.chainId, scope.safe]);
  const localPage = localPages[0];
  const pages = useMemo(() => {
    const retained = activityPages(current);
    for (const local of localPages)
      if (
        local.status === "ok" &&
        !retained.some((page) => activityObservationKey(page) === activityObservationKey(local))
      )
        retained.push(local);
    return retained;
  }, [current, localPages]);
  const displayed = useMemo(() => {
    if (selectedHash) {
      if (selectedKind === "history") {
        const history = safeActivityRows(current, localPages, "history");
        if (history.some(({ row }) => row.proposal.safeTxHash === selectedHash)) return history;
      }
      // Canonical hash URLs omit category and parse as pending. Preserve the latest global
      // observation for that default instead of reopening an older pending copy of History.
      const fallback = safeActivityRows(current, localPages).find(
        ({ row }) => row.proposal.safeTxHash === selectedHash,
      );
      return fallback ? safeActivityRows(current, localPages, fallback.page.kind) : [];
    }
    return [
      ...safeActivityRows(current, localPages).filter(({ page }) => page.kind === "pending"),
      ...safeActivityRows(current, localPages, "history"),
    ];
  }, [current, localPages, selectedKind, selectedHash]);
  const detailKind = selectedHash
    ? (displayed.find(({ row }) => row.proposal.safeTxHash === selectedHash)?.page.kind ??
      selectedKind)
    : selectedKind;
  const pendingWindow = useMemo(
    () => pendingActivityWindow({ accounts: current ? [current] : [] }, scope, localPages),
    [scope.chainId, scope.safe, current, localPages],
  );
  const cancellationNonces = useMemo(
    () =>
      new Set(
        displayed
          .filter(
            ({ row, page }) =>
              isActivePending({ row, page }, currentNonce, pendingWindow) &&
              row.proposal.transaction.data === "0x" &&
              row.proposal.transaction.to === row.proposal.safe &&
              isSafeCancellationProposal(row.proposal),
          )
          .map(({ row }) => row.proposal.transaction.nonce),
      ),
    [displayed, currentNonce, pendingWindow],
  );
  const evidenceProposals = useMemo(() => {
    if (selectedIncoming) return [];
    const rows = displayed.filter(({ row, page }) =>
      selectedHash
        ? row.proposal.safeTxHash === selectedHash && page.kind === detailKind
        : selectedKind === "pending"
          ? isActivePending({ row, page }, currentNonce, pendingWindow)
          : page.kind === selectedKind,
    );
    const records =
      selectedKind === "history" && !selectedHash
        ? historyFeed(rows, [], dateNow).map(({ row }) => row)
        : rows.map(({ row, page }): HistoryRecord => ({ kind: "multisig", row, page }));
    // The same exact filter as the rendered feed: hidden incoming-only/search
    // results must not consume display lookup work. Incoming identities are never proposals.
    return filterHistoryRecords(
      records,
      selectedKind === "history" ? selectedHistoryFilter : undefined,
      contacts,
    )
      .flatMap((record) => (record.kind === "multisig" ? [record.row.proposal] : []))
      .slice(0, 40);
  }, [
    displayed,
    selectedKind,
    detailKind,
    selectedHash,
    currentNonce,
    pendingWindow,
    selectedIncoming,
    selectedHistoryFilter,
    contacts,
    dateNow,
  ]);
  const {
    evidence: functionEvidence,
    status: decodingStatus,
    recover: recoverDecoding,
  } = useActivityEvidence({
    active:
      active &&
      automaticEvidence &&
      layout === "transactions" &&
      !busy &&
      !importing &&
      !paused &&
      evidenceProposals.length > 0,
    scope,
    generation: automationEpoch ?? "initial",
    proposals: evidenceProposals,
  });
  const summaries = useMemo(
    () =>
      new Map(
        (active ? displayed : []).map(({ row }) => [
          row.proposal.safeTxHash,
          summarizeTransaction(row.proposal, {
            ...(currency?.chainId === scope.chainId ? { nativeCurrency: currency } : {}),
            ...(tokenSnapshots ? { tokens: tokenSnapshots } : {}),
            functionEvidence: functionEvidence.get(activityEvidenceKey(row.proposal)),
          }),
        ]),
      ),
    [active, displayed, currency, scope.chainId, tokenSnapshots, functionEvidence],
  );
  useEffect(() => {
    if (!selectedHash || !selectedOwner) return;
    const element = document.getElementById(`approval-${selectedOwner}`);
    element?.focus();
  }, [selectedHash, selectedOwner, pages]);
  function selectKind(kind: SafeImportQuery["kind"]) {
    if (kind === selectedKind) return;
    if (onSelectKind) onSelectKind(kind);
    else setSelectedKind(kind);
    setExpansion({ view: expansionView, hashes: new Set() });
  }
  const expandableHashes = useMemo(
    () =>
      new Set(
        filterHistoryRecords(
          displayed
            .filter(({ page }) => layout !== "transactions" || page.kind === selectedKind)
            .map(({ row, page }): HistoryRecord => ({ kind: "multisig", row, page })),
          selectedKind === "history" ? selectedHistoryFilter : undefined,
          contacts,
        )
          .flatMap((record) => (record.kind === "multisig" ? [record.row.proposal.safeTxHash] : []))
          .slice(0, 2 * SAFE_IMPORT_LIMITS.pages * SAFE_IMPORT_LIMITS.pageSize),
      ),
    [displayed, layout, selectedKind, selectedHistoryFilter, contacts],
  );
  useEffect(() => {
    setExpansion((previous) => {
      const hashes = new Set([...previous.hashes].filter((hash) => expandableHashes.has(hash)));
      return previous.view === expansionView && hashes.size === previous.hashes.size
        ? previous
        : { view: expansionView, hashes: previous.view === expansionView ? hashes : new Set() };
    });
  }, [expandableHashes, expansionView]);
  function backup(page: SafeImportPage) {
    try {
      downloadJson(
        `safu-source-${scope.chainId}-${scope.safe}-${page.kind}-${page.offset}.json`,
        localPages.length > 1 ? localPages : page,
        0,
      );
      setDownloadError(undefined);
      onExportTransient(localPages);
    } catch {
      setDownloadError("Could not start the source snapshot download. Please try again.");
    }
  }
  const historySourcePages = pages
    .filter((page) => page.kind === "history")
    .sort((a, b) => a.offset - b.offset);
  const unfilteredHistoryFeed =
    layout === "transactions" && !selectedHash
      ? historyFeed(
          selectedIncoming ? [] : displayed.filter(({ page }) => page.kind === "history"),
          incomingRows.filter(
            (transfer) =>
              !selectedIncoming ||
              (incomingKey !== undefined &&
                matchesIncomingReference(scope, transfer, selectedIncoming)),
          ),
          dateNow,
        )
      : undefined;
  const matchingHistoryRecords = new Set(
    filterHistoryRecords(
      unfilteredHistoryFeed?.map(({ row }) => row) ?? [],
      !selectedIncoming ? selectedHistoryFilter : undefined,
      contacts,
    ),
  );
  const visibleHistoryFeed = unfilteredHistoryFeed?.filter(({ row }) =>
    matchingHistoryRecords.has(row),
  );
  function exportHistory() {
    try {
      if (!visibleHistoryFeed) throw new Error("History workspace unavailable");
      const snapshot = createObservedHistoryExport({
        scope: { chainId: scope.chainId, safe: scope.safe },
        filter: selectedHistoryFilter,
        browserExportedAt: new Date().toISOString(),
        multisigObservations: historySourcePages.map(
          (page) =>
            current?.entries.find((entry) => entry.page === page) ?? { role: "transient", page },
        ),
        multisigLatestAttempt:
          localPage?.kind === "history" && localPage.status !== "ok" ? localPage : undefined,
        incomingState,
        records: visibleHistoryFeed.map(({ row }) => row),
      });
      downloadJson(`safu-observed-history-${scope.chainId}-${scope.safe}.json`, snapshot, 0);
      setHistoryExportError(undefined);
    } catch {
      setHistoryExportError("Could not download observed History. Try again.");
    }
  }
  const incomingSourceInDisclosure =
    hasTabs &&
    incomingState.kind === "ready" &&
    incomingState.page.status === "ok" &&
    !incomingState.stale &&
    !incomingState.refreshing;
  const incomingSource =
    layout === "transactions" && !selectedHash && (incomingTransfers || selectedIncoming) ? (
      <IncomingTransfersView state={incomingState} scope={scope} currency={currency} hideRows />
    ) : null;
  const sourcePanel = (
    <div
      id={`${tabsId}-source`}
      className="safe-activity-retention"
      data-testid="activity-source-panel"
      role="region"
      aria-labelledby={`${tabsId}-source-toggle`}
      hidden={!sourceOpen}
    >
      <div className="safe-activity-source-content">
        {refreshNote && <p>{refreshNote}</p>}
        {refreshState?.historyDiscovery?.gap && (
          <p>
            {refreshState.historyDiscovery.gap.outcome === "bounded_incomplete"
              ? "History refresh reached its limit."
              : "History refresh stopped early."}{" "}
            The previous successful checkpoint is unchanged; observed source pages do not establish
            complete account history.
          </p>
        )}
        {(["pending", "history"] as const).map((kind) => {
          const check =
            kind === "pending" ? refreshState?.pendingRefresh : refreshState?.historyRefresh;
          return check ? (
            <p key={kind}>
              {kind === "pending" ? "Queue" : "History"} refresh: {check.outcome}. Last check{" "}
              <time dateTime={new Date(check.checkedAt).toISOString()}>
                {new Date(check.checkedAt).toLocaleString()}
              </time>
              . Previous source pages remain available.
            </p>
          ) : null;
        })}
        {selectedKind === "history" && incomingSourceInDisclosure && incomingSource}
        <p>
          Stored imports contain multisig proposals and executions from Safe Transaction Service.
          Incoming transfers are a separate recent source observation and are not retained; module
          activity is not included.
        </p>
        <p>
          Snapshots may be stale or incomplete. Review checks signatures and fresh Safe state before
          signing or execution.
        </p>
        <p>History exports include shown rows and source coverage, not complete account history.</p>
        {displayed.some(
          (item) =>
            item.page.kind === "pending" && !isActivePending(item, currentNonce, pendingWindow),
        ) && (
          <details className="disclosure">
            <summary>Earlier proposal records</summary>
            <p>
              These source records are outside the active Queue. Review rechecks current Safe state.
            </p>
            <ul>
              {displayed
                .filter(
                  (item) =>
                    item.page.kind === "pending" &&
                    !isActivePending(item, currentNonce, pendingWindow),
                )
                .map(({ row }) => (
                  <li key={row.proposal.safeTxHash}>
                    <a
                      className="back-link"
                      aria-label={`Earlier proposal nonce ${row.proposal.transaction.nonce}, ${row.proposal.safeTxHash}`}
                      href={buildRoute(
                        safeRoute(scope, "transactions", "pending", row.proposal.safeTxHash),
                      )}
                    >
                      #{row.proposal.transaction.nonce} · {row.proposal.safeTxHash.slice(0, 10)}…
                      {row.proposal.safeTxHash.slice(-8)}
                    </a>
                  </li>
                ))}
            </ul>
          </details>
        )}
        <details className="disclosure safe-activity-import-records">
          <summary>
            Import records · {pages.filter((page) => page.status === "ok").length} pages
          </summary>
          <ul>
            {pages
              .filter((page) => page.status === "ok")
              .map((page) => (
                <li
                  className="safe-activity-source"
                  data-testid="safe-activity-source"
                  key={activityObservationKey(page)}
                >
                  {page.kind === "pending" ? "Queue" : "History"} · offset {page.offset} ·{" "}
                  {current?.entries.some(
                    (entry) =>
                      entry.page === page &&
                      (entry.role === "retained-history" || entry.role === "retained-pending"),
                  ) && <>retained observation · </>}
                  {current?.entries.some(
                    (entry) => entry.page === page && entry.role === "latest-history-head",
                  ) && <>latest head · separate source window · </>}
                  {current?.entries.some(
                    (entry) => entry.page === page && entry.role === "latest-pending-window",
                  ) && <>latest Queue window · </>}
                  {page.nonceFloor !== undefined && (
                    <>nonce ≥ {page.nonceFloor} · filtered page only · </>
                  )}
                  <time dateTime={page.retrievedAt}>
                    {new Date(page.retrievedAt).toLocaleString()}
                  </time>
                </li>
              ))}
          </ul>
        </details>
        <div className="safe-activity-storage-actions">
          <span>
            Saved in this browser. Export checked transactions from Review to keep a copy.
          </span>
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
      </div>
    </div>
  );
  const queueCount = displayed.filter((item) =>
    isActivePending(item, currentNonce, pendingWindow),
  ).length;
  const queueCountAvailable =
    queueCount > 0 ||
    (pendingWindow.length > 0 && pendingWindow.every((page) => page.status === "ok"));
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
        <h2
          id="safe-activity-heading"
          className={layout === "transactions" ? "sr-only" : undefined}
        >
          {layout === "transactions" ? "Transactions" : "Imported transactions"}
        </h2>
      </div>

      {warning && (
        <p className="message" role="status" data-testid="safe-activity-warning">
          {warning}
        </p>
      )}
      {localPage?.status === "ok" && (
        <p className="safe-activity-note">
          {localPages.length > 1 ? "These source pages are" : "This source page is"} kept only in
          this tab. A requested download does not confirm the file was saved.
        </p>
      )}
      {downloadError && (
        <p className="message error-message" role="alert">
          {downloadError}
        </p>
      )}
      {selectedHash && onSelectTransaction && (
        <a
          className="back-link transaction-back"
          href={buildRoute(safeRoute(scope, "transactions", detailKind))}
          onClick={(event) => {
            if (
              event.button !== 0 ||
              event.metaKey ||
              event.ctrlKey ||
              event.shiftKey ||
              event.altKey
            )
              return;
            event.preventDefault();
            onSelectTransaction(detailKind);
          }}
        >
          ← All transactions
        </a>
      )}
      {selectedHash &&
        !displayed.some(
          (item) => item.row.proposal.safeTxHash === selectedHash && item.page.kind === detailKind,
        ) && (
          <div
            className="transaction-unavailable"
            data-testid="transaction-unavailable"
            role="status"
          >
            <h3>
              {importing ? "Looking for this transaction…" : "Transaction not available here"}
            </h3>
            <p>
              {importing
                ? "Checking the imported pages for this Safe."
                : "This browser has no retained proposal matching this Safe and transaction hash. Import its transaction file, or return to the queue to load more records."}
            </p>
            <code>{selectedHash}</code>
          </div>
        )}
      <div className="safe-activity-toolbar">
        {layout === "transactions" && !selectedHash && !selectedIncoming && (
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
                aria-describedby={
                  kind === "pending" && !queueCountAvailable
                    ? `${tabsId}-queue-count-unavailable`
                    : undefined
                }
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
                {kind === "pending" && queueCountAvailable && (
                  <span aria-label={`${queueCount} active imported proposals`}>{queueCount}</span>
                )}
              </button>
            ))}
          </div>
        )}
        {hasTabs && !queueCountAvailable && (
          <span id={`${tabsId}-queue-count-unavailable`} className="sr-only">
            Queue count is unavailable from the imported snapshots for this Safe.
          </span>
        )}
        {hasTabs && selectedKind === "history" && onHistoryFilterChange && (
          <>
            <button
              type="button"
              className="text-button safe-activity-toolbar-action"
              data-testid="toggle-history-filter"
              ref={historyFilterTrigger}
              aria-expanded={historyFilterOpen}
              aria-controls={`${tabsId}-history-filter`}
              aria-pressed={selectedHistoryFilter !== undefined}
              onClick={() => setHistoryFilterOpen((open) => !open)}
            >
              Filter
            </button>
            <button
              type="button"
              className="text-button safe-activity-toolbar-action"
              data-testid="download-observed-history"
              aria-label="Download observed History"
              onClick={exportHistory}
            >
              Export
            </button>
          </>
        )}
        <button
          type="button"
          id={`${tabsId}-source-toggle`}
          className="text-button safe-activity-source-toggle"
          data-testid="toggle-activity-source"
          aria-expanded={sourceOpen}
          aria-controls={`${tabsId}-source`}
          onClick={() => setSourceOpen((open) => !open)}
        >
          <Icon name="chevronDown" size={14} /> Source
        </button>
      </div>
      {sourcePanel}
      {selectedKind === "history" && refreshState?.historyDiscovery?.gap && (
        <p role="status" data-testid="history-discovery-gap">
          Some recent transactions may be missing.
        </p>
      )}
      {hasTabs && selectedKind === "history" && historyExportError && (
        <p className="inline-error" role="alert" data-testid="history-export-error">
          {historyExportError}
        </p>
      )}
      {(["pending", "history"] as const).map((kind) => {
        const sourcePages = ordinaryActivityPages(current)
          .filter((page) => page.kind === kind)
          .sort((a, b) => a.offset - b.offset);
        const head = activityPage({ accounts: current ? [current] : [] }, scope, kind, localPage);
        const filteredHead = head?.nonceFloor !== undefined ? head : undefined;
        const separateHistoryHead =
          kind === "history" && head && !sourcePages.includes(head) ? head : undefined;
        const latest =
          filteredHead ??
          separateHistoryHead ??
          sourcePages.filter((page) => page.status === "ok").at(-1);
        const lastAttempt = sourcePages.at(-1);
        const failure =
          localPage?.kind === kind && localPage.status !== "ok"
            ? localPage
            : lastAttempt?.status !== "ok"
              ? lastAttempt
              : undefined;
        const orderedRows = displayed
          .filter(
            (item) =>
              item.page.kind === kind &&
              (kind !== "pending" ||
                selectedHash !== undefined ||
                isActivePending(item, currentNonce, pendingWindow)) &&
              (!selectedHash || item.row.proposal.safeTxHash === selectedHash),
          )
          .sort((left, right) =>
            kind === "pending"
              ? BigInt(left.row.proposal.transaction.nonce) <
                BigInt(right.row.proposal.transaction.nonce)
                ? -1
                : BigInt(left.row.proposal.transaction.nonce) >
                    BigInt(right.row.proposal.transaction.nonce)
                  ? 1
                  : left.row.proposal.safeTxHash.localeCompare(right.row.proposal.safeTxHash)
              : 0,
          );
        const unfilteredFeed =
          kind === "history" && unfilteredHistoryFeed
            ? unfilteredHistoryFeed
            : orderedRows.map(({ row, page }) => ({
                row: { kind: "multisig", row, page } satisfies HistoryRecord,
                group: "",
                heading: "",
              }));
        const matchingRecords =
          kind === "history" && unfilteredHistoryFeed
            ? matchingHistoryRecords
            : new Set(
                filterHistoryRecords(
                  unfilteredFeed.map(({ row }) => row),
                  kind === "history" && !selectedIncoming ? selectedHistoryFilter : undefined,
                  contacts,
                ),
              );
        const feed =
          kind === "history" && visibleHistoryFeed
            ? visibleHistoryFeed
            : unfilteredFeed.filter(({ row }) => matchingRecords.has(row));
        const rows = orderedRows;
        const datedRows = feed;
        const observations = pages.filter((page) => page.kind === kind);
        const rejected = observations.reduce((count, page) => count + page.rejected, 0);
        const duplicates = observations.reduce((count, page) => count + page.duplicates, 0);
        const next = filteredHead
          ? 0
          : separateHistoryHead
            ? separateHistoryHead.hasMore
              ? 0
              : null
            : (failure?.offset ?? latest?.nextOffset ?? (sourcePages.length ? null : 0));
        return (
          <section
            className="safe-activity-category"
            key={kind}
            data-testid={`safe-activity-${kind}`}
            hidden={
              layout === "transactions" &&
              (selectedHash ? detailKind !== kind || rows.length === 0 : selectedKind !== kind)
            }
            id={hasTabs ? `${tabsId}-panel-${kind}` : undefined}
            role={hasTabs ? "tabpanel" : undefined}
            aria-labelledby={hasTabs ? `${tabsId}-${kind}` : undefined}
            tabIndex={hasTabs ? 0 : undefined}
          >
            <div
              className={layout === "transactions" ? "sr-only" : "safe-activity-category-heading"}
            >
              <h3>
                {kind === "pending"
                  ? "Imported proposals"
                  : layout === "transactions"
                    ? "Recent History"
                    : "Recent multisig history"}
              </h3>
              {kind === "history" && <span className="quiet-badge">Source reports</span>}
            </div>
            {kind === "history" && !incomingSourceInDisclosure && incomingSource}
            {kind === "history" && selectedIncoming && (
              <>
                <a
                  href={buildRoute(safeRoute(scope, "transactions", "history"))}
                  onClick={(event) => {
                    if (
                      !onSelectTransaction ||
                      event.button !== 0 ||
                      event.metaKey ||
                      event.ctrlKey ||
                      event.shiftKey ||
                      event.altKey
                    )
                      return;
                    event.preventDefault();
                    onSelectTransaction("history");
                  }}
                >
                  ← All History
                </a>
                {feed.length === 0 && (
                  <div
                    className="transaction-unavailable"
                    data-testid="incoming-unavailable"
                    role="status"
                  >
                    <h3>
                      {incomingState.kind === "loading"
                        ? "Looking in the newest incoming page…"
                        : "Incoming transfer not available here"}
                    </h3>
                    <p>
                      {incomingState.kind === "ready" && incomingState.page.status === "ok"
                        ? "This exact transfer is not in the newest observed source page. Older pages are not searched."
                        : "No matching source observation is available yet. Only the newest incoming page is checked when this context is eligible."}
                    </p>
                    <code>{buildRoute(incomingRoute(selectedIncoming))}</code>
                  </div>
                )}
              </>
            )}
            {kind === "history" &&
              selectedKind === "history" &&
              hasTabs &&
              onHistoryFilterChange &&
              historyFilterOpen && (
                <form
                  className="history-filter"
                  id={`${tabsId}-history-filter`}
                  data-testid="history-filter"
                  onKeyDown={(event) => {
                    if (
                      event.key !== "Escape" ||
                      event.defaultPrevented ||
                      event.nativeEvent.isComposing
                    )
                      return;
                    const target = event.target;
                    const trigger = historyFilterTrigger.current;
                    if (
                      document.activeElement !== target ||
                      (target !== historySearch.current &&
                        !(
                          target instanceof HTMLButtonElement && target.form === event.currentTarget
                        )) ||
                      !trigger?.isConnected ||
                      trigger.getAttribute("aria-expanded") !== "true" ||
                      trigger.getAttribute("aria-controls") !== event.currentTarget.id
                    )
                      return;
                    event.preventDefault();
                    event.stopPropagation();
                    setHistoryFilterOpen(false);
                    trigger.focus();
                  }}
                  onSubmit={(event) => {
                    event.preventDefault();
                    applyHistoryFilter({
                      ...(selectedHistoryFilter?.kind ? { kind: selectedHistoryFilter.kind } : {}),
                      query: historyQueryDraft,
                    });
                  }}
                >
                  <div
                    className="history-filter-kind"
                    role="group"
                    aria-label="History record type"
                  >
                    {(
                      [
                        { kind: undefined, label: "All" },
                        { kind: "multisig", label: "Multisig" },
                        { kind: "incoming", label: "Received" },
                      ] as const
                    ).map(({ kind: recordKind, label }) => (
                      <button
                        key={recordKind ?? "all"}
                        type="button"
                        aria-pressed={selectedHistoryFilter?.kind === recordKind}
                        onClick={() => {
                          applyHistoryFilter({
                            ...(recordKind ? { kind: recordKind } : {}),
                            ...(historyQueryDraft ? { query: historyQueryDraft } : {}),
                          });
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <label className="history-filter-search">
                    <span className="sr-only">Search observed History</span>
                    <input
                      type="search"
                      ref={historySearch}
                      value={historyQueryDraft}
                      maxLength={80}
                      placeholder="Search History"
                      onChange={(event) => {
                        setHistoryQueryDraft(event.currentTarget.value);
                        setHistoryFilterError(undefined);
                      }}
                    />
                  </label>
                  <button type="submit" className="button button-light">
                    Filter
                  </button>
                  {selectedHistoryFilter && (
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => {
                        setHistoryQueryDraft("");
                        setHistoryFilterError(undefined);
                        onHistoryFilterChange?.(undefined);
                      }}
                    >
                      Clear
                    </button>
                  )}
                  <p className="history-filter-count" role="status">
                    {selectedHistoryFilter
                      ? `Showing ${feed.length} of ${unfilteredFeed.length} observed records.`
                      : `${unfilteredFeed.length} observed records.`}
                  </p>
                  {historyFilterError && (
                    <p className="inline-error" role="alert" data-testid="history-filter-error">
                      {historyFilterError}
                    </p>
                  )}
                </form>
              )}
            {!selectedIncoming && failure && failure.status !== "ok" && (
              <p className="safe-activity-status" role="status">
                {unavailable[failure.status]}
              </p>
            )}
            {!selectedIncoming && !latest && (
              <p className="safe-activity-status">
                {kind === "history"
                  ? "Multisig history not imported."
                  : failure
                    ? "This category was not imported."
                    : "Transactions not imported."}
              </p>
            )}
            {!selectedIncoming && rejected > 0 && (
              <p className="safe-activity-status">
                {rejected} invalid source {rejected === 1 ? "record was" : "records were"} omitted.
              </p>
            )}
            {!selectedIncoming && duplicates > 0 && (
              <p className="safe-activity-status">
                {duplicates} duplicate source {duplicates === 1 ? "record was" : "records were"}{" "}
                omitted.
              </p>
            )}
            {!selectedIncoming && latest && rows.length === 0 && (
              <p className="safe-activity-status">
                {kind === "pending"
                  ? "No proposals in the active Queue."
                  : "No multisig records in the retained source pages."}
              </p>
            )}
            {layout === "transactions" && feed.length > 0 && !selectedHash && (
              <p className="safe-activity-date-note sr-only">Source dates · local time</p>
            )}
            {kind === "history" && hasTabs && selectedHistoryFilter && feed.length === 0 && (
              <p className="safe-activity-status">No observed records match this exact filter.</p>
            )}
            <ol className="safe-activity-list">
              {feed.flatMap(({ row: record, group: dateGroup, heading }, rowIndex) => {
                if (record.kind === "incoming") {
                  const transfer = record.transfer;
                  const element = (
                    <IncomingTransferRow
                      key={`incoming:${transfer.transactionHash}:${transfer.identity.kind}:${transfer.identity.kind === "log" ? transfer.identity.logIndex : transfer.identity.traceAddress.join(",")}`}
                      row={transfer}
                      scope={scope}
                      currency={currency}
                      layout={layout}
                      selected={selectedIncoming !== undefined}
                      onSelect={(reference, event) => {
                        if (
                          !onSelectIncoming ||
                          event.button !== 0 ||
                          event.metaKey ||
                          event.ctrlKey ||
                          event.shiftKey ||
                          event.altKey
                        )
                          return;
                        event.preventDefault();
                        onSelectIncoming(reference);
                      }}
                    />
                  );
                  return heading && dateGroup !== datedRows[rowIndex - 1]?.group
                    ? [
                        <li
                          key={`date-${dateGroup}`}
                          className="safe-activity-date-divider"
                          role="presentation"
                        >
                          <h3>{heading}</h3>
                        </li>,
                        element,
                      ]
                    : [element];
                }
                const { row, page } = record;
                const feedback =
                  reviewFeedback?.chainId === scope.chainId &&
                  reviewFeedback.safe === scope.safe &&
                  reviewFeedback.hash === row.proposal.safeTxHash
                    ? reviewFeedback
                    : undefined;
                const expanded =
                  active &&
                  (selectedHash === row.proposal.safeTxHash ||
                    (expansion.view === expansionView &&
                      expandableHashes.has(row.proposal.safeTxHash) &&
                      expansion.hashes.has(row.proposal.safeTxHash)));

                const summary = summaries.get(row.proposal.safeTxHash);
                const counterparty =
                  layout === "transactions" && summary?.counterparty?.role !== "target"
                    ? summary?.counterparty
                    : undefined;
                const counterpartyContact = counterparty
                  ? contactBook.resolve(scope.chainId, counterparty.address)
                  : undefined;
                const tokenAmountPending =
                  active &&
                  summary?.amount?.endsWith(" token base units") === true &&
                  pendingTokenReads?.some(
                    (entry) =>
                      entry.chainId === scope.chainId &&
                      entry.safe === scope.safe &&
                      entry.token === row.proposal.transaction.to,
                  ) === true;
                const amountLabel = summary?.amount?.endsWith(" token base units")
                  ? tokenAmountPending
                    ? "Loading amount…"
                    : "Token amount unavailable"
                  : (summary?.amount ??
                    (row.proposal.transaction.value === "0"
                      ? undefined
                      : currency?.chainId === scope.chainId
                        ? `${formatUnits(BigInt(row.proposal.transaction.value), currency.nativeCurrencyDecimals)} ${currency.nativeCurrencySymbol}`
                        : `${row.proposal.transaction.value} base units`));
                const callSignature =
                  summary?.status === "candidate" &&
                  summary.secondary?.startsWith(`${summary.title}(`)
                    ? summary.secondary
                    : undefined;
                const sendAgainCandidate = expanded ? classifySendAgain(row.proposal) : undefined;
                const approvals = expanded ? approvalGroups(row.approvalCandidates) : undefined;
                const sendAgain =
                  sendAgainCandidate &&
                  kind === "history" &&
                  row.source.isExecuted &&
                  row.source.isSuccessful === true &&
                  onSendAgain &&
                  currency?.chainId === scope.chainId
                    ? prepareSendAgain(sendAgainCandidate, currency, tokenSnapshots ?? [])
                    : undefined;
                const detailsId = `activity-calldata-${scope.chainId}-${scope.safe}-${row.proposal.safeTxHash}`;
                const feedbackId = `activity-review-${scope.chainId}-${scope.safe}-${row.proposal.safeTxHash}`;
                const toggleDetails = (event: MouseEvent<HTMLAnchorElement>) => {
                  if (
                    event.button !== 0 ||
                    event.metaKey ||
                    event.ctrlKey ||
                    event.shiftKey ||
                    event.altKey
                  )
                    return;
                  event.preventDefault();
                  if (selectedHash && onSelectTransaction) {
                    setExpansion({ view: expansionView, hashes: new Set() });
                    onSelectTransaction(kind);
                  } else
                    setExpansion((previous) => {
                      const hashes = new Set(
                        previous.view === expansionView ? previous.hashes : [],
                      );
                      if (hashes.has(row.proposal.safeTxHash))
                        hashes.delete(row.proposal.safeTxHash);
                      else if (expandableHashes.has(row.proposal.safeTxHash))
                        hashes.add(row.proposal.safeTxHash);
                      return { view: expansionView, hashes };
                    });
                };
                const detailsHref = buildRoute(
                  safeRoute(
                    scope,
                    "transactions",
                    kind,
                    selectedHash ? undefined : row.proposal.safeTxHash,
                  ),
                );
                const group = datedRows[rowIndex];
                const sourceTime = sourceDate(
                  kind === "history" ? row.source.executionDate : row.source.submissionDate,
                  dateNow,
                );
                const cleanCandidates =
                  row.approvalCandidates.length === 0 &&
                  row.invalidApprovals + row.unsupportedApprovals === 0;
                const reviewAction = kind === "pending" && (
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
                );
                const auditActions = expanded ? (
                  <>
                    <p
                      className="transaction-candidate-note"
                      title="Source-reported activity. Signatures and execution are unverified here."
                    >
                      Source-reported · unverified
                    </p>
                    <div
                      className="safe-activity-row-actions"
                      role="group"
                      aria-label="Transaction actions"
                    >
                      {reviewAction}
                      {sendAgain && (
                        <button
                          type="button"
                          className="button button-light"
                          data-testid="send-again"
                          disabled={busy}
                          onClick={() => onSendAgain?.(row, page)}
                        >
                          Send again
                        </button>
                      )}
                      {kind === "pending" &&
                        onReject &&
                        !row.source.isExecuted &&
                        currentNonce !== undefined &&
                        BigInt(row.proposal.transaction.nonce) >= BigInt(currentNonce) &&
                        !cancellationNonces.has(row.proposal.transaction.nonce) && (
                          <button
                            type="button"
                            className="button button-light"
                            data-testid="prepare-rejection"
                            aria-label={`Prepare on-chain rejection for #${row.proposal.transaction.nonce}`}
                            disabled={busy}
                            onClick={() => onReject(row, page)}
                          >
                            Reject on-chain
                          </button>
                        )}
                    </div>
                  </>
                ) : null;
                const element = (
                  <li
                    key={row.proposal.safeTxHash}
                    data-testid="safe-activity-row"
                    data-proposal-hash={row.proposal.safeTxHash}
                    data-expanded={expanded}
                    data-kind={kind}
                  >
                    <div className="safe-activity-transaction">
                      <a
                        className="safe-activity-nonce tx-row-nonce"
                        href={buildRoute(
                          safeRoute(scope, "transactions", kind, row.proposal.safeTxHash),
                        )}
                        onClick={(event) => {
                          if (
                            !onSelectTransaction ||
                            event.button !== 0 ||
                            event.metaKey ||
                            event.ctrlKey ||
                            event.shiftKey ||
                            event.altKey
                          )
                            return;
                          event.preventDefault();
                          onSelectTransaction(kind, row.proposal.safeTxHash);
                        }}
                      >
                        <span>#{row.proposal.transaction.nonce}</span>
                        {kind === "pending" && currentNonce !== undefined && (
                          <small
                            title={`Compared with observed Safe nonce ${currentNonce}; Review checks fresh state.`}
                            data-testid="activity-nonce-position"
                          >
                            {queuePosition(row.proposal.transaction.nonce, currentNonce)}
                          </small>
                        )}
                      </a>
                      <a
                        className="safe-activity-summary-toggle"
                        data-has-amount={Boolean(amountLabel)}
                        data-transfer={Boolean(
                          amountLabel &&
                          (!summary?.amount?.endsWith(" token base units") || tokenAmountPending) &&
                          counterparty?.role === "recipient" &&
                          (summary?.assetIdentity?.kind === "token"
                            ? row.proposal.transaction.value === "0"
                            : summary?.assetIdentity?.kind === "native" &&
                              counterparty.basis === "transaction" &&
                              currency?.chainId === scope.chainId),
                        )}
                        href={detailsHref}
                        aria-expanded={expanded}
                        aria-controls={expanded ? detailsId : undefined}
                        aria-label={`${expanded ? "Hide" : "Show"} transaction #${row.proposal.transaction.nonce} details`}
                        onClick={toggleDetails}
                        data-testid="toggle-activity-summary"
                        aria-describedby={
                          [
                            (summary?.secondaryCompact &&
                              (layout === "transactions" ||
                                summary.counterparty?.role === "target")) ||
                            counterparty
                              ? `${detailsId}-summary`
                              : undefined,
                            layout === "transactions" && kind === "pending"
                              ? `${detailsId}-approvals`
                              : undefined,
                            layout === "transactions" && sourceTime.kind === "unknown"
                              ? `${detailsId}-source-date`
                              : undefined,
                          ]
                            .filter(Boolean)
                            .join(" ") || undefined
                        }
                      >
                        <span
                          className="safe-activity-value tx-row-amount"
                          aria-busy={tokenAmountPending || undefined}
                          data-testid={
                            tokenAmountPending ? "activity-token-amount-pending" : undefined
                          }
                          title={
                            (callSignature && !amountLabel
                              ? `${callSignature} · Native value: `
                              : summary?.amount
                                ? `${summary.amount} · Native value: `
                                : "") +
                            (currency?.chainId === scope.chainId
                              ? `${formatUnits(BigInt(row.proposal.transaction.value), currency.nativeCurrencyDecimals)} ${currency.nativeCurrencySymbol} · ${row.proposal.transaction.value} base units`
                              : `${row.proposal.transaction.value} base units`)
                          }
                        >
                          {amountLabel && summary?.assetIdentity?.kind === "native" ? (
                            <NativeAssetLogo chainId={summary.assetIdentity.chainId} />
                          ) : amountLabel && summary?.assetIdentity?.kind === "token" ? (
                            <TokenLogo
                              chainId={summary.assetIdentity.chainId}
                              token={summary.assetIdentity.token}
                            />
                          ) : null}
                          <span>
                            {amountLabel ?? (layout === "transactions" ? undefined : callSignature)}
                          </span>
                        </span>
                        <span className="safe-activity-kind tx-row-title">
                          {layout === "transactions" && (
                            <Icon
                              name={
                                summary?.counterparty?.role === "recipient"
                                  ? "arrowUpRight"
                                  : "code"
                              }
                            />
                          )}
                          {summary?.title ?? "Transaction"}
                        </span>
                        <span
                          className="safe-activity-target"
                          title={
                            counterparty
                              ? `${transactionCounterpartyLabel(counterparty)}: ${counterparty.address}${summary?.secondary ? ` · ${summary.secondary}` : ""}`
                              : callSignature
                                ? row.proposal.transaction.to
                                : (summary?.secondary ?? row.proposal.transaction.to)
                          }
                        >
                          {counterparty ? (
                            <>
                              <span className="safe-activity-counterparty" aria-hidden="true">
                                {counterparty.role === "recipient"
                                  ? "To"
                                  : transactionCounterpartyLabel(counterparty)}{" "}
                                <AddressIdentity
                                  chainId={scope.chainId}
                                  address={counterparty.address}
                                  compact
                                />
                                {summary?.secondaryCompact && <> · {summary.secondaryCompact}</>}
                              </span>
                              <span className="sr-only" id={`${detailsId}-summary`}>
                                {transactionCounterpartyLabel(counterparty)}: {counterparty.address}
                                {counterpartyContact &&
                                  ` · Saved contact: ${counterpartyContact.name}`}
                                {summary?.secondary && ` · ${summary.secondary}`}
                              </span>
                            </>
                          ) : callSignature ? (
                            <>
                              {layout === "transactions" && (
                                <span className="safe-activity-call-signature sr-only">
                                  {callSignature}
                                </span>
                              )}
                              <span>
                                Target{" "}
                                <AddressIdentity
                                  chainId={scope.chainId}
                                  address={row.proposal.transaction.to}
                                  compact
                                />
                              </span>
                            </>
                          ) : summary?.secondaryFields && layout === "transactions" ? (
                            <>
                              <span className="safe-activity-secondary-fields" aria-hidden="true">
                                {summary.secondaryFields.map((field) => (
                                  <span className="safe-activity-secondary-field" key={field.label}>
                                    <span>{field.label}:</span>{" "}
                                    {"address" in field ? (
                                      <AddressIdentity
                                        chainId={scope.chainId}
                                        address={field.address}
                                        compact
                                      />
                                    ) : (
                                      <span>{field.value}</span>
                                    )}
                                  </span>
                                ))}
                              </span>
                              <span className="sr-only" id={`${detailsId}-summary`}>
                                {summary.secondary}
                                {summary.secondaryFields.map((field) => {
                                  const contact =
                                    "address" in field
                                      ? contactBook.resolve(scope.chainId, field.address)
                                      : undefined;
                                  return contact
                                    ? ` · ${field.label} saved contact: ${contact.name}`
                                    : undefined;
                                })}
                              </span>
                            </>
                          ) : summary?.secondaryCompact &&
                            (layout === "transactions" ||
                              summary.counterparty?.role === "target") ? (
                            <>
                              <span aria-hidden="true">{summary.secondaryCompact}</span>
                              <span className="sr-only" id={`${detailsId}-summary`}>
                                {summary.secondary}
                              </span>
                            </>
                          ) : (
                            (summary?.secondary ??
                            `${row.proposal.transaction.to.slice(0, 6)}…${row.proposal.transaction.to.slice(-4)}`)
                          )}
                        </span>
                        {layout === "transactions" && (
                          <>
                            {kind === "pending" && (
                              <>
                                <span
                                  className="safe-activity-candidates quiet-badge badge-numeric"
                                  aria-hidden={cleanCandidates || undefined}
                                  aria-label={`${row.approvalCandidates.length} approval ${row.approvalCandidates.length === 1 ? "candidate" : "candidates"}, imported and not verified until Review`}
                                  data-empty={cleanCandidates}
                                  data-omitted={row.invalidApprovals + row.unsupportedApprovals > 0}
                                  title={`${row.examinedApprovals} source approvals examined; ${row.invalidApprovals} invalid, ${row.unsupportedApprovals} unsupported. Imported ${page.retrievedAt}. Signatures, current owners and quorum are checked in Review.`}
                                >
                                  <Icon name="import" size={12} />
                                  <span>{row.approvalCandidates.length}</span>
                                </span>
                                <span className="sr-only" id={`${detailsId}-approvals`}>
                                  {row.approvalCandidates.length} imported approval candidates; not
                                  verified until Review. {row.invalidApprovals} invalid and{" "}
                                  {row.unsupportedApprovals} unsupported source records omitted.
                                </span>
                              </>
                            )}
                            <span
                              className="safe-activity-row-meta"
                              data-date-kind={sourceTime.kind}
                            >
                              <span className="safe-activity-time tx-row-meta">
                                {sourceTime.kind === "unknown" ? (
                                  <>
                                    <span aria-hidden="true">—</span>
                                    <span className="sr-only" id={`${detailsId}-source-date`}>
                                      Source-reported{" "}
                                      {kind === "pending" ? "submission" : "execution"} date
                                      unavailable.
                                    </span>
                                  </>
                                ) : (
                                  <time
                                    className="safe-activity-age"
                                    dateTime={sourceTime.iso}
                                    title={`Source-reported ${kind === "pending" ? "submission" : "execution"}: ${sourceDateDetails(sourceTime.iso, dateNow)} · ${sourceTime.iso}`}
                                    aria-label={`Source-reported ${kind === "pending" ? "submission" : "execution"} time: ${sourceTime.iso}`}
                                  >
                                    {sourceTime.kind === "future"
                                      ? "Future source date"
                                      : kind === "pending"
                                        ? submissionAge(sourceTime.iso, dateNow, "compact")
                                        : activityClock.format(sourceTime.milliseconds)}
                                  </time>
                                )}
                              </span>
                              {kind === "history" && (
                                <span
                                  className="safe-activity-reported-status"
                                  data-outcome={
                                    row.source.isSuccessful === true
                                      ? "success"
                                      : row.source.isSuccessful === false
                                        ? "failure"
                                        : "unknown"
                                  }
                                  title="Source-reported outcome; not a checked receipt."
                                >
                                  {row.source.isSuccessful === true
                                    ? "Reported success"
                                    : row.source.isSuccessful === false
                                      ? "Reported failure"
                                      : "Reported execution"}
                                </span>
                              )}
                            </span>
                          </>
                        )}
                      </a>
                    </div>
                    {!expanded && reviewAction}
                    <a
                      className="text-button safe-activity-details-toggle"
                      href={detailsHref}
                      data-testid="toggle-activity-details"
                      aria-expanded={expanded}
                      aria-controls={expanded ? detailsId : undefined}
                      aria-label={`${expanded ? "Hide calldata details" : "Calldata details"} for nonce ${row.proposal.transaction.nonce}`}
                      onClick={toggleDetails}
                    >
                      <span className="sr-only">{expanded ? "Close details" : "Details"}</span>
                      <Icon name="chevronDown" size={18} />
                    </a>
                    {expanded && (
                      <div className="safe-activity-expanded">
                        <SafeActivityDetails
                          id={detailsId}
                          proposal={row.proposal}
                          explanationReader={explanationReader}
                          functionEvidence={functionEvidence.get(activityEvidenceKey(row.proposal))}
                          decodingStatus={decodingStatus.get(activityEvidenceKey(row.proposal))}
                          onRecoverDecoding={() =>
                            recoverDecoding(activityEvidenceKey(row.proposal))
                          }
                          currency={currency?.chainId === scope.chainId ? currency : undefined}
                          tokenSnapshots={tokenSnapshots}
                          audit={
                            <section className="transaction-approval-candidates">
                              {auditActions}
                              <TransactionTimeline
                                input={{
                                  proposal: row.proposal,
                                  source: {
                                    chainId: row.proposal.chainId,
                                    safe: row.proposal.safe,
                                    hash: row.proposal.safeTxHash,
                                    source: row.source,
                                    candidates: row.approvalCandidates,
                                  },
                                  now: dateNow,
                                }}
                              />
                              {row.approvalCandidates.length > 0 && (
                                <details
                                  className="disclosure transaction-candidate-details"
                                  open={selectedOwner !== undefined || undefined}
                                >
                                  <summary>
                                    Imported signatures
                                    <span className="disclosure-meta">
                                      <span className="badge">{approvals?.size} unverified</span>
                                    </span>
                                  </summary>
                                  <p className="transaction-candidate-note">
                                    Imported signature candidates. Verification happens in Review.
                                  </p>
                                  {[...(approvals ?? [])].map(([owner, candidates]) => (
                                    <details
                                      className="disclosure"
                                      id={
                                        selectedHash
                                          ? `approval-${owner}`
                                          : `${detailsId}-approval-${owner}`
                                      }
                                      tabIndex={-1}
                                      key={owner}
                                      open={selectedOwner === owner}
                                      data-testid="activity-approval"
                                    >
                                      <summary>
                                        <a
                                          href={buildRoute(
                                            safeRoute(
                                              scope,
                                              "transactions",
                                              kind,
                                              row.proposal.safeTxHash,
                                              owner,
                                            ),
                                          )}
                                          onClick={(event) => {
                                            if (
                                              !onSelectTransaction ||
                                              event.button !== 0 ||
                                              event.metaKey ||
                                              event.ctrlKey ||
                                              event.shiftKey ||
                                              event.altKey
                                            )
                                              return;
                                            event.preventDefault();
                                            onSelectTransaction(
                                              kind,
                                              row.proposal.safeTxHash,
                                              owner,
                                            );
                                          }}
                                        >
                                          <span className="mono-value" title={owner}>
                                            {owner.slice(0, 8)}…{owner.slice(-6)}
                                          </span>
                                        </a>
                                        {candidates.length > 1 && (
                                          <span> · {candidates.length} candidates</span>
                                        )}
                                      </summary>
                                      <code>{owner}</code>
                                      {candidates.map((candidate, index) => (
                                        <code key={index}>{candidate.signature}</code>
                                      ))}
                                    </details>
                                  ))}
                                </details>
                              )}
                            </section>
                          }
                        />
                        {expanded &&
                          selectedOwner &&
                          !row.approvalCandidates.some(
                            (entry) => entry.owner === selectedOwner,
                          ) && <p role="status">No retained approval candidate for this owner.</p>}
                      </div>
                    )}
                    <details className="disclosure safe-activity-row-details" hidden={!expanded}>
                      <summary>Source details</summary>
                      {kind === "pending" && (
                        <p>Pending when imported. This snapshot may be stale or incomplete.</p>
                      )}
                      {summary?.qualifiers.map((qualifier, index) => (
                        <p key={index}>{qualifier}</p>
                      ))}
                      <p>
                        Signed target <code>{row.proposal.transaction.to}</code>
                      </p>
                      <p>Safe transaction hash</p>
                      <code>{row.proposal.safeTxHash}</code>
                      {(["submissionDate", "executionDate"] as const).map((field) => {
                        const date = sourceDate(row.source[field], dateNow);
                        if (date.kind === "unknown") return null;
                        return (
                          <p key={field}>
                            Source-reported{" "}
                            {field === "submissionDate" ? "submission" : "execution"}:{" "}
                            <time dateTime={date.iso}>{sourceDateDetails(date.iso, dateNow)}</time>
                            <code>{date.iso}</code>
                          </p>
                        );
                      })}
                      <p>
                        {row.approvalCandidates.length} compatible approval{" "}
                        {row.approvalCandidates.length === 1 ? "candidate" : "candidates"}; not
                        verified until Review.
                      </p>
                      {(row.invalidApprovals > 0 || row.unsupportedApprovals > 0) && (
                        <p>
                          {row.invalidApprovals} invalid and {row.unsupportedApprovals} unsupported
                          approval records omitted. They do not count toward approval.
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
                          {row.source.blockNumber && <p>Reported block {row.source.blockNumber}</p>}
                        </>
                      )}
                    </details>
                  </li>
                );
                const position = queuePosition(row.proposal.transaction.nonce, currentNonce);
                const previous = feed[rowIndex - 1]?.row;
                const previousPosition =
                  previous?.kind === "multisig"
                    ? queuePosition(previous.row.proposal.transaction.nonce, currentNonce)
                    : undefined;
                if (
                  layout === "transactions" &&
                  kind === "pending" &&
                  !selectedHash &&
                  position &&
                  position !== previousPosition
                )
                  return [
                    <li
                      key={`queue-${row.proposal.transaction.nonce}`}
                      className="safe-activity-queue-divider"
                      role="presentation"
                    >
                      <h3
                        title={`Compared with observed Safe nonce ${currentNonce}; Review checks fresh state.`}
                      >
                        {position}
                      </h3>
                    </li>,
                    element,
                  ];
                return group?.heading && group.group !== datedRows[rowIndex - 1]?.group
                  ? [
                      <li
                        key={`date-${group.group}`}
                        className="safe-activity-date-divider"
                        role="presentation"
                      >
                        <h3>{group.heading}</h3>
                      </li>,
                      element,
                    ]
                  : [element];
              })}
            </ol>
            <div className="safe-activity-page-actions">
              {!selectedHash &&
                !selectedIncoming &&
                next !== null &&
                failure?.status !== "unsupported" && (
                  <button
                    ref={(button) => {
                      moreButtons.current[kind] = button;
                    }}
                    className="text-button"
                    data-testid={`continue-safe-activity-${kind}`}
                    disabled={busy || importing || paused}
                    onClick={() => onContinue(kind, next)}
                  >
                    {filteredHead || separateHistoryHead ? "Import" : latest ? "More" : "Import"}{" "}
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
    </section>
  );
}
