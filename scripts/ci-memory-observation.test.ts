import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { startCiMemoryObservation } from "./ci-memory-observation.js";

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function rows(lines: string[]) {
  return lines.map((line) => {
    const value: unknown = JSON.parse(line);
    assert.ok(record(value));
    return value;
  });
}
async function fixture(t: { after: (cleanup: () => Promise<void>) => void }) {
  const root = await mkdtemp(join(tmpdir(), "safu-ci-memory-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const procRoot = join(root, "proc");
  const cgroupRoot = join(root, "cgroup");
  await mkdir(join(procRoot, "self"), { recursive: true });
  await mkdir(cgroupRoot);
  const lines: string[] = [];
  const options = {
    enabled: true,
    platform: "linux",
    procRoot,
    cgroupRoot,
    emit: (line: string) => {
      lines.push(line);
    },
  };
  return { procRoot, cgroupRoot, lines, options };
}

const stat =
  "42 (worker (test)) S 1 2 3 0 -1 4194304 100 0 0 0 12 3 0 0 20 0 1 0 900 5000000 123 0\n";

test("disabled flag performs no option access, I/O, timers or logging", async () => {
  const observer = startCiMemoryObservation({
    enabled: false,
    get platform(): string {
      throw new Error("disabled access");
    },
    emit() {
      throw new Error("disabled emission");
    },
  });
  await observer.mark("test");
  await observer.stop();
});

test("Linux snapshots bind proc identities and expose a limiting parent independently of leaf limits", async (t) => {
  const f = await fixture(t);
  await mkdir(join(f.procRoot, "42"));
  await writeFile(join(f.procRoot, "42/stat"), stat);
  await writeFile(join(f.procRoot, "self/cgroup"), "0::/parent/leaf\n");
  await Promise.all(
    ["", "parent", "parent/leaf"].map(async (path) => {
      const directory = join(f.cgroupRoot, path);
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, "memory.current"), "4096\n");
      await writeFile(join(directory, "memory.peak"), "8192\n");
      await writeFile(join(directory, "memory.max"), path === "parent" ? "16384\n" : "max\n");
      await writeFile(
        join(directory, "memory.events"),
        "low 0\nhigh 1\nmax 2\noom 3\noom_kill 4\noom_group_kill 0\n",
      );
      await writeFile(
        join(directory, "memory.events.local"),
        "low 0\nhigh 0\nmax 0\noom 0\noom_kill 0\noom_group_kill 0\n",
      );
    }),
  );
  const observer = startCiMemoryObservation(f.options);
  await observer.mark("webkit/two-tabs:start");
  await observer.stop();
  const snapshots = rows(f.lines).filter((row) => row.sample !== undefined);
  assert.equal(snapshots.length, 2);
  for (const snapshot of snapshots) {
    assert.deepEqual(snapshot.processes, [
      { pid: 42, ppid: 1, startTicks: "900", name: "worker?(test)", rssPages: 123 },
    ]);
    assert.deepEqual(snapshot.unavailable, []);
    assert.deepEqual(snapshot.truncated, []);
    assert.equal(snapshot.rssUnit, "pages");
    assert.ok(Array.isArray(snapshot.cgroups));
    assert.equal(snapshot.cgroups.length, 3);
    const parent: unknown = snapshot.cgroups[1];
    assert.ok(record(parent) && record(parent.values));
    assert.equal(parent.path, "/sys/fs/cgroup/parent");
    assert.equal(parent.values["memory.max"], "16384");
    assert.equal(parent.values["memory.events.oom_kill"], "4");
    assert.equal(parent.values["memory.events.local.oom_kill"], "0");
  }
  assert.equal(snapshots[0]?.phase, "startup");
  assert.equal(snapshots[1]?.phase, "webkit/two-tabs:start");
  assert.ok(rows(f.lines).some((row) => row.phase === "stopped" && row.inFlight === false));
  assert.ok(!f.lines.join("").includes(f.procRoot));
});

test("missing Linux interfaces and non-Linux hosts report absence without replacing fixture work", async (t) => {
  const f = await fixture(t);
  const observer = startCiMemoryObservation({ ...f.options, procRoot: join(f.procRoot, "absent") });
  await observer.mark("interfaces");
  await observer.stop();
  assert.ok(
    rows(f.lines).some(
      (row) => Array.isArray(row.unavailable) && row.unavailable.includes("process-enumeration"),
    ),
  );
  f.lines.length = 0;
  const portable = startCiMemoryObservation({ ...f.options, platform: "darwin" });
  await portable.stop();
  assert.ok(
    rows(f.lines).some(
      (row) => Array.isArray(row.unavailable) && row.unavailable.includes("linux-proc-cgroup"),
    ),
  );
});

test("refuses cgroup traversal and bounds oversized reads, ancestor depth and PID enumeration", async (t) => {
  const f = await fixture(t);
  await writeFile(join(f.procRoot, "self/cgroup"), "0::/../outside\n");
  await mkdir(join(f.procRoot, "42"));
  await writeFile(join(f.procRoot, "42/stat"), "x".repeat(4097));
  let observer = startCiMemoryObservation(f.options);
  await observer.mark("invalid");
  await observer.stop();
  assert.ok(
    rows(f.lines).some(
      (row) =>
        Array.isArray(row.unavailable) &&
        row.unavailable.includes("cgroup-v2-membership-invalid-or-missing"),
    ),
  );
  assert.ok(
    rows(f.lines).some((row) => Array.isArray(row.truncated) && row.truncated.includes("process")),
  );
  f.lines.length = 0;
  await writeFile(join(f.procRoot, "self/cgroup"), "0::/a/b/c/d/e/f/g/h/i/j\n");
  await Promise.all(
    Array.from({ length: 130 }, async (_, index) => {
      const pid = index + 100;
      await mkdir(join(f.procRoot, String(pid)));
      await writeFile(join(f.procRoot, `${pid}/stat`), stat.replace(/^42/u, String(pid)));
    }),
  );
  observer = startCiMemoryObservation({ ...f.options, intervalMs: 1 });
  await observer.mark("bounded");
  await observer.stop();
  const snapshots = rows(f.lines).filter((row) => row.sample !== undefined);
  assert.ok(snapshots.length > 0, "process/ancestor bounds require an actual emitted snapshot");
  for (const snapshot of snapshots) {
    assert.ok(Array.isArray(snapshot.processes) && snapshot.processes.length <= 128);
    assert.ok(Array.isArray(snapshot.cgroups) && snapshot.cgroups.length <= 8);
    assert.ok(
      Array.isArray(snapshot.truncated) &&
        snapshot.truncated.includes("process-enumeration") &&
        snapshot.truncated.includes("cgroup-ancestors"),
    );
  }
  assert.ok(rows(f.lines).some((row) => typeof row.overlaps === "number" && row.overlaps > 0));
  assert.ok(f.lines.every((line) => Buffer.byteLength(line) <= 32768));
});

test("process disappearance is a reported race and stop is idempotent", async (t) => {
  const f = await fixture(t);
  await mkdir(join(f.procRoot, "42"));
  await writeFile(join(f.procRoot, "self/cgroup"), "0::/\n");
  const observer = startCiMemoryObservation(f.options);
  await observer.mark("race");
  await observer.stop();
  const count = f.lines.length;
  await observer.stop();
  await observer.mark("after-stop");
  assert.ok(rows(f.lines).some((row) => row.races === 1));
  // A marker after stop should not restart sampling.
  assert.equal(rows(f.lines).filter((row) => row.sample !== undefined).length, 2);
  assert.ok(f.lines.length <= count + 1);
});

test("sample exhaustion remains explicit and markers cannot restart sampling", async () => {
  const lines: string[] = [];
  const observer = startCiMemoryObservation({
    enabled: true,
    platform: "darwin",
    emit: (line) => {
      lines.push(line);
    },
  });
  await Array.from({ length: 1205 }).reduce<Promise<void>>(async (previous) => {
    await previous;
    await observer.mark("budget");
  }, Promise.resolve());
  await observer.stop();
  assert.equal(rows(lines).filter((row) => row.sample !== undefined).length, 1200);
  assert.ok(rows(lines).some((row) => row.phase === "stopped" && row.truncated === true));
});

test("oversized emitted snapshots stop collection with a fixed truncation marker", async (t) => {
  const f = await fixture(t);
  await writeFile(join(f.procRoot, "self/cgroup"), "0::/\n");
  await Promise.all(
    Array.from({ length: 16 }, async (_, index) => {
      const pid = index + 100;
      await mkdir(join(f.procRoot, String(pid)));
      await writeFile(
        join(f.procRoot, `${pid}/stat`),
        stat.replace(/^42/u, String(pid)).replace("900 5000000", `${"9".repeat(3000)} 5000000`),
      );
    }),
  );
  const observer = startCiMemoryObservation(f.options);
  await observer.mark("line-limit");
  await observer.stop();
  assert.equal(rows(f.lines).filter((row) => row.diagnostic === "output-truncated").length, 1);
  assert.ok(f.lines.every((line) => Buffer.byteLength(line) <= 32768));
  assert.ok(!f.lines.join("").includes("9".repeat(3000)));
});

test(
  "a hanging native read releases boundary waits at deadline and never admits another read",
  { timeout: 2000 },
  async (t) => {
    const f = await fixture(t);
    await mkdir(join(f.procRoot, "42"));
    await writeFile(join(f.procRoot, "42/stat"), stat);
    const started = Promise.withResolvers<void>();
    const held = Promise.withResolvers<number>();
    t.after(() => held.resolve(0));
    let reads = 0;
    const observer = startCiMemoryObservation({
      ...f.options,
      intervalMs: 1,
      read: async () => {
        reads++;
        started.resolve();
        return held.promise;
      },
    });
    await started.promise;
    try {
      const start = performance.now();
      await observer.mark("held");
      assert.ok(
        performance.now() - start < 1000,
        "boundary releases within its bounded sample deadline",
      );
      await Promise.all([observer.stop(), observer.stop()]);
      assert.equal(reads, 1);
      assert.equal(rows(f.lines).filter((row) => row.diagnostic === "sample-timed-out").length, 1);
      assert.equal(rows(f.lines).filter((row) => row.phase === "stopped").length, 1);
      assert.ok(
        rows(f.lines).some(
          (row) => row.phase === "stopped" && row.inFlight === true && row.timedOut === true,
        ),
      );
    } finally {
      held.resolve(0);
    }
    await new Promise<void>((done) => setTimeout(done, 20));
    assert.equal(reads, 1, "late read completion cannot queue another proc or cgroup read");
    assert.ok(
      rows(f.lines).some((row) => row.diagnostic === "in-flight-settled" && row.inFlight === false),
    );
  },
);

test(
  "concurrent stop disables admission immediately and waits only until the existing sample deadline",
  { timeout: 2000 },
  async (t) => {
    const f = await fixture(t);
    await mkdir(join(f.procRoot, "42"));
    await writeFile(join(f.procRoot, "42/stat"), stat);
    const started = Promise.withResolvers<void>();
    const held = Promise.withResolvers<number>();
    t.after(() => held.resolve(0));
    let reads = 0;
    const observer = startCiMemoryObservation({
      ...f.options,
      intervalMs: 1,
      read: async () => {
        reads++;
        started.resolve();
        return held.promise;
      },
    });
    await started.promise;
    try {
      const start = performance.now();
      await Promise.all([observer.stop(), observer.stop(), observer.mark("cannot-reopen")]);
      assert.ok(
        performance.now() - start < 1000,
        "stop does not await noncancellable fs completion",
      );
      assert.equal(reads, 1);
      assert.equal(rows(f.lines).filter((row) => row.phase === "stopped").length, 1);
      assert.ok(!rows(f.lines).some((row) => row.phase === "cannot-reopen"));
      assert.ok(rows(f.lines).some((row) => row.phase === "stopped" && row.inFlight === true));
    } finally {
      held.resolve(0);
    }
    await new Promise<void>((done) => setTimeout(done, 20));
    assert.equal(reads, 1);
  },
);

test("both diagnostic sinks may throw without rejecting fixture work or admitting I/O", async () => {
  let emissions = 0;
  let fallbacks = 0;
  const observer = startCiMemoryObservation({
    enabled: true,
    get platform(): string {
      throw new Error("disabled observer must not start I/O");
    },
    emit() {
      emissions++;
      throw new Error("primary sink unavailable");
    },
    fallbackEmit() {
      fallbacks++;
      throw new Error("fallback sink unavailable");
    },
  });
  await observer.mark("fixture-continues");
  await Promise.all([observer.stop(), observer.stop()]);
  assert.equal(emissions, 1);
  assert.equal(fallbacks, 1);
});
