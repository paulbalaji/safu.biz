import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit, type Browser } from "playwright";
import { z } from "zod";

// Built recovery UI with a controlled failure-only RPC stream, not chain evidence.
const project = fileURLToPath(new URL("../../..", import.meta.url));
const reportPath = process.env.SAFU_RECOVERY_TRANSPORT_REPORT;
if (!reportPath || !isAbsolute(reportPath) || !relative(project, reportPath).startsWith(`..${sep}`))
  throw new Error("Report path must be absolute and outside the repository");
const output = reportPath;
await mkdir(output, { recursive: true });
const dist = resolve(project, "apps/app/recovery/dist");
const responseLimit = 1024 * 1024;
const producerGoal = 4 * responseLimit;
const chunkBytes = 64 * 1024;
const requestSchema = z
  .object({
    jsonrpc: z.literal("2.0"),
    id: z.number().int(),
    method: z.literal("eth_chainId"),
    params: z.array(z.unknown()).optional(),
  })
  .strict();

type StreamObservation = {
  attemptedBytes: number;
  callbackBytes: number;
  writes: number;
  finished: boolean;
  closedBeforeFinish: boolean;
  elapsedMs: number;
  error?: string;
};
type Attempt = {
  engine: string;
  rpcCalls: number;
  external: string[];
  pageErrors: string[];
  assets: Record<string, { bytes: number; sha256: string }>;
  stream?: StreamObservation;
  failure?: string;
  passed: boolean;
};
const results: Attempt[] = [];
const cleanupErrors: string[] = [];
let current: Attempt | undefined;
let streamDone: Promise<void> | undefined;

async function respond(request: IncomingMessage, response: ServerResponse) {
  const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
  if (pathname === "/rpc") {
    assert(current);
    current.rpcCalls++;
    assert.equal(current.rpcCalls, 1, "No retry or follow-on RPC is allowed");
    assert.equal(request.method, "POST");
    assert.equal(request.headers.cookie, undefined);
    assert.equal(request.headers.referer, undefined);
    let body = "";
    for await (const chunk of request) {
      body += String(chunk);
      assert(Buffer.byteLength(body) <= 512, "RPC fixture request budget");
    }
    const rpc = requestSchema.parse(JSON.parse(body));
    const prefix = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: "0x7a69" }));
    const observation: StreamObservation = {
      attemptedBytes: 0,
      callbackBytes: 0,
      writes: 0,
      finished: false,
      closedBeforeFinish: false,
      elapsedMs: 0,
    };
    current.stream = observation;
    const started = performance.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    streamDone = new Promise<void>((done) => {
      response.once("close", () => {
        clearTimeout(timer);
        observation.closedBeforeFinish = !response.writableFinished;
        observation.elapsedMs = performance.now() - started;
        done();
      });
    });
    response.once("finish", () => {
      observation.finished = true;
    });
    response.on("error", (error) => {
      observation.error = error.message;
    });
    response.writeHead(200, { "content-type": "application/json" });
    function pump() {
      if (response.destroyed) return;
      if (observation.attemptedBytes === producerGoal) {
        response.end();
        return;
      }
      const chunk = Buffer.alloc(chunkBytes, 0x20);
      if (observation.writes === 0) prefix.copy(chunk);
      observation.writes++;
      observation.attemptedBytes += chunk.byteLength;
      response.write(chunk, (error) => {
        if (error) {
          observation.error = error.message;
          return;
        }
        observation.callbackBytes += chunk.byteLength;
        if (!response.destroyed) timer = setTimeout(pump, 80);
      });
    }
    pump();
    return;
  }

  if (request.method !== "GET") return void response.writeHead(405).end();
  const file = resolve(dist, pathname === "/" ? "index.html" : `.${pathname}`);
  const mime: Record<string, string> = {
    ".html": "text/html",
    ".js": "text/javascript",
    ".css": "text/css",
  };
  const contentType = mime[extname(file)];
  if (relative(dist, file).startsWith("..") || !contentType)
    return void response.writeHead(404).end();
  const body = await readFile(file);
  if (current)
    current.assets[pathname] = {
      bytes: body.byteLength,
      sha256: createHash("sha256").update(body).digest("hex"),
    };
  response.writeHead(200, { "content-type": contentType }).end(body);
}

const server = createServer((request, response) => {
  void respond(request, response).catch((error: unknown) => {
    if (current) current.failure = String(error);
    if (!response.headersSent) response.writeHead(500);
    response.end();
  });
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert(address && typeof address !== "string");
const origin = `http://127.0.0.1:${address.port}`;
let activeBrowser: Browser | undefined;
let timedOut = false;
const deadline = setTimeout(() => {
  timedOut = true;
  server.closeAllConnections();
  void activeBrowser?.close().catch((error: unknown) => cleanupErrors.push(String(error)));
}, 60_000);

async function runEngine(engine: typeof chromium | typeof webkit): Promise<void> {
  const engineName = engine === chromium ? "chromium" : "webkit";
  const attempt: Attempt = {
    engine: engineName,
    rpcCalls: 0,
    external: [],
    pageErrors: [],
    assets: {},
    passed: false,
  };
  current = attempt;
  streamDone = undefined;
  results.push(attempt);
  const browser = await engine.launch({ headless: true, timeout: 15_000 });
  activeBrowser = browser;
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.addCookies([{ name: "ambient", value: "fixture-only", url: origin }]);
    await context.route("**/*", async (route) => {
      if (new URL(route.request().url()).origin !== origin) {
        attempt.external.push(route.request().url());
        await route.abort();
      } else await route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on("pageerror", (error) => attempt.pageErrors.push(error.message));
    await page.goto(origin);
    await page.getByRole("button", { name: "Find publications", exact: true }).click();
    await page.getByLabel("Chain ID", { exact: true }).fill("31337");
    await page.getByLabel("Safe address", { exact: true }).fill(`0x${"11".repeat(20)}`);
    await page
      .getByLabel("Proposal publisher address", { exact: true })
      .fill(`0x${"22".repeat(20)}`);
    await page
      .getByLabel("EOA signature publisher address", { exact: true })
      .fill(`0x${"33".repeat(20)}`);
    await page.getByLabel("From block (inclusive)", { exact: true }).fill("1");
    await page.getByLabel("To block (inclusive)", { exact: true }).fill("2");
    await page.getByLabel("Discovery RPC URL", { exact: true }).fill(`${origin}/rpc`);
    assert.equal(attempt.rpcCalls, 0, "Opening and editing must not start reads");
    await page.getByRole("button", { name: "Read proposal range", exact: true }).click();
    await page.getByRole("alert").waitFor();
    assert.match(await page.getByRole("alert").innerText(), /Range refused/);
    assert.match(await page.getByRole("status").innerText(), /A refused range is not an empty/);
    assert.equal(await page.getByRole("heading", { name: "Bounded discovery result" }).count(), 0);
    assert(streamDone);
    await streamDone;
    await page.waitForTimeout(250);
    await page.screenshot({ path: resolve(output, `${engineName}-refusal.png`) });
    const stream = attempt.stream;
    assert(stream);
    assert.equal(stream.finished, false, "Producer must not finish its full body");
    assert.equal(stream.closedBeforeFinish, true, "Refusal must close the transport early");
    assert(stream.attemptedBytes > responseLimit && stream.attemptedBytes < producerGoal);
    assert(stream.elapsedMs < 8000, "Early close must precede the ten-second request timeout");
    assert.equal(attempt.rpcCalls, 1);
    assert.equal(attempt.failure, undefined);
    assert.deepEqual(attempt.external, []);
    assert.deepEqual(attempt.pageErrors, []);
    assert.equal(timedOut, false);
    attempt.passed = true;
    await context.close();
  } catch (error) {
    attempt.failure ??= String(error);
    throw error;
  } finally {
    await browser.close();
    activeBrowser = undefined;
  }
}

try {
  await runEngine(chromium);
  await runEngine(webkit);
} finally {
  clearTimeout(deadline);
  server.closeAllConnections();
  await new Promise<void>((done, reject) =>
    server.close((error) => (error ? reject(error) : done())),
  );
  await writeFile(
    resolve(output, "report.json"),
    JSON.stringify(
      { results, timedOut, cleanupErrors, producerGoal, chunkBytes, responseLimit },
      null,
      2,
    ),
  );
}
assert.deepEqual(cleanupErrors, []);
console.log(JSON.stringify({ passed: true, engines: results.map((entry) => entry.engine) }));
