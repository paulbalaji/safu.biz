import { useEffect, useRef, useState } from "react";
import type { SafeStateSnapshot, SafeTokenReference } from "@safu/core";
import {
  TOKEN_DISCOVERY_LIMITS,
  type TokenDiscoveryPage,
  type TokenDiscoveryQuery,
} from "@safu/core/token-discovery";
import type { Address } from "viem";
import { api, AppError } from "../api.js";
import { MAX_TRACKED_TOKENS } from "../tracked-tokens.js";
import "./TokenDiscovery.css";

interface Props {
  safe: SafeStateSnapshot;
  tracked: readonly SafeTokenReference[];
  disabled: boolean;
  onTrack(token: Address): void;
  onCloseFocus(): void;
}

/** A scope change discards suggestions without changing wallet or proposal state. */
export function TokenDiscovery(props: Props) {
  return <ScopedTokenDiscovery key={`${props.safe.chainId}:${props.safe.safe}`} {...props} />;
}

function ScopedTokenDiscovery({ safe, tracked, disabled, onTrack, onCloseFocus }: Props) {
  const [open, setOpen] = useState(false);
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

  async function lookup(query: TokenDiscoveryQuery) {
    if (disabled || control.current || started.current >= TOKEN_DISCOVERY_LIMITS.pages) return;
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
      const result = await api.tokenDiscovery(
        query,
        AbortSignal.any([request.signal, AbortSignal.timeout(25_000)]),
      );
      if (request.signal.aborted || token !== revision.current) return;
      if (result.chainId !== safe.chainId || result.safe !== safe.safe)
        throw new AppError("The suggestions do not match this Safe. Close and try again.");
      if (document.activeElement === continuation.current) heading.current?.focus();
      setError(undefined);
      seen.current.push(query.pageKey ?? "");
      setRepeatedCursor(result.nextPageKey !== null && seen.current.includes(result.nextPageKey));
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
        Find tokens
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
              Token suggestions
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
            Alchemy index suggestions. Labels are unverified; check the full contract address.
            Tracking checks balance and units separately.
          </p>
          <p role="status" data-testid="token-discovery-status" className="field-note">
            {pending
              ? "Finding token suggestions…"
              : page
                ? `${page.candidates.length} suggestions from ${page.examined} indexed records.`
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
              {page.candidates.length === 0 ? (
                <p className="field-note">No token suggestions on this page.</p>
              ) : (
                <ul className="token-suggestion-list">
                  {page.candidates.map((candidate) => {
                    const isTracked = tracked.some((entry) => entry.token === candidate.token);
                    const full = tracked.length >= MAX_TRACKED_TOKENS;
                    return (
                      <li
                        key={candidate.token}
                        data-testid="token-suggestion"
                        data-token={candidate.token}
                      >
                        <div className="token-suggestion-identity">
                          <strong data-testid="token-suggestion-symbol">
                            {candidate.symbol ?? "Token"}
                          </strong>
                          <span className="token-suggestion-label">Unverified label</span>
                          <code data-testid="token-suggestion-address">{candidate.token}</code>
                        </div>
                        <button
                          className="button button-light"
                          type="button"
                          data-testid="track-suggested-token"
                          aria-label={`${isTracked ? "Tracked" : "Track"} token ${candidate.token}`}
                          disabled={disabled || pending || isTracked || full}
                          onClick={() => {
                            if (disabled || pending || isTracked || full) return;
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
                          {isTracked ? "Tracked" : "Track"}
                        </button>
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
                    if (lastQuery.current) void lookup(lastQuery.current);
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
