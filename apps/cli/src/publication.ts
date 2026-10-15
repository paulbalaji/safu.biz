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
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  getAddress,
  http,
  parseEventLogs,
  type Address,
} from "viem";
import { z } from "zod";
import { localAccount } from "./runtime.js";

const MAX_RPC_RESPONSE_BYTES = 3 * 1024 * 1024;

/** The only new write path is deliberately restricted to a local Anvil chain. */
export function localPublicationUrl(input: string): string {
  const url = new URL(input);
  if (
    url.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  )
    throw new Error(
      "Proposal publication writes require a loopback HTTP Anvil RPC without credentials or a path",
    );
  return url.href;
}

function publicationTransport(rpcUrl: string) {
  const url = new URL(rpcUrl);
  if (!["http:", "https:"].includes(url.protocol))
    throw new Error("RPC URL must use HTTP or HTTPS");
  return http(rpcUrl, {
    retryCount: 0,
    timeout: 10_000,
    fetchOptions: { redirect: "error" },
    fetchFn: async (input, init) => {
      const response = await fetch(input, init);
      const declared = response.headers.get("content-length");
      if (declared && (!/^[0-9]+$/.test(declared) || Number(declared) > MAX_RPC_RESPONSE_BYTES)) {
        await response.body?.cancel();
        throw new Error("Publication RPC response exceeds 3 MiB");
      }
      if (!response.body) throw new Error("Publication RPC response has no body");
      const bytes = new Uint8Array(MAX_RPC_RESPONSE_BYTES);
      let size = 0;
      await response.body.pipeTo(
        new WritableStream<Uint8Array>({
          write(chunk) {
            if (chunk.byteLength > MAX_RPC_RESPONSE_BYTES - size)
              throw new Error("Publication RPC response exceeds 3 MiB");
            bytes.set(chunk, size);
            size += chunk.byteLength;
          },
        }),
      );
      const headers = new Headers(response.headers);
      headers.delete("content-encoding");
      headers.set("content-length", String(size));
      return new Response(bytes.subarray(0, size), {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    },
  });
}

function publicationClient(rpcUrl: string) {
  return createPublicClient({ ccipRead: false, transport: publicationTransport(rpcUrl) });
}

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
  const transactionHash = await wallet.sendTransaction({
    to: publisher,
    data,
    value: 0n,
    gas,
    gasPrice,
    type: "legacy",
  });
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
