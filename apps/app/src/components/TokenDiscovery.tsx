import { useEffect, useMemo, useRef, useState } from "react";
import type { SafeStateSnapshot } from "@safu/core";
import {
  TOKEN_DISCOVERY_LIMITS,
  type TokenDiscoveryPage,
  type TokenDiscoveryQuery,
} from "@safu/core/token-discovery";
import { api, AppError } from "../api.js";
import { ASSET_READ_TTL_MS, tokenSuggestions } from "../assets-automation.js";
import type { AssetDiscoveryCoverage } from "../portfolio-summary.js";
import { LoadingPlaceholder } from "./LoadingPlaceholder.js";
import "./TokenDiscovery.css";

interface Props {
  safe: SafeStateSnapshot;
  disabled: boolean;
  onCandidates(candidates: TokenDiscoveryPage["candidates"]): void;
  onCoverage(coverage: AssetDiscoveryCoverage): void;
  onFocusResults(): void;
  revision: string;
  visible: boolean;
  hasVisibleHoldings?: boolean;
}

export function tokenDiscoveryFailure(failure: unknown): { message: string; retryable: boolean } {
  if (!(failure instanceof AppError))
    return { message: "Could not find token suggestions. Try again later.", retryable: true };
  let message: string;
  switch (failure.code) {
    case "busy":
      message = "Safu read capacity was busy.";
      break;
    case "rate_limited":
      message = "Safu's request limit was reached.";
      break;
    case "rpc_timeout":
      message = "Safu's asset read timed out.";
      break;
    default:
      message = failure.message.slice(0, 160);
  }
  return { message, retryable: failure.code !== "token_discovery_unsupported" };
}

export function tokenDiscoveryCoverage(input: {
  pages: readonly TokenDiscoveryPage[];
  pending: boolean;
  cancelled: boolean;
  failed: boolean;
  repeatedCursor: boolean;
}): AssetDiscoveryCoverage {
  const page = input.pages.at(-1);
  if (page)
    return page.nextPageKey === null &&
      !input.pending &&
      !input.failed &&
      !input.cancelled &&
      !input.repeatedCursor &&
      input.pages.every(
        (loaded) => loaded.skipped.failedBalance === 0 && loaded.skipped.invalidEntry === 0,
      )
      ? "complete"
      : "partial";
  if (input.pending) return "pending";
  return input.failed || input.cancelled ? "unavailable" : "pending";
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
  disabled,
  onCandidates,
  onCoverage,
  onFocusResults,
  revision: assetsRevision,
  visible,
  hasVisibleHoldings = false,
}: Props) {
  const [pages, setPages] = useState<TokenDiscoveryPage[]>([]);
  const page = pages.at(-1);
  const [pending, setPending] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const [error, setError] = useState<{ message: string; retryable: boolean }>();
  const [attempts, setAttempts] = useState(0);
  const [repeatedCursor, setRepeatedCursor] = useState(false);
  const continuation = useRef<HTMLButtonElement>(null);
  const control = useRef<AbortController | undefined>(undefined);
  const revision = useRef(0);
  const started = useRef(0);
  const seen = useRef<string[]>([]);
  const lastQuery = useRef<TokenDiscoveryQuery | undefined>(undefined);
  const observedAt = useRef(0);

  useEffect(
    () => () => {
      revision.current += 1;
      control.current?.abort();
    },
    [],
  );

  const candidates = useMemo(() => {
    const unique = new Map<string, TokenDiscoveryPage["candidates"][number]>();
    for (const loaded of pages)
      for (const candidate of loaded.candidates) unique.set(candidate.token, candidate);
    return [...unique.values()];
  }, [pages]);
  useEffect(() => {
    onCandidates(candidates);
  }, [candidates, onCandidates]);
  const coverage = tokenDiscoveryCoverage({
    pages,
    pending,
    cancelled,
    failed: error !== undefined,
    repeatedCursor,
  });
  useEffect(() => {
    onCoverage(coverage);
  }, [coverage, onCoverage]);
  useEffect(() => {
    if (cancelled || !visible || disabled) return;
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
  }, [cancelled, visible, disabled]);

  async function lookup(query: TokenDiscoveryQuery) {
    if (disabled || !visible || control.current || started.current >= TOKEN_DISCOVERY_LIMITS.pages)
      return;
    const request = new AbortController();
    control.current = request;
    const token = ++revision.current;
    started.current += 1;
    // Move owned focus before disabling the continuation; the live status can
    // become empty and hidden when this request settles.
    if (document.activeElement === continuation.current) onFocusResults();
    setAttempts(started.current);
    lastQuery.current = query;
    setPending(true);
    try {
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(25_000)]);
      const result =
        query.pageKey === undefined
          ? await tokenSuggestions.load(query, assetsRevision, signal)
          : await api.tokenDiscovery(query, signal);
      if (request.signal.aborted || token !== revision.current) return;
      if (result.chainId !== safe.chainId || result.safe !== safe.safe)
        throw new AppError("The assets do not match this Safe. Refresh and try again.");
      setError(undefined);
      seen.current.push(query.pageKey ?? "");
      setRepeatedCursor(result.nextPageKey !== null && seen.current.includes(result.nextPageKey));
      observedAt.current = Date.now();
      setPages((current) => (query.pageKey === undefined ? [result] : [...current, result]));
    } catch (failure) {
      if (!request.signal.aborted && token === revision.current) {
        setError(tokenDiscoveryFailure(failure));
      }
    } finally {
      if (token === revision.current) {
        control.current = undefined;
        setPending(false);
      }
    }
  }

  function cancel() {
    revision.current += 1;
    control.current?.abort();
    control.current = undefined;
    setPending(false);
    setCancelled(true);
    onFocusResults();
  }

  return (
    <div
      className="token-discovery"
      data-testid="token-discovery"
      aria-busy={pending}
      data-candidate-count={page && !cancelled ? candidates.length : undefined}
    >
      <div className="token-discovery-controls">
        <p role="status" data-testid="token-discovery-status" className="field-note">
          {pending ? (
            <LoadingPlaceholder label="Finding assets" shape="line" />
          ) : cancelled ? (
            "Asset search cancelled. Refresh to search again."
          ) : page ? (
            candidates.length === 0 && (!hasVisibleHoldings || coverage !== "complete") ? (
              "No additional assets found."
            ) : (
              ""
            )
          ) : (
            ""
          )}
        </p>
        {pending && (
          <button
            className="text-button"
            type="button"
            data-testid="cancel-token-discovery"
            onClick={cancel}
          >
            Cancel
          </button>
        )}
        {!cancelled &&
          (attempts < TOKEN_DISCOVERY_LIMITS.pages || pending) &&
          (error ? (
            error.retryable && lastQuery.current ? (
              <button
                ref={continuation}
                className="text-button"
                type="button"
                disabled={disabled || pending || !visible}
                onClick={() => {
                  if (lastQuery.current) {
                    if (lastQuery.current.pageKey === undefined) tokenSuggestions.invalidate(safe);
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
              disabled={disabled || pending || !visible}
              onClick={() => {
                if (page.nextPageKey !== null)
                  void lookup({
                    chainId: safe.chainId,
                    safe: safe.safe,
                    pageKey: page.nextPageKey,
                  });
              }}
            >
              Find more assets
            </button>
          ) : null)}
      </div>
      {error && !pending && (
        <p className="inline-error" role="alert" data-testid="token-discovery-error">
          {error.message}
        </p>
      )}
      {repeatedCursor && (
        <p className="field-note">The index repeated a page cursor. This search has stopped.</p>
      )}
      {attempts >= TOKEN_DISCOVERY_LIMITS.pages && !pending && (
        <p className="field-note">Search limit reached. Refresh to start a new search.</p>
      )}
      {page && (
        <details className="disclosure token-discovery-source">
          <summary>Asset sources</summary>
          <p className="field-note">
            Alchemy token index; balances checked onchain. Token labels are unverified.
          </p>
          <p className="field-note">
            Retrieved {new Date(page.retrievedAt).toLocaleString()} ·{" "}
            {pages.reduce((total, loaded) => total + loaded.examined, 0)} records · Partial
            portfolio.
          </p>
          {pages.some((loaded) => loaded.labelsIncomplete) && (
            <p className="field-note">Some labels unavailable; contract addresses retained.</p>
          )}
        </details>
      )}
    </div>
  );
}
