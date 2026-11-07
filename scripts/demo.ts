import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import {
  concatHex,
  createWalletClient,
  encodeFunctionData,
  getAddress,
  http,
  keccak256,
  numberToHex,
  parseAbi,
  parseEther,
  parseEventLogs,
  toHex,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import {
  createProposal,
  parseProposal,
  safeAbi,
  safeTransactionArgs,
  multiSendAbi,
  ownerSignatureSchema,
  proposalSchema,
  validateAndPackSignatures,
  encodeExecuteTransaction,
  readSafeExecutionOutcome,
  assertSafeExecutionReceipt,
  safeExecutionEventsAbi,
  browserExecutionPolicyReason,
  prepareSafeExecution,
} from "@safu/core";
import { connect } from "../apps/cli/src/runtime.js";
import { officialRuntimeFixture } from "./official-runtime-fixture.js";
import { stopOwnedProcess, trackOwnedProcess, type OwnedProcessHandle } from "./owned-process.js";
import { runOwnedCommand, stopOwnedCommands } from "./owned-command.js";

// Public Anvil development mnemonic. Never use these accounts on a public chain.
const DEV_MNEMONIC = "test test test test test test test test test test test junk";
const deployer = mnemonicToAccount(DEV_MNEMONIC, { addressIndex: 0 });
const owners = [1, 2, 3].map((addressIndex) => mnemonicToAccount(DEV_MNEMONIC, { addressIndex }));
const recipient = mnemonicToAccount(DEV_MNEMONIC, { addressIndex: 4 }).address;
const setupAbi = parseAbi([
  "function setup(address[] owners, uint256 threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address payable paymentReceiver)",
]);
const proxyAbi = parseAbi(["constructor(address singleton)"]);
const tokenAbi = parseAbi([
  "constructor(address holder, uint256 amount)",
  "function transfer(address to, uint256 amount) returns (bool)",
  "function balanceOf(address owner) view returns (uint256)",
]);

async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("Could not reserve a local port");
  const port = address.port;
  await new Promise<void>((resolveClose, reject) =>
    server.close((error) => (error ? reject(error) : resolveClose())),
  );
  return port;
}

async function bytecode(relative: string): Promise<Hex> {
  const artifact: unknown = JSON.parse(await readFile(resolve("contracts/out", relative), "utf8"));
  if (typeof artifact !== "object" || artifact === null || !("bytecode" in artifact))
    throw new Error("Missing fixture bytecode");
  const code = artifact.bytecode;
  if (
    typeof code !== "object" ||
    code === null ||
    !("object" in code) ||
    typeof code.object !== "string" ||
    !/^0x[0-9a-fA-F]+$/.test(code.object)
  ) {
    throw new Error("Invalid fixture bytecode");
  }
  return `0x${code.object.slice(2)}`;
}

function keyFor(index: number): Hex {
  const key = mnemonicToAccount(DEV_MNEMONIC, { addressIndex: index }).getHdKey().privateKey;
  if (!key) throw new Error("Development key unavailable");
  return toHex(key);
}

const ownedCliChildren = new Set<OwnedProcessHandle>();

async function cli(args: string[], key?: Hex, expected: true | RegExp = true): Promise<string> {
  const env = { ...process.env };
  delete env.SAFU_PRIVATE_KEY;
  if (key !== undefined) env.SAFU_PRIVATE_KEY = key;
  const result = await runOwnedCommand(
    ownedCliChildren,
    process.execPath,
    [resolve("apps/cli/dist/index.js"), ...args],
    { env, timeoutMs: 30_000, maxOutputBytes: 2 * 1024 * 1024 },
  );
  if (expected === true) {
    if (result.status !== 0) throw new Error(`CLI failed: ${result.stderr}`);
  } else {
    assert.equal(result.status, 1, "CLI should have refused this operation");
    assert.match(result.stderr, expected);
  }
  return result.stdout;
}

async function main() {
  const directory = await mkdtemp(join(tmpdir(), "safu-demo-"));
  const port = await freePort();
  const rpcUrl = `http://127.0.0.1:${port}`;
  const anvil = spawn(
    "anvil",
    ["--host", "127.0.0.1", "--port", String(port), "--chain-id", "31337", "--silent"],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  const ownedAnvil = trackOwnedProcess(anvil, "child");
  let startupError: Error | undefined;
  anvil.on("error", (error: Error) => {
    startupError = error;
  });
  const client = connect(rpcUrl);
  const wallet = createWalletClient({ account: deployer, chain: foundry, transport: http(rpcUrl) });
  try {
    const deadline = Date.now() + 10_000;
    async function waitForAnvil(): Promise<void> {
      if (startupError) throw startupError;
      try {
        await client.getChainId();
      } catch {
        if (Date.now() > deadline) throw new Error("Local Anvil did not start");
        await delay(100);
        return waitForAnvil();
      }
    }
    await waitForAnvil();
    assert.equal(await client.getChainId(), 31337);

    async function deployedAddress(hash: Hex): Promise<Address> {
      const receipt = await client.waitForTransactionReceipt({ hash });
      if (!receipt.contractAddress || receipt.status !== "success")
        throw new Error("Fixture deployment failed");
      return getAddress(receipt.contractAddress);
    }
    async function deployBytecode(deploymentBytecode: Hex): Promise<Address> {
      return deployedAddress(
        await wallet.deployContract({ abi: [], bytecode: deploymentBytecode }),
      );
    }
    async function deploy(relative: string): Promise<Address> {
      return deployBytecode(await bytecode(relative));
    }
    const official = await officialRuntimeFixture("1.5.0", "base");
    const singleton = await deployBytecode(official.singleton.bytecode);
    assert.equal(
      keccak256((await client.getCode({ address: singleton })) ?? "0x"),
      official.singleton.runtimeCodeHash,
    );
    const safe = await deployedAddress(
      await wallet.deployContract({
        abi: proxyAbi,
        bytecode: official.proxy.bytecode,
        args: [singleton],
      }),
    );
    const initialized = await client.waitForTransactionReceipt({
      hash: await wallet.writeContract({
        address: safe,
        abi: setupAbi,
        functionName: "setup",
        args: [
          owners.map((owner) => owner.address),
          2n,
          zeroAddress,
          "0x",
          zeroAddress,
          zeroAddress,
          0n,
          zeroAddress,
        ],
      }),
    });
    assert.equal(initialized.status, "success");
    assert.equal(
      keccak256((await client.getCode({ address: safe })) ?? "0x"),
      official.proxy.runtimeCodeHash,
    );
    assert.deepEqual(
      await client.readContract({ address: safe, abi: safeAbi, functionName: "getOwners" }),
      owners.map((owner) => owner.address),
    );
    assert.equal(
      await client.readContract({ address: safe, abi: safeAbi, functionName: "getThreshold" }),
      2n,
    );
    const multiSend = await deploy("MultiSendCallOnly.sol/MultiSendCallOnly.json");
    await client.waitForTransactionReceipt({
      hash: await wallet.sendTransaction({ to: safe, value: parseEther("5") }),
    });
    const tokenCreation = await client.waitForTransactionReceipt({
      hash: await wallet.deployContract({
        abi: tokenAbi,
        bytecode: await bytecode("TestToken.sol/TestToken.json"),
        args: [safe, 1000n],
      }),
    });
    if (!tokenCreation.contractAddress) throw new Error("Fixture token deployment failed");
    const token = getAddress(tokenCreation.contractAddress);

    const oracleCases = Array.from({ length: 16 }, (_, i) =>
      createProposal({
        chainId: 31337,
        safe,
        transaction: {
          to: recipient,
          value: String(i),
          data: toHex(`oracle-${i}`),
          operation: i % 2 === 0 ? 0 : 1,
          safeTxGas: String(i * 11),
          baseGas: String(i * 7),
          gasPrice: String(i * 3),
          gasToken: zeroAddress,
          refundReceiver: deployer.address,
          nonce: String(i),
        },
      }),
    );
    await Promise.all(
      oracleCases.map(async (proposal) => {
        const oracle = await client.readContract({
          address: safe,
          abi: safeAbi,
          functionName: "getTransactionHash",
          args: [...safeTransactionArgs(proposal.transaction), BigInt(proposal.transaction.nonce)],
        });
        assert.equal(
          proposal.safeTxHash,
          oracle,
          "TypeScript hash must match deployed Safe oracle",
        );
        assert.deepEqual(parseProposal(JSON.parse(JSON.stringify(proposal))), proposal);
      }),
    );

    async function collectSignatures(name: string, proposalFile: string) {
      const signatureFiles = [join(directory, `${name}-1.json`), join(directory, `${name}-2.json`)];
      await signatureFiles.reduce(async (previous, filename, index) => {
        await previous;
        await cli(
          ["sign", "--proposal", proposalFile, "--rpc-url", rpcUrl, "--out", filename],
          keyFor(index + 1),
        );
      }, Promise.resolve());
      const signatureData: unknown[] = await Promise.all(
        signatureFiles.map(async (filename) => JSON.parse(await readFile(filename, "utf8"))),
      );
      const signatures = signatureData.flatMap((entries) => {
        if (!Array.isArray(entries)) throw new Error("Invalid signature file");
        return entries;
      });
      const signatureFile = join(directory, `${name}-signatures.json`);
      await writeFile(signatureFile, JSON.stringify(signatures), { mode: 0o600 });
      return signatureFile;
    }

    async function execute(name: string, to: Address, value: bigint, data: Hex, operation: 0 | 1) {
      const proposalFile = join(directory, `${name}.json`);
      const nonce = await client.readContract({
        address: safe,
        abi: safeAbi,
        functionName: "nonce",
      });
      await cli([
        "propose",
        "--chain-id",
        "31337",
        "--safe",
        safe,
        "--to",
        to,
        "--value",
        String(value),
        "--data",
        data,
        "--operation",
        String(operation),
        "--nonce",
        String(nonce),
        "--out",
        proposalFile,
      ]);
      const signatureFile = await collectSignatures(name, proposalFile);
      await cli(
        [
          "simulate",
          "--proposal",
          proposalFile,
          "--signatures",
          signatureFile,
          "--rpc-url",
          rpcUrl,
        ],
        keyFor(0),
      );
      const result: unknown = JSON.parse(
        await cli(
          [
            "execute",
            "--proposal",
            proposalFile,
            "--signatures",
            signatureFile,
            "--rpc-url",
            rpcUrl,
          ],
          keyFor(0),
        ),
      );
      await cli(
        ["execute", "--proposal", proposalFile, "--signatures", signatureFile, "--rpc-url", rpcUrl],
        keyFor(0),
        /nonce does not match/,
      );
      return result;
    }

    const before = await client.getBalance({ address: recipient });
    const native = await execute("native", recipient, parseEther("1"), "0x", 0);
    assert.equal(await client.getBalance({ address: recipient }), before + parseEther("1"));
    const erc20 = await execute(
      "erc20",
      token,
      0n,
      encodeFunctionData({ abi: tokenAbi, functionName: "transfer", args: [recipient, 25n] }),
      0,
    );
    assert.equal(
      await client.readContract({
        address: token,
        abi: tokenAbi,
        functionName: "balanceOf",
        args: [recipient],
      }),
      25n,
    );
    const tokenCall = encodeFunctionData({
      abi: tokenAbi,
      functionName: "transfer",
      args: [recipient, 10n],
    });
    function batchCall(to: Address, value: bigint, data: Hex) {
      return concatHex([
        numberToHex(0, { size: 1 }),
        to,
        numberToHex(value, { size: 32 }),
        numberToHex((data.length - 2) / 2, { size: 32 }),
        data,
      ]);
    }
    const batchData = encodeFunctionData({
      abi: multiSendAbi,
      functionName: "multiSend",
      args: [
        concatHex([batchCall(recipient, parseEther("0.5"), "0x"), batchCall(token, 0n, tokenCall)]),
      ],
    });
    const batch = await execute("multisend", multiSend, 0n, batchData, 1);
    assert.equal(await client.getBalance({ address: recipient }), before + parseEther("1.5"));
    assert.equal(
      await client.readContract({
        address: token,
        abi: tokenAbi,
        functionName: "balanceOf",
        args: [recipient],
      }),
      35n,
    );
    assert.equal(
      await client.readContract({ address: safe, abi: safeAbi, functionName: "nonce" }),
      3n,
    );

    const refundRecipient = mnemonicToAccount(DEV_MNEMONIC, { addressIndex: 5 }).address;
    const refusingRecipient = await deploy("NativeBatchRecipient.sol/NativeBatchRecipient.json");
    const refundToken = await deployedAddress(
      await wallet.deployContract({
        abi: tokenAbi,
        bytecode: await bytecode("TestToken.sol/TestToken.json"),
        args: [safe, 1_000_000_000n],
      }),
    );
    async function deployRefundToken(
      name: "GuidedTransferToken" | "RefundReturnToken",
      mode: boolean,
    ) {
      return deployedAddress(
        await wallet.deployContract({
          abi: parseAbi(["constructor(address holder,uint256 amount,bool mode)"]),
          bytecode: await bytecode(`${name}.sol/${name}.json`),
          args: [safe, 1_000_000_000n, mode],
        }),
      );
    }
    const falseRefundToken = await deployRefundToken("GuidedTransferToken", true);
    const emptyRefundToken = await deployRefundToken("RefundReturnToken", false);
    const shortRefundToken = await deployRefundToken("RefundReturnToken", true);
    const refunds: {
      scenario: string;
      transactionHash: Hex;
      safeTxHash: Hex;
      receiptStatus: "success" | "reverted";
      outcome: "included" | "inner-failure" | "reverted";
      submission: "CLI" | "owned-raw-oracle";
      gasToken: Address;
      refundReceiver: Address;
      effectiveRefundReceiver: Address;
      payment: string;
      signedGasPrice: string;
      baseGas: string;
      effectiveGasPrice: string;
      receiptGasUsed: string;
      payerGasFeeWei: string;
      payerNativeDeltaWei: string;
      tokenTransferReturnData?: Hex;
    }[] = [];

    async function verifyRefund(
      name: string,
      gasToken: Address,
      refundReceiver: Address,
      to: Address,
      value: bigint,
      expected: "included" | "inner-failure" | RegExp,
      options: { tokenReturnData?: Hex; cappedNativeGasPrice?: bigint } = {},
    ) {
      const gasPrice = options.cappedNativeGasPrice ?? 1n;
      const beneficiary = refundReceiver === zeroAddress ? deployer.address : refundReceiver;
      if (options.cappedNativeGasPrice !== undefined) assert.equal(gasToken, zeroAddress);
      const observedToken = gasToken === zeroAddress ? refundToken : gasToken;
      async function state() {
        const [
          nonce,
          safeNative,
          destinationNative,
          refundNative,
          refusingNative,
          payerNative,
          safeToken,
          refundedToken,
        ] = await Promise.all([
          client.readContract({ address: safe, abi: safeAbi, functionName: "nonce" }),
          client.getBalance({ address: safe }),
          client.getBalance({ address: recipient }),
          client.getBalance({ address: refundRecipient }),
          client.getBalance({ address: refusingRecipient }),
          client.getBalance({ address: deployer.address }),
          client.readContract({
            address: observedToken,
            abi: tokenAbi,
            functionName: "balanceOf",
            args: [safe],
          }),
          client.readContract({
            address: observedToken,
            abi: tokenAbi,
            functionName: "balanceOf",
            args: [beneficiary],
          }),
        ]);
        return {
          nonce,
          safeNative,
          destinationNative,
          refundNative,
          refusingNative,
          payerNative,
          safeToken,
          refundedToken,
        };
      }
      const beforeRefund = await state();
      if (gasToken === token) assert(beforeRefund.safeToken < 21_000n);
      let tokenTransferReturnData: Hex | undefined;
      if (options.tokenReturnData !== undefined) {
        assert.notEqual(gasToken, zeroAddress);
        assert(beforeRefund.safeToken >= 1_000_000n, "Return-shape cases must have funded refunds");
        const result = await client.call({
          account: safe,
          to: gasToken,
          data: encodeFunctionData({
            abi: tokenAbi,
            functionName: "transfer",
            args: [refundReceiver, 1n],
          }),
        });
        tokenTransferReturnData = result.data ?? "0x";
        assert.equal(tokenTransferReturnData, options.tokenReturnData);
        assert.deepEqual(await state(), beforeRefund, "Token eth_call must not persist effects");
      }
      const proposal = createProposal({
        chainId: 31337,
        safe,
        transaction: {
          to,
          value: String(value),
          data: "0x",
          operation: 0,
          safeTxGas: "100000",
          baseGas: "21000",
          gasPrice: gasPrice.toString(),
          gasToken,
          refundReceiver,
          nonce: String(beforeRefund.nonce),
        },
      });
      assert.equal(
        await client.readContract({
          address: safe,
          abi: safeAbi,
          functionName: "getTransactionHash",
          args: [...safeTransactionArgs(proposal.transaction), beforeRefund.nonce],
        }),
        proposal.safeTxHash,
      );
      assert.match(browserExecutionPolicyReason(proposal) ?? "", /without Safe gas refunds/);
      const proposalFile = join(directory, `${name}.json`);
      await writeFile(proposalFile, JSON.stringify(proposal), { mode: 0o600 });
      const signatureFile = await collectSignatures(name, proposalFile);
      const signatures = z
        .array(ownerSignatureSchema)
        .parse(JSON.parse(await readFile(signatureFile, "utf8")));
      const packed = await validateAndPackSignatures(
        proposal,
        signatures,
        owners.map((owner) => owner.address),
        2,
      );
      const data = encodeExecuteTransaction(proposal, packed);
      const args = ["--proposal", proposalFile, "--signatures", signatureFile, "--rpc-url", rpcUrl];
      const payerNonce = await client.getTransactionCount({ address: deployer.address });
      if (expected instanceof RegExp) {
        await assert.rejects(
          prepareSafeExecution(proposal, signatures, client, deployer.address, {
            requireRuntimeAttestation: true,
          }),
          expected,
        );
      }
      const refusal =
        expected instanceof RegExp
          ? /^safu: RPC request failed\. Inspect any accepted transaction before retrying\.\n$/
          : /Safe simulation did not return success/;
      await cli(["simulate", ...args], keyFor(0), expected === "included" ? true : refusal);
      let transactionHash: Hex;
      if (expected === "included") {
        const result = z
          .object({
            status: z.literal("included"),
            transactionHash: proposalSchema.shape.safeTxHash,
            safeTxHash: proposalSchema.shape.safeTxHash,
          })
          .parse(JSON.parse(await cli(["execute", ...args], keyFor(0))));
        assert.equal(result.safeTxHash, proposal.safeTxHash);
        transactionHash = result.transactionHash;
      } else {
        await cli(["execute", ...args], keyFor(0), refusal);
        assert.deepEqual(await state(), beforeRefund);
        assert.equal(await client.getTransactionCount({ address: deployer.address }), payerNonce);
        transactionHash = await wallet.sendTransaction({
          to: safe,
          data,
          gas: 1_500_000n,
          gasPrice: await client.getGasPrice(),
        });
      }
      const receipt = await client.waitForTransactionReceipt({ hash: transactionHash });
      const sent = await client.getTransaction({ hash: transactionHash });
      assert.equal(sent.to?.toLowerCase(), safe.toLowerCase());
      assert.equal(getAddress(sent.from), deployer.address);
      assert.equal(sent.nonce, payerNonce);
      assert.equal(sent.value, 0n);
      assert.equal(sent.input, data);
      assert.equal(
        (await client.getBlock({ blockNumber: receipt.blockNumber })).hash,
        receipt.blockHash,
      );
      assert(receipt.effectiveGasPrice > 0n);
      const payerGasFee = receipt.gasUsed * receipt.effectiveGasPrice;
      const afterRefund = await state();
      let payment = 0n;
      if (expected instanceof RegExp) {
        assert.equal(receipt.status, "reverted");
        assert(
          receipt.gasUsed < 1_500_000n,
          "Refund refusal must not be an outer out-of-gas failure",
        );
        assert.equal(receipt.logs.length, 0);
        assert.deepEqual(afterRefund, {
          ...beforeRefund,
          payerNative: beforeRefund.payerNative - payerGasFee,
        });
      } else {
        assert.equal(receipt.status, "success");
        assert.equal(readSafeExecutionOutcome(proposal, "1.5.0", receipt).status, expected);
        if (expected === "included") assertSafeExecutionReceipt(proposal, "1.5.0", receipt);
        else
          assert.throws(
            () => assertSafeExecutionReceipt(proposal, "1.5.0", receipt),
            /Safe execution failed/,
          );
        const events = parseEventLogs({
          abi: safeExecutionEventsAbi("1.5.0"),
          logs: receipt.logs,
        }).filter(
          (log) => getAddress(log.address) === safe && log.args.txHash === proposal.safeTxHash,
        );
        assert.equal(events.length, 1);
        const event = events[0];
        assert(event);
        assert.equal(
          event.eventName,
          expected === "included" ? "ExecutionSuccess" : "ExecutionFailure",
        );
        payment = event.args.payment;
        const paymentRate =
          gasToken === zeroAddress && gasPrice > receipt.effectiveGasPrice
            ? receipt.effectiveGasPrice
            : gasPrice;
        const baseGas = BigInt(proposal.transaction.baseGas);
        // These empty-data value calls cannot earn EVM storage gas refunds.
        const paymentUpperBound = (receipt.gasUsed + baseGas) * paymentRate;
        assert(payment >= baseGas * paymentRate);
        assert(payment <= paymentUpperBound);
        if (options.cappedNativeGasPrice !== undefined) {
          assert(gasPrice > receipt.effectiveGasPrice, "Native refund price cap must be exercised");
          assert(
            baseGas * gasPrice > paymentUpperBound,
            "An uncapped refund must exceed the receipt-derived upper bound",
          );
        }
        const nativePayment = gasToken === zeroAddress ? payment : 0n;
        const tokenPayment = gasToken === zeroAddress ? 0n : payment;
        const delivered = expected === "included" ? value : 0n;
        assert.deepEqual(afterRefund, {
          ...beforeRefund,
          nonce: beforeRefund.nonce + 1n,
          safeNative: beforeRefund.safeNative - delivered - nativePayment,
          destinationNative: beforeRefund.destinationNative + delivered,
          refundNative:
            beforeRefund.refundNative + (beneficiary === refundRecipient ? nativePayment : 0n),
          payerNative:
            beforeRefund.payerNative -
            payerGasFee +
            (beneficiary === deployer.address ? nativePayment : 0n),
          safeToken: beforeRefund.safeToken - tokenPayment,
          refundedToken: beforeRefund.refundedToken + tokenPayment,
        });
        await cli(["execute", ...args], keyFor(0), /nonce does not match/);
      }
      assert.equal(await client.getTransactionCount({ address: deployer.address }), payerNonce + 1);
      refunds.push({
        scenario: name,
        transactionHash,
        safeTxHash: proposal.safeTxHash,
        receiptStatus: receipt.status,
        outcome: expected instanceof RegExp ? "reverted" : expected,
        submission: expected === "included" ? "CLI" : "owned-raw-oracle",
        gasToken,
        refundReceiver,
        effectiveRefundReceiver: beneficiary,
        payment: payment.toString(),
        signedGasPrice: gasPrice.toString(),
        baseGas: proposal.transaction.baseGas,
        effectiveGasPrice: receipt.effectiveGasPrice.toString(),
        receiptGasUsed: receipt.gasUsed.toString(),
        payerGasFeeWei: payerGasFee.toString(),
        payerNativeDeltaWei: (afterRefund.payerNative - beforeRefund.payerNative).toString(),
        ...(tokenTransferReturnData === undefined ? {} : { tokenTransferReturnData }),
      });
    }
    await verifyRefund("native-refund", zeroAddress, refundRecipient, recipient, 17n, "included");
    await verifyRefund("token-refund", refundToken, refundRecipient, recipient, 19n, "included");
    await verifyRefund(
      "native-refund-refused",
      zeroAddress,
      refusingRecipient,
      recipient,
      23n,
      /GS011/,
    );
    await verifyRefund("token-refund-underfunded", token, refundRecipient, recipient, 29n, /GS012/);
    await verifyRefund(
      "token-refund-false-return",
      falseRefundToken,
      refundRecipient,
      recipient,
      31n,
      /GS012/,
      { tokenReturnData: numberToHex(0, { size: 32 }) },
    );
    await verifyRefund(
      "token-refund-empty-return",
      emptyRefundToken,
      refundRecipient,
      recipient,
      37n,
      "included",
      { tokenReturnData: "0x" },
    );
    await verifyRefund(
      "token-refund-short-return",
      shortRefundToken,
      refundRecipient,
      recipient,
      41n,
      /GS012/,
      { tokenReturnData: "0x01" },
    );
    await verifyRefund(
      "native-refund-default-receiver-capped",
      zeroAddress,
      zeroAddress,
      recipient,
      43n,
      "included",
      { cappedNativeGasPrice: 1_000_000_000_000n },
    );
    await verifyRefund(
      "token-refund-default-receiver",
      refundToken,
      zeroAddress,
      recipient,
      47n,
      "included",
    );
    await verifyRefund(
      "inner-failure-with-refund",
      zeroAddress,
      refundRecipient,
      refusingRecipient,
      31n,
      "inner-failure",
    );
    process.stdout.write(
      `${JSON.stringify({ network: "isolated Anvil", safe, threshold: "2 of 3", hashOracleCases: oracleCases.length + refunds.length, verified: ["native destination balance", "ERC20 destination balance", "MultiSend destination effects", "consumed nonce refused for every consumed transaction", "native and ERC20 refund payments", "refund refusal rolls back destination effects and nonce", "inner failure can consume nonce and pay a refund"], receipts: { native, erc20, batch }, refunds }, null, 2)}\n`,
    );
  } finally {
    try {
      await stopOwnedCommands(ownedCliChildren);
    } finally {
      await stopOwnedProcess(ownedAnvil);
    }
    await rm(directory, { recursive: true, force: true });
  }
}

await main();
