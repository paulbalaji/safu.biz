import { z } from "zod";
import {
  SAFE_IMPORT_LIMITS,
  safeImportPageSchema,
  safeImportQuerySchema,
  type SafeImportPage,
  type SafeImportQuery,
  type SafeImportRow,
} from "@safu/core/safe-import";
import { loadSavedSafes } from "./saved-safes.js";
import { api, AppError } from "./api.js";

export const SAFE_ACTIVITY_KEY = "safu.safe-activity.v1";
export const MAX_SAFE_ACTIVITY_BYTES = 2 * 1024 * 1024;
export const MAX_SAFE_ACTIVITY_ACCOUNTS = 32;
export const MAX_SAFE_ACTIVITY_ROWS = 12;
type ActivityStorage = Pick<Storage, "getItem" | "setItem">;
type Scope = Pick<SafeImportPage, "chainId" | "safe">;
export interface SafeActivityAccount extends Scope {
  pages: SafeImportPage[];
}
export interface SafeActivityResult {
  accounts: SafeActivityAccount[];
  warning?: string;
}
export interface SafeActivityWriteResult extends SafeActivityResult {
  persisted: boolean;
  transient?: SafeImportPage;
  discarded?: boolean;
}
const storedSchema = z.strictObject({
  schemaVersion: z.literal("safu.safe-activity.v1"),
  pages: z
    .unknown()
    .refine((value) => Array.isArray(value) && value.length <= MAX_SAFE_ACTIVITY_ACCOUNTS * 6, {
      abort: true,
    })
    .pipe(z.array(safeImportPageSchema)),
});
export const activityScope = (scope: Scope) => `${scope.chainId}:${scope.safe}`;
const pageKey = (page: Pick<SafeImportQuery, "kind" | "offset">) => `${page.kind}:${page.offset}`;

function storageOrBrowser(storage?: ActivityStorage): ActivityStorage {
  if (storage) return storage;
  if (typeof window === "undefined") throw new Error("Browser storage unavailable");
  return window.localStorage;
}
function bytes(text: string) {
  return new TextEncoder().encode(text).byteLength;
}
function grouped(pages: SafeImportPage[]): SafeActivityAccount[] {
  const accounts = new Map<string, SafeActivityAccount>();
  for (const page of pages) {
    const key = activityScope(page);
    let account = accounts.get(key);
    if (!account) {
      if (accounts.size >= MAX_SAFE_ACTIVITY_ACCOUNTS)
        throw new AppError("There is room for snapshots from 32 Safes. Clear a snapshot first.");
      account = { chainId: page.chainId, safe: page.safe, pages: [] };
      accounts.set(key, account);
    }
    if (account.pages.some((previous) => pageKey(previous) === pageKey(page)))
      throw new AppError("The saved transaction snapshot contains repeated pages.");
    account.pages.push(page);
    if (
      account.pages.length > SAFE_IMPORT_LIMITS.pages * 2 ||
      account.pages.reduce((count, item) => count + item.rows.length, 0) > MAX_SAFE_ACTIVITY_ROWS
    )
      throw new AppError("A Safe snapshot can retain up to 12 source rows.");
  }
  return [...accounts.values()];
}
function serialized(accounts: readonly SafeActivityAccount[]) {
  const value = storedSchema.parse({
    schemaVersion: SAFE_ACTIVITY_KEY,
    pages: accounts.flatMap((account) => account.pages),
  });
  grouped(value.pages);
  const text = JSON.stringify(value);
  if (text.length > MAX_SAFE_ACTIVITY_BYTES || bytes(text) > MAX_SAFE_ACTIVITY_BYTES)
    throw new AppError("Saved transaction snapshots are full. Download or clear a snapshot first.");
  return { text, accounts: grouped(value.pages) };
}

/** Shape/context validation only. Canonical hash and every EOA are rechecked on explicit Open. */
export function loadSafeActivity(storage?: ActivityStorage): SafeActivityResult {
  try {
    const text = storageOrBrowser(storage).getItem(SAFE_ACTIVITY_KEY);
    if (text === null) return { accounts: [] };
    if (text.length > MAX_SAFE_ACTIVITY_BYTES || bytes(text) > MAX_SAFE_ACTIVITY_BYTES)
      throw new Error("Oversized stored activity");
    const input: unknown = JSON.parse(text);
    const stored = storedSchema.parse(input);
    return { accounts: grouped(stored.pages) };
  } catch {
    return {
      accounts: [],
      warning:
        "Saved transaction snapshots could not be read. Existing stored data was left unchanged.",
    };
  }
}

/** Fresh read preserves observed other-tab updates; localStorage is not a cross-tab transaction. */
export function saveSafeActivityPage(
  session: readonly SafeActivityAccount[],
  input: unknown,
  storage?: ActivityStorage,
): SafeActivityWriteResult {
  const page = safeImportPageSchema.parse(input);
  if (bytes(JSON.stringify(page)) > SAFE_IMPORT_LIMITS.responseBytes)
    throw new AppError("This transaction page is too large to retain.");
  const stored = loadSafeActivity(storage);
  const current = stored.warning ? serialized(session).accounts : stored.accounts;
  const bookmarks = loadSavedSafes(storage);
  if (
    !bookmarks.warning &&
    !bookmarks.safes.some((safe) => activityScope(safe) === activityScope(page))
  )
    return {
      accounts: current,
      persisted: false,
      discarded: true,
      warning: "This Safe is no longer saved. Its late transaction page was discarded.",
    };
  if (stored.warning || bookmarks.warning)
    return {
      accounts: current,
      transient: page,
      persisted: false,
      warning:
        page.rows.length > 0
          ? "This page is kept only in this tab. Browser storage could not be checked; download it before leaving."
          : "This source page is kept only in this tab. Browser storage could not be checked.",
    };
  // A failed attempt must never replace a previously retained successful page with empty data.
  if (
    page.status !== "ok" &&
    current.some(
      (account) =>
        activityScope(account) === activityScope(page) &&
        account.pages.some(
          (previous) => pageKey(previous) === pageKey(page) && previous.status === "ok",
        ),
    )
  )
    return { accounts: current, transient: page, persisted: false };
  const next = current.map((account) => ({ ...account, pages: [...account.pages] }));
  const index = next.findIndex((account) => activityScope(account) === activityScope(page));
  if (index < 0) next.push({ chainId: page.chainId, safe: page.safe, pages: [page] });
  else {
    const account = next[index];
    if (!account) throw new AppError("The saved Safe snapshot could not be updated.");
    account.pages = [
      ...account.pages.filter((previous) => pageKey(previous) !== pageKey(page)),
      page,
    ];
  }
  try {
    const saved = serialized(next);
    storageOrBrowser(storage).setItem(SAFE_ACTIVITY_KEY, saved.text);
    return { accounts: saved.accounts, persisted: true };
  } catch {
    return {
      accounts: current,
      transient: page,
      persisted: false,
      warning:
        page.rows.length > 0
          ? "This page was not saved. Storage may be full; download or clear a snapshot before importing more."
          : "This source page was not saved. Browser storage may be full; previously saved records are unchanged.",
    };
  }
}

export function removeSafeActivity(
  session: readonly SafeActivityAccount[],
  scope: Scope,
  storage?: ActivityStorage,
): SafeActivityWriteResult {
  const stored = loadSafeActivity(storage);
  const current = stored.warning ? serialized(session).accounts : stored.accounts;
  const remaining = current.filter((account) => activityScope(account) !== activityScope(scope));
  if (!stored.warning) {
    try {
      storageOrBrowser(storage).setItem(SAFE_ACTIVITY_KEY, serialized(remaining).text);
      return { accounts: remaining, persisted: true };
    } catch {
      // Preserve other accounts and report failed cleanup rather than clearing the whole key.
    }
  }
  return {
    accounts: remaining,
    persisted: false,
    warning:
      "This snapshot was cleared from this tab, but browser storage could not be updated. Its saved data may remain after reloading.",
  };
}

/** Latest source observation wins display only; same-nonce different hashes remain separate. */
export function safeActivityRows(account: SafeActivityAccount | undefined) {
  const unique = new Map<string, { row: SafeImportRow; page: SafeImportPage }>();
  for (const page of account?.pages ?? [])
    for (const row of page.rows) {
      const hash = row.proposal.safeTxHash;
      const previous = unique.get(hash);
      if (
        !previous ||
        Date.parse(page.retrievedAt) > Date.parse(previous.page.retrievedAt) ||
        (page.retrievedAt === previous.page.retrievedAt && page.kind === "history")
      )
        unique.set(hash, { row, page });
    }
  return [...unique.values()];
}

function paceSource(milliseconds: number, signal: AbortSignal) {
  return new Promise<void>((finish, fail) => {
    signal.throwIfAborted();
    const stop = () => {
      clearTimeout(timer);
      fail(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      finish();
    }, milliseconds);
    signal.addEventListener("abort", stop, { once: true });
  });
}

/** One explicit group only: no retries, background continuation or account-open fetches. */
export async function readSafeActivityPages(
  inputs: readonly SafeImportQuery[],
  options: {
    signal: AbortSignal;
    onStart?: (query: SafeImportQuery) => void;
    onPage(page: SafeImportPage): boolean;
  },
) {
  if (inputs.length < 1 || inputs.length > 8)
    throw new AppError("Import between 1 and 8 transaction pages at a time.");
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(30_000)]);
  signal.throwIfAborted();
  const queries = inputs.map((query) => safeImportQuerySchema.parse(query));
  if (new Set(queries.map(activityScope)).size > 4)
    throw new AppError("Import transactions for up to 4 Safes at a time.");
  if (
    new Set(queries.map((query) => `${activityScope(query)}:${pageKey(query)}`)).size !==
    queries.length
  )
    throw new AppError("Choose distinct pages for this transaction import.");
  let completed = 0;
  async function visit(index: number): Promise<{ completed: number; stopped: boolean }> {
    signal.throwIfAborted();
    const query = queries[index];
    if (!query) return { completed, stopped: false };
    // Even the first start waits: consecutive explicit groups remain paced without a global cache.
    await paceSource(600, signal);
    signal.throwIfAborted();
    options.onStart?.(query);
    signal.throwIfAborted();
    const page = await api.safeImport(query, signal);
    signal.throwIfAborted();
    completed += 1;
    if (!options.onPage(page) || page.status === "rate_limited" || page.status === "auth_required")
      return { completed, stopped: true };
    return visit(index + 1);
  }
  return visit(0);
}
