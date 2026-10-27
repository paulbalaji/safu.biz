#!/usr/bin/env node
import { open, readFile, stat } from "node:fs/promises";
import { parseArgs } from "node:util";
import { zeroAddress } from "viem";
import {
  createProposal,
  decodeProposal,
  inspectProposal,
  ownerSignatureSchema,
  parseProposal,
  proposalSchema,
  prepareSafeExecution,
  MAX_EXECUTION_GAS,
  MAX_OWNER_SIGNATURES,
  SUPPORTED_SAFE_VERSIONS,
  publicationReferenceSchema,
  type OwnerSignature,
} from "@safu/core";
import { connect, executeProposal, localAccount, signProposal } from "./runtime.js";
import { publicErrorMessage } from "./errors.js";
import {
  importPublishedProposal,
  publishLocalProposal,
  recoverPublicationFile,
} from "./publication.js";
import { attachNativeExecutionReference } from "./native-execution-reference.js";
import { listNativeProposals, readNativeCursor } from "./native-list.js";
import { getNativeProposal } from "./native-get.js";
import { localPublicationUrl } from "./publication-transport.js";
import {
  approvalResultJson,
  importPublishedApprovals,
  onePublishedSignature,
  publishLocalApproval,
  readApprovalJson,
  recoverApprovalsFile,
} from "./approval-publication.js";
import { scanPublicationHistory } from "./publication-history.js";

const HELP = `Safu - independent Safe transaction tools (experimental, EOA owners)
Review and approval versions: ${SUPPORTED_SAFE_VERSIONS.join(", ")} (Safe and Safe L2).
Simulation and execution require exact official EVM runtimes: 1.3.0, 1.4.1, or 1.5.0.

  safu propose --chain-id <id> --safe <address> --to <address> --nonce <n>
               [--value <wei>] [--data <hex>] [--operation <0|1>] --out <file>
  safu decode --proposal <file>
  safu inspect --proposal <file> --rpc-url <url>
  safu sign --proposal <file> --rpc-url <url> --out <signature-file>
  safu simulate --proposal <file> --signatures <file> --rpc-url <url> [--gas-limit <n>]
  safu execute --proposal <file> --signatures <file> --rpc-url <url> [--gas-limit <n>]
  safu native-list --chain-id <id> --safe <address> --native-url <owned-loopback-url>
                   --native-token-env <name> [--nonce-gte <n>] [--limit <1..100>] [--cursor-file <file>]
  safu native-get --chain-id <id> --safe <address> --safe-tx-hash <hash>
                  --native-url <owned-loopback-url> --native-token-env <name>
  safu native-execution-reference --proposal <file> --transaction-hash <hash>
                                 --native-url <owned-loopback-url> --native-token-env <name>
  safu publication-publish --proposal <file> --publisher <address> --rpc-url <local-anvil-url>
  safu publication-import --chain-id <id> --publisher <address> --transaction-hash <hash>
                          --log-index <n> --rpc-url <url> --out <proposal-file>
  safu publication-recover --evidence <file> --out <proposal-file>
  safu approval-publication-publish --proposal <file> --signature <file> --publisher <address>
                                    --rpc-url <local-anvil-url>
  safu approval-publication-import --references <file> --rpc-url <url> --out <signature-file>
  safu approval-publication-recover --evidence <file> --out <signature-file>
  safu publication-scan --chain-id <id> --safe <address> --proposal-publisher <address>
                        --approval-publisher <address> --from-block <n> --to-block <n>
                        --rpc-url <url> --out <file> [--proposal-reference <file>]

decode explains a proposal offline; contract behavior remains unverified.
sign, simulate, and execute use SAFU_PRIVATE_KEY from the local environment.
execute broadcasts after a fresh quorum check and successful simulation.
Unknown runtimes and Safe 1.4.0 preserve review/sign/export but refuse simulation and execution.
publication-publish is local Anvil only (HTTP loopback, chain31337); it grants no approval.
publication-import reads an exact receipt, canonical header and fresh Safe hash oracle.
publication-recover checks exported bytes offline; chain inclusion remains unverified.
approval-publication-publish relays one existing EOA signature on local Anvil; it never signs a Safe approval.
approval-publication-import uses exact full-proposal and approval receipt references (32 receipts/256 logs).
approval-publication-recover validates combined evidence offline; history/current state remain unverified.
Recovered proposal and evidence are returned on stdout; --out writes the approval array, never overwriting.
Approval input/evidence files are limited to 1 MiB; operations stop after 30 seconds.
publication-scan reads one explicit 1–10 block page; it never reads a signing key or submits.
Without --proposal-reference, --out contains the proposal page; with it, --out is the existing
approval-reference manifest. Zero approvals writes no file. Coverage/counts are on stderr.
RPC-reported coverage is finite/unfinalized; publisher code and current Safe authority are unverified.
Even one block can exceed scan limits; use independently obtained exact references with the importer.
native-list reads one retained metadata page with explicit coverage/cursor; it never infers pending status.
It makes one owned-loopback GET, at most 64 KiB/10 seconds, with no retries or implicit next page.
native-get reads one complete retained record, at most 1 MiB/10 seconds, with no retry or signing key.
Retained confirmations are admission history, never current owner/quorum or execution authority.
A retained execution reference alone does not prove execution or success.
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

// This boundary reads local command-line arguments, never provider data.
function commandLineArguments() {
  try {
    return parseArgs({
      allowPositionals: true,
      tokens: true,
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
        "proposal-publisher": { type: "string" },
        "approval-publisher": { type: "string" },
        "from-block": { type: "string" },
        "to-block": { type: "string" },
        "proposal-reference": { type: "string" },
        "transaction-hash": { type: "string" },
        "native-url": { type: "string" },
        "native-token-env": { type: "string" },
        "safe-tx-hash": { type: "string" },
        "nonce-gte": { type: "string" },
        limit: { type: "string" },
        "cursor-file": { type: "string" },
        "log-index": { type: "string" },
        evidence: { type: "string" },
        out: { type: "string" },
      },
    });
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : "Invalid command-line arguments", {
      cause: error,
    });
  }
}

async function main() {
  const { values, positionals, tokens } = commandLineArguments();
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
  if (
    command !== "native-execution-reference" &&
    command !== "native-list" &&
    command !== "native-get" &&
    (values["native-url"] !== undefined || values["native-token-env"] !== undefined)
  )
    throw new Error(
      "Native options require native-execution-reference, native-list or native-get.",
    );
  if (command !== "native-get" && values["safe-tx-hash"] !== undefined)
    throw new Error("--safe-tx-hash requires native-get.");
  if (
    command !== "native-list" &&
    (values["nonce-gte"] !== undefined ||
      values.limit !== undefined ||
      values["cursor-file"] !== undefined)
  )
    throw new Error("Native list options require native-list.");
  const executionOptions = gasLimit === undefined ? {} : { gasLimit };
  if (command === "native-get") {
    const allowed = new Set(["chain-id", "safe", "safe-tx-hash", "native-url", "native-token-env"]);
    const seen = new Set<string>();
    for (const token of tokens) {
      if (token.kind !== "option") continue;
      if (!allowed.has(token.name))
        throw new Error(`Unsupported native-get option --${token.name}`);
      if (seen.has(token.name)) throw new Error(`Repeated native-get option --${token.name}`);
      seen.add(token.name);
    }
    const chainId = required(values, "chain-id");
    if (!/^[1-9][0-9]{0,15}$/.test(chainId)) throw new Error("Invalid --chain-id");
    const record = await getNativeProposal(
      { chainId: Number(chainId), safe: required(values, "safe") },
      required(values, "safe-tx-hash"),
      required(values, "native-url"),
      required(values, "native-token-env"),
    );
    process.stdout.write(JSON.stringify(record) + "\n");
    return;
  }
  if (command === "native-list") {
    const allowed = new Set([
      "chain-id",
      "safe",
      "native-url",
      "native-token-env",
      "nonce-gte",
      "limit",
      "cursor-file",
    ]);
    const seen = new Set<string>();
    for (const token of tokens) {
      if (token.kind !== "option") continue;
      if (!allowed.has(token.name))
        throw new Error(`Unsupported native-list option --${token.name}`);
      if (seen.has(token.name)) throw new Error(`Repeated native-list option --${token.name}`);
      seen.add(token.name);
    }
    const chainId = required(values, "chain-id");
    if (!/^[1-9][0-9]{0,15}$/.test(chainId)) throw new Error("Invalid --chain-id");
    const limit = values.limit;
    if (limit !== undefined && !/^[1-9][0-9]{0,2}$/.test(limit)) throw new Error("Invalid --limit");
    const cursorFile = values["cursor-file"];
    const result = await listNativeProposals(
      {
        scope: { chainId: Number(chainId), safe: required(values, "safe") },
        ...(values["nonce-gte"] === undefined ? {} : { nonceGte: values["nonce-gte"] }),
        ...(limit === undefined ? {} : { limit: Number(limit) }),
        ...(cursorFile === undefined ? {} : { cursor: await readNativeCursor(cursorFile) }),
      },
      required(values, "native-url"),
      required(values, "native-token-env"),
    );
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    return;
  }
  if (command === "native-execution-reference") {
    const allowed = new Set(["proposal", "transaction-hash", "native-url", "native-token-env"]);
    for (const token of tokens)
      if (token.kind === "option" && !allowed.has(token.name))
        throw new Error(`Unsupported native reference option --${token.name}`);
    const proposal = parseProposal(await readJson(required(values, "proposal"))),
      transactionHash = proposalSchema.shape.safeTxHash.parse(required(values, "transaction-hash"));
    const result = await attachNativeExecutionReference(
      proposal,
      transactionHash,
      required(values, "native-url"),
      required(values, "native-token-env"),
    );
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    return;
  }
  if (command === "publication-scan") {
    const allowed = new Set([
      "chain-id",
      "safe",
      "proposal-publisher",
      "approval-publisher",
      "from-block",
      "to-block",
      "rpc-url",
      "out",
      "proposal-reference",
    ]);
    const seen = new Set<string>();
    for (const token of tokens) {
      if (token.kind !== "option") continue;
      if (!allowed.has(token.name))
        throw new Error(`Unsupported publication-scan option --${token.name}`);
      if (seen.has(token.name)) throw new Error(`Repeated publication-scan option --${token.name}`);
      seen.add(token.name);
    }
    const chainId = required(values, "chain-id");
    if (!/^[1-9][0-9]{0,15}$/.test(chainId))
      throw new Error("Chain ID must be a positive decimal safe integer");
    const signal = AbortSignal.timeout(30_000);
    const referenceFile = values["proposal-reference"];
    const result = await scanPublicationHistory(
      {
        chainId: Number(chainId),
        safe: required(values, "safe"),
        proposalPublisher: required(values, "proposal-publisher"),
        approvalPublisher: required(values, "approval-publisher"),
        fromBlock: required(values, "from-block"),
        toBlock: required(values, "to-block"),
      },
      {
        rpcUrl: required(values, "rpc-url"),
        output: required(values, "out"),
        signal,
        ...(referenceFile === undefined
          ? {}
          : { proposalReference: await readApprovalJson(referenceFile, signal) }),
      },
    );
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    return;
  }
  if (command === "approval-publication-recover" || command === "approval-publication-import") {
    const output = required(values, "out");
    const signal = AbortSignal.timeout(30_000);
    const result =
      command === "approval-publication-recover"
        ? await recoverApprovalsFile(
            await readApprovalJson(required(values, "evidence"), signal),
            signal,
          )
        : await importPublishedApprovals(
            await readApprovalJson(required(values, "references"), signal),
            required(values, "rpc-url"),
            signal,
          );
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
    );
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
        { ...executionOptions, requireRuntimeAttestation: true },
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
  process.stderr.write(`safu: ${publicErrorMessage(error)}\n`);
  process.exitCode = 1;
});
