import assert from "node:assert/strict";
import { createServer, request as openRequest } from "node:http";
import { once } from "node:events";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { createHash } from "node:crypto";
import { z } from "zod";
import { decodeFunctionData, encodeAbiParameters, encodeFunctionData } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  createProposal,
  safeAbi,
  safeTransactionArgs,
  MAX_CALLDATA_BYTES,
  MAX_OWNER_SIGNATURES,
} from "@safu/core";
import {
  nativeCoordinationListSchema,
  nativeCoordinationRecordSchema,
  nativeCoordinationWriteSchema,
  NATIVE_COORDINATION_LIMITS,
} from "@safu/core/native-coordination";
import { readJson } from "../src/request-body.js";
import {
  coordinationProposal,
  coordinationSubmission,
  coordinationOwners,
  coordinationSafe,
} from "./native-coordination-sqlite.js";

// PREPARED FOR ROOT'S SERIAL RUNTIME QUALIFICATION. This launches local workerd,
// never a browser/Anvil/Cloudflare account or external RPC. Not an ordinary unit test.
const service = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const directory = await mkdtemp(join(tmpdir(), "safu-native-runtime-"));
const bodyDiagnostic = process.argv[2] === "--body-diagnostic";
const ingressDiagnostic = process.argv[2] === "--ingress-diagnostic";
const internalBodyQualification = process.argv[2] === "--internal-body-qualification";
const externalBodyQualification = process.argv[2] === "--external-body-qualification";
const maximumAdmission = process.argv[2] === "--maximum-admission";
const diagnosticMode = bodyDiagnostic || ingressDiagnostic;
const bodyObservation = diagnosticMode || internalBodyQualification;
assert(
  process.argv.length === 2 ||
    (process.argv.length === 3 &&
      (diagnosticMode ||
        internalBodyQualification ||
        externalBodyQualification ||
        maximumAdmission)),
);
const workMs = diagnosticMode ? 30_000 : 120_000;
const deadline = Date.now() + workMs;
const key = Buffer.alloc(32, 7).toString("base64url");
const scope = { chainId: 31337, safe: coordinationSafe };
const path = `/api/native/v1/chains/31337/safes/${coordinationSafe}/proposals`;
const sourcePaths = [
  "src/index.ts",
  "src/service-rpc.ts",
  "src/request-body.ts",
  "src/native-coordination-store.ts",
  "src/native-coordination-http.ts",
  "src/native-coordination-worker.ts",
  "src/native-coordination-inspection.ts",
  "test/native-coordination.worker.ts",
  "test/native-coordination.worker-smoke.ts",
  "../../packages/core/src/native-coordination.ts",
  "../../packages/core/dist/native-coordination.js",
  "../../packages/core/dist/index.js",
  "../../packages/core/dist/rpc.js",
  "../../packages/core/dist/ecdsa.js",
];
const snapshot = async () =>
  Promise.all(
    sourcePaths.map(async (file) => ({
      file,
      sha256: createHash("sha256")
        .update(await readFile(join(service, file)))
        .digest("hex"),
    })),
  );
const before = await snapshot();
// The maximum vector changes only this explicit fixture mode, never product caps.
const maximumProposal = maximumAdmission
  ? coordinationProposal({ data: `0x${"ab".repeat(MAX_CALLDATA_BYTES)}` })
  : undefined;
const fixtureOwners = maximumAdmission
  ? Array.from({ length: MAX_OWNER_SIGNATURES }, (_, index) =>
      privateKeyToAccount(
        `0x${BigInt(index + 1)
          .toString(16)
          .padStart(64, "0")}`,
      ),
    )
  : coordinationOwners;
const maximumRpcPacket = maximumProposal
  ? JSON.stringify({
      jsonrpc: "2.0",
      id: Number.MAX_SAFE_INTEGER,
      method: "eth_call",
      params: [
        {
          to: coordinationSafe,
          data: encodeFunctionData({
            abi: safeAbi,
            functionName: "getTransactionHash",
            args: [
              ...safeTransactionArgs(maximumProposal.transaction),
              BigInt(maximumProposal.transaction.nonce),
            ],
          }),
        },
        "0x7b",
      ],
    })
  : undefined;
const rpcPacketBytes = maximumRpcPacket ? Buffer.byteLength(maximumRpcPacket) : 32768;
if (maximumAdmission) assert.equal(rpcPacketBytes, 262997, "Pinned maximum-vector wire encoding");
let rpcResponseBytes = 0,
  rpcActive = 0,
  rpcPeak = 0;
const rpcMethods: string[] = [];
type RpcMode = "ordinary" | "deadline" | "held" | "divergent";
let rpcMode: RpcMode = "ordinary";
const diagnosticUploads: ReturnType<typeof openRequest>[] = [];
const rpcEvents: {
  method: string;
  mode: RpcMode;
  startedAt: number;
  attemptedAt?: number;
  closedAt?: number;
  finishedAt?: number;
  closedBeforeAttempt?: boolean;
  requestBytes?: number;
  responseBytes?: number;
}[] = [];
const heldResponses: (() => void)[] = [];
const rpcTimers = new Set<ReturnType<typeof setTimeout>>();
const controls: Record<string, unknown> = {};
function releaseHeld() {
  for (const finish of heldResponses.splice(0)) finish();
}
let rpcBytes = 0,
  publicCalls = 0,
  readyCalls = 0;
const rpc = createServer((rpcRequest, response) => {
  let raw = "";
  if (maximumAdmission) {
    rpcActive++;
    rpcPeak = Math.max(rpcPeak, rpcActive);
    response.once("close", () => rpcActive--);
  }
  rpcRequest.on("data", (chunk: Buffer) => {
    rpcBytes += chunk.length;
    raw += chunk.toString();
    if (raw.length > rpcPacketBytes || rpcBytes > 1024 * 1024) rpcRequest.destroy();
  });
  rpcRequest.on("end", () => {
    try {
      assert.equal(rpcRequest.method, "POST");
      assert(rpcMethods.length < (maximumAdmission ? 21 : 64));
      const packet = z
        .strictObject({
          jsonrpc: z.literal("2.0"),
          id: z.union([z.number(), z.string()]),
          method: z.enum(["eth_chainId", "eth_blockNumber", "eth_call"]),
          params: z.array(z.unknown()).max(2).optional(),
        })
        .parse(JSON.parse(raw));
      if (maximumAdmission)
        z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).parse(packet.id);
      rpcMethods.push(packet.method);
      const mode = rpcMode;
      const event: (typeof rpcEvents)[number] = {
        method: packet.method,
        mode,
        startedAt: Date.now(),
        ...(maximumAdmission ? { requestBytes: Buffer.byteLength(raw) } : {}),
      };
      rpcEvents.push(event);
      response.once("close", () => {
        event.closedAt = Date.now();
      });
      response.once("finish", () => {
        event.finishedAt = Date.now();
      });
      let result: string;
      let rejectField = false,
        holdField = false;
      if (packet.method === "eth_chainId") result = "0x7a69";
      else if (packet.method === "eth_blockNumber") result = "0x7b";
      else {
        const call = z
          .object({
            to: z.literal(coordinationSafe),
            data: z
              .string()
              .regex(/^0x[0-9a-f]+$/)
              .transform((value) => `0x${value.slice(2)}` as const),
          })
          .parse(packet.params?.[0]);
        assert.equal(packet.params?.[1], "0x7b");
        const decoded = decodeFunctionData({ abi: safeAbi, data: call.data });
        if (decoded.functionName === "VERSION") {
          rejectField = mode === "divergent";
          result = encodeAbiParameters([{ type: "string" }], ["1.5.0"]);
        } else if (decoded.functionName === "nonce")
          result = encodeAbiParameters([{ type: "uint256" }], [7n]);
        else if (decoded.functionName === "getOwners")
          result = encodeAbiParameters(
            [{ type: "address[]" }],
            [fixtureOwners.map((owner) => owner.address)],
          );
        else if (decoded.functionName === "getThreshold")
          result = encodeAbiParameters([{ type: "uint256" }], [2n]);
        else {
          assert.equal(decoded.functionName, "getTransactionHash");
          if (decoded.functionName !== "getTransactionHash")
            throw new Error("Unexpected fixture RPC");
          const [
            to,
            value,
            data,
            operation,
            safeTxGas,
            baseGas,
            gasPrice,
            gasToken,
            refundReceiver,
            nonce,
          ] = decoded.args;
          const proposal = createProposal({
            ...scope,
            transaction: {
              to,
              value: String(value),
              data,
              operation: z.union([z.literal(0), z.literal(1)]).parse(operation),
              safeTxGas: String(safeTxGas),
              baseGas: String(baseGas),
              gasPrice: String(gasPrice),
              gasToken,
              refundReceiver,
              nonce: String(nonce),
            },
          });
          result = encodeAbiParameters([{ type: "bytes32" }], [proposal.safeTxHash]);
        }
      }
      if (mode === "divergent" && packet.method === "eth_call" && !rejectField) holdField = true;
      const finish = () => {
        event.attemptedAt = Date.now();
        event.closedBeforeAttempt = response.destroyed;
        if (response.destroyed) return;
        response.writeHead(200, { "Content-Type": "application/json" });
        const text = JSON.stringify({
          jsonrpc: "2.0",
          id: packet.id,
          ...(rejectField
            ? { error: { code: -32000, message: "Synthetic divergent field refusal" } }
            : { result }),
        });
        if (maximumAdmission) {
          const bytes = Buffer.byteLength(text);
          event.responseBytes = bytes;
          rpcResponseBytes += bytes;
        }
        response.end(text);
      };
      if (mode === "held" || holdField) heldResponses.push(finish);
      else if (mode === "deadline" || rejectField) {
        const timer = setTimeout(
          () => {
            rpcTimers.delete(timer);
            finish();
          },
          rejectField ? 100 : 2600,
        );
        rpcTimers.add(timer);
      } else finish();
    } catch {
      response.writeHead(400);
      response.end("Synthetic RPC refused");
    }
  });
});
rpc.listen(0, "127.0.0.1");
await once(rpc, "listening");
const rpcAddress = rpc.address();
assert(rpcAddress && typeof rpcAddress !== "string");
const rpcPort = rpcAddress.port;
const allocate = createServer();
allocate.listen(0, "127.0.0.1");
await once(allocate, "listening");
const allocated = allocate.address();
assert(allocated && typeof allocated !== "string");
const port = allocated.port;
await new Promise<void>((finish) => allocate.close(() => finish()));
const origin = `http://127.0.0.1:${port}`;
let child: ChildProcess | undefined,
  output = "",
  stopping = false,
  overflow = false;
let stopTask: Promise<void> | undefined;
const canceled = new AbortController();
function stop(): Promise<void> {
  if (stopTask) return stopTask;
  const current = child;
  child = undefined;
  const pid = current?.pid;
  if (!pid) return Promise.resolve();
  const exists = () => {
    try {
      process.kill(-pid, 0);
      return true;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ESRCH") return false;
      throw error;
    }
  };
  const signal = (value: NodeJS.Signals) => {
    try {
      process.kill(-pid, value);
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ESRCH") throw error;
    }
  };
  async function gone(until: number): Promise<boolean> {
    if (!exists()) return true;
    if (Date.now() >= until) return false;
    await delay(50);
    return gone(until);
  }
  stopTask = (async () => {
    signal("SIGTERM");
    if (!(await gone(Date.now() + 3000))) {
      signal("SIGKILL");
      assert(await gone(Date.now() + 3000), "Owned fixture process group remains live");
    }
  })().finally(() => {
    stopTask = undefined;
  });
  return stopTask;
}
function interrupted() {
  stopping = true;
  canceled.abort();
  void stop().catch(() => {
    overflow = true;
  });
}
process.once("SIGINT", interrupted);
process.once("SIGTERM", interrupted);
const totalTimer = setTimeout(interrupted, workMs);
const json = (response: Response) =>
  readJson(response, AbortSignal.timeout(12000), 1024 * 1024 + 4096);
async function start(offset = 0, enabled = "1", credential = key) {
  assert(!stopping && Date.now() < deadline);
  const config = join(directory, "wrangler.json");
  await writeFile(
    config,
    JSON.stringify({
      name: "safu-native-coordination-local-proof",
      main: join(service, "test/native-coordination.worker.ts"),
      compatibility_date: "2026-10-15",
      limits: { cpu_ms: 250 },
      durable_objects: {
        bindings: [{ name: "NATIVE_COORDINATION", class_name: "NativeCoordinationLocal" }],
      },
      migrations: [{ tag: "v1", new_sqlite_classes: ["NativeCoordinationLocal"] }],
      vars: {
        FIXTURE_OFFSET: String(offset),
        ...(bodyObservation ? { FIXTURE_BODY_DIAGNOSTIC: "1" } : {}),
        ...(internalBodyQualification ? { FIXTURE_INTERNAL_BODY_QUALIFICATION: "1" } : {}),
        ...(ingressDiagnostic ? { FIXTURE_INGRESS_DIAGNOSTIC: "1" } : {}),
        ...(maximumAdmission ? { FIXTURE_MAX_ADMISSION: "1" } : {}),
        SAFU_NATIVE_COORDINATION_ENABLED: enabled,
        NATIVE_COORDINATION_API_KEY: credential,
        SAFU_NATIVE_COORDINATION_SCOPES_JSON: JSON.stringify([scope]),
        SAFU_RPC_URLS_JSON: JSON.stringify({
          31337: { name: "Synthetic", rpcUrl: `http://127.0.0.1:${rpcPort}` },
        }),
      },
    }),
  );
  // Wrangler's dev-only drain middleware waits for an unfinished upload before
  // delivering an otherwise complete response. This explicit qualification uses
  // the pinned tool's existing switch; default mode and production stay unchanged.
  const env = {
    ...process.env,
    WRANGLER_SEND_METRICS: "false",
    ...(externalBodyQualification ? { WRANGLER_DISABLE_REQUEST_BODY_DRAINING: "true" } : {}),
  };
  for (const envKey of Object.keys(env))
    if (/^(?:CLOUDFLARE|CF_|ALCHEMY|SAFE_API|SAFU_PRIVATE|TENDERLY|HYPERLANE)/.test(envKey))
      delete env[envKey];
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
  output = "";
  for (const stream of [worker.stdout, worker.stderr])
    stream?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      if (output.length > 65536) {
        output = output.slice(0, 65536);
        overflow = true;
        interrupted();
      }
    });
  const until = Math.min(deadline, Date.now() + 30000);
  async function ready(): Promise<void> {
    assert(++readyCalls <= (diagnosticMode ? 20 : 100));
    assert(
      !stopping && worker.exitCode === null && worker.signalCode === null && Date.now() < until,
      "Local Worker did not start",
    );
    try {
      const response = await fetch(origin + "/api/health", {
        signal: AbortSignal.any([canceled.signal, AbortSignal.timeout(1000)]),
      });
      assert.equal(response.status, 200);
      await response.body?.cancel();
    } catch {
      await delay(200);
      return ready();
    }
  }
  await ready();
}
async function request(suffix = path, init: RequestInit = {}) {
  assert(!stopping && ++publicCalls <= (ingressDiagnostic ? 12 : 64) && Date.now() < deadline);
  return fetch(origin + suffix, {
    ...init,
    headers: init.headers ?? { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    redirect: "error",
    signal: AbortSignal.any([
      canceled.signal,
      AbortSignal.timeout(12000),
      ...(init.signal ? [init.signal] : []),
    ]),
  });
}
async function waitFor(check: () => boolean, maximum: number) {
  const until = Math.min(deadline, Date.now() + maximum);
  async function poll(): Promise<void> {
    if (check()) return;
    assert(!stopping && Date.now() < until, "Runtime control condition did not settle");
    await delay(25);
    return poll();
  }
  await poll();
}
async function observations() {
  const response = await request("/fixture/stats");
  const rawStats = await json(response);
  const stats = z
    .object({
      signals: z.object({ started: z.number(), aborted: z.number() }),
      records: z.array(z.object({ records: z.number() })),
    })
    .parse(rawStats);
  return {
    ...stats,
    ...(bodyObservation
      ? {
          trace: z
            .object({
              bodyTrace: z
                .array(
                  z.object({
                    upload: z.enum(["A", "B", "C"]),
                    event: z.string().max(32),
                    at: z.number(),
                    status: z.number().optional(),
                    reason: z.enum(["body_timeout", "other"]).optional(),
                  }),
                )
                .max(32),
              traceOverflow: z.boolean(),
              alarm: z.number().nullable(),
            })
            .parse(rawStats),
          workerTrace: z
            .object({
              rows: z
                .array(
                  z.object({
                    upload: z.enum(["A", "B", "C"]),
                    event: z.string().max(32),
                    at: z.number(),
                    status: z.number().optional(),
                  }),
                )
                .max(32),
              overflow: z.boolean(),
            })
            .parse(JSON.parse(response.headers.get("x-fixture-worker-trace") ?? "null")),
        }
      : {}),
    workerSignals: {
      started: Number(
        z
          .string()
          .regex(/^[0-9]+$/)
          .parse(response.headers.get("x-fixture-worker-started")),
      ),
      aborted: Number(
        z
          .string()
          .regex(/^[0-9]+$/)
          .parse(response.headers.get("x-fixture-worker-aborted")),
      ),
    },
  };
}
async function qualifyMaximumAdmission() {
  assert(maximumProposal);
  const operations: {
    name: string;
    status: number;
    elapsedMs: number;
    requestBytes: number;
    responseBytes: number;
    rpcBefore: number;
    rpcAfter: number;
  }[] = [];
  async function measured(name: string, suffix = path, init: RequestInit = {}) {
    assert(init.body === undefined || typeof init.body === "string");
    const startedAt = Date.now(),
      rpcBefore = rpcMethods.length;
    const response = await request(suffix, init);
    let responseBytes = 0;
    const body = response.body?.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          responseBytes += chunk.byteLength;
          assert(responseBytes <= NATIVE_COORDINATION_LIMITS.recordBytes + 4096);
          controller.enqueue(chunk);
        },
      }),
    );
    const value: unknown = await json(new Response(body, response));
    operations.push({
      name,
      status: response.status,
      elapsedMs: Date.now() - startedAt,
      requestBytes: typeof init.body === "string" ? Buffer.byteLength(init.body) : 0,
      responseBytes,
      rpcBefore,
      rpcAfter: rpcMethods.length,
    });
    return { response, value };
  }
  const statsSchema = z.object({
    alarm: z.number().nullable(),
    physicalDatabaseBytes: z.number().int().nonnegative(),
    ledger: z
      .array(
        z.object({
          revision: z.number().int(),
          records: z.number().int(),
          bytes: z.number().int(),
          scopes: z.number().int(),
        }),
      )
      .max(1),
  });
  const baseline = statsSchema.parse(await json(await request("/fixture/stats")));
  assert.deepEqual(baseline.ledger, []);
  assert.equal(baseline.alarm, null);
  // Retain completed operation measurements even if a later refusal fails the oracle.
  controls.maximumAdmission = {
    calldataBytes: MAX_CALLDATA_BYTES,
    liveOwners: fixtureOwners.length,
    rpcPacketBytes,
    operations,
    baseline,
  };
  const firstOwner = fixtureOwners[0],
    secondOwner = fixtureOwners[1];
  assert(firstOwner && secondOwner);
  const input = {
    schemaVersion: "safu.native-submit.v1",
    proposal: maximumProposal,
    confirmation: {
      owner: firstOwner.address,
      signature: await firstOwner.sign({ hash: maximumProposal.safeTxHash }),
    },
  };
  const submitted = await measured("submit", path, { method: "POST", body: JSON.stringify(input) });
  assert.equal(submitted.response.status, 201);
  const original = nativeCoordinationWriteSchema.parse(submitted.value);
  assert.equal(original.record.proposal.transaction.data, maximumProposal.transaction.data);
  const confirmed = await measured(
    "confirm",
    `${path}/${maximumProposal.safeTxHash}/confirmations`,
    {
      method: "POST",
      body: JSON.stringify({
        schemaVersion: "safu.native-confirm.v1",
        scope,
        safeTxHash: maximumProposal.safeTxHash,
        confirmation: {
          owner: secondOwner.address,
          signature: await secondOwner.sign({ hash: maximumProposal.safeTxHash }),
        },
      }),
    },
  );
  assert.equal(confirmed.response.status, 200);
  const confirmation = nativeCoordinationWriteSchema.parse(confirmed.value);
  assert.equal(confirmation.record.confirmations.length, 2);
  assert(
    confirmation.record.confirmations.every(
      (row) => row.observation.ownerCount === MAX_OWNER_SIGNATURES,
    ),
  );
  const detail = await measured("detail", `${path}/${maximumProposal.safeTxHash}`);
  assert.equal(detail.response.status, 200);
  assert.deepEqual(nativeCoordinationRecordSchema.parse(detail.value), confirmation.record);
  const metadata = await measured("metadata");
  assert.equal(metadata.response.status, 200);
  const listed = nativeCoordinationListSchema.parse(metadata.value);
  assert.equal(listed.count, 1);
  assert.equal(listed.results.length, 1);
  assert(!JSON.stringify(listed).includes(maximumProposal.transaction.data));
  const retried = await measured("exact-retry", path, {
    method: "POST",
    body: JSON.stringify(input),
  });
  assert.equal(retried.response.status, 200);
  const retry = nativeCoordinationWriteSchema.parse(retried.value);
  assert.deepEqual(retry.record, confirmation.record);
  assert.equal(retry.record.expiresAt, original.record.expiresAt);
  const after = statsSchema.parse(await json(await request("/fixture/stats")));
  assert.equal(after.ledger[0]?.records, 1);
  assert.equal(after.ledger[0]?.scopes, 1);
  assert.equal(after.ledger[0]?.bytes, Buffer.byteLength(JSON.stringify(confirmation.record)));
  assert(after.alarm !== null && after.alarm > 0);
  assert(after.physicalDatabaseBytes >= baseline.physicalDatabaseBytes);
  for (const operation of operations)
    assert.equal(
      operation.rpcAfter - operation.rpcBefore,
      ["submit", "confirm", "exact-retry"].includes(operation.name) ? 7 : 0,
    );
  assert.equal(rpcMethods.length, 21);
  assert(rpcBytes <= 1024 * 1024);
  controls.maximumAdmission = {
    calldataBytes: MAX_CALLDATA_BYTES,
    liveOwners: fixtureOwners.length,
    retainedConfirmations: confirmation.record.confirmations.length,
    rpcPacketBytes,
    rpcPacketSha256: createHash("sha256")
      .update(maximumRpcPacket ?? "")
      .digest("hex"),
    operations,
    baseline,
    after,
    recordSha256: createHash("sha256").update(JSON.stringify(confirmation.record)).digest("hex"),
    recordBytes: Buffer.byteLength(JSON.stringify(confirmation.record)),
    originalExpiresAt: original.record.expiresAt,
    retryExpiresAt: retry.record.expiresAt,
    rpcRequestBytes: rpcBytes,
    rpcResponseBytes,
    rpcPeak,
    scope:
      "Single maximum-calldata admission and 256 fresh owners; two retained confirmations, one record. Local workerd wall/RPC/SQL bytes only; no full-store/256-retained-confirmation/billedCPU/activation claim.",
  };
}
async function qualifyInternalBody(safeTxHash: string) {
  const baseline = await observations();
  const beforeRecord = await json(await request(`${path}/${safeTxHash}`));
  const rpcBefore = rpcMethods.length;
  const carrier = z
    .object({
      startedAt: z.number(),
      responseAt: z.number(),
      textCompletedAt: z.number(),
      status: z.literal(400),
      code: z.literal("body_timeout"),
      bodyBytes: z.number().int().positive().max(4096),
    })
    .parse(await json(await request("/fixture/internal-body")));
  const elapsedMs = carrier.responseAt - carrier.startedAt;
  const textElapsedMs = carrier.textCompletedAt - carrier.startedAt;
  assert(elapsedMs >= 4500 && elapsedMs < 7500);
  assert(textElapsedMs >= 4500 && textElapsedMs < 7500);
  const recovery = await request();
  const recoveredAt = Date.now();
  assert.equal(recovery.status, 200);
  const after = await observations();
  const afterRecord = await json(await request(`${path}/${safeTxHash}`));
  assert(baseline.trace && after.trace && after.workerTrace);
  assert.equal(after.trace.traceOverflow, false);
  assert.equal(after.workerTrace.overflow, false);
  assert.deepEqual(after.records, baseline.records);
  assert.deepEqual(afterRecord, beforeRecord);
  assert.equal(after.trace.alarm, baseline.trace.alarm);
  assert.equal(rpcMethods.length, rpcBefore);
  const settlement = after.trace.bodyTrace.find(
    (event) =>
      event.upload === "C" && (event.event === "pipe-rejected" || event.event === "pipe-fulfilled"),
  );
  assert(settlement, "Actual native raw body must settle before permit recovery");
  assert(settlement.at >= carrier.startedAt && settlement.at <= recoveredAt);
  assert(
    after.trace.bodyTrace.some(
      (event) =>
        event.upload === "C" && event.event === "pipe-abort" && event.reason === "body_timeout",
    ),
  );
  assert(!after.trace.bodyTrace.some((event) => event.event === "observer-unavailable"));
  return {
    channel: "workerd-gateway-to-do",
    ...carrier,
    elapsedMs,
    textElapsedMs,
    rpcBefore,
    rpcAfter: rpcMethods.length,
    baseline,
    after,
    beforeRecord,
    afterRecord,
    recoveryStatus: recovery.status,
    recoveredAt,
    rawSettlement: settlement,
    externalLoopbackOracle: "Previously failed; not executed in this explicit mode.",
  };
}
async function partialBodyTimeout() {
  assert(!stopping && ++publicCalls <= 64 && Date.now() < deadline);
  const startedAt = Date.now();
  return new Promise<{ status: number; code: string; elapsedMs: number; closed: boolean }>(
    (complete, reject) => {
      let closed = false;
      const upload = openRequest(origin + path, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      });
      const timer = setTimeout(
        () => upload.destroy(new Error("Partial body control exceeded 12s")),
        12000,
      );
      const abort = () => upload.destroy(new Error("Runtime control interrupted"));
      canceled.signal.addEventListener("abort", abort, { once: true });
      const cleanup = () => {
        clearTimeout(timer);
        canceled.signal.removeEventListener("abort", abort);
      };
      upload.once("close", () => {
        closed = true;
      });
      upload.once("error", (cause) => {
        cleanup();
        reject(cause);
      });
      upload.once("response", (response) => {
        let raw = "";
        response.on("data", (chunk: Buffer) => {
          raw += chunk.toString();
          if (Buffer.byteLength(raw) > 65536)
            upload.destroy(new Error("Partial body response overflow"));
        });
        response.once("error", (cause) => {
          cleanup();
          reject(cause);
        });
        response.once("end", () => {
          cleanup();
          upload.destroy();
          const value = z.object({ error: z.object({ code: z.string().max(64) }) }).safeParse(
            (() => {
              try {
                return JSON.parse(raw);
              } catch {
                return undefined;
              }
            })(),
          );
          if (!value.success) {
            reject(new Error("Partial body error schema refused"));
            return;
          }
          complete({
            status: response.statusCode ?? 0,
            code: value.data.error.code,
            elapsedMs: Date.now() - startedAt,
            closed,
          });
        });
      });
      upload.write("{"); // Intentionally never end: exercise actual Worker→DO streamed-body timeout/cancel.
    },
  );
}
interface DiagnosticUpload {
  label: "A" | "B";
  startedAt: number;
  endCommandAt?: number;
  closedAt?: number;
  responseAt?: number;
  responseEndAt?: number;
  status?: number;
  code?: string;
  error?: "socket_error" | "response_overflow" | "invalid_response" | "watchdog";
}
function beginDiagnosticUpload(label: "A" | "B", suffix = path) {
  assert(++publicCalls <= (ingressDiagnostic ? 12 : 16));
  const observation: DiagnosticUpload = { label, startedAt: Date.now() };
  const upload = openRequest(origin + suffix, {
    method: "POST",
    headers: {
      "Content-Type": `application/json; fixture=${label}`,
      Authorization: `Bearer ${key}`,
    },
  });
  diagnosticUploads.push(upload);
  let complete: () => void = () => {};
  const settled = new Promise<void>((finish) => {
    complete = finish;
  });
  const timer = setTimeout(() => {
    observation.error = "watchdog";
    upload.destroy();
    complete();
  }, 14000);
  upload.once("close", () => {
    observation.closedAt = Date.now();
  });
  upload.once("error", () => {
    observation.error ??= "socket_error";
    clearTimeout(timer);
    complete();
  });
  upload.once("response", (response) => {
    observation.responseAt = Date.now();
    observation.status = response.statusCode ?? 0;
    let raw = "";
    response.on("data", (chunk: Buffer) => {
      raw += chunk.toString();
      if (Buffer.byteLength(raw) > 16384) {
        observation.error = "response_overflow";
        upload.destroy();
      }
    });
    response.once("error", () => {
      observation.error ??= "socket_error";
      clearTimeout(timer);
      complete();
    });
    response.once("end", () => {
      observation.responseEndAt = Date.now();
      clearTimeout(timer);
      try {
        observation.code = z
          .object({ error: z.object({ code: z.string().max(64) }) })
          .parse(JSON.parse(raw)).error.code;
      } catch {
        observation.error = "invalid_response";
      }
      complete();
    });
  });
  upload.write("{");
  return {
    observation,
    settled,
    end() {
      observation.endCommandAt = Date.now();
      if (!upload.destroyed && !upload.writableEnded) upload.end();
    },
  };
}
async function diagnoseBodies() {
  const baseline = await observations(),
    begunAt = Date.now();
  const uploads = [beginDiagnosticUpload("A"), beginDiagnosticUpload("B")];
  const samples: {
    targetMs: number;
    elapsedMs: number;
    state: Awaited<ReturnType<typeof observations>>;
    slot?: { status: number; code?: string };
  }[] = [];
  async function at(ms: number) {
    await delay(Math.max(0, begunAt + ms - Date.now()));
    assert(!stopping && Date.now() < deadline);
  }
  async function sample(ms: number, probe = false) {
    await at(ms);
    const state = await observations();
    let slot;
    if (probe) {
      const response = await request();
      const value = await json(response);
      slot = {
        status: response.status,
        ...(response.ok
          ? {}
          : {
              code: z.object({ error: z.object({ code: z.string().max(64) }) }).parse(value).error
                .code,
            }),
      };
    }
    samples.push({
      targetMs: ms,
      elapsedMs: Date.now() - begunAt,
      state,
      ...(slot ? { slot } : {}),
    });
    controls.bodyDiagnostic = {
      baseline,
      begunAt,
      samples,
      uploads: uploads.map((upload) => upload.observation),
    };
  }
  await sample(250);
  await sample(5300, true);
  await at(6300);
  uploads[0]?.end();
  await sample(6600, true);
  await at(10400);
  uploads[1]?.end();
  await sample(10700, true);
  await Promise.all(uploads.map((upload) => upload.settled));
  const final = await observations();
  controls.bodyDiagnostic = {
    baseline,
    begunAt,
    samples,
    uploads: uploads.map((upload) => upload.observation),
    final,
    scope:
      "Boundary diagnosis only; default400-at5s oracle is unchanged. Observed504 does not satisfy that oracle.",
  };
  assert(final.trace && final.workerTrace);
  assert.equal(final.trace.traceOverflow, false);
  assert.equal(final.workerTrace.overflow, false);
  assert(!final.trace.bodyTrace.some((event) => event.event === "observer-unavailable"));
  assert.equal(final.trace.alarm, null);
  assert.equal(
    final.records.reduce((count, row) => count + row.records, 0),
    0,
  );
  assert.equal(
    samples.at(-1)?.slot?.status,
    200,
    "No raw slot recovery after controlled upload endings",
  );
  assert(uploads.every((upload) => !upload.observation.error));
  assert.equal(rpcMethods.length, 0, "Partial JSON must never inspect RPC");
  assert(publicCalls <= 16 && readyCalls <= 20);
}
async function diagnoseIngress() {
  const baseline = await observations(),
    begunAt = Date.now();
  const uploads = [
    beginDiagnosticUpload("A", "/fixture/immediate-400"),
    beginDiagnosticUpload("B", "/fixture/immediate-503"),
  ];
  const carrierPending = request("/fixture/internal-body")
    .then(async (response) => ({
      ok: true as const,
      value: z
        .object({
          startedAt: z.number(),
          responseAt: z.number(),
          textCompletedAt: z.number(),
          status: z.number(),
          code: z.string().max(64),
          bodyBytes: z.number().max(4096),
        })
        .parse(await json(response)),
    }))
    .catch(() => ({ ok: false as const }));
  await delay(250);
  const first = await observations();
  controls.ingressDiagnostic = {
    baseline,
    begunAt,
    first,
    uploads: uploads.map((upload) => upload.observation),
  };
  await delay(Math.max(0, begunAt + 5300 - Date.now()));
  const afterFive = await observations();
  controls.ingressDiagnostic = {
    baseline,
    begunAt,
    first,
    afterFive,
    uploads: uploads.map((upload) => upload.observation),
  };
  await delay(Math.max(0, begunAt + 6300 - Date.now()));
  for (const upload of uploads) upload.end();
  await Promise.all(uploads.map((upload) => upload.settled));
  const carrier = await carrierPending;
  const final = await observations();
  controls.ingressDiagnostic = {
    baseline,
    begunAt,
    first,
    afterFive,
    final,
    uploads: uploads.map((upload) => upload.observation),
    carrier,
    scope:
      "Infrastructure boundary control only; unchanged full normal external400-at5s oracle remains separate.",
  };
  assert(carrier.ok, "Internal carrier did not provide closed evidence");
  assert.equal(carrier.value.status, 400);
  assert.equal(carrier.value.code, "body_timeout");
  assert(
    carrier.value.responseAt - carrier.value.startedAt >= 4500 &&
      carrier.value.responseAt - carrier.value.startedAt < 7500,
  );
  assert(
    carrier.value.textCompletedAt - carrier.value.startedAt >= 4500 &&
      carrier.value.textCompletedAt - carrier.value.startedAt < 7500,
  );
  assert.deepEqual(
    uploads.map((upload) => upload.observation.status),
    [400, 503],
  );
  assert(
    uploads.every(
      (upload) => !upload.observation.error && upload.observation.code === "fixture_control",
    ),
  );
  assert(final.trace && final.workerTrace);
  assert.equal(final.trace.traceOverflow, false);
  assert.equal(final.workerTrace.overflow, false);
  assert(!final.trace.bodyTrace.some((event) => event.event === "observer-unavailable"));
  assert.equal(final.trace.alarm, null);
  assert.equal(
    final.records.reduce((count, row) => count + row.records, 0),
    0,
  );
  assert.equal(rpcMethods.length, 0);
  assert.equal(rpcBytes, 0);
  assert(publicCalls <= 12 && readyCalls <= 20);
}
let passed = false,
  error: string | undefined;
try {
  await start();
  if (maximumAdmission) {
    await qualifyMaximumAdmission();
  } else if (ingressDiagnostic) {
    await diagnoseIngress();
  } else if (bodyDiagnostic) {
    await diagnoseBodies();
  } else {
    assert.equal((await request(path, { headers: {} })).status, 401);
    const statsBefore = await json(await request("/fixture/stats"));
    assert.deepEqual(
      z
        .object({ tables: z.array(z.unknown()).length(0), timingSafeEqual: z.literal(true) })
        .parse(statsBefore).tables,
      [],
    );
    assert.equal((await request("/fixture/wrong-id")).status, 503);
    const input = await coordinationSubmission();
    const submitted = await request(path, { method: "POST", body: JSON.stringify(input) });
    assert.equal(submitted.status, 201);
    const original = nativeCoordinationWriteSchema.parse(await json(submitted));
    const second = await coordinationSubmission(input.proposal, 1);
    const confirmation = await request(`${path}/${input.proposal.safeTxHash}/confirmations`, {
      method: "POST",
      body: JSON.stringify({
        schemaVersion: "safu.native-confirm.v1",
        scope,
        safeTxHash: input.proposal.safeTxHash,
        confirmation: second.confirmation,
      }),
    });
    assert.equal(confirmation.status, 200);
    await confirmation.body?.cancel();
    const rpcBeforeRead = rpcMethods.length;
    const detail = nativeCoordinationRecordSchema.parse(
      await json(await request(`${path}/${input.proposal.safeTxHash}`)),
    );
    assert.equal(detail.confirmations.length, 2);
    assert.deepEqual(detail.proposal, input.proposal);
    const page = nativeCoordinationListSchema.parse(await json(await request()));
    assert.equal(page.count, 1);
    assert.equal(rpcMethods.length, rpcBeforeRead);

    // Four sequential RPC waves ×2.6s exceed the shared 10s lifetime, without
    // relying on a single RPC's shorter 5s transport timeout.
    const slow = await coordinationSubmission(coordinationProposal({ value: "11" }));
    rpcMode = "deadline";
    const slowStarted = Date.now(),
      slowRpcStart = rpcEvents.length;
    const slowResponse = await request(path, { method: "POST", body: JSON.stringify(slow) });
    const slowError = z
      .object({ error: z.object({ code: z.string() }) })
      .parse(await json(slowResponse));
    controls.deadline = {
      status: slowResponse.status,
      code: slowError.error.code,
      elapsedMs: Date.now() - slowStarted,
    };
    assert.equal(slowResponse.status, 504);
    assert(Date.now() - slowStarted >= 9000 && Date.now() - slowStarted < 12000);
    rpcMode = "ordinary";
    await waitFor(() => rpcTimers.size === 0, 3000);
    assert.equal((await request(`${path}/${slow.proposal.safeTxHash}`)).status, 404);
    controls.deadline = {
      ...z.record(z.string(), z.unknown()).parse(controls.deadline),
      rpcEvents: rpcEvents.slice(slowRpcStart),
    };

    // Actual client disconnect propagation is an observation, not an assumed
    // workerd contract. Admission must still recover on the bounded transport lifetime.
    const left = await coordinationSubmission(coordinationProposal({ value: "12" }));
    const right = await coordinationSubmission(coordinationProposal({ value: "13" }));
    const beforeAbort = await observations();
    const client = new AbortController();
    rpcMode = "held";
    const abortRpcStart = rpcEvents.length;
    const leftPending = request(path, {
      method: "POST",
      body: JSON.stringify(left),
      signal: client.signal,
    }).then(
      async (response) => ({
        status: response.status,
        code: z.object({ error: z.object({ code: z.string() }) }).parse(await json(response)).error
          .code,
      }),
      () => ({ status: 0, code: "client_aborted" }),
    );
    const rightPending = request(path, { method: "POST", body: JSON.stringify(right) }).then(
      (response) => ({ response }),
      () => ({ response: undefined }),
    );
    await waitFor(() => heldResponses.length === 2, 3000);
    const occupied = await request();
    const occupiedError = z
      .object({ error: z.object({ code: z.string() }) })
      .parse(await json(occupied));
    assert.equal(occupied.status, 429);
    assert.equal(occupiedError.error.code, "native_busy");
    const abortedAt = Date.now();
    client.abort();
    const leftOutcome = await leftPending;
    await delay(150);
    const afterAbort = await observations();
    const slotProbe = await request();
    const slotStatus = slotProbe.status;
    await slotProbe.body?.cancel();
    assert([200, 429].includes(slotStatus));
    const rightResponse = (await rightPending).response;
    assert(rightResponse, "Unaborted client failed before observing the held-RPC result");
    const rightError = z
      .object({ error: z.object({ code: z.string() }) })
      .parse(await json(rightResponse));
    assert([422, 503, 504].includes(rightResponse.status));
    await waitFor(
      () => rpcEvents.slice(abortRpcStart).every((event) => event.closedAt !== undefined),
      7000,
    );
    releaseHeld();
    rpcMode = "ordinary";
    assert.equal((await request()).status, 200);
    assert.equal((await request(`${path}/${left.proposal.safeTxHash}`)).status, 404);
    assert.equal((await request(`${path}/${right.proposal.safeTxHash}`)).status, 404);
    controls.clientAbort = {
      before: beforeAbort,
      after: afterAbort,
      leftOutcome,
      propagation:
        afterAbort.workerSignals.aborted > beforeAbort.workerSignals.aborted &&
        afterAbort.signals.aborted > beforeAbort.signals.aborted
          ? "observed"
          : "not_observed",
      workerSignalObserved: afterAbort.workerSignals.aborted > beforeAbort.workerSignals.aborted,
      durableObjectSignalObserved: afterAbort.signals.aborted > beforeAbort.signals.aborted,
      occupiedStatus: occupied.status,
      occupiedCode: occupiedError.error.code,
      postAbortSlotStatus: slotStatus,
      rightStatus: rightResponse.status,
      rightCode: rightError.error.code,
      elapsedUntilTransportsClosedMs: Date.now() - abortedAt,
      rpcEvents: rpcEvents.slice(abortRpcStart),
      limitation:
        "If disconnect does not propagate, HTTP/DO deadline and RPC timeout still bound avoidable work; this does not establish physical cancellation of arbitrary transports.",
    };
    // An early VERSION failure must not release a wave's physical ownership while
    // its other three state reads are still pending in the actual workerd transport.
    const divergentLeft = await coordinationSubmission(coordinationProposal({ value: "14" }));
    const divergentRight = await coordinationSubmission(coordinationProposal({ value: "15" }));
    const divergentThird = await coordinationSubmission(coordinationProposal({ value: "16" }));
    const divergentStart = rpcEvents.length;
    rpcMode = "divergent";
    const divergentPending = [divergentLeft, divergentRight].map((submission) =>
      request(path, { method: "POST", body: JSON.stringify(submission) }).then(
        (response) => ({ response }),
        () => ({ response: undefined }),
      ),
    );
    await waitFor(() => heldResponses.length === 6 && rpcTimers.size === 0, 3000);
    await delay(150); // Let both first-field errors reach the actual inspection Promise.all.
    const divergentCalls = rpcMethods.length;
    const divergentBusy = await request(path, {
      method: "POST",
      body: JSON.stringify(divergentThird),
    });
    const divergentBusyError = z
      .object({ error: z.object({ code: z.string() }) })
      .parse(await json(divergentBusy));
    controls.divergentWave = {
      busyStatus: divergentBusy.status,
      busyCode: divergentBusyError.error.code,
      rpcCallsBefore: divergentCalls,
      rpcCallsAfter: rpcMethods.length,
    };
    assert.equal(divergentBusy.status, 429);
    assert.equal(
      rpcMethods.length,
      divergentCalls,
      "Third wave started RPC while failed-wave siblings remained held",
    );
    const divergentResponses = await Promise.all(divergentPending);
    const divergentOutcomes = await Promise.all(
      divergentResponses.map(async ({ response }) => {
        assert(response, "Divergent wave client failed before observing bounded error");
        const value = z
          .object({ error: z.object({ code: z.string() }) })
          .parse(await json(response));
        assert([503, 504].includes(response.status));
        return { status: response.status, code: value.error.code };
      }),
    );
    await waitFor(
      () => rpcEvents.slice(divergentStart).every((event) => event.closedAt !== undefined),
      7000,
    );
    releaseHeld();
    rpcMode = "ordinary";
    assert.equal((await request()).status, 200);
    await [divergentLeft, divergentRight, divergentThird].reduce<Promise<void>>(
      async (previous, submission) => {
        await previous;
        assert.equal((await request(`${path}/${submission.proposal.safeTxHash}`)).status, 404);
      },
      Promise.resolve(),
    );
    controls.divergentWave = {
      ...z.record(z.string(), z.unknown()).parse(controls.divergentWave),
      outcomes: divergentOutcomes,
      rpcEvents: rpcEvents.slice(divergentStart),
    };
    const beforeBodyRpc = rpcMethods.length;
    const bodyControl = internalBodyQualification
      ? await qualifyInternalBody(input.proposal.safeTxHash)
      : await partialBodyTimeout();
    controls.bodyTimeout = bodyControl;
    assert.equal(bodyControl.status, 400);
    assert.equal(bodyControl.code, "body_timeout");
    assert(bodyControl.elapsedMs >= 4500 && bodyControl.elapsedMs < 7500);
    assert.equal(rpcMethods.length, beforeBodyRpc);
    assert.equal((await request()).status, 200);
    controls.after = await observations();
    const rpcAfterControls = rpcMethods.length;
    await stop();
    await start();
    const resumed = nativeCoordinationRecordSchema.parse(
      await json(await request(`${path}/${input.proposal.safeTxHash}`)),
    );
    assert.deepEqual(resumed, detail);
    assert.equal(resumed.expiresAt, original.record.expiresAt);
    const alarm = z
      .object({ alarm: z.number() })
      .parse(await json(await request("/fixture/stats"))).alarm;
    assert(alarm > 0);
    if (internalBodyQualification || externalBodyQualification)
      controls.restart = { resumed, originalExpiresAt: original.record.expiresAt, alarm };
    await stop();
    await start(
      NATIVE_COORDINATION_LIMITS.retentionMs + NATIVE_COORDINATION_LIMITS.expiredIdentityMs + 60000,
      "0",
      "",
    );
    assert.equal((await request()).status, 404);
    assert.equal((await request("/fixture/alarm", { method: "POST" })).status, 204);
    const cleaned = z
      .object({ alarm: z.null(), records: z.array(z.object({ records: z.literal(0) })).length(1) })
      .parse(await json(await request("/fixture/stats")));
    assert.equal(cleaned.alarm, null);
    assert.equal(rpcMethods.length, rpcAfterControls);
    if (internalBodyQualification || externalBodyQualification)
      controls.disabledCleanup = {
        ...cleaned,
        rpcBefore: rpcAfterControls,
        rpcAfter: rpcMethods.length,
      };
  }
  passed = true;
} catch (cause) {
  error = cause instanceof Error ? cause.message : "Local runtime refusal";
} finally {
  clearTimeout(totalTimer);
  for (const upload of diagnosticUploads) upload.destroy();
  try {
    await stop();
  } catch {
    passed = false;
    error = "Owned fixture cleanup failed";
  }
  for (const timer of rpcTimers) clearTimeout(timer);
  releaseHeld();
  rpc.closeAllConnections();
  await new Promise<void>((finish) => rpc.close(() => finish()));
  const after = await snapshot();
  try {
    assert.deepEqual(after, before);
  } catch {
    passed = false;
    error = "Source/compiled closure changed";
  }
  if (overflow || stopping) {
    passed = false;
    error = "Output bound/interruption/deadline";
  }
  await writeFile(join(directory, "worker.log"), output, { flag: "wx", mode: 0o600 });
  await writeFile(
    join(directory, "result.json"),
    JSON.stringify(
      {
        passed,
        error,
        mode: ingressDiagnostic
          ? "ingress-diagnostic"
          : bodyDiagnostic
            ? "body-diagnostic"
            : internalBodyQualification
              ? "internal-body-qualification"
              : externalBodyQualification
                ? "external-body-qualification"
                : maximumAdmission
                  ? "maximum-admission"
                  : "full",
        scope:
          "Actual local workerd/SQLite; synthetic read-only RPC; no production/activation/Worker billing proof",
        directory,
        publicCalls,
        readyCalls,
        rpcMethods,
        rpcBytes,
        controls,
        rpcEvents,
        overflow,
        stopping,
        before,
        after,
      },
      null,
      2,
    ) + "\n",
    { flag: "wx", mode: 0o600 },
  );
}
console.log(JSON.stringify({ passed, directory, publicCalls, rpcCalls: rpcMethods.length }));
if (!passed) process.exitCode = 1;
