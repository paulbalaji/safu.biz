import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { ZodError } from "zod";
import {
  nativeBatchWorkerOrigin,
  startNativeBatchProcess,
  stopNativeBatchProcess,
} from "./native-batch-worker-smoke.js";

const readyServer = `
  const server = require('node:http').createServer((_, response) => response.end('owned'));
  server.listen(0, '127.0.0.1', () => process.send(JSON.stringify({
    event: 'DEV_SERVER_READY', ip: '127.0.0.1', port: server.address().port,
  })));
  process.on('SIGTERM', () => server.close(() => process.exit(0)));
`;

test(
  "actual bound IPC port differs from an already owned ephemeral listener",
  { timeout: 10_000 },
  async (t) => {
    const proxy = createServer();
    proxy.listen(0, "127.0.0.1");
    await once(proxy, "listening");
    t.after(() => new Promise<void>((done) => proxy.close(() => done())));
    const occupied = proxy.address();
    assert.ok(occupied && typeof occupied !== "string");
    const worker = startNativeBatchProcess(process.execPath, ["-e", readyServer], {}, true);
    t.after(() => stopNativeBatchProcess(worker));
    const origin = await nativeBatchWorkerOrigin(worker, Date.now() + 1000);
    assert.notEqual(new URL(origin).port, String(occupied.port));
    const response = await fetch(origin, { signal: AbortSignal.timeout(1000), redirect: "error" });
    assert.equal(await response.text(), "owned");
    assert.equal(worker.child.listenerCount("message"), 0);
  },
);

const validReady = { event: "DEV_SERVER_READY", ip: "127.0.0.1", port: 65535 };
for (const [name, value] of Object.entries({
  "malformed JSON": "{",
  "oversized payload": " ".repeat(513),
  "non-string payload": validReady,
  "foreign host": JSON.stringify({ ...validReady, ip: "example.com" }),
  "wildcard host": JSON.stringify({ ...validReady, ip: "0.0.0.0" }),
  "wrong event": JSON.stringify({ ...validReady, event: "OTHER" }),
  "zero port": JSON.stringify({ ...validReady, port: 0 }),
  "string port": JSON.stringify({ ...validReady, port: "65535" }),
  "extra field": JSON.stringify({ ...validReady, extra: true }),
})) {
  test(`readiness refuses ${name}`, { timeout: 10_000 }, async (t) => {
    const worker = startNativeBatchProcess(
      process.execPath,
      ["-e", `process.send(${JSON.stringify(value)}); setInterval(() => {}, 1000);`],
      {},
      true,
    );
    t.after(() => stopNativeBatchProcess(worker));
    await assert.rejects(
      nativeBatchWorkerOrigin(worker, Date.now() + 1000),
      name === "malformed JSON"
        ? SyntaxError
        : name === "oversized payload" || name === "non-string payload"
          ? assert.AssertionError
          : ZodError,
    );
    assert.equal(worker.child.listenerCount("message"), 0);
  });
}

test("readiness bounds silence", { timeout: 10_000 }, async (t) => {
  const silent = startNativeBatchProcess(
    process.execPath,
    ["-e", "setInterval(() => {}, 1000)"],
    {},
    true,
  );
  t.after(() => stopNativeBatchProcess(silent));
  await assert.rejects(nativeBatchWorkerOrigin(silent, Date.now() + 100), /readiness timed out/);
  assert.equal(silent.child.listenerCount("message"), 0);
});

test("readiness rejects an already exited leader", { timeout: 10_000 }, async (t) => {
  const exited = startNativeBatchProcess(process.execPath, ["-e", "process.exit(7)"], {}, true);
  t.after(() => stopNativeBatchProcess(exited));
  await once(exited.child, "exit");
  await assert.rejects(nativeBatchWorkerOrigin(exited, Date.now() + 1000), /exited/);
});

test(
  "cleanup settles a descendant listener after its leader already exited",
  { timeout: 10_000 },
  async (t) => {
    if (process.platform === "win32") return t.skip("POSIX owned process-group qualification");
    const leader = startNativeBatchProcess(
      process.execPath,
      [
        "-e",
        `
      const child = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(readyServer)}], {
        stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      });
      child.once('message', (message) => process.send(message, () => process.exit(0)));
    `,
      ],
      {},
      true,
    );
    t.after(() => stopNativeBatchProcess(leader));
    const exit = once(leader.child, "exit");
    const origin = await nativeBatchWorkerOrigin(leader, Date.now() + 1000);
    await exit;
    const response = await fetch(origin, { signal: AbortSignal.timeout(1000) });
    assert.equal(await response.text(), "owned");
    const pid = leader.child.pid;
    assert.ok(pid);
    process.kill(-pid, 0);
    await stopNativeBatchProcess(leader);
    assert.ok(leader.closed());
    assert.throws(() => process.kill(-pid, 0), { code: "ESRCH" });
  },
);
