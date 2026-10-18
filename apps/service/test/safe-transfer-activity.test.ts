import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SAFE_TRANSFER_ACTIVITY_LIMITS,
  safeTransferActivityPageSchema,
} from "@safu/core/safe-transfer-activity";
import { readSafeTransferActivityPage } from "../src/safe-transfer-activity.js";

const safe = "0x1111111111111111111111111111111111111111";
const sender = "0x2222222222222222222222222222222222222222";
const stamp = "2026-10-18T01:00:00.000Z";
const hash = `0x${"12".repeat(32)}`;
const query = { chainId: 31337, safe } as const;

function row() {
  return {
    type: "ETHER_TRANSFER",
    executionDate: stamp,
    blockNumber: 42,
    transactionHash: hash,
    to: safe,
    from: sender,
    value: "9",
    tokenId: null,
    tokenAddress: null,
    transferId: `i${hash.slice(2)}`,
    tokenInfo: null,
  };
}
function source(results: unknown[] = [row()], count = results.length, next: string | null = null) {
  return { count, next, previous: null, results };
}
function sourceUrl(offset = 0) {
  const url = new URL(
    `https://api.safe.global/tx-service/fixture/api/v1/safes/${safe}/incoming-transfers/`,
  );
  url.search = new URLSearchParams({
    limit: "8",
    offset: String(offset),
    erc721: "false",
  }).toString();
  return url;
}
async function direct(fetcher: typeof fetch, signal = new AbortController().signal) {
  return readSafeTransferActivityPage({
    query,
    prefix: "fixture",
    signal,
    fetcher,
    apiKey: "synthetic.private.key",
    retrievedAt: stamp,
  });
}
afterEach(() => vi.useRealTimers());

describe("bounded Safe incoming transfer source read", () => {
  it("makes one exact authenticated newest-eight request with no redirect or continuation fetch", async () => {
    const next = sourceUrl(8);
    const rows = Array.from({ length: SAFE_TRANSFER_ACTIVITY_LIMITS.pageSize }, (_, index) => ({
      ...row(),
      transferId: `i${hash.slice(2)}${index}`,
    }));
    const fetcher = vi.fn<typeof fetch>().mockImplementation(function (this: unknown) {
      expect(this).toBe(globalThis);
      return Promise.resolve(Response.json(source(rows, 20, next.toString())));
    });
    const page = safeTransferActivityPageSchema.parse(await direct(fetcher));
    expect(page).toMatchObject({
      status: "ok",
      sourceCount: 20,
      examined: 8,
      hasMore: true,
      partial: true,
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] ?? [];
    expect(String(url)).toBe(sourceUrl().toString());
    expect(init?.redirect).toBe("manual");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer synthetic.private.key");
    expect(JSON.stringify(page)).not.toContain("synthetic.private.key");
  });

  it.each([
    [401, "auth_required"],
    [403, "auth_required"],
    [429, "rate_limited"],
    [302, "unavailable"],
    [500, "unavailable"],
  ])("maps source HTTP %s without reflecting its body or retrying", async (status, expected) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("SECRET https://provider.invalid/key", {
        status: Number(status),
        headers: { Location: "https://provider.invalid/redirect" },
      }),
    );
    const page = await direct(fetcher);
    expect(page).toMatchObject({ status: expected, rows: [], partial: true });
    expect(JSON.stringify(page)).not.toMatch(/SECRET|provider.invalid/);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([
    "https://evil.invalid/",
    sourceUrl(0).toString(),
    sourceUrl(8).toString() + "&limit=8",
    sourceUrl(8).toString().replace("fixture", "other"),
    sourceUrl(8).toString() + "#fragment",
    sourceUrl(8).toString().replace(safe, sender),
    sourceUrl(8).toString().replace("erc721=false", "erc721=true"),
  ])("rejects mismatched continuation %s without requesting it", async (next) => {
    const rows = Array.from({ length: SAFE_TRANSFER_ACTIVITY_LIMITS.pageSize }, (_, index) => ({
      ...row(),
      transferId: `i${hash.slice(2)}${index}`,
    }));
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(source(rows, 20, next)));
    expect((await direct(fetcher)).status).toBe("unavailable");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("uses the source's exclusion filter because intersecting positive type filters are empty", async () => {
    const native = row();
    const erc20 = {
      ...row(),
      type: "ERC20_TRANSFER",
      transactionHash: `0x${"34".repeat(32)}`,
      transferId: `e${"34".repeat(32)}7`,
      tokenAddress: "0x3333333333333333333333333333333333333333",
    };
    const erc721 = { ...erc20, type: "ERC721_TRANSFER", tokenId: "1", value: null };
    const sourceRows = [native, erc20, erc721];
    const upstreamFilter = (url: URL) =>
      sourceRows.filter((entry) => {
        if (url.searchParams.get("erc20") === "true" && entry.type !== "ERC20_TRANSFER")
          return false;
        if (url.searchParams.get("erc721") === "false" && entry.type === "ERC721_TRANSFER")
          return false;
        if (url.searchParams.get("ether") === "true" && entry.type !== "ETHER_TRANSFER")
          return false;
        return true;
      });
    const old = sourceUrl();
    old.searchParams.set("erc20", "true");
    old.searchParams.set("ether", "true");
    expect(upstreamFilter(old)).toEqual([]);
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const selected = upstreamFilter(new URL(String(input)));
      return Response.json(source(selected));
    });
    const page = await direct(fetcher);
    expect(page.rows.map((entry) => entry.type)).toEqual(["native", "erc20"]);
    const requested = new URL(String(fetcher.mock.calls[0]?.[0]));
    expect([...requested.searchParams]).toEqual([
      ["limit", "8"],
      ["offset", "0"],
      ["erc721", "false"],
    ]);
  });

  it.each([
    { "content-type": "text/html" },
    { "content-type": "application/json", "content-length": "262145" },
    { "content-type": "application/json", "content-length": "invalid" },
  ])("cancels rejected headers before reading the body: %j", async (headers) => {
    const cancel = vi.fn();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(new ReadableStream({ cancel }), { headers }));
    expect((await direct(fetcher)).status).toBe("unavailable");
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, "1"])(
    "bounds actual response bytes despite absent or lying content-length %s",
    async (declared) => {
      const cancel = vi.fn();
      const headers = new Headers({ "Content-Type": "application/json" });
      if (declared) headers.set("Content-Length", declared);
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array(SAFE_TRANSFER_ACTIVITY_LIMITS.responseBytes + 1));
            },
            cancel,
          }),
          { headers },
        ),
      );
      expect((await direct(fetcher)).status).toBe("unavailable");
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );

  it.each([new Uint8Array([0xc3, 0x28]), "{", JSON.stringify(source([row(), row()], 1))])(
    "returns bounded unavailable evidence for invalid UTF8, JSON, or source accounting",
    async (body) => {
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response(body, { headers: { "Content-Type": "application/json" } }));
      expect(await direct(fetcher)).toMatchObject({ status: "unavailable", rows: [] });
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );

  it("stops a stalled body promptly on caller cancellation", async () => {
    const cancel = vi.fn();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(new ReadableStream({ cancel }), {
        headers: { "Content-Type": "application/json" },
      }),
    );
    const controller = new AbortController();
    const pending = direct(fetcher, controller.signal);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    controller.abort();
    expect((await pending).status).toBe("unavailable");
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("physically aborts after three seconds without retrying", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(new ReadableStream({ cancel }), {
        headers: { "Content-Type": "application/json" },
      }),
    );
    const pending = direct(fetcher);
    await vi.advanceTimersByTimeAsync(3001);
    expect((await pending).status).toBe("unavailable");
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("never starts aborted or invalid source configuration", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(source()));
    const controller = new AbortController();
    controller.abort();
    expect((await direct(fetcher, controller.signal)).status).toBe("unavailable");
    expect(fetcher).not.toHaveBeenCalled();
    expect(
      (
        await readSafeTransferActivityPage({
          query,
          prefix: "INVALID/PREFIX",
          signal: new AbortController().signal,
          fetcher,
          retrievedAt: stamp,
        })
      ).status,
    ).toBe("unavailable");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("cancels a late response body after the caller has already received unavailable", async () => {
    let deliver: ((response: Response) => void) | undefined;
    const fetcher = vi.fn<typeof fetch>().mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          deliver = resolve;
        }),
    );
    const controller = new AbortController();
    const pending = direct(fetcher, controller.signal);
    controller.abort();
    expect((await pending).status).toBe("unavailable");
    const cancel = vi.fn();
    deliver?.(
      new Response(new ReadableStream({ cancel }), {
        headers: { "Content-Type": "application/json" },
      }),
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("does not expose transport errors, source bodies, or API keys", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error("SECRET https://provider.invalid/API_KEY"));
    const page = await direct(fetcher);
    expect(page.status).toBe("unavailable");
    expect(JSON.stringify(page)).not.toMatch(/SECRET|API_KEY|provider.invalid/);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
