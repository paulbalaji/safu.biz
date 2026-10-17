import { spawnSync } from "node:child_process";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { encodeAbiParameters, encodeEventTopics, keccak256, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  createProposal,
  encodeProposalEnvelope,
  proposalPublisherAbi,
  safeTypedData,
} from "@safu/core";

const executable = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const safe = "0x1111111111111111111111111111111111111111";
const publisher = "0x2222222222222222222222222222222222222222";
const privateKey = `0x${"11".repeat(32)}` as const;
const account = privateKeyToAccount(privateKey);
const transactionHash = `0x${"aa".repeat(32)}`;
const blockHash = `0x${"bb".repeat(32)}`;
const rpcUrl = "https://rpc.example/v2/SYNTHETIC_URL_CREDENTIAL";
const bareSecret = "SYNTHETIC_BARE_PROVIDER_SECRET";
const terminalControl = "\u001b[31m";
const reflected = `execution reverted: ${rpcUrl} ${bareSecret} ${terminalControl}`;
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
    nonce: "0",
  },
});
const signature = {
  owner: account.address,
  signature: await account.signTypedData(safeTypedData(proposal)),
};
const envelope = encodeProposalEnvelope(proposal);
const proposalLog = {
  address: publisher,
  topics: encodeEventTopics({
    abi: proposalPublisherAbi,
    eventName: "ProposalPublished",
    args: { safe, claimedSafeTxHash: proposal.safeTxHash, envelopeHash: keccak256(envelope) },
  }),
  data: encodeAbiParameters([{ type: "bytes" }], [envelope]),
  removed: false,
  transactionHash,
  blockHash,
  blockNumber: "0xa",
  transactionIndex: "0x0",
  logIndex: "0x2",
};
const commands = [
  "inspect",
  "sign",
  "simulate",
  "execute",
  "publication-import",
  "publication-publish",
] as const;
type NetworkCommand = (typeof commands)[number];
let directory = "";
let preload = "";
let ledger = "";
let proposalFile = "";
let signatureFile = "";
let outputFile = "";

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "safu-provider-errors-"));
  preload = join(directory, "provider.mjs");
  ledger = join(directory, "requests.jsonl");
  proposalFile = join(directory, "proposal.json");
  signatureFile = join(directory, "signatures.json");
  outputFile = join(directory, "output.json");
  await Promise.all([
    writeFile(proposalFile, JSON.stringify(proposal)),
    writeFile(signatureFile, JSON.stringify([signature])),
  ]);
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

function argsFor(command: NetworkCommand): string[] {
  if (command === "publication-import")
    return [
      command,
      "--chain-id",
      "31337",
      "--publisher",
      publisher,
      "--transaction-hash",
      transactionHash,
      "--log-index",
      "2",
      "--rpc-url",
      rpcUrl,
      "--out",
      outputFile,
    ];
  if (command === "publication-publish")
    return [
      command,
      "--proposal",
      proposalFile,
      "--publisher",
      publisher,
      "--rpc-url",
      "http://127.0.0.1:8545",
    ];
  return [
    command,
    "--proposal",
    proposalFile,
    "--rpc-url",
    rpcUrl,
    ...(command === "sign" ? ["--out", outputFile] : []),
    ...(command === "simulate" || command === "execute" ? ["--signatures", signatureFile] : []),
  ];
}

/** Native viem creates the actual error objects; every fetch is handled locally. */
async function provider(
  mode:
    | "contract-check"
    | "after-submit"
    | "invalid-hash"
    | "invalid-receipt"
    | "invalid-receipt-gas",
  safeState: { nonce?: bigint; hash?: `0x${string}` } = {},
) {
  await writeFile(
    preload,
    `
import {appendFileSync} from 'node:fs';
import {decodeFunctionData,encodeFunctionResult} from ${JSON.stringify(import.meta.resolve("viem"))};
import {safeAbi} from ${JSON.stringify(import.meta.resolve("@safu/core"))};
const mode=${JSON.stringify(mode)};
globalThis.fetch=async (_input,init)=>{
 if(typeof init?.body!=='string') throw new Error('Unexpected fixture request body');
 const request=JSON.parse(init.body);
 if(typeof request.method!=='string') throw new Error('Unexpected fixture request method');
 appendFileSync(${JSON.stringify(ledger)},JSON.stringify(request)+'\\n');
 const {method,params,id}=request;
 const failure=()=>Response.json({jsonrpc:'2.0',id,error:{code:3,message:${JSON.stringify(reflected)}}});
 let result;
 if(method==='eth_chainId') result='0x7a69';
 else if(method==='web3_clientVersion') result='anvil/v1.0';
 else if(method==='eth_blockNumber') result='0xa';
 else if(method==='eth_getBlockByNumber') result={number:'0xa',hash:${JSON.stringify(blockHash)},gasLimit:'0x1000000',baseFeePerGas:'0x0',transactions:[]};
 else if(method==='eth_call') {
  if(mode==='contract-check') return failure();
  const {functionName}=decodeFunctionData({abi:safeAbi,data:params[0].data});
  const values={VERSION:'1.5.0',nonce:${safeState.nonce ?? 0n}n,getOwners:[${JSON.stringify(account.address)}],getThreshold:1n,getTransactionHash:${JSON.stringify(safeState.hash ?? proposal.safeTxHash)},execTransaction:true};
  result=encodeFunctionResult({abi:safeAbi,functionName,result:values[functionName]});
 }
 else if(method==='eth_getTransactionReceipt') {
  if(mode==='after-submit') return failure();
  result={transactionHash:mode==='invalid-receipt'?${JSON.stringify(reflected)}:${JSON.stringify(transactionHash)},blockHash:${JSON.stringify(blockHash)},blockNumber:'0xa',status:mode.startsWith('invalid-receipt')?'0x0':'0x1',gasUsed:mode==='invalid-receipt-gas'?${JSON.stringify(reflected)}:'0x100',cumulativeGasUsed:'0x100',effectiveGasPrice:'0x1',transactionIndex:'0x0',type:'0x0',logs:mode.startsWith('invalid-receipt')?[]:[${JSON.stringify(proposalLog)}]};
 }
 else if(mode!=='contract-check'&&method==='eth_estimateGas') result='0xc350';
 else if(mode!=='contract-check'&&method==='eth_gasPrice') result='0x1';
 else if(mode!=='contract-check'&&method==='eth_getTransactionCount') result='0x0';
 else if(mode!=='contract-check'&&method==='eth_sendRawTransaction') result=mode==='invalid-hash'?${JSON.stringify(reflected)}:${JSON.stringify(transactionHash)};
 else throw new Error('Unexpected fixture RPC');
 return Response.json({jsonrpc:'2.0',id,result});
};
`,
  );
}

function run(args: readonly string[]) {
  const result = spawnSync(process.execPath, ["--import", preload, executable, ...args], {
    encoding: "utf8",
    env: { ...process.env, SAFU_PRIVATE_KEY: privateKey },
    timeout: 5000,
  });
  if (result.error) throw result.error;
  return result;
}
async function methods(): Promise<string[]> {
  return (await readFile(ledger, "utf8"))
    .trim()
    .split("\n")
    .map((line) => {
      const record: unknown = JSON.parse(line);
      if (
        typeof record !== "object" ||
        record === null ||
        !("method" in record) ||
        typeof record.method !== "string"
      )
        throw new Error("Malformed fixture request ledger");
      return record.method;
    });
}
function expectNoProviderText(stdout: string, stderr: string) {
  const displayed = stdout + stderr;
  expect(displayed).not.toContain(rpcUrl);
  expect(displayed).not.toContain("SYNTHETIC_URL_CREDENTIAL");
  expect(displayed).not.toContain(bareSecret);
  expect(displayed).not.toContain(terminalControl);
  expect(displayed).not.toContain(privateKey);
}

describe("provider errors at real CLI process boundaries", () => {
  it("signs an imported queued proposal against the current owner snapshot", async () => {
    const queued = createProposal({
      chainId: proposal.chainId,
      safe: proposal.safe,
      transaction: { ...proposal.transaction, nonce: "1" },
    });
    await writeFile(proposalFile, JSON.stringify(queued));
    await provider("after-submit", { nonce: 0n, hash: queued.safeTxHash });
    const result = run(argsFor("sign"));
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain(`Signed ${queued.safeTxHash} as ${account.address}`);
    expect(JSON.parse(await readFile(outputFile, "utf8"))).toEqual([
      {
        owner: account.address,
        signature: await account.signTypedData(safeTypedData(queued)),
      },
    ]);
    const calls = await methods();
    expect(calls.filter((method) => method === "eth_call")).toHaveLength(5);
    expect(calls.some((method) => method.startsWith("eth_send"))).toBe(false);
  });

  it("refuses a consumed proposal without writing an approval", async () => {
    await provider("after-submit", { nonce: 1n });
    const result = run(argsFor("sign"));
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Proposal nonce 0 has been consumed");
    await expect(access(outputFile)).rejects.toThrow();
    const calls = await methods();
    expect(calls.filter((method) => method === "eth_call")).toHaveLength(5);
    expect(calls.some((method) => method.startsWith("eth_send"))).toBe(false);
  });

  it.each(["execute", "publication-publish"] as const)(
    "%s refuses a malformed submitted hash without displaying it or sending again",
    async (command) => {
      await provider("invalid-hash");
      const result = run(argsFor(command));
      const calls = await methods();
      expect(calls.filter((method) => method === "eth_sendRawTransaction")).toHaveLength(1);
      expect(calls).not.toContain("eth_getTransactionReceipt");
      expect(result.status).toBe(1);
      expect(result.stdout).toBe("");
      expectNoProviderText(result.stdout, result.stderr);
      expect(result.stderr).toContain("Submission may have occurred");
    },
  );
  it("does not reflect a malformed failed-receipt hash after execution submission", async () => {
    await provider("invalid-receipt");
    const result = run(argsFor("execute"));
    const calls = await methods();
    expect(calls.filter((method) => method === "eth_sendRawTransaction")).toHaveLength(1);
    expect(calls).toContain("eth_getTransactionReceipt");
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expectNoProviderText(result.stdout, result.stderr);
    expect(result.stderr).toContain(`Submitted transaction ${transactionHash}\n`);
    expect(result.stderr).toContain("inspect the submitted transaction before retrying");
  });
  it("sanitizes native formatter exceptions after an accepted approval publication", async () => {
    await provider("invalid-receipt-gas");
    const result = run([
      "approval-publication-publish",
      "--proposal",
      proposalFile,
      "--signature",
      signatureFile,
      "--publisher",
      publisher,
      "--rpc-url",
      "http://127.0.0.1:8545",
    ]);
    const calls = await methods();
    expect(calls.filter((method) => method === "eth_sendRawTransaction")).toHaveLength(1);
    expect(calls).toContain("eth_getTransactionReceipt");
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expectNoProviderText(result.stdout, result.stderr);
    expect(result.stderr).toContain(`Submitted local approval publication ${transactionHash}\n`);
    expect(result.stderr).toContain("Data could not be interpreted");
  });
  it.each(commands)(
    "%s does not forward reflected credentials or terminal controls",
    async (command) => {
      await provider("contract-check");
      const result = run(argsFor(command));
      const calls = await methods();
      // Prove this reached a provider error, rather than passing by failing input validation.
      expect(calls).toContain("eth_call");
      expect(
        calls.some((method) => method.startsWith("eth_send") || method.startsWith("eth_sign")),
      ).toBe(false);
      expect(result.status).toBe(1);
      expect(result.stdout).toBe("");
      expectNoProviderText(result.stdout, result.stderr);
      expect(result.stderr).toBe(
        "safu: Contract call reverted. Inspect any accepted transaction before retrying.\n",
      );
      await expect(access(outputFile)).rejects.toThrow();
    },
  );

  it("retains an accepted hash and one send when a later receipt failure is redacted", async () => {
    await provider("after-submit");
    const result = run([
      "approval-publication-publish",
      "--proposal",
      proposalFile,
      "--signature",
      signatureFile,
      "--publisher",
      publisher,
      "--rpc-url",
      "http://127.0.0.1:8545",
    ]);
    const calls = await methods();
    expect(calls.filter((method) => method === "eth_sendRawTransaction")).toHaveLength(1);
    expect(calls).not.toContain("eth_sendTransaction");
    expect(calls.at(-1)).toBe("eth_getTransactionReceipt");
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expectNoProviderText(result.stdout, result.stderr);
    expect(result.stderr).toContain(`Submitted local approval publication ${transactionHash}\n`);
    expect(result.stderr).toMatch(/request failed/i);
  });
});
