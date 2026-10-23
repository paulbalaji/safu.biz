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
import {
  historyDiscoveryAnchorsSchema,
  historyDiscoveryStop,
  pendingRefreshStop,
  IMPORT_JOB_LIMITS,
  type ActivityRefreshPages,
} from "@safu/core/import-job";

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
    options:
      | { mode: "exclusive"; signal: AbortSignal; ifAvailable?: never }
      | { mode: "exclusive"; ifAvailable: true; signal?: never },
    action: (lock: Lock | null) => T,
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
  /** Ordinary head identity captured before the paced query starts. */
  ordinaryWindow?: string;
  /** Exact head role/page and ordinary cursor identities captured under the refresh lock. */
  refreshFence?: string;
  refreshKind?: SafeImportQuery["kind"];
}
export interface ActivityScopeState extends Scope {
  epoch: ActivityGeneration;
  automatic: boolean;
  pendingRefresh?:
    | {
        checkedAt: number;
        outcome: "unavailable" | "rate_limited" | "auth_required" | "unsupported" | "partial";
      }
    | undefined;
  historyRefresh?: ActivityScopeState["pendingRefresh"];
  historyDiscovery?:
    | {
        checkpoint: {
          hashes: string[];
          observation: { kind: "history"; offset: 0; retrievedAt: string };
        } | null;
        gap?: { checkedAt: number; outcome: "bounded_incomplete" | "failure" } | undefined;
      }
    | undefined;
}
export interface SafeActivityAccount extends Scope {
  entries: SafeActivityEntry[];
}
export interface SafeActivityEntry {
  role:
    | "ordinary"
    | "latest-history-head"
    | "retained-history"
    | "latest-pending-window"
    | "retained-pending";
  page: SafeImportPage;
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
  transientPages?: SafeImportPage[];
  downloadOnly?: true;
  recoveryFence?: ActivityFence & { refreshFence: string };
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
  .pipe(z.array(safeImportPageSchema))
  .refine(legacyFilteredPages, "Legacy snapshots admit only their original single filtered head");
function legacyFilteredPages(pages: readonly SafeImportPage[]) {
  const filtered = pages.filter((page) => page.nonceFloor !== undefined);
  return (
    filtered.every((page) => page.offset === 0) &&
    new Set(filtered.map((page) => `${page.chainId}:${page.safe}`)).size === filtered.length
  );
}
export const safeActivityEntrySchema = z
  .strictObject({
    role: z.enum([
      "ordinary",
      "latest-history-head",
      "retained-history",
      "latest-pending-window",
      "retained-pending",
    ]),
    page: safeImportPageSchema,
  })
  .refine(
    ({ role, page }) =>
      (role === "ordinary" &&
        (page.nonceFloor === undefined ||
          (page.offset === 0 &&
            (page.status !== "ok" || page.rejected !== 0 || page.duplicates !== 0)))) ||
      ((role === "latest-pending-window" || role === "retained-pending") &&
        page.kind === "pending" &&
        page.status === "ok" &&
        (role === "retained-pending" ||
          (page.nonceFloor !== undefined && page.rejected === 0 && page.duplicates === 0))) ||
      (page.kind === "history" &&
        page.status === "ok" &&
        (role === "latest-history-head" || role === "retained-history") &&
        (role !== "latest-history-head" || (page.offset === 0 && page.rejected === 0))),
    "Observation roles must match their source category and filtered window constraints",
  );
const entriesSchema = z
  .unknown()
  .refine(
    (value) =>
      Array.isArray(value) &&
      value.length <= MAX_SAFE_ACTIVITY_ACCOUNTS * SAFE_IMPORT_LIMITS.pages * 2,
    { abort: true },
  )
  .pipe(z.array(safeActivityEntrySchema));
const legacyEntrySchema = z
  .strictObject({
    role: z.enum(["ordinary", "latest-history-head", "retained-history"]),
    page: safeImportPageSchema,
  })
  .refine(
    ({ role, page }) =>
      role === "ordinary" ||
      (page.kind === "history" &&
        page.status === "ok" &&
        (role !== "latest-history-head" || (page.offset === 0 && page.rejected === 0))),
  );
const legacyEntriesSchema = z
  .unknown()
  .refine(
    (value) =>
      Array.isArray(value) &&
      value.length <= MAX_SAFE_ACTIVITY_ACCOUNTS * SAFE_IMPORT_LIMITS.pages * 2,
    { abort: true },
  )
  .pipe(z.array(legacyEntrySchema))
  .refine(
    (entries) => legacyFilteredPages(entries.map(({ page }) => page)),
    "Legacy snapshots admit only their original single filtered head",
  );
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
const discoveryScopeSchema = refreshScopeSchema.extend({
  historyRefresh: refreshScopeSchema.shape.pendingRefresh,
  historyDiscovery: z
    .strictObject({
      checkpoint: z
        .strictObject({
          hashes: historyDiscoveryAnchorsSchema,
          observation: z.strictObject({
            kind: z.literal("history"),
            offset: z.literal(0),
            retrievedAt: safeImportPageSchema.shape.retrievedAt,
          }),
        })
        .nullable(),
      gap: z
        .strictObject({
          checkedAt: z.number().finite().nonnegative(),
          outcome: z.enum(["bounded_incomplete", "failure"]),
        })
        .optional(),
    })
    .optional(),
});
const discoveryScopesSchema = z
  .array(discoveryScopeSchema)
  .max(MAX_SAFE_ACTIVITY_ACCOUNTS)
  .refine(
    (scopes) => new Set(scopes.map(activityScope)).size === scopes.length,
    "Repeated snapshot automation scope",
  );
const storedSchema = z.discriminatedUnion("schemaVersion", [
  z.strictObject({
    schemaVersion: z.literal("safu.safe-activity.v7"),
    generation: generationSchema,
    entries: entriesSchema,
    scopes: discoveryScopesSchema,
  }),
  z.strictObject({
    schemaVersion: z.literal("safu.safe-activity.v6"),
    generation: generationSchema,
    entries: legacyEntriesSchema,
    scopes: discoveryScopesSchema,
  }),
  z.strictObject({
    schemaVersion: z.literal("safu.safe-activity.v5"),
    generation: generationSchema,
    entries: legacyEntriesSchema,
    scopes: refreshScopesSchema,
  }),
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
/** A source observation is distinct from a pagination slot. Scope belongs to its account. */
export const activityObservationKey = (
  page: Pick<SafeImportPage, "kind" | "offset" | "nonceFloor" | "retrievedAt">,
) => `${activityPageKey(page)}:${page.retrievedAt}`;
/** Every physical observation, including archived History evidence. */
export const activityPages = (account: SafeActivityAccount | undefined) =>
  account?.entries.map(({ page }) => page) ?? [];
/** Only an admitted ordinary source window can supply pagination offsets. */
export const ordinaryActivityPages = (account: SafeActivityAccount | undefined) =>
  account?.entries
    .filter(({ role, page }) => role === "ordinary" && page.nonceFloor === undefined)
    .map(({ page }) => page) ?? [];
/** One admitted filtered source window; archived Pending observations never supply a head/cursor. */
export const latestPendingWindow = (account: SafeActivityAccount | undefined) =>
  account?.entries
    .filter(({ role }) => role === "latest-pending-window")
    .map(({ page }) => page)
    .toSorted((a, b) => a.offset - b.offset) ?? [];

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
function grouped(entries: SafeActivityEntry[]): SafeActivityAccount[] {
  const accounts = new Map<string, SafeActivityAccount>();
  for (const entry of entries) {
    const { page, role } = entry;
    const key = activityScope(page);
    let account = accounts.get(key);
    if (!account) {
      if (accounts.size >= MAX_SAFE_ACTIVITY_ACCOUNTS)
        throw new AppError("There is room for snapshots from 32 Safes. Clear a snapshot first.");
      account = { chainId: page.chainId, safe: page.safe, entries: [] };
      accounts.set(key, account);
    }
    if (
      account.entries.some(
        ({ page: previous }) => activityObservationKey(previous) === activityObservationKey(page),
      )
    )
      throw new AppError("The saved transaction snapshot contains repeated observations.");
    if (
      role === "ordinary" &&
      account.entries.some(
        (previous) =>
          previous.role === "ordinary" && activityPageKey(previous.page) === activityPageKey(page),
      )
    )
      throw new AppError("The saved transaction snapshot contains repeated cursor pages.");
    if (
      role === "latest-history-head" &&
      account.entries.some((previous) => previous.role === role)
    )
      throw new AppError("Only one visible History head can be retained per Safe.");
    if (
      role === "ordinary" &&
      page.nonceFloor !== undefined &&
      account.entries.some(
        (previous) => previous.role === "ordinary" && previous.page.nonceFloor !== undefined,
      )
    )
      throw new AppError(
        "Only the original partial filtered singleton may retain its legacy role.",
      );
    account.entries.push(entry);
    if (
      account.entries.length > SAFE_IMPORT_LIMITS.pages * 2 ||
      account.entries.reduce((count, item) => count + item.page.rows.length, 0) >
        MAX_SAFE_ACTIVITY_ROWS
    )
      throw new AppError(`A Safe snapshot can retain up to ${MAX_SAFE_ACTIVITY_ROWS} source rows.`);
  }
  for (const account of accounts.values()) {
    const window = latestPendingWindow(account);
    // Hydration validates shape/identity, not wall-clock freshness. Admission checks now separately.
    if (window.length) pendingRefreshStop(window, window.length, Number.POSITIVE_INFINITY);
  }
  return [...accounts.values()];
}
function serialized(
  accounts: readonly SafeActivityAccount[],
  generation: ActivityGeneration,
  scopes: readonly ActivityScopeState[] = [],
) {
  const value = storedSchema.parse({
    schemaVersion: "safu.safe-activity.v7",
    generation: generationSchema.parse(generation),
    scopes,
    entries: accounts.flatMap((account) => account.entries),
  });
  if (value.schemaVersion !== "safu.safe-activity.v7") throw new Error("Invalid activity version");
  grouped(value.entries);
  const text = JSON.stringify(value);
  if (text.length > MAX_SAFE_ACTIVITY_BYTES || bytes(text) > MAX_SAFE_ACTIVITY_BYTES)
    throw new AppError("Saved transaction snapshots are full. Download or clear a snapshot first.");
  return { text, accounts: grouped(value.entries), scopes: value.scopes };
}
function parsedStore(text: string | null): SafeActivityResult {
  if (text === null) return { accounts: [], generation: "legacy" };
  if (text.length > MAX_SAFE_ACTIVITY_BYTES || bytes(text) > MAX_SAFE_ACTIVITY_BYTES)
    throw new Error("Oversized stored activity");
  const stored = storedSchema.parse(JSON.parse(text));
  const entries =
    "entries" in stored
      ? stored.entries
      : stored.pages.map((page) => ({ role: "ordinary" as const, page }));
  const hydrated =
    stored.schemaVersion === "safu.safe-activity.v7"
      ? entries
      : entries.map((entry) =>
          entry.page.nonceFloor !== undefined &&
          entry.page.status === "ok" &&
          entry.page.rejected === 0 &&
          entry.page.duplicates === 0
            ? { role: "latest-pending-window" as const, page: entry.page }
            : entry,
        );
  return {
    accounts: grouped(hydrated),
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
export function pendingActivityWindow(
  stored: SafeActivityResult,
  scope: Scope,
  transient: readonly SafeImportPage[] = [],
) {
  const account = stored.accounts.find((item) => activityScope(item) === activityScope(scope));
  const head = activityPage(stored, scope, "pending", transient[0]);
  if (!head) return [];
  if (transient[0] === head) return [...transient];
  const window = latestPendingWindow(account);
  return window[0] === head ? window : [head];
}
export function activityPage(
  stored: SafeActivityResult,
  scope: Scope,
  kind: SafeImportQuery["kind"],
  transient?: SafeImportPage,
) {
  const head = activityHeadEntry(stored, scope, kind)?.page;
  return transient?.status === "ok" &&
    transient.offset === 0 &&
    transient.kind === kind &&
    activityScope(transient) === activityScope(scope) &&
    (!head || Date.parse(transient.retrievedAt) > Date.parse(head.retrievedAt))
    ? transient
    : head;
}
function activityHeadEntry(
  stored: SafeActivityResult,
  scope: Scope,
  kind: SafeImportQuery["kind"],
) {
  return stored.accounts
    .find((account) => activityScope(account) === activityScope(scope))
    ?.entries.filter(
      ({ role, page }) =>
        role !== "retained-history" &&
        role !== "retained-pending" &&
        page.kind === kind &&
        page.offset === 0,
    )
    .toSorted(
      (left, right) =>
        Date.parse(right.page.retrievedAt) - Date.parse(left.page.retrievedAt) ||
        Number(left.page.nonceFloor !== undefined) - Number(right.page.nonceFloor !== undefined),
    )[0];
}
export function activityRefreshFence(
  stored: SafeActivityResult,
  scope: Scope,
  kind: SafeImportQuery["kind"],
) {
  const account = stored.accounts.find((item) => activityScope(item) === activityScope(scope));
  return JSON.stringify({
    head: activityHeadEntry(stored, scope, kind) ?? null,
    ...(kind === "pending" ? { window: latestPendingWindow(account) } : {}),
    cursors: ordinaryActivityPages(account)
      .filter((page) => page.kind === kind)
      .map(activityObservationKey)
      .sort(),
    ...(kind === "history"
      ? { discovery: safeActivityScopeState(stored, scope).historyDiscovery ?? null }
      : {}),
  });
}
function historyCheckpoint(page: SafeImportPage) {
  return {
    hashes: page.rows.map((row) => row.proposal.safeTxHash),
    observation: { kind: "history" as const, offset: 0 as const, retrievedAt: page.retrievedAt },
  };
}
/** Initialize only at admitted source work, never during hydration or from an incomplete head. */
export function admitHistoryDiscovery(
  scope: Scope,
  options: ActivityMutation & { refreshFence: string },
) {
  return lockedActivity(options, () => {
    const stored = checkedStore(options, options.generation);
    checkedScope(stored, scope, options.scopeEpoch ?? "legacy");
    checkRefreshFence(stored, scope, options.refreshFence, "history");
    const state = safeActivityScopeState(stored, scope);
    if (!state.automatic)
      throw new ActivityStorageError("generation", "Automatic import is paused.");
    if (!state.historyDiscovery) {
      const account = stored.accounts.find((item) => activityScope(item) === activityScope(scope));
      const seed = ordinaryActivityPages(account).find(
        (page) =>
          page.kind === "history" &&
          page.offset === 0 &&
          page.status === "ok" &&
          page.rejected === 0 &&
          page.duplicates === 0 &&
          Date.parse(page.retrievedAt) <= Date.now(),
      );
      const scopes = [
        ...(stored.scopes ?? []).filter((item) => activityScope(item) !== activityScope(scope)),
        { ...state, historyDiscovery: { checkpoint: seed ? historyCheckpoint(seed) : null } },
      ];
      const saved = serialized(stored.accounts, stored.generation, scopes);
      storageOrBrowser(options.storage).setItem(SAFE_ACTIVITY_KEY, saved.text);
      return {
        hashes: seed ? historyCheckpoint(seed).hashes : [],
        refreshFence: activityRefreshFence({ ...stored, scopes: saved.scopes }, scope, "history"),
      };
    }
    return {
      hashes: state.historyDiscovery.checkpoint?.hashes ?? [],
      refreshFence: options.refreshFence,
    };
  });
}
function ordinaryWindow(stored: SafeActivityResult, scope: Scope, kind: SafeImportQuery["kind"]) {
  const account = stored.accounts.find(
    (candidate) => activityScope(candidate) === activityScope(scope),
  );
  return JSON.stringify(
    ordinaryActivityPages(account)
      .filter((page) => page.kind === kind && page.offset === 0)
      .toSorted((left, right) => activityPageKey(left).localeCompare(activityPageKey(right))),
  );
}
export function captureSafeActivityWindow(
  query: Pick<SafeImportQuery, "chainId" | "safe" | "kind">,
  fence: ActivityFence,
  options: ActivityAccess = {},
) {
  return lockedActivity(options, () => {
    const stored = checkedStore(options, fence.generation);
    checkedScope(stored, query, fence.scopeEpoch);
    return { ...fence, ordinaryWindow: ordinaryWindow(stored, query, query.kind) };
  });
}
export function checkSafeActivityWindow(
  query: Pick<SafeImportQuery, "chainId" | "safe" | "kind">,
  fence: ActivityFence & { ordinaryWindow: string },
  options: ActivityAccess = {},
) {
  return lockedActivity(options, () => {
    const stored = checkedStore(options, fence.generation);
    checkedScope(stored, query, fence.scopeEpoch);
    if (ordinaryWindow(stored, query, query.kind) !== fence.ordinaryWindow)
      throw new AppError(
        "The ordinary import window changed. Request its current page explicitly.",
      );
  });
}
function checkRefreshFence(
  stored: SafeActivityResult,
  scope: Scope,
  expected: string,
  kind: SafeImportQuery["kind"] = "pending",
) {
  if (activityRefreshFence(stored, scope, kind) !== expected)
    throw new ActivityStorageError(
      "generation",
      "The imported queue changed. Its late refresh was discarded.",
    );
}
/** Recheck after a known-job await, before starting avoidable new source work. */
export function checkPendingRefreshFence(
  scope: Scope,
  options: ActivityMutation & { refreshFence: string },
) {
  return lockedActivity(options, () => {
    const stored = checkedStore(options, options.generation);
    checkedScope(stored, scope, options.scopeEpoch ?? "legacy");
    checkRefreshFence(stored, scope, options.refreshFence, options.refreshKind);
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
  options: ActivityMutation & { refreshFence: string },
) {
  return lockedActivity(options, () => {
    const stored = checkedStore(options, options.generation);
    checkedScope(stored, scope, options.scopeEpoch ?? "legacy");
    checkRefreshFence(stored, scope, options.refreshFence, options.refreshKind);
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
        ...(options.refreshKind === "history" && state.historyDiscovery
          ? {
              historyDiscovery: {
                ...state.historyDiscovery,
                gap: { checkedAt: pendingRefresh.checkedAt, outcome: "failure" as const },
              },
            }
          : {}),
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
function replaceActivityEntry(
  previous: readonly SafeActivityEntry[],
  page: SafeImportPage,
  role: SafeActivityEntry["role"],
): SafeActivityEntry[] {
  const identity = activityObservationKey(page);
  const matching = previous.find((entry) => activityObservationKey(entry.page) === identity);
  if (matching && JSON.stringify(matching.page) !== JSON.stringify(page))
    throw new AppError("This source observation changed without a new retrieval identity.");
  const startsHistoryWindow =
    role === "ordinary" &&
    page.kind === "history" &&
    page.offset === 0 &&
    matching?.role !== "ordinary";
  const displaced: SafeActivityEntry[] = [];
  const next = previous.filter((entry) => {
    const replaces =
      entry === matching ||
      (role === "latest-history-head" && entry.role === role) ||
      (role === "ordinary" &&
        entry.role === "ordinary" &&
        ((startsHistoryWindow && entry.page.kind === "history") ||
          (page.nonceFloor !== undefined
            ? entry.page.nonceFloor !== undefined
            : activityPageKey(entry.page) === activityPageKey(page)))) ||
      (role === "ordinary" &&
        page.kind === "history" &&
        page.offset === 0 &&
        entry.role === "latest-history-head" &&
        Date.parse(entry.page.retrievedAt) <= Date.parse(page.retrievedAt));
    if (replaces) displaced.push(entry);
    return !replaces;
  });
  // An ordinary zero can also be the newest display head, with one physical storage charge.
  next.push({ role: matching?.role === "ordinary" ? "ordinary" : role, page });
  const observedHistory = new Set(
    next.flatMap((entry) =>
      entry.page.kind === "history" ? entry.page.rows.map((row) => row.proposal.safeTxHash) : [],
    ),
  );
  for (const entry of displaced.toSorted(
    (left, right) => Date.parse(right.page.retrievedAt) - Date.parse(left.page.retrievedAt),
  )) {
    if (
      entry.page.kind === "history" &&
      entry.page.rows.some((row) => !observedHistory.has(row.proposal.safeTxHash))
    ) {
      next.push({ role: "retained-history", page: entry.page });
      for (const row of entry.page.rows) observedHistory.add(row.proposal.safeTxHash);
    }
  }
  return next;
}
function retainActivityReferences(
  entries: SafeActivityEntry[],
  window: readonly SafeImportPage[],
  kind: SafeImportQuery["kind"],
) {
  const archiveRole = kind === "history" ? "retained-history" : "retained-pending";
  const current = new Set(window.map(activityObservationKey));
  const fixed = entries.filter(
    (entry) => entry.role !== archiveRole || current.has(activityObservationKey(entry.page)),
  );
  const seen = new Set(
    fixed
      .filter(({ page }) => page.kind === kind)
      .flatMap(({ page }) => page.rows.map((row) => row.proposal.safeTxHash)),
  );
  for (const entry of entries
    .filter((candidateValue) => !fixed.includes(candidateValue))
    .toSorted((a, b) => Date.parse(b.page.retrievedAt) - Date.parse(a.page.retrievedAt))) {
    if (entry.page.rows.some((row) => !seen.has(row.proposal.safeTxHash))) {
      fixed.push(entry);
      for (const row of entry.page.rows) seen.add(row.proposal.safeTxHash);
    }
  }
  return fixed;
}
function replacePendingWindow(previous: readonly SafeActivityEntry[], pages: SafeImportPage[]) {
  const incoming = new Map(pages.map((page) => [activityObservationKey(page), page]));
  for (const entry of previous) {
    const matching = incoming.get(activityObservationKey(entry.page));
    if (matching && JSON.stringify(matching) !== JSON.stringify(entry.page))
      throw new AppError("This source observation changed without a new retrieval identity.");
  }
  const displaced = previous.filter(
    ({ role, page }) =>
      role === "latest-pending-window" || (role === "ordinary" && page.nonceFloor !== undefined),
  );
  const next = previous.filter(
    (entry) => !displaced.includes(entry) && !incoming.has(activityObservationKey(entry.page)),
  );
  for (const page of pages) next.push({ role: "latest-pending-window", page });
  for (const entry of displaced)
    if (entry.page.status === "ok" && !incoming.has(activityObservationKey(entry.page)))
      next.push({ role: "retained-pending", page: entry.page });
  return retainActivityReferences(next, pages, "pending");
}
/** Cooperating mutations share a lock; old bundles/external storage writes do not. */
export async function saveSafeActivityPage(
  session: readonly SafeActivityAccount[],
  input: unknown,
  options: ActivityMutation,
): Promise<SafeActivityWriteResult> {
  return saveActivityObservations(session, [safeImportPageSchema.parse(input)], options);
}
export async function saveHistoryDiscoveryPages(
  session: readonly SafeActivityAccount[],
  window: ActivityRefreshPages,
  options: ActivityMutation & { refreshFence: string },
): Promise<SafeActivityWriteResult> {
  if (
    !window.discovery ||
    window.pages.length === 0 ||
    window.pages.length > IMPORT_JOB_LIMITS.pagesPerKind
  )
    throw new AppError("History discovery did not return a bounded source window.");
  const pages = window.pages.map((input) => safeImportPageSchema.parse(input));
  historyDiscoveryStop(pages, [], Date.now());
  return saveActivityObservations(session, pages, options, window.discovery);
}
export async function savePendingWindowPages(
  session: readonly SafeActivityAccount[],
  window: ActivityRefreshPages,
  options: ActivityMutation & { refreshFence: string },
) {
  if (!window.pendingWindow || !window.pages.length || window.discovery)
    throw new AppError("Pending refresh did not return its bounded source window.");
  const pages = window.pages.map((input) => safeImportPageSchema.parse(input));
  pendingRefreshStop(pages, window.pendingWindow.limit, Date.now());
  return saveActivityObservations(session, pages, options, undefined, window.pendingWindow);
}
async function saveActivityObservations(
  session: readonly SafeActivityAccount[],
  pages: SafeImportPage[],
  options: ActivityMutation,
  discovery?: NonNullable<ActivityRefreshPages["discovery"]>,
  pendingWindow?: NonNullable<ActivityRefreshPages["pendingWindow"]>,
): Promise<SafeActivityWriteResult> {
  const page = pages[0];
  if (!page) throw new AppError("A source observation is required.");
  if (pages.some((item) => bytes(JSON.stringify(item)) > SAFE_IMPORT_LIMITS.responseBytes))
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
      if (
        options.ordinaryWindow !== undefined &&
        ordinaryWindow(stored, page, page.kind) !== options.ordinaryWindow
      )
        return {
          ...stored,
          persisted: false,
          discarded: "scope" as const,
          warning: "The ordinary import window changed. Its old page was discarded.",
        };
      if (options.refreshFence !== undefined) {
        checkRefreshFence(stored, page, options.refreshFence, options.refreshKind);
        const previous = activityPage(stored, page, options.refreshKind ?? "pending");
        const retrieved = Date.parse(page.retrievedAt);
        if (
          !previous ||
          page.kind !== (options.refreshKind ?? "pending") ||
          page.offset !== 0 ||
          page.status !== "ok" ||
          page.rejected !== 0 ||
          page.duplicates !== 0 ||
          retrieved > Date.now() ||
          retrieved <= Date.parse(previous.retrievedAt)
        )
          return { ...stored, persisted: false, skipped: "existing" as const };
      }
      if (pendingWindow) {
        if (options.refreshFence === undefined || options.refreshKind === "history")
          throw new AppError("Pending refresh requires its admitted source fence.");
        const stop = pendingRefreshStop(pages, pendingWindow.limit, Date.now());
        if (pendingWindow.outcome !== "failure" && stop !== pendingWindow.outcome)
          throw new AppError("Pending refresh completion disagrees with its exact source pages.");
        if (pendingWindow.outcome === "failure") {
          const state = safeActivityScopeState(stored, page);
          const scopes = [
            ...(stored.scopes ?? []).filter((item) => activityScope(item) !== activityScope(page)),
            {
              ...state,
              pendingRefresh: {
                checkedAt: Date.now(),
                outcome: pendingWindow.refusal ?? ("unavailable" as const),
              },
            },
          ];
          const saved = serialized(stored.accounts, stored.generation, scopes);
          storageOrBrowser(options.storage).setItem(SAFE_ACTIVITY_KEY, saved.text);
          return {
            ...stored,
            accounts: saved.accounts,
            scopes: saved.scopes,
            persisted: true,
            transientPages: pages,
            downloadOnly: true as const,
            warning:
              "Queue refresh stopped early. Saved observations are unchanged; received source pages are available to download.",
          };
        }
      }
      let discoveryState = safeActivityScopeState(stored, page).historyDiscovery;
      if (discovery) {
        if (
          !discoveryState ||
          options.refreshKind !== "history" ||
          options.refreshFence === undefined
        )
          throw new AppError("History discovery requires its admitted checkpoint fence.");
        const stop = historyDiscoveryStop(
          pages,
          discoveryState.checkpoint?.hashes ?? [],
          Date.now(),
        );
        if (
          (discovery.outcome === "checkpoint_overlap" || discovery.outcome === "source_end") &&
          stop !== discovery.outcome
        )
          throw new AppError("History discovery completion disagrees with its exact source pages.");
        if (
          discovery.outcome === "bounded_incomplete" &&
          discovery.transport === "job" &&
          pages.length !== IMPORT_JOB_LIMITS.pagesPerKind
        )
          throw new AppError("History discovery stopped before its stated page bound.");
        discoveryState =
          discovery.outcome === "checkpoint_overlap" || discovery.outcome === "source_end"
            ? { checkpoint: historyCheckpoint(page) }
            : {
                checkpoint: discoveryState.checkpoint,
                gap: { checkedAt: Date.now(), outcome: discovery.outcome },
              };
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
              ordinaryActivityPages(account).some((previous) => previous.kind === page.kind),
          )
        )
          return { ...stored, persisted: false, skipped: "existing" as const };
      }
      if (
        page.status !== "ok" &&
        stored.accounts.some(
          (account) =>
            activityScope(account) === activityScope(page) &&
            ordinaryActivityPages(account).some(
              (previous) =>
                activityPageKey(previous) === activityPageKey(page) && previous.status === "ok",
            ),
        )
      )
        return { ...stored, transientPages: pages, persisted: false };
      const next = stored.accounts.map((account) => ({
        ...account,
        entries: [...account.entries],
      }));
      const account = next.find((entry) => activityScope(entry) === activityScope(page));
      const role =
        options.refreshFence !== undefined && page.kind === "history"
          ? "latest-history-head"
          : page.nonceFloor !== undefined &&
              page.status === "ok" &&
              page.rejected === 0 &&
              page.duplicates === 0
            ? "latest-pending-window"
            : "ordinary";
      if (account) {
        if (role === "latest-pending-window")
          account.entries = replacePendingWindow(account.entries, pages);
        else {
          account.entries = replaceActivityEntry(account.entries, page, role);
          for (const continuation of pages.slice(1))
            account.entries = replaceActivityEntry(
              account.entries,
              continuation,
              "retained-history",
            );
          if (discovery)
            account.entries = retainActivityReferences(account.entries, pages, "history");
        }
      } else next.push({ chainId: page.chainId, safe: page.safe, entries: [{ role, page }] });
      const scopes =
        page.offset === 0 && page.status === "ok"
          ? stored.scopes?.map((state) => {
              if (activityScope(state) !== activityScope(page)) return state;
              const rest = { ...state };
              if (discovery?.outcome === "failure")
                rest.historyRefresh = {
                  checkedAt: Date.now(),
                  outcome: discovery.refusal ?? "unavailable",
                };
              else delete rest[page.kind === "history" ? "historyRefresh" : "pendingRefresh"];
              if (discoveryState) rest.historyDiscovery = discoveryState;
              // A new ordinary History window invalidates the old discovery anchor.
              if (!discovery && page.kind === "history" && role === "ordinary")
                delete rest.historyDiscovery;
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
      options.ordinaryWindow !== undefined &&
      current.generation === options.generation &&
      safeActivityScopeState(current, page).epoch === (options.scopeEpoch ?? "legacy") &&
      ordinaryWindow(current, page, page.kind) !== options.ordinaryWindow
    )
      return {
        ...current,
        persisted: false,
        discarded: "scope",
        warning: "The ordinary import window changed. Its old page was discarded.",
      };
    if (
      options.refreshFence !== undefined &&
      activityRefreshFence(current, page, options.refreshKind ?? "pending") !== options.refreshFence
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
      transientPages: pages,
      ...(pendingWindow?.outcome === "failure" ? { downloadOnly: true as const } : {}),
      persisted: false,
      warning:
        discovery !== undefined || pendingWindow !== undefined || page.rows.length > 0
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

/** A download may release protection only for the complete still-owned observation set. */
export function matchesRetainedActivityPages(
  retained: readonly SafeImportPage[],
  downloaded: readonly SafeImportPage[],
) {
  return (
    retained.length > 0 &&
    retained.length === downloaded.length &&
    retained.every((page, index) => page === downloaded[index])
  );
}

/** Latest observation within the requested view wins display only, never Safe authority.
 * Omitting kind preserves the cross-category pending/reconciliation projection. */
export function safeActivityRows(
  account: SafeActivityAccount | undefined,
  transient?: readonly SafeImportPage[],
  kind?: SafeImportQuery["kind"],
) {
  const unique = new Map<string, { row: SafeImportRow; page: SafeImportPage }>();
  let pages = activityPages(account);
  for (const page of transient ?? [])
    if (
      page.status === "ok" &&
      (!account || activityScope(account) === activityScope(page)) &&
      !pages.some((previous) => activityObservationKey(previous) === activityObservationKey(page))
    ) {
      // A transient pending page has the same query-slot replacement semantics as persistence.
      // History instead preserves prior observations; it never manufactures one unioned source page.
      if (page.kind === "pending")
        pages = pages.filter((previous) => activityPageKey(previous) !== activityPageKey(page));
      pages.push(page);
    }
  for (const page of pages.filter((snapshot) => kind === undefined || snapshot.kind === kind))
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
  window: readonly SafeImportPage[] = [],
) {
  const head = window[0];
  let complete = false;
  if (head?.nonceFloor !== undefined) {
    try {
      complete = pendingRefreshStop(window, window.length, Date.now()) === "source_end";
    } catch {
      complete = false;
    }
  } else
    complete =
      window.length === 1 &&
      head?.status === "ok" &&
      head.rejected === 0 &&
      head.duplicates === 0 &&
      !head.hasMore;
  return (
    item.page.kind === "pending" &&
    !item.row.source.isExecuted &&
    (currentNonce === undefined ||
      BigInt(item.row.proposal.transaction.nonce) >= BigInt(currentNonce)) &&
    !(
      head?.kind === "pending" &&
      head.status === "ok" &&
      complete &&
      head.chainId === item.page.chainId &&
      head.safe === item.page.safe &&
      Date.parse(head.retrievedAt) <= Date.now() &&
      Date.parse(item.page.retrievedAt) < Date.parse(head.retrievedAt) &&
      BigInt(item.row.proposal.transaction.nonce) >= BigInt(head.nonceFloor ?? "0") &&
      !window.some((page) =>
        page.rows.some((row) => row.proposal.safeTxHash === item.row.proposal.safeTxHash),
      )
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
