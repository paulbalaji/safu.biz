import { afterEach, describe, expect, it, vi } from "vitest";
import { createProposal, type SafeTokenSnapshot } from "@safu/core";
import { encodeFunctionData, encodePacked, parseAbi, zeroAddress, type Hex } from "viem";
import { summarizeTransaction } from "../src/transaction-summary.js";

const safe = "0x1111111111111111111111111111111111111111";
const token = "0x2222222222222222222222222222222222222222";
const recipient = "0x3333333333333333333333333333333333333333";
const currency = { nativeCurrencySymbol: "ETH", nativeCurrencyDecimals: 18 };
const erc20 = parseAbi([
  "function transfer(address recipient,uint256 amount)",
  "function approve(address spender,uint256 amount)",
  "function transferFrom(address from,address to,uint256 amount)",
]);
const erc721 = parseAbi([
  "function safeTransferFrom(address from,address to,uint256 tokenId)",
  "function setApprovalForAll(address operator,bool approved)",
]);
const erc1155 = parseAbi([
  "function safeTransferFrom(address from,address to,uint256 id,uint256 amount,bytes data)",
  "function safeBatchTransferFrom(address from,address to,uint256[] ids,uint256[] amounts,bytes data)",
]);
const metadata: SafeTokenSnapshot = {
  chainId: 31337,
  safe,
  token,
  blockNumber: "123",
  blockHash: `0x${"ab".repeat(32)}`,
  balance: "1234567890123456789",
  symbol: "LOCAL",
  decimals: 18,
};
function proposal(data: Hex = "0x", value = "0", operation: 0 | 1 = 0) {
  return createProposal({
    chainId: 31337,
    safe,
    transaction: {
      to: token,
      data,
      value,
      operation,
      nonce: "7",
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
    },
  });
}
function transfer(amount = 1234567890123456789n) {
  return encodeFunctionData({ abi: erc20, functionName: "transfer", args: [recipient, amount] });
}
afterEach(() => vi.unstubAllGlobals());

describe("compact canonical transaction summaries", () => {
  it("shows a token transfer with exact scoped contract-reported units and recipient", () => {
    const input = proposal(transfer());
    const before = JSON.stringify(input);
    const fetcher = vi.fn(() => {
      throw new Error("Unexpected network");
    });
    vi.stubGlobal("fetch", fetcher);
    expect(summarizeTransaction(input, { tokens: [metadata] })).toMatchObject({
      title: "Token transfer",
      amount: "≈1.2345 LOCAL",
      target: token,
      secondary: `To ${recipient}`,
      status: "candidate",
    });
    expect(summarizeTransaction(input, { tokens: [metadata] }).qualifiers).toContain(
      "Calldata interpretation; contract behavior unverified",
    );
    expect(JSON.stringify(input)).toBe(before);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each([0n, 1n, 9007199254740993n, (1n << 256n) - 1n])(
    "preserves exact integer quantity %s when metadata is absent",
    (value) => {
      expect(summarizeTransaction(proposal(transfer(value))).amount).toBe(
        `${value} token base units`,
      );
    },
  );
  it.each<SafeTokenSnapshot[]>([
    [{ ...metadata, chainId: 1 }],
    [{ ...metadata, safe: recipient }],
    [{ ...metadata, token: recipient }],
    [{ ...metadata, decimals: null }],
    [metadata, { ...metadata, decimals: 6 }],
    Array.from({ length: 33 }, () => metadata),
  ])("does not use missing, conflicting, foreign or over-budget metadata", (...tokens) => {
    expect(summarizeTransaction(proposal(transfer()), { tokens }).amount).toBe(
      "1234567890123456789 token base units",
    );
  });
  it("keeps symbols optional without fabricating an asset name", () => {
    expect(
      summarizeTransaction(proposal(transfer()), { tokens: [{ ...metadata, symbol: null }] })
        .amount,
    ).toBe("≈1.2345 tokens");
  });
  it("retains approve and transferFrom fungible/nonfungible ambiguity despite metadata", () => {
    const approve = encodeFunctionData({
      abi: erc20,
      functionName: "approve",
      args: [recipient, 123n],
    });
    const from = encodeFunctionData({
      abi: erc20,
      functionName: "transferFrom",
      args: [safe, recipient, 123n],
    });
    expect(summarizeTransaction(proposal(approve), { tokens: [metadata] })).toMatchObject({
      title: "Approval",
      secondary: `123 units or token ID · ${recipient}`,
    });
    expect(summarizeTransaction(proposal(from), { tokens: [metadata] })).toMatchObject({
      title: "Transfer",
      secondary: `123 units or token ID · To ${recipient}`,
    });
  });
  it.each([true, false])(
    "distinguishes operator permission %s while preserving standard ambiguity",
    (approved) => {
      const data = encodeFunctionData({
        abi: erc721,
        functionName: "setApprovalForAll",
        args: [recipient, approved],
      });
      const result = summarizeTransaction(proposal(data));
      expect(result.title).toBe(approved ? "Enable operator" : "Revoke operator");
      expect(result.qualifiers).toContain("ERC-721 or ERC-1155 interpretation");
    },
  );
  it("shows ERC-721 token IDs and ERC-1155 quantities without decimal assumptions", () => {
    const nft = encodeFunctionData({
      abi: erc721,
      functionName: "safeTransferFrom",
      args: [safe, recipient, 9007199254740993n],
    });
    const multi = encodeFunctionData({
      abi: erc1155,
      functionName: "safeTransferFrom",
      args: [safe, recipient, 7n, 9007199254740993n, "0x"],
    });
    expect(summarizeTransaction(proposal(nft), { tokens: [metadata] })).toMatchObject({
      title: "NFT transfer",
      secondary: `Token #9007199254740993 · To ${recipient}`,
    });
    expect(summarizeTransaction(proposal(multi), { tokens: [metadata] })).toMatchObject({
      title: "NFT transfer",
      secondary: `9007199254740993 units of #7 · To ${recipient}`,
    });
  });
  it("summarizes ERC-1155 batch count without summing heterogeneous token quantities", () => {
    const data = encodeFunctionData({
      abi: erc1155,
      functionName: "safeBatchTransferFrom",
      args: [safe, recipient, [7n, 8n], [9n, 10n], "0x"],
    });
    expect(summarizeTransaction(proposal(data))).toMatchObject({
      title: "NFT batch transfer",
      secondary: `2 token IDs · To ${recipient}`,
    });
    const malformed = encodeFunctionData({
      abi: erc1155,
      functionName: "safeBatchTransferFrom",
      args: [safe, recipient, [7n, 8n], [9n], "0x"],
    });
    expect(summarizeTransaction(proposal(malformed)).title).toBe("Malformed token batch");
  });
  it("preserves native transfer amounts and attached native value on token calls", () => {
    expect(
      summarizeTransaction(proposal("0x", "1000000000000000001"), { nativeCurrency: currency }),
    ).toMatchObject({ title: "Native transfer", amount: "≈1 ETH" });
    const result = summarizeTransaction(proposal(transfer(), "1000000000000000001"), {
      nativeCurrency: currency,
      tokens: [metadata],
    });
    expect(result.amount).toBe("≈1.2345 LOCAL");
    expect(result.qualifiers).toContain("Attached native value: ≈1 ETH");
  });
  it("never describes delegatecall value as a forwarded asset transfer", () => {
    const result = summarizeTransaction(proposal(transfer(), "1000000000000000001", 1), {
      nativeCurrency: currency,
      tokens: [metadata],
    });
    expect(result).toMatchObject({
      title: "Delegatecall",
      amount: "Raw value: ≈1 ETH",
      secondary: "0xa9059cbb",
    });
    expect(result.qualifiers).toContain("Raw value is not forwarded");
  });
  it("counts independently encoded packed batch calls without asserting a verified batcher", () => {
    const packed = encodePacked(
      ["uint8", "address", "uint256", "uint256", "bytes"],
      [0, recipient, 7n, 0n, "0x"],
    );
    const data = encodeFunctionData({
      abi: parseAbi(["function multiSend(bytes transactions)"]),
      functionName: "multiSend",
      args: [packed],
    });
    expect(summarizeTransaction(proposal(data))).toMatchObject({
      title: "Possible batch",
      secondary: "1 decoded call",
    });
    expect(summarizeTransaction(proposal(data, "0", 1))).toMatchObject({
      title: "Delegatecall",
      secondary: "Possible batch · 1 decoded call",
    });
  });
  it("does not invent intent for unknown selectors, malformed known calldata or forged proposals", () => {
    expect(summarizeTransaction(proposal("0xdeadbeef"))).toMatchObject({
      title: "Contract call",
      secondary: "0xdeadbeef",
      status: "raw",
    });
    const incomplete = summarizeTransaction(proposal("0xa9059cbb"));
    expect(incomplete).toMatchObject({
      title: "Contract call",
      secondary: "0xa9059cbb",
      status: "raw",
    });
    expect(incomplete.qualifiers).toContain("Incomplete or malformed calldata");
    expect(
      summarizeTransaction({ ...proposal(transfer()), safeTxHash: `0x${"ff".repeat(32)}` }),
    ).toEqual({ title: "Transaction", qualifiers: ["Invalid proposal"], status: "invalid" });
  });
});
