import { describe, expect, it, vi } from "vitest";
import {
  createPublicClient,
  custom,
  encodeAbiParameters,
  encodeEventTopics,
  keccak256,
  toHex,
  zeroAddress,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  createProposal,
  encodeProposalEnvelope,
  encodeProposalPublication,
  proposalPublisherAbi,
} from "@safu/core";
import {
  eoaSignaturePublisherAbi,
  encodeEoaSignaturePublication,
} from "@safu/core/approval-publication";
import { publisherDeploymentSchema } from "@safu/core/publication-coordination";
import { readPublicationReceipt } from "../src/publication-receipt.js";

const safe = "0x1111111111111111111111111111111111111111";
const proposalPublisher = "0x2222222222222222222222222222222222222222";
const approvalPublisher = "0x3333333333333333333333333333333333333333";
const payer = "0x4444444444444444444444444444444444444444";
const owner = privateKeyToAccount(`0x${"01".repeat(32)}`);
const transactionHash = toHex(7n, { size: 32 });
const blockHash = (number: bigint) => toHex(number, { size: 32 });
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
    to: payer,
    value: "7",
    data: "0x1234",
    operation: 0,
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
    nonce: "0",
  },
});

async function fixture(kind: "proposal" | "approval" = "proposal") {
  const signature = await owner.sign({ hash: proposal.safeTxHash });
  const input =
    kind === "proposal"
      ? encodeProposalPublication(proposal)
      : await encodeEoaSignaturePublication(proposal, { owner: owner.address, signature });
  const publisher = kind === "proposal" ? proposalPublisher : approvalPublisher;
  const envelope = encodeProposalEnvelope(proposal);
  const log = {
    address: publisher,
    transactionHash,
    blockHash: blockHash(90n),
    blockNumber: "0x5a",
    removed: false,
    logIndex: "0x0",
    transactionIndex: "0x0",
    topics:
      kind === "proposal"
        ? encodeEventTopics({
            abi: proposalPublisherAbi,
            eventName: "ProposalPublished",
            args: {
              safe,
              claimedSafeTxHash: proposal.safeTxHash,
              envelopeHash: keccak256(envelope),
            },
          })
        : encodeEventTopics({
            abi: eoaSignaturePublisherAbi,
            eventName: "EoaSignaturePublishedV1",
            args: { safe, claimedSafeTxHash: proposal.safeTxHash, claimedOwner: owner.address },
          }),
    data: encodeAbiParameters([{ type: "bytes" }], [kind === "proposal" ? envelope : signature]),
  };
  const transaction = {
    hash: transactionHash,
    blockHash: blockHash(90n),
    blockNumber: "0x5a",
    transactionIndex: "0x0",
    from: payer,
    to: publisher,
    input,
    value: "0x0",
    chainId: "0x7a69",
    type: "0x2",
    nonce: "0x0",
    gas: "0x30d40",
    maxFeePerGas: "0x1",
    maxPriorityFeePerGas: "0x1",
    accessList: [],
  };
  const receipt = {
    transactionHash,
    blockHash: blockHash(90n),
    blockNumber: "0x5a",
    transactionIndex: "0x0",
    from: payer,
    to: publisher,
    status: "0x1",
    logs: [log],
  };
  let pending = false;
  let failed = false;
  let reorg = false;
  let historicalCode = runtime;
  let head = 100n;
  let sourceReads = 0;
  const methods: string[] = [];
  const client = createPublicClient({
    ccipRead: false,
    transport: custom(
      {
        request: async ({ method, params }) => {
          methods.push(method);
          if (failed && method === "eth_getTransactionReceipt")
            throw new Error("synthetic provider failure");
          const args: unknown[] = Array.isArray(params) ? params : [];
          if (method === "eth_chainId") return "0x7a69";
          if (method === "eth_blockNumber") return toHex(head);
          if (method === "eth_getCode") return args[1] === "0x5a" ? historicalCode : runtime;
          if (method === "eth_getBlockByNumber") {
            const number = BigInt(String(args[0]));
            if (number === 90n) sourceReads++;
            return {
              number: toHex(number),
              hash:
                number === 90n && reorg && sourceReads > 1 ? blockHash(999n) : blockHash(number),
              transactions: [],
            };
          }
          if (method === "eth_getTransactionReceipt") return pending ? null : receipt;
          if (method === "eth_getTransactionByHash") return transaction;
          throw new Error(`Unexpected test RPC ${method}`);
        },
      },
      { retryCount: 0 },
    ),
  });
  return {
    client,
    transaction,
    receipt,
    log,
    methods,
    request: { kind, proposal, payer, transactionHash, calldataHash: keccak256(input) },
    pending: () => {
      pending = true;
    },
    fail: () => {
      failed = true;
    },
    reorg: () => {
      reorg = true;
    },
    unconfirmed: () => {
      head = 90n;
    },
    badHistoricalRuntime: () => {
      historicalCode = "0x6001";
    },
  };
}

describe("accepted publication receipt monitoring", () => {
  it.each(["proposal", "approval"] as const)(
    "verifies exact %s outer intent and one canonical source event without a chain write",
    async (kind) => {
      const f = await fixture(kind);
      const result = await readPublicationReceipt(f.request, deployment, f.client);
      expect(result).toMatchObject({
        status: "included",
        kind,
        proposalHash: proposal.safeTxHash,
        blockNumber: "90",
        blockHash: blockHash(90n),
        reference: {
          chainId: 31337,
          publisher: kind === "proposal" ? proposalPublisher : approvalPublisher,
          transactionHash,
          logIndex: 0,
        },
      });
      if (result.status === "included" && kind === "approval")
        expect(result.approval?.owner).toBe(owner.address);
      expect(f.methods).toContain("eth_getTransactionByHash");
      expect(
        f.methods.every(
          (method) => !method.startsWith("eth_send") && !method.startsWith("eth_sign"),
        ),
      ).toBe(true);
    },
  );
  it("returns pending only for an actual receipt-not-found result, with no transaction lookup", async () => {
    const f = await fixture();
    f.pending();
    expect(await readPublicationReceipt(f.request, deployment, f.client)).toEqual({
      status: "pending",
    });
    expect(f.methods).not.toContain("eth_getTransactionByHash");
  });
  it("does not disguise provider failure as pending", async () => {
    const f = await fixture();
    f.fail();
    await expect(readPublicationReceipt(f.request, deployment, f.client)).rejects.toThrow();
    expect(f.methods.at(-1)).toBe("eth_getTransactionReceipt");
    expect(f.methods.filter((method) => method === "eth_getTransactionReceipt")).toHaveLength(1);
  });
  it("keeps insufficient confirmations distinct from confirmed inclusion", async () => {
    const f = await fixture();
    f.unconfirmed();
    expect(await readPublicationReceipt(f.request, deployment, f.client)).toMatchObject({
      status: "included-not-confirmed",
      blockNumber: "90",
    });
  });
  it("reports an exact reverted publication without pretending that it emitted an event", async () => {
    const f = await fixture();
    f.receipt.status = "0x0";
    f.receipt.logs = [];
    expect(await readPublicationReceipt(f.request, deployment, f.client)).toMatchObject({
      status: "reverted",
      transactionHash,
      proposalHash: proposal.safeTxHash,
    });
  });
  it.each(["from", "to", "value", "input", "chainId", "blockHash", "blockNumber", "hash"] as const)(
    "refuses mismatched accepted transaction %s",
    async (field) => {
      const f = await fixture();
      const replacements = {
        from: safe,
        to: safe,
        value: "0x1",
        input: "0x00",
        chainId: "0x1",
        blockHash: blockHash(999n),
        blockNumber: "0x59",
        hash: blockHash(999n),
      };
      Object.assign(f.transaction, { [field]: replacements[field] });
      await expect(readPublicationReceipt(f.request, deployment, f.client)).rejects.toThrow(
        /intent/,
      );
    },
  );
  it.each(["from", "to", "transactionHash", "blockHash", "blockNumber"] as const)(
    "refuses mismatched receipt %s",
    async (field) => {
      const f = await fixture();
      const replacements = {
        from: safe,
        to: safe,
        transactionHash: blockHash(999n),
        blockHash: blockHash(999n),
        blockNumber: "0x59",
      };
      Object.assign(f.receipt, { [field]: replacements[field] });
      await expect(readPublicationReceipt(f.request, deployment, f.client)).rejects.toThrow(
        /intent/,
      );
    },
  );
  it("rejects a different accepted calldata digest before interpreting publication logs", async () => {
    const f = await fixture();
    await expect(
      readPublicationReceipt({ ...f.request, calldataHash: blockHash(999n) }, deployment, f.client),
    ).rejects.toThrow(/intent/);
  });
  it("rejects an input whose digest matches but whose proposal differs", async () => {
    const f = await fixture();
    const other = createProposal({
      chainId: proposal.chainId,
      safe: proposal.safe,
      transaction: { ...proposal.transaction, value: "8" },
    });
    await expect(
      readPublicationReceipt({ ...f.request, proposal: other }, deployment, f.client),
    ).rejects.toThrow(/canonical/);
  });
  it("refuses missing or duplicate publisher events despite a successful outer receipt", async () => {
    const f = await fixture();
    f.receipt.logs = [];
    await expect(readPublicationReceipt(f.request, deployment, f.client)).rejects.toThrow(
      /exactly one/,
    );
    f.receipt.logs = [f.log, { ...f.log, logIndex: "0x1" }];
    await expect(readPublicationReceipt(f.request, deployment, f.client)).rejects.toThrow(
      /exactly one/,
    );
  });
  it("does not trust a claimed signature event from the wrong owner", async () => {
    const f = await fixture("approval");
    f.log.topics = encodeEventTopics({
      abi: eoaSignaturePublisherAbi,
      eventName: "EoaSignaturePublishedV1",
      args: { safe, claimedSafeTxHash: proposal.safeTxHash, claimedOwner: payer },
    });
    await expect(readPublicationReceipt(f.request, deployment, f.client)).rejects.toThrow();
  });
  it("refuses a valid but different proposal event attached to the accepted call", async () => {
    const f = await fixture();
    const other = createProposal({
      chainId: proposal.chainId,
      safe,
      transaction: { ...proposal.transaction, value: "8" },
    });
    const envelope = encodeProposalEnvelope(other);
    f.log.data = encodeAbiParameters([{ type: "bytes" }], [envelope]);
    f.log.topics = encodeEventTopics({
      abi: proposalPublisherAbi,
      eventName: "ProposalPublished",
      args: { safe, claimedSafeTxHash: other.safeTxHash, envelopeHash: keccak256(envelope) },
    });
    await expect(readPublicationReceipt(f.request, deployment, f.client)).rejects.toThrow(
      /event differs/,
    );
  });
  it("refuses another cryptographically valid owner signature attached to the accepted call", async () => {
    const f = await fixture("approval");
    const other = privateKeyToAccount(`0x${"02".repeat(32)}`);
    const signature = await other.sign({ hash: proposal.safeTxHash });
    f.log.data = encodeAbiParameters([{ type: "bytes" }], [signature]);
    f.log.topics = encodeEventTopics({
      abi: eoaSignaturePublisherAbi,
      eventName: "EoaSignaturePublishedV1",
      args: { safe, claimedSafeTxHash: proposal.safeTxHash, claimedOwner: other.address },
    });
    await expect(readPublicationReceipt(f.request, deployment, f.client)).rejects.toThrow(
      /event differs/,
    );
  });
  it("refuses a publication block reorg or historical publisher-runtime mismatch", async () => {
    const f = await fixture();
    f.reorg();
    await expect(readPublicationReceipt(f.request, deployment, f.client)).rejects.toThrow(
      /changed/,
    );
    const other = await fixture();
    other.badHistoricalRuntime();
    await expect(readPublicationReceipt(other.request, deployment, other.client)).rejects.toThrow(
      /runtime/,
    );
  });
  it("rejects caller configuration, oversized hashes and cancellation before any work", async () => {
    const f = await fixture();
    await expect(
      readPublicationReceipt(
        { ...f.request, rpcUrl: "https://attacker.invalid" },
        deployment,
        f.client,
      ),
    ).rejects.toThrow();
    await expect(
      readPublicationReceipt(
        { ...f.request, calldataHash: `0x${"a".repeat(100000)}` },
        deployment,
        f.client,
      ),
    ).rejects.toThrow();
    const controller = new AbortController();
    controller.abort();
    await expect(
      readPublicationReceipt(f.request, deployment, f.client, { signal: controller.signal }),
    ).rejects.toThrow();
    expect(f.methods).toEqual([]);
  });
  it("stops after transaction lookup if that read cancelled the operation", async () => {
    const f = await fixture();
    const controller = new AbortController();
    const original = f.client.getTransaction.bind(f.client);
    vi.spyOn(f.client, "getTransaction").mockImplementation(async (args) => {
      const transaction = await original(args);
      controller.abort();
      return transaction;
    });
    await expect(
      readPublicationReceipt(f.request, deployment, f.client, { signal: controller.signal }),
    ).rejects.toThrow();
    expect(f.methods.at(-1)).toBe("eth_getTransactionByHash");
  });
  it("refuses impossible nonempty logs on a reverted publication", async () => {
    const f = await fixture();
    f.receipt.status = "0x0";
    await expect(readPublicationReceipt(f.request, deployment, f.client)).rejects.toThrow(
      /inconsistent logs/,
    );
  });
});
