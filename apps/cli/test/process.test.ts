import { spawnSync } from "node:child_process";
import { access, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { zeroAddress } from "viem";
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

  it("rejects a forged supplied hash before RPC", async () => {
    const filename = join(directory, "forged.json");
    await writeFile(filename, JSON.stringify({ ...proposal, safeTxHash: `0x${"00".repeat(32)}` }));
    const result = run(["inspect", "--proposal", filename, "--rpc-url", "http://127.0.0.1:1"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/hash does not match/);
  });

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

  it("refuses oversized input before parsing JSON or contacting RPC", async () => {
    const filename = join(directory, "oversized.json");
    await writeFile(filename, " ".repeat(1_048_577));
    const result = run(["inspect", "--proposal", filename, "--rpc-url", "http://127.0.0.1:1"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/exceeds 1 MiB/);
  });
});
