import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { ZodError } from "zod";
import {
  nativeBatchWorkerOrigin,
  startNativeBatchProcess,
  stopNativeBatchProcess,
} from "./native-batch-worker-smoke.js";
import {
  startLocalCoordinationProcess,
  stopLocalCoordinationProcess,
} from "./local-coordination.js";
import { stopOwnedProcess, trackOwnedProcess, type OwnedProcessHandle } from "./owned-process.js";

const readyServer = `
  const server = require('node:http').createServer((_, response) => response.end('owned'));
  server.listen(0, '127.0.0.1', () => process.send(JSON.stringify({
    event: 'DEV_SERVER_READY', ip: '127.0.0.1', port: server.address().port,
  })));
  process.on('SIGTERM', () => server.close(() => process.exit(0)));
`;

for (const resistant of [false, true]) {
  test(
    `direct child shutdown ${resistant ? "escalates a TERM-resistant child" : "settles graceful exit"}`,
    { timeout: 10_000, skip: process.platform === "win32" },
    async (t) => {
      const child = spawn(
        process.execPath,
        [
          "-e",
          `process.on('SIGTERM', () => { ${resistant ? "" : "process.exit(0);"} });
           process.send('ready'); setInterval(() => {}, 1000);`,
        ],
        { env: {}, detached: false, stdio: ["ignore", "pipe", "pipe", "ipc"] },
      );
      const running = trackOwnedProcess(child, "child");
      t.after(async () => {
        child.kill("SIGKILL");
        const deadline = Date.now() + 1000;
        async function settled(): Promise<void> {
          if (running.closed()) return;
          assert.ok(Date.now() < deadline, "Emergency direct-child cleanup did not settle");
          await delay(10);
          await settled();
        }
        await settled();
      });
      const [message] = await once(child, "message", { signal: AbortSignal.timeout(1000) });
      assert.equal(message, "ready");
      const pid = child.pid;
      assert.ok(pid);
      assert.throws(() => process.kill(-pid, 0), { code: "ESRCH" });
      await stopOwnedProcess(running);
      assert.ok(running.closed());
      assert.equal(child.exitCode, resistant ? null : 0);
      assert.equal(child.signalCode, resistant ? "SIGKILL" : null);
      assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    },
  );
}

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

// Emergency teardown must not depend on the shutdown function under test.
async function forceGroupClosed(running: OwnedProcessHandle) {
  const pid = running.child.pid;
  assert.ok(pid);
  const processGroup = -pid;
  try {
    process.kill(processGroup, "SIGKILL");
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ESRCH") throw error;
  }
  const deadline = Date.now() + 1000;
  async function settled(): Promise<void> {
    let exists = true;
    try {
      process.kill(processGroup, 0);
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ESRCH") throw error;
      exists = false;
    }
    if (!exists && running.closed()) return;
    assert.ok(Date.now() < deadline, "Emergency process-group cleanup did not settle");
    await delay(10);
    await settled();
  }
  await settled();
}

const coordinationProcess: typeof startNativeBatchProcess = (command, args, env, ipc) => {
  const running = startLocalCoordinationProcess(command, args, env, ipc);
  return { ...running, logs: running.output };
};

const launchers = [
  { name: "native batch", start: startNativeBatchProcess, stop: stopNativeBatchProcess },
  { name: "local coordination", start: coordinationProcess, stop: stopLocalCoordinationProcess },
];

launchers.forEach(({ name, start, stop }) => {
  [true, false].forEach((inheritOutput) => {
    test(
      `${name}: cleanup settles a descendant after its leader exited (${inheritOutput ? "inherited" : "closed"} pipes)`,
      { timeout: 10_000 },
      async (t) => {
        if (process.platform === "win32") return t.skip("POSIX owned process-group qualification");
        const output = inheritOutput ? "inherit" : "ignore";
        const leader = start(
          process.execPath,
          [
            "-e",
            `
              const child = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(readyServer)}], {
                stdio: ['ignore', '${output}', '${output}', 'ipc'],
              });
              child.once('message', (message) => process.send(message, () => process.exit(0)));
            `,
          ],
          {},
          true,
        );
        t.after(() => forceGroupClosed(leader));
        const exit = once(leader.child, "exit");
        const close = once(leader.child, "close");
        const origin = await nativeBatchWorkerOrigin(leader, Date.now() + 1000);
        await exit;
        if (!inheritOutput) await close;
        assert.equal(leader.child.exitCode, 0, "The old coordinator stop would return here");
        assert.equal(leader.closed(), !inheritOutput);
        const response = await fetch(origin, { signal: AbortSignal.timeout(1000) });
        assert.equal(await response.text(), "owned");
        const pid = leader.child.pid;
        assert.ok(pid);
        process.kill(-pid, 0);
        await stop(leader);
        assert.ok(leader.closed());
        assert.throws(() => process.kill(-pid, 0), { code: "ESRCH" });
      },
    );
  });

  test(`${name}: forced cleanup skips graceful termination`, { timeout: 10_000 }, async (t) => {
    if (process.platform === "win32") return t.skip("POSIX owned process-group qualification");
    const running = start(process.execPath, ["-e", readyServer], {}, true);
    t.after(() => forceGroupClosed(running));
    await nativeBatchWorkerOrigin(running, Date.now() + 1000);
    await stop(running, "SIGKILL");
    assert.equal(running.child.signalCode, "SIGKILL");
    assert.ok(running.closed());
    const pid = running.child.pid;
    assert.ok(pid);
    assert.throws(() => process.kill(-pid, 0), { code: "ESRCH" });
  });

  test(`${name}: cleanup escalates a SIGTERM-resistant group`, { timeout: 10_000 }, async (t) => {
    if (process.platform === "win32") return t.skip("POSIX owned process-group qualification");
    const running = start(
      process.execPath,
      [
        "-e",
        `
          const server = require('node:http').createServer((_, response) => response.end('owned'));
          server.listen(0, '127.0.0.1', () => process.send(JSON.stringify({
            event: 'DEV_SERVER_READY', ip: '127.0.0.1', port: server.address().port,
          })));
          process.on('SIGTERM', () => {});
        `,
      ],
      {},
      true,
    );
    t.after(() => forceGroupClosed(running));
    await nativeBatchWorkerOrigin(running, Date.now() + 1000);
    await stop(running);
    assert.equal(running.child.signalCode, "SIGKILL");
    assert.ok(running.closed());
    const pid = running.child.pid;
    assert.ok(pid);
    assert.throws(() => process.kill(-pid, 0), { code: "ESRCH" });
  });
});
