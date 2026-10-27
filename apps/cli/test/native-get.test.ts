import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createProposal, safeTypedData } from "@safu/core";
import {
  NATIVE_COORDINATION_LIMITS,
  type NativeCoordinationRecord,
} from "@safu/core/native-coordination";
import { privateKeyToAccount } from "viem/accounts";
import { getNativeProposal } from "../src/native-get.js";

const scope = { chainId: 31337, safe: "0x4444444444444444444444444444444444444444" };
const tokenEnv = "SAFU_NATIVE_GET_TEST_TOKEN";
const token = "c".repeat(43);
const base = "http://127.0.0.1:8787/";
const headers = { "content-type": "application/json", "cache-control": "no-store" };
const refused = "Native retained proposal could not be read. No request was retried.";
// Public synthetic test key; never read from a signing-key environment variable.
const historicalOwner = privateKeyToAccount(
  "0x1111111111111111111111111111111111111111111111111111111111111111",
);

async function record(operation: 0 | 1 = 0, data = "0x1234"): Promise<NativeCoordinationRecord> {
  const proposal = createProposal({
    ...scope,
    transaction: {
      to: "0x5555555555555555555555555555555555555555",
      value: "9007199254740993",
      data,
      operation,
      safeTxGas: "17",
      baseGas: "18",
      gasPrice: "19",
      gasToken: "0x7777777777777777777777777777777777777777",
      refundReceiver: "0x8888888888888888888888888888888888888888",
      nonce: "9007199254740993",
    },
  });
  return {
    schemaVersion: "safu.native-proposal.v1",
    proposal,
    createdAt: 1000,
    expiresAt: 1000 + NATIVE_COORDINATION_LIMITS.retentionMs,
    executionReference: { transactionHash: proposal.safeTxHash, attachedAt: 1200 },
    confirmations: [
      {
        owner: historicalOwner.address,
        signature: await historicalOwner.signTypedData(safeTypedData(proposal)),
        confirmedAt: 1100,
        observation: {
          observedAt: 1099,
          blockNumber: "12",
          version: "1.3.0",
          nonce: "7",
          threshold: 1,
          ownerCount: 2,
          nonceRelation: "queued",
        },
      },
    ],
  };
}
const response = (value: unknown) => new Response(JSON.stringify(value), { headers });
beforeEach(() => vi.stubEnv(tokenEnv, token));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("native-get retained-record boundary", () => {
  it.each([0, 1] as const)(
    "reads exact signed fields and historical metadata for operation%s with one GET",
    async (operation) => {
      const value = await record(operation);
      const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(String(input));
        expect(url.href).toBe(
          `${base}api/native/v1/chains/31337/safes/${scope.safe}/proposals/${value.proposal.safeTxHash}`,
        );
        expect(init?.method).toBe("GET");
        expect(init?.body).toBeUndefined();
        expect(init?.redirect).toBe("error");
        expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${token}`);
        expect(new Headers(init?.headers).get("accept")).toBe("application/json");
        return response(value);
      });
      vi.stubGlobal("fetch", fetch);
      expect(
        await getNativeProposal(
          scope,
          value.proposal.safeTxHash.toUpperCase().replace("0X", "0x"),
          base,
          tokenEnv,
        ),
      ).toEqual(value);
      expect(fetch).toHaveBeenCalledTimes(1);
      // No current-owner lookup or status inferred from the historical signature/reference.
      expect(Object.keys(value).sort()).toEqual([
        "confirmations",
        "createdAt",
        "executionReference",
        "expiresAt",
        "proposal",
        "schemaVersion",
      ]);
    },
  );

  it.each(["chain", "safe", "hash"])(
    "refuses a different requested%s even if the returned proposal is internally canonical",
    async (field) => {
      const value = await record();
      const fetch = vi.fn(async () => response(value));
      vi.stubGlobal("fetch", fetch);
      const selectedScope =
        field === "chain"
          ? { ...scope, chainId: 1 }
          : field === "safe"
            ? { ...scope, safe: "0x6666666666666666666666666666666666666666" }
            : scope;
      const selectedHash = field === "hash" ? "0x" + "99".repeat(32) : value.proposal.safeTxHash;
      await expect(
        getNativeProposal(selectedScope, selectedHash, base, tokenEnv),
      ).rejects.toMatchObject({ message: refused });
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it.each<{ name: string; change(value: NativeCoordinationRecord): unknown }>([
    { name: "unknown record field", change: (value) => ({ ...value, isExecuted: false }) },
    {
      name: "unknown nested observation field",
      change: (value) => ({
        ...value,
        confirmations: value.confirmations.map((entry) => ({
          ...entry,
          observation: { ...entry.observation, currentOwner: true },
        })),
      }),
    },
    {
      name: "tampered signed calldata retaining old hash",
      change: (value) => ({
        ...value,
        proposal: {
          ...value.proposal,
          transaction: { ...value.proposal.transaction, data: "0xabcd" },
        },
      }),
    },
    {
      name: "malformed signature length",
      change: (value) => ({
        ...value,
        confirmations: value.confirmations.map((entry) => ({
          ...entry,
          signature: entry.signature.slice(0, -2),
        })),
      }),
    },
    { name: "renewed expiry", change: (value) => ({ ...value, expiresAt: value.expiresAt + 1 }) },
    {
      name: "duplicate historical owner",
      change: (value) => ({
        ...value,
        confirmations: value.confirmations.concat(value.confirmations),
      }),
    },
    {
      name: "observation after confirmation",
      change: (value) => ({
        ...value,
        confirmations: value.confirmations.map((entry) => ({
          ...entry,
          observation: { ...entry.observation, observedAt: entry.confirmedAt + 1 },
        })),
      }),
    },
  ])("refuses$name without returning a partial record", async ({ change }) => {
    const value = await record();
    const fetch = vi.fn(async () => response(change(value)));
    vi.stubGlobal("fetch", fetch);
    await expect(
      getNativeProposal(scope, value.proposal.safeTxHash, base, tokenEnv),
    ).rejects.toMatchObject({ message: refused });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([401, 403, 404, 410, 429, 503])(
    "keeps HTTP%s explicit without logging its body or retrying",
    async (status) => {
      const value = await record();
      const fetch = vi.fn(
        async () => new Response("private-provider-detail\u001b[31m", { status, headers }),
      );
      vi.stubGlobal("fetch", fetch);
      await expect(
        getNativeProposal(scope, value.proposal.safeTxHash, base, tokenEnv),
      ).rejects.toMatchObject({
        message: `Native retained proposal could not be read (HTTP ${status}). No request was retried.`,
      });
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["json", "cache", "parse", "provider"])(
    "redacts%s response/transport failures",
    async (kind) => {
      const value = await record();
      const fetch = vi.fn(async () => {
        if (kind === "provider") throw new Error(`Bearer ${token}\u001b[31m`);
        if (kind === "parse") return new Response("not JSON", { headers });
        return new Response(JSON.stringify(value), {
          headers: {
            ...headers,
            ...(kind === "json" ? { "content-type": "text/plain" } : { "cache-control": "public" }),
          },
        });
      });
      vi.stubGlobal("fetch", fetch);
      await expect(
        getNativeProposal(scope, value.proposal.safeTxHash, base, tokenEnv),
      ).rejects.toMatchObject({ message: refused });
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it("accepts a complete1MiB streamed JSON body rather than silently applying the list64KiB cap", async () => {
    const value = await record(0, "0x" + "ab".repeat(40000));
    const json = JSON.stringify(value);
    expect(Buffer.byteLength(json)).toBeGreaterThan(65536);
    const body = json + " ".repeat(1048576 - Buffer.byteLength(json));
    const fetch = vi.fn(
      async () => new Response(body, { headers: { ...headers, "content-length": "1048576" } }),
    );
    vi.stubGlobal("fetch", fetch);
    expect(await getNativeProposal(scope, value.proposal.safeTxHash, base, tokenEnv)).toEqual(
      value,
    );
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])(
    "cancels declared/actual overflow (declared=%s) with no replacement request",
    async (declared) => {
      const value = await record();
      let cancelled = false;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(1048577));
        },
        cancel() {
          cancelled = true;
        },
      });
      const fetch = vi.fn(
        async () =>
          new Response(stream, {
            headers: { ...headers, ...(declared ? { "content-length": "1048577" } : {}) },
          }),
      );
      vi.stubGlobal("fetch", fetch);
      await expect(
        getNativeProposal(scope, value.proposal.safeTxHash, base, tokenEnv),
      ).rejects.toMatchObject({ message: refused });
      expect(cancelled).toBe(true);
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it("uses the ten-second operation signal to cancel a stalled body without retry", async () => {
    const value = await record();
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
    const pending = getNativeProposal(scope, value.proposal.safeTxHash, base, tokenEnv);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    abort.abort();
    await expect(pending).rejects.toMatchObject({ message: refused });
    expect(cancelled).toBe(true);
    expect(AbortSignal.timeout).toHaveBeenCalledWith(10000);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    "https://127.0.0.1:8787/",
    "http://localhost:8787/",
    "http://secret@127.0.0.1:8787/",
    "http://127.0.0.1:8787/path",
  ])("refuses unsafe base%s before I/O", async (selectedBase) => {
    const value = await record();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(
      getNativeProposal(scope, value.proposal.safeTxHash, selectedBase, tokenEnv),
    ).rejects.toMatchObject({ message: refused });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses invalid identity and signing-key/token options before I/O", async () => {
    const value = await record();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(
      getNativeProposal({ ...scope, extra: true }, value.proposal.safeTxHash, base, tokenEnv),
    ).rejects.toMatchObject({ message: refused });
    await expect(getNativeProposal(scope, "invalid-hash", base, tokenEnv)).rejects.toMatchObject({
      message: refused,
    });
    await expect(
      getNativeProposal(scope, value.proposal.safeTxHash, base, "SAFU_PRIVATE_KEY"),
    ).rejects.toMatchObject({ message: refused });
    await expect(
      getNativeProposal(scope, value.proposal.safeTxHash, base, "bad-token-name"),
    ).rejects.toMatchObject({ message: refused });
    vi.stubEnv(tokenEnv, "bad-token");
    await expect(
      getNativeProposal(scope, value.proposal.safeTxHash, base, tokenEnv),
    ).rejects.toMatchObject({ message: refused });
    expect(fetch).not.toHaveBeenCalled();
  });
});

const executable = fileURLToPath(new URL("../dist/index.js", import.meta.url));
function run(args: string[]) {
  const environment: NodeJS.ProcessEnv = { ...process.env, [tokenEnv]: token };
  delete environment.SAFU_PRIVATE_KEY;
  return new Promise<{
    code: number | string;
    signal: NodeJS.Signals | null;
    killed: boolean;
    stdout: string;
    stderr: string;
  }>((resolve) => {
    execFile(
      process.execPath,
      [executable, ...args],
      { timeout: 5000, maxBuffer: 2 * 1048576, env: environment },
      (error, stdout, stderr) =>
        resolve({
          code: error ? (error.code ?? "unknown-child-error") : 0,
          signal: error?.signal ?? null,
          killed: error?.killed ?? false,
          stdout,
          stderr,
        }),
    );
  });
}
describe("native-get actual CLI/HTTP boundary", () => {
  it.each(["record", "missing", "redirect"])(
    "uses one exact GET for%s without a signing key",
    async (mode) => {
      const value = await record();
      const requests: {
        method: string | undefined;
        path: string | undefined;
        authorization: string | undefined;
      }[] = [];
      const server = createServer((request, reply) => {
        requests.push({
          method: request.method,
          path: request.url,
          authorization: request.headers.authorization,
        });
        reply.writeHead(mode === "record" ? 200 : mode === "missing" ? 404 : 302, {
          ...headers,
          ...(mode === "redirect"
            ? { location: `http://${request.headers.host}/must-not-follow` }
            : {}),
        });
        reply.end(mode === "record" ? JSON.stringify(value) : "private-server-detail");
      });
      try {
        await new Promise<void>((resolve, reject) => {
          server.once("error", reject);
          server.listen(0, "127.0.0.1", resolve);
        });
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Missing owned listener");
        const result = await run([
          "native-get",
          "--chain-id",
          "31337",
          "--safe",
          scope.safe,
          "--safe-tx-hash",
          value.proposal.safeTxHash,
          "--native-url",
          `http://127.0.0.1:${address.port}/`,
          "--native-token-env",
          tokenEnv,
        ]);
        expect(result.code).toBe(mode === "record" ? 0 : 1);
        expect(result.signal).toBeNull();
        expect(result.killed).toBe(false);
        if (mode === "record") {
          expect(result.stderr).toBe("");
          expect(JSON.parse(result.stdout)).toEqual(value);
          expect(Buffer.byteLength(result.stdout)).toBeLessThanOrEqual(1048577);
        } else {
          expect(result.stdout).toBe("");
          expect(result.stderr).toContain("Native retained proposal could not be read");
          expect(result.stderr).not.toContain("private-server-detail");
        }
        expect(requests).toEqual([
          {
            method: "GET",
            path: `/api/native/v1/chains/31337/safes/${scope.safe}/proposals/${value.proposal.safeTxHash}`,
            authorization: `Bearer ${token}`,
          },
        ]);
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        );
      }
    },
  );

  it("rejects duplicate and foreign options before its network boundary", async () => {
    const duplicate = await run(["native-get", "--safe-tx-hash", "a", "--safe-tx-hash", "b"]);
    expect(duplicate.code).toBe(1);
    expect(duplicate.stdout).toBe("");
    expect(duplicate.stderr).toContain("Repeated native-get option");
    const foreign = await run(["native-get", "--rpc-url", "http://127.0.0.1:1"]);
    expect(foreign.code).toBe(1);
    expect(foreign.stderr).toContain("Unsupported native-get option");
  });
});
