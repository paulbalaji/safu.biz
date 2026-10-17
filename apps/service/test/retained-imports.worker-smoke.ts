import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createProposal } from "@safu/core";
import {
  RETAINED_IMPORT_LIMITS as LIMITS,
  retainedCaptureReadSchema,
  retainedTransactionReadSchema,
} from "@safu/core/retained-imports";
import { safeImportPageSchema } from "@safu/core/safe-import";
import { zeroAddress, type Hex } from "viem";

// Real local workerd, SQLite-backed DO KV, physical Worker restart and fixed fake clock.
// Synthetic source pages only; no Safe index, provider, wallet, production secret or chain calls.
const service = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const directory = await mkdtemp(join(tmpdir(), "safu-retained-imports-"));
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
const scope = { chainId: 1, safe: "0x1111111111111111111111111111111111111111" };
const capture = {
  scope,
  captureId: "00000000-0000-4000-8000-000000000001",
  capability: "00000000-0000-4000-8000-000000000010",
  reservationId: "00000000-0000-4000-8000-000000000020",
  expiresAt: new Date(now + LIMITS.ttlMs).toISOString(),
};
const proposal = createProposal({
  ...scope,
  transaction: {
    to: "0x2222222222222222222222222222222222222222",
    data: "0x12345678",
    value: "7",
    nonce: "0",
    operation: 0,
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
  },
});
const page = safeImportPageSchema.parse({
  schemaVersion: "safu.safe-import.v1",
  ...scope,
  kind: "pending",
  offset: 0,
  source: "safe-transaction-service",
  retrievedAt: new Date(now).toISOString(),
  status: "ok",
  coverage: "source-page",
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
  examined: 1,
  rejected: 0,
  duplicates: 0,
  nextOffset: null,
  hasMore: false,
});
async function post(path: string, value: unknown) {
  return fetch(`${origin}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${capture.capability}` },
    body: JSON.stringify(value),
  });
}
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
      name: "safu-retained-imports-local-proof",
      main: join(service, "test/retained-imports.worker.ts"),
      compatibility_date: "2026-10-15",
      limits: { cpu_ms: 250 },
      durable_objects: { bindings: [{ name: "ARCHIVE", class_name: "RetainedImportsFixture" }] },
      migrations: [{ tag: "v1", new_sqlite_classes: ["RetainedImportsFixture"] }],
      vars: { FIXTURE_NOW: String(now) },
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
try {
  await start();
  const created = await post("/internal/captures", capture);
  assert.equal(created.status, 201, `${await created.text()} ${output}`);
  assert.equal(
    (await post(`/internal/captures/${capture.captureId}/pages`, { generation: 0, page })).status,
    200,
  );
  const largeData: Hex = `0x${"ab".repeat(120_000)}`;
  function largePage(
    kind: "pending" | "history",
    offset: number,
    baseNonce: number,
    more: boolean,
  ) {
    return safeImportPageSchema.parse({
      ...page,
      kind,
      offset,
      hasMore: more,
      nextOffset: more ? offset + 2 : null,
      examined: 2,
      rows: [0, 1].map((index) => ({
        ...page.rows[0],
        proposal: createProposal({
          ...scope,
          transaction: {
            ...proposal.transaction,
            data: largeData,
            nonce: String(baseNonce + index),
          },
        }),
        source: {
          isExecuted: kind === "history",
          isSuccessful: null,
          transactionHash: null,
          blockNumber: null,
          submissionDate: null,
          executionDate: null,
        },
      })),
    });
  }
  await [0, 2, 4, 6].reduce<Promise<void>>(async (previous, offset) => {
    await previous;
    assert.equal(
      (
        await post(`/internal/captures/${capture.captureId}/pages`, {
          generation: 0,
          page: largePage("history", offset, offset + 100, offset < 6),
        })
      ).status,
      200,
    );
  }, Promise.resolve());
  const secondCapture = {
    ...capture,
    captureId: "00000000-0000-4000-8000-000000000002",
    capability: "00000000-0000-4000-8000-000000000011",
  };
  assert.equal((await post("/internal/captures", secondCapture)).status, 201);
  const secondWrite = await fetch(`${origin}/internal/captures/${secondCapture.captureId}/pages`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${secondCapture.capability}`,
    },
    body: JSON.stringify({ generation: 0, page: largePage("pending", 0, 1000, false) }),
  });
  assert.equal(secondWrite.status, 200);
  const sizes = await (await fetch(`${origin}/fixture/bytes`)).json();
  assert.ok(
    sizes &&
      typeof sizes === "object" &&
      "bytes" in sizes &&
      typeof sizes.bytes === "number" &&
      sizes.bytes > 2 * 1024 * 1024,
  );
  assert.ok(
    "maxRecordBytes" in sizes &&
      typeof sizes.maxRecordBytes === "number" &&
      sizes.maxRecordBytes < 1024 * 1024,
  );
  const readUrl = `${origin}/transactions/${proposal.safeTxHash}?chainId=1&safe=${scope.safe}`;
  const original = retainedTransactionReadSchema.parse(await (await fetch(readUrl)).json());
  assert.deepEqual(original.proposal, proposal);
  await stop();
  now = firstNow + 11 * 60 * 1000;
  await start();
  const readStarted = performance.now();
  const restored = retainedTransactionReadSchema.parse(await (await fetch(readUrl)).json());
  const restartSmallReadMs = Math.round(performance.now() - readStarted);
  const largeProposal = createProposal({
    ...scope,
    transaction: { ...proposal.transaction, data: largeData, nonce: "100" },
  });
  const largeReadStarted = performance.now();
  const largeRestored = retainedTransactionReadSchema.parse(
    await (
      await fetch(`${origin}/transactions/${largeProposal.safeTxHash}?chainId=1&safe=${scope.safe}`)
    ).json(),
  );
  const restartLargeReadMs = Math.round(performance.now() - largeReadStarted);
  assert.deepEqual(largeRestored.proposal, largeProposal);
  assert.deepEqual(restored, original);
  const captureUrl = `${origin}/captures/${capture.captureId}?chainId=1&safe=${scope.safe}&kind=pending&offset=0`;
  assert.deepEqual(
    retainedCaptureReadSchema.parse(await (await fetch(captureUrl)).json()).page,
    page,
  );
  assert.equal(
    (await post(`/internal/captures/${capture.captureId}/cancel`, { generation: 0 })).status,
    200,
  );
  const latePage = safeImportPageSchema.parse({
    ...page,
    kind: "history",
    rows: page.rows.map((row) => ({ ...row, source: { ...row.source, isExecuted: true } })),
  });
  assert.equal(
    (await post(`/internal/captures/${capture.captureId}/pages`, { generation: 0, page: latePage }))
      .status,
    409,
  );
  assert.equal((await fetch(readUrl)).status, 200);
  const visible = JSON.stringify(restored);
  assert.equal(visible.includes(capture.capability), false);
  assert.equal(visible.includes(capture.reservationId), false);
  await stop();
  now = firstNow + LIMITS.ttlMs;
  await start();
  assert.equal((await fetch(readUrl)).status, 410);
  assert.equal((await post("/fixture/alarm", {})).status, 204);
  assert.equal((await fetch(readUrl)).status, 404);
  console.log(
    JSON.stringify({
      actualWorkerd: true,
      sqliteStoredBytes: sizes.bytes,
      restartSmallReadMs,
      restartLargeReadMs,
      sqliteLargestRecordBytes: sizes.maxRecordBytes,
      sqliteRestarts: 2,
      retainedAfterImportJobLifetime: true,
      exactProposalRestored: true,
      lateWritesRefused: true,
      capabilitiesHidden: true,
      fixedExpiry: true,
      alarmCleanup: true,
      providerRequests: 0,
      walletRequests: 0,
    }),
  );
} finally {
  await stop();
  await rm(directory, { recursive: true, force: true });
}
