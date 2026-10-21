import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { z } from "zod";
import {
  encodeAbiParameters,
  encodeFunctionData,
  keccak256,
  parseAbi,
  zeroAddress,
  type Hex,
  type Address,
} from "viem";
import { createProposal, safeTypedData, safeTransactionSchema } from "./index.js";
import { DECODING_LIMITS } from "./decoding.js";
import { explainTransactionIntents, isAdministrativeIntentKind } from "./transaction-intents.js";

const SAFE = "0x1111111111111111111111111111111111111111";
const TARGET = "0x2222222222222222222222222222222222222222";
const OTHER = "0x3333333333333333333333333333333333333333";
const MAX = (1n << 256n) - 1n;
const word = (value: bigint | number) => BigInt(value).toString(16).padStart(64, "0");
const hex = (raw: string): Hex => safeTransactionSchema.shape.data.parse("0x" + raw);
const predecessor = hex(word(11)),
  salt = hex(word(MAX));
const abi = parseAbi([
  "function scheduleBatch(address[] targets,uint256[] values,bytes[] payloads,bytes32 predecessor,bytes32 salt,uint256 delay)",
  "function executeBatch(address[] targets,uint256[] values,bytes[] payloads,bytes32 predecessor,bytes32 salt)",
]);
const cases = [
  { name: "scheduleBatch", kind: "timelock_schedule_batch", selector: "8f2a0bb0", head: 192 },
  { name: "executeBatch", kind: "timelock_execute_batch", selector: "e38335e5", head: 160 },
] as const;

function proposal(data: Hex, operation: 0 | 1 = 0) {
  return createProposal({
    chainId: 31337,
    safe: SAFE,
    transaction: {
      to: TARGET,
      value: "99",
      data,
      operation,
      safeTxGas: "3",
      baseGas: "4",
      gasPrice: "5",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce: "7",
    },
  });
}

// Independent ABI word construction, deliberately separate from viem's encoder.
function body(
  head: number,
  targets: readonly string[],
  values: readonly bigint[],
  payloads: readonly Hex[],
) {
  const addresses =
    word(targets.length) + targets.map((target) => target.slice(2).padStart(64, "0")).join("");
  const amounts = word(values.length) + values.map(word).join("");
  let cursor = payloads.length * 32;
  const offsets: string[] = [],
    tails: string[] = [];
  for (const payload of payloads) {
    const length = (payload.length - 2) / 2;
    const tail = word(length) + payload.slice(2).padEnd(Math.ceil(length / 32) * 64, "0");
    offsets.push(word(cursor));
    tails.push(tail);
    cursor += tail.length / 2;
  }
  const bytes = word(payloads.length) + offsets.join("") + tails.join("");
  return (
    word(head) +
    word(head + addresses.length / 2) +
    word(head + (addresses.length + amounts.length) / 2) +
    predecessor.slice(2) +
    salt.slice(2) +
    (head === 192 ? word(MAX) : "") +
    addresses +
    amounts +
    bytes
  );
}
function literal(
  which: (typeof cases)[number],
  targets: readonly string[],
  values: readonly bigint[],
  payloads: readonly Hex[],
): Hex {
  return hex(which.selector + body(which.head, targets, values, payloads));
}
function mutate(data: Hex, at: number, value: bigint): Hex {
  return hex(data.slice(2, 10 + at * 2) + word(value) + data.slice(74 + at * 2));
}
function wrapper(data: Hex, count = 1): Hex {
  const packed = hex(
    ("00" + TARGET.slice(2) + word(0) + word((data.length - 2) / 2) + data.slice(2)).repeat(count),
  );
  return encodeFunctionData({
    abi: parseAbi(["function multiSend(bytes transactions)"]),
    functionName: "multiSend",
    args: [packed],
  });
}

const vectors = z
  .array(
    z.strictObject({
      length: z.number().int().nonnegative().max(33),
      payload: safeTransactionSchema.shape.data,
      scheduleBatch: safeTransactionSchema.shape.data,
      executeBatch: safeTransactionSchema.shape.data,
      operationHash: z.string().regex(/^0x[0-9a-f]{64}$/),
    }),
  )
  .length(4)
  .parse(
    JSON.parse(
      readFileSync(
        new URL("../test/fixtures/timelock-batch-intents.json", import.meta.url),
        "utf8",
      ),
    ),
  );

describe("bounded opaque TimelockController batch encodings", () => {
  it.each(vectors)(
    "matches independent frozen ABI/hash oracle at payload length $length",
    (vector) => {
      for (const which of cases) {
        expect(
          literal(which, [OTHER, TARGET], [9007199254740993n, MAX], [vector.payload, "0x"]),
        ).toBe(vector[which.name]);
        const result = explainTransactionIntents(proposal(vector[which.name]));
        expect(result.actions[0]?.kind).toBe(which.kind);
        expect(
          result.actions[0]?.arguments.find((argument) => argument.name === "payloads")?.value,
        ).toEqual([vector.payload, "0x"]);
      }
      expect(
        keccak256(
          hex(body(160, [OTHER, TARGET], [9007199254740993n, MAX], [vector.payload, "0x"])),
        ),
      ).toBe(vector.operationHash);
    },
  );

  it.each(cases)(
    "preserves ordered exact arguments for $name in existing administrative consumer",
    (which) => {
      const targets: Address[] = [OTHER, TARGET],
        values = [9007199254740993n, MAX],
        payloads: Hex[] = ["0x1234", "0x"];
      const data = literal(which, targets, values, payloads);
      const encoded =
        which.name === "scheduleBatch"
          ? encodeFunctionData({
              abi,
              functionName: which.name,
              args: [targets, values, payloads, predecessor, salt, MAX],
            })
          : encodeFunctionData({
              abi,
              functionName: which.name,
              args: [targets, values, payloads, predecessor, salt],
            });
      expect(data).toBe(encoded);
      for (const operation of [0, 1] as const) {
        const input = proposal(data, operation),
          before = JSON.stringify(input),
          signing = safeTypedData(input);
        const result = explainTransactionIntents(input),
          action = result.actions[0];
        expect(result.structuralComplete).toBe(true);
        expect(result.actions).toHaveLength(1);
        expect(action).toMatchObject({
          kind: which.kind,
          target: TARGET,
          value: "99",
          operation,
          data,
          path: [],
          calldataHash: keccak256(data),
        });
        expect(isAdministrativeIntentKind(action?.kind)).toBe(true);
        expect(action?.arguments).toEqual([
          { name: "targets", type: "address[]", value: targets },
          { name: "values", type: "uint256[]", value: values.map(String) },
          { name: "payloads", type: "bytes[]", value: payloads },
          { name: "predecessor", type: "bytes32", value: predecessor },
          { name: "salt", type: "bytes32", value: salt },
          ...(which.name === "scheduleBatch"
            ? [{ name: "delay", type: "uint256", value: MAX.toString() }]
            : []),
        ]);
        expect(action?.qualifiers.join(" ")).toContain("not immediate Safe calls");
        expect(action?.qualifiers.join(" ")).toContain("payloads are not expanded or verified");
        if (which.name === "scheduleBatch")
          expect(action?.qualifiers.join(" ")).toContain("does not execute");
        else expect(action?.qualifiers.join(" ")).toContain("Readiness, predecessor completion");
        if (operation === 1) expect(action?.qualifiers.join(" ")).toContain("Delegatecall uses");
        expect(JSON.stringify(input)).toBe(before);
        expect(safeTypedData(input)).toEqual(signing);
      }
      // OZ hashOperationBatch's five arguments exclude schedule delay; the word
      // oracle is also prepared for a separate pinned Solidity compiler check.
      const manualHash = keccak256(hex(body(160, targets, values, payloads)));
      expect(manualHash).toBe(
        keccak256(
          encodeAbiParameters(
            [
              { type: "address[]" },
              { type: "uint256[]" },
              { type: "bytes[]" },
              { type: "bytes32" },
              { type: "bytes32" },
            ],
            [targets, values, payloads, predecessor, salt],
          ),
        ),
      );
    },
  );
  it.each(cases)("roundtrips bounded array/padding/uint256 domains for $name", (which) => {
    for (const length of [0, 1, 2, 8, 32, 64])
      for (const size of [0, 1, 31, 32, 33]) {
        const targets: Address[] = Array.from({ length }, (_, index) =>
          index % 2 ? OTHER : TARGET,
        );
        const values = Array.from({ length }, (_, index) =>
          index % 2 ? MAX - BigInt(index) : 1n << BigInt((index * 17) % 256),
        );
        const payloads = Array.from({ length }, (_, index) =>
          hex((index % 2 ? "ab" : "cd").repeat(size)),
        );
        const data = literal(which, targets, values, payloads);
        const action = explainTransactionIntents(proposal(data)).actions[0];
        expect(action?.kind).toBe(which.kind);
        expect(action?.arguments.find((argument) => argument.name === "targets")?.value).toEqual(
          targets,
        );
        expect(action?.arguments.find((argument) => argument.name === "values")?.value).toEqual(
          values.map(String),
        );
        expect(action?.arguments.find((argument) => argument.name === "payloads")?.value).toEqual(
          payloads,
        );
      }
  });
  it.each(cases)(
    "refuses malformed offsets, lengths, padding and unequal arrays for $name",
    (which) => {
      const data = literal(which, [TARGET], [MAX], ["0xab"]);
      const payloadsAt = which.head + 128,
        elementBase = payloadsAt + 32;
      const changes: Hex[] = [
        hex(data.slice(2) + "00"),
        hex(data.slice(2, -2)),
        mutate(data, 0, 0n),
        mutate(data, 32, 31n),
        mutate(data, 64, MAX),
        mutate(data, which.head, MAX),
        mutate(data, which.head + 64, 0n),
        mutate(data, payloadsAt, 2n),
        mutate(data, elementBase, 0n),
        mutate(data, elementBase + 32, MAX),
        hex(
          data.slice(2, 10 + (which.head + 32) * 2) + "ff" + data.slice(12 + (which.head + 32) * 2),
        ),
        hex(data.slice(2, -2) + "01"),
        literal(which, [TARGET], [], ["0x"]),
        literal(which, [], [], ["0x"]),
        mutate(literal(which, [TARGET, OTHER], [1n, 2n], ["0xaa", "0xbb"]), which.head + 256, 64n),
      ];
      for (const malformed of changes) {
        const result = explainTransactionIntents(proposal(malformed));
        expect(result.actions[0]?.kind).toBe("contract_call");
        expect(result.structuralComplete).toBe(false);
        expect(result.actions[0]?.data).toBe(malformed);
        expect(
          result.actions[0]?.issues.some((issue) => issue.code === "malformed_admin_calldata"),
        ).toBe(true);
      }
    },
  );
  it.each(cases)("preserves maximum calldata and shared byte/node ceilings for $name", (which) => {
    const size = Math.floor((128 * 1024 - 4 - which.head - 224) / 32) * 32;
    const data = literal(which, [TARGET], [MAX], [hex("ab".repeat(size))]);
    expect(explainTransactionIntents(proposal(data)).actions[0]?.kind).toBe(which.kind);
    expect(() => literal(which, [TARGET], [MAX], [hex("ab".repeat(size + 1))])).toThrow();
    let repeated = literal(which, [TARGET], [MAX], [hex("ab".repeat(88 * 1024))]);
    for (let index = 0; index < 3; index++) repeated = wrapper(repeated);
    const byteLimited = explainTransactionIntents(proposal(repeated, 1));
    expect(byteLimited.structuralComplete).toBe(false);
    expect(
      byteLimited.actions.some((action) =>
        action.issues.some((issue) => issue.code === "byte_limit"),
      ),
    ).toBe(true);
    const nodes = explainTransactionIntents(proposal(wrapper(literal(which, [], [], []), 128), 1));
    expect(nodes.structuralComplete).toBe(false);
    expect(nodes.actions).toHaveLength(128);
    expect(
      nodes.actions.some((action) => action.issues.some((issue) => issue.code === "node_limit")),
    ).toBe(true);
  });
  it.each(cases)(
    "keeps over-budget $name and canonical bytes available without expansion",
    (which) => {
      const length = DECODING_LIMITS.array + 1;
      const data = literal(
        which,
        Array(length).fill(TARGET),
        Array(length).fill(0n),
        Array(length).fill("0x"),
      );
      const result = explainTransactionIntents(proposal(data));
      expect(result.actions).toHaveLength(1);
      expect(result.structuralComplete).toBe(false);
      expect(result.actions[0]).toMatchObject({ kind: "contract_call", data });
      expect(
        result.actions[0]?.issues.find((issue) => issue.code === "malformed_admin_calldata")
          ?.message,
      ).toContain("over-budget");
      const misleading = hex("0d582f13" + OTHER.slice(2).padStart(64, "0") + word(1));
      const scheduled = literal(which, [SAFE], [0n], [misleading]);
      const bounded = explainTransactionIntents(proposal(wrapper(scheduled), 1));
      expect(bounded.actions.map((action) => action.kind)).toEqual(["batch", which.kind]);
      expect(
        bounded.actions.at(-1)?.arguments.find((argument) => argument.name === "payloads")?.value,
      ).toEqual([misleading]);
      let nested = scheduled;
      for (let depth = 0; depth < 6; depth++) nested = wrapper(nested);
      const capped = explainTransactionIntents(proposal(nested, 1));
      expect(capped.structuralComplete).toBe(false);
      expect(capped.actions.some((action) => action.kind === which.kind)).toBe(false);
      expect(capped.actions.at(-1)?.issues.some((issue) => issue.code === "depth_limit")).toBe(
        true,
      );
      const canonical = proposal(scheduled);
      expect(() =>
        explainTransactionIntents({
          ...canonical,
          transaction: { ...canonical.transaction, data: scheduled + "00" },
        }),
      ).toThrow();
    },
  );
});
