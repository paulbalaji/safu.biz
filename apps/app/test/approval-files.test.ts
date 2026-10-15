import { beforeAll, describe, expect, it, vi } from "vitest";
import { createProposal, safeTypedData, type OwnerSignature, type SafeProposal } from "@safu/core";
import { mnemonicToAccount } from "viem/accounts";
import { zeroAddress } from "viem";
import {
  mergeApprovalEntries,
  readApprovalFiles,
  verifyApprovalFiles,
  type ApprovalFile,
} from "../src/components/approval-files.js";

// Public Anvil development accounts only. Never fund these on a public chain.
const mnemonic = "test test test test test test test test test test test junk";
const one = mnemonicToAccount(mnemonic, { addressIndex: 1 });
const two = mnemonicToAccount(mnemonic, { addressIndex: 2 });
const owners = [one.address, two.address];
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
beforeAll(async () => {
  first = { owner: one.address, signature: await one.signTypedData(safeTypedData(proposal)) };
  second = { owner: two.address, signature: await two.signTypedData(safeTypedData(proposal)) };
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
    expect(await readApprovalFiles(files, () => true)).toHaveLength(16);
    const extra = Array.from({ length: 17 }, () => textFile("[]"));
    await expect(readApprovalFiles(extra, () => true)).rejects.toThrow(/16/);
    expect(extra.every((entry) => entry.text.mock.calls.length === 0)).toBe(true);
  });
  it("checks cumulative declared sizes before reading any file", async () => {
    const files = [textFile("[]", "one.json", 700_000), textFile("[]", "two.json", 400_000)];
    await expect(readApprovalFiles(files, () => true)).rejects.toThrow(/1 MiB/);
    expect(files.every((entry) => entry.text.mock.calls.length === 0)).toBe(true);
  });
  it("accepts exact 1 MiB and rejects actual size despite understated metadata", async () => {
    const exact = textFile("[]" + " ".repeat(1_048_574));
    expect(await readApprovalFiles([exact], () => true)).toEqual([[]]);
    const oversized = textFile("[]" + " ".repeat(1_048_575), "size-lied.json", 2);
    await expect(readApprovalFiles([oversized], () => true)).rejects.toThrow(/1 MiB/);
  });
  it("bounds actual cumulative UTF-8 bytes rather than only UTF-16 length", async () => {
    const files = [
      textFile("[]" + " ".repeat(600_000)),
      textFile('"' + "é".repeat(250_000) + '"', "utf8.json", 1),
    ];
    await expect(readApprovalFiles(files, () => true)).rejects.toThrow(/1 MiB/);
  });
  it("accepts 256 raw entries but rejects 257 across individually smaller files", async () => {
    const entries = Array.from({ length: 256 }, () => first);
    expect((await readApprovalFiles([file(entries)], () => true))[0]).toHaveLength(256);
    await expect(
      readApprovalFiles(
        [file(entries.slice(0, 128)), file([...entries.slice(128), second])],
        () => true,
      ),
    ).rejects.toThrow(/256/);
  });
  it.each(["not JSON", "{}", '[{"owner":"bad","signature":"bad"}]'])(
    "refuses malformed input %s",
    async (text) => {
      await expect(readApprovalFiles([textFile(text)], () => true)).rejects.toThrow();
    },
  );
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
    const pending = readApprovalFiles([held, next], () => current);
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
    await expect(readApprovalFiles([broken, next], () => true)).rejects.toThrow(
      /Could not read broken.json/,
    );
    expect(next.text).not.toHaveBeenCalled();
  });
});

describe("atomic local approval verification", () => {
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
  it("reads all input before any crypto and rejects the entire action on a malformed later file", async () => {
    const wrongProposal: SafeProposal = { ...proposal, safeTxHash: `0x${"00".repeat(32)}` };
    await expect(
      verifyApprovalFiles(
        wrongProposal,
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
