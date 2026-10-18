import { z } from "zod";
import {
  RETAINED_IMPORT_LIMITS as LIMITS,
  parseRetainedImportPageWithDigest,
  retainedCaptureFenceSchema,
  retainedCaptureIdSchema,
  retainedCaptureListSchema,
  retainedCaptureReadSchema,
  retainedCaptureStartSchema,
  retainedImportScopeSchema,
  retainedPageQuerySchema,
  retainedPageWriteSchema,
  retainedProposalHashSchema,
  retainedTransactionQuerySchema,
  retainedTransactionReadSchema,
  type RetainedCaptureDescriptor,
  type RetainedCaptureStart,
  type RetainedImportScope,
} from "@safu/core/retained-imports";
import type { SafeImportPage } from "@safu/core/safe-import";

export type CaptureFence = Pick<RetainedCaptureStart, "capability" | "expiresAt"> & {
  generation: number;
  state: RetainedCaptureDescriptor["state"];
};
export interface CaptureResult {
  scope: RetainedImportScope;
  capture: RetainedCaptureDescriptor;
}
export interface RetainedImportStorage {
  create(
    input: RetainedCaptureStart,
    now: () => number,
    signal: AbortSignal,
  ): Promise<RetainedCaptureDescriptor>;
  append(input: {
    captureId: string;
    generation: number;
    authorization: string | null;
    now: () => number;
    page: SafeImportPage;
    digest: string;
    pageBytes: number;
    signal: AbortSignal;
  }): Promise<CaptureResult>;
  finish(input: {
    captureId: string;
    generation: number;
    authorization: string | null;
    now: () => number;
    cancel: boolean;
    signal: AbortSignal;
  }): Promise<CaptureResult>;
  list(scope: RetainedImportScope, now: number): Promise<z.input<typeof retainedCaptureListSchema>>;
  capture(
    scope: RetainedImportScope,
    captureId: string,
    selected: z.input<typeof retainedPageQuerySchema> | undefined,
    now: number,
  ): Promise<z.input<typeof retainedCaptureReadSchema>>;
  transaction(
    scope: RetainedImportScope,
    hash: string,
    offset: number,
    now: number,
  ): Promise<z.input<typeof retainedTransactionReadSchema>>;
  cleanupReservation(
    reservation: Pick<RetainedCaptureStart, "scope" | "reservationId" | "expiresAt">,
    now: number,
    signal: AbortSignal,
  ): Promise<boolean>;
  expire(now: number): Promise<void>;
  /** Validated selected capture metadata only; never authority to commit a write. */
  captureFence(captureId: string): Promise<CaptureFence | undefined>;
  /** Earliest validated capture expiry; no proposal or observation payload reads. */
  nextExpiry(): Promise<number | undefined>;
  alarm(at: number | undefined): Promise<void>;
}
export interface RetainedImportAdmission {
  /** Confirm an existing global fixed reservation; this must not accept client-selected quotas. */
  confirm(
    input: Pick<RetainedCaptureStart, "scope" | "reservationId" | "expiresAt"> & { bytes: number },
    signal: AbortSignal,
  ): Promise<boolean>;
}
export class ArchiveFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}
function assertCaptureFence(
  capture: CaptureFence | undefined,
  generation: number,
  authorization: string | null,
  now: number,
): asserts capture is CaptureFence {
  if (!capture || authorization !== `Bearer ${capture.capability}`)
    throw new ArchiveFailure(404, "retained_capture_unavailable");
  if (Date.parse(capture.expiresAt) <= now)
    throw new ArchiveFailure(410, "retained_capture_expired");
  if (capture.generation !== generation || capture.state !== "partial")
    throw new ArchiveFailure(409, "retained_generation_conflict");
}
const encoder = new TextEncoder();
function response(value: unknown, status = 200): Response {
  const body = JSON.stringify(value);
  if (encoder.encode(body).byteLength > LIMITS.responseBytes)
    throw new ArchiveFailure(413, "retained_response_limit");
  return new Response(body, {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}
function query(url: URL, allowed: readonly string[]) {
  const values: Record<string, string> = {};
  for (const [key, value] of url.searchParams) {
    if (!allowed.includes(key) || values[key] !== undefined)
      throw new ArchiveFailure(400, "invalid_retained_request");
    values[key] = value;
  }
  return values;
}
function scopeQuery(values: Record<string, string>): RetainedImportScope {
  if (!values.chainId || !/^[1-9][0-9]{0,15}$/.test(values.chainId))
    throw new ArchiveFailure(400, "invalid_retained_request");
  return retainedImportScopeSchema.parse({ chainId: Number(values.chainId), safe: values.safe });
}
async function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new ArchiveFailure(408, "retained_request_cancelled"));
    signal.addEventListener("abort", abort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        if (!signal.aborted) resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
    if (signal.aborted) abort();
  });
}
async function readBody(request: Request): Promise<unknown> {
  if (request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json")
    throw new ArchiveFailure(415, "invalid_retained_request");
  const declared = request.headers.get("content-length");
  if (declared !== null && (!/^[0-9]+$/.test(declared) || Number(declared) > LIMITS.requestBytes))
    throw new ArchiveFailure(413, "retained_request_limit");
  if (!request.body) throw new ArchiveFailure(400, "invalid_retained_request");
  const body = new Uint8Array(LIMITS.requestBytes);
  let size = 0;
  await request.body.pipeTo(
    new WritableStream<Uint8Array>({
      write(chunk) {
        if (chunk.byteLength > body.byteLength - size)
          throw new ArchiveFailure(413, "retained_request_limit");
        body.set(chunk, size);
        size += chunk.byteLength;
      },
    }),
    { signal: AbortSignal.any([request.signal, AbortSignal.timeout(5000)]) },
  );
  try {
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(body.subarray(0, size)),
    );
  } catch {
    throw new ArchiveFailure(400, "invalid_retained_request");
  }
}

/** Public imported observations only. Not mounted or provisioned by this implementation. */
export class RetainedImportController {
  constructor(
    private readonly storage: RetainedImportStorage,
    private readonly admission: RetainedImportAdmission = { confirm: async () => false },
    private readonly now: () => number = Date.now,
  ) {}

  async fetch(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      if (request.method === "POST" && url.pathname === "/internal/captures") {
        query(url, []);
        return await this.start(
          retainedCaptureStartSchema.parse(await readBody(request)),
          request.signal,
        );
      }
      const mutation = /^\/internal\/captures\/([^/]+)\/(pages|seal|cancel)$/.exec(url.pathname);
      if (mutation) {
        if (request.method !== "POST") throw new ArchiveFailure(405, "retained_method_not_allowed");
        query(url, []);
        const captureId = retainedCaptureIdSchema.parse(mutation[1]);
        const body = await readBody(request);
        return mutation[2] === "pages"
          ? await this.append(captureId, body, request)
          : await this.finish(captureId, body, request, mutation[2] === "cancel");
      }
      if (request.method !== "GET") throw new ArchiveFailure(405, "retained_method_not_allowed");
      return await this.read(url);
    } catch (error) {
      const failure =
        error instanceof ArchiveFailure
          ? error
          : new ArchiveFailure(
              error instanceof z.ZodError || error instanceof SyntaxError ? 400 : 503,
              "retained_evidence_unavailable",
            );
      return response(
        {
          error: {
            code: failure.code,
            message:
              "Retained import evidence is unavailable. Existing transaction files are unaffected.",
          },
        },
        failure.status,
      );
    }
  }

  private async start(input: RetainedCaptureStart, signal: AbortSignal): Promise<Response> {
    signal.throwIfAborted();
    const time = this.now();
    const expires = Date.parse(input.expiresAt);
    if (expires <= time || expires > time + LIMITS.ttlMs)
      throw new ArchiveFailure(400, "invalid_retained_expiry");
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
    const admitted = await abortable(
      this.admission.confirm(
        {
          scope: input.scope,
          reservationId: input.reservationId,
          expiresAt: input.expiresAt,
          bytes: LIMITS.storedBytes,
        },
        deadline,
      ),
      deadline,
    );
    if (!admitted) throw new ArchiveFailure(429, "retained_admission_required");
    signal.throwIfAborted();
    const capture = await this.storage.create(input, this.now, signal);
    signal.throwIfAborted();
    await this.schedule();
    return response(
      {
        schemaVersion: "safu.retained-capture.v1",
        scope: input.scope,
        capture,
      },
      201,
    );
  }

  private async append(captureId: string, input: unknown, request: Request): Promise<Response> {
    request.signal.throwIfAborted();
    const parsed = retainedPageWriteSchema.parse(input);
    // Refuse known stale writes before canonical hashing. This metadata snapshot
    // cannot authorize a write: the complete atomic authorization below remains required.
    const fence = await this.storage.captureFence(captureId);
    request.signal.throwIfAborted();
    assertCaptureFence(fence, parsed.generation, request.headers.get("authorization"), this.now());
    const {
      page,
      digest,
      byteLength: pageBytes,
    } = await parseRetainedImportPageWithDigest(parsed.page);
    request.signal.throwIfAborted();
    const retained = await this.storage.append({
      captureId,
      generation: parsed.generation,
      authorization: request.headers.get("authorization"),
      now: this.now,
      page,
      digest,
      pageBytes,
      signal: request.signal,
    });
    request.signal.throwIfAborted();
    await this.schedule();
    return response(
      retainedCaptureReadSchema.parse({
        schemaVersion: "safu.retained-capture.v1",
        scope: retained.scope,
        capture: retained.capture,
      }),
    );
  }

  private async finish(captureId: string, input: unknown, request: Request, cancel: boolean) {
    const { generation } = retainedCaptureFenceSchema.parse(input);
    request.signal.throwIfAborted();
    const retained = await this.storage.finish({
      captureId,
      generation,
      authorization: request.headers.get("authorization"),
      now: this.now,
      cancel,
      signal: request.signal,
    });
    request.signal.throwIfAborted();
    await this.schedule();
    return response(
      retainedCaptureReadSchema.parse({
        schemaVersion: "safu.retained-capture.v1",
        scope: retained.scope,
        capture: retained.capture,
      }),
    );
  }

  private async read(url: URL): Promise<Response> {
    const capturePath = /^\/captures\/([^/]+)$/.exec(url.pathname);
    const transactionPath = /^\/transactions\/([^/]+)$/.exec(url.pathname);
    if (url.pathname !== "/captures" && !capturePath && !transactionPath)
      throw new ArchiveFailure(404, "retained_evidence_unavailable");
    const values = query(
      url,
      transactionPath
        ? ["chainId", "safe", "offset"]
        : capturePath
          ? ["chainId", "safe", "kind", "offset"]
          : ["chainId", "safe"],
    );
    const scope = scopeQuery(values);
    if (values.offset !== undefined && !/^(0|[1-9][0-9]?)$/.test(values.offset))
      throw new ArchiveFailure(400, "invalid_retained_request");
    if (url.pathname === "/captures")
      return response(retainedCaptureListSchema.parse(await this.storage.list(scope, this.now())));
    if (capturePath) {
      const captureId = retainedCaptureIdSchema.parse(capturePath[1]);
      const selected =
        values.kind !== undefined || values.offset !== undefined
          ? retainedPageQuerySchema.parse({
              kind: values.kind,
              offset: values.offset === undefined ? undefined : Number(values.offset),
            })
          : undefined;
      return response(
        retainedCaptureReadSchema.parse(
          await this.storage.capture(scope, captureId, selected, this.now()),
        ),
      );
    }
    const hash = retainedProposalHashSchema.parse(transactionPath?.[1]);
    const { offset } = retainedTransactionQuerySchema.parse({
      offset: values.offset === undefined ? undefined : Number(values.offset),
    });
    return response(
      retainedTransactionReadSchema.parse(
        await this.storage.transaction(scope, hash, offset, this.now()),
      ),
    );
  }

  private async schedule() {
    await this.storage.alarm(await this.storage.nextExpiry());
  }

  /** Validate the expired reservation and remove its evidence in one transaction. */
  async cleanupReservation(
    reservation: Pick<RetainedCaptureStart, "scope" | "reservationId" | "expiresAt">,
    signal: AbortSignal,
  ): Promise<boolean> {
    const accepted = await this.storage.cleanupReservation(reservation, this.now(), signal);
    if (accepted) await this.schedule();
    return accepted;
  }

  async alarm(): Promise<void> {
    await this.storage.expire(this.now());
    await this.schedule();
  }
}
