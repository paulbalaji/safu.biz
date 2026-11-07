import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Agent, request as openRequest } from "node:http";
import { createRequire } from "node:module";
import { Socket } from "node:net";
import { mkdtemp, readFile, writeFile, mkdir, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";

// Separate real external-HTTP consumer. Never falls back from the preserved
// Wrangler default failure or substitutes an in-isolate dispatchFetch request.
const requestedProfile = process.argv[2];
const completedProfiles = [
  "--completed-body-cancellation",
  "--completed-body-direct-socket",
  "--completed-body-direct-reset",
  "--completed-body-entry-reset",
];
const completedBody = completedProfiles.includes(requestedProfile);
const earlyRefusal = requestedProfile === "--early-refusal-body-cleanup";
const resetSocket =
  requestedProfile === "--completed-body-direct-reset" ||
  requestedProfile === "--completed-body-entry-reset";
const directSocket =
  requestedProfile === "--completed-body-direct-socket" ||
  requestedProfile === "--completed-body-direct-reset";
assert.deepEqual(process.argv.slice(2), completedBody || earlyRefusal ? [requestedProfile] : []);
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
if (completedBody) sourcePaths.push("test/native-coordination-sqlite.ts");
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
let ingress;
let calls = 0;
let responseBytes = 0;
let outboundCalls = 0;
let failure;
let outboundViolation;
let outboundBytes = 0;
const rpcEvents = [];
const rpcTargetChecks = [];
const rpcResponses = new Map();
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
  assert(
    Date.now() < deadline && ++calls + (completedBody ? outboundCalls : 0) <= 32,
    "32-request/45s fixture bound",
  );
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

// Observe product cancellation; the fixture never initiates a raw body read/cancel/EOF.
async function earlyStats() {
  const response = await get("/fixture/stats");
  assert.equal(response.status, 200);
  const natural = z.number().int().nonnegative();
  const tracedEvent = eventSchema.extend({ status: z.number().int().min(100).max(599).optional() });
  const value = z
    .object({
      tables: z.array(z.object({ name: z.string() })).max(4),
      alarm: z.null(),
      records: z.array(z.object({ records: z.literal(0) })).max(1),
      timingSafeEqual: z.literal(true),
      signals: z.object({ started: natural, aborted: natural }),
      bodyTrace: z.array(tracedEvent).max(32),
      traceOverflow: z.literal(false),
      earlyRefusal: z.object({
        meta: z
          .array(z.object({ revision: natural, records: natural, bytes: natural, scopes: natural }))
          .max(1),
        proposals: z.array(z.object({ count: natural })).max(1),
        scopes: z.array(z.object({ count: natural })).max(1),
        rate: z.array(z.object({ start: natural, count: natural })).max(1),
      }),
    })
    .parse(response.value);
  const names = value.tables.map((x) => x.name);
  assert.deepEqual(
    names,
    names.length
      ? [
          "native_coordination_meta",
          "native_coordination_proposals",
          "native_coordination_scopes",
          "native_http_rate",
        ]
      : [],
  );
  const expected = names.length ? [{ revision: 0, records: 0, bytes: 0, scopes: 0 }] : [];
  assert.deepEqual(value.earlyRefusal.meta, expected);
  assert.deepEqual(value.records, names.length ? [{ records: 0 }] : []);
  for (const key of ["proposals", "scopes"])
    assert.deepEqual(value.earlyRefusal[key], names.length ? [{ count: 0 }] : []);
  assert.equal(value.earlyRefusal.rate.length, names.length ? 1 : 0);
  const workerTrace = z
    .object({ rows: z.array(tracedEvent).max(32), overflow: z.literal(false) })
    .parse(response.workerTrace);
  return { ...value, workerTrace };
}
async function earlyUpload(spec, baseline) {
  const ledgerRow = admit("POST", nativePath);
  const zero = performance.now();
  const row = {
    case: spec.name,
    clientWriteBytes: 0,
    clientWriteAccepted: null,
    serverConsumedBytesQualified: false,
    expectedStatus: spec.status,
    expectedCode: spec.code,
    rawRequestBodySettlementQualified: false,
  };
  controls.earlyRefusals.push({ baseline, upload: row }); // Preserve this attempt even when later assertions fail.
  const attempt = controls.earlyRefusals[controls.earlyRefusals.length - 1];
  const agent = new Agent({ keepAlive: true, maxSockets: 1, maxFreeSockets: 1 });
  agents.add(agent);
  const headers = {
    "Content-Type": spec.type,
    ...(spec.authorized ? { Authorization: `Bearer ${syntheticKey}` } : {}),
    ...(spec.length
      ? { "Content-Length": String(spec.length) }
      : { "Transfer-Encoding": "chunked" }),
  };
  const request = openRequest(origin + nativePath, { method: "POST", agent, headers });
  live.add(request);
  let settleResponse, settleSocket;
  const responseDone = new Promise((resolveResult) => {
    settleResponse = resolveResult;
  });
  const socketClosed = new Promise((resolveResult) => {
    settleSocket = resolveResult;
  });
  let responseTimer, closeTimer;
  const fail = (code) => {
    row.error ??= code;
    settleResponse();
  };
  request.once("socket", (socket) => {
    socket.once("close", () => {
      row.socketClosedMs = performance.now() - zero;
      settleSocket();
    });
  });
  request.once("close", () => {
    live.delete(request);
    row.requestClosedMs = performance.now() - zero;
  });
  request.once("finish", () => {
    row.uploadFinishedMs = performance.now() - zero;
  });
  request.once("error", () => {
    if (row.clientDestroyMs === undefined && row.responseCompletedMs === undefined)
      fail("request_error");
    else row.requestErrorObserved = true;
  });
  request.once("response", (response) => {
    row.responseHeadersMs = performance.now() - zero;
    const chunks = [];
    let bytes = 0;
    response.on("data", (chunk) => {
      bytes += chunk.length;
      if (bytes > 4096) {
        fail("response_bound");
        row.clientDestroyMs ??= performance.now() - zero;
        request.destroy();
      } else chunks.push(chunk);
    });
    response.once("error", () => fail("response_error"));
    response.once("aborted", () => fail("response_aborted"));
    response.once("end", () => {
      try {
        const body = Buffer.concat(chunks);
        account(ledgerRow, response, body);
        row.responseCompletedMs = performance.now() - zero;
        row.uploadWritableEndedAtCompletion = request.writableEnded;
        row.status = response.statusCode;
        row.value = JSON.parse(body.toString("utf8"));
        row.cacheControl = response.headers["cache-control"];
      } catch {
        row.error ??= "response_invalid";
      }
      settleResponse();
    });
  });
  responseTimer = setTimeout(
    () => {
      fail("full_response_deadline");
      row.clientDestroyMs ??= performance.now() - zero;
      request.destroy();
    },
    Math.min(1000, Math.max(1, deadline - Date.now())),
  );
  try {
    request.flushHeaders();
    row.clientWriteAccepted = request.write("{");
    row.clientWriteBytes = 1;
    await responseDone;
    clearTimeout(responseTimer);
    assert.equal(row.error, undefined);
    assert.equal(row.status, spec.status);
    assert.deepEqual(row.value, {
      error: { code: spec.code, message: "Native coordination request failed." },
    });
    assert.equal(row.cacheControl, "no-store");
    assert(row.responseCompletedMs <= 1000 && row.uploadWritableEndedAtCompletion === false);
    assert.equal(row.uploadFinishedMs, undefined);
    // A finite passive window, not an HTTP poll and never a client end command.
    const until = Math.min(deadline - Date.now(), Math.max(0, 2000 - (performance.now() - zero)));
    await new Promise((resolveWindow) => {
      closeTimer = setTimeout(resolveWindow, Math.max(0, until));
      socketClosed.then(resolveWindow);
    });
    clearTimeout(closeTimer);
    row.transportClosedBeforeClientSafetyCommand =
      row.socketClosedMs !== undefined && row.clientDestroyMs === undefined;
    row.closeInitiatorQualified = false;
    row.rawRequestBodySettlement = "unobserved_no_raw_reader_or_cancel_instrumentation";
    row.fullResponseWhileUploadUnfinishedQualified = true;
    attempt.after = await earlyStats();
    attempt.afterObservedBeforeClientSafetyCommand = row.clientDestroyMs === undefined;
    return attempt;
  } finally {
    clearTimeout(responseTimer);
    clearTimeout(closeTimer);
    row.clientDestroyMs ??= performance.now() - zero;
    request.destroy();
    agent.destroy();
    agents.delete(agent);
    // Client cleanup cannot supply credit to the already captured object trace.
    let joined = false;
    await new Promise((resolveClose) => {
      const socketJoinTimer = setTimeout(
        resolveClose,
        Math.min(1000, Math.max(1, deadline - Date.now())),
      );
      socketClosed.then(() => {
        joined = true;
        clearTimeout(socketJoinTimer);
        resolveClose();
      });
    });
    row.clientCleanupSocketClosed = joined;
    if (!joined) row.error ??= "client_socket_cleanup_unsettled";
  }
}
async function earlyRefusalQualification() {
  controls.earlyRefusals = [];
  const cases = [
    {
      name: "missing-auth",
      upload: "A",
      authorized: false,
      type: "application/json; fixture=A",
      status: 401,
      code: "native_unauthorized",
    },
    {
      name: "wrong-content-type",
      upload: "B",
      authorized: true,
      type: "text/plain; fixture=B",
      status: 415,
      code: "content_type",
    },
    {
      name: "oversized-declared-length",
      upload: "C",
      authorized: true,
      type: "application/json; fixture=C",
      length: 1048577,
      status: 413,
      code: "body_too_large",
    },
  ];
  await cases.reduce(async (previous, spec) => {
    await previous;
    const baseline = await earlyStats();
    const attempt = await earlyUpload(spec, baseline);
    const after = attempt.after;
    assert(after && attempt.afterObservedBeforeClientSafetyCommand);
    const workerEvents = after.workerTrace.rows.slice(baseline.workerTrace.rows.length);
    const objectEvents = after.bodyTrace.slice(baseline.bodyTrace.length);
    assert(workerEvents.every((x) => x.upload === spec.upload));
    assert(objectEvents.every((x) => x.upload === spec.upload));
    assert.deepEqual(
      workerEvents.map((x) => x.event),
      spec.authorized
        ? ["worker-entry", "stub-start", "stub-return", "worker-return"]
        : ["worker-entry", "worker-return"],
    );
    assert.equal(workerEvents[workerEvents.length - 1].status, spec.status);
    if (spec.authorized) {
      // Require both observers; snapshot cancellation before any client safety command.
      assert.deepEqual(
        objectEvents.filter((x) => !x.event.startsWith("cancel-")).map((x) => x.event),
        ["do-entry", "observer-installed", "do-return"],
      );
      assert.deepEqual(
        objectEvents.filter((x) => x.event.startsWith("cancel-")).map((x) => x.event),
        ["cancel-observer-installed", "cancel-start", "cancel-fulfilled"],
      );
      assert.equal(objectEvents.find((x) => x.event === "do-return")?.status, spec.status);
      assert.equal(workerEvents[2].status, spec.status);
      assert(!objectEvents.some((x) => x.event.startsWith("pipe-")));
      attempt.upload.rawRequestBodySettlementQualified = true;
      attempt.upload.rawRequestBodySettlement =
        "original_cancel_promise_fulfilled_before_client_safety_command";
      attempt.headerRefusalPipeObservation = {
        observerInstalled: true,
        noPipeStarted: true,
        cancellationObserverInstalled: true,
        originalCancellationFulfilled: true,
        scope:
          "Original DO Request.body cancellation promise fulfilled before client cleanup; no producer-stop or close-initiator claim",
      };
    } else {
      assert.deepEqual(objectEvents, []);
      attempt.headerRefusalPipeObservation = {
        objectNotEntered: true,
        bodyPipeObservationQualified: false,
        scope: "Worker auth refusal completed before stub/DO; no body-pipe observer claimed",
      };
    }
    attempt.refusalTrace = { workerEvents, objectEvents };
    assert.equal(attempt.upload.error, undefined);
    assert.equal(attempt.upload.clientCleanupSocketClosed, true);
    assert.equal(outboundCalls, 0);
    assert.deepEqual(after.tables, baseline.tables);
    assert.deepEqual(after.records, baseline.records);
    assert.deepEqual(after.earlyRefusal.meta, baseline.earlyRefusal.meta);
    assert.deepEqual(after.earlyRefusal.proposals, baseline.earlyRefusal.proposals);
    assert.deepEqual(after.earlyRefusal.scopes, baseline.earlyRefusal.scopes);
    assert.equal(after.alarm, baseline.alarm);
    assert.equal(after.signals.started, baseline.signals.started + (spec.authorized ? 1 : 0));
    if (spec.authorized) {
      assert.equal(after.earlyRefusal.rate[0].start, baseline.earlyRefusal.rate[0].start);
      assert.equal(after.earlyRefusal.rate[0].count, baseline.earlyRefusal.rate[0].count + 1);
    } else {
      assert.deepEqual(baseline.tables, []);
      assert.deepEqual(after.earlyRefusal.rate, []);
    }
    await emptyMetadata();
    attempt.recoveryMetadata200 = true;
  }, Promise.resolve());
  assert.equal(calls, 13);
  assert.equal(outboundCalls, 0);
  assert.equal(
    controls.earlyRefusals.reduce((n, x) => n + x.upload.clientWriteBytes, 0),
    3,
  );
  controls.earlyRefusalQualification = {
    fullResponseAndCanonicalStateQualified: true,
    clientWrittenBodyBytes: 3,
    serverConsumedBytesQualified: false,
    transportClosedBeforeClientSafetyCommand: controls.earlyRefusals.every(
      (x) => x.upload.transportClosedBeforeClientSafetyCommand,
    ),
    rawRequestBodySettlementQualified: false,
    authorizedHeaderCancellationQualified: true,
    earlyRefusalBodyCleanupQualified: false,
    scope:
      "Authorized 415/413 refusals preserve their complete response and original body cancellation fulfills before client cleanup. Authentication-refusal body settlement, producer stop, close initiator and public ingress remain unqualified; the whole cleanup gate stays open.",
  };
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
// Opt-in only: complete JSON reaches the same external listener and actual body reader.
function beginCompleted(submission, upload) {
  const row = admit("POST", nativePath);
  const body = Buffer.from(JSON.stringify(submission));
  assert(body.length <= 4096);
  Object.assign(row, { upload, uploadedBytes: body.length, uploadedSha256: digest(body) });
  const request = openRequest(origin + nativePath, {
    method: "POST",
    agent: false,
    headers: {
      Authorization: `Bearer ${syntheticKey}`,
      "Content-Type": `application/json; fixture=${upload}`,
      "Content-Length": body.length,
    },
  });
  live.add(request);
  let socket;
  let settle;
  const completed = new Promise((resolveResult) => {
    settle = resolveResult;
  });
  const timeout = setTimeout(() => {
    row.error = "completed_post_deadline";
    request.destroy();
    settle();
  }, 12000);
  request.once("socket", (owned) => {
    socket = owned;
    owned.once("close", () => {
      row.socketClosedAt = Date.now();
    });
  });
  request.once("finish", () => {
    row.uploadFinishedAt = Date.now();
  });
  request.once("close", () => {
    live.delete(request);
    clearTimeout(timeout);
    row.requestClosedAt = Date.now();
    if (row.abortCommandAt !== undefined) settle();
  });
  request.once("error", () => {
    row.requestErrorAt = Date.now();
    if (row.abortCommandAt === undefined) row.error = "completed_post_error";
    settle();
  });
  request.once("response", (response) => {
    const chunks = [];
    let bytes = 0;
    response.on("data", (chunk) => {
      bytes += chunk.length;
      if (bytes > 4096) {
        row.error = "completed_response_bound";
        request.destroy();
      } else chunks.push(chunk);
    });
    response.once("error", () => {
      if (row.abortCommandAt === undefined) row.error = "completed_response_error";
      settle();
    });
    response.once("end", () => {
      try {
        const encoded = Buffer.concat(chunks);
        account(row, response, encoded);
        row.value = JSON.parse(encoded.toString("utf8"));
        row.responseCompletedAt = Date.now();
      } catch {
        row.error = "completed_response_invalid";
      }
      settle();
    });
  });
  request.end(body);
  return {
    row,
    completed,
    abort() {
      assert(socket && !socket.destroyed && request.writableEnded);
      if (resetSocket && upload === "A") {
        assert(
          socket instanceof Socket &&
            !socket.connecting &&
            socket.remoteAddress === "127.0.0.1" &&
            socket.remoteFamily === "IPv4" &&
            typeof socket.resetAndDestroy === "function",
          "Reset requires the actual connected owned loopback TCP socket",
        );
        row.abortMethod = "resetAndDestroy";
        row.abortCommandAt = Date.now();
        socket.resetAndDestroy(); // Node's explicit TCP RST operation; no injected signal.
      } else {
        if (resetSocket) row.abortMethod = "destroy";
        row.abortCommandAt = Date.now();
        socket.destroy(); // Actual external TCP socket, not only an AbortController.
      }
    },
    dispose() {
      clearTimeout(timeout);
      request.destroy();
    },
  };
}
// The existing Miniflare custom Node service is the sole owned local RPC sink.
// It never forwards to the URL's port or to a public provider.
async function holdCompletedRpc(request, response) {
  outboundCalls++;
  // Host-style loopback HTTP exposes the original authority and path, not scheme.
  // The generated RPC config is pinned HTTP; this is not an observed TLS/full-URL proof.
  const target = {
    authorityMatches: request.headers.host === "127.0.0.1:1",
    methodMatches: request.method === "POST",
    pathMatches: request.url === "/",
    originalScheme: "unobservable",
  };
  if (rpcTargetChecks.length < 2) rpcTargetChecks.push(target);
  if (!target.authorityMatches || !target.methodMatches || !target.pathMatches) {
    outboundViolation = "Unqualified RPC authority, method or path; expected POST 127.0.0.1:1/";
    response.writeHead(503);
    response.end();
    return; // No event, consumed-packet identity or held-RPC credit.
  }
  const row = { startedAt: Date.now(), targetQualified: true };
  rpcResponses.set(response, row);
  rpcEvents.push(row);
  response.once("close", () => {
    row.closedAt = Date.now();
    rpcResponses.delete(response);
  });
  response.once("finish", () => {
    row.finishedAt = Date.now();
  });
  try {
    assert(outboundCalls <= 2 && calls + outboundCalls <= 32);
    assert.equal(request.method, "POST");
    assert.equal(request.url, "/");
    const chunks = [];
    let bytes = 0;
    for await (const chunk of request) {
      bytes += chunk.length;
      outboundBytes += chunk.length;
      assert(bytes <= 4096 && outboundBytes <= 8192);
      chunks.push(chunk);
    }
    const packet = z
      .strictObject({
        jsonrpc: z.literal("2.0"),
        id: z.union([z.number(), z.string()]),
        method: z.literal("eth_chainId"),
        params: z.tuple([]).optional(),
      })
      .parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    Object.assign(row, { method: packet.method, bytes, consumedAt: Date.now() });
    // No response, owner timer, retry, release or later-method substitute.
    // Observe whether actual client cancellation or its original timeout closes it.
  } catch {
    outboundViolation = "Unexpected outbound request, packet or bound";
    response.writeHead(503);
    response.end();
  }
}
function exactBusy(response) {
  assert.equal(response.status, 429);
  assert.deepEqual(response.value, {
    error: { code: "native_busy", message: "Native coordination request failed." },
  });
}
async function completedBodyCancellation() {
  const { coordinationProposal, coordinationSubmission } =
    await import("./native-coordination-sqlite.ts");
  const left = beginCompleted(
    await coordinationSubmission(coordinationProposal({ value: "12" })),
    "A",
  );
  const measurement = (controls.completedBody = {
    outcome: "incomplete",
    cancellationPassed: false,
    boundedFallbackPassed: false,
    left: left.row,
    rpcEvents,
    limitation:
      "Only this owned local custom-outbound boundary is measured; no production Request.signal or arbitrary-provider propagation guarantee. Fallback recovery is not cancellation PASS. Post-commit disconnect uncertainty remains separate.",
  });
  let right;
  const held = (row) =>
    row.consumedAt !== undefined && row.closedAt === undefined && row.finishedAt === undefined;
  const consumed = (observed, upload) =>
    observed.bodyTrace.find((event) => event.upload === upload && event.event === "pipe-fulfilled");
  try {
    const aObserved = await waitStats(
      (observed) => !!consumed(observed, "A") && rpcEvents.length === 1 && held(rpcEvents[0]),
      4,
    );
    measurement.aObserved = aObserved;
    const a = rpcEvents[0];
    assert(consumed(aObserved, "A").at <= a.consumedAt);
    a.upload = "A"; // B has not been created: bind actual consumed A to this sole RPC.
    right = beginCompleted(
      await coordinationSubmission(coordinationProposal({ value: "13" })),
      "B",
    );
    measurement.right = right.row;
    const bObserved = await waitStats(
      (observed) => !!consumed(observed, "B") && rpcEvents.length === 2 && held(rpcEvents[1]),
      4,
    );
    measurement.bObserved = bObserved;
    const b = rpcEvents[1];
    assert(consumed(bObserved, "B").at <= b.consumedAt && held(a));
    b.upload = "B";
    assert(left.row.uploadFinishedAt && right.row.uploadFinishedAt);
    const occupied = await get(nativePath);
    measurement.occupied = occupied;
    exactBusy(occupied); // Reject a rate-limit 429 as an admission witness.
    const beforeAbort = await stats();
    measurement.beforeAbort = beforeAbort;
    // Timeout begins no earlier than A's external POST. This earlier cutoff is
    // conservative: an observed close at/after it can never earn prompt credit.
    const promptCutoff = left.row.startedAt + 5000;
    measurement.promptCutoff = promptCutoff;
    assert(Date.now() < promptCutoff && held(a) && held(b));
    left.abort();
    await left.completed;
    let signalObservation;
    let probe;
    const observePrompt = async (remaining) => {
      const observed = await stats();
      const observedAt = Date.now();
      measurement.lastSignalObservation = { observedAt, observed };
      const signals =
        observed.workerSignals.aborted > beforeAbort.workerSignals.aborted &&
        observed.signals.aborted > beforeAbort.signals.aborted;
      if (
        signals &&
        a.closedAt !== undefined &&
        a.closedAt >= left.row.abortCommandAt &&
        a.closedAt < promptCutoff &&
        observedAt < promptCutoff &&
        held(b)
      ) {
        signalObservation = { observedAt, observed };
        probe = await get(nativePath);
        measurement.probe = probe;
        if (probe.status === 429) exactBusy(probe);
        else assert.equal(probe.status, 200);
        return probe.status === 200 && Date.now() < promptCutoff && held(b);
      }
      if (observedAt >= promptCutoff || !held(b) || remaining === 1) return false;
      await delay(Math.min(500, promptCutoff - observedAt), undefined, { signal: stop.signal });
      return observePrompt(remaining - 1);
    };
    const prompt = await observePrompt(10);
    // Keep B completely untouched for the fallback; only a prompt result may
    // destroy B afterward, outside the A-only causal observation interval.
    if (prompt) right.abort();
    const waitRaw = async (remaining) => {
      assert.equal(outboundViolation, undefined);
      assert.equal(rpcEvents.length, 2, "No queued method or retry after first RPC");
      if (rpcEvents.every((row) => row.closedAt !== undefined)) return;
      assert(
        remaining > 1 && Date.now() < deadline,
        "Raw RPC did not settle within its bounded fallback",
      );
      await delay(500, undefined, { signal: stop.signal });
      return waitRaw(remaining - 1);
    };
    await waitRaw(16);
    await right.completed;
    const waitClientClose = async (remaining) => {
      if (
        [left.row, right.row].every(
          (row) => row.requestClosedAt !== undefined && row.socketClosedAt !== undefined,
        )
      )
        return;
      assert(
        remaining > 1,
        "Every completed POST socket/request must settle before owner teardown",
      );
      await delay(500, undefined, { signal: stop.signal });
      return waitClientClose(remaining - 1);
    };
    await waitClientClose(4);
    assert.equal(left.row.error, undefined);
    assert.equal(right.row.error, undefined);
    assert(left.row.socketClosedAt >= left.row.abortCommandAt);
    for (const row of rpcEvents) {
      assert.equal(row.finishedAt, undefined, "The fixture must not release held RPC responses");
      assert.equal(row.ownerDestroyedAt, undefined);
      assert(row.closedAt >= row.startedAt && row.closedAt < row.startedAt + 10000);
    }
    if (!prompt) {
      assert([503, 504].includes(right.row.status));
      assert.deepEqual(right.row.value, {
        error: {
          code: right.row.status === 504 ? "native_timeout" : "native_inspection_unavailable",
          message: "Native coordination request failed.",
        },
      });
      assert.equal(right.row.abortCommandAt, undefined);
    }
    await emptyMetadata(); // Recovered slot plus exact zero canonical count/revision.
    const settled = await stats();
    Object.assign(measurement, {
      outcome: prompt ? "prompt_observed" : "not_observed_bounded_fallback",
      cancellationPassed: prompt,
      boundedFallbackPassed: !prompt,
      signalObservation: signalObservation ?? null,
      probe: probe ?? null,
      settled,
      outboundBytes,
    });
  } finally {
    left.dispose();
    right?.dispose();
  }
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
          ...(completedBody ? { compatibilityFlags: ["enable_request_signal"] } : {}),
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
            ...(earlyRefusal
              ? { FIXTURE_EARLY_REFUSAL_QUALIFICATION: { type: "text", value: "1" } }
              : {}),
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
          ...(directSocket ? { unsafeDirectSockets: [{ host: "127.0.0.1", port: 0 }] } : {}),
          cacheAPI: false,
          unsafeRegisterWorker: false,
          outboundService: {
            type: "node-handler",
            handler: completedBody
              ? holdCompletedRpc
              : (_request, response) => {
                  outboundCalls++;
                  response.writeHead(503);
                  response.end();
                },
          },
        },
      },
    ],
  });
  const normalReady = new URL((await fixture.ready).href);
  const ready = directSocket
    ? new URL((await fixture.unsafeGetDirectURL("safu-native-coordination-local-proof")).href)
    : normalReady;
  if (directSocket) {
    assert.notEqual(
      ready.origin,
      normalReady.origin,
      "A distinct direct worker socket is required",
    );
    ingress = { kind: "direct-user-worker", origin: ready.origin, entryOrigin: normalReady.origin };
  } else if (requestedProfile === "--completed-body-entry-reset" || earlyRefusal) {
    ingress = { kind: "normal-entry", origin: ready.origin, entryOrigin: normalReady.origin };
  }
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
  if (earlyRefusal) await earlyRefusalQualification();
  else {
    await emptyMetadata();
    controls.baseline = await stats();
    if (completedBody) await completedBodyCancellation();
    else {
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
          workerRequestAbortObserved:
            settled.workerSignals.aborted > beforeAbort.workerSignals.aborted,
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
    }
    await emptyMetadata();
    controls.final = await stats();
    assert.deepEqual(controls.final.tables, controls.baseline.tables);
    assert.deepEqual(controls.final.records, controls.baseline.records);
    assert.equal(controls.final.alarm, controls.baseline.alarm);
    assert.equal(outboundCalls, completedBody ? 2 : 0);
    assert.equal(outboundViolation, undefined);
  }
} catch (error) {
  failure = error instanceof Error ? error.message : "External fixture failed";
} finally {
  clearTimeout(timer);
  stopSockets();
  for (const [response, row] of rpcResponses) {
    row.ownerDestroyedAt = Date.now();
    response.destroy();
  }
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
    assert.equal(outboundCalls, completedBody ? 2 : 0);
    assert.equal(outboundViolation, undefined);
  } catch {
    failure ??= "Source changed or outbound work started";
  }
  const report = {
    passed: !failure,
    failure: failure ?? null,
    scope: directSocket
      ? "Owned direct user-worker TCP socket to actual gateway/SQLite DO; bypasses Miniflare entry worker, not production ingress."
      : "Normal Miniflare external HTTP listener to actual gateway/SQLite DO; not Wrangler-frontdoor or production ingress.",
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
    ...(completedBody || earlyRefusal
      ? {
          profile: requestedProfile.slice(2),
          ...(ingress ? { ingress } : {}),
          outboundBytes,
          rpcEvents,
          rpcTargetChecks,
          outboundViolation: outboundViolation ?? null,
        }
      : {}),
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
