import { createApp } from "../src/index.js";
import { ApiError } from "../src/service-rpc.js";
import { z } from "zod";
import {
  NativeCoordination,
  type NativeWorkerBindings,
} from "../src/native-coordination-worker.js";
import { NATIVE_COORDINATION_NAME } from "../src/native-coordination-http.js";

// Local-only entrypoint. No fixture route is exported by the production Worker.
interface FixtureBindings extends NativeWorkerBindings {
  FIXTURE_OFFSET: string;
  FIXTURE_BODY_DIAGNOSTIC?: string;
  FIXTURE_EARLY_REFUSAL_QUALIFICATION?: string;
  FIXTURE_INGRESS_DIAGNOSTIC?: string;
  FIXTURE_INTERNAL_BODY_QUALIFICATION?: string;
  FIXTURE_MAX_ADMISSION?: string;
  FIXTURE_OWNER_CHAIN_QUALIFICATION?: string;
  FIXTURE_OWNER_CHAIN_PAGINATION_QUALIFICATION?: string;
}
let offset = 0;
const workerSignals = { started: 0, aborted: 0 };
const ownerChainHttp: { method: string; path: string; status: number }[] = [];
let ownerChainHttpOverflow = false;
type Upload = "A" | "B" | "C";
interface BodyEvent {
  upload: Upload;
  event:
    | "worker-entry"
    | "worker-return"
    | "worker-throw"
    | "stub-start"
    | "stub-return"
    | "stub-throw"
    | "do-entry"
    | "do-return"
    | "do-throw"
    | "observer-installed"
    | "observer-unavailable"
    | "pipe-start"
    | "pipe-abort"
    | "pipe-fulfilled"
    | "pipe-rejected"
    | "immediate-entry"
    | "immediate-return"
    | "carrier-entry"
    | "carrier-cancel"
    | "carrier-response"
    | "carrier-text";
  at: number;
  status?: number;
  reason?: "body_timeout" | "other";
}
class BodyTrace {
  readonly rows: BodyEvent[] = [];
  overflow = false;
  add(upload: Upload, event: BodyEvent["event"], extra: Pick<BodyEvent, "status" | "reason"> = {}) {
    if (this.rows.length >= 32) {
      this.overflow = true;
      return;
    }
    this.rows.push({ upload, event, at: Date.now(), ...extra });
  }
}
const workerTrace = new BodyTrace();
function uploadLabel(request: Request, earlyRefusal = false): Upload | undefined {
  if (request.method !== "POST") return;
  const contentType = request.headers.get("content-type");
  if (earlyRefusal && contentType === "text/plain; fixture=B") return "B";
  return contentType === "application/json; fixture=A"
    ? "A"
    : contentType === "application/json; fixture=B"
      ? "B"
      : contentType === "application/json; fixture=C"
        ? "C"
        : undefined;
}
function observeBody(request: Request, upload: Upload, trace: BodyTrace) {
  const body = request.body;
  if (!body) {
    trace.add(upload, "observer-unavailable");
    return;
  }
  const original = body.pipeTo.bind(body);
  const observed: typeof body.pipeTo = (destination, options) => {
    trace.add(upload, "pipe-start");
    const signal = options?.signal;
    const abort = () =>
      trace.add(upload, "pipe-abort", {
        reason:
          signal?.reason instanceof ApiError && signal.reason.code === "body_timeout"
            ? "body_timeout"
            : "other",
      });
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    // Same destination, options and returned promise: no wrapping/teeing/extra read.
    const raw = original(destination, options);
    void raw.then(
      () => {
        trace.add(upload, "pipe-fulfilled");
        signal?.removeEventListener("abort", abort);
      },
      () => {
        trace.add(upload, "pipe-rejected");
        signal?.removeEventListener("abort", abort);
      },
    );
    return raw;
  };
  try {
    body.pipeTo = observed;
    trace.add(upload, body.pipeTo === observed ? "observer-installed" : "observer-unavailable");
  } catch {
    trace.add(upload, "observer-unavailable");
  }
}
const gateway = createApp({ now: () => Date.now() + offset });
export class NativeCoordinationLocal extends NativeCoordination {
  private readonly signals = { started: 0, aborted: 0 };
  private readonly bodyTrace = new BodyTrace();
  private readonly bodyDiagnostic: boolean;
  private readonly maximumAdmission: boolean;
  private readonly earlyRefusalQualification: boolean;
  private readonly ownerChainQualification: boolean;
  private readonly ownerChainPaginationQualification: boolean;
  constructor(ctx: DurableObjectState, env: FixtureBindings) {
    super(ctx, env, { now: () => Date.now() + Number(env.FIXTURE_OFFSET) });
    this.bodyDiagnostic = env.FIXTURE_BODY_DIAGNOSTIC === "1";
    this.maximumAdmission = env.FIXTURE_MAX_ADMISSION === "1";
    this.earlyRefusalQualification = env.FIXTURE_EARLY_REFUSAL_QUALIFICATION === "1";
    this.ownerChainQualification = env.FIXTURE_OWNER_CHAIN_QUALIFICATION === "1";
    this.ownerChainPaginationQualification =
      this.ownerChainQualification && env.FIXTURE_OWNER_CHAIN_PAGINATION_QUALIFICATION === "1";
  }
  async fetch(request: Request) {
    const path = new URL(request.url).pathname;
    if (path === "/fixture/stats" || path === "/fixture/alarm") {
      const namespace = this.env.NATIVE_COORDINATION;
      if (!namespace || !this.ctx.id.equals(namespace.idFromName(NATIVE_COORDINATION_NAME)))
        return new Response(null, { status: 503 });
      if (path === "/fixture/alarm") {
        await super.alarm();
        return new Response(null, { status: 204 });
      }
      const tables = this.ctx.storage.sql
        .exec(
          "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'native_%' ORDER BY name",
        )
        .toArray();
      return Response.json({
        tables,
        alarm: await this.ctx.storage.getAlarm(),
        records: tables.length
          ? this.ctx.storage.sql
              .exec("SELECT records FROM native_coordination_meta WHERE id=1")
              .toArray()
          : [],
        timingSafeEqual: typeof crypto.subtle.timingSafeEqual === "function",
        signals: this.signals,
        ...(this.earlyRefusalQualification
          ? {
              earlyRefusal: {
                meta: tables.length
                  ? this.ctx.storage.sql
                      .exec(
                        "SELECT revision,records,bytes,scopes FROM native_coordination_meta WHERE id=1",
                      )
                      .toArray()
                  : [],
                proposals: tables.length
                  ? this.ctx.storage.sql
                      .exec("SELECT COUNT(*) AS count FROM native_coordination_proposals")
                      .toArray()
                  : [],
                scopes: tables.length
                  ? this.ctx.storage.sql
                      .exec("SELECT COUNT(*) AS count FROM native_coordination_scopes")
                      .toArray()
                  : [],
                rate: tables.length
                  ? this.ctx.storage.sql
                      .exec("SELECT start,count FROM native_http_rate WHERE id=1")
                      .toArray()
                  : [],
              },
            }
          : {}),
        ...(this.maximumAdmission
          ? {
              physicalDatabaseBytes: this.ctx.storage.sql.databaseSize,
              ledger: tables.length
                ? this.ctx.storage.sql
                    .exec(
                      "SELECT revision,records,bytes,scopes FROM native_coordination_meta WHERE id=1",
                    )
                    .toArray()
                : [],
            }
          : {}),
        ...(this.ownerChainQualification && tables.length
          ? {
              ownerChain: {
                meta: this.ctx.storage.sql
                  .exec(
                    "SELECT revision,records,bytes,scopes FROM native_coordination_meta WHERE id=1",
                  )
                  .toArray(),
                proposals: this.ctx.storage.sql
                  .exec(
                    this.ownerChainPaginationQualification
                      ? "SELECT * FROM native_coordination_proposals ORDER BY id LIMIT 3"
                      : "SELECT * FROM native_coordination_proposals ORDER BY id LIMIT 2",
                  )
                  .toArray(),
                scopes: this.ctx.storage.sql
                  .exec("SELECT * FROM native_coordination_scopes ORDER BY scope LIMIT 2")
                  .toArray(),
                indexes: this.ctx.storage.sql
                  .exec(
                    "SELECT name,sql FROM sqlite_master WHERE type='index' AND tbl_name='native_coordination_proposals' ORDER BY name LIMIT 8",
                  )
                  .toArray(),
                rate: this.ctx.storage.sql
                  .exec("SELECT start,count FROM native_http_rate WHERE id=1")
                  .toArray(),
              },
            }
          : {}),
        ...(this.bodyDiagnostic
          ? { bodyTrace: this.bodyTrace.rows, traceOverflow: this.bodyTrace.overflow }
          : {}),
      });
    }
    const upload = this.bodyDiagnostic
      ? uploadLabel(request, this.earlyRefusalQualification)
      : undefined;
    if (upload) {
      this.bodyTrace.add(upload, "do-entry");
      observeBody(request, upload, this.bodyTrace);
    }
    this.signals.started++;
    const aborted = () => {
      this.signals.aborted++;
    };
    request.signal.addEventListener("abort", aborted, { once: true });
    if (request.signal.aborted) aborted();
    try {
      const response = await super.fetch(request);
      if (upload) this.bodyTrace.add(upload, "do-return", { status: response.status });
      return response;
    } catch (cause) {
      if (upload) this.bodyTrace.add(upload, "do-throw");
      throw cause;
    } finally {
      request.signal.removeEventListener("abort", aborted);
    }
  }
}
export default {
  async fetch(request: Request, env: FixtureBindings) {
    offset = Number(env.FIXTURE_OFFSET);
    const path = new URL(request.url).pathname;
    if (env.FIXTURE_INGRESS_DIAGNOSTIC === "1") {
      const status =
        path === "/fixture/immediate-400"
          ? 400
          : path === "/fixture/immediate-503"
            ? 503
            : undefined;
      if (status && request.method === "POST") {
        const upload = status === 400 ? "A" : "B";
        workerTrace.add(upload, "immediate-entry");
        // Do not inspect, read, cancel or otherwise touch the incoming body.
        const response = Response.json(
          { error: { code: "fixture_control", message: "Synthetic fixture response." } },
          { status },
        );
        workerTrace.add(upload, "immediate-return", { status });
        return response;
      }
    }
    if (env.FIXTURE_INGRESS_DIAGNOSTIC === "1" || env.FIXTURE_INTERNAL_BODY_QUALIFICATION === "1") {
      if (path === "/fixture/internal-body" && request.method === "GET") {
        const startedAt = Date.now();
        workerTrace.add("C", "carrier-entry");
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("{"));
          },
          cancel() {
            workerTrace.add("C", "carrier-cancel");
          },
        });
        const response = await gateway.fetch(
          new Request(
            "https://native/api/native/v1/chains/31337/safes/0x1111111111111111111111111111111111111111/proposals",
            {
              method: "POST",
              body,
              headers: {
                "Content-Type": "application/json; fixture=C",
                Authorization: `Bearer ${env.NATIVE_COORDINATION_API_KEY ?? ""}`,
              },
              signal: AbortSignal.any([request.signal, AbortSignal.timeout(10000)]),
            },
          ),
          env,
        );
        const responseAt = Date.now();
        workerTrace.add("C", "carrier-response", { status: response.status });
        const text = await response.text();
        const textCompletedAt = Date.now();
        workerTrace.add("C", "carrier-text", { status: response.status });
        const code = z
          .object({ error: z.object({ code: z.string().max(64) }) })
          .parse(JSON.parse(text)).error.code;
        return Response.json({
          startedAt,
          responseAt,
          textCompletedAt,
          status: response.status,
          code,
          bodyBytes: new TextEncoder().encode(text).byteLength,
        });
      }
    }
    if (path.startsWith("/fixture/")) {
      const namespace = env.NATIVE_COORDINATION;
      if (!namespace) return new Response(null, { status: 503 });
      const wrong = path === "/fixture/wrong-id";
      const target = namespace.getByName(
        wrong ? "caller-must-not-select-this" : NATIVE_COORDINATION_NAME,
      );
      const response = await target.fetch(
        new Request(
          wrong
            ? "https://native/api/native/v1/chains/31337/safes/0x1111111111111111111111111111111111111111/proposals"
            : `https://native${path}`,
          request,
        ),
      );
      const observed = new Response(response.body, response);
      observed.headers.set("x-fixture-worker-started", String(workerSignals.started));
      observed.headers.set("x-fixture-worker-aborted", String(workerSignals.aborted));
      if (env.FIXTURE_OWNER_CHAIN_QUALIFICATION === "1")
        observed.headers.set(
          "x-fixture-owner-chain-http",
          JSON.stringify({ requests: ownerChainHttp, overflow: ownerChainHttpOverflow }),
        );
      if (env.FIXTURE_BODY_DIAGNOSTIC === "1")
        observed.headers.set(
          "x-fixture-worker-trace",
          JSON.stringify({ rows: workerTrace.rows, overflow: workerTrace.overflow }),
        );
      return observed;
    }
    if (!path.startsWith("/api/native/")) return gateway.fetch(request, env);
    const upload =
      env.FIXTURE_BODY_DIAGNOSTIC === "1"
        ? uploadLabel(request, env.FIXTURE_EARLY_REFUSAL_QUALIFICATION === "1")
        : undefined;
    if (upload) workerTrace.add(upload, "worker-entry");
    workerSignals.started++;
    const aborted = () => {
      workerSignals.aborted++;
    };
    request.signal.addEventListener("abort", aborted, { once: true });
    if (request.signal.aborted) aborted();
    try {
      const namespace = env.NATIVE_COORDINATION;
      const observedEnv =
        env.FIXTURE_BODY_DIAGNOSTIC === "1" && namespace
          ? {
              ...env,
              NATIVE_COORDINATION: {
                getByName(name: string) {
                  const target = namespace.getByName(name);
                  return {
                    async fetch(forwarded: Request) {
                      const forwardedUpload = uploadLabel(
                        forwarded,
                        env.FIXTURE_EARLY_REFUSAL_QUALIFICATION === "1",
                      );
                      if (forwardedUpload) workerTrace.add(forwardedUpload, "stub-start");
                      try {
                        const response = await target.fetch(forwarded);
                        if (forwardedUpload)
                          workerTrace.add(forwardedUpload, "stub-return", {
                            status: response.status,
                          });
                        return response;
                      } catch (cause) {
                        if (forwardedUpload) workerTrace.add(forwardedUpload, "stub-throw");
                        throw cause;
                      }
                    },
                  };
                },
              },
            }
          : env;
      const response = await gateway.fetch(request, observedEnv);
      if (env.FIXTURE_OWNER_CHAIN_QUALIFICATION === "1") {
        if (ownerChainHttp.length >= 8) ownerChainHttpOverflow = true;
        else ownerChainHttp.push({ method: request.method, path, status: response.status });
      }
      if (upload) workerTrace.add(upload, "worker-return", { status: response.status });
      return response;
    } catch (cause) {
      if (upload) workerTrace.add(upload, "worker-throw");
      throw cause;
    } finally {
      request.signal.removeEventListener("abort", aborted);
    }
  },
};
