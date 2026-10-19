import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waitForResponseFinished } from "./response-settlement-fixture.js";

const phase = "contract ABI token discovery";

function deferredResponse() {
  let resolve: ((value: null) => void) | undefined;
  let reject: ((failure: Error) => void) | undefined;
  const promise = new Promise<null>((accept, refuse) => {
    resolve = accept;
    reject = refuse;
  });
  if (!resolve || !reject) throw new Error("Response control was not initialized");
  return { promise, resolve, reject };
}

describe("bounded browser response settlement", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });

  it("requires terminal completion and clears its timer on success", async () => {
    const terminal = deferredResponse();
    const finished = vi.fn(() => terminal.promise);
    const pending = waitForResponseFinished({ finished }, phase);
    expect(finished).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);
    terminal.resolve(null);
    expect(await pending).toBeNull();
  });

  it("preserves an Error result so the caller's null assertion still refuses it", async () => {
    const failure = new Error("response failed");
    const result = await waitForResponseFinished(
      { finished: () => Promise.resolve(failure) },
      phase,
    );
    expect(result).toBe(failure);
    expect(result).not.toBeNull();
  });

  it("propagates terminal rejection without retrying", async () => {
    const failure = new Error("target closed");
    const finished = vi.fn(() => Promise.reject(failure));
    await expect(waitForResponseFinished({ finished }, phase)).rejects.toBe(failure);
    expect(finished).toHaveBeenCalledTimes(1);
  });

  it("bounds a never-settling response at exactly ten seconds", async () => {
    const terminal = deferredResponse();
    const finished = vi.fn(() => terminal.promise);
    const pending = waitForResponseFinished({ finished }, phase);
    let rejected = false;
    const observed = pending.catch((failure: unknown) => {
      rejected = true;
      return failure;
    });
    await vi.advanceTimersByTimeAsync(9_999);
    expect(rejected).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await observed).toEqual(
      new Error("Response settlement timed out after 10000 ms: contract ABI token discovery"),
    );
    expect(finished).toHaveBeenCalledTimes(1);
    // Late rejection remains observed by the race; it cannot change the timeout outcome.
    terminal.reject(new Error("late browser failure"));
    await Promise.resolve();
  });

  it("keeps independent deadlines when another response finishes", async () => {
    const terminal = deferredResponse();
    const stalled = waitForResponseFinished({ finished: () => terminal.promise }, phase);
    const refused = expect(stalled).rejects.toThrow("Response settlement timed out");
    expect(
      await waitForResponseFinished({ finished: () => Promise.resolve(null) }, phase),
    ).toBeNull();
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(10_000);
    await refused;
  });

  it("does not leave a timer when calling finished throws synchronously", async () => {
    const failure = new Error("closed response");
    await expect(
      waitForResponseFinished(
        {
          finished() {
            throw failure;
          },
        },
        phase,
      ),
    ).rejects.toBe(failure);
  });
});
