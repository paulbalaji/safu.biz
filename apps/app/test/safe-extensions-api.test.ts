import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api.js";

const reference = {
  chainId: 1,
  safe: "0x1111111111111111111111111111111111111111",
  version: "1.3.0",
} as const;
const base = {
  ...reference,
  runtimeIdentity: "not_checked",
  layoutBasis: "reported-version",
} as const;
const complete = {
  ...base,
  status: "complete",
  reportedVersion: "1.3.0",
  blockNumber: "123",
  blockHash: `0x${"ab".repeat(32)}`,
  guard: { status: "observed", address: null },
  fallbackHandler: { status: "observed", address: null },
  modules: { status: "observed", addresses: [], continuation: false },
};
afterEach(() => vi.unstubAllGlobals());

describe("Settings extension API", () => {
  it.each([
    complete,
    { ...complete, status: "partial", guard: { status: "unavailable" } },
    { ...base, status: "unavailable", reason: "header_unavailable" },
    { ...base, status: "unsupported", reason: "unsupported_version", reportedVersion: "2.0.0" },
  ])("accepts a scope-bound $status observation through one GET", async (observation) => {
    const fetcher = vi.fn(async () => Response.json(observation));
    vi.stubGlobal("fetch", fetcher);
    const signal = new AbortController().signal;
    await expect(api.safeExtensions(reference, signal)).resolves.toEqual(observation);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      "/api/safe-extensions?chainId=1&address=0x1111111111111111111111111111111111111111&version=1.3.0",
      { signal },
    );
  });

  it.each([
    { ...complete, chainId: 10 },
    { ...complete, safe: "0x2222222222222222222222222222222222222222" },
    { ...complete, version: "1.4.1", reportedVersion: "1.4.1" },
  ])("refuses an otherwise valid observation for another reference", async (observation) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(observation)),
    );
    await expect(api.safeExtensions(reference, new AbortController().signal)).rejects.toThrow(
      "does not match this Safe",
    );
  });

  it("rejects unknown evidence fields rather than promoting them", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ ...complete, authorized: true })),
    );
    await expect(api.safeExtensions(reference, new AbortController().signal)).rejects.toThrow(
      "unexpected account data",
    );
  });

  it("stops and cancels a response exceeding the 4 KiB consumer bound", async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(4097));
      },
      cancel,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(body)),
    );
    await expect(api.safeExtensions(reference, new AbortController().signal)).rejects.toThrow(
      "too much data",
    );
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("refuses late data when a mocked transport ignores cancellation", async () => {
    const controller = new AbortController();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        controller.abort();
        return Response.json(complete);
      }),
    );
    await expect(api.safeExtensions(reference, controller.signal)).rejects.toThrow();
  });
});
