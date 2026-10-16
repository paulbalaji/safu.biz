import { spawnSync } from "node:child_process";
import { access, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { encodeAbiParameters, encodeEventTopics, keccak256, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  approvalReferencesSchema,
  eoaSignaturePublisherAbi,
} from "@safu/core/approval-publication";
import {
  createProposal,
  encodeProposalEnvelope,
  proposalPublisherAbi,
  safeTypedData,
} from "@safu/core";
import { publicationHistoryJson } from "../src/publication-history.js";

const executable = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const safe = "0x1111111111111111111111111111111111111111";
const proposalPublisher = "0x2222222222222222222222222222222222222222";
const approvalPublisher = "0x3333333333333333333333333333333333333333";
const account = privateKeyToAccount(`0x${"11".repeat(32)}`);
const proposalHash = `0x${"aa".repeat(32)}`;
const approvalHash = `0x${"bb".repeat(32)}`;
const blockHash = `0x${"cc".repeat(32)}`;
const proposal = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    to: approvalPublisher,
    value: "7",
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
const signature = {
  owner: account.address,
  signature: await account.signTypedData(safeTypedData(proposal)),
};
const proposalReference = {
  chainId: 31337,
  publisher: proposalPublisher,
  transactionHash: proposalHash,
  logIndex: 2,
};
const approvalReference = {
  chainId: 31337,
  publisher: approvalPublisher,
  transactionHash: approvalHash,
  logIndex: 3,
};
const envelope = encodeProposalEnvelope(proposal);
const proposalLog = {
  address: proposalPublisher,
  topics: encodeEventTopics({
    abi: proposalPublisherAbi,
    eventName: "ProposalPublished",
    args: { safe, claimedSafeTxHash: proposal.safeTxHash, envelopeHash: keccak256(envelope) },
  }),
  data: encodeAbiParameters([{ type: "bytes" }], [envelope]),
  removed: false,
  transactionHash: proposalHash,
  blockHash,
  blockNumber: "0xa",
  transactionIndex: "0x0",
  logIndex: "0x2",
};
const approvalLog = {
  ...proposalLog,
  address: approvalPublisher,
  topics: encodeEventTopics({
    abi: eoaSignaturePublisherAbi,
    eventName: "EoaSignaturePublishedV1",
    args: { safe, claimedSafeTxHash: proposal.safeTxHash, claimedOwner: signature.owner },
  }),
  data: encodeAbiParameters([{ type: "bytes" }], [signature.signature]),
  transactionHash: approvalHash,
  logIndex: "0x3",
};
const rpcUrl = "https://rpc.example/v2/SYNTHETIC_SCAN_KEY";
const reflected = `PRIVATE_PROVIDER_TEXT ${rpcUrl} \u001b[31m`;
let directory = "",
  preload = "",
  ledger = "",
  output = "",
  referenceFile = "";
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "safu-history-cli-"));
  preload = join(directory, "provider.mjs");
  ledger = join(directory, "requests.jsonl");
  output = join(directory, "page.json");
  referenceFile = join(directory, "reference.json");
  await writeFile(referenceFile, JSON.stringify(proposalReference));
  await fixture("forbidden");
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});
function args(selected = false): string[] {
  return [
    "publication-scan",
    "--chain-id",
    "31337",
    "--safe",
    safe,
    "--proposal-publisher",
    proposalPublisher,
    "--approval-publisher",
    approvalPublisher,
    "--from-block",
    "9",
    "--to-block",
    "10",
    "--rpc-url",
    rpcUrl,
    "--out",
    output,
    ...(selected ? ["--proposal-reference", referenceFile] : []),
  ];
}
function run(input = args()) {
  const result = spawnSync(process.execPath, ["--import", preload, executable, ...input], {
    encoding: "utf8",
    env: { ...process.env, SAFU_PRIVATE_KEY: "INVALID_AMBIENT_KEY_MUST_NEVER_BE_READ" },
    timeout: 5000,
    maxBuffer: 2 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  expect(result.stdout + result.stderr).not.toMatch(
    /PRIVATE_PROVIDER_TEXT|SYNTHETIC_SCAN_KEY|INVALID_AMBIENT_KEY/,
  );
  expect(result.stdout + result.stderr).not.toContain("\u001b");
  return result;
}
async function rows(): Promise<Record<string, unknown>[]> {
  let text: string;
  try {
    text = await readFile(ledger, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
  return text
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line: string) => {
      const entry: unknown = JSON.parse(line);
      if (!isRecord(entry)) throw new Error("Invalid test ledger");
      return entry;
    });
}
function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === "object" && input !== null && !Array.isArray(input);
}
async function methods() {
  return (await rows()).flatMap((entry) =>
    typeof entry.method === "string" ? [entry.method] : [],
  );
}
/** Real installed HTTP/formatters/SDK/crypto; deterministic transport data, not an EVM claim. */
async function fixture(
  mode:
    | "forbidden"
    | "proposals"
    | "approvals"
    | "empty"
    | "provider-error"
    | "formatter-error"
    | "429"
    | "redirect"
    | "oversized-declared"
    | "oversized-missing"
    | "oversized-lying"
    | "held-body"
    | "slow-phases",
) {
  await writeFile(
    preload,
    `
import {appendFileSync} from 'node:fs';
import {createRequire,syncBuiltinESMExports} from 'node:module';
const append=value=>appendFileSync(${JSON.stringify(ledger)},JSON.stringify(value)+'\\n');
process.env=new Proxy(process.env,{get(target,key){if(key==='SAFU_PRIVATE_KEY'){append({privateKeyRead:true});throw Error('Read-only scan accessed a signing key');}return Reflect.get(target,key);}});
const mode=${JSON.stringify(mode)},proposalLog=${JSON.stringify(proposalLog)},approvalLog=${JSON.stringify(approvalLog)};
const timers=createRequire(import.meta.url)('node:timers/promises'),realDelay=timers.setTimeout;
timers.setTimeout=(ms,...args)=>{if(ms===0)append({macrotaskYield:true});return realDelay(ms,...args);};syncBuiltinESMExports();
const originalTimeout=AbortSignal.timeout;
if(mode==='held-body'||mode==='slow-phases')AbortSignal.timeout=ms=>originalTimeout(ms===30000?350:ms);
globalThis.fetch=async (_input,init)=>{
 if(mode==='forbidden'){append({unexpectedNetwork:true});throw Error('Network forbidden');}
 const {id,method,params}=JSON.parse(init.body);append({method,params});
 if(init.redirect!=='error')throw Error('Unexpected redirect policy');
 if(mode.startsWith('oversized')||mode==='held-body')return new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array(mode==='held-body'?1:3*1024*1024+1));},cancel(){append({cancelled:true});}}),{headers:mode==='oversized-declared'?{'content-length':String(3*1024*1024+1)}:mode==='oversized-lying'?{'content-length':'1'}:{}});
 if(mode==='slow-phases')await new Promise((done,reject)=>{const timer=setTimeout(done,200);init.signal.addEventListener('abort',()=>{clearTimeout(timer);reject(Error('aborted'));},{once:true});});
 if(mode==='429')return new Response(${JSON.stringify(reflected)},{status:429});
 if(mode==='redirect')return new Response(null,{status:302,headers:{location:'https://untrusted.invalid'}});
 let result;
 if(method==='eth_chainId')result='0x7a69';
 else if(method==='eth_getBlockByNumber')result={number:'0xa',hash:${JSON.stringify(blockHash)},transactions:[]};
 else if(method==='eth_getLogs'){
  if(mode==='provider-error')return Response.json({jsonrpc:'2.0',id,error:{code:-32000,message:${JSON.stringify(reflected)}}});
  result=mode==='empty'?[]:mode==='approvals'?[approvalLog]:[proposalLog];
 }
 else if(method==='eth_getTransactionReceipt'){
  const selected=params[0]===${JSON.stringify(proposalHash)}?proposalLog:approvalLog;
  result={status:'0x1',transactionHash:selected.transactionHash,blockHash:selected.blockHash,blockNumber:'0xa',gasUsed:mode==='formatter-error'?${JSON.stringify(reflected)}:'0x1',cumulativeGasUsed:'0x1',effectiveGasPrice:'0x1',transactionIndex:'0x0',type:'0x0',logs:[selected]};
 }else throw Error('Unexpected read-only history method '+method);
 return Response.json({jsonrpc:'2.0',id,result});
};
`,
  );
}

describe("publication-scan real CLI process boundary", () => {
  it("lists a canonical proposal page with exact filters, no Safe oracle, key or writes", async () => {
    await fixture("proposals");
    const result = run();
    expect(result.status, result.stderr).toBe(0);
    const page = JSON.parse(await readFile(output, "utf8"));
    expect(page.publications).toHaveLength(1);
    expect(page.publications[0].proposal).toEqual(proposal);
    expect(page.publications[0].reference).toEqual(proposalReference);
    expect(page.currentStateStatus).toBe("unverified");
    expect(page.publisherStatus).toBe("unattested");
    expect(page.coverage.status).toBe("rpc-reported-range");
    expect(page.coverage.nextFromBlock).toBe("11");
    expect(JSON.parse(result.stdout)).toEqual(page);
    expect(result.stderr).toContain('"accepted": 1');
    expect((await stat(output)).mode & 0o777).toBe(0o600);
    const records = await rows();
    const calls = await methods();
    expect(records.some((entry) => entry.privateKeyRead)).toBe(false);
    expect(records.some((entry) => entry.macrotaskYield)).toBe(true);
    expect(calls).not.toContain("eth_call");
    expect(
      calls.every((method) =>
        [
          "eth_chainId",
          "eth_getBlockByNumber",
          "eth_getLogs",
          "eth_getTransactionReceipt",
        ].includes(method),
      ),
    ).toBe(true);
    expect(calls.filter((method) => method === "eth_getLogs")).toHaveLength(1);
    expect(records.find((entry) => entry.method === "eth_getLogs")?.params).toEqual([
      {
        address: proposalPublisher,
        fromBlock: "0x9",
        toBlock: "0xa",
        topics: proposalLog.topics.slice(0, 2),
      },
    ]);
  });
  it("exports the unchanged approval-reference manifest for the selected recomputed proposal", async () => {
    await fixture("approvals");
    const result = run(args(true));
    expect(result.status, result.stderr).toBe(0);
    const manifest = approvalReferencesSchema.parse(JSON.parse(await readFile(output, "utf8")));
    expect(manifest).toEqual({ proposal: proposalReference, approvals: [approvalReference] });
    expect(JSON.parse(result.stdout)).toEqual(manifest);
    expect(result.stderr).toContain('"currentStateStatus": "unverified"');
    expect(result.stderr).not.toMatch(/currentOwner|quorum|pending queue|finalized/);
    expect((await rows()).find((entry) => entry.method === "eth_getLogs")?.params).toEqual([
      {
        address: approvalPublisher,
        fromBlock: "0x9",
        toBlock: "0xa",
        topics: approvalLog.topics.slice(0, 3),
      },
    ]);
    expect(await methods()).not.toContain("eth_call");
  });
  it("reports zero approvals explicitly without writing an invalid manifest or stdout", async () => {
    await fixture("empty");
    const result = run(args(true));
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("No valid EOA approvals");
    expect(result.stderr).toContain('"outputWritten": false');
    await expect(access(output)).rejects.toThrow();
  });
  it.each([
    ["--chain-id", "1e3"],
    ["--chain-id", "9007199254740992"],
    ["--chain-id", "0"],
    ["--safe", zeroAddress],
    ["--proposal-publisher", zeroAddress],
    ["--approval-publisher", zeroAddress],
    ["--from-block", "01"],
    ["--from-block", "11"],
    ["--to-block", "19"],
    ["--to-block", String(1n << 256n)],
  ])("refuses invalid %s=%s before any RPC", async (flag, value) => {
    const input = args();
    const index = input.indexOf(flag);
    input[index + 1] = value;
    const result = run(input);
    expect(result.status).toBe(1);
    expect(await rows()).toEqual([]);
    await expect(access(output)).rejects.toThrow();
  });
  it.each([
    ["--safe", safe],
    ["--rpc-url", rpcUrl],
    ["--from-block", "9"],
    ["--proposal-reference", "unused.json"],
    ["--proposal", "unused.json"],
    ["--publisher", proposalPublisher],
  ])("refuses repeated or unrelated scan flag %s", async (flag, value) => {
    const result = run([
      ...args(),
      ...(["--proposal-reference"].includes(flag) ? [flag, value, flag, value] : [flag, value]),
    ]);
    expect(result.status).toBe(1);
    expect(await rows()).toEqual([]);
  });
  it.each([
    { ...proposalReference, chainId: 1 },
    { ...proposalReference, publisher: approvalPublisher },
    { ...proposalReference, extra: true },
  ])("refuses an incompatible or nonstrict selected reference", async (reference) => {
    await writeFile(referenceFile, JSON.stringify(reference));
    const result = run(args(true));
    expect(result.status).toBe(1);
    expect(await rows()).toEqual([]);
  });
  it.each(["directory", "oversized", "invalid-utf8"])(
    "refuses %s reference input before RPC",
    async (mode) => {
      if (mode === "directory") referenceFile = directory;
      else
        await writeFile(
          referenceFile,
          mode === "oversized" ? Buffer.alloc(1024 * 1024 + 1) : Buffer.from([0xff]),
        );
      const result = run(args(true));
      expect(result.status).toBe(1);
      expect(await rows()).toEqual([]);
      await expect(access(output)).rejects.toThrow();
    },
  );
  it.each([false, true])(
    "never replaces existing output, including zero-approval mode %s",
    async (selected) => {
      await writeFile(output, "KEEP");
      await fixture("empty");
      const result = run(args(selected));
      expect(result.status).toBe(1);
      expect(await readFile(output, "utf8")).toBe("KEEP");
      expect(await rows()).toEqual([]);
    },
  );
  it.each(["provider-error", "formatter-error", "429", "redirect"] as const)(
    "sanitizes %s without retrying or advancing coverage",
    async (mode) => {
      await fixture(mode);
      const result = run();
      expect(result.status).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).not.toContain('"coverage"');
      expect((await methods()).length).toBeGreaterThan(0);
      expect(
        (await methods()).filter((method) => method === "eth_getLogs").length,
      ).toBeLessThanOrEqual(1);
      await expect(access(output)).rejects.toThrow();
    },
  );
  it.each(["oversized-declared", "oversized-missing", "oversized-lying", "held-body"] as const)(
    "caps or cancels actual %s body and starts no queued phase",
    async (mode) => {
      await fixture(mode);
      const result = run();
      expect(result.status).toBe(1);
      expect(result.stdout).toBe("");
      expect(await methods()).toEqual(["eth_chainId"]);
      expect((await rows()).some((entry) => entry.cancelled)).toBe(true);
      await expect(access(output)).rejects.toThrow();
    },
  );
  it("enforces the whole-operation deadline across individually timely RPCs", async () => {
    await fixture("slow-phases");
    const result = run();
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(await methods()).toEqual(["eth_chainId", "eth_getBlockByNumber"]);
    await expect(access(output)).rejects.toThrow();
  });
  it("bounds serialized UTF8 bytes with an inclusive1MiB output limit", () => {
    expect(Buffer.byteLength(publicationHistoryJson("a".repeat(1024 * 1024 - 3)), "utf8")).toBe(
      1024 * 1024,
    );
    expect(() => publicationHistoryJson("a".repeat(1024 * 1024 - 2))).toThrow(/1 MiB/);
    expect(() => publicationHistoryJson("é".repeat(524287))).toThrow(/1 MiB/);
  });
});
