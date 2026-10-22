import { parseActivityFixtureStore } from "../apps/app/test/safe-import-fixture.js";
import { openActivityCategory, openActivityStorage } from "../apps/app/test/account-ui-fixture.js";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, writeFile, readFile, rm, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { z } from "zod";
import { chromium, type Request } from "playwright";
import { getAddress, zeroAddress, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createProposal, decodeProposal, configuredChainsSchema } from "@safu/core";
import {
  importJobHandleSchema,
  importJobScopeSchema,
  IMPORT_JOB_LIMITS,
  importJobPageResponseSchema,
  importJobExplanationResponseSchema,
  pendingRefreshStop,
  type ImportJobHandle,
} from "@safu/core/import-job";

import { normalizeSafeImportPage } from "@safu/core/safe-import";
import { parseDecodingEvidence } from "@safu/core/decoding-evidence";
// Actual workerd + SQLite + alarms. ONLY the fixed Safe source fetch is injected.
// No RPC, wallet, chain transaction, production secret, or public source request.
const sourceLedger: {
  safe: string;
  kind: string;
  offset: number;
  at: number;
  nonceFloor?: string;
  executed?: string | null;
}[] = [];
const directory = await mkdtemp(join(tmpdir(), "safu-import-job-"));
const reportPath = resolve(process.env.SAFU_IMPORT_JOB_REPORT ?? join(directory, "proof.json"));
const appDist = resolve(process.env.SAFU_IMPORT_JOB_APP_DIST ?? "apps/app/dist");
let worker: { child: ChildProcess; healthy: () => void } | undefined;
let bridgeStarted = false;
let origin = "";
let bridgeOrigin = "";
let clockOffset = 0;
let workerOutput = "";
let restartSeen = false;
const held = new Map<string, () => void>();
const safeFor = (id: number) => getAddress(`0x${id.toString(16).padStart(40, "0")}`);
function proposal(safe: Hex, nonce: number, data: Hex = "0x") {
  return createProposal({
    chainId: 31337,
    safe,
    transaction: {
      to: safeFor(999),
      value: "1",
      data,
      operation: 0,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce: String(nonce),
    },
  });
}
function row(safe: Hex, nonce: number, history: boolean) {
  const p = proposal(safe, nonce);
  return {
    safe,
    ...p.transaction,
    safeTxHash: p.safeTxHash,
    confirmations: [],
    isExecuted: history,
    isSuccessful: history ? true : null,
    transactionHash: null,
    blockNumber: null,
    submissionDate: "2026-10-16T12:00:00.000Z",
    executionDate: null,
  };
}
const largeSafe = safeFor(9);
const largeProposals = [
  proposal(largeSafe, 0, `0x${"ff".repeat(131072)}`),
  proposal(largeSafe, 1, `0x${"fe".repeat(131072)}`),
];
const largeRows = await Promise.all(
  largeProposals.map(async (p) => ({
    safe: p.safe,
    ...p.transaction,
    safeTxHash: p.safeTxHash,
    confirmations: await Promise.all(
      Array.from({ length: 256 }, async (_, index) => {
        const key: Hex = `0x${(index + 1).toString(16).padStart(64, "0")}`;
        const account = privateKeyToAccount(key);
        return {
          owner: account.address,
          signature: await account.sign({ hash: p.safeTxHash }),
          signatureType: "EOA",
        };
      }),
    ),
    isExecuted: false,
    isSuccessful: null,
    transactionHash: null,
    blockNumber: null,
    submissionDate: "2026-10-16T12:00:00.000Z",
    executionDate: null,
  })),
);
const errors: string[] = [];
const bridge = createServer(async (request, response) => {
  try {
    const incoming = new URL(request.url ?? "/", "http://fixture");
    if (incoming.pathname !== "/source") throw new Error("Unexpected non-source request");
    const source = new URL(incoming.searchParams.get("url") ?? "");
    assert.equal(source.origin, "https://api.safe.global");
    assert.equal(source.searchParams.get("limit"), "2");
    const match =
      /^\/tx-service\/fixture\/api\/v2\/safes\/(0x[0-9a-fA-F]{40})\/multisig-transactions\/$/.exec(
        source.pathname,
      );
    assert.ok(match?.[1]);
    const safe = getAddress(match[1]);
    const history = source.searchParams.get("executed") === "true";
    const kind = history ? "history" : "pending";
    const offset = Number(source.searchParams.get("offset"));
    assert.ok(Number.isInteger(offset) && offset >= 0 && offset <= 18 && offset % 2 === 0);
    const nonceFloor = source.searchParams.get("nonce__gte");
    sourceLedger.push({
      safe,
      kind,
      offset,
      at: Date.now(),
      ...(nonceFloor === null ? {} : { nonceFloor, executed: source.searchParams.get("executed") }),
    });
    if ((safe === safeFor(6) && !restartSeen) || safe === safeFor(7)) {
      if (safe === safeFor(6)) restartSeen = true;
      await new Promise<void>((done) => {
        held.set(safe, done);
        response.once("close", done);
      });
      held.delete(safe);
    }
    if (response.destroyed) return;
    if (safe === safeFor(8)) {
      response.writeHead(429, { "content-type": "application/json" });
      response.end('{"error":"synthetic-private-error"}');
      return;
    }
    const more = [safeFor(1), safeFor(20), safeFor(21)].includes(safe) && offset < 18;
    const next = new URL(source);
    next.searchParams.set("offset", String(offset + 2));
    const results =
      safe === largeSafe
        ? largeRows
        : [
            row(safe, (history ? 100 : 0) + offset, history),
            row(safe, (history ? 100 : 0) + offset + 1, history),
          ];
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        count: [safeFor(1), safeFor(20), safeFor(21)].includes(safe) ? 20 : 2,
        next: more ? next.toString() : null,
        results,
      }),
    );
  } catch (error) {
    errors.push(error instanceof Error ? error.message : "Fixture failure");
    response.writeHead(500);
    response.end();
  }
});
async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  await new Promise<void>((done, fail) => server.close((error) => (error ? fail(error) : done())));
  return address.port;
}
async function eventually<T>(action: () => Promise<T>, duration = 30000): Promise<T> {
  const deadline = Date.now() + duration;
  async function attempt(): Promise<T> {
    try {
      return await action();
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      await delay(700);
      return attempt();
    }
  }
  return attempt();
}
async function stop() {
  const child = worker?.child;
  worker = undefined;
  if (!child || child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  const pid = child.pid;
  const closed = once(child, "exit");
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
        throw new Error("Owned Worker did not stop");
      }),
    ]);
  }
}
async function start() {
  const entry = join(directory, "entry.ts");
  await writeFile(
    entry,
    `import {createApp} from ${JSON.stringify(resolve("apps/service/src/index.ts"))};
import {SafeImportJob} from ${JSON.stringify(resolve("apps/service/src/import-job.ts"))};
export class FixtureJob extends SafeImportJob { constructor(ctx,env) {super(ctx,env,{now:()=>Date.now()+${clockOffset},fetcher:async(input,init)=>{const u=new URL(String(input));if(u.origin!=="https://api.safe.global"||init?.redirect!=="manual")throw new Error("Unexpected source");return fetch(${JSON.stringify(bridgeOrigin + "/source?url=")}+encodeURIComponent(u.toString()),{signal:init.signal,redirect:"manual"});}});} }
const app=createApp({discoveryChainPrefixes:{31337:"fixture"}});
export default {fetch(request,env,ctx){if(new URL(request.url).pathname==="/fixture/admission")return env.SAFE_IMPORT_JOBS.getByName("admission-v1").fetch("https://job/admission",{method:"POST",body:request.body});return app.fetch(request,env,ctx);}};`,
  );
  await writeFile(
    join(directory, "wrangler.json"),
    JSON.stringify({
      name: "safu-import-job-local-proof",
      main: entry,
      compatibility_date: "2026-10-15",
      assets: {
        directory: appDist,
        binding: "ASSETS",
        run_worker_first: true,
        not_found_handling: "single-page-application",
      },
      durable_objects: { bindings: [{ name: "SAFE_IMPORT_JOBS", class_name: "FixtureJob" }] },
      migrations: [{ tag: "v1", new_sqlite_classes: ["FixtureJob"] }],
      vars: {
        SAFU_RPC_URLS_JSON: JSON.stringify({ 31337: { name: "Local", rpcUrl: bridgeOrigin } }),
      },
    }),
  );
  const env: NodeJS.ProcessEnv = { ...process.env, WRANGLER_SEND_METRICS: "false" };
  delete env.ALCHEMY_API_KEY;
  delete env.SAFE_API_KEY;
  delete env.SAFU_PRIVATE_KEY;
  const child = spawn(
    "pnpm",
    [
      "--filter",
      "@safu/service",
      "exec",
      "wrangler",
      "dev",
      "--config",
      join(directory, "wrangler.json"),
      "--local",
      "--ip",
      "127.0.0.1",
      "--port",
      new URL(origin).port,
      "--persist-to",
      join(directory, "state"),
    ],
    { env, stdio: ["ignore", "pipe", "pipe"], detached: true },
  );
  let output = "";
  let failure: Error | undefined;
  child.on("error", (error) => {
    failure = error;
  });
  const collect = (chunk: Buffer) => {
    output = `${output}${chunk.toString()}`.slice(-20000);
    workerOutput = output;
  };
  child.stdout?.on("data", collect);
  child.stderr?.on("data", collect);
  worker = {
    child,
    healthy() {
      if (failure) throw failure;
      if (child.exitCode !== null || child.signalCode !== null)
        throw new Error(`Worker stopped: ${output}`);
    },
  };
  await eventually(async () => {
    worker?.healthy();
    assert.equal((await fetch(`${origin}/api/health`)).status, 200);
  });
}
async function create(
  id: number,
  purpose?: "visible-pending-refresh" | "visible-history-discovery",
  historyAnchors?: readonly string[],
  pendingWindow?: { nonceFloor: string; pendingPageLimit: number },
) {
  const response = await fetch(`${origin}/api/import-jobs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      chainId: 31337,
      safe: safeFor(id),
      ...(purpose ? { purpose } : {}),
      ...(historyAnchors !== undefined ? { historyAnchors } : {}),
      ...(pendingWindow ?? {}),
    }),
  });
  assert.equal(response.status, 201);
  return importJobHandleSchema.parse(await response.json());
}
async function page(handle: ImportJobHandle, kind: "pending" | "history", offset = 0) {
  const response = await fetch(
    `${origin}/api/import-jobs/${handle.jobId}/pages?kind=${kind}&offset=${offset}`,
    { headers: { Authorization: `Bearer ${handle.capability}` } },
  );
  assert.equal(response.status, 200);
  const value = importJobPageResponseSchema.parse(await response.json());
  assert.deepEqual(value.scope, handle.scope);
  return value;
}
async function complete(handle: ImportJobHandle, kind: "pending" | "history", offset = 0) {
  return eventually(async () => {
    const value = await page(handle, kind, offset);
    assert.ok(value.page, JSON.stringify(value));
    return value;
  });
}
function observeJobBodyConsumption() {
  const reads: {
    path: string;
    ordinal: number;
    status: number | null;
    consumed: boolean;
    aborted: boolean;
    rejected: boolean;
  }[] = [];
  const state = { document: crypto.randomUUID(), overflow: false, reads };
  Reflect.set(window, "__jobBodies", state);
  const ordinals = new Map<string, number>();
  const streams = new WeakMap<
    ReadableStream<unknown>,
    { read: (typeof reads)[number]; cleanup(): void }
  >();
  const nativeFetch = window.fetch;
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      location.href,
    );
    const promise = nativeFetch.call(window, input, init);
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    if (
      method !== "GET" ||
      url.origin !== location.origin ||
      !/^\/api\/import-jobs\/[a-f0-9]{64}\/(?:pages|explanations)$/.test(url.pathname)
    )
      return promise;
    if (state.reads.length >= 100) {
      state.overflow = true;
      return promise;
    }
    const path = url.pathname + url.search;
    const ordinal = (ordinals.get(path) ?? 0) + 1;
    ordinals.set(path, ordinal);
    const read: (typeof reads)[number] = {
      path,
      ordinal,
      status: null,
      consumed: false,
      aborted: false,
      rejected: false,
    };
    state.reads.push(read);
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    read.aborted = signal?.aborted ?? false;
    const abort = () => {
      read.aborted = true;
    };
    const cleanup = () => signal?.removeEventListener("abort", abort);
    signal?.addEventListener("abort", abort, { once: true });
    void promise.then(
      (response) => {
        read.status = response.status;
        if (response.body) streams.set(response.body, { read, cleanup });
        else cleanup();
      },
      () => {
        read.rejected = true;
        cleanup();
      },
    );
    return promise;
  };
  const nativePipe = ReadableStream.prototype.pipeTo;
  Reflect.set(
    ReadableStream.prototype,
    "pipeTo",
    function (
      this: ReadableStream<unknown>,
      destination: WritableStream<unknown>,
      options?: StreamPipeOptions,
    ) {
      const promise = nativePipe.call(this, destination, options);
      const observed = streams.get(this);
      if (observed)
        void promise.then(
          () => {
            observed.read.consumed = true;
            observed.cleanup();
          },
          () => {
            observed.read.rejected = true;
            observed.cleanup();
          },
        );
      return promise;
    },
  );
}
const jobBodiesSchema = z.strictObject({
  document: z.uuid(),
  overflow: z.boolean(),
  reads: z
    .array(
      z.strictObject({
        path: z.string().max(256),
        ordinal: z.number().int().positive(),
        status: z.number().int().nullable(),
        consumed: z.boolean(),
        aborted: z.boolean(),
        rejected: z.boolean(),
      }),
    )
    .max(100),
});
async function browserConsumer() {
  const selected = safeFor(10);
  const expected = proposal(selected, 0);
  const ledger: { method: string; path: string }[] = [];
  const failures: string[] = [];
  const mocked: string[] = [];
  const walletCalls: string[] = [];
  const statuses: { path: string; status: number }[] = [];
  const transportNotifications: {
    method: string;
    path: string;
    reason: string;
    readKey?: string;
    metadataId?: number;
  }[] = [];
  const metadataRequests = new WeakMap<Request, number>();
  const forwardedMetadata: {
    method: string;
    path: string;
    status: number;
    bytes: number;
    delivered: boolean;
  }[] = [];
  let capturedHandle: ImportJobHandle | undefined;
  const readOrdinals = new Map<string, number>();
  const keys = new WeakMap<
    Request,
    { document: string; path: string; ordinal: number; key: string }
  >();
  const qualifiedBodyNotifications = new Set<string>();
  let documentId = "";
  const pendingJobReads = new Map<Request, string>();
  const responseStatuses = new WeakMap<Request, number>();
  const completedJobReads: {
    path: string;
    phase: string;
    status: number;
    error: string | null;
    document: string;
    ordinal: number;
    key: string;
  }[] = [];
  const readBarriers: { phase: string; completedReads: number }[] = [];
  let phase = "initial account and details";
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await context.exposeFunction("recordJobWalletCall", (method: unknown) => {
      if (typeof method === "string" && method.length <= 80) walletCalls.push(method);
      else failures.push("Invalid wallet fixture request");
    });
    await context.addInitScript((safe) => {
      if (localStorage.getItem("safu.saved-safes.v1") === null)
        localStorage.setItem(
          "safu.saved-safes.v1",
          JSON.stringify({
            schemaVersion: "safu.saved-safes.v1",
            safes: [{ chainId: 31337, safe, name: "Job treasury" }],
          }),
        );
      const calls: string[] = [];
      Object.defineProperty(window, "__jobFixtureWalletCalls", { value: calls });
      Object.defineProperty(window, "ethereum", {
        configurable: true,
        value: {
          request(input: { method: string }) {
            calls.push(input.method);
            const record = Reflect.get(window, "recordJobWalletCall");
            if (typeof record === "function") void record(input.method);
            return Promise.reject(new Error("No wallet request is allowed"));
          },
        },
      });
    }, selected);
    await context.addInitScript({
      content: `globalThis.__name ??= (target) => target; (${observeJobBodyConsumption.toString()})();`,
    });
    await context.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) {
        failures.push("External request");
        await route.abort();
        return;
      }
      if (!url.pathname.startsWith("/api/")) {
        await route.continue();
        return;
      }
      ledger.push({ method: request.method(), path: url.pathname + url.search });
      if (ledger.length > 100) {
        failures.push("Browser API budget exceeded");
        await route.abort();
        return;
      }
      if (["/api/safe", "/api/balance", "/api/token-discovery"].includes(url.pathname)) {
        if (
          request.method() !== "GET" ||
          url.searchParams.get("chainId") !== "31337" ||
          (url.searchParams.get("address") ?? url.searchParams.get("safe")) !== selected
        ) {
          failures.push("Synthetic account context disagrees");
          await route.abort();
          return;
        }
        mocked.push(url.pathname);
        const body =
          url.pathname === "/api/safe"
            ? {
                chainId: 31337,
                safe: selected,
                blockNumber: "100",
                version: "1.5.0",
                nonce: "0",
                owners: [
                  privateKeyToAccount(`0x${"1".padStart(64, "0")}`).address,
                  privateKeyToAccount(`0x${"2".padStart(64, "0")}`).address,
                ],
                threshold: 2,
              }
            : url.pathname === "/api/balance"
              ? {
                  chainId: 31337,
                  safe: selected,
                  blockNumber: "100",
                  balance: "1000000000000000000",
                }
              : {
                  chainId: 31337,
                  safe: selected,
                  source: "alchemy-token-api",
                  retrievedAt: new Date().toISOString(),
                  candidates: [],
                  nextPageKey: null,
                  examined: 0,
                  skipped: { zeroBalance: 0, failedBalance: 0, invalidEntry: 0, duplicate: 0 },
                  labelsIncomplete: false,
                };
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(body),
        });
        return;
      }
      if (url.pathname === "/api/chains" || url.pathname === "/api/import-jobs") {
        try {
          const catalog = url.pathname === "/api/chains";
          assert.equal(url.search, "");
          assert.equal(request.method(), catalog ? "GET" : "POST");
          if (!catalog)
            assert.deepEqual(importJobScopeSchema.parse(request.postDataJSON()), {
              chainId: 31337,
              safe: selected,
            });
          const response = await route.fetch({
            maxRetries: 0,
            maxRedirects: 0,
            timeout: catalog ? 15000 : 5000,
          });
          const body = await response.body();
          assert.ok(body.byteLength <= 4096);
          assert.equal(response.status(), catalog ? 200 : 201);
          if (catalog) {
            // A direct account reload can start job reads without a bookmark click.
            // Bind this actual document before releasing its catalog to the App.
            documentId = jobBodiesSchema.parse(
              await request.frame().evaluate(() => Reflect.get(window, "__jobBodies")),
            ).document;
            const packet = configuredChainsSchema.parse(JSON.parse(body.toString("utf8")));
            assert.equal(response.headers()["x-safu-background-imports"], "1");
            assert.ok(
              packet.chains.some((chain) => chain.chainId === 31337 && chain.name === "Local"),
            );
          } else {
            assert.equal(capturedHandle, undefined, "Exactly one actual job creation");
            capturedHandle = importJobHandleSchema.parse(JSON.parse(body.toString("utf8")));
            assert.deepEqual(capturedHandle.scope, { chainId: 31337, safe: selected });
            const remaining = Date.parse(capturedHandle.expiresAt) - Date.now();
            assert.ok(remaining > 0 && remaining <= IMPORT_JOB_LIMITS.ttlMs + 5000);
          }
          const captured = {
            method: request.method(),
            path: url.pathname,
            status: response.status(),
            bytes: body.byteLength,
            delivered: false,
          };
          const id = forwardedMetadata.length;
          assert.equal(metadataRequests.has(request), false);
          metadataRequests.set(request, id);
          forwardedMetadata.push(captured);
          await route.fulfill({ response, body });
          captured.delivered = true;
        } catch {
          // Never report the sensitive creation capability or raw packet/error.
          failures.push("Actual metadata packet validation or forwarding failed");
          try {
            await route.abort();
          } catch {
            failures.push("Metadata request could not be aborted after failure");
          }
        }
        return;
      }
      if (/^\/api\/import-jobs\/[a-f0-9]{64}(?:\/(?:pages|explanations))?$/.test(url.pathname)) {
        await route.continue();
        return;
      }
      failures.push(`Unexpected API ${url.pathname}`);
      await route.abort();
    });
    const tab = await context.newPage();
    tab.setDefaultTimeout(15000);
    tab.on("request", (request) => {
      const url = new URL(request.url());
      if (
        url.origin === origin &&
        request.method() === "GET" &&
        /^\/api\/import-jobs\/[a-f0-9]{64}\/(?:pages|explanations)$/.test(url.pathname)
      ) {
        assert.ok(documentId, "An explicit account open binds this document before job reads");
        const path = url.pathname + url.search;
        const base = `${documentId}:${path}`;
        const ordinal = (readOrdinals.get(base) ?? 0) + 1;
        readOrdinals.set(base, ordinal);
        keys.set(request, { document: documentId, path, ordinal, key: `${base}:${ordinal}` });
        pendingJobReads.set(request, phase);
      }
    });
    tab.on("pageerror", (error) => failures.push(error.message.slice(0, 160)));
    tab.on("console", (message) => {
      if (message.type() === "error") failures.push(message.text().slice(0, 160));
    });
    tab.on("requestfailed", (request) => {
      const read = keys.get(request);
      const startedPhase = pendingJobReads.get(request);
      if (read && startedPhase !== undefined) {
        completedJobReads.push({
          ...read,
          phase: startedPhase,
          status: responseStatuses.get(request) ?? 0,
          error: request.failure()?.errorText ?? "Unknown request failure",
        });
        pendingJobReads.delete(request);
      }
      const metadataId = metadataRequests.get(request);
      transportNotifications.push({
        method: request.method(),
        path: new URL(request.url()).pathname,
        reason: request.failure()?.errorText ?? "unknown",
        ...(read ? { readKey: read.key } : {}),
        ...(metadataId === undefined ? {} : { metadataId }),
      });
    });
    tab.on("response", (response) => {
      const url = new URL(response.url());
      if (url.pathname.startsWith("/api/import-jobs"))
        statuses.push({ path: url.pathname + url.search, status: response.status() });
      const request = response.request();
      const startedPhase = pendingJobReads.get(request);
      const read = keys.get(request);
      if (startedPhase === undefined || !read) return;
      responseStatuses.set(request, response.status());
      const recordCompletion = (error: string | null) => {
        if (!pendingJobReads.has(request)) return;
        completedJobReads.push({
          ...read,
          path: url.pathname + url.search,
          phase: startedPhase,
          status: response.status(),
          error,
        });
        pendingJobReads.delete(request);
      };
      void response.finished().then(
        (error) => recordCompletion(error?.message ?? null),
        () => recordCompletion("Response completion observation failed"),
      );
    });
    const finishJobReads = async (before: string) => {
      // Existing rows/local Details can render before these actual response bodies finish.
      // Navigation here means a completed read, not an intentional cancellation test.
      let bodies: z.infer<typeof jobBodiesSchema> | undefined;
      await eventually(async () => {
        assert.equal(await tab.getByTestId("safe-activity").getAttribute("aria-busy"), "false");
        assert.equal(pendingJobReads.size, 0, before);
        const observed = jobBodiesSchema.parse(
          await tab.evaluate(() => Reflect.get(window, "__jobBodies")),
        );
        assert.equal(observed.document, documentId);
        assert.equal(observed.overflow, false);
        const currentReads = completedJobReads.filter((read) => read.document === documentId);
        assert.equal(observed.reads.length, currentReads.length);
        for (const read of currentReads) {
          const matches = observed.reads.filter(
            (body) => body.path === read.path && body.ordinal === read.ordinal,
          );
          assert.equal(matches.length, 1);
          const body = matches[0];
          assert.ok(
            body && body.status === 200 && body.consumed && !body.aborted && !body.rejected,
          );
        }
        bodies = observed;
      }, 15000);
      assert.ok(handle && bodies);
      for (const read of completedJobReads) {
        if (read.error === null || qualifiedBodyNotifications.has(read.key)) continue;
        assert.equal(read.document, bodies.document);
        assert.equal(read.status, 200);
        assert.equal(read.error, "net::ERR_ABORTED");
        const url = new URL(read.path, origin);
        assert.ok(
          url.pathname === `/api/import-jobs/${handle.jobId}/pages` ||
            url.pathname === `/api/import-jobs/${handle.jobId}/explanations`,
        );
        assert.deepEqual(
          [...url.searchParams.entries()].sort(),
          url.pathname.endsWith("/pages")
            ? [
                ["kind", url.searchParams.get("kind")],
                ["offset", "0"],
              ]
            : [["hash", expected.safeTxHash]],
        );
        if (url.pathname.endsWith("/pages"))
          assert.ok(["pending", "history"].includes(url.searchParams.get("kind") ?? ""));
        const matches: z.infer<typeof jobBodiesSchema>["reads"] = bodies.reads.filter(
          (body) => body.path === read.path && body.ordinal === read.ordinal,
        );
        assert.equal(matches.length, 1);
        const body = matches[0];
        assert.ok(body && body.status === 200 && body.consumed && !body.aborted && !body.rejected);
        qualifiedBodyNotifications.add(read.key);
      }
      assert.ok(
        completedJobReads.every(
          (read) =>
            read.status === 200 &&
            (read.error === null || qualifiedBodyNotifications.has(read.key)),
        ),
      );
      readBarriers.push({ phase: before, completedReads: completedJobReads.length });
    };
    const accountPath = `/safes/31337/${selected}`;
    const accountReady = async () => {
      await tab.getByTestId("safe-nonce").waitFor();
      assert.equal(await tab.getByTestId("safe-nonce").innerText(), "0");
      await openActivityCategory(tab);
      assert.equal(tab.url(), `${origin}${accountPath}/transactions/queue`);
      await eventually(async () =>
        assert.equal(
          await tab
            .getByTestId("account-overview")
            .locator(".safe-context-chain")
            .getByText("Local", { exact: true })
            .innerText(),
          "Local",
        ),
      );
    };
    const open = async () => {
      assert.equal(tab.url(), `${origin}/`);
      await tab.getByTestId("saved-safe-card").filter({ hasText: "Job treasury" }).click();
      await accountReady();
    };
    await tab.goto(origin);
    await tab.getByTestId("home-view").waitFor();
    assert.equal(
      ledger.filter((call) => call.method === "POST" && call.path === "/api/import-jobs").length,
      0,
    );
    await open();
    await eventually(async () =>
      assert.equal(await tab.getByTestId("safe-activity-row").count(), 4),
    );
    await eventually(async () =>
      assert.equal(await tab.getByTestId("safe-activity").getAttribute("aria-busy"), "false"),
    );
    const sourceCount = () => sourceLedger.filter((item) => item.safe === selected).length;
    assert.equal(sourceCount(), 2);
    const posts = () =>
      ledger.filter((call) => call.method === "POST" && call.path === "/api/import-jobs").length;
    assert.equal(posts(), 1);
    const importedRow = tab.locator(
      `[data-testid="safe-activity-row"][data-proposal-hash="${expected.safeTxHash}"]`,
    );
    await importedRow.getByTestId("toggle-activity-details").click();
    assert.equal(tab.url(), `${origin}${accountPath}/transactions/queue`);
    assert.equal(await tab.getByTestId("safe-activity-row").count(), 4);
    const details = importedRow.getByTestId("activity-calldata-details");
    const transactionData = details.getByTestId("activity-transaction-data");
    assert.equal(await transactionData.getAttribute("open"), null);
    assert.equal(await details.getByTestId("review-data").isVisible(), false);
    await transactionData.locator(":scope > summary").click();
    await details.getByTestId("review-data").waitFor();
    await details.getByTestId("transaction-explanation").waitFor();
    const detailsScreenshot = reportPath + ".browser-details-390.png";
    await tab.screenshot({ path: detailsScreenshot, fullPage: true });
    const exact: Record<string, string> = {};
    const fieldValues = await Promise.all(
      Object.entries(expected.transaction).map(async ([field, value]) => {
        const actual =
          field === "data"
            ? await details.getByTestId("review-data").inputValue()
            : await details.getByTestId(`review-${field}`).innerText();
        assert.equal(actual, field === "operation" ? "0 · CALL" : value);
        return { field, value: actual };
      }),
    );
    for (const item of fieldValues) exact[item.field] = item.value;

    assert.equal(
      await details.getByTestId("activity-details-hash").innerText(),
      expected.safeTxHash,
    );
    await eventually(async () =>
      assert.ok(
        statuses.some(
          (entry) =>
            entry.path.endsWith(`/explanations?hash=${expected.safeTxHash}`) &&
            entry.status === 200,
        ),
      ),
    );
    const handlesText = await tab.evaluate(() =>
      sessionStorage.getItem("safu.import-job-handles.v1"),
    );
    assert.ok(handlesText);
    const handles = z
      .strictObject({
        schemaVersion: z.literal("safu.import-job-handles.v1"),
        jobs: z.array(importJobHandleSchema).max(32),
      })
      .parse(JSON.parse(handlesText));
    const handle = handles.jobs.find((item) => item.scope.safe === selected);
    assert.ok(handle);
    assert.ok(
      capturedHandle && JSON.stringify(capturedHandle) === JSON.stringify(handle),
      "The browser persisted exactly the real forwarded job handle",
    );
    const readServerExplanation = async () => {
      const response = await fetch(
        `${origin}/api/import-jobs/${handle.jobId}/explanations?hash=${expected.safeTxHash}`,
        { headers: { Authorization: `Bearer ${handle.capability}` } },
      );
      assert.equal(response.status, 200);
      const packet = importJobExplanationResponseSchema.parse(await response.json());
      assert.equal(packet.status, "available");
      assert.deepEqual(packet.explanation, decodeProposal(expected));
    };
    await readServerExplanation();
    await finishJobReads("before Home");
    phase = "Home and saved Safe reopen";
    const homes = tab.locator("button.mobile-home");
    await homes.click();
    await tab.getByTestId("home-view").waitFor();
    await open();
    assert.equal(await tab.getByTestId("safe-activity-row").count(), 4);
    assert.equal(posts(), 1);
    assert.equal(sourceCount(), 2);
    await finishJobReads("before reload");
    phase = "reload and second details";
    const queueReloadUrl = tab.url();
    await tab.reload();
    assert.equal(tab.url(), queueReloadUrl, "Reload preserves the exact account queue URL");
    await accountReady();
    assert.equal(await tab.getByTestId("safe-activity-row").count(), 4);
    await tab
      .locator(`[data-testid="safe-activity-row"][data-proposal-hash="${expected.safeTxHash}"]`)
      .getByTestId("toggle-activity-details")
      .click();
    await eventually(async () =>
      assert.equal(
        ledger.filter((entry) => entry.path.includes(`/explanations?hash=${expected.safeTxHash}`))
          .length,
        2,
      ),
    );
    await tab
      .getByTestId("activity-calldata-details")
      .getByTestId("transaction-explanation")
      .waitFor();
    assert.equal(tab.url(), `${origin}${accountPath}/transactions/queue`);
    await importedRow.locator("a.safe-activity-nonce").click();
    assert.equal(tab.url(), `${origin}${accountPath}/transactions/${expected.safeTxHash}`);
    await tab.getByTestId("activity-calldata-details").waitFor();
    await readServerExplanation();
    await finishJobReads("before Clear");
    phase = "explicit Clear";
    assert.equal(posts(), 1);
    assert.equal(sourceCount(), 2);
    await openActivityStorage(tab);
    await tab.getByTestId("clear-safe-activity").click();
    await eventually(async () => {
      assert.equal(await tab.getByTestId("safe-activity-row").count(), 0);
      assert.equal(
        ledger.filter(
          (entry) => entry.method === "DELETE" && entry.path === `/api/import-jobs/${handle.jobId}`,
        ).length,
        1,
      );
    });
    const storeText = await tab.evaluate(() => localStorage.getItem("safu.safe-activity.v1"));
    assert.ok(storeText);
    const store = parseActivityFixtureStore(storeText);
    assert.equal(store.schemaVersion, "safu.safe-activity.v7");
    assert.equal(store.entries.length, 0);
    assert.equal(
      store.scopes.find((entry) => entry.chainId === 31337 && entry.safe === selected)?.automatic,
      false,
    );
    await eventually(async () => {
      const tombstone = await page(handle, "pending");
      assert.equal(tombstone.state, "cancelled");
      assert.equal(tombstone.page, undefined);
    });
    const removedExplanation = await fetch(
      `${origin}/api/import-jobs/${handle.jobId}/explanations?hash=${expected.safeTxHash}`,
      { headers: { Authorization: `Bearer ${handle.capability}` } },
    );
    const removed = importJobExplanationResponseSchema.parse(await removedExplanation.json());
    assert.equal(removed.status, "unavailable");
    assert.equal(removed.explanation, undefined);
    await delay(1200);
    assert.equal(posts(), 1);
    assert.equal(sourceCount(), 2);
    const clearedDetailReloadUrl = tab.url();
    assert.equal(
      clearedDetailReloadUrl,
      `${origin}${accountPath}/transactions/${expected.safeTxHash}`,
    );
    await tab.reload();
    assert.equal(tab.url(), clearedDetailReloadUrl, "Reload after Clear preserves the detail URL");
    await tab.getByTestId("transaction-unavailable").waitFor();
    assert.ok(
      (await tab.getByTestId("transaction-unavailable").innerText()).includes(expected.safeTxHash),
    );
    await accountReady();
    await delay(800);
    assert.equal(await tab.getByTestId("safe-activity-row").count(), 0);
    assert.equal(posts(), 1);
    assert.equal(sourceCount(), 2);
    assert.equal(
      ledger.some((entry) => entry.path.startsWith("/api/safe-import")),
      false,
    );
    const wallets = z
      .array(z.string())
      .parse(await tab.evaluate(() => Reflect.get(window, "__jobFixtureWalletCalls")));
    assert.deepEqual(wallets, []);
    assert.deepEqual(walletCalls, []);
    // Chromium153 also emits ERR_ABORTED for a successful native fetch of an empty204
    // in an isolated NodeHTTP probe without interception or body cancellation. Keep
    // this exact notification visible. Only separately witnessed consumed GETs may also qualify.
    const noContentNotifications = transportNotifications.filter(
      (event) =>
        event.method === "DELETE" &&
        event.path === `/api/import-jobs/${handle.jobId}` &&
        event.reason === "net::ERR_ABORTED" &&
        statuses.some((entry) => entry.path === event.path && entry.status === 204),
    );
    const completedBodyNotifications = transportNotifications.filter(
      (event) =>
        event.method === "GET" &&
        event.reason === "net::ERR_ABORTED" &&
        event.readKey !== undefined &&
        qualifiedBodyNotifications.has(event.readKey),
    );
    assert.equal(completedBodyNotifications.length, qualifiedBodyNotifications.size);
    const metadataNotifications = transportNotifications.filter((event) => {
      if (event.reason !== "net::ERR_ABORTED" || event.metadataId === undefined) return false;
      const captured = forwardedMetadata[event.metadataId];
      return (
        captured?.delivered === true &&
        event.method === captured.method &&
        event.path === captured.path &&
        ((event.method === "GET" && event.path === "/api/chains" && captured.status === 200) ||
          (event.method === "POST" && event.path === "/api/import-jobs" && captured.status === 201))
      );
    });
    assert.equal(
      new Set(metadataNotifications.map((event) => event.metadataId)).size,
      metadataNotifications.length,
    );
    assert.ok(forwardedMetadata.every((packet) => packet.delivered));
    assert.equal(forwardedMetadata.filter((packet) => packet.method === "POST").length, 1);
    assert.equal(
      forwardedMetadata.length,
      ledger.filter((entry) => entry.path === "/api/chains" || entry.path === "/api/import-jobs")
        .length,
    );
    for (const event of transportNotifications)
      if (
        !noContentNotifications.includes(event) &&
        !completedBodyNotifications.includes(event) &&
        !metadataNotifications.includes(event)
      )
        failures.push(`Failed ${event.method} ${event.path}: ${event.reason}`);
    assert.ok(noContentNotifications.length <= 1);
    assert.deepEqual(failures, []);
    assert.equal(await tab.evaluate(() => document.documentElement.scrollWidth), 390);
    const screenshot = reportPath + ".browser-390.png";
    await tab.screenshot({ path: screenshot, fullPage: true });
    const html = await readFile(join(appDist, "index.html"), "utf8");
    const entry = /src="([^"]+\.js)"/.exec(html)?.[1];
    assert.ok(entry);
    const asset = await readFile(join(appDist, entry));
    return {
      engine: browser.version(),
      appProducerHead: execFileSync(
        "git",
        ["-C", resolve(appDist, "../../.."), "rev-parse", "HEAD"],
        { encoding: "utf8" },
      ).trim(),
      appEntry: entry,
      appEntrySha256: createHash("sha256").update(asset).digest("hex"),
      sourceReads: sourceCount(),
      jobCreates: posts(),
      explanationReads: 2,
      clearCancels: 1,
      rowsBeforeClear: 4,
      rowsAfterClear: 0,
      automaticAfterClear: false,
      routeRestoration: {
        queueReloadUrl,
        clearedDetailReloadUrl,
        clearedDetailUnavailable: true,
      },
      exactFields: exact,
      safeTxHash: expected.safeTxHash,
      ledger,
      statuses,
      completedJobReads,
      readBarriers,
      noContentNotifications,
      completedBodyNotifications,
      metadataNotifications,
      forwardedMetadata,
      mockedAccountReads: mocked,
      walletCalls,
      failures,
      screenshot,
      detailsScreenshot,
      qualification:
        "Actual built App + actual Worker/SQLite/alarms/source bridge; only Safe snapshot, native balance and empty token suggestion account reads mocked. No RPC, wallet permission, signature, simulation or transaction.",
    };
  } catch (error) {
    await writeFile(
      reportPath + ".browser-failure.json",
      JSON.stringify(
        {
          error: String(error),
          ledger,
          statuses,
          completedJobReads,
          browserReadEvents: await browser
            .contexts()[0]
            ?.pages()[0]
            ?.evaluate(() => Reflect.get(window, "__jobBodies")),
          transportNotifications,
          forwardedMetadata,
          pendingJobReads: [...pendingJobReads].map(([request, startedPhase]) => ({
            path: new URL(request.url()).pathname,
            phase: startedPhase,
          })),
          readBarriers,
          failures,
          mockedAccountReads: mocked,
          walletCalls,
        },
        null,
        2,
      ),
    );
    throw error;
  } finally {
    await browser.close();
  }
}

try {
  bridge.listen(0, "127.0.0.1");
  await once(bridge, "listening");
  bridgeStarted = true;
  const address = bridge.address();
  assert.ok(address && typeof address !== "string");
  bridgeOrigin = `http://127.0.0.1:${address.port}`;
  origin = `http://127.0.0.1:${await freePort()}`;
  await start();
  const catalog = await fetch(`${origin}/api/chains`);
  assert.equal(catalog.status, 200);
  await catalog.arrayBuffer();
  assert.equal(catalog.headers.get("X-Safu-Background-Imports"), "1");
  const direct = await fetch(
    `${origin}/api/safe-import?chainId=31337&safe=${safeFor(1)}&kind=pending&offset=0`,
  );
  assert.equal(direct.status, 404);
  await direct.arrayBuffer();
  assert.equal(sourceLedger.length, 0);
  const handle = await create(1);
  const last = await complete(handle, "history", 18);
  assert.equal(last.state, "complete");
  assert.equal(last.page?.rows.length, 2);
  assert.equal(last.page?.nextOffset, null);
  const fullLedger = sourceLedger.filter((item) => item.safe === safeFor(1));
  assert.equal(fullLedger.length, 20);
  for (const kind of ["pending", "history"])
    assert.deepEqual(
      fullLedger.filter((item) => item.kind === kind).map((item) => item.offset),
      Array.from({ length: 10 }, (_, i) => i * 2),
    );
  const first = await page(handle, "pending");
  const firstProposal = proposal(safeFor(1), 0);
  assert.deepEqual(first.page?.rows[0]?.proposal, firstProposal);
  const parsedResponse = await fetch(
    `${origin}/api/import-jobs/${handle.jobId}/explanations?hash=${firstProposal.safeTxHash}`,
    { headers: { Authorization: `Bearer ${handle.capability}` } },
  );
  const parsed = importJobExplanationResponseSchema.parse(await parsedResponse.json());
  assert.equal(parsed.status, "available");
  assert.deepEqual(parsed.explanation, decodeProposal(firstProposal));
  const refreshed = await create(1, "visible-pending-refresh");
  assert.notEqual(refreshed.jobId, handle.jobId);
  const refreshPage = await complete(refreshed, "pending");
  assert.equal(refreshPage.state, "complete");
  assert.equal(
    refreshPage.page?.hasMore,
    true,
    "The single-page job deliberately leaves continuation unrequested",
  );
  assert.deepEqual(refreshPage.page?.rows[0]?.proposal, firstProposal);
  const refreshLedger = sourceLedger
    .filter((item) => item.safe === safeFor(1))
    .slice(fullLedger.length);
  assert.equal(refreshLedger.length, 1);
  assert.equal(refreshLedger[0]?.kind, "pending");
  assert.equal(refreshLedger[0]?.offset, 0);
  const deleteRefresh = await fetch(`${origin}/api/import-jobs/${refreshed.jobId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${refreshed.capability}` },
  });
  assert.equal(deleteRefresh.status, 204);
  const cancelledRefresh = await page(refreshed, "pending");
  assert.equal(cancelledRefresh.state, "cancelled");
  assert.equal(cancelledRefresh.page, undefined);
  assert.deepEqual(
    await page(handle, "pending"),
    first,
    "Deleting ephemeral refresh preserves the normal immutable job",
  );
  const pendingWindowSourceStart = sourceLedger.length;
  const pendingWindow = await create(1, "visible-pending-refresh", undefined, {
    nonceFloor: "0",
    pendingPageLimit: 2,
  });
  assert.notEqual(pendingWindow.jobId, handle.jobId);
  assert.notEqual(pendingWindow.jobId, refreshed.jobId);
  assert.deepEqual(pendingWindow.scope, handle.scope);
  const pendingWindowExpiry = Date.parse(pendingWindow.expiresAt) - Date.now();
  assert.ok(pendingWindowExpiry > 0 && pendingWindowExpiry <= IMPORT_JOB_LIMITS.ttlMs + 5000);
  let pendingWindowPolls = 0;
  const pendingWindowFinal = await eventually(async () => {
    assert.ok(
      pendingWindowPolls < 30,
      "The new same-job window shares a bounded metadata poll budget",
    );
    pendingWindowPolls++;
    const captured = await page(pendingWindow, "pending", 2);
    assert.equal(captured.state, "complete");
    assert.ok(captured.page);
    return captured;
  });
  const pendingWindowHead = await page(pendingWindow, "pending");
  assert.ok(pendingWindowHead.page && pendingWindowFinal.page);
  for (const captured of [pendingWindowHead, pendingWindowFinal]) {
    assert.equal(captured.state, "complete");
    assert.equal(captured.expiresAt, pendingWindow.expiresAt);
    assert.equal(captured.pendingPageLimit, 2);
    assert.equal(captured.discovery, undefined);
    assert.ok(captured.page);
    assert.equal(captured.page.kind, "pending");
    assert.equal(captured.page.nonceFloor, "0");
    assert.equal(captured.page.hasMore, true);
    assert.equal(captured.page.nextOffset, captured.page.offset + 2);
    assert.deepEqual(
      captured.page.rows.map((record) => record.proposal),
      [proposal(safeFor(1), captured.page.offset), proposal(safeFor(1), captured.page.offset + 1)],
    );
  }
  assert.equal(pendingWindowHead.page.offset, 0);
  assert.equal(pendingWindowFinal.page.offset, 2);
  const pendingWindowOutcome = pendingRefreshStop(
    [pendingWindowHead.page, pendingWindowFinal.page],
    2,
    Date.now(),
  );
  assert.equal(pendingWindowOutcome, "loaded_range");
  const pendingWindowSource = sourceLedger.slice(pendingWindowSourceStart);
  assert.deepEqual(
    pendingWindowSource.map(({ safe, kind, offset, nonceFloor, executed }) => ({
      safe,
      kind,
      offset,
      nonceFloor,
      executed,
    })),
    [0, 2].map((offset) => ({
      safe: safeFor(1),
      kind: "pending",
      offset,
      nonceFloor: "0",
      executed: "false",
    })),
    "Only the same-job filtered prefix is captured; no History or offset four request",
  );
  const deletedPendingWindow = await fetch(`${origin}/api/import-jobs/${pendingWindow.jobId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${pendingWindow.capability}` },
  });
  assert.equal(deletedPendingWindow.status, 204);
  const cancelledPendingWindow = await page(pendingWindow, "pending");
  assert.equal(cancelledPendingWindow.state, "cancelled");
  assert.equal(cancelledPendingWindow.page, undefined);
  assert.deepEqual(
    await page(handle, "pending"),
    first,
    "Deleting the filtered window leaves the ordinary capture unchanged",
  );
  const historyDiscoveryProof: {
    safe: string;
    offsets: number[];
    outcome: string;
    deleted: boolean;
  }[] = [];
  await ([20, 21] as const).reduce<Promise<void>>(async (previous, id) => {
    await previous;
    const selected = safeFor(id);
    const offsets = id === 20 ? [0, 2] : [0];
    const anchor = proposal(selected, id === 20 ? 102 : 100).safeTxHash;
    const discovery = await create(id, "visible-history-discovery", [anchor]);
    assert.deepEqual(discovery.scope, { chainId: 31337, safe: selected });
    const expiry = Date.parse(discovery.expiresAt) - Date.now();
    assert.ok(expiry > 0 && expiry <= IMPORT_JOB_LIMITS.ttlMs + 5000);
    const refusedCapability = "00000000-0000-4000-8000-000000000000";
    assert.notEqual(refusedCapability, discovery.capability);
    const refused = await fetch(
      `${origin}/api/import-jobs/${discovery.jobId}/pages?kind=history&offset=0`,
      {
        headers: { Authorization: `Bearer ${refusedCapability}` },
      },
    );
    assert.equal(refused.status, 404);
    await refused.arrayBuffer();
    const final = await eventually(async () => {
      const captured = await page(discovery, "history", id === 20 ? 2 : 0);
      assert.equal(captured.state, "complete");
      return captured;
    });
    assert.equal(final.expiresAt, discovery.expiresAt);
    assert.ok(final.discovery === "checkpoint_overlap");
    await offsets.reduce<Promise<void>>(async (prior, offset) => {
      await prior;
      const captured = await page(discovery, "history", offset);
      assert.equal(captured.state, "complete");
      assert.equal(captured.discovery, "checkpoint_overlap");
      assert.equal(captured.expiresAt, discovery.expiresAt);
      assert.equal(captured.page?.kind, "history");
      assert.equal(captured.page?.offset, offset);
      assert.equal(
        captured.page?.hasMore,
        true,
        "Overlap stops before genuine upstream continuation",
      );
      assert.deepEqual(
        captured.page?.rows.map((item) => item.proposal),
        [proposal(selected, 100 + offset), proposal(selected, 101 + offset)],
      );
    }, Promise.resolve());
    assert.deepEqual(
      sourceLedger
        .filter((item) => item.safe === selected)
        .map(({ kind, offset }) => ({ kind, offset })),
      offsets.map((offset) => ({ kind: "history", offset })),
    );
    const removed = await fetch(`${origin}/api/import-jobs/${discovery.jobId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${discovery.capability}` },
    });
    assert.equal(removed.status, 204);
    const cancelled = await page(discovery, "history");
    assert.equal(cancelled.state, "cancelled");
    assert.equal(cancelled.page, undefined);
    assert.deepEqual(
      await page(handle, "pending"),
      first,
      "History discovery/delete leaves ordinary capture unchanged",
    );
    assert.equal(
      (await page(refreshed, "pending")).state,
      "cancelled",
      "History discovery does not revive the deleted pending refresh",
    );
    historyDiscoveryProof.push({
      safe: selected,
      offsets,
      outcome: final.discovery,
      deleted: true,
    });
  }, Promise.resolve());
  const parallel: ImportJobHandle[] = [];
  async function addParallel(id: number): Promise<void> {
    if (id > 5) return;
    parallel.push(await create(id));
    return addParallel(id + 1);
  }
  await addParallel(2);
  await Promise.all(parallel.map((item) => complete(item, "history")));
  const restarted = await create(6);
  await eventually(async () => assert.ok(held.has(safeFor(6))));
  await stop();
  held.get(safeFor(6))?.();
  await start();
  await complete(restarted, "history");
  const resumed = await page(restarted, "pending");
  assert.equal(resumed.page?.rows.length, 2);
  const cancelled = await create(7);
  await eventually(async () => assert.ok(held.has(safeFor(7))));
  const cancelledResponse = await fetch(`${origin}/api/import-jobs/${cancelled.jobId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${cancelled.capability}` },
  });
  assert.equal(cancelledResponse.status, 204);
  held.get(safeFor(7))?.();
  await delay(800);
  const cancelledPage = await page(cancelled, "pending");
  assert.equal(cancelledPage.state, "cancelled");
  assert.equal(cancelledPage.page, undefined);
  const failed = await create(8);
  const failure = await complete(failed, "pending");
  assert.equal(failure.page?.status, "rate_limited");
  assert.equal(failure.state, "stopped");
  await delay(1100);
  assert.equal(sourceLedger.filter((item) => item.safe === safeFor(8)).length, 1);
  const large = await create(9);
  const largePage = await complete(large, "pending");
  assert.equal(largePage.page?.rows.length, 2);
  assert.deepEqual(
    largePage.page?.rows.map((item) => item.approvalCandidates.length),
    [256, 256],
  );
  assert.deepEqual(
    largePage.page?.rows.map((item) => item.proposal),
    largeProposals,
  );
  const largeExplanationResponse = await fetch(
    `${origin}/api/import-jobs/${large.jobId}/explanations?hash=${largeProposals[0]?.safeTxHash}`,
    { headers: { Authorization: `Bearer ${large.capability}` } },
  );
  const largeExplanation = importJobExplanationResponseSchema.parse(
    await largeExplanationResponse.json(),
  );
  assert.equal(largeExplanation.status, "available");
  assert.deepEqual(largeExplanation.explanation, decodeProposal(largeProposals[0]));
  const finalLarge = await eventually(async () => {
    const result = await page(large, "pending");
    assert.equal(result.state, "stopped");
    return result;
  });
  assert.equal(finalLarge.reason, "storage_limit");
  assert.equal(sourceLedger.filter((item) => item.safe === largeSafe).length, 1);
  const releasedLarge = await fetch(`${origin}/api/import-jobs/${large.jobId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${large.capability}` },
  });
  assert.equal(releasedLarge.status, 204);
  const purged = await page(large, "pending");
  assert.equal(purged.state, "cancelled");
  assert.equal(purged.page, undefined);
  const browserProof = await browserConsumer();
  const leaseIds = Array.from({ length: 33 }, (_, i) =>
    createHash("sha256").update(`local-lease-${i}`).digest("hex"),
  );
  async function coordinate(action: "register" | "source" | "release", id: string) {
    const response = await fetch(`${origin}/fixture/admission`, {
      method: "POST",
      body: JSON.stringify({ action, id, expires: Date.now() + 600000 }),
    });
    assert.equal(response.status, 200);
    return z
      .strictObject({ allowed: z.boolean(), startAt: z.number() })
      .parse(await response.json());
  }
  async function register(index: number): Promise<void> {
    if (index >= leaseIds.length) return;
    const id = leaseIds[index];
    assert.ok(id);
    assert.equal((await coordinate("register", id)).allowed, index < 32);
    return register(index + 1);
  }
  await register(0);
  // Let preceding real source starts leave the rolling window before measuring exact grants.
  await delay(1100);
  const firstLease = leaseIds[0];
  assert.ok(firstLease);
  const permits = await Promise.all([
    coordinate("source", firstLease),
    coordinate("source", firstLease),
    coordinate("source", firstLease),
  ]);
  assert.equal(permits.filter((permit) => permit.startAt <= Date.now()).length, 2);
  async function release(index: number): Promise<void> {
    const id = leaseIds[index];
    if (!id) return;
    await coordinate("release", id);
    return release(index + 1);
  }
  await release(0);
  await stop();
  clockOffset = 600001;
  await start();
  const expired = await fetch(
    `${origin}/api/import-jobs/${handle.jobId}/pages?kind=pending&offset=0`,
    { headers: { Authorization: `Bearer ${handle.capability}` } },
  );
  assert.ok([404, 410].includes(expired.status));
  assert.deepEqual(errors, []);
  const localCpu: { label: string; wallMs: number; processCpuMs: number; outputBytes: number }[] =
    [];
  const digests = new Map<string, string>();
  for (let iteration = 0; iteration < 8; iteration++) {
    for (const label of ["representative", "near-limit"]) {
      const selected = label === "near-limit" ? largeSafe : safeFor(1);
      const rows =
        label === "near-limit" ? largeRows : [row(selected, 0, false), row(selected, 1, false)];
      const startCpu = process.cpuUsage();
      const started = performance.now();
      const normalized = normalizeSafeImportPage(
        { count: 2, next: null, results: rows },
        { chainId: 31337, safe: selected, kind: "pending", offset: 0 },
        "2026-10-16T12:00:00.000Z",
      );
      const explained = normalized.rows.map((item) =>
        parseDecodingEvidence(decodeProposal(item.proposal)),
      );
      const encoded = JSON.stringify({ normalized, explained });
      const cpu = process.cpuUsage(startCpu);
      const wallMs = performance.now() - started;
      const digest = createHash("sha256").update(encoded).digest("hex");
      if (digests.has(label)) assert.equal(digest, digests.get(label));
      else digests.set(label, digest);
      if (iteration >= 2)
        localCpu.push({
          label,
          wallMs,
          processCpuMs: (cpu.user + cpu.system) / 1000,
          outputBytes: Buffer.byteLength(encoded),
        });
    }
  }
  const source = await readFile(resolve("apps/service/src/import-job.ts"));
  const proof = {
    browser: browserProof,
    head: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    localNodeSamplesAfterTwoWarmups: localCpu,
    sourceSha256: createHash("sha256").update(source).digest("hex"),
    node: process.version,
    actual: "local workerd SQLite/alarm/default public job routes; only fixed Safe source injected",
    fullPages: 20,
    rows: 40,
    explanationVersion: parsed.explanation?.decoderVersion,
    parallelJobs: 4,
    coordinatorLeaseLimit: 32,
    coordinatorImmediateGrants: 2,
    restartPreserves: true,
    cancelDropsLate: true,
    sourceFailureReads: 1,
    historyDiscovery: historyDiscoveryProof,
    visibleRefresh: {
      sourceReads: refreshLedger.length,
      pendingOffset: 0,
      noContinuation: true,
      cancelledPayloadAbsent: true,
      normalJobUnchanged: true,
    },
    visiblePendingWindow: {
      requestedNonceFloor: "0",
      requestedPageLimit: 2,
      sourceReads: pendingWindowSource.length,
      sourceOffsets: pendingWindowSource.map(({ offset }) => offset),
      metadataPolls: pendingWindowPolls,
      additionalHttpRequests: pendingWindowPolls + 5,
      outcome: pendingWindowOutcome,
      cancelledPayloadAbsent: true,
      normalJobUnchanged: true,
    },
    largePageBytes: Buffer.byteLength(JSON.stringify(largePage)),
    largeExplanationBytes: Buffer.byteLength(JSON.stringify(largeExplanation)),
    largeGenuineApprovalsPerRow: 256,
    largeCalldataBytesPerRow: 131072,
    expiry:
      "injected +600001ms controller clock after real storage restart; not a ten-minute wall wait",
    ledger: sourceLedger,
    errors,
    qualification:
      "No RPC, wallet, chain transaction, public source, paid deployment, physical device, or edge invocation CPU/heap proof.",
  };
  await mkdir(dirname(reportPath), { recursive: true });
  await writeFile(reportPath, JSON.stringify(proof, null, 2) + "\n");
  console.log(JSON.stringify(proof));
} catch (error) {
  await writeFile(
    reportPath + ".failure.json",
    JSON.stringify({ error: String(error), ledger: sourceLedger, errors, workerOutput }, null, 2),
  );
  throw error;
} finally {
  for (const done of held.values()) done();
  await stop();
  if (bridgeStarted) {
    bridge.closeAllConnections();
    await new Promise<void>((done, fail) =>
      bridge.close((error) => (error ? fail(error) : done())),
    );
  }
  if (!reportPath.startsWith(directory + "/"))
    await rm(directory, { recursive: true, force: true });
}
