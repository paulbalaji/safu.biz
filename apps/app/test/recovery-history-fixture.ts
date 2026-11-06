import { createProposal, encodeProposalEnvelope, safeTypedData } from "@safu/core";
import {
  encodeAbiParameters,
  keccak256,
  numberToHex,
  padHex,
  toEventSelector,
  zeroAddress,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { z } from "zod";

// Synthetic RPC observations and a local test-key signature, never chain evidence.
export const hash = (value: number | bigint) => numberToHex(value, { size: 32 });
export const owner = privateKeyToAccount(hash(1));
export const scope = {
  chainId: 31337,
  safe: "0x1111111111111111111111111111111111111111",
  proposalPublisher: "0x2222222222222222222222222222222222222222",
  approvalPublisher: "0x3333333333333333333333333333333333333333",
  fromBlock: "20",
  toBlock: "29",
} as const;
export const proposal = createProposal({
  chainId: scope.chainId,
  safe: scope.safe,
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
export const alternate = createProposal({
  chainId: scope.chainId,
  safe: scope.safe,
  transaction: { ...proposal.transaction, value: "8" },
});
export const signature = await owner.signTypedData(safeTypedData(proposal));
const proposalTopic = toEventSelector("ProposalPublished(address,bytes32,bytes32,bytes)");
const approvalTopic = toEventSelector("EoaSignaturePublishedV1(address,bytes32,address,bytes)");
const requestSchema = z
  .object({
    jsonrpc: z.literal("2.0"),
    id: z.number().int(),
    method: z.enum([
      "eth_chainId",
      "eth_getBlockByNumber",
      "eth_getLogs",
      "eth_getTransactionReceipt",
    ]),
    params: z.array(z.unknown()).optional(),
  })
  .strict();

function proposalLog(value = proposal, height = 22) {
  const envelope = encodeProposalEnvelope(value);
  return {
    address: scope.proposalPublisher,
    topics: [
      proposalTopic,
      padHex(scope.safe, { size: 32 }),
      value.safeTxHash,
      keccak256(envelope),
    ],
    data: encodeAbiParameters([{ type: "bytes" }], [envelope]),
    removed: false,
    transactionHash: hash(1000 + height),
    blockHash: hash(height),
    blockNumber: numberToHex(height),
    transactionIndex: "0x0",
    logIndex: "0x0",
  };
}
const approval = {
  ...proposalLog(proposal, 32),
  address: scope.approvalPublisher,
  topics: [
    approvalTopic,
    padHex(scope.safe, { size: 32 }),
    proposal.safeTxHash,
    padHex(owner.address, { size: 32 }).toLowerCase(),
  ],
  data: encodeAbiParameters([{ type: "bytes" }], [signature]),
};

export function createRecoveryHistoryFixture(
  options: {
    abort?: AbortController;
    reorg?: boolean;
    wrongChain?: boolean;
  } = {},
) {
  let replace = false;
  let anchorReads = 0;
  return {
    replace: () => {
      replace = true;
    },
    respond(body: string) {
      const request = requestSchema.parse(JSON.parse(body));
      const logs = [
        proposalLog(replace ? alternate : proposal),
        proposalLog(alternate, 23),
        approval,
      ];
      let result: unknown;
      if (request.method === "eth_chainId")
        result = numberToHex(options.wrongChain ? 1 : scope.chainId);
      else if (request.method === "eth_getBlockByNumber") {
        const [height] = z.tuple([z.string(), z.boolean()]).parse(request.params);
        if (height === "0x1d") anchorReads++;
        result = {
          number: height,
          hash: hash(options.reorg && anchorReads > 1 ? 999 : BigInt(height)),
          transactions: [],
        };
      } else if (request.method === "eth_getLogs") {
        const [filter] = z
          .tuple([
            z.object({
              address: z.string(),
              fromBlock: z.string(),
              toBlock: z.string(),
              topics: z.array(z.string()),
            }),
          ])
          .parse(request.params);
        options.abort?.abort();
        result = logs.filter(
          (log) =>
            log.address === filter.address &&
            BigInt(log.blockNumber) >= BigInt(filter.fromBlock) &&
            BigInt(log.blockNumber) <= BigInt(filter.toBlock) &&
            filter.topics.every(
              (topic, index) => topic.toLowerCase() === log.topics[index]?.toLowerCase(),
            ),
        );
      } else {
        const [requested] = z.tuple([z.string()]).parse(request.params);
        const log = logs.find((entry) => entry.transactionHash === requested);
        if (!log) throw new Error("Unknown test receipt");
        result = {
          ...log,
          transactionIndex: "0x0",
          status: "0x1",
          logs: [log],
          cumulativeGasUsed: "0x1",
          gasUsed: "0x1",
          effectiveGasPrice: "0x1",
          from: scope.safe,
          to: log.address,
          contractAddress: null,
          logsBloom: `0x${"00".repeat(256)}`,
          type: "0x0",
        };
      }
      return { jsonrpc: "2.0", id: request.id, result };
    },
  };
}
