import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { createProposal } from "@safu/core";
import {
  RETAINED_IMPORT_LIMITS as LIMITS,
  retainedTransactionReadSchema,
  retainedCaptureReadSchema,
} from "@safu/core/retained-imports";
import {
  importJobHandleSchema,
  importJobPageResponseSchema,
  importJobExplanationResponseSchema,
} from "@safu/core/import-job";
import { safeImportPageSchema } from "@safu/core/safe-import";
import { retainedReservationSchema } from "../src/retained-import-admission.js";
import { numberToHex, zeroAddress } from "viem";

// Actual local SQLite-backed objects, native namespace calls, process restarts.
// All inputs are synthetic; no provider, wallet, Safe index or Cloudflare account.
const service = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const directory = await mkdtemp(join(tmpdir(), "safu-retained-objects-"));
const portServer = createServer();
portServer.listen(0, "127.0.0.1");
await once(portServer, "listening");
const address = portServer.address();
assert.ok(address && typeof address !== "string");
const port = address.port;
const origin = `http://127.0.0.1:${port}`;
await new Promise<void>((finish, fail) =>
  portServer.close((error) => (error ? fail(error) : finish())),
);
let child: ChildProcess | undefined;
let output = "";
let now = Date.now();
const firstNow = now;
let cleanupMode = "normal";
let stateDirectory = "state";
let dynamicClock = false;
let clockOffset = 0;
async function stop() {
  const current = child;
  child = undefined;
  if (!current?.pid || current.exitCode !== null || current.signalCode !== null) return;
  const pid = current.pid;
  const closed = once(current, "exit");
  const signal = (name: NodeJS.Signals) => {
    try {
      process.kill(-pid, name);
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ESRCH") throw error;
    }
  };
  signal("SIGTERM");
  if (!(await Promise.race([closed.then(() => true), delay(3000).then(() => false)]))) {
    signal("SIGKILL");
    await Promise.race([
      closed,
      delay(3000).then(() => {
        throw new Error("Owned fixture Worker did not stop");
      }),
    ]);
  }
}
async function crash() {
  const current = child;
  child = undefined;
  if (!current?.pid || current.exitCode !== null || current.signalCode !== null)
    throw new Error("Missing owned Worker to crash");
  const closed = once(current, "exit");
  process.kill(-current.pid, "SIGKILL");
  await closed;
}
async function start() {
  const config = join(directory, "wrangler.json");
  await writeFile(
    config,
    JSON.stringify({
      name: "safu-retained-objects-local-proof",
      main: join(service, "test/retained-import-objects.worker.ts"),
      compatibility_date: "2026-10-15",
      limits: { cpu_ms: 250 },
      durable_objects: {
        bindings: [
          { name: "SAFE_IMPORT_ARCHIVES", class_name: "RetainedArchiveObjectFixture" },
          { name: "SAFE_IMPORT_ARCHIVE_ADMISSION", class_name: "RetainedAdmissionObjectFixture" },
          { name: "SAFE_IMPORT_JOBS", class_name: "RetainedSourceJobFixture" },
        ],
      },
      migrations: [
        {
          tag: "v1",
          new_sqlite_classes: [
            "RetainedArchiveObjectFixture",
            "RetainedAdmissionObjectFixture",
            "RetainedSourceJobFixture",
          ],
        },
      ],
      vars: {
        FIXTURE_NOW: String(now),
        FIXTURE_CLEANUP_MODE: cleanupMode,
        FIXTURE_DYNAMIC_CLOCK: dynamicClock ? "1" : "0",
        FIXTURE_CLOCK_OFFSET: String(clockOffset),
        SAFU_RPC_URLS_JSON: JSON.stringify({
          "1": { name: "Synthetic", rpcUrl: "http://127.0.0.1:9" },
        }),
      },
    }),
  );
  const env = { ...process.env, WRANGLER_SEND_METRICS: "false" };
  delete env.ALCHEMY_API_KEY;
  delete env.SAFE_API_KEY;
  delete env.SAFU_PRIVATE_KEY;
  output = "";
  const worker = spawn(
    join(service, "node_modules/.bin/wrangler"),
    [
      "dev",
      "--config",
      config,
      "--local",
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--persist-to",
      join(directory, stateDirectory),
    ],
    { cwd: directory, env, detached: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  child = worker;
  let failure: Error | undefined;
  worker.on("error", (error) => {
    failure = error;
  });
  const collect = (chunk: Buffer) => {
    output = `${output}${chunk.toString()}`.slice(-20_000);
  };
  worker.stdout.on("data", collect);
  worker.stderr.on("data", collect);
  const deadline = Date.now() + 30_000;
  async function ready(): Promise<void> {
    if (failure) throw failure;
    if (worker.exitCode !== null || worker.signalCode !== null)
      throw new Error(`Worker stopped: ${output}`);
    try {
      assert.equal((await fetch(`${origin}/health`)).status, 200);
    } catch (error) {
      if (Date.now() >= deadline)
        throw new Error(`Worker did not start: ${output}`, { cause: error });
      await delay(100);
      return ready();
    }
  }
  await ready();
}
const scope = (index = 1) => ({ chainId: 1, safe: numberToHex(index, { size: 20 }) });
const query = (index = 1) => `chainId=1&safe=${scope(index).safe}`;
const expiry = new Date(firstNow + LIMITS.ttlMs).toISOString();
const proposal = createProposal({
  ...scope(),
  transaction: {
    to: scope(999).safe,
    value: "7",
    data: "0x12345678",
    operation: 0,
    nonce: "3",
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
  },
});
const sourcePage = safeImportPageSchema.parse({
  schemaVersion: "safu.safe-import.v1",
  ...scope(),
  kind: "pending",
  offset: 0,
  source: "safe-transaction-service",
  retrievedAt: new Date(firstNow).toISOString(),
  status: "ok",
  coverage: "source-page",
  examined: 1,
  rejected: 0,
  duplicates: 0,
  nextOffset: null,
  hasMore: false,
  rows: [
    {
      proposal,
      approvalCandidates: [],
      examinedApprovals: 0,
      invalidApprovals: 0,
      unsupportedApprovals: 0,
      source: {
        isExecuted: false,
        isSuccessful: null,
        transactionHash: null,
        blockNumber: null,
        submissionDate: null,
        executionDate: null,
      },
    },
  ],
});
const ledgerSchema = z.strictObject({
  records: z.number().int(),
  bytes: z.number().int(),
  retryAt: z.array(z.number()),
  alarm: z.number().nullable(),
});
const physicalSchema = z.strictObject({
  records: z.number().int(),
  bytes: z.number().int(),
  keys: z.array(z.string()),
});
async function post(path: string, value: unknown, headers: Record<string, string> = {}) {
  return fetch(`${origin}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(value),
  });
}
async function ledger() {
  const response = await fetch(`${origin}/admission/fixture/ledger`);
  assert.equal(response.status, 200);
  return ledgerSchema.parse(await response.json());
}
async function physical(index = 1) {
  const response = await fetch(`${origin}/archive/fixture/physical?${query(index)}`);
  assert.equal(response.status, 200);
  return physicalSchema.parse(await response.json());
}
async function restart(time: number, mode: string) {
  await stop();
  now = time;
  cleanupMode = mode;
  await start();
}
async function confirm(input: unknown) {
  const response = await post("/admission/internal/reservations/confirm", input);
  assert.equal(response.status, 200);
  return z.strictObject({ admitted: z.boolean() }).parse(await response.json()).admitted;
}
async function runAlarm() {
  const response = await post("/admission/fixture/alarm", {});
  assert.equal(response.status, 204, `${await response.text()} ${output}`);
}
const sourcePrivateSchema = z.strictObject({
  alarm: z.number().nullable(),
  sourceRequests: z.number().int().nonnegative(),
  record: z
    .object({
      state: z.enum(["running", "complete", "stopped", "cancelled"]),
      generation: z.number().int(),
      pages: z.array(safeImportPageSchema),
      retention: z
        .object({
          captureId: z.uuid(),
          capability: z.uuid(),
          reservationId: z.uuid().optional(),
          state: z.string(),
          pages: z.number().int(),
          generation: z.number().int(),
        })
        .optional(),
    })
    .nullable(),
});
async function sourcePrivate(id: string) {
  const response = await fetch(`${origin}/fixture/jobs/${id}`);
  assert.equal(response.status, 200);
  return sourcePrivateSchema.parse(await response.json());
}
async function eventually<T>(
  read: () => Promise<T>,
  ready: (value: T) => boolean,
  message: string,
  milliseconds = 4000,
): Promise<T> {
  const deadline = Date.now() + milliseconds;
  async function attempt(): Promise<T> {
    const value = await read();
    if (ready(value)) return value;
    if (Date.now() >= deadline) throw new Error(`${message}: ${JSON.stringify(value)} ${output}`);
    await delay(80);
    return attempt();
  }
  return attempt();
}
async function sourceIngressProof() {
  await stop();
  stateDirectory = "ingress-state";
  dynamicClock = true;
  clockOffset = 0;
  now = Date.now();
  cleanupMode = "normal";
  await start();
  const sourceProposal = (index: number) =>
    createProposal({
      ...scope(index),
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
  const opening = await post(`/archive/fixture/hold?${query(100)}&stage=begin`, {});
  assert.equal(opening.status, 204);
  const startedJob = await post("/api/import-jobs", scope(100));
  assert.equal(startedJob.status, 201, `${await startedJob.clone().text()} ${output}`);
  const handle = importJobHandleSchema.parse(await startedJob.json());
  const beforeRelease = await eventually(
    () => sourcePrivate(handle.jobId),
    (value) => value.record?.state === "complete" && value.record.pages.length === 2,
    "A held retention begin must not block the second source alarm",
    4000,
  );
  assert.equal(beforeRelease.sourceRequests, 2);
  assert.equal((await physical(100)).records, 0);
  const expected = sourceProposal(100);
  const publicPageResponse = await fetch(
    `${origin}/api/import-jobs/${handle.jobId}/pages?kind=pending&offset=0`,
    { headers: { authorization: `Bearer ${handle.capability}` } },
  );
  assert.equal(publicPageResponse.status, 200);
  const publicPageText = await publicPageResponse.text();
  const publicPage = importJobPageResponseSchema.parse(JSON.parse(publicPageText));
  assert.equal(publicPage.state, "complete");
  assert.deepEqual(publicPage.page?.rows[0]?.proposal, expected);
  const explainedResponse = await fetch(
    `${origin}/api/import-jobs/${handle.jobId}/explanations?hash=${expected.safeTxHash}`,
    { headers: { authorization: `Bearer ${handle.capability}` } },
  );
  assert.equal(explainedResponse.status, 200);
  const explained = importJobExplanationResponseSchema.parse(await explainedResponse.json());
  assert.equal(explained.status, "available");
  assert.deepEqual(explained.explanation?.transaction, expected.transaction);
  assert.equal((await post(`/archive/fixture/release?${query(100)}`, {})).status, 204);
  const sealed = await eventually(
    () => sourcePrivate(handle.jobId),
    (value) => value.record?.retention?.state === "complete",
    "Native background capture did not seal",
  );
  assert.equal(sealed.record?.retention?.pages, 2);
  const privateCursor = sealed.record?.retention;
  assert.ok(privateCursor?.reservationId);
  for (const hidden of [privateCursor.capability, privateCursor.reservationId])
    assert.equal(publicPageText.includes(hidden), false);
  const retainedPath = `/api/retained-imports/transactions/${expected.safeTxHash}?${query(100)}&offset=0`;
  const retainedResponse = await fetch(`${origin}${retainedPath}`);
  assert.equal(retainedResponse.status, 200, `${await retainedResponse.clone().text()} ${output}`);
  const retainedText = await retainedResponse.text();
  const retained = retainedTransactionReadSchema.parse(JSON.parse(retainedText));
  assert.deepEqual(retained.proposal, expected);
  assert.equal(retained.observations.length, 2);
  for (const hidden of [privateCursor.capability, privateCursor.reservationId, handle.capability])
    assert.equal(retainedText.includes(hidden), false);

  assert.equal(
    (await post(`/archive/fixture/hold?${query(103)}&stage=history-page`, {})).status,
    204,
  );
  const crashStart = await post("/api/import-jobs", scope(103));
  assert.equal(crashStart.status, 201, `${await crashStart.clone().text()} ${output}`);
  const crashHandle = importJobHandleSchema.parse(await crashStart.json());
  await eventually(
    async () => {
      const response = await fetch(`${origin}/archive/fixture/holding?${query(103)}`);
      return z.strictObject({ requests: z.number().int() }).parse(await response.json());
    },
    (value) => value.requests === 1,
    "Final history copy must be held before the crash",
  );
  const beforeCrash = await sourcePrivate(crashHandle.jobId);
  assert.equal(beforeCrash.record?.state, "complete");
  assert.equal(beforeCrash.record?.pages.length, 2);
  assert.equal(beforeCrash.record?.retention?.pages, 1);
  assert.equal(beforeCrash.sourceRequests, 2);
  const crashedCursor = beforeCrash.record?.retention;
  assert.ok(crashedCursor && beforeCrash.alarm);
  const recoveryAlarmDelay = beforeCrash.alarm - Date.now();
  assert.ok(
    recoveryAlarmDelay > 0 && recoveryAlarmDelay <= 5000,
    "Terminal recovery alarm must be persisted within five seconds",
  );
  assert.ok(beforeCrash.alarm < Date.parse(crashHandle.expiresAt));
  await crash();
  await start();
  // Read only the archive while waiting: no job GET or manually triggered alarm
  // can wake the source job. Its persisted native alarm must resume the sink.
  const repairedCapture = await eventually(
    async () => {
      const response = await fetch(
        `${origin}/archive/captures/${crashedCursor.captureId}?${query(103)}`,
      );
      assert.equal(response.status, 200);
      return retainedCaptureReadSchema.parse(await response.json());
    },
    (value) => value.capture.state === "complete" && value.capture.pages.length === 2,
    "Native terminal recovery alarm did not resume and seal the final copy",
    8000,
  );
  assert.equal(repairedCapture.capture.captureId, crashedCursor.captureId);
  const afterCrash = await sourcePrivate(crashHandle.jobId);
  assert.equal(afterCrash.record?.state, "complete");
  assert.equal(afterCrash.record?.retention?.state, "complete");
  assert.equal(afterCrash.record?.retention?.pages, 2);
  assert.equal(afterCrash.sourceRequests, 0, "Terminal recovery must not refetch the Safe index");
  const recoveredCrashResponse = await fetch(
    `${origin}/api/retained-imports/transactions/${sourceProposal(103).safeTxHash}?${query(103)}&offset=0`,
  );
  assert.equal(recoveredCrashResponse.status, 200);
  const recoveredCrash = retainedTransactionReadSchema.parse(await recoveredCrashResponse.json());
  assert.deepEqual(recoveredCrash.proposal, sourceProposal(103));
  assert.equal(recoveredCrash.observations.length, 2);

  assert.equal((await post(`/archive/fixture/hold?${query(101)}&stage=page`, {})).status, 204);
  const cancelStart = await post("/api/import-jobs", scope(101));
  assert.equal(cancelStart.status, 201, `${await cancelStart.clone().text()} ${output}`);
  const cancelling = importJobHandleSchema.parse(await cancelStart.json());
  await eventually(
    async () => {
      const response = await fetch(`${origin}/archive/fixture/holding?${query(101)}`);
      return z.strictObject({ requests: z.number().int() }).parse(await response.json());
    },
    (value) => value.requests === 1,
    "A native archive page must be in flight before cancellation",
  );
  const beforeCancel = await sourcePrivate(cancelling.jobId);
  assert.ok(beforeCancel.record?.retention?.captureId);
  const cancelledResponse = await fetch(`${origin}/api/import-jobs/${cancelling.jobId}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${cancelling.capability}` },
  });
  assert.equal(
    cancelledResponse.status,
    204,
    `${await cancelledResponse.clone().text()} ${output}`,
  );
  await eventually(
    async () => {
      const response = await fetch(
        `${origin}/api/retained-imports/captures/${beforeCancel.record?.retention?.captureId}?${query(101)}`,
      );
      return retainedCaptureReadSchema.parse(await response.json());
    },
    (value) => value.capture.state === "cancelled" && value.capture.generation === 1,
    "Native cancellation did not fence the capture",
  );
  assert.equal((await post(`/archive/fixture/release?${query(101)}`, {})).status, 204);
  await eventually(
    async () => {
      const response = await fetch(`${origin}/archive/fixture/holding?${query(101)}`);
      return z.strictObject({ requests: z.number().int() }).parse(await response.json());
    },
    (value) => value.requests === 0,
    "The held late page did not settle",
  );
  const cancelled = await sourcePrivate(cancelling.jobId);
  assert.equal(cancelled.record?.state, "cancelled");
  assert.deepEqual(cancelled.record?.pages, []);
  const cancelledCapture = await fetch(
    `${origin}/api/retained-imports/captures/${beforeCancel.record?.retention?.captureId}?${query(101)}`,
  );
  const fenced = retainedCaptureReadSchema.parse(await cancelledCapture.json());
  assert.equal(fenced.capture.state, "cancelled");
  assert.equal(fenced.capture.pages.length, 0);

  assert.equal((await post(`/archive/fixture/hold?${query(102)}&stage=begin`, {})).status, 204);
  const lateBeginStart = await post("/api/import-jobs", scope(102));
  assert.equal(lateBeginStart.status, 201, `${await lateBeginStart.clone().text()} ${output}`);
  const lateBeginHandle = importJobHandleSchema.parse(await lateBeginStart.json());
  await eventually(
    async () => {
      const response = await fetch(`${origin}/archive/fixture/holding?${query(102)}`);
      return z.strictObject({ requests: z.number().int() }).parse(await response.json());
    },
    (value) => value.requests === 1,
    "Native begin must be held before cancellation",
  );
  const beforeBeginCancel = await sourcePrivate(lateBeginHandle.jobId);
  assert.ok(beforeBeginCancel.record?.retention?.captureId);
  assert.equal((await physical(102)).records, 0);
  const cancelBegin = await fetch(`${origin}/api/import-jobs/${lateBeginHandle.jobId}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${lateBeginHandle.capability}` },
  });
  assert.equal(cancelBegin.status, 204);
  await eventually(
    async () => {
      const response = await fetch(`${origin}/archive/fixture/cancellations?${query(102)}`);
      return z.strictObject({ statuses: z.array(z.number().int()) }).parse(await response.json());
    },
    (value) => value.statuses.includes(404),
    "An absent capture should refuse the first cancel fence with404",
  );
  assert.equal((await post(`/archive/fixture/release?${query(102)}`, {})).status, 204);
  await eventually(
    async () => {
      const response = await fetch(`${origin}/archive/fixture/holding?${query(102)}`);
      return z.strictObject({ requests: z.number().int() }).parse(await response.json());
    },
    (value) => value.requests === 0,
    "Held native begin did not settle",
  );
  await delay(5100);
  const lateBeginPhysical = await physical(102);
  const lateBeginState = await sourcePrivate(lateBeginHandle.jobId);
  assert.equal(lateBeginState.record?.state, "cancelled");
  assert.deepEqual(lateBeginState.record?.pages, []);
  const lateCaptureResponse = await fetch(
    `${origin}/api/retained-imports/captures/${beforeBeginCancel.record?.retention?.captureId}?${query(102)}`,
  );
  const lateCapture =
    lateCaptureResponse.status === 200
      ? retainedCaptureReadSchema.parse(await lateCaptureResponse.json())
      : undefined;
  assert.ok(
    lateBeginPhysical.records === 0 ||
      (lateCapture?.capture.state === "cancelled" &&
        lateCapture.capture.generation === 1 &&
        lateCapture.capture.pages.length === 0),
    `Native held-BEGIN cancel left an unfenced late capture: ${JSON.stringify({ physical: lateBeginPhysical, capture: lateCapture })}`,
  );

  // Full imports retain public evidence across private deletion and a held seal.
  async function fullCapture(index: number) {
    if (index === 107)
      assert.equal(
        (await post(`/archive/fixture/hold?${query(index)}&stage=seal`, {})).status,
        204,
      );
    const created = await post("/api/import-jobs", {
      ...scope(index),
    });
    assert.equal(created.status, 201);
    const refresh = importJobHandleSchema.parse(await created.json());
    const ready = await eventually(
      () => sourcePrivate(refresh.jobId),
      (value) =>
        value.record?.state === "complete" &&
        value.record.retention?.pages === 2 &&
        (index === 106
          ? value.record.retention.state === "complete"
          : value.record.retention.state === "partial"),
      "Full import must retain its two source pages",
    );
    assert.equal(ready.sourceRequests, 2);
    assert.equal(ready.record?.pages.length, 2);
    assert.deepEqual(ready.record?.pages[0]?.rows[0]?.proposal, sourceProposal(index));
    assert.equal(ready.record?.pages[0]?.hasMore, false);
    assert.equal(ready.record?.pages[0]?.status, "ok");
    assert.equal(ready.record?.pages[0]?.rejected, 0);
    if (index === 107)
      await eventually(
        async () =>
          z
            .strictObject({ requests: z.number().int().nonnegative() })
            .parse(await (await fetch(`${origin}/archive/fixture/holding?${query(index)}`)).json()),
        (value) => value.requests === 1,
        "Seal must actually be held before private deletion",
      );
    const cursor = ready.record?.retention;
    assert.ok(cursor);
    const exactPath = `/api/retained-imports/transactions/${sourceProposal(index).safeTxHash}?${query(index)}&offset=0`;
    const before = retainedTransactionReadSchema.parse(
      await (await fetch(`${origin}${exactPath}`)).json(),
    );
    assert.deepEqual(before.proposal, sourceProposal(index));
    assert.deepEqual(
      before.observations.map(({ captureState, hasMore }) => ({ captureState, hasMore })),
      Array.from({ length: 2 }, () => ({
        captureState: index === 106 ? "complete" : "partial",
        hasMore: false,
      })),
    );
    const removed = await fetch(`${origin}/api/import-jobs/${refresh.jobId}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${refresh.capability}` },
    });
    assert.equal(removed.status, 204);
    await eventually(
      async () => {
        const response = await fetch(
          `${origin}/api/retained-imports/captures/${cursor.captureId}?${query(index)}`,
        );
        assert.equal(response.status, 200);
        return retainedCaptureReadSchema.parse(await response.json());
      },
      (value) => value.capture.state === (index === 106 ? "complete" : "cancelled"),
      "Private cleanup must leave finite public capture and fence held seal",
    );
    if (index === 107)
      assert.equal((await post(`/archive/fixture/release?${query(index)}`, {})).status, 204);
    const after = retainedTransactionReadSchema.parse(
      await (await fetch(`${origin}${exactPath}`)).json(),
    );
    assert.deepEqual(after.proposal, before.proposal);
    // The exact-hash projection reports the literal state change while every
    // immutable page field remains bound after the private job is deleted.
    assert.equal(after.observations.length, 2);
    assert.deepEqual(
      after.observations,
      before.observations.map((observation) => ({
        ...observation,
        captureState: index === 106 ? "complete" : "cancelled",
      })),
    );
    const retainedPage = await fetch(
      `${origin}/api/retained-imports/captures/${cursor.captureId}?${query(index)}&kind=pending&offset=0`,
    );
    assert.equal(retainedPage.status, 200);
    const pageRead = retainedCaptureReadSchema.parse(await retainedPage.json());
    assert.deepEqual(pageRead.page, ready.record?.pages[0]);
    const deletedRefresh = await sourcePrivate(refresh.jobId);
    assert.equal(deletedRefresh.record?.state, "cancelled");
    assert.deepEqual(deletedRefresh.record?.pages, []);
    assert.equal(deletedRefresh.sourceRequests, 2);
    return {
      scope: index,
      sourceRequests: 2,
      hasMore: false,
      privateDeleted: true,
      publicCaptureState: index === 106 ? "complete" : "cancelled",
    };
  }

  const fullCaptureResults = [await fullCapture(106), await fullCapture(107)];

  async function privateRefresh(index: number) {
    const created = await post("/api/import-jobs", {
      ...scope(index),
      purpose: "visible-pending-refresh",
    });
    assert.equal(created.status, 201);
    const refresh = importJobHandleSchema.parse(await created.json());
    const ready = await eventually(
      () => sourcePrivate(refresh.jobId),
      (value) => value.record?.state === "complete",
      "Visible refresh must finish its single source page",
    );
    assert.equal(ready.sourceRequests, 1);
    assert.equal(ready.record?.pages.length, 1);
    assert.equal(ready.record?.pages[0]?.hasMore, true);
    assert.deepEqual(ready.record?.pages[0]?.rows[0]?.proposal, sourceProposal(index));
    assert.equal(ready.record?.retention, undefined);
    const exactPath = `/api/retained-imports/transactions/${sourceProposal(index).safeTxHash}?${query(index)}&offset=0`;
    assert.equal((await fetch(`${origin}${exactPath}`)).status, 404);
    const removed = await fetch(`${origin}/api/import-jobs/${refresh.jobId}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${refresh.capability}` },
    });
    assert.equal(removed.status, 204);
    const deleted = await sourcePrivate(refresh.jobId);
    assert.equal(deleted.record?.state, "cancelled");
    assert.deepEqual(deleted.record?.pages, []);
    assert.equal(deleted.record?.retention, undefined);
    assert.equal(deleted.sourceRequests, 1);
    assert.equal((await fetch(`${origin}${exactPath}`)).status, 404);
    assert.equal((await physical(index)).records, 0);
    return {
      scope: index,
      sourceRequests: 1,
      hasMore: true,
      privateDeleted: true,
      retainedCapture: false,
    };
  }
  const refreshResults = [await privateRefresh(104), await privateRefresh(105)];

  await stop();
  clockOffset = 11 * 60_000;
  await start();
  const expiredJob = await fetch(
    `${origin}/api/import-jobs/${handle.jobId}/pages?kind=pending&offset=0`,
    { headers: { authorization: `Bearer ${handle.capability}` } },
  );
  assert.equal(expiredJob.status, 410);
  assert.equal((await sourcePrivate(handle.jobId)).record, null);
  const recoveredResponse = await fetch(`${origin}${retainedPath}`);
  assert.equal(
    recoveredResponse.status,
    200,
    `${await recoveredResponse.clone().text()} ${output}`,
  );
  const recovered = retainedTransactionReadSchema.parse(await recoveredResponse.json());
  assert.deepEqual(recovered.proposal, expected);
  assert.deepEqual(recovered.observations, retained.observations);
  assert.equal((await sourcePrivate(handle.jobId)).sourceRequests, 0);
  return {
    visiblePendingRefresh: refreshResults,
    fullCaptureDeletion: fullCaptureResults,
    actualSourceJobConstructorWaitUntil: true,
    heldSinkDoesNotBlockLaterSourcePages: true,
    structuralExplanationBeforeRetention: true,
    terminalCaptureSealed: true,
    publicGatewayExactRecoveryAfterJobExpiry: true,
    retainedSourceObservationsRecovered: 2,
    retainedCapabilitiesHidden: true,
    nativeCancellationLatePageFenced: true,
    nativeCancellationLateBeginFenced: true,
    nativeLateBeginArchiveRecords: lateBeginPhysical.records,
    nativeLateBeginCaptureState: lateCapture?.capture.state ?? "absent",
    sourceIngressSqliteRestarts: 2,
    terminalCrashRecoveryAlarmDelayMs: recoveryAlarmDelay,
    terminalCrashSameCursorAutomaticallySealed: true,
    terminalCrashSourceRefetches: afterCrash.sourceRequests,
    totalSqliteRestarts: 6,
    legacySyntheticSourceRequests:
      beforeRelease.sourceRequests +
      beforeCancel.sourceRequests +
      beforeBeginCancel.sourceRequests +
      beforeCrash.sourceRequests,
    syntheticSourceRequests:
      refreshResults.reduce((total, result) => total + result.sourceRequests, 0) +
      fullCaptureResults.reduce((total, result) => total + result.sourceRequests, 0) +
      beforeRelease.sourceRequests +
      beforeCancel.sourceRequests +
      beforeBeginCancel.sourceRequests +
      beforeCrash.sourceRequests,
  };
}

try {
  await start();
  const reservedResponse = await post("/reserve", { scope: scope(), expiresAt: expiry });
  assert.equal(reservedResponse.status, 200, `${await reservedResponse.clone().text()} ${output}`);
  const reservation = retainedReservationSchema.parse(await reservedResponse.json());
  assert.equal(reservation.bytes, 8 * 1024 * 1024);
  const capture = {
    ...reservation,
    captureId: "00000000-0000-4000-8000-000000000001",
    capability: "00000000-0000-4000-8000-000000000010",
  };
  // Capture ingress has no client-selectable byte quota.
  const { bytes: reservedBytes, ...captureStart } = capture;
  assert.equal(reservedBytes, LIMITS.storedBytes);
  const misrouted = await post(`/archive/internal/captures?${query(2)}`, captureStart);
  assert.equal(
    misrouted.status,
    429,
    "A reservation cannot initialize a differently named archive object",
  );
  assert.equal(
    (await physical(2)).records,
    0,
    "Rejected misrouting must not write archive records",
  );
  assert.equal((await physical()).records, 0);
  assert.equal((await ledger()).records, 1, "Misrouting cannot consume another global slot");
  assert.equal(
    await confirm(reservation),
    true,
    "Misrouting does not revoke the canonical reservation",
  );
  const created = await post(`/archive/internal/captures?${query()}`, captureStart);
  assert.equal(created.status, 201, `${await created.clone().text()} ${output}`);
  const written = await post(
    `/archive/internal/captures/${capture.captureId}/pages?${query()}`,
    { generation: 0, page: sourcePage },
    { authorization: `Bearer ${capture.capability}` },
  );
  assert.equal(written.status, 200, `${await written.clone().text()} ${output}`);
  const firstPhysical = await physical();
  assert.ok(firstPhysical.records >= 4);
  assert.ok(firstPhysical.keys.every((key) => key.startsWith("retained-imports:")));
  const beforeRestart = await ledger();
  assert.equal(beforeRestart.records, 1);
  assert.equal(await confirm(reservation), true);

  await restart(firstNow + 11 * 60_000, "normal");
  assert.deepEqual(await physical(), firstPhysical);
  assert.deepEqual(await ledger(), beforeRestart);
  assert.equal(await confirm(reservation), true);
  const recoveredResponse = await fetch(
    `${origin}/archive/transactions/${proposal.safeTxHash}?${query()}&offset=0`,
  );
  assert.equal(
    recoveredResponse.status,
    200,
    `${await recoveredResponse.clone().text()} ${output}`,
  );
  const recovered = retainedTransactionReadSchema.parse(await recoveredResponse.json());
  assert.deepEqual(recovered.proposal, proposal);

  const expiredNow = firstNow + LIMITS.ttlMs + 1;
  await restart(expiredNow, "interrupted");
  await Promise.all(
    [
      { ...reservation, scope: scope(2) },
      { ...reservation, reservationId: crypto.randomUUID() },
      { ...reservation, expiresAt: new Date(now + 1000).toISOString() },
    ].map(async (invalid) => {
      const refusal = await post(`/archive/internal/cleanup?${query()}`, invalid, {
        "x-fixture-direct": "1",
      });
      assert.equal(refusal.status, 200);
      assert.deepEqual(await refusal.json(), { empty: false });
    }),
  );
  assert.deepEqual(await physical(), firstPhysical);
  assert.equal(await confirm(reservation), false);
  await runAlarm();
  assert.deepEqual(await physical(), firstPhysical);
  assert.equal((await ledger()).records, 1);
  assert.deepEqual((await ledger()).retryAt, [expiredNow + 60_000]);
  await Array.from({ length: 63 }).reduce<Promise<void>>(async (previous, _, position) => {
    await previous;
    const reserved = await post("/reserve", {
      scope: scope(position + 2),
      expiresAt: new Date(now + LIMITS.ttlMs).toISOString(),
    });
    assert.equal(reserved.status, 200, `${await reserved.clone().text()} ${output}`);
    retainedReservationSchema.parse(await reserved.json());
  }, Promise.resolve());
  assert.equal((await ledger()).records, 64);
  assert.equal((await ledger()).bytes, 512 * 1024 * 1024);
  assert.equal(
    (
      await post("/reserve", {
        scope: scope(65),
        expiresAt: new Date(now + LIMITS.ttlMs).toISOString(),
      })
    ).status,
    503,
  );

  await restart(expiredNow + 60_000, "lost-ack");
  await runAlarm();
  assert.equal((await physical()).records, 0);
  assert.equal((await ledger()).records, 64);
  assert.deepEqual((await ledger()).retryAt, [now + 120_000]);
  assert.equal(
    (
      await post("/reserve", {
        scope: scope(65),
        expiresAt: new Date(now + LIMITS.ttlMs).toISOString(),
      })
    ).status,
    503,
  );

  await restart(expiredNow + 180_000, "normal");
  assert.equal((await physical()).records, 0);
  assert.equal((await ledger()).records, 64);
  await runAlarm();
  assert.equal((await ledger()).records, 63);
  assert.equal((await ledger()).bytes, 63 * LIMITS.storedBytes);
  const final = await post("/reserve", {
    scope: scope(65),
    expiresAt: new Date(now + LIMITS.ttlMs).toISOString(),
  });
  assert.equal(final.status, 200);
  const replacement = retainedReservationSchema.parse(await final.json());
  assert.notEqual(replacement.reservationId, reservation.reservationId);
  assert.equal((await ledger()).records, 64);
  assert.equal(await confirm(reservation), false);
  const ingress = await sourceIngressProof();
  const report = {
    ...ingress,
    actualWorkerd: true,
    actualProductionWrappers: true,
    sqliteRestarts: 4,
    retainedAfterImportJobLifetime: true,
    exactProposalRestored: true,
    globalFixedScopes: 64,
    globalFixedBytes: 512 * 1024 * 1024,
    wrongScopeIdAndFutureCleanupRefused: true,
    differentlyNamedArchiveStartRefused: true,
    misroutedArchiveRecords: 0,
    interruptedCleanupKeepsPhysicalDataAndQuota: true,
    lostAcknowledgmentKeepsQuotaAfterPhysicalDeletion: true,
    persistedBackoff: true,
    acknowledgedPhysicalEmptyReleasesOneSlot: true,
    archiveFixtureClockKeys: 0,
    providerRequests: 0,
    walletRequests: 0,
    initialArchiveRecords: firstPhysical.records,
    initialArchiveBytes: firstPhysical.bytes,
  };
  const reportPath =
    process.env.SAFU_RETAINED_OBJECTS_REPORT ??
    join(tmpdir(), `safu-retained-objects-proof-${Date.now()}.json`);
  assert.ok(
    isAbsolute(reportPath) && relative(resolve(service, "../.."), reportPath).startsWith(".."),
    "Write proof reports to an absolute scratch path outside the repository",
  );
  await writeFile(reportPath, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify({ ...report, reportPath }));
} finally {
  await stop();
  await rm(directory, { recursive: true, force: true });
}
