import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPublicClient,
  custom,
  encodeAbiParameters,
  getAddress,
  isAddress,
  keccak256,
  numberToHex,
  zeroAddress,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createProposal, safeTypedData } from "../src/index.js";
import {
  encodeProposalEnvelope,
  publicationReferenceSchema,
  recoverProposalPublication,
} from "../src/publication.js";
import { recoverPublishedEoaSignatures } from "../src/approval-publication.js";
import {
  publicationHistoryScopeSchema,
  scanPublishedProposals,
} from "../src/publication-history.js";

vi.mock("viem", async (original) => {
  const actual = await original<typeof import("viem")>();
  return {
    ...actual,
    isAddress: vi.fn(actual.isAddress),
    getAddress: vi.fn(actual.getAddress),
  };
});

const safe = "0x1111111111111111111111111111111111111111";
const publisher = "0x2222222222222222222222222222222222222222";
const approvalPublisher = "0x3333333333333333333333333333333333333333";
const checksum = "0x52908400098527886E0F7030069857D2E4169EE7";
const wrongChecksum = "0x52908400098527886e0F7030069857D2E4169EE7";
const oversized = `0x${"a".repeat(1024 * 1024 - 2)}`;
const browserSizedAddress = oversized.slice(0, oversized.length - 8192);
const invalid = [checksum.slice(0, -1), `${checksum}9`, oversized, null, 42];
const hash = (value: number) => numberToHex(value, { size: 32 });
const word = (value: string) => `0x${value.slice(2).toLowerCase().padStart(64, "0")}`;
const proposal = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    to: publisher,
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
const signer = privateKeyToAccount(hash(1));
const signature = await signer.signTypedData(safeTypedData(proposal));
const envelope = encodeProposalEnvelope(proposal);
function log(height: number, address: string, topics: readonly string[], data: string) {
  return {
    address,
    topics,
    data,
    removed: false,
    transactionHash: hash(height + 100),
    blockHash: hash(height),
    blockNumber: String(height),
    logIndex: 0,
  };
}
const proposalLog = log(
  21,
  publisher,
  [
    "0x2454255a73f92589c2565ede85d981dc0639bc34c8918e904740be160c215425",
    word(safe),
    proposal.safeTxHash,
    keccak256(envelope),
  ],
  encodeAbiParameters([{ type: "bytes" }], [envelope]),
);
const approvalLog = log(
  22,
  approvalPublisher,
  [
    "0xc488687db74a2b9996724e36392c92f643108b1930efbb71bce13f22b0a12a30",
    word(safe),
    proposal.safeTxHash,
    word(signer.address),
  ],
  encodeAbiParameters([{ type: "bytes" }], [signature]),
);
function evidence(entry: ReturnType<typeof log>) {
  return {
    reference: {
      chainId: 31337,
      publisher: entry.address,
      transactionHash: entry.transactionHash,
      logIndex: entry.logIndex,
    },
    receipt: {
      status: "success",
      transactionHash: entry.transactionHash,
      blockHash: entry.blockHash,
      blockNumber: entry.blockNumber,
      logs: [entry],
    },
    block: { number: entry.blockNumber, hash: entry.blockHash },
  };
}
function malformedReceipt(address: unknown) {
  const input = evidence(proposalLog);
  const unrelated = { ...proposalLog, address, logIndex: 1, topics: [], data: "0x" };
  return { ...input, receipt: { ...input.receipt, logs: [proposalLog, unrelated] } };
}
const scope = {
  chainId: 31337,
  safe,
  proposalPublisher: publisher,
  approvalPublisher,
  fromBlock: "21",
  toBlock: "22",
};
function expectNoAddressWork(input: unknown) {
  expect(vi.mocked(isAddress).mock.calls.some(([value]) => value === input)).toBe(false);
  expect(vi.mocked(getAddress).mock.calls.some(([value]) => value === input)).toBe(false);
}
beforeEach(() => {
  vi.mocked(isAddress).mockClear();
  vi.mocked(getAddress).mockClear();
});

describe("publication address preflight", () => {
  it.each(invalid)("rejects malformed reference publisher before viem (%#)", (input) => {
    expect(
      publicationReferenceSchema.safeParse({ ...evidence(proposalLog).reference, publisher: input })
        .success,
    ).toBe(false);
    expect(vi.mocked(isAddress).mock.calls.length).toBe(0);
    expect(vi.mocked(getAddress).mock.calls.length).toBe(0);
  });

  it.each(invalid)(
    "rejects every malformed receipt emitter, including unrelated logs (%#)",
    (input) => {
      expect(() => recoverProposalPublication(malformedReceipt(input))).toThrow();
      expectNoAddressWork(input);
    },
  );

  it("refuses a browser-sized combined evidence file before touching its oversized emitter", async () => {
    const original = malformedReceipt(browserSizedAddress);
    const approval = evidence(approvalLog);
    const packet = {
      schemaVersion: "safu.approval-evidence.v1",
      references: { proposal: original.reference, approvals: [approval.reference] },
      receipts: [original, approval].map(({ receipt, block }) => ({ receipt, block })),
    };
    const text = JSON.stringify(packet);
    expect(Buffer.byteLength(text, "utf8")).toBeGreaterThan(1_000_000);
    expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(1_048_576);
    await expect(recoverPublishedEoaSignatures(JSON.parse(text))).rejects.toThrow();
    expectNoAddressWork(browserSizedAddress);
  });

  it("retains strict checksum/nonzero policy and genuine combined recovery", async () => {
    const reference = evidence(proposalLog).reference;
    expect(
      publicationReferenceSchema.parse({ ...reference, publisher: checksum.toLowerCase() })
        .publisher,
    ).toBe(checksum);
    expect(isAddress).toHaveBeenCalledWith(checksum.toLowerCase(), { strict: true });
    expect(getAddress).toHaveBeenCalledWith(checksum.toLowerCase());
    expect(
      publicationReferenceSchema.safeParse({ ...reference, publisher: wrongChecksum }).success,
    ).toBe(false);
    expect(isAddress).toHaveBeenCalledWith(wrongChecksum, { strict: true });
    expect(getAddress).not.toHaveBeenCalledWith(wrongChecksum);
    expect(
      publicationReferenceSchema.safeParse({ ...reference, publisher: zeroAddress }).success,
    ).toBe(false);
    const original = evidence(proposalLog),
      approval = evidence(approvalLog);
    const result = await recoverPublishedEoaSignatures({
      schemaVersion: "safu.approval-evidence.v1",
      references: { proposal: original.reference, approvals: [approval.reference] },
      receipts: [original, approval].map(({ receipt, block }) => ({ receipt, block })),
    });
    expect(result.proposal).toEqual(proposal);
    expect(result.signatures).toEqual([{ owner: signer.address, signature }]);
    expect(result.currentStateStatus).toBe("unverified-offline");
  });
});

describe("publication history address preflight", () => {
  it.each(["safe", "proposalPublisher", "approvalPublisher"] as const)(
    "guards scope %s before viem",
    (field) => {
      for (const input of invalid) {
        expect(publicationHistoryScopeSchema.safeParse({ ...scope, [field]: input }).success).toBe(
          false,
        );
        expectNoAddressWork(input);
      }
      expect(
        publicationHistoryScopeSchema.parse({ ...scope, [field]: checksum.toLowerCase() })[field],
      ).toBe(checksum);
      expect(
        publicationHistoryScopeSchema.safeParse({ ...scope, [field]: wrongChecksum }).success,
      ).toBe(false);
      expect(isAddress).toHaveBeenCalledWith(wrongChecksum, { strict: true });
      expect(getAddress).not.toHaveBeenCalledWith(wrongChecksum);
      expect(
        publicationHistoryScopeSchema.safeParse({ ...scope, [field]: zeroAddress }).success,
      ).toBe(false);
    },
  );

  it.each(invalid)("refuses raw malformed RPC emitters before receipt work (%#)", async (input) => {
    const requests: string[] = [];
    const client = createPublicClient({
      transport: custom(
        {
          request: async ({ method }) => {
            requests.push(method);
            if (method === "eth_chainId") return "0x7a69";
            if (method === "eth_getBlockByNumber")
              return { number: "0x16", hash: hash(22), transactions: [] };
            if (method === "eth_getLogs")
              return [
                {
                  ...proposalLog,
                  address: input,
                  blockNumber: "0x15",
                  transactionIndex: "0x0",
                  logIndex: "0x0",
                },
              ];
            throw new Error("Receipt work must not start for malformed raw logs");
          },
        },
        { retryCount: 0 },
      ),
    });
    await expect(scanPublishedProposals(scope, client)).rejects.toThrow();
    expect(requests).toEqual(["eth_chainId", "eth_getBlockByNumber", "eth_getLogs"]);
    expectNoAddressWork(input);
  });
});
