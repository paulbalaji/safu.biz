import {
  encodeProposalPublication,
  inspectProposal,
  publicationReferenceSchema,
  proposalPublisherAbi,
  readPublishedProposal,
  recoverProposalPublication,
  type SafeProposal,
  type PublicationReference,
} from "@safu/core";
import { createWalletClient, defineChain, getAddress, parseEventLogs, type Address } from "viem";
import { z } from "zod";
import { localAccount } from "./runtime.js";
import { submittedTransactionHash } from "./errors.js";
import {
  localPublicationUrl,
  publicationClient,
  publicationTransport,
} from "./publication-transport.js";

export async function importPublishedProposal(input: PublicationReference, rpcUrl: string) {
  return readPublishedProposal(input, publicationClient(rpcUrl), {
    signal: AbortSignal.timeout(30_000),
  });
}

export function recoverPublicationFile(input: unknown) {
  const evidence = z
    .object({ reference: z.unknown(), receipt: z.unknown(), block: z.unknown() })
    .parse(input);
  return { ...recoverProposalPublication(evidence), historyStatus: "unverified-offline" as const };
}

export async function publishLocalProposal(
  proposal: SafeProposal,
  publisher: Address,
  rpcUrl: string,
  privateKey: string,
) {
  const localUrl = localPublicationUrl(rpcUrl);
  if (proposal.chainId !== 31337)
    throw new Error("Local publication requires proposal chain ID 31337");
  const client = publicationClient(localUrl);
  const signal = AbortSignal.timeout(30_000);
  if ((await client.getChainId()) !== 31337)
    throw new Error("Local publication requires RPC chain ID 31337");
  signal.throwIfAborted();
  if (!/^anvil\//i.test(await client.request({ method: "web3_clientVersion" })))
    throw new Error("Local publication requires an Anvil node");
  signal.throwIfAborted();
  await inspectProposal(proposal, client);
  signal.throwIfAborted();
  const account = localAccount(privateKey);
  const data = encodeProposalPublication(proposal);
  const estimate = await client.estimateGas({
    account: account.address,
    to: publisher,
    data,
    value: 0n,
  });
  const gas = estimate + estimate / 5n + 10_000n;
  if (gas > 16_777_216n) throw new Error("Publication exceeds the local transaction gas budget");
  const gasPrice = await client.getGasPrice();
  signal.throwIfAborted();
  const chain = defineChain({
    id: 31337,
    name: "Local Anvil",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [localUrl] } },
  });
  const wallet = createWalletClient({ account, chain, transport: publicationTransport(localUrl) });
  const transactionHash = submittedTransactionHash(
    await wallet.sendTransaction({
      to: publisher,
      data,
      value: 0n,
      gas,
      gasPrice,
      type: "legacy",
    }),
  );
  // Accepted hashes survive later read/receipt failures. Never automatically resubmit.
  process.stderr.write(`Submitted local publication ${transactionHash}\n`);
  const receipt = await client.waitForTransactionReceipt({
    hash: transactionHash,
    timeout: 60_000,
  });
  if (receipt.status !== "success")
    throw new Error("Publication reverted; inspect the accepted transaction before retrying");
  const events = parseEventLogs({
    abi: proposalPublisherAbi,
    eventName: "ProposalPublished",
    logs: receipt.logs.filter((log) => getAddress(log.address) === publisher),
  });
  if (events.length !== 1)
    throw new Error(
      "Expected exactly one local publication event; inspect the accepted transaction before retrying",
    );
  const event = events[0];
  if (!event) throw new Error("Missing publication event");
  const reference = publicationReferenceSchema.parse({
    chainId: 31337,
    publisher,
    transactionHash,
    logIndex: event.logIndex,
  });
  const recovered = await readPublishedProposal(reference, client);
  if (recovered.proposal.safeTxHash !== proposal.safeTxHash)
    throw new Error(
      "Published proposal disagrees with the requested proposal; inspect the accepted transaction before retrying",
    );
  return { ...recovered, gasUsed: receipt.gasUsed.toString() };
}
