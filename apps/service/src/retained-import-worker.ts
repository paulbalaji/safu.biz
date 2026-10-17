import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import { retainedImportObjectName } from "@safu/core/retained-imports";
import { RetainedImportController } from "./retained-imports.js";
import { retainedImportStorage } from "./retained-import-storage.js";
import {
  RetainedImportAdmissionController,
  retainedImportAdmissionStorage,
  retainedReservationSchema,
  type RetainedImportReservation,
} from "./retained-import-admission.js";

export interface RetainedImportBindings {
  SAFE_IMPORT_ARCHIVES?: DurableObjectNamespace;
  SAFE_IMPORT_ARCHIVE_ADMISSION?: DurableObjectNamespace;
}
const admissionName = "retained-import-admission-v1";
const admitted = z.strictObject({ admitted: z.boolean() });
const cleaned = z.strictObject({ empty: z.boolean() });

/** Internal binding responses are finite; never let a stalled peer hold the caller indefinitely. */
async function smallBody(
  request: Pick<Request, "headers" | "body">,
  signal: AbortSignal,
): Promise<unknown> {
  const declared = request.headers.get("content-length");
  if (declared !== null && (!/^[0-9]+$/.test(declared) || Number(declared) > 2048))
    throw new Error("Invalid internal body");
  if (!request.body) throw new Error("Missing internal body");
  const bytes = new Uint8Array(2048);
  let size = 0;
  await request.body.pipeTo(
    new WritableStream<Uint8Array>({
      write(chunk) {
        if (chunk.byteLength > bytes.byteLength - size) throw new Error("Invalid internal body");
        bytes.set(chunk, size);
        size += chunk.byteLength;
      },
    }),
    { signal },
  );
  signal.throwIfAborted();
  return JSON.parse(
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes.subarray(0, size)),
  );
}

async function internalPost(
  namespace: DurableObjectNamespace,
  name: string,
  path: string,
  input: unknown,
  signal: AbortSignal,
): Promise<unknown> {
  signal.throwIfAborted();
  const response = await namespace.getByName(name).fetch(`https://retained${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    signal,
  });
  signal.throwIfAborted();
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("Retained storage unavailable");
  }
  return smallBody(response, signal);
}

/** Per-Safe public observations. Internal writes are reachable only through trusted bindings. */
export class SafeImportArchive extends DurableObject<RetainedImportBindings> {
  private readonly storage;
  private readonly controller;
  private readonly now;
  constructor(
    ctx: DurableObjectState,
    env: RetainedImportBindings,
    options: { now?: () => number } = {},
  ) {
    super(ctx, env);
    this.now = options.now ?? Date.now;
    this.storage = retainedImportStorage(ctx.storage);
    this.controller = new RetainedImportController(
      this.storage,
      {
        confirm: async (input, signal) => {
          if (
            !env.SAFE_IMPORT_ARCHIVE_ADMISSION ||
            !env.SAFE_IMPORT_ARCHIVES ||
            !ctx.id.equals(
              env.SAFE_IMPORT_ARCHIVES.idFromName(retainedImportObjectName(input.scope)),
            )
          )
            return false;
          try {
            const result = await internalPost(
              env.SAFE_IMPORT_ARCHIVE_ADMISSION,
              admissionName,
              "/internal/reservations/confirm",
              input,
              signal,
            );
            return admitted.parse(result).admitted;
          } catch {
            return false;
          }
        },
      },
      this.now,
    );
  }
  async fetch(request: Request): Promise<Response> {
    if (new URL(request.url).pathname !== "/internal/cleanup")
      return this.controller.fetch(request);
    if (request.method !== "POST") return new Response(null, { status: 405 });
    try {
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(5000)]);
      const reservation = retainedReservationSchema.parse(await smallBody(request, signal));
      const namespace = this.env.SAFE_IMPORT_ARCHIVES;
      if (
        !namespace ||
        !this.ctx.id.equals(namespace.idFromName(retainedImportObjectName(reservation.scope)))
      )
        return Response.json({ empty: false });
      if (Date.parse(reservation.expiresAt) > this.now()) return Response.json({ empty: false });
      const before = await this.storage.read();
      signal.throwIfAborted();
      if (
        before &&
        (before.scope.chainId !== reservation.scope.chainId ||
          before.scope.safe !== reservation.scope.safe ||
          before.captures.some(
            (capture) =>
              capture.reservationId !== reservation.reservationId ||
              Date.parse(capture.expiresAt) > Date.parse(reservation.expiresAt),
          ))
      )
        return Response.json({ empty: false });
      await this.controller.alarm();
      signal.throwIfAborted();
      // Inspect physical keys, not just the logical index; orphaned data retains its reservation.
      const empty = await this.ctx.storage.transaction(
        async (transaction) => (await transaction.list({ limit: 1 })).size === 0,
      );
      signal.throwIfAborted();
      return Response.json({ empty }, { headers: { "Cache-Control": "no-store" } });
    } catch {
      return Response.json({ empty: false }, { status: 503 });
    }
  }
  async alarm(): Promise<void> {
    await this.controller.alarm();
  }
}

/** One fixed global budget; no capacity is freed without the actual archive's cleanup acknowledgment. */
export class SafeImportArchiveAdmission extends DurableObject<RetainedImportBindings> {
  private readonly controller;
  constructor(
    ctx: DurableObjectState,
    env: RetainedImportBindings,
    options: { now?: () => number } = {},
  ) {
    super(ctx, env);
    this.controller = new RetainedImportAdmissionController(
      retainedImportAdmissionStorage(ctx.storage),
      async (reservation: RetainedImportReservation, signal: AbortSignal) => {
        if (!env.SAFE_IMPORT_ARCHIVES) return false;
        const result = await internalPost(
          env.SAFE_IMPORT_ARCHIVES,
          retainedImportObjectName(reservation.scope),
          "/internal/cleanup",
          reservation,
          signal,
        );
        return cleaned.parse(result).empty;
      },
      options.now ?? Date.now,
    );
  }
  fetch(request: Request): Promise<Response> {
    return this.controller.fetch(request);
  }
  async alarm(): Promise<void> {
    await this.controller.alarm();
  }
}

export async function reserveRetainedImport(
  env: RetainedImportBindings,
  input: { scope: RetainedImportReservation["scope"]; expiresAt: string },
  signal: AbortSignal,
) {
  if (!env.SAFE_IMPORT_ARCHIVE_ADMISSION) throw new Error("Retained storage unavailable");
  return retainedReservationSchema.parse(
    await internalPost(
      env.SAFE_IMPORT_ARCHIVE_ADMISSION,
      admissionName,
      "/internal/reservations",
      input,
      signal,
    ),
  );
}
