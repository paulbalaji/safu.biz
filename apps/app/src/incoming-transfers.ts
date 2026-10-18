import {
  safeTransferActivityPageSchema,
  safeTransferActivityQuerySchema,
  type SafeTransferActivityPage,
  type SafeTransferActivityQuery,
} from "@safu/core/safe-transfer-activity";

export const INCOMING_TRANSFER_CACHE_LIMITS = Object.freeze({
  scopes: 32,
  freshMs: 15 * 60_000,
  failureCooldownMs: 60_000,
  deadlineMs: 30_000,
});

export type IncomingTransferLoader = (
  query: SafeTransferActivityQuery,
  signal: AbortSignal,
) => Promise<SafeTransferActivityPage>;
export interface IncomingTransferObservation {
  page: SafeTransferActivityPage;
  stale: boolean;
}

export class IncomingTransferReadError extends Error {
  constructor() {
    super("Recent incoming transfers are unavailable.");
    this.name = "IncomingTransferReadError";
  }
}

interface PendingRead {
  controller: AbortController;
  observers: number;
  promise: Promise<IncomingTransferObservation>;
}
interface CacheEntry {
  page?: SafeTransferActivityPage | undefined;
  acquiredAt?: number | undefined;
  failedAt?: number | undefined;
  pending?: PendingRead | undefined;
  usedAt: number;
}

const scopeKey = (scope: SafeTransferActivityQuery) =>
  `${scope.chainId}:${scope.safe.toLowerCase()}`;
const sameScope = (page: SafeTransferActivityPage, query: SafeTransferActivityQuery) =>
  page.chainId === query.chainId && page.safe === query.safe;

/** Tab-memory source observations. Acquisition time is local monotonic state, never source evidence. */
export class IncomingTransferObservationCache {
  private readonly entries = new Map<string, CacheEntry>();
  constructor(private readonly now: () => number = () => performance.now()) {}

  peek(input: unknown): IncomingTransferObservation | undefined {
    const query = safeTransferActivityQuerySchema.parse(input);
    const entry = this.entries.get(scopeKey(query));
    if (!entry?.page) return;
    entry.usedAt = this.now();
    return {
      page: entry.page,
      stale:
        entry.acquiredAt !== undefined &&
        this.now() - entry.acquiredAt >= INCOMING_TRANSFER_CACHE_LIMITS.freshMs,
    };
  }

  async read(
    input: unknown,
    loader: IncomingTransferLoader,
    observer: AbortSignal,
  ): Promise<IncomingTransferObservation> {
    const query = safeTransferActivityQuerySchema.parse(input);
    observer.throwIfAborted();
    const now = this.now();
    const key = scopeKey(query);
    let entry = this.entries.get(key);
    if (entry?.page && entry.acquiredAt !== undefined) {
      entry.usedAt = now;
      if (now - entry.acquiredAt < INCOMING_TRANSFER_CACHE_LIMITS.freshMs)
        return { page: entry.page, stale: false };
      if (
        entry.failedAt !== undefined &&
        now - entry.failedAt < INCOMING_TRANSFER_CACHE_LIMITS.failureCooldownMs
      )
        return { page: entry.page, stale: true };
    }
    if (
      entry?.failedAt !== undefined &&
      now - entry.failedAt < INCOMING_TRANSFER_CACHE_LIMITS.failureCooldownMs
    ) {
      if (entry.page) return { page: entry.page, stale: entry.page.status === "ok" };
      throw new IncomingTransferReadError();
    }

    if (!entry) {
      if (this.entries.size >= INCOMING_TRANSFER_CACHE_LIMITS.scopes) {
        const settled = [...this.entries].filter(([, candidate]) => !candidate.pending);
        settled.sort((left, right) => left[1].usedAt - right[1].usedAt);
        const oldest = settled[0]?.[0];
        if (oldest === undefined) throw new IncomingTransferReadError();
        this.entries.delete(oldest);
      }
      entry = { usedAt: now };
      this.entries.set(key, entry);
    }
    entry.usedAt = now;
    if (!entry.pending) {
      const operation = new AbortController();
      const deadline = AbortSignal.timeout(INCOMING_TRANSFER_CACHE_LIMITS.deadlineMs);
      const signal = AbortSignal.any([operation.signal, deadline]);
      const selected = entry;
      const promise = Promise.resolve()
        .then(async () => {
          const page = safeTransferActivityPageSchema.parse(await loader(query, signal));
          if (
            signal.aborted ||
            selected.pending?.controller !== operation ||
            !sameScope(page, query)
          )
            throw new IncomingTransferReadError();
          if (
            page.status !== "ok" ||
            ((page.rejected > 0 ||
              page.unsupported > 0 ||
              page.duplicates > 0 ||
              page.conflicts > 0) &&
              selected.page?.status === "ok" &&
              selected.page.rejected === 0 &&
              selected.page.unsupported === 0 &&
              selected.page.duplicates === 0 &&
              selected.page.conflicts === 0)
          ) {
            selected.failedAt = this.now();
            selected.usedAt = this.now();
            if (!selected.page || selected.page.status !== "ok") {
              selected.page = page;
              selected.acquiredAt = undefined;
            }
            return { page: selected.page, stale: selected.page.status === "ok" };
          }
          selected.page = page;
          selected.acquiredAt = this.now();
          selected.failedAt = undefined;
          selected.usedAt = this.now();
          return { page, stale: false };
        })
        .catch(() => {
          if (selected.pending?.controller === operation) selected.failedAt = this.now();
          if (selected.page) return { page: selected.page, stale: true };
          throw new IncomingTransferReadError();
        })
        .finally(() => {
          if (selected.pending?.controller === operation) selected.pending = undefined;
          if (
            !selected.page &&
            selected.failedAt === undefined &&
            !selected.pending &&
            this.entries.get(key) === selected
          )
            this.entries.delete(key);
        });
      entry.pending = { controller: operation, observers: 0, promise };
    }
    const pending = entry.pending;
    pending.observers += 1;
    return new Promise<IncomingTransferObservation>((resolve, reject) => {
      let settled = false;
      const close = () => {
        if (settled) return;
        settled = true;
        observer.removeEventListener("abort", abort);
        pending.observers -= 1;
        if (pending.observers === 0 && entry?.pending === pending) {
          entry.pending = undefined;
          pending.controller.abort();
          if (!entry.page && entry.failedAt === undefined && this.entries.get(key) === entry)
            this.entries.delete(key);
        }
      };
      const abort = () => {
        close();
        reject(new IncomingTransferReadError());
      };
      observer.addEventListener("abort", abort, { once: true });
      pending.promise.then(
        (value) => {
          if (observer.aborted) return abort();
          close();
          resolve(value);
        },
        () => {
          close();
          reject(new IncomingTransferReadError());
        },
      );
      if (observer.aborted) abort();
    });
  }
}

const observations = new IncomingTransferObservationCache();

/** One active selected-History observer. Scope changes and hiding fence late responses. */
export class IncomingTransferController {
  private generation = 0;
  private active: AbortController | undefined;
  constructor(private readonly cache: IncomingTransferObservationCache = observations) {}

  current(input: unknown) {
    return this.cache.peek(input);
  }

  cancel() {
    this.generation += 1;
    this.active?.abort();
    this.active = undefined;
  }

  async read(
    input: unknown,
    loader: IncomingTransferLoader,
    parent?: AbortSignal,
  ): Promise<IncomingTransferObservation | undefined> {
    const query = safeTransferActivityQuerySchema.parse(input);
    this.cancel();
    if (parent?.aborted) return;
    const generation = this.generation;
    const operation = new AbortController();
    this.active = operation;
    const signal = AbortSignal.any([operation.signal, ...(parent === undefined ? [] : [parent])]);
    try {
      const observation = await this.cache.read(query, loader, signal);
      if (
        operation.signal.aborted ||
        parent?.aborted ||
        generation !== this.generation ||
        this.active !== operation
      )
        return;
      return observation;
    } catch {
      if (
        operation.signal.aborted ||
        parent?.aborted ||
        generation !== this.generation ||
        this.active !== operation
      )
        return;
      throw new IncomingTransferReadError();
    } finally {
      if (this.active === operation) this.active = undefined;
    }
  }
}
