import { describe, expect, it, vi } from "vitest";
import { decodeFunctionData, zeroAddress, type Hex } from "viem";
import { multiSendAbi, parseProposal } from "../src/index.js";
import { BATCH_LIMITS, createBatchProposal, parseBatchActions } from "../src/batch.js";
import { NATIVE_BATCH_HELPER, requiresNativeBatchRuntime } from "../src/native-batch.js";

const safe = "0x1111111111111111111111111111111111111111";
const target = "0x2222222222222222222222222222222222222222";
const context = { chainId: 1, safe, nonce: "7" };
const action = (data = "0x", value = "1", to = target) => ({ to, value, data, operation: 0 });
const max = (1n << 256n) - 1n;
const word = (value: bigint) => value.toString(16).padStart(64, "0");

/** Independent packed reader, not the encoder's helpers or decoded intent. */
function unpack(data: Hex) {
  const packed = decodeFunctionData({ abi: multiSendAbi, data }).args[0];
  const rows = [];
  let position = 2;
  while (position < packed.length) {
    const operation = Number.parseInt(packed.slice(position, position + 2), 16);
    const to = `0x${packed.slice(position + 2, position + 42)}`;
    const value = BigInt(`0x${packed.slice(position + 42, position + 106)}`).toString();
    const length = Number(BigInt(`0x${packed.slice(position + 106, position + 170)}`));
    const payload = `0x${packed.slice(position + 170, position + 170 + length * 2)}`;
    rows.push({ operation, to, value, data: payload });
    position += 170 + length * 2;
  }
  expect(position).toBe(packed.length);
  return rows;
}

describe("mixed CALL batch", () => {
  it("matches independent packed ABI vectors across counts, widths, padding and duplicates", () => {
    let vectors = 0;
    for (let count = 2; count <= 8; count++) {
      for (const length of [0, 1, 3, 4, 31, 32, 33, 67, 255]) {
        for (const value of [0n, 1n, 255n, 256n, 1n << 128n, max / 8n]) {
          const actions = Array.from({ length: count }, (_, index) =>
            action(
              `0x${(index % 2 ? "fF" : "00").repeat(length)}`,
              value.toString(),
              index % 3 ? target : safe,
            ),
          );
          const result = createBatchProposal({ ...context, actions });
          expect(unpack(result.proposal.transaction.data)).toEqual(
            actions.map((row) => ({ ...row, data: row.data.toLowerCase() })),
          );
          const packed = actions
            .map(
              (row) =>
                "00" +
                row.to.slice(2) +
                word(BigInt(row.value)) +
                word(BigInt(length)) +
                row.data.slice(2).toLowerCase(),
            )
            .join("");
          expect(result.proposal.transaction.data).toBe(
            "0x8d80ff0a" +
              word(32n) +
              word(BigInt(packed.length / 2)) +
              packed +
              "0".repeat((64 - (packed.length % 64)) % 64),
          );
          expect(result.total).toBe((value * BigInt(count)).toString());
          expect(parseProposal(JSON.parse(JSON.stringify(result.proposal)))).toEqual(
            result.proposal,
          );
          vectors++;
        }
      }
    }
    expect(vectors).toBe(378);
  });

  it("fixes the outer signed fields and keeps runtime policy independent of intent", () => {
    const result = createBatchProposal({
      ...context,
      actions: [action(), action("0xdeadbeef", "0")],
    });
    expect(result.proposal.transaction).toEqual({
      to: NATIVE_BATCH_HELPER.address,
      value: "0",
      data: result.proposal.transaction.data,
      operation: 1,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce: "7",
    });
    expect(requiresNativeBatchRuntime(result.proposal)).toBe(true);
  });

  it("binds order and every action field into the hash and detaches the draft", () => {
    const actions = [action(), action("0x1234", "9", safe)];
    const original = createBatchProposal({ ...context, actions });
    for (const changed of [
      [...actions].reverse(),
      [action("0xab"), actions[1]],
      [action("0x", "2"), actions[1]],
      [action("0x", "1", safe), actions[1]],
    ])
      expect(createBatchProposal({ ...context, actions: changed }).proposal.safeTxHash).not.toBe(
        original.proposal.safeTxHash,
      );
    actions[0] = action("0xff", "99");
    expect(original.actions[0]).toEqual(action());
  });

  it("enforces the exact padded outer boundary and per-action limit", () => {
    const actions = [action(`0x${"ff".repeat(8192)}`), action(`0x${"00".repeat(7926)}`)];
    expect(
      (createBatchProposal({ ...context, actions }).proposal.transaction.data.length - 2) / 2,
    ).toBe(16356);
    expect(() => parseBatchActions([actions[0], action(`0x${"00".repeat(7927)}`)])).toThrow(
      "16 KiB",
    );
    expect(() => parseBatchActions([action(`0x${"00".repeat(8193)}`), action()])).toThrow();
    expect(BATCH_LIMITS.calldataBytes).toBe(16384);
  });

  it("accepts a uint256 native total but refuses overflow without rounding", () => {
    expect(
      createBatchProposal({ ...context, actions: [action("0x", (max - 1n).toString()), action()] })
        .total,
    ).toBe(max.toString());
    expect(() => parseBatchActions([action("0x", max.toString()), action()])).toThrow("total");
  });

  it.each([0, 1, 9, 10_000_000])("refuses %i actions before visiting entries", (length) => {
    const rows = new Array(length);
    const read = vi.fn(() => action());
    if (length) Object.defineProperty(rows, "0", { get: read });
    expect(() => parseBatchActions(rows)).toThrow();
    expect(read).not.toHaveBeenCalled();
  });

  it.each([
    { operation: 1 },
    { operation: "0" },
    { to: zeroAddress },
    { to: target + "\n" },
    { data: "0x0" },
    { data: "0x00\n" },
    { data: "0X00" },
    { value: "01" },
    { value: "-1" },
    { value: "1\n" },
    { value: "1.0" },
    { value: "1e3" },
    { value: 1 },
    { value: (max + 1n).toString() },
    { extra: true },
  ])("refuses ambiguous or non-CALL action %j", (change) => {
    expect(() => parseBatchActions([{ ...action(), ...change }, action()])).toThrow();
  });

  it("refuses inherited/accessor/prototype/iterator ambiguity without invoking user code", () => {
    const getter = vi.fn(() => target);
    const row = action();
    Object.defineProperty(row, "to", { get: getter });
    expect(() => parseBatchActions([row, action()])).toThrow();
    expect(getter).not.toHaveBeenCalled();
    expect(() => parseBatchActions([Object.create(action()), action()])).toThrow();
    expect(() =>
      createBatchProposal(Object.create({ ...context, actions: [action(), action()] })),
    ).toThrow();
    const rows = [action(), action()];
    const iterator = vi.fn();
    Object.defineProperty(rows, Symbol.iterator, { value: iterator });
    expect(() => parseBatchActions(rows)).toThrow();
    expect(iterator).not.toHaveBeenCalled();
  });
});
