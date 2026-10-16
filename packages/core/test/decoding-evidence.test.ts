import { describe, expect, it } from "vitest";
import { zeroAddress, keccak256, type Hex } from "viem";
import { createProposal, decodeProposal } from "../src/index.js";
import {
  decodingEvidenceSchema,
  parseDecodingEvidence,
  MAX_DECODING_EVIDENCE_BYTES,
} from "../src/decoding-evidence.js";
const safe = "0x1111111111111111111111111111111111111111";
const target = "0x2222222222222222222222222222222222222222";
function proposal(data: Hex = "0x", value = "0") {
  return createProposal({
    chainId: 1,
    safe,
    transaction: {
      to: target,
      value,
      data,
      operation: 0,
      safeTxGas: "17",
      baseGas: "18",
      gasPrice: "19",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce: "9",
    },
  });
}
describe("bounded background decoding evidence", () => {
  it("preserves standard ambiguity, exact bytes and all ten fields using a manual approve oracle", () => {
    const data: Hex = `0x095ea7b3${target.slice(2).padStart(64, "0")}${"3".padStart(64, "0")}`;
    const original = proposal(data);
    const result = parseDecodingEvidence(decodeProposal(original));
    expect(result.transaction).toEqual(original.transaction);
    expect(result.calldataHash).toBe(keccak256(data));
    expect(result.root.candidates.map((item) => item.standard)).toEqual(["ERC-20", "ERC-721"]);
    expect(result.root.candidates[0]?.arguments[1]?.value).toBe("3");
    expect(result.root.candidates[1]?.arguments[1]?.name).toBe("tokenId");
  });
  it("roundtrips a finite domain of unknown/native calls independently of annotations", () => {
    for (const value of ["0", "1", (2n ** 256n - 1n).toString()])
      for (const bytes of [0, 1, 4, 31, 128, 4096]) {
        const data: Hex = `0x${"ff".repeat(bytes)}`;
        const source = decodeProposal(proposal(data, value));
        expect(parseDecodingEvidence(source)).toEqual(source);
        expect(source.root.data).toBe(data);
      }
  });
  it.each([
    "to",
    "value",
    "data",
    "operation",
    "safeTxGas",
    "baseGas",
    "gasPrice",
    "gasToken",
    "refundReceiver",
    "nonce",
  ])("refuses a changed signed %s field", (field) => {
    const evidence = decodeProposal(proposal());
    const replacement =
      field === "operation"
        ? 1
        : ["to", "gasToken", "refundReceiver"].includes(field)
          ? safe
          : field === "data"
            ? "0xff"
            : "20";
    expect(
      decodingEvidenceSchema.safeParse({
        ...evidence,
        transaction: { ...evidence.transaction, [field]: replacement },
      }).success,
    ).toBe(false);
  });
  it("refuses domain/hash/root mutations but does not claim annotation authority", () => {
    const evidence = decodeProposal(proposal());
    for (const mutation of [
      { chainId: 2 },
      { safe: target },
      { safeTxHash: `0x${"00".repeat(32)}` },
      { calldataHash: `0x${"00".repeat(32)}` },
      { root: { ...evidence.root, to: safe } },
      { root: { ...evidence.root, operation: 1 } },
      { root: { ...evidence.root, value: "1" } },
      { root: { ...evidence.root, data: "0x01" } },
      { schemaVersion: "safu.explanation.v2" },
    ])
      expect(decodingEvidenceSchema.safeParse({ ...evidence, ...mutation }).success).toBe(false);
    const annotated = {
      ...evidence,
      root: { ...evidence.root, issues: [{ code: "untrusted", message: "Source annotation" }] },
    };
    expect(parseDecodingEvidence(annotated).root.issues).toEqual(annotated.root.issues);
  });
  it("clones before validation, does not reread changing getters and leaves input untouched", () => {
    const original = decodeProposal(proposal());
    const before = structuredClone(original);
    let reads = 0;
    Object.defineProperty(original, "root", {
      enumerable: true,
      get() {
        reads++;
        return reads === 1 ? before.root : original;
      },
    });
    const result = parseDecodingEvidence(original);
    expect(reads).toBe(1);
    result.root.issues.push({ code: "local", message: "local" });
    expect(before.root.issues).toEqual([]);
  });
  it("refuses cycles, oversized/Unicode output, excess nodes/depth before recursion", () => {
    const original = decodeProposal(proposal());
    const cycle = { ...original, root: { ...original.root } };
    cycle.root.children = [cycle.root];
    expect(decodingEvidenceSchema.safeParse(cycle).success).toBe(false);
    expect(
      decodingEvidenceSchema.safeParse({
        ...original,
        root: { ...original.root, data: `0x${"ff".repeat(MAX_DECODING_EVIDENCE_BYTES)}` },
      }).success,
    ).toBe(false);
    const children = Array.from({ length: 128 }, (_, i) => ({ ...original.root, path: [i] }));
    expect(
      decodingEvidenceSchema.safeParse({ ...original, root: { ...original.root, children } })
        .success,
    ).toBe(false);
    let deep = { ...original.root };
    for (let i = 0; i < 5; i++) deep = { ...original.root, children: [deep] };
    expect(decodingEvidenceSchema.safeParse({ ...original, root: deep }).success).toBe(false);
    expect(
      decodingEvidenceSchema.safeParse({
        ...original,
        root: {
          ...original.root,
          candidates: [
            {
              kind: "standard_candidate",
              standard: "ERC-20",
              signature: "x",
              arguments: [{ name: "x", type: "string", value: "😀".repeat(210000) }],
            },
          ],
        },
      }).success,
    ).toBe(false);
  });
});

it("preserves independently packed MultiSend children through the 128-node boundary", () => {
  const word = (value: number) => value.toString(16).padStart(64, "0");
  for (const count of [2, 8, 127]) {
    const packed = Array.from(
      { length: count },
      (_, index) => `00${target.slice(2)}${word(index + 1)}${word(0)}`,
    ).join("");
    const data: Hex = `0x8d80ff0a${word(32)}${word(packed.length / 2)}${packed.padEnd(Math.ceil(packed.length / 64) * 64, "0")}`;
    const decoded = decodeProposal(proposal(data));
    expect(decoded.root.children).toHaveLength(count);
    const parsed = parseDecodingEvidence(decoded);
    expect(parsed).toEqual(decoded);
    expect(parsed.root.children?.map((child) => child.value)).toEqual(
      Array.from({ length: count }, (_, index) => String(index + 1)),
    );
    expect(parsed.root.children?.map((child) => child.path)).toEqual(
      Array.from({ length: count }, (_, index) => [index]),
    );
    const first = parsed.root.children?.[0];
    if (!first) throw new Error("Missing child");
    first.path = [1];
    expect(decodingEvidenceSchema.safeParse(parsed).success).toBe(false);
  }
});
