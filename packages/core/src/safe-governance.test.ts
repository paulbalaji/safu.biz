import { describe, expect, it } from "vitest";
import {
  SAFE_OWNER_SENTINEL,
  SafeGovernanceBasisError,
  assertSafeGovernanceBasis,
  createSafeGovernancePlan,
  type SafeGovernanceChange,
  type SafeStateSnapshot,
} from "./index.js";

const safe = "0x4444444444444444444444444444444444444444";
const first = "0x1111111111111111111111111111111111111111";
const middle = "0x3333333333333333333333333333333333333333";
const last = "0x2222222222222222222222222222222222222222";
const replacement = "0x5555555555555555555555555555555555555555";

const state = (overrides: Partial<SafeStateSnapshot> = {}): SafeStateSnapshot => ({
  chainId: 31337,
  safe,
  blockNumber: "100",
  version: "1.5.0",
  nonce: "7",
  owners: [first, middle, last],
  threshold: 2,
  ...overrides,
});

const calldata = {
  add: "0x0d582f1300000000000000000000000055555555555555555555555555555555555555550000000000000000000000000000000000000000000000000000000000000003",
  removeFirst:
    "0xf8dc5dd9000000000000000000000000000000000000000000000000000000000000000100000000000000000000000011111111111111111111111111111111111111110000000000000000000000000000000000000000000000000000000000000002",
  removeMiddle:
    "0xf8dc5dd9000000000000000000000000111111111111111111111111111111111111111100000000000000000000000033333333333333333333333333333333333333330000000000000000000000000000000000000000000000000000000000000002",
  removeLast:
    "0xf8dc5dd9000000000000000000000000333333333333333333333333333333333333333300000000000000000000000022222222222222222222222222222222222222220000000000000000000000000000000000000000000000000000000000000002",
  replaceMiddle:
    "0xe318b52b000000000000000000000000111111111111111111111111111111111111111100000000000000000000000033333333333333333333333333333333333333330000000000000000000000005555555555555555555555555555555555555555",
  threshold: "0x694e80c30000000000000000000000000000000000000000000000000000000000000003",
} as const;

function plan(change: SafeGovernanceChange, basis = state()) {
  return createSafeGovernancePlan({ state: basis, change });
}

describe("guided Safe governance composition", () => {
  it("composes four literal self-call forms from the unsorted owner order", () => {
    expect(
      plan({ kind: "add_owner", owner: replacement, threshold: 3 }).proposal.transaction.data,
    ).toBe(calldata.add);
    expect(
      plan({ kind: "remove_owner", owner: first, threshold: 2 }).proposal.transaction.data,
    ).toBe(calldata.removeFirst);
    expect(
      plan({ kind: "remove_owner", owner: middle, threshold: 2 }).proposal.transaction.data,
    ).toBe(calldata.removeMiddle);
    expect(
      plan({ kind: "remove_owner", owner: last, threshold: 2 }).proposal.transaction.data,
    ).toBe(calldata.removeLast);
    expect(
      plan({ kind: "replace_owner", owner: middle, replacement }).proposal.transaction.data,
    ).toBe(calldata.replaceMiddle);
    expect(plan({ kind: "change_threshold", threshold: 3 }).proposal.transaction.data).toBe(
      calldata.threshold,
    );
  });

  it("fixes every canonical signed field to the observed account and nonce", () => {
    const result = plan({ kind: "add_owner", owner: replacement, threshold: 2 });
    expect(result.proposal).toMatchObject({ chainId: 31337, safe });
    expect(result.proposal.transaction).toEqual({
      to: safe,
      value: "0",
      data: expect.stringMatching(/^0x0d582f13/),
      operation: 0,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: "0x0000000000000000000000000000000000000000",
      refundReceiver: "0x0000000000000000000000000000000000000000",
      nonce: "7",
    });
  });

  it("accepts one owner and refuses additions beyond the 256-owner bound", () => {
    const one = state({ owners: [first], threshold: 1 });
    expect(plan({ kind: "add_owner", owner: replacement, threshold: 2 }, one)).toBeDefined();
    const owners = Array.from(
      { length: 256 },
      (_, index): `0x${string}` => `0x${(index + 2).toString(16).padStart(40, "0")}`,
    );
    expect(() =>
      plan({ kind: "add_owner", owner: replacement, threshold: 2 }, state({ owners })),
    ).toThrow(/cannot exceed 256/);
  });

  it.each([
    [{ kind: "add_owner", owner: first, threshold: 2 }, /already/],
    [
      {
        kind: "add_owner",
        owner: "0x0000000000000000000000000000000000000000",
        threshold: 2,
      },
      /zero/,
    ],
    [{ kind: "add_owner", owner: SAFE_OWNER_SENTINEL, threshold: 2 }, /sentinel/],
    [{ kind: "add_owner", owner: safe, threshold: 2 }, /own owner/],
    [{ kind: "add_owner", owner: replacement, threshold: 5 }, /resulting/],
    [{ kind: "remove_owner", owner: replacement, threshold: 1 }, /not a current/],
    [{ kind: "remove_owner", owner: first, threshold: 3 }, /resulting/],
    [{ kind: "replace_owner", owner: middle, replacement: middle }, /different/],
    [{ kind: "replace_owner", owner: middle, replacement: first }, /already/],
    [{ kind: "replace_owner", owner: middle, replacement: safe }, /own owner/],
    [{ kind: "change_threshold", threshold: 2 }, /already set/],
    [{ kind: "change_threshold", threshold: 4 }, /current owner count/],
  ] as const)("refuses an invalid request %#", (change, message) => {
    expect(() => createSafeGovernancePlan({ state: state(), change })).toThrow(message);
  });

  it("refuses removing the final owner", () => {
    expect(() =>
      plan(
        { kind: "remove_owner", owner: first, threshold: 1 },
        state({ owners: [first], threshold: 1 }),
      ),
    ).toThrow(/retain at least one owner/);
  });

  it("parses strict change and state objects", () => {
    expect(() =>
      createSafeGovernancePlan({
        state: state(),
        change: { kind: "change_threshold", threshold: 1, ignored: true },
      }),
    ).toThrow();
    expect(() =>
      createSafeGovernancePlan({
        state: { ...state(), ignored: true },
        change: { kind: "change_threshold", threshold: 1 },
      }),
    ).toThrow();
  });
});

describe("guided Safe governance basis", () => {
  const prepared = plan({ kind: "remove_owner", owner: middle, threshold: 2 });

  it("allows only block advancement with an otherwise identical ordered policy", () => {
    expect(assertSafeGovernanceBasis(prepared, state({ blockNumber: "101" }))).toEqual(
      state({ blockNumber: "101" }),
    );
  });

  it.each([
    state({ nonce: "8" }),
    state({ threshold: 3 }),
    state({ owners: [first, last, middle] }),
    state({ owners: [first, middle, replacement] }),
    state({ version: "1.4.1" }),
    state({ chainId: 1 }),
    state({ safe: "0x6666666666666666666666666666666666666666" }),
  ])("refuses nonce, policy, identity, or ordered-membership drift", (changed) => {
    expect(() => assertSafeGovernanceBasis(prepared, changed)).toThrow(SafeGovernanceBasisError);
  });

  it("refuses a stored request whose exact hash or calldata was replaced", () => {
    const other = plan({ kind: "remove_owner", owner: last, threshold: 2 });
    expect(() =>
      assertSafeGovernanceBasis({ ...prepared, proposal: other.proposal }, state()),
    ).toThrow(SafeGovernanceBasisError);
  });
});
