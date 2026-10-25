import { readFileSync } from "node:fs";
import { z } from "zod";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  analyzeTransaction,
  createProposal,
  decodeFunctionCandidates,
  normalizeContractAbi,
  contractAbiEvidenceSchema,
  type FunctionCandidates,
  type ContractAbiEvidence,
} from "@safu/core";
import { encodeFunctionData, encodePacked, keccak256, parseAbi, zeroAddress, type Hex } from "viem";
import { summarizeTransaction } from "../src/transaction-summary.js";
import { TransactionIntentActions } from "../src/components/TransactionIntentActions.js";
import { SafeActivityDetails } from "../src/components/SafeActivityDetails.js";
import { activityFunctionCandidate } from "../src/activity-interpretation.js";
import { ContactsProvider } from "../src/contacts-context.js";
import {
  cloneImplementationPacket,
  hostileLabel,
  implementation,
  make as implementationProposal,
  owner as implementationOwner,
  target as implementationTarget,
} from "./implementation-abi-fixture.js";

const safe = "0x1111111111111111111111111111111111111111";
const target = "0x2222222222222222222222222222222222222222";
const owner = "0x3333333333333333333333333333333333333333";
const structural = "0x4444444444444444444444444444444444444444";
const role: Hex = `0x${"ab".repeat(32)}`;
const abi = parseAbi([
  "function swapOwner(address prevOwner,address oldOwner,address newOwner)",
  "function claimRewards(uint256 epoch)",
]);
const proposal = (data: Hex, operation: 0 | 1 = 0, value = "0") =>
  createProposal({
    chainId: 1,
    safe,
    transaction: {
      to: target,
      value,
      data,
      operation,
      nonce: "7",
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
    },
  });
const call = proposal(encodeFunctionData({ abi, functionName: "claimRewards", args: [123n] }));
const directory = decodeFunctionCandidates(call.transaction.data, {
  schemaVersion: "safu.function-signatures.v1",
  source: "4byte.directory",
  selector: call.transaction.data.slice(0, 10),
  retrievedAt: "2026-10-17T00:00:00Z",
  complete: true,
  signatures: [{ signature: "claimRewards(uint256)", sourceRecordId: "1" }],
});

function withContact(address: string, run: () => string) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      localStorage: {
        getItem: () =>
          JSON.stringify({
            schemaVersion: "safu.contacts.v1",
            contacts: [{ chainId: 1, address, name: "Saved contact" }],
          }),
      },
    },
  });
  try {
    return run();
  } finally {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  }
}

describe("shared advisory transaction meanings", () => {
  it("gives Safe administrative encodings a consistent summary and named intent without asserting target identity", () => {
    const input = proposal(
      encodeFunctionData({ abi, functionName: "swapOwner", args: [zeroAddress, target, owner] }),
    );
    expect(summarizeTransaction(input)).toMatchObject({
      title: "Replace Safe owner",
      status: "candidate",
    });
    const html = renderToStaticMarkup(<SafeActivityDetails id="details" proposal={input} />);
    expect(html).toContain("Replace Safe owner");
    expect(html).toContain('data-testid="intent-primary-arguments"');
    expect(html).toContain("Owner to replace");
    expect(html).toContain("New owner");
    expect(html).toContain(
      `aria-label="Show full address for ${target}. Owner to replace, argument 2 (address)"`,
    );
    expect(html).toContain(
      `aria-label="Show full address for ${owner}. New owner, argument 3 (address)"`,
    );
    expect(html).toContain(`>${target}</pre>`);
    expect(html).toContain(`>${owner}</pre>`);
    expect(html).not.toContain(`Replace ${target} with ${owner}`);
    expect(html).toContain("target identity is unverified");
    expect(html).toContain('data-testid="activity-transaction-data"');
    expect(html).toContain('data-testid="review-data-label"');
    expect(html).toContain('title="Signed field: data"');
    expect(html).not.toContain("data ·");
    expect(html).not.toContain('data-testid="transaction-explanation"');
    expect(html).toContain(input.safeTxHash);
  });
  const compactAdministrativeCalls = [
    {
      name: "owner addition",
      positions: [1, 2],
      data: encodeFunctionData({
        abi: parseAbi(["function addOwnerWithThreshold(address owner,uint256 threshold)"]),
        functionName: "addOwnerWithThreshold",
        args: [owner, 2n],
      }),
      labels: [
        ["Owner", "address"],
        ["Approval threshold", "uint256"],
      ],
      exact: [owner, "2"],
      omitted: [],
    },
    {
      name: "owner removal",
      positions: [2, 3],
      data: encodeFunctionData({
        abi: parseAbi(["function removeOwner(address prevOwner,address owner,uint256 threshold)"]),
        functionName: "removeOwner",
        args: [structural, owner, 2n],
      }),
      labels: [
        ["Owner", "address"],
        ["Approval threshold", "uint256"],
      ],
      exact: [owner, "2"],
      omitted: [structural],
    },
    {
      name: "owner replacement",
      positions: [2, 3],
      data: encodeFunctionData({
        abi: parseAbi(["function swapOwner(address prevOwner,address oldOwner,address newOwner)"]),
        functionName: "swapOwner",
        args: [structural, target, owner],
      }),
      labels: [
        ["Owner to replace", "address"],
        ["New owner", "address"],
      ],
      exact: [target, owner],
      omitted: [structural],
    },
    {
      name: "threshold change",
      positions: [1],
      data: encodeFunctionData({
        abi: parseAbi(["function changeThreshold(uint256 threshold)"]),
        functionName: "changeThreshold",
        args: [2n],
      }),
      labels: [["Approval threshold", "uint256"]],
      exact: ["2"],
      omitted: [],
    },
    {
      name: "module enable",
      positions: [1],
      data: encodeFunctionData({
        abi: parseAbi(["function enableModule(address module)"]),
        functionName: "enableModule",
        args: [owner],
      }),
      labels: [["Module", "address"]],
      exact: [owner],
      omitted: [],
      note: "Modules can execute through the Safe independently of owner signatures.",
    },
    {
      name: "module disable",
      positions: [2],
      data: encodeFunctionData({
        abi: parseAbi(["function disableModule(address prevModule,address module)"]),
        functionName: "disableModule",
        args: [structural, owner],
      }),
      labels: [["Module", "address"]],
      exact: [owner],
      omitted: [structural],
    },
    {
      name: "guard change",
      positions: [1],
      data: encodeFunctionData({
        abi: parseAbi(["function setGuard(address guard)"]),
        functionName: "setGuard",
        args: [owner],
      }),
      labels: [["Guard", "address"]],
      exact: [owner],
      omitted: [],
    },
    {
      name: "fallback handler change",
      positions: [1],
      data: encodeFunctionData({
        abi: parseAbi(["function setFallbackHandler(address handler)"]),
        functionName: "setFallbackHandler",
        args: [owner],
      }),
      labels: [["Fallback handler", "address"]],
      exact: [owner],
      omitted: [],
    },
    {
      name: "ownership transfer",
      positions: [1],
      data: encodeFunctionData({
        abi: parseAbi(["function transferOwnership(address newOwner)"]),
        functionName: "transferOwnership",
        args: [owner],
      }),
      labels: [["New owner", "address"]],
      exact: [owner],
      omitted: [],
      note: "The target may transfer ownership immediately or start a pending two-step transfer.",
    },
    {
      name: "role grant",
      positions: [1, 2],
      data: encodeFunctionData({
        abi: parseAbi(["function grantRole(bytes32 role,address account)"]),
        functionName: "grantRole",
        args: [role, owner],
      }),
      labels: [
        ["Role", "bytes32"],
        ["Account", "address"],
      ],
      exact: [role, owner],
      omitted: [],
    },
    {
      name: "role revocation",
      positions: [1, 2],
      data: encodeFunctionData({
        abi: parseAbi(["function revokeRole(bytes32 role,address account)"]),
        functionName: "revokeRole",
        args: [role, owner],
      }),
      labels: [
        ["Role", "bytes32"],
        ["Account", "address"],
      ],
      exact: [role, owner],
      omitted: [],
    },
    {
      name: "role renunciation",
      positions: [1, 2],
      data: encodeFunctionData({
        abi: parseAbi(["function renounceRole(bytes32 role,address callerConfirmation)"]),
        functionName: "renounceRole",
        args: [role, owner],
      }),
      labels: [
        ["Role", "bytes32"],
        ["Caller confirmation", "address"],
      ],
      exact: [role, owner],
      omitted: [],
      note: "The caller confirmation parameter identifies the effective caller in OpenZeppelin AccessControl.",
    },
  ] as const;
  it.each(compactAdministrativeCalls)(
    "renders exact named values for $name without structural linked-list arguments",
    ({ data, labels, positions, exact, omitted, ...vector }) => {
      const input = proposal(data);
      const html = renderToStaticMarkup(<SafeActivityDetails id="details" proposal={input} />);
      const primary = html.match(
        /<dl class="intent-arguments decoded-arguments intent-primary-arguments" data-testid="intent-primary-arguments">[\s\S]*?<\/dl>/,
      )?.[0];
      expect(primary).toBeDefined();
      if (!primary) throw new Error("Missing compact administrative values");
      expect(primary.match(/<dt>/g) ?? []).toHaveLength(labels.length);
      for (const [index, [label, type]] of labels.entries()) {
        expect(primary).toContain(`<dt>${label} <small>${type}</small></dt>`);
        const context = `${label}, argument ${positions[index]} (${type})`;
        expect(primary).toContain(`aria-label="${context}. Select exact value to copy."`);
        if (type === "address")
          expect(primary).toContain(
            `aria-label="Show full address for ${exact[index]}. ${context}"`,
          );
      }
      for (const value of exact) expect(primary).toContain(`>${value}</pre>`);
      for (const value of omitted) expect(primary).not.toContain(value);
      if ("note" in vector) expect(html).toContain(vector.note);
      expect(html).toContain('data-testid="review-data"');
      expect(html).toContain(input.transaction.data);
    },
  );
  it("presents compatible generic methods and exact arguments from the same evidence", () => {
    expect(summarizeTransaction(call, { functionEvidence: directory })).toMatchObject({
      title: "claimRewards",
      secondary: "claimRewards(uint256)",
      status: "candidate",
    });
    const html = renderToStaticMarkup(
      <SafeActivityDetails id="details" proposal={call} functionEvidence={directory} />,
    );
    expect(html).toContain("Directory candidate");
    expect(html).toContain("Argument 1");
    expect(html).toContain("<dt>Argument 1 <small>uint256</small></dt>");
    expect(html).toContain("123");
    expect(html).toContain("<dt>Target</dt><dd><code>" + target + "</code></dd>");
    expect(html).toContain("<dt>Source</dt><dd>4byte.directory</dd>");
    expect(html).toContain("<dt>Retrieved at</dt><dd><code>2026-10-17T00:00:00Z</code></dd>");
    expect(html).toContain("<dt>Interpretation</dt><dd><code>claimRewards(uint256)</code></dd>");
    expect(html).not.toContain("<dt>Observed block</dt>");
    expect(html).toContain("effects and current authority are unverified");
  });
  it.each([0, 16, 79, 80, 1024])(
    "preserves %i decoded bytes with length-aware disclosure",
    (length) => {
      const bytes = `0x${"ab".repeat(length)}` as const;
      const input = proposal(
        encodeFunctionData({ abi: parseAbi(["function claimRewards(bytes)"]), args: [bytes] }),
      );
      const evidence = decodeFunctionCandidates(input.transaction.data, {
        schemaVersion: "safu.function-signatures.v1",
        source: "4byte.directory",
        selector: input.transaction.data.slice(0, 10),
        retrievedAt: "2026-10-17T00:00:00Z",
        complete: true,
        signatures: [{ signature: "claimRewards(bytes)", sourceRecordId: "1" }],
      });
      const html = renderToStaticMarkup(
        <TransactionIntentActions
          analysis={analyzeTransaction(input)}
          functionEvidence={evidence}
        />,
      );
      expect(html).toContain(`>${bytes}</pre>`);
      expect(html).toContain("Directory candidate");
      if (length >= 80) {
        expect(html).toContain(`>${length} bytes · Show full value</span>`);
        expect(html).toContain(
          '<details class="decoded-argument-disclosure intent-argument-value">',
        );
        expect(html).not.toContain('intent-argument-value" open');
      } else expect(html).not.toContain("intent-argument-value");
    },
  );

  it("keeps directory addresses exact and locally labeled without inventing argument roles", () => {
    const input = proposal(
      encodeFunctionData({
        abi: parseAbi(["function claimRewards(address,address,bytes)"]),
        args: [owner, target, "0x1234"],
      }),
    );
    const evidence = decodeFunctionCandidates(input.transaction.data, {
      schemaVersion: "safu.function-signatures.v1",
      source: "4byte.directory",
      selector: input.transaction.data.slice(0, 10),
      retrievedAt: "2026-10-17T00:00:00Z",
      complete: true,
      signatures: [{ signature: "claimRewards(address,address,bytes)", sourceRecordId: "1" }],
    });
    const html = withContact(owner, () =>
      renderToStaticMarkup(
        <ContactsProvider>
          <TransactionIntentActions
            analysis={analyzeTransaction(input)}
            functionEvidence={evidence}
          />
        </ContactsProvider>,
      ),
    );
    for (const [index, address] of [owner, target].entries()) {
      expect(html).toContain(
        `aria-label="Show full address for ${address}. Argument ${index + 1} (address)"`,
      );
      expect(html).toContain(`>${address}</pre>`);
      expect(html).toContain(`${address.slice(0, 6)}…${address.slice(-4)}`);
    }
    expect(
      html.match(/<details class="decoded-argument-disclosure decoded-argument-address">/g),
    ).toHaveLength(2);
    expect(html).toContain('aria-label="Saved contact"');
    expect(html).toContain("Argument 1");
    expect(html).toContain("Argument 2");
    expect(html).not.toContain("Recipient");
    expect(html).toContain("Directory candidate");
    expect(html).toContain("4byte.directory");
    expect(html).toContain(">0x1234</pre>");
  });

  it("retains escaped long string data inside the closed disclosure", () => {
    const value = `${"text".repeat(50)}\u202e<end>`;
    const input = proposal(
      encodeFunctionData({ abi: parseAbi(["function describe(string)"]), args: [value] }),
    );
    const evidence = decodeFunctionCandidates(input.transaction.data, {
      schemaVersion: "safu.function-signatures.v1",
      source: "4byte.directory",
      selector: input.transaction.data.slice(0, 10),
      retrievedAt: "2026-10-17T00:00:00Z",
      complete: true,
      signatures: [{ signature: "describe(string)", sourceRecordId: "1" }],
    });
    const html = renderToStaticMarkup(
      <TransactionIntentActions analysis={analyzeTransaction(input)} functionEvidence={evidence} />,
    );
    expect(html).toContain("206 characters · Show full value");
    expect(html).toContain(`${"text".repeat(50)}\\u202e&lt;end&gt;`);
    expect(html).not.toContain("\u202e");
  });

  it("discloses long arrays without dropping any canonical decoded item", () => {
    const values = Array.from({ length: 40 }, (_, index) => BigInt(index));
    const input = proposal(
      encodeFunctionData({ abi: parseAbi(["function amounts(uint256[])"]), args: [values] }),
    );
    const evidence = decodeFunctionCandidates(input.transaction.data, {
      schemaVersion: "safu.function-signatures.v1",
      source: "4byte.directory",
      selector: input.transaction.data.slice(0, 10),
      retrievedAt: "2026-10-17T00:00:00Z",
      complete: true,
      signatures: [{ signature: "amounts(uint256[])", sourceRecordId: "1" }],
    });
    const html = renderToStaticMarkup(
      <TransactionIntentActions analysis={analyzeTransaction(input)} functionEvidence={evidence} />,
    );
    expect(html).toContain("40 items · Show full value");
    for (const value of values) expect(html).toContain(`&quot;${value}&quot;`);
  });

  it("rederives argument values from actual bytes instead of trusting supplied candidate values", () => {
    const forged = structuredClone(directory);
    const argument = forged.candidates[0]?.arguments[0];
    if (!argument) throw new Error("Missing argument fixture");
    argument.value = "999";
    expect(activityFunctionCandidate(call, forged)?.arguments[0]?.value).toBe("123");
  });
  it.each([
    { ...directory, calldataHash: `0x${"ab".repeat(32)}` },
    { ...directory, selector: "0xdeadbeef" },
    { ...directory, complete: false },
    {
      ...directory,
      candidates: [{ signature: "wrongMethod(uint256)", sourceRecordId: "1", arguments: [] }],
    },
  ] satisfies FunctionCandidates[])(
    "refuses mismatched, incomplete or nonmatching display evidence",
    (evidence) => {
      expect(activityFunctionCandidate(call, evidence)).toBeUndefined();
      expect(summarizeTransaction(call, { functionEvidence: evidence }).title).toBe(
        "Contract call",
      );
      expect(
        renderToStaticMarkup(
          <TransactionIntentActions
            analysis={analyzeTransaction(call)}
            functionEvidence={evidence}
          />,
        ),
      ).toBe("");
    },
  );
  it("retains genuine selector collisions rather than choosing the first candidate", () => {
    const bothInput = proposal(`0x42966c68${"00".repeat(32)}`);
    const both = decodeFunctionCandidates(bothInput.transaction.data, {
      schemaVersion: "safu.function-signatures.v1",
      source: "4byte.directory",
      selector: "0x42966c68",
      retrievedAt: "2026-10-17T00:00:00Z",
      complete: true,
      signatures: [
        { signature: "burn(uint256)", sourceRecordId: "1" },
        { signature: "collate_propagate_storage(bytes16)", sourceRecordId: "2" },
      ],
    });
    expect(both.candidates).toHaveLength(2);
    expect(activityFunctionCandidate(bothInput, both)).toBeUndefined();
  });
  it("keeps delegatecall explicit despite a recognizable method", () => {
    const input = proposal(call.transaction.data, 1);
    expect(summarizeTransaction(input, { functionEvidence: directory }).title).toBe("Delegatecall");
    expect(
      renderToStaticMarkup(
        <TransactionIntentActions
          analysis={analyzeTransaction(input)}
          functionEvidence={directory}
        />,
      ),
    ).toContain("Delegatecall: claimRewards");
  });
  it.each([0, 1] as const)(
    "keeps nonzero native value visible for admin and directory operation %s",
    (operation) => {
      const admin = proposal(
        encodeFunctionData({ abi, functionName: "swapOwner", args: [zeroAddress, target, owner] }),
        operation,
        "1000000000000000000",
      );
      const generic = proposal(call.transaction.data, operation, "1000000000000000000");
      for (const input of [admin, generic]) {
        const html = renderToStaticMarkup(
          <TransactionIntentActions
            analysis={analyzeTransaction(input)}
            functionEvidence={directory}
            currency={{ nativeCurrencySymbol: "ETH", nativeCurrencyDecimals: 18 }}
          />,
        );
        expect(html).toContain('data-testid="intent-native-value"');
        expect(html).toContain("1 ETH");
        expect(html.indexOf('data-testid="intent-native-value"')).toBeLessThan(
          html.indexOf("<details"),
        );
        expect(html).toContain(
          operation === 1 ? "Raw value (not forwarded)" : "Attached native value",
        );
      }
    },
  );
});

const accessAbi = parseAbi([
  "function transferOwnership(address newOwner)",
  "function renounceOwnership()",
  "function acceptOwnership()",
  "function grantRole(bytes32 role,address account)",
  "function revokeRole(bytes32 role,address account)",
  "function renounceRole(bytes32 role,address callerConfirmation)",
]);
const accessCalls = [
  [
    encodeFunctionData({ abi: accessAbi, functionName: "transferOwnership", args: [owner] }),
    "Request ownership transfer",
    owner,
  ],
  [
    encodeFunctionData({ abi: accessAbi, functionName: "renounceOwnership" }),
    "Request ownership renunciation",
    "owner-only functionality may become unavailable",
  ],
  [
    encodeFunctionData({ abi: accessAbi, functionName: "acceptOwnership" }),
    "Request ownership acceptance",
    "execution caller",
  ],
  [
    encodeFunctionData({ abi: accessAbi, functionName: "grantRole", args: [role, owner] }),
    "Request role grant",
    role,
  ],
  [
    encodeFunctionData({ abi: accessAbi, functionName: "revokeRole", args: [role, owner] }),
    "Request role revocation",
    role,
  ],
  [
    encodeFunctionData({ abi: accessAbi, functionName: "renounceRole", args: [role, owner] }),
    "Request role renunciation",
    "effective caller",
  ],
] as const;

describe("ownership and role request presentation", () => {
  it.each(accessCalls)("keeps queue and details consistent for %s", (data, title, detail) => {
    const input = proposal(data);
    expect(summarizeTransaction(input)).toMatchObject({ title, status: "candidate" });
    const html = renderToStaticMarkup(<SafeActivityDetails id="details" proposal={input} />);
    expect(html).toContain(title);
    expect(html).toContain(detail);
    expect(html).not.toContain("rather than this Safe");
    expect(html).not.toContain('data-testid="transaction-explanation"');
    expect(html).toContain("target identity is unverified");
    expect(html).toContain(input.safeTxHash);
    expect(html).toContain(input.transaction.data);
    expect(html).not.toContain("DEFAULT_ADMIN_ROLE");
  });
  it("keeps zero-address transfer valid and makes cancellation/rejection ambiguity visible", () => {
    const input = proposal(
      encodeFunctionData({
        abi: accessAbi,
        functionName: "transferOwnership",
        args: [zeroAddress],
      }),
    );
    const html = renderToStaticMarkup(
      <TransactionIntentActions analysis={analyzeTransaction(input)} />,
    );
    expect(html).toContain('data-testid="zero-owner-warning"');
    expect(html).toContain("cancel a pending two-step transfer or be rejected");
    expect(html.indexOf('data-testid="zero-owner-warning"')).toBeLessThan(html.indexOf("<details"));
  });
  it.each(accessCalls)("preserves delegatecall and original bytes for %s", (data) => {
    const input = proposal(data, 1, "19");
    const before = JSON.stringify(input);
    const html = renderToStaticMarkup(<SafeActivityDetails id="details" proposal={input} />);
    expect(summarizeTransaction(input).title).toBe("Delegatecall");
    expect(html).toContain("Delegatecall:");
    expect(html).toContain("Delegatecall runs target code using the Safe");
    expect(html).toContain("Raw value (not forwarded)");
    expect(JSON.stringify(input)).toBe(before);
  });
  it("rejects trailing administrative bytes instead of promoting the request", () => {
    const first = accessCalls[0];
    if (!first) throw new Error("Fixture missing");
    const input = proposal(`${first[0]}00`);
    expect(summarizeTransaction(input).title).toBe("Contract call");
    expect(
      renderToStaticMarkup(<TransactionIntentActions analysis={analyzeTransaction(input)} />),
    ).toBe("");
  });
});

it("retains rebound directory evidence secondarily for an administrative request", () => {
  const input = proposal(
    encodeFunctionData({ abi: accessAbi, functionName: "transferOwnership", args: [owner] }),
  );
  const supplied = decodeFunctionCandidates(input.transaction.data, {
    schemaVersion: "safu.function-signatures.v1",
    source: "4byte.directory",
    selector: input.transaction.data.slice(0, 10),
    retrievedAt: "2026-10-17T00:00:00Z",
    complete: true,
    signatures: [{ signature: "transferOwnership(address)", sourceRecordId: "123" }],
  });
  const argument = supplied.candidates[0]?.arguments[0];
  if (!argument) throw new Error("Missing candidate");
  argument.value = zeroAddress;
  const html = renderToStaticMarkup(
    <TransactionIntentActions analysis={analyzeTransaction(input)} functionEvidence={supplied} />,
  );
  expect(html).toContain("Request ownership transfer");
  expect(html).toContain('data-testid="intent-directory-evidence"');
  expect(html).toContain("transferOwnership(address)");
  expect(html).toContain(owner);
  expect(html).not.toContain(zeroAddress);
  expect(html.indexOf('data-testid="intent-directory-evidence"')).toBeGreaterThan(
    html.indexOf("<details"),
  );
  const refused = renderToStaticMarkup(
    <TransactionIntentActions
      analysis={analyzeTransaction(input)}
      functionEvidence={{ ...supplied, calldataHash: `0x${"aa".repeat(32)}` }}
    />,
  );
  expect(refused).not.toContain('data-testid="intent-directory-evidence"');
  expect(refused).toContain("could not be rebound");
});

it("keeps multiple compatible directory interpretations available without selecting a meaning", () => {
  const input = proposal(`0x42966c68${"00".repeat(32)}`);
  const supplied = decodeFunctionCandidates(input.transaction.data, {
    schemaVersion: "safu.function-signatures.v1",
    source: "4byte.directory",
    selector: "0x42966c68",
    retrievedAt: "2026-10-17T00:00:00Z",
    complete: true,
    signatures: [
      { signature: "burn(uint256)", sourceRecordId: "1" },
      { signature: "collate_propagate_storage(bytes16)", sourceRecordId: "2" },
    ],
  });
  const html = renderToStaticMarkup(
    <TransactionIntentActions analysis={analyzeTransaction(input)} functionEvidence={supplied} />,
  );
  expect(html).toContain("Compatible interpretations");
  expect(html).toContain("burn(uint256)");
  expect(html).toContain("collate_propagate_storage(bytes16)");
  expect(summarizeTransaction(input, { functionEvidence: supplied }).title).toBe("Contract call");
});

it("preserves existing source-associated ABI arguments without treating association as dispatch", () => {
  const input = proposal(
    encodeFunctionData({ abi: accessAbi, functionName: "transferOwnership", args: [owner] }),
  );
  const supplied = contractAbiEvidenceSchema.parse({
    schemaVersion: "safu.contract-abi.v1",
    chainId: input.chainId,
    address: target,
    blockNumber: "123",
    blockHash: `0x${"11".repeat(32)}`,
    runtimeCodeHash: `0x${"22".repeat(32)}`,
    ...normalizeContractAbi(parseAbi(["function transferOwnership(address proposedOwner)"])),
    source: {
      provider: "sourcify",
      matchId: "1",
      runtimeMatch: "exact_match",
      retrievedAt: "2026-10-17T00:00:00Z",
    },
  });
  const html = renderToStaticMarkup(
    <TransactionIntentActions
      analysis={analyzeTransaction(input)}
      frozenContractEvidence={supplied}
    />,
  );
  expect(html).toContain("Request ownership transfer");
  expect(html).toContain('data-testid="intent-contract-evidence"');
  expect(html).toContain("proposedOwner");
  expect(html).toContain(owner);
  expect(html).toContain("does not establish proxy dispatch or effects");
  expect(html.indexOf('data-testid="intent-contract-evidence"')).toBeGreaterThan(
    html.indexOf("<details"),
  );
  for (const invalid of [
    { ...supplied, address: owner },
    { ...supplied, chainId: 2 },
    { ...supplied, abiDigest: `0x${"33".repeat(32)}` },
  ] satisfies ContractAbiEvidence[]) {
    const refused = renderToStaticMarkup(
      <TransactionIntentActions
        analysis={analyzeTransaction(input)}
        frozenContractEvidence={invalid}
      />,
    );
    expect(refused).not.toContain('data-testid="intent-contract-evidence"');
    expect(refused).toContain('data-testid="intent-contract-refusal"');
  }
});

it("labels rebound target ABI evidence without treating its observation as execution authority", () => {
  const supplied = contractAbiEvidenceSchema.parse({
    schemaVersion: "safu.contract-abi.v1",
    chainId: call.chainId,
    address: target,
    blockNumber: "123",
    blockHash: `0x${"11".repeat(32)}`,
    runtimeCodeHash: `0x${"22".repeat(32)}`,
    ...normalizeContractAbi(parseAbi(["function claimRewards(uint256 epoch)"])),
    source: {
      provider: "sourcify",
      matchId: "1",
      runtimeMatch: "exact_match",
      retrievedAt: "2026-10-17T00:00:00Z",
    },
  });
  const render = (evidence: ContractAbiEvidence) =>
    renderToStaticMarkup(
      <TransactionIntentActions
        analysis={analyzeTransaction(call)}
        functionEvidence={{ kind: "contract", evidence }}
      />,
    );
  const html = render(supplied);
  expect(html).toContain("<dt>Source</dt><dd>sourcify</dd>");
  expect(html).toContain("<dt>Observed block</dt><dd><code>123</code></dd>");
  expect(html).not.toContain("<dt>Retrieved at</dt>");
  expect(html).toContain("<dt>Interpretation</dt><dd><code>claimRewards(uint256)</code></dd>");
  expect(html).toContain(`<dt>Source-associated target</dt><dd><code>${target}</code></dd>`);
  expect(html).toContain(
    `<dt>Target runtime hash</dt><dd><code>${supplied.runtimeCodeHash}</code></dd>`,
  );
  expect(html).toContain(`<dt>ABI digest</dt><dd><code>${supplied.abiDigest}</code></dd>`);
  expect(html).toContain(
    `<dt>Observed block</dt><dd><code>123</code> · <code>${supplied.blockHash}</code></dd>`,
  );
  expect(html).toContain("effects and current authority are unverified");
  expect(html).toContain("<dt>epoch <small>Argument 1 · uint256</small></dt>");
  expect(html).toContain('aria-label="epoch, argument 1 (uint256). Select exact value to copy."');
  expect(html).toContain(">123</pre>");
  expect(render({ ...supplied, chainId: 2 })).toBe("");
  expect(render({ ...supplied, address: owner })).toBe("");
});

it("shows exact clone provenance with rebound implementation arguments", () => {
  const input = implementationProposal();
  const evidence = {
    kind: "implementation" as const,
    evidence: cloneImplementationPacket(),
  };
  const html = renderToStaticMarkup(
    <TransactionIntentActions analysis={analyzeTransaction(input)} functionEvidence={evidence} />,
  );
  expect(html).toContain("Implementation ABI candidate");
  expect(html).toContain('data-testid="intent-implementation-provenance"');
  expect(html).toContain("Canonical ERC-1167 runtime observed at this block");
  expect(html).toContain(implementationTarget);
  expect(html).toContain(implementation);
  expect(html).toContain(implementationOwner);
  expect(html).toContain(evidence.evidence.targetRuntimeCode);
  expect(html).toContain(`<dt>Signed target</dt><dd><code>${implementationTarget}</code></dd>`);
  expect(html).toContain(`<dt>Recorded implementation</dt><dd><code>${implementation}</code></dd>`);
  expect(html).toContain(
    `<dt>ABI digest</dt><dd><code>${evidence.evidence.implementationAbi.abiDigest}</code></dd>`,
  );
  expect(html).toContain("<dt>Source</dt><dd>sourcify</dd>");
  expect(html).toContain("<dt>Observed block</dt><dd><code>123</code></dd>");
  expect(html).toContain(
    `<dt>Observed block</dt><dd><code>${evidence.evidence.blockNumber}</code> · <code>${evidence.evidence.blockHash}</code></dd>`,
  );
  expect(html).toContain(
    `<dt>Sourcify match</dt><dd><code>${evidence.evidence.implementationAbi.source.matchId}</code></dd>`,
  );
  expect(html).toContain("Later code, behavior, effects and authority remain unverified");
  expect(html).toContain("<dt>quantity <small>Argument 2 · uint256</small></dt>");
  expect(html).toContain(
    'aria-label="quantity, argument 2 (uint256). Select exact value to copy."',
  );
  const escapedLabel = "&lt;img src=x onerror=alert(1)&gt;";
  expect(html).toContain(`<dt>${escapedLabel} <small>Argument 1 · address</small></dt>`);
  expect(html).toContain(
    `aria-label="Show full address for ${implementationOwner}. ${escapedLabel}, argument 1 (address)"`,
  );
  expect(html).not.toContain(hostileLabel);
  expect(html).not.toContain("<img");
});

it.each(["", "   ", "é".repeat(32), "مستلم"])(
  "preserves bounded ABI labels or uses a positional fallback for %j",
  (name) => {
    const evidence = contractAbiEvidenceSchema.parse({
      schemaVersion: "safu.contract-abi.v1",
      chainId: call.chainId,
      address: target,
      blockNumber: "123",
      blockHash: `0x${"11".repeat(32)}`,
      runtimeCodeHash: `0x${"22".repeat(32)}`,
      ...normalizeContractAbi([
        { type: "function", name: "claimRewards", inputs: [{ type: "uint256", name }] },
      ]),
      source: {
        provider: "sourcify",
        matchId: "1",
        runtimeMatch: "exact_match",
        retrievedAt: "2026-10-17T00:00:00Z",
      },
    });
    const before = JSON.stringify({ call, evidence });
    const html = renderToStaticMarkup(
      <TransactionIntentActions
        analysis={analyzeTransaction(call)}
        functionEvidence={{ kind: "contract", evidence }}
      />,
    );
    const label = name.trim() ? `${name}, argument 1` : "Argument 1";
    expect(html).toContain(
      name.trim()
        ? `<dt>${name} <small>Argument 1 · uint256</small></dt>`
        : "<dt>Argument 1 <small>uint256</small></dt>",
    );
    expect(html).toContain(`aria-label="${label} (uint256). Select exact value to copy."`);
    expect(html).toContain(">123</pre>");
    expect(html).toContain("Target ABI candidate");
    expect(JSON.stringify({ call, evidence })).toBe(before);
  },
);

it("keeps duplicate ABI names distinct by canonical position without changing values", () => {
  const input = proposal(
    encodeFunctionData({
      abi: parseAbi(["function claimRewards(uint256,uint256,uint256)"]),
      args: [7n, 11n, 19n],
    }),
  );
  const evidence = contractAbiEvidenceSchema.parse({
    schemaVersion: "safu.contract-abi.v1",
    chainId: input.chainId,
    address: target,
    blockNumber: "123",
    blockHash: `0x${"11".repeat(32)}`,
    runtimeCodeHash: `0x${"22".repeat(32)}`,
    ...normalizeContractAbi([
      {
        type: "function",
        name: "claimRewards",
        inputs: [
          { type: "uint256", name: "quantity" },
          { type: "uint256", name: "quantity" },
          { type: "uint256" },
        ],
      },
    ]),
    source: {
      provider: "sourcify",
      matchId: "1",
      runtimeMatch: "exact_match",
      retrievedAt: "2026-10-17T00:00:00Z",
    },
  });
  const html = renderToStaticMarkup(
    <TransactionIntentActions
      analysis={analyzeTransaction(input)}
      functionEvidence={{ kind: "contract", evidence }}
    />,
  );
  for (const position of [1, 2]) {
    expect(html).toContain(`<dt>quantity <small>Argument ${position} · uint256</small></dt>`);
    expect(html).toContain(
      `aria-label="quantity, argument ${position} (uint256). Select exact value to copy."`,
    );
  }
  expect(html).toContain("<dt>Argument 3 <small>uint256</small></dt>");
  expect(html).toContain('aria-label="Argument 3 (uint256). Select exact value to copy."');
  const values = [...html.matchAll(/>(\d+)<\/pre>/g)].map((match) => match[1]);
  expect(values).toEqual(["7", "11", "19"]);
  const partial = renderToStaticMarkup(
    <TransactionIntentActions
      analysis={analyzeTransaction(input)}
      functionEvidence={{ kind: "contract", evidence: { ...evidence, complete: false } }}
    />,
  );
  expect(partial).toBe("");
});

it("does not promote conflicting ABI label variants to a named primary interpretation", () => {
  const evidence = contractAbiEvidenceSchema.parse({
    schemaVersion: "safu.contract-abi.v1",
    chainId: call.chainId,
    address: target,
    blockNumber: "123",
    blockHash: `0x${"11".repeat(32)}`,
    runtimeCodeHash: `0x${"22".repeat(32)}`,
    ...normalizeContractAbi([
      { type: "function", name: "claimRewards", inputs: [{ type: "uint256", name: "epoch" }] },
      { type: "function", name: "claimRewards", inputs: [{ type: "uint256", name: "quantity" }] },
    ]),
    source: {
      provider: "sourcify",
      matchId: "1",
      runtimeMatch: "exact_match",
      retrievedAt: "2026-10-17T00:00:00Z",
    },
  });
  const html = renderToStaticMarkup(
    <TransactionIntentActions
      analysis={analyzeTransaction(call)}
      functionEvidence={{ kind: "contract", evidence }}
    />,
  );
  expect(html).toContain("Compatible interpretations");
  const evidenceStart = html.indexOf('<details class="disclosure intent-evidence">');
  expect(evidenceStart).toBeGreaterThan(0);
  const primary = html.slice(0, evidenceStart);
  expect(primary).not.toContain('<dl class="intent-arguments decoded-arguments">');
  expect(html).toContain("epoch");
  expect(html).toContain("quantity");
});

const upgradeFixtures = z
  .array(
    z.object({
      key: z.string(),
      data: z.templateLiteral(["0x", z.string()]).transform((value): Hex => value),
    }),
  )
  .parse(
    JSON.parse(
      readFileSync(
        new URL(
          "../../../packages/core/test/fixtures/upgrade-timelock-intents.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ),
  );
const upgradeTitles: Record<string, string> = {
  upgradeTo: "Request implementation upgrade",
  upgradeToAndCall: "Request upgrade and setup call",
  upgrade: "Request proxy upgrade",
  upgradeAndCall: "Request proxy upgrade and setup call",
  schedule: "Request timelock scheduling",
  execute: "Request timelock execution",
  cancel: "Request timelock cancellation",
};
describe("compact upgrade and timelock interpretations", () => {
  it.each(upgradeFixtures)(
    "keeps $key request qualifications visible and exact arguments disclosed",
    ({ key, data }) => {
      const input = proposal(data, 0, "19");
      const title = upgradeTitles[key.split("-", 1)[0] ?? ""];
      expect(title).toBeDefined();
      const summary = summarizeTransaction(input);
      expect(summary).toMatchObject({ title, status: "candidate" });
      expect(summary.secondary?.length ?? 0).toBeLessThan(200);
      const html = renderToStaticMarkup(
        <SafeActivityDetails id="upgrade-details" proposal={input} />,
      );
      expect(html).toContain(title);
      expect(html).toContain('data-testid="intent-critical-warning"');
      expect(html.indexOf('data-testid="intent-critical-warning"')).toBeLessThan(
        html.indexOf("<details"),
      );
      expect(html).toContain('data-testid="intent-exact-arguments"');
      expect(html).toContain(keccak256(data));
      expect(html).toContain(input.safeTxHash);
      expect(html).toContain(data);
      expect(html).not.toContain("rather than this Safe");
      if (key === "upgradeTo") expect(html).toContain("beacon affecting multiple proxies");
      if (key.startsWith("schedule"))
        expect(html).toContain("does not execute the encoded payload");
      if (key.startsWith("execute")) expect(html).toContain("Readiness, predecessor completion");
      if (key === "cancel") expect(html).toContain("Only an operation ID is encoded");
    },
  );

  it("shows setup only as a byte count and selector outside interpretation evidence", () => {
    const data = encodeFunctionData({
      abi: parseAbi(["function upgradeToAndCall(address,bytes)"]),
      functionName: "upgradeToAndCall",
      args: [owner, `0xa9059cbb${"ab".repeat(8192)}`],
    });
    const html = renderToStaticMarkup(
      <TransactionIntentActions analysis={analyzeTransaction(proposal(data))} />,
    );
    const preview = html.slice(0, html.indexOf("<details"));
    expect(preview).toContain("8196 encoded bytes");
    expect(preview).toContain("selector 0xa9059cbb");
    expect(preview).not.toContain("abababababababab");
    expect(preview).not.toContain("Transfer tokens");
    expect(preview).toContain("setup code may run in proxy storage");
    expect(html).toContain(`0xa9059cbb${"ab".repeat(8192)}`);
    const delegated = renderToStaticMarkup(
      <TransactionIntentActions analysis={analyzeTransaction(proposal(data, 1))} />,
    );
    expect(delegated.slice(0, delegated.indexOf("<details"))).toContain(
      "Delegatecall uses the caller&#x27;s storage",
    );
  });

  it("annotates declared addresses while keeping address-shaped bytes opaque and chain-scoped", () => {
    const upgradeAbi = parseAbi(["function upgradeToAndCall(address implementation,bytes setup)"]);
    const addressArgument = proposal(
      encodeFunctionData({
        abi: upgradeAbi,
        functionName: "upgradeToAndCall",
        args: [owner, "0x1234"],
      }),
    );
    const payloadOnly = proposal(
      encodeFunctionData({
        abi: upgradeAbi,
        functionName: "upgradeToAndCall",
        args: ["0x4444444444444444444444444444444444444444", owner],
      }),
    );
    const otherChain = createProposal({
      chainId: 10,
      safe: payloadOnly.safe,
      transaction: payloadOnly.transaction,
    });
    const render = (input: ReturnType<typeof proposal>) =>
      withContact(owner, () =>
        renderToStaticMarkup(
          <ContactsProvider>
            <TransactionIntentActions analysis={analyzeTransaction(input)} />
          </ContactsProvider>,
        ),
      );

    const actualAddress = render(addressArgument);
    expect(actualAddress).toContain("Saved contact");
    expect(actualAddress).toContain(owner);
    expect(render(payloadOnly)).not.toContain("Saved contact");
    expect(render(otherChain)).not.toContain("Saved contact");
  });

  it("retains source ABI and directory alternatives secondarily, rederives args and refuses context substitution", () => {
    const upgradeAbi = parseAbi([
      "function upgradeToAndCall(address nextImplementation,bytes opaqueSetup)",
    ]);
    const data = encodeFunctionData({
      abi: upgradeAbi,
      functionName: "upgradeToAndCall",
      args: [owner, "0x12345678"],
    });
    const input = proposal(data);
    const upgradeDirectory = decodeFunctionCandidates(data, {
      schemaVersion: "safu.function-signatures.v1",
      source: "4byte.directory",
      selector: data.slice(0, 10),
      retrievedAt: "2026-10-17T00:00:00Z",
      complete: true,
      signatures: [{ signature: "upgradeToAndCall(address,bytes)", sourceRecordId: "7" }],
    });
    const argument = upgradeDirectory.candidates[0]?.arguments[0];
    if (!argument) throw new Error("Missing directory candidate");
    argument.value = zeroAddress;
    const frozen = contractAbiEvidenceSchema.parse({
      schemaVersion: "safu.contract-abi.v1",
      chainId: 1,
      address: target,
      blockNumber: "123",
      blockHash: `0x${"11".repeat(32)}`,
      runtimeCodeHash: `0x${"22".repeat(32)}`,
      ...normalizeContractAbi(upgradeAbi),
      source: {
        provider: "sourcify",
        matchId: "1",
        runtimeMatch: "exact_match",
        retrievedAt: "2026-10-17T00:00:00Z",
      },
    });
    const html = renderToStaticMarkup(
      <TransactionIntentActions
        analysis={analyzeTransaction(input)}
        functionEvidence={upgradeDirectory}
        frozenContractEvidence={frozen}
      />,
    );
    expect(html).toContain('data-testid="intent-contract-evidence"');
    expect(html).toContain('data-testid="intent-directory-evidence"');
    expect(html).toContain("nextImplementation");
    expect(html).toContain("opaqueSetup");
    expect(html).toContain("0x12345678");
    expect(html).not.toContain(zeroAddress);
    for (const invalid of [
      { ...frozen, chainId: 2 },
      { ...frozen, address: owner },
      { ...frozen, abiDigest: `0x${"33".repeat(32)}` },
    ] satisfies ContractAbiEvidence[]) {
      expect(
        renderToStaticMarkup(
          <TransactionIntentActions
            analysis={analyzeTransaction(input)}
            frozenContractEvidence={invalid}
          />,
        ),
      ).toContain('data-testid="intent-contract-refusal"');
    }
  });
});

const timelockDisplayAbi = parseAbi([
  "function schedule(address,uint256,bytes,bytes32,bytes32,uint256)",
  "function execute(address,uint256,bytes,bytes32,bytes32)",
]);
function timelockDisplayProposal(delay: bigint, innerValue = 1000000000000000000n) {
  return proposal(
    encodeFunctionData({
      abi: timelockDisplayAbi,
      functionName: "schedule",
      args: [
        owner,
        innerValue,
        "0x12345678",
        `0x${"00".repeat(32)}`,
        `0x${"11".repeat(32)}`,
        delay,
      ],
    }),
    0,
    "2000000000000000000",
  );
}

describe("human-readable timelock request units", () => {
  const ethCurrency = { nativeCurrencySymbol: "ETH", nativeCurrencyDecimals: 18 };
  it("distinguishes one encoded ETH and a two-day delay from two attached ETH while preserving exact disclosures", () => {
    const input = timelockDisplayProposal(172800n);
    const html = renderToStaticMarkup(
      <TransactionIntentActions analysis={analyzeTransaction(input)} currency={ethCurrency} />,
    );
    const visible = html.slice(0, html.indexOf("<details"));
    expect(visible).toContain("· 1 ETH ·");
    expect(visible).toContain("delay 2 days");
    expect(visible).toContain("Attached native value");
    expect(visible).toContain("2 ETH");
    expect(visible).not.toContain("1000000000000000000");
    expect(visible).not.toContain("172800");
    expect(visible).toContain("does not execute the encoded payload");
    expect(html.slice(html.indexOf("<details"))).toContain("1000000000000000000");
    expect(html.slice(html.indexOf("<details"))).toContain("172800");
    expect(html).toContain(keccak256(input.transaction.data));
  });
  it.each([
    [86400n, "1 day"],
    [3600n, "1 hour"],
    [7200n, "2 hours"],
    [60n, "1 minute"],
    [120n, "2 minutes"],
    [61n, "61 seconds"],
    [86400n * (1n << 200n), `${1n << 200n} days`],
    [0n, "0 seconds"],
    [1n, "1 second"],
    [(1n << 256n) - 1n, `${(1n << 256n) - 1n} seconds`],
  ] as const)("renders delay %s without approximating seconds", (delay, expected) => {
    const html = renderToStaticMarkup(
      <TransactionIntentActions
        analysis={analyzeTransaction(timelockDisplayProposal(delay))}
        currency={ethCurrency}
      />,
    );
    expect(html.slice(0, html.indexOf("<details"))).toContain(`delay ${expected}`);
    expect(html).toContain(delay.toString());
  });
  it("formats exact fractional units and another chain currency using the supplied decimals", () => {
    const html = renderToStaticMarkup(
      <TransactionIntentActions
        analysis={analyzeTransaction(timelockDisplayProposal(90n, 1234567n))}
        currency={{ nativeCurrencySymbol: "LOCAL", nativeCurrencyDecimals: 6 }}
      />,
    );
    expect(html.slice(0, html.indexOf("<details"))).toContain("· 1.234567 LOCAL ·");
    expect(html.slice(0, html.indexOf("<details"))).toContain("delay 90 seconds");
  });
  it("falls back to exact base units when no currency metadata is available", () => {
    const html = renderToStaticMarkup(
      <TransactionIntentActions analysis={analyzeTransaction(timelockDisplayProposal(172800n))} />,
    );
    expect(html.slice(0, html.indexOf("<details"))).toContain(
      "1000000000000000000 native base units",
    );
    expect(html.slice(0, html.indexOf("<details"))).toContain("delay 2 days");
    expect(html).not.toContain(" ETH");
  });
  it("formats the encoded execution value without inventing a delay or execution readiness", () => {
    const input = proposal(
      encodeFunctionData({
        abi: timelockDisplayAbi,
        functionName: "execute",
        args: [owner, 1000000000000000001n, "0x", `0x${"00".repeat(32)}`, `0x${"11".repeat(32)}`],
      }),
      1,
    );
    const html = renderToStaticMarkup(
      <TransactionIntentActions analysis={analyzeTransaction(input)} currency={ethCurrency} />,
    );
    const visible = html.slice(0, html.indexOf("<details"));
    expect(visible).toContain("1.000000000000000001 ETH");
    expect(visible).not.toContain("delay ");
    expect(visible).toContain("Readiness, predecessor completion");
    expect(visible).toContain("Delegatecall uses the caller&#x27;s storage");
  });
  it.each([false, true])(
    "keeps opaque encoded timelock units and qualifications in the action overview (embedded %s)",
    (embeddedBatch) => {
      const inner = timelockDisplayProposal(172800n).transaction.data;
      const packed = encodePacked(
        ["uint8", "address", "uint256", "uint256", "bytes"],
        [0, target, 0n, BigInt((inner.length - 2) / 2), inner],
      );
      const batchData = encodeFunctionData({
        abi: parseAbi(["function multiSend(bytes)"]),
        functionName: "multiSend",
        args: [packed],
      });
      const html = renderToStaticMarkup(
        <TransactionIntentActions
          analysis={analyzeTransaction(proposal(batchData, 1))}
          currency={ethCurrency}
          embeddedBatch={embeddedBatch}
        />,
      );
      expect(html).toContain("Action overview");
      expect(html).toContain("· 1 ETH ·");
      expect(html).toContain("delay 2 days");
      expect(html).toContain("Encoded child; parent wrapper behavior is unverified");
    },
  );
  it("does not format a malformed or forged request as a valid timelock intent", () => {
    const input = timelockDisplayProposal(172800n);
    const malformed = proposal(`${input.transaction.data}00`);
    expect(
      renderToStaticMarkup(
        <TransactionIntentActions
          analysis={analyzeTransaction(malformed)}
          currency={ethCurrency}
        />,
      ),
    ).toBe("");
    expect(() =>
      renderToStaticMarkup(
        <TransactionIntentActions
          analysis={analyzeTransaction({ ...input, safeTxHash: `0x${"ff".repeat(32)}` })}
          currency={ethCurrency}
        />,
      ),
    ).toThrow();
  });
});

it("gives an Activity candidate a call-and-target lead without changing Review or its provenance", () => {
  const analysis = analyzeTransaction(call);
  const before = JSON.stringify(analysis);
  const render = (variant: "review" | "activity") =>
    renderToStaticMarkup(
      <TransactionIntentActions
        analysis={analysis}
        functionEvidence={directory}
        variant={variant}
      />,
    );
  const activity = render("activity");
  expect(activity).toContain('data-testid="activity-call-lead"');
  expect(activity).toContain("<span>Call</span><strong>claimRewards</strong><span>on</span>");
  expect(activity).toContain(`${target.slice(0, 6)}…${target.slice(-4)}`);
  expect(activity).toContain("Directory candidate");
  expect(activity).toContain("Interpretation evidence");
  expect(activity).toContain("4byte.directory");
  expect(activity).toContain("Argument 1");
  expect(activity).toContain("uint256");
  expect(activity).toContain(">123</pre>");
  expect(render("review")).not.toContain('data-testid="activity-call-lead"');
  expect(JSON.stringify(analysis)).toBe(before);
  const incomplete = { ...directory, complete: false };
  expect(
    renderToStaticMarkup(
      <TransactionIntentActions
        analysis={analysis}
        functionEvidence={incomplete}
        variant="activity"
      />,
    ),
  ).not.toContain('data-testid="activity-call-lead"');
});
