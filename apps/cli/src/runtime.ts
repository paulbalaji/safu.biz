import {
  assertSafeExecutionReceipt,
  assertCanonicalEoaSignature,
  inspectProposal,
  proposalNonceRelation,
  readExecutionLookup,
  safeTypedData,
  prepareSafeExecution,
  type SafeExecutionOptions,
  type SafeProposal,
  type OwnerSignature,
} from "@safu/core";
import {
  BaseError,
  createPublicClient,
  createWalletClient,
  defineChain,
  type PublicClient,
  type HttpTransport,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { submittedTransactionHash } from "./errors.js";
import { boundedRpcTransport } from "./rpc-transport.js";

export function connect(
  rpcUrl: string,
  signal?: AbortSignal,
): PublicClient<HttpTransport, undefined> {
  return createPublicClient({
    ccipRead: false,
    transport: boundedRpcTransport(rpcUrl, {
      retryCount: 1,
      ...(signal ? { signal } : {}),
    }),
  });
}

export type SafeClient = ReturnType<typeof connect>;

type CliExecutionOptions = Omit<SafeExecutionOptions, "signal"> & { signal?: AbortSignal };

function inconsistentExecutionEvidence(transactionHash: string) {
  return new Error(
    `Included transaction evidence does not match the submitted execution; inspect ${transactionHash} before retrying`,
  );
}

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
  options: CliExecutionOptions = {},
) {
  const client = connect(rpcUrl, options.signal);
  const account = localAccount(privateKey);
  const { attestation, data, state, gas, gasPrice } = await prepareSafeExecution(
    proposal,
    signatures,
    client,
    account.address,
    { ...options, requireRuntimeAttestation: true },
  );
  if (!attestation) throw new Error("Missing required Safe runtime evidence");
  const chain = defineChain({
    id: proposal.chainId,
    name: `Chain ${proposal.chainId}`,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
  const wallet = createWalletClient({
    account,
    chain,
    transport: boundedRpcTransport(rpcUrl, {
      retryCount: 0,
      ...(options.signal ? { signal: options.signal } : {}),
    }),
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
  options.signal?.throwIfAborted();
  let lookup: Awaited<ReturnType<typeof readExecutionLookup>>;
  try {
    lookup = await readExecutionLookup(
      { chainId: proposal.chainId, safe: proposal.safe, transactionHash },
      client,
      options.signal,
    );
  } catch (error) {
    options.signal?.throwIfAborted();
    if (error instanceof BaseError) throw error;
    throw inconsistentExecutionEvidence(transactionHash);
  }
  if (
    lookup.status !== "mined" ||
    lookup.transaction.hash !== transactionHash ||
    lookup.transaction.from !== account.address ||
    lookup.transaction.to !== proposal.safe ||
    lookup.transaction.input !== data ||
    lookup.transaction.value !== "0" ||
    lookup.receipt.transactionHash !== transactionHash ||
    lookup.receipt.blockNumber !== lookup.transaction.blockNumber ||
    lookup.receipt.blockHash !== lookup.transaction.blockHash ||
    receipt.transactionHash.toLowerCase() !== transactionHash ||
    receipt.blockNumber.toString() !== lookup.receipt.blockNumber ||
    receipt.blockHash.toLowerCase() !== lookup.receipt.blockHash ||
    receipt.status !== lookup.receipt.status
  )
    throw inconsistentExecutionEvidence(transactionHash);
  assertSafeExecutionReceipt(proposal, state.version, {
    ...lookup.receipt,
    logs: lookup.receipt.logs.map((log) => ({ ...log, removed: log.removed ?? false })),
  });
  return {
    transactionHash,
    safeTxHash: proposal.safeTxHash,
    blockNumber: lookup.receipt.blockNumber,
    gasUsed: receipt.gasUsed.toString(),
    status: "included" as const,
  };
}
