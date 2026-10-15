import { describe, expect, it, vi } from "vitest";
import { encodeFunctionData, keccak256, parseAbi, type Hex } from "viem";
import {
  createProposal,
  decodeProposal,
  DECODING_LIMITS,
  safeTypedData,
  type CallExplanation,
} from "./index.js";

const A = "0x1111111111111111111111111111111111111111";
const B = "0x2222222222222222222222222222222222222222";
const ZERO = "0x0000000000000000000000000000000000000000";
const MAX = (1n << 256n) - 1n;
const W = (value: bigint | number) => BigInt(value).toString(16).padStart(64, "0");
const WA = `000000000000000000000000${A.slice(2)}`;
const WB = `000000000000000000000000${B.slice(2)}`;
const pad = (hex: string) => hex.padEnd(Math.ceil(hex.length / 64) * 64, "0");
const transfer: Hex = `0xa9059cbb${WA}${W(7)}`;

function proposal(data: Hex = "0x", operation: 0 | 1 = 0, value = "0") {
  return createProposal({
    chainId: 31337,
    safe: A,
    transaction: {
      to: B,
      value,
      data,
      operation,
      nonce: "8",
      safeTxGas: "9",
      baseGas: "10",
      gasPrice: "11",
      gasToken: ZERO,
      refundReceiver: A,
    },
  });
}
// Independent word/packed format construction, not production parser helpers.
// Safe's pinned upstream layout is operation(1), target(20), value(32), length(32), data.
function entry(operation: number, to = A, value = 0n, data: Hex = "0x") {
  return `${operation.toString(16).padStart(2, "0")}${to.slice(2)}${W(value)}${W((data.length - 2) / 2)}${data.slice(2)}`;
}
function batch(packed: string): Hex {
  return `0x8d80ff0a${W(32)}${W(packed.length / 2)}${pad(packed)}`;
}
function call(data: Hex, operation: 0 | 1 = 0) {
  return decodeProposal(proposal(data, operation)).root;
}
const codes = (node: CallExplanation) => node.issues.map((issue) => issue.code);
function nodes(node: CallExplanation): CallExplanation[] {
  return [node, ...(node.children ?? []).flatMap(nodes)];
}
function freeze<T>(input: T): T {
  if (input !== null && typeof input === "object") {
    for (const child of Object.values(input)) freeze(child);
    Object.freeze(input);
  }
  return input;
}

describe("pure canonical transaction explanations", () => {
  it("binds all signed fields, exact data/hash and deterministic JSON without modifying signing input", () => {
    const input = freeze(proposal(transfer, 0, MAX.toString()));
    const original = JSON.stringify(input);
    const typed = safeTypedData(input);
    const fetcher = vi.fn(() => {
      throw new Error("Unexpected network request");
    });
    vi.stubGlobal("fetch", fetcher);
    try {
      const result = decodeProposal(input);
      expect(result).toMatchObject({
        schemaVersion: "safu.explanation.v1",
        decoderVersion: "1",
        chainId: input.chainId,
        safe: input.safe,
        safeTxHash: input.safeTxHash,
        calldataHash: keccak256(transfer),
        transaction: input.transaction,
      });
      expect(result.root).toMatchObject({
        path: [],
        operation: 0,
        to: B,
        value: MAX.toString(),
        data: transfer,
      });
      expect(JSON.parse(JSON.stringify(result))).toEqual(result);
      expect(JSON.stringify(decodeProposal(input))).toBe(JSON.stringify(result));
      expect(JSON.stringify(input)).toBe(original);
      expect(safeTypedData(input)).toEqual(typed);
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("rejects forged or malformed canonical proposals instead of explaining them", () => {
    const input = proposal();
    expect(() => decodeProposal({ ...input, safeTxHash: `0x${"ff".repeat(32)}` })).toThrow();
    for (const data of ["0x1", "0xzz", `0x${"aa".repeat(128 * 1024 + 1)}`])
      expect(() =>
        decodeProposal({ ...input, transaction: { ...input.transaction, data } }),
      ).toThrow();
    expect(() => decodeProposal({ ...input, explanation: "trusted" })).toThrow();
  });
  it.each(["0", "1", "9007199254740993", MAX.toString()])(
    "keeps native value %s in raw units",
    (value) => {
      const root = decodeProposal(proposal("0x", 0, value)).root;
      expect(root).toMatchObject({
        status: "raw",
        value,
        data: "0x",
        selector: null,
        candidates: [],
        issues: [],
      });
    },
  );
  it.each(["0xaa", "0xaabb", "0xaabbcc", "0xdeadbeef", "0xdeadbeefff"] as const)(
    "keeps unknown %s usable",
    (data) => {
      const root = call(data);
      expect(root.data).toBe(data);
      expect(root.status).toBe("raw");
      expect(root.candidates).toEqual([]);
      expect(codes(root)).toContain("unknown_selector");
    },
  );
  it("keeps delegatecall context and raw nonzero value visible", () => {
    const root = decodeProposal(proposal(transfer, 1, "91")).root;
    expect(root).toMatchObject({ operation: 1, value: "91", data: transfer });
    expect(codes(root)).toContain("delegatecall_context");
    expect(root.candidates[0]?.kind).toBe("standard_candidate");
  });
});

describe("public token shapes are candidates, preserving shared selectors", () => {
  it.each([0n, 7n, MAX])("preserves ERC20/ERC721 approve ambiguity for %s", (amount) => {
    const root = call(`0x095ea7b3${WA}${W(amount)}`);
    expect(root.candidates.map((candidate) => candidate.standard)).toEqual(["ERC-20", "ERC-721"]);
    expect(root.candidates.map((candidate) => candidate.signature)).toEqual([
      "approve(address,uint256)",
      "approve(address,uint256)",
    ]);
    expect(root.candidates.map((candidate) => candidate.arguments[1])).toEqual([
      { name: "amount", type: "uint256", value: amount.toString() },
      { name: "tokenId", type: "uint256", value: amount.toString() },
    ]);
    expect(codes(root)).toContain("unverified_candidates");
  });
  it("preserves ERC20/ERC721 transferFrom ambiguity and full raw fields", () => {
    const root = call(`0x23b872dd${WA}${WB}${W(7)}`);
    expect(root.candidates.map((candidate) => candidate.standard)).toEqual(["ERC-20", "ERC-721"]);
    expect(root.candidates[0]?.arguments.map((argument) => argument.value)).toEqual([A, B, "7"]);
  });
  it.each([false, true])("preserves ERC721/ERC1155 operator approval %s", (approved) => {
    const root = call(`0xa22cb465${WA}${W(approved ? 1 : 0)}`);
    expect(root.candidates.map((candidate) => candidate.standard)).toEqual(["ERC-721", "ERC-1155"]);
    expect(root.candidates[0]?.arguments[1]?.value).toBe(approved);
  });
  const dynamicVectors: [Hex, string, string, (string | string[])[]][] = [
    [
      `0x42842e0e${WA}${WB}${W(7)}`,
      "ERC-721",
      "safeTransferFrom(address,address,uint256)",
      [A, B, "7"],
    ],
    [
      `0xb88d4fde${WA}${WB}${W(7)}${W(128)}${W(2)}${pad("beef")}`,
      "ERC-721",
      "safeTransferFrom(address,address,uint256,bytes)",
      [A, B, "7", "0xbeef"],
    ],
    [
      `0xf242432a${WA}${WB}${W(7)}${W(3)}${W(160)}${W(2)}${pad("beef")}`,
      "ERC-1155",
      "safeTransferFrom(address,address,uint256,uint256,bytes)",
      [A, B, "7", "3", "0xbeef"],
    ],
    [
      `0x2eb2c2d6${WA}${WB}${W(160)}${W(256)}${W(352)}${W(2)}${W(1)}${W(9)}${W(2)}${W(3)}${W(4)}${W(0)}`,
      "ERC-1155",
      "safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)",
      [A, B, ["1", "9"], ["3", "4"], "0x"],
    ],
  ];
  it.each(dynamicVectors)(
    "decodes independent standard vector %s",
    (data, standard, signature, values) => {
      const root = call(data);
      expect(root.status).toBe("candidate");
      expect(root.candidates).toHaveLength(1);
      expect(root.candidates[0]).toMatchObject({ kind: "standard_candidate", standard, signature });
      expect(root.candidates[0]?.arguments.map((argument) => argument.value)).toEqual(values);
    },
  );
  it("does not claim its built-in transfer is the only possible selector interpretation", () => {
    const abi = parseAbi(["function workMyDirefulOwner(uint256 first, uint256 second)"]);
    expect(
      encodeFunctionData({
        abi,
        functionName: "workMyDirefulOwner",
        args: [97433442488726861213578988847752201310395502865n, 7n],
      }),
    ).toBe(transfer);
    expect(codes(call(transfer))).toContain("unverified_candidates");
    expect(
      call(transfer).issues.find((issue) => issue.code === "unverified_candidates")?.message,
    ).toContain("other selector collisions");
  });
  it("retains unequal ERC1155 arrays and marks their standard constraint without silently zipping", () => {
    const abi = parseAbi([
      "function safeBatchTransferFrom(address from,address to,uint256[] ids,uint256[] amounts,bytes data)",
    ]);
    const data = encodeFunctionData({
      abi,
      functionName: "safeBatchTransferFrom",
      args: [A, B, [1n, 2n], [3n], "0x"],
    });
    const root = call(data);
    expect(root.candidates[0]?.arguments[2]?.value).toEqual(["1", "2"]);
    expect(root.candidates[0]?.arguments[3]?.value).toEqual(["3"]);
    expect(codes(root)).toContain("standard_constraint");
  });
  it("bounds dynamic arrays before generic ABI decoding", () => {
    const abi = parseAbi([
      "function safeBatchTransferFrom(address from,address to,uint256[] ids,uint256[] amounts,bytes data)",
    ]);
    for (const length of [63, 64, 65]) {
      const items = Array.from({ length }, (_, index) => BigInt(index));
      const root = call(
        encodeFunctionData({
          abi,
          functionName: "safeBatchTransferFrom",
          args: [A, B, items, items, "0x"],
        }),
      );
      expect(root.status).toBe(length <= 64 ? "candidate" : "incomplete");
      if (length > 64) expect(codes(root)).toContain("array_limit");
    }
  });
  it.each([
    `${transfer}ff`,
    `${transfer}${"00".repeat(32)}`,
    `0xa9059cbb${"ff".repeat(12)}${A.slice(2)}${W(7)}`,
    `0xa22cb465${WA}${W(2)}`,
    "0xa9059cbb",
    `0xa9059cbb${WA}`,
  ] as Hex[])("refuses noncanonical/static malformed calldata %s", (data) => {
    const root = call(data);
    expect(root).toMatchObject({ status: "incomplete", candidates: [], data });
    expect(codes(root)).toContain("malformed_calldata");
  });
  it("refuses dynamic aliasing, unsafe offsets/lengths, dirty padding and truncated tails", () => {
    const values = [0n, 1n, 31n, 33n, 1n << 53n, MAX];
    for (const offset of values)
      expect(call(`0xb88d4fde${WA}${WB}${W(7)}${W(offset)}${W(0)}`).status).toBe("incomplete");
    for (const length of [1n, 1n << 53n, MAX])
      expect(call(`0xb88d4fde${WA}${WB}${W(7)}${W(128)}${W(length)}`).status).toBe("incomplete");
    expect(call(`0xb88d4fde${WA}${WB}${W(7)}${W(128)}${W(1)}${"ff".repeat(32)}`).status).toBe(
      "incomplete",
    );
    const aliased: Hex = `0x2eb2c2d6${WA}${WB}${W(160)}${W(160)}${W(160)}${W(0)}`;
    expect(call(aliased).status).toBe("incomplete");
  });
});

describe("strict conditional Safe MultiSend packed format", () => {
  it("reads independent native+token vector with exact order and values", () => {
    const packed = entry(0, A, 1n) + entry(0, B, 0n, transfer);
    expect(packed.length / 2).toBe(238);
    const data = batch(packed);
    expect((data.length - 2) / 2).toBe(324);
    const oracle = encodeFunctionData({
      abi: parseAbi(["function multiSend(bytes transactions)"]),
      functionName: "multiSend",
      args: [`0x${packed}`],
    });
    expect(data).toBe(oracle);
    const root = call(data, 1);
    expect(
      root.children?.map((child) => ({
        path: child.path,
        operation: child.operation,
        to: child.to,
        value: child.value,
        data: child.data,
      })),
    ).toEqual([
      { path: [0], operation: 0, to: A, value: "1", data: "0x" },
      { path: [1], operation: 0, to: B, value: "0", data: transfer },
    ]);
    expect(root.candidates[0]?.kind).toBe("batch_candidate");
    expect(root.children?.[1]?.candidates[0]?.standard).toBe("ERC-20");
    expect(codes(root)).toContain("batch_context");
  });
  it.each([0, 1] as const)(
    "keeps outer operation %s conditional across batcher variants",
    (operation) => {
      const root = call(batch(entry(1, B, 9n, "0xdeadbeef") + entry(0, ZERO, 1n)), operation);
      expect(root.operation).toBe(operation);
      expect(root.children?.[0]).toMatchObject({
        operation: 1,
        to: B,
        value: "9",
        data: "0xdeadbeef",
      });
      expect(codes(root.children?.[0] ?? root)).toContain("delegatecall_context");
      expect(root.children?.[1]?.to).toBe(ZERO);
      expect(codes(root.children?.[1] ?? root)).toContain("zero_batch_target");
      expect(codes(root)).toContain("call_only_conflict");
      expect(root.candidates[0]?.standard).toBe("Safe MultiSend");
      expect(root.issues.find((issue) => issue.code === "batch_context")?.message).toContain(
        "General MultiSend requires delegatecall",
      );
      expect(codes(root).includes("batch_call_context")).toBe(operation === 0);
      if (operation === 0)
        expect(root.issues.find((issue) => issue.code === "batch_call_context")?.message).toContain(
          "not the account calling it",
        );
    },
  );
  it("states the changed execution context for a nested ordinary CALL batch", () => {
    const root = call(batch(entry(0, B, 0n, batch(entry(0, A, 0n, transfer)))), 1);
    expect(codes(root)).not.toContain("batch_call_context");
    expect(codes(root.children?.[0] ?? root)).toContain("batch_call_context");
    expect(root.children?.[0]?.children?.[0]?.data).toBe(transfer);
  });
  it("preserves readable siblings around unknown or malformed child calldata", () => {
    const root = call(
      batch(
        entry(0, A, 0n, transfer) +
          entry(0, B, 0n, "0xdeadbeef") +
          entry(0, A, 0n, "0xa9059cbb") +
          entry(0, B, 0n, transfer),
      ),
    );
    expect(root.children?.map((child) => child.status)).toEqual([
      "candidate",
      "raw",
      "incomplete",
      "candidate",
    ]);
    expect(root.status).toBe("incomplete");
    expect(root.children?.[3]?.path).toEqual([3]);
  });
  it("accepts the distinct empty batch", () => expect(call(batch("")).children).toEqual([]));
  it("refuses every truncated packed header and nonempty suffix rather than guessing", () => {
    const header = entry(0);
    for (let bytes = 1; bytes < 85; bytes++) {
      const root = call(batch(header.slice(0, bytes * 2)));
      expect(root.status, `header prefix ${bytes}`).toBe("incomplete");
      expect(codes(root)).toContain("malformed_batch");
      expect(root.children).toEqual([]);
      const trailing = call(batch(header + "ff".repeat(bytes)));
      expect(trailing.status, `suffix ${bytes}`).toBe("incomplete");
      expect(trailing.children).toHaveLength(1);
    }
  });
  it("rejects truncated packed payloads and invalid operation bytes", () => {
    for (let bytes = 0; bytes < 33; bytes++) {
      const packed = `00${A.slice(2)}${W(0)}${W(33)}${"ab".repeat(bytes)}`;
      expect(codes(call(batch(packed)))).toContain("malformed_batch");
    }
    for (const op of [2, 255]) expect(codes(call(batch(entry(op))))).toContain("malformed_batch");
    for (const length of [(1n << 53n) - 1n, 1n << 53n, MAX])
      expect(codes(call(batch(`00${A.slice(2)}${W(0)}${W(length)}`)))).toContain("malformed_batch");
  });
  it("rejects every incomplete outer ABI prefix without losing its raw bytes", () => {
    const valid = batch(entry(0, A, 1n) + entry(0, B, 0n, transfer));
    for (let length = 0; length < (valid.length - 2) / 2; length++) {
      const data: Hex = `0x${valid.slice(2, 2 + length * 2)}`;
      const root = call(data);
      expect(root.data).toBe(data);
      expect(root.candidates, `outer prefix ${length}`).toEqual([]);
    }
  });
  it("does not invent a depth failure for an empty batch at the final allowed depth", () => {
    let data = batch("");
    for (let level = 0; level < 4; level++) data = batch(entry(1, B, 0n, data));
    const all = nodes(call(data));
    expect(all).toHaveLength(5);
    expect(all.at(-1)?.children).toEqual([]);
    expect(all.some((node) => codes(node).includes("depth_limit"))).toBe(false);
  });
  it("rejects outer ABI suffixes and noncanonical padding", () => {
    const valid = batch(entry(0));
    expect(codes(call(`${valid}ff`))).toContain("malformed_calldata");
    expect(codes(call(`0x${valid.slice(2, -2)}ff`))).toContain("malformed_calldata");
  });
  it("enforces the shared node limit, retaining raw unexpanded batch bytes", () => {
    for (const count of [126, 127, 128]) {
      const data = batch(entry(0).repeat(count));
      const root = call(data);
      expect(nodes(root).length).toBe(Math.min(count + 1, DECODING_LIMITS.nodes));
      expect(root.children).toHaveLength(Math.min(count, 127));
      expect(root.data).toBe(data);
      expect(codes(root).includes("node_limit")).toBe(count === 128);
    }
    // Two individually small branches must not receive separate node budgets.
    const branch = batch(entry(0).repeat(70));
    expect(nodes(call(batch(entry(1, B, 0n, branch).repeat(2)))).length).toBe(128);
  });
  it("enforces root-depth-zero boundary without emitting nodes beyond depth four", () => {
    for (const count of [3, 4, 5]) {
      let data: Hex = "0xdeadbeef";
      for (let index = 0; index < count; index++) data = batch(entry(1, B, 0n, data));
      const all = nodes(call(data));
      expect(Math.max(...all.map((node) => node.path.length))).toBe(Math.min(count, 4));
      expect(all.some((node) => codes(node).includes("depth_limit"))).toBe(count === 5);
    }
  });
  it("enforces one cumulative byte budget across nested calls", () => {
    let data: Hex = `0x${"ef".repeat(90 * 1024)}`;
    for (let index = 0; index < 3; index++) data = batch(entry(1, B, 0n, data));
    const root = call(data);
    expect(root.data).toBe(data);
    expect(nodes(root).some((node) => codes(node).includes("byte_limit"))).toBe(true);
    expect(root.status).toBe("incomplete");
  });
  it("generated independent packed inverse preserves arbitrary bounded tuples and structural mutations", () => {
    let seed = 0x1badb002;
    function next() {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed;
    }
    for (let example = 0; example < 128; example++) {
      const tuples = Array.from({ length: 1 + (next() % 12) }, () => {
        const operation: 0 | 1 = next() % 2 === 0 ? 0 : 1;
        const to = next() % 2 === 0 ? A : B;
        const value = (BigInt(next()) << 128n) | BigInt(next());
        const data: Hex = `0x${Array.from({ length: next() % 40 }, () => (next() % 256).toString(16).padStart(2, "0")).join("")}`;
        return { operation, to, value, data };
      });
      const packed = tuples
        .map((tuple) => entry(tuple.operation, tuple.to, tuple.value, tuple.data))
        .join("");
      const root = call(batch(packed));
      expect(
        root.children?.map((child) => [child.operation, child.to, child.value, child.data]),
      ).toEqual(
        tuples.map((tuple) => [tuple.operation, tuple.to, tuple.value.toString(), tuple.data]),
      );
      // Remove one byte from the final entry, not a valid entry boundary.
      expect(codes(call(batch(packed.slice(0, -2))))).toContain("malformed_batch");
    }
  });
});
