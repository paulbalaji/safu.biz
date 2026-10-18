import { z } from "zod";
import { createProposal } from "@safu/core";
import { zeroAddress } from "viem";
import { SafeImportJob, type ImportJobRecord, type ImportJobEnv } from "../src/import-job.js";
import { createApp } from "../src/index.js";
import {
  retainedImportObjectName,
  retainedImportScopeSchema,
  retainedPageWriteSchema,
} from "@safu/core/retained-imports";
import {
  SafeImportArchive,
  SafeImportArchiveAdmission,
  reserveRetainedImport,
  type RetainedImportBindings,
} from "../src/retained-import-worker.js";
import { retainedReservationSchema } from "../src/retained-import-admission.js";

// Local-only proof uses the actual production wrappers with a fixed environment
// clock. Faults/counters are fixture endpoints and never enter archive storage.
interface FixtureEnv extends RetainedImportBindings, ImportJobEnv {
  SAFE_IMPORT_ARCHIVES: DurableObjectNamespace;
  SAFE_IMPORT_ARCHIVE_ADMISSION: DurableObjectNamespace;
  FIXTURE_NOW: string;
  FIXTURE_CLEANUP_MODE: string;
  FIXTURE_CLOCK_OFFSET: string;
  FIXTURE_DYNAMIC_CLOCK: string;
  SAFE_IMPORT_JOBS: DurableObjectNamespace;
}
const fixtureNow = (env: FixtureEnv) =>
  env.FIXTURE_DYNAMIC_CLOCK === "1"
    ? Date.now() + Number(env.FIXTURE_CLOCK_OFFSET)
    : Number(env.FIXTURE_NOW);
const gateway = createApp({
  clientFactory: () => {
    throw new Error("Native retained proof must never use RPC");
  },
  safeImportFetch: async () => {
    throw new Error("Source reads belong only to the fixture job");
  },
});
export class RetainedArchiveObjectFixture extends SafeImportArchive {
  private heldRequests = 0;
  private readonly cancellationStatuses: number[] = [];
  private held:
    | { stage: "begin" | "page" | "history-page" | "seal"; promise: Promise<void>; release(): void }
    | undefined;
  constructor(
    ctx: DurableObjectState,
    private readonly fixtureEnv: FixtureEnv,
  ) {
    super(ctx, fixtureEnv, { now: () => fixtureNow(fixtureEnv) });
  }
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/fixture/hold" && request.method === "POST") {
      const stage = z
        .enum(["begin", "page", "history-page", "seal"])
        .parse(url.searchParams.get("stage"));
      let release = () => {};
      const promise = new Promise<void>((resolve) => {
        release = resolve;
      });
      this.held = { stage, promise, release };
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/fixture/release" && request.method === "POST") {
      this.held?.release();
      this.held = undefined;
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/fixture/holding") return Response.json({ requests: this.heldRequests });
    if (url.pathname === "/fixture/cancellations")
      return Response.json({ statuses: this.cancellationStatuses });
    const historyPageHeld =
      this.held?.stage === "history-page" &&
      url.pathname.endsWith("/pages") &&
      retainedPageWriteSchema.parse(await request.clone().json()).page.kind === "history";
    if (
      this.held &&
      ((this.held.stage === "begin" && url.pathname === "/internal/captures") ||
        (this.held.stage === "page" && url.pathname.endsWith("/pages")) ||
        (this.held.stage === "seal" && url.pathname.endsWith("/seal")) ||
        historyPageHeld)
    ) {
      const held = this.held;
      this.heldRequests++;
      try {
        await held.promise;
      } finally {
        this.heldRequests--;
      }
    }
    if (url.pathname === "/fixture/physical" && request.method === "GET") {
      const values = await this.ctx.storage.list();
      return Response.json({
        records: values.size,
        bytes: [...values.values()].reduce<number>(
          (total, value) => total + new TextEncoder().encode(JSON.stringify(value)).byteLength,
          0,
        ),
        keys: [...values.keys()],
      });
    }
    if (url.pathname === "/internal/cleanup" && request.headers.get("x-fixture-direct") !== "1") {
      if (this.fixtureEnv.FIXTURE_CLEANUP_MODE === "interrupted")
        return Response.json({ empty: false }, { status: 503 });
      if (this.fixtureEnv.FIXTURE_CLEANUP_MODE === "lost-ack") {
        const cleaned = await super.fetch(request);
        await cleaned.body?.cancel();
        return Response.json({ empty: false }, { status: 503 });
      }
    }
    const response = await super.fetch(request);
    if (/^\/internal\/captures\/[^/]+\/cancel$/.test(url.pathname)) {
      this.cancellationStatuses.push(response.status);
      if (this.cancellationStatuses.length > 4) this.cancellationStatuses.shift();
    }
    return response;
  }
}
export class RetainedAdmissionObjectFixture extends SafeImportArchiveAdmission {
  constructor(ctx: DurableObjectState, env: FixtureEnv) {
    super(ctx, env, { now: () => fixtureNow(env) });
  }
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/fixture/alarm" && request.method === "POST") {
      await super.alarm();
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/fixture/ledger" && request.method === "GET") {
      const stored = await this.ctx.storage.get<unknown>("retained-import-admission:v1");
      const ledger =
        stored === undefined
          ? { reservations: [] }
          : z
              .object({
                reservations: z.array(
                  retainedReservationSchema.extend({ failures: z.number(), retryAt: z.number() }),
                ),
              })
              .parse(stored);
      return Response.json({
        records: ledger.reservations.length,
        bytes: ledger.reservations.reduce((total, item) => total + item.bytes, 0),
        retryAt: ledger.reservations
          .filter((item) => item.failures > 0)
          .map((item) => item.retryAt),
        alarm: await this.ctx.storage.getAlarm(),
      });
    }
    return super.fetch(request);
  }
}
export class RetainedSourceJobFixture extends SafeImportJob {
  private readonly sourceLedger: { requests: number };
  constructor(ctx: DurableObjectState, env: FixtureEnv) {
    const sourceLedger = { requests: 0 };
    super(ctx, env, {
      now: () => fixtureNow(env),
      fetcher: async (input, init) => {
        const url = new URL(String(input));
        if (url.origin !== "https://api.safe.global" || init?.redirect !== "manual")
          throw new Error("Unexpected fixture source request");
        const match = /\/safes\/(0x[0-9a-fA-F]{40})\/multisig-transactions\/$/.exec(url.pathname);
        const safe = retainedImportScopeSchema.parse({ chainId: 1, safe: match?.[1] }).safe;
        sourceLedger.requests++;
        const proposal = createProposal({
          chainId: 1,
          safe,
          transaction: {
            to: "0x0000000000000000000000000000000000000999",
            value: "7",
            data: "0x12345678",
            operation: 0,
            nonce: "9",
            safeTxGas: "0",
            baseGas: "0",
            gasPrice: "0",
            gasToken: zeroAddress,
            refundReceiver: zeroAddress,
          },
        });
        const refresh = BigInt(safe) === 104n || BigInt(safe) === 105n;
        if (
          refresh &&
          (url.searchParams.get("executed") !== "false" || url.searchParams.get("offset") !== "0")
        )
          throw new Error("Refresh must only read pending offset zero");
        const next = new URL(url);
        next.searchParams.set("offset", "2");
        const second = createProposal({
          chainId: 1,
          safe,
          transaction: { ...proposal.transaction, nonce: "10" },
        });
        return Response.json({
          count: refresh ? 3 : 1,
          next: refresh ? next.toString() : null,
          results: [
            {
              safe,
              ...proposal.transaction,
              safeTxHash: proposal.safeTxHash,
              confirmations: [],
              isExecuted: url.searchParams.get("executed") === "true",
              isSuccessful: null,
              transactionHash: null,
              blockNumber: null,
              submissionDate: null,
              executionDate: null,
            },
            ...(refresh
              ? [
                  {
                    safe,
                    ...second.transaction,
                    safeTxHash: second.safeTxHash,
                    confirmations: [],
                    isExecuted: false,
                    isSuccessful: null,
                    transactionHash: null,
                    blockNumber: null,
                    submissionDate: null,
                    executionDate: null,
                  },
                ]
              : []),
          ],
        });
      },
    });
    this.sourceLedger = sourceLedger;
  }
  async fetch(request: Request): Promise<Response> {
    if (new URL(request.url).pathname === "/fixture/status") {
      const record = await this.ctx.storage.get<ImportJobRecord>("job");
      return Response.json({
        record: record ?? null,
        sourceRequests: this.sourceLedger.requests,
        alarm: await this.ctx.storage.getAlarm(),
      });
    }
    return super.fetch(request);
  }
}
const reserveInput = z.strictObject({
  scope: retainedImportScopeSchema,
  expiresAt: z.iso.datetime(),
});
export default {
  async fetch(request: Request, env: FixtureEnv, context: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (!["127.0.0.1", "localhost"].includes(url.hostname))
      return new Response(null, { status: 403 });
    if (url.pathname === "/health") return Response.json({ status: "ok" });
    if (url.pathname.startsWith("/api/")) return gateway.fetch(request, env, context);
    const job = /^\/fixture\/jobs\/([0-9a-f]{64})$/.exec(url.pathname);
    if (job?.[1])
      return env.SAFE_IMPORT_JOBS.get(env.SAFE_IMPORT_JOBS.idFromString(job[1])).fetch(
        "https://job/fixture/status",
      );
    if (url.pathname === "/reserve" && request.method === "POST") {
      try {
        return Response.json(
          await reserveRetainedImport(
            env,
            reserveInput.parse(await request.json()),
            request.signal,
          ),
        );
      } catch {
        return Response.json({ error: "reservation_refused" }, { status: 503 });
      }
    }
    if (url.pathname.startsWith("/admission/")) {
      url.pathname = url.pathname.slice("/admission".length);
      return env.SAFE_IMPORT_ARCHIVE_ADMISSION.getByName("retained-import-admission-v1").fetch(
        new Request(url, request),
      );
    }
    if (url.pathname.startsWith("/archive/")) {
      const scope = retainedImportScopeSchema.parse({
        chainId: Number(url.searchParams.get("chainId")),
        safe: url.searchParams.get("safe"),
      });
      url.pathname = url.pathname.slice("/archive".length);
      // Object routing parameters are not part of the controller's operation query.
      if (url.pathname.startsWith("/internal/") || url.pathname.startsWith("/fixture/")) {
        url.searchParams.delete("chainId");
        url.searchParams.delete("safe");
      }
      return env.SAFE_IMPORT_ARCHIVES.getByName(retainedImportObjectName(scope)).fetch(
        new Request(url, request),
      );
    }
    return new Response(null, { status: 404 });
  },
};
