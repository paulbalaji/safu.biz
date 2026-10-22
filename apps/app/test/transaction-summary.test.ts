import { afterEach, describe, expect, it, vi } from "vitest";
import {
  analyzeTransaction,
  createProposal,
  createSafeCancellationProposal,
  type SafeTokenSnapshot,
} from "@safu/core";
import {
  encodeFunctionData,
  encodePacked,
  getAddress,
  numberToHex,
  parseAbi,
  parseUnits,
  zeroAddress,
  type Hex,
} from "viem";
import {
  observedTokenTransferAmount,
  summarizeTransaction,
  summarizeTransactionAnalysis,
} from "../src/transaction-summary.js";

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

describe("exact observed token transfer quantities", () => {
  it("retains fractional digits in Review and details while compact summaries stay short", () => {
    const analysis = analyzeTransaction(proposal(transfer(1500001n)));
    const tokens = [{ ...metadata, decimals: 6, symbol: "UNIT" }];
    const before = JSON.stringify({ analysis, tokens });
    const fetcher = vi.fn(() => {
      throw new Error("Display must not read metadata or inspect a Safe");
    });
    vi.stubGlobal("fetch", fetcher);
    expect(observedTokenTransferAmount(analysis, tokens)).toBe("1.500001 UNIT");
    expect(summarizeTransactionAnalysis(analysis, { tokens }).amount).toBe("1.5 UNIT");
    expect(
      observedTokenTransferAmount(analyzeTransaction(proposal(transfer(2238455812345n))), tokens),
    ).toBe("2,238,455.812345 UNIT");
    expect(JSON.stringify({ analysis, tokens })).toBe(before);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("roundtrips exact uint256 quantities at every supported decimal count", () => {
    // Deterministic boundary sweep, with a parsing inverse rather than a second formatter.
    const quantities = [0n, 1n, 9n, 10n, 999n, 1500001n, 9007199254740993n, (1n << 256n) - 1n];
    for (let decimals = 0; decimals <= 36; decimals += 1) {
      for (const quantity of quantities) {
        const analysis = analyzeTransaction(proposal(transfer(quantity)));
        const displayed = observedTokenTransferAmount(analysis, [{ ...metadata, decimals }]);
        expect(displayed).toBeDefined();
        const numeric = displayed?.split(" ")[0] ?? "missing amount";
        expect(numeric).toMatch(/^\d{1,3}(?:,\d{3})*(?:\.\d+)?$/u);
        expect(parseUnits(numeric.replaceAll(",", ""), decimals)).toBe(quantity);
      }
    }
  });

  it.each<SafeTokenSnapshot[]>([
    [],
    [{ ...metadata, chainId: 1 }],
    [{ ...metadata, safe: recipient }],
    [{ ...metadata, token: recipient }],
    [{ ...metadata, decimals: null }],
    [{ ...metadata, decimals: -1 }],
    [{ ...metadata, decimals: 37 }],
    [{ ...metadata, decimals: 1.5 }],
    [{ ...metadata, symbol: "bad\u202esymbol" }],
    [{ ...metadata, blockHash: "0x00" }],
    [metadata, { ...metadata, decimals: 6 }],
    [metadata, { ...metadata, symbol: "OTHER" }],
    Array.from({ length: 33 }, () => metadata),
  ])("refuses missing, invalid, foreign, conflicting or over-budget metadata", (...tokens) => {
    expect(
      observedTokenTransferAmount(analyzeTransaction(proposal(transfer())), tokens),
    ).toBeUndefined();
  });

  it("uses unnamed tokens only with scoped decimals and preserves attached native value", () => {
    const analysis = analyzeTransaction(proposal(transfer(1500001n), "1000000000000000001"));
    const tokens = [{ ...metadata, decimals: 6, symbol: null }];
    expect(observedTokenTransferAmount(analysis, tokens)).toBe("1.500001 tokens");
    expect(analysis.proposal.transaction.value).toBe("1000000000000000001");
    expect(
      summarizeTransactionAnalysis(analysis, { tokens, nativeCurrency: currency }).qualifiers,
    ).toContain("Attached native value: 1 ETH");
  });

  it("refuses delegatecalls, incomplete calldata, ambiguous candidates and other token actions", () => {
    const delegated = analyzeTransaction(proposal(transfer(), "1", 1));
    const malformed = analyzeTransaction(proposal("0xa9059cbb"));
    const transferAnalysis = analyzeTransaction(proposal(transfer()));
    const ambiguous = {
      ...transferAnalysis,
      explanation: {
        ...transferAnalysis.explanation,
        root: {
          ...transferAnalysis.explanation.root,
          candidates: [
            ...transferAnalysis.explanation.root.candidates,
            ...transferAnalysis.explanation.root.candidates,
          ],
        },
      },
    };
    const approve = analyzeTransaction(
      proposal(
        encodeFunctionData({
          abi: erc20,
          functionName: "approve",
          args: [recipient, 123n],
        }),
      ),
    );
    const from = analyzeTransaction(
      proposal(
        encodeFunctionData({
          abi: erc20,
          functionName: "transferFrom",
          args: [safe, recipient, 123n],
        }),
      ),
    );
    for (const analysis of [delegated, malformed, ambiguous, approve, from])
      expect(observedTokenTransferAmount(analysis, [metadata])).toBeUndefined();
  });
});

describe("compact canonical transaction summaries", () => {
  it("keeps retained summaries bound to canonical analysis after caller input changes", () => {
    const input = proposal(transfer());
    const analysis = analyzeTransaction(input);
    input.transaction.data = "0x";
    expect(summarizeTransactionAnalysis(analysis, { tokens: [metadata] })).toMatchObject({
      title: "Token transfer",
      amount: "1.2345 LOCAL",
      target: token,
      secondary: `To ${recipient}`,
      status: "candidate",
    });
    expect(summarizeTransaction(input).status).toBe("invalid");
  });
  it("recognizes only the exact canonical zero-value Safe nonce replacement", () => {
    const cancellation = createSafeCancellationProposal(proposal());
    expect(summarizeTransaction(cancellation)).toMatchObject({
      title: "On-chain rejection",
      secondary: "Replaces proposals at #7",
      qualifiers: ["Only one proposal at this nonce can execute"],
    });
    const nearMisses = [
      { to: recipient },
      { value: "1" },
      { data: "0x00" as Hex },
      { operation: 1 as const },
      { safeTxGas: "1" },
      { baseGas: "1" },
      { gasPrice: "1" },
      { gasToken: token },
      { refundReceiver: recipient },
    ];
    for (const changed of nearMisses) {
      const nearMiss = createProposal({
        chainId: cancellation.chainId,
        safe: cancellation.safe,
        transaction: { ...cancellation.transaction, ...changed },
      });
      expect(summarizeTransaction(nearMiss).title).not.toBe("On-chain rejection");
    }
    expect(
      summarizeTransaction({ ...cancellation, safeTxHash: numberToHex(1, { size: 32 }) }).title,
    ).not.toBe("On-chain rejection");
  });
  it("shows a token transfer with exact scoped contract-reported units and recipient", () => {
    const input = proposal(transfer());
    const before = JSON.stringify(input);
    const fetcher = vi.fn(() => {
      throw new Error("Unexpected network");
    });
    vi.stubGlobal("fetch", fetcher);
    expect(summarizeTransaction(input, { tokens: [metadata] })).toMatchObject({
      title: "Token transfer",
      amount: "1.2345 LOCAL",
      assetIdentity: { kind: "token", chainId: 31337, token },
      target: token,
      secondary: `To ${recipient}`,
      counterparty: { address: recipient, role: "recipient", basis: "calldata" },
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
    expect(summarizeTransaction(proposal(transfer()), { tokens })).toMatchObject({
      amount: "1234567890123456789 token base units",
      assetIdentity: { kind: "token", chainId: 31337, token },
    });
  });
  it("keeps symbols optional without fabricating an asset name", () => {
    expect(
      summarizeTransaction(proposal(transfer()), { tokens: [{ ...metadata, symbol: null }] })
        .amount,
    ).toBe("1.2345 tokens");
  });
  it("binds token identity to the canonical target instead of a spoofed symbol", () => {
    expect(
      summarizeTransaction(proposal(transfer()), {
        tokens: [{ ...metadata, symbol: "HYPER" }],
      }).assetIdentity,
    ).toEqual({ kind: "token", chainId: 31337, token });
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
      counterparty: { address: recipient, role: "approval", basis: "calldata" },
    });
    expect(summarizeTransaction(proposal(from), { tokens: [metadata] })).toMatchObject({
      title: "Transfer",
      secondary: `123 units or token ID · To ${recipient}`,
      counterparty: { address: recipient, role: "recipient", basis: "calldata" },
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
      expect(result.counterparty).toEqual({
        address: recipient,
        role: "operator",
        basis: "calldata",
      });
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
      counterparty: { address: recipient, role: "recipient", basis: "calldata" },
    });
    expect(summarizeTransaction(proposal(multi), { tokens: [metadata] })).toMatchObject({
      title: "NFT transfer",
      secondary: `9007199254740993 units of #7 · To ${recipient}`,
      counterparty: { address: recipient, role: "recipient", basis: "calldata" },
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
      counterparty: { address: recipient, role: "recipient", basis: "calldata" },
    });
    const malformed = encodeFunctionData({
      abi: erc1155,
      functionName: "safeBatchTransferFrom",
      args: [safe, recipient, [7n, 8n], [9n], "0x"],
    });
    expect(summarizeTransaction(proposal(malformed)).title).toBe("Malformed token batch");
    expect(summarizeTransaction(proposal(malformed)).counterparty).toEqual({
      address: token,
      role: "target",
      basis: "transaction",
    });
  });
  it("preserves native transfer amounts and attached native value on token calls", () => {
    expect(
      summarizeTransaction(proposal("0x", "1000000000000000001"), { nativeCurrency: currency }),
    ).toMatchObject({
      title: "Native transfer",
      amount: "1 ETH",
      assetIdentity: { kind: "native", chainId: 31337 },
      counterparty: { address: token, role: "recipient", basis: "transaction" },
    });
    expect(summarizeTransaction(proposal()).counterparty).toEqual({
      address: token,
      role: "target",
      basis: "transaction",
    });
    const result = summarizeTransaction(proposal(transfer(), "1000000000000000001"), {
      nativeCurrency: currency,
      tokens: [metadata],
    });
    expect(result.amount).toBe("1.2345 LOCAL");
    expect(result.qualifiers).toContain("Attached native value: 1 ETH");
  });
  it("never describes delegatecall value as a forwarded asset transfer", () => {
    const result = summarizeTransaction(proposal(transfer(), "1000000000000000001", 1), {
      nativeCurrency: currency,
      tokens: [metadata],
    });
    expect(result).toMatchObject({
      title: "Delegatecall",
      amount: "Raw value: 1 ETH",
      secondary: "0xa9059cbb",
      counterparty: { address: token, role: "target", basis: "delegatecall" },
    });
    expect(result.qualifiers).toContain("Raw value is not forwarded");
    expect(result.assetIdentity).toBeUndefined();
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
      counterparty: { address: token, role: "target", basis: "transaction" },
    });
    expect(summarizeTransaction(proposal(data, "0", 1))).toMatchObject({
      title: "Delegatecall",
      secondary: "Possible batch · 1 decoded call",
      counterparty: { address: token, role: "target", basis: "delegatecall" },
    });
  });
  it("does not invent intent for unknown selectors, malformed known calldata or forged proposals", () => {
    expect(summarizeTransaction(proposal("0xdeadbeef"))).toMatchObject({
      title: "Contract call",
      secondary: "0xdeadbeef",
      status: "raw",
      counterparty: { address: token, role: "target", basis: "transaction" },
    });
    const incomplete = summarizeTransaction(proposal("0xa9059cbb"));
    expect(incomplete).toMatchObject({
      title: "Contract call",
      secondary: "0xa9059cbb",
      status: "raw",
      counterparty: { address: token, role: "target", basis: "transaction" },
    });
    expect(incomplete.qualifiers).toContain("Incomplete or malformed calldata");
    expect(incomplete.assetIdentity).toBeUndefined();
    expect(
      summarizeTransaction({ ...proposal(transfer()), safeTxHash: `0x${"ff".repeat(32)}` }),
    ).toEqual({ title: "Transaction", qualifiers: ["Invalid proposal"], status: "invalid" });
  });
  it("keeps administrative payload addresses out of the single root context", () => {
    const data = encodeFunctionData({
      abi: parseAbi(["function transferOwnership(address newOwner)"]),
      functionName: "transferOwnership",
      args: [recipient],
    });
    expect(summarizeTransaction(proposal(data))).toMatchObject({
      counterparty: { address: token, role: "target", basis: "transaction" },
      status: "candidate",
    });
  });
  it.each([
    {
      name: "addOwnerWithThreshold",
      data: encodeFunctionData({
        abi: parseAbi(["function addOwnerWithThreshold(address owner,uint256 threshold)"]),
        functionName: "addOwnerWithThreshold",
        args: [recipient, 2n],
      }),
      title: "Add Safe owner",
      secondary: `Owner: ${recipient} · Threshold: 2`,
      compact: "Owner: 0x3333…3333 · Threshold: 2",
      fields: [
        { label: "Owner", address: recipient },
        { label: "Threshold", value: "2" },
      ],
    },
    {
      name: "removeOwner",
      data: encodeFunctionData({
        abi: parseAbi(["function removeOwner(address prevOwner,address owner,uint256 threshold)"]),
        functionName: "removeOwner",
        args: [token, recipient, 1n],
      }),
      title: "Remove Safe owner",
      secondary: `Owner: ${recipient} · Threshold: 1`,
      compact: "Owner: 0x3333…3333 · Threshold: 1",
      fields: [
        { label: "Owner", address: recipient },
        { label: "Threshold", value: "1" },
      ],
    },
    {
      name: "swapOwner",
      data: encodeFunctionData({
        abi: parseAbi(["function swapOwner(address prevOwner,address oldOwner,address newOwner)"]),
        functionName: "swapOwner",
        args: [token, safe, recipient],
      }),
      title: "Replace Safe owner",
      secondary: `Owner to replace: ${safe} · New owner: ${recipient}`,
      compact: "Owner to replace: 0x1111…1111 · New owner: 0x3333…3333",
      fields: [
        { label: "Owner to replace", address: safe },
        { label: "New owner", address: recipient },
      ],
    },
    {
      name: "disableModule",
      data: encodeFunctionData({
        abi: parseAbi(["function disableModule(address prevModule,address module)"]),
        functionName: "disableModule",
        args: [token, recipient],
      }),
      title: "Disable Safe module",
      secondary: `Module: ${recipient}`,
      compact: "Module: 0x3333…3333",
      fields: [{ label: "Module", address: recipient }],
    },
  ])(
    "summarizes $name from canonical semantic arguments without changing evidence",
    ({ data, name, title, secondary, compact, fields }) => {
      const input = proposal(data, "1");
      const analysis = analyzeTransaction(input);
      const before = JSON.stringify(analysis);
      const result = summarizeTransactionAnalysis(analysis);
      expect(result).toMatchObject({
        title,
        secondary,
        secondaryCompact: compact,
        secondaryFields: fields,
        status: "candidate",
        amount: "1 native base units",
        target: token,
        counterparty: { address: token, role: "target", basis: "transaction" },
      });
      expect(result.qualifiers).toContain("Attached native value");
      expect(result.qualifiers).toEqual(
        expect.arrayContaining([...(analysis.intents.actions[0]?.qualifiers ?? [])]),
      );
      expect(result.secondary).not.toMatch(/prevOwner|prevModule/u);
      expect(JSON.stringify(analysis)).toBe(before);
      expect(analysis.proposal.transaction.data).toBe(data);
      if (name === "removeOwner" || name === "swapOwner") {
        expect(analysis.intents.actions[0]?.arguments).toContainEqual({
          name: "prevOwner",
          type: "address",
          value: token,
        });
      }
      if (name === "disableModule") {
        expect(analysis.intents.actions[0]?.arguments).toContainEqual({
          name: "prevModule",
          type: "address",
          value: token,
        });
      }
      const delegated = summarizeTransaction(proposal(data, "1", 1));
      expect(delegated.title).toBe("Delegatecall");
      expect(delegated.secondaryCompact).toBeUndefined();
      expect(delegated.secondaryFields).toBeUndefined();
      expect(delegated.qualifiers).toContain("Runs target code in the Safe's context");
    },
  );

  it("preserves maximum threshold, checksum addresses and generic malformed fallbacks without reads", () => {
    const fetcher = vi.fn(() => {
      throw new Error("Summary must not fetch");
    });
    vi.stubGlobal("fetch", fetcher);
    const owner = getAddress("0x52908400098527886e0f7030069857d2e4169ee7");
    const threshold = (1n << 256n) - 1n;
    const data = encodeFunctionData({
      abi: parseAbi(["function addOwnerWithThreshold(address,uint256)"]),
      functionName: "addOwnerWithThreshold",
      args: [owner, threshold],
    });
    expect(summarizeTransaction(proposal(data))).toMatchObject({
      secondary: `Owner: ${owner} · Threshold: ${threshold}`,
      secondaryCompact: `Owner: 0x5290…9EE7 · Threshold: ${threshold}`,
    });
    const malformed = summarizeTransaction(proposal(data.slice(0, -2) as Hex));
    expect(malformed.title).toBe("Contract call");
    expect(malformed.secondaryCompact).toBeUndefined();
    const generic = summarizeTransaction(
      proposal(
        encodeFunctionData({
          abi: parseAbi(["function changeThreshold(uint256)"]),
          functionName: "changeThreshold",
          args: [2n],
        }),
      ),
    );
    expect(generic.secondary).toBe("threshold: 2");
    expect(generic.secondaryCompact).toBeUndefined();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("recovers independently ABI-encoded addresses across the address domain without changing proposals", () => {
    const mask = (1n << 160n) - 1n;
    let seed = 0x52908400098527886e0f7030069857d2e4169ee7n;
    const addresses = [
      zeroAddress,
      getAddress(numberToHex(mask, { size: 20 })),
      getAddress(numberToHex(seed, { size: 20 })),
    ];
    for (let n = 0; n < 64; n += 1) {
      seed = (seed * 6364136223846793005n + 1442695040888963407n) & mask;
      addresses.push(getAddress(numberToHex(seed, { size: 20 })));
    }
    for (const address of addresses) {
      const cases = [
        {
          data: encodeFunctionData({ abi: erc20, functionName: "transfer", args: [address, mask] }),
          role: "recipient",
        },
        {
          data: encodeFunctionData({ abi: erc20, functionName: "approve", args: [address, 0n] }),
          role: "approval",
        },
        {
          data: encodeFunctionData({
            abi: erc721,
            functionName: "setApprovalForAll",
            args: [address, false],
          }),
          role: "operator",
        },
      ];
      for (const entry of cases) {
        const input = proposal(entry.data);
        const before = JSON.stringify(input);
        expect(summarizeTransaction(input).counterparty).toEqual({
          address,
          role: entry.role,
          basis: "calldata",
        });
        expect(
          summarizeTransaction({
            ...input,
            transaction: {
              ...input.transaction,
              data: `0x${input.transaction.data.slice(2).toUpperCase()}`,
            },
          }).counterparty,
        ).toEqual({ address, role: entry.role, basis: "calldata" });
        expect(JSON.stringify(input)).toBe(before);
      }
    }
  });
});

describe("counterparty quantity summaries", () => {
  it("keeps the exact maximum approval and standard ambiguity in both summary forms", () => {
    const maximum = (1n << 256n) - 1n;
    const data = encodeFunctionData({
      abi: erc20,
      functionName: "approve",
      args: [recipient, maximum],
    });
    const input = proposal(data);
    const before = JSON.stringify(input);
    const result = summarizeTransaction(input);
    expect(result.secondary).toBe(`${maximum} units or token ID · ${recipient}`);
    expect(result.secondaryCompact).toBe(`${maximum} units or token ID`);
    expect(result.qualifiers).toContain("ERC-20 allowance or ERC-721 token approval");
    expect(result.secondaryCompact).not.toContain(recipient);
    expect(result.secondaryCompact).not.toContain("Unlimited");
    expect(JSON.stringify(input)).toBe(before);
  });
  it("preserves NFT IDs and heterogeneous batch counts without rounding or summing", () => {
    const tokenId = 9007199254740993n;
    const single = summarizeTransaction(
      proposal(
        encodeFunctionData({
          abi: erc721,
          functionName: "safeTransferFrom",
          args: [safe, recipient, tokenId],
        }),
      ),
    );
    expect(single.secondaryCompact).toBe(`Token #${tokenId}`);
    expect(single.secondary).toBe(`Token #${tokenId} · To ${recipient}`);
    const multiple = summarizeTransaction(
      proposal(
        encodeFunctionData({
          abi: erc1155,
          functionName: "safeTransferFrom",
          args: [safe, recipient, tokenId, 11n, "0x"],
        }),
      ),
    );
    expect(multiple.secondaryCompact).toBe(`11 units of #${tokenId}`);
    const batch = summarizeTransaction(
      proposal(
        encodeFunctionData({
          abi: erc1155,
          functionName: "safeBatchTransferFrom",
          args: [safe, recipient, [tokenId, 7n], [11n, 9007199254740993n], "0x"],
        }),
      ),
    );
    expect(batch.secondaryCompact).toBe("2 token IDs");
    expect(batch.secondary).toBe(`2 token IDs · To ${recipient}`);
  });
});
