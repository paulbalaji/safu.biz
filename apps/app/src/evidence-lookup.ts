import type { ContractAbiEvidence } from "@safu/core";
import type { ImplementationAbiEvidence } from "@safu/core/implementation-abi";
import { zeroAddress } from "viem";
import { api, AppError } from "./api.js";
import { safeAddress } from "./proposals.js";

const SUCCESS_MS = 60_000;
const FAILURE_MS = 30_000;
type DirectoryEvidence = Awaited<ReturnType<typeof api.functionSignatures>>;
type Entry<T> =
  | { state: "ready"; value: T; expires: number }
  | { state: "failed"; error: AppError; expires: number }
  | { state: "loading"; controller: AbortController; promise: Promise<T>; readers: number };
const contracts = new Map<string, Entry<ContractAbiEvidence>>();
const implementations = new Map<string, Entry<ImplementationAbiEvidence>>();
const selectors = new Map<string, Entry<DirectoryEvidence>>();

function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((finish, fail) => {
    function stop() {
      fail(signal.reason);
    }
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    work.then(
      (value) => {
        signal.removeEventListener("abort", stop);
        if (!signal.aborted) finish(value);
      },
      (failure: unknown) => {
        signal.removeEventListener("abort", stop);
        fail(failure);
      },
    );
  });
}

function available<T>(cache: Map<string, Entry<T>>, maximum: number) {
  if (cache.size < maximum) return;
  for (const [key, entry] of cache) {
    if (entry.state !== "loading") {
      cache.delete(key);
      return;
    }
  }
  throw new AppError("Transaction details are busy. Try again shortly.");
}

/** Small shared display-evidence cache. It grants no transaction authority. */
async function read<T>(
  cache: Map<string, Entry<T>>,
  maximum: number,
  key: string,
  load: (signal: AbortSignal) => Promise<T>,
  signal: AbortSignal,
  refresh: boolean,
): Promise<T> {
  signal.throwIfAborted();
  let entry = cache.get(key);
  if (entry && entry.state !== "loading") {
    if (
      !refresh &&
      entry.expires > Date.now() &&
      entry.expires <= Date.now() + (entry.state === "failed" ? FAILURE_MS : SUCCESS_MS)
    ) {
      if (entry.state === "failed") throw entry.error;
      return structuredClone(entry.value);
    }
    cache.delete(key);
    entry = undefined;
  }
  if (!entry) {
    available(cache, maximum);
    const controller = new AbortController();
    const deadline = AbortSignal.any([controller.signal, AbortSignal.timeout(25_000)]);
    const loading: Extract<Entry<T>, { state: "loading" }> = {
      state: "loading",
      controller,
      readers: 0,
      promise: Promise.resolve().then(async () => {
        deadline.throwIfAborted();
        try {
          const value = await abortable(
            Promise.resolve().then(() => {
              deadline.throwIfAborted();
              return load(deadline);
            }),
            deadline,
          );
          deadline.throwIfAborted();
          if (cache.get(key) === loading)
            cache.set(key, { state: "ready", value, expires: Date.now() + SUCCESS_MS });
          return value;
        } catch (failure) {
          if (deadline.aborted) {
            if (cache.get(key) === loading) cache.delete(key);
            throw deadline.reason;
          }
          const error =
            failure instanceof AppError
              ? failure
              : new AppError("Transaction details could not be loaded. Try again later.");
          if (cache.get(key) === loading)
            cache.set(key, { state: "failed", error, expires: Date.now() + FAILURE_MS });
          throw error;
        }
      }),
    };
    entry = loading;
    cache.set(key, loading);
  }
  const pending = entry;
  pending.readers += 1;
  return new Promise<T>((resolve, reject) => {
    let finished = false;
    function release() {
      if (finished) return false;
      finished = true;
      signal.removeEventListener("abort", abort);
      pending.readers -= 1;
      if (pending.readers === 0 && cache.get(key) === pending) {
        cache.delete(key);
        pending.controller.abort();
      }
      return true;
    }
    function abort() {
      if (release()) reject(signal.reason);
    }
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    pending.promise.then(
      (value) => {
        if (release()) resolve(structuredClone(value));
      },
      (failure: unknown) => {
        if (release()) reject(failure);
      },
    );
  });
}

export function readContractEvidence(
  chainId: number,
  address: string,
  signal: AbortSignal,
  refresh = false,
) {
  const target = safeAddress(address);
  if (!Number.isSafeInteger(chainId) || chainId <= 0 || target === zeroAddress)
    return Promise.reject(new AppError("Choose a valid network and nonzero contract address."));
  return read(
    contracts,
    8,
    `${chainId}:${target}`,
    async (requestSignal) => {
      const evidence = await api.contractAbi(chainId, target, requestSignal);
      if (evidence.chainId !== chainId || evidence.address !== target)
        throw new AppError("The returned ABI does not match this contract and network.");
      return evidence;
    },
    signal,
    refresh,
  );
}

export function readImplementationEvidence(
  chainId: number,
  address: string,
  signal: AbortSignal,
  refresh = false,
) {
  const target = safeAddress(address);
  if (!Number.isSafeInteger(chainId) || chainId <= 0 || target === zeroAddress)
    return Promise.reject(new AppError("Choose a valid network and nonzero contract address."));
  return read(
    implementations,
    8,
    `${chainId}:${target}`,
    async (requestSignal) => {
      const evidence = await api.implementationAbi(chainId, target, requestSignal);
      if (evidence.chainId !== chainId || evidence.target !== target)
        throw new AppError("The implementation ABI evidence does not match this call.");
      return evidence;
    },
    signal,
    refresh,
  );
}

export function readSelectorEvidence(selector: string, signal: AbortSignal, refresh = false) {
  if (!/^0x[\da-fA-F]{8}$/.test(selector))
    return Promise.reject(new AppError("A four-byte function selector is required."));
  const key = selector.toLowerCase();
  return read(
    selectors,
    32,
    key,
    (requestSignal) => api.functionSignatures(key, requestSignal),
    signal,
    refresh,
  );
}
