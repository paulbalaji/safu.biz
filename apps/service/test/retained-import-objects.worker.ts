import { z } from "zod";
import { retainedImportObjectName, retainedImportScopeSchema } from "@safu/core/retained-imports";
import {
  SafeImportArchive,
  SafeImportArchiveAdmission,
  reserveRetainedImport,
  type RetainedImportBindings,
} from "../src/retained-import-worker.js";
import { retainedReservationSchema } from "../src/retained-import-admission.js";

// Local-only proof uses the actual production wrappers with a fixed environment
// clock. Faults/counters are fixture endpoints and never enter archive storage.
interface FixtureEnv extends RetainedImportBindings {
  SAFE_IMPORT_ARCHIVES: DurableObjectNamespace;
  SAFE_IMPORT_ARCHIVE_ADMISSION: DurableObjectNamespace;
  FIXTURE_NOW: string;
  FIXTURE_CLEANUP_MODE: string;
}
export class RetainedArchiveObjectFixture extends SafeImportArchive {
  constructor(
    ctx: DurableObjectState,
    private readonly fixtureEnv: FixtureEnv,
  ) {
    super(ctx, fixtureEnv, { now: () => Number(fixtureEnv.FIXTURE_NOW) });
  }
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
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
    return super.fetch(request);
  }
}
export class RetainedAdmissionObjectFixture extends SafeImportArchiveAdmission {
  constructor(ctx: DurableObjectState, env: FixtureEnv) {
    super(ctx, env, { now: () => Number(env.FIXTURE_NOW) });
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
const reserveInput = z.strictObject({
  scope: retainedImportScopeSchema,
  expiresAt: z.iso.datetime(),
});
export default {
  async fetch(request: Request, env: FixtureEnv): Promise<Response> {
    const url = new URL(request.url);
    if (!["127.0.0.1", "localhost"].includes(url.hostname))
      return new Response(null, { status: 403 });
    if (url.pathname === "/health") return Response.json({ status: "ok" });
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
