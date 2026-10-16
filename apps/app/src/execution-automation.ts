/** Read scheduling only. Signing, sending and authoritative validation remain with App/SDK. */
export const EXECUTION_AUTOMATION_LIMITS = Object.freeze({
  preparationDebounceMs: 350,
  preparationTimeoutMs: 25_000,
  submissionWindowMs: 60_000,
  submissionMaxChecks: 6,
  submissionTimeoutMs: 25_000,
});
export type ExecutionAutomationFailure = "failed" | "timeout";
export type PreparationAutomationState =
  | "idle"
  | "scheduled"
  | "checking"
  | "prepared"
  | "failed"
  | "paused";
export interface PreparationAutomationContext {
  /** Exact canonical proposal, complete approval records, payer and scope identity. */
  key: string;
  /** Provider object identity is independent of extension-supplied names. */
  provider: object;
  ready: boolean;
  /** Foreign work only: the automatic preparation must not block/cancel itself. */
  blocked: boolean;
  foreground: boolean;
  prepared?: boolean;
}

export function createExecutionPreparationAutomation(options: {
  prepare(signal: AbortSignal, isCurrent: () => boolean): Promise<void>;
  onFailure?(reason: ExecutionAutomationFailure): void;
  onState?(state: PreparationAutomationState): void;
}) {
  let current: PreparationAutomationContext | undefined;
  let attempted = false;
  let destroyed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: AbortController | undefined;
  let activeDeadline: ReturnType<typeof setTimeout> | undefined;
  let state: PreparationAutomationState = "idle";
  function publish(next: PreparationAutomationState) {
    if (!destroyed && next !== state) {
      state = next;
      options.onState?.(next);
    }
  }
  function clearTimer() {
    clearTimeout(timer);
    timer = undefined;
  }
  function stopActive() {
    active?.abort();
    clearTimeout(activeDeadline);
    activeDeadline = undefined;
  }
  function eligible(context: PreparationAutomationContext) {
    return context.ready && context.foreground && !context.blocked && !context.prepared;
  }
  function schedule() {
    const context = current;
    if (destroyed || !context || active || timer || attempted || !eligible(context)) return;
    publish("scheduled");
    timer = setTimeout(() => {
      timer = undefined;
      if (destroyed || current !== context || !eligible(context)) return;
      attempted = true;
      const control = new AbortController();
      active = control;
      const isCurrent = () => !destroyed && current === context && !control.signal.aborted;
      const deadline = setTimeout(() => {
        if (!isCurrent()) return;
        control.abort();
        publish("failed");
        options.onFailure?.("timeout");
      }, EXECUTION_AUTOMATION_LIMITS.preparationTimeoutMs);
      activeDeadline = deadline;
      publish("checking");
      // Keep the occupied slot until the real callback settles, even after timeout/cancellation.
      void Promise.resolve()
        .then(() => {
          if (!isCurrent()) return;
          return options.prepare(control.signal, isCurrent);
        })
        .then(() => {
          if (isCurrent()) publish("prepared");
        })
        .catch(() => {
          if (!isCurrent()) return;
          publish("failed");
          options.onFailure?.("failed");
        })
        .finally(() => {
          clearTimeout(deadline);
          if (activeDeadline === deadline) activeDeadline = undefined;
          if (active === control) active = undefined;
          schedule();
        });
    }, EXECUTION_AUTOMATION_LIMITS.preparationDebounceMs);
  }
  return {
    update(input: PreparationAutomationContext | undefined) {
      if (destroyed) return;
      const same =
        input && current && input.key === current.key && input.provider === current.provider;
      if (!same) {
        clearTimer();
        stopActive();
        attempted = false;
        current = input ? { ...input } : undefined;
      } else if (current && input) {
        // Preserve the captured identity for in-flight work; gates can change without rearming it.
        Object.assign(current, input);
      }
      if (!current) publish("idle");
      else if (current.prepared) {
        clearTimer();
        stopActive();
        attempted = true;
        publish("prepared");
      } else if (!eligible(current)) {
        clearTimer();
        stopActive();
        publish("paused");
      }
      schedule();
    },
    pause() {
      if (destroyed || !current) return;
      current.foreground = false;
      clearTimer();
      stopActive();
      if (!current.prepared) publish("paused");
    },
    retry() {
      if (destroyed || active || !current || !eligible(current)) return false;
      attempted = false;
      clearTimer();
      schedule();
      return true;
    },
    destroy() {
      destroyed = true;
      clearTimer();
      stopActive();
      current = undefined;
    },
  };
}

export type SubmissionOutcome =
  | "pending"
  | "included"
  | "inner-failure"
  | "reverted"
  | "unverified";
export type SubmissionMonitorState = "idle" | "checking" | "waiting" | "paused" | "stopped";
export interface SubmissionMonitorContext {
  /** Exact chain, Safe and accepted transaction hash, never a proposal hash alone. */
  key: string;
  status: SubmissionOutcome;
  foreground: boolean;
  blocked: boolean;
}
const submissionDelays = [2_000, 5_000, 10_000, 10_000, 10_000];

export function createSubmissionMonitor(options: {
  check(key: string, signal: AbortSignal, isCurrent: () => boolean): Promise<SubmissionOutcome>;
  /** Only an SDK-verified included outcome may be supplied; no source/index claims. */
  onVerified?(key: string): void;
  onFailure?(reason: ExecutionAutomationFailure): void;
  onState?(state: SubmissionMonitorState): void;
}) {
  let current: SubmissionMonitorContext | undefined;
  let destroyed = false;
  let stopped = false;
  let verified = false;
  let checks = 0;
  let expires = 0;
  let due = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: AbortController | undefined;
  let activeDeadline: ReturnType<typeof setTimeout> | undefined;
  let state: SubmissionMonitorState = "idle";
  function publish(next: SubmissionMonitorState) {
    if (!destroyed && next !== state) {
      state = next;
      options.onState?.(next);
    }
  }
  function clearTimer() {
    clearTimeout(timer);
    timer = undefined;
  }
  function stopActive() {
    active?.abort();
    clearTimeout(activeDeadline);
    activeDeadline = undefined;
  }
  function markVerified(context: SubmissionMonitorContext) {
    if (!verified) {
      verified = true;
      options.onVerified?.(context.key);
    }
  }
  function schedule() {
    const context = current;
    if (destroyed || !context || active || timer || stopped) return;
    if (!context.foreground || context.blocked) {
      publish("paused");
      return;
    }
    if (checks >= EXECUTION_AUTOMATION_LIMITS.submissionMaxChecks || performance.now() >= expires) {
      stopped = true;
      publish("stopped");
      return;
    }
    publish("waiting");
    timer = setTimeout(
      () => {
        timer = undefined;
        if (destroyed || current !== context || !context.foreground || context.blocked || stopped)
          return;
        const remaining = expires - performance.now();
        if (remaining <= 0) {
          stopped = true;
          publish("stopped");
          return;
        }
        checks++;
        const control = new AbortController();
        active = control;
        const isCurrent = () => !destroyed && current === context && !control.signal.aborted;
        const deadline = setTimeout(
          () => {
            if (!isCurrent()) return;
            control.abort();
            stopped = true;
            publish("stopped");
            options.onFailure?.("timeout");
          },
          Math.min(EXECUTION_AUTOMATION_LIMITS.submissionTimeoutMs, remaining),
        );
        activeDeadline = deadline;
        publish("checking");
        void Promise.resolve()
          .then(() => {
            if (isCurrent()) return options.check(context.key, control.signal, isCurrent);
          })
          .then((outcome) => {
            if (!isCurrent() || outcome === undefined) return;
            if (outcome === "included") markVerified(context);
            if (outcome !== "pending") {
              stopped = true;
              publish("stopped");
            } else {
              due = performance.now() + (submissionDelays[checks - 1] ?? 10_000);
            }
          })
          .catch(() => {
            if (!isCurrent()) return;
            stopped = true;
            publish("stopped");
            options.onFailure?.("failed");
          })
          .finally(() => {
            clearTimeout(deadline);
            if (activeDeadline === deadline) activeDeadline = undefined;
            if (active === control) active = undefined;
            schedule();
          });
      },
      Math.max(0, Math.min(due - performance.now(), expires - performance.now())),
    );
  }
  return {
    update(input: SubmissionMonitorContext | undefined) {
      if (destroyed) return;
      const becameUnverified =
        input?.key === current?.key &&
        input?.status === "unverified" &&
        current?.status !== "unverified";
      if (input?.key !== current?.key) {
        clearTimer();
        stopActive();
        current = input ? { ...input } : undefined;
        stopped = false;
        verified = false;
        checks = 0;
        due = performance.now();
        expires = due + EXECUTION_AUTOMATION_LIMITS.submissionWindowMs;
      } else if (input && current) {
        Object.assign(current, input);
      }
      if (!current) publish("idle");
      else if (["included", "inner-failure", "reverted"].includes(current.status)) {
        clearTimer();
        stopActive();
        stopped = true;
        if (current.status === "included") markVerified(current);
        publish("stopped");
      } else if (becameUnverified) {
        clearTimer();
        stopActive();
        stopped = true;
        publish("stopped");
      } else if (!current.foreground || current.blocked) {
        clearTimer();
        stopActive();
        publish("paused");
      }
      schedule();
    },
    pause() {
      if (destroyed || !current) return;
      current.foreground = false;
      clearTimer();
      stopActive();
      if (!stopped) publish("paused");
    },
    retry() {
      if (destroyed || !current || active || !current.foreground || current.blocked) return false;
      if (["included", "inner-failure", "reverted"].includes(current.status)) return false;
      clearTimer();
      checks = 0;
      stopped = false;
      due = performance.now();
      expires = due + EXECUTION_AUTOMATION_LIMITS.submissionWindowMs;
      schedule();
      return true;
    },
    destroy() {
      destroyed = true;
      clearTimer();
      stopActive();
      current = undefined;
    },
  };
}
