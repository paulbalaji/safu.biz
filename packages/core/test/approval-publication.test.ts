import { describe, expect, it, vi } from "vitest";
import {
  createPublicClient,
  custom,
  encodeAbiParameters,
  encodeEventTopics,
  keccak256,
  numberToHex,
  toFunctionSelector,
  zeroAddress,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { z } from "zod";
import {
  createProposal,
  safeTypedData,
  validateAndPackSignatures,
  type OwnerSignature,
  type SafeProposal,
} from "../src/index.js";
import { encodeProposalEnvelope, proposalPublisherAbi } from "../src/publication.js";
import * as ecdsa from "../src/ecdsa.js";
import {
  approvalReferencesSchema,
  encodeEoaSignaturePublication,
  recoverEoaSignaturePublication,
  readPublishedEoaSignatures,
  recoverPublishedEoaSignatures,
  MAX_APPROVAL_EVIDENCE_BYTES,
} from "../src/approval-publication.js";

const safe = "0x1111111111111111111111111111111111111111";
const publisher = "0x2222222222222222222222222222222222222222";
const proposalPublisher = "0x3333333333333333333333333333333333333333";
const alice = privateKeyToAccount(numberToHex(1, { size: 32 }));
const bob = privateKeyToAccount(numberToHex(2, { size: 32 }));
const carol = privateKeyToAccount(numberToHex(3, { size: 32 }));
const hash = (n: number | bigint) => numberToHex(n, { size: 32 });
const word = (value: string | number | bigint) =>
  typeof value === "string"
    ? value.slice(2).toLowerCase().padStart(64, "0")
    : BigInt(value).toString(16).padStart(64, "0");
const base = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    to: carol.address,
    value: "7",
    data: "0x010203",
    operation: 0,
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
    nonce: "1",
  },
});
async function sign(account = alice, proposal = base): Promise<OwnerSignature> {
  return {
    owner: account.address,
    signature: await account.signTypedData(safeTypedData(proposal)),
  };
}
const sigA = await sign();
const sigB = await sign(bob);
// Event topic independently confirmed by the Solidity contract's compile/test output.
const signatureTopic = "0xc488687db74a2b9996724e36392c92f643108b1930efbb71bce13f22b0a12a30";
function approvalLog(signature: OwnerSignature, height = 22, index = 1, proposal = base) {
  return {
    address: publisher,
    topics: [
      signatureTopic,
      `0x${word(proposal.safe)}`,
      proposal.safeTxHash,
      `0x${word(signature.owner)}`,
    ],
    data: `0x${word(32)}${word(65)}${signature.signature.slice(2).padEnd(192, "0")}`,
    removed: false,
    transactionHash: hash(height + 1000),
    blockHash: hash(height),
    blockNumber: BigInt(height),
    logIndex: index,
  };
}
function source(log: ReturnType<typeof approvalLog>) {
  return {
    reference: {
      chainId: 31337,
      publisher: log.address,
      transactionHash: log.transactionHash,
      logIndex: log.logIndex,
    },
    receipt: {
      transactionHash: log.transactionHash,
      blockHash: log.blockHash,
      blockNumber: log.blockNumber,
      status: "success" as const,
      logs: [log],
    },
    block: { number: log.blockNumber, hash: log.blockHash },
  };
}
function fixture() {
  const envelope = encodeProposalEnvelope(base);
  const original = source({
    ...approvalLog(sigA, 21, 9),
    address: proposalPublisher,
    topics: encodeEventTopics({
      abi: proposalPublisherAbi,
      eventName: "ProposalPublished",
      args: {
        safe,
        claimedSafeTxHash: base.safeTxHash,
        envelopeHash: keccak256(envelope),
      },
    }).flatMap((topic) => (typeof topic === "string" ? [topic] : [])),
    data: encodeAbiParameters([{ type: "bytes" }], [envelope]),
  });
  const approvals = [source(approvalLog(sigA)), source(approvalLog(sigB, 23))];
  return {
    manifest: {
      proposal: original.reference,
      approvals: approvals.map((entry) => entry.reference),
    },
    original,
    approvals,
  };
}
function offlineInput(input = fixture()) {
  return {
    schemaVersion: "safu.approval-evidence.v1",
    references: input.manifest,
    receipts: [input.original, ...input.approvals].map(({ receipt, block }) => ({
      receipt,
      block,
    })),
  };
}
function selected() {
  return { proposal: structuredClone(base), ...source(approvalLog(sigA)) };
}
function changeWord(data: string, offset: number, value: bigint | number): Hex {
  return `0x${data.slice(2, 2 + offset * 64)}${word(value)}${data.slice(2 + (offset + 1) * 64)}`;
}

function rpcFixture(
  options: {
    chainId?: number;
    removedOwner?: boolean;
    sharedReceipt?: boolean;
    nonce?: bigint;
    version?: string;
    reorgHeight?: number;
    wrongHeight?: number;
    contractHash?: Hex;
    onRequest?: (method: string, params: unknown, count: number) => void;
  } = {},
) {
  const input = fixture();
  if (options.sharedReceipt) {
    const first = input.approvals[0];
    if (!first) throw new Error("Missing fixture receipt");
    first.receipt.logs.push(approvalLog(sigB, 22, 2));
    input.approvals = [first];
    input.manifest.approvals[1] = { ...first.reference, logIndex: 2 };
  }
  const entries = [input.original, ...input.approvals];
  const requests: { method: string; params: unknown }[] = [];
  const headerCounts = new Map<number, number>();
  const client = createPublicClient({
    transport: custom(
      {
        request: async ({ method, params }) => {
          requests.push({ method, params });
          options.onRequest?.(method, params, requests.length);
          if (method === "eth_chainId") return numberToHex(options.chainId ?? 31337);
          if (method === "eth_getTransactionReceipt") {
            const [requested] = z.tuple([z.string()]).parse(params);
            const entry = entries.find(
              (candidate) => candidate.receipt.transactionHash === requested,
            );
            if (!entry) throw new Error("Missing local fixture receipt");
            const result = {
              ...entry.receipt,
              blockNumber: numberToHex(entry.receipt.blockNumber),
              status: "0x1",
              gasUsed: "0x100",
              cumulativeGasUsed: "0x100",
              effectiveGasPrice: "0x1",
              transactionIndex: "0x0",
              type: "0x0",
              logs: entry.receipt.logs.map((log) => ({
                ...log,
                blockNumber: numberToHex(log.blockNumber),
                logIndex: numberToHex(log.logIndex),
                transactionIndex: "0x0",
              })),
            };
            return result;
          }
          if (method === "eth_getBlockByNumber") {
            const [requested] = z.tuple([z.string(), z.boolean()]).parse(params);
            const height = Number(BigInt(requested));
            const count = (headerCounts.get(height) ?? 0) + 1;
            headerCounts.set(height, count);
            return {
              number: numberToHex(
                count > 1 && options.wrongHeight === height ? height + 1 : height,
              ),
              hash: hash(count > 1 && options.reorgHeight === height ? height + 100 : height),
              transactions: [],
            };
          }
          if (method === "eth_blockNumber") return "0x30";
          if (method === "eth_call") {
            const [call, at] = z
              .tuple([z.object({ to: z.string(), data: z.string() }), z.string()])
              .parse(params);
            expect(at).toBe("0x30");
            expect(call.to.toLowerCase()).toBe(safe);
            const selector = call.data.slice(0, 10);
            if (selector === toFunctionSelector("VERSION()"))
              return encodeAbiParameters([{ type: "string" }], [options.version ?? "1.5.0"]);
            if (selector === toFunctionSelector("nonce()"))
              return encodeAbiParameters([{ type: "uint256" }], [options.nonce ?? 1n]);
            if (selector === toFunctionSelector("getOwners()"))
              return encodeAbiParameters(
                [{ type: "address[]" }],
                [[alice.address, options.removedOwner ? carol.address : bob.address]],
              );
            if (selector === toFunctionSelector("getThreshold()"))
              return encodeAbiParameters([{ type: "uint256" }], [2n]);
            expect(selector).toBe(
              toFunctionSelector(
                "getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256)",
              ),
            );
            return encodeAbiParameters(
              [{ type: "bytes32" }],
              [options.contractHash ?? base.safeTxHash],
            );
          }
          throw new Error(`Unexpected RPC ${method}`);
        },
      },
      { retryCount: 0 },
    ),
  });
  return { client, requests, manifest: input.manifest, input };
}

describe("signature publication wire and independent domain", () => {
  it("matches an independently assembled Solidity calldata and event vector", async () => {
    const data = await encodeEoaSignaturePublication(base, sigA);
    expect(data).toBe(
      `0xf0437c12${word(safe)}${word(base.safeTxHash)}${word(alice.address)}${word(128)}${word(65)}${sigA.signature.slice(2).padEnd(192, "0")}`,
    );
    const recovered = await recoverEoaSignaturePublication(selected());
    expect(recovered.owner).toBe(alice.address);
    expect(recovered.signature).toBe(sigA.signature);
    expect(recovered.status).toBe("consistent-evidence");
    expect(recovered.inclusion).toEqual({ blockNumber: "22", blockHash: hash(22) });
    expect(JSON.stringify(recovered.evidence)).not.toContain('"blockNumber":22');
  });
  it("rejects every truncated event-data prefix before recovery", async () => {
    const input = selected();
    await Promise.all(
      Array.from({ length: 160 }, (_, index) => index).map(async (length) => {
        const log = input.receipt.logs[0];
        if (!log) throw new Error("Missing log");
        await expect(
          recoverEoaSignaturePublication({
            ...input,
            receipt: {
              ...input.receipt,
              logs: [{ ...log, data: log.data.slice(0, 2 + length * 2) }],
            },
          }),
        ).rejects.toThrow();
      }),
    );
  });
  it.each([0, 1, 2, 3])("rejects a mutated indexed field %i", async (index) => {
    const input = selected();
    const log = input.receipt.logs[0];
    if (!log) throw new Error("Missing log");
    const topics = [...log.topics];
    topics[index] = hash(999);
    await expect(
      recoverEoaSignaturePublication({
        ...input,
        receipt: { ...input.receipt, logs: [{ ...log, topics }] },
      }),
    ).rejects.toThrow();
  });
  it("rejects offset, length, padding and trailing-byte aliases", async () => {
    const input = selected();
    const log = input.receipt.logs[0];
    if (!log) throw new Error("Missing log");
    await Promise.all(
      [
        changeWord(log.data, 0, 64),
        changeWord(log.data, 1, 64),
        changeWord(log.data, 1, 66),
        `${log.data}00`,
        `${log.data.slice(0, -2)}01`,
      ].map(async (data) => {
        await expect(
          recoverEoaSignaturePublication({
            ...input,
            receipt: { ...input.receipt, logs: [{ ...log, data }] },
          }),
        ).rejects.toThrow();
      }),
    );
    const topics = [...log.topics];
    topics[1] = `0x01${word(safe).slice(2)}`;
    await expect(
      recoverEoaSignaturePublication({
        ...input,
        receipt: { ...input.receipt, logs: [{ ...log, topics }] },
      }),
    ).rejects.toThrow();
  });
  it("rejects every truncated signature plus high-s/zero-r/zero-s/native/compact alternatives", async () => {
    const invalid = [
      ...Array.from({ length: 65 }, (_, index) => sigA.signature.slice(0, 2 + index * 2)),
      `${sigA.signature.slice(0, 66)}${word((1n << 255n) - 1n)}1b`,
      `0x${word(0)}${sigA.signature.slice(66)}`,
      `${sigA.signature.slice(0, 66)}${word(0)}1b`,
      `${sigA.signature.slice(0, -2)}01`,
      `${sigA.signature.slice(0, -2)}00`,
      `${sigA.signature.slice(0, -2)}1d`,
    ];
    await Promise.all(
      invalid.map(async (signature) => {
        await expect(encodeEoaSignaturePublication(base, { ...sigA, signature })).rejects.toThrow();
      }),
    );
  });
  it("does not accept current-owner claims as proof of a different signer", async () => {
    await expect(
      encodeEoaSignaturePublication(base, { ...sigA, owner: bob.address }),
    ).rejects.toThrow(/claimed owner/);
    await expect(
      encodeEoaSignaturePublication(base, { ...sigA, owner: zeroAddress }),
    ).rejects.toThrow(/nonzero/);
    await expect(
      encodeEoaSignaturePublication({ ...base, safeTxHash: hash(0) }, sigA),
    ).rejects.toThrow();
  });
  it("rejects independently rehashed changes to every signed field and domain", async () => {
    const alternatives: SafeProposal[] = [
      createProposal({ chainId: 1, safe, transaction: base.transaction }),
      createProposal({ chainId: base.chainId, safe: publisher, transaction: base.transaction }),
      ...Object.entries({
        to: publisher,
        value: "8",
        data: "0x010204",
        operation: 1,
        safeTxGas: "1",
        baseGas: "1",
        gasPrice: "1",
        gasToken: safe,
        refundReceiver: safe,
        nonce: "2",
      }).map(([field, value]) =>
        createProposal({
          chainId: base.chainId,
          safe,
          transaction: { ...base.transaction, [field]: value },
        }),
      ),
    ];
    await Promise.all(
      alternatives.map(async (proposal) => {
        expect(proposal.safeTxHash).not.toBe(base.safeTxHash);
        await expect(encodeEoaSignaturePublication(proposal, sigA)).rejects.toThrow(
          /claimed owner/,
        );
      }),
    );
    const input = selected();
    await expect(
      recoverEoaSignaturePublication({ ...input, reference: { ...input.reference, chainId: 1 } }),
    ).rejects.toThrow(/chain/);
  });
  it("clones proposal/signature/receipt boundaries before the first crypto await", async () => {
    const input = selected();
    const pending = recoverEoaSignaturePublication(input);
    input.proposal.transaction.value = "999";
    input.receipt.logs[0]?.topics.splice(0);
    await expect(pending).resolves.toMatchObject({
      owner: alice.address,
      signature: sigA.signature,
    });
  });
});

describe("receipt/source refusal and collection evidence", () => {
  it("roundtrips JSON-safe complete evidence without inventing current authority", async () => {
    const local = rpcFixture();
    const online = await readPublishedEoaSignatures(local.manifest, local.client);
    expect(online.historyStatus).toBe("rpc-consistent");
    expect(online.currentStateStatus).toBe("observed");
    expect(online.inspection.nonceMatches).toBe(true);
    expect(online.publications.map((record) => record.currentOwner)).toEqual([true, true]);
    expect(online.signatures).toEqual(
      [sigA, sigB].sort((a, b) => (BigInt(a.owner) < BigInt(b.owner) ? -1 : 1)),
    );
    const offline = await recoverPublishedEoaSignatures(
      JSON.parse(JSON.stringify(online.evidence)),
    );
    expect(offline.proposal).toEqual(base);
    expect(offline.signatures).toEqual(online.signatures);
    expect(offline.historyStatus).toBe("unverified-offline");
    expect(offline.currentStateStatus).toBe("unverified-offline");
    expect(offline).not.toHaveProperty("inspection");
    expect(offline.publications.every((record) => !("currentOwner" in record))).toBe(true);
    expect(
      local.requests.filter((request) => request.method === "eth_getTransactionReceipt"),
    ).toHaveLength(3);
    expect(local.requests.slice(-3).map((request) => request.params)).toEqual([
      ["0x15", false],
      ["0x16", false],
      ["0x17", false],
    ]);
  });
  it.each(["1.3.0", "1.4.0", "1.4.1", "1.5.0"])(
    "keeps the canonical hash format on Safe %s",
    async (version) => {
      const local = rpcFixture({ version });
      const result = await readPublishedEoaSignatures(local.manifest, local.client);
      expect(result.inspection.version).toBe(version);
      expect(result.proposal.safeTxHash).toBe(base.safeTxHash);
    },
  );
  it("retains removed-owner history without treating a matching nonce as current authority", async () => {
    const local = rpcFixture({ removedOwner: true });
    const result = await readPublishedEoaSignatures(local.manifest, local.client);
    expect(result.inspection.nonceMatches).toBe(true);
    expect(result.publications.map((record) => record.currentOwner)).toEqual([true, false]);
    expect(result.signatures).toContainEqual(sigB);
    await expect(
      validateAndPackSignatures(
        result.proposal,
        result.signatures,
        result.inspection.owners,
        result.inspection.threshold,
      ),
    ).rejects.toThrow(/not a current/);
  });
  it.each([0n, 2n])("retains a stale/future proposal when current nonce is %s", async (nonce) => {
    const local = rpcFixture({ nonce });
    const result = await readPublishedEoaSignatures(local.manifest, local.client);
    expect(result.inspection.nonceMatches).toBe(false);
    expect(result.proposal).toEqual(base);
  });
  it("rejects duplicate references, mixed chains and unknown manifest fields before RPC", async () => {
    const local = rpcFixture();
    const first = local.manifest.approvals[0];
    if (!first) throw new Error("Missing ref");
    await Promise.all(
      [
        { ...local.manifest, approvals: [first, first] },
        { ...local.manifest, extra: true },
        { ...local.manifest, approvals: [{ ...first, chainId: 1 }] },
        { ...local.manifest, approvals: [first, { ...first, publisher: safe }] },
      ].map(async (input) => {
        await expect(readPublishedEoaSignatures(input, local.client)).rejects.toThrow();
      }),
    );
    expect(local.requests).toEqual([]);
  });
  it("refuses duplicate recovered owners rather than silently exporting one vote", async () => {
    const input = fixture();
    const duplicate = source(approvalLog(sigA, 23));
    input.approvals[1] = duplicate;
    input.manifest.approvals[1] = duplicate.reference;
    await expect(recoverPublishedEoaSignatures(offlineInput(input))).rejects.toThrow(
      /Duplicate recovered/,
    );
  });
  it("groups multiple explicit wrapper logs into one receipt without trusting transaction.to", async () => {
    const input = fixture();
    const first = input.approvals[0];
    if (!first) throw new Error("Missing receipt");
    first.receipt.logs.push(approvalLog(sigB, 22, 2));
    input.approvals = [first];
    input.manifest.approvals[1] = { ...first.reference, logIndex: 2 };
    const recovered = await recoverPublishedEoaSignatures(offlineInput(input));
    expect(recovered.signatures).toHaveLength(2);
    expect(recovered.evidence.receipts).toHaveLength(2);
  });
  it("fetches a shared wrapper receipt/header once and rechecks its height after inspection", async () => {
    const local = rpcFixture({ sharedReceipt: true });
    const result = await readPublishedEoaSignatures(local.manifest, local.client);
    expect(result.signatures).toHaveLength(2);
    expect(result.evidence.receipts).toHaveLength(2);
    expect(
      local.requests.filter((request) => request.method === "eth_getTransactionReceipt"),
    ).toHaveLength(2);
    expect(
      local.requests
        .filter((request) => request.method === "eth_getBlockByNumber")
        .map((request) => request.params),
    ).toEqual([
      ["0x15", false],
      ["0x16", false],
      ["0x15", false],
      ["0x16", false],
    ]);
  });
  it("clones a fetched receipt before a later header request can mutate its source object", async () => {
    const local = rpcFixture({
      onRequest(method, params) {
        if (method !== "eth_getBlockByNumber" || JSON.stringify(params) !== '["0x16",false]')
          return;
        const original = local.input.approvals[0]?.receipt.logs[0];
        if (!original) throw new Error("Missing fixture log");
        original.topics.splice(0);
        original.data = "0x";
      },
    });
    const result = await readPublishedEoaSignatures(local.manifest, local.client);
    expect(result.signatures).toContainEqual(sigA);
    expect(result.evidence.receipts[1]?.receipt.logs[0]?.data).toBe(approvalLog(sigA).data);
  });
  it("checks every receipt log, even an unselected one", async () => {
    const input = selected();
    const log = input.receipt.logs[0];
    if (!log) throw new Error("Missing log");
    await Promise.all(
      [
        { ...log, logIndex: 8, transactionHash: hash(999) },
        { ...log, logIndex: 8, blockHash: hash(999) },
        { ...log, logIndex: 8, blockNumber: 999n },
        { ...log },
        { ...log, logIndex: 8, removed: true },
      ].map(async (extra) => {
        await expect(
          recoverEoaSignaturePublication({
            ...input,
            receipt: { ...input.receipt, logs: [log, extra] },
          }),
        ).rejects.toThrow();
      }),
    );
  });
  it("rejects reverted, wrong receipt/header/emitter/index and missing evidence contexts", async () => {
    const input = selected();
    const log = input.receipt.logs[0];
    if (!log) throw new Error("Missing log");
    await Promise.all(
      [
        { receipt: { ...input.receipt, status: "reverted" } },
        { receipt: { ...input.receipt, transactionHash: hash(999) } },
        { block: { ...input.block, number: 999n } },
        { block: { ...input.block, hash: hash(999) } },
        { reference: { ...input.reference, publisher: safe } },
        { reference: { ...input.reference, logIndex: 99 } },
        { receipt: { ...input.receipt, logs: [{ ...log, topics: log.topics.slice(0, 3) }] } },
      ].map(async (change) => {
        await expect(recoverEoaSignaturePublication({ ...input, ...change })).rejects.toThrow();
      }),
    );
    const evidence = offlineInput();
    await expect(
      recoverPublishedEoaSignatures({ ...evidence, receipts: evidence.receipts.slice(1) }),
    ).rejects.toThrow(/missing/i);
    await expect(
      recoverPublishedEoaSignatures({
        ...evidence,
        receipts: [...evidence.receipts, evidence.receipts[0]],
      }),
    ).rejects.toThrow();
    await expect(recoverPublishedEoaSignatures({ ...evidence, inspection: {} })).rejects.toThrow();
  });
  it("fails on wrong chain/oracle and every rechecked publication height", async () => {
    const wrong = rpcFixture({ chainId: 1 });
    await expect(readPublishedEoaSignatures(wrong.manifest, wrong.client)).rejects.toThrow(
      /chain mismatch/,
    );
    expect(wrong.requests).toHaveLength(1);
    await Promise.all(
      [21, 22, 23].map(async (height) => {
        await Promise.all(
          (["reorgHeight", "wrongHeight"] as const).map(async (kind) => {
            const local = rpcFixture({ [kind]: height });
            await expect(readPublishedEoaSignatures(local.manifest, local.client)).rejects.toThrow(
              /block changed/,
            );
          }),
        );
      }),
    );
    const bad = rpcFixture({ contractHash: hash(999) });
    await expect(readPublishedEoaSignatures(bad.manifest, bad.client)).rejects.toThrow(
      /hashes disagree/,
    );
  });
});

describe("bounded publication resources and cancellation", () => {
  it("accepts exactly 32 receipts and 256 distinct selected owners/logs with bounded JSON evidence", async () => {
    const input = fixture();
    const signatures = await Promise.all(
      Array.from({ length: 256 }, async (_, index) => {
        const account = privateKeyToAccount(numberToHex(index + 1, { size: 32 }));
        return { owner: account.address, signature: await account.sign({ hash: base.safeTxHash }) };
      }),
    );
    input.approvals = Array.from({ length: 32 }, (_, index) => {
      const logs = signatures
        .slice(index * 8, index * 8 + 8)
        .map((signature, offset) => approvalLog(signature, 40 + index, offset));
      const first = logs[0];
      if (!first) throw new Error("Missing log");
      const entry = source(first);
      entry.receipt.logs = logs;
      return entry;
    });
    input.manifest.approvals = input.approvals.flatMap((entry) =>
      entry.receipt.logs.map((log) => ({ ...entry.reference, logIndex: log.logIndex })),
    );
    const recovered = await recoverPublishedEoaSignatures(offlineInput(input));
    expect(recovered.signatures).toHaveLength(256);
    expect(recovered.evidence.receipts).toHaveLength(33);
    expect(new Set(recovered.signatures.map((entry) => entry.owner)).size).toBe(256);
    expect(JSON.stringify(recovered.evidence).length).toBeLessThan(MAX_APPROVAL_EVIDENCE_BYTES);
    expect(() =>
      approvalReferencesSchema.parse({
        ...input.manifest,
        approvals: [...input.manifest.approvals, input.manifest.approvals[0]],
      }),
    ).toThrow();
    const firstRef = input.manifest.approvals[0];
    if (!firstRef) throw new Error("Missing ref");
    expect(() =>
      approvalReferencesSchema.parse({
        ...input.manifest,
        approvals: Array.from({ length: 33 }, (_, index) => ({
          ...firstRef,
          transactionHash: hash(index + 100),
          logIndex: index,
        })),
      }),
    ).toThrow(/32 distinct/);
  });
  it("refuses output-sized evidence before any cryptographic recovery", async () => {
    const input = fixture();
    const first = input.approvals[0];
    const log = first?.receipt.logs[0];
    if (!first || !log) throw new Error("Missing log");
    first.receipt.logs.push(
      ...Array.from({ length: 5 }, (_, index) => ({
        ...log,
        logIndex: index + 2,
        data: `0x${"aa".repeat(131000)}`,
      })),
    );
    await expect(recoverPublishedEoaSignatures(offlineInput(input))).rejects.toThrow(
      /evidence exceeds 1 MiB/,
    );
    first.receipt.logs = Array.from({ length: 257 }, (_, logIndex) => ({ ...log, logIndex }));
    await expect(recoverPublishedEoaSignatures(offlineInput(input))).rejects.toThrow(/log count/);
  });
  it("stops each next RPC phase after abort, including fresh Safe inspection and final rechecks", async () => {
    const baseline = rpcFixture();
    await readPublishedEoaSignatures(baseline.manifest, baseline.client);
    // Every request boundary is a cancellation point. The four owner-state reads
    // are started together, but no hash-oracle/final-header work may follow them.
    await Promise.all(
      Array.from({ length: baseline.requests.length }, (_, index) => index + 1).map(
        async (boundary) => {
          const controller = new AbortController();
          const local = rpcFixture({
            onRequest: (_method, _params, count) => {
              if (count === boundary) controller.abort();
            },
          });
          await expect(
            readPublishedEoaSignatures(local.manifest, local.client, { signal: controller.signal }),
          ).rejects.toThrow();
          expect(local.requests).toHaveLength(boundary);
        },
      ),
    );
    const controller = new AbortController();
    controller.abort();
    const local = rpcFixture();
    await expect(
      readPublishedEoaSignatures(local.manifest, local.client, { signal: controller.signal }),
    ).rejects.toThrow();
    expect(local.requests).toHaveLength(0);
  });
  it("checks cancellation between crypto records and never queues a Safe read afterward", async () => {
    const controller = new AbortController();
    const original = ecdsa.recoverCanonicalEoaSigner;
    const spy = vi
      .spyOn(ecdsa, "recoverCanonicalEoaSigner")
      .mockImplementationOnce(async (...args) => {
        const recovered = await original(...args);
        controller.abort();
        return recovered;
      });
    try {
      const local = rpcFixture();
      await expect(
        readPublishedEoaSignatures(local.manifest, local.client, { signal: controller.signal }),
      ).rejects.toThrow();
      expect(spy).toHaveBeenCalledTimes(1);
      expect(
        local.requests.some(
          (request) => request.method === "eth_blockNumber" || request.method === "eth_call",
        ),
      ).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });
  it("lets an actual deadline timer stop the next crypto batch and queued Safe inspection", async () => {
    const controller = new AbortController();
    const local = rpcFixture();
    let yielded = 0;
    const original = ecdsa.recoverCanonicalEoaSigner;
    const spy = vi.spyOn(ecdsa, "recoverCanonicalEoaSigner");
    try {
      await expect(
        readPublishedEoaSignatures(local.manifest, local.client, {
          signal: controller.signal,
          yield: () =>
            new Promise<void>((done) => {
              yielded++;
              setTimeout(() => {
                controller.abort();
                done();
              }, 0);
            }),
        }),
      ).rejects.toThrow();
      expect(yielded).toBe(1);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(
        local.requests.some(
          (request) => request.method === "eth_blockNumber" || request.method === "eth_call",
        ),
      ).toBe(false);
    } finally {
      spy.mockRestore();
    }
    expect(ecdsa.recoverCanonicalEoaSigner).toBe(original);
  });
  it("preflights over-limit arrays before parsing any attacker-selected item", async () => {
    const local = rpcFixture();
    const approvals = Array.from({ length: 257 }, () => ({}));
    Object.defineProperty(approvals, 0, {
      get() {
        throw new Error("ITEM WAS READ");
      },
    });
    await expect(
      readPublishedEoaSignatures({ ...local.manifest, approvals }, local.client),
    ).rejects.not.toThrow(/ITEM WAS READ/);
    expect(local.requests).toHaveLength(0);
    const receipts = Array.from({ length: 34 }, () => ({}));
    Object.defineProperty(receipts, 0, {
      get() {
        throw new Error("ITEM WAS READ");
      },
    });
    await expect(
      recoverPublishedEoaSignatures({ ...offlineInput(), receipts }),
    ).rejects.not.toThrow(/ITEM WAS READ/);
    const selectedInput = selected();
    const topics = Array.from({ length: 5 }, () => "");
    Object.defineProperty(topics, 0, {
      get() {
        throw new Error("ITEM WAS READ");
      },
    });
    const log = selectedInput.receipt.logs[0];
    if (!log) throw new Error("Missing log");
    await expect(
      recoverEoaSignaturePublication({
        ...selectedInput,
        receipt: { ...selectedInput.receipt, logs: [{ ...log, topics }] },
      }),
    ).rejects.not.toThrow(/ITEM WAS READ/);
  });
  it("clones all offline receipt/log evidence before awaiting the first recovery", async () => {
    const input = offlineInput();
    const pending = recoverPublishedEoaSignatures(input);
    input.receipts.splice(0);
    input.references.approvals.splice(0);
    const result = await pending;
    expect(result.signatures).toHaveLength(2);
    expect(result.evidence.receipts).toHaveLength(3);
  });
  it("parses/clones a caller manifest before the first awaited RPC", async () => {
    const local = rpcFixture();
    const expected = structuredClone(local.manifest);
    const pending = readPublishedEoaSignatures(local.manifest, local.client);
    local.manifest.approvals.splice(0);
    local.manifest.proposal.transactionHash = hash(999);
    const recovered = await pending;
    expect(recovered.evidence.references).toEqual(expected);
  });
});
