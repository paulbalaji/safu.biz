import { z } from "zod";
import {
  RETAINED_IMPORT_LIMITS as LIMITS,
  retainedImportScopeSchema,
  type RetainedImportScope,
} from "@safu/core/retained-imports";

const KEY = "retained-import-admission:v1";
const BODY_BYTES = 2048;
const FIRST_RETRY_MS = 60_000;
const MAX_RETRY_MS = 60 * FIRST_RETRY_MS;
const CLEANUPS_PER_ALARM = 2;
const date = z.string().max(40).pipe(z.iso.datetime());
const reserveSchema = z.strictObject({ scope: retainedImportScopeSchema, expiresAt: date });
export const retainedReservationSchema = reserveSchema.extend({
  reservationId: z.uuid(),
  bytes: z.literal(LIMITS.storedBytes),
});
export type RetainedImportReservation = z.infer<typeof retainedReservationSchema>;
const recordSchema = retainedReservationSchema.extend({
  failures: z.number().int().min(0).max(16),
  retryAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});
type ReservationRecord = z.infer<typeof recordSchema>;
const scopeKey = (scope: RetainedImportScope) => `${scope.chainId}:${scope.safe.toLowerCase()}`;
const ledgerSchema = z
  .strictObject({
    schemaVersion: z.literal(KEY),
    reservations: z
      .unknown()
      .refine((value) => Array.isArray(value) && value.length <= LIMITS.scopes, { abort: true })
      .pipe(z.array(recordSchema)),
  })
  .superRefine(({ reservations }, context) => {
    if (
      new Set(reservations.map((entry) => scopeKey(entry.scope))).size !== reservations.length ||
      new Set(reservations.map((entry) => entry.reservationId)).size !== reservations.length
    )
      context.addIssue({ code: "custom", message: "Reservation scopes and IDs must be unique" });
  });
export type RetainedImportAdmissionLedger = z.infer<typeof ledgerSchema>;
interface Values {
  read(): Promise<unknown>;
  write(value: RetainedImportAdmissionLedger): Promise<void>;
  alarm(at: number | undefined): Promise<void>;
}
export interface RetainedImportAdmissionStorage {
  atomic<T>(action: (values: Values) => Promise<T>): Promise<T>;
}
/** Must condition cleanup on this exact snapshot and confirm physical emptiness. */
export type RetainedImportCleanup = (
  reservation: RetainedImportReservation,
  signal: AbortSignal,
) => Promise<boolean>;
class AdmissionFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}
function readLedger(value: unknown): RetainedImportAdmissionLedger {
  if (value === undefined) return { schemaVersion: KEY, reservations: [] };
  const checked = ledgerSchema.safeParse(value);
  if (!checked.success) throw new AdmissionFailure(503, "retained_admission_unavailable");
  return checked.data;
}
function publicReservation(record: ReservationRecord): RetainedImportReservation {
  return retainedReservationSchema.parse({
    scope: record.scope,
    expiresAt: record.expiresAt,
    reservationId: record.reservationId,
    bytes: record.bytes,
  });
}
async function persist(
  values: Values,
  ledger: RetainedImportAdmissionLedger,
  now: number,
  signal?: AbortSignal,
) {
  const checked = ledgerSchema.parse(ledger);
  signal?.throwIfAborted();
  await values.write(checked);
  signal?.throwIfAborted();
  const due = checked.reservations.map((entry) =>
    Math.max(Date.parse(entry.expiresAt), entry.retryAt, now + 1),
  );
  await values.alarm(due.length ? Math.min(...due) : undefined);
  signal?.throwIfAborted();
}
async function deadline<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new AdmissionFailure(408, "retained_admission_cancelled"));
    signal.addEventListener("abort", abort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        if (signal.aborted) abort();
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
async function body(request: Request, signal: AbortSignal): Promise<unknown> {
  if (request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json")
    throw new AdmissionFailure(415, "invalid_retained_admission_request");
  const declared = request.headers.get("content-length");
  if (declared !== null && (!/^[0-9]+$/.test(declared) || Number(declared) > BODY_BYTES))
    throw new AdmissionFailure(413, "retained_admission_request_limit");
  if (!request.body) throw new AdmissionFailure(400, "invalid_retained_admission_request");
  const data = new Uint8Array(BODY_BYTES);
  let size = 0;
  await request.body.pipeTo(
    new WritableStream<Uint8Array>({
      write(chunk) {
        if (chunk.byteLength > data.byteLength - size)
          throw new AdmissionFailure(413, "retained_admission_request_limit");
        data.set(chunk, size);
        size += chunk.byteLength;
      },
    }),
    { signal },
  );
  return JSON.parse(
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(data.subarray(0, size)),
  );
}
function response(value: unknown, status = 200) {
  const encoded = JSON.stringify(value);
  if (new TextEncoder().encode(encoded).byteLength > BODY_BYTES)
    throw new AdmissionFailure(503, "retained_admission_unavailable");
  return new Response(encoded, {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

/** Internal-only fixed reservations. This controller does not mount a public route. */
export class RetainedImportAdmissionController {
  constructor(
    private readonly storage: RetainedImportAdmissionStorage,
    private readonly cleanup: RetainedImportCleanup = async () => false,
    private readonly now: () => number = Date.now,
  ) {}

  async fetch(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      if (
        request.method !== "POST" ||
        url.search ||
        !["/internal/reservations", "/internal/reservations/confirm"].includes(url.pathname)
      )
        throw new AdmissionFailure(404, "retained_admission_not_found");
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(5000)]);
      const input = await body(request, signal);
      if (url.pathname === "/internal/reservations")
        return response(await deadline(this.reserve(reserveSchema.parse(input), signal), signal));
      return response({
        admitted: await deadline(
          this.confirm(retainedReservationSchema.parse(input), signal),
          signal,
        ),
      });
    } catch (error) {
      const failure =
        error instanceof AdmissionFailure
          ? error
          : new AdmissionFailure(
              error instanceof z.ZodError || error instanceof SyntaxError ? 400 : 503,
              "retained_admission_unavailable",
            );
      return response(
        { error: { code: failure.code, message: "Retained import capacity is unavailable." } },
        failure.status,
      );
    }
  }

  async reserve(
    input: z.infer<typeof reserveSchema>,
    signal: AbortSignal,
  ): Promise<RetainedImportReservation> {
    const checked = reserveSchema.parse(input);
    signal.throwIfAborted();
    return this.storage.atomic(async (values) => {
      const ledger = readLedger(await values.read());
      signal.throwIfAborted();
      const now = this.now();
      const expires = Date.parse(checked.expiresAt);
      if (expires <= now || expires > now + LIMITS.ttlMs)
        throw new AdmissionFailure(400, "invalid_retained_reservation_expiry");
      let record = ledger.reservations.find(
        (entry) => scopeKey(entry.scope) === scopeKey(checked.scope),
      );
      if (!record) {
        if (ledger.reservations.length >= LIMITS.scopes)
          throw new AdmissionFailure(503, "retained_admission_capacity");
        record = {
          ...checked,
          reservationId: crypto.randomUUID(),
          bytes: LIMITS.storedBytes,
          failures: 0,
          retryAt: 0,
        };
        ledger.reservations.push(record);
      } else if (expires > Date.parse(record.expiresAt)) {
        record.expiresAt = checked.expiresAt;
        record.failures = 0;
        record.retryAt = 0;
      }
      await persist(values, ledger, now, signal);
      return publicReservation(record);
    });
  }

  async confirm(input: unknown, signal: AbortSignal): Promise<boolean> {
    try {
      const checked = retainedReservationSchema.parse(input);
      signal.throwIfAborted();
      return await this.storage.atomic(async (values) => {
        const ledger = readLedger(await values.read());
        signal.throwIfAborted();
        const record = ledger.reservations.find(
          (entry) => entry.reservationId === checked.reservationId,
        );
        return (
          !!record &&
          scopeKey(record.scope) === scopeKey(checked.scope) &&
          record.bytes === checked.bytes &&
          record.expiresAt === checked.expiresAt &&
          Date.parse(record.expiresAt) > this.now()
        );
      });
    } catch {
      return false;
    }
  }

  async alarm(): Promise<void> {
    const due = await this.storage.atomic(async (values) => {
      const ledger = readLedger(await values.read());
      const now = this.now();
      return ledger.reservations
        .filter((entry) => Date.parse(entry.expiresAt) <= now && entry.retryAt <= now)
        .sort(
          (a, b) =>
            Math.max(Date.parse(a.expiresAt), a.retryAt) -
            Math.max(Date.parse(b.expiresAt), b.retryAt),
        )
        .slice(0, CLEANUPS_PER_ALARM)
        .map(publicReservation);
    });
    await due.reduce<Promise<void>>(async (previous, snapshot) => {
      await previous;
      const signal = AbortSignal.timeout(5000);
      let empty = false;
      try {
        empty =
          (await deadline(
            Promise.resolve().then(() => this.cleanup(structuredClone(snapshot), signal)),
            signal,
          )) === true;
      } catch {
        // A timeout or lost cleanup acknowledgment retains the entire reservation.
      }
      await this.storage.atomic(async (values) => {
        const ledger = readLedger(await values.read());
        const record = ledger.reservations.find(
          (entry) => entry.reservationId === snapshot.reservationId,
        );
        if (
          !record ||
          record.expiresAt !== snapshot.expiresAt ||
          scopeKey(record.scope) !== scopeKey(snapshot.scope)
        )
          return;
        if (empty) ledger.reservations = ledger.reservations.filter((entry) => entry !== record);
        else {
          record.failures = Math.min(16, record.failures + 1);
          record.retryAt =
            this.now() + Math.min(MAX_RETRY_MS, FIRST_RETRY_MS * 2 ** (record.failures - 1));
        }
        await persist(values, ledger, this.now());
      });
    }, Promise.resolve());
    await this.storage.atomic(async (values) => {
      const ledger = readLedger(await values.read());
      await persist(values, ledger, this.now());
    });
  }
}

/** One small, strictly bounded ledger in SQLite-backed Durable Object KV. */
export function retainedImportAdmissionStorage(
  storage: DurableObjectStorage,
): RetainedImportAdmissionStorage {
  return {
    atomic: (action) =>
      storage.transaction((transaction) =>
        action({
          read: () => transaction.get<unknown>(KEY),
          write: (value) => transaction.put(KEY, ledgerSchema.parse(value)),
          alarm: async (at) => {
            if (at === undefined) await transaction.deleteAlarm();
            else await transaction.setAlarm(at);
          },
        }),
      ),
  };
}
