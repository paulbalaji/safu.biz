import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import { decodeProposal, type ProposalExplanation } from "@safu/core";
import { parseDecodingEvidence } from "@safu/core/decoding-evidence";
import {
  IMPORT_JOB_LIMITS,
  importJobScopeSchema,
  importJobPurposeSchema,
  importJobCapabilitySchema,
  importJobPageQuerySchema,
  importJobExplanationQuerySchema,
  historyDiscoveryAnchorsSchema,
  historyDiscoveryStop,
  pendingRefreshPageLimitSchema,
  pendingRefreshStop,
  type ImportJobScope,
  type ImportJobPurpose,
  type ImportJobPageResponse,
  type ImportJobExplanationResponse,
  type ImportJobTransferResponse,
  type HistoryDiscoveryOutcome,
} from "@safu/core/import-job";
import {
  safeImportPageSchema,
  type SafeImportQuery,
  type SafeImportPage,
} from "@safu/core/safe-import";
import { readSafeImportPage } from "./safe-import.js";
import type { RetainedImportBindings } from "./retained-import-worker.js";
import {
  RetainedImportClient,
  newRetainedImportCursor,
  retainedImportTransport,
  type RetainedImportCursor,
  type RetainedImportTransport,
} from "./retained-import-client.js";
import {
  safeTransferActivityPageSchema,
  type SafeTransferActivityPage,
} from "@safu/core/safe-transfer-activity";
import { readSafeTransferActivityPage } from "./safe-transfer-activity.js";

export interface ImportJobEnv extends RetainedImportBindings {
  SAFE_API_KEY?: string;
  SAFE_IMPORT_JOBS?: DurableObjectNamespace;
}
type State = ImportJobPageResponse["state"];
type Reason = ImportJobPageResponse["reason"];
export interface ImportJobRecord {
  scope: ImportJobScope;
  /** Existing TTL-bound records only; the create schema never admits the retired purpose. */
  purpose?: ImportJobPurpose | "visible-history-refresh" | undefined;
  nonceFloor?: string | undefined;
  historyAnchors?: string[] | undefined;
  pendingPageLimit?: number | undefined;
  discovery?: HistoryDiscoveryOutcome | undefined;
  capability: string;
  prefix: string;
  expires: number;
  generation: number;
  attempts: number;
  state: State;
  reason?: Reason;
  queue: ({ kind: SafeImportQuery["kind"]; offset: number } | { kind: "incoming-transfers" })[];
  pages: SafeImportPage[];
  transferPage?: SafeTransferActivityPage | undefined;
  explanations: { hash: string; explanation?: ProposalExplanation }[];
  nextStart: number;
  lease?: { id: string; until: number };
  /** Private archive capability/cursor; never serialized by status(). */
  retention?: RetainedImportCursor;
}
export interface ImportJobAdmission {
  register(expires: number): Promise<boolean>;
  source(expires: number): Promise<number>;
  release(): Promise<void>;
}
interface Values {
  read(): Promise<ImportJobRecord | undefined>;
  write(value: ImportJobRecord): Promise<void>;
}
export interface ImportJobStorage extends Values {
  atomic<T>(action: (values: Values) => Promise<T>): Promise<T>;
  alarm(at: number): Promise<void>;
  clear(): Promise<void>;
}
const startSchema = z
  .strictObject({
    scope: importJobScopeSchema,
    purpose: importJobPurposeSchema.optional(),
    nonceFloor: safeImportPageSchema.shape.nonceFloor,
    historyAnchors: historyDiscoveryAnchorsSchema.optional(),
    pendingPageLimit: pendingRefreshPageLimitSchema.optional(),
    capability: importJobCapabilitySchema,
    prefix: z
      .string()
      .max(40)
      .regex(/^[a-z0-9-]{1,40}$/),
  })
  .refine(
    (value) =>
      value.pendingPageLimit === undefined ||
      (value.purpose === "visible-pending-refresh" && value.nonceFloor !== undefined),
    "A pending window requires its filtered pending purpose",
  )
  .refine(
    (value) => value.nonceFloor === undefined || value.purpose === "visible-pending-refresh",
    "A nonce floor requires a visible pending refresh",
  )
  .refine(
    (value) =>
      (value.purpose === "visible-history-discovery") === (value.historyAnchors !== undefined),
    "History discovery requires its checkpoint hashes",
  );
const encoder = new TextEncoder();
const RECORD_BYTES = IMPORT_JOB_LIMITS.storedBytes - 8192;
const size = (value: unknown) => encoder.encode(JSON.stringify(value)).byteLength;
const sourceSize = (job: ImportJobRecord) => {
  const { retention: _retention, ...source } = job;
  return size(source);
};
const sameScope = (a: ImportJobScope, b: ImportJobScope) =>
  a.chainId === b.chainId && a.safe === b.safe;
const status = (job: ImportJobRecord): Omit<ImportJobPageResponse, "page"> => ({
  schemaVersion: "safu.import-job.v1",
  scope: job.scope,
  state: job.state,
  expiresAt: new Date(job.expires).toISOString(),
  ...(job.pendingPageLimit !== undefined ? { pendingPageLimit: job.pendingPageLimit } : {}),
  ...(job.reason ? { reason: job.reason } : {}),
  ...(job.purpose === "visible-history-discovery" && job.state !== "running"
    ? { discovery: job.discovery ?? ("failure" as const) }
    : {}),
});
function json(value: unknown, code = 200): Response {
  const body = JSON.stringify(value);
  if (encoder.encode(body).byteLength > IMPORT_JOB_LIMITS.responseBytes)
    return new Response(null, { status: 413 });
  return new Response(body, {
    status: code,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

/** One selected Safe, one bounded source page per persisted alarm. No Safe authority. */
export class ImportJobController {
  private active: AbortController | undefined;
  private readonly retention: RetainedImportClient | undefined;
  constructor(
    private readonly storage: ImportJobStorage,
    private readonly env: ImportJobEnv,
    private readonly fetcher: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
    private readonly admission: ImportJobAdmission = {
      register: async () => false,
      source: async () => Infinity,
      release: async () => {},
    },
    private readonly jobId: string = "0".repeat(64),
    options: {
      waitUntil?: (task: Promise<void>) => void;
      retentionTransport?: RetainedImportTransport;
    } = {},
  ) {
    const transport = options.retentionTransport ?? retainedImportTransport(env);
    this.retention = transport
      ? new RetainedImportClient(
          {
            read: () => storage.read(),
            save: (generation, before, next) =>
              storage.atomic(async (values) => {
                const current = await values.read();
                if (
                  !current ||
                  current.generation !== generation ||
                  current.state === "cancelled" ||
                  this.now() >= current.expires ||
                  JSON.stringify(current.retention) !== JSON.stringify(before)
                )
                  return false;
                await values.write({ ...current, retention: next });
                return true;
              }),
          },
          transport,
          options.waitUntil,
          now,
        )
      : undefined;
  }

  private nextAlarm(job: ImportJobRecord): number {
    const now = this.now();
    if (job.state === "running")
      return Math.min(job.expires, Math.max(now + 1, job.nextStart, job.lease?.until ?? 0));
    const cursor = job.retention;
    const unfinished = cursor?.state === "pending" || cursor?.state === "partial";
    if (
      this.retention &&
      job.state !== "cancelled" &&
      unfinished &&
      Date.parse(cursor.expiresAt) > now &&
      job.pages.some((page) => page.rows.length > 0)
    )
      // Persist recovery before starting the optional sink: a terminal source job
      // must survive a crash between its final page commit and archive sealing.
      return Math.min(now + 5000, job.expires);
    return job.expires;
  }

  async fetch(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      if (request.method === "POST" && url.pathname === "/start") {
        if (
          request.headers.get("content-length") &&
          Number(request.headers.get("content-length")) > 4096
        )
          return json({ error: "Invalid job scope" }, 400);
        if (!request.body) return json({ error: "Invalid job scope" }, 400);
        let bytes = 0;
        const chunks: Uint8Array[] = [];
        for await (const chunk of request.body) {
          bytes += chunk.byteLength;
          if (bytes > 4096) return json({ error: "Invalid job scope" }, 400);
          chunks.push(chunk);
        }
        const buffer = new Uint8Array(bytes);
        let offset = 0;
        for (const chunk of chunks) {
          buffer.set(chunk, offset);
          offset += chunk.byteLength;
        }
        const start = startSchema.parse(
          JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(buffer)),
        );
        const exists = await this.storage.read();
        if (!exists && !(await this.admission.register(this.now() + IMPORT_JOB_LIMITS.ttlMs)))
          return new Response(null, { status: 429 });
        const job = await this.storage.atomic(async (values) => {
          const previous = await values.read();
          if (previous) {
            if (
              previous.capability !== start.capability ||
              !sameScope(previous.scope, start.scope) ||
              previous.prefix !== start.prefix ||
              previous.purpose !== start.purpose ||
              previous.nonceFloor !== start.nonceFloor ||
              previous.pendingPageLimit !== start.pendingPageLimit ||
              JSON.stringify(previous.historyAnchors) !== JSON.stringify(start.historyAnchors)
            )
              return undefined;
            return previous;
          }
          const next: ImportJobRecord = {
            ...start,
            expires: this.now() + IMPORT_JOB_LIMITS.ttlMs,
            generation: 0,
            attempts: 0,
            state: "running",
            queue:
              start.purpose === "visible-pending-refresh"
                ? [{ kind: "pending", offset: 0 }]
                : start.purpose === "visible-history-discovery"
                  ? [{ kind: "history", offset: 0 }]
                  : start.purpose === "visible-incoming-transfers"
                    ? [{ kind: "incoming-transfers" }]
                    : [
                        { kind: "pending", offset: 0 },
                        { kind: "history", offset: 0 },
                      ],
            pages: [],
            explanations: [],
            nextStart: this.now(),
            ...(this.retention && start.purpose === undefined
              ? { retention: newRetainedImportCursor(this.now()) }
              : {}),
          };
          await values.write(next);
          return next;
        });
        if (!job) return json({ error: "Job scope disagrees" }, 409);
        await this.storage.alarm(this.nextAlarm(job));
        return json({
          jobId: this.jobId,
          capability: job.capability,
          scope: job.scope,
          expiresAt: new Date(job.expires).toISOString(),
        });
      }
      const job = await this.storage.read();
      if (!job || request.headers.get("authorization") !== `Bearer ${job.capability}`)
        return new Response(null, { status: 404 });
      if (this.now() >= job.expires) {
        this.active?.abort();
        this.retention?.stop();
        this.retention?.cancel(job);
        await this.storage.clear();
        await this.admission.release();
        return new Response(null, { status: 410 });
      }
      if (request.method === "DELETE" && url.pathname === "/") {
        this.active?.abort();
        this.retention?.stop();
        const cancelled = await this.storage.atomic(async (values) => {
          const current = await values.read();
          if (!current) return;
          const { lease: _lease, ...rest } = current;
          await values.write({
            ...rest,
            generation: current.generation + 1,
            state: "cancelled",
            reason: "cancelled",
            queue: [],
            pages: [],
            transferPage: undefined,
            explanations: [],
            attempts: 0,
            ...(current.retention
              ? { retention: { ...current.retention, state: "cancelled" } }
              : {}),
          });
          return current;
        });
        if (cancelled) this.retention?.cancel(cancelled);
        await this.storage.alarm(job.expires);
        await this.admission.release();
        return new Response(null, { status: 204 });
      }
      if (request.method !== "GET") return new Response(null, { status: 405 });
      if (url.pathname === "/pages") {
        if (
          [...url.searchParams.keys()].some((key) => !["kind", "offset"].includes(key)) ||
          [...url.searchParams.keys()].some((key) => url.searchParams.getAll(key).length !== 1)
        )
          return new Response(null, { status: 400 });
        const rawOffset = url.searchParams.get("offset");
        if (rawOffset === null || !/^(0|[1-9][0-9]?)$/.test(rawOffset))
          return new Response(null, { status: 400 });
        const query = importJobPageQuerySchema.parse({
          kind: url.searchParams.get("kind"),
          offset: Number(rawOffset),
        });
        const page = job.pages.find(
          (item) => item.kind === query.kind && item.offset === query.offset,
        );
        return json({ ...status(job), ...(page ? { page } : {}) });
      }
      if (url.pathname === "/transfers") {
        if (job.purpose !== "visible-incoming-transfers")
          return new Response(null, { status: 404 });
        if ([...url.searchParams.keys()].length !== 0) return new Response(null, { status: 400 });
        const output: ImportJobTransferResponse = {
          ...status(job),
          ...(job.transferPage ? { page: job.transferPage } : {}),
        };
        return json(output);
      }
      if (url.pathname === "/explanations") {
        if (
          [...url.searchParams.keys()].length !== 1 ||
          url.searchParams.getAll("hash").length !== 1
        )
          return new Response(null, { status: 400 });
        const query = importJobExplanationQuerySchema.parse({ hash: url.searchParams.get("hash") });
        const found = job.explanations.find((item) => item.hash === query.hash);
        const output: ImportJobExplanationResponse = {
          ...status(job),
          safeTxHash: query.hash,
          status: found?.explanation
            ? "available"
            : !found && job.state === "running"
              ? "pending"
              : "unavailable",
          ...(found?.explanation ? { explanation: found.explanation } : {}),
        };
        return json(output);
      }
      return new Response(null, { status: 404 });
    } catch {
      return json({ error: "Could not read the import job" }, 400);
    }
  }

  async alarm(): Promise<void> {
    let leased: ImportJobRecord | undefined;
    try {
      const current = await this.storage.read();
      if (!current) return;
      if (this.now() >= current.expires) {
        this.active?.abort();
        this.retention?.stop();
        this.retention?.cancel(current);
        await this.storage.clear();
        await this.admission.release();
        return;
      }
      if (current.state !== "running") {
        await this.storage.alarm(this.nextAlarm(current));
        await this.admission.release();
        if (current.state !== "cancelled") this.retention?.wake();
        return;
      }
      const waitUntil = Math.max(current.nextStart, current.lease?.until ?? 0);
      if (waitUntil > this.now()) {
        await this.storage.alarm(Math.min(waitUntil, current.expires));
        return;
      }
      leased = await this.storage.atomic(async (values) => {
        const value = await values.read();
        if (
          !value ||
          value.state !== "running" ||
          value.generation !== current.generation ||
          (value.lease && value.lease.until > this.now())
        )
          return undefined;
        if (value.attempts >= 2) {
          const { lease: _lease, ...rest } = value;
          await values.write({ ...rest, state: "stopped", reason: "interrupted", queue: [] });
          return undefined;
        }
        // Reserve the maximum incoming source page before starting work; never evict retained evidence.
        if (sourceSize(value) + IMPORT_JOB_LIMITS.responseBytes + 4096 > RECORD_BYTES) {
          await values.write({ ...value, state: "stopped", reason: "storage_limit", queue: [] });
          return undefined;
        }
        const next = {
          ...value,
          lease: { id: crypto.randomUUID(), until: this.now() + 5000 },
          nextStart: this.now() + IMPORT_JOB_LIMITS.intervalMs,
        };
        await values.write(next);
        return next;
      });
      if (!leased) {
        const stopped = await this.storage.read();
        await this.storage.alarm(this.nextAlarm(stopped ?? current));
        if (!stopped || stopped.state !== "running") await this.admission.release();
        if (stopped && stopped.state !== "running" && stopped.state !== "cancelled")
          this.retention?.wake();
        return;
      }
      const startAt = await this.admission.source(leased.expires);
      if (startAt > this.now()) {
        await this.storage.atomic(async (values) => {
          const value = await values.read();
          if (
            !value ||
            value.generation !== leased?.generation ||
            value.lease?.id !== leased?.lease?.id
          )
            return;
          const { lease: _lease, ...rest } = value;
          await values.write({ ...rest, nextStart: Math.min(startAt, value.expires) });
        });
        await this.storage.alarm(Math.min(startAt, leased.expires));
        return;
      }
      const beforeFetch = await this.storage.read();
      if (
        !beforeFetch ||
        beforeFetch.generation !== leased.generation ||
        beforeFetch.lease?.id !== leased.lease?.id ||
        beforeFetch.state !== "running" ||
        this.now() >= beforeFetch.expires
      )
        return;
      const charged = await this.storage.atomic(async (values) => {
        const value = await values.read();
        if (
          !value ||
          value.state !== "running" ||
          value.generation !== leased?.generation ||
          value.lease?.id !== leased?.lease?.id ||
          value.attempts >= 2
        )
          return false;
        await values.write({ ...value, attempts: value.attempts + 1 });
        return true;
      });
      if (!charged) return;
      const next = leased.queue[0];
      if (!next) throw new Error("Missing queued source page");
      const controller = new AbortController();
      this.active = controller;
      await this.storage.alarm(Math.min(leased.lease?.until ?? leased.expires, leased.expires));
      controller.signal.throwIfAborted();
      const transfer = next.kind === "incoming-transfers";
      const page = transfer
        ? safeTransferActivityPageSchema.parse(
            await readSafeTransferActivityPage({
              query: leased.scope,
              prefix: leased.prefix,
              signal: controller.signal,
              fetcher: this.fetcher,
              retrievedAt: new Date(this.now()).toISOString(),
              ...(this.env.SAFE_API_KEY ? { apiKey: this.env.SAFE_API_KEY } : {}),
            }),
          )
        : safeImportPageSchema.parse(
            await readSafeImportPage({
              query: { ...leased.scope, ...next },
              ...(leased.nonceFloor !== undefined ? { nonceFloor: leased.nonceFloor } : {}),
              prefix: leased.prefix,
              signal: controller.signal,
              fetcher: this.fetcher,
              retrievedAt: new Date(this.now()).toISOString(),
              ...(this.env.SAFE_API_KEY ? { apiKey: this.env.SAFE_API_KEY } : {}),
            }),
          );
      if (controller.signal.aborted) return;
      const after = await this.storage.read();
      if (
        !after ||
        after.generation !== leased.generation ||
        after.lease?.id !== leased.lease?.id ||
        this.now() >= after.expires ||
        after.state !== "running"
      )
        return;
      const explanations: ImportJobRecord["explanations"] = [];
      if (page.schemaVersion === "safu.safe-import.v1") {
        for (const row of page.rows) {
          controller.signal.throwIfAborted();
          try {
            explanations.push({
              hash: row.proposal.safeTxHash,
              explanation: parseDecodingEvidence(decodeProposal(row.proposal)),
            });
          } catch {
            explanations.push({ hash: row.proposal.safeTxHash });
          }
        }
      }
      await this.storage.atomic(async (values) => {
        const latest = await values.read();
        if (
          !latest ||
          latest.generation !== leased?.generation ||
          latest.lease?.id !== leased?.lease?.id ||
          latest.state !== "running" ||
          this.now() >= latest.expires
        )
          return;
        const { lease: _lease, ...rest } = latest;
        if (size({ ...status(latest), page }) > IMPORT_JOB_LIMITS.responseBytes) {
          await values.write({ ...rest, state: "stopped", reason: "storage_limit", queue: [] });
          return;
        }
        const queue = latest.queue.slice(1);
        const discovery =
          latest.purpose === "visible-history-discovery" &&
          page.schemaVersion === "safu.safe-import.v1" &&
          page.status === "ok"
            ? historyDiscoveryStop([...latest.pages, page], latest.historyAnchors ?? [], this.now())
            : undefined;
        const pendingContinues =
          latest.purpose === "visible-pending-refresh" &&
          latest.pendingPageLimit !== undefined &&
          latest.pendingPageLimit > 1 &&
          page.schemaVersion === "safu.safe-import.v1" &&
          page.status === "ok" &&
          pendingRefreshStop([...latest.pages, page], latest.pendingPageLimit, this.now()) ===
            undefined;
        if (
          page.schemaVersion === "safu.safe-import.v1" &&
          (latest.purpose === undefined ||
            pendingContinues ||
            (latest.purpose === "visible-history-discovery" && discovery === undefined)) &&
          page.status === "ok" &&
          page.nextOffset !== null &&
          page.offset < (IMPORT_JOB_LIMITS.pagesPerKind - 1) * 2
        )
          queue.push({ kind: page.kind, offset: page.nextOffset });
        const reason: Reason =
          page.status === "unavailable"
            ? "source_unavailable"
            : page.status === "rate_limited"
              ? "source_rate_limited"
              : page.status === "auth_required"
                ? "source_auth_required"
                : page.status === "unsupported"
                  ? "source_unsupported"
                  : undefined;
        const record: ImportJobRecord = {
          ...rest,
          pages:
            page.schemaVersion === "safu.safe-import.v1" ? [...latest.pages, page] : latest.pages,
          ...(page.schemaVersion === "safu.safe-transfer-activity.v1"
            ? { transferPage: page }
            : {}),
          attempts: 0,
          queue: reason ? [] : queue,
          state: reason ? "stopped" : queue.length ? "running" : "complete",
          ...(reason ? { reason } : {}),
          ...(latest.purpose === "visible-history-discovery" && (reason || discovery)
            ? { discovery: reason ? "failure" : discovery }
            : {}),
        };
        if (sourceSize(record) > RECORD_BYTES) {
          await values.write({ ...rest, state: "stopped", reason: "storage_limit", queue: [] });
          return;
        }
        for (const item of explanations) {
          if (record.explanations.some((entry) => entry.hash === item.hash)) continue;
          const candidate = { ...record, explanations: [...record.explanations, item] };
          record.explanations.push(
            sourceSize(candidate) <= RECORD_BYTES ? item : { hash: item.hash },
          );
        }
        await values.write(record);
      });
      const saved = await this.storage.read();
      if (saved) {
        await this.storage.alarm(this.nextAlarm(saved));
        if (saved.state !== "running") await this.admission.release();
        if (saved.state !== "cancelled") this.retention?.wake();
      }
    } catch {
      await this.storage.atomic(async (values) => {
        const latest = await values.read();
        if (
          !latest ||
          latest.state !== "running" ||
          latest.generation !== leased?.generation ||
          latest.lease?.id !== leased?.lease?.id
        )
          return;
        const { lease: _lease, ...rest } = latest;
        await values.write({ ...rest, state: "stopped", reason: "interrupted", queue: [] });
      });
      const saved = await this.storage.read();
      if (saved) {
        await this.storage.alarm(this.nextAlarm(saved));
        await this.admission.release();
        if (saved.state !== "cancelled") this.retention?.wake();
      }
    } finally {
      this.active = undefined;
    }
  }
}

/** SQLite-backed KV (2MiB per key/value) and alarms. No network or crypto in transactions. */
export class SafeImportJob extends DurableObject<ImportJobEnv> {
  private readonly job: ImportJobController;
  constructor(
    ctx: DurableObjectState,
    env: ImportJobEnv,
    options: { fetcher?: typeof fetch; now?: () => number } = {},
  ) {
    super(ctx, env);
    this.job = new ImportJobController(
      {
        read: () => ctx.storage.get<ImportJobRecord>("job"),
        write: (value) => ctx.storage.put("job", value),
        atomic: (action) =>
          ctx.storage.transaction((txn) =>
            action({
              read: () => txn.get<ImportJobRecord>("job"),
              write: (value) => txn.put("job", value),
            }),
          ),
        alarm: (at) => ctx.storage.setAlarm(at),
        clear: async () => {
          await ctx.storage.deleteAll();
          await ctx.storage.deleteAlarm();
        },
      },
      env,
      options.fetcher ?? fetch,
      options.now ?? Date.now,
      {
        register: async (expires) => (await this.coordinate("register", expires)).allowed,
        source: async (expires) => (await this.coordinate("source", expires)).startAt,
        release: async () => {
          await this.coordinate("release", Date.now());
        },
      },
      ctx.id.toString(),
      { waitUntil: (task) => ctx.waitUntil(task) },
    );
  }
  private async coordinate(action: "register" | "source" | "release", expires: number) {
    if (!this.env.SAFE_IMPORT_JOBS) throw new Error("Import admission unavailable");
    const response = await this.env.SAFE_IMPORT_JOBS.getByName("admission-v1").fetch(
      "https://job/admission",
      { method: "POST", body: JSON.stringify({ action, id: this.ctx.id.toString(), expires }) },
    );
    if (!response.ok) throw new Error("Import admission unavailable");
    return admissionResponse.parse(await response.json());
  }
  async fetch(request: Request): Promise<Response> {
    if (new URL(request.url).pathname === "/admission") {
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const text = await request.text();
      if (text.length > 1024) return new Response(null, { status: 400 });
      const query = admissionQuery.safeParse(JSON.parse(text));
      if (!query.success) return new Response(null, { status: 400 });
      const result = await this.ctx.storage.transaction(async (txn) => {
        const now = Date.now();
        const stored = (await txn.get<AdmissionRecord>("admission")) ?? { leases: [], starts: [] };
        const leases = stored.leases.filter(
          (lease) =>
            lease.expires > now &&
            lease.id !== (query.data.action === "release" ? query.data.id : ""),
        );
        const starts = stored.starts.filter((start) => start > now - 1000);
        let allowed = leases.some((lease) => lease.id === query.data.id);
        let startAt = now;
        if (
          query.data.action === "register" &&
          !allowed &&
          leases.length < 32 &&
          query.data.expires > now &&
          query.data.expires <= now + IMPORT_JOB_LIMITS.ttlMs
        ) {
          leases.push({ id: query.data.id, expires: query.data.expires });
          allowed = true;
        }
        if (query.data.action === "source") {
          if (!allowed) startAt = query.data.expires;
          else if (starts.length >= 2) startAt = (starts[0] ?? now) + 1000;
          else starts.push(now);
        }
        await txn.put("admission", { leases, starts });

        return json({ allowed, startAt });
      });
      await this.ctx.storage.setAlarm(Date.now() + IMPORT_JOB_LIMITS.ttlMs);
      return result;
    }
    return this.job.fetch(request);
  }
  async alarm(): Promise<void> {
    // Coordinator records self-prune on every call; idle cleanup uses its own alarm.
    if (this.ctx.id.equals(this.env.SAFE_IMPORT_JOBS?.idFromName("admission-v1") ?? this.ctx.id)) {
      await this.ctx.storage.deleteAll();
      return;
    }
    await this.job.alarm();
  }
}

const admissionQuery = z.strictObject({
  action: z.enum(["register", "source", "release"]),
  id: z
    .string()
    .length(64)
    .regex(/^[0-9a-f]{64}$/),
  expires: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});
const admissionResponse = z.strictObject({
  allowed: z.boolean(),
  startAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});
interface AdmissionRecord {
  leases: { id: string; expires: number }[];
  starts: number[];
}
