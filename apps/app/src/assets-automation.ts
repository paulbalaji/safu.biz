import { useEffect, useRef, useState } from "react";
import type { SafeTokenReference } from "@safu/core";
import type { TokenDiscoveryPage, TokenDiscoveryQuery } from "@safu/core/token-discovery";
import { api, AppError } from "./api.js";
import { waitForOptionalAssetRead } from "./optional-asset-read.js";
import { readTrackedTokens, tokenIdentity, tokenScope } from "./tracked-tokens.js";
import type { TokenReadCache, TokenResult } from "./components/TrackedTokens.js";

export const ASSET_READ_TTL_MS = 60_000;
export const ASSET_FAILURE_TTL_MS = 5 * 60_000;
const MAX_SUGGESTION_SCOPES = 32;
type Scope = Pick<TokenDiscoveryQuery, "chainId" | "safe">;
type Settled = { page: TokenDiscoveryPage } | { error: unknown };
export interface AssetTokenReadState {
  scope: string;
  revision: string;
  results: TokenReadCache["results"];
  displayResults: TokenReadCache["results"];
  refreshing: boolean;
}
interface SuggestionEntry {
  revision: string;
  at: number;
  settled?: Settled;
  controller: AbortController;
  users: number;
  promise: Promise<TokenDiscoveryPage>;
}

/** First-page display evidence only. No persistence, polling or automatic retries. */
export function createTokenSuggestionCache(
  read = api.tokenDiscovery,
  now = Date.now,
  wait = waitForOptionalAssetRead,
) {
  const entries = new Map<string, SuggestionEntry>();
  function invalidate(scope: Scope) {
    const key = tokenScope(scope);
    entries.get(key)?.controller.abort();
    entries.delete(key);
  }
  function load(scope: Scope, revision: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const key = tokenScope(scope);
    let entry = entries.get(key);
    if (entry) {
      const age = now() - entry.at;
      const ttl =
        entry.settled && "error" in entry.settled ? ASSET_FAILURE_TTL_MS : ASSET_READ_TTL_MS;
      const freshFailure = entry.settled && "error" in entry.settled && age >= 0 && age < ttl;
      if (
        (entry.revision !== revision && !freshFailure) ||
        (entry.settled && (age < 0 || age >= ttl))
      ) {
        invalidate(scope);
        entry = undefined;
      }
    }
    if (!entry) {
      if (entries.size >= MAX_SUGGESTION_SCOPES) {
        const oldest = entries.keys().next().value;
        if (oldest !== undefined) {
          entries.get(oldest)?.controller.abort();
          entries.delete(oldest);
        }
      }
      const controller = new AbortController();
      const created: SuggestionEntry = {
        revision,
        at: now(),
        controller,
        users: 0,
        promise: Promise.resolve().then(async () => {
          controller.signal.throwIfAborted();
          try {
            const requestSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(25_000)]);
            await wait(requestSignal);
            requestSignal.throwIfAborted();
            const page = await read(scope, requestSignal);
            controller.signal.throwIfAborted();
            if (page.chainId !== scope.chainId || page.safe !== scope.safe)
              throw new AppError("The assets do not match this Safe. Refresh and try again.");
            created.settled = { page };
            created.at = now();
            return page;
          } catch (error) {
            if (!controller.signal.aborted) {
              created.settled = { error };
              created.at = now();
            }
            throw error;
          }
        }),
      };
      entries.set(key, created);
      entry = created;
    } else {
      entries.delete(key);
      entries.set(key, entry);
    }
    const selected = entry;
    selected.users += 1;
    return new Promise<TokenDiscoveryPage>((resolve, reject) => {
      let done = false;
      function finish() {
        if (done) return false;
        done = true;
        signal.removeEventListener("abort", abort);
        selected.users -= 1;
        if (!selected.settled && selected.users === 0) {
          selected.controller.abort();
          if (entries.get(key) === selected) entries.delete(key);
        }
        return true;
      }
      function abort() {
        if (finish()) reject(signal.reason);
      }
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
      selected.promise.then(
        (page) => {
          if (finish()) resolve(page);
        },
        (error: unknown) => {
          if (finish()) reject(error);
        },
      );
    });
  }
  return { load, invalidate };
}
export const tokenSuggestions = createTokenSuggestionCache();

export function beginAssetTokenDisplay(
  current: AssetTokenReadState,
  scope: string,
  revision: string,
  results: TokenReadCache["results"],
  tokens: readonly SafeTokenReference[],
  enabled: boolean,
): AssetTokenReadState {
  const wanted = new Set<string>(tokens.map((entry) => entry.token));
  const previous =
    current.scope === scope
      ? Object.fromEntries(
          Object.entries(current.displayResults).filter(([token]) => !enabled || wanted.has(token)),
        )
      : {};
  return {
    scope,
    revision,
    results,
    displayResults: { ...previous, ...results },
    refreshing: enabled && tokens.some((entry) => results[entry.token] === undefined),
  };
}

export function settleAssetTokenDisplay(
  current: AssetTokenReadState,
  scope: string,
  revision: string,
  results: TokenReadCache["results"],
  token: string,
  observation: TokenResult,
  tokens: readonly SafeTokenReference[],
): AssetTokenReadState {
  if (current.scope !== scope || current.revision !== revision) return current;
  const wanted = new Set<string>(tokens.map((entry) => entry.token));
  return {
    scope,
    revision,
    results,
    displayResults: {
      ...Object.fromEntries(
        Object.entries(current.displayResults).filter(([address]) => wanted.has(address)),
      ),
      [token]: observation,
    },
    refreshing: tokens.some((entry) => results[entry.token] === undefined),
  };
}

const assetsVisible = () =>
  typeof document === "undefined" || document.visibilityState !== "hidden";

export function useAssetsVisible() {
  const [visible, setVisible] = useState(assetsVisible);
  useEffect(() => {
    const changed = () => setVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", changed);
    return () => document.removeEventListener("visibilitychange", changed);
  }, []);
  return visible;
}

/** A single two-reader queue for the selected Safe's tracked and visible discovered tokens. */
export function useAssetTokenReadState(
  tokens: readonly SafeTokenReference[],
  scope: string,
  revision: string,
  cache: TokenReadCache,
  enabled: boolean,
  refresh: number,
  onResults?: (results: TokenReadCache["results"]) => void,
  generation?: string,
) {
  const desired = useRef(tokens);
  const activeReads = useRef(new Map<string, AbortController>());
  const kick = useRef<(() => void) | undefined>(undefined);
  const [state, setState] = useState<AssetTokenReadState>({
    scope,
    revision,
    results: {},
    displayResults: {},
    refreshing: false,
  });
  useEffect(() => {
    desired.current = tokens;
    const control = new AbortController();
    const pending = new Map<string, AbortController>();
    activeReads.current = pending;
    const scopeMatches = cache.scope === scope;
    const contextMatches = scopeMatches && cache.revision === revision;
    const retained: TokenReadCache["results"] = {};
    const at: Record<string, number> = {};
    for (const [token, previous] of Object.entries(cache.results).slice(-32)) {
      const observed = cache.readAt?.[token];
      const age = observed === undefined ? -1 : Date.now() - observed;
      if (
        previous &&
        (contextMatches || (scopeMatches && "unavailable" in previous)) &&
        age >= 0 &&
        age < ("snapshot" in previous ? ASSET_READ_TTL_MS : ASSET_FAILURE_TTL_MS)
      ) {
        retained[token] = previous;
        if (observed !== undefined) at[token] = observed;
      }
    }
    cache.scope = scope;
    cache.revision = revision;
    cache.results = retained;
    cache.readAt = at;
    setState((current) =>
      beginAssetTokenDisplay(current, scope, revision, retained, tokens, enabled),
    );
    onResults?.(retained);
    let reading = false;
    async function run(): Promise<void> {
      if (!enabled || !assetsVisible() || control.signal.aborted || reading) return;
      const missing = desired.current.filter((entry) => !cache.results[entry.token]).slice(0, 8);
      if (!missing.length) return;
      reading = true;
      await readTrackedTokens(
        missing,
        control.signal,
        (entry, signal) => {
          if (!assetsVisible()) throw new DOMException("Token view is hidden", "AbortError");
          if (!desired.current.some((current) => tokenIdentity(current) === tokenIdentity(entry)))
            throw new DOMException("Token is no longer visible", "AbortError");
          const tokenControl = new AbortController();
          pending.set(entry.token, tokenControl);
          return api.token(
            entry.chainId,
            entry.safe,
            entry.token,
            AbortSignal.any([signal, tokenControl.signal, AbortSignal.timeout(25_000)]),
          );
        },
        (entry, result) => {
          const cancelled = pending.get(entry.token)?.signal.aborted;
          pending.delete(entry.token);
          if (control.signal.aborted || cancelled || !assetsVisible()) return;
          if (!desired.current.some((current) => tokenIdentity(current) === tokenIdentity(entry)))
            return;
          const snapshot = "value" in result ? result.value : undefined;
          const matches = snapshot && tokenIdentity(snapshot) === tokenIdentity(entry);
          const observation: TokenResult = matches
            ? { snapshot }
            : {
                unavailable:
                  "error" in result && result.error instanceof AppError
                    ? result.error.message.slice(0, 160)
                    : "Could not read this token. Try again later.",
              };
          cache.results = { ...cache.results, [entry.token]: observation };
          cache.readAt = { ...cache.readAt, [entry.token]: Date.now() };
          const wanted = new Set<string>(desired.current.map((current) => current.token));
          for (const previous of Object.keys(cache.results)) {
            if (Object.keys(cache.results).length <= 32) break;
            if (!wanted.has(previous)) {
              delete cache.results[previous];
              delete cache.readAt[previous];
            }
          }
          setState((current) =>
            settleAssetTokenDisplay(
              current,
              scope,
              revision,
              cache.results,
              entry.token,
              observation,
              desired.current,
            ),
          );
          onResults?.(cache.results);
        },
      );
      reading = false;
      if (!control.signal.aborted) {
        setState((current) =>
          current.scope === scope && current.revision === revision
            ? {
                ...current,
                refreshing: desired.current.some(
                  (entry) => cache.results[entry.token] === undefined,
                ),
              }
            : current,
        );
        await run();
      }
    }
    kick.current = () => {
      void run();
    };
    void run();
    return () => {
      control.abort();
      kick.current = undefined;
    };
  }, [scope, revision, cache, enabled, refresh, onResults, generation]);
  useEffect(() => {
    desired.current = tokens;
    for (const [token, control] of activeReads.current)
      if (!tokens.some((entry) => entry.token === token)) control.abort();
    setState((current) =>
      beginAssetTokenDisplay(current, scope, revision, cache.results, tokens, enabled),
    );
    kick.current?.();
  }, [tokens, scope, revision, cache, enabled]);
  return state.scope === scope
    ? {
        results: state.revision === revision ? state.results : {},
        displayResults: state.displayResults,
        refreshing: state.revision === revision ? state.refreshing : enabled && tokens.length > 0,
      }
    : { results: {}, displayResults: {}, refreshing: enabled && tokens.length > 0 };
}

/** Current-revision observations only for transaction-authoring consumers. */
export function useAssetTokenReads(
  tokens: readonly SafeTokenReference[],
  scope: string,
  revision: string,
  cache: TokenReadCache,
  enabled: boolean,
  refresh: number,
  onResults?: (results: TokenReadCache["results"]) => void,
  generation?: string,
) {
  return useAssetTokenReadState(
    tokens,
    scope,
    revision,
    cache,
    enabled,
    refresh,
    onResults,
    generation,
  ).results;
}
