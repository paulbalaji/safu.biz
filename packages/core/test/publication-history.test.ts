import { describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import {
  createPublicClient,
  custom,
  encodeAbiParameters,
  keccak256,
  numberToHex,
  zeroAddress,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { z } from "zod";
import {
  createProposal,
  safeTypedData,
  ownerSignatureSchema,
  type OwnerSignature,
} from "../src/index.js";
import { encodeProposalEnvelope } from "../src/publication.js";
import {
  scanPublishedProposals,
  scanPublishedEoaSignatures,
  PublicationHistoryError,
  publicationHistoryScopeSchema,
} from "../src/publication-history.js";
const safe = "0x1111111111111111111111111111111111111111";
const proposalPublisher = "0x2222222222222222222222222222222222222222";
const approvalPublisher = "0x3333333333333333333333333333333333333333";
const hash = (value: number | bigint) => numberToHex(value, { size: 32 });
const word = (value: string | number | bigint) =>
  typeof value === "string"
    ? value.slice(2).toLowerCase().padStart(64, "0")
    : BigInt(value).toString(16).padStart(64, "0");
const alice = privateKeyToAccount(hash(1));
const bob = privateKeyToAccount(hash(2));
const proposal = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    to: bob.address,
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
const sigA: OwnerSignature = {
  owner: alice.address,
  signature: await alice.signTypedData(safeTypedData(proposal)),
};
const sigB: OwnerSignature = {
  owner: bob.address,
  signature: await bob.signTypedData(safeTypedData(proposal)),
};
const scope = {
  chainId: 31337,
  safe,
  proposalPublisher,
  approvalPublisher,
  fromBlock: "20",
  toBlock: "29",
};
const proposalTopic = "0x2454255a73f92589c2565ede85d981dc0639bc34c8918e904740be160c215425";
const approvalTopic = "0xc488687db74a2b9996724e36392c92f643108b1930efbb71bce13f22b0a12a30";
function log(height = 22, position = 0) {
  const envelope = encodeProposalEnvelope(proposal);
  return {
    address: proposalPublisher,
    topics: [proposalTopic, `0x${word(safe)}`, proposal.safeTxHash, keccak256(envelope)],
    data: encodeAbiParameters([{ type: "bytes" }], [envelope]),
    removed: false,
    transactionHash: hash(1000 + height),
    blockHash: hash(height),
    blockNumber: numberToHex(height),
    transactionIndex: "0x0",
    logIndex: numberToHex(position),
  };
}
type RawLog = ReturnType<typeof log>;
function approval(signature = sigA, height = 24, position = 0): RawLog {
  return {
    ...log(height, position),
    address: approvalPublisher,
    topics: [approvalTopic, `0x${word(safe)}`, proposal.safeTxHash, `0x${word(signature.owner)}`],
    data: `0x${word(32)}${word(65)}${signature.signature.slice(2).padEnd(192, "0")}`,
  };
}
const original = log(18);
const originalReference = {
  chainId: 31337,
  publisher: proposalPublisher,
  transactionHash: original.transactionHash,
  logIndex: 0,
};
function receiptWire(logs: RawLog[]) {
  const first = logs[0];
  if (!first) throw new Error("Missing fixture log");
  return {
    transactionHash: first.transactionHash,
    blockHash: first.blockHash,
    blockNumber: first.blockNumber,
    transactionIndex: first.transactionIndex,
    status: "0x1",
    logs,
    cumulativeGasUsed: "0x1",
    gasUsed: "0x1",
    effectiveGasPrice: "0x1",
    from: safe,
    to: first.address,
    contractAddress: null,
    logsBloom: `0x${"00".repeat(256)}`,
    type: "0x0",
  };
}
function fixture(
  logs: RawLog[] = [log()],
  options: {
    onRequest?: (method: string, params: unknown, count: number) => void;
    response?: (method: string, params: unknown, count: number) => unknown;
    receipts?: RawLog[];
  } = {},
) {
  const requests: { method: string; params: unknown }[] = [];
  const all = options.receipts ?? [original, ...logs];
  const client = createPublicClient({
    ccipRead: false,
    transport: custom(
      {
        request: async ({ method, params }) => {
          requests.push({ method, params });
          options.onRequest?.(method, params, requests.length);
          const override = options.response?.(method, params, requests.length);
          if (override !== undefined) return override;
          if (method === "eth_chainId") return numberToHex(31337);
          if (method === "eth_getLogs") return logs;
          if (method === "eth_getTransactionReceipt") {
            const [requested] = z.tuple([z.string()]).parse(params);
            const receiptLogs = all.filter((entry) => entry.transactionHash === requested);
            if (!receiptLogs.length) throw new Error("Fixture requested unknown receipt");
            return receiptWire(receiptLogs);
          }
          if (method === "eth_getBlockByNumber") {
            const [height] = z.tuple([z.string(), z.boolean()]).parse(params);
            return { number: height, hash: hash(BigInt(height)), transactions: [] };
          }
          throw new Error(`Unexpected fixture RPC ${method}`);
        },
      },
      { retryCount: 0 },
    ),
  });
  return { client, requests };
}
function selected() {
  return { scope: structuredClone(scope), proposalReference: { ...originalReference } };
}
const abortReason = new Error("Caller stopped page");

describe("bounded publication history", () => {
  it("recovers canonical proposals with one exact log filter and no Safe calls", async () => {
    const input = fixture([log(22), log(20), log(21)]);
    const result = await scanPublishedProposals(scope, input.client);
    expect(result.publications).toHaveLength(1);
    expect(result.publications[0]?.proposal).toEqual(proposal);
    expect(result.publications[0]?.inclusion.blockNumber).toBe("20");
    expect(result.duplicates).toEqual({ exact: 2, alternate: 0 });
    expect(result.currentStateStatus).toBe("unverified");
    expect(result.publisherStatus).toBe("unattested");
    expect(result.coverage).toEqual({
      status: "rpc-reported-range",
      anchor: { blockNumber: "29", blockHash: hash(29) },
      nextFromBlock: "30",
    });
    expect(input.requests.filter((entry) => entry.method === "eth_getLogs")).toEqual([
      {
        method: "eth_getLogs",
        params: [
          {
            address: proposalPublisher,
            fromBlock: "0x14",
            toBlock: "0x1d",
            topics: [proposalTopic, `0x${word(safe)}`],
          },
        ],
      },
    ]);
    expect(input.requests.some((entry) => entry.method === "eth_call")).toBe(false);
    expect(
      input.requests.filter((entry) => entry.method === "eth_getTransactionReceipt"),
    ).toHaveLength(3);
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });
  it("recovers every EOA candidate, keeps earliest per owner and yields even on invalid neighbors", async () => {
    const bad = approval({ ...sigA, owner: bob.address }, 25);
    const input = fixture([approval(sigA, 24), bad, approval(sigB, 23), approval(sigA, 22)]);
    let yields = 0;
    const result = await scanPublishedEoaSignatures(selected(), input.client, {
      yield: async () => {
        yields++;
      },
    });
    expect(result.approvals.map((entry) => entry.owner)).toEqual([alice.address, bob.address]);
    expect(result.approvals[0]?.inclusion.blockNumber).toBe("22");
    expect(result.duplicates).toEqual({ exact: 1, alternate: 0 });
    expect(result.rejected).toEqual([
      {
        reference: {
          chainId: 31337,
          publisher: approvalPublisher,
          transactionHash: bad.transactionHash,
          logIndex: 0,
        },
        code: "invalid_signature",
      },
    ]);
    expect(result.references?.approvals).toHaveLength(2);
    expect(result.proposal).toEqual(proposal);
    expect(yields).toBe(4);
    expect(input.requests.filter((entry) => entry.method === "eth_getLogs")[0]?.params).toEqual([
      {
        address: approvalPublisher,
        fromBlock: "0x14",
        toBlock: "0x1d",
        topics: [approvalTopic, `0x${word(safe)}`, proposal.safeTxHash],
      },
    ]);
    expect(input.requests.some((entry) => entry.method === "eth_call")).toBe(false);
  });
  it("distinguishes empty pages and zero approvals without manufacturing a manifest", async () => {
    const input = fixture([]);
    expect((await scanPublishedProposals(scope, input.client)).publications).toEqual([]);
    const result = await scanPublishedEoaSignatures(selected(), input.client);
    expect(result.approvals).toEqual([]);
    expect("references" in result).toBe(false);
  });
  it.each([
    { fromBlock: "0", toBlock: "10" },
    { fromBlock: "2", toBlock: "1" },
    { fromBlock: "01" },
    { toBlock: (1n << 256n).toString() },
    { safe: zeroAddress },
    { extra: 1 },
    { proposalPublisher: "0x52908400098527886E0F7030069857D2e4169EE7" },
  ])("rejects malformed scope before network: %j", async (change) => {
    const input = fixture();
    await expect(scanPublishedProposals({ ...scope, ...change }, input.client)).rejects.toThrow();
    expect(input.requests).toEqual([]);
  });

  it.each(["oops", "0x10", "1".repeat(100_000)])(
    "does not allocate a bigint for malformed/oversized scope fields",
    (fromBlock) => {
      const bigint = vi.spyOn(globalThis, "BigInt");
      try {
        expect(publicationHistoryScopeSchema.safeParse({ ...scope, fromBlock }).success).toBe(
          false,
        );
        expect(bigint).not.toHaveBeenCalledWith(fromBlock);
      } finally {
        bigint.mockRestore();
      }
    },
  );

  it("validates zero/max uint256 and one/ten-block span boundaries", () => {
    expect(
      publicationHistoryScopeSchema.parse({ ...scope, fromBlock: "0", toBlock: "0" }).toBlock,
    ).toBe("0");
    const max = ((1n << 256n) - 1n).toString();
    expect(
      publicationHistoryScopeSchema.parse({ ...scope, fromBlock: max, toBlock: max }).toBlock,
    ).toBe(max);
    expect(publicationHistoryScopeSchema.parse(scope)).toEqual(scope);
  });
  it("checks selected reference scope before network", async () => {
    const input = fixture();
    await expect(
      scanPublishedEoaSignatures(
        {
          ...selected(),
          proposalReference: { ...originalReference, publisher: approvalPublisher },
        },
        input.client,
      ),
    ).rejects.toThrow("reference");
    expect(input.requests).toEqual([]);
  });
  it("rejects chain mismatch before anchor or logs", async () => {
    const input = fixture([], {
      response: (method) => (method === "eth_chainId" ? "0x1" : undefined),
    });
    await expect(scanPublishedProposals(scope, input.client)).rejects.toThrow("chain mismatch");
    expect(input.requests.map((entry) => entry.method)).toEqual(["eth_chainId"]);
  });
  it("preflights raw log count before inspecting a hostile element", async () => {
    const logs = Array.from({ length: 33 }, () => log());
    Object.defineProperty(logs, 0, {
      get() {
        throw new Error("walked oversized array");
      },
    });
    const input = fixture([], {
      response: (method) => (method === "eth_getLogs" ? logs : undefined),
    });
    await expect(scanPublishedProposals(scope, input.client)).rejects.toThrow("32 matching logs");
    expect(input.requests.some((entry) => entry.method === "eth_getTransactionReceipt")).toBe(
      false,
    );
  });
  it.each([
    (entry: RawLog) => ({ ...entry, removed: true }),
    (entry: RawLog) => ({ ...entry, address: approvalPublisher }),
    (entry: RawLog) => ({ ...entry, blockNumber: "0x13" }),
    (entry: RawLog) => ({ ...entry, topics: [approvalTopic, ...entry.topics.slice(1)] }),
    (entry: RawLog) => ({ ...entry, transactionIndex: "0x00" }),
    (entry: RawLog) => ({ ...entry, topics: [...entry.topics, hash(9)] }),
  ])("refuses invalid log scope/context before receipt reads", async (mutate) => {
    const input = fixture([], {
      response: (method) => (method === "eth_getLogs" ? [mutate(log())] : undefined),
    });
    await expect(scanPublishedProposals(scope, input.client)).rejects.toThrow();
    expect(input.requests.some((entry) => entry.method === "eth_getTransactionReceipt")).toBe(
      false,
    );
  });
  it("refuses duplicate log identities rather than treating them as publication duplicates", async () => {
    const input = fixture([log(), log()]);
    await expect(scanPublishedProposals(scope, input.client)).rejects.toThrow("duplicated");
  });

  it.each(["same log index", "same transaction index", "reversed global log order"])(
    "refuses impossible cross-transaction ordering: %s",
    async (kind) => {
      const first = log(22, 2);
      const second = {
        ...log(22, kind === "same log index" ? 2 : kind === "reversed global log order" ? 1 : 3),
        transactionHash: hash(5000),
        transactionIndex: kind === "same transaction index" ? "0x0" : "0x1",
      };
      const input = fixture([first, second]);
      await expect(scanPublishedProposals(scope, input.client)).rejects.toThrow(
        "conflicting block log ordering",
      );
      expect(input.requests.some((entry) => entry.method === "eth_getTransactionReceipt")).toBe(
        false,
      );
    },
  );

  it("distinguishes semantic false-claim rejection from universal receipt/context failures", async () => {
    const bad = log();
    bad.topics[2] = hash(999);
    const input = fixture([bad, log(23)]);
    const result = await scanPublishedProposals(scope, input.client);
    expect(result.rejected[0]?.code).toBe("invalid_proposal");
    expect(result.publications).toHaveLength(1);
    const context = fixture([log()], { receipts: [{ ...log(), blockHash: hash(99) }] });
    await expect(scanPublishedProposals(scope, context.client)).rejects.toThrow("canonical block");
  });
  it("refuses a scanned event changed in the receipt including transaction ordering", async () => {
    const changedLogs: RawLog[] = [
      { ...log(), data: "0x" },
      { ...log(), transactionIndex: "0x1" },
    ];
    await Promise.all(
      changedLogs.map(async (changed) => {
        const input = fixture([log()], { receipts: [changed] });
        await expect(scanPublishedProposals(scope, input.client)).rejects.toThrow(
          "does not match its receipt",
        );
      }),
    );
  });
  it("bounds distinct receipts before the ninth request", async () => {
    const input = fixture(Array.from({ length: 9 }, (_, position) => log(20 + position)));
    await expect(scanPublishedProposals(scope, input.client)).rejects.toThrow(
      "eight distinct receipts",
    );
    expect(
      input.requests.filter((entry) => entry.method === "eth_getTransactionReceipt"),
    ).toHaveLength(8);
  });
  it("shares one receipt/header for multiple selected logs", async () => {
    const first = approval(sigA, 22, 0);
    const second = approval(sigB, 22, 1);
    const input = fixture([second, first]);
    const result = await scanPublishedEoaSignatures(selected(), input.client);
    expect(result.approvals.map((entry) => entry.reference.logIndex)).toEqual([0, 1]);
    expect(
      input.requests.filter((entry) => entry.method === "eth_getTransactionReceipt"),
    ).toHaveLength(2);
    expect(input.requests.filter((entry) => entry.method === "eth_getBlockByNumber").length).toBe(
      6,
    );
  });
  it.each(["anchor", "source"])("rechecks the %s after all recovery", async (which) => {
    const counts = new Map<string, number>();
    const input = fixture([log()], {
      response(method, params) {
        if (method !== "eth_getBlockByNumber") return;
        const [height] = z.tuple([z.string(), z.boolean()]).parse(params);
        const count = (counts.get(height) ?? 0) + 1;
        counts.set(height, count);
        if (height === (which === "anchor" ? "0x1d" : "0x16") && count === 2)
          return { number: height, hash: hash(99), transactions: [] };
      },
    });
    await expect(scanPublishedProposals(scope, input.client)).rejects.toThrow("block changed");
  });
  it("does not catch client transport failures as rejected records", async () => {
    const problem = new Error("synthetic transport failure");
    const input = fixture([log()], {
      onRequest(method) {
        if (method === "eth_getTransactionReceipt") throw problem;
      },
    });
    await expect(scanPublishedProposals(scope, input.client)).rejects.toThrow(
      "synthetic transport failure",
    );
    expect(input.requests.filter((entry) => entry.method === "eth_getLogs")).toHaveLength(1);
    expect(
      input.requests.filter((entry) => entry.method === "eth_getTransactionReceipt"),
    ).toHaveLength(1);
  });
  it.each(["eth_chainId", "eth_getBlockByNumber", "eth_getLogs", "eth_getTransactionReceipt"])(
    "stops all queued work after abort during %s",
    async (phase) => {
      const controller = new AbortController();
      const input = fixture([log()], {
        onRequest(method) {
          if (method === phase) controller.abort(abortReason);
        },
      });
      await expect(
        scanPublishedProposals(scope, input.client, { signal: controller.signal }),
      ).rejects.toBe(abortReason);
      expect(input.requests.at(-1)?.method).toBe(phase);
    },
  );
  it("allows a real timer cancellation between crypto records, with no next receipt/header work", async () => {
    const controller = new AbortController();
    const input = fixture([approval(sigA, 22), approval(sigB, 23)]);
    await expect(
      scanPublishedEoaSignatures(selected(), input.client, {
        signal: controller.signal,
        yield: async () => {
          await new Promise<void>((resolve) =>
            setTimeout(() => {
              controller.abort(abortReason);
              resolve();
            }, 0),
          );
        },
      }),
    ).rejects.toBe(abortReason);
    expect(
      input.requests.filter((entry) => entry.method === "eth_getTransactionReceipt"),
    ).toHaveLength(2);
  });
  it("clones scope and reference before the first await", async () => {
    const caller = selected();
    const input = fixture([approval()], {
      onRequest(method) {
        if (method === "eth_chainId") {
          caller.scope.safe = approvalPublisher;
          caller.scope.toBlock = "999";
          caller.proposalReference.transactionHash = hash(88);
        }
      },
    });
    const result = await scanPublishedEoaSignatures(caller, input.client);
    expect(result.scope).toEqual(scope);
    expect(result.proposal).toEqual(proposal);
  });
  it("bounds serialized proposal output incrementally even with valid independent candidates", async () => {
    const logs = Array.from({ length: 5 }, (_, position) => {
      const large = createProposal({
        chainId: proposal.chainId,
        safe: proposal.safe,
        transaction: {
          ...proposal.transaction,
          nonce: String(position),
          data: `0x${"11".repeat(128 * 1024)}`,
        },
      });
      const envelope = encodeProposalEnvelope(large);
      return {
        ...log(20 + position),
        topics: [proposalTopic, `0x${word(safe)}`, large.safeTxHash, keccak256(envelope)],
        data: encodeAbiParameters([{ type: "bytes" }], [envelope]),
      };
    });
    const input = fixture(logs);
    await expect(scanPublishedProposals(scope, input.client)).rejects.toBeInstanceOf(
      PublicationHistoryError,
    );
    expect(
      input.requests.filter((entry) => entry.method === "eth_getTransactionReceipt"),
    ).toHaveLength(4);
  });

  it("counts a different valid EOA signature encoding as one owner, independently of caller order", async () => {
    const alternate = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
      import {privateKeyToAccount,setSignEntropy} from ${JSON.stringify(import.meta.resolve("viem/accounts"))};
      setSignEntropy('0x'+'ab'.repeat(32));
      console.log(await privateKeyToAccount(${JSON.stringify(hash(1))}).signTypedData(${JSON.stringify(safeTypedData(proposal), (_, value: unknown) => (typeof value === "bigint" ? value.toString() : value))}));
    `,
      ],
      { encoding: "utf8", timeout: 5000 },
    );
    expect(alternate.status).toBe(0);
    const different = ownerSignatureSchema.parse({
      owner: alice.address,
      signature: alternate.stdout.trim(),
    });
    expect(different.signature).not.toBe(sigA.signature);
    const input = fixture([approval(sigA, 25), approval(different, 22)]);
    const result = await scanPublishedEoaSignatures(selected(), input.client);
    expect(result.approvals).toHaveLength(1);
    expect(result.approvals[0]?.signature).toBe(different.signature);
    expect(result.duplicates).toEqual({ exact: 0, alternate: 1 });
  });
  it("includes the selected proposal in the eight distinct receipt budget", async () => {
    const input = fixture(
      Array.from({ length: 8 }, (_, position) => approval(sigA, 20 + position)),
    );
    await expect(scanPublishedEoaSignatures(selected(), input.client)).rejects.toThrow(
      "eight distinct receipts",
    );
    expect(
      input.requests.filter((entry) => entry.method === "eth_getTransactionReceipt"),
    ).toHaveLength(8);
  });
  it("rejects mismatched selected Safe and wrong requested block headers atomically", async () => {
    const input = fixture([]);
    await expect(
      scanPublishedEoaSignatures(
        { ...selected(), scope: { ...scope, safe: approvalPublisher } },
        input.client,
      ),
    ).rejects.toThrow("requested Safe");
    const wrong = fixture([], {
      response(method) {
        if (method === "eth_getBlockByNumber")
          return { number: "0x1", hash: hash(29), transactions: [] };
      },
    });
    await expect(scanPublishedProposals(scope, wrong.client)).rejects.toThrow("requested height");
    expect(wrong.requests.some((entry) => entry.method === "eth_getLogs")).toBe(false);
  });
  it("enforces the aggregate three MiB receipt-data cap before another queued header", async () => {
    const sources = Array.from({ length: 4 }, (_, position) => log(20 + position));
    const receipts = sources.flatMap((entry) => [
      entry,
      ...Array.from({ length: 7 }, (_, position): RawLog => ({
        ...entry,
        logIndex: numberToHex(position + 1),
        data: `0x${"ab".repeat(128 * 1024)}`,
      })),
    ]);
    const input = fixture(sources, { receipts });
    await expect(scanPublishedProposals(scope, input.client)).rejects.toThrow(
      "receipts exceed 3 MiB",
    );
    expect(input.requests.at(-1)?.method).toBe("eth_getTransactionReceipt");
    expect(
      input.requests.filter((entry) => entry.method === "eth_getTransactionReceipt"),
    ).toHaveLength(4);
  });
  it("treats single-record evidence exhaustion as a page failure rather than semantic rejection", async () => {
    const entry = approval();
    const receipts = [
      original,
      entry,
      ...Array.from({ length: 5 }, (_, position): RawLog => ({
        ...entry,
        logIndex: numberToHex(position + 1),
        data: `0x${"ab".repeat(128 * 1024)}`,
      })),
    ];
    const input = fixture([entry], { receipts });
    await expect(scanPublishedEoaSignatures(selected(), input.client)).rejects.toThrow(
      "selected receipt evidence exceeds 1 MiB",
    );
  });
  it("clones fetched receipt and header objects before a later await can mutate them", async () => {
    const wire = receiptWire([log()]);
    const header = { number: "0x1d", hash: hash(29), transactions: [] };
    const input = fixture([log()], {
      response(method, params, count) {
        if (method === "eth_getTransactionReceipt") return wire;
        if (method === "eth_getLogs") {
          header.hash = hash(99);
          return undefined;
        }
        if (method === "eth_getBlockByNumber" && count === 2) return header;
        if (
          method === "eth_getBlockByNumber" &&
          z.tuple([z.string(), z.boolean()]).parse(params)[0] === "0x16"
        ) {
          wire.logs[0] = { ...log(), data: "0x" };
        }
        return undefined;
      },
    });
    const result = await scanPublishedProposals(scope, input.client);
    expect(result.publications[0]?.proposal).toEqual(proposal);
    expect(result.coverage.anchor.blockHash).toBe(hash(29));
  });
  it("keeps a finite RPC ledger at maximum distinct receipts and rechecks every height", async () => {
    const input = fixture(Array.from({ length: 8 }, (_, position) => log(20 + position)));
    const result = await scanPublishedProposals(scope, input.client);
    expect(result.duplicates.exact).toBe(7);
    expect(input.requests).toHaveLength(28);
    const heights = input.requests
      .filter((entry) => entry.method === "eth_getBlockByNumber")
      .map((entry) => z.tuple([z.string(), z.boolean()]).parse(entry.params)[0]);
    for (const height of new Set(heights))
      expect(heights.filter((entry) => entry === height)).toHaveLength(2);
  });

  it("is invariant under result order for all permutations of a finite candidate set", async () => {
    const entries = [approval(sigA, 24), approval(sigB, 22), approval(sigA, 23)];
    const permutations = [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ];
    const results = await Promise.all(
      permutations.map(async (order) => {
        const input = fixture(
          order.flatMap((position) => (entries[position] ? [entries[position]] : [])),
        );
        return scanPublishedEoaSignatures(selected(), input.client);
      }),
    );
    for (const result of results) expect(result).toEqual(results[0]);
  });
});
