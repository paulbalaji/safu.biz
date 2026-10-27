import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listNativeProposals, readNativeCursor } from "../src/native-list.js";
import { attachNativeExecutionReference } from "../src/native-execution-reference.js";
import { createProposal, proposalSchema } from "@safu/core";
import { zeroAddress } from "viem";

const scope = { chainId: 31337, safe: "0x4444444444444444444444444444444444444444" };
const tokenEnv = "SAFU_NATIVE_LIST_TEST_TOKEN";
const token = "c".repeat(43);
const bigNonce = "9007199254740993";
const page = {
  schemaVersion: "safu.native-proposals.v1",
  coverage: "retained-native-records",
  scope,
  observedAt: 2000,
  count: 2,
  revision: 7,
  results: [
    {
      safeTxHash: "0x" + "11".repeat(32),
      nonce: bigNonce,
      createdAt: 1000,
      expiresAt: 604801000,
      confirmations: 1,
    },
  ],
  next: { revision: 7, offset: 1, key: "opaque retained cursor", count: 2, observedAt: 2000 },
};
const query = { scope, nonceGte: "7", limit: 1 };
const base = "http://127.0.0.1:8787/";
const headers = { "content-type": "application/json", "cache-control": "no-store" };
const response = (value: unknown) => new Response(JSON.stringify(value), { headers });

beforeEach(() => vi.stubEnv(tokenEnv, token));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("native retained-list consumer", () => {
  it("returns one scoped retained page without treating its continuation as another request", async () => {
    const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      expect(url.pathname).toBe(`/api/native/v1/chains/31337/safes/${scope.safe}/proposals`);
      expect([...url.searchParams]).toEqual([
        ["nonceGte", "7"],
        ["limit", "1"],
      ]);
      expect(init?.method).toBe("GET");
      expect(init?.body).toBeUndefined();
      expect(init?.redirect).toBe("error");
      expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${token}`);
      return response(page);
    });
    vi.stubGlobal("fetch", fetch);
    expect(await listNativeProposals(query, base, tokenEnv)).toEqual(page);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("roundtrips an explicit opaque cursor and preserves exact uint256 strings", async () => {
    const last = { ...page, results: [{ ...page.results[0], nonce: "7" }], next: null };
    const fetch = vi.fn(async (input: string | URL | Request) => {
      expect(JSON.parse(new URL(String(input)).searchParams.get("cursor") ?? "null")).toEqual(
        page.next,
      );
      return response(last);
    });
    vi.stubGlobal("fetch", fetch);
    expect(await listNativeProposals({ ...query, cursor: page.next }, base, tokenEnv)).toEqual(
      last,
    );
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["wrong scope", { ...page, scope: { ...scope, chainId: 1 } }],
    ["invented coverage", { ...page, coverage: "all-safe-pending" }],
    ["invented pending status", { ...page, isExecuted: false }],
    ["false terminal page", { ...page, next: null }],
    ["nonadvancing cursor", { ...page, next: { ...page.next, offset: 0 } }],
    ["cursor revision change", { ...page, next: { ...page.next, revision: 8 } }],
    ["expired row", { ...page, results: [{ ...page.results[0], expiresAt: 2000 }] }],
    ["renewed TTL", { ...page, results: [{ ...page.results[0], expiresAt: 604801001 }] }],
    ["below explicit nonce", { ...page, results: [{ ...page.results[0], nonce: "6" }] }],
  ])("refuses %s without a retry", async (_label, value) => {
    const fetch = vi.fn(async () => response(value));
    vi.stubGlobal("fetch", fetch);
    await expect(listNativeProposals(query, base, tokenEnv)).rejects.toThrow("could not be read");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["duplicate identity", [page.results[0], page.results[0]]],
    [
      "duplicate hash at different descending nonces",
      [page.results[0], { ...page.results[0], nonce: "7" }],
    ],
    [
      "ascending nonce order",
      [
        { ...page.results[0], nonce: "7" },
        { ...page.results[0], safeTxHash: "0x" + "22".repeat(32) },
      ],
    ],
  ])("refuses %s after page-size validation", async (_label, results) => {
    const fetch = vi.fn(async () => response({ ...page, results, next: null }));
    vi.stubGlobal("fetch", fetch);
    await expect(listNativeProposals({ ...query, limit: 2 }, base, tokenEnv)).rejects.toThrow(
      "could not be read",
    );
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("accepts distinct proposal identities in descending nonce order", async () => {
    const value = {
      ...page,
      results: [
        page.results[0],
        { ...page.results[0], nonce: "7", safeTxHash: "0x" + "22".repeat(32) },
      ],
      next: null,
    };
    const fetch = vi.fn(async () => response(value));
    vi.stubGlobal("fetch", fetch);
    expect(await listNativeProposals({ ...query, limit: 2 }, base, tokenEnv)).toEqual(value);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([401, 403, 409, 410, 429, 501, 503])(
    "refuses status%s without retrying",
    async (status) => {
      const fetch = vi.fn(async () => new Response("{}", { status, headers }));
      vi.stubGlobal("fetch", fetch);
      await expect(listNativeProposals(query, base, tokenEnv)).rejects.toThrow(
        status === 409 ? "Start a new list without the cursor" : `HTTP ${status}`,
      );
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    "https://127.0.0.1:8787/",
    "http://localhost:8787/",
    "http://user:secret@127.0.0.1:8787/",
    "http://127.0.0.1:8787/path",
  ])("refuses an unowned base before transport: %s", async (url) => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(listNativeProposals(query, url, tokenEnv)).rejects.toThrow("owned loopback");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses a wrong token or invalid query before transport", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(
      listNativeProposals({ ...query, nonceGte: "-1" }, base, tokenEnv),
    ).rejects.toThrow();
    await expect(listNativeProposals({ ...query, limit: 101 }, base, tokenEnv)).rejects.toThrow();
    vi.stubEnv(tokenEnv, "invalid");
    await expect(listNativeProposals(query, base, tokenEnv)).rejects.toThrow(
      "token is unavailable",
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses an overlong encoded cursor query before transport", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(
      listNativeProposals(
        { ...query, cursor: { ...page.next, key: "\u0800".repeat(256) } },
        base,
        tokenEnv,
      ),
    ).rejects.toThrow("URL limit");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("accepts a valid JSON document at the exact64KiB response boundary", async () => {
    const body = JSON.stringify(page);
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(body + " ".repeat(65536 - body.length), {
            headers: { ...headers, "content-length": "65536" },
          }),
      ),
    );
    expect(await listNativeProposals(query, base, tokenEnv)).toEqual(page);
  });

  it.each([true, false])(
    "cancels a %s-declared oversized response without retry",
    async (declared) => {
      let cancelled = false;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(65537));
        },
        cancel() {
          cancelled = true;
        },
      });
      const fetch = vi.fn(
        async () =>
          new Response(body, {
            headers: { ...headers, ...(declared ? { "content-length": "65537" } : {}) },
          }),
      );
      vi.stubGlobal("fetch", fetch);
      await expect(listNativeProposals(query, base, tokenEnv)).rejects.toThrow("could not be read");
      expect(cancelled).toBe(true);
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it("aborts a stalled body and never queues a replacement request", async () => {
    const abort = new AbortController();
    let cancelled = false;
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(abort.signal);
    const fetch = vi.fn(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            cancel() {
              cancelled = true;
            },
          }),
          { headers },
        ),
    );
    vi.stubGlobal("fetch", fetch);
    const result = listNativeProposals(query, base, tokenEnv);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    abort.abort();
    await expect(result).rejects.toThrow("could not be read");
    expect(AbortSignal.timeout).toHaveBeenCalledWith(10000);
    expect(cancelled).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

const executable = fileURLToPath(new URL("../dist/index.js", import.meta.url));
function run(args: string[]) {
  return new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    const environment: NodeJS.ProcessEnv = { ...process.env, [tokenEnv]: token };
    delete environment.SAFU_PRIVATE_KEY;
    execFile(
      process.execPath,
      [executable, ...args],
      {
        timeout: 5000,
        maxBuffer: 65536,
        env: environment,
      },
      (error, stdout, stderr) => (error ? reject(error) : resolve({ stdout, stderr })),
    );
  });
}

describe("native cursor file boundary", () => {
  it("parses only an explicit regular continuation file and refuses oversize/symlink input", async () => {
    const directory = await mkdtemp(join(tmpdir(), "safu-native-cursor-"));
    const path = join(directory, "cursor.json");
    try {
      await writeFile(path, JSON.stringify(page.next));
      expect(await readNativeCursor(path)).toEqual(page.next);
      const link = join(directory, "link.json");
      await symlink(path, link);
      await expect(readNativeCursor(link)).rejects.toThrow();
      await writeFile(path, " ".repeat(2049));
      await expect(readNativeCursor(path)).rejects.toThrow("limit");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("native-list actual CLI HTTP boundary", () => {
  it.each(["first", "cursor", "redirect"])(
    "uses one real GET for%s, never following cursor or redirect",
    async (mode) => {
      const useCursor = mode === "cursor";
      const requests: {
        method: string | undefined;
        url: string | undefined;
        authorization: string | undefined;
      }[] = [];
      const value = useCursor
        ? { ...page, results: [{ ...page.results[0], nonce: "7" }], next: null }
        : page;
      const server = createServer((request, reply) => {
        requests.push({
          method: request.method,
          url: request.url,
          authorization: request.headers.authorization,
        });
        reply.writeHead(mode === "redirect" ? 302 : 200, {
          ...headers,
          ...(mode === "redirect"
            ? { location: `http://${request.headers.host}/must-not-follow` }
            : {}),
        });
        reply.end(JSON.stringify(value));
      });
      const directory = await mkdtemp(join(tmpdir(), "safu-native-list-cli-"));
      try {
        await new Promise<void>((resolve, reject) => {
          server.once("error", reject);
          server.listen(0, "127.0.0.1", resolve);
        });
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Missing owned listener");
        const args = [
          "native-list",
          "--chain-id",
          "31337",
          "--safe",
          scope.safe,
          "--native-url",
          `http://127.0.0.1:${address.port}/`,
          "--native-token-env",
          tokenEnv,
          "--nonce-gte",
          "7",
          "--limit",
          "1",
        ];
        if (useCursor) {
          const cursor = join(directory, "cursor.json");
          await writeFile(cursor, JSON.stringify(page.next));
          args.push("--cursor-file", cursor);
        }
        if (mode === "redirect") {
          await expect(run(args)).rejects.toThrow("Native retained proposals could not be read");
        } else {
          const result = await run(args);
          expect(result.stderr).toBe("");
          expect(JSON.parse(result.stdout)).toEqual(value);
        }
        expect(requests).toHaveLength(1);
        expect(requests[0]?.method).toBe("GET");
        expect(requests[0]?.authorization).toBe(`Bearer ${token}`);
        const url = new URL(requests[0]?.url ?? "", "http://127.0.0.1");
        expect(url.pathname).toBe(`/api/native/v1/chains/31337/safes/${scope.safe}/proposals`);
        expect(url.searchParams.get("nonceGte")).toBe("7");
        expect(url.searchParams.get("limit")).toBe("1");
        expect(url.searchParams.get("cursor")).toBe(useCursor ? JSON.stringify(page.next) : null);
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        );
        await rm(directory, { recursive: true, force: true });
      }
    },
  );

  it("rejects repeated or unrelated options before its one-request boundary", async () => {
    await expect(run(["native-list", "--limit", "1", "--limit", "2"])).rejects.toThrow(
      "Repeated native-list option",
    );
    await expect(run(["native-list", "--rpc-url", "http://127.0.0.1:1"])).rejects.toThrow(
      "Unsupported native-list option",
    );
  });
});

describe("shared native response extraction preserves reference attachment", () => {
  const proposal = createProposal({
    ...scope,
    transaction: {
      to: scope.safe,
      value: "0",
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
  const transactionHash = proposalSchema.shape.safeTxHash.parse("0x" + "33".repeat(32));
  const result = {
    schemaVersion: "safu.native-execution-reference-result.v1",
    scope,
    safeTxHash: proposal.safeTxHash,
    executionReference: { transactionHash, attachedAt: 2000 },
    created: true,
  };
  it("preserves exact POST body and scoped successful result", async () => {
    const fetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      expect(init?.method).toBe("POST");
      expect(init?.redirect).toBe("error");
      expect(JSON.parse(String(init?.body))).toEqual({
        schemaVersion: "safu.native-execution-reference.v1",
        scope,
        safeTxHash: proposal.safeTxHash,
        transactionHash,
      });
      return new Response(JSON.stringify(result), { status: 201, headers });
    });
    vi.stubGlobal("fetch", fetch);
    expect(await attachNativeExecutionReference(proposal, transactionHash, base, tokenEnv)).toEqual(
      result,
    );
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("retains the original16KiB attachment cap and uncertain-response refusal", async () => {
    const text = JSON.stringify(result);
    const fetch = vi.fn(
      async () => new Response(text + " ".repeat(16385 - text.length), { status: 201, headers }),
    );
    vi.stubGlobal("fetch", fetch);
    await expect(
      attachNativeExecutionReference(proposal, transactionHash, base, tokenEnv),
    ).rejects.toThrow("response is uncertain");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
