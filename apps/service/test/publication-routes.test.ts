import { describe, expect, it, vi } from "vitest";
import {
  createPublicClient,
  custom,
  encodeAbiParameters,
  encodeEventTopics,
  keccak256,
  toHex,
  zeroAddress,
} from "viem";
import { createProposal, encodeProposalEnvelope, proposalPublisherAbi } from "@safu/core";
import {
  publisherDeploymentSchema,
  publicationPlanSchema,
} from "@safu/core/publication-coordination";
import { createApp } from "../src/index.js";

const safe = "0x1111111111111111111111111111111111111111";
const proposalPublisher = "0x2222222222222222222222222222222222222222";
const approvalPublisher = "0x3333333333333333333333333333333333333333";
const payer = "0x4444444444444444444444444444444444444444";
const runtime = "0x6000";
const hash = toHex(90n, { size: 32 });
const blockHash = (number: bigint) => toHex(number, { size: 32 });
const deployment = publisherDeploymentSchema.parse({
  schemaVersion: "safu.publishers.v1",
  chainId: 31337,
  proposalPublisher: {
    address: proposalPublisher,
    runtimeHash: keccak256(runtime),
    deploymentBlock: "1",
    deploymentBlockHash: blockHash(1n),
  },
  approvalPublisher: {
    address: approvalPublisher,
    runtimeHash: keccak256(runtime),
    deploymentBlock: "2",
    deploymentBlockHash: blockHash(2n),
  },
  policy: { confirmations: 2, maxBlocksPerJob: 100 },
});
const proposal = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    to: payer,
    value: "7",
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
const prepare = { kind: "proposal", proposal, payer };
const recovery = { chainId: 31337, proposal: { transactionHash: hash, logIndex: 0 } };
const scope = { chainId: 31337, safe };
const id = "11111111-1111-4111-8111-111111111111";
const privateError = "https://private-rpc.invalid/v2/synthetic-private-key";
const post = (body: unknown, headers: Record<string, string> = {}) => ({
  method: "POST",
  headers: { "Content-Type": "application/json", ...headers },
  body: JSON.stringify(body),
});
const bodies: Readonly<Record<string, unknown>> = {
  prepare,
  recover: recovery,
  retain: recovery,
  jobs: scope,
};

function fixture(
  options: {
    failure?: boolean;
    pending?: boolean;
    wrongReceiptChain?: boolean;
    corruptMirror?: boolean;
  } = {},
) {
  const methods: string[] = [];
  const signals: AbortSignal[] = [];
  const requests: Request[] = [];
  const get = vi.fn(async () =>
    options.corruptMirror
      ? {
          size: 3,
          body: new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array([1, 2, 3]));
              controller.close();
            },
          }),
        }
      : null,
  );
  const put = vi.fn(async () => {
    throw new Error("HTTP requests must not directly write the bucket");
  });
  const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return Response.json({ status: "fixture-forwarded" });
  });
  const namespace = { getByName: vi.fn(() => ({ fetch: fetcher })) };
  const client = createPublicClient({
    ccipRead: false,
    transport: custom(
      {
        request: async ({ method, params }) => {
          methods.push(method);
          if (options.failure) throw new Error(privateError);
          if (options.pending) return new Promise<never>(() => {});
          const args: unknown[] = Array.isArray(params) ? params : [];
          if (method === "eth_chainId") return "0x7a69";
          if (method === "eth_blockNumber") return "0x64";
          if (method === "eth_getCode") return runtime;
          if (method === "eth_getBlockByNumber") {
            const number = BigInt(String(args[0]));
            return {
              hash: blockHash(number),
              number: toHex(number),
              gasLimit: "0x1000000",
              transactions: [],
            };
          }
          if (method === "eth_estimateGas") return "0x186a0";
          if (method === "eth_call") return proposal.safeTxHash;
          if (method === "eth_getTransactionReceipt") {
            const published = options.wrongReceiptChain
              ? createProposal({
                  chainId: 1,
                  safe: proposal.safe,
                  transaction: proposal.transaction,
                })
              : proposal;
            const envelope = encodeProposalEnvelope(published);
            return {
              transactionHash: hash,
              blockHash: blockHash(90n),
              blockNumber: "0x5a",
              status: "0x1",
              transactionIndex: "0x0",
              logs: [
                {
                  address: proposalPublisher,
                  transactionHash: hash,
                  blockHash: blockHash(90n),
                  blockNumber: "0x5a",
                  removed: false,
                  logIndex: "0x0",
                  transactionIndex: "0x0",
                  topics: encodeEventTopics({
                    abi: proposalPublisherAbi,
                    eventName: "ProposalPublished",
                    args: {
                      safe,
                      claimedSafeTxHash: published.safeTxHash,
                      envelopeHash: keccak256(envelope),
                    },
                  }),
                  data: encodeAbiParameters([{ type: "bytes" }], [envelope]),
                },
              ],
            };
          }
          throw new Error(`Unexpected test RPC ${method}`);
        },
      },
      { retryCount: 0 },
    ),
  });
  const factory = vi.fn((_chain: { rpcUrl: string }, signal: AbortSignal) => {
    signals.push(signal);
    return client;
  });
  const app = createApp({ publicationClientFactory: factory });
  const env = {
    SAFU_RPC_URLS_JSON: JSON.stringify({
      "31337": { name: "Local Anvil", rpcUrl: "http://127.0.0.1:8545" },
    }),
    SAFU_LOCAL_PUBLICATIONS_JSON: JSON.stringify([deployment]),
    PUBLICATION_ARCHIVE: { get, put },
    PUBLICATION_DISCOVERY: namespace,
  };
  return { app, env, methods, signals, factory, get, put, fetcher, namespace, requests };
}

describe("publication HTTP activation and strict boundaries", () => {
  it("keeps all31productionchains disabled when no local deployment is configured", async () => {
    const f = fixture();
    const env = { ALCHEMY_API_KEY: "synthetic-test-key" };
    const catalog = await f.app.request("/api/chains", {}, env);
    const body: unknown = await catalog.json();
    if (!body || typeof body !== "object" || !("chains" in body) || !Array.isArray(body.chains))
      throw new Error("Missing chain catalog");
    expect(body.chains).toHaveLength(31);
    const results = await Promise.all(
      body.chains.map(async (chain: unknown) => {
        if (!chain || typeof chain !== "object" || !("chainId" in chain))
          throw new Error("Missing chain ID");
        return f.app.request(`/api/publications/config?chainId=${String(chain.chainId)}`, {}, env);
      }),
    );
    await Promise.all(
      results.map(async (response) =>
        expect(await response.json()).toMatchObject({
          mode: "local-only",
          deployment: null,
          archiveAvailable: false,
          discoveryAvailable: false,
        }),
      ),
    );
    expect(f.factory).not.toHaveBeenCalled();
    expect(f.namespace.getByName).not.toHaveBeenCalled();
  });
  it("advertises only configured loopback publisher metadata and no server connection details", async () => {
    const f = fixture();
    const response = await f.app.request("/api/publications/config?chainId=31337", {}, f.env);
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(JSON.parse(text)).toMatchObject({
      deployment,
      archiveAvailable: true,
      discoveryAvailable: true,
    });
    expect(text).not.toMatch(/127\.0\.0\.1|rpcUrl|synthetic-private-key/);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(f.factory).not.toHaveBeenCalled();
  });
  it.each([
    "/api/publications/config?chainId=31337&chainId=31337",
    "/api/publications/config?chainId=31337&url=https://attacker.invalid",
    "/api/publications/config",
    `/api/publications/mirror?chainId=31337&envelopeHash=${hash}&evidenceHash=${hash}&key=arbitrary`,
    `/api/publications/mirror?chainId=31337&chainId=31337&envelopeHash=${hash}&evidenceHash=${hash}`,
    `/api/publications/jobs/${id}?chainId=31337&offset=0&offset=1`,
    `/api/publications/jobs/${id}?chainId=31337&url=https://attacker.invalid`,
    `/api/publications/jobs/not-a-uuid?chainId=31337`,
    `/api/publications/jobs/${id}?chainId=31337&offset=65`,
  ])(
    "refuses unknown, repeated or malformed query input before RPC or storage: %s",
    async (path) => {
      const f = fixture();
      expect((await f.app.request(path, {}, f.env)).status).toBe(400);
      expect(f.factory).not.toHaveBeenCalled();
      expect(f.namespace.getByName).not.toHaveBeenCalled();
      expect(f.get).not.toHaveBeenCalled();
      expect(f.put).not.toHaveBeenCalled();
    },
  );
  it.each(Object.entries(bodies))(
    "refuses query parameters and foreign-origin %s before work",
    async (route, body) => {
      const f = fixture();
      expect(
        (await f.app.request(`/api/publications/${route}?unexpected=1`, post(body), f.env)).status,
      ).toBe(400);
      expect(
        (
          await f.app.request(
            `/api/publications/${route}`,
            post(body, { Origin: "https://attacker.invalid" }),
            f.env,
          )
        ).status,
      ).toBe(400);
      expect(f.factory).not.toHaveBeenCalled();
      expect(f.namespace.getByName).not.toHaveBeenCalled();
      expect(f.get).not.toHaveBeenCalled();
      expect(f.put).not.toHaveBeenCalled();
    },
  );
  it("refuses a foreign-origin cancellation without contacting the deployment object", async () => {
    const f = fixture();
    expect(
      (
        await f.app.request(
          `/api/publications/jobs/${id}?chainId=31337`,
          { method: "DELETE", headers: { Origin: "https://attacker.invalid" } },
          f.env,
        )
      ).status,
    ).toBe(400);
    expect(f.namespace.getByName).not.toHaveBeenCalled();
  });
  it.each([
    { ...prepare, rpcUrl: "https://attacker.invalid" },
    { ...prepare, publisher: proposalPublisher },
    { ...prepare, privateKey: "caller-private-material" },
  ])(
    "refuses caller provider, publisher or signing-key configuration before reads",
    async (body) => {
      const f = fixture();
      expect((await f.app.request("/api/publications/prepare", post(body), f.env)).status).toBe(
        400,
      );
      expect(f.factory).not.toHaveBeenCalled();
    },
  );
  it("rejects nonlocal publisher activation and non-root loopback RPCs before clients or objects", async () => {
    const f = fixture();
    const foreign = {
      ...f.env,
      SAFU_LOCAL_PUBLICATIONS_JSON: JSON.stringify([{ ...deployment, chainId: 1 }]),
    };
    expect((await f.app.request("/api/publications/config?chainId=1", {}, foreign)).status).toBe(
      400,
    );
    const nonlocal = {
      ...f.env,
      SAFU_RPC_URLS_JSON: JSON.stringify({
        "31337": { name: "Forbidden", rpcUrl: "https://attacker.invalid" },
      }),
    };
    expect(
      (await f.app.request("/api/publications/prepare", post(prepare), nonlocal)).status,
    ).toBeGreaterThanOrEqual(400);
    const path = {
      ...f.env,
      SAFU_RPC_URLS_JSON: JSON.stringify({
        "31337": { name: "Forbidden", rpcUrl: "http://127.0.0.1:8545/path" },
      }),
    };
    expect(
      (await f.app.request("/api/publications/prepare", post(prepare), path)).status,
    ).toBeGreaterThanOrEqual(400);
    expect(f.factory).not.toHaveBeenCalled();
    expect(f.namespace.getByName).not.toHaveBeenCalled();
  });
  it.each(Object.entries(bodies))(
    "enforces actual JSON bytes and content type for %s",
    async (route) => {
      const f = fixture();
      const path = `/api/publications/${route}`;
      const oversized = await f.app.request(
        path,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "Content-Length": "1" },
          body: " ".repeat(1024 * 1024 + 1),
        },
        f.env,
      );
      expect(oversized.status).toBe(413);
      expect(await oversized.json()).toMatchObject({ error: { code: "body_too_large" } });
      expect(
        (
          await f.app.request(
            path,
            { method: "POST", headers: { "Content-Type": "text/plain" }, body: "{}" },
            f.env,
          )
        ).status,
      ).toBe(415);
      expect(
        (
          await f.app.request(
            path,
            { method: "POST", headers: { "Content-Type": "application/json" }, body: "{" },
            f.env,
          )
        ).status,
      ).toBe(400);
      expect(f.factory).not.toHaveBeenCalled();
      expect(f.namespace.getByName).not.toHaveBeenCalled();
      expect(f.put).not.toHaveBeenCalled();
    },
  );
  it("cancels a body that never completes at the existing five-second deadline", async () => {
    vi.useFakeTimers();
    try {
      const f = fixture();
      let cancelled = false;
      const init = {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        duplex: "half",
        body: new ReadableStream<Uint8Array>({
          cancel() {
            cancelled = true;
          },
        }),
      };
      const pending = f.app.request("/api/publications/prepare", init, f.env);
      await vi.advanceTimersByTimeAsync(5001);
      const response = await pending;
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "body_timeout" } });
      expect(cancelled).toBe(true);
      expect(f.factory).not.toHaveBeenCalled();
      expect(f.put).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("publication HTTP work, isolation and admission", () => {
  it("returns a canonical zero-value publication plan with no signing, submission or bucket write", async () => {
    const f = fixture();
    const response = await f.app.request(
      "/api/publications/prepare",
      post(prepare, { Origin: "http://localhost" }),
      f.env,
    );
    expect(response.status).toBe(200);
    const plan = publicationPlanSchema.parse(await response.json());
    expect(plan).toMatchObject({
      kind: "proposal",
      to: proposalPublisher,
      value: "0",
      proposal,
      deployment,
    });
    expect(f.methods).not.toContain("eth_sendTransaction");
    expect(f.methods).not.toContain("eth_sendRawTransaction");
    expect(f.methods).not.toContain("eth_signTypedData_v4");
    expect(f.put).not.toHaveBeenCalled();
    expect(f.namespace.getByName).not.toHaveBeenCalled();
  });
  it("rejects wrong-domain receipt evidence without archiving anything", async () => {
    const f = fixture({ wrongReceiptChain: true });
    const response = await f.app.request("/api/publications/recover", post(recovery), f.env);
    expect(response.status).toBe(422);
    expect(f.methods).toContain("eth_getTransactionReceipt");
    expect(f.put).not.toHaveBeenCalled();
    expect(f.namespace.getByName).not.toHaveBeenCalled();
  });
  it("forwards only configured scope and RPC context to the fixed deployment object", async () => {
    const f = fixture();
    const response = await f.app.request("/api/publications/retain", post(recovery), f.env);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "fixture-forwarded" });
    expect(f.requests).toHaveLength(1);
    expect(f.requests[0]?.url).toBe("https://publication/retain");
    expect(await f.requests[0]?.json()).toEqual({
      deployment,
      rpcUrl: "http://127.0.0.1:8545",
      request: { ...recovery, approvals: [] },
    });
    expect(f.factory).not.toHaveBeenCalled();
    expect(f.put).not.toHaveBeenCalled();
  });
  it("keeps absent mirrors explicit without initiating RPC or a replacement write", async () => {
    const f = fixture();
    const response = await f.app.request(
      `/api/publications/mirror?chainId=31337&envelopeHash=${hash}&evidenceHash=${hash}`,
      {},
      f.env,
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: "publication_archive_missing" } });
    expect(f.factory).not.toHaveBeenCalled();
    expect(f.put).not.toHaveBeenCalled();
  });
  it("refuses corrupt archived bytes without falling back to RPC or replacing storage", async () => {
    const f = fixture({ corruptMirror: true });
    const response = await f.app.request(
      `/api/publications/mirror?chainId=31337&envelopeHash=${hash}&evidenceHash=${hash}`,
      {},
      f.env,
    );
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: { code: "publication_unavailable" } });
    expect(f.get).toHaveBeenCalledTimes(1);
    expect(f.factory).not.toHaveBeenCalled();
    expect(f.put).not.toHaveBeenCalled();
  });
  it("sanitizes private provider errors without retrying or exposing connection details", async () => {
    const f = fixture({ failure: true });
    const response = await f.app.request("/api/publications/prepare", post(prepare), f.env);
    expect(response.status).toBe(422);
    const text = await response.text();
    expect(text).not.toContain(privateError);
    expect(text).not.toMatch(/private-rpc|synthetic-private-key|127\.0\.0\.1|rpcUrl/);
    expect(f.methods).toEqual(["eth_chainId"]);
    expect(f.put).not.toHaveBeenCalled();
  });
  it("sanitizes a rejected durable-object request before returning it to the browser", async () => {
    const f = fixture();
    f.fetcher.mockRejectedValue(new Error(privateError));
    const response = await f.app.request("/api/publications/retain", post(recovery), f.env);
    expect(response.status).toBe(422);
    expect(await response.text()).not.toMatch(
      /private-rpc|synthetic-private-key|127\.0\.0\.1|rpcUrl/,
    );
    expect(f.put).not.toHaveBeenCalled();
  });
  it("uses the existing shared read attempt budget rather than a separate unlimited RPC allowance", async () => {
    const f = fixture();
    async function attempt(index: number): Promise<void> {
      if (index >= 30) return;
      const response = await f.app.request("/api/publications/prepare", post({}), f.env);
      expect(response.status).toBe(400);
      return attempt(index + 1);
    }
    await attempt(0);
    const blocked = await f.app.request(`/api/safe?chainId=31337&address=${safe}`, {}, f.env);
    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toMatchObject({ error: { code: "rate_limited" } });
    expect(f.factory).not.toHaveBeenCalled();
  });
  it("limits simultaneous publication reads and releases slots after caller cancellation", async () => {
    const f = fixture({ pending: true });
    const first = new AbortController();
    const second = new AbortController();
    const a = f.app.request(
      "/api/publications/prepare",
      { ...post(prepare), signal: first.signal },
      f.env,
    );
    const b = f.app.request(
      "/api/publications/prepare",
      { ...post(prepare), signal: second.signal },
      f.env,
    );
    await vi.waitFor(() => expect(f.signals).toHaveLength(2));
    expect((await f.app.request("/api/publications/prepare", post(prepare), f.env)).status).toBe(
      429,
    );
    first.abort();
    second.abort();
    const results = await Promise.all([a, b]);
    expect(results.map((response) => response.status)).toEqual([504, 504]);
    expect(f.signals.every((signal) => signal.aborted)).toBe(true);
    expect((await f.app.request("/api/publications/prepare", post({}), f.env)).status).toBe(400);
    expect(f.put).not.toHaveBeenCalled();
  });
});
