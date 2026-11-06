import { spawnSync } from "node:child_process";
import { access, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { encodeFunctionData, keccak256, parseAbi, zeroAddress } from "viem";
import { createProposal, parseProposal } from "@safu/core";

const executable = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const safe = "0x4444444444444444444444444444444444444444";
const recipient = "0x5555555555555555555555555555555555555555";
const invalidChecksum = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD";
const proposal = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    to: recipient,
    value: "1",
    data: "0x",
    operation: 0,
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
    nonce: "0",
  },
});

let directory = "";
let networkGuard = "";

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "safu-cli-test-"));
  networkGuard = join(directory, "no-network.mjs");
  // Assert refusal before RPC rather than relying on a dead endpoint's error.
  await writeFile(
    networkGuard,
    `
globalThis.fetch = async () => {
  process.stderr.write('RPC_REQUEST_ATTEMPTED\\n');
  throw new Error('Network disabled by CLI refusal test');
};
`,
  );
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

function run(args: string[]) {
  const environment = { ...process.env };
  delete environment.SAFU_PRIVATE_KEY;
  const result = spawnSync(process.execPath, ["--import", networkGuard, executable, ...args], {
    encoding: "utf8",
    env: environment,
    timeout: 5_000,
    maxBuffer: 1024 * 1024,
  });
  if (result.error) throw result.error;
  expect(result.stderr).not.toContain("RPC_REQUEST_ATTEMPTED");
  return result;
}

function proposeArguments(outfile: string, overrides: { safe?: string; to?: string } = {}) {
  return [
    "propose",
    "--chain-id",
    "31337",
    "--safe",
    overrides.safe ?? safe,
    "--to",
    overrides.to ?? recipient,
    "--value",
    "1",
    "--nonce",
    "0",
    "--out",
    outfile,
  ];
}

describe("CLI process boundaries", () => {
  it.each(["decode", "publication-recover"])(
    "%s rejects invalid UTF-8 before recovery or output creation",
    async (command) => {
      const filename = join(directory, "invalid-utf8.json");
      const outfile = join(directory, "recovered.json");
      await writeFile(filename, new Uint8Array([34, 255, 34]));
      const result = run([
        command,
        command === "decode" ? "--proposal" : "--evidence",
        filename,
        ...(command === "decode" ? [] : ["--out", outfile]),
      ]);
      expect(result.status).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("not valid UTF-8");
      await expect(access(outfile)).rejects.toThrow();
    },
  );

  it.each(["safe", "to"] as const)(
    "refuses an invalid %s checksum before creating output",
    async (field) => {
      const outfile = join(directory, "proposal.json");
      const result = run(proposeArguments(outfile, { [field]: invalidChecksum }));
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/checksum/);
      await expect(access(outfile)).rejects.toThrow();
    },
  );

  it("writes a valid canonical proposal with private file permissions", async () => {
    const outfile = join(directory, "proposal.json");
    const result = run(proposeArguments(outfile));
    expect(result.status).toBe(0);
    const saved: unknown = JSON.parse(await readFile(outfile, "utf8"));
    expect(parseProposal(saved)).toEqual(proposal);
    expect(parseProposal(JSON.parse(result.stdout))).toEqual(proposal);
    expect((await stat(outfile)).mode & 0o777).toBe(0o600);
  });

  it("preserves an existing output file", async () => {
    const outfile = join(directory, "existing.json");
    const original = "existing user content\n";
    await writeFile(outfile, original);
    const result = run(proposeArguments(outfile));
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/EEXIST|already exists/);
    expect(await readFile(outfile, "utf8")).toBe(original);
  });

  it("decodes an unknown call offline, binds all raw fields, and leaves the proposal untouched", async () => {
    const input = createProposal({
      chainId: proposal.chainId,
      safe: proposal.safe,
      transaction: {
        ...proposal.transaction,
        data: "0xdeadbeef00112233",
        operation: 1,
        value: "17",
        safeTxGas: "19",
        baseGas: "23",
        gasPrice: "29",
        gasToken: recipient,
        refundReceiver: safe,
        nonce: "31",
      },
    });
    const filename = join(directory, "unknown.json");
    const original = `${JSON.stringify(input, null, 4)}\n`;
    await writeFile(filename, original);
    // No --rpc-url and run() removes SAFU_PRIVATE_KEY and rejects network requests.
    const result = run(["decode", "--proposal", filename]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const output: unknown = JSON.parse(result.stdout);
    expect(output).toMatchObject({
      schemaVersion: "safu.explanation.v1",
      decoderVersion: "1",
      chainId: input.chainId,
      safe: input.safe,
      safeTxHash: input.safeTxHash,
      calldataHash: keccak256(input.transaction.data),
      transaction: input.transaction,
      root: {
        path: [],
        operation: 1,
        to: input.transaction.to,
        value: "17",
        data: input.transaction.data,
        selector: "0xdeadbeef",
        status: "raw",
        candidates: [],
        issues: expect.arrayContaining([expect.objectContaining({ code: "unknown_selector" })]),
      },
    });
    expect(await readFile(filename, "utf8")).toBe(original);
  });

  it("keeps the ERC-20 and ERC-721 approval interpretations explicit without RPC", async () => {
    const data = encodeFunctionData({
      abi: parseAbi(["function approve(address spender, uint256 amount) returns (bool)"]),
      functionName: "approve",
      args: [recipient, 42n],
    });
    const input = createProposal({
      chainId: proposal.chainId,
      safe: proposal.safe,
      transaction: { ...proposal.transaction, value: "0", data },
    });
    const filename = join(directory, "approval.json");
    const original = JSON.stringify(input);
    await writeFile(filename, original);
    const result = run(["decode", "--proposal", filename]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const output: unknown = JSON.parse(result.stdout);
    expect(output).toMatchObject({
      safeTxHash: input.safeTxHash,
      calldataHash: keccak256(data),
      root: {
        data,
        status: "candidate",
        candidates: expect.arrayContaining([
          expect.objectContaining({
            kind: "standard_candidate",
            standard: "ERC-20",
            signature: "approve(address,uint256)",
            arguments: expect.arrayContaining([
              expect.objectContaining({ name: "amount", type: "uint256", value: "42" }),
            ]),
          }),
          expect.objectContaining({
            kind: "standard_candidate",
            standard: "ERC-721",
            signature: "approve(address,uint256)",
            arguments: expect.arrayContaining([
              expect.objectContaining({ name: "tokenId", type: "uint256", value: "42" }),
            ]),
          }),
        ]),
      },
    });
    expect(await readFile(filename, "utf8")).toBe(original);
  });

  it.each(["inspect", "decode"])(
    "%s rejects a forged supplied hash before RPC",
    async (command) => {
      const filename = join(directory, "forged.json");
      await writeFile(
        filename,
        JSON.stringify({ ...proposal, safeTxHash: `0x${"00".repeat(32)}` }),
      );
      const original = await readFile(filename, "utf8");
      const result = run([
        command,
        "--proposal",
        filename,
        ...(command === "inspect" ? ["--rpc-url", "http://127.0.0.1:1"] : []),
      ]);
      expect(result.status).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toMatch(/hash does not match/);
      expect(await readFile(filename, "utf8")).toBe(original);
    },
  );

  it("refuses signing without a private key before RPC or output creation", async () => {
    const filename = join(directory, "proposal.json");
    const outfile = join(directory, "signature.json");
    await writeFile(filename, JSON.stringify(proposal));
    const result = run([
      "sign",
      "--proposal",
      filename,
      "--rpc-url",
      "http://127.0.0.1:1",
      "--out",
      outfile,
    ]);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Set SAFU_PRIVATE_KEY/);
    await expect(access(outfile)).rejects.toThrow();
  });

  it("rejects unknown flags", () => {
    const result = run(["propose", "--sfae", safe]);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Unknown option.*sfae/);
  });

  it.each(["0", "-1", "01", "1.5", "16777217", "1e6"])(
    "rejects invalid outer gas limit %s before files or RPC",
    (gasLimit) => {
      const result = run(["simulate", `--gas-limit=${gasLimit}`]);
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/--gas-limit must be a decimal integer/);
    },
  );

  it("accepts an explicit gas limit without changing offline proposal boundaries", async () => {
    const filename = join(directory, "proposal.json");
    const signatures = join(directory, "signatures.json");
    const original = JSON.stringify(proposal);
    await writeFile(filename, original);
    await writeFile(signatures, "[]");
    const result = run([
      "simulate",
      "--proposal",
      filename,
      "--signatures",
      signatures,
      "--rpc-url",
      "http://127.0.0.1:1",
      "--gas-limit",
      "1000000",
    ]);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Set SAFU_PRIVATE_KEY/);
    expect(await readFile(filename, "utf8")).toBe(original);
    expect(run(["decode", "--gas-limit", "1000000"]).stderr).toMatch(
      /only supported for simulate and execute/,
    );
  });

  it.each(["inspect", "decode"])(
    "%s refuses oversized input before parsing JSON or contacting RPC",
    async (command) => {
      const filename = join(directory, "oversized.json");
      await writeFile(filename, " ".repeat(1_048_577));
      const result = run([
        command,
        "--proposal",
        filename,
        ...(command === "inspect" ? ["--rpc-url", "http://127.0.0.1:1"] : []),
      ]);
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/exceeds 1 MiB/);
    },
  );
});
