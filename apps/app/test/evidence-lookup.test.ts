import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { contractAbiEvidenceSchema, normalizeContractAbi } from "@safu/core";
import { numberToHex } from "viem";
import { api, AppError } from "../src/api.js";
import {
  implementationPacket,
  target as implementationTarget,
} from "./implementation-abi-fixture.js";

let read: (typeof import("../src/evidence-lookup.js"))["readContractEvidence"];
let implementations: (typeof import("../src/evidence-lookup.js"))["readImplementationEvidence"];
let selectors: (typeof import("../src/evidence-lookup.js"))["readSelectorEvidence"];
const address = "0x1111111111111111111111111111111111111111";
const hash = `0x${"11".repeat(32)}`;
function evidence(chainId = 1, target = address, blockNumber = "1") {
  return contractAbiEvidenceSchema.parse({
    ...normalizeContractAbi([{ type: "function", name: "run", inputs: [] }]),
    schemaVersion: "safu.contract-abi.v1",
    chainId,
    address: target,
    blockNumber,
    blockHash: hash,
    runtimeCodeHash: hash,
    source: {
      provider: "sourcify",
      matchId: "1",
      runtimeMatch: "exact_match",
      retrievedAt: "2026-10-16T00:00:00Z",
    },
  });
}
function deferred<T>() {
  let finish: ((value: T) => void) | undefined;
  const promise = new Promise<T>((done) => {
    finish = done;
  });
  return {
    promise,
    finish(value: T) {
      if (!finish) throw new Error("Missing resolver");
      finish(value);
    },
  };
}
beforeEach(async () => {
  vi.resetModules();
  // The API singleton below remains the same instance across the dynamically reset cache module.
  vi.doMock("../src/api.js", () => ({ api, AppError }));
  ({
    readContractEvidence: read,
    readImplementationEvidence: implementations,
    readSelectorEvidence: selectors,
  } = await import("../src/evidence-lookup.js"));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.doUnmock("../src/api.js");
});

describe("bounded display evidence cache", () => {
  it("caches implementation evidence separately and binds its signed target", async () => {
    const load = vi.spyOn(api, "implementationAbi").mockResolvedValue(implementationPacket());
    const signal = new AbortController().signal;
    expect((await implementations(1, implementationTarget, signal)).implementation).toBe(
      implementationPacket().implementation,
    );
    await implementations(1, implementationTarget, signal);
    expect(load).toHaveBeenCalledTimes(1);
    load.mockResolvedValue(implementationPacket(1, numberToHex(2, { size: 20 })));
    await expect(implementations(1, implementationTarget, signal, true)).rejects.toThrow(
      /does not match/,
    );
  });

  it("deduplicates an exact contract/chain without letting one subscriber abort the other", async () => {
    const held = deferred<ReturnType<typeof evidence>>();
    const load = vi.spyOn(api, "contractAbi").mockReturnValue(held.promise);
    const a = new AbortController(),
      b = new AbortController();
    const first = read(1, address, a.signal),
      second = read(1, address, b.signal);
    const caught = first.catch((error: unknown) => error);
    await Promise.resolve();
    await Promise.resolve();
    expect(load).toHaveBeenCalledTimes(1);
    a.abort(new Error("cancelled"));
    expect(await caught).toBe(a.signal.reason);
    expect(load.mock.calls[0]?.[2].aborted).toBe(false);
    held.finish(evidence());
    const accepted = await second;
    accepted.functions[0]?.inputNames.push("changed locally");
    expect((await read(1, address, b.signal)).functions[0]?.inputNames).toEqual([]);
    expect(load).toHaveBeenCalledTimes(1);
  });
  it("settles all subscribers at the shared deadline even if the loader ignores abort", async () => {
    const deadline = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      expect(ms).toBe(25_000);
      return deadline.signal;
    });
    const held = deferred<ReturnType<typeof evidence>>();
    const load = vi
      .spyOn(api, "contractAbi")
      .mockReturnValueOnce(held.promise)
      .mockResolvedValue(evidence(1, address, "2"));
    const controller = new AbortController();
    const failed = read(1, address, controller.signal).catch((error: unknown) => error);
    await Promise.resolve();
    await Promise.resolve();
    const reason = new Error("actual deadline");
    deadline.abort(reason);
    expect(await failed).toBe(reason);
    vi.mocked(AbortSignal.timeout).mockRestore();
    expect((await read(1, address, controller.signal)).blockNumber).toBe("2");
    held.finish(evidence());
    await Promise.resolve();
    await Promise.resolve();
    expect((await read(1, address, controller.signal)).blockNumber).toBe("2");
    expect(load).toHaveBeenCalledTimes(2);
  });
  it("aborts an abandoned loader and does not let its late completion replace a new result", async () => {
    const held = deferred<ReturnType<typeof evidence>>();
    const load = vi
      .spyOn(api, "contractAbi")
      .mockReturnValueOnce(held.promise)
      .mockResolvedValue(evidence(1, address, "2"));
    const controller = new AbortController();
    const first = read(1, address, controller.signal).catch((error: unknown) => error);
    await Promise.resolve();
    await Promise.resolve();
    controller.abort();
    await first;
    expect(load.mock.calls[0]?.[2].aborted).toBe(true);
    const active = new AbortController();
    expect((await read(1, address, active.signal)).blockNumber).toBe("2");
    held.finish(evidence());
    await Promise.resolve();
    await Promise.resolve();
    expect((await read(1, address, active.signal)).blockNumber).toBe("2");
  });
  it("caps eight active ABI requests without evicting their controllers", async () => {
    const load = vi.spyOn(api, "contractAbi").mockImplementation(() => new Promise(() => {}));
    const controller = new AbortController();
    const tasks = Array.from({ length: 8 }, (_, index) =>
      read(1, numberToHex(index + 1, { size: 20 }), controller.signal),
    );
    const finished = Promise.allSettled(tasks);
    await Promise.resolve();
    await Promise.resolve();
    await expect(read(1, numberToHex(9, { size: 20 }), controller.signal)).rejects.toThrow(/busy/);
    expect(load).toHaveBeenCalledTimes(8);
    controller.abort();
    expect((await finished).every((result) => result.status === "rejected")).toBe(true);
  });
  it("keeps successful results for60s and safe failures for30s; Refresh bypasses either", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-16T00:00:00Z"));
    const controller = new AbortController();
    const load = vi.spyOn(api, "contractAbi").mockResolvedValue(evidence());
    await read(1, address, controller.signal);
    vi.setSystemTime(Date.now() + 59_999);
    await read(1, address, controller.signal);
    expect(load).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 1);
    await read(1, address, controller.signal);
    expect(load).toHaveBeenCalledTimes(2);
    load.mockRejectedValue(new AppError("Unavailable"));
    await expect(read(1, address, controller.signal, true)).rejects.toThrow("Unavailable");
    await expect(read(1, address, controller.signal)).rejects.toThrow("Unavailable");
    expect(load).toHaveBeenCalledTimes(3);
    vi.setSystemTime(Date.now() + 30_000);
    await expect(read(1, address, controller.signal)).rejects.toThrow("Unavailable");
    expect(load).toHaveBeenCalledTimes(4);
    load.mockResolvedValue(evidence());
    await read(1, address, controller.signal, true);
    expect(load).toHaveBeenCalledTimes(5);
  });
  it("separates chain/address keys and refuses a substituted context", async () => {
    const load = vi
      .spyOn(api, "contractAbi")
      .mockImplementation(async (chainId, target) => evidence(chainId, target));
    const controller = new AbortController();
    await read(1, address, controller.signal);
    await read(2, address, controller.signal);
    expect(load).toHaveBeenCalledTimes(2);
    load.mockResolvedValue(evidence(1));
    await expect(read(2, address, controller.signal, true)).rejects.toThrow(/does not match/);
  });
  it("starts no work for invalid or already aborted inputs, including abort before the queued phase", async () => {
    const load = vi.spyOn(api, "contractAbi");
    const controller = new AbortController();
    controller.abort();
    await expect(read(1, address, controller.signal)).rejects.toBe(controller.signal.reason);
    await expect(read(0, address, new AbortController().signal)).rejects.toThrow(/valid network/);
    const queued = new AbortController();
    const result = read(1, address, queued.signal).catch((error: unknown) => error);
    queued.abort();
    await result;
    expect(load).not.toHaveBeenCalled();
  });
  it("normalizes selectors, bounds their directory separately and never transmits calldata", async () => {
    const load = vi.spyOn(api, "functionSignatures").mockResolvedValue({
      schemaVersion: "safu.function-signatures.v1",
      selector: "0xabcdef01",
      signatures: [],
      source: "4byte.directory",
      retrievedAt: "2026-10-16T00:00:00Z",
      complete: true,
    });
    const signal = new AbortController().signal;
    await selectors("0xABCDEF01", signal);
    await selectors("0xabcdef01", signal);
    expect(load).toHaveBeenCalledTimes(1);
    expect(load.mock.calls[0]?.[0]).toBe("0xabcdef01");
    await expect(selectors("0xabcdef0100", signal)).rejects.toThrow(/four-byte/);
  });
  it("caps32 active selector readers independently of the eight ABI slots", async () => {
    const directory = vi
      .spyOn(api, "functionSignatures")
      .mockImplementation(() => new Promise(() => {}));
    const contracts = vi.spyOn(api, "contractAbi").mockResolvedValue(evidence());
    const controller = new AbortController();
    const work = Array.from({ length: 32 }, (_, index) =>
      selectors(numberToHex(index, { size: 4 }), controller.signal),
    );
    const settled = Promise.allSettled(work);
    await Promise.resolve();
    await Promise.resolve();
    await expect(selectors(numberToHex(32, { size: 4 }), controller.signal)).rejects.toThrow(
      /busy/,
    );
    expect(directory).toHaveBeenCalledTimes(32);
    await read(1, address, controller.signal);
    expect(contracts).toHaveBeenCalledTimes(1);
    controller.abort();
    expect((await settled).every((result) => result.status === "rejected")).toBe(true);
  });
});
