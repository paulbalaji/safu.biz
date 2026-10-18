import { useEffect, useRef, useState } from "react";
import { formatUnits } from "viem";
import type {
  SafeTransferActivityPage,
  SafeTransferActivityQuery,
  SafeTransferActivityRow,
} from "@safu/core/safe-transfer-activity";
import { assetBalanceLabel } from "../asset-format.js";
import { IncomingTransferController, type IncomingTransferLoader } from "../incoming-transfers.js";
import { AddressIdentity } from "./AddressIdentity.js";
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

type ViewState =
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

function sourceTime(date: string) {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(Date.parse(date));
}

function IncomingTransferRow({
  row,
  scope,
  currency,
  transactionUrl,
}: {
  row: SafeTransferActivityRow;
  scope: SafeTransferActivityQuery;
  currency?: NativeCurrency | undefined;
  transactionUrl?: IncomingTransfersProps["transactionUrl"];
}) {
  const selectedCurrency = currency?.chainId === scope.chainId ? currency : undefined;
  const amount = displayAmount(row, selectedCurrency);
  const exact = exactAmount(row, selectedCurrency);
  const link = safeTransactionUrl(transactionUrl, row.transactionHash);
  const self = row.from === scope.safe;
  return (
    <li data-testid="incoming-transfer-row">
      <div className="incoming-transfer-summary">
        <strong>{amount}</strong>
        <span>{self ? "Self-transfer" : "Received from"}</span>
        <AddressIdentity
          chainId={scope.chainId}
          address={row.from}
          compact
          testId="incoming-transfer-sender"
        />
        <time dateTime={row.executionDate}>{sourceTime(row.executionDate)}</time>
      </div>
      <details className="incoming-transfer-details">
        <summary>Details</summary>
        {exact && <p>{exact}</p>}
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
            onFocus={(event) => event.currentTarget.select()}
            onClick={(event) => event.currentTarget.select()}
          />
        </label>
        {link && (
          <a href={link} target="_blank" rel="noopener noreferrer">
            View transaction
          </a>
        )}
        <p className="incoming-transfer-source-note">
          Source-reported transfer details are not a checked receipt, balance or finality proof.
        </p>
      </details>
    </li>
  );
}

export function IncomingTransfers(props: IncomingTransfersProps) {
  return <ScopedIncomingTransfers key={`${props.scope.chainId}:${props.scope.safe}`} {...props} />;
}

function ScopedIncomingTransfers({
  scope,
  active,
  load,
  currency,
  transactionUrl,
}: IncomingTransfersProps) {
  const [state, setState] = useState<ViewState>({ kind: "idle" });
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
    if (!active || !foreground) return;
    let closed = false;
    const query = { chainId: scope.chainId, safe: scope.safe };
    const current = controller.current.current(query);
    setState(
      current ? { kind: "ready", ...current, refreshing: current.stale } : { kind: "loading" },
    );
    void controller.current.read({ chainId: scope.chainId, safe: scope.safe }, load).then(
      (observation) => {
        if (closed) return;
        if (observation) setState({ kind: "ready", ...observation, refreshing: false });
        else
          setState(current ? { kind: "ready", ...current, refreshing: false } : { kind: "idle" });
      },
      () => {
        if (closed) return;
        const retained = controller.current.current(query);
        setState(
          retained
            ? { kind: "ready", ...retained, stale: true, refreshing: false }
            : { kind: "error" },
        );
      },
    );
    return () => {
      closed = true;
      controller.current.cancel();
    };
  }, [active, foreground, load, scope.chainId, scope.safe]);

  return (
    <IncomingTransfersView
      state={state}
      scope={scope}
      currency={currency}
      transactionUrl={transactionUrl}
    />
  );
}

export function IncomingTransfersView({
  state,
  scope,
  currency,
  transactionUrl,
}: {
  state: ViewState;
  scope: SafeTransferActivityQuery;
  currency?: NativeCurrency | undefined;
  transactionUrl?: IncomingTransfersProps["transactionUrl"];
}) {
  const page = state.kind === "ready" ? state.page : undefined;
  const rows = page?.status === "ok" ? page.rows : [];
  return (
    <section className="incoming-transfers" aria-labelledby="incoming-transfers-heading">
      <div className="incoming-transfers-heading">
        <h3 id="incoming-transfers-heading">Received</h3>
        <span className="quiet-badge">Source · newest 8</span>
      </div>
      <p className="incoming-transfers-status" role="status" aria-live="polite">
        {state.kind === "loading"
          ? "Loading incoming transfers…"
          : state.kind === "error"
            ? "Incoming transfers are unavailable. Existing History is unchanged."
            : state.kind === "ready" && state.refreshing
              ? "Showing the last source page while checking for a newer observation."
              : state.kind === "ready" && state.stale
                ? "Showing the last successful source page; a recent refresh did not complete."
                : page?.status !== undefined && page.status !== "ok"
                  ? sourceStatus[page.status]
                  : page?.status === "ok" && rows.length === 0
                    ? "No incoming native or ERC-20 transfers in this bounded source page."
                    : page?.partial
                      ? "This source page is partial; some rows were omitted or more records exist."
                      : ""}
      </p>
      {rows.length > 0 && (
        <>
          <ul className="incoming-transfer-list" aria-label="Recent incoming transfers">
            {rows.slice(0, 3).map((row) => (
              <IncomingTransferRow
                key={transferKey(row)}
                row={row}
                scope={scope}
                currency={currency}
                transactionUrl={transactionUrl}
              />
            ))}
          </ul>
          {rows.length > 3 && (
            <details className="incoming-transfer-more">
              <summary>Show all {rows.length} received transfers</summary>
              <ul className="incoming-transfer-list" aria-label="Additional incoming transfers">
                {rows.slice(3).map((row) => (
                  <IncomingTransferRow
                    key={transferKey(row)}
                    row={row}
                    scope={scope}
                    currency={currency}
                    transactionUrl={transactionUrl}
                  />
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </section>
  );
}
