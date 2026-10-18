import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  importJobHandleSchema,
  importJobTransferResponseSchema,
  type ImportJobHandle,
} from "@safu/core/import-job";

const root = resolve(import.meta.dirname, "..");
const directory = await mkdtemp(join(tmpdir(), "safu-incoming-worker-"));
const reportPath = resolve(
  process.env.SAFU_INCOMING_WORKER_REPORT ?? join(directory, "proof.json"),
);
const safe = "0x1111111111111111111111111111111111111111";
const sender = "0x2222222222222222222222222222222222222222";
const hash = `0x${"12".repeat(32)}`;
const sourceCalls: string[] = [];
const productCalls: { method: string; path: string; status: number }[] = [];
const errors: string[] = [];
let worker: ChildProcess | undefined;
let workerOutput = "";

async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  await new Promise<void>((done, reject) =>
    server.close((error) => (error ? reject(error) : done())),
  );
  return address.port;
}
async function eventually<T>(operation: () => Promise<T>, timeout = 20_000): Promise<T> {
  const deadline = Date.now() + timeout;
  async function attempt(): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      await delay(250);
      return attempt();
    }
  }
  return attempt();
}
async function stop() {
  const child = worker;
  worker = undefined;
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const closed = once(child, "exit");
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    // The owned process may already have exited.
  }
  if (!(await Promise.race([closed.then(() => true), delay(3000).then(() => false)]))) {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // The owned process may already have exited.
    }
    await closed;
  }
}

const bridge = createServer((request, response) => {
  try {
    const incoming = new URL(request.url ?? "/", "http://fixture");
    assert.equal(incoming.pathname, "/source");
    const source = new URL(incoming.searchParams.get("url") ?? "");
    assert.equal(source.origin, "https://api.safe.global");
    assert.equal(source.pathname, `/tx-service/fixture/api/v1/safes/${safe}/incoming-transfers/`);
    assert.deepEqual(Object.fromEntries(source.searchParams), {
      limit: "8",
      offset: "0",
      erc721: "false",
    });
    sourceCalls.push(source.toString());
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        count: 1,
        next: null,
        previous: null,
        results: [
          {
            type: "ETHER_TRANSFER",
            executionDate: "2026-10-18T12:00:00Z",
            blockNumber: 42,
            transactionHash: hash,
            to: safe,
            from: sender,
            value: "1",
            tokenId: null,
            tokenAddress: null,
            transferId: `i${hash.slice(2)}`,
            tokenInfo: null,
          },
        ],
      }),
    );
  } catch (error) {
    errors.push(error instanceof Error ? error.message : "bridge failure");
    response.writeHead(500).end();
  }
});
bridge.listen(0, "127.0.0.1");
await once(bridge, "listening");
const bridgeAddress = bridge.address();
assert.ok(bridgeAddress && typeof bridgeAddress !== "string");
const bridgeOrigin = `http://127.0.0.1:${bridgeAddress.port}`;
const port = await freePort();
const origin = `http://127.0.0.1:${port}`;
const entry = join(directory, "entry.ts");
const config = join(directory, "wrangler.json");
await writeFile(
  entry,
  `import {createApp} from ${JSON.stringify(resolve(root, "apps/service/src/index.ts"))};
import {SafeImportJob} from ${JSON.stringify(resolve(root, "apps/service/src/import-job.ts"))};
export class FixtureJob extends SafeImportJob { constructor(ctx,env) { super(ctx,env,{fetcher:async(input,init)=>{const u=new URL(String(input));if(u.origin!=="https://api.safe.global"||init?.redirect!=="manual")throw new Error("Unexpected source");return fetch(${JSON.stringify(bridgeOrigin + "/source?url=")}+encodeURIComponent(u.toString()),{signal:init.signal,redirect:"manual"});}}); } }
const app=createApp({discoveryChainPrefixes:{31337:"fixture"}});
export default {fetch:(request,env,ctx)=>app.fetch(request,env,ctx)};`,
);
await writeFile(
  config,
  JSON.stringify({
    name: "safu-incoming-transfer-local-proof",
    main: entry,
    compatibility_date: "2026-10-15",
    durable_objects: { bindings: [{ name: "SAFE_IMPORT_JOBS", class_name: "FixtureJob" }] },
    migrations: [{ tag: "v1", new_sqlite_classes: ["FixtureJob"] }],
    vars: {
      SAFU_RPC_URLS_JSON: JSON.stringify({
        31337: { name: "Local", rpcUrl: "http://127.0.0.1:1" },
      }),
    },
  }),
);
const state = join(directory, "state");
async function start() {
  const environment = { ...process.env, WRANGLER_SEND_METRICS: "false" };
  delete environment.SAFE_API_KEY;
  delete environment.ALCHEMY_API_KEY;
  delete environment.SAFU_PRIVATE_KEY;
  const child = spawn(
    "pnpm",
    [
      "--filter",
      "@safu/service",
      "exec",
      "wrangler",
      "dev",
      "--config",
      config,
      "--local",
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--persist-to",
      state,
    ],
    { cwd: root, env: environment, stdio: ["ignore", "pipe", "pipe"], detached: true },
  );
  const collect = (chunk: Buffer) => {
    workerOutput = `${workerOutput}${chunk.toString()}`.slice(-20_000);
  };
  child.stdout?.on("data", collect);
  child.stderr?.on("data", collect);
  worker = child;
  await eventually(async () => {
    assert.equal(child.exitCode, null, workerOutput);
    assert.equal((await fetch(`${origin}/api/health`)).status, 200);
  });
}
async function call(path: string, init: RequestInit = {}) {
  assert.ok(productCalls.length < 8, "host product-call cap");
  const response = await fetch(origin + path, { ...init, signal: AbortSignal.timeout(5000) });
  productCalls.push({ method: init.method ?? "GET", path, status: response.status });
  return response;
}
async function read(handle: ImportJobHandle) {
  return eventually(async () => {
    const response = await call(`/api/import-jobs/${handle.jobId}/transfers`, {
      headers: { Authorization: `Bearer ${handle.capability}` },
    });
    assert.equal(response.status, 200);
    const result = importJobTransferResponseSchema.parse(await response.json());
    assert.ok(result.page, JSON.stringify(result));
    return result;
  });
}
try {
  await start();
  const created = await call("/api/import-jobs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chainId: 31337, safe, purpose: "visible-incoming-transfers" }),
  });
  assert.equal(created.status, 201);
  const handle = importJobHandleSchema.parse(await created.json());
  const first = await read(handle);
  assert.equal(first.page?.rows[0]?.to, safe);
  assert.equal(sourceCalls.length, 1);
  await stop();
  await start();
  const restored = await read(handle);
  assert.deepEqual(restored, first);
  assert.equal(sourceCalls.length, 1, "restart reads persisted page without another source call");
  const deleted = await call(`/api/import-jobs/${handle.jobId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${handle.capability}` },
  });
  assert.equal(deleted.status, 204);
  const cancelled = await call(`/api/import-jobs/${handle.jobId}/transfers`, {
    headers: { Authorization: `Bearer ${handle.capability}` },
  });
  const cancelledBody = importJobTransferResponseSchema.parse(await cancelled.json());
  assert.equal(cancelledBody.state, "cancelled");
  assert.equal(cancelledBody.page, undefined);
  assert.equal(errors.length, 0);
  const pins = await Promise.all(
    [
      "packages/core/src/import-job.ts",
      "packages/core/src/safe-transfer-activity.ts",
      "apps/service/src/import-job.ts",
      "apps/service/src/safe-transfer-activity.ts",
      "apps/service/src/index.ts",
      "scripts/incoming-transfers-worker-smoke.ts",
    ].map(async (path) => ({
      path,
      sha256: createHash("sha256")
        .update(await readFile(resolve(root, path)))
        .digest("hex"),
    })),
  );
  const report = {
    schemaVersion: "safu.incoming-transfers-worker-proof.v1",
    sourceCalls,
    productCalls,
    restored: true,
    cleanup: { state: cancelledBody.state, pageAbsent: cancelledBody.page === undefined },
    errors,
    pins,
  };
  await writeFile(reportPath, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report));
} finally {
  await stop();
  await new Promise<void>((done) => bridge.close(() => done()));
  if (process.env.SAFU_INCOMING_WORKER_KEEP !== "1")
    await rm(directory, { recursive: true, force: true });
}
