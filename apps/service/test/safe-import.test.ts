import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createPublicClient,
  custom,
  encodeAbiParameters,
  keccak256,
  toFunctionSelector,
  zeroAddress,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createProposal, safeTypedData } from "@safu/core";
import {
  SAFE_IMPORT_LIMITS,
  safeImportPageSchema,
  safeImportTransactionSchema,
} from "@safu/core/safe-import";
import { createApp } from "../src/index.js";
import { readSafeImportPage, readSafeImportTransaction } from "../src/safe-import.js";

const safe = "0x1111111111111111111111111111111111111111";
const recipient = "0x2222222222222222222222222222222222222222";
const stamp = "2026-10-16T12:00:00.000Z";
const query = { chainId: 31337, safe, kind: "pending", offset: 0 } as const;
const path = `/api/safe-import?chainId=31337&safe=${safe}&kind=pending`;
const env = {
  SAFU_RPC_URLS_JSON: JSON.stringify({
    "31337": { name: "Local", rpcUrl: "http://127.0.0.1:8545" },
  }),
};
const proposal = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    to: recipient,
    value: "9",
    data: "0x",
    operation: 0,
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
    nonce: "0",
  },
});
function row() {
  return {
    safe,
    ...proposal.transaction,
    safeTxHash: proposal.safeTxHash,
    confirmations: [],
    isExecuted: false,
    isSuccessful: null,
    transactionHash: null,
    blockNumber: null,
    submissionDate: stamp,
    executionDate: null,
  };
}
const source = (
  results: unknown[] = [row()],
  count = results.length,
  next: string | null = null,
) => ({ count, next, results });
const response = () => Response.json(source());
const detailQuery = { chainId: 31337, safe, safeTxHash: proposal.safeTxHash } as const;
const detailPath = `/api/safe-import/transactions/${proposal.safeTxHash}?chainId=31337&safe=${safe}`;
function fixture(
  fetcher = vi.fn<typeof fetch>().mockImplementation(async () => response()),
  now = () => Date.parse(stamp),
) {
  const clientFactory = vi.fn(() => {
    throw new Error("Must not create an RPC client for indexed snapshots");
  });
  return {
    app: createApp({
      safeImportFetch: fetcher,
      discoveryChainPrefixes: { 31337: "fixture" },
      clientFactory,
      now,
    }),
    fetcher,
    clientFactory,
  };
}
async function direct(fetcher: typeof fetch, signal = new AbortController().signal) {
  return readSafeImportPage({ query, retrievedAt: stamp, prefix: "fixture", signal, fetcher });
}
const continuation = (offset = 2) => {
  const url = new URL(
    `https://api.safe.global/tx-service/fixture/api/v2/safes/${safe}/multisig-transactions/`,
  );
  url.search = new URLSearchParams({
    executed: "false",
    ordering: "nonce,created",
    trusted: "true",
    limit: "2",
    offset: String(offset),
  }).toString();
  return url;
};
afterEach(() => vi.useRealTimers());

describe("explicit hash-bound pending source detail", () => {
  it("uses one fixed public detail endpoint, independently of jobs, with no RPC or capture writes", async () => {
    const owner = privateKeyToAccount(`0x${"11".repeat(32)}`);
    const signature = await owner.signTypedData(safeTypedData(proposal));
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json({
        ...row(),
        confirmations: [{ owner: owner.address, signature, signatureType: "EOA" }],
      }),
    );
    const f = fixture(fetcher);
    const jobs = {
      getByName: vi.fn(() => {
        throw new Error("Must not start an import job");
      }),
    };
    const result = await f.app.request(
      detailPath,
      {},
      { ...env, SAFE_IMPORT_JOBS: jobs, SAFE_API_KEY: "synthetic.key" },
    );
    expect(result.status).toBe(200);
    expect(result.headers.get("Cache-Control")).toBe("no-store");
    const parsed = safeImportTransactionSchema.parse(await result.json());
    expect(parsed).toMatchObject({ ...detailQuery, status: "ok", retrievedAt: stamp });
    expect(parsed.row?.proposal).toEqual(proposal);
    expect(parsed.row?.approvalCandidates).toEqual([{ owner: owner.address, signature }]);
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0] ?? [];
    expect(String(url)).toBe(
      `https://api.safe.global/tx-service/fixture/api/v2/multisig-transactions/${proposal.safeTxHash}/`,
    );
    expect(init?.redirect).toBe("manual");
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer synthetic.key");
    expect(jobs.getByName).not.toHaveBeenCalled();
    expect(f.clientFactory).not.toHaveBeenCalled();
    expect(JSON.stringify(parsed)).not.toContain("synthetic.key");
  });
  it("refuses malformed, repeated and unknown scope selectors before source work", async () => {
    const f = fixture();
    await [
      detailPath + "&safe=" + safe,
      detailPath + "&url=https://bad.invalid",
      detailPath.replace("chainId=31337", "chainId=031337"),
      detailPath.replace(proposal.safeTxHash, "not-a-hash"),
      detailPath.replace(safe, zeroAddress),
    ].reduce<Promise<void>>(async (previous, requestPath) => {
      await previous;
      expect((await f.app.request(requestPath, {}, env)).status).toBe(400);
    }, Promise.resolve());
    const unsupported = await f.app.request(
      detailPath.replace("chainId=31337", "chainId=1"),
      {},
      env,
    );
    expect(await unsupported.json()).toMatchObject({ status: "unsupported", row: null });
    expect(f.fetcher).not.toHaveBeenCalled();
    expect(f.clientFactory).not.toHaveBeenCalled();
  });
  it("returns structured refusal for another Safe/hash, forged fields and nonpending data", async () => {
    await [
      { safe: recipient },
      { safeTxHash: `0x${"ab".repeat(32)}` },
      { value: "99" },
      { isExecuted: true },
    ].reduce<Promise<void>>(async (previous, patch) => {
      await previous;
      const f = fixture(vi.fn<typeof fetch>(async () => Response.json({ ...row(), ...patch })));
      expect(await (await f.app.request(detailPath, {}, env)).json()).toMatchObject({
        ...detailQuery,
        status: "unavailable",
        row: null,
      });
    }, Promise.resolve());
  });
  it.each([401, 403, 429, 404, 503, 302])(
    "never retries or redirects upstream status %s",
    async (status) => {
      const cancel = vi.fn();
      const fetcher = vi.fn<typeof fetch>(
        async () =>
          new Response(new ReadableStream({ cancel }), {
            status,
            headers: { Location: "https://bad.invalid" },
          }),
      );
      const result = await readSafeImportTransaction({
        query: detailQuery,
        prefix: "fixture",
        signal: new AbortController().signal,
        fetcher,
        retrievedAt: stamp,
      });
      expect(result.status).toBe(
        status === 401 || status === 403
          ? "auth_required"
          : status === 429
            ? "rate_limited"
            : "unavailable",
      );
      expect(result.row).toBeNull();
      expect(fetcher).toHaveBeenCalledOnce();
      expect(cancel).toHaveBeenCalledOnce();
    },
  );
  it("shares existing starts-per-second admission with ordinary source pages", async () => {
    const f = fixture(
      vi.fn<typeof fetch>(async (input) =>
        String(input).includes(`/multisig-transactions/${proposal.safeTxHash}/`)
          ? Response.json(row())
          : response(),
      ),
    );
    expect(
      safeImportPageSchema.parse(await (await f.app.request(path, {}, env)).json()).status,
    ).toBe("ok");
    expect(
      safeImportTransactionSchema.parse(await (await f.app.request(detailPath, {}, env)).json())
        .status,
    ).toBe("ok");
    expect(await (await f.app.request(detailPath, {}, env)).json()).toMatchObject({
      status: "rate_limited",
      row: null,
    });
    expect(f.fetcher).toHaveBeenCalledTimes(2);
  });
  it("bounds declared and streamed bodies, and aborts a held body at three seconds", async () => {
    const cancel = vi.fn();
    const declared = vi.fn<typeof fetch>(
      async () =>
        new Response(new ReadableStream({ cancel }), {
          headers: {
            "Content-Type": "application/json",
            "Content-Length": String(SAFE_IMPORT_LIMITS.responseBytes + 1),
          },
        }),
    );
    expect(
      (
        await readSafeImportTransaction({
          query: detailQuery,
          prefix: "fixture",
          signal: new AbortController().signal,
          fetcher: declared,
          retrievedAt: stamp,
        })
      ).status,
    ).toBe("unavailable");
    expect(cancel).toHaveBeenCalledOnce();
    const streamed = vi.fn<typeof fetch>(
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array(SAFE_IMPORT_LIMITS.responseBytes + 1));
            },
          }),
          { headers: { "Content-Type": "application/json" } },
        ),
    );
    expect(
      (
        await readSafeImportTransaction({
          query: detailQuery,
          prefix: "fixture",
          signal: new AbortController().signal,
          fetcher: streamed,
          retrievedAt: stamp,
        })
      ).status,
    ).toBe("unavailable");
    vi.useFakeTimers();
    const bodyCancel = vi.fn();
    const held = vi.fn<typeof fetch>(
      async () =>
        new Response(new ReadableStream({ cancel: bodyCancel }), {
          headers: { "Content-Type": "application/json" },
        }),
    );
    const pending = readSafeImportTransaction({
      query: detailQuery,
      prefix: "fixture",
      signal: new AbortController().signal,
      fetcher: held,
      retrievedAt: stamp,
    });
    await vi.advanceTimersByTimeAsync(3000);
    expect((await pending).status).toBe("unavailable");
    expect(held.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(bodyCancel).toHaveBeenCalledOnce();
  });
  it("starts no source work after cancellation", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetcher = vi.fn<typeof fetch>();
    expect(
      (
        await readSafeImportTransaction({
          query: detailQuery,
          prefix: "fixture",
          signal: controller.signal,
          fetcher,
          retrievedAt: stamp,
        })
      ).status,
    ).toBe("unavailable");
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("bounded optional Safe source activity", () => {
  it("requests one fixed source page with native global fetch receiver, not a chain client", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(function (this: unknown) {
      expect(this).toBe(globalThis);
      return Promise.resolve(response());
    });
    const { app, clientFactory } = fixture(fetcher);
    const result = await app.request(path, {}, { ...env, SAFE_API_KEY: "synthetic.key" });
    expect(result.status).toBe(200);
    expect(result.headers.get("Cache-Control")).toBe("no-store");
    const packet = safeImportPageSchema.parse(await result.json());
    expect(packet).toMatchObject({
      ...query,
      status: "ok",
      coverage: "source-page",
      retrievedAt: stamp,
    });
    expect(packet.rows[0]?.proposal).toEqual(proposal);
    expect(clientFactory).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] ?? [];
    expect(String(url)).toBe(continuation(0).toString());
    expect(init?.redirect).toBe("manual");
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer synthetic.key");
    expect(JSON.stringify(packet)).not.toContain("synthetic.key");
  });
  it("projects two maximum-confirmation rows through the handler without RPC or secret reflection", async () => {
    const signer = privateKeyToAccount(
      "0x1111111111111111111111111111111111111111111111111111111111111111",
    );
    const second = createProposal({
      chainId: proposal.chainId,
      safe: proposal.safe,
      transaction: { ...proposal.transaction, nonce: "1" },
    });
    const inputs = [proposal, second] as const;
    const signatures = await Promise.all(
      inputs.map((entry) => signer.signTypedData(safeTypedData(entry))),
    );
    const dates = inputs.map((_, rowIndex) =>
      Array.from({ length: SAFE_IMPORT_LIMITS.confirmations }, (__, index) =>
        new Date(
          Date.parse(stamp) + (rowIndex * SAFE_IMPORT_LIMITS.confirmations + index) * 1000,
        ).toISOString(),
      ),
    );
    const rows = inputs.map((entry, rowIndex) => {
      const signature = signatures[rowIndex];
      const rowDates = dates[rowIndex];
      if (!signature || !rowDates) throw new Error("Missing synthetic confirmation fixture");
      return {
        ...row(),
        ...entry.transaction,
        safeTxHash: entry.safeTxHash,
        proposer: signer.address,
        confirmations: rowDates.map((submissionDate) => ({
          owner: signer.address,
          signature,
          signatureType: "EOA",
          submissionDate,
        })),
      };
    });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(source(rows)));
    const { app, clientFactory } = fixture(fetcher);
    const secret = "synthetic.private.header";
    const result = await app.request(path, {}, { ...env, SAFE_API_KEY: secret });
    expect(result.status).toBe(200);
    const body = await result.text();
    expect(new TextEncoder().encode(body).byteLength).toBeLessThan(
      SAFE_IMPORT_LIMITS.responseBytes,
    );
    expect(body).not.toContain(secret);
    const packet = safeImportPageSchema.parse(JSON.parse(body));
    expect(packet.rows).toHaveLength(2);
    expect(packet.rows.flatMap((entry) => entry.source.approvalMetadata ?? [])).toHaveLength(
      SAFE_IMPORT_LIMITS.confirmations * 2,
    );
    packet.rows.forEach((entry, rowIndex) => {
      const signature = signatures[rowIndex];
      const input = inputs[rowIndex];
      const rowDates = dates[rowIndex];
      if (!signature || !input || !rowDates)
        throw new Error("Missing synthetic confirmation assertion fixture");
      expect(entry.proposal).toEqual(input);
      expect(entry.approvalCandidates).toHaveLength(SAFE_IMPORT_LIMITS.confirmations);
      expect(entry.source.approvalMetadata).toEqual(
        rowDates.map((submissionDate) => ({
          owner: signer.address,
          signatureHash: keccak256(signature),
          submissionDate,
        })),
      );
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get("Authorization")).toBe(
      `Bearer ${secret}`,
    );
    expect(clientFactory).not.toHaveBeenCalled();
  });
  it("uses history ordering and locally derived continuation; never follows returned URLs", async () => {
    const next = continuation();
    next.searchParams.set("executed", "true");
    next.searchParams.set("ordering", "-nonce,-created");
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json(
        source(
          [
            { ...row(), isExecuted: true },
            { ...row(), isExecuted: true },
          ],
          10,
          next.toString(),
        ),
      ),
    );
    const { app } = fixture(fetcher);
    const packet = safeImportPageSchema.parse(
      await (await app.request(path.replace("pending", "history"), {}, env)).json(),
    );
    expect(packet).toMatchObject({ status: "ok", nextOffset: 2, hasMore: true, duplicates: 1 });
    const url = new URL(String(fetcher.mock.calls[0]?.[0]));
    expect(url.searchParams.get("ordering")).toBe("-nonce,-created");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it.each([
    "&extra=x",
    "&chainId=31337",
    "&safe=x",
    "&kind=history",
    "&offset=20",
    "&offset=02",
    "&offset=-2",
    "&offset=2&offset=2",
  ])("rejects unknown, repeated and malformed query %s before source work", async (suffix) => {
    const { app, fetcher } = fixture();
    expect((await app.request(path + suffix, {}, env)).status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each(["?chainId=0", "?chainId=031337", "?chainId=9007199254740992"])(
    "rejects malformed chain grammar %s",
    async (start) => {
      const { app, fetcher } = fixture();
      const result = await app.request(
        `/api/safe-import${start}&safe=${safe}&kind=pending`,
        {},
        env,
      );
      expect(result.status).toBe(400);
      expect(fetcher).not.toHaveBeenCalled();
    },
  );
  it("reports configured/source unsupported contexts without any fetch or RPC", async () => {
    const { app, fetcher } = fixture();
    expect(safeImportPageSchema.parse(await (await app.request(path, {}, {})).json()).status).toBe(
      "unsupported",
    );
    expect(
      safeImportPageSchema.parse(
        await (await app.request(path.replace("31337", "31338"), {}, env)).json(),
      ).status,
    ).toBe("unsupported");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each([
    [401, "auth_required"],
    [403, "auth_required"],
    [429, "rate_limited"],
    [500, "unavailable"],
    [302, "unavailable"],
  ])(
    "makes source HTTP %s explicit without reflecting body or retrying",
    async (status, expected) => {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
        new Response("provider SECRET https://bad.invalid/KEY", {
          status: Number(status),
          headers: { Location: "https://bad.invalid" },
        }),
      );
      const packet = await direct(fetcher);
      expect(packet.status).toBe(expected);
      expect(packet.rows).toEqual([]);
      expect(JSON.stringify(packet)).not.toContain("SECRET");
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );
  it.each([
    "https://evil.invalid/",
    continuation(4).toString(),
    continuation().toString() + "&limit=2",
    continuation().toString().replace("fixture", "other"),
    continuation().toString() + "#ignored",
    continuation().toString().replace(safe, recipient),
    continuation().toString().replace("executed=false", "executed=true"),
  ])("rejects mismatched source continuation %s and does not request it", async (next) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json(source([row(), row()], 10, next)));
    expect((await direct(fetcher)).status).toBe("unavailable");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("caps the tenth page even with a valid offset-twenty source continuation", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json(source([row(), row()], 100, continuation(20).toString())));
    expect(
      await readSafeImportPage({
        query: { ...query, offset: 18 },
        prefix: "fixture",
        signal: new AbortController().signal,
        fetcher,
        retrievedAt: stamp,
      }),
    ).toMatchObject({ status: "ok", hasMore: true, nextOffset: null });
  });
  it.each([
    { "content-type": "text/html" },
    { "content-type": "application/json", "content-length": "1048577" },
    { "content-type": "application/json", "content-length": "oops" },
  ])("cancels rejected headers before consuming bodies %j", async (headers) => {
    const cancel = vi.fn();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(new ReadableStream({ cancel }), { headers }));
    expect((await direct(fetcher)).status).toBe("unavailable");
    expect(cancel).toHaveBeenCalledTimes(1);
  });
  it.each([undefined, "1"])(
    "bounds actual stream bytes despite absent/lying content length %s",
    async (declared) => {
      const cancel = vi.fn();
      const headers = new Headers({ "Content-Type": "application/json" });
      if (declared) headers.set("Content-Length", declared);
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array(SAFE_IMPORT_LIMITS.responseBytes + 1));
            },
            cancel,
          }),
          { headers },
        ),
      );
      expect((await direct(fetcher)).status).toBe("unavailable");
      expect(cancel).toHaveBeenCalledTimes(1);
    },
  );
  it("rejects invalid UTF8, malformed JSON and overlong source records", async () => {
    const bodies = [
      new Uint8Array([0xc3, 0x28]),
      "{",
      JSON.stringify(source([row(), row(), row()])),
    ];
    await bodies.reduce<Promise<void>>(async (previous, body) => {
      await previous;
      expect(
        (
          await direct(
            vi
              .fn<typeof fetch>()
              .mockResolvedValue(
                new Response(body, { headers: { "Content-Type": "application/json" } }),
              ),
          )
        ).status,
      ).toBe("unavailable");
    }, Promise.resolve());
  });
  it("preserves valid neighbors and reports forged records rather than silent empty success", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json(source([row(), { ...row(), value: "10" }])));
    expect(await direct(fetcher)).toMatchObject({
      status: "ok",
      examined: 2,
      rejected: 1,
      rows: [{ proposal }],
    });
  });
  it("reflects no source/transport error details and never retries", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error("https://provider.invalid/API_KEY SECRET"));
    const result = await direct(fetcher);
    expect(result.status).toBe("unavailable");
    expect(JSON.stringify(result)).not.toMatch(/SECRET|API_KEY|provider.invalid/);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("stops stalled body work promptly on caller cancellation and cancels the stream", async () => {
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
  });
  it("physically aborts after three seconds, never queues a second source read", async () => {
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
  it("never starts already-aborted work and cancels a late fetch body without parsing", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response());
    expect((await direct(fetcher, controller.signal)).status).toBe("unavailable");
    expect(fetcher).not.toHaveBeenCalled();
    let deliver: ((value: Response) => void) | undefined;
    const late = vi.fn<typeof fetch>().mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          deliver = resolve;
        }),
    );
    const live = new AbortController();
    const pending = direct(late, live.signal);
    live.abort();
    expect((await pending).status).toBe("unavailable");
    const cancel = vi.fn();
    deliver?.(
      new Response(new ReadableStream({ cancel }), {
        headers: { "Content-Type": "application/json" },
      }),
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(cancel).toHaveBeenCalledTimes(1);
  });
  it("shares the Safe source two-starts/second limit with existing owner discovery", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => response());
    const discoveryFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ count: 0, next: null, results: [] }));
    let time = Date.parse(stamp);
    const app = createApp({
      safeImportFetch: fetcher,
      discoveryFetch,
      discoveryChainPrefixes: { 31337: "fixture" },
      now: () => time,
    });
    expect(safeImportPageSchema.parse(await (await app.request(path, {}, env)).json()).status).toBe(
      "ok",
    );
    expect(
      (await app.request(`/api/discovery?chainId=31337&owner=${recipient}`, {}, env)).status,
    ).toBe(200);
    expect(safeImportPageSchema.parse(await (await app.request(path, {}, env)).json()).status).toBe(
      "rate_limited",
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
    time += 1000;
    expect(safeImportPageSchema.parse(await (await app.request(path, {}, env)).json()).status).toBe(
      "ok",
    );
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("shares indexed concurrency while leaving ordinary current Safe reads available", async () => {
    let time = Date.parse(stamp);
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(
        async () =>
          new Response(new ReadableStream(), { headers: { "Content-Type": "application/json" } }),
      );
    const client = createPublicClient({
      transport: custom({
        request: async ({ method, params }) => {
          if (method === "eth_chainId") return "0x7a69";
          if (method === "eth_blockNumber") return "0x10";
          if (method !== "eth_call") throw new Error("Unexpected RPC");
          const data = Array.isArray(params) ? params[0]?.data : undefined;
          if (data === toFunctionSelector("VERSION()"))
            return encodeAbiParameters([{ type: "string" }], ["1.5.0"]);
          if (data === toFunctionSelector("nonce()"))
            return encodeAbiParameters([{ type: "uint256" }], [0n]);
          if (data === toFunctionSelector("getThreshold()"))
            return encodeAbiParameters([{ type: "uint256" }], [1n]);
          return encodeAbiParameters([{ type: "address[]" }], [[recipient]]);
        },
        retryCount: 0,
      }),
    });
    const clientFactory = vi.fn(() => client);
    const app = createApp({
      safeImportFetch: fetcher,
      discoveryChainPrefixes: { 31337: "fixture" },
      clientFactory,
      now: () => time,
    });
    const controllers = [new AbortController(), new AbortController()];
    const pending = controllers.map((controller) =>
      Promise.resolve(
        app.request(
          new Request(`https://local.test${path}`, { signal: controller.signal }),
          undefined,
          env,
        ),
      ),
    );
    try {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      time += 1000;
      expect(
        safeImportPageSchema.parse(await (await app.request(path, {}, env)).json()).status,
      ).toBe("rate_limited");
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect((await app.request(`/api/safe?chainId=31337&address=${safe}`, {}, env)).status).toBe(
        200,
      );
      expect(clientFactory).toHaveBeenCalledTimes(1);
    } finally {
      controllers.forEach((controller) => controller.abort());
      await Promise.all(pending);
    }
    time += 1000;
    fetcher.mockImplementation(async () => response());
    expect(safeImportPageSchema.parse(await (await app.request(path, {}, env)).json()).status).toBe(
      "ok",
    );
  });
  it("shares the existing thirty/minute IP accounting, without global quota claims", async () => {
    let time = Date.parse(stamp);
    const { app, fetcher } = fixture(undefined, () => time);
    const statuses = await Array.from({ length: 31 }).reduce<Promise<string[]>>(
      async (previous, _, index) => {
        const results = await previous;
        time = Date.parse(stamp) + index * 1000;
        const packet = safeImportPageSchema.parse(await (await app.request(path, {}, env)).json());
        return [...results, packet.status];
      },
      Promise.resolve([]),
    );
    expect(statuses.slice(0, 30)).toEqual(Array.from({ length: 30 }, () => "ok"));
    expect(statuses[30]).toBe("rate_limited");
    expect(fetcher).toHaveBeenCalledTimes(30);
  });
});

describe("bounded nonce-filtered visible pending head", () => {
  it("skips an obsolete prefix with one fixed source GET and records the exact decimal query basis", async () => {
    const activeProposal = createProposal({
      chainId: query.chainId,
      safe: query.safe,
      transaction: { ...proposal.transaction, nonce: "9007199254740993" },
    });
    const active = {
      ...row(),
      ...activeProposal.transaction,
      safeTxHash: activeProposal.safeTxHash,
    };
    const obsolete = ["1", "2"].map((value) => {
      const prior = createProposal({
        chainId: query.chainId,
        safe,
        transaction: { ...proposal.transaction, nonce: "2", value },
      });
      return { ...row(), ...prior.transaction, safeTxHash: prior.safeTxHash };
    });
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      if (!url.searchParams.has("nonce__gte")) {
        url.searchParams.set("offset", "2");
        return Response.json(source(obsolete, 3, url.toString()));
      }
      expect(Object.fromEntries(url.searchParams)).toEqual({
        executed: "false",
        ordering: "nonce,created",
        trusted: "true",
        limit: "2",
        offset: "0",
        nonce__gte: "9007199254740993",
      });
      return Response.json(source([active]));
    });
    const unfiltered = await readSafeImportPage({
      query,
      retrievedAt: stamp,
      prefix: "fixture",
      signal: new AbortController().signal,
      fetcher,
    });
    expect(unfiltered.rows.map(({ proposal: parsed }) => parsed.transaction.nonce)).toEqual([
      "2",
      "2",
    ]);
    expect(unfiltered.hasMore).toBe(true);
    expect(
      unfiltered.rows.some(
        ({ proposal: parsed }) => parsed.safeTxHash === activeProposal.safeTxHash,
      ),
    ).toBe(false);
    expect(fetcher).toHaveBeenCalledOnce();
    fetcher.mockClear();
    const page = await readSafeImportPage({
      query,
      nonceFloor: "9007199254740993",
      retrievedAt: stamp,
      prefix: "fixture",
      signal: new AbortController().signal,
      fetcher,
    });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(page.status).toBe("ok");
    expect(page.nonceFloor).toBe("9007199254740993");
    expect(page.rows.map(({ proposal: parsed }) => parsed.safeTxHash)).toEqual([
      activeProposal.safeTxHash,
    ]);
    expect(page.rows[0]?.proposal.transaction).toEqual(activeProposal.transaction);
  });
  it("refuses rows below the requested floor and a continuation that drops the floor", async () => {
    await Promise.all(
      [
        source(),
        source(
          [row(), row()],
          4,
          `https://api.safe.global/tx-service/fixture/api/v2/safes/${safe}/multisig-transactions/?executed=false&ordering=nonce%2Ccreated&trusted=true&limit=2&offset=2`,
        ),
      ].map(async (raw) => {
        const fetcher = vi.fn<typeof fetch>(async () => Response.json(raw));
        const page = await readSafeImportPage({
          query,
          nonceFloor: "8",
          retrievedAt: stamp,
          prefix: "fixture",
          signal: new AbortController().signal,
          fetcher,
        });
        expect(page).toMatchObject({ status: "unavailable", nonceFloor: "8", rows: [] });
        expect(fetcher).toHaveBeenCalledOnce();
      }),
    );
  });
});
