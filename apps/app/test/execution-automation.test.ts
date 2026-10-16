import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createExecutionPreparationAutomation,
  createSubmissionMonitor,
  type PreparationAutomationContext,
  type SubmissionMonitorContext,
  type SubmissionOutcome,
} from "../src/execution-automation.js";

function deferred<T>() {
  let resolve: ((value: T) => void) | undefined;
  let reject: ((error: Error) => void) | undefined;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return {
    promise,
    resolve(value: T) {
      if (!resolve) throw new Error("Missing resolver");
      resolve(value);
    },
    reject(error: Error) {
      if (!reject) throw new Error("Missing rejection handler");
      reject(error);
    },
  };
}
const provider = {};
const preparation: PreparationAutomationContext = {
  key: "chain31337/safeA/hashA/all-owner-wire-A/payerA/scope1",
  provider,
  ready: true,
  blocked: false,
  foreground: true,
};
const submission: SubmissionMonitorContext = {
  key: "31337:0x1111111111111111111111111111111111111111:0x" + "ab".repeat(32),
  status: "pending",
  foreground: true,
  blocked: false,
};
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

// The scheduler is not an authority oracle. App supplies validated context identities;
// existing execution tests independently check every signed field/quorum and one-send.
describe("automatic initial execution preparation", () => {
  it("debounces edits and only prepares the last ready exact context once", async () => {
    const calls: string[] = [];
    const automatic = createExecutionPreparationAutomation({
      prepare: async (_signal, isCurrent) => {
        expect(isCurrent()).toBe(true);
        calls.push("prepared");
      },
    });
    automatic.update(preparation);
    await vi.advanceTimersByTimeAsync(200);
    automatic.update({ ...preparation, key: "chain31337/safeA/hashB/wireB/payerA/scope1" });
    await vi.advanceTimersByTimeAsync(349);
    expect(calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toEqual(["prepared"]);
    automatic.update({ ...preparation, key: "chain31337/safeA/hashB/wireB/payerA/scope1" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toHaveLength(1);
    automatic.destroy();
  });

  it.each(["ready", "blocked", "foreground"] as const)(
    "does no work behind the %s gate",
    async (gate) => {
      const prepare = vi.fn(async () => {});
      const automatic = createExecutionPreparationAutomation({ prepare });
      automatic.update({ ...preparation, [gate]: gate === "blocked" });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(prepare).not.toHaveBeenCalled();
      automatic.update(preparation);
      await vi.advanceTimersByTimeAsync(350);
      expect(prepare).toHaveBeenCalledTimes(1);
      automatic.destroy();
    },
  );

  it("synchronously pauses before a render update and never rearms an attempted preparation", async () => {
    const held = deferred<void>();
    let signal: AbortSignal | undefined;
    let isCurrent: (() => boolean) | undefined;
    const prepare = vi
      .fn(async (_signal: AbortSignal, _current: () => boolean) => {})
      .mockImplementationOnce(async (next, current) => {
        signal = next;
        isCurrent = current;
        await held.promise;
      });
    const states: string[] = [];
    const automatic = createExecutionPreparationAutomation({
      prepare,
      onState: (state) => states.push(state),
    });
    automatic.update(preparation);
    automatic.pause();
    await vi.advanceTimersByTimeAsync(350);
    expect(prepare).not.toHaveBeenCalled();
    automatic.update(preparation);
    await vi.advanceTimersByTimeAsync(350);
    expect(prepare).toHaveBeenCalledTimes(1);
    automatic.pause();
    expect(signal?.aborted).toBe(true);
    expect(isCurrent?.()).toBe(false);
    automatic.update(preparation);
    expect(automatic.retry()).toBe(false);
    held.resolve();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(states).not.toContain("prepared");
    expect(automatic.retry()).toBe(true);
    await vi.advanceTimersByTimeAsync(350);
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(states.filter((state) => state === "prepared")).toHaveLength(1);
    automatic.destroy();
  });

  it("does not treat different provider objects as the same wallet", async () => {
    const prepare = vi.fn(async () => {});
    const automatic = createExecutionPreparationAutomation({ prepare });
    automatic.update(preparation);
    await vi.advanceTimersByTimeAsync(350);
    automatic.update({ ...preparation, provider: {} });
    await vi.advanceTimersByTimeAsync(350);
    expect(prepare).toHaveBeenCalledTimes(2);
    automatic.destroy();
  });

  it("invalidates late preparation without starting a concurrent replacement", async () => {
    const held = deferred<void>();
    let signal: AbortSignal | undefined;
    let current: (() => boolean) | undefined;
    const prepare = vi.fn(async (next: AbortSignal, isCurrent: () => boolean) => {
      signal = next;
      current = isCurrent;
      await held.promise;
    });
    const states: string[] = [];
    const automatic = createExecutionPreparationAutomation({
      prepare,
      onState: (state) => states.push(state),
    });
    automatic.update(preparation);
    await vi.advanceTimersByTimeAsync(350);
    automatic.update({ ...preparation, key: "chain8453/safeB/hashB/wireB/payerB/scope2" });
    expect(signal?.aborted).toBe(true);
    expect(current?.()).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(prepare).toHaveBeenCalledTimes(1);
    held.resolve();
    await vi.advanceTimersByTimeAsync(350);
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(states.filter((state) => state === "prepared")).toHaveLength(1);
    automatic.destroy();
  });

  it("stops on refusal and only an explicit retry rearms the same context", async () => {
    const prepare = vi.fn(async () => {
      throw new Error("synthetic provider URL must not reach callbacks");
    });
    const failure = vi.fn();
    const automatic = createExecutionPreparationAutomation({ prepare, onFailure: failure });
    automatic.update(preparation);
    await vi.advanceTimersByTimeAsync(100_000);
    automatic.update({ ...preparation });
    await vi.advanceTimersByTimeAsync(100_000);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(failure.mock.calls).toEqual([["failed"]]);
    expect(automatic.retry()).toBe(true);
    await vi.advanceTimersByTimeAsync(350);
    expect(prepare).toHaveBeenCalledTimes(2);
    automatic.destroy();
  });

  it("aborts the deadline but cannot release an unsettled provider operation", async () => {
    const held = deferred<void>();
    let signal: AbortSignal | undefined;
    const prepare = vi.fn(async (next: AbortSignal) => {
      signal = next;
      await held.promise;
    });
    const failure = vi.fn();
    const automatic = createExecutionPreparationAutomation({ prepare, onFailure: failure });
    automatic.update(preparation);
    await vi.advanceTimersByTimeAsync(25_350);
    expect(signal?.aborted).toBe(true);
    expect(failure.mock.calls).toEqual([["timeout"]]);
    expect(automatic.retry()).toBe(false);
    automatic.update({ ...preparation, key: "replacement" });
    await vi.advanceTimersByTimeAsync(100_000);
    expect(prepare).toHaveBeenCalledTimes(1);
    held.reject(new Error("late provider failure"));
    await vi.advanceTimersByTimeAsync(350);
    expect(prepare).toHaveBeenCalledTimes(2);
    automatic.destroy();
  });

  it("destroy releases the preparation deadline even if an uncancellable wallet read never settles", async () => {
    const held = deferred<void>();
    const failure = vi.fn();
    const automatic = createExecutionPreparationAutomation({
      prepare: async () => held.promise,
      onFailure: failure,
    });
    automatic.update(preparation);
    await vi.advanceTimersByTimeAsync(350);
    automatic.destroy();
    expect(vi.getTimerCount()).toBe(0);
    held.reject(new Error("late destroyed provider rejection"));
    await vi.advanceTimersByTimeAsync(0);
    expect(failure).not.toHaveBeenCalled();
  });

  it("retains prepared context across harmless rerenders and cancels pending timers on destroy", async () => {
    const prepare = vi.fn(async () => {});
    const automatic = createExecutionPreparationAutomation({ prepare });
    automatic.update({ ...preparation, prepared: true });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(prepare).not.toHaveBeenCalled();
    automatic.update({ ...preparation, prepared: false });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(prepare).not.toHaveBeenCalled();
    automatic.update({ ...preparation, key: "new" });
    automatic.destroy();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(prepare).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("accepted submission outcome monitoring", () => {
  it("checks immediately, polls with increasing gaps, and refreshes verified assets once", async () => {
    const calls: number[] = [];
    const verified = vi.fn();
    const check = vi.fn(async (): Promise<SubmissionOutcome> => {
      calls.push(performance.now());
      return calls.length === 3 ? "included" : "pending";
    });
    const monitor = createSubmissionMonitor({ check, onVerified: verified });
    monitor.update(submission);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(4999);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(3);
    monitor.update({ ...submission, status: "included" });
    await vi.advanceTimersByTimeAsync(100_000);
    expect(check).toHaveBeenCalledTimes(3);
    expect(verified.mock.calls).toEqual([[submission.key]]);
    expect(monitor.retry()).toBe(false);
    monitor.destroy();
  });

  it.each(["unverified", "inner-failure", "reverted"] as const)(
    "stops on %s without claiming success",
    async (outcome) => {
      const check = vi.fn(async () => outcome);
      const verified = vi.fn();
      const monitor = createSubmissionMonitor({ check, onVerified: verified });
      monitor.update(submission);
      await vi.advanceTimersByTimeAsync(100_000);
      expect(check).toHaveBeenCalledTimes(1);
      expect(verified).not.toHaveBeenCalled();
      monitor.destroy();
    },
  );

  it("allows one restored-hash read but never turns absent original-plan evidence into success", async () => {
    const check = vi.fn(async () => "unverified" as const);
    const verified = vi.fn();
    const monitor = createSubmissionMonitor({ check, onVerified: verified });
    monitor.update({ ...submission, status: "unverified" });
    await vi.advanceTimersByTimeAsync(100_000);
    expect(check).toHaveBeenCalledTimes(1);
    expect(verified).not.toHaveBeenCalled();
    monitor.destroy();
  });

  it("bounds pending checks to six, without converting absence into failure", async () => {
    const check = vi.fn(async () => "pending" as const);
    const failure = vi.fn();
    const monitor = createSubmissionMonitor({ check, onFailure: failure });
    monitor.update(submission);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(check).toHaveBeenCalledTimes(6);
    expect(failure).not.toHaveBeenCalled();
    monitor.update({ ...submission });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(check).toHaveBeenCalledTimes(6);
    expect(monitor.retry()).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(check).toHaveBeenCalledTimes(7);
    monitor.destroy();
  });

  it("pauses while hidden and resumes only the remaining original sixty-second budget", async () => {
    const check = vi.fn(async () => "pending" as const);
    const monitor = createSubmissionMonitor({ check });
    monitor.update(submission);
    await vi.advanceTimersByTimeAsync(0);
    monitor.update({ ...submission, foreground: false });
    await vi.advanceTimersByTimeAsync(59_000);
    expect(check).toHaveBeenCalledTimes(1);
    monitor.update(submission);
    await vi.advanceTimersByTimeAsync(0);
    expect(check).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(check).toHaveBeenCalledTimes(2);
    monitor.update({ ...submission, foreground: false });
    monitor.update(submission);
    await vi.advanceTimersByTimeAsync(100_000);
    expect(check).toHaveBeenCalledTimes(2);
    monitor.destroy();
  });

  it("synchronously pauses pending checks without extending the original window or check budget", async () => {
    const calls: number[] = [];
    const check = vi.fn(async () => {
      calls.push(performance.now());
      return "pending" as const;
    });
    const states: string[] = [];
    const monitor = createSubmissionMonitor({ check, onState: (state) => states.push(state) });
    monitor.update(submission);
    await vi.advanceTimersByTimeAsync(0);
    monitor.pause();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(check).toHaveBeenCalledTimes(1);
    monitor.update(submission);
    await vi.advanceTimersByTimeAsync(0);
    expect(check).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(70_000);
    expect(calls).toEqual([0, 30_000, 35_000, 45_000, 55_000]);
    monitor.pause();
    expect(states.at(-1)).toBe("stopped");
    monitor.update(submission);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(check).toHaveBeenCalledTimes(5);
    expect(monitor.retry()).toBe(true);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(check).toHaveBeenCalledTimes(11);
    monitor.destroy();
  });

  it("synchronously cancels a held read before a render update and rejects its late verified result", async () => {
    const held = deferred<SubmissionOutcome>();
    let signal: AbortSignal | undefined;
    let isCurrent: (() => boolean) | undefined;
    const check = vi
      .fn(
        async (
          _key: string,
          _signal: AbortSignal,
          _current: () => boolean,
        ): Promise<SubmissionOutcome> => "pending",
      )
      .mockImplementationOnce(async (_key, next, current) => {
        signal = next;
        isCurrent = current;
        return held.promise;
      });
    const verified = vi.fn();
    const monitor = createSubmissionMonitor({ check, onVerified: verified });
    monitor.update(submission);
    await vi.advanceTimersByTimeAsync(0);
    monitor.pause();
    expect(signal?.aborted).toBe(true);
    expect(isCurrent?.()).toBe(false);
    monitor.update(submission);
    await vi.advanceTimersByTimeAsync(1000);
    expect(check).toHaveBeenCalledTimes(1);
    held.resolve("included");
    await vi.advanceTimersByTimeAsync(0);
    expect(verified).not.toHaveBeenCalled();
    expect(check).toHaveBeenCalledTimes(2);
    monitor.destroy();
  });

  it("keeps prepared and terminal states when the visibility boundary pauses them", async () => {
    const prepare = vi.fn(async () => {});
    const preparationStates: string[] = [];
    const automatic = createExecutionPreparationAutomation({
      prepare,
      onState: (state) => preparationStates.push(state),
    });
    automatic.update({ ...preparation, prepared: true });
    automatic.pause();
    expect(preparationStates).toEqual(["prepared"]);
    const check = vi.fn(async () => "pending" as const);
    const submissionStates: string[] = [];
    const verified = vi.fn();
    const monitor = createSubmissionMonitor({
      check,
      onState: (state) => submissionStates.push(state),
      onVerified: verified,
    });
    monitor.update({ ...submission, status: "included" });
    monitor.pause();
    expect(submissionStates).toEqual(["stopped"]);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(prepare).not.toHaveBeenCalled();
    expect(check).not.toHaveBeenCalled();
    expect(verified.mock.calls).toEqual([[submission.key]]);
    automatic.destroy();
    monitor.destroy();
  });

  it("aborts hidden reads and ignores their late result before resuming", async () => {
    const held = deferred<SubmissionOutcome>();
    let signal: AbortSignal | undefined;
    const check = vi
      .fn(async (_key: string, _signal: AbortSignal): Promise<SubmissionOutcome> => "pending")
      .mockImplementationOnce(async (_key: string, next: AbortSignal) => {
        signal = next;
        return held.promise;
      });
    const verified = vi.fn();
    const monitor = createSubmissionMonitor({ check, onVerified: verified });
    monitor.update(submission);
    await vi.advanceTimersByTimeAsync(0);
    monitor.update({ ...submission, foreground: false });
    expect(signal?.aborted).toBe(true);
    monitor.update(submission);
    await vi.advanceTimersByTimeAsync(1000);
    expect(check).toHaveBeenCalledTimes(1);
    held.resolve("included");
    await vi.advanceTimersByTimeAsync(0);
    expect(verified).not.toHaveBeenCalled();
    expect(check).toHaveBeenCalledTimes(2);
    monitor.destroy();
  });

  it("does not check during an open wallet request and never queues multiple replacements", async () => {
    const check = vi.fn(async () => "pending" as const);
    const monitor = createSubmissionMonitor({ check });
    monitor.update({ ...submission, blocked: true });
    await vi.advanceTimersByTimeAsync(2000);
    expect(check).not.toHaveBeenCalled();
    monitor.update(submission);
    await vi.advanceTimersByTimeAsync(0);
    expect(check).toHaveBeenCalledTimes(1);
    monitor.destroy();
  });

  it("rejects late cross-chain/hash results and only refreshes the current reference", async () => {
    const held = deferred<SubmissionOutcome>();
    let isCurrent: (() => boolean) | undefined;
    const check = vi.fn(async (_key: string, _signal: AbortSignal, current: () => boolean) => {
      isCurrent = current;
      return held.promise;
    });
    const verified = vi.fn();
    const monitor = createSubmissionMonitor({ check, onVerified: verified });
    monitor.update(submission);
    await vi.advanceTimersByTimeAsync(0);
    monitor.update({ ...submission, key: "8453:anotherSafe:anotherHash" });
    expect(isCurrent?.()).toBe(false);
    held.resolve("included");
    await vi.advanceTimersByTimeAsync(0);
    expect(check).toHaveBeenCalledTimes(2);
    expect(verified.mock.calls).toEqual([["8453:anotherSafe:anotherHash"]]);
    monitor.destroy();
  });

  it("stops on transport error with fixed failure metadata and no autonomous retry", async () => {
    const check = vi.fn(async () => {
      throw new Error("https://provider.invalid/secret");
    });
    const failure = vi.fn();
    const monitor = createSubmissionMonitor({ check, onFailure: failure });
    monitor.update(submission);
    await vi.advanceTimersByTimeAsync(100_000);
    expect(check).toHaveBeenCalledTimes(1);
    expect(failure.mock.calls).toEqual([["failed"]]);
    monitor.destroy();
  });

  it("caps a hanging read, retains the occupied slot and drops late failure after destruction", async () => {
    const held = deferred<SubmissionOutcome>();
    const check = vi.fn(async () => held.promise);
    const failure = vi.fn();
    const verified = vi.fn();
    const monitor = createSubmissionMonitor({ check, onFailure: failure, onVerified: verified });
    monitor.update(submission);
    await vi.advanceTimersByTimeAsync(25_000);
    expect(failure.mock.calls).toEqual([["timeout"]]);
    expect(monitor.retry()).toBe(false);
    monitor.destroy();
    held.reject(new Error("late"));
    await vi.advanceTimersByTimeAsync(100_000);
    expect(failure).toHaveBeenCalledTimes(1);
    expect(verified).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("destroy releases the read deadline before a physical network operation settles", async () => {
    const held = deferred<SubmissionOutcome>();
    const failure = vi.fn();
    const monitor = createSubmissionMonitor({
      check: async () => held.promise,
      onFailure: failure,
    });
    monitor.update(submission);
    await vi.advanceTimersByTimeAsync(0);
    monitor.destroy();
    expect(vi.getTimerCount()).toBe(0);
    held.reject(new Error("late destroyed network rejection"));
    await vi.advanceTimersByTimeAsync(0);
    expect(failure).not.toHaveBeenCalled();
  });

  it("a manual unverified observation stops polling and rejects a late included result", async () => {
    const held = deferred<SubmissionOutcome>();
    const verified = vi.fn();
    const monitor = createSubmissionMonitor({
      check: async () => held.promise,
      onVerified: verified,
    });
    monitor.update(submission);
    await vi.advanceTimersByTimeAsync(0);
    monitor.update({ ...submission, status: "unverified" });
    expect(monitor.retry()).toBe(false);
    held.resolve("included");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(verified).not.toHaveBeenCalled();
    expect(monitor.retry()).toBe(true);
    monitor.destroy();
  });

  it("stops immediately on an externally verified terminal status and emits once per exact current reference", async () => {
    const check = vi.fn(async () => "pending" as const);
    const verified = vi.fn();
    const monitor = createSubmissionMonitor({ check, onVerified: verified });
    monitor.update({ ...submission, status: "included" });
    monitor.update({ ...submission, status: "included" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(check).not.toHaveBeenCalled();
    expect(verified.mock.calls).toEqual([[submission.key]]);
    monitor.update({ ...submission, key: "different-current-reference", status: "included" });
    expect(verified).toHaveBeenCalledTimes(2);
    monitor.destroy();
  });
});
