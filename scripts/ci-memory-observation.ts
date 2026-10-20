import { writeSync } from "node:fs";
import { open, opendir, type FileHandle } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";

const limits = {
  samples: 1200,
  processes: 128,
  entries: 2048,
  ancestors: 8,
  fileBytes: 4096,
  lineBytes: 32768,
  totalBytes: 4_194_304,
  sampleMs: 250,
};
type ProcessRow = { pid: number; ppid: number; startTicks: string; name: string; rssPages: number };
type Options = {
  enabled?: boolean;
  platform?: string;
  procRoot?: string;
  cgroupRoot?: string;
  intervalMs?: number;
  emit?: (line: string) => void;
  fallbackEmit?: (line: string) => void;
  read?: (file: FileHandle, buffer: Buffer) => Promise<number>;
};

// Diagnostics only: no arguments, environment, process signals or cgroup writes.
// RSS is in kernel pages, not bytes or unique resident memory; shared pages overlap.
export function startCiMemoryObservation(options: Options = {}) {
  if (!(options.enabled ?? process.env.SAFU_CI_MEMORY_DIAGNOSTICS === "1")) {
    return { mark: async (_phase: string) => {}, stop: async () => {} };
  }
  const procRoot = options.procRoot ?? "/proc";
  const cgroupRoot = resolve(options.cgroupRoot ?? "/sys/fs/cgroup");
  const emit = options.emit ?? ((line: string) => console.log(line));
  let stopped = false;
  let samples = 0;
  let overlaps = 0;
  let rawActive: Promise<void> | undefined;
  let boundedActive: Promise<void> | undefined;
  let stopPromise: Promise<void> | undefined;
  let timedOut = false;
  let sinkFailed = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let phase = "startup";
  let outputBytes = 0;
  let outputTruncated = false;

  function log(value: object) {
    const line = JSON.stringify({ ciMemory: 1, at: new Date().toISOString(), ...value });
    if (outputTruncated || sinkFailed) return;
    const bytes = Buffer.byteLength(line) + 1;
    const truncationLine = JSON.stringify({ ciMemory: 1, diagnostic: "output-truncated" });
    try {
      if (
        bytes > limits.lineBytes ||
        outputBytes + bytes + Buffer.byteLength(truncationLine) + 1 > limits.totalBytes
      ) {
        emit(truncationLine);
        outputTruncated = true;
      } else {
        outputBytes += bytes;
        emit(line);
      }
    } catch {
      // Use a synchronous fixed fallback so no unhandled stream error is introduced.
      sinkFailed = true;
      clearInterval(timer);
      try {
        const fallback =
          options.fallbackEmit ??
          ((text: string) => {
            writeSync(2, text);
          });
        fallback("CI memory diagnostic output unavailable; observer disabled\n");
      } catch {
        // Both sinks may be unavailable. Diagnostics must not reject fixture cleanup.
      }
    }
  }

  async function sample(allowed: () => boolean) {
    const sampleNumber = ++samples;
    const sampledPhase = phase;
    const startedAt = new Date().toISOString();
    const start = performance.now();
    const unavailable: string[] = [];
    const truncated: string[] = [];
    let races = 0;
    async function read(path: string, label: string) {
      if (!allowed()) return undefined;
      try {
        const file = await open(path, "r");
        try {
          if (!allowed()) return undefined;
          const buffer = Buffer.alloc(limits.fileBytes + 1);
          const bytesRead = await (options.read
            ? options.read(file, buffer)
            : file.read(buffer, 0, buffer.length, 0).then((result) => result.bytesRead));
          if (!allowed()) return undefined;
          if (bytesRead > limits.fileBytes) {
            truncated.push(label);
            return undefined;
          }
          return buffer.subarray(0, bytesRead).toString("utf8");
        } finally {
          await file.close();
        }
      } catch (error) {
        if (
          label === "process" &&
          error instanceof Error &&
          "code" in error &&
          error.code === "ENOENT"
        )
          races++;
        else if (!unavailable.includes(label)) unavailable.push(label);
        return undefined;
      }
    }
    const processes: ProcessRow[] = [];
    if ((options.platform ?? process.platform) !== "linux") {
      unavailable.push("linux-proc-cgroup");
    } else if (allowed()) {
      try {
        const directory = await opendir(procRoot);
        let entries = 0;
        // Check before advancing the iterator: no new directory read after stop/deadline.
        async function* entriesWhileAllowed() {
          if (!allowed()) {
            await directory.close();
            return;
          }
          for await (const entry of directory) {
            if (!allowed()) return;
            yield entry;
            if (!allowed()) return;
          }
        }
        for await (const entry of entriesWhileAllowed()) {
          if (!allowed()) break;
          if (++entries > limits.entries || processes.length >= limits.processes) {
            truncated.push("process-enumeration");
            break;
          }
          if (!/^[1-9][0-9]{0,9}$/u.test(entry.name)) continue;
          const stat = await read(join(procRoot, entry.name, "stat"), "process");
          if (stat === undefined) continue;
          // comm may contain spaces or parentheses; numeric stat fields follow its final ')'.
          const match = /^([0-9]+) \((.*)\) (.*)$/u.exec(stat.trim());
          const fields = match?.[3]?.split(" ");
          const pid = Number(match?.[1]);
          const ppid = Number(fields?.[1]);
          const startTicks = fields?.[19];
          const rssPages = Number(fields?.[21]);
          if (
            pid !== Number(entry.name) ||
            !Number.isSafeInteger(ppid) ||
            ppid < 0 ||
            !startTicks ||
            !/^[0-9]+$/u.test(startTicks) ||
            !Number.isSafeInteger(rssPages) ||
            rssPages < 0
          ) {
            if (!unavailable.includes("process-stat-invalid"))
              unavailable.push("process-stat-invalid");
            continue;
          }
          processes.push({
            pid,
            ppid,
            startTicks,
            name: (match?.[2] ?? "").replace(/[^a-zA-Z0-9_.()-]/gu, "?").slice(0, 32),
            rssPages,
          });
        }
      } catch {
        unavailable.push("process-enumeration");
      }
    }
    const cgroups: { path: string; values: Record<string, string> }[] = [];
    if (allowed() && (options.platform ?? process.platform) === "linux") {
      const membership = await read(join(procRoot, "self/cgroup"), "cgroup-membership");
      const path = membership
        ?.split("\n")
        .find((line) => line.startsWith("0::"))
        ?.slice(3);
      if (
        path &&
        path.startsWith("/") &&
        path.length <= 1024 &&
        !path.split("/").some((part) => part === ".." || part === ".")
      ) {
        let current = resolve(cgroupRoot, `.${path}`);
        if (current === cgroupRoot || current.startsWith(cgroupRoot + sep)) {
          const paths: string[] = [];
          for (let depth = 0; depth < limits.ancestors; depth++) {
            paths.push(current);
            if (current === cgroupRoot) break;
            if (depth === limits.ancestors - 1) truncated.push("cgroup-ancestors");
            current = dirname(current);
          }
          cgroups.push(
            ...(await Promise.all(
              paths.map(async (directory) => {
                const values: Record<string, string> = {};
                await Promise.all(
                  [
                    "memory.current",
                    "memory.peak",
                    "memory.max",
                    "memory.events",
                    "memory.events.local",
                  ].map(async (name) => {
                    const contents = await read(join(directory, name), name);
                    if (contents === undefined) return;
                    for (const line of contents.trim().split("\n")) {
                      const scalar = /^(max|[0-9]+)$/u.exec(line);
                      const event = /^(low|high|max|oom|oom_kill|oom_group_kill) ([0-9]+)$/u.exec(
                        line,
                      );
                      if (
                        !name.startsWith("memory.events") &&
                        scalar &&
                        (scalar[1] !== "max" || name === "memory.max")
                      )
                        values[name] = scalar[1] ?? "";
                      else if (name.startsWith("memory.events") && event)
                        values[`${name}.${event[1]}`] = event[2] ?? "";
                      else if (!unavailable.includes("cgroup-value-invalid"))
                        unavailable.push("cgroup-value-invalid");
                    }
                  }),
                );
                // Only kernel hierarchy paths are emitted, never filesystem roots or command lines.
                return {
                  path: ("/sys/fs/cgroup" + directory.slice(cgroupRoot.length))
                    .replace(/[^a-zA-Z0-9_./-]/gu, "?")
                    .slice(0, 1100),
                  values,
                };
              }),
            )),
          );
        } else unavailable.push("cgroup-path-invalid");
      } else unavailable.push("cgroup-v2-membership-invalid-or-missing");
    }
    if (!allowed()) return;
    log({
      phase: sampledPhase,
      startedAt,
      durationMs: Math.round((performance.now() - start) * 100) / 100,
      sample: sampleNumber,
      rssUnit: "pages",
      processes,
      cgroups,
      unavailable,
      truncated,
      races,
      overlaps,
    });
  }

  function takeSample() {
    if (stopped || timedOut || sinkFailed || outputTruncated || samples >= limits.samples) return;
    if (rawActive) {
      overlaps++;
      return;
    }
    const expiresAt = performance.now() + limits.sampleMs;
    let deadlineTimer: ReturnType<typeof setTimeout>;
    let releaseDeadline: () => void;
    function expire() {
      if (timedOut) return;
      timedOut = true;
      clearInterval(timer);
      log({ diagnostic: "sample-timed-out", phase, inFlight: rawActive !== undefined });
      releaseDeadline();
    }
    const deadline = new Promise<void>((done) => {
      releaseDeadline = done;
      deadlineTimer = setTimeout(expire, limits.sampleMs);
    });
    // A deadline releases fixture waits, not native fs work. Keep rawActive until
    // it settles; every continuation refuses new reads after timeout or stop.
    rawActive = sample(() => {
      if (performance.now() >= expiresAt) expire();
      return !stopped && !timedOut && !sinkFailed;
    })
      .catch(() => log({ diagnostic: "sample-unavailable", phase }))
      .finally(() => {
        clearTimeout(deadlineTimer);
        rawActive = undefined;
        if (timedOut || stopped) log({ diagnostic: "in-flight-settled", phase, inFlight: false });
      });
    boundedActive = Promise.race([rawActive, deadline]);
  }
  timer = setInterval(takeSample, options.intervalMs ?? 1000);
  timer.unref();
  log({ phase, observerPid: process.pid, limits });
  takeSample();
  return {
    async mark(next: string) {
      if (stopped) return;
      await boundedActive;
      if (stopped) return;
      phase = next.replace(/[^a-zA-Z0-9_:/.-]/gu, "?").slice(0, 128);
      log({ phase, boundary: true });
      takeSample();
      await boundedActive;
    },
    stop() {
      if (stopPromise) return stopPromise;
      // Disable admission synchronously, before any await or concurrent stop.
      stopped = true;
      clearInterval(timer);
      stopPromise = (async () => {
        await boundedActive;
        phase = "stopped";
        log({
          phase,
          samples,
          overlaps,
          timedOut,
          inFlight: rawActive !== undefined,
          truncated: samples >= limits.samples,
        });
      })();
      return stopPromise;
    },
  };
}
