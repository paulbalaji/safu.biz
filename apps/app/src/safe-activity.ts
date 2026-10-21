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
export const SAFE_ACTIVITY_LOCK = "safu.safe-activity";
export const MAX_SAFE_ACTIVITY_BYTES = 2 * 1024 * 1024;
export const MAX_SAFE_ACTIVITY_ACCOUNTS = 32;
export const MAX_SAFE_ACTIVITY_ROWS = SAFE_IMPORT_LIMITS.pageSize * SAFE_IMPORT_LIMITS.pages * 2;
const LOCK_WAIT_MS = 1500;
type ActivityStorage = Pick<Storage, "getItem" | "setItem">;
type Scope = Pick<SafeImportPage, "chainId" | "safe">;
const generationSchema = z.union([z.literal("legacy"), z.uuid()]);
export type ActivityGeneration = z.infer<typeof generationSchema>;
interface ActivityLocks {
  request<T>(
    name: string,
    options: { mode: "exclusive"; signal: AbortSignal },
    action: () => T,
  ): Promise<T>;
}
export interface ActivityAccess {
  signal?: AbortSignal;
  storage?: ActivityStorage;
  locks?: ActivityLocks;
}
export interface ActivityFence {
  generation: ActivityGeneration;
  scopeEpoch: ActivityGeneration;
}
export interface ActivityMutation extends ActivityAccess {
  generation: ActivityGeneration;
  /** Omitted only for an untouched legacy scope. */
  scopeEpoch?: ActivityGeneration;
  initialOnly?: boolean;
  /** Exact normalized page zero captured under the per-account refresh lock. */
  refreshPage?: string;
  refreshKind?: SafeImportQuery["kind"];
}
export interface ActivityScopeState extends Scope {
  epoch: ActivityGeneration;
  automatic: boolean;
  pendingRefresh?: {
    checkedAt: number;
    outcome: "unavailable" | "rate_limited" | "auth_required" | "unsupported" | "partial";
  };
  historyRefresh?: ActivityScopeState["pendingRefresh"];
}
export interface SafeActivityAccount extends Scope {
  pages: SafeImportPage[];
}
export interface SafeActivityResult {
  accounts: SafeActivityAccount[];
  generation?: ActivityGeneration;
  warning?: string;
  unreadable?: { raw: string | undefined };
  scopes?: ActivityScopeState[];
}
export interface SafeActivityWriteResult extends SafeActivityResult {
  persisted: boolean;
  transient?: SafeImportPage;
  discarded?: "generation" | "removed" | "scope";
  skipped?: "existing";
}
const pagesSchema = z
  .unknown()
  .refine(
    (value) =>
      Array.isArray(value) &&
      value.length <= MAX_SAFE_ACTIVITY_ACCOUNTS * SAFE_IMPORT_LIMITS.pages * 2,
    {
      abort: true,
    },
  )
  .pipe(z.array(safeImportPageSchema));
const scopeStateSchema = z.strictObject({
  chainId: safeImportQuerySchema.shape.chainId,
  safe: safeImportQuerySchema.shape.safe,
  epoch: generationSchema,
  automatic: z.boolean(),
});
const refreshScopeSchema = scopeStateSchema.extend({
  pendingRefresh: z
    .strictObject({
      checkedAt: z.number().finite().nonnegative(),
      outcome: z.enum(["unavailable", "rate_limited", "auth_required", "unsupported", "partial"]),
    })
    .optional(),
});
const scopeStatesSchema = z
  .unknown()
  .refine((value) => Array.isArray(value) && value.length <= MAX_SAFE_ACTIVITY_ACCOUNTS, {
    abort: true,
  })
  .pipe(z.array(scopeStateSchema))
  .refine(
    (scopes) =>
      new Set(scopes.map((scope) => `${scope.chainId}:${scope.safe}`)).size === scopes.length,
    "Repeated snapshot automation scope",
  );
const refreshScopesSchema = z
  .array(refreshScopeSchema.extend({ historyRefresh: refreshScopeSchema.shape.pendingRefresh }))
  .max(MAX_SAFE_ACTIVITY_ACCOUNTS)
  .refine(
    (scopes) => new Set(scopes.map(activityScope)).size === scopes.length,
    "Repeated snapshot automation scope",
  );
const storedSchema = z.discriminatedUnion("schemaVersion", [
  z.strictObject({
    schemaVersion: z.literal("safu.safe-activity.v4"),
    generation: generationSchema,
    pages: pagesSchema,
    scopes: refreshScopesSchema,
  }),
  z.strictObject({ schemaVersion: z.literal("safu.safe-activity.v1"), pages: pagesSchema }),
  z.strictObject({
    schemaVersion: z.literal("safu.safe-activity.v2"),
    generation: generationSchema,
    pages: pagesSchema,
  }),
  z.strictObject({
    schemaVersion: z.literal("safu.safe-activity.v3"),
    generation: generationSchema,
    pages: pagesSchema,
    scopes: scopeStatesSchema,
  }),
]);
export const activityScope = (scope: Scope) => `${scope.chainId}:${scope.safe}`;
export const activityPageKey = (page: Pick<SafeImportPage, "kind" | "offset" | "nonceFloor">) =>
  `${page.kind}:${page.offset}:${page.nonceFloor ?? "ordinary"}`;

export class ActivityStorageError extends AppError {
  constructor(
    readonly kind: "unavailable" | "generation",
    message: string,
  ) {
    super(message);
  }
}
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
    if (account.pages.some((previous) => activityPageKey(previous) === activityPageKey(page)))
      throw new AppError("The saved transaction snapshot contains repeated pages.");
    if (
      page.nonceFloor !== undefined &&
      account.pages.some((previous) => previous.nonceFloor !== undefined)
    )
      throw new AppError("Only one filtered pending head can be retained per Safe.");
    account.pages.push(page);
    if (
      account.pages.length > SAFE_IMPORT_LIMITS.pages * 2 ||
      account.pages.reduce((count, item) => count + item.rows.length, 0) > MAX_SAFE_ACTIVITY_ROWS
    )
      throw new AppError(`A Safe snapshot can retain up to ${MAX_SAFE_ACTIVITY_ROWS} source rows.`);
  }
  return [...accounts.values()];
}
function serialized(
  accounts: readonly SafeActivityAccount[],
  generation: ActivityGeneration,
  scopes: readonly ActivityScopeState[] = [],
) {
  const value = storedSchema.parse({
    schemaVersion: "safu.safe-activity.v4",
    generation: generationSchema.parse(generation),
    scopes,
    pages: accounts.flatMap((account) => account.pages),
  });
  grouped(value.pages);
  const text = JSON.stringify(value);
  if (text.length > MAX_SAFE_ACTIVITY_BYTES || bytes(text) > MAX_SAFE_ACTIVITY_BYTES)
    throw new AppError("Saved transaction snapshots are full. Download or clear a snapshot first.");
  return { text, accounts: grouped(value.pages), scopes: "scopes" in value ? value.scopes : [] };
}
function parsedStore(text: string | null): SafeActivityResult {
  if (text === null) return { accounts: [], generation: "legacy" };
  if (text.length > MAX_SAFE_ACTIVITY_BYTES || bytes(text) > MAX_SAFE_ACTIVITY_BYTES)
    throw new Error("Oversized stored activity");
  const stored = storedSchema.parse(JSON.parse(text));
  return {
    accounts: grouped(stored.pages),
    generation: stored.schemaVersion === "safu.safe-activity.v1" ? "legacy" : stored.generation,
    scopes: "scopes" in stored ? stored.scopes : [],
  };
}
/** Shape/context validation only. Hydration never migrates or writes. */
export function loadSafeActivity(storage?: ActivityStorage): SafeActivityResult {
  let raw: string | undefined;
  try {
    const text = storageOrBrowser(storage).getItem(SAFE_ACTIVITY_KEY);
    raw = text ?? undefined;
    return parsedStore(text);
  } catch {
    return {
      accounts: [],
      warning:
        "Saved transaction snapshots could not be read. Existing stored data was left unchanged.",
      unreadable: { raw },
    };
  }
}
async function lockedActivity<T>(options: ActivityAccess, action: () => T): Promise<T> {
  options.signal?.throwIfAborted();
  const signal = AbortSignal.any([
    ...(options.signal ? [options.signal] : []),
    AbortSignal.timeout(LOCK_WAIT_MS),
  ]);
  try {
    const locks = options.locks ?? (typeof navigator === "undefined" ? undefined : navigator.locks);
    if (!locks) throw new Error("Web Locks unavailable");
    return await locks.request(SAFE_ACTIVITY_LOCK, { mode: "exclusive", signal }, () => {
      signal.throwIfAborted();
      return action();
    });
  } catch (failure) {
    options.signal?.throwIfAborted();
    if (failure instanceof AppError) throw failure;
    throw new ActivityStorageError(
      "unavailable",
      "Snapshot storage could not be locked. Try again in a supported browser; no unlocked write was made.",
    );
  }
}
function checkedStore(options: ActivityAccess, expected?: ActivityGeneration) {
  const stored = loadSafeActivity(options.storage);
  if (stored.generation === undefined)
    throw new ActivityStorageError(
      "unavailable",
      "Snapshot storage cannot be checked. Repair it before importing or opening indexed transactions.",
    );
  if (expected !== undefined && stored.generation !== expected)
    throw new ActivityStorageError(
      "generation",
      "Imported snapshots changed. Old import work was discarded; request a new import explicitly.",
    );
  return { ...stored, generation: stored.generation };
}
/** Check before avoidable source work, and again inside the final commit lock. */
export function captureActivityGeneration(options: ActivityAccess = {}) {
  return lockedActivity(options, () => checkedStore(options).generation);
}
export function safeActivityScopeState(
  stored: SafeActivityResult,
  scope: Scope,
): ActivityScopeState {
  return (
    stored.scopes?.find((item) => activityScope(item) === activityScope(scope)) ?? {
      chainId: scope.chainId,
      safe: scope.safe,
      epoch: "legacy",
      automatic: true,
    }
  );
}
export function pendingActivityPage(stored: SafeActivityResult, scope: Scope) {
  return activityPage(stored, scope, "pending");
}
export function activityPage(
  stored: SafeActivityResult,
  scope: Scope,
  kind: SafeImportQuery["kind"],
) {
  return stored.accounts
    .find((account) => activityScope(account) === activityScope(scope))
    ?.pages.filter((page) => page.kind === kind && page.offset === 0)
    .toSorted(
      (left, right) =>
        Date.parse(right.retrievedAt) - Date.parse(left.retrievedAt) ||
        Number(left.nonceFloor !== undefined) - Number(right.nonceFloor !== undefined),
    )[0];
}
function checkRefreshPage(
  stored: SafeActivityResult,
  scope: Scope,
  expected: string,
  kind: SafeImportQuery["kind"] = "pending",
) {
  if (JSON.stringify(activityPage(stored, scope, kind)) !== expected)
    throw new ActivityStorageError(
      "generation",
      "The imported queue changed. Its late refresh was discarded.",
    );
}
/** Recheck after a known-job await, before starting avoidable new source work. */
export function checkPendingRefreshFence(
  scope: Scope,
  options: ActivityMutation & { refreshPage: string },
) {
  return lockedActivity(options, () => {
    const stored = checkedStore(options, options.generation);
    checkedScope(stored, scope, options.scopeEpoch ?? "legacy");
    checkRefreshPage(stored, scope, options.refreshPage, options.refreshKind);
    const bookmarks = loadSavedSafes(options.storage);
    if (
      bookmarks.warning ||
      !bookmarks.safes.some((item) => activityScope(item) === activityScope(scope))
    )
      throw new ActivityStorageError("generation", "The Safe is no longer saved.");
  });
}
export function recordPendingRefreshFailure(
  scope: Scope,
  pendingRefresh: NonNullable<ActivityScopeState["pendingRefresh"]>,
  options: ActivityMutation & { refreshPage: string },
) {
  return lockedActivity(options, () => {
    const stored = checkedStore(options, options.generation);
    checkedScope(stored, scope, options.scopeEpoch ?? "legacy");
    checkRefreshPage(stored, scope, options.refreshPage, options.refreshKind);
    const bookmarks = loadSavedSafes(options.storage);
    if (
      bookmarks.warning ||
      !bookmarks.safes.some((item) => activityScope(item) === activityScope(scope))
    )
      throw new ActivityStorageError("generation", "The Safe is no longer saved.");
    const state = safeActivityScopeState(stored, scope);
    const scopes = [
      ...(stored.scopes ?? []).filter((item) => activityScope(item) !== activityScope(scope)),
      {
        ...state,
        [options.refreshKind === "history" ? "historyRefresh" : "pendingRefresh"]: pendingRefresh,
      },
    ];
    const saved = serialized(stored.accounts, stored.generation, scopes);
    storageOrBrowser(options.storage).setItem(SAFE_ACTIVITY_KEY, saved.text);
  });
}
function checkedScope(stored: SafeActivityResult, scope: Scope, epoch: ActivityGeneration) {
  if (safeActivityScopeState(stored, scope).epoch !== epoch)
    throw new ActivityStorageError(
      "generation",
      "This Safe's snapshot import changed. Old work was discarded.",
    );
}
export function captureSafeActivityFence(
  scope: Scope,
  options: ActivityAccess = {},
): Promise<ActivityFence> {
  const parsed = scopeStateSchema
    .pick({ chainId: true, safe: true })
    .parse({ chainId: scope.chainId, safe: scope.safe });
  return lockedActivity(options, () => {
    const stored = checkedStore(options);
    return {
      generation: stored.generation,
      scopeEpoch: safeActivityScopeState(stored, parsed).epoch,
    };
  });
}
export function checkSafeActivityFence(
  scope: Scope,
  fence: ActivityFence,
  options: ActivityAccess = {},
) {
  return lockedActivity(options, () => {
    const stored = checkedStore(options, fence.generation);
    checkedScope(stored, scope, fence.scopeEpoch);
  });
}
export function admitSafeActivityScope(
  scope: Scope,
  fence: ActivityFence,
  admit: () => void,
  options: ActivityAccess = {},
) {
  return lockedActivity(options, () => {
    const stored = checkedStore(options, fence.generation);
    checkedScope(stored, scope, fence.scopeEpoch);
    options.signal?.throwIfAborted();
    admit();
  });
}
/** Explicit Import resumes only this scope; it never changes retained pages. */
export function enableSafeActivityAutomation(
  scope: Scope,
  options: ActivityMutation & { scopeEpoch: ActivityGeneration },
): Promise<ActivityFence> {
  const parsed = scopeStateSchema
    .pick({ chainId: true, safe: true })
    .parse({ chainId: scope.chainId, safe: scope.safe });
  return lockedActivity(options, () => {
    const stored = checkedStore(options, options.generation);
    checkedScope(stored, parsed, options.scopeEpoch);
    const bookmarks = loadSavedSafes(options.storage);
    if (
      bookmarks.warning ||
      !bookmarks.safes.some((saved) => activityScope(saved) === activityScope(parsed))
    )
      throw new ActivityStorageError(
        "unavailable",
        "Save this Safe before importing its transactions.",
      );
    const state = safeActivityScopeState(stored, parsed);
    if (state.automatic) return { generation: stored.generation, scopeEpoch: state.epoch };
    const epoch = generationSchema.parse(crypto.randomUUID());
    const scopes = [
      ...(stored.scopes ?? []).filter((item) => activityScope(item) !== activityScope(parsed)),
      { ...parsed, epoch, automatic: true },
    ];
    const saved = serialized(stored.accounts, stored.generation, scopes);
    storageOrBrowser(options.storage).setItem(SAFE_ACTIVITY_KEY, saved.text);
    return { generation: stored.generation, scopeEpoch: epoch };
  });
}
export function checkActivityGeneration(
  generation: ActivityGeneration,
  options: ActivityAccess = {},
) {
  return lockedActivity(options, () => {
    checkedStore(options, generation);
  });
}
/** No RPC/crypto/UI waits in this callback: admission is ordered with resets. */
export function admitSafeActivity(
  generation: ActivityGeneration,
  admit: () => void,
  options: ActivityAccess = {},
) {
  return lockedActivity(options, () => {
    checkedStore(options, generation);
    options.signal?.throwIfAborted();
    admit();
  });
}
/** Cooperating mutations share a lock; old bundles/external storage writes do not. */
export async function saveSafeActivityPage(
  session: readonly SafeActivityAccount[],
  input: unknown,
  options: ActivityMutation,
): Promise<SafeActivityWriteResult> {
  const page = safeImportPageSchema.parse(input);
  if (bytes(JSON.stringify(page)) > SAFE_IMPORT_LIMITS.responseBytes)
    throw new AppError("This transaction page is too large to retain.");
  const fallback = () => serialized(session, options.generation).accounts;
  try {
    return await lockedActivity(options, () => {
      const observed = loadSafeActivity(options.storage);
      if (observed.generation !== undefined && observed.generation !== options.generation)
        throw new ActivityStorageError(
          "generation",
          "Imported snapshots changed. Old import work was discarded.",
        );
      const bookmarks = loadSavedSafes(options.storage);
      if (bookmarks.warning)
        throw new ActivityStorageError(
          "unavailable",
          "Bookmarks could not be checked. This page is kept only in this tab.",
        );
      if (!bookmarks.safes.some((safe) => activityScope(safe) === activityScope(page)))
        return {
          ...observed,
          accounts: observed.generation === undefined ? fallback() : observed.accounts,
          persisted: false,
          discarded: "removed" as const,
          warning: "This Safe is no longer saved. Its late transaction page was discarded.",
        };
      if (observed.generation === undefined)
        throw new ActivityStorageError("unavailable", "Snapshot storage cannot be checked.");
      const stored = { ...observed, generation: observed.generation };
      if (safeActivityScopeState(stored, page).epoch !== (options.scopeEpoch ?? "legacy"))
        return {
          ...stored,
          persisted: false,
          discarded: "scope" as const,
          warning: "This Safe's snapshot import changed. Its old page was discarded.",
        };
      if (options.refreshPage !== undefined) {
        checkRefreshPage(stored, page, options.refreshPage, options.refreshKind);
        const previous = activityPage(stored, page, options.refreshKind ?? "pending");
        const retrieved = Date.parse(page.retrievedAt);
        if (
          !previous ||
          page.kind !== (options.refreshKind ?? "pending") ||
          page.offset !== 0 ||
          page.status !== "ok" ||
          page.rejected !== 0 ||
          retrieved > Date.now() ||
          retrieved <= Date.parse(previous.retrievedAt)
        )
          return { ...stored, persisted: false, skipped: "existing" as const };
      }
      if (options.initialOnly) {
        if (page.offset !== 0)
          throw new AppError("Only initial pages can use initial-only retention.");
        if (!safeActivityScopeState(stored, page).automatic)
          return {
            ...stored,
            persisted: false,
            discarded: "scope" as const,
            warning: "Automatic import is disabled for this Safe. Import explicitly to resume.",
          };
        if (
          stored.accounts.some(
            (account) =>
              activityScope(account) === activityScope(page) &&
              account.pages.some((previous) => previous.kind === page.kind),
          )
        )
          return { ...stored, persisted: false, skipped: "existing" as const };
      }
      if (
        page.status !== "ok" &&
        stored.accounts.some(
          (account) =>
            activityScope(account) === activityScope(page) &&
            account.pages.some(
              (previous) =>
                activityPageKey(previous) === activityPageKey(page) && previous.status === "ok",
            ),
        )
      )
        return { ...stored, transient: page, persisted: false };
      const next = stored.accounts.map((account) => ({ ...account, pages: [...account.pages] }));
      const account = next.find((entry) => activityScope(entry) === activityScope(page));
      if (account)
        account.pages = [
          ...account.pages.filter((previous) =>
            page.nonceFloor !== undefined
              ? previous.nonceFloor === undefined
              : activityPageKey(previous) !== activityPageKey(page),
          ),
          page,
        ];
      else next.push({ chainId: page.chainId, safe: page.safe, pages: [page] });
      const scopes =
        page.offset === 0 && page.status === "ok"
          ? stored.scopes?.map((state) => {
              if (activityScope(state) !== activityScope(page)) return state;
              const rest = { ...state };
              delete rest[page.kind === "history" ? "historyRefresh" : "pendingRefresh"];
              return rest;
            })
          : stored.scopes;
      const saved = serialized(next, stored.generation, scopes);
      storageOrBrowser(options.storage).setItem(SAFE_ACTIVITY_KEY, saved.text);
      return {
        accounts: saved.accounts,
        generation: stored.generation,
        scopes: saved.scopes,
        persisted: true,
      };
    });
  } catch (failure) {
    // The caller decides whether cancellation was intentional. A returned page
    // remains recoverable when a deadline/read/lock failure prevents committing it.
    const current = loadSafeActivity(options.storage);
    if (
      options.refreshPage !== undefined &&
      JSON.stringify(activityPage(current, page, options.refreshKind ?? "pending")) !==
        options.refreshPage
    )
      return {
        ...current,
        persisted: false,
        discarded: "scope",
        warning: "The imported queue changed. Its late refresh was discarded.",
      };
    if (
      current.generation === options.generation &&
      safeActivityScopeState(current, page).epoch !== (options.scopeEpoch ?? "legacy")
    )
      return {
        ...current,
        persisted: false,
        discarded: "scope",
        warning: "This Safe's snapshot import changed. Its old page was discarded.",
      };
    if (
      (current.generation !== undefined && current.generation !== options.generation) ||
      (failure instanceof ActivityStorageError && failure.kind === "generation")
    )
      return {
        ...current,
        persisted: false,
        discarded: "generation",
        warning:
          "Imported snapshots changed. Old import work was discarded; request a new import explicitly.",
      };
    return {
      accounts: fallback(),
      transient: page,
      persisted: false,
      warning:
        page.rows.length > 0
          ? failure instanceof AppError && !(failure instanceof ActivityStorageError)
            ? `${failure.message} This page is kept only in this tab; download it before continuing.`
            : "This page is kept only in this tab. Storage could not be updated; download it before continuing."
          : "This source page was not saved. Previously saved records are unchanged.",
    };
  }
}
export async function removeSafeActivity(
  session: readonly SafeActivityAccount[],
  scope: Scope,
  options: ActivityMutation & { intent?: "orphan-cleanup" },
): Promise<SafeActivityWriteResult> {
  try {
    return await lockedActivity(options, () => {
      const stored = checkedStore(options, options.generation);
      if (options.scopeEpoch !== undefined) checkedScope(stored, scope, options.scopeEpoch);
      if (options.intent === "orphan-cleanup") {
        const bookmarks = loadSavedSafes(options.storage);
        if (bookmarks.warning)
          return {
            ...stored,
            persisted: false,
            warning:
              "Bookmarks could not be checked. Automatic snapshot cleanup was skipped; stored snapshots were left unchanged.",
          };
        if (bookmarks.safes.some((saved) => activityScope(saved) === activityScope(scope)))
          return { ...stored, persisted: true };
      }
      const remaining = stored.accounts.filter(
        (account) => activityScope(account) !== activityScope(scope),
      );
      const bookmarks = loadSavedSafes(options.storage);
      if (bookmarks.warning)
        throw new ActivityStorageError(
          "unavailable",
          "Bookmarks could not be checked; snapshot cleanup was not confirmed.",
        );
      const bookmarked = bookmarks.safes.some(
        (saved) => activityScope(saved) === activityScope(scope),
      );
      const scopes = (stored.scopes ?? []).filter(
        (item) => activityScope(item) !== activityScope(scope),
      );
      // Removing a bookmark rotates the global fence before pruning its metadata:
      // remove/re-add cannot turn an old scope back into the legacy epoch (ABA).
      const generation = bookmarked
        ? stored.generation
        : generationSchema.parse(crypto.randomUUID());
      if (bookmarked)
        scopes.push({
          chainId: scope.chainId,
          safe: scope.safe,
          epoch: generationSchema.parse(crypto.randomUUID()),
          automatic: false,
        });
      const saved = serialized(remaining, generation, scopes);
      storageOrBrowser(options.storage).setItem(SAFE_ACTIVITY_KEY, saved.text);
      return { accounts: saved.accounts, generation, scopes: saved.scopes, persisted: true };
    });
  } catch (failure) {
    options.signal?.throwIfAborted();
    if (failure instanceof ActivityStorageError && failure.kind === "generation")
      return {
        ...loadSafeActivity(options.storage),
        persisted: false,
        discarded: "generation",
        warning: failure.message,
      };
    const previous = serialized(session, options.generation).accounts;
    return options.intent === "orphan-cleanup"
      ? {
          accounts: previous,
          persisted: false,
          warning:
            "Automatic snapshot cleanup could not be confirmed. Previously displayed snapshots were kept in this tab.",
        }
      : {
          accounts: previous.filter((account) => activityScope(account) !== activityScope(scope)),
          persisted: false,
          warning:
            "This snapshot was cleared from this tab, but browser storage could not be updated. Its saved data may remain after reloading.",
        };
  }
}
export function activityRawBackup(
  raw: string,
): { available: true } | { available: false; reason: string } {
  if (raw.length > MAX_SAFE_ACTIVITY_BYTES)
    return { available: false, reason: "The unreadable data exceeds the 2 MiB backup limit." };
  for (let index = 0; index < raw.length; index++) {
    const code = raw.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = raw.charCodeAt(++index);
      if (!(next >= 0xdc00 && next <= 0xdfff))
        return {
          available: false,
          reason:
            "The unreadable data contains unpaired Unicode surrogates; an exact text backup is unavailable.",
        };
    } else if (code >= 0xdc00 && code <= 0xdfff)
      return {
        available: false,
        reason:
          "The unreadable data contains unpaired Unicode surrogates; an exact text backup is unavailable.",
      };
  }
  return bytes(raw) <= MAX_SAFE_ACTIVITY_BYTES
    ? { available: true }
    : { available: false, reason: "The unreadable data exceeds the 2 MiB backup limit." };
}
export type ActivityResetResult =
  | { status: "reset"; generation: ActivityGeneration }
  | { status: "changed" | "failed" | "unconfirmed"; message: string };
export async function resetUnreadableSafeActivity(
  expected: string,
  options: ActivityAccess = {},
): Promise<ActivityResetResult> {
  let wrote = false;
  try {
    return await lockedActivity(options, () => {
      const storage = storageOrBrowser(options.storage);
      const raw = storage.getItem(SAFE_ACTIVITY_KEY);
      if (raw !== expected)
        return {
          status: "changed" as const,
          message: "Snapshot data changed. Review the current data before confirming a reset.",
        };
      try {
        parsedStore(raw);
        return {
          status: "changed" as const,
          message: "Snapshot data is now readable. It was not reset.",
        };
      } catch {
        /* Explicit confirmation applies only to unreadable exact bytes. */
      }
      const generation = generationSchema.parse(crypto.randomUUID());
      const bookmarks = loadSavedSafes(storage);
      const scopes = bookmarks.safes.map(({ chainId, safe }) => ({
        chainId,
        safe,
        epoch: generation,
        automatic: false,
      }));
      const next = serialized([], generation, scopes).text;
      storage.setItem(SAFE_ACTIVITY_KEY, next);
      wrote = true;
      if (storage.getItem(SAFE_ACTIVITY_KEY) !== next)
        return {
          status: "unconfirmed" as const,
          message:
            "The reset was written but could not be confirmed. Keep your backup and reload before importing again.",
        };
      return { status: "reset" as const, generation };
    });
  } catch {
    return {
      status: wrote ? "unconfirmed" : "failed",
      message: wrote
        ? "The reset was written but could not be confirmed. Keep your backup and reload before importing again."
        : "Imported snapshots could not be reset. No reset was confirmed; the recoverable copy is still kept in this tab.",
    };
  }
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

/** Display eligibility only. Consumed-nonce source records remain stored and directly reviewable. */
export function isActivePending(
  item: { row: SafeImportRow; page: SafeImportPage },
  currentNonce: string | undefined,
  head?: SafeImportPage,
) {
  return (
    item.page.kind === "pending" &&
    !item.row.source.isExecuted &&
    (currentNonce === undefined ||
      BigInt(item.row.proposal.transaction.nonce) >= BigInt(currentNonce)) &&
    !(
      head?.kind === "pending" &&
      head.status === "ok" &&
      head.rejected === 0 &&
      !head.hasMore &&
      head.chainId === item.page.chainId &&
      head.safe === item.page.safe &&
      Date.parse(head.retrievedAt) <= Date.now() &&
      Date.parse(item.page.retrievedAt) < Date.parse(head.retrievedAt) &&
      BigInt(item.row.proposal.transaction.nonce) >= BigInt(head.nonceFloor ?? "0") &&
      !head.rows.some((row) => row.proposal.safeTxHash === item.row.proposal.safeTxHash)
    )
  );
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
    onStart?: (query: SafeImportQuery) => void | Promise<void>;
    onPage(page: SafeImportPage): boolean | Promise<boolean>;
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
    new Set(queries.map((query) => `${activityScope(query)}:${activityPageKey(query)}`)).size !==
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
    await options.onStart?.(query);
    signal.throwIfAborted();
    const page = await api.safeImport(query, signal);
    signal.throwIfAborted();
    completed += 1;
    if (
      !(await options.onPage(page)) ||
      page.status === "rate_limited" ||
      page.status === "auth_required"
    )
      return { completed, stopped: true };
    return visit(index + 1);
  }
  return visit(0);
}
