import { afterEach, describe, expect, it, vi } from "vitest";
import { createProposal, safeTypedData } from "@safu/core";
import { numberToHex, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { readRecoveryFile, recoverOffline } from "../recovery/input.js";
import { recoveryRpcClient, recoveryRpcUrl, inspectIndependent } from "../recovery/rpc.js";

const owner = privateKeyToAccount(numberToHex(1, { size: 32 }));
const proposal = createProposal({
  chainId: 31337,
  safe: "0x4444444444444444444444444444444444444444",
  transaction: {
    to: owner.address,
    value: "7",
    data: "0x1234",
    operation: 0,
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
    nonce: "3",
  },
});
const signal = () => new AbortController().signal;
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("independent offline recovery", () => {
  it("recovers canonical bytes and real approvals without network access", async () => {
    const fetch = vi.fn(() => {
      throw new Error("No network allowed");
    });
    vi.stubGlobal("fetch", fetch);
    const signature = await owner.signTypedData(safeTypedData(proposal));
    const result = await recoverOffline(
      JSON.stringify({
        schemaVersion: "safu.proposal-approvals.v1",
        proposal,
        approvals: [{ owner: owner.address, signature }],
      }),
      signal(),
    );
    expect(result.proposal).toEqual(proposal);
    expect(result.approvals).toEqual([{ owner: owner.address, signature }]);
    expect(fetch).not.toHaveBeenCalled();
    await expect(
      recoverOffline(
        JSON.stringify({ ...proposal, safeTxHash: numberToHex(0, { size: 32 }) }),
        signal(),
      ),
    ).rejects.toThrow();
  });

  it("rejects a genuine signature for a different proposal instead of calling it recovered", async () => {
    const signature = await owner.signTypedData(
      safeTypedData(
        createProposal({
          chainId: proposal.chainId,
          safe: proposal.safe,
          transaction: { ...proposal.transaction, nonce: "4" },
        }),
      ),
    );
    await expect(
      recoverOffline(
        JSON.stringify({
          schemaVersion: "safu.proposal-approvals.v1",
          proposal,
          approvals: [{ owner: owner.address, signature }],
        }),
        signal(),
      ),
    ).rejects.toThrow();
  });

  it("enforces UTF-8, file bytes and cancellation before parsing", async () => {
    const valid = new File([JSON.stringify(proposal)], "proposal.json");
    expect(await readRecoveryFile(valid, signal())).toBe(JSON.stringify(proposal));
    await expect(
      readRecoveryFile(new File([new Uint8Array([0xff])], "bad.json"), signal()),
    ).rejects.toThrow("UTF-8");
    await expect(
      readRecoveryFile(new File([new Uint8Array(1024 * 1024 + 1)], "large.json"), signal()),
    ).rejects.toThrow("1 MiB");
    await expect(readRecoveryFile(valid, AbortSignal.abort())).rejects.toThrow();
    await expect(recoverOffline(JSON.stringify(proposal), AbortSignal.abort())).rejects.toThrow();
    await expect(recoverOffline("é".repeat(512 * 1024 + 1), signal())).rejects.toThrow("1 MiB");
  });
});

describe("independent read-only RPC boundary", () => {
  it("refuses insecure remote URLs and embedded credentials without reflecting them", () => {
    for (const url of [
      "http://example.com",
      "http://[::1]:8545",
      "https://user:secret@example.com",
      "file:///private",
      "https://example.com/#secret",
      "not-a-url",
      `https://example.com/${"a".repeat(2048)}`,
    ]) {
      expect(() => recoveryRpcUrl(url)).toThrow("Use HTTPS");
    }
    expect(recoveryRpcUrl("http://127.0.0.1:8545")).toBe("http://127.0.0.1:8545/");
    expect(recoveryRpcUrl("http://localhost:8545")).toBe("http://localhost:8545/");
    expect(recoveryRpcUrl("https://[::1]:8545")).toBe("https://[::1]:8545/");
  });

  it.each(["snapshot", "history"] as const)(
    "refuses HTTP IPv6 before constructing a %s transport or fetching",
    (purpose) => {
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      expect(() =>
        recoveryRpcClient("http://[::1]:8545/private-marker", signal(), purpose),
      ).toThrow(
        new Error(
          "Use HTTPS, or HTTP on localhost or 127.0.0.1, without a username, password or fragment.",
        ),
      );
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it("omits ambient credentials, prevents redirects/retries and caps requests", async () => {
    const fetch = vi.fn(
      async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x7a69" })),
    );
    vi.stubGlobal("fetch", fetch);
    const client = recoveryRpcClient("https://rpc.example/", signal());
    await Promise.all(Array.from({ length: 16 }, () => client.request({ method: "eth_chainId" })));
    await expect(client.request({ method: "eth_chainId" })).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(16);
    expect(fetch.mock.calls[0]).toEqual([
      "https://rpc.example/",
      expect.objectContaining({
        method: "POST",
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
        referrerPolicy: "no-referrer",
      }),
    ]);
  });

  it("rejects oversized actual bodies, abort and write methods before network", async () => {
    const fetch = vi.fn(async () => new Response(new Uint8Array(1024 * 1024 + 1)));
    vi.stubGlobal("fetch", fetch);
    await expect(recoveryRpcClient("https://rpc.example", signal()).getChainId()).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
    const aborted = recoveryRpcClient("https://rpc.example", AbortSignal.abort());
    await expect(aborted.getChainId()).rejects.toThrow();
    const client = recoveryRpcClient("https://rpc.example", signal());
    await expect(
      client.request({ method: "eth_sendRawTransaction", params: ["0x"] }),
    ).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each(["snapshot", "history"] as const)(
    "aborts the %s fetch before cancelling an oversized stream",
    async (purpose) => {
      const abort = vi.spyOn(AbortController.prototype, "abort");
      let transportSignal: AbortSignal | null | undefined;
      const cancelled = vi.fn();
      const fetch = vi.fn(async (_input: unknown, init?: RequestInit) => {
        transportSignal = init?.signal;
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array(1024 * 1024 + 1));
            },
            cancel() {
              cancelled(transportSignal?.aborted);
            },
          }),
        );
      });
      vi.stubGlobal("fetch", fetch);
      const client = recoveryRpcClient("https://rpc.example", signal(), purpose);
      await expect(client.getChainId()).rejects.toThrow();
      expect(transportSignal?.aborted).toBe(true);
      expect(
        abort.mock.contexts.some(
          (entry) => entry instanceof AbortController && entry.signal === transportSignal,
        ),
      ).toBe(true);
      expect(cancelled).toHaveBeenCalledExactlyOnceWith(true);
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it("reports a generic failure without provider URL, body or credentials", async () => {
    const fetch = vi.fn(async () => {
      throw new Error("private-provider-token");
    });
    vi.stubGlobal("fetch", fetch);
    await expect(
      inspectIndependent(proposal, "https://rpc.example/private-provider-token", signal()),
    ).rejects.toThrow("No current-state result was retained");
    await expect(
      inspectIndependent(proposal, "https://rpc.example/private-provider-token", signal()),
    ).rejects.not.toThrow("private-provider-token");
  });

  it("rejects a mismatched block header before reading account state", async () => {
    const replies = [
      "0x7a69",
      "0x3",
      { number: "0x4", hash: numberToHex(4, { size: 32 }), transactions: [] },
    ];
    const fetch = vi.fn(
      async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: replies.shift() })),
    );
    vi.stubGlobal("fetch", fetch);
    await expect(inspectIndependent(proposal, "https://rpc.example", signal())).rejects.toThrow(
      "No current-state result was retained",
    );
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("refuses aggregate bodies beyond 4 MiB without relaxing the per-response bound", async () => {
    const json = JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x7a69" });
    const body = json.padEnd(1024 * 1024, " ");
    const transportSignals: (AbortSignal | null | undefined)[] = [];
    const fetch = vi.fn(async (_input: unknown, init?: RequestInit) => {
      transportSignals.push(init?.signal);
      return new Response(body);
    });
    vi.stubGlobal("fetch", fetch);
    const client = recoveryRpcClient("https://rpc.example", signal());
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => client.request({ method: "eth_chainId" })),
    );
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(4);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(transportSignals.filter((entry) => entry?.aborted)).toHaveLength(1);
  });

  it("cancels a pending response body and prevents a subsequent request", async () => {
    const controller = new AbortController();
    let transportSignal: AbortSignal | null | undefined;
    const cancel = vi.fn(() => expect(transportSignal?.aborted).toBe(true));
    let reachedFetch = () => {};
    const fetched = new Promise<void>((resolve) => {
      reachedFetch = resolve;
    });
    const fetch = vi.fn(async (_input: unknown, init?: RequestInit) => {
      transportSignal = init?.signal;
      reachedFetch();
      return new Response(new ReadableStream<Uint8Array>({ cancel }));
    });
    vi.stubGlobal("fetch", fetch);
    const client = recoveryRpcClient("https://rpc.example", controller.signal);
    const pending = client.request({ method: "eth_chainId" });
    await fetched;
    controller.abort();
    await expect(pending).rejects.toThrow();
    expect(cancel).toHaveBeenCalledTimes(1);
    await expect(client.request({ method: "eth_chainId" })).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
