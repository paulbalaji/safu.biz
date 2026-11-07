import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  concatHex,
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  getAddress,
  keccak256,
  numberToHex,
  parseAbi,
  parseEther,
  zeroAddress,
  type Address,
  type Hex,
  type TransactionReceipt,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { z } from "zod";
import {
  assertSafeExecutionReceipt,
  createProposal,
  encodeExecuteTransaction,
  multiSendAbi,
  parseProposal,
  prepareSafeExecution,
  readSafeExecutionOutcome,
  safeAbi,
  safeTransactionArgs,
  safeTypedData,
  validateAndPackSignatures,
  type OwnerSignature,
  type SafeProposal,
  type SafeTransaction,
} from "../packages/core/src/index.js";
import { boundedRpcTransport } from "../apps/cli/src/rpc-transport.js";
import { officialRuntimeFixture } from "./official-runtime-fixture.js";
import { stopOwnedProcess, trackOwnedProcess } from "./owned-process.js";

// Public Anvil accounts only. This fixture never accepts a provider, fork or key.
const mnemonic = "test test test test test test test test test test test junk";
const account = (addressIndex: number) => mnemonicToAccount(mnemonic, { addressIndex });
const deployer = account(0);
const owners = [account(1), account(2), account(3)];
const replacement = account(4);
const recipient = account(6).address;
const setupAbi = parseAbi([
  "function setup(address[] owners,uint256 threshold,address to,bytes data,address fallbackHandler,address paymentToken,uint256 payment,address paymentReceiver)",
  "function changeThreshold(uint256 threshold)",
  "function swapOwner(address previousOwner,address oldOwner,address newOwner)",
]);
const proxyAbi = parseAbi(["constructor(address singleton)"]);
const tokenAbi = parseAbi([
  "constructor(address holder,uint256 amount)",
  "function transfer(address to,uint256 amount) returns (bool)",
  "function balanceOf(address holder) view returns (uint256)",
]);
const artifactSchema = z.object({
  bytecode: z.object({
    object: z
      .string()
      .regex(/^0x(?:[0-9a-fA-F]{2})+$/)
      .transform((v): Hex => `0x${v.slice(2)}`),
  }),
});
async function bytecode(path: string) {
  return artifactSchema.parse(JSON.parse(await readFile(resolve("contracts/out", path), "utf8")))
    .bytecode.object;
}

// Oracle-only Safe caller/prevalidated slot. Never added to Safu's EOA packer.
function callerApproval(owner: Address): Hex {
  return concatHex([
    numberToHex(BigInt(owner), { size: 32 }),
    numberToHex(0n, { size: 32 }),
    "0x01",
  ]);
}
function oraclePacked(entries: readonly OwnerSignature[]): Hex {
  return concatHex(
    [...entries]
      .sort((a, b) => (BigInt(a.owner) < BigInt(b.owner) ? -1 : 1))
      .map((v) => v.signature),
  );
}

const tool = execFileSync("anvil", ["--version"], {
  encoding: "utf8",
  timeout: 5000,
  maxBuffer: 4096,
});
assert.match(tool, /^anvil Version: 1\.5\.0-v1\.5\.0/m);
const server = createServer();
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert(address && typeof address !== "string");
const port = address.port;
await new Promise<void>((done, fail) => server.close((error) => (error ? fail(error) : done())));
const rpc = `http://127.0.0.1:${port}`;
const child = spawn(
  "anvil",
  ["--host", "127.0.0.1", "--port", String(port), "--chain-id", "31337", "--silent"],
  { stdio: "ignore" },
);
const ownedAnvil = trackOwnedProcess(child, "child");
let startupError: Error | undefined;
child.on("error", (error) => {
  startupError = error;
});
const abort = new AbortController();
const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(180_000)]);
const stop = () => {
  abort.abort();
  child.kill("SIGTERM");
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
const transport = boundedRpcTransport(rpc, { retryCount: 0, signal });
const client = createPublicClient({ chain: foundry, transport, cacheTime: 0, pollingInterval: 10 });
const wallet = createWalletClient({ account: deployer, chain: foundry, transport });
const results: {
  scenario: string;
  transactionHash?: Hex;
  receiptStatus?: "success" | "reverted";
  safeTxHashes?: Hex[];
  failedSafeTxHashes?: Hex[];
}[] = [];
let phase = "startup";
let oracleCases = 0;
try {
  const readyBy = Date.now() + 10_000;
  async function ready(): Promise<void> {
    if (startupError) throw startupError;
    signal.throwIfAborted();
    assert(child.exitCode === null && child.signalCode === null, "Owned Anvil exited");
    try {
      assert.equal(await client.getChainId(), 31337);
    } catch (error) {
      if (Date.now() >= readyBy) throw error;
      await delay(100);
      return ready();
    }
  }
  await ready();
  const official = await officialRuntimeFixture("1.5.0", "base");
  async function receipt(hash: Hex) {
    return client.waitForTransactionReceipt({ hash, timeout: 10_000 });
  }
  async function deployed(hash: Hex): Promise<Address> {
    const r = await receipt(hash);
    assert.equal(r.status, "success");
    assert(r.contractAddress);
    return getAddress(r.contractAddress);
  }
  const singleton = await deployed(
    await wallet.deployContract({ abi: [], bytecode: official.singleton.bytecode }),
  );
  assert.equal(
    keccak256((await client.getCode({ address: singleton })) ?? "0x"),
    official.singleton.runtimeCodeHash,
  );
  async function deploySafe(members: Address[], threshold: bigint): Promise<Address> {
    const safe = await deployed(
      await wallet.deployContract({
        abi: proxyAbi,
        bytecode: official.proxy.bytecode,
        args: [singleton],
      }),
    );
    assert.equal(
      (
        await receipt(
          await wallet.writeContract({
            address: safe,
            abi: setupAbi,
            functionName: "setup",
            args: [
              members,
              threshold,
              zeroAddress,
              "0x",
              zeroAddress,
              zeroAddress,
              0n,
              zeroAddress,
            ],
          }),
        )
      ).status,
      "success",
    );
    assert.equal(
      keccak256((await client.getCode({ address: safe })) ?? "0x"),
      official.proxy.runtimeCodeHash,
    );
    assert.deepEqual(
      await client.readContract({ address: safe, abi: safeAbi, functionName: "getOwners" }),
      members,
    );
    assert.equal(
      await client.readContract({ address: safe, abi: safeAbi, functionName: "getThreshold" }),
      threshold,
    );
    assert.equal(
      (await receipt(await wallet.sendTransaction({ to: safe, value: parseEther("2") }))).status,
      "success",
    );
    return safe;
  }
  phase = "deploy-topology";
  const root = await deploySafe(
    owners.map((v) => v.address),
    2n,
  );
  const middle = await deploySafe([root], 1n);
  const leaf = await deploySafe([middle], 1n);
  const coOwner = account(3);
  const mixed = await deploySafe([root, coOwner.address], 2n);
  const signedChild = await deploySafe(
    owners.map((v) => v.address),
    2n,
  );
  const token = await deployed(
    await wallet.deployContract({
      abi: tokenAbi,
      bytecode: await bytecode("TestToken.sol/TestToken.json"),
      args: [leaf, 1000n],
    }),
  );
  const multiSend = await deployed(
    await wallet.deployContract({
      abi: [],
      bytecode: await bytecode("MultiSendCallOnly.sol/MultiSendCallOnly.json"),
    }),
  );
  const nonce = (safe: Address) =>
    client.readContract({ address: safe, abi: safeAbi, functionName: "nonce" });
  const balance = (holder: Address) => client.getBalance({ address: holder });
  const tokens = (holder: Address) =>
    client.readContract({
      address: token,
      abi: tokenAbi,
      functionName: "balanceOf",
      args: [holder],
    });
  async function proposal(
    safe: Address,
    fields: Partial<SafeTransaction> = {},
  ): Promise<SafeProposal> {
    const p = createProposal({
      chainId: 31337,
      safe,
      transaction: {
        to: recipient,
        value: "0",
        data: "0x",
        operation: 0,
        safeTxGas: "0",
        baseGas: "0",
        gasPrice: "0",
        gasToken: zeroAddress,
        refundReceiver: zeroAddress,
        nonce: String(await nonce(safe)),
        ...fields,
      },
    });
    assert.equal(
      await client.readContract({
        address: safe,
        abi: safeAbi,
        functionName: "getTransactionHash",
        args: [...safeTransactionArgs(p.transaction), BigInt(p.transaction.nonce)],
      }),
      p.safeTxHash,
    );
    assert.deepEqual(parseProposal(JSON.parse(JSON.stringify(p))), p);
    oracleCases++;
    return p;
  }
  async function signatures(
    p: SafeProposal,
    signers = owners.slice(0, 2),
  ): Promise<OwnerSignature[]> {
    return Promise.all(
      signers.map(async (signer) => ({
        owner: signer.address,
        signature: await signer.signTypedData(safeTypedData(p)),
      })),
    );
  }
  async function wrap(
    parent: Address,
    inner: SafeProposal,
    packed = callerApproval(parent),
    fields: Partial<SafeTransaction> = {},
  ) {
    return proposal(parent, {
      to: inner.safe,
      data: encodeExecuteTransaction(inner, packed),
      ...fields,
    });
  }
  async function prepare(p: SafeProposal, entries: OwnerSignature[]) {
    return prepareSafeExecution(p, entries, client, deployer.address, {
      requireRuntimeAttestation: true,
      gasLimit: 1_500_000n,
      signal,
    });
  }
  function outcome(p: SafeProposal, r: TransactionReceipt, status: "included" | "inner-failure") {
    assert.equal(readSafeExecutionOutcome(p, "1.5.0", r).status, status);
    if (status === "included") assertSafeExecutionReceipt(p, "1.5.0", r);
    else assert.throws(() => assertSafeExecutionReceipt(p, "1.5.0", r), /Safe execution failed/);
  }
  async function execute(
    p: SafeProposal,
    entries: OwnerSignature[],
    nested: SafeProposal[] = [],
    failed: SafeProposal[] = [],
  ) {
    const plan = await prepare(p, entries);
    assert(plan.attestation);
    const r = await receipt(
      await wallet.sendTransaction({
        to: p.safe,
        data: plan.data,
        gas: plan.gas,
        gasPrice: plan.gasPrice,
      }),
    );
    assert.equal(r.status, "success");
    const sent = await client.getTransaction({ hash: r.transactionHash });
    assert.equal(sent.to?.toLowerCase(), p.safe.toLowerCase());
    assert.equal(sent.input, plan.data);
    assert.equal((await client.getBlock({ blockNumber: r.blockNumber })).hash, r.blockHash);
    const currentExecutions = [p, ...nested];
    for (const current of currentExecutions) outcome(current, r, "included");
    for (const current of failed) outcome(current, r, "inner-failure");
    const expectedNonces = new Map<Address, bigint>();
    for (const current of [...currentExecutions, ...failed]) {
      const next = BigInt(current.transaction.nonce) + 1n;
      if (next > (expectedNonces.get(current.safe) ?? 0n)) expectedNonces.set(current.safe, next);
    }
    assert.deepEqual(await Promise.all([...expectedNonces.keys()].map(nonce)), [
      ...expectedNonces.values(),
    ]);
    await assert.rejects(prepare(p, entries), /nonce does not match/);
    results.push({
      scenario: phase,
      transactionHash: r.transactionHash,
      receiptStatus: r.status,
      safeTxHashes: [p, ...nested].map((v) => v.safeTxHash),
      ...(failed.length ? { failedSafeTxHashes: failed.map((v) => v.safeTxHash) } : {}),
    });
    return r;
  }
  async function rawRefusal(p: SafeProposal, packed: Hex) {
    const before = await nonce(p.safe);
    const value = await balance(recipient);
    const r = await receipt(
      await wallet.sendTransaction({
        to: p.safe,
        data: encodeExecuteTransaction(p, packed),
        gas: 1_500_000n,
      }),
    );
    assert.equal(r.status, "reverted");
    assert(r.gasUsed < 1_500_000n, "Refusal must not be an outer out-of-gas failure");
    assert.equal(r.logs.length, 0);
    assert.equal(await nonce(p.safe), before);
    assert.equal(await balance(recipient), value);
    return r;
  }

  phase = "ordinary-2-of-3-native-and-onchain-replay-refusal";
  const ordinary = await proposal(root, { value: String(parseEther("0.1")) });
  const ordinarySignatures = await signatures(ordinary);
  const beforeOrdinary = await balance(recipient);
  await execute(ordinary, ordinarySignatures);
  assert.equal((await balance(recipient)) - beforeOrdinary, parseEther("0.1"));
  await rawRefusal(
    ordinary,
    await validateAndPackSignatures(
      ordinary,
      ordinarySignatures,
      owners.map((v) => v.address),
      2,
    ),
  );

  phase = "same-safe-eoa-nested-success-consumes-two-nonces";
  const selfInner = await proposal(root, {
    value: "13",
    nonce: String((await nonce(root)) + 1n),
  });
  const selfApprovals = await signatures(selfInner);
  await assert.rejects(prepare(selfInner, selfApprovals), /nonce does not match/);
  const selfPacked = await validateAndPackSignatures(
    selfInner,
    selfApprovals,
    owners.map((v) => v.address),
    2,
  );
  const selfOuter = await wrap(root, selfInner, selfPacked);
  assert.notEqual(selfOuter.safeTxHash, selfInner.safeTxHash);
  const selfBefore = await balance(root);
  const recipientBeforeSelf = await balance(recipient);
  await execute(selfOuter, await signatures(selfOuter), [selfInner]);
  assert.equal(selfBefore - (await balance(root)), 13n);
  assert.equal((await balance(recipient)) - recipientBeforeSelf, 13n);
  await assert.rejects(prepare(selfInner, selfApprovals), /nonce does not match/);

  phase = "same-safe-outer-success-does-not-mask-inner-failure";
  const selfFailure = await proposal(root, {
    value: String(parseEther("3")),
    safeTxGas: "100000",
    nonce: String((await nonce(root)) + 1n),
  });
  const selfFailurePacked = await validateAndPackSignatures(
    selfFailure,
    await signatures(selfFailure),
    owners.map((v) => v.address),
    2,
  );
  const selfFailureOuter = await wrap(root, selfFailure, selfFailurePacked);
  const selfFailureBalance = await balance(root);
  assert(selfFailureBalance < BigInt(selfFailure.transaction.value));
  const recipientBeforeSelfFailure = await balance(recipient);
  await execute(selfFailureOuter, await signatures(selfFailureOuter), [], [selfFailure]);
  assert.equal(await balance(root), selfFailureBalance);
  assert.equal(await balance(recipient), recipientBeforeSelfFailure);

  phase = "nested-child-with-preassembled-eoa-quorum";
  const signedInner = await proposal(signedChild, { value: "321" });
  const signedPacked = await validateAndPackSignatures(
    signedInner,
    await signatures(signedInner),
    owners.map((v) => v.address),
    2,
  );
  const signedOuter = await wrap(root, signedInner, signedPacked);
  const signedChildBalance = await balance(signedChild);
  const signedRecipientBalance = await balance(recipient);
  await execute(signedOuter, await signatures(signedOuter), [signedInner]);
  assert.equal(signedChildBalance - (await balance(signedChild)), 321n);
  assert.equal((await balance(recipient)) - signedRecipientBalance, 321n);

  const plannedSignedChild = await proposal(signedChild, { value: "456" });
  const plannedSignedApprovals = await signatures(plannedSignedChild);
  const plannedSignedPacked = await validateAndPackSignatures(
    plannedSignedChild,
    plannedSignedApprovals,
    owners.map((v) => v.address),
    2,
  );
  const plannedSignedParent = await wrap(root, plannedSignedChild, plannedSignedPacked);
  const plannedParentApprovals = await signatures(plannedSignedParent);
  await prepare(plannedSignedParent, plannedParentApprovals);
  phase = "signed-child-nonce-advance";
  const signedIntervening = await proposal(signedChild);
  await execute(signedIntervening, await signatures(signedIntervening));

  phase = "child-eoa-signature-nonce-drift-refusal";
  const actualSignedChild = await proposal(signedChild, {
    ...plannedSignedChild.transaction,
    nonce: String(await nonce(signedChild)),
  });
  assert.notEqual(actualSignedChild.safeTxHash, plannedSignedChild.safeTxHash);
  assert.equal(
    encodeExecuteTransaction(actualSignedChild, plannedSignedPacked),
    plannedSignedParent.transaction.data,
  );
  await assert.rejects(
    validateAndPackSignatures(
      actualSignedChild,
      plannedSignedApprovals,
      owners.map((v) => v.address),
      2,
    ),
    /Signature does not match/,
  );
  assert.equal(await nonce(root), BigInt(plannedSignedParent.transaction.nonce));
  // Safe 1.5 bubbles the child's signature-check revert.
  await assert.rejects(prepare(plannedSignedParent, plannedParentApprovals), /GS026/);
  const signedRefusalBalance = await balance(signedChild);
  const signedRefusal = await rawRefusal(
    plannedSignedParent,
    await validateAndPackSignatures(
      plannedSignedParent,
      plannedParentApprovals,
      owners.map((v) => v.address),
      2,
    ),
  );
  assert.equal(await balance(signedChild), signedRefusalBalance);
  assert.equal(await nonce(signedChild), BigInt(actualSignedChild.transaction.nonce));
  results.push({
    scenario: phase,
    transactionHash: signedRefusal.transactionHash,
    receiptStatus: signedRefusal.status,
    safeTxHashes: [plannedSignedParent.safeTxHash],
  });

  phase = "two-level-safe-native";
  const innerNative = await proposal(middle, { value: String(parseEther("0.2")) });
  const outerNative = await wrap(root, innerNative);
  const beforeNative = await balance(recipient);
  const sourceNative = await balance(middle);
  await execute(outerNative, await signatures(outerNative), [innerNative]);
  assert.equal((await balance(recipient)) - beforeNative, parseEther("0.2"));
  assert.equal(sourceNative - (await balance(middle)), parseEther("0.2"));

  phase = "three-level-safe-erc20";
  const erc20 = await proposal(leaf, {
    to: token,
    data: encodeFunctionData({ abi: tokenAbi, functionName: "transfer", args: [recipient, 7n] }),
  });
  const middleErc20 = await wrap(middle, erc20);
  const outerErc20 = await wrap(root, middleErc20);
  await execute(outerErc20, await signatures(outerErc20), [middleErc20, erc20]);
  assert.equal(await tokens(recipient), 7n);
  assert.equal(await tokens(leaf), 993n);

  phase = "three-level-safe-multisend-native-and-erc20";
  const transfer = encodeFunctionData({
    abi: tokenAbi,
    functionName: "transfer",
    args: [recipient, 11n],
  });
  const batch = concatHex([
    "0x00",
    recipient,
    numberToHex(parseEther("0.3"), { size: 32 }),
    numberToHex(0, { size: 32 }),
    "0x00",
    token,
    numberToHex(0, { size: 32 }),
    numberToHex((transfer.length - 2) / 2, { size: 32 }),
    transfer,
  ]);
  const leafBatch = await proposal(leaf, {
    to: multiSend,
    operation: 1,
    data: encodeFunctionData({ abi: multiSendAbi, functionName: "multiSend", args: [batch] }),
  });
  const middleBatch = await wrap(middle, leafBatch);
  const outerBatch = await wrap(root, middleBatch);
  const beforeBatch = await balance(recipient);
  const sourceBatch = await balance(leaf);
  await execute(outerBatch, await signatures(outerBatch), [middleBatch, leafBatch]);
  assert.equal((await balance(recipient)) - beforeBatch, parseEther("0.3"));
  assert.equal(sourceBatch - (await balance(leaf)), parseEther("0.3"));
  assert.equal(await tokens(recipient), 18n);
  assert.equal(await tokens(leaf), 982n);

  phase = "mixed-eoa-and-safe-owner-with-explicit-core-refusal";
  const mixedProposal = await proposal(mixed, { value: String(parseEther("0.1")) });
  const mixedEoa = await signatures(mixedProposal, [coOwner]);
  await assert.rejects(prepare(mixedProposal, mixedEoa), /Insufficient signatures/);
  const mixedEntries = [{ owner: root, signature: callerApproval(root) }, ...mixedEoa];
  await assert.rejects(prepare(mixedProposal, mixedEntries), /canonical low-s Safe EOA signature/);
  const outerMixed = await wrap(root, mixedProposal, oraclePacked(mixedEntries));
  const beforeMixed = await balance(recipient);
  await execute(outerMixed, await signatures(outerMixed), [mixedProposal]);
  assert.equal((await balance(recipient)) - beforeMixed, parseEther("0.1"));

  phase = "signature-and-scope-refusals";
  const candidate = await proposal(root);
  const valid = await signatures(candidate);
  const currentOwners = owners.map((v) => v.address);
  const first = valid[0];
  assert(first);
  await assert.rejects(prepare(candidate, [first]), /Insufficient signatures/);
  await assert.rejects(prepare(candidate, [first, first]), /Duplicate signer/);
  await assert.rejects(
    prepare(candidate, await signatures(candidate, [replacement, coOwner])),
    /not a current Safe owner/,
  );
  const different = await proposal(root, { value: "1" });
  await assert.rejects(prepare(candidate, await signatures(different)), /Signature does not match/);
  const future = await proposal(root, { nonce: String((await nonce(root)) + 1n) });
  await assert.rejects(prepare(future, await signatures(future)), /nonce does not match/);
  const wrongChain = createProposal({ chainId: 1, safe: root, transaction: candidate.transaction });
  await assert.rejects(
    prepare(wrongChain, await signatures(wrongChain)),
    /RPC chain does not match/,
  );
  const nestedCandidate = await proposal(middle);
  await assert.rejects(
    prepare(nestedCandidate, [{ owner: root, signature: callerApproval(root) }]),
    /canonical low-s Safe EOA signature/,
  );
  const contractHeader: Hex = `0x${callerApproval(root).slice(2, -2)}00`;
  await assert.rejects(
    prepare(nestedCandidate, [{ owner: root, signature: contractHeader }]),
    /canonical low-s Safe EOA signature/,
  );
  await assert.rejects(
    prepare(nestedCandidate, [
      { owner: root, signature: concatHex([contractHeader, numberToHex(0, { size: 32 })]) },
    ]),
    /65-byte EOA signature/,
  );
  await rawRefusal(nestedCandidate, callerApproval(root));
  await rawRefusal(candidate, first.signature);
  await rawRefusal(candidate, concatHex([first.signature, first.signature]));
  const sorted = await validateAndPackSignatures(candidate, valid, currentOwners, 2);
  const reversed: Hex = `0x${sorted.slice(132)}${sorted.slice(2, 132)}`;
  await rawRefusal(candidate, reversed);
  results.push({ scenario: phase });

  phase = "inner-failure-with-outer-success-is-not-destination-success";
  const failingLeaf = await proposal(leaf, {
    to: token,
    safeTxGas: "100000",
    data: encodeFunctionData({ abi: tokenAbi, functionName: "transfer", args: [zeroAddress, 1n] }),
  });
  const middleFailure = await wrap(middle, failingLeaf);
  const outerFailure = await wrap(root, middleFailure);
  const beforeFailure = await tokens(leaf);
  const failureReceipt = await execute(outerFailure, await signatures(outerFailure), [
    middleFailure,
  ]);
  outcome(failingLeaf, failureReceipt, "inner-failure");
  assert.equal(await nonce(leaf), BigInt(failingLeaf.transaction.nonce) + 1n);
  assert.equal(await tokens(leaf), beforeFailure);
  assert.equal(await tokens(zeroAddress), 0n);

  phase = "child-nonce-drift-is-not-bound-by-parent-hash";
  const plannedChild = await proposal(middle, { value: "123" });
  const plannedParent = await wrap(root, plannedChild, callerApproval(root), {
    nonce: String((await nonce(root)) + 1n),
  });
  const captured = await signatures(plannedParent);
  const interveningChild = await proposal(middle);
  const interveningParent = await wrap(root, interveningChild);
  await execute(interveningParent, await signatures(interveningParent), [interveningChild]);
  const actualChild = await proposal(middle, {
    ...plannedChild.transaction,
    nonce: String(await nonce(middle)),
  });
  assert.notEqual(actualChild.safeTxHash, plannedChild.safeTxHash);
  assert.equal(
    encodeExecuteTransaction(actualChild, callerApproval(root)),
    encodeExecuteTransaction(plannedChild, callerApproval(root)),
  );
  const driftBefore = await balance(recipient);
  const driftReceipt = await execute(plannedParent, captured, [actualChild]);
  assert.deepEqual(readSafeExecutionOutcome(plannedChild, "1.5.0", driftReceipt), {
    status: "unverified",
    reason: "missing_outcome",
  });
  assert.equal((await balance(recipient)) - driftBefore, 123n);

  phase = "fresh-threshold-invalidates-captured-quorum";
  const queuedThreshold = await proposal(root, { nonce: String((await nonce(root)) + 1n) });
  const oldQuorum = await signatures(queuedThreshold);
  const changeThreshold = await proposal(root, {
    to: root,
    data: encodeFunctionData({ abi: setupAbi, functionName: "changeThreshold", args: [3n] }),
  });
  await execute(changeThreshold, await signatures(changeThreshold));
  assert.equal(
    await client.readContract({ address: root, abi: safeAbi, functionName: "getThreshold" }),
    3n,
  );
  await assert.rejects(prepare(queuedThreshold, oldQuorum), /Insufficient signatures/);
  await execute(queuedThreshold, await signatures(queuedThreshold, owners));

  phase = "fresh-owner-set-invalidates-captured-signatures";
  const oldOwner = owners[0];
  assert(oldOwner);
  const queuedOwner = await proposal(root, { nonce: String((await nonce(root)) + 1n) });
  const oldApprovals = await signatures(queuedOwner, owners);
  const swap = await proposal(root, {
    to: root,
    data: encodeFunctionData({
      abi: setupAbi,
      functionName: "swapOwner",
      args: ["0x0000000000000000000000000000000000000001", oldOwner.address, replacement.address],
    }),
  });
  await execute(swap, await signatures(swap, owners));
  const newOwners = [replacement, ...owners.slice(1)];
  assert.deepEqual(
    await client.readContract({ address: root, abi: safeAbi, functionName: "getOwners" }),
    newOwners.map((v) => v.address),
  );
  await assert.rejects(prepare(queuedOwner, oldApprovals), /not a current Safe owner/);
  await execute(queuedOwner, await signatures(queuedOwner, newOwners));

  const report = {
    scope: "owned-local-Anvil-only",
    tool: tool.trim(),
    topology: { root, middle, leaf, mixed, signedChild },
    oracleCases,
    results,
    limits: [
      "No EIP-1271 or contract-owner signing support added",
      "Caller/prevalidated nested slots are oracle-only",
      "Nested EOA signatures are preassembled by this fixture, not a nested-signing UI",
      "Outer success does not prove inner outcome or child nonce",
      "No physical wallet, public chain, Hyperlane account or production evidence",
    ],
  };
  if (process.argv[2])
    await writeFile(resolve(process.argv[2]), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error(`Nested Safe fixture failed in ${phase}`);
  throw error;
} finally {
  abort.abort();
  process.removeListener("SIGINT", stop);
  process.removeListener("SIGTERM", stop);
  await stopOwnedProcess(ownedAnvil);
}
