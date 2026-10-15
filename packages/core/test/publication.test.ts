import { describe, expect, it } from "vitest";
import {
  createPublicClient,
  custom,
  encodeAbiParameters,
  encodeEventTopics,
  keccak256,
  numberToHex,
  parseAbiParameters,
  toFunctionSelector,
  toHex,
  zeroAddress,
  type Hex,
} from "viem";
import { z } from "zod";
import { createProposal } from "../src/index.js";
import {
  encodeProposalEnvelope,
  decodeProposalEnvelope,
  encodeProposalPublication,
  recoverProposalPublication,
  proposalPublisherAbi,
  MAX_PROPOSAL_ENVELOPE_BYTES,
  MAX_PUBLICATION_RECEIPT_LOGS,
  readPublishedProposal,
} from "../src/publication.js";

const safe = "0x1111111111111111111111111111111111111111";
const publisher = "0x2222222222222222222222222222222222222222";
const transactionHash = `0x${"aa".repeat(32)}`;
const blockHash = `0x${"bb".repeat(32)}`;
const base = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    to: publisher,
    value: "7",
    data: "0x010203",
    operation: 1,
    safeTxGas: "11",
    baseGas: "13",
    gasPrice: "17",
    gasToken: safe,
    refundReceiver: publisher,
    nonce: "19",
  },
});

function fixture(proposal = base) {
  const envelope = encodeProposalEnvelope(proposal);
  const topics = encodeEventTopics({
    abi: proposalPublisherAbi,
    eventName: "ProposalPublished",
    args: {
      safe: proposal.safe,
      claimedSafeTxHash: proposal.safeTxHash,
      envelopeHash: keccak256(envelope),
    },
  });
  const log = {
    address: publisher,
    topics,
    data: encodeAbiParameters([{ type: "bytes" }], [envelope]),
    removed: false,
    blockHash,
    blockNumber: 21n,
    transactionHash,
    logIndex: 9,
  };
  return {
    reference: { chainId: 31337, publisher, transactionHash, logIndex: 9 },
    receipt: { transactionHash, blockHash, blockNumber: 21n, status: "success", logs: [log] },
    block: { hash: blockHash, number: 21n },
  };
}
function word(value: bigint | number | string) {
  if (typeof value === "string") return value.slice(2).padStart(64, "0");
  return BigInt(value).toString(16).padStart(64, "0");
}
function replaceWord(bytes: Hex, index: number, value: bigint | number | string): Hex {
  return `0x${bytes.slice(2, 2 + index * 64)}${word(value)}${bytes.slice(2 + (index + 1) * 64)}`;
}

describe("canonical proposal publication bytes", () => {
  it("matches an independently assembled fourteen-word layout", () => {
    const words = [
      1,
      31337,
      safe,
      base.safeTxHash,
      publisher,
      7,
      448,
      1,
      11,
      13,
      17,
      safe,
      publisher,
      19,
    ];
    const expected = `0x${words.map(word).join("")}${word(3)}${"010203".padEnd(64, "0")}`;
    expect(encodeProposalEnvelope(base)).toBe(expected);
    expect(decodeProposalEnvelope(expected)).toEqual(base);
    // Independent cast sig of the Solidity function's fully expanded tuple signature.
    expect(encodeProposalPublication(base).slice(0, 10)).toBe("0xe2ef2c33");
  });

  it("roundtrips generated complete fields, uint256 boundaries and bytes", () => {
    let state = 0x71234;
    function next() {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state;
    }
    for (let index = 0; index < 128; index++) {
      const length = [0, 1, 31, 32, 33, 255, 1024][index % 7] ?? 0;
      const data = toHex(Uint8Array.from({ length }, () => next() & 255));
      const values = Array.from({ length: 6 }, (_, i) =>
        index === 0
          ? ((1n << 256n) - 1n).toString()
          : (BigInt(next()) << BigInt(i * 13)).toString(),
      );
      const proposal = createProposal({
        chainId: 1 + next(),
        safe,
        transaction: {
          ...base.transaction,
          data,
          operation: index % 2 === 0 ? 0 : 1,
          value: values[0] ?? "0",
          safeTxGas: values[1] ?? "0",
          baseGas: values[2] ?? "0",
          gasPrice: values[3] ?? "0",
          nonce: values[4] ?? "0",
          gasToken: index % 2 === 0 ? zeroAddress : publisher,
          refundReceiver: index % 3 === 0 ? safe : zeroAddress,
        },
      });
      expect(decodeProposalEnvelope(encodeProposalEnvelope(proposal))).toEqual(proposal);
    }
  });

  it("supports maximum calldata without changing fields", () => {
    const proposal = createProposal({
      chainId: base.chainId,
      safe: base.safe,
      transaction: { ...base.transaction, data: `0x${"ff".repeat(131072)}` },
    });
    const envelope = encodeProposalEnvelope(proposal);
    expect((envelope.length - 2) / 2).toBe(MAX_PROPOSAL_ENVELOPE_BYTES);
    expect(decodeProposalEnvelope(envelope)).toEqual(proposal);
    expect(() => decodeProposalEnvelope(`${envelope}00`)).toThrow();
  });

  it("refuses every truncated prefix of an independent valid vector", () => {
    const encoded = encodeProposalEnvelope(base);
    for (let bytes = 0; bytes < (encoded.length - 2) / 2; bytes++)
      expect(() => decodeProposalEnvelope(encoded.slice(0, 2 + bytes * 2))).toThrow();
  });

  it("rejects malformed offsets, aliasing, lengths, padding, dirty bits and appended bytes", () => {
    const encoded = encodeProposalEnvelope(base);
    const malformed = [
      replaceWord(encoded, 0, 2),
      replaceWord(encoded, 0, 257),
      replaceWord(encoded, 1, 0),
      replaceWord(encoded, 1, 1n << 200n),
      replaceWord(encoded, 2, 0),
      replaceWord(encoded, 2, (1n << 200n) + BigInt(safe)),
      replaceWord(encoded, 3, 0),
      replaceWord(encoded, 6, 0),
      replaceWord(encoded, 6, 32),
      replaceWord(encoded, 6, 449),
      replaceWord(encoded, 6, 480),
      replaceWord(encoded, 6, 1n << 255n),
      replaceWord(encoded, 7, 2),
      replaceWord(encoded, 7, 257),
      replaceWord(encoded, 14, 131073),
      replaceWord(encoded, 14, 1n << 255n),
      `${encoded.slice(0, -2)}01`,
      `${encoded}${"00".repeat(32)}`,
    ];
    for (const bytes of malformed) expect(() => decodeProposalEnvelope(bytes)).toThrow();
    // Nonminimal dynamic offset with an inserted unused word still decodes logically,
    // but must fail canonical re-encoding rather than create a second envelope identity.
    const gap = replaceWord(encoded, 6, 480);
    expect(() =>
      decodeProposalEnvelope(
        `0x${gap.slice(2, 2 + 448 * 2)}${"00".repeat(32)}${gap.slice(2 + 448 * 2)}`,
      ),
    ).toThrow(/canonical/);
  });
});

describe("one exact publication observation", () => {
  it("recovers a JSON-safe evidence export without relying on in-memory bigint objects", () => {
    const original = fixture();
    const exported: unknown = JSON.parse(
      JSON.stringify(original, (_, value: unknown) =>
        typeof value === "bigint" ? value.toString() : value,
      ),
    );
    const evidence = z
      .object({ reference: z.unknown(), receipt: z.unknown(), block: z.unknown() })
      .parse(exported);
    expect(recoverProposalPublication(evidence).proposal).toEqual(base);
  });
  it("recovers all fields and makes inclusion distinct from finality", () => {
    const recovered = recoverProposalPublication(fixture());
    expect(recovered.proposal).toEqual(base);
    expect(recovered.status).toBe("consistent-evidence");
    expect(recovered.reference).toMatchObject({ logIndex: 9 });
    expect(recovered.inclusion).toEqual({ blockNumber: "21", blockHash });
    expect(recovered).not.toHaveProperty("finalized");
  });

  it("preserves competing, duplicate, stale and future nonce payloads independently", () => {
    for (const nonce of ["0", "19", "999999999999999999999"]) {
      const proposal = createProposal({
        chainId: base.chainId,
        safe: base.safe,
        transaction: { ...base.transaction, nonce },
      });
      expect(recoverProposalPublication(fixture(proposal)).proposal).toEqual(proposal);
    }
    const evidence = fixture();
    const original = evidence.receipt.logs[0];
    if (!original) throw new Error("Missing fixture log");
    evidence.receipt.logs.push({ ...original, logIndex: 10 });
    expect(recoverProposalPublication(evidence).proposal).toEqual(base);
    expect(
      recoverProposalPublication({
        ...evidence,
        reference: { ...evidence.reference, logIndex: 10 },
      }).proposal,
    ).toEqual(base);
  });

  it.each(["publisher", "transactionHash", "chainId", "logIndex"] as const)(
    "refuses mismatched requested %s",
    (field) => {
      const input = fixture();
      const replacement = {
        publisher: safe,
        transactionHash: `0x${"cc".repeat(32)}`,
        chainId: 1,
        logIndex: 8,
      };
      expect(() =>
        recoverProposalPublication({
          ...input,
          reference: { ...input.reference, [field]: replacement[field] },
        }),
      ).toThrow();
    },
  );

  it("refuses reverted, removed, wrong-block and duplicate-index evidence", () => {
    const input = fixture();
    const log = input.receipt.logs[0];
    if (!log) throw new Error("Missing fixture log");
    for (const receipt of [
      { ...input.receipt, status: "reverted" },
      { ...input.receipt, blockNumber: 22n },
      { ...input.receipt, blockHash: `0x${"cc".repeat(32)}` },
      { ...input.receipt, logs: [{ ...log, removed: true }] },
      { ...input.receipt, logs: [{ ...log, transactionHash: `0x${"cc".repeat(32)}` }] },
      { ...input.receipt, logs: [log, log] },
      {
        ...input.receipt,
        logs: Array.from({ length: MAX_PUBLICATION_RECEIPT_LOGS + 1 }, () => log),
      },
    ])
      expect(() => recoverProposalPublication({ ...input, receipt })).toThrow();
  });

  it("refuses forged Safe/hash topics, envelope hash, noncanonical event data and false claims", () => {
    const input = fixture();
    const log = input.receipt.logs[0];
    if (!log) throw new Error("Missing fixture log");
    for (const index of [0, 1, 2, 3]) {
      const topics = [...log.topics];
      topics[index] = numberToHex(123, { size: 32 });
      expect(() =>
        recoverProposalPublication({
          ...input,
          receipt: { ...input.receipt, logs: [{ ...log, topics }] },
        }),
      ).toThrow();
    }
    for (const data of [
      `${log.data}00`,
      encodeAbiParameters(parseAbiParameters("bytes"), [
        replaceWord(encodeProposalEnvelope(base), 3, 0),
      ]),
    ])
      expect(() =>
        recoverProposalPublication({
          ...input,
          receipt: { ...input.receipt, logs: [{ ...log, data }] },
        }),
      ).toThrow();
  });

  it("refuses excessive aggregate receipt bytes before decoding the selected envelope", () => {
    const proposal = createProposal({
      chainId: base.chainId,
      safe,
      transaction: { ...base.transaction, data: `0x${"ff".repeat(131072)}` },
    });
    const input = fixture(proposal);
    const log = input.receipt.logs[0];
    if (!log) throw new Error("Missing fixture log");
    input.receipt.logs = Array.from({ length: 8 }, (_, index) => ({ ...log, logIndex: index }));
    expect(() => recoverProposalPublication(input)).toThrow(/data budget/);
  });
});

function rpcFixture(
  options: {
    chainId?: number;
    hash?: Hex;
    reorg?: boolean;
    cancel?: (method: string) => void;
    receiptHash?: Hex;
    recheckHash?: Hex;
    recheckNumber?: bigint;
  } = {},
) {
  const input = fixture();
  let headers = 0;
  const calls: string[] = [];
  const client = createPublicClient({
    transport: custom(
      {
        request: async ({ method, params }) => {
          calls.push(method);
          options.cancel?.(method);
          if (method === "eth_chainId") return numberToHex(options.chainId ?? 31337);
          if (method === "eth_getTransactionReceipt")
            return {
              ...input.receipt,
              transactionHash: options.receiptHash ?? input.receipt.transactionHash,
              blockNumber: "0x15",
              status: "0x1",
              gasUsed: "0x100",
              cumulativeGasUsed: "0x100",
              effectiveGasPrice: "0x1",
              transactionIndex: "0x0",
              type: "0x0",
              logs: input.receipt.logs.map((log) => ({
                ...log,
                blockNumber: "0x15",
                logIndex: "0x9",
                transactionIndex: "0x0",
              })),
            };
          if (method === "eth_getBlockByNumber") {
            headers++;
            return {
              number: headers > 1 ? numberToHex(options.recheckNumber ?? 21n) : "0x15",
              hash:
                headers > 1
                  ? (options.recheckHash ?? (options.reorg ? `0x${"cc".repeat(32)}` : blockHash))
                  : blockHash,
              transactions: [],
            };
          }
          if (method === "eth_blockNumber") return "0x16";
          if (method === "eth_call") {
            const [call] = z.tuple([z.object({ data: z.string() }), z.string()]).parse(params);
            const selector = call.data.slice(0, 10);
            if (selector === toFunctionSelector("VERSION()"))
              return encodeAbiParameters([{ type: "string" }], ["1.5.0"]);
            if (selector === toFunctionSelector("nonce()"))
              return encodeAbiParameters([{ type: "uint256" }], [1n]);
            if (selector === toFunctionSelector("getOwners()"))
              return encodeAbiParameters([{ type: "address[]" }], [[safe, publisher]]);
            if (selector === toFunctionSelector("getThreshold()"))
              return encodeAbiParameters([{ type: "uint256" }], [2n]);
            return encodeAbiParameters([{ type: "bytes32" }], [options.hash ?? base.safeTxHash]);
          }
          throw new Error(`Unexpected publication RPC ${method}`);
        },
      },
      { retryCount: 0 },
    ),
  });
  return { client, calls, reference: input.reference };
}

describe("fresh publication RPC recovery", () => {
  it("checks the Safe oracle while preserving a future nonce and rechecks canonical inclusion", async () => {
    const { client, calls, reference } = rpcFixture();
    const result = await readPublishedProposal(reference, client);
    expect(result.proposal).toEqual(base);
    expect(result.inspection.nonceMatches).toBe(false);
    expect(calls.filter((method) => method === "eth_getBlockByNumber")).toHaveLength(2);
    expect(result.inspection.contractHash).toBe(base.safeTxHash);
  });
  it("refuses wrong-chain RPC before receipt lookup", async () => {
    const { client, calls, reference } = rpcFixture({ chainId: 1 });
    await expect(readPublishedProposal(reference, client)).rejects.toThrow(/chain mismatch/);
    expect(calls).toEqual(["eth_chainId"]);
  });
  it("refuses the actual Safe hash disagreement and a reorg during inspection", async () => {
    await Promise.all(
      [{ hash: numberToHex(1, { size: 32 }) }, { reorg: true }].map(async (options) => {
        const { client, reference } = rpcFixture(options);
        await expect(readPublishedProposal(reference, client)).rejects.toThrow(
          /hash|block changed/i,
        );
      }),
    );
  });
  it("normalizes equivalent recheck hashes", async () => {
    const equivalent = rpcFixture({ recheckHash: `0x${"BB".repeat(32)}` });
    await expect(
      readPublishedProposal(equivalent.reference, equivalent.client),
    ).resolves.toMatchObject({
      status: "included",
      inclusion: { blockNumber: "21", blockHash },
    });
  });
  it("refuses a different recheck height despite the same hash", async () => {
    const wrong = rpcFixture({ recheckNumber: 999n });
    await expect(readPublishedProposal(wrong.reference, wrong.client)).rejects.toThrow(
      /block changed/i,
    );
  });
  it.each(["chain", "block", "state"] as const)(
    "stops avoidable inspection RPCs after cancellation during %s",
    async (phase) => {
      const controller = new AbortController();
      let chains = 0;
      let reads = 0;
      const { client, calls, reference } = rpcFixture({
        cancel: (method) => {
          if (method === "eth_chainId") chains += 1;
          if (method === "eth_call") reads += 1;
          if (
            (phase === "chain" && method === "eth_chainId" && chains === 2) ||
            (phase === "block" && method === "eth_blockNumber") ||
            (phase === "state" && reads === 4)
          )
            controller.abort();
        },
      });
      await expect(
        readPublishedProposal(reference, client, { signal: controller.signal }),
      ).rejects.toThrow();
      expect(calls).toEqual([
        "eth_chainId",
        "eth_getTransactionReceipt",
        "eth_getBlockByNumber",
        "eth_chainId",
        ...(phase === "chain" ? [] : ["eth_blockNumber"]),
        ...(phase === "state" ? Array(4).fill("eth_call") : []),
      ]);
    },
  );
  it("stops queued receipt work after cancellation", async () => {
    const controller = new AbortController();
    const { client, calls, reference } = rpcFixture({ cancel: () => controller.abort() });
    await expect(
      readPublishedProposal(reference, client, { signal: controller.signal }),
    ).rejects.toThrow();
    expect(calls).toEqual(["eth_chainId"]);
  });
  it("refuses a wrong receipt before a header read, and a cancelled header before Safe inspection", async () => {
    const wrong = rpcFixture({ receiptHash: numberToHex(123, { size: 32 }) });
    await expect(readPublishedProposal(wrong.reference, wrong.client)).rejects.toThrow(
      /requested transaction/,
    );
    expect(wrong.calls).toEqual(["eth_chainId", "eth_getTransactionReceipt"]);
    const controller = new AbortController();
    const cancelled = rpcFixture({
      cancel: (method) => {
        if (method === "eth_getBlockByNumber") controller.abort();
      },
    });
    await expect(
      readPublishedProposal(cancelled.reference, cancelled.client, { signal: controller.signal }),
    ).rejects.toThrow();
    expect(cancelled.calls).toEqual([
      "eth_chainId",
      "eth_getTransactionReceipt",
      "eth_getBlockByNumber",
    ]);
  });
});
