#!/usr/bin/env node
import { open, readFile, stat } from "node:fs/promises";
import { parseArgs } from "node:util";
import { BaseError, zeroAddress } from "viem";
import {
  createProposal,
  decodeProposal,
  inspectProposal,
  ownerSignatureSchema,
  parseProposal,
  prepareSafeExecution,
  MAX_EXECUTION_GAS,
  MAX_OWNER_SIGNATURES,
  SUPPORTED_SAFE_VERSIONS,
  publicationReferenceSchema,
  type OwnerSignature,
} from "@safu/core";
import { connect, executeProposal, localAccount, signProposal } from "./runtime.js";
import {
  importPublishedProposal,
  publishLocalProposal,
  recoverPublicationFile,
} from "./publication.js";
import { localPublicationUrl } from "./publication-transport.js";
import {
  approvalResultJson,
  importPublishedApprovals,
  onePublishedSignature,
  publishLocalApproval,
  readApprovalJson,
  recoverApprovalsFile,
} from "./approval-publication.js";

const HELP = `Safu - independent Safe transaction tools (experimental, EOA owners)
Supported Safe versions: ${SUPPORTED_SAFE_VERSIONS.join(", ")} (Safe and Safe L2).

  safu propose --chain-id <id> --safe <address> --to <address> --nonce <n>
               [--value <wei>] [--data <hex>] [--operation <0|1>] --out <file>
  safu decode --proposal <file>
  safu inspect --proposal <file> --rpc-url <url>
  safu sign --proposal <file> --rpc-url <url> --out <signature-file>
  safu simulate --proposal <file> --signatures <file> --rpc-url <url> [--gas-limit <n>]
  safu execute --proposal <file> --signatures <file> --rpc-url <url> [--gas-limit <n>]
  safu publication-publish --proposal <file> --publisher <address> --rpc-url <local-anvil-url>
  safu publication-import --chain-id <id> --publisher <address> --transaction-hash <hash>
                          --log-index <n> --rpc-url <url> --out <proposal-file>
  safu publication-recover --evidence <file> --out <proposal-file>
  safu approval-publication-publish --proposal <file> --signature <file> --publisher <address>
                                    --rpc-url <local-anvil-url>
  safu approval-publication-import --references <file> --rpc-url <url> --out <signature-file>
  safu approval-publication-recover --evidence <file> --out <signature-file>

decode explains a proposal offline; contract behavior remains unverified.
sign, simulate, and execute use SAFU_PRIVATE_KEY from the local environment.
execute broadcasts after a fresh quorum check and successful simulation.
publication-publish is local Anvil only (HTTP loopback, chain31337); it grants no approval.
publication-import reads an exact receipt, canonical header and fresh Safe hash oracle.
publication-recover checks exported bytes offline; chain inclusion remains unverified.
approval-publication-publish relays one existing EOA signature on local Anvil; it never signs a Safe approval.
approval-publication-import uses exact full-proposal and approval receipt references (32 receipts/256 logs).
approval-publication-recover validates combined evidence offline; history/current state remain unverified.
Recovered proposal and evidence are returned on stdout; --out writes the approval array, never overwriting.
Approval input/evidence files are limited to 1 MiB; operations stop after 30 seconds.
--gas-limit selects outer transaction gas; signed Safe fields remain unchanged.
Amounts and nonces are decimal strings. Output files must not already exist.
`;

async function readJson(filename: string): Promise<unknown> {
  const size = (await stat(filename)).size;
  if (size > 1_048_576) throw new Error("Input file exceeds 1 MiB");
  const text = await readFile(filename, "utf8");
  if (Buffer.byteLength(text, "utf8") > 1_048_576) throw new Error("Input file exceeds 1 MiB");
  return JSON.parse(text);
}

async function saveJson(filename: string, value: unknown) {
  const file = await open(filename, "wx", 0o600);
  try {
    await file.writeFile(`${JSON.stringify(value, null, 2)}\n`);
  } finally {
    await file.close();
  }
}

function required(values: Record<string, string | boolean | undefined>, name: string): string {
  const value = values[name];
  if (typeof value !== "string" || value.length === 0) throw new Error(`Missing --${name}`);
  return value;
}

function privateKey(): string {
  const value = process.env.SAFU_PRIVATE_KEY;
  if (!value) throw new Error("Set SAFU_PRIVATE_KEY in the local environment");
  return value;
}

async function readSignatures(filename: string): Promise<OwnerSignature[]> {
  const input = await readJson(filename);
  if (!Array.isArray(input) || input.length > MAX_OWNER_SIGNATURES)
    throw new Error(`Expected an array of at most ${MAX_OWNER_SIGNATURES} owner signatures`);
  return input.map((entry: unknown) => ownerSignatureSchema.parse(entry));
}

function approvalFailure(error: unknown): never {
  if (error instanceof BaseError)
    throw new Error("Approval request failed. Inspect any accepted transaction before retrying.");
  throw error;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      "chain-id": { type: "string" },
      safe: { type: "string" },
      to: { type: "string" },
      nonce: { type: "string" },
      value: { type: "string" },
      data: { type: "string" },
      operation: { type: "string" },
      proposal: { type: "string" },
      signatures: { type: "string" },
      signature: { type: "string" },
      references: { type: "string" },
      "rpc-url": { type: "string" },
      "gas-limit": { type: "string" },
      publisher: { type: "string" },
      "transaction-hash": { type: "string" },
      "log-index": { type: "string" },
      evidence: { type: "string" },
      out: { type: "string" },
    },
  });
  const [command] = positionals;
  if (values.help || !command) {
    process.stdout.write(HELP);
    return;
  }
  if (positionals.length !== 1) throw new Error("Expected one command");
  let gasLimit: bigint | undefined;
  if (values["gas-limit"] !== undefined) {
    if (command !== "simulate" && command !== "execute")
      throw new Error("--gas-limit is only supported for simulate and execute");
    const value = values["gas-limit"];
    if (!/^[1-9][0-9]{0,7}$/.test(value) || BigInt(value) > MAX_EXECUTION_GAS)
      throw new Error(`--gas-limit must be a decimal integer between 1 and ${MAX_EXECUTION_GAS}`);
    gasLimit = BigInt(value);
  }
  const executionOptions = gasLimit === undefined ? {} : { gasLimit };
  if (command === "approval-publication-recover" || command === "approval-publication-import") {
    const output = required(values, "out");
    const signal = AbortSignal.timeout(30_000);
    const result =
      command === "approval-publication-recover"
        ? await recoverApprovalsFile(
            await readApprovalJson(required(values, "evidence"), signal),
            signal,
          ).catch(approvalFailure)
        : await importPublishedApprovals(
            await readApprovalJson(required(values, "references"), signal),
            required(values, "rpc-url"),
            signal,
          ).catch(approvalFailure);
    signal.throwIfAborted();
    const text = approvalResultJson(result);
    await saveJson(output, result.signatures);
    process.stdout.write(text);
    return;
  }
  if (command === "approval-publication-publish") {
    const rpcUrl = localPublicationUrl(required(values, "rpc-url"));
    const signal = AbortSignal.timeout(30_000);
    const proposal = parseProposal(await readApprovalJson(required(values, "proposal"), signal));
    const signature = onePublishedSignature(
      await readApprovalJson(required(values, "signature"), signal),
    );
    const result = await publishLocalApproval(
      proposal,
      signature,
      required(values, "publisher"),
      rpcUrl,
      privateKey,
      signal,
    ).catch(approvalFailure);
    signal.throwIfAborted();
    process.stdout.write(approvalResultJson(result));
    return;
  }
  if (command === "publication-recover") {
    const recovered = recoverPublicationFile(await readJson(required(values, "evidence")));
    await saveJson(required(values, "out"), recovered.proposal);
    process.stdout.write(`${JSON.stringify(recovered, null, 2)}\n`);
    return;
  }
  if (command === "publication-import") {
    const reference = publicationReferenceSchema.parse({
      chainId: Number(required(values, "chain-id")),
      publisher: required(values, "publisher"),
      transactionHash: required(values, "transaction-hash"),
      logIndex: Number(required(values, "log-index")),
    });
    const recovered = await importPublishedProposal(reference, required(values, "rpc-url"));
    await saveJson(required(values, "out"), recovered.proposal);
    process.stdout.write(
      `${JSON.stringify(recovered, (_, value: unknown) => (typeof value === "bigint" ? value.toString() : value), 2)}\n`,
    );
    return;
  }
  if (command === "publication-publish") {
    const rpcUrl = localPublicationUrl(required(values, "rpc-url"));
    const proposal = parseProposal(await readJson(required(values, "proposal")));
    const publisher = publicationReferenceSchema.shape.publisher.parse(
      required(values, "publisher"),
    );
    const result = await publishLocalProposal(proposal, publisher, rpcUrl, privateKey());
    process.stdout.write(
      `${JSON.stringify(result, (_, value: unknown) => (typeof value === "bigint" ? value.toString() : value), 2)}\n`,
    );
    return;
  }
  if (command === "propose") {
    const operation = values.operation ?? "0";
    if (operation !== "0" && operation !== "1") throw new Error("--operation must be 0 or 1");
    const proposal = createProposal({
      chainId: Number(required(values, "chain-id")),
      safe: required(values, "safe"),
      transaction: {
        to: required(values, "to"),
        value: values.value ?? "0",
        data: values.data ?? "0x",
        operation: operation === "0" ? 0 : 1,
        safeTxGas: "0",
        baseGas: "0",
        gasPrice: "0",
        gasToken: zeroAddress,
        refundReceiver: zeroAddress,
        nonce: required(values, "nonce"),
      },
    });
    await saveJson(required(values, "out"), proposal);
    process.stdout.write(`${JSON.stringify(proposal, null, 2)}\n`);
    return;
  }
  if (command === "decode") {
    const explanation = decodeProposal(await readJson(required(values, "proposal")));
    process.stdout.write(`${JSON.stringify(explanation, null, 2)}\n`);
    return;
  }
  if (!["inspect", "sign", "simulate", "execute"].includes(command))
    throw new Error(`Unknown command: ${command}`);
  const proposal = parseProposal(await readJson(required(values, "proposal")));
  const rpcUrl = required(values, "rpc-url");
  const client = connect(rpcUrl);
  if (command === "inspect") {
    const state = await inspectProposal(proposal, client);
    process.stdout.write(
      `${JSON.stringify(state, (_, value: unknown) => (typeof value === "bigint" ? value.toString() : value), 2)}\n`,
    );
  } else if (command === "sign") {
    const signature = await signProposal(proposal, client, privateKey());
    await saveJson(required(values, "out"), [signature]);
    process.stdout.write(`Signed ${proposal.safeTxHash} as ${signature.owner}\n`);
  } else {
    const signatures = await readSignatures(required(values, "signatures"));
    if (command === "simulate") {
      const account = localAccount(privateKey());
      const { state, gas, gasPrice, blockHash } = await prepareSafeExecution(
        proposal,
        signatures,
        client,
        account.address,
        executionOptions,
      );
      process.stdout.write(
        `${JSON.stringify({ safeTxHash: proposal.safeTxHash, blockNumber: state.blockNumber.toString(), simulation: "success", gas: gas.toString(), gasPrice: gasPrice.toString(), blockHash })}\n`,
      );
    } else {
      process.stdout.write(
        `${JSON.stringify(await executeProposal(proposal, signatures, rpcUrl, privateKey(), executionOptions), null, 2)}\n`,
      );
    }
  }
}

main().catch((error: unknown) => {
  const message =
    error instanceof BaseError
      ? error.shortMessage
      : error instanceof Error
        ? error.message
        : "Unknown failure";
  process.stderr.write(`safu: ${message}\n`);
  process.exitCode = 1;
});
