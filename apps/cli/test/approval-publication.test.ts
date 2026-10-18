import { spawnSync } from "node:child_process";
import { access, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { encodeAbiParameters, encodeEventTopics, keccak256, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { eoaSignaturePublisherAbi } from "@safu/core/approval-publication";
import {
  createProposal,
  encodeProposalEnvelope,
  ownerSignatureSchema,
  proposalPublisherAbi,
  safeTypedData,
} from "@safu/core";

const executable = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const safe = "0x1111111111111111111111111111111111111111";
const publisher = "0x2222222222222222222222222222222222222222";
const account = privateKeyToAccount(`0x${"11".repeat(32)}`);
const transactionHash = `0x${"aa".repeat(32)}`;
const blockHash = `0x${"bb".repeat(32)}`;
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
const signature = {
  owner: account.address,
  signature: await account.signTypedData(safeTypedData(proposal)),
};
let directory = "";
let preload = "";
let ledger = "";
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "safu-approval-cli-"));
  preload = join(directory, "fixture.mjs");
  ledger = join(directory, "ledger.jsonl");
  await noNetwork();
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});
function run(args: string[], ambientKey = true) {
  const env = { ...process.env };
  delete env.SAFU_PRIVATE_KEY;
  if (ambientKey) env.SAFU_PRIVATE_KEY = `0x${"11".repeat(32)}`;
  const result = spawnSync(process.execPath, ["--import", preload, executable, ...args], {
    encoding: "utf8",
    env,
    timeout: 5000,
  });
  if (result.error) throw result.error;
  expect(result.stderr).not.toContain("UNEXPECTED_NETWORK");
  expect(result.stdout + result.stderr).not.toContain(`0x${"11".repeat(32)}`);
  expect(
    result.signal,
    `CLI process termination: ${JSON.stringify({
      status: result.status,
      signal: result.signal,
      stderr: result.stderr.slice(-4096),
      stdoutBytes: Buffer.byteLength(result.stdout),
    })}`,
  ).toBeNull();
  return result;
}
async function noNetwork() {
  await writeFile(
    preload,
    "globalThis.fetch = async () => { process.stderr.write('UNEXPECTED_NETWORK'); throw new Error('Network forbidden'); };\n",
  );
}
async function files(records: unknown = [signature]) {
  const proposalFile = join(directory, "proposal.json");
  const signatureFile = join(directory, "signature.json");
  await writeFile(proposalFile, JSON.stringify(proposal));
  await writeFile(signatureFile, JSON.stringify(records));
  return [
    "approval-publication-publish",
    "--proposal",
    proposalFile,
    "--signature",
    signatureFile,
    "--publisher",
    publisher,
    "--rpc-url",
    "http://127.0.0.1:8545",
  ];
}
function evidence() {
  const envelope = encodeProposalEnvelope(proposal);
  const common = {
    address: publisher,
    removed: false,
    blockHash,
    blockNumber: "10",
    transactionHash,
  };
  const proposalLog = {
    ...common,
    logIndex: 2,
    topics: encodeEventTopics({
      abi: proposalPublisherAbi,
      eventName: "ProposalPublished",
      args: { safe, claimedSafeTxHash: proposal.safeTxHash, envelopeHash: keccak256(envelope) },
    }),
    data: encodeAbiParameters([{ type: "bytes" }], [envelope]),
  };
  const approvalLog = {
    ...common,
    logIndex: 3,
    topics: encodeEventTopics({
      abi: eoaSignaturePublisherAbi,
      eventName: "EoaSignaturePublishedV1",
      args: { safe, claimedSafeTxHash: proposal.safeTxHash, claimedOwner: signature.owner },
    }),
    data: encodeAbiParameters([{ type: "bytes" }], [signature.signature]),
  };
  const reference = { chainId: 31337, publisher, transactionHash };
  return {
    schemaVersion: "safu.approval-evidence.v1",
    references: {
      proposal: { ...reference, logIndex: 2 },
      approvals: [{ ...reference, logIndex: 3 }],
    },
    receipts: [
      {
        receipt: {
          status: "success",
          blockNumber: "10",
          blockHash,
          transactionHash,
          logs: [proposalLog, approvalLog],
        },
        block: { number: "10", hash: blockHash },
      },
    ],
  };
}

/** Deterministic JSON-RPC transport fixture, not a claim of genuine EVM execution. */
async function rpcFixture(
  mode:
    | "chain"
    | "node"
    | "send-error"
    | "send-malformed-hash"
    | "receipt-error"
    | "pending"
    | "online"
    | "published"
    | "provider-error"
    | "held-body"
    | "large-header"
    | "large-stream",
  published = signature,
) {
  const entry = evidence().receipts[0];
  if (!entry) throw new Error("Missing fixture receipt");
  const selected = entry.receipt.logs.find((log) => log.logIndex === 3);
  if (!selected) throw new Error("Missing fixture approval");
  selected.topics = encodeEventTopics({
    abi: eoaSignaturePublisherAbi,
    eventName: "EoaSignaturePublishedV1",
    args: { safe, claimedSafeTxHash: proposal.safeTxHash, claimedOwner: published.owner },
  });
  selected.data = encodeAbiParameters([{ type: "bytes" }], [published.signature]);
  await writeFile(
    preload,
    `
import {appendFileSync} from 'node:fs';
import {decodeFunctionData,encodeFunctionResult,parseTransaction} from ${JSON.stringify(import.meta.resolve("viem"))};
import {safeAbi} from ${JSON.stringify(import.meta.resolve("@safu/core"))};
const mode=${JSON.stringify(mode)};
const entry=${JSON.stringify(entry)};
const originalTimeout=AbortSignal.timeout;
if(mode==='pending'||mode==='held-body') AbortSignal.timeout=()=>originalTimeout(500);
globalThis.fetch=async (_url,init)=>{
 const request=JSON.parse(init.body);
 appendFileSync(${JSON.stringify(ledger)},JSON.stringify(request)+'\\n');
 const {method,params,id}=request;
 if(init.redirect!=='error') throw Error('Unexpected redirect policy');
 if(mode==='large-header'||mode==='large-stream'||mode==='held-body') {
  return new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array(mode==='held-body'?1:3*1024*1024+1));},cancel(){appendFileSync(${JSON.stringify(ledger)},JSON.stringify({cancelled:true})+'\\n');}}),
    {headers:mode==='large-header'?{'content-length':String(3*1024*1024+1)}:{}});
 }
 let result;
 if(method==='eth_chainId') result=mode==='chain'?'0x1':'0x7a69';
 else if(method==='web3_clientVersion') result=mode==='node'?'geth/v1':'anvil/v1.0';
 else if(method==='eth_blockNumber') result='0xa';
 else if(method==='eth_call') {
  if(mode==='provider-error') return Response.json({jsonrpc:'2.0',id,error:{code:3,message:'execution reverted: https://rpc.example/SYNTHETIC_PRIVATE_API_KEY'}});
  const decoded=decodeFunctionData({abi:safeAbi,data:params[0].data});
  const values={VERSION:'1.5.0',nonce:0n,getOwners:[mode==='online'?${JSON.stringify(publisher)}:${JSON.stringify(account.address)}],getThreshold:1n,getTransactionHash:${JSON.stringify(proposal.safeTxHash)}};
  result=encodeFunctionResult({abi:safeAbi,functionName:decoded.functionName,result:values[decoded.functionName]});
 }
 else if(method==='eth_estimateGas') {
  if(params[0].value!=='0x0') throw Error('Nonzero outer value');
  result='0xc350';
 }
 else if(method==='eth_gasPrice') result='0x77359400';
 else if(method==='eth_getTransactionCount') result='0x0';
 else if(method==='eth_sendRawTransaction') {
  const tx=parseTransaction(params[0]);
  appendFileSync(${JSON.stringify(ledger)},JSON.stringify({outer:{to:tx.to,value:String(tx.value??0n),gas:String(tx.gas),chainId:tx.chainId,type:tx.type,data:tx.data}})+'\\n');
  if(mode==='send-error') throw Error('Ambiguous transport failure');
  result=mode==='send-malformed-hash'?'https://rpc.example/SYNTHETIC_PRIVATE_API_KEY':${JSON.stringify(transactionHash)};
 }
 else if(method==='eth_getTransactionReceipt') {
  if(mode==='receipt-error') return Response.json({jsonrpc:'2.0',id,error:{code:-32000,message:'Provider receipt failure'}});
  result=(mode==='online'||mode==='published'||mode==='provider-error')?{...entry.receipt,status:'0x1',blockNumber:'0xa',cumulativeGasUsed:'0x1',gasUsed:'0x1',effectiveGasPrice:'0x1',transactionIndex:'0x0',type:'0x0',logs:entry.receipt.logs.map(log=>({...log,blockNumber:'0xa',logIndex:'0x'+log.logIndex.toString(16),transactionIndex:'0x0'}))}:null;
 }
 else if(method==='eth_getBlockByNumber') result={...entry.block,number:'0xa',transactions:[]};
 else throw Error('Unexpected RPC '+method);
 return Response.json({jsonrpc:'2.0',id,result});
};
`,
  );
}
async function methods(): Promise<string[]> {
  const text = await readFile(ledger, "utf8");
  return text
    .trim()
    .split("\n")
    .map((line) => {
      const item: unknown = JSON.parse(line);
      return typeof item === "object" &&
        item !== null &&
        "method" in item &&
        typeof item.method === "string"
        ? item.method
        : "";
    })
    .filter(Boolean);
}

describe("approval publication CLI boundaries", () => {
  it("reports a signalled child with bounded stderr without accepting it as a CLI refusal", async () => {
    await writeFile(
      preload,
      "import {writeSync} from 'node:fs'; writeSync(2, 'OMITTED_DIAGNOSTIC_PREFIX' + 'x'.repeat(8192) + 'SYNTHETIC_PROCESS_TERMINATION'); process.kill(process.pid, 'SIGTERM');\n",
    );
    let failure: unknown;
    try {
      run(["--help"], false);
    } catch (error) {
      failure = error;
    }
    if (!(failure instanceof Error)) throw new Error("Expected child signal refusal");
    expect(failure.message).toContain('"status":null,"signal":"SIGTERM"');
    expect(failure.message).toContain("SYNTHETIC_PROCESS_TERMINATION");
    expect(failure.message).not.toContain("OMITTED_DIAGNOSTIC_PREFIX");
    expect(failure.message.length).toBeLessThan(5000);
    await expect(access(ledger)).rejects.toThrow();
  });
  it.each(["approval-publication-import", "approval-publication-recover"])(
    "requires --out before reading files or making requests for %s",
    (command) => {
      const result = run([command, "--references", "absent", "--evidence", "absent"]);
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/Missing --out/);
      expect(result.stderr).not.toMatch(/ENOENT/);
      expect(result.stdout).toBe("");
    },
  );
  it.each([
    "https://example.com",
    "http://mainnet.example",
    "http://127.0.0.1/path",
    "http://user:pass@localhost",
    "http://localhost?rpc=x",
  ])("rejects %s before files, networking or ambient key", async (url) => {
    await writeFile(
      preload,
      "const env=process.env; process.env=new Proxy(env,{get(target,key){if(key==='SAFU_PRIVATE_KEY') throw Error('AMBIENT_KEY_READ');return Reflect.get(target,key);}}); globalThis.fetch=()=>{throw Error('UNEXPECTED_NETWORK')};",
    );
    const result = run([
      "approval-publication-publish",
      "--proposal",
      "absent",
      "--signature",
      "absent",
      "--publisher",
      publisher,
      "--rpc-url",
      url,
    ]);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/loopback HTTP Anvil/);
    expect(result.stderr).not.toMatch(/AMBIENT_KEY_READ|ENOENT/);
  });
  it.each([{ records: [] }, { records: [signature, signature] }])(
    "accepts exactly one preexisting approval",
    async ({ records }) => {
      const result = run(await files(records));
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/exactly one/);
    },
  );
  it("rejects native prefixed-hash records before provider, key or broadcast access", async () => {
    const raw = await account.signMessage({ message: { raw: proposal.safeTxHash } });
    const native = {
      owner: account.address,
      signature: `0x${raw.slice(2, -2)}${(Number.parseInt(raw.slice(-2), 16) + 4).toString(16)}`,
    };
    await writeFile(
      preload,
      "const env=process.env; process.env=new Proxy(env,{get(target,key){if(key==='SAFU_PRIVATE_KEY'){process.stderr.write('AMBIENT_KEY_READ');throw Error('AMBIENT_KEY_READ');}return Reflect.get(target,key);}});globalThis.fetch=()=>{process.stderr.write('UNEXPECTED_NETWORK');throw Error('UNEXPECTED_NETWORK')};",
    );
    const result = run(await files([native]));
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/EIP-712|signature/);
    expect(result.stderr).not.toMatch(/AMBIENT_KEY_READ|UNEXPECTED_NETWORK/);
    expect(result.stdout).toBe("");
  });
  it("rejects a false claimed owner cryptographically before RPC", async () => {
    const result = run(await files([{ ...signature, owner: publisher }]));
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/claimed owner|match/);
  });
  it("rejects a nonlocal proposal domain before crypto, RPC or ambient key use", async () => {
    const args = await files();
    await writeFile(
      join(directory, "proposal.json"),
      JSON.stringify(createProposal({ chainId: 1, safe, transaction: proposal.transaction })),
    );
    const result = run(args, false);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/proposal chain ID 31337/);
    expect(result.stderr).not.toMatch(/SAFU_PRIVATE_KEY/);
  });
  it.each(["chain", "node"] as const)(
    "rejects non-Anvil %s before needing an ambient key",
    async (mode) => {
      await rpcFixture(mode);
      const result = run(await files(), false);
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(mode === "chain" ? /RPC chain ID 31337/ : /Anvil node/);
      expect(result.stderr).not.toMatch(/SAFU_PRIVATE_KEY/);
      expect(await methods()).toEqual(
        mode === "chain" ? ["eth_chainId"] : ["eth_chainId", "web3_clientVersion"],
      );
    },
  );
  it.each(["send-error", "receipt-error", "pending"] as const)(
    "never resends after %s and reports acceptance before waiting",
    async (mode) => {
      await rpcFixture(mode);
      const result = run(await files());
      expect(result.status).toBe(1);
      const calls = await methods();
      expect(calls.filter((method) => method === "eth_sendRawTransaction")).toHaveLength(1);
      expect(calls).not.toContain("eth_sendTransaction");
      const text = await readFile(ledger, "utf8");
      expect(text).toContain('"value":"0","gas":"70000","chainId":31337,"type":"legacy"');
      expect(result.stdout).toBe("");
      if (mode === "send-error") {
        expect(result.stderr).not.toMatch(/Submitted/);
        expect(calls.at(-1)).toBe("eth_sendRawTransaction");
      } else {
        expect(result.stderr).toContain(
          `Submitted local approval publication ${transactionHash}\n`,
        );
        expect(calls.at(-1)).toBe("eth_getTransactionReceipt");
        if (mode === "receipt-error")
          expect(calls.filter((method) => method === "eth_getTransactionReceipt")).toHaveLength(1);
      }
    },
  );
  it("keeps a malformed submission result private and stops after one send", async () => {
    await rpcFixture("send-malformed-hash");
    const result = run(await files());
    const calls = await methods();
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).not.toMatch(/rpc\.example|SYNTHETIC_PRIVATE_API_KEY/);
    expect(result.stderr).toContain("Submission may have occurred");
    expect(result.stderr).not.toContain("Submitted local approval publication");
    expect(calls.filter((method) => method === "eth_sendRawTransaction")).toHaveLength(1);
    expect(calls.at(-1)).toBe("eth_sendRawTransaction");
  });
  it("confirms the exact requested signature record after one publication", async () => {
    await rpcFixture("published");
    const result = run(await files());
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).signature).toEqual(signature);
    expect((await methods()).filter((method) => method === "eth_sendRawTransaction")).toHaveLength(
      1,
    );
  });
  it.each(["other owner", "same owner with different bytes"])(
    "refuses a valid %s record while retaining the accepted hash",
    async (kind) => {
      const other = privateKeyToAccount(`0x${"22".repeat(32)}`);
      let published = {
        owner: other.address,
        signature: await other.signTypedData(safeTypedData(proposal)),
      };
      if (kind === "same owner with different bytes") {
        // Isolate viem's process-global entropy setting from the test runner.
        const alternate = spawnSync(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            `
          import {privateKeyToAccount,setSignEntropy} from ${JSON.stringify(import.meta.resolve("viem/accounts"))};
          setSignEntropy('0x'+'ab'.repeat(32));
          const account=privateKeyToAccount('0x'+'11'.repeat(32));
          console.log(await account.signTypedData(${JSON.stringify(safeTypedData(proposal), (_, value: unknown) => (typeof value === "bigint" ? value.toString() : value))}));
        `,
          ],
          { encoding: "utf8", timeout: 5000 },
        );
        expect(alternate.status).toBe(0);
        published = ownerSignatureSchema.parse({
          owner: account.address,
          signature: alternate.stdout.trim(),
        });
        expect(published.signature).not.toBe(signature.signature);
      }
      await rpcFixture("published", published);
      const result = run(await files());
      expect(result.status).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain(`Submitted local approval publication ${transactionHash}`);
      expect(result.stderr).toMatch(/requested signature/);
      const calls = await methods();
      expect(calls.filter((method) => method === "eth_sendRawTransaction")).toHaveLength(1);
      expect(calls.at(-1)).toBe("eth_getBlockByNumber");
    },
  );
  it.each(["publish", "import"])(
    "sanitizes reflected provider credentials during %s",
    async (kind) => {
      await rpcFixture("provider-error");
      let args = await files();
      if (kind === "import") {
        const references = join(directory, "references.json");
        await writeFile(references, JSON.stringify(evidence().references));
        args = [
          "approval-publication-import",
          "--references",
          references,
          "--rpc-url",
          "https://rpc.example",
          "--out",
          join(directory, "refused.json"),
        ];
      }
      const result = run(args, false);
      expect(result.status).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).not.toMatch(/rpc\.example|SYNTHETIC_PRIVATE_API_KEY/);
      expect(result.stderr).toContain("Contract call reverted");
      expect(await methods()).toContain("eth_call");
      expect((await methods()).some((method) => /send|sign/i.test(method))).toBe(false);
    },
  );
  it.each(["large-header", "large-stream", "held-body"] as const)(
    "cancels %s RPC body and stops queued phases",
    async (mode) => {
      await rpcFixture(mode);
      const result = run(await files());
      expect(result.status).toBe(1);
      expect(await methods()).toEqual(["eth_chainId"]);
      expect(await readFile(ledger, "utf8")).toContain('"cancelled":true');
    },
  );
  it("imports exact references read-only while retaining removed-owner and future-nonce material", async () => {
    await rpcFixture("online");
    const file = join(directory, "references.json");
    const output = join(directory, "signatures.json");
    await writeFile(file, JSON.stringify(evidence().references));
    const result = run(
      [
        "approval-publication-import",
        "--references",
        file,
        "--rpc-url",
        "http://127.0.0.1:8545",
        "--out",
        output,
      ],
      false,
    );
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      proposal,
      signatures: [signature],
      historyStatus: "rpc-consistent",
      currentStateStatus: "observed",
      publications: [{ owner: account.address, currentOwner: false }],
      inspection: { nonce: "0", nonceMatches: false, owners: [publisher] },
    });
    expect(JSON.parse(await readFile(output, "utf8"))).toEqual([signature]);
    const calls = await methods();
    expect(calls.filter((method) => method === "eth_getTransactionReceipt")).toHaveLength(1);
    expect(calls.filter((method) => method === "eth_getBlockByNumber")).toHaveLength(2);
    expect(calls.some((method) => /send|sign/i.test(method))).toBe(false);
  });
  it("recovers canonical approvals offline without a key, current ownership or readiness claims", async () => {
    const file = join(directory, "evidence.json");
    const output = join(directory, "signatures.json");
    const original = JSON.stringify(evidence());
    await writeFile(file, original);
    const args = ["approval-publication-recover", "--evidence", file, "--out", output];
    const result = run(args, false);
    expect(result.status).toBe(0);
    const recovered = JSON.parse(result.stdout);
    expect(recovered).toMatchObject({
      proposal,
      signatures: [signature],
      historyStatus: "unverified-offline",
      currentStateStatus: "unverified-offline",
    });
    expect(recovered).not.toHaveProperty("inspection");
    expect(recovered.publications[0]).not.toHaveProperty("currentOwner");
    expect(JSON.parse(await readFile(output, "utf8"))).toEqual([signature]);
    expect((await stat(output)).mode & 0o777).toBe(0o600);
    expect(await readFile(file, "utf8")).toBe(original);
    const again = run(args, false);
    expect(again.status).toBe(1);
    expect(again.stderr).toMatch(/EEXIST/);
    expect(JSON.parse(await readFile(output, "utf8"))).toEqual([signature]);
  });
  it("does not create output for corrupt combined receipt evidence", async () => {
    const file = join(directory, "evidence.json");
    const output = join(directory, "signatures.json");
    const input = evidence();
    const entry = input.receipts[0];
    if (!entry) throw new Error("Missing fixture receipt");
    entry.block.hash = `0x${"cc".repeat(32)}`;
    await writeFile(file, JSON.stringify(input));
    const result = run(["approval-publication-recover", "--evidence", file, "--out", output]);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    await expect(access(output)).rejects.toThrow();
  });
  it.each(["duplicate", "chain", "receipts", "logs", "extra"])(
    "rejects %s manifest before read RPC or output",
    async (kind) => {
      const references = evidence().references;
      const first = references.approvals[0];
      if (!first) throw new Error("Missing fixture reference");
      const input =
        kind === "extra" ? { ...references, rpcUrl: "https://private.example" } : references;
      if (kind === "duplicate") references.approvals.push(first);
      if (kind === "chain") first.chainId = 1;
      if (kind === "receipts" || kind === "logs")
        references.approvals = Array.from(
          { length: kind === "receipts" ? 33 : 257 },
          (_, index) => ({
            ...first,
            transactionHash: `0x${(index + 1).toString(16).padStart(64, "0")}`,
            logIndex: index,
          }),
        );
      const file = join(directory, "references.json");
      const output = join(directory, "signatures.json");
      await writeFile(file, JSON.stringify(input));
      const result = run(
        [
          "approval-publication-import",
          "--references",
          file,
          "--rpc-url",
          "https://example.com",
          "--out",
          output,
        ],
        false,
      );
      expect(result.status).toBe(1);
      await expect(access(output)).rejects.toThrow();
    },
  );
  it.each(["oversize", "directory", "utf8"])("bounds %s file input before RPC", async (kind) => {
    const file = kind === "directory" ? directory : join(directory, "input.json");
    if (kind === "oversize") await writeFile(file, " ".repeat(1024 * 1024 + 1));
    if (kind === "utf8") await writeFile(file, Buffer.from([0xff]));
    const result = run([
      "approval-publication-import",
      "--references",
      file,
      "--rpc-url",
      "https://example.com",
      "--out",
      join(directory, "out.json"),
    ]);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(
      kind === "oversize" ? /1 MiB/ : kind === "directory" ? /regular JSON files/ : /encoded data/,
    );
  });
});
