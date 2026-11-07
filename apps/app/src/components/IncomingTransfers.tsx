import { useEffect, useRef, useState, type MouseEvent } from "react";
import { formatUnits } from "viem";
import {
  safeTransferActivityReferenceSchema,
  type SafeTransferActivityReference,
  type SafeTransferActivityPage,
  type SafeTransferActivityQuery,
  type SafeTransferActivityRow,
} from "@safu/core/safe-transfer-activity";
import { buildRoute, incomingRoute } from "../account-routes.js";
import { assetBalanceLabel } from "../asset-format.js";
import { IncomingTransferController, type IncomingTransferLoader } from "../incoming-transfers.js";
import { Icon } from "../Icon.js";
import { AddressIdentity } from "./AddressIdentity.js";
import { selectTextAfterFocus } from "../text-selection.js";
import { NativeAssetLogo, TokenLogo } from "./AssetLogo.js";
import { watchVisibleActivity } from "../visible-queue-refresh.js";
import "./IncomingTransfers.css";

interface NativeCurrency {
  chainId: number;
  nativeCurrencySymbol: string;
  nativeCurrencyDecimals: number;
}

export interface IncomingTransfersProps {
  scope: SafeTransferActivityQuery;
  active: boolean;
  load: IncomingTransferLoader;
  currency?: NativeCurrency | undefined;
  transactionUrl?(transactionHash: string): string | undefined;
}

export type IncomingTransferViewState =
  | { kind: "idle" | "loading" | "error" }
  | { kind: "ready"; page: SafeTransferActivityPage; stale: boolean; refreshing: boolean };

const sourceStatus = {
  unsupported: "Incoming transfers are not available on this network.",
  unavailable: "The incoming-transfer source is unavailable. Existing History is unchanged.",
  rate_limited: "The incoming-transfer source limit was reached. Try History again later.",
  auth_required: "The incoming-transfer source requires API access.",
} as const;

function transferKey(row: SafeTransferActivityRow) {
  return `${row.transactionHash}:${row.identity.kind}:${
    row.identity.kind === "log" ? row.identity.logIndex : row.identity.traceAddress.join(",")
  }`;
}

function displayAmount(row: SafeTransferActivityRow, currency?: NativeCurrency) {
  if (row.type === "native") {
    if (!currency) return "Unknown units";
    return `${assetBalanceLabel(row.value, currency.nativeCurrencyDecimals)} ${currency.nativeCurrencySymbol}`;
  }
  const decimals = row.token.metadata?.decimals;
  if (decimals === null || decimals === undefined) return "Unknown units";
  const label = row.token.metadata?.symbol ?? row.token.metadata?.name ?? "ERC-20";
  return `${assetBalanceLabel(row.value, decimals)} ${label}`;
}

function exactAmount(row: SafeTransferActivityRow, currency?: NativeCurrency) {
  const decimals =
    row.type === "native" ? currency?.nativeCurrencyDecimals : row.token.metadata?.decimals;
  const label =
    row.type === "native"
      ? currency?.nativeCurrencySymbol
      : (row.token.metadata?.symbol ?? row.token.metadata?.name ?? "ERC-20");
  return decimals === null || decimals === undefined || label === undefined
    ? undefined
    : `${formatUnits(BigInt(row.value), decimals)} ${label}`;
}

function safeTransactionUrl(
  builder: IncomingTransfersProps["transactionUrl"],
  transactionHash: string,
) {
  try {
    const parsed = builder ? URL.parse(builder(transactionHash) ?? "") : null;
    return parsed?.protocol === "https:" &&
      !parsed.username &&
      !parsed.password &&
      parsed.href.toLowerCase().includes(transactionHash.toLowerCase())
      ? parsed.href
      : undefined;
  } catch {
    return;
  }
}

function sourceTime(date: string, compact = false) {
  return new Intl.DateTimeFormat(compact ? undefined : "en-GB", {
    ...(compact ? {} : ({ day: "numeric", month: "short" } as const)),
    hour: "2-digit",
    minute: "2-digit",
  }).format(Date.parse(date));
}

export function IncomingTransferRow({
  row,
  scope,
  currency,
  transactionUrl,
  selected = false,
  layout = "embedded",
  onSelect,
}: {
  row: SafeTransferActivityRow;
  scope: SafeTransferActivityQuery;
  currency?: NativeCurrency | undefined;
  transactionUrl?: IncomingTransfersProps["transactionUrl"];
  selected?: boolean;
  layout?: "embedded" | "transactions";
  onSelect?(reference: SafeTransferActivityReference, event: MouseEvent<HTMLAnchorElement>): void;
}) {
  const reference = safeTransferActivityReferenceSchema.safeParse({
    chainId: scope.chainId,
    safe: scope.safe,
    transactionHash: row.transactionHash,
    identity: row.identity,
  });
  const details = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (selected) details.current?.querySelector<HTMLElement>(":scope > summary")?.focus();
  }, [selected]);
  const selectedCurrency = currency?.chainId === scope.chainId ? currency : undefined;
  const amount = displayAmount(row, selectedCurrency);
  const exact = exactAmount(row, selectedCurrency);
  const amountContent = (
    <>
      {row.type === "native" ? (
        selectedCurrency && <NativeAssetLogo chainId={scope.chainId} />
      ) : (
        <TokenLogo chainId={scope.chainId} token={row.token.address} />
      )}
      <span className="incoming-transfer-amount-label">{amount}</span>
    </>
  );
  const link = safeTransactionUrl(transactionUrl, row.transactionHash);
  const self = row.from === scope.safe;
  const senderIdentity = (
    <span className="incoming-transfer-from">
      <span>
        {layout === "transactions" && <Icon name="arrowDown" size={16} />}
        {self ? "Self-transfer" : "Received from"}
      </span>
      <AddressIdentity
        chainId={scope.chainId}
        address={row.from}
        compact
        testId="incoming-transfer-sender"
      />
    </span>
  );
  return (
    <li className="incoming-transfer-record" data-testid="incoming-transfer-row">
      <details className="incoming-transfer-details" ref={details} open={selected || undefined}>
        <summary className="incoming-transfer-summary">
          {layout === "transactions" && senderIdentity}
          <strong className="incoming-transfer-amount">
            {reference.success ? (
              <a
                href={buildRoute(incomingRoute(reference.data))}
                data-testid="open-incoming-transfer"
                data-incoming-key={buildRoute(incomingRoute(reference.data))}
                aria-label={`Received ${amount}; ${row.identity.kind === "log" ? `log ${row.identity.logIndex}` : `trace ${row.identity.traceAddress.join(",") || "root"}`}`}
                onClick={(event) => onSelect?.(reference.data, event)}
              >
                {amountContent}
              </a>
            ) : (
              amountContent
            )}
          </strong>
          {layout === "embedded" && senderIdentity}
          <time
            dateTime={row.executionDate}
            title={`Source-reported execution: ${row.executionDate}`}
          >
            {sourceTime(row.executionDate, layout === "transactions")}
          </time>
          <span className="incoming-transfer-chevron" aria-hidden="true">
            <Icon name="chevronDown" />
          </span>
        </summary>
        <p className="incoming-transfer-exact-amount" data-testid="incoming-transfer-exact-amount">
          {exact ?? amount}
        </p>
        <p className="incoming-transfer-party">
          From{" "}
          {layout === "transactions" ? (
            <AddressIdentity
              chainId={scope.chainId}
              address={row.from}
              testId="incoming-transfer-full-sender"
            />
          ) : (
            <code>{row.from}</code>
          )}
        </p>
        <p className="incoming-transfer-party" data-testid="incoming-transfer-recipient">
          Recipient <code>{row.to}</code>
        </p>
        <p className="incoming-transfer-reported-time">
          Reported <time dateTime={row.executionDate}>{sourceTime(row.executionDate)}</time>
        </p>
        <details className="disclosure incoming-transfer-data" data-testid="incoming-transfer-data">
          <summary>Transfer data</summary>
          <p>
            Exact raw value <code>{row.value}</code>
          </p>
          {row.type === "erc20" && (
            <p>
              Token <code>{row.token.address}</code>
            </p>
          )}
          <p>Source-reported block {row.blockNumber}</p>
          <p>
            Source-reported execution: <time dateTime={row.executionDate}>{row.executionDate}</time>
          </p>
          <p>
            {row.identity.kind === "log"
              ? `Log index ${row.identity.logIndex}`
              : row.identity.traceAddress.length === 0
                ? "Root trace"
                : `Trace ${row.identity.traceAddress.join(" › ")}`}
          </p>
          <label>
            Transaction hash
            <input
              aria-label="Incoming transfer transaction hash. Select to copy."
              value={row.transactionHash}
              readOnly
              spellCheck={false}
              onFocus={(event) => selectTextAfterFocus(event.currentTarget)}
              onClick={(event) => event.currentTarget.select()}
            />
          </label>
          {link && (
            <a href={link} target="_blank" rel="noopener noreferrer">
              View transaction
            </a>
          )}
        </details>
        <p className="incoming-transfer-source-note">
          Source-reported transfer details are not a checked receipt, balance or finality proof.
        </p>
      </details>
    </li>
  );
}

export function useIncomingTransfers({
  scope,
  active,
  load,
}: {
  scope: SafeTransferActivityQuery;
  active: boolean;
  load?: IncomingTransferLoader | undefined;
}): IncomingTransferViewState {
  const [state, setState] = useState<IncomingTransferViewState>({ kind: "idle" });
  const [foreground, setForeground] = useState(
    () => typeof document === "undefined" || document.visibilityState !== "hidden",
  );
  const controller = useRef(new IncomingTransferController());

  useEffect(() => {
    const visibility = () => {
      const visible = document.visibilityState !== "hidden";
      if (!visible) controller.current.cancel();
      setForeground(visible);
    };
    document.addEventListener("visibilitychange", visibility);
    return () => {
      controller.current.cancel();
      document.removeEventListener("visibilitychange", visibility);
    };
  }, []);

  useEffect(() => {
    if (!active || !foreground || !load) return;
    let closed = false;
    const lifetime = new AbortController();
    const query = { chainId: scope.chainId, safe: scope.safe };
    const refresh = async () => {
      const current = controller.current.current(query);
      setState(
        current ? { kind: "ready", ...current, refreshing: current.stale } : { kind: "loading" },
      );
      try {
        const observation = await controller.current.read(query, load);
        if (closed) return;
        if (observation) setState({ kind: "ready", ...observation, refreshing: false });
        else
          setState(current ? { kind: "ready", ...current, refreshing: false } : { kind: "idle" });
      } catch {
        if (closed) return;
        const retained = controller.current.current(query);
        setState(
          retained
            ? { kind: "ready", ...retained, stale: true, refreshing: false }
            : { kind: "error" },
        );
      }
    };
    // The shared cache still owns freshness and refusal cooldown; focus never overlaps a read.
    watchVisibleActivity(refresh, lifetime.signal, window);
    return () => {
      closed = true;
      lifetime.abort();
      controller.current.cancel();
    };
  }, [active, foreground, load, scope.chainId, scope.safe]);

  return state;
}

export function IncomingTransfersView({
  state,
  scope,
  currency,
  transactionUrl,
  hideRows = false,
}: {
  hideRows?: boolean;
  state: IncomingTransferViewState;
  scope: SafeTransferActivityQuery;
  currency?: NativeCurrency | undefined;
  transactionUrl?: IncomingTransfersProps["transactionUrl"];
}) {
  const page = state.kind === "ready" ? state.page : undefined;
  const rows = page?.status === "ok" ? page.rows : [];
  const status =
    state.kind === "idle"
      ? "Incoming transfers have not been observed in this context."
      : state.kind === "loading"
        ? "Loading incoming transfers…"
        : state.kind === "error"
          ? "Incoming transfers are unavailable. Existing History is unchanged."
          : state.kind === "ready" && state.refreshing
            ? "Showing the last source page while checking for a newer observation."
            : state.kind === "ready" && state.stale
              ? "Showing the last successful source page; a recent refresh did not complete."
              : page?.status !== undefined && page.status !== "ok"
                ? sourceStatus[page.status]
                : page?.partial
                  ? "This source page is partial; some rows were omitted or more records exist."
                  : page?.status === "ok" && rows.length === 0
                    ? "No incoming native or ERC-20 transfers in this bounded source page."
                    : "";
  const compactStatus =
    state.kind === "ready"
      ? state.refreshing
        ? "Incoming · Previous page; updating"
        : state.stale
          ? "Incoming · Previous page; refresh incomplete"
          : state.page.status !== "ok"
            ? sourceStatus[state.page.status]
            : state.page.partial
              ? "Incoming · Partial source page"
              : state.page.rows.length === 0
                ? "Incoming · None in newest source page"
                : "Incoming · Newest source page"
      : state.kind === "idle"
        ? "Incoming not yet observed"
        : state.kind === "loading"
          ? "Loading incoming transfers…"
          : "Incoming source unavailable";
  return (
    <section
      className={`incoming-transfers${hideRows ? " incoming-transfers-compact" : ""}`}
      aria-label={hideRows ? "Incoming source" : undefined}
      aria-labelledby={hideRows ? undefined : "incoming-transfers-heading"}
    >
      {!hideRows && (
        <div className="incoming-transfers-heading">
          <h3 id="incoming-transfers-heading">Received</h3>
          <span className="quiet-badge">Source · newest 8</span>
        </div>
      )}
      <p className="incoming-transfers-status" role="status" aria-live="polite">
        {hideRows ? compactStatus : status}
      </p>
      {page && (
        <details
          className="disclosure incoming-transfer-details"
          data-testid="incoming-source-details"
        >
          <summary>{hideRows ? "Source" : "Source observation"}</summary>
          {hideRows && status && <p>{status}</p>}
          <p>
            Newest source page · retrieved{" "}
            <time dateTime={page.retrievedAt}>{page.retrievedAt}</time>
          </p>
          <p>
            {page.examined} examined · {page.rejected} rejected · {page.unsupported} unsupported ·{" "}
            {page.duplicates} duplicates · {page.conflicts} conflicts
          </p>
          <p>
            {page.hasMore
              ? "More incoming source records exist; older incoming pages are not fetched."
              : "No further records reported for this observation."}
          </p>
        </details>
      )}
      {!hideRows && rows.length > 0 && (
        <>
          <ul className="incoming-transfer-list" aria-label="Recent incoming transfers">
            {rows.map((row) => (
              <IncomingTransferRow
                key={transferKey(row)}
                row={row}
                scope={scope}
                currency={currency}
                transactionUrl={transactionUrl}
              />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
