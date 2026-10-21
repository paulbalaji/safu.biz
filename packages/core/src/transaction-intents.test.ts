import { readFileSync } from "node:fs";
import { z } from "zod";
import { afterEach, describe, expect, it, vi } from "vitest";
import { encodeFunctionData, getAddress, keccak256, parseAbi, zeroAddress, type Hex } from "viem";
import { createProposal, safeTypedData } from "./index.js";
import { explainTransactionIntents, isAdministrativeIntentKind } from "./transaction-intents.js";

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

const administrativeVectors = z
  .record(
    z.string(),
    z.strictObject({
      kind: z.enum([
        "ownable_transfer",
        "ownable_renounce",
        "ownable_accept",
        "access_role_grant",
        "access_role_revoke",
        "access_role_renounce",
      ]),
      signature: z.string(),
      selector: z.templateLiteral(["0x", z.string()]).transform((value): Hex => value),
      data: z.templateLiteral(["0x", z.string()]).transform((value): Hex => value),
      account: z.string().nullable(),
      role: z.string().nullable(),
    }),
  )
  .parse(
    JSON.parse(
      readFileSync(
        new URL("../test/fixtures/administrative-intents.json", import.meta.url),
        "utf8",
      ),
    ),
  );

describe("Ownable and AccessControl advisory encodings", () => {
  it.each(Object.entries(administrativeVectors))(
    "matches compiler-crosschecked fixture %s without authority claims",
    (_key, vector) => {
      expect(vector.data).toBe(
        `${vector.selector}${vector.role?.slice(2) ?? ""}${vector.account === null ? "" : AW(vector.account).toLowerCase()}`,
      );
      const input = proposal(vector.data);
      const original = JSON.stringify(input);
      const typedData = safeTypedData(input);
      const network = vi.fn(() => {
        throw new Error("Unexpected provider or wallet access");
      });
      vi.stubGlobal("fetch", network);
      vi.stubGlobal("ethereum", { request: network });
      const result = explainTransactionIntents(input);
      const action = result.actions[0];
      expect(result).toMatchObject({
        structuralComplete: true,
        unknownCalls: 0,
        safeTxHash: input.safeTxHash,
      });
      expect(action).toMatchObject({
        kind: vector.kind,
        data: vector.data,
        target: TARGET,
        operation: 0,
        value: "0",
        basis: "calldata_encoding",
        interpretations: [
          {
            standard: vector.kind.startsWith("ownable_") ? "Ownable" : "AccessControl",
            signature: vector.signature,
          },
        ],
      });
      expect(action?.title).toMatch(/^Request /);
      expect(action?.qualifiers.join(" ")).toContain("target identity is unverified");
      expect(action?.qualifiers.join(" ")).toContain("Selector collisions");
      expect(action?.issues).toEqual([]);
      expect(isAdministrativeIntentKind(vector.kind)).toBe(true);
      if (vector.account !== null)
        expect(action?.arguments).toContainEqual({
          name:
            vector.kind === "ownable_transfer"
              ? "newOwner"
              : vector.kind === "access_role_renounce"
                ? "callerConfirmation"
                : "account",
          type: "address",
          value: getAddress(vector.account),
        });
      if (vector.role !== null) {
        expect(action?.arguments).toContainEqual({
          name: "role",
          type: "bytes32",
          value: vector.role,
        });
        expect(action?.qualifiers.join(" ")).toContain(
          "role privileges and current membership are unverified",
        );
      }
      expect(action?.arguments).toHaveLength(
        vector.account === null ? 0 : vector.role === null ? 1 : 2,
      );
      expect(JSON.stringify(input)).toBe(original);
      expect(safeTypedData(input)).toEqual(typedData);
      expect(explainTransactionIntents(input)).toEqual(result);
      expect(network).not.toHaveBeenCalled();
    },
  );

  it("keeps the finite catalog selectors distinct and excludes other intent kinds", () => {
    const selectors = [
      ...safeCalls.map(([selector]) => selector),
      ...Object.values(administrativeVectors).map((vector) => vector.selector),
    ];
    expect(new Set(selectors).size).toBe(14);
    for (const [, , kind] of safeCalls) expect(isAdministrativeIntentKind(kind)).toBe(true);
    for (const kind of [
      undefined,
      "token_transfer",
      "token_approval",
      "operator_approval",
      "batch",
      "native_transfer",
      "contract_call",
    ] as const)
      expect(isAdministrativeIntentKind(kind)).toBe(false);
  });

  it.each(Object.entries(administrativeVectors))(
    "refuses every truncated prefix and trailing word of %s",
    (_key, vector) => {
      const invalid: Hex[] = [`${vector.data}00`, `${vector.data}${W(0)}`];
      for (let length = 4; length < (vector.data.length - 2) / 2; length++)
        invalid.push(`0x${vector.data.slice(2, 2 + length * 2)}`);
      for (const data of invalid) {
        const result = explainTransactionIntents(proposal(data));
        expect(result.structuralComplete).toBe(false);
        expect(result.unknownCalls).toBe(1);
        expect(result.actions[0]).toMatchObject({
          kind: "contract_call",
          data,
          arguments: [],
          interpretations: [],
        });
        expect(result.actions[0]?.issues).toContainEqual(
          expect.objectContaining({ code: "malformed_admin_calldata" }),
        );
      }
      for (let length = 0; length < 4; length++) {
        const data: Hex = `0x${vector.data.slice(2, 2 + length * 2)}`;
        expect(
          isAdministrativeIntentKind(explainTransactionIntents(proposal(data)).actions[0]?.kind),
        ).toBe(false);
      }
    },
  );

  it.each(Object.entries(administrativeVectors).filter(([, vector]) => vector.account !== null))(
    "refuses noncanonical address padding in %s",
    (_key, vector) => {
      const start = vector.role === null ? 10 : 74;
      for (let index = 0; index < 12; index++) {
        const at = start + index * 2;
        const data: Hex = `0x${vector.data.slice(2, at)}01${vector.data.slice(at + 2)}`;
        const result = explainTransactionIntents(proposal(data));
        expect(result.structuralComplete).toBe(false);
        expect(result.actions[0]).toMatchObject({ kind: "contract_call", data, arguments: [] });
      }
    },
  );

  it("keeps zero ownership transfer ambiguous and renunciation/caller confirmation qualified", () => {
    const transferZero = administrativeVectors.transferZero;
    const renounce = administrativeVectors.renounceOwnership;
    const accept = administrativeVectors.accept;
    const roleRenounce = administrativeVectors.renounceRole;
    if (!transferZero || !renounce || !accept || !roleRenounce) throw new Error("Missing fixture");
    const qualifiers = (data: Hex) =>
      explainTransactionIntents(proposal(data)).actions[0]?.qualifiers.join(" ");
    expect(qualifiers(transferZero.data)).toContain("pending two-step transfer");
    expect(qualifiers(transferZero.data)).toContain("revert or cancel");
    expect(qualifiers(renounce.data)).toContain("owner-only access may be lost");
    expect(qualifiers(accept.data)).toContain("No new owner is encoded");
    expect(qualifiers(roleRenounce.data)).toContain(
      "caller confirmation, not a replacement administrator",
    );
  });

  it("does not promote canonical administrative bytes after the structural byte budget is exhausted", () => {
    const vector = administrativeVectors.transfer;
    if (!vector) throw new Error("Missing fixture");
    // The two wrappers and first child leave five bytes in the 256 KiB shared budget.
    const unknown: Hex = `0xdeadbeef${"aa".repeat(87119)}`;
    const data = batch(entry(batch(entry(unknown) + entry(vector.data)), 1));
    const result = explainTransactionIntents(proposal(data, 1));
    expect(result.structuralComplete).toBe(false);
    const last = result.actions.at(-1);
    expect(last).toMatchObject({
      path: [0, 1],
      kind: "contract_call",
      data: vector.data,
      arguments: [],
    });
    expect(last?.issues).toContainEqual(expect.objectContaining({ code: "byte_limit" }));
    expect(last?.issues.some((issue) => issue.code === "malformed_admin_calldata")).toBe(false);
  });

  it("preserves all literal role bits and does not infer role labels or privileges", () => {
    for (let bit = 0; bit < 256; bit++) {
      const role = `0x${W(1n << BigInt(bit))}`;
      const result = explainTransactionIntents(proposal(`0x2f2ff15d${role.slice(2)}${AW(OWNER)}`));
      expect(result.actions[0]?.arguments[0]).toEqual({
        name: "role",
        type: "bytes32",
        value: role,
      });
      expect(result.actions[0]?.title).toBe("Request role grant");
    }
  });

  it("preserves ordering, delegatecall uncertainty, unknown neighbors and capped structural coverage", () => {
    const calls = Object.values(administrativeVectors).slice(0, 6);
    const packed = calls.map((vector) => entry(vector.data, 1)).join("") + entry("0xdeadbeef");
    const result = explainTransactionIntents(proposal(batch(packed), 1, "19"));
    expect(result.actions.map((action) => action.kind)).toEqual([
      "batch",
      ...calls.map((vector) => vector.kind),
      "contract_call",
    ]);
    expect(result.unknownCalls).toBe(1);
    for (const [index, vector] of calls.entries()) {
      expect(result.actions[index + 1]).toMatchObject({ path: [index], data: vector.data });
      expect(result.actions[index + 1]?.title).toMatch(/^Delegatecall:/);
      expect(result.actions[index + 1]?.qualifiers.join(" ")).toContain(
        "parent wrapper behavior is unverified",
      );
      expect(result.actions[index + 1]?.qualifiers.join(" ")).toContain(
        "raw value is not a native transfer",
      );
    }
    const first = calls[0];
    if (!first) throw new Error("Missing fixture");
    const limited = explainTransactionIntents(proposal(batch(entry(first.data).repeat(128)), 1));
    expect(limited.structuralComplete).toBe(false);
    expect(limited.actions).toHaveLength(128);
    let nested: Hex = first.data;
    for (let depth = 0; depth < 6; depth++) nested = batch(entry(nested, 1));
    const depthCapped = explainTransactionIntents(proposal(nested, 1));
    expect(depthCapped.structuralComplete).toBe(false);
    expect(depthCapped.actions.some((action) => isAdministrativeIntentKind(action.kind))).toBe(
      false,
    );
  });
});

// Emitted by the pinned Solidity compiler in UpgradeTimelockIntentAbiOracleTest.testCompilerVectors.
const upgradeVectors = z
  .array(
    z.object({
      key: z.string(),
      data: z.templateLiteral(["0x", z.string()]).transform((value): Hex => value),
    }),
  )
  .parse(
    JSON.parse(
      readFileSync(
        new URL("../test/fixtures/upgrade-timelock-intents.json", import.meta.url),
        "utf8",
      ),
    ),
  );
const upgradeKinds = {
  upgradeTo: "upgrade_implementation",
  upgradeToAndCall: "upgrade_setup",
  upgrade: "upgrade_proxy",
  upgradeAndCall: "upgrade_proxy_setup",
  schedule: "timelock_schedule",
  execute: "timelock_execute",
  cancel: "timelock_cancel",
} as const;
const methodFor = (key: string) =>
  z
    .enum([
      "upgradeTo",
      "upgradeToAndCall",
      "upgrade",
      "upgradeAndCall",
      "schedule",
      "execute",
      "cancel",
    ])
    .parse(key.split("-", 1)[0]);

describe("opaque upgrade and single-operation timelock request encodings", () => {
  it.each(upgradeVectors)(
    "decodes Solidity compiler vector $key in both Safe operations without mutation",
    ({ key, data }) => {
      for (const operation of [0, 1] as const) {
        const input = proposal(data, operation, "19");
        const original = JSON.stringify(input);
        const signing = safeTypedData(input);
        const network = vi.fn(() => {
          throw new Error("No network or wallet work allowed");
        });
        vi.stubGlobal("fetch", network);
        vi.stubGlobal("ethereum", { request: network });
        const result = explainTransactionIntents(input);
        const action = result.actions[0];
        expect(action).toMatchObject({
          kind: upgradeKinds[methodFor(key)],
          data,
          operation,
          value: "19",
          target: TARGET,
          issues:
            operation === 0 ? [] : [expect.objectContaining({ code: "delegatecall_context" })],
        });
        expect(result).toMatchObject({
          structuralComplete: true,
          unknownCalls: 0,
          safeTxHash: input.safeTxHash,
        });
        expect(result.actions).toHaveLength(1);
        expect(action?.calldataHash).toBe(keccak256(data));
        expect(action?.qualifiers.join(" ")).toContain("target identity is unverified");
        expect(isAdministrativeIntentKind(action?.kind)).toBe(true);
        if (operation === 1)
          expect(action?.qualifiers.join(" ")).toContain("Delegatecall uses the caller's storage");
        if (key === "upgradeTo")
          expect(action?.qualifiers.join(" ")).toContain("beacon affecting multiple proxies");
        if (key.startsWith("schedule")) {
          expect(action?.qualifiers.join(" ")).toContain("does not execute the encoded payload");
          expect(action?.arguments).toContainEqual({
            name: "delay",
            type: "uint256",
            value: ((1n << 256n) - 1n).toString(),
          });
        }
        if (key.startsWith("execute"))
          expect(action?.qualifiers.join(" ")).toContain("Readiness, predecessor completion");
        if (key === "cancel")
          expect(action?.arguments.map((argument) => argument.name)).toEqual(["operationId"]);
        expect(JSON.stringify(input)).toBe(original);
        expect(safeTypedData(input)).toEqual(signing);
        expect(network).not.toHaveBeenCalled();
      }
    },
  );

  it.each(upgradeVectors)("refuses truncated or trailing compiler vector $key", ({ data }) => {
    for (const malformed of [data.slice(0, -2), `${data}00`] as Hex[]) {
      const result = explainTransactionIntents(proposal(malformed));
      expect(result.actions[0]?.kind).toBe("contract_call");
      expect(result.actions[0]?.data).toBe(malformed);
      expect(result.structuralComplete).toBe(false);
      expect(
        result.actions[0]?.issues.some((issue) => issue.code === "malformed_admin_calldata"),
      ).toBe(true);
    }
  });

  it.each([
    ["4f1ef286", 2, 1],
    ["9623609d", 3, 2],
    ["01d5062a", 6, 2],
    ["134008d3", 5, 2],
  ] as const)(
    "bounds every dynamic offset/length before decoding %s",
    (selector, count, dynamicIndex) => {
      const head = Array.from({ length: count }, () => W(0));
      const data = (offset: bigint, tail: string) => {
        const words = [...head];
        words[dynamicIndex] = W(offset);
        return `0x${selector}${words.join("")}${tail}` as Hex;
      };
      for (const malformed of [
        data(0n, W(0)), // overlaps head
        data(BigInt(count * 32 - 1), W(0)), // unaligned
        data((1n << 256n) - 1n, W(0)), // huge offset
        data(BigInt(count * 32), ""), // missing length
        data(BigInt(count * 32), W((1n << 256n) - 1n)), // huge length
        data(BigInt(count * 32), `${W(33)}${"00".repeat(32)}`), // incomplete padded span
        data(BigInt(count * 32 + 32), `${W(0)}${W(0)}`), // noncanonical gap
        data(BigInt(count * 32), `${W(1)}01${"00".repeat(30)}01`), // nonzero padding
      ]) {
        const result = explainTransactionIntents(proposal(malformed));
        expect(result.actions[0]).toMatchObject({
          kind: "contract_call",
          data: malformed,
          arguments: [],
        });
        expect(result.structuralComplete).toBe(false);
      }
    },
  );

  it("keeps convincing setup and scheduled execution payloads opaque in ordered nested batches", () => {
    const abi = parseAbi([
      "function upgradeToAndCall(address,bytes)",
      "function schedule(address,uint256,bytes,bytes32,bytes32,uint256)",
      "function execute(address,uint256,bytes,bytes32,bytes32)",
    ]);
    const roleCall: Hex = `0x2f2ff15d${W(0)}${AW(OWNER)}`;
    const setup = encodeFunctionData({
      abi,
      functionName: "upgradeToAndCall",
      args: [OWNER, roleCall],
    });
    const schedule = encodeFunctionData({
      abi,
      functionName: "schedule",
      args: [TARGET, 7n, transfer, `0x${W(0)}`, `0x${W(1)}`, 3600n],
    });
    const execute = encodeFunctionData({
      abi,
      functionName: "execute",
      args: [TARGET, 7n, transfer, `0x${W(0)}`, `0x${W(1)}`],
    });
    const result = explainTransactionIntents(
      proposal(batch(entry(setup) + entry(batch(entry(schedule) + entry(execute, 1)), 1)), 1),
    );
    expect(result.actions.map((action) => [action.path, action.kind])).toEqual([
      [[], "batch"],
      [[0], "upgrade_setup"],
      [[1], "batch"],
      [[1, 0], "timelock_schedule"],
      [[1, 1], "timelock_execute"],
    ]);
    for (const action of result.actions.slice(1))
      expect(action.qualifiers.join(" ")).toContain("Encoded child");
    expect(
      result.actions.some(
        (action) => action.kind === "access_role_grant" || action.kind === "token_transfer",
      ),
    ).toBe(false);
    expect(result.actions[1]?.arguments).toContainEqual({
      name: "setup",
      type: "bytes",
      value: roleCall,
    });
    expect(result.actions[3]?.arguments).toContainEqual({
      name: "value",
      type: "uint256",
      value: "7",
    });
    expect(result.actions[3]?.value).toBe("0");
  });

  it("retains byte, node and depth limits for the new administrative candidates", () => {
    const abi = parseAbi(["function upgradeToAndCall(address,bytes)"]);
    const call = (length: number) =>
      encodeFunctionData({
        abi,
        functionName: "upgradeToAndCall",
        args: [OWNER, `0x${"ab".repeat(length)}`],
      });
    const bounded = call(128 * 1024 - 128);
    expect((bounded.length - 2) / 2).toBe(128 * 1024 - 28);
    expect(explainTransactionIntents(proposal(bounded)).actions[0]?.kind).toBe("upgrade_setup");
    const tooLarge = call(128 * 1024 - 127);
    expect(() => proposal(tooLarge)).toThrow();
    let byteLimited = call(88 * 1024);
    for (let index = 0; index < 3; index++) byteLimited = batch(entry(byteLimited, 1));
    const limited = explainTransactionIntents(proposal(byteLimited, 1));
    expect(limited.structuralComplete).toBe(false);
    expect(
      limited.actions.some((action) => action.issues.some((issue) => issue.code === "byte_limit")),
    ).toBe(true);
    const vector = upgradeVectors.find((fixture) => fixture.key === "upgradeTo");
    if (!vector) throw new Error("Missing compiler vector");
    const nodes = explainTransactionIntents(proposal(batch(entry(vector.data).repeat(128)), 1));
    expect(nodes.structuralComplete).toBe(false);
    expect(nodes.actions).toHaveLength(128);
    let nested = vector.data;
    for (let index = 0; index < 6; index++) nested = batch(entry(nested, 1));
    const depth = explainTransactionIntents(proposal(nested, 1));
    expect(depth.structuralComplete).toBe(false);
    expect(isAdministrativeIntentKind(depth.actions.at(-1)?.kind)).toBe(false);
    expect(depth.actions.at(-1)?.issues.some((issue) => issue.code === "depth_limit")).toBe(true);
  });

  it.each([
    ["0x3659cfe6", `${W(0)}`, "upgrade_implementation"],
    ["0x4f1ef286", `${W(0)}${W(64)}${W(0)}`, "upgrade_setup"],
    ["0x99a88ec4", `${W(0)}${W(0)}`, "upgrade_proxy"],
    ["0x9623609d", `${W(0)}${W(0)}${W(96)}${W(0)}`, "upgrade_proxy_setup"],
    ["0x01d5062a", `${W(0)}${W(0)}${W(192)}${W(0)}${W(0)}${W(0)}${W(0)}`, "timelock_schedule"],
    ["0x134008d3", `${W(0)}${W(0)}${W(160)}${W(0)}${W(0)}${W(0)}`, "timelock_execute"],
    ["0xc4d252f5", `${W(0)}`, "timelock_cancel"],
  ] as const)(
    "preserves zero literals without inventing identity for %s",
    (selector, words, kind) => {
      const result = explainTransactionIntents(proposal(`${selector}${words}`));
      expect(result.actions[0]?.kind).toBe(kind);
      for (const argument of result.actions[0]?.arguments ?? [])
        expect([zeroAddress, "0", "0x", `0x${W(0)}`]).toContain(argument.value);
      expect(result.actions).toHaveLength(1);
      expect(result.actions[0]?.issues).toEqual([]);
    },
  );

  it("does not claim familiar overloads, malformed batch timelocks or forged canonical contexts", () => {
    for (const signature of [
      "function upgradeTo(address,bytes32)",
      "function cancel(uint256)",
      "function scheduleBatch(address[],uint256[],bytes[],bytes32,bytes32,uint256)",
    ]) {
      const abi = parseAbi([signature]);
      const selector = keccak256(`0x${Buffer.from(signature.slice(9)).toString("hex")}`).slice(
        0,
        10,
      );
      expect(
        explainTransactionIntents(proposal(`${selector}${W(0)}` as Hex)).actions[0]?.kind,
      ).toBe("contract_call");
      expect(abi).toHaveLength(1);
    }
    for (const vector of upgradeVectors) {
      const input = proposal(vector.data);
      for (const changed of [
        { ...input, chainId: input.chainId + 1 },
        { ...input, safe: TARGET },
        { ...input, transaction: { ...input.transaction, to: OWNER } },
        { ...input, transaction: { ...input.transaction, data: `${input.transaction.data}00` } },
      ])
        expect(() => explainTransactionIntents(changed)).toThrow();
    }
  });
});
