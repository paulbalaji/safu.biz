import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { runOwnedCommand, stopOwnedCommands } from "./owned-command.js";
import type { OwnedProcessHandle } from "./owned-process.js";

function start(
  args: string[],
  options: { command?: string; timeoutMs?: number; maxOutputBytes?: number } = {},
) {
  const running = new Set<OwnedProcessHandle>();
  const result = runOwnedCommand(running, options.command ?? process.execPath, args, {
    env: {},
    timeoutMs: options.timeoutMs ?? 1000,
    maxOutputBytes: options.maxOutputBytes ?? 1024,
  });
  const [owned] = running;
  assert.ok(owned);
  return { running, result, owned };
}

async function emergencyStop(owned: OwnedProcessHandle, group = false) {
  const pid = owned.child.pid;
  if (group && pid !== undefined) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
    }
  }
  owned.child.kill("SIGKILL");
  const deadline = Date.now() + 3000;
  async function settled(): Promise<void> {
    let groupGone = !group || pid === undefined;
    if (!groupGone && pid !== undefined) {
      try {
        process.kill(-pid, 0);
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
        groupGone = true;
      }
    }
    if (owned.closed() && groupGone) return;
    assert.ok(Date.now() < deadline, "Emergency command cleanup did not settle");
    await delay(10);
    await settled();
  }
  await settled();
}

for (const status of [0, 7]) {
  test(
    `owned command preserves output and exit status ${status}`,
    { timeout: 10_000 },
    async (t) => {
      const { running, result, owned } = start(
        [
          "-e",
          `process.stdout.write('abc'); process.stderr.write('def'); process.exitCode = ${status};`,
        ],
        { maxOutputBytes: 6 },
      );
      t.after(() => emergencyStop(owned));
      assert.deepEqual(await result, { stdout: "abc", stderr: "def", status, signal: null });
      assert.ok(owned.closed());
      assert.equal(running.size, 0);
    },
  );
}

test(
  "owned command decodes split UTF-8 streams and flushes incomplete EOF",
  { timeout: 10_000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "safu-command-utf8-"));
    const marker = join(directory, "continue");
    let owned: OwnedProcessHandle | undefined;
    t.after(async () => {
      if (owned) await emergencyStop(owned);
      await rm(directory, { recursive: true, force: true });
    });
    const current = start(
      [
        "-e",
        `const fs = require('node:fs');
       fs.writeSync(1, Buffer.from([0xe2]));
       fs.writeSync(2, Buffer.from([0xc3]));
       const timer = setInterval(() => {
         if (!fs.existsSync(${JSON.stringify(marker)})) return;
         clearInterval(timer);
         fs.writeSync(1, Buffer.from([0x82, 0xac, 0xc3]));
         fs.writeSync(2, Buffer.from([0xa9]));
       }, 5);`,
      ],
      { maxOutputBytes: 6 },
    );
    owned = current.owned;
    assert.ok(owned.child.stdout && owned.child.stderr);
    const prefixes = Promise.all([
      once(owned.child.stdout, "data", { signal: AbortSignal.timeout(1000) }),
      once(owned.child.stderr, "data", { signal: AbortSignal.timeout(1000) }),
    ]).then(async ([[stdout], [stderr]]) => {
      assert.deepEqual(stdout, Buffer.from([0xe2]));
      assert.deepEqual(stderr, Buffer.from([0xc3]));
      await writeFile(marker, "continue", { flag: "wx" });
    });
    const [result] = await Promise.all([current.result, prefixes]);
    assert.deepEqual(result, { stdout: "\u20ac\ufffd", stderr: "\u00e9", status: 0, signal: null });
    assert.ok(owned.closed());
    assert.equal(current.running.size, 0);
  },
);

test(
  "owned command deadline forces termination and closes pipes",
  { timeout: 10_000 },
  async (t) => {
    const { running, result, owned } = start([
      "-e",
      "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);",
    ]);
    t.after(() => emergencyStop(owned));
    await assert.rejects(result, /Owned command exceeded 1000 milliseconds/);
    assert.equal(owned.child.signalCode, "SIGKILL");
    assert.ok(owned.closed());
    assert.equal(running.size, 0);
  },
);

test("owned command caps combined stdout and stderr", { timeout: 10_000 }, async (t) => {
  const { running, result, owned } = start([
    "-e",
    "process.stdout.write('a'.repeat(512)); process.stderr.write('b'.repeat(513)); setInterval(() => {}, 1000);",
  ]);
  t.after(() => emergencyStop(owned));
  await assert.rejects(result, /Owned command output exceeded 1024 bytes/);
  assert.equal(owned.child.signalCode, "SIGKILL");
  assert.ok(owned.closed());
  assert.equal(running.size, 0);
});

test(
  "owned command retains failed cleanup ownership when an exited leader leaves pipes open",
  { timeout: 12_000, skip: process.platform !== "linux" },
  async (t) => {
    const descendant = "process.send('ready'); setInterval(() => {}, 1000);";
    const leader = `
      const child = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(descendant)}], {
        stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      });
      child.once('message', () => process.exit(0));
    `;
    const { running, result, owned } = start([process.execPath, "-e", leader], {
      command: "setsid",
      timeoutMs: 2000,
    });
    t.after(() => emergencyStop(owned, true));
    const exited = once(owned.child, "exit", { signal: AbortSignal.timeout(1500) });
    const bounded = new Promise<never>((_, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Command completion exceeded its deadline and cleanup allowance")),
        8000,
      );
      t.after(() => clearTimeout(timer));
    });
    await Promise.all([
      Promise.race([
        assert.rejects(result, /Owned processes or output pipes remain open/),
        bounded,
      ]),
      (async () => {
        await exited;
        assert.equal(owned.child.exitCode, 0);
        assert.equal(owned.closed(), false);
        const pid = owned.child.pid;
        assert.ok(pid);
        process.kill(-pid, 0);
      })(),
    ]);
    assert.equal(running.has(owned), true);
    assert.equal(owned.closed(), false);
    await assert.rejects(stopOwnedCommands(running), {
      name: "AggregateError",
      message: "Owned command cleanup failed",
    });
    assert.equal(running.has(owned), true);
    await emergencyStop(owned, true);
    await stopOwnedCommands(running);
    assert.equal(running.size, 0);
    assert.ok(owned.closed());
  },
);

test(
  "owned command preserves spawn errors and closes ownership",
  { timeout: 10_000 },
  async (t) => {
    const { running, result, owned } = start([], {
      command: join(tmpdir(), `safu-missing-command-${randomUUID()}`),
    });
    t.after(() => emergencyStop(owned));
    await assert.rejects(result, { code: "ENOENT" });
    assert.ok(owned.closed());
    assert.equal(running.size, 0);
  },
);
