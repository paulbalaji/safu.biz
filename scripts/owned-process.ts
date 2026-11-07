import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

export interface OwnedProcessHandle {
  child: ChildProcess;
  scope: "group" | "child";
  closed(): boolean;
}

// Register immediately after spawn; group scope requires a detached POSIX group leader.
export function trackOwnedProcess(
  child: ChildProcess,
  scope: OwnedProcessHandle["scope"] = "group",
): OwnedProcessHandle {
  let closed = false;
  child.once("close", () => {
    closed = true;
  });
  return { child, scope, closed: () => closed };
}

function missingProcess(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "ESRCH";
}

function processExists(child: ChildProcess, scope: OwnedProcessHandle["scope"]) {
  if (child.pid === undefined) return false;
  if (scope === "child" || process.platform === "win32")
    return child.exitCode === null && child.signalCode === null;
  try {
    process.kill(-child.pid, 0);
    return true;
  } catch (error) {
    if (missingProcess(error)) return false;
    throw error;
  }
}

export async function stopOwnedProcess(
  running: OwnedProcessHandle | undefined,
  initialSignal: "SIGTERM" | "SIGKILL" = "SIGTERM",
) {
  if (!running) return;
  const owned = running;
  const { child, scope } = owned;
  const pid = child.pid;
  function signal(kind: NodeJS.Signals) {
    try {
      if (scope === "child" || process.platform === "win32") child.kill(kind);
      else if (pid !== undefined) process.kill(-pid, kind);
    } catch (error) {
      if (!missingProcess(error)) throw error;
    }
  }
  async function settled(deadline: number): Promise<boolean> {
    if (!processExists(child, scope) && owned.closed()) return true;
    if (Date.now() >= deadline) return false;
    await delay(50);
    return settled(deadline);
  }
  if (initialSignal === "SIGTERM") {
    signal("SIGTERM");
    if (await settled(Date.now() + 3000)) return;
  }
  signal("SIGKILL");
  assert.ok(await settled(Date.now() + 3000), "Owned processes or output pipes remain open");
}
