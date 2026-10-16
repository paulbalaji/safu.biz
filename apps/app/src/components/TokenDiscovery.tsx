import { useEffect, useMemo, useRef, useState } from "react";
import type { SafeStateSnapshot, SafeTokenReference, SafeTokenSnapshot } from "@safu/core";
import {
  TOKEN_DISCOVERY_LIMITS,
  type TokenDiscoveryPage,
  type TokenDiscoveryQuery,
} from "@safu/core/token-discovery";
import { formatUnits, type Address } from "viem";
import { api, AppError } from "../api.js";
import { MAX_TRACKED_TOKENS } from "../tracked-tokens.js";
import { ASSET_READ_TTL_MS, tokenSuggestions } from "../assets-automation.js";
import type { TokenReadCache } from "./TrackedTokens.js";
import "./TokenDiscovery.css";

interface Props {
  safe: SafeStateSnapshot;
  tracked: readonly SafeTokenReference[];
  disabled: boolean;
  onTrack(token: Address): void;
  onSend(snapshot: SafeTokenSnapshot): void;
  onCandidates(addresses: readonly string[]): void;
  observations: TokenReadCache["results"];
  hidden: readonly string[];
  onHide(token: Address): void;
  onRefresh(): void;
  revision: string;
  visible: boolean;
  onCloseFocus(): void;
}

/** A scope change discards suggestions without changing wallet or proposal state. */
export function TokenDiscovery(props: Props) {
  return (
    <ScopedTokenDiscovery
      key={`${props.safe.chainId}:${props.safe.safe}:${props.revision}`}
      {...props}
    />
  );
}

function ScopedTokenDiscovery({
  safe,
  tracked,
  disabled,
  onTrack,
  onCloseFocus,
  onSend,
  onCandidates,
  observations,
  hidden,
  onHide,
  onRefresh,
  revision: assetsRevision,
  visible,
}: Props) {
  const [open, setOpen] = useState(true);
  const [page, setPage] = useState<TokenDiscoveryPage>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<{ message: string; retryable: boolean }>();
  const [trackError, setTrackError] = useState<string>();
  const [message, setMessage] = useState<string>();
  const [attempts, setAttempts] = useState(0);
  const [repeatedCursor, setRepeatedCursor] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const continuation = useRef<HTMLButtonElement>(null);
  const control = useRef<AbortController | undefined>(undefined);
  const revision = useRef(0);
  const started = useRef(0);
  const seen = useRef<string[]>([]);
  const lastQuery = useRef<TokenDiscoveryQuery | undefined>(undefined);
  const focusHeading = useRef(false);
  const observedAt = useRef(0);

  useEffect(() => {
    if (open && focusHeading.current) {
      heading.current?.focus();
      focusHeading.current = false;
    }
  }, [open]);
  useEffect(
    () => () => {
      revision.current += 1;
      control.current?.abort();
    },
    [],
  );

  const candidates = useMemo(
    () =>
      page?.candidates.filter(
        (candidate) =>
          !hidden.includes(candidate.token) &&
          !tracked.some((entry) => entry.token === candidate.token),
      ) ?? [],
    [page, hidden, tracked],
  );
  useEffect(() => {
    onCandidates(open ? candidates.map((candidate) => candidate.token) : []);
  }, [candidates, open, onCandidates]);
  useEffect(() => () => onCandidates([]), [onCandidates]);
  useEffect(() => {
    if (!open || !visible || disabled) return;
    if (
      started.current === 0 ||
      (observedAt.current > 0 && Date.now() - observedAt.current >= ASSET_READ_TTL_MS)
    ) {
      started.current = 0;
      seen.current = [];
      void lookup({ chainId: safe.chainId, safe: safe.safe });
    }
    return () => {
      revision.current += 1;
      control.current?.abort();
      control.current = undefined;
      setPending(false);
      if (observedAt.current === 0) started.current = 0;
    };
  }, [open, visible, disabled]);

  async function lookup(query: TokenDiscoveryQuery) {
    if (disabled || !visible || control.current || started.current >= TOKEN_DISCOVERY_LIMITS.pages)
      return;
    const request = new AbortController();
    control.current = request;
    const token = ++revision.current;
    started.current += 1;
    setAttempts(started.current);
    lastQuery.current = query;
    setPending(true);
    setMessage(undefined);
    setTrackError(undefined);
    try {
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(25_000)]);
      const result =
        query.pageKey === undefined
          ? await tokenSuggestions.load(query, assetsRevision, signal)
          : await api.tokenDiscovery(query, signal);
      if (request.signal.aborted || token !== revision.current) return;
      if (result.chainId !== safe.chainId || result.safe !== safe.safe)
        throw new AppError("The suggestions do not match this Safe. Close and try again.");
      if (document.activeElement === continuation.current) heading.current?.focus();
      setError(undefined);
      seen.current.push(query.pageKey ?? "");
      setRepeatedCursor(result.nextPageKey !== null && seen.current.includes(result.nextPageKey));
      observedAt.current = Date.now();
      setPage(result);
    } catch (failure) {
      if (!request.signal.aborted && token === revision.current) {
        if (document.activeElement === continuation.current) heading.current?.focus();
        setError({
          message:
            failure instanceof AppError
              ? failure.message.slice(0, 160)
              : "Could not find token suggestions. Try again later.",
          retryable: !(
            failure instanceof AppError && failure.code === "token_discovery_unsupported"
          ),
        });
      }
    } finally {
      if (token === revision.current) {
        control.current = undefined;
        setPending(false);
      }
    }
  }

  function close() {
    revision.current += 1;
    control.current?.abort();
    control.current = undefined;
    started.current = 0;
    seen.current = [];
    lastQuery.current = undefined;
    observedAt.current = 0;
    setOpen(false);
    setPage(undefined);
    setPending(false);
    setError(undefined);
    setTrackError(undefined);
    setMessage(undefined);
    setAttempts(0);
    setRepeatedCursor(false);
    // The trigger remains mounted. Do not steal focus on background completion.
    if (trigger.current && !trigger.current.disabled) trigger.current.focus();
    else onCloseFocus();
  }

  return (
    <div className="token-discovery-entry">
      <button
        className="text-button"
        type="button"
        ref={trigger}
        data-testid="find-tokens"
        aria-expanded={open}
        aria-controls="token-suggestions"
        disabled={disabled}
        onClick={() => {
          if (open) {
            close();
            return;
          }
          focusHeading.current = true;
          setOpen(true);
          void lookup({ chainId: safe.chainId, safe: safe.safe });
        }}
      >
        {open ? "Hide token suggestions" : "Find tokens"}
      </button>
      {open && (
        <section
          id="token-suggestions"
          className="token-discovery"
          data-testid="token-discovery"
          aria-labelledby="token-discovery-heading"
          aria-busy={pending}
        >
          <div className="token-discovery-heading">
            <h3 id="token-discovery-heading" ref={heading} tabIndex={-1}>
              {tracked.length ? "More assets" : "Tokens found"}
            </h3>
            <button
              className="text-button"
              type="button"
              data-testid={pending ? "cancel-token-discovery" : "close-token-discovery"}
              onClick={close}
            >
              {pending ? "Cancel" : "Close"}
            </button>
          </div>
          <p className="field-note token-discovery-note">
            Suggested by Alchemy. Balances and units are checked separately onchain. Check the full
            contract address; labels do not verify token identity.
          </p>
          <p role="status" data-testid="token-discovery-status" className="field-note">
            {pending
              ? "Finding token suggestions…"
              : page
                ? `${candidates.length} assets from ${page.examined} indexed records.`
                : "No suggestions loaded."}
            {message && ` ${message}`}
          </p>
          {error && !pending && (
            <p className="inline-error" role="alert" data-testid="token-discovery-error">
              {error.message}
            </p>
          )}
          {trackError && (
            <p className="inline-error" role="alert" data-testid="token-tracking-error">
              {trackError}
            </p>
          )}
          {page && (
            <>
              {page.labelsIncomplete && (
                <p className="field-note">
                  Some labels could not be loaded. Addresses remain available.
                </p>
              )}
              {candidates.length === 0 ? (
                <p className="field-note">No more assets found on this page.</p>
              ) : (
                <ul className="token-suggestion-list">
                  {candidates.map((candidate) => {
                    const full = tracked.length >= MAX_TRACKED_TOKENS;
                    const result = observations[candidate.token];
                    const snapshot = result && "snapshot" in result ? result.snapshot : undefined;
                    const usable =
                      snapshot && snapshot.balance !== null && snapshot.decimals !== null;
                    return (
                      <li
                        key={candidate.token}
                        data-testid="token-suggestion"
                        data-token={candidate.token}
                      >
                        <div className="token-suggestion-identity">
                          <strong data-testid="token-suggestion-symbol">
                            {snapshot?.symbol ?? candidate.symbol ?? "Token"}
                          </strong>
                          <span className="token-suggestion-label">
                            {snapshot
                              ? `Observed at block ${snapshot.blockNumber}`
                              : result && "unavailable" in result
                                ? result.unavailable
                                : "Reading balance and units…"}
                          </span>
                          <code data-testid="token-suggestion-address">{candidate.token}</code>
                        </div>
                        <div
                          className="token-suggestion-balance"
                          data-testid="suggested-token-balance"
                        >
                          {snapshot && snapshot.balance !== null && snapshot.decimals !== null
                            ? formatUnits(BigInt(snapshot.balance), snapshot.decimals)
                            : result
                              ? "Unavailable"
                              : "Loading…"}
                        </div>
                        <div className="token-suggestion-actions">
                          <button
                            className="button button-light"
                            type="button"
                            data-testid="send-suggested-token"
                            aria-label={`Send token ${candidate.token}`}
                            disabled={disabled || !visible || !usable}
                            onClick={() => {
                              if (snapshot && usable) onSend(snapshot);
                            }}
                          >
                            Send
                          </button>
                          <button
                            className="text-button"
                            type="button"
                            data-testid="track-suggested-token"
                            aria-label={`Track token ${candidate.token}`}
                            disabled={disabled || pending || full}
                            onClick={() => {
                              if (disabled || pending || full) return;
                              try {
                                onTrack(candidate.token);
                                heading.current?.focus();
                                setTrackError(undefined);
                                setMessage("Address tracked for this Safe.");
                              } catch (failure) {
                                setTrackError(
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
                            aria-label={`Hide ${candidate.token} for this visit`}
                            onClick={() => onHide(candidate.token)}
                          >
                            Hide for this visit
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
              <p className="field-note token-discovery-source">
                Index retrieved {new Date(page.retrievedAt).toLocaleString()}. This is not a
                complete or current portfolio.
                {page.examined > page.candidates.length &&
                  ` Skipped ${page.examined - page.candidates.length} zero, failed, invalid or duplicate records.`}
              </p>
            </>
          )}
          {!pending && (
            <button
              className="text-button"
              type="button"
              data-testid="refresh-token-suggestions"
              disabled={disabled || !visible}
              onClick={onRefresh}
            >
              Refresh tokens
            </button>
          )}
          {repeatedCursor && (
            <p className="field-note">The index repeated a page cursor. This search has stopped.</p>
          )}
          {attempts >= TOKEN_DISCOVERY_LIMITS.pages && !pending && (
            <p className="field-note">
              Search limit reached. At most three pages are requested per search.
            </p>
          )}
          {(attempts < TOKEN_DISCOVERY_LIMITS.pages || pending) &&
            (error ? (
              error.retryable && lastQuery.current ? (
                <button
                  ref={continuation}
                  className="text-button"
                  type="button"
                  disabled={disabled}
                  aria-disabled={pending}
                  onClick={() => {
                    if (lastQuery.current) {
                      if (lastQuery.current.pageKey === undefined)
                        tokenSuggestions.invalidate(safe);
                      void lookup(lastQuery.current);
                    }
                  }}
                >
                  Try again
                </button>
              ) : null
            ) : page?.nextPageKey !== null && page?.nextPageKey !== undefined && !repeatedCursor ? (
              <button
                ref={continuation}
                className="text-button"
                type="button"
                data-testid="more-token-suggestions"
                disabled={disabled}
                aria-disabled={pending}
                onClick={() => {
                  if (page.nextPageKey !== null)
                    void lookup({
                      chainId: safe.chainId,
                      safe: safe.safe,
                      pageKey: page.nextPageKey,
                    });
                }}
              >
                More suggestions
              </button>
            ) : null)}
        </section>
      )}
    </div>
  );
}
