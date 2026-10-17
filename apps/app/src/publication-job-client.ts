import {
  publicationJobHandleSchema,
  publicationJobResponseSchema,
  publicationJobScopeSchema,
  type PublicationJobResponse,
  type PublicationJobScope,
} from "@safu/core/publication-jobs";
import {
  publisherDeploymentSchema,
  type PublisherDeployment,
} from "@safu/core/publication-coordination";
import { api, AppError } from "./api.js";
import { parsePublicationRecord, type PublishedRecord } from "./publication-discovery.js";
import type { PublishedActivityResult } from "./components/PublishedActivity.js";

const MAX_REQUESTS = 150;
const MAX_DURATION_MS = 300_000;
const retryable = new Set(["busy", "rate_limited", "source_unavailable", "interrupted"]);
class RestartSnapshot extends Error {}
function exhausted() {
  return new AppError(
    "Discovery is still running in the background. Check again to resume its finite window.",
    "publication_discovery_paused",
  );
}
function wait(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, 2000);
    signal.addEventListener("abort", abort, { once: true });
  });
}
async function abortable<T>(action: () => Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let stop = () => {};
  try {
    return await Promise.race([
      Promise.resolve().then(() => {
        signal.throwIfAborted();
        return action();
      }),
      new Promise<never>((_, reject) => {
        stop = () => reject(signal.reason);
        signal.addEventListener("abort", stop, { once: true });
      }),
    ]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}
function result(page: PublicationJobResponse, records: PublishedRecord[]): PublishedActivityResult {
  return {
    chainId: page.scope.chainId,
    safe: page.scope.safe,
    state: page.state,
    coverage: page.coverage,
    records,
    ...(page.reason ? { reason: page.reason } : {}),
  };
}
export interface PublicationJobClientOptions {
  onUpdate?: (value: PublishedActivityResult) => void;
  onRecord?: (record: PublishedRecord) => void;
  wait?: (signal: AbortSignal) => Promise<void>;
}

/** Finite discovery snapshots. Every displayed record remains a candidate for fresh recovery. */
export async function readPublicationJob(
  scopeInput: PublicationJobScope,
  configuredInput: PublisherDeployment,
  signal: AbortSignal,
  options: PublicationJobClientOptions = {},
): Promise<PublishedActivityResult> {
  const scope = publicationJobScopeSchema.parse(scopeInput);
  const configured = publisherDeploymentSchema.parse(configuredInput);
  if (configured.chainId !== scope.chainId)
    throw new AppError("Discovery configuration has another chain.");
  const control = new AbortController();
  const abort = () => control.abort(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) control.abort(signal.reason);
  const started = performance.now();
  const timer = setTimeout(() => control.abort(exhausted()), MAX_DURATION_MS);
  let remaining = MAX_REQUESTS;
  let observed: PublicationJobResponse | undefined;
  const pause = options.wait ?? wait;
  function check() {
    control.signal.throwIfAborted();
    if (remaining <= 0 || performance.now() - started >= MAX_DURATION_MS) throw exhausted();
  }
  async function delayed() {
    check();
    await abortable(() => pause(control.signal), control.signal);
    check();
  }
  function invalidate() {
    if (!observed) return;
    const { anchor: _anchor, ...coverage } = observed.coverage;
    const invalidated = { ...coverage, nextFromBlock: coverage.fromBlock, complete: false };
    options.onUpdate?.({
      ...result(observed, []),
      state: "reorg",
      reason: "reorg",
      coverage: invalidated,
    });
  }
  async function attempt<T>(action: () => Promise<T>): Promise<T> {
    check();
    remaining -= 1;
    try {
      const value = await abortable(action, control.signal);
      control.signal.throwIfAborted();
      if (performance.now() - started >= MAX_DURATION_MS) throw exhausted();
      return value;
    } catch (failure) {
      control.signal.throwIfAborted();
      if (failure instanceof AppError && failure.code === "reorg") {
        invalidate();
        await delayed();
        throw new RestartSnapshot();
      }
      if (failure instanceof AppError && retryable.has(failure.code ?? "")) {
        await delayed();
        return attempt(action);
      }
      throw failure;
    }
  }
  try {
    const handle = publicationJobHandleSchema.parse(
      await attempt(() => api.publicationStart(scope, control.signal)),
    );
    if (JSON.stringify(handle.scope) !== JSON.stringify(scope))
      throw new AppError("The discovery job does not match the requested scope.");
    const deploymentBlock = scope.proposal
      ? configured.approvalPublisher.deploymentBlock
      : configured.proposalPublisher.deploymentBlock;
    let range: { fromBlock: string; toBlock: string } | undefined;
    async function read(offset: number) {
      const page = publicationJobResponseSchema.parse(
        await attempt(() => api.publicationPage(handle, offset, control.signal)),
      );
      const reset =
        page.state === "reorg" &&
        page.offset === 0 &&
        page.records.length === 0 &&
        page.nextOffset === null &&
        page.coverage.nextFromBlock === page.coverage.fromBlock;
      if (
        page.jobId !== handle.jobId ||
        page.expiresAt !== handle.expiresAt ||
        JSON.stringify(page.scope) !== JSON.stringify(handle.scope) ||
        (!reset && page.offset !== offset) ||
        page.offset + page.records.length > 64 ||
        (scope.fromBlock !== undefined && page.coverage.fromBlock !== scope.fromBlock) ||
        BigInt(page.coverage.fromBlock) < BigInt(deploymentBlock) ||
        (range !== undefined &&
          (page.coverage.fromBlock !== range.fromBlock ||
            page.coverage.toBlock !== range.toBlock)) ||
        BigInt(page.coverage.toBlock) - BigInt(page.coverage.fromBlock) + 1n >
          BigInt(configured.policy.maxBlocksPerJob) ||
        (page.nextOffset !== null &&
          (page.nextOffset <= offset || page.nextOffset !== offset + page.records.length))
      )
        throw new AppError("Discovery returned an inconsistent scope, range or pagination cursor.");
      range ??= { fromBlock: page.coverage.fromBlock, toBlock: page.coverage.toBlock };
      return page;
    }
    async function snapshot(): Promise<PublishedActivityResult> {
      check();
      try {
        const first = await read(0);
        observed = first;
        if (first.state === "reorg") {
          invalidate();
          await delayed();
          return snapshot();
        }
        const records = new Map<string, PublishedRecord>();
        async function append(page: PublicationJobResponse) {
          const iterator = page.records.values();
          async function next(): Promise<void> {
            const item = iterator.next();
            if (item.done) return;
            control.signal.throwIfAborted();
            const { status: _status, ...candidate } = item.value;
            const record = await parsePublicationRecord(candidate, configured, control.signal);
            if (record.proposal.safe !== scope.safe || records.has(record.proposal.safeTxHash))
              throw new AppError("Discovery returned another Safe or a repeated proposal.");
            records.set(record.proposal.safeTxHash, record);
            return next();
          }
          await next();
        }
        await append(first);
        async function following(offset: number | null): Promise<void> {
          if (offset === null) return;
          const page = await read(offset);
          if (page.state === "reorg") {
            observed = page;
            invalidate();
            throw new RestartSnapshot();
          }
          if (
            JSON.stringify(page.coverage) !== JSON.stringify(first.coverage) ||
            page.state !== first.state ||
            page.reason !== first.reason
          )
            throw new RestartSnapshot();
          await append(page);
          return following(page.nextOffset);
        }
        // Running jobs change each alarm. Show their bounded first page, then list
        // the whole terminal snapshot once it stops changing, within the same budget.
        if (first.state !== "running") await following(first.nextOffset);
        control.signal.throwIfAborted();
        if (performance.now() - started >= MAX_DURATION_MS) throw exhausted();
        const value = result(first, [...records.values()]);
        options.onUpdate?.(value);
        for (const record of records.values()) options.onRecord?.(record);
        if (first.state !== "running") return value;
        await delayed();
        return snapshot();
      } catch (failure) {
        if (!(failure instanceof RestartSnapshot)) throw failure;
        await delayed();
        return snapshot();
      }
    }
    return await snapshot();
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    control.abort();
  }
}
