import { z } from "zod";
import {
  RETAINED_IMPORT_LIMITS as LIMITS,
  retainedCaptureReadSchema,
  retainedImportObjectName,
  type RetainedCaptureStart,
} from "@safu/core/retained-imports";
import type { ImportJobScope } from "@safu/core/import-job";
import type { SafeImportPage } from "@safu/core/safe-import";
import { reserveRetainedImport, type RetainedImportBindings } from "./retained-import-worker.js";
import type { RetainedImportReservation } from "./retained-import-admission.js";

/** Private cursor only: never part of the V1 source-job response. */
export const retainedImportCursorSchema = z.strictObject({
  captureId: z.uuid(),
  capability: z.uuid(),
  expiresAt: z.iso.datetime(),
  reservationId: z.uuid().optional(),
  generation: z.number().int().nonnegative().max(1),
  pages: z.number().int().min(0).max(LIMITS.pagesPerCapture),
  state: z.enum(["pending", "partial", "complete", "disabled", "cancelled"]),
});
type RetainedCaptureRead = z.infer<typeof retainedCaptureReadSchema>;
export type RetainedImportCursor = z.infer<typeof retainedImportCursorSchema>;
export interface RetainedImportSource {
  scope: ImportJobScope;
  generation: number;
  expires: number;
  state: "running" | "complete" | "stopped" | "cancelled";
  pages: readonly SafeImportPage[];
  retention?: RetainedImportCursor;
}
export interface RetainedImportSourceStorage {
  read(): Promise<RetainedImportSource | undefined>;
  save(
    generation: number,
    before: RetainedImportCursor,
    next: RetainedImportCursor,
  ): Promise<boolean>;
}
export interface RetainedImportTransport {
  reserve(
    scope: ImportJobScope,
    expiresAt: string,
    signal: AbortSignal,
  ): Promise<RetainedImportReservation>;
  begin(input: RetainedCaptureStart, signal: AbortSignal): Promise<RetainedCaptureRead>;
  page(
    scope: ImportJobScope,
    cursor: RetainedImportCursor,
    page: SafeImportPage,
    signal: AbortSignal,
  ): Promise<RetainedCaptureRead>;
  finish(
    scope: ImportJobScope,
    cursor: RetainedImportCursor,
    cancel: boolean,
    signal: AbortSignal,
  ): Promise<RetainedCaptureRead>;
}
export function newRetainedImportCursor(now: number): RetainedImportCursor {
  return {
    captureId: crypto.randomUUID(),
    capability: crypto.randomUUID(),
    expiresAt: new Date(now + LIMITS.ttlMs).toISOString(),
    generation: 0,
    pages: 0,
    state: "pending",
  };
}
async function bounded<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new Error("Retained import work stopped"));
    signal.addEventListener("abort", abort, { once: true });
    work.then(
      (result) => {
        signal.removeEventListener("abort", abort);
        if (signal.aborted) abort();
        else resolve(result);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
    if (signal.aborted) abort();
  });
}
async function readResponse(response: Response, signal: AbortSignal): Promise<RetainedCaptureRead> {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error("Retained import unavailable");
  }
  const declared = response.headers.get("content-length");
  if (declared !== null && (!/^[0-9]+$/.test(declared) || Number(declared) > 8192)) {
    await response.body.cancel();
    throw new Error("Retained import response limit");
  }
  const data = new Uint8Array(8192);
  let size = 0;
  await response.body.pipeTo(
    new WritableStream<Uint8Array>({
      write(chunk) {
        if (chunk.byteLength > data.byteLength - size)
          throw new Error("Retained import response limit");
        data.set(chunk, size);
        size += chunk.byteLength;
      },
    }),
    { signal },
  );
  signal.throwIfAborted();
  return retainedCaptureReadSchema.parse(
    JSON.parse(
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(data.subarray(0, size)),
    ),
  );
}
/** Trusted binding-only transport. No public URL, source credential or browser capability. */
export function retainedImportTransport(
  env: RetainedImportBindings,
): RetainedImportTransport | undefined {
  const namespace = env.SAFE_IMPORT_ARCHIVES;
  if (!namespace || !env.SAFE_IMPORT_ARCHIVE_ADMISSION) return undefined;
  const archives = namespace;
  async function post(
    scope: ImportJobScope,
    path: string,
    input: unknown,
    signal: AbortSignal,
    capability?: string,
  ) {
    signal.throwIfAborted();
    const body = JSON.stringify(input);
    if (new TextEncoder().encode(body).byteLength > LIMITS.requestBytes)
      throw new Error("Retained import request limit");
    let received: Response | undefined;
    const request = archives
      .getByName(retainedImportObjectName(scope))
      .fetch(`https://retained${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(capability ? { authorization: `Bearer ${capability}` } : {}),
        },
        body,
        signal,
      })
      .then((reply) => {
        received = reply;
        if (signal.aborted) {
          if (reply.body) void reply.body.cancel().catch(() => {});
          throw new Error("Retained import work stopped");
        }
        return reply;
      });
    try {
      return await readResponse(await bounded(request, signal), signal);
    } catch (error) {
      if (received?.body && !received.body.locked) void received.body.cancel().catch(() => {});
      throw error;
    }
  }
  return {
    reserve: (scope, expiresAt, signal) =>
      bounded(reserveRetainedImport(env, { scope, expiresAt }, signal), signal),
    begin: (input, signal) => post(input.scope, "/internal/captures", input, signal),
    page: (scope, cursor, page, signal) =>
      post(
        scope,
        `/internal/captures/${cursor.captureId}/pages`,
        { generation: cursor.generation, page },
        signal,
        cursor.capability,
      ),
    finish: (scope, cursor, cancel, signal) =>
      post(
        scope,
        `/internal/captures/${cursor.captureId}/${cancel ? "cancel" : "seal"}`,
        { generation: cursor.generation },
        signal,
        cursor.capability,
      ),
  };
}

/** One coalesced background sink; all source pages have already committed. */
export class RetainedImportClient {
  private active: AbortController | undefined;
  private wakeRequested = false;
  private cancelling: Promise<void> | undefined;
  constructor(
    private readonly storage: RetainedImportSourceStorage,
    private readonly transport: RetainedImportTransport,
    private readonly waitUntil: (task: Promise<void>) => void = (task) => {
      void task.catch(() => {});
    },
    private readonly now: () => number = Date.now,
  ) {}

  wake(): void {
    if (this.active) {
      this.wakeRequested = true;
      return;
    }
    const active = new AbortController();
    this.active = active;
    const signal = AbortSignal.any([active.signal, AbortSignal.timeout(5000)]);
    const task = this.run(signal).finally(() => {
      if (this.active !== active) return;
      this.active = undefined;
      if (this.wakeRequested && !active.signal.aborted) {
        this.wakeRequested = false;
        this.wake();
      }
    });
    this.defer(task);
  }

  private defer(task: Promise<void>): void {
    try {
      this.waitUntil(task);
    } catch {
      void task.catch(() => {});
    }
  }

  stop(): void {
    this.wakeRequested = false;
    this.active?.abort();
  }

  cancel(source: RetainedImportSource): void {
    const cursor = source.retention;
    if (!cursor?.reservationId || cursor.state === "complete" || this.cancelling) return;
    const signal = AbortSignal.timeout(5000);
    const task = bounded(this.transport.finish(source.scope, cursor, true, signal), signal)
      .then(
        () => {},
        () => {
          /* The bounded fence is best effort; job generations prevent further source work. */
        },
      )
      .finally(() => {
        if (this.cancelling === task) this.cancelling = undefined;
      });
    this.cancelling = task;
    this.defer(task);
  }

  private async fenceLateBegin(source: RetainedImportSource, signal: AbortSignal): Promise<void> {
    try {
      const latest = await this.storage.read();
      if (
        signal.aborted ||
        !latest ||
        latest.generation !== source.generation ||
        latest.state === "cancelled" ||
        this.now() >= latest.expires
      )
        this.cancel(source);
    } catch {
      this.cancel(source);
    }
  }

  private async current(generation: number, signal: AbortSignal) {
    signal.throwIfAborted();
    const source = await this.storage.read();
    signal.throwIfAborted();
    if (
      !source ||
      source.generation !== generation ||
      source.state === "cancelled" ||
      this.now() >= source.expires ||
      !source.retention ||
      this.now() >= Date.parse(source.retention.expiresAt)
    )
      throw new Error("Retained import source changed");
    return source;
  }

  private async run(signal: AbortSignal): Promise<void> {
    let initial: RetainedImportSource | undefined;
    let attempted: RetainedImportCursor | undefined;
    try {
      initial = await this.storage.read();
      if (!initial?.retention) return;
      const generation = initial.generation;
      const step = async (remaining: number): Promise<void> => {
        if (!remaining) return;
        const source = await this.current(generation, signal);
        const cursor = source.retention;
        if (!cursor || ["complete", "disabled", "cancelled"].includes(cursor.state)) return;
        attempted = cursor;
        let next: RetainedImportCursor;
        if (!cursor.reservationId) {
          // Empty/unsupported accounts must not consume a seven-day capture slot.
          // Later evidence replays the preceding empty pages from cursor zero.
          if (!source.pages.some((page) => page.rows.length > 0)) return;
          const reserved = await bounded(
            this.transport.reserve(source.scope, cursor.expiresAt, signal),
            signal,
          );
          await this.current(generation, signal);
          if (
            reserved.scope.chainId !== source.scope.chainId ||
            reserved.scope.safe !== source.scope.safe ||
            reserved.bytes !== LIMITS.storedBytes ||
            Date.parse(reserved.expiresAt) <= this.now() ||
            Date.parse(reserved.expiresAt) > this.now() + LIMITS.ttlMs
          )
            throw new Error("Retained reservation disagrees");
          next = {
            ...cursor,
            reservationId: reserved.reservationId,
            expiresAt: reserved.expiresAt,
          };
        } else {
          let result: RetainedCaptureRead;
          if (cursor.state === "pending") {
            const beginning = this.transport.begin(
              {
                scope: source.scope,
                captureId: cursor.captureId,
                capability: cursor.capability,
                reservationId: cursor.reservationId,
                expiresAt: cursor.expiresAt,
              },
              signal,
            );
            // If an uncooperative peer acknowledges a begin after cancellation,
            // compensate with an independent fence rather than reviving the job.
            void beginning.then(
              () => this.fenceLateBegin(source, signal),
              () => {},
            );
            result = await bounded(beginning, signal);
            if (
              result.capture.state !== "partial" ||
              result.capture.generation !== cursor.generation
            )
              throw new Error("Retained begin acknowledgment disagrees");
            next = { ...cursor, state: "partial", generation: result.capture.generation };
          } else if (cursor.pages < source.pages.length) {
            const page = source.pages[cursor.pages];
            if (!page) throw new Error("Missing retained source page");
            result = await bounded(this.transport.page(source.scope, cursor, page, signal), signal);
            if (
              result.capture.state !== "partial" ||
              result.capture.generation !== cursor.generation ||
              !result.capture.pages.some(
                (saved) =>
                  saved.kind === page.kind &&
                  saved.offset === page.offset &&
                  saved.retrievedAt === page.retrievedAt &&
                  saved.rows === page.rows.length,
              )
            )
              throw new Error("Retained page acknowledgment disagrees");
            next = { ...cursor, pages: cursor.pages + 1, generation: result.capture.generation };
          } else if (source.state !== "running") {
            result = await bounded(
              this.transport.finish(source.scope, cursor, false, signal),
              signal,
            );
            if (
              result.capture.state !== "complete" ||
              result.capture.generation !== cursor.generation + 1
            )
              throw new Error("Retained seal acknowledgment disagrees");
            next = { ...cursor, state: "complete", generation: result.capture.generation };
          } else return;
          await this.current(generation, signal);
          if (
            result.scope.chainId !== source.scope.chainId ||
            result.scope.safe !== source.scope.safe ||
            result.capture.captureId !== cursor.captureId ||
            result.capture.expiresAt !== cursor.expiresAt
          )
            throw new Error("Retained capture disagrees");
        }
        await this.current(generation, signal);
        if (!(await this.storage.save(generation, cursor, retainedImportCursorSchema.parse(next))))
          return;
        return step(remaining - 1);
      };
      await step(LIMITS.pagesPerCapture + 3);
    } catch {
      if (!initial?.retention) return;
      try {
        const current = await this.storage.read();
        if (
          attempted &&
          current?.retention &&
          current.generation === initial.generation &&
          current.state !== "cancelled" &&
          this.now() < current.expires &&
          JSON.stringify(current.retention) === JSON.stringify(attempted)
        )
          await this.storage.save(current.generation, attempted, {
            ...attempted,
            state: "disabled",
          });
      } catch {
        /* Optional retention cannot change source-job availability on storage failure. */
      }
    }
  }
}
