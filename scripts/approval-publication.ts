import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  approvalReferencesSchema,
  eoaSignaturePublisherAbi,
} from "@safu/core/approval-publication";
import {
  assertSafeExecutionReceipt,
  createProposal,
  inspectProposal,
  ownerSignatureSchema,
  parseProposal,
  publicationReferenceSchema,
  safeAbi,
  safeTransactionArgs,
  safeTypedData,
  type OwnerSignature,
  type PublicationReference,
  type SafeProposal,
} from "@safu/core";
import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  getAddress,
  http,
  keccak256,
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
import { z } from "zod";

// Public local-development accounts. These keys must never hold real assets.
const mnemonic = "test test test test test test test test test test test junk";
const payer = mnemonicToAccount(mnemonic, { addressIndex: 0 });
const ownerA = mnemonicToAccount(mnemonic, { addressIndex: 1 });
const ownerB = mnemonicToAccount(mnemonic, { addressIndex: 2 });
const ownerC = mnemonicToAccount(mnemonic, { addressIndex: 3 });
const owners = [ownerA, ownerB, ownerC];
const recipient = mnemonicToAccount(mnemonic, { addressIndex: 4 }).address;
const TX_CAP = 16_777_216n;
const GAS_PRICE = 2_000_000_000n;
const hexSchema = z
  .string()
  .regex(/^0x(?:[0-9a-fA-F]{2})+$/)
  .transform((value): Hex => `0x${value.slice(2)}`);
const signaturesSchema = z.array(ownerSignatureSchema).min(1).max(256);
const setupAbi = parseAbi([
  "function setup(address[] owners,uint256 threshold,address to,bytes data,address fallbackHandler,address paymentToken,uint256 payment,address paymentReceiver)",
  "function approvedHashes(address owner,bytes32 hash) view returns(uint256)",
  "function removeOwner(address prevOwner,address owner,uint256 threshold)",
]);
const publicationOutputSchema = z.object({
  reference: publicationReferenceSchema,
  gasUsed: z.string(),
});
const onlineOutputSchema = z.object({
  proposal: z.unknown(),
  signatures: signaturesSchema,
  publications: z.array(
    z.object({ owner: ownerSignatureSchema.shape.owner, currentOwner: z.boolean() }),
  ),
  historyStatus: z.literal("rpc-consistent"),
  currentStateStatus: z.literal("observed"),
  inspection: z.object({ nonce: z.string(), nonceMatches: z.boolean(), contractHash: hexSchema }),
  evidence: z.unknown(),
});
const offlineOutputSchema = z.object({
  proposal: z.unknown(),
  signatures: signaturesSchema,
  publications: z.array(z.record(z.string(), z.unknown())),
  historyStatus: z.literal("unverified-offline"),
  currentStateStatus: z.literal("unverified-offline"),
});
function devKey(index: number): Hex {
  const key = mnemonicToAccount(mnemonic, { addressIndex: index }).getHdKey().privateKey;
  assert.ok(key);
  return toHex(key);
}
function cli(args: string[], options: { key?: Hex; failure?: RegExp } = {}) {
  const env = { ...process.env };
  delete env.SAFU_PRIVATE_KEY;
  if (options.key) env.SAFU_PRIVATE_KEY = options.key;
  const result = spawnSync(process.execPath, [resolve("apps/cli/dist/index.js"), ...args], {
    env,
    encoding: "utf8",
    timeout: 40_000,
    maxBuffer: 3 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  assert.equal(result.signal, null, "CLI child must settle without a terminating signal");
  if (options.failure) {
    assert.equal(result.status, 1, "CLI should refuse the selected operation");
    assert.match(result.stderr, options.failure);
  } else assert.equal(result.status, 0, `CLI failed: ${result.stderr}`);
  return result.stdout;
}
async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  await new Promise<void>((done, fail) => server.close((error) => (error ? fail(error) : done())));
  return address.port;
}
async function stop(child: ChildProcess | undefined) {
  if (!child || child.pid === undefined || child.exitCode !== null || child.signalCode !== null)
    return;
  const exited = once(child, "exit");
  const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
  try {
    child.kill("SIGTERM");
    await exited;
  } finally {
    clearTimeout(timer);
  }
}
async function writeJson(path: string, value: unknown) {
  await writeFile(
    path,
    `${JSON.stringify(value, (_, entry: unknown) => (typeof entry === "bigint" ? entry.toString() : entry), 2)}\n`,
    { flag: "wx", mode: 0o600 },
  );
}
function sortSignatures(entries: OwnerSignature[]) {
  return [...entries].sort((left, right) => (BigInt(left.owner) < BigInt(right.owner) ? -1 : 1));
}
async function main() {
  assert.equal(process.versions.node, "26.10.0", "Use Node from .nvmrc");
  const reportPath = process.env.SAFU_APPROVAL_REPORT;
  if (
    reportPath &&
    (!isAbsolute(reportPath) || !relative(resolve(), reportPath).startsWith(`..${sep}`))
  )
    throw new Error("SAFU_APPROVAL_REPORT must be absolute and outside the repository");
  const directory = await mkdtemp(join(tmpdir(), "safu-approval-publication-"));
  let child: ChildProcess | undefined;
  const rows: {
    label: string;
    transactionHash: Hex;
    gasUsed: string;
    gasLimit: string;
    gasPrice: string;
    transaction: unknown;
    receipt: unknown;
  }[] = [];
  try {
    const port = await freePort();
    const rpcUrl = `http://127.0.0.1:${port}`;
    child = spawn(
      "anvil",
      [
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
        "--chain-id",
        "31337",
        "--hardfork",
        "osaka",
        "--gas-limit",
        "60000000",
        "--gas-price",
        GAS_PRICE.toString(),
        "--base-fee",
        "0",
        "--silent",
      ],
      { stdio: "ignore" },
    );
    let startupError: Error | undefined;
    child.on("error", (error: Error) => {
      startupError = error;
    });
    const client = createPublicClient({
      ccipRead: false,
      cacheTime: 0,
      transport: http(rpcUrl, { timeout: 5000, retryCount: 0 }),
    });
    const wallet = createWalletClient({
      account: payer,
      chain: foundry,
      transport: http(rpcUrl, { timeout: 5000, retryCount: 0 }),
    });
    const deadline = Date.now() + 10_000;
    async function waitForAnvil(): Promise<void> {
      if (startupError) throw startupError;
      try {
        assert.equal(await client.getChainId(), 31337);
      } catch (error) {
        if (Date.now() >= deadline) throw new Error("Owned Anvil did not start", { cause: error });
        await delay(50);
        return waitForAnvil();
      }
    }
    await waitForAnvil();
    async function mined(label: string, transactionHash: Hex) {
      const receipt = await client.waitForTransactionReceipt({ hash: transactionHash });
      const transaction = await client.getTransaction({ hash: transactionHash });
      assert.equal(receipt.status, "success");
      assert.ok(transaction.gas <= TX_CAP);
      assert.ok(receipt.gasUsed <= TX_CAP);
      assert.equal(
        transaction.gasPrice,
        GAS_PRICE,
        "Owned Anvil quotes a fixed price; gasUsed is measured independently",
      );
      rows.push({
        label,
        transactionHash,
        gasUsed: receipt.gasUsed.toString(),
        gasLimit: transaction.gas.toString(),
        gasPrice: GAS_PRICE.toString(),
        transaction,
        receipt,
      });
      return receipt;
    }
    async function artifact(path: string) {
      const parsed: unknown = JSON.parse(await readFile(resolve(path), "utf8"));
      return z.object({ bytecode: z.object({ object: hexSchema }) }).parse(parsed).bytecode.object;
    }
    async function deploy(label: string, bytecode: Hex, singleton?: Address) {
      const hash = singleton
        ? await wallet.deployContract({
            abi: parseAbi(["constructor(address singleton)"]),
            bytecode,
            args: [singleton],
            gas: 8_000_000n,
            gasPrice: GAS_PRICE,
          })
        : await wallet.deployContract({ abi: [], bytecode, gas: 8_000_000n, gasPrice: GAS_PRICE });
      const receipt = await mined(label, hash);
      assert.ok(receipt.contractAddress);
      return getAddress(receipt.contractAddress);
    }
    async function official(name: "Safe" | "SafeProxy") {
      const path = `contracts/artifacts/safe-1.5.0/${name}.json`;
      const bytes = await readFile(resolve(path));
      const parsed = z
        .object({ bytecode: hexSchema, deployedBytecode: hexSchema })
        .parse(JSON.parse(bytes.toString("utf8")));
      const provenance = z
        .object({ artifacts: z.array(z.object({ path: z.string(), sha256: z.string() })) })
        .parse(
          JSON.parse(
            await readFile(resolve("contracts/artifacts/safe-1.5.0/provenance.json"), "utf8"),
          ),
        );
      const source = provenance.artifacts.find((entry) => entry.path === `${name}.json`);
      assert.ok(source);
      assert.equal(createHash("sha256").update(bytes).digest("hex"), source.sha256);
      return parsed;
    }
    const safeArtifact = await official("Safe");
    const proxyArtifact = await official("SafeProxy");
    const singleton = await deploy("official Safe1.5 singleton", safeArtifact.bytecode);
    assert.equal(
      keccak256(hexSchema.parse(await client.getCode({ address: singleton }))),
      keccak256(safeArtifact.deployedBytecode),
    );
    async function newSafe(label: string) {
      const safe = await deploy(`${label} official proxy`, proxyArtifact.bytecode, singleton);
      assert.equal(
        keccak256(hexSchema.parse(await client.getCode({ address: safe }))),
        keccak256(proxyArtifact.deployedBytecode),
      );
      await mined(
        `${label} setup`,
        await wallet.writeContract({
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
          gas: 1_000_000n,
          gasPrice: GAS_PRICE,
        }),
      );
      await mined(
        `${label} funding`,
        await wallet.sendTransaction({
          to: safe,
          value: parseEther("0.1"),
          gas: 100_000n,
          gasPrice: GAS_PRICE,
        }),
      );
      return safe;
    }
    const publisher = await deploy(
      "full-proposal publisher",
      await artifact("contracts/out/ProposalPublisher.sol/ProposalPublisher.json"),
    );
    const approvalPublisher = await deploy(
      "EOA signature publisher",
      await artifact("contracts/out/EoaSignaturePublisher.sol/EoaSignaturePublisher.json"),
    );
    function proposal(safe: Address, nonce: string) {
      return createProposal({
        chainId: 31337,
        safe,
        transaction: {
          to: recipient,
          value: "1000",
          data: "0x",
          operation: 0,
          safeTxGas: "0",
          baseGas: "0",
          gasPrice: "0",
          gasToken: zeroAddress,
          refundReceiver: zeroAddress,
          nonce,
        },
      });
    }
    async function state(input: SafeProposal) {
      const observed = await inspectProposal(input, client);
      return {
        version: observed.version,
        nonce: observed.nonce,
        owners: observed.owners,
        threshold: observed.threshold,
        hash: observed.contractHash,
        balance: await client.getBalance({ address: input.safe }),
        approved: await Promise.all(
          owners.map((owner) =>
            client.readContract({
              address: input.safe,
              abi: setupAbi,
              functionName: "approvedHashes",
              args: [owner.address, input.safeTxHash],
            }),
          ),
        ),
      };
    }
    async function publish(label: string, input: SafeProposal, signatureKeys?: number[]) {
      const originalDirectory = join(directory, `${label}-original`);
      await mkdir(originalDirectory);
      const proposalFile = join(originalDirectory, "proposal.json");
      await writeJson(proposalFile, input);
      const before = await state(input);
      assert.equal(before.owners.includes(payer.address), false);
      assert.deepEqual(before.approved, [0n, 0n, 0n]);
      const publication = publicationOutputSchema.parse(
        JSON.parse(
          cli(
            [
              "publication-publish",
              "--proposal",
              proposalFile,
              "--publisher",
              publisher,
              "--rpc-url",
              rpcUrl,
            ],
            { key: devKey(0) },
          ),
        ),
      );
      await mined(`${label} full proposal`, publication.reference.transactionHash);
      const records: OwnerSignature[] = [];
      const references: PublicationReference[] = [];
      async function publishRecord(index: number) {
        const signatureFile = join(originalDirectory, `owner-${index}.json`);
        if (signatureKeys) {
          if (index === 1) {
            cli(
              [
                "sign",
                "--proposal",
                proposalFile,
                "--rpc-url",
                rpcUrl,
                "--out",
                join(originalDirectory, "refused-future-signature.json"),
              ],
              { key: devKey(1), failure: /nonce does not match/ },
            );
            assert.equal(
              (await readdir(originalDirectory)).includes("refused-future-signature.json"),
              false,
            );
          }
          const key = signatureKeys[index - 1];
          assert.ok(key !== undefined);
          const owner = mnemonicToAccount(mnemonic, { addressIndex: key });
          // Deliberate future-nonce witness: existing CLI sign correctly refuses future nonces.
          await writeJson(signatureFile, [
            { owner: owner.address, signature: await owner.signTypedData(safeTypedData(input)) },
          ]);
        } else
          cli(["sign", "--proposal", proposalFile, "--rpc-url", rpcUrl, "--out", signatureFile], {
            key: devKey(index),
          });
        const entries = signaturesSchema.parse(JSON.parse(await readFile(signatureFile, "utf8")));
        assert.equal(entries.length, 1);
        records.push(...entries);
        const published = publicationOutputSchema.parse(
          JSON.parse(
            cli(
              [
                "approval-publication-publish",
                "--proposal",
                proposalFile,
                "--signature",
                signatureFile,
                "--publisher",
                approvalPublisher,
                "--rpc-url",
                rpcUrl,
              ],
              { key: devKey(0) },
            ),
          ),
        );
        references.push(published.reference);
        const receipt = await mined(
          `${label} separate approval ${index}`,
          published.reference.transactionHash,
        );
        const event = parseEventLogs({
          abi: eoaSignaturePublisherAbi,
          eventName: "EoaSignaturePublishedV1",
          logs: receipt.logs,
        });
        assert.equal(event.length, 1);
        const actual = event[0];
        const expected = entries[0];
        assert.ok(actual && expected);
        assert.equal(actual.args.safe, input.safe);
        assert.equal(actual.args.claimedSafeTxHash, input.safeTxHash);
        assert.equal(actual.args.signature, expected.signature);
        assert.equal(actual.args.claimedOwner, expected.owner);
      }
      await publishRecord(1);
      await publishRecord(2);
      assert.notEqual(references[0]?.transactionHash, references[1]?.transactionHash);
      assert.deepEqual(
        await state(input),
        before,
        "Data publication changes no Safe state or native approval flag",
      );
      const manifest = approvalReferencesSchema.parse({
        proposal: publication.reference,
        approvals: references,
      });
      const manifestFile = join(directory, `${label}-references.json`);
      await writeJson(manifestFile, manifest);
      await rm(originalDirectory, { recursive: true });
      assert.equal((await readdir(directory)).includes(`${label}-original`), false);
      return { manifest, manifestFile, records: sortSignatures(records), before };
    }
    async function importCollection(
      label: string,
      manifestFile: string,
      expected: SafeProposal,
      records: OwnerSignature[],
    ) {
      const signaturesFile = join(directory, `${label}-recovered-signatures.json`);
      const imported = onlineOutputSchema.parse(
        JSON.parse(
          cli([
            "approval-publication-import",
            "--references",
            manifestFile,
            "--rpc-url",
            rpcUrl,
            "--out",
            signaturesFile,
          ]),
        ),
      );
      assert.deepEqual(parseProposal(imported.proposal), expected);
      assert.equal(imported.inspection.contractHash, expected.safeTxHash);
      assert.deepEqual(imported.signatures, records);
      assert.deepEqual(
        signaturesSchema.parse(JSON.parse(await readFile(signaturesFile, "utf8"))),
        records,
      );
      const proposalFile = join(directory, `${label}-recovered-proposal.json`);
      await writeJson(proposalFile, imported.proposal);
      const evidenceFile = join(directory, `${label}-combined-evidence.json`);
      await writeJson(evidenceFile, imported.evidence);
      return { imported, signaturesFile, proposalFile, evidenceFile };
    }
    const safe = await newSafe("primary");
    const expected = proposal(safe, "0");
    const first = await publish("primary", expected);
    const recovered = await importCollection(
      "primary",
      first.manifestFile,
      expected,
      first.records,
    );
    assert.equal(recovered.imported.inspection.nonceMatches, true);
    assert.ok(recovered.imported.publications.every((entry) => entry.currentOwner));
    const oracle = await client.readContract({
      address: safe,
      abi: safeAbi,
      functionName: "getTransactionHash",
      args: [...safeTransactionArgs(expected.transaction), 0n],
    });
    assert.equal(oracle, expected.safeTxHash);
    const beforeBalance = await client.getBalance({ address: recipient });
    const execution = z
      .object({
        status: z.literal("included"),
        transactionHash: publicationReferenceSchema.shape.transactionHash,
      })
      .parse(
        JSON.parse(
          cli(
            [
              "execute",
              "--proposal",
              recovered.proposalFile,
              "--signatures",
              recovered.signaturesFile,
              "--rpc-url",
              rpcUrl,
              "--gas-limit",
              "1000000",
            ],
            { key: devKey(0) },
          ),
        ),
      );
    const receipt = await mined("primary recovered CLI execution", execution.transactionHash);
    assertSafeExecutionReceipt(expected, "1.5.0", receipt);
    assert.equal(await client.getBalance({ address: recipient }), beforeBalance + 1000n);
    assert.equal((await state(expected)).nonce, 1n);
    assert.equal(await client.getBalance({ address: safe }), first.before.balance - 1000n);
    assert.deepEqual((await state(expected)).approved, [0n, 0n, 0n]);

    const removalSafe = await newSafe("removed-owner");
    const future = proposal(removalSafe, "1");
    const futurePublished = await publish("future", future, [1, 2]);
    const removal = createProposal({
      chainId: 31337,
      safe: removalSafe,
      transaction: {
        ...future.transaction,
        to: removalSafe,
        value: "0",
        nonce: "0",
        data: encodeFunctionData({
          abi: setupAbi,
          functionName: "removeOwner",
          args: [ownerA.address, ownerB.address, 2n],
        }),
      },
    });
    const removalFile = join(directory, "removal.json");
    await writeJson(removalFile, removal);
    const removalSignatures = (
      await Promise.all(
        [1, 3].map(async (index) => {
          const file = join(directory, `removal-owner-${index}.json`);
          cli(["sign", "--proposal", removalFile, "--rpc-url", rpcUrl, "--out", file], {
            key: devKey(index),
          });
          return signaturesSchema.parse(JSON.parse(await readFile(file, "utf8")));
        }),
      )
    ).flat();
    const removalSignaturesFile = join(directory, "removal-signatures.json");
    await writeJson(removalSignaturesFile, removalSignatures);
    const removed = z
      .object({ transactionHash: publicationReferenceSchema.shape.transactionHash })
      .parse(
        JSON.parse(
          cli(
            [
              "execute",
              "--proposal",
              removalFile,
              "--signatures",
              removalSignaturesFile,
              "--rpc-url",
              rpcUrl,
              "--gas-limit",
              "1000000",
            ],
            { key: devKey(0) },
          ),
        ),
      );
    assertSafeExecutionReceipt(
      removal,
      "1.5.0",
      await mined("authorized owner removal", removed.transactionHash),
    );
    const historical = await importCollection(
      "historical",
      futurePublished.manifestFile,
      future,
      futurePublished.records,
    );
    assert.equal(historical.imported.inspection.nonce, "1");
    assert.equal(
      historical.imported.inspection.nonceMatches,
      true,
      "Removed owner refusal must not be a stale-nonce refusal",
    );
    assert.equal((await state(future)).threshold, 2);
    const oldOwner = historical.imported.publications.find(
      (entry) => entry.owner === ownerB.address,
    );
    assert.ok(oldOwner);
    assert.equal(oldOwner.currentOwner, false);
    const payerNonce = await client.getTransactionCount({ address: payer.address });
    const destination = await client.getBalance({ address: recipient });
    cli(
      [
        "execute",
        "--proposal",
        historical.proposalFile,
        "--signatures",
        historical.signaturesFile,
        "--rpc-url",
        rpcUrl,
        "--gas-limit",
        "1000000",
      ],
      { key: devKey(0), failure: /not a current Safe owner/ },
    );
    assert.equal(await client.getTransactionCount({ address: payer.address }), payerNonce);
    assert.equal(await client.getBalance({ address: recipient }), destination);
    assert.equal((await state(future)).nonce, 1n);
    await rm(recovered.proposalFile);
    await rm(recovered.signaturesFile);
    await rm(historical.proposalFile);
    await rm(historical.signaturesFile);
    await stop(child);
    const offlinePrimaryRaw: unknown = JSON.parse(
      cli([
        "approval-publication-recover",
        "--evidence",
        recovered.evidenceFile,
        "--out",
        join(directory, "offline-signatures.json"),
      ]),
    );
    const offline = offlineOutputSchema.parse(offlinePrimaryRaw);
    assert.ok(typeof offlinePrimaryRaw === "object" && offlinePrimaryRaw !== null);
    assert.equal("inspection" in offlinePrimaryRaw, false);
    assert.equal("currentOwner" in offlinePrimaryRaw, false);
    assert.deepEqual(parseProposal(offline.proposal), expected);
    assert.deepEqual(offline.signatures, first.records);
    for (const record of offline.publications) assert.equal("currentOwner" in record, false);
    const offlineRaw: unknown = JSON.parse(
      cli([
        "approval-publication-recover",
        "--evidence",
        historical.evidenceFile,
        "--out",
        join(directory, "offline-historical-signatures.json"),
      ]),
    );
    const offlineHistorical = offlineOutputSchema.parse(offlineRaw);
    assert.deepEqual(parseProposal(offlineHistorical.proposal), future);
    assert.deepEqual(offlineHistorical.signatures, futurePublished.records);
    assert.ok(typeof offlineRaw === "object" && offlineRaw !== null);
    assert.equal("inspection" in offlineRaw, false);
    assert.equal("currentOwner" in offlineRaw, false);
    for (const record of offlineHistorical.publications)
      assert.equal("currentOwner" in record, false);
    const sourceHashes = Object.fromEntries(
      await Promise.all(
        [
          "scripts/approval-publication.ts",
          "contracts/src/ProposalPublisher.sol",
          "contracts/src/EoaSignaturePublisher.sol",
        ].map(async (path) => [
          path,
          createHash("sha256")
            .update(await readFile(resolve(path)))
            .digest("hex"),
        ]),
      ),
    );
    const report = {
      sourceHashes,
      scope: "Owned local chain, official Safe1.5 base, no public transaction or finality proof",
      node: process.version,
      hardfork: "osaka",
      transactionGasCap: TX_CAP.toString(),
      gasPrice: GAS_PRICE.toString(),
      singleton,
      safe,
      removalSafe,
      publisher,
      approvalPublisher,
      primary: {
        manifest: first.manifest,
        proposal: expected,
        signatures: first.records,
        evidence: recovered.imported.evidence,
      },
      historical: {
        manifest: futurePublished.manifest,
        proposal: future,
        publications: historical.imported.publications,
        nonceMatches: true,
        removedOwnerExecutionRefused: true,
        evidence: historical.imported.evidence,
      },
      offline: {
        historyStatus: offline.historyStatus,
        currentStateStatus: offline.currentStateStatus,
        originalStoreAbsent: true,
        ownedChainStopped: true,
      },
      rows,
    };
    if (reportPath) await writeJson(reportPath, report);
    console.log(
      `Approval publication demo passed: complete proposal and two late EOA records recovered from exact receipts, real CLI execution and recipient effect, removed-owner refusal with matching nonce, offline reconstruction after chain shutdown. Gas: ${rows
        .filter((row) => /primary full|primary separate|primary recovered/.test(row.label))
        .map((row) => `${row.label}=${row.gasUsed}`)
        .join(", ")}`,
    );
  } finally {
    try {
      await stop(child);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}
await main();
