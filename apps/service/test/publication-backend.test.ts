import { describe, expect, it, vi } from "vitest";
import {
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionResult,
  keccak256,
  toHex,
  zeroAddress,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createProposal, encodeProposalEnvelope, proposalPublisherAbi, safeAbi } from "@safu/core";
import { eoaSignaturePublisherAbi } from "@safu/core/approval-publication";
import { publisherDeploymentSchema } from "@safu/core/publication-coordination";
import {
  publicationRecoveryRequestSchema,
  recoverPublication,
} from "../src/publication-recovery.js";
import {
  mirrorPublication,
  readMirroredPublication,
  type PublicationBucket,
} from "../src/publication-mirror.js";
import { scanPublicationPage } from "../src/publication-discovery.js";

const safe = "0x1111111111111111111111111111111111111111";
const proposalPublisher = "0x2222222222222222222222222222222222222222";
const approvalPublisher = "0x3333333333333333333333333333333333333333";
const owner = privateKeyToAccount(`0x${"01".repeat(32)}`);
const proposalHash = toHex(10n, { size: 32 });
const approvalHash = toHex(11n, { size: 32 });
const blockHash = (height: bigint) => toHex(height, { size: 32 });
const runtime: Hex = "0x6000";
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
    to: approvalPublisher,
    value: "7",
    data: "0x010203",
    operation: 0,
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
    nonce: "0",
  },
});
const selection = { chainId: 31337, proposal: { transactionHash: proposalHash, logIndex: 0 } };

async function fixture() {
  const signature = await owner.sign({ hash: proposal.safeTxHash });
  const envelope = encodeProposalEnvelope(proposal);
  const makeLog = (hash: Hex, height: bigint, publisher: Hex, topics: unknown, data: Hex) => ({
    address: publisher,
    topics,
    data,
    removed: false,
    transactionHash: hash,
    blockHash: blockHash(height),
    blockNumber: toHex(height),
    logIndex: "0x0",
    transactionIndex: "0x0",
  });
  const proposalLog = makeLog(
    proposalHash,
    90n,
    proposalPublisher,
    encodeEventTopics({
      abi: proposalPublisherAbi,
      eventName: "ProposalPublished",
      args: { safe, claimedSafeTxHash: proposal.safeTxHash, envelopeHash: keccak256(envelope) },
    }),
    encodeAbiParameters([{ type: "bytes" }], [envelope]),
  );
  const approvalLog = makeLog(
    approvalHash,
    91n,
    approvalPublisher,
    encodeEventTopics({
      abi: eoaSignaturePublisherAbi,
      eventName: "EoaSignaturePublishedV1",
      args: { safe, claimedSafeTxHash: proposal.safeTxHash, claimedOwner: owner.address },
    }),
    encodeAbiParameters([{ type: "bytes" }], [signature]),
  );
  const logs = [proposalLog, approvalLog];
  let changed = false;
  let head = 100n;
  let receiptReads = 0;
  const requests: string[] = [];
  const client = createPublicClient({
    ccipRead: false,
    transport: custom(
      {
        request: async ({ method, params }) => {
          requests.push(method);
          const args = zodParams(params);
          if (method === "eth_chainId") return "0x7a69";
          if (method === "eth_blockNumber") return toHex(head);
          if (method === "eth_getCode") return runtime;
          if (method === "eth_getBlockByNumber") {
            const height = BigInt(String(args[0]));
            return {
              hash: changed && height === 100n ? toHex(999n, { size: 32 }) : blockHash(height),
              number: toHex(height),
              gasLimit: "0x1000000",
              transactions: [],
            };
          }
          if (method === "eth_getTransactionReceipt") {
            receiptReads++;
            const log = logs.find((candidate) => candidate.transactionHash === args[0]);
            if (!log) return null;
            return {
              transactionHash: log.transactionHash,
              blockHash: log.blockHash,
              blockNumber: log.blockNumber,
              status: "0x1",
              transactionIndex: "0x0",
              logs: [log],
            };
          }
          if (method === "eth_getLogs") {
            const filter = args[0];
            if (
              !filter ||
              typeof filter !== "object" ||
              !("address" in filter) ||
              !("fromBlock" in filter) ||
              !("toBlock" in filter)
            )
              throw new Error("Invalid test filter");
            return logs.filter(
              (log) =>
                log.address === filter.address &&
                BigInt(log.blockNumber) >= BigInt(String(filter.fromBlock)) &&
                BigInt(log.blockNumber) <= BigInt(String(filter.toBlock)),
            );
          }
          if (method === "eth_call") {
            const call = args[0];
            if (
              !call ||
              typeof call !== "object" ||
              !("data" in call) ||
              typeof call.data !== "string" ||
              !/^0x[0-9a-f]+$/.test(call.data)
            )
              throw new Error("Invalid test call");
            const { functionName } = decodeFunctionData({ abi: safeAbi, data: call.data as Hex });
            if (functionName === "VERSION")
              return encodeFunctionResult({ abi: safeAbi, functionName, result: "1.5.0" });
            if (functionName === "nonce")
              return encodeFunctionResult({ abi: safeAbi, functionName, result: 0n });
            if (functionName === "getOwners")
              return encodeFunctionResult({ abi: safeAbi, functionName, result: [owner.address] });
            if (functionName === "getThreshold")
              return encodeFunctionResult({ abi: safeAbi, functionName, result: 1n });
            if (functionName === "getTransactionHash")
              return encodeFunctionResult({
                abi: safeAbi,
                functionName,
                result: proposal.safeTxHash,
              });
          }
          throw new Error(`Unexpected test RPC ${method}`);
        },
      },
      { retryCount: 0 },
    ),
  });
  return {
    client,
    requests,
    logs,
    signature,
    reorg: () => {
      changed = true;
    },
    setHead: (value: bigint) => {
      head = value;
    },
    receiptReads: () => receiptReads,
  };
}
function zodParams(input: unknown): unknown[] {
  if (input === undefined) return [];
  if (!Array.isArray(input)) throw new Error("Expected test RPC parameters");
  return input;
}
function bucketFixture() {
  const values = new Map<string, Uint8Array>();
  const puts = vi.fn(
    async (key: string, body: Uint8Array, options: { onlyIf: { etagDoesNotMatch: "*" } }) => {
      expect(options.onlyIf.etagDoesNotMatch).toBe("*");
      if (values.has(key)) return null;
      values.set(key, body.slice());
      return { key };
    },
  );
  const bucket: PublicationBucket = {
    get: async (key) => {
      const value = values.get(key);
      if (!value) return null;
      return {
        size: value.byteLength,
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(value.slice());
            controller.close();
          },
        }),
      };
    },
    put: puts,
  };
  return { bucket, values, puts };
}

describe("configured publication recovery and mirror", () => {
  it("reconstructs chain-only exact bytes, portable evidence and fresh inspection without a bucket", async () => {
    const { client, requests } = await fixture();
    const result = await recoverPublication(selection, deployment, client);
    expect(result.proposal).toEqual(proposal);
    expect(result.envelope).toBe(encodeProposalEnvelope(proposal));
    expect(result.inspection.nonceMatches).toBe(true);
    expect(JSON.stringify(result)).not.toContain("BigInt");
    expect(requests).not.toContain("eth_sendRawTransaction");
  });
  it("recovers public EOA approval bytes independently of the wallet and never requests signing", async () => {
    const { client, signature } = await fixture();
    const result = await recoverPublication(
      { ...selection, approvals: [{ transactionHash: approvalHash, logIndex: 0 }] },
      deployment,
      client,
    );
    expect(result.publications).toMatchObject([
      { owner: owner.address, signature, currentOwner: true },
    ]);
    expect(result.evidence.kind).toBe("proposal-and-approvals");
  });
  it.each([
    { ...selection, publisher: proposalPublisher },
    { ...selection, rpcUrl: "https://attacker.invalid" },
    { ...selection, proposal: { ...selection.proposal, publisher: proposalPublisher } },
    {
      ...selection,
      approvals: Array.from({ length: 33 }, () => ({ transactionHash: approvalHash, logIndex: 0 })),
    },
    { ...selection, approvals: [{ ...selection.proposal }] },
    {
      ...selection,
      approvals: [
        { transactionHash: approvalHash, logIndex: 0 },
        { transactionHash: approvalHash, logIndex: 0 },
      ],
    },
  ])("refuses caller configuration or oversized references before RPC", async (input) => {
    const { client, requests } = await fixture();
    expect(publicationRecoveryRequestSchema.safeParse(input).success).toBe(false);
    await expect(recoverPublication(input, deployment, client)).rejects.toThrow();
    expect(requests).toEqual([]);
  });
  it("refuses unconfirmed inclusion and a reorg before result admission", async () => {
    const f = await fixture();
    f.setHead(90n);
    await expect(recoverPublication(selection, deployment, f.client)).rejects.toThrow(/confirmed/);
    const original = f.client.getTransactionReceipt.bind(f.client);
    vi.spyOn(f.client, "getTransactionReceipt").mockImplementation(async (args) => {
      const receipt = await original(args);
      f.reorg();
      return receipt;
    });
    f.setHead(100n);
    await expect(recoverPublication(selection, deployment, f.client)).rejects.toThrow(
      /anchor|changed/,
    );
  });
  it("never starts cancelled work", async () => {
    const { client, requests } = await fixture();
    const controller = new AbortController();
    controller.abort();
    await expect(
      recoverPublication(selection, deployment, client, { signal: controller.signal }),
    ).rejects.toThrow();
    expect(requests).toEqual([]);
  });
  it("stores immutable envelopes/evidence idempotently and replays with offline history status", async () => {
    const { client } = await fixture();
    const recovered = await recoverPublication(selection, deployment, client);
    const b = bucketFixture();
    const reserve = vi.fn(async (_objects: readonly { key: string; bytes: number }[]) => {});
    const first = await mirrorPublication(recovered, b.bucket, { reserve });
    await mirrorPublication(recovered, b.bucket, { reserve });
    expect(b.puts).toHaveBeenCalledTimes(2);
    expect(reserve.mock.calls[0]?.[0]).toHaveLength(2);
    const retained = await readMirroredPublication(
      { envelopeHash: first.envelopeHash, evidenceHash: first.evidenceHash },
      b.bucket,
    );
    expect(retained.status).toBe("retained-candidate");
    if (retained.status !== "retained-candidate") throw new Error("Expected retained candidate");
    expect(retained.proposal).toEqual(proposal);
    expect(retained.historyStatus).toBe("unverified-offline");
  });
  it("charges a durable distinct-key reservation before writes and leaves quota refusal untouched", async () => {
    const { client } = await fixture();
    const b = bucketFixture();
    const reserve = vi.fn(async () => {
      throw new Error("quota exhausted");
    });
    await expect(
      mirrorPublication(await recoverPublication(selection, deployment, client), b.bucket, {
        reserve,
      }),
    ).rejects.toThrow("quota exhausted");
    expect(b.puts).not.toHaveBeenCalled();
  });
  it("handles simultaneous conditional puts without replacing an object", async () => {
    const { client } = await fixture();
    const recovered = await recoverPublication(selection, deployment, client);
    const b = bucketFixture();
    const keys = new Set<string>();
    const quota = {
      reserve: async (objects: readonly { key: string; bytes: number }[]) => {
        for (const object of objects) keys.add(object.key);
      },
    };
    const results = await Promise.all([
      mirrorPublication(recovered, b.bucket, quota),
      mirrorPublication(recovered, b.bucket, quota),
    ]);
    expect(results[0]).toEqual(results[1]);
    expect(keys.size).toBe(2);
    expect(b.values.size).toBe(2);
  });
  it("keeps missing explicit and refuses corruption without RPC or silent replacement", async () => {
    const { client } = await fixture();
    const b = bucketFixture();
    const mirrored = await mirrorPublication(
      await recoverPublication(selection, deployment, client),
      b.bucket,
      { reserve: async () => {} },
    );
    const ref = { envelopeHash: mirrored.envelopeHash, evidenceHash: mirrored.evidenceHash };
    b.values.set(mirrored.evidenceKey, new Uint8Array([1, 2, 3]));
    await expect(readMirroredPublication(ref, b.bucket)).rejects.toThrow(/hash mismatch/);
    b.values.delete(mirrored.evidenceKey);
    expect(await readMirroredPublication(ref, b.bucket)).toEqual({ status: "missing" });
  });
  it("refuses an internally forged reconstruction before touching storage", async () => {
    const b = bucketFixture();
    const { client } = await fixture();
    const recovered = await recoverPublication(selection, deployment, client);
    for (const key of Object.getOwnPropertySymbols(recovered))
      Reflect.deleteProperty(recovered, key);
    const reserve = vi.fn(async () => {});
    await expect(mirrorPublication(recovered, b.bucket, { reserve })).rejects.toThrow(
      /Only reconstructed/,
    );
    expect(reserve).not.toHaveBeenCalled();
    expect(b.puts).not.toHaveBeenCalled();
  });
  it("refuses preexisting corrupt bytes rather than replacing them", async () => {
    const { client } = await fixture();
    const recovered = await recoverPublication(selection, deployment, client);
    const b = bucketFixture();
    const mirrored = await mirrorPublication(recovered, b.bucket, { reserve: async () => {} });
    const puts = b.puts.mock.calls.length;
    b.values.set(mirrored.envelopeKey, new Uint8Array([3, 2, 1]));
    await expect(
      mirrorPublication(recovered, b.bucket, { reserve: async () => {} }),
    ).rejects.toThrow(/hash mismatch/);
    expect(b.puts).toHaveBeenCalledTimes(puts);
  });
  it("bounds actual streamed bucket bytes independently of object metadata and cancels the reader", async () => {
    let cancelled = false;
    const oversized: PublicationBucket = {
      get: async () => ({
        size: 1,
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(1024 * 1024 + 1));
          },
          cancel() {
            cancelled = true;
          },
        }),
      }),
      put: async () => {
        throw new Error("No writes allowed");
      },
    };
    await expect(
      readMirroredPublication(
        { envelopeHash: proposalHash, evidenceHash: approvalHash },
        oversized,
      ),
    ).rejects.toThrow(/streamed byte limit/);
    expect(cancelled).toBe(true);
  });
  it("stops avoidable bucket work after cancellation and does not reserve or put", async () => {
    const { client } = await fixture();
    const recovered = await recoverPublication(selection, deployment, client);
    const controller = new AbortController();
    const get = vi.fn(async () => {
      controller.abort();
      return null;
    });
    const put = vi.fn(async () => {});
    const reserve = vi.fn(async () => {});
    await expect(
      mirrorPublication(recovered, { get, put }, { reserve }, { signal: controller.signal }),
    ).rejects.toThrow();
    expect(get).toHaveBeenCalledTimes(1);
    expect(reserve).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });
});

describe("finite onchain publication discovery", () => {
  it("discovers exact proposal and signature references with honest bounded coverage", async () => {
    const { client } = await fixture();
    const scope = { chainId: 31337, safe, fromBlock: "90", toBlock: "99" };
    const proposals = await scanPublicationPage(scope, deployment, client);
    expect(proposals.kind).toBe("proposals");
    expect(proposals.page.coverage).toMatchObject({
      status: "rpc-reported-range",
      anchor: { blockNumber: "99", blockHash: blockHash(99n) },
      nextFromBlock: "100",
    });
    expect(proposals.page.currentStateStatus).toBe("unverified");
    if (proposals.kind !== "proposals") throw new Error("Expected proposals");
    expect(proposals.page.publications[0]?.proposal).toEqual(proposal);
    const signatures = await scanPublicationPage(
      { ...scope, proposal: selection.proposal },
      deployment,
      client,
    );
    if (signatures.kind !== "approvals") throw new Error("Expected approvals");
    expect(signatures.page.approvals).toHaveLength(1);
  });
  it.each([
    { fromBlock: "90", toBlock: "100" },
    { fromBlock: "0", toBlock: "9" },
    { fromBlock: "99", toBlock: "98" },
  ])("refuses oversized, predeployment or reversed pages before RPC", async (range) => {
    const { client, requests } = await fixture();
    await expect(
      scanPublicationPage({ chainId: 31337, safe, ...range }, deployment, client),
    ).rejects.toThrow();
    expect(requests).toEqual([]);
  });
  it("refuses unconfirmed page ends without eth_getLogs", async () => {
    const { client, requests } = await fixture();
    await expect(
      scanPublicationPage(
        { chainId: 31337, safe, fromBlock: "100", toBlock: "100" },
        deployment,
        client,
      ),
    ).rejects.toThrow(/confirmations/);
    expect(requests).not.toContain("eth_getLogs");
  });
});
