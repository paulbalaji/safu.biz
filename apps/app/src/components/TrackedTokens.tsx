import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  safeTokenReferenceSchema,
  type SafeStateSnapshot,
  type SafeBalanceSnapshot,
  type SafeTokenReference,
  type SafeTokenSnapshot,
} from "@safu/core";
import { formatUnits } from "viem";
import { AppError } from "../api.js";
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
import { tokenSuggestions, useAssetTokenReads, useAssetsVisible } from "../assets-automation.js";
import "./TrackedTokens.css";
import { TokenDiscovery } from "./TokenDiscovery.js";

export type TokenResult = { snapshot: SafeTokenSnapshot } | { unavailable: string };
/** Only settled display observations for the current Safe; never authority or persisted metadata. */
export interface TokenReadCache {
  results: Record<string, TokenResult>;
  readAt?: Record<string, number>;
  scope?: string;
  revision?: string;
  hidden?: readonly string[];
}
const short = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;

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
}: {
  safe: SafeStateSnapshot;
  disabled: boolean;
  onSend(snapshot: SafeTokenSnapshot): void;
  preferences: ReturnType<typeof useTrackedTokenPreferences>;
  readCache: TokenReadCache;
  assetsRevision?: number;
  active?: boolean;
  nativeAsset?:
    | {
        snapshot?: SafeBalanceSnapshot | undefined;
        currency: NativeCurrency;
        status: "loading" | "ready" | "unavailable";
        onSend(): void;
      }
    | undefined;
}) {
  const { records, warning, mutate } = preferences;
  const [adding, setAdding] = useState(false);
  const [address, setAddress] = useState("");
  const [error, setError] = useState<string>();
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
    nativeAsset?.status === "ready" &&
    nativeAsset.snapshot?.chainId === safe.chainId &&
    nativeAsset.snapshot.safe === safe.safe
      ? nativeAsset.snapshot
      : undefined;
  const [discovered, setDiscovered] = useState({ revision: "", addresses: "" });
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
    (addresses: readonly string[]) => {
      setDiscovered({ revision, addresses: addresses.join(",") });
    },
    [revision],
  );
  const candidateAddresses = discovered.revision === revision ? discovered.addresses : "";
  const observedTokens = useMemo(() => {
    const unique = new Map(tokens.map((entry) => [entry.token, entry]));
    for (const token of candidateAddresses ? candidateAddresses.split(",") : []) {
      const entry = safeTokenReferenceSchema.parse({
        chainId: safe.chainId,
        safe: safe.safe,
        token,
      });
      unique.set(entry.token, entry);
    }
    return [...unique.values()];
  }, [tokens, candidateAddresses, safe.chainId, safe.safe]);
  const results = useAssetTokenReads(
    observedTokens,
    scope,
    revision,
    readCache,
    !disabled && visible,
    refresh,
  );

  function refreshAssets() {
    tokenSuggestions.invalidate(safe);
    readCache.results = {};
    setRefresh((value) => value + 1);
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
      heading.current?.focus();
      setError(undefined);
    } catch {
      setError("Could not remove this token. Refresh the account and try again.");
    }
  }
  return (
    <section
      className="tracked-tokens"
      data-testid="tracked-tokens"
      aria-labelledby="tracked-token-heading"
    >
      <div className="tracked-token-heading">
        <div>
          <p className="eyebrow">HOLDINGS</p>
          <h2 id="tracked-token-heading" ref={heading} tabIndex={-1}>
            Assets
          </h2>
        </div>
        <div className="tracked-token-tools">
          {tokens.length > 0 && (
            <button
              className="icon-button"
              type="button"
              data-testid="refresh-tokens"
              aria-label="Refresh token balances"
              onClick={refreshAssets}
              disabled={disabled}
            >
              <Icon name="refresh" />
            </button>
          )}
          <button
            className="text-button"
            type="button"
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
      {tokens.length >= MAX_TRACKED_TOKENS && (
        <p className="field-note">Tracking 8 tokens. Remove one to track another.</p>
      )}
      {warning && (
        <p className="storage-warning" role="status">
          {warning}
        </p>
      )}
      {adding && (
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
      {(nativeAsset || tokens.length > 0) && (
        <table className="tracked-token-table" aria-label="Observed asset balances">
          <thead>
            <tr>
              <th scope="col">Asset</th>
              <th scope="col">Balance</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {nativeAsset && (
              <tr data-testid="native-asset-row">
                <td>
                  <div className="tracked-token-identity">
                    <strong>{nativeAsset.currency.nativeCurrencySymbol}</strong>
                    <span className="tracked-token-observed">Native asset</span>
                    <span className="tracked-token-observed">
                      {nativeSnapshot
                        ? `Observed at block ${nativeSnapshot.blockNumber}`
                        : nativeAsset.status === "loading"
                          ? "Reading balance…"
                          : "Balance unavailable"}
                    </span>
                  </div>
                </td>
                <td>
                  <div className="tracked-token-balance" data-testid="native-asset-balance">
                    {nativeSnapshot
                      ? `${formatUnits(BigInt(nativeSnapshot.balance), nativeAsset.currency.nativeCurrencyDecimals)} ${nativeAsset.currency.nativeCurrencySymbol}`
                      : nativeAsset.status === "loading"
                        ? "Loading…"
                        : "Unavailable"}
                  </div>
                  {nativeSnapshot && (
                    <small className="tracked-token-observed">
                      {nativeSnapshot.balance} base units
                    </small>
                  )}
                </td>
                <td>
                  <div className="tracked-token-actions">
                    <button
                      className="button button-light"
                      type="button"
                      data-testid="send-native-asset"
                      aria-label={`Send ${nativeAsset.currency.nativeCurrencySymbol}`}
                      disabled={disabled || !visible}
                      onClick={nativeAsset.onSend}
                    >
                      Send <Icon name="arrowUpRight" />
                    </button>
                  </div>
                </td>
              </tr>
            )}
            {tokens.map((entry) => {
              const result = results[entry.token];
              const snapshot = result && "snapshot" in result ? result.snapshot : undefined;
              const usable =
                snapshot?.balance !== null && snapshot?.decimals !== null && snapshot !== undefined;
              return (
                <tr key={entry.token} data-testid="token-row" data-token={entry.token}>
                  <td>
                    <div className="tracked-token-identity">
                      <strong>{snapshot?.symbol ?? short(entry.token)}</strong>
                      <details className="tracked-token-contract">
                        <summary aria-label={`Token contract ${entry.token}`}>
                          {short(entry.token)}
                        </summary>
                        <code>{entry.token}</code>
                        {snapshot && (
                          <p className="tracked-token-observed">
                            Contract-reported symbol.{" "}
                            {snapshot.decimals === null
                              ? "Decimals unavailable."
                              : `${snapshot.decimals} decimals.`}
                            {snapshot.balance !== null && ` ${snapshot.balance} base units.`}
                          </p>
                        )}
                      </details>
                      <span className="tracked-token-observed">
                        {snapshot
                          ? `Observed at block ${snapshot.blockNumber}`
                          : result && "unavailable" in result
                            ? result.unavailable
                            : "Reading token…"}
                      </span>
                    </div>
                  </td>
                  <td>
                    <div className="tracked-token-balance" data-testid="token-balance">
                      {snapshot && snapshot.balance !== null && snapshot.decimals !== null
                        ? formatUnits(BigInt(snapshot.balance), snapshot.decimals)
                        : result
                          ? "Unavailable"
                          : "Loading…"}
                      {snapshot && !usable && (
                        <small>Balance or supported decimals could not be read.</small>
                      )}
                    </div>
                  </td>
                  <td>
                    <div className="tracked-token-actions">
                      <button
                        className="button button-light"
                        type="button"
                        data-testid="send-token"
                        aria-label={`Send ${snapshot?.symbol ?? "token"} ${entry.token}`}
                        disabled={disabled || !visible || !usable}
                        onClick={() => {
                          if (snapshot && usable) onSend(snapshot);
                        }}
                      >
                        Send <Icon name="arrowUpRight" />
                      </button>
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
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {tokens.length === 0 && (
        <p className="tracked-token-empty">
          Track an asset to keep it in your saved token list, or enter a contract address.
        </p>
      )}
      <TokenDiscovery
        safe={safe}
        tracked={tokens}
        disabled={disabled}
        revision={revision}
        visible={visible}
        observations={results}
        hidden={hidden}
        onHide={(token) => {
          const next = [...hidden.filter((entry) => entry !== token), token].slice(-24);
          readCache.hidden = next;
          setHidden(next);
        }}
        onRefresh={refreshAssets}
        onCandidates={candidatesChanged}
        onSend={onSend}
        onCloseFocus={() => heading.current?.focus()}
        onTrack={(token) => {
          mutate((current) =>
            addTrackedToken(current, { chainId: safe.chainId, safe: safe.safe, token }),
          );
          setError(undefined);
        }}
      />
    </section>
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
          <dt>Token contract</dt>
          <dd data-testid="token-review-contract">{snapshot.token}</dd>
        </div>
        <div className="token-review-wide">
          <dt>Recipient</dt>
          <dd data-testid="token-review-recipient">{recipient}</dd>
        </div>
        <div>
          <dt>Amount (base units)</dt>
          <dd data-testid="token-review-units">{baseUnits}</dd>
        </div>
        <div>
          <dt>Observed decimals</dt>
          <dd data-testid="token-review-decimals">{snapshot.decimals}</dd>
        </div>
      </dl>
      <p className="field-note">
        Token details read at block {snapshot.blockNumber}. The symbol is reported by the contract.
        Safe execution does not confirm how many tokens arrive.
      </p>
    </section>
  );
}
