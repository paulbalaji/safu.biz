import { spawnSync } from "node:child_process";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { encodeAbiParameters, encodeEventTopics, keccak256, zeroAddress } from "viem";
import { createProposal, encodeProposalEnvelope, proposalPublisherAbi } from "@safu/core";

const executable = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const safe = "0x1111111111111111111111111111111111111111";
const publisher = "0x2222222222222222222222222222222222222222";
const proposal = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    to: publisher,
    value: "1",
    data: "0x",
    operation: 0,
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
    nonce: "999",
  },
});
let directory = "";
let guard = "";
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "safu-publication-cli-"));
  guard = join(directory, "no-network.mjs");
  await writeFile(
    guard,
    "globalThis.fetch = async () => { process.stderr.write('UNEXPECTED_NETWORK'); throw new Error('Network forbidden'); };\n",
  );
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});
function run(args: string[]) {
  const result = spawnSync(process.execPath, ["--import", guard, executable, ...args], {
    encoding: "utf8",
    env: { ...process.env, SAFU_PRIVATE_KEY: `0x${"11".repeat(32)}` },
    timeout: 5000,
  });
  if (result.error) throw result.error;
  expect(result.stderr).not.toContain("UNEXPECTED_NETWORK");
  return result;
}
function evidence() {
  const envelope = encodeProposalEnvelope(proposal);
  const blockHash = `0x${"bb".repeat(32)}`;
  const transactionHash = `0x${"aa".repeat(32)}`;
  const log = {
    address: publisher,
    topics: encodeEventTopics({
      abi: proposalPublisherAbi,
      eventName: "ProposalPublished",
      args: { safe, claimedSafeTxHash: proposal.safeTxHash, envelopeHash: keccak256(envelope) },
    }),
    data: encodeAbiParameters([{ type: "bytes" }], [envelope]),
    removed: false,
    blockHash,
    blockNumber: "10",
    transactionHash,
    logIndex: 2,
  };
  return {
    reference: { chainId: 31337, publisher, transactionHash, logIndex: 2 },
    receipt: { status: "success", blockNumber: "10", blockHash, transactionHash, logs: [log] },
    block: { hash: blockHash, number: "10" },
  };
}

describe("publication process boundaries", () => {
  it.each([
    "https://example.com",
    "http://mainnet.example",
    "http://127.0.0.1/redirect",
    "http://user:password@127.0.0.1",
    "http://127.0.0.1?url=https://example.com",
  ])("refuses public or ambiguous write RPC %s before networking despite ambient key", (url) => {
    const result = run([
      "publication-publish",
      "--proposal",
      "absent.json",
      "--publisher",
      publisher,
      "--rpc-url",
      url,
    ]);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/loopback HTTP Anvil/);
    expect(result.stdout).toBe("");
  });
  it("refuses nonlocal proposal domain before any Anvil RPC", async () => {
    const file = join(directory, "proposal.json");
    await writeFile(
      file,
      JSON.stringify(createProposal({ chainId: 1, safe, transaction: proposal.transaction })),
    );
    const result = run([
      "publication-publish",
      "--proposal",
      file,
      "--publisher",
      publisher,
      "--rpc-url",
      "http://127.0.0.1:8545",
    ]);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/proposal chain ID 31337/);
  });
  it("recovers byte-bound proposal offline but explicitly leaves history unverified", async () => {
    const file = join(directory, "evidence.json");
    const output = join(directory, "proposal.json");
    const original = JSON.stringify(evidence());
    await writeFile(file, original);
    const result = run(["publication-recover", "--evidence", file, "--out", output]);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      proposal,
      historyStatus: "unverified-offline",
    });
    expect(JSON.parse(await readFile(output, "utf8"))).toEqual(proposal);
    expect(await readFile(file, "utf8")).toBe(original);
    const again = run(["publication-recover", "--evidence", file, "--out", output]);
    expect(again.status).toBe(1);
    expect(again.stderr).toMatch(/EEXIST/);
  });
  it("does not create an output for tampered offline evidence", async () => {
    const file = join(directory, "evidence.json");
    const output = join(directory, "proposal.json");
    const input = evidence();
    input.block.hash = `0x${"cc".repeat(32)}`;
    await writeFile(file, JSON.stringify(input));
    const result = run(["publication-recover", "--evidence", file, "--out", output]);
    expect(result.status).toBe(1);
    await expect(access(output)).rejects.toThrow();
  });
  it("refuses malformed receipt references before read-only RPC", () => {
    const result = run([
      "publication-import",
      "--chain-id",
      "31337",
      "--publisher",
      publisher,
      "--transaction-hash",
      "0x1234",
      "--log-index",
      "-1",
      "--rpc-url",
      "https://example.com",
      "--out",
      join(directory, "proposal.json"),
    ]);
    expect(result.status).toBe(1);
  });
});
