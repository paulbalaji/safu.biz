import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Agent, request as openRequest } from "node:http";
import { createRequire } from "node:module";
import { mkdtemp, readFile, writeFile, mkdir, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";

// Separate real external-HTTP consumer. Never falls back from the preserved
// Wrangler default failure or substitutes an in-isolate dispatchFetch request.
assert.equal(process.argv.length, 2);
const service = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const localRequire = createRequire(import.meta.url);
const wranglerRequire = createRequire(localRequire.resolve("wrangler/package.json"));
const miniflarePath = wranglerRequire.resolve("miniflare");
const esbuildPath = wranglerRequire.resolve("esbuild");
const { Miniflare, Log, LogLevel } = await import(pathToFileURL(miniflarePath).href);
const { build } = await import(pathToFileURL(esbuildPath).href);
const output = process.env.SAFU_NATIVE_EXTERNAL_HTTP_REPORT;
assert(output && resolve(output) === output, "Fresh absolute report directory required");
await mkdir(output, { recursive: false, mode: 0o700 });
const temporary = await mkdtemp(join(tmpdir(), "safu-native-external-http-"));
const startedAt = Date.now();
const deadline = startedAt + 45000;
const syntheticKey = Buffer.alloc(32, 7).toString("base64url");
const scope = { chainId: 31337, safe: "0x1111111111111111111111111111111111111111" };
const nativePath = `/api/native/v1/chains/${scope.chainId}/safes/${scope.safe}/proposals`;
const digest = (value) => createHash("sha256").update(value).digest("hex");
const sourcePaths = [
  "src/index.ts",
  "src/service-rpc.ts",
  "src/request-body.ts",
  "src/native-coordination-http.ts",
  "src/native-coordination-worker.ts",
  "src/native-coordination-store.ts",
  "src/native-coordination-inspection.ts",
  "test/native-coordination.worker.ts",
  "test/native-coordination.external-http.fixture.mjs",
  "../../packages/core/dist/index.js",
  "../../packages/core/dist/native-coordination.js",
  "../../packages/core/dist/rpc.js",
  "../../packages/core/dist/ecdsa.js",
];
const snapshot = () =>
  Promise.all(
    sourcePaths.map(async (file) => ({
      file,
      sha256: digest(await readFile(join(service, file))),
    })),
  );
const before = await snapshot();
let fixture;
let origin;
let calls = 0;
let responseBytes = 0;
let outboundCalls = 0;
let failure;
const ledger = [];
const controls = {};
const live = new Set();
const agents = new Set();
const stop = new AbortController();
const interrupt = () => stop.abort(new Error("External HTTP fixture interrupted"));
process.once("SIGINT", interrupt);
process.once("SIGTERM", interrupt);
const timer = setTimeout(interrupt, 45000);
const stopSockets = () => {
  for (const request of live) request.destroy();
};
stop.signal.addEventListener("abort", stopSockets, { once: true });

function admit(method, path) {
  stop.signal.throwIfAborted();
  assert(Date.now() < deadline && ++calls <= 32, "32-request/45s fixture bound");
  assert([nativePath, "/api/health", "/fixture/stats", "/fixture/immediate-400"].includes(path));
  const row = { method, path, startedAt: Date.now() };
  ledger.push(row);
  return row;
}
function account(row, response, body) {
  assert(body.length <= 4096);
  responseBytes += body.length;
  assert(responseBytes <= 65536, "64KiB aggregate response bound");
  Object.assign(row, {
    status: response.statusCode,
    responseBytes: body.length,
    responseSha256: digest(body),
  });
}
async function get(path) {
  const row = admit("GET", path);
  return new Promise((complete, reject) => {
    const request = openRequest(origin + path, {
      agent: false,
      headers: path === nativePath ? { Authorization: `Bearer ${syntheticKey}` } : {},
    });
    live.add(request);
    const timeout = setTimeout(() => request.destroy(new Error("Bounded fixture GET")), 2000);
    request.once("close", () => {
      live.delete(request);
      clearTimeout(timeout);
    });
    request.once("error", reject);
    request.once("response", (response) => {
      const chunks = [];
      let bytes = 0;
      response.on("data", (chunk) => {
        bytes += chunk.length;
        if (bytes > 4096) request.destroy(new Error("GET response bound"));
        else chunks.push(chunk);
      });
      response.once("error", reject);
      response.once("end", () => {
        try {
          const body = Buffer.concat(chunks);
          account(row, response, body);
          const trace = response.headers["x-fixture-worker-trace"];
          assert(trace === undefined || typeof trace === "string");
          const started = response.headers["x-fixture-worker-started"];
          const aborted = response.headers["x-fixture-worker-aborted"];
          const workerSignals =
            started === undefined && aborted === undefined
              ? undefined
              : {
                  started: z.coerce.number().int().nonnegative().parse(started),
                  aborted: z.coerce.number().int().nonnegative().parse(aborted),
                };
          complete({
            status: response.statusCode,
            value: JSON.parse(body.toString("utf8")),
            workerTrace: trace === undefined ? undefined : JSON.parse(trace),
            workerSignals,
          });
        } catch (error) {
          reject(error);
        }
      });
    });
    request.end();
  });
}
const eventSchema = z.object({
  event: z.string().max(32),
  upload: z.enum(["A", "B", "C"]),
  at: z.number().int(),
  reason: z.string().optional(),
});
const statsSchema = z.object({
  tables: z.array(z.object({ name: z.string() })).max(4),
  alarm: z.null(),
  records: z.array(z.object({ records: z.literal(0) })).length(1),
  timingSafeEqual: z.literal(true),
  signals: z.object({ started: z.number(), aborted: z.number() }),
  bodyTrace: z.array(eventSchema).max(32),
  traceOverflow: z.literal(false),
});
async function stats() {
  const response = await get("/fixture/stats");
  assert.equal(response.status, 200);
  const value = statsSchema.parse(response.value);
  assert.deepEqual(
    value.tables,
    [
      "native_coordination_meta",
      "native_coordination_proposals",
      "native_coordination_scopes",
      "native_http_rate",
    ].map((name) => ({ name })),
  );
  const workerTrace = z
    .object({ rows: z.array(eventSchema).max(32), overflow: z.literal(false) })
    .parse(response.workerTrace);
  const workerSignals = z
    .object({ started: z.number().int().nonnegative(), aborted: z.number().int().nonnegative() })
    .parse(response.workerSignals);
  return { ...value, workerTrace, workerSignals };
}
async function emptyMetadata() {
  const response = await get(nativePath);
  assert.equal(response.status, 200);
  const value = response.value;
  assert.deepEqual(
    Object.keys(value).sort(),
    [
      "schemaVersion",
      "coverage",
      "scope",
      "observedAt",
      "count",
      "revision",
      "results",
      "next",
    ].sort(),
  );
  assert.equal(value.schemaVersion, "safu.native-proposals.v1");
  assert.equal(value.coverage, "retained-native-records");
  assert.deepEqual(value.scope, scope);
  assert(Number.isSafeInteger(value.observedAt) && value.observedAt > 0);
  assert.deepEqual(
    { count: value.count, revision: value.revision, results: value.results, next: value.next },
    { count: 0, revision: 0, results: [], next: null },
  );
}
function beginUpload(path) {
  const ledgerRow = admit("POST", path);
  const zero = performance.now();
  const row = { uploadedBytes: 1, events: [] };
  const event = (name) => {
    assert(row.events.length < 24);
    row.events.push({ name, ms: performance.now() - zero });
  };
  const agent = new Agent({ keepAlive: true, maxSockets: 1, maxFreeSockets: 1 });
  agents.add(agent);
  const request = openRequest(origin + path, {
    method: "POST",
    agent,
    headers: {
      Authorization: `Bearer ${syntheticKey}`,
      "Content-Type": "application/json; fixture=C",
      "Transfer-Encoding": "chunked",
    },
  });
  live.add(request);
  let settle;
  const completed = new Promise((resolveResult) => {
    settle = resolveResult;
  });
  const timeout = setTimeout(() => {
    row.error = "upload_deadline";
    request.destroy();
    settle();
  }, 12000);
  request.once("close", () => {
    live.delete(request);
    clearTimeout(timeout);
    event("request-close");
    if (row.abortCommandMs !== undefined) settle();
  });
  request.once("error", () => {
    if (row.abortCommandMs === undefined) row.error = "request_error";
    event("request-error");
    settle();
  });
  request.once("finish", () => {
    row.uploadFinishedMs = performance.now() - zero;
  });
  request.once("response", (response) => {
    row.status = response.statusCode;
    row.responseHeadersMs = performance.now() - zero;
    const chunks = [];
    let bytes = 0;
    response.on("data", (chunk) => {
      bytes += chunk.length;
      if (bytes > 4096) {
        row.error = "response_bound";
        request.destroy();
      } else chunks.push(chunk);
    });
    response.once("error", () => {
      row.error = "response_error";
      settle();
    });
    response.once("end", () => {
      try {
        row.responseCompletedMs = performance.now() - zero;
        row.uploadOpenAtCompletion = !request.writableEnded && !request.destroyed;
        const body = Buffer.concat(chunks);
        account(ledgerRow, response, body);
        row.body = body.toString("utf8");
      } catch {
        row.error = "response_bound";
      }
      settle();
    });
  });
  request.flushHeaders();
  request.write("{");
  return {
    row,
    completed,
    abort() {
      row.abortCommandAt = Date.now();
      row.abortCommandMs = performance.now() - zero;
      request.destroy();
    },
    end() {
      row.endCommandMs = performance.now() - zero;
      if (!request.destroyed && !request.writableEnded) request.end();
    },
    dispose() {
      clearTimeout(timeout);
      request.destroy();
      agent.destroy();
      agents.delete(agent);
    },
  };
}
async function heldResponse(path, code, minimum, maximum) {
  const upload = beginUpload(path);
  try {
    // No end/destroy/second byte can release the response before this cleanup point.
    await delay(7800, undefined, { signal: stop.signal });
    upload.end();
    await upload.completed;
    const row = upload.row;
    assert.equal(row.error, undefined);
    assert.equal(row.status, 400);
    assert.equal(
      row.body,
      JSON.stringify({
        error: {
          code,
          message:
            code === "body_timeout"
              ? "Native coordination request failed."
              : "Synthetic fixture response.",
        },
      }),
    );
    assert(row.responseCompletedMs >= minimum && row.responseCompletedMs < maximum);
    assert.equal(row.uploadOpenAtCompletion, true);
    assert(row.responseCompletedMs < row.endCommandMs);
    assert(row.uploadFinishedMs === undefined || row.responseCompletedMs < row.uploadFinishedMs);
    return row;
  } finally {
    upload.dispose();
  }
}
async function waitStats(predicate, maximum) {
  assert(maximum > 0, "Bounded external body observation did not settle");
  const observed = await stats();
  if (predicate(observed)) return observed;
  assert(maximum > 1, "Bounded external body observation did not settle");
  await delay(500, undefined, { signal: stop.signal });
  return waitStats(predicate, maximum - 1);
}
try {
  const bundle = join(temporary, "worker.mjs");
  const built = await build({
    absWorkingDir: service,
    entryPoints: ["test/native-coordination.worker.ts"],
    outfile: bundle,
    bundle: true,
    platform: "browser",
    format: "esm",
    target: "es2022",
    external: ["cloudflare:workers"],
    metafile: true,
    logLevel: "warning",
  });
  assert((await lstat(bundle)).size <= 8 * 1024 * 1024);
  assert(
    Object.values(built.metafile.outputs).every((entry) =>
      entry.imports.every((item) => item.path === "cloudflare:workers"),
    ),
  );
  await writeFile(
    join(output, "worker-metafile.json"),
    JSON.stringify(built.metafile, null, 2) + "\n",
    { flag: "wx" },
  );
  fixture = new Miniflare({
    host: "127.0.0.1",
    port: 0,
    cf: false,
    telemetry: { enabled: false },
    logRequests: false,
    unsafeLocalExplorer: false,
    unsafeObservability: false,
    unsafeInspectDurableObjects: false,
    resourcePersistencePath: join(temporary, "state"),
    resourceTmpPath: join(temporary, "tmp"),
    log: new Log(LogLevel.ERROR),
    workers: [
      {
        config: {
          name: "safu-native-coordination-local-proof",
          compatibilityDate: "2026-10-15",
          limits: { cpuMs: 250 },
          manifest: {
            mainModule: "worker.mjs",
            modulesRoot: temporary,
            modules: { "worker.mjs": { type: "esm", contents: await readFile(bundle, "utf8") } },
          },
          exports: { NativeCoordinationLocal: { type: "durable-object", storage: "sqlite" } },
          env: {
            NATIVE_COORDINATION: {
              type: "durable-object",
              worker: "safu-native-coordination-local-proof",
              exportName: "NativeCoordinationLocal",
            },
            FIXTURE_OFFSET: { type: "text", value: "0" },
            FIXTURE_BODY_DIAGNOSTIC: { type: "text", value: "1" },
            FIXTURE_INGRESS_DIAGNOSTIC: { type: "text", value: "1" },
            SAFU_NATIVE_COORDINATION_ENABLED: { type: "text", value: "1" },
            NATIVE_COORDINATION_API_KEY: { type: "text", value: syntheticKey },
            SAFU_NATIVE_COORDINATION_SCOPES_JSON: { type: "text", value: JSON.stringify([scope]) },
            SAFU_RPC_URLS_JSON: {
              type: "text",
              value: JSON.stringify({ 31337: { name: "Synthetic", rpcUrl: "http://127.0.0.1:1" } }),
            },
          },
        },
        dev: {
          rootPath: service,
          cacheAPI: false,
          unsafeRegisterWorker: false,
          outboundService: {
            type: "node-handler",
            handler: (_request, response) => {
              outboundCalls++;
              response.writeHead(503);
              response.end();
            },
          },
        },
      },
    ],
  });
  const ready = new URL((await fixture.ready).href);
  assert.equal(ready.protocol, "http:");
  assert.equal(ready.hostname, "127.0.0.1");
  assert(
    ready.port &&
      ready.pathname === "/" &&
      !ready.search &&
      !ready.hash &&
      !ready.username &&
      !ready.password,
  );
  origin = ready.origin;
  const health = await get("/api/health");
  assert.equal(health.status, 200);
  assert.deepEqual(health.value, { status: "ok" });
  await emptyMetadata();
  controls.baseline = await stats();
  controls.immediate = await heldResponse("/fixture/immediate-400", "fixture_control", 0, 1000);
  controls.bodyTimeout = await heldResponse(nativePath, "body_timeout", 4500, 7500);
  await emptyMetadata();
  const beforeAbort = await stats();
  const traceStart = beforeAbort.bodyTrace.length;
  const aborted = beginUpload(nativePath);
  try {
    const entered = await waitStats(
      (observed) =>
        observed.bodyTrace.slice(traceStart).some((event) => event.event === "pipe-start"),
      4,
    );
    aborted.abort();
    const settled = await waitStats(
      (observed) =>
        observed.bodyTrace
          .slice(traceStart)
          .some((event) => ["pipe-rejected", "pipe-fulfilled"].includes(event.event)),
      13,
    );
    const rawSettlement = settled.bodyTrace
      .slice(traceStart)
      .find((event) => ["pipe-rejected", "pipe-fulfilled"].includes(event.event));
    assert(
      rawSettlement && rawSettlement.at >= aborted.row.abortCommandAt,
      "Observe raw settlement after socket destroy",
    );
    await aborted.completed;
    controls.clientAbort = {
      upload: aborted.row,
      entered,
      settled,
      workerRequestAbortObserved: settled.workerSignals.aborted > beforeAbort.workerSignals.aborted,
      durableObjectRequestAbortObserved: settled.signals.aborted > beforeAbort.signals.aborted,
      rawBodySettled: true,
      rawSettlement,
      limitation:
        "Socket destroy and actual raw body settlement are measured. A body timeout or stream rejection is not proof that a completed-body client disconnect propagates to Request.signal or arbitrary RPC transports.",
    };
    assert.equal(aborted.row.error, undefined);
  } finally {
    aborted.dispose();
  }
  await emptyMetadata();
  controls.final = await stats();
  assert.deepEqual(controls.final.tables, controls.baseline.tables);
  assert.deepEqual(controls.final.records, controls.baseline.records);
  assert.equal(controls.final.alarm, controls.baseline.alarm);
  assert.equal(outboundCalls, 0);
} catch (error) {
  failure = error instanceof Error ? error.message : "External fixture failed";
} finally {
  clearTimeout(timer);
  stopSockets();
  for (const agent of agents) agent.destroy();
  try {
    if (fixture) await fixture.dispose();
  } catch {
    failure ??= "Owned Miniflare disposal failed";
  }
  process.removeListener("SIGINT", interrupt);
  process.removeListener("SIGTERM", interrupt);
  const after = await snapshot();
  try {
    assert.deepEqual(after, before);
    assert.equal(outboundCalls, 0);
  } catch {
    failure ??= "Source changed or outbound work started";
  }
  const report = {
    passed: !failure,
    failure: failure ?? null,
    scope:
      "Normal Miniflare external HTTP listener to actual gateway/SQLite DO; not Wrangler-frontdoor or production ingress.",
    startedAt,
    elapsedMs: Date.now() - startedAt,
    limits: { workMs: 45000, requests: 32, responseBytes: 65536, cellResponseBytes: 4096 },
    calls,
    responseBytes,
    outboundCalls,
    tools: { miniflarePath, esbuildPath },
    controls,
    ledger,
    before,
    after,
    productionActivation: false,
  };
  const encoded = JSON.stringify(report, null, 2) + "\n";
  assert(Buffer.byteLength(encoded) <= 128 * 1024, "Bounded full report");
  await writeFile(join(output, "report.json"), encoded, { flag: "wx", mode: 0o600 });
  console.log(
    JSON.stringify({
      passed: report.passed,
      calls,
      responseBytes,
      outboundCalls,
      report: join(output, "report.json"),
    }),
  );
  if (!report.passed) process.exitCode = 1;
}
