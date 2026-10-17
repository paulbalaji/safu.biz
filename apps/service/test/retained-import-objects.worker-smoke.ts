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
} from "@safu/core/retained-imports";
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
        ],
      },
      migrations: [
        {
          tag: "v1",
          new_sqlite_classes: ["RetainedArchiveObjectFixture", "RetainedAdmissionObjectFixture"],
        },
      ],
      vars: { FIXTURE_NOW: String(now), FIXTURE_CLEANUP_MODE: cleanupMode },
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
      join(directory, "state"),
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
  const report = {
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
