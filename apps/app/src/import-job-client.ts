import {
  IMPORT_JOB_LIMITS,
  importJobScopeSchema,
  importJobCreateSchema,
  importJobHandleSchema,
  importJobPageResponseSchema,
  importJobTransferResponseSchema,
  importJobExplanationResponseSchema,
  importJobExplanationQuerySchema,
  historyDiscoveryStop,
  historyDiscoveryAnchorsSchema,
  pendingRefreshPageLimitSchema,
  pendingRefreshStop,
  type ImportJobScope,
  type ImportJobHandle,
  type ImportJobPurpose,
  type ActivityRefreshPages,
  type HistoryDiscoveryOutcome,
} from "@safu/core/import-job";
import {
  safeTransferActivityQuerySchema,
  type SafeTransferActivityPage,
  type SafeTransferActivityQuery,
} from "@safu/core/safe-transfer-activity";
import {
  safeImportQuerySchema,
  safeImportTransactionQuerySchema,
  safeImportTransactionSchema,
  type SafeImportTransactionQuery,
  type SafeImportQuery,
  type SafeImportPage,
} from "@safu/core/safe-import";
import { z } from "zod";
import type { ProposalExplanation } from "@safu/core";

export class ImportJobClientError extends Error {
  constructor() {
    super("Background import could not finish. Try again.");
  }
}
interface Entry {
  handle: Promise<ImportJobHandle>;
  cancelled: boolean;
  known?: ImportJobHandle;
}
const handleStoreSchema = z.strictObject({
  schemaVersion: z.literal("safu.import-job-handles.v1"),
  jobs: z.array(importJobHandleSchema).max(IMPORT_JOB_LIMITS.scopes),
});
const HANDLE_KEY = "safu.import-job-handles.v1";
type HandleStorage = Pick<Storage, "getItem" | "setItem">;
const matches = (a: ImportJobScope, b: ImportJobScope) =>
  a.chainId === b.chainId && a.safe === b.safe;
function observe<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener("abort", abort);
      reject(new ImportJobClientError());
    };
    signal.addEventListener("abort", abort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        if (signal.aborted) reject(new ImportJobClientError());
        else resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
    if (signal.aborted) abort();
  });
}
function wait(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      reject(new ImportJobClientError());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, 1000);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}

/** Tab-only capabilities; view cancellation never cancels shared durable work. */
export function createImportJobClient(
  fetcher: typeof fetch = fetch,
  options: { storage?: HandleStorage | null } = {},
) {
  const entries = new Map<string, Entry>();
  const key = (scope: ImportJobScope) => `${scope.chainId}:${scope.safe.toLowerCase()}`;
  let storage: HandleStorage | undefined;
  let warning: string | undefined;
  const unavailable = () => {
    warning =
      "Background imports are available in this view. Reloading may start a new import because this tab could not save its job reference.";
  };
  try {
    storage =
      options.storage === null
        ? undefined
        : (options.storage ?? (typeof window === "undefined" ? undefined : window.sessionStorage));
    if (!storage) unavailable();
    const text = storage?.getItem(HANDLE_KEY);
    if (text !== null && text !== undefined) {
      if (text.length > 32768 || new TextEncoder().encode(text).byteLength > 32768)
        throw new ImportJobClientError();
      const saved = handleStoreSchema.parse(JSON.parse(text));
      for (const handle of saved.jobs) {
        if (
          Date.parse(handle.expiresAt) <= Date.now() ||
          Date.parse(handle.expiresAt) > Date.now() + IMPORT_JOB_LIMITS.ttlMs + 5000
        )
          continue;
        if (entries.has(key(handle.scope))) throw new ImportJobClientError();
        entries.set(key(handle.scope), {
          handle: Promise.resolve(handle),
          known: handle,
          cancelled: false,
        });
      }
    }
  } catch {
    entries.clear();
    unavailable();
  }
  function persist() {
    try {
      if (!storage) {
        unavailable();
        return;
      }
      const jobs: ImportJobHandle[] = [];
      for (const entry of entries.values())
        if (!entry.cancelled && entry.known && Date.parse(entry.known.expiresAt) > Date.now())
          jobs.push(entry.known);
      const text = JSON.stringify(
        handleStoreSchema.parse({ schemaVersion: "safu.import-job-handles.v1", jobs }),
      );
      if (new TextEncoder().encode(text).byteLength > 32768) throw new ImportJobClientError();
      storage.setItem(HANDLE_KEY, text);
    } catch {
      unavailable();
    }
  }
  async function request(
    path: string,
    signal: AbortSignal,
    init: RequestInit = {},
  ): Promise<unknown> {
    signal.throwIfAborted();
    try {
      const response = await fetcher(path, {
        ...init,
        signal,
        redirect: "error",
        cache: "no-store",
      });
      if (
        !response.ok ||
        response.redirected ||
        response.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json" ||
        !response.body
      ) {
        await response.body?.cancel();
        throw new ImportJobClientError();
      }
      const declared = response.headers.get("content-length");
      if (
        declared !== null &&
        (!/^\d+$/.test(declared) || Number(declared) > IMPORT_JOB_LIMITS.responseBytes)
      ) {
        await response.body.cancel();
        throw new ImportJobClientError();
      }
      const bytes = new Uint8Array(IMPORT_JOB_LIMITS.responseBytes);
      let length = 0;
      await response.body.pipeTo(
        new WritableStream<Uint8Array>({
          write(chunk) {
            if (chunk.byteLength > bytes.length - length) throw new ImportJobClientError();
            bytes.set(chunk, length);
            length += chunk.byteLength;
          },
        }),
        { signal },
      );
      signal.throwIfAborted();
      return JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length)),
      );
    } catch {
      throw new ImportJobClientError();
    }
  }
  async function remove(handle: ImportJobHandle) {
    const signal = AbortSignal.timeout(5000);
    const response = await fetcher(`/api/import-jobs/${handle.jobId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${handle.capability}` },
      signal,
      redirect: "error",
      cache: "no-store",
    });
    await response.body?.cancel();
    if (!response.ok && response.status !== 404 && response.status !== 410)
      throw new ImportJobClientError();
  }
  function entryFor(scope: ImportJobScope): Entry {
    const scopeKey = key(scope);
    for (const [savedKey, entry] of entries)
      if (entry.known && Date.parse(entry.known.expiresAt) <= Date.now()) entries.delete(savedKey);
    const existing = entries.get(scopeKey);
    if (existing) return existing;
    if (entries.size >= IMPORT_JOB_LIMITS.scopes) throw new ImportJobClientError();
    const entry: Entry = {
      cancelled: false,
      handle: Promise.resolve().then(async () => {
        const parsed = importJobHandleSchema.parse(
          await request("/api/import-jobs", AbortSignal.timeout(5000), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(scope),
          }),
        );
        if (
          !matches(parsed.scope, scope) ||
          Date.parse(parsed.expiresAt) <= Date.now() ||
          Date.parse(parsed.expiresAt) > Date.now() + IMPORT_JOB_LIMITS.ttlMs + 5000
        )
          throw new ImportJobClientError();
        entry.known = parsed;
        if (!entry.cancelled && entries.get(scopeKey) === entry) persist();
        return parsed;
      }),
    };
    // Failed creations free their bounded slot; no automatic retry of the request.
    entry.handle.catch(() => {
      if (entries.get(scopeKey) === entry) entries.delete(scopeKey);
    });
    entries.set(scopeKey, entry);
    return entry;
  }
  async function withJob<T>(
    scope: ImportJobScope,
    parent: AbortSignal,
    read: (handle: ImportJobHandle, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const signal = AbortSignal.any([parent, AbortSignal.timeout(30000)]);
    signal.throwIfAborted();
    const entry = entryFor(scope);
    try {
      const handle = await observe(entry.handle, signal);
      if (entry.cancelled || entries.get(key(scope)) !== entry) throw new ImportJobClientError();
      if (Date.parse(handle.expiresAt) <= Date.now()) {
        if (entries.get(key(scope)) === entry) entries.delete(key(scope));
        persist();
        throw new ImportJobClientError();
      }
      return await read(handle, signal);
    } catch {
      throw new ImportJobClientError();
    }
  }
  async function readImportJobPage(
    input: SafeImportQuery,
    signal: AbortSignal,
  ): Promise<SafeImportPage> {
    const query = safeImportQuerySchema.parse(input);
    return withJob(
      importJobScopeSchema.parse(queryScope(query)),
      signal,
      async (handle, operationSignal) => {
        async function poll(attempt: number): Promise<SafeImportPage> {
          if (attempt >= 30) throw new ImportJobClientError();
          const result = importJobPageResponseSchema.parse(
            await request(
              `/api/import-jobs/${handle.jobId}/pages?${new URLSearchParams({ kind: query.kind, offset: String(query.offset) })}`,
              operationSignal,
              { headers: { Authorization: `Bearer ${handle.capability}` } },
            ),
          );
          if (!matches(result.scope, query) || result.expiresAt !== handle.expiresAt)
            throw new ImportJobClientError();
          if (result.page) {
            if (
              result.page.kind !== query.kind ||
              result.page.offset !== query.offset ||
              result.page.nonceFloor !== undefined
            )
              throw new ImportJobClientError();
            return result.page;
          }
          if (result.state !== "running") throw new ImportJobClientError();
          await wait(operationSignal);
          return poll(attempt + 1);
        }
        return poll(0);
      },
    );
  }
  async function pageFromHandle(
    handle: ImportJobHandle,
    signal: AbortSignal,
    kind: SafeImportQuery["kind"] = "pending",
    nonceFloor?: string,
    offset = 0,
  ) {
    const result = importJobPageResponseSchema.parse(
      await request(
        `/api/import-jobs/${handle.jobId}/pages?kind=${kind}&offset=${offset}`,
        signal,
        {
          headers: { Authorization: `Bearer ${handle.capability}` },
        },
      ),
    );
    if (
      !matches(result.scope, handle.scope) ||
      result.expiresAt !== handle.expiresAt ||
      (result.page &&
        (result.page.kind !== kind ||
          result.page.offset !== offset ||
          result.page.nonceFloor !== nonceFloor))
    )
      throw new ImportJobClientError();
    return result;
  }
  /** A missing/expired normal handle must never create a full crawl during refresh. */
  async function readKnownPendingPage(scopeInput: ImportJobScope, signal: AbortSignal) {
    const scope = importJobScopeSchema.parse(scopeInput);
    signal.throwIfAborted();
    const entry = entries.get(key(scope));
    if (!entry || entry.cancelled) return undefined;
    const handle = await observe(entry.handle, signal);
    if (
      entry.cancelled ||
      entries.get(key(scope)) !== entry ||
      Date.parse(handle.expiresAt) <= Date.now()
    )
      return undefined;
    try {
      return (await pageFromHandle(handle, signal)).page;
    } catch {
      signal.throwIfAborted();
      return undefined;
    }
  }
  /** One ephemeral capture; never replaces, persists, or cancels the ordinary job reference. */
  async function withEphemeralJob<T>(
    scopeInput: ImportJobScope,
    purpose: ImportJobPurpose,
    parent: AbortSignal,
    read: (handle: ImportJobHandle, signal: AbortSignal) => Promise<T>,
    nonceFloor?: string,
    historyAnchors?: readonly string[],
    pendingPageLimit?: number,
  ) {
    const scope = importJobScopeSchema.parse(scopeInput);
    const signal = AbortSignal.any([parent, AbortSignal.timeout(30000)]);
    signal.throwIfAborted();
    // Creation owns its short deadline so a late capability can still be deleted
    // after navigation aborts its observer.
    const creating = request("/api/import-jobs", AbortSignal.timeout(5000), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        importJobCreateSchema.parse({
          ...scope,
          purpose,
          ...(nonceFloor !== undefined ? { nonceFloor } : {}),
          ...(historyAnchors !== undefined ? { historyAnchors } : {}),
          ...(pendingPageLimit !== undefined ? { pendingPageLimit } : {}),
        }),
      ),
    }).then((value) => {
      const handle = importJobHandleSchema.parse(value);
      if (
        !matches(handle.scope, scope) ||
        Date.parse(handle.expiresAt) <= Date.now() ||
        Date.parse(handle.expiresAt) > Date.now() + IMPORT_JOB_LIMITS.ttlMs + 5000
      )
        throw new ImportJobClientError();
      return handle;
    });
    try {
      const handle = await observe(creating, signal);
      return await read(handle, signal);
    } finally {
      // Best-effort cancellation clears payloads, also after late creation; the
      // existing TTL removes the tombstone. Never retry source work.
      await creating.then(remove).catch(() => {});
    }
  }
  async function refreshActivityPages(
    scopeInput: ImportJobScope,
    parent: AbortSignal,
    kind: SafeImportQuery["kind"] = "pending",
    nonceFloor?: string,
    historyAnchors: readonly string[] = [],
    caller: AbortSignal = parent,
    pendingPageLimit = 1,
  ): Promise<ActivityRefreshPages> {
    const anchors = historyDiscoveryAnchorsSchema.parse(historyAnchors);
    const limit = pendingRefreshPageLimitSchema.parse(pendingPageLimit);
    if (limit > 1 && (kind !== "pending" || nonceFloor === undefined))
      throw new ImportJobClientError();
    const pendingWindow = kind === "pending" && limit > 1;
    return withEphemeralJob(
      scopeInput,
      kind === "pending" ? "visible-pending-refresh" : "visible-history-discovery",
      parent,
      async (handle, signal) => {
        const pages: SafeImportPage[] = [];
        let terminal: HistoryDiscoveryOutcome | undefined;
        let refusal: Exclude<SafeImportPage["status"], "ok"> | undefined;
        let pendingState: "complete" | "stopped" | "cancelled" | undefined;
        async function poll(attempt: number, offset = 0): Promise<ActivityRefreshPages> {
          if (attempt >= 30) throw new ImportJobClientError();
          const result = await pageFromHandle(handle, signal, kind, nonceFloor, offset);
          signal.throwIfAborted();
          if (result.pendingPageLimit !== (pendingWindow ? limit : undefined))
            throw new ImportJobClientError();
          if (pendingWindow) {
            if (pendingState !== undefined && result.state !== pendingState)
              throw new ImportJobClientError();
            if (result.state !== "running") pendingState = result.state;
          }
          if (kind === "history") {
            if (result.state === "running") {
              if (terminal !== undefined) throw new ImportJobClientError();
            } else {
              if (
                result.discovery === undefined ||
                (result.state === "complete") === (result.discovery === "failure") ||
                (terminal !== undefined && terminal !== result.discovery)
              )
                throw new ImportJobClientError();
              terminal = result.discovery;
            }
          }
          if (result.page) {
            if (kind === "pending") {
              if (result.discovery !== undefined) throw new ImportJobClientError();
              if (!pendingWindow) return { pages: [result.page] };
              if (result.page.status !== "ok") {
                refusal = result.page.status;
                throw new ImportJobClientError();
              }
              const stop = pendingRefreshStop([...pages, result.page], limit, Date.now());
              pages.push(result.page);
              if (stop !== undefined) {
                if (result.state !== "complete") throw new ImportJobClientError();
                return { pages, pendingWindow: { limit, outcome: stop } };
              }
              // Whole-job completion may precede the first poll. Read only its captured prefix.
              if (result.page.nextOffset === null) throw new ImportJobClientError();
              return poll(attempt + 1, result.page.nextOffset);
            }
            if (result.page.status !== "ok") {
              refusal = result.page.status;
              throw new ImportJobClientError();
            }
            const candidate = [...pages, result.page];
            const stop = historyDiscoveryStop(candidate, anchors, Date.now());
            pages.push(result.page);
            if (stop !== undefined) {
              if (result.state !== "complete" || result.discovery !== stop)
                throw new ImportJobClientError();
              return { pages, discovery: { outcome: stop, transport: "job" } };
            }
            // Status describes the whole job. A completed job may already contain
            // later offsets; consume only its exact captured continuation before
            // independently accepting the terminal overlap/end classification.
            const nextOffset = result.page.nextOffset;
            if (nextOffset === null) throw new ImportJobClientError();
            return poll(attempt + 1, nextOffset);
          }
          if (result.state !== "running") throw new ImportJobClientError();
          await wait(signal);
          return poll(attempt + 1, offset);
        }
        try {
          return await poll(0);
        } catch (failure) {
          if (
            (kind === "history" || pendingWindow) &&
            pages.length > 0 &&
            signal.aborted &&
            !caller.aborted &&
            signal.reason instanceof DOMException &&
            signal.reason.name === "TimeoutError"
          )
            return pendingWindow
              ? {
                  pages,
                  pendingWindow: { limit, outcome: "failure", ...(refusal ? { refusal } : {}) },
                }
              : {
                  pages,
                  discovery: {
                    outcome: "failure",
                    transport: "job",
                    ...(refusal ? { refusal } : {}),
                  },
                };
          signal.throwIfAborted();
          if (pendingWindow)
            return {
              pages,
              pendingWindow: { limit, outcome: "failure", ...(refusal ? { refusal } : {}) },
            };
          if (kind === "pending") throw failure;
          return {
            pages,
            discovery: { outcome: "failure", transport: "job", ...(refusal ? { refusal } : {}) },
          };
        }
      },
      nonceFloor,
      kind === "history" ? anchors : undefined,
      pendingWindow ? limit : undefined,
    );
  }
  /** Explicit Review only: one hash-bound read, independent of retained job handles. */
  async function readPendingTransaction(input: SafeImportTransactionQuery, parent: AbortSignal) {
    const query = safeImportTransactionQuerySchema.parse(input);
    const signal = AbortSignal.any([parent, AbortSignal.timeout(5000)]);
    signal.throwIfAborted();
    const values = new URLSearchParams({ chainId: String(query.chainId), safe: query.safe });
    const result = safeImportTransactionSchema.parse(
      await observe(
        request(`/api/safe-import/transactions/${query.safeTxHash}?${values}`, signal),
        signal,
      ),
    );
    signal.throwIfAborted();
    if (
      result.chainId !== query.chainId ||
      result.safe !== query.safe ||
      result.safeTxHash !== query.safeTxHash
    )
      throw new ImportJobClientError();
    return result;
  }
  async function readIncomingTransferPage(
    input: SafeTransferActivityQuery,
    parent: AbortSignal,
  ): Promise<SafeTransferActivityPage> {
    const query = safeTransferActivityQuerySchema.parse(input);
    return withEphemeralJob(query, "visible-incoming-transfers", parent, async (handle, signal) => {
      async function poll(attempt: number): Promise<SafeTransferActivityPage> {
        if (attempt >= 30) throw new ImportJobClientError();
        const result = importJobTransferResponseSchema.parse(
          await request(`/api/import-jobs/${handle.jobId}/transfers`, signal, {
            headers: { Authorization: `Bearer ${handle.capability}` },
          }),
        );
        if (!matches(result.scope, query) || result.expiresAt !== handle.expiresAt)
          throw new ImportJobClientError();
        if (result.page) return result.page;
        if (result.state !== "running") throw new ImportJobClientError();
        await wait(signal);
        return poll(attempt + 1);
      }
      return poll(0);
    });
  }
  async function readImportJobExplanation(
    scopeInput: ImportJobScope,
    hash: string,
    signal: AbortSignal,
  ): Promise<ProposalExplanation | undefined> {
    const scope = importJobScopeSchema.parse(scopeInput);
    const query = importJobExplanationQuerySchema.parse({ hash });
    // Details never starts a job or waits for further backfill by itself.
    if (!entries.has(key(scope))) return undefined;
    return withJob(scope, signal, async (handle, operationSignal) => {
      const result = importJobExplanationResponseSchema.parse(
        await request(
          `/api/import-jobs/${handle.jobId}/explanations?${new URLSearchParams(query)}`,
          operationSignal,
          { headers: { Authorization: `Bearer ${handle.capability}` } },
        ),
      );
      if (
        !matches(result.scope, scope) ||
        result.safeTxHash !== hash ||
        result.expiresAt !== handle.expiresAt
      )
        throw new ImportJobClientError();
      return result.explanation;
    });
  }
  async function cancelImportJob(scopeInput: ImportJobScope, signal?: AbortSignal): Promise<void> {
    const scope = importJobScopeSchema.parse(scopeInput);
    const entry = entries.get(key(scope));
    if (!entry) return;
    entries.delete(key(scope));
    entry.cancelled = true;
    persist();
    const cancelled = entry.handle.then(remove);
    // The physical cancel continues even if its caller leaves the view.
    cancelled.catch(() => {});
    if (signal) await observe(cancelled, signal);
    else await cancelled;
  }
  return {
    readImportJobPage,
    readKnownPendingPage,
    refreshActivityPages,
    readPendingTransaction,
    readIncomingTransferPage,
    readImportJobExplanation,
    cancelImportJob,
    getImportJobPersistenceWarning: () => warning,
  };
}
function queryScope(query: SafeImportQuery): ImportJobScope {
  return { chainId: query.chainId, safe: query.safe };
}
const client = createImportJobClient();
export const readImportJobPage = client.readImportJobPage;
export const readImportJobExplanation = client.readImportJobExplanation;
export const cancelImportJob = client.cancelImportJob;

export const getImportJobPersistenceWarning = client.getImportJobPersistenceWarning;

export const readKnownPendingPage = client.readKnownPendingPage;
export const refreshActivityPages = client.refreshActivityPages;
export const readPendingTransaction = client.readPendingTransaction;
export const readIncomingTransferPage = client.readIncomingTransferPage;
