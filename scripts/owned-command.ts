import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { StringDecoder } from "node:string_decoder";
import { stopOwnedProcess, trackOwnedProcess, type OwnedProcessHandle } from "./owned-process.js";

export async function runOwnedCommand(
  running: Set<OwnedProcessHandle>,
  command: string,
  args: string[],
  options: { env: NodeJS.ProcessEnv; timeoutMs: number; maxOutputBytes: number },
) {
  assert.ok(Number.isSafeInteger(options.timeoutMs) && options.timeoutMs > 0);
  assert.ok(options.timeoutMs <= 2_147_483_647);
  assert.ok(Number.isSafeInteger(options.maxOutputBytes) && options.maxOutputBytes > 0);
  const child = spawn(command, args, { env: options.env, stdio: ["ignore", "pipe", "pipe"] });
  const owned = trackOwnedProcess(child, "child");
  running.add(owned);
  const controller = new AbortController();
  const completed = once(child, "close", { signal: controller.signal });
  let stdout = "";
  let stderr = "";
  const stdoutDecoder = new StringDecoder("utf8");
  const stderrDecoder = new StringDecoder("utf8");
  let outputBytes = 0;
  const capture = (target: "stdout" | "stderr", chunk: Buffer) => {
    if (controller.signal.aborted) return;
    outputBytes += chunk.byteLength;
    if (outputBytes > options.maxOutputBytes) {
      controller.abort(new Error(`Owned command output exceeded ${options.maxOutputBytes} bytes`));
      return;
    }
    if (target === "stdout") stdout += stdoutDecoder.write(chunk);
    else stderr += stderrDecoder.write(chunk);
  };
  child.stdout.on("data", (chunk: Buffer) => capture("stdout", chunk));
  child.stderr.on("data", (chunk: Buffer) => capture("stderr", chunk));
  const timer = setTimeout(() => {
    controller.abort(new Error(`Owned command exceeded ${options.timeoutMs} milliseconds`));
  }, options.timeoutMs);
  try {
    await completed;
    controller.signal.throwIfAborted();
    return {
      stdout: stdout + stdoutDecoder.end(),
      stderr: stderr + stderrDecoder.end(),
      status: child.exitCode,
      signal: child.signalCode,
    };
  } catch (error) {
    controller.signal.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timer);
    await stopOwnedProcess(owned, controller.signal.aborted ? "SIGKILL" : "SIGTERM");
    running.delete(owned);
  }
}

export async function stopOwnedCommands(running: Set<OwnedProcessHandle>) {
  const results = await Promise.allSettled(
    [...running].map(async (owned) => {
      await stopOwnedProcess(owned, "SIGKILL");
      running.delete(owned);
    }),
  );
  const failures: unknown[] = [];
  for (const result of results) {
    if (result.status === "rejected") failures.push(result.reason);
  }
  if (failures.length) throw new AggregateError(failures, "Owned command cleanup failed");
}
