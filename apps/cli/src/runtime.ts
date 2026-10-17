import {
  assertSafeExecutionReceipt,
  assertCanonicalEoaSignature,
  inspectProposal,
  proposalNonceRelation,
  safeTypedData,
  prepareSafeExecution,
  type SafeExecutionOptions,
  type SafeProposal,
  type OwnerSignature,
} from "@safu/core";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  type PublicClient,
  type HttpTransport,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { submittedTransactionHash } from "./errors.js";

export function connect(rpcUrl: string): PublicClient<HttpTransport, undefined> {
  const url = new URL(rpcUrl);
  if (!["http:", "https:"].includes(url.protocol))
    throw new Error("RPC URL must use HTTP or HTTPS");
  return createPublicClient({
    ccipRead: false,
    transport: http(rpcUrl, { timeout: 15_000, retryCount: 1 }),
  });
}

export type SafeClient = ReturnType<typeof connect>;

function requireApprovalNonce(
  proposal: SafeProposal,
  state: Awaited<ReturnType<typeof inspectProposal>>,
) {
  if (proposalNonceRelation(proposal.transaction.nonce, state.nonce.toString()) === "stale")
    throw new Error(
      `Proposal nonce ${proposal.transaction.nonce} has been consumed; the current Safe nonce is ${state.nonce}`,
    );
}

export function localAccount(privateKey: string) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(privateKey)) {
    throw new Error("SAFU_PRIVATE_KEY must be a 32-byte hex private key");
  }
  try {
    return privateKeyToAccount(`0x${privateKey.slice(2)}`);
  } catch {
    throw new Error("SAFU_PRIVATE_KEY is not a valid secp256k1 private key");
  }
}

export async function signProposal(
  proposal: SafeProposal,
  client: SafeClient,
  privateKey: string,
): Promise<OwnerSignature> {
  const state = await inspectProposal(proposal, client);
  requireApprovalNonce(proposal, state);
  const account = localAccount(privateKey);
  if (!state.owners.includes(account.address))
    throw new Error("Signing account is not a current Safe owner");
  const signature = await account.signTypedData(safeTypedData(proposal));
  assertCanonicalEoaSignature(signature);
  return { owner: account.address, signature };
}

export async function executeProposal(
  proposal: SafeProposal,
  signatures: readonly OwnerSignature[],
  rpcUrl: string,
  privateKey: string,
  options: SafeExecutionOptions = {},
) {
  const client = connect(rpcUrl);
  const account = localAccount(privateKey);
  const { data, state, gas, gasPrice } = await prepareSafeExecution(
    proposal,
    signatures,
    client,
    account.address,
    options,
  );
  const chain = defineChain({
    id: proposal.chainId,
    name: `Chain ${proposal.chainId}`,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
  const wallet = createWalletClient({
    account,
    chain,
    transport: http(rpcUrl, { timeout: 15_000, retryCount: 0 }),
  });
  options.signal?.throwIfAborted();
  const transactionHash = submittedTransactionHash(
    await wallet.sendTransaction({
      to: proposal.safe,
      data,
      gas,
      gasPrice,
      value: 0n,
      type: "legacy",
    }),
  );
  // Persist/report the accepted hash before waiting: a timeout does not imply failure.
  process.stderr.write(`Submitted transaction ${transactionHash}\n`);
  const receipt = await client.waitForTransactionReceipt({
    hash: transactionHash,
    timeout: 60_000,
  });
  assertSafeExecutionReceipt(proposal, state.version, receipt);
  return {
    transactionHash,
    safeTxHash: proposal.safeTxHash,
    blockNumber: receipt.blockNumber.toString(),
    gasUsed: receipt.gasUsed.toString(),
    status: "included" as const,
  };
}
