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
import { createProposal, decodeProposal } from "@safu/core";
import {
  importJobHandleSchema,
  importJobPageResponseSchema,
  importJobExplanationResponseSchema,
  type ImportJobHandle,
} from "@safu/core/import-job";

import { normalizeSafeImportPage } from "@safu/core/safe-import";
import { parseDecodingEvidence } from "@safu/core/decoding-evidence";
// Actual workerd + SQLite + alarms. ONLY the fixed Safe source fetch is injected.
// No RPC, wallet, chain transaction, production secret, or public source request.
const sourceLedger: { safe: string; kind: string; offset: number; at: number }[] = [];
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
    sourceLedger.push({ safe, kind, offset, at: Date.now() });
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
    const more = safe === safeFor(1) && offset < 18;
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
        count: safe === safeFor(1) ? 20 : 2,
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
async function create(id: number) {
  const response = await fetch(`${origin}/api/import-jobs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chainId: 31337, safe: safeFor(id) }),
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
async function browserConsumer() {
  const selected = safeFor(10);
  const expected = proposal(selected, 0);
  const ledger: { method: string; path: string }[] = [];
  const failures: string[] = [];
  const mocked: string[] = [];
  const walletCalls: string[] = [];
  const statuses: { path: string; status: number }[] = [];
  const transportNotifications: { method: string; path: string; reason: string }[] = [];
  const pendingJobReads = new Map<Request, string>();
  const completedJobReads: { path: string; phase: string; status: number; error: string | null }[] =
    [];
  const readBarriers: { phase: string; completedReads: number; browserReadEvents?: unknown }[] = [];
  const requestIds = new WeakMap<Request, number>();
  const responseSeen = new WeakSet<Request>();
  const responseStatuses = new WeakMap<Request, number>();
  const readEvents: {
    event: string;
    id: number;
    phase: string;
    path: string;
    at: number;
    status?: number;
    reason?: string;
    responseSeen?: boolean;
  }[] = [];
  const traceRequest = (
    request: Request,
    event: string,
    extra: {
      status?: number;
      reason?: string;
      responseSeen?: boolean;
    } = {},
  ) => {
    const id = requestIds.get(request);
    if (id === undefined) return;
    const url = new URL(request.url());
    readEvents.push({
      event,
      id,
      phase,
      path: url.pathname + url.search,
      at: Date.now(),
      ...extra,
    });
  };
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
    // tsx preserves function names with this helper when serializing the diagnostic callback.
    await context.addInitScript("globalThis.__name ??= (target) => target;");
    await context.addInitScript(() => {
      const events: { event: string; id: number; path: string; at: number; reason?: string }[] = [];
      Reflect.set(window, "__jobFetchTrace", events);
      const streams = new WeakMap<
        ReadableStream<unknown>,
        { id: number; path: string; cleanup(): void }
      >();
      const record = (event: string, id: number, path: string, reason?: string) => {
        if (events.length < 200)
          events.push({ event, id, path, at: performance.now(), ...(reason ? { reason } : {}) });
      };
      const nativeFetch = window.fetch;
      let nextId = 0;
      window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
        const inputUrl =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const url = new URL(inputUrl, location.href);
        const promise = nativeFetch.call(window, input, init);
        if (
          url.origin !== location.origin ||
          !/^\/api\/import-jobs\/[a-f0-9]{64}\/(?:pages|explanations)$/.test(url.pathname)
        )
          return promise;
        const id = ++nextId;
        const path = url.pathname + url.search;
        const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
        const aborted = () =>
          record(
            "signal-aborted",
            id,
            path,
            signal?.reason instanceof Error
              ? `${signal.reason.name}: ${signal.reason.message}`.slice(0, 120)
              : "non-Error reason",
          );
        const cleanup = () => signal?.removeEventListener("abort", aborted);
        record("fetch-start", id, path);
        signal?.addEventListener("abort", aborted, { once: true });
        void promise.then(
          (response) => {
            record(`fetch-headers-${response.status}`, id, path);
            if (response.body) streams.set(response.body, { id, path, cleanup });
            else cleanup();
          },
          () => {
            record("fetch-rejected", id, path);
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
          if (observed) {
            record("pipe-start", observed.id, observed.path);
            void promise.then(
              () => {
                record("pipe-fulfilled", observed.id, observed.path);
                observed.cleanup();
              },
              () => {
                record("pipe-rejected", observed.id, observed.path);
                observed.cleanup();
              },
            );
          }
          return promise;
        },
      );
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
      if (
        url.pathname === "/api/chains" ||
        url.pathname === "/api/import-jobs" ||
        /^\/api\/import-jobs\/[a-f0-9]{64}(?:\/(?:pages|explanations))?$/.test(url.pathname)
      ) {
        await route.continue();
        return;
      }
      failures.push(`Unexpected API ${url.pathname}`);
      await route.abort();
    });
    const tab = await context.newPage();
    tab.setDefaultTimeout(15000);
    let requestIdsCounter = 1;
    tab.on("request", (request) => {
      const url = new URL(request.url());
      if (
        url.origin === origin &&
        request.method() === "GET" &&
        /^\/api\/import-jobs\/[a-f0-9]{64}\/(?:pages|explanations)$/.test(url.pathname)
      ) {
        requestIds.set(request, requestIdsCounter++);
        pendingJobReads.set(request, phase);
        traceRequest(request, "request");
      }
    });
    tab.on("requestfinished", (request) => traceRequest(request, "requestfinished"));
    tab.on("pageerror", (error) => failures.push(error.message.slice(0, 160)));
    tab.on("console", (message) => {
      if (message.type() === "error") failures.push(message.text().slice(0, 160));
    });
    tab.on("requestfailed", (request) => {
      traceRequest(request, "requestfailed", {
        reason: request.failure()?.errorText ?? "unknown",
        responseSeen: responseSeen.has(request),
      });
      const startedPhase = pendingJobReads.get(request);
      if (startedPhase !== undefined) {
        // Playwright requestfailed does not settle Response.finished(), even after headers.
        // Account for the terminal failure without accepting it or waiting for page close.
        completedJobReads.push({
          path: new URL(request.url()).pathname + new URL(request.url()).search,
          phase: startedPhase,
          status: responseStatuses.get(request) ?? 0,
          error: request.failure()?.errorText ?? "Request failed without a reason",
        });
        pendingJobReads.delete(request);
      }
      transportNotifications.push({
        method: request.method(),
        path: new URL(request.url()).pathname,
        reason: request.failure()?.errorText ?? "unknown",
      });
    });
    tab.on("response", (response) => {
      const url = new URL(response.url());
      if (url.pathname.startsWith("/api/import-jobs"))
        statuses.push({ path: url.pathname + url.search, status: response.status() });
      const request = response.request();
      const startedPhase = pendingJobReads.get(request);
      if (startedPhase === undefined) return;
      responseSeen.add(request);
      responseStatuses.set(request, response.status());
      traceRequest(request, "response", { status: response.status() });
      const recordCompletion = (error: string | null) => {
        if (!pendingJobReads.has(request)) return;
        completedJobReads.push({
          path: url.pathname + url.search,
          phase: startedPhase,
          status: response.status(),
          error,
        });
        traceRequest(request, "response.finished", { ...(error ? { reason: error } : {}) });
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
      await eventually(async () => {
        assert.equal(await tab.getByTestId("safe-activity").getAttribute("aria-busy"), "false");
        assert.equal(
          pendingJobReads.size,
          0,
          JSON.stringify({
            before,
            pending: [...pendingJobReads.keys()].map((request) => ({
              id: requestIds.get(request),
              url: request.url(),
              responseSeen: responseSeen.has(request),
              failure: request.failure()?.errorText ?? null,
            })),
          }),
        );
      }, 15000);
      assert.ok(
        completedJobReads.every((entry) => entry.status === 200 && entry.error === null),
        JSON.stringify({
          before,
          failedReads: completedJobReads.filter(
            (entry) => entry.status !== 200 || entry.error !== null,
          ),
          readEvents,
        }),
      );
      readBarriers.push({
        phase: before,
        completedReads: completedJobReads.length,
        browserReadEvents: await tab.evaluate(() => Reflect.get(window, "__jobFetchTrace")),
      });
    };
    const open = async () => {
      await tab.getByTestId("saved-safe-card").filter({ hasText: "Job treasury" }).click();
      await tab.getByTestId("safe-nonce").waitFor();
      assert.equal(await tab.getByTestId("safe-nonce").innerText(), "0");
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
    const details = importedRow.getByTestId("activity-calldata-details");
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
    await tab.reload();
    await tab.getByTestId("home-view").waitFor();
    await open();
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
    await readServerExplanation();
    await finishJobReads("before Clear");
    phase = "explicit Clear";
    assert.equal(posts(), 1);
    assert.equal(sourceCount(), 2);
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
    const store = z
      .object({
        pages: z.array(z.unknown()),
        scopes: z.array(
          z.object({ chainId: z.number(), safe: z.string(), automatic: z.boolean() }),
        ),
      })
      .parse(JSON.parse(storeText));
    assert.equal(store.pages.length, 0);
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
    await tab.reload();
    await tab.getByTestId("home-view").waitFor();
    await open();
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
    // this exact notification visible; every other request failure remains fatal.
    const noContentNotifications = transportNotifications.filter(
      (event) =>
        event.method === "DELETE" &&
        event.path === `/api/import-jobs/${handle.jobId}` &&
        event.reason === "net::ERR_ABORTED" &&
        statuses.some((entry) => entry.path === event.path && entry.status === 204),
    );
    for (const event of transportNotifications)
      if (!noContentNotifications.includes(event))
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
      exactFields: exact,
      safeTxHash: expected.safeTxHash,
      ledger,
      statuses,
      completedJobReads,
      readEvents,
      browserReadEvents: await tab.evaluate(() => Reflect.get(window, "__jobFetchTrace")),
      readBarriers,
      noContentNotifications,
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
          readEvents,
          browserReadEvents: await browser
            .contexts()[0]
            ?.pages()[0]
            ?.evaluate(() => Reflect.get(window, "__jobFetchTrace")),
          pendingJobReads: [...pendingJobReads].map(([request, startedPhase]) => ({
            id: requestIds.get(request),
            path: new URL(request.url()).pathname + new URL(request.url()).search,
            phase: startedPhase,
            responseSeen: responseSeen.has(request),
            status: responseStatuses.get(request) ?? null,
            failure: request.failure()?.errorText ?? null,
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
