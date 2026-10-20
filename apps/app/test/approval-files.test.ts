import { beforeAll, describe, expect, it, vi } from "vitest";
import { createProposal, safeTypedData, type OwnerSignature } from "@safu/core";
import { mnemonicToAccount, privateKeyToAccount } from "viem/accounts";
import { numberToHex, zeroAddress } from "viem";
import {
  mergeApprovalEntries,
  readApprovalFiles,
  verifyApprovalFiles,
  type ApprovalFile,
} from "../src/components/approval-files.js";
import { createProposalApprovalHandoff } from "../src/proposal-approval-handoff.js";

// Public Anvil development accounts only. Never fund these on a public chain.
const mnemonic = "test test test test test test test test test test test junk";
const one = mnemonicToAccount(mnemonic, { addressIndex: 1 });
const two = mnemonicToAccount(mnemonic, { addressIndex: 2 });
const three = mnemonicToAccount(mnemonic, { addressIndex: 3 });
const owners = [one.address, two.address];
const threeOwners = [one.address, two.address, three.address];
const proposal = createProposal({
  chainId: 31337,
  safe: "0x4444444444444444444444444444444444444444",
  transaction: {
    to: one.address,
    value: "1",
    data: "0x",
    operation: 0,
    nonce: "0",
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
  },
});
let first: OwnerSignature;
let second: OwnerSignature;
let third: OwnerSignature;
beforeAll(async () => {
  first = { owner: one.address, signature: await one.signTypedData(safeTypedData(proposal)) };
  second = { owner: two.address, signature: await two.signTypedData(safeTypedData(proposal)) };
  third = { owner: three.address, signature: await three.signTypedData(safeTypedData(proposal)) };
});
function textFile(
  text: string,
  name = "approval.json",
  size = new TextEncoder().encode(text).byteLength,
) {
  return { name, size, text: vi.fn(async () => text) };
}
const file = (entries: readonly OwnerSignature[], name?: string) =>
  textFile(JSON.stringify(entries), name);

describe("bounded local approval file reads", () => {
  it("accepts the 16-file boundary and rejects a seventeenth before reading", async () => {
    const files = Array.from({ length: 16 }, () => textFile("[]"));
    expect(await readApprovalFiles(proposal, files, () => true)).toHaveLength(16);
    const extra = Array.from({ length: 17 }, () => textFile("[]"));
    await expect(readApprovalFiles(proposal, extra, () => true)).rejects.toThrow(/16/);
    expect(extra.every((entry) => entry.text.mock.calls.length === 0)).toBe(true);
  });
  it("checks cumulative declared sizes before reading any file", async () => {
    const files = [textFile("[]", "one.json", 700_000), textFile("[]", "two.json", 400_000)];
    await expect(readApprovalFiles(proposal, files, () => true)).rejects.toThrow(/1 MiB/);
    expect(files.every((entry) => entry.text.mock.calls.length === 0)).toBe(true);
  });
  it("accepts exact 1 MiB and rejects actual size despite understated metadata", async () => {
    const exact = textFile("[]" + " ".repeat(1_048_574));
    expect(await readApprovalFiles(proposal, [exact], () => true)).toEqual([[]]);
    const oversized = textFile("[]" + " ".repeat(1_048_575), "size-lied.json", 2);
    await expect(readApprovalFiles(proposal, [oversized], () => true)).rejects.toThrow(/1 MiB/);
  });
  it("bounds actual cumulative UTF-8 bytes rather than only UTF-16 length", async () => {
    const files = [
      textFile("[]" + " ".repeat(600_000)),
      textFile('"' + "é".repeat(250_000) + '"', "utf8.json", 1),
    ];
    await expect(readApprovalFiles(proposal, files, () => true)).rejects.toThrow(/1 MiB/);
  });
  it("accepts 256 raw entries but rejects 257 across individually smaller files", async () => {
    const entries = Array.from({ length: 256 }, () => first);
    expect((await readApprovalFiles(proposal, [file(entries)], () => true))[0]).toHaveLength(256);
    await expect(
      readApprovalFiles(
        proposal,
        [file(entries.slice(0, 128)), file([...entries.slice(128), second])],
        () => true,
      ),
    ).rejects.toThrow(/256/);
  });
  it.each(["not JSON", "{}", '[{"owner":"bad","signature":"bad"}]'])(
    "refuses malformed input %s",
    async (text) => {
      await expect(readApprovalFiles(proposal, [textFile(text)], () => true)).rejects.toThrow();
    },
  );
  it("visibly escapes unsafe file-name characters in refusals", async () => {
    const name = "peer\u202ejson\nfile";
    const failure = readApprovalFiles(proposal, [textFile("not JSON", name)], () => true);
    await expect(failure).rejects.toThrow("peer\\u202ejson\\u000afile is not valid JSON");
    await expect(failure).rejects.not.toThrow(name);
  });
  it("accepts strict same-proposal handoffs and refuses foreign, hybrid and duplicate envelopes", async () => {
    const handoff = createProposalApprovalHandoff(proposal, [first]);
    expect(
      await readApprovalFiles(proposal, [textFile(JSON.stringify(handoff))], () => true),
    ).toEqual([[first]]);
    const foreign = createProposal({
      chainId: proposal.chainId,
      safe: proposal.safe,
      transaction: { ...proposal.transaction, value: "2" },
    });
    await expect(
      readApprovalFiles(
        proposal,
        [textFile(JSON.stringify({ ...handoff, proposal: foreign }), "foreign.json")],
        () => true,
      ),
    ).rejects.toThrow(/different proposal/);
    await expect(
      readApprovalFiles(
        proposal,
        [textFile(JSON.stringify({ ...handoff, extra: true }), "hybrid.json")],
        () => true,
      ),
    ).rejects.toThrow(/array or a proposal handoff/);
    await expect(
      readApprovalFiles(
        proposal,
        [textFile(JSON.stringify({ ...handoff, approvals: [first, first] }), "duplicate.json")],
        () => true,
      ),
    ).rejects.toThrow(/array or a proposal handoff/);
  });
  it("counts handoff approvals inside the unchanged 256-entry aggregate ceiling", async () => {
    const entries = Array.from({ length: 256 }, () => first);
    const handoff = createProposalApprovalHandoff(proposal, [second]);
    await expect(
      readApprovalFiles(
        proposal,
        [file(entries), textFile(JSON.stringify(handoff), "peer-handoff.json")],
        () => true,
      ),
    ).rejects.toThrow(/256/);
  });
  it("stops after a held read becomes stale without starting another read", async () => {
    let release: ((value: string) => void) | undefined;
    let current = true;
    const held: ApprovalFile = {
      name: "held.json",
      size: 2,
      text: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    };
    const next = textFile("[]");
    const pending = readApprovalFiles(proposal, [held, next], () => current);
    current = false;
    release?.("[]");
    await expect(pending).rejects.toThrow(/no longer active/);
    expect(next.text).not.toHaveBeenCalled();
  });
  it("reports unreadable files without reading later files", async () => {
    const broken: ApprovalFile = {
      name: "broken.json",
      size: 2,
      text: async () => {
        throw Error("Synthetic read error");
      },
    };
    const next = textFile("[]");
    await expect(readApprovalFiles(proposal, [broken, next], () => true)).rejects.toThrow(
      /Could not read broken.json/,
    );
    expect(next.text).not.toHaveBeenCalled();
  });
});

describe("atomic local approval verification", () => {
  it("merges two overlapping peer handoffs to the same deterministic collection in either order", async () => {
    const handoffAB = textFile(
      JSON.stringify(createProposalApprovalHandoff(proposal, [first, second])),
      "peer-ab.json",
    );
    const handoffAC = textFile(
      JSON.stringify(createProposalApprovalHandoff(proposal, [first, third])),
      "peer-ac.json",
    );
    const firstOrder = await verifyApprovalFiles(
      proposal,
      [handoffAB, handoffAC],
      threeOwners,
      () => true,
    );
    const secondOrder = await verifyApprovalFiles(
      proposal,
      [handoffAC, handoffAB],
      threeOwners,
      () => true,
    );
    expect(firstOrder).toEqual(secondOrder);
    expect(firstOrder.map((entry) => entry.owner)).toEqual(
      [...threeOwners].sort((left, right) => (BigInt(left) < BigInt(right) ? -1 : 1)),
    );
  });
  it("verifies multiple owners, deduplicates cross-file repeats and preserves earlier entries", async () => {
    const incoming = await verifyApprovalFiles(
      proposal,
      [file([second, first]), file([first])],
      owners,
      () => true,
    );
    expect(incoming).toHaveLength(2);
    expect(new Set(incoming.map((entry) => entry.owner))).toEqual(new Set(owners));
    expect(
      mergeApprovalEntries([first], incoming).find((entry) => entry.owner === first.owner),
    ).toBe(first);
  });
  it("reads all input before signature recovery and rejects the entire action on a malformed later file", async () => {
    const changedProposal = createProposal({
      chainId: proposal.chainId,
      safe: proposal.safe,
      transaction: { ...proposal.transaction, value: "2" },
    });
    await expect(
      verifyApprovalFiles(
        changedProposal,
        [file([first]), textFile("not JSON", "later.json")],
        owners,
        () => true,
      ),
    ).rejects.toThrow(/later.json is not valid JSON/);
  });
  it("does not hide an invalid later duplicate behind an already valid owner", async () => {
    const changed = createProposal({
      chainId: proposal.chainId + 1,
      safe: proposal.safe,
      transaction: proposal.transaction,
    });
    const wrong: OwnerSignature = {
      owner: one.address,
      signature: await one.signTypedData(safeTypedData(changed)),
    };
    await expect(
      verifyApprovalFiles(
        proposal,
        [file([first]), file([wrong], "wrong-domain.json")],
        owners,
        () => true,
      ),
    ).rejects.toThrow(/wrong-domain.json has an invalid/);
  });
  it("rejects duplicate owners within one file and removed owners", async () => {
    await expect(
      verifyApprovalFiles(proposal, [file([first, first])], owners, () => true),
    ).rejects.toThrow(/duplicate/);
    await expect(
      verifyApprovalFiles(proposal, [file([second])], [one.address], () => true),
    ).rejects.toThrow(/non-owner/);
  });
  it("allows queued cancellation before verifying the next parsed file", async () => {
    // Warm the real recovery module so a lazy import cannot accidentally yield.
    await verifyApprovalFiles(proposal, [file([first])], owners, () => true);
    const changed = createProposal({
      chainId: proposal.chainId + 1,
      safe: proposal.safe,
      transaction: proposal.transaction,
    });
    const invalid: OwnerSignature = {
      owner: one.address,
      signature: await one.signTypedData(safeTypedData(changed)),
    };
    let active = true;
    let cancellation: ReturnType<typeof setTimeout> | undefined;
    const later = file([invalid], "should-not-be-verified.json");
    const last: ApprovalFile = {
      ...later,
      text: async () => {
        cancellation = setTimeout(() => {
          active = false;
        }, 0);
        return later.text();
      },
    };
    try {
      await expect(
        verifyApprovalFiles(proposal, [file([first]), last], owners, () => active),
      ).rejects.toThrow(/no longer active/);
    } finally {
      clearTimeout(cancellation);
    }
  });
});

describe("cooperative approval import recovery", () => {
  const accounts = Array.from({ length: 33 }, (_, index) =>
    privateKeyToAccount(numberToHex(index + 1, { size: 32 })),
  );
  const currentOwners = accounts.map((account) => account.address);
  let approvals: OwnerSignature[];
  beforeAll(async () => {
    approvals = await Promise.all(
      accounts.map(async (account) => ({
        owner: account.address,
        signature: await account.signTypedData(safeTypedData(proposal)),
      })),
    );
  });

  it("keeps small single-file imports free of scheduling timers", async () => {
    // Warm real recovery before observing scheduler work.
    await verifyApprovalFiles(proposal, [file([first])], owners, () => true);
    const timer = vi.spyOn(globalThis, "setTimeout");
    try {
      await expect(
        verifyApprovalFiles(proposal, [file([first, second])], owners, () => true),
      ).resolves.toHaveLength(2);
      expect(timer).not.toHaveBeenCalled();
    } finally {
      timer.mockRestore();
    }
  });

  it.each([16, 17, 32, 33])(
    "returns only the complete verified collection across the %s-entry boundary",
    async (count) => {
      const entries = approvals.slice(0, count).toReversed();
      const expected = [...entries].sort((left, right) =>
        BigInt(left.owner) < BigInt(right.owner) ? -1 : 1,
      );
      expect(
        await verifyApprovalFiles(proposal, [file(entries)], currentOwners, () => true),
      ).toEqual(expected);
    },
  );

  it("refuses late duplicate and wrong-domain approvals across recovery batches", async () => {
    const firstEntry = approvals[0];
    const lastAccount = accounts[32];
    if (!firstEntry || !lastAccount) throw new Error("Missing batch-boundary fixture");
    await expect(
      verifyApprovalFiles(
        proposal,
        [file([...approvals.slice(0, 32), firstEntry])],
        currentOwners,
        () => true,
      ),
    ).rejects.toThrow(/duplicate/);
    const foreign = createProposal({
      chainId: proposal.chainId + 1,
      safe: proposal.safe,
      transaction: proposal.transaction,
    });
    const wrong = {
      owner: lastAccount.address,
      signature: await lastAccount.signTypedData(safeTypedData(foreign)),
    };
    await expect(
      verifyApprovalFiles(
        proposal,
        [file([...approvals.slice(0, 32), wrong], "late-wrong.json")],
        currentOwners,
        () => true,
      ),
    ).rejects.toThrow(/late-wrong.json has an invalid/);
  });

  it("services timer cancellation within one file before starting another batch", async () => {
    await verifyApprovalFiles(proposal, [file([first])], owners, () => true);
    let active = true;
    const cancellation = setTimeout(() => {
      active = false;
    }, 0);
    try {
      await expect(
        verifyApprovalFiles(proposal, [file(approvals)], currentOwners, () => active),
      ).rejects.toThrow(/no longer active/);
    } finally {
      clearTimeout(cancellation);
    }
  });
});
