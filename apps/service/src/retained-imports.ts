import { z } from "zod";
import { type SafeProposal } from "@safu/core";
import {
  RETAINED_IMPORT_LIMITS as LIMITS,
  parseRetainedImportPage,
  parseRetainedImportPageWithDigest,
  retainedCaptureDescriptorSchema,
  retainedCaptureFenceSchema,
  retainedCaptureIdSchema,
  retainedCaptureListSchema,
  retainedCaptureReadSchema,
  retainedCaptureStartSchema,
  retainedImportScopeSchema,
  retainedPageQuerySchema,
  retainedPageReferenceSchema,
  retainedPageWriteSchema,
  retainedProposalHashSchema,
  retainedTransactionQuerySchema,
  retainedTransactionReadSchema,
  type RetainedCaptureDescriptor,
  type RetainedCaptureStart,
  type RetainedImportScope,
  type RetainedPageReference,
} from "@safu/core/retained-imports";
import type { SafeImportPage } from "@safu/core/safe-import";
import { retainedArchiveByteLength } from "./retained-import-bytes.js";

interface StoredPage {
  digest: string;
  bytes: number;
  page: RetainedPageReference;
}
export interface RetainedCapture extends RetainedCaptureStart {
  startedAt: string;
  generation: number;
  state: RetainedCaptureDescriptor["state"];
  bytes: number;
  pages: StoredPage[];
}
export interface RetainedImportArchive {
  scope: RetainedImportScope;
  captures: RetainedCapture[];
  proposals: SafeProposal[];
}
interface Values {
  read(): Promise<RetainedImportArchive | undefined>;
  write(value: RetainedImportArchive | undefined): Promise<void>;
}
type CaptureFence = Pick<RetainedCapture, "capability" | "expiresAt" | "generation" | "state">;
export interface RetainedImportStorage extends Values {
  atomic<T>(action: (values: Values) => Promise<T>): Promise<T>;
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
class ArchiveFailure extends Error {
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
const sameScope = (a: RetainedImportScope, b: RetainedImportScope) =>
  a.chainId === b.chainId && a.safe === b.safe;
function response(value: unknown, status = 200): Response {
  const body = JSON.stringify(value);
  if (encoder.encode(body).byteLength > LIMITS.responseBytes)
    throw new ArchiveFailure(413, "retained_response_limit");
  return new Response(body, {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}
function descriptor(capture: RetainedCapture): RetainedCaptureDescriptor {
  return retainedCaptureDescriptorSchema.parse({
    captureId: capture.captureId,
    startedAt: capture.startedAt,
    expiresAt: capture.expiresAt,
    generation: capture.generation,
    state: capture.state,
    pages: capture.pages.map(({ page }) => ({
      kind: page.kind,
      offset: page.offset,
      retrievedAt: page.retrievedAt,
      status: page.status,
      rows: page.rows.length,
      hasMore: page.hasMore,
    })),
  });
}
function live(state: RetainedImportArchive, now: number): RetainedImportArchive {
  const captures = state.captures.filter((capture) => Date.parse(capture.expiresAt) > now);
  const retained = new Set(
    captures.flatMap((capture) =>
      capture.pages.flatMap(({ page }) => page.rows.map((row) => row.proposal)),
    ),
  );
  return {
    ...state,
    captures,
    proposals: state.proposals.filter((proposal) => retained.has(proposal.safeTxHash)),
  };
}
function hydrate(page: RetainedPageReference, state: RetainedImportArchive): SafeImportPage {
  const proposals = new Map(state.proposals.map((proposal) => [proposal.safeTxHash, proposal]));
  return parseRetainedImportPage({
    ...page,
    rows: page.rows.map((row) => {
      const proposal = proposals.get(row.proposal);
      if (!proposal) throw new ArchiveFailure(503, "retained_evidence_unavailable");
      return { ...row, proposal };
    }),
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
    const capture = await this.storage.atomic(async (values) => {
      signal.throwIfAborted();
      const previous = await values.read();
      if (previous && !sameScope(previous.scope, input.scope))
        throw new ArchiveFailure(409, "retained_scope_conflict");
      const state = previous
        ? live(previous, this.now())
        : { scope: input.scope, captures: [], proposals: [] };
      const existing = state.captures.find((entry) => entry.captureId === input.captureId);
      if (existing) {
        if (
          JSON.stringify({
            scope: existing.scope,
            captureId: existing.captureId,
            capability: existing.capability,
            reservationId: existing.reservationId,
            expiresAt: existing.expiresAt,
          }) !== JSON.stringify(input)
        )
          throw new ArchiveFailure(409, "retained_capture_conflict");
        return existing;
      }
      if (expires <= this.now() || state.captures.length >= LIMITS.captures)
        throw new ArchiveFailure(409, "retained_capture_limit");
      const created: RetainedCapture = {
        ...input,
        startedAt: new Date(this.now()).toISOString(),
        generation: 0,
        state: "partial",
        bytes: 0,
        pages: [],
      };
      const next = { ...state, captures: [...state.captures, created] };
      if (retainedArchiveByteLength(next, next.proposals, next.captures) > LIMITS.storedBytes)
        throw new ArchiveFailure(413, "retained_storage_limit");
      signal.throwIfAborted();
      await values.write(next);
      return created;
    });
    await this.schedule();
    return response(
      {
        schemaVersion: "safu.retained-capture.v1",
        scope: input.scope,
        capture: descriptor(capture),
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
    const retained = await this.storage.atomic(async (values) => {
      request.signal.throwIfAborted();
      const { state, capture } = await this.authorize(
        values,
        captureId,
        parsed.generation,
        request,
      );
      if (!sameScope(state.scope, page)) throw new ArchiveFailure(409, "retained_scope_conflict");
      const existing = capture.pages.find(
        ({ page: saved }) => saved.kind === page.kind && saved.offset === page.offset,
      );
      if (existing) {
        if (existing.digest !== digest) throw new ArchiveFailure(409, "retained_page_conflict");
        return capture;
      }
      const previousOffset = capture.pages
        .filter(({ page: saved }) => saved.kind === page.kind)
        .at(-1)?.page;
      if (
        (!previousOffset && page.offset !== 0) ||
        (previousOffset && previousOffset.nextOffset !== page.offset)
      )
        throw new ArchiveFailure(409, "retained_cursor_conflict");
      if (
        capture.pages.length >= LIMITS.pagesPerCapture ||
        capture.pages.reduce((count, saved) => count + saved.page.rows.length, 0) +
          page.rows.length >
          LIMITS.rowsPerCapture
      )
        throw new ArchiveFailure(409, "retained_row_limit");
      if (capture.bytes + pageBytes > LIMITS.captureBytes)
        throw new ArchiveFailure(413, "retained_capture_bytes");
      const proposals = new Map(state.proposals.map((proposal) => [proposal.safeTxHash, proposal]));
      for (const row of page.rows) {
        const existingProposal = proposals.get(row.proposal.safeTxHash);
        if (existingProposal && JSON.stringify(existingProposal) !== JSON.stringify(row.proposal))
          throw new ArchiveFailure(409, "retained_proposal_conflict");
        if (!existingProposal) proposals.set(row.proposal.safeTxHash, row.proposal);
      }
      const reference = retainedPageReferenceSchema.parse({
        ...page,
        rows: page.rows.map((row) => ({ ...row, proposal: row.proposal.safeTxHash })),
      });
      const updated = {
        ...capture,
        bytes: capture.bytes + pageBytes,
        pages: [...capture.pages, { digest, bytes: pageBytes, page: reference }],
      };
      const next = {
        ...state,
        captures: state.captures.map((entry) => (entry.captureId === captureId ? updated : entry)),
        proposals: [...proposals.values()],
      };
      if (
        next.proposals.length > LIMITS.proposals ||
        retainedArchiveByteLength(next, next.proposals, next.captures) > LIMITS.storedBytes
      )
        throw new ArchiveFailure(413, "retained_storage_limit");
      request.signal.throwIfAborted();
      await values.write(next);
      return updated;
    });
    await this.schedule();
    return response(
      retainedCaptureReadSchema.parse({
        schemaVersion: "safu.retained-capture.v1",
        scope: retained.scope,
        capture: descriptor(retained),
      }),
    );
  }

  private async authorize(values: Values, captureId: string, generation: number, request: Request) {
    const previous = await values.read();
    if (!previous) throw new ArchiveFailure(404, "retained_capture_unavailable");
    const capture = previous.captures.find((entry) => entry.captureId === captureId);
    assertCaptureFence(capture, generation, request.headers.get("authorization"), this.now());
    return { state: live(previous, this.now()), capture };
  }

  private async finish(captureId: string, input: unknown, request: Request, cancel: boolean) {
    const { generation } = retainedCaptureFenceSchema.parse(input);
    const retained = await this.storage.atomic(async (values) => {
      request.signal.throwIfAborted();
      const { state, capture } = await this.authorize(values, captureId, generation, request);
      const updated: RetainedCapture = {
        ...capture,
        state: cancel ? "cancelled" : "complete",
        generation: capture.generation + 1,
      };
      request.signal.throwIfAborted();
      await values.write({
        ...state,
        captures: state.captures.map((entry) => (entry.captureId === captureId ? updated : entry)),
      });
      return updated;
    });
    await this.schedule();
    return response(
      retainedCaptureReadSchema.parse({
        schemaVersion: "safu.retained-capture.v1",
        scope: retained.scope,
        capture: descriptor(retained),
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
    const saved = await this.storage.read();
    if (!saved || !sameScope(saved.scope, scope))
      throw new ArchiveFailure(404, "retained_evidence_unavailable");
    const state = live(saved, this.now());
    if (!state.captures.length) throw new ArchiveFailure(410, "retained_capture_expired");
    if (url.pathname === "/captures")
      return response(
        retainedCaptureListSchema.parse({
          schemaVersion: "safu.retained-captures.v1",
          scope,
          captures: state.captures.map(descriptor),
        }),
      );
    if (capturePath) {
      const captureId = retainedCaptureIdSchema.parse(capturePath[1]);
      const capture = state.captures.find((entry) => entry.captureId === captureId);
      if (!capture) throw new ArchiveFailure(404, "retained_capture_unavailable");
      const selected =
        values.kind !== undefined || values.offset !== undefined
          ? retainedPageQuerySchema.parse({
              kind: values.kind,
              offset: values.offset === undefined ? undefined : Number(values.offset),
            })
          : undefined;
      const page = selected
        ? capture.pages.find(
            ({ page: savedPage }) =>
              savedPage.kind === selected.kind && savedPage.offset === selected.offset,
          )?.page
        : undefined;
      if (selected && !page) throw new ArchiveFailure(404, "retained_page_unavailable");
      return response(
        retainedCaptureReadSchema.parse({
          schemaVersion: "safu.retained-capture.v1",
          scope,
          capture: descriptor(capture),
          ...(page ? { page: hydrate(page, state) } : {}),
        }),
      );
    }
    const hash = retainedProposalHashSchema.parse(transactionPath?.[1]);
    const { offset } = retainedTransactionQuerySchema.parse({
      offset: values.offset === undefined ? undefined : Number(values.offset),
    });
    const proposal = state.proposals.find((entry) => entry.safeTxHash === hash);
    if (!proposal) throw new ArchiveFailure(404, "retained_transaction_unavailable");
    const observations = state.captures.flatMap((capture) =>
      capture.pages.flatMap(({ page }) =>
        page.rows
          .filter((row) => row.proposal === hash)
          .map((record) => ({
            captureId: capture.captureId,
            captureState: capture.state,
            expiresAt: capture.expiresAt,
            kind: page.kind,
            offset: page.offset,
            retrievedAt: page.retrievedAt,
            hasMore: page.hasMore,
            record,
          })),
      ),
    );
    if (offset >= observations.length)
      throw new ArchiveFailure(404, "retained_observation_unavailable");
    return response(
      retainedTransactionReadSchema.parse({
        schemaVersion: "safu.retained-transaction.v1",
        scope,
        proposal,
        offset,
        observations: observations.slice(offset, offset + LIMITS.observationsPerResponse),
        nextOffset:
          offset + LIMITS.observationsPerResponse < observations.length
            ? offset + LIMITS.observationsPerResponse
            : null,
      }),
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
    const accepted = await this.storage.atomic(async (values) => {
      signal.throwIfAborted();
      if (Date.parse(reservation.expiresAt) > this.now()) return false;
      const state = await values.read();
      signal.throwIfAborted();
      if (
        state &&
        (!sameScope(state.scope, reservation.scope) ||
          state.captures.some(
            (capture) =>
              capture.reservationId !== reservation.reservationId ||
              Date.parse(capture.expiresAt) > Date.parse(reservation.expiresAt),
          ))
      )
        return false;
      // All capture expiries are at or before the expired reservation. Keep the
      // physical-key acknowledgment in the object; an absent index proves no emptiness.
      if (state) await values.write(undefined);
      return true;
    });
    if (accepted) await this.schedule();
    return accepted;
  }

  async alarm(): Promise<void> {
    await this.storage.atomic(async (values) => {
      const state = await values.read();
      if (!state) return;
      const retained = live(state, this.now());
      await values.write(retained.captures.length ? retained : undefined);
    });
    await this.schedule();
  }
}
