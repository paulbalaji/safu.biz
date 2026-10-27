import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  safeTokenReferenceSchema,
  type SafeStateSnapshot,
  type SafeBalanceSnapshot,
  type SafeTokenReference,
  type SafeTokenSnapshot,
} from "@safu/core";
import { formatUnits } from "viem";
import type { TokenDiscoveryPage } from "@safu/core/token-discovery";
import type { AssetPricesResponse } from "@safu/core/asset-prices";
import { AppError } from "../api.js";
import { assetBalanceLabel } from "../asset-format.js";
import { assetQuotes, assetUsdLabel, useAssetPrices } from "../asset-prices.js";
import type { NativeCurrency } from "../proposals.js";
import { Icon } from "../Icon.js";
import {
  TRACKED_TOKENS_KEY,
  MAX_TRACKED_TOKENS,
  addTrackedToken,
  loadTrackedTokens,
  removeTrackedToken,
  tokenScope,
  updateTrackedTokens,
} from "../tracked-tokens.js";
import { useContacts } from "../contacts-context.js";
import {
  tokenSuggestions,
  useAssetTokenReadState,
  useAssetsVisible,
} from "../assets-automation.js";
import {
  summarizePortfolio,
  selectPortfolioTokens,
  type AssetDiscoveryCoverage,
  type PortfolioSummary,
} from "../portfolio-summary.js";
import { NativeAssetLogo, TokenLogo } from "./AssetLogo.js";
import { LoadingPlaceholder } from "./LoadingPlaceholder.js";
import { TokenDiscovery } from "./TokenDiscovery.js";
import "./TrackedTokens.css";

export type TokenResult = { snapshot: SafeTokenSnapshot } | { unavailable: string };
/** Only settled display observations for the current Safe; never authority or persisted metadata. */
export interface TokenReadCache {
  results: Record<string, TokenResult>;
  readAt?: Record<string, number>;
  scope?: string;
  revision?: string;
  hidden?: readonly string[];
}
const NO_TRANSACTION_TOKENS: readonly SafeTokenReference[] = [];
const short = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;

function AssetFiat({
  balance,
  decimals,
  quote,
}: {
  balance: string;
  decimals: number;
  quote: AssetPricesResponse["quotes"][number] | undefined;
}) {
  const value = assetUsdLabel(balance, decimals, quote);
  return value && quote?.observedAt ? (
    <span
      className="tracked-token-fiat"
      data-testid="asset-usd-value"
      title={`Indicative USD value. Alchemy price observed ${new Date(quote.observedAt).toLocaleString()}.`}
    >
      {value}
    </span>
  ) : null;
}

export function useTrackedTokenPreferences() {
  const [stored] = useState(() => loadTrackedTokens());
  const [records, setRecords] = useState(stored.tokens);
  const [warning, setWarning] = useState(stored.warning);
  const sessionOnly = useRef(false);
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (event.key !== TRACKED_TOKENS_KEY && event.key !== null) return;
      const current = loadTrackedTokens();
      if (current.warning) setWarning(current.warning);
      else if (!sessionOnly.current) {
        setRecords(current.tokens);
        setWarning(undefined);
      }
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, []);
  function mutate(operation: (current: readonly SafeTokenReference[]) => SafeTokenReference[]) {
    const result = updateTrackedTokens(records, sessionOnly.current, operation);
    sessionOnly.current = result.warning !== undefined;
    setRecords(result.tokens);
    setWarning(result.warning);
  }
  return { records, warning, mutate };
}

export function TrackedTokens({
  safe,
  disabled,
  onSend,
  preferences,
  readCache,
  assetsRevision = 0,
  active = true,
  nativeAsset,
  renderSummary,
  renderAside,
  previewLimit,
  assetsLink,
  transactionTokens = NO_TRANSACTION_TOKENS,
  transactionGeneration,
  onTokenResults,
}: {
  safe: SafeStateSnapshot;
  disabled: boolean;
  onSend(snapshot: SafeTokenSnapshot): void;
  preferences: ReturnType<typeof useTrackedTokenPreferences>;
  readCache: TokenReadCache;
  transactionTokens?: readonly SafeTokenReference[];
  transactionGeneration?: string;
  onTokenResults?(results: TokenReadCache["results"]): void;
  assetsRevision?: number;
  active?: boolean;
  renderSummary?:
    | ((summary: PortfolioSummary, state: { refreshing: boolean }) => ReactNode)
    | undefined;
  renderAside?: ((snapshots: readonly SafeTokenSnapshot[]) => ReactNode) | undefined;
  previewLimit?: number | undefined;
  assetsLink?: ReactNode;
  nativeAsset?:
    | {
        snapshot?: SafeBalanceSnapshot | undefined;
        currency: NativeCurrency;
        status: "loading" | "refreshing" | "ready" | "unavailable";
        onSend(): void;
        onRefresh?(): void;
      }
    | undefined;
}) {
  const { records, warning, mutate } = preferences;
  const [adding, setAdding] = useState(false);
  const [expanded, setExpanded] = useState<string>();
  const [address, setAddress] = useState("");
  const [error, setError] = useState<string>();
  const [trackingError, setTrackingError] = useState<string>();
  const [message, setMessage] = useState<string>();
  const addressInput = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const wasAdding = useRef(false);
  useEffect(() => {
    if (adding) addressInput.current?.focus();
    else if (wasAdding.current) {
      if (addButton.current && !addButton.current.disabled) addButton.current.focus();
      else heading.current?.focus();
    }
    wasAdding.current = adding;
  }, [adding]);
  const [refresh, setRefresh] = useState(0);
  const pageVisible = useAssetsVisible();
  const visible = active && pageVisible;
  const nativeSnapshot =
    (nativeAsset?.status === "ready" || nativeAsset?.status === "refreshing") &&
    nativeAsset.snapshot?.chainId === safe.chainId &&
    nativeAsset.snapshot.safe === safe.safe
      ? nativeAsset.snapshot
      : undefined;
  const [discovered, setDiscovered] = useState<{
    scope: string;
    revision: string;
    candidates: TokenDiscoveryPage["candidates"];
    coverage: AssetDiscoveryCoverage;
  }>({ scope: "", revision: "", candidates: [], coverage: "pending" });
  const [hidden, setHidden] = useState<readonly string[]>(() => readCache.hidden ?? []);
  const revision = `${assetsRevision}:${refresh}`;
  const scope = tokenScope(safe);
  // Unrelated account storage changes must not cancel this account's held reads.
  const tokenAddresses = records
    .filter((entry) => tokenScope(entry) === scope)
    .map((entry) => entry.token)
    .sort()
    .join(",");
  const tokens = useMemo(
    () =>
      tokenAddresses
        ? tokenAddresses
            .split(",")
            .map((token) =>
              safeTokenReferenceSchema.parse({ chainId: safe.chainId, safe: safe.safe, token }),
            )
        : [],
    [tokenAddresses, safe.chainId, safe.safe],
  );
  const candidatesChanged = useCallback(
    (candidates: TokenDiscoveryPage["candidates"]) => {
      setDiscovered((current) => ({
        scope,
        revision,
        candidates:
          candidates.length === 0 && current.scope === scope && current.revision !== revision
            ? current.candidates
            : candidates,
        coverage:
          current.scope === scope && current.revision === revision ? current.coverage : "pending",
      }));
    },
    [scope, revision],
  );
  const coverageChanged = useCallback(
    (coverage: AssetDiscoveryCoverage) => {
      setDiscovered((current) => ({
        scope,
        revision,
        candidates:
          current.scope === scope && current.revision === revision ? current.candidates : [],
        coverage,
      }));
    },
    [scope, revision],
  );
  const matchingDiscoveryScope = discovered.scope === scope;
  const currentDiscovery = matchingDiscoveryScope && discovered.revision === revision;
  const candidates = matchingDiscoveryScope ? discovered.candidates : [];
  const discoveryCoverage = currentDiscovery ? discovered.coverage : "pending";
  const candidateAddresses = candidates.map((candidate) => candidate.token).join(",");
  const { observedTokens, excludedAssets } = useMemo(
    () =>
      selectPortfolioTokens(
        { chainId: safe.chainId, safe: safe.safe },
        tokens,
        candidateAddresses ? candidateAddresses.split(",") : [],
        hidden,
      ),
    [tokens, candidateAddresses, hidden, safe.chainId, safe.safe],
  );
  const tokenReads = useAssetTokenReadState(
    visible ? observedTokens : transactionTokens,
    scope,
    revision,
    readCache,
    !disabled && pageVisible && (visible || transactionTokens.length > 0),
    refresh,
    onTokenResults,
    transactionGeneration,
  );
  const prices = useAssetPrices(
    safe.chainId,
    observedTokens.map((entry) => entry.token),
    nativeAsset !== undefined,
    !disabled && visible && (tokens.length > 0 || discoveryCoverage !== "pending"),
    revision,
  );
  const results = tokenReads.results;
  const displayResults = tokenReads.displayResults;
  const assetsRefreshing =
    discoveryCoverage === "pending" ||
    tokenReads.refreshing ||
    prices.refreshing ||
    nativeAsset?.status === "loading" ||
    nativeAsset?.status === "refreshing";

  const displaySnapshots = observedTokens.flatMap((entry) => {
    const result = displayResults[entry.token];
    return result && "snapshot" in result ? [result.snapshot] : [];
  });
  const portfolio = summarizePortfolio({
    scope: safe,
    coverage: discoveryCoverage,
    excludedAssets,
    ...(nativeAsset
      ? {
          native: {
            snapshot: nativeSnapshot,
            decimals: nativeAsset.currency.nativeCurrencyDecimals,
          },
        }
      : {}),
    tokens: observedTokens.map((entry) => ({
      token: entry.token,
      snapshot: displaySnapshots.find((snapshot) => snapshot.token === entry.token),
    })),
    prices: { chainId: safe.chainId, quotes: prices.quotes },
  });
  const preview = previewLimit !== undefined;
  const allAssets: (SafeTokenReference | null)[] = [
    ...(nativeAsset ? [null] : []),
    ...observedTokens,
  ];
  const previewAssets =
    nativeSnapshot?.balance === "0" && observedTokens.length
      ? allAssets.filter((entry) => entry !== null)
      : allAssets;
  const displayedAssets = preview
    ? [...previewAssets]
        .sort((left, right) => {
          const value = (token: string | null) =>
            BigInt(portfolio.assetValues.find((entry) => entry.token === token)?.cents ?? "0");
          const difference = value(right?.token ?? null) - value(left?.token ?? null);
          return difference > 0n
            ? 1
            : difference < 0n
              ? -1
              : (left?.token ?? "").localeCompare(right?.token ?? "");
        })
        .slice(0, Math.max(1, Math.min(5, previewLimit)))
    : allAssets;

  const hasVisibleHoldings = displayedAssets.some((entry) => {
    if (entry === null)
      return (
        nativeAsset?.status === "ready" &&
        nativeSnapshot !== undefined &&
        BigInt(nativeSnapshot.balance) > 0n
      );
    const current = results[entry.token];
    const displayed = displayResults[entry.token];
    const snapshot = current && "snapshot" in current ? current.snapshot : undefined;
    return (
      snapshot !== undefined &&
      displayed !== undefined &&
      "snapshot" in displayed &&
      displayed.snapshot === snapshot &&
      snapshot.chainId === safe.chainId &&
      snapshot.safe === safe.safe &&
      snapshot.token === entry.token &&
      snapshot.balance !== null &&
      snapshot.decimals !== null &&
      BigInt(snapshot.balance) > 0n
    );
  });

  function refreshAssets() {
    nativeAsset?.onRefresh?.();
    tokenSuggestions.invalidate(safe);
    assetQuotes.invalidate(safe.chainId);
    readCache.results = {};
    setRefresh((value) => value + 1);
    setMessage(undefined);
    setTrackingError(undefined);
  }

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      mutate((current) =>
        addTrackedToken(current, { chainId: safe.chainId, safe: safe.safe, token: address }),
      );
      setAddress("");
      setAdding(false);
      setError(undefined);
    } catch (failure) {
      setError(
        failure instanceof AppError ? failure.message : "Could not track this token address.",
      );
    }
  }
  function remove(entry: SafeTokenReference) {
    try {
      mutate((current) => removeTrackedToken(current, entry));
      setExpanded(undefined);
      heading.current?.focus();
      setError(undefined);
    } catch {
      setError("Could not remove this token. Refresh the account and try again.");
    }
  }
  const nativeRows = nativeAsset ? (
    <>
      <tr
        data-testid="native-asset-row"
        aria-busy={nativeAsset.status === "loading" || nativeAsset.status === "refreshing"}
      >
        <td>
          <div className="tracked-token-identity">
            <span className="tracked-token-name">
              <NativeAssetLogo chainId={safe.chainId} />
              <strong>{nativeAsset.currency.nativeCurrencySymbol}</strong>
            </span>
            <button
              className="text-button tracked-token-details-trigger tracked-token-native-details"
              type="button"
              data-testid="asset-details"
              aria-label={`Details for ${nativeAsset.currency.nativeCurrencySymbol}`}
              aria-expanded={expanded === "native"}
              aria-controls={`asset-details-${safe.chainId}-${safe.safe}-native`}
              onClick={() => setExpanded(expanded === "native" ? undefined : "native")}
            >
              Native asset <Icon name="chevronDown" size={12} />
            </button>
          </div>
        </td>
        <td>
          <div
            className={`tracked-token-balance${nativeSnapshot ? "" : " token-balance-status"}`}
            data-testid="native-asset-balance"
          >
            {nativeSnapshot ? (
              `${assetBalanceLabel(nativeSnapshot.balance, nativeAsset.currency.nativeCurrencyDecimals)} ${nativeAsset.currency.nativeCurrencySymbol}`
            ) : nativeAsset.status === "loading" || nativeAsset.status === "refreshing" ? (
              <LoadingPlaceholder label="Loading native balance" shape="compact" />
            ) : (
              "Unavailable"
            )}
          </div>
          {nativeSnapshot && (
            <AssetFiat
              balance={nativeSnapshot.balance}
              decimals={nativeAsset.currency.nativeCurrencyDecimals}
              quote={prices.quotes.find((quote) => quote.token === null)}
            />
          )}
        </td>
        <td>
          <div className="tracked-token-actions">
            <button
              className="button button-light"
              type="button"
              data-testid="send-native-asset"
              aria-label={`Send ${nativeAsset.currency.nativeCurrencySymbol}`}
              disabled={disabled || !visible || nativeAsset.status !== "ready"}
              onClick={nativeAsset.onSend}
            >
              Send <Icon name="arrowUpRight" />
            </button>
          </div>
        </td>
      </tr>
      <tr data-testid="asset-details-row" data-token="native" hidden={expanded !== "native"}>
        <td colSpan={3} className="tracked-token-details-cell">
          <div
            className="tracked-token-contract"
            id={`asset-details-${safe.chainId}-${safe.safe}-native`}
          >
            {nativeSnapshot ? (
              <>
                <p data-testid="native-exact-balance">
                  {formatUnits(
                    BigInt(nativeSnapshot.balance),
                    nativeAsset.currency.nativeCurrencyDecimals,
                  )}{" "}
                  {nativeAsset.currency.nativeCurrencySymbol}
                </p>
                <details className="disclosure asset-onchain-details">
                  <summary>Onchain details</summary>
                  <p data-testid="native-base-units">{nativeSnapshot.balance} base units</p>
                  <p>Observed at block {nativeSnapshot.blockNumber}</p>
                </details>
              </>
            ) : (
              <p>
                {nativeAsset.status === "loading" || nativeAsset.status === "refreshing" ? (
                  <LoadingPlaceholder label="Loading native balance" shape="line" />
                ) : (
                  "Balance unavailable"
                )}
              </p>
            )}
          </div>
        </td>
      </tr>
    </>
  ) : null;
  const holdings = (
    <section
      className={`tracked-tokens${preview ? " overview-holdings" : ""}${assetsRefreshing ? " assets-refreshing" : ""}`}
      data-testid="tracked-tokens"
      aria-labelledby="tracked-token-heading"
      aria-busy={assetsRefreshing}
    >
      <div className="tracked-token-heading">
        <div>
          <h2 id="tracked-token-heading" ref={heading} tabIndex={-1}>
            {preview ? "Top assets" : "Balances"}
          </h2>
        </div>
        <div className="tracked-token-tools">
          {preview && assetsLink && <div className="overview-all-assets">{assetsLink}</div>}
          <button
            className="icon-button"
            type="button"
            data-testid="refresh-tokens"
            aria-label="Refresh assets"
            onClick={refreshAssets}
            disabled={disabled || !visible}
          >
            <Icon name="refresh" />
          </button>
          <button
            className="text-button"
            type="button"
            hidden={preview}
            data-testid="add-token-address"
            ref={addButton}
            aria-expanded={adding}
            aria-controls="track-token-form"
            onClick={() => setAdding(!adding)}
            disabled={disabled || tokens.length >= MAX_TRACKED_TOKENS}
          >
            Track token
          </button>
        </div>
      </div>
      <div className="tracked-token-surface">
        {!preview && tokens.length >= MAX_TRACKED_TOKENS && (
          <p className="field-note">Tracking 8 tokens. Remove one to track another.</p>
        )}
        {warning && (
          <p className="storage-warning" role="status">
            {warning}
          </p>
        )}
        {adding && !preview && (
          <form id="track-token-form" className="track-token-form" onSubmit={add}>
            <label htmlFor="track-token-address">Token contract address</label>
            <input
              id="track-token-address"
              ref={addressInput}
              data-testid="token-address"
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              placeholder="0x…"
            />
            <div className="track-token-form-actions">
              <button
                className="button button-dark"
                data-testid="track-token"
                disabled={disabled || !address}
              >
                Track token
              </button>
              <button
                className="text-button"
                type="button"
                onClick={() => {
                  setAdding(false);
                  setError(undefined);
                }}
              >
                Cancel
              </button>
            </div>
            <p className="field-note">
              Saved for this Safe in this browser. A contract address is not a verified token
              identity.
            </p>
          </form>
        )}
        {error && (
          <p className="inline-error" role="alert" data-testid="token-error">
            {error}
          </p>
        )}
        {trackingError && (
          <p className="inline-error" role="alert" data-testid="token-tracking-error">
            {trackingError}
          </p>
        )}
        {message && (
          <p className="field-note" role="status">
            {message}
          </p>
        )}
        {(nativeAsset || observedTokens.length > 0) && (
          <table className="tracked-token-table" aria-label="Observed asset balances">
            <thead>
              <tr>
                <th scope="col">Asset</th>
                <th scope="col">Balance</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {displayedAssets.map((entry) => {
                if (entry === null) return <Fragment key="native">{nativeRows}</Fragment>;

                const result = results[entry.token];
                const displayResult = displayResults[entry.token];
                const snapshot =
                  displayResult && "snapshot" in displayResult ? displayResult.snapshot : undefined;
                const currentSnapshot =
                  result && "snapshot" in result ? result.snapshot : undefined;
                const usable =
                  snapshot?.balance !== null &&
                  snapshot?.decimals !== null &&
                  snapshot !== undefined;
                const tracked = tokens.some((token) => token.token === entry.token);
                const candidate = candidates.find((item) => item.token === entry.token);
                const symbol = snapshot
                  ? (snapshot.symbol ?? short(entry.token))
                  : (candidate?.symbol ?? short(entry.token));
                return (
                  <Fragment key={entry.token}>
                    <tr
                      data-testid={tracked ? "token-row" : "token-suggestion"}
                      data-token={entry.token}
                      aria-busy={result === undefined}
                    >
                      <td>
                        <div className="tracked-token-identity">
                          <span className="tracked-token-name">
                            <TokenLogo chainId={safe.chainId} token={entry.token} />
                            <strong
                              data-testid={tracked ? undefined : "token-suggestion-symbol"}
                              title={symbol}
                            >
                              {symbol}
                            </strong>
                          </span>
                          <button
                            className="text-button tracked-token-details-trigger"
                            type="button"
                            data-testid="asset-details"
                            aria-label={`Details for ${symbol} ${entry.token}`}
                            aria-expanded={expanded === entry.token}
                            aria-controls={`asset-details-${safe.chainId}-${safe.safe}-${entry.token}`}
                            onClick={() =>
                              setExpanded(expanded === entry.token ? undefined : entry.token)
                            }
                          >
                            {short(entry.token)} <Icon name="chevronDown" size={12} />
                          </button>
                          {!snapshot && (
                            <span className="tracked-token-observed">
                              {displayResult && "unavailable" in displayResult ? (
                                displayResult.unavailable
                              ) : (
                                <LoadingPlaceholder label="Loading token" shape="compact" />
                              )}
                            </span>
                          )}
                        </div>
                      </td>
                      <td>
                        <div
                          className={`tracked-token-balance${usable ? "" : " token-balance-status"}`}
                          data-testid={tracked ? "token-balance" : "suggested-token-balance"}
                        >
                          {snapshot && snapshot.balance !== null && snapshot.decimals !== null ? (
                            assetBalanceLabel(snapshot.balance, snapshot.decimals)
                          ) : displayResult ? (
                            "Unavailable"
                          ) : (
                            <LoadingPlaceholder label="Loading token balance" shape="compact" />
                          )}
                          {snapshot && !usable && <small>Balance or decimals unavailable.</small>}
                        </div>
                        {snapshot && snapshot.balance !== null && snapshot.decimals !== null && (
                          <AssetFiat
                            balance={snapshot.balance}
                            decimals={snapshot.decimals}
                            quote={prices.quotes.find((quote) => quote.token === entry.token)}
                          />
                        )}
                      </td>
                      <td>
                        <div className="tracked-token-actions">
                          <button
                            className="button button-light"
                            type="button"
                            data-testid={tracked ? "send-token" : "send-suggested-token"}
                            aria-label={`Send ${snapshot?.symbol ?? "token"} ${entry.token}`}
                            disabled={
                              disabled || !visible || !usable || currentSnapshot === undefined
                            }
                            onClick={() => {
                              if (currentSnapshot && usable) onSend(currentSnapshot);
                            }}
                          >
                            Send <Icon name="arrowUpRight" />
                          </button>
                        </div>
                      </td>
                    </tr>
                    <tr
                      data-testid="asset-details-row"
                      data-token={entry.token}
                      hidden={expanded !== entry.token}
                    >
                      <td colSpan={3} className="tracked-token-details-cell">
                        <div
                          className="tracked-token-contract"
                          id={`asset-details-${safe.chainId}-${safe.safe}-${entry.token}`}
                        >
                          <code data-testid={tracked ? undefined : "token-suggestion-address"}>
                            {entry.token}
                          </code>
                          <p data-testid="asset-full-symbol">Asset label: {symbol}</p>
                          {snapshot && (
                            <>
                              {snapshot.balance !== null && snapshot.decimals !== null && (
                                <p data-testid="token-exact-balance">
                                  {formatUnits(BigInt(snapshot.balance), snapshot.decimals)}
                                </p>
                              )}
                              <details className="disclosure asset-onchain-details">
                                <summary>Onchain details</summary>
                                <p className="tracked-token-observed">
                                  {snapshot.symbol
                                    ? "Contract-reported symbol."
                                    : "Symbol unavailable."}{" "}
                                  {snapshot.decimals === null
                                    ? "Decimals unavailable."
                                    : `${snapshot.decimals} decimals.`}
                                  {snapshot.balance !== null && (
                                    <span data-testid="token-base-units">
                                      {" "}
                                      {snapshot.balance} base units.
                                    </span>
                                  )}
                                </p>
                                <p>Observed at block {snapshot.blockNumber}</p>
                              </details>
                            </>
                          )}
                          <div className="tracked-token-management">
                            {tracked ? (
                              <button
                                className="text-button"
                                type="button"
                                data-testid="remove-token"
                                aria-label={`Stop tracking ${entry.token}`}
                                onClick={() => remove(entry)}
                                disabled={disabled}
                              >
                                Remove
                              </button>
                            ) : (
                              <>
                                <button
                                  className="text-button"
                                  type="button"
                                  data-testid="track-suggested-token"
                                  aria-label={`Track token ${entry.token}`}
                                  disabled={disabled || tokens.length >= MAX_TRACKED_TOKENS}
                                  onClick={() => {
                                    try {
                                      mutate((current) => addTrackedToken(current, entry));
                                      setExpanded(undefined);
                                      heading.current?.focus();
                                      setTrackingError(undefined);
                                      setMessage("Token saved for this Safe.");
                                    } catch (failure) {
                                      setTrackingError(
                                        failure instanceof AppError
                                          ? failure.message.slice(0, 160)
                                          : "Could not track this token address.",
                                      );
                                    }
                                  }}
                                >
                                  Track
                                </button>
                                <button
                                  className="text-button"
                                  type="button"
                                  data-testid="hide-suggested-token"
                                  disabled={disabled}
                                  aria-label={`Hide ${entry.token} for this visit`}
                                  onClick={() => {
                                    const next = [
                                      ...hidden.filter((token) => token !== entry.token),
                                      entry.token,
                                    ].slice(-24);
                                    readCache.hidden = next;
                                    setHidden(next);
                                    setExpanded(undefined);
                                    heading.current?.focus();
                                  }}
                                >
                                  Hide for this visit
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      </td>
                    </tr>
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        )}
        <div className="asset-list-footer">
          <TokenDiscovery
            safe={safe}
            disabled={disabled}
            revision={revision}
            visible={visible}
            hasVisibleHoldings={hasVisibleHoldings}
            onCandidates={candidatesChanged}
            onCoverage={coverageChanged}
            onFocusResults={() => heading.current?.focus()}
          />
        </div>
      </div>
    </section>
  );
  return (
    <div className={preview ? "overview-workspace" : "assets-workspace"}>
      {renderSummary?.(portfolio, { refreshing: assetsRefreshing })}
      {renderAside?.(displaySnapshots)}
      {holdings}
    </div>
  );
}

export function TokenTransferReview({
  snapshot,
  recipient,
  baseUnits,
}: {
  snapshot: SafeTokenSnapshot;
  recipient: string;
  baseUnits: string;
}) {
  const contacts = useContacts();
  const tokenContact = contacts.resolve(snapshot.chainId, snapshot.token);
  const recipientContact = contacts.resolve(snapshot.chainId, recipient);
  return (
    <section
      className="token-review"
      data-testid="token-transfer-review"
      aria-labelledby="token-transfer-heading"
    >
      <p className="eyebrow">TOKEN TRANSFER</p>
      <h2 id="token-transfer-heading">
        Transfer{" "}
        {snapshot.decimals === null ? baseUnits : formatUnits(BigInt(baseUnits), snapshot.decimals)}{" "}
        {snapshot.symbol ?? "token units"}
      </h2>
      <dl>
        <div className="token-review-wide">
          <dt>Recipient{recipientContact ? ` · Saved: ${recipientContact.name}` : ""}</dt>
          <dd data-testid="token-review-recipient">{recipient}</dd>
        </div>
        <div className="token-review-wide">
          <dt>Token contract{tokenContact ? ` · Saved: ${tokenContact.name}` : ""}</dt>
          <dd data-testid="token-review-contract">{snapshot.token}</dd>
        </div>
      </dl>
      <p className="field-note">Contract-reported symbol. Delivered amount is unverified.</p>
      <details className="disclosure token-review-details" data-testid="token-review-details">
        <summary>Token details</summary>
        <dl>
          <div>
            <dt>Amount (base units)</dt>
            <dd data-testid="token-review-units">{baseUnits}</dd>
          </div>
          <div>
            <dt>Observed decimals</dt>
            <dd data-testid="token-review-decimals">{snapshot.decimals}</dd>
          </div>
        </dl>
        <p className="field-note">Token details read at block {snapshot.blockNumber}.</p>
      </details>
    </section>
  );
}
