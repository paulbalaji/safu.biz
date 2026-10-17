import { describe, expect, it } from "vitest";
import {
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  keccak256,
  numberToHex,
  parseAbi,
  zeroAddress,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { z } from "zod";
import { createProposal, safeAbi, safeTypedData } from "../src/index.js";
import {
  encodeProposalEnvelope,
  proposalPublisherAbi,
  recoverProposalPublication,
} from "../src/publication.js";
import {
  attestPublisherDeployment,
  MAX_PUBLICATION_GAS,
  preparePublication,
  publicationPlanSchema,
  publicationRequestSchema,
  publisherDeploymentSchema,
  serializeProposalPublicationEvidence,
  validatePublicationPlan,
} from "../src/publication-coordination.js";

const hash = (value: number) => numberToHex(value, { size: 32 });
const safe = "0x1111111111111111111111111111111111111111";
const proposalPublisher = "0x2222222222222222222222222222222222222222";
const approvalPublisher = "0x3333333333333333333333333333333333333333";
const payer = "0x4444444444444444444444444444444444444444";
const proposalCode = "0x60006000f3";
const approvalCode = "0x60016000f3";
const deployment = publisherDeploymentSchema.parse({
  schemaVersion: "safu.publishers.v1",
  chainId: 31337,
  proposalPublisher: {
    address: proposalPublisher,
    runtimeHash: keccak256(proposalCode),
    deploymentBlock: "2",
    deploymentBlockHash: hash(2),
  },
  approvalPublisher: {
    address: approvalPublisher,
    runtimeHash: keccak256(approvalCode),
    deploymentBlock: "3",
    deploymentBlockHash: hash(3),
  },
  policy: { confirmations: 2, maxBlocksPerJob: 100 },
});
const proposal = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    to: payer,
    value: "7",
    data: "0x123456",
    operation: 1,
    safeTxGas: "11",
    baseGas: "13",
    gasPrice: "17",
    gasToken: proposalPublisher,
    refundReceiver: approvalPublisher,
    nonce: "19",
  },
});
const request = { kind: "proposal", proposal, payer } as const;
const owner = privateKeyToAccount(hash(1));
const signature = {
  owner: owner.address,
  signature: await owner.signTypedData(safeTypedData(proposal)),
};
const approvalRequest = { kind: "approval", proposal, payer, signature } as const;
type RpcCall = { method: string; params: unknown };
function rpcFixture(override?: (call: RpcCall, position: number) => unknown) {
  const calls: RpcCall[] = [];
  const client = createPublicClient({
    ccipRead: false,
    transport: custom(
      {
        request: async ({ method, params }) => {
          const call = { method, params };
          calls.push(call);
          const replacement = override?.(call, calls.length);
          if (replacement !== undefined) return replacement;
          if (method === "eth_chainId") return "0x7a69";
          if (method === "eth_blockNumber") return "0x14";
          if (method === "eth_getBlockByNumber") {
            const [number] = z.tuple([z.string(), z.boolean()]).parse(params);
            return { hash: hash(Number(BigInt(number))), number, transactions: [] };
          }
          if (method === "eth_getCode") {
            const [address] = z.tuple([z.string(), z.string()]).parse(params);
            if (address === proposalPublisher) return proposalCode;
            if (address === approvalPublisher) return approvalCode;
          }
          if (method === "eth_call") return proposal.safeTxHash;
          if (method === "eth_estimateGas") return numberToHex(100_000);
          throw new Error(`Unexpected RPC method ${method}`);
        },
      },
      { retryCount: 0 },
    ),
  });
  return { client, calls };
}

describe("configured publisher identities", () => {
  it("attests both exact runtimes at one block and both deployment anchors", async () => {
    const { client, calls } = rpcFixture();
    expect(await attestPublisherDeployment(deployment, client)).toEqual({
      deployment,
      observation: { blockNumber: "20", blockHash: hash(20) },
      status: "runtime-and-anchor-matched",
    });
    expect(
      calls.filter(({ method }) => method === "eth_getCode").map(({ params }) => params),
    ).toEqual([
      [proposalPublisher, "0x14"],
      [approvalPublisher, "0x14"],
    ]);
    expect(
      calls.filter(({ method }) => method === "eth_getBlockByNumber").map(({ params }) => params),
    ).toEqual([
      ["0x14", false],
      ["0x2", false],
      ["0x3", false],
      ["0x14", false],
    ]);
  });

  it.each(["proposalPublisher", "approvalPublisher"] as const)(
    "rejects wrong %s runtime and anchor",
    async (field) => {
      await Promise.all(
        [{ runtimeHash: hash(100) }, { deploymentBlockHash: hash(100) }].map(async (patch) => {
          const { client } = rpcFixture();
          await expect(
            attestPublisherDeployment(
              { ...deployment, [field]: { ...deployment[field], ...patch } },
              client,
            ),
          ).rejects.toThrow(/runtime|anchor/);
        }),
      );
    },
  );

  it.each(["0x", "0x0", `0x${"00".repeat(24_577)}`])(
    "rejects missing, malformed or oversized runtime",
    async (code) => {
      const { client } = rpcFixture(({ method }) => (method === "eth_getCode" ? code : undefined));
      await expect(attestPublisherDeployment(deployment, client)).rejects.toThrow(/runtime/);
    },
  );

  it("rejects another chain before reading blocks or code", async () => {
    const { client, calls } = rpcFixture(({ method }) =>
      method === "eth_chainId" ? "0x1" : undefined,
    );
    await expect(attestPublisherDeployment(deployment, client)).rejects.toThrow(/chain/);
    expect(calls.map(({ method }) => method)).toEqual(["eth_chainId"]);
  });

  it("rejects future deployment heights before code reads", async () => {
    const { client, calls } = rpcFixture();
    await expect(
      attestPublisherDeployment(
        {
          ...deployment,
          approvalPublisher: { ...deployment.approvalPublisher, deploymentBlock: "21" },
        },
        client,
      ),
    ).rejects.toThrow(/after/);
    expect(calls.some(({ method }) => method === "eth_getCode")).toBe(false);
  });

  it("rejects changed observation and wrong requested header height", async () => {
    await Promise.all(
      [false, true].map(async (changedNumber) => {
        let currentReads = 0;
        const { client } = rpcFixture(({ method, params }) => {
          if (method !== "eth_getBlockByNumber" || !Array.isArray(params) || params[0] !== "0x14")
            return;
          currentReads += 1;
          if (currentReads === 2)
            return {
              hash: changedNumber ? hash(20) : hash(21),
              number: changedNumber ? "0x15" : "0x14",
              transactions: [],
            };
        });
        await expect(attestPublisherDeployment(deployment, client)).rejects.toThrow(
          /changed|height/,
        );
      }),
    );
  });

  it("deduplicates a shared deployment-height read", async () => {
    const { client, calls } = rpcFixture();
    await attestPublisherDeployment(
      {
        ...deployment,
        approvalPublisher: {
          ...deployment.approvalPublisher,
          deploymentBlock: "2",
          deploymentBlockHash: hash(2),
        },
      },
      client,
    );
    expect(
      calls.filter(
        ({ method, params }) =>
          method === "eth_getBlockByNumber" && Array.isArray(params) && params[0] === "0x2",
      ),
    ).toHaveLength(1);
  });

  it("rejects unknown configuration, zero/duplicate addresses, contradictory anchors and unsupported bounds", () => {
    for (const patch of [
      { extra: true },
      { chainId: 0 },
      { proposalPublisher: { ...deployment.proposalPublisher, address: zeroAddress } },
      { approvalPublisher: { ...deployment.approvalPublisher, address: proposalPublisher } },
      { approvalPublisher: { ...deployment.approvalPublisher, deploymentBlock: "2" } },
      { proposalPublisher: { ...deployment.proposalPublisher, deploymentBlock: "-1" } },
      {
        proposalPublisher: {
          ...deployment.proposalPublisher,
          deploymentBlock: (1n << 256n).toString(),
        },
      },
      { policy: { confirmations: 0, maxBlocksPerJob: 100 } },
      { policy: { confirmations: 257, maxBlocksPerJob: 100 } },
      { policy: { confirmations: 1, maxBlocksPerJob: 2001 } },
    ])
      expect(publisherDeploymentSchema.safeParse({ ...deployment, ...patch }).success).toBe(false);
  });
});

describe("publication preparation and client verification", () => {
  it("encodes every Solidity proposal field, explicit nonowner payer, zero value and bounded margin", async () => {
    const { client, calls } = rpcFixture();
    const plan = await preparePublication(request, deployment, client);
    expect(plan.gasLimit).toBe("130000");
    expect(plan.value).toBe("0");
    expect(plan.proposal).toEqual(proposal);
    expect(plan.data.slice(0, 10)).toBe("0xe2ef2c33");
    const decoded = decodeFunctionData({
      abi: parseAbi([
        "function publishV1(address safe,bytes32 claimedSafeTxHash,(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,uint256 nonce) transaction)",
      ]),
      data: plan.data,
    });
    expect(decoded.args).toEqual([
      safe,
      proposal.safeTxHash,
      {
        to: payer,
        value: 7n,
        data: "0x123456",
        operation: 1,
        safeTxGas: 11n,
        baseGas: 13n,
        gasPrice: 17n,
        gasToken: proposalPublisher,
        refundReceiver: approvalPublisher,
        nonce: 19n,
      },
    ]);
    const oracleCalls = calls.filter(({ method }) => method === "eth_call");
    expect(oracleCalls).toHaveLength(1);
    const [oracle, at] = z
      .tuple([z.object({ to: z.string(), data: z.string() }), z.string()])
      .parse(oracleCalls[0]?.params);
    expect(oracle.to).toBe(safe);
    expect(at).toBe("0x14");
    expect(
      decodeFunctionData({
        abi: safeAbi,
        data: z
          .custom<Hex>((value) => typeof value === "string" && value.startsWith("0x"))
          .parse(oracle.data),
      }),
    ).toEqual({
      functionName: "getTransactionHash",
      args: [payer, 7n, "0x123456", 1, 11n, 13n, 17n, proposalPublisher, approvalPublisher, 19n],
    });
    const estimate = calls.find(({ method }) => method === "eth_estimateGas");
    expect(estimate?.params).toEqual([
      { from: payer, to: proposalPublisher, data: plan.data, value: "0x0" },
      "0x14",
    ]);
    expect(await validatePublicationPlan(JSON.parse(JSON.stringify(plan)), deployment)).toEqual(
      plan,
    );
  });

  it("publishes existing typed signature bytes without requesting a new owner signature", async () => {
    const { client } = rpcFixture();
    const plan = await preparePublication(approvalRequest, deployment, client);
    const decoded = decodeFunctionData({
      abi: parseAbi([
        "function publishV1(address safe,bytes32 claimedSafeTxHash,address claimedOwner,bytes signature)",
      ]),
      data: plan.data,
    });
    expect(decoded.args).toEqual([safe, proposal.safeTxHash, owner.address, signature.signature]);
    expect(plan.kind === "approval" && plan.signature).toEqual(signature);
    expect(plan.to).toBe(approvalPublisher);
    expect(plan.payer).not.toBe(owner.address);
  });

  it("does not gate stale or future Safe nonces on current membership", async () => {
    const { client, calls } = rpcFixture();
    await preparePublication(request, deployment, client);
    // The only Safe read is getTransactionHash: no nonce, owners or quorum authority is inferred.
    expect(calls.filter(({ method }) => method === "eth_call")).toHaveLength(1);
    expect(calls.some(({ method }) => /send|sign/i.test(method))).toBe(false);
  });

  it("rejects cross-chain proposals and malformed approval signatures before RPC", async () => {
    await Promise.all(
      [
        {
          ...request,
          proposal: createProposal({
            safe: proposal.safe,
            transaction: proposal.transaction,
            chainId: 1,
          }),
        },
        { ...approvalRequest, signature: { ...signature, owner: payer } },
        {
          ...approvalRequest,
          signature: { ...signature, signature: `${signature.signature.slice(0, -2)}1f` },
        },
      ].map(async (input) => {
        const { client, calls } = rpcFixture();
        await expect(preparePublication(input, deployment, client)).rejects.toThrow();
        expect(calls).toHaveLength(0);
      }),
    );
  });

  it("rejects a wrong Safe oracle before gas estimation", async () => {
    const { client, calls } = rpcFixture(({ method }) =>
      method === "eth_call" ? hash(99) : undefined,
    );
    await expect(preparePublication(request, deployment, client)).rejects.toThrow(/oracle/);
    expect(calls.some(({ method }) => method === "eth_estimateGas")).toBe(false);
  });

  it.each([0n, MAX_PUBLICATION_GAS, 1n << 256n])(
    "rejects impossible or over-budget gas estimate %s",
    async (gas) => {
      const { client } = rpcFixture(({ method }) =>
        method === "eth_estimateGas" ? numberToHex(gas) : undefined,
      );
      await expect(preparePublication(request, deployment, client)).rejects.toThrow(/gas|height/);
    },
  );

  it("rejects a reorg after gas estimation", async () => {
    let estimated = false;
    const { client } = rpcFixture(({ method, params }) => {
      if (method === "eth_estimateGas") estimated = true;
      if (
        estimated &&
        method === "eth_getBlockByNumber" &&
        Array.isArray(params) &&
        params[0] === "0x14"
      )
        return { hash: hash(21), number: "0x14", transactions: [] };
    });
    await expect(preparePublication(request, deployment, client)).rejects.toThrow(/changed/);
  });

  it("rejects tampered identity, calldata, gas, value, fields, source deployment and observation", async () => {
    const plan = await preparePublication(request, deployment, rpcFixture().client);
    await Promise.all(
      [
        { to: approvalPublisher },
        { data: `${plan.data}00` },
        { value: "1" },
        { gasLimit: "0" },
        { gasLimit: "01" },
        { gasLimit: "garbage" },
        { gasLimit: (MAX_PUBLICATION_GAS + 1n).toString() },
        { proposal: { ...proposal, transaction: { ...proposal.transaction, value: "8" } } },
        { deployment: { ...deployment, policy: { confirmations: 1, maxBlocksPerJob: 1 } } },
        { observation: { blockNumber: "1", blockHash: hash(1) } },
        { observation: { blockNumber: "3", blockHash: hash(999) } },
        { signature },
        { arbitrary: true },
      ].map(async (patch) => {
        await expect(validatePublicationPlan({ ...plan, ...patch }, deployment)).rejects.toThrow();
      }),
    );
    expect(publicationPlanSchema.safeParse({ ...plan, gasLimit: "NaN" }).success).toBe(false);
  });

  it("does not accept signature metadata on a proposal request", () => {
    expect(publicationRequestSchema.safeParse({ ...request, signature }).success).toBe(false);
  });

  it("captures a private canonical clone before any asynchronous phase", async () => {
    const input = structuredClone(request);
    const configured = structuredClone(deployment);
    const { client } = rpcFixture(({ method }) => {
      if (method === "eth_chainId") {
        input.proposal.transaction.value = "999";
        configured.proposalPublisher.address = payer;
      }
    });
    const plan = await preparePublication(input, configured, client);
    expect(plan.proposal.transaction.value).toBe("7");
    expect(plan.to).toBe(proposalPublisher);
  });

  it.each([
    "eth_chainId",
    "eth_blockNumber",
    "eth_getCode",
    "eth_getBlockByNumber",
    "eth_call",
    "eth_estimateGas",
  ])("cancellation after %s stops queued RPC work", async (phase) => {
    const controller = new AbortController();
    let countAtAbort = 0;
    const { client, calls } = rpcFixture(({ method }, count) => {
      if (method === phase && !controller.signal.aborted) {
        countAtAbort = count;
        controller.abort(new Error("cancelled fixture"));
      }
    });
    await expect(
      preparePublication(request, deployment, client, { signal: controller.signal }),
    ).rejects.toThrow(/cancelled fixture/);
    expect(countAtAbort).toBeGreaterThan(0);
    expect(calls).toHaveLength(countAtAbort);
  });

  it("performs no RPC when already cancelled", async () => {
    const controller = new AbortController();
    controller.abort(new Error("cancelled before work"));
    const { client, calls } = rpcFixture();
    await expect(
      preparePublication(request, deployment, client, { signal: controller.signal }),
    ).rejects.toThrow(/cancelled/);
    expect(calls).toHaveLength(0);
  });
});

function publicationEvidence() {
  const envelope = encodeProposalEnvelope(proposal);
  const topics = encodeEventTopics({
    abi: proposalPublisherAbi,
    eventName: "ProposalPublished",
    args: {
      safe,
      claimedSafeTxHash: proposal.safeTxHash,
      envelopeHash: keccak256(envelope),
    },
  });
  const log = {
    address: proposalPublisher,
    topics,
    data: encodeAbiParameters([{ type: "bytes" }], [envelope]),
    removed: false,
    transactionHash: hash(100),
    blockHash: hash(20),
    blockNumber: 20n,
    logIndex: 1,
  };
  return {
    reference: {
      chainId: 31337,
      publisher: proposalPublisher,
      transactionHash: hash(100),
      logIndex: 1,
    },
    receipt: {
      transactionHash: hash(100),
      blockHash: hash(20),
      blockNumber: 20n,
      status: "success",
      logs: [log],
      providerMetadata: 2n,
    },
    block: { hash: hash(20), number: 20n, providerMetadata: 3n },
  };
}
describe("portable proposal evidence", () => {
  it("strips unrelated provider metadata, serializes heights and independently recovers after JSON roundtrip", () => {
    const evidence = serializeProposalPublicationEvidence(publicationEvidence());
    const encoded = JSON.stringify(evidence);
    expect(encoded).not.toContain("providerMetadata");
    expect(evidence.block.number).toBe("20");
    expect(evidence.receipt.logs[0]?.blockNumber).toBe("20");
    expect(recoverProposalPublication(JSON.parse(encoded)).proposal).toEqual(proposal);
  });

  it("refuses invalid inclusion and aggregate normalized evidence overflow", () => {
    const input = publicationEvidence();
    expect(() =>
      serializeProposalPublicationEvidence({
        ...input,
        receipt: { ...input.receipt, status: "reverted" },
      }),
    ).toThrow();
    const selected = input.receipt.logs[0];
    if (!selected) throw new Error("Missing fixture log");
    const largeLog = { ...selected, data: `0x${"ff".repeat(128 * 1024)}`, topics: [] };
    expect(() =>
      serializeProposalPublicationEvidence({
        ...input,
        receipt: {
          ...input.receipt,
          logs: [
            selected,
            ...Array.from({ length: 4 }, (_, index) => ({ ...largeLog, logIndex: index + 2 })),
          ],
        },
      }),
    ).toThrow(/1 MiB/);
  });
});
