import { afterEach, describe, expect, it, vi } from "vitest";
import { encodeFunctionData, keccak256, parseAbi, zeroAddress, type Hex } from "viem";
import { createProposal, safeTypedData } from "./index.js";
import { explainTransactionIntents } from "./transaction-intents.js";

const SAFE = "0x1111111111111111111111111111111111111111";
const TARGET = "0x2222222222222222222222222222222222222222";
const OWNER = "0x3333333333333333333333333333333333333333";
const W = (value: bigint | number) => BigInt(value).toString(16).padStart(64, "0");
const AW = (address: string) => address.slice(2).padStart(64, "0");
// Literal selectors and independent ABI word construction, not the production signature table.
const safeCalls = [
  ["0x0d582f13", `${AW(OWNER)}${W(2)}`, "safe_owner_add", "owner", OWNER],
  ["0xf8dc5dd9", `${AW(TARGET)}${AW(OWNER)}${W(2)}`, "safe_owner_remove", "threshold", "2"],
  ["0xe318b52b", `${AW(TARGET)}${AW(OWNER)}${AW(SAFE)}`, "safe_owner_replace", "newOwner", SAFE],
  ["0x694e80c3", W(2), "safe_threshold", "threshold", "2"],
  ["0x610b5925", AW(TARGET), "safe_module_enable", "module", TARGET],
  ["0xe009cfde", `${AW(OWNER)}${AW(TARGET)}`, "safe_module_disable", "module", TARGET],
  ["0xe19a9dd9", AW(TARGET), "safe_guard", "guard", TARGET],
  ["0xf08a0323", AW(TARGET), "safe_fallback", "handler", TARGET],
] as const;
const transfer: Hex = `0xa9059cbb${AW(OWNER)}${W(7)}`;

function proposal(data: Hex = transfer, operation: 0 | 1 = 0, value = "0") {
  return createProposal({
    chainId: 31337,
    safe: SAFE,
    transaction: {
      to: TARGET,
      data,
      operation,
      value,
      nonce: "9",
      safeTxGas: "10",
      baseGas: "11",
      gasPrice: "12",
      gasToken: zeroAddress,
      refundReceiver: OWNER,
    },
  });
}
function entry(data: Hex, operation = 0) {
  return `${operation.toString(16).padStart(2, "0")}${TARGET.slice(2)}${W(0)}${W((data.length - 2) / 2)}${data.slice(2)}`;
}
function batch(packed: string): Hex {
  return `0x8d80ff0a${W(32)}${W(packed.length / 2)}${packed.padEnd(Math.ceil(packed.length / 64) * 64, "0")}`;
}
afterEach(() => vi.unstubAllGlobals());

describe("canonical advisory transaction intents", () => {
  it.each(safeCalls)(
    "recognizes administrative encoding %s without asserting target identity",
    (selector, words, kind, name, value) => {
      const data: Hex = `${selector}${words}`;
      const input = proposal(data);
      const result = explainTransactionIntents(input);
      expect(result).toMatchObject({
        schemaVersion: "safu.transaction-intents.v1",
        chainId: input.chainId,
        safe: input.safe,
        safeTxHash: input.safeTxHash,
        calldataHash: keccak256(data),
        structuralComplete: true,
        unknownCalls: 0,
      });
      expect(result.actions).toHaveLength(1);
      expect(result.actions[0]).toMatchObject({
        kind,
        basis: "calldata_encoding",
        path: [],
        target: TARGET,
        operation: 0,
        data,
        value: "0",
        arguments: expect.arrayContaining([
          { name, type: name === "threshold" ? "uint256" : "address", value },
        ]),
      });
      expect(result.actions[0]?.qualifiers.join(" ")).toContain("target identity is unverified");
      expect(result.advisory).toContain("current authority are unverified");
      expect(result.actions[0]?.issues.some((issue) => issue.code === "unknown_selector")).toBe(
        false,
      );
    },
  );

  it("agrees with a separate ABI encoder and preserves uint256 values above JS precision", () => {
    const amount = (1n << 256n) - 1n;
    const data = encodeFunctionData({
      abi: parseAbi(["function addOwnerWithThreshold(address,uint256)"]),
      functionName: "addOwnerWithThreshold",
      args: [OWNER, amount],
    });
    const result = explainTransactionIntents(proposal(data));
    expect(data).toBe(`0x0d582f13${AW(OWNER)}${W(amount)}`);
    expect(result.actions[0]?.arguments).toContainEqual({
      name: "threshold",
      type: "uint256",
      value: amount.toString(),
    });
  });

  it("keeps native, token and ambiguous approvals exact without inventing decimals or effects", () => {
    const token = explainTransactionIntents(proposal());
    expect(token.actions[0]).toMatchObject({ kind: "token_transfer", data: transfer, value: "0" });
    expect(token.actions[0]?.arguments).toContainEqual({
      name: "amount",
      type: "uint256",
      value: "7",
    });
    const approval = explainTransactionIntents(
      proposal(`0x095ea7b3${AW(OWNER)}${W((1n << 256n) - 1n)}`),
    );
    expect(approval.actions[0]).toMatchObject({
      kind: "token_approval",
      interpretations: [
        { standard: "ERC-20", signature: "approve(address,uint256)" },
        { standard: "ERC-721", signature: "approve(address,uint256)" },
      ],
    });
    expect(approval.actions[0]?.arguments[1]?.name).toBe("amountOrTokenId");
    expect(approval.actions[0]?.qualifiers.join(" ")).toContain(
      "Maximum ERC-20 allowance or ERC-721 token ID",
    );
    const native = explainTransactionIntents(proposal("0x", 0, "9007199254740993"));
    expect(native.actions[0]).toMatchObject({
      kind: "native_transfer",
      value: "9007199254740993",
      arguments: [],
    });
  });

  it.each([true, false])("describes operator approval enabled=%s", (enabled) => {
    const result = explainTransactionIntents(
      proposal(`0xa22cb465${AW(OWNER)}${W(enabled ? 1 : 0)}`),
    );
    expect(result.actions[0]?.kind).toBe("operator_approval");
    expect(result.actions[0]?.arguments[1]?.value).toBe(enabled);
    expect(result.actions[0]?.title).toBe(
      enabled ? "Enable token operator" : "Revoke token operator",
    );
    expect(
      result.actions[0]?.interpretations.map((interpretation) => interpretation.standard),
    ).toEqual(["ERC-721", "ERC-1155"]);
  });

  it("keeps all delegatecall and enclosing wrapper uncertainty attached to ordered nested actions", () => {
    const admin: Hex = `0x694e80c3${W(2)}`;
    const nested = batch(entry(transfer) + entry(batch(entry(admin)), 1));
    const input = proposal(nested, 1, "19");
    const result = explainTransactionIntents(input);
    expect(result.actions.map((action) => [action.path, action.kind])).toEqual([
      [[], "batch"],
      [[0], "token_transfer"],
      [[1], "batch"],
      [[1, 0], "safe_threshold"],
    ]);
    expect(result.actions[0]?.qualifiers.join(" ")).toContain("raw value is not a native transfer");
    expect(result.actions[2]?.qualifiers.join(" ")).toContain(
      "Delegatecall uses the caller's storage",
    );
    expect(result.actions[0]?.title).toMatch(/^Delegatecall:/);
    expect(result.actions[2]?.title).toMatch(/^Delegatecall:/);
    expect(result.actions[3]?.qualifiers.join(" ")).toContain(
      "parent wrapper behavior is unverified",
    );
    expect(result.actions[3]?.qualifiers.join(" ")).toContain("target identity is unverified");
    for (const action of result.actions) expect(action.calldataHash).toBe(keccak256(action.data));
  });

  it.each(safeCalls)(
    "retains malformed or trailing %s bytes without promoting an administrative intent",
    (selector, words) => {
      for (const data of [`${selector}${words.slice(0, -2)}`, `${selector}${words}00`] as const) {
        const result = explainTransactionIntents(proposal(data));
        expect(result.structuralComplete).toBe(false);
        expect(result.unknownCalls).toBe(1);
        expect(result.actions[0]).toMatchObject({
          kind: "contract_call",
          data,
          arguments: [],
          interpretations: [],
        });
        expect(
          result.actions[0]?.issues.some((issue) => issue.code === "malformed_admin_calldata"),
        ).toBe(true);
      }
    },
  );

  it("preserves unknown selectors and valid call bodies without claiming semantic completeness", () => {
    const data: Hex = `0xdeadbeef${W(2)}`;
    const result = explainTransactionIntents(proposal(data));
    expect(result.structuralComplete).toBe(true);
    expect(result.unknownCalls).toBe(1);
    expect(result.actions[0]).toMatchObject({
      kind: "contract_call",
      data,
      arguments: [],
      interpretations: [],
    });
    expect(result.actions[0]?.issues.some((issue) => issue.code === "unknown_selector")).toBe(true);
    expect(
      explainTransactionIntents(proposal(transfer, 1, "9")).actions[0]?.qualifiers.join(" "),
    ).toContain("Delegatecall");
    expect(explainTransactionIntents(proposal(transfer, 1, "9")).actions[0]?.title).toMatch(
      /^Delegatecall:/,
    );
    expect(explainTransactionIntents(proposal("0x", 1, "9")).actions[0]?.kind).toBe(
      "contract_call",
    );
  });

  it("retains malformed token, truncated batch and capped expansion as partial coverage", () => {
    for (const data of [
      `${transfer}00`,
      batch(entry(transfer).slice(0, -2)),
      batch(entry(transfer).repeat(128)),
    ] as const) {
      const result = explainTransactionIntents(proposal(data, 1));
      expect(result.structuralComplete).toBe(false);
      expect(result.actions.length).toBeLessThanOrEqual(128);
      expect(result.actions[0]?.data).toBe(data);
    }
    const limited = explainTransactionIntents(proposal(batch(entry(transfer).repeat(128)), 1));
    expect(limited.actions).toHaveLength(128);
    expect(limited.actions[0]?.issues.some((issue) => issue.code === "node_limit")).toBe(true);
  });

  it("marks depth-capped nested batches partial while preserving original bytes", () => {
    let data: Hex = transfer;
    for (let index = 0; index < 6; index++) data = batch(entry(data, 1));
    const result = explainTransactionIntents(proposal(data, 1));
    expect(result.structuralComplete).toBe(false);
    expect(result.actions.map((action) => action.path.length)).toEqual([0, 1, 2, 3, 4]);
    expect(result.actions.at(-1)?.issues.some((issue) => issue.code === "depth_limit")).toBe(true);
    expect(result.actions[0]?.data).toBe(data);
  });

  it("preserves raw bytes when the shared nested-byte budget is exhausted", () => {
    let data: Hex = `0xdeadbeef${"aa".repeat(88 * 1024)}`;
    for (let index = 0; index < 3; index++) data = batch(entry(data, 1));
    const result = explainTransactionIntents(proposal(data, 1));
    expect(result.structuralComplete).toBe(false);
    expect(result.actions.length).toBeLessThanOrEqual(4);
    expect(
      result.actions.some((intent) => intent.issues.some((issue) => issue.code === "byte_limit")),
    ).toBe(true);
    expect(result.actions[0]?.data).toBe(data);
  });

  it("does not call an oversized ERC-1155 array a recognized transfer", () => {
    const data = encodeFunctionData({
      abi: parseAbi(["function safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)"]),
      functionName: "safeBatchTransferFrom",
      args: [
        SAFE,
        OWNER,
        Array.from({ length: 65 }, (_, index) => BigInt(index)),
        Array.from({ length: 65 }, () => 1n),
        "0x",
      ],
    });
    const result = explainTransactionIntents(proposal(data));
    expect(result.structuralComplete).toBe(false);
    expect(result.actions[0]).toMatchObject({ kind: "contract_call", data, arguments: [] });
    expect(result.actions[0]?.issues.some((issue) => issue.code === "array_limit")).toBe(true);
  });

  it("refuses forged hash, malformed envelope and supplied interpretations", () => {
    const input = proposal();
    for (const changed of [
      { ...input, safeTxHash: `0x${"ff".repeat(32)}` },
      { ...input, chainId: input.chainId + 1 },
      { ...input, transaction: { ...input.transaction, data: "0x1" } },
      { ...input, transaction: { ...input.transaction, data: "0xdeadbeef" } },
      { ...input, actions: [{ kind: "native_transfer", title: "Guaranteed safe" }] },
    ])
      expect(() => explainTransactionIntents(changed)).toThrow();
  });

  it("is deterministic, offline and does not change the canonical signing payload", () => {
    const input = proposal();
    const original = JSON.stringify(input);
    const typedData = safeTypedData(input);
    const fetcher = vi.fn(() => {
      throw new Error("Unexpected network request");
    });
    vi.stubGlobal("fetch", fetcher);
    const first = explainTransactionIntents(input);
    expect(explainTransactionIntents(input)).toEqual(first);
    expect(JSON.parse(JSON.stringify(first))).toEqual(first);
    expect(JSON.stringify(input)).toBe(original);
    expect(safeTypedData(input)).toEqual(typedData);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
