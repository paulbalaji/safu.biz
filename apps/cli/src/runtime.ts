import {
  parseProposal,
  safeAbi,
  safeTransactionArgs,
  safeTypedData,
  validateAndPackSignatures,
  encodeExecuteTransaction,
  type SafeProposal,
  type OwnerSignature,
} from "@safu/core";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  getAddress,
  http,
  parseEventLogs,
  type Address,
  type PublicClient,
  type HttpTransport,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

export function connect(rpcUrl: string): PublicClient<HttpTransport, undefined> {
  const url = new URL(rpcUrl);
  if (!["http:", "https:"].includes(url.protocol))
    throw new Error("RPC URL must use HTTP or HTTPS");
  return createPublicClient({ transport: http(rpcUrl, { timeout: 15_000, retryCount: 1 }) });
}

export type SafeClient = ReturnType<typeof connect>;

export async function inspectProposal(input: SafeProposal, client: SafeClient) {
  const proposal = parseProposal(input);
  const chainId = await client.getChainId();
  if (chainId !== proposal.chainId) throw new Error("RPC chain does not match the proposal");
  const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
  const at = { address: proposal.safe, abi: safeAbi, blockNumber };
  const [version, nonce, owners, threshold, contractHash] = await Promise.all([
    client.readContract({ ...at, functionName: "VERSION" }),
    client.readContract({ ...at, functionName: "nonce" }),
    client.readContract({ ...at, functionName: "getOwners" }),
    client.readContract({ ...at, functionName: "getThreshold" }),
    client.readContract({
      ...at,
      functionName: "getTransactionHash",
      args: [...safeTransactionArgs(proposal.transaction), BigInt(proposal.transaction.nonce)],
    }),
  ]);
  if (version !== "1.5.0") throw new Error(`Unsupported Safe version: ${version}; expected 1.5.0`);
  if (contractHash !== proposal.safeTxHash)
    throw new Error("Contract and local Safe hashes disagree");
  if (threshold > BigInt(Number.MAX_SAFE_INTEGER))
    throw new Error("Safe threshold exceeds supported range");
  return {
    chainId,
    blockNumber,
    version,
    nonce,
    owners: owners.map((owner) => getAddress(owner)),
    threshold: Number(threshold),
    nonceMatches: nonce === BigInt(proposal.transaction.nonce),
    contractHash,
  };
}

function requireCurrentNonce(state: Awaited<ReturnType<typeof inspectProposal>>) {
  if (!state.nonceMatches)
    throw new Error(`Proposal nonce does not match the current Safe nonce (${state.nonce})`);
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
  requireCurrentNonce(state);
  const account = localAccount(privateKey);
  if (!state.owners.includes(account.address))
    throw new Error("Signing account is not a current Safe owner");
  return {
    owner: account.address,
    signature: await account.signTypedData(safeTypedData(proposal)),
  };
}

export async function prepareExecution(
  proposal: SafeProposal,
  signatures: readonly OwnerSignature[],
  client: SafeClient,
  sender: Address,
) {
  const state = await inspectProposal(proposal, client);
  requireCurrentNonce(state);
  const packed = await validateAndPackSignatures(
    proposal,
    signatures,
    state.owners,
    state.threshold,
  );
  const data = encodeExecuteTransaction(proposal, packed);
  const result = await client.call({
    account: sender,
    to: proposal.safe,
    data,
    blockNumber: state.blockNumber,
  });
  if (result.data !== `0x${"0".repeat(63)}1`)
    throw new Error("Safe simulation did not return success");
  return { data, state };
}

export async function executeProposal(
  proposal: SafeProposal,
  signatures: readonly OwnerSignature[],
  rpcUrl: string,
  privateKey: string,
) {
  const client = connect(rpcUrl);
  const account = localAccount(privateKey);
  const { data } = await prepareExecution(proposal, signatures, client, account.address);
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
  const transactionHash = await wallet.sendTransaction({ to: proposal.safe, data });
  // Persist/report the accepted hash before waiting: a timeout does not imply failure.
  process.stderr.write(`Submitted transaction ${transactionHash}\n`);
  const receipt = await client.waitForTransactionReceipt({
    hash: transactionHash,
    timeout: 60_000,
  });
  const events = parseEventLogs({
    abi: safeAbi,
    logs: receipt.logs.filter((log) => getAddress(log.address) === proposal.safe),
  });
  const succeeded = events.some(
    (event) => event.eventName === "ExecutionSuccess" && event.args.txHash === proposal.safeTxHash,
  );
  const failed = events.some(
    (event) => event.eventName === "ExecutionFailure" && event.args.txHash === proposal.safeTxHash,
  );
  if (receipt.status !== "success" || !succeeded || failed) {
    throw new Error(
      `Safe execution failed or success evidence is missing; inspect ${transactionHash} before retrying`,
    );
  }
  return {
    transactionHash,
    safeTxHash: proposal.safeTxHash,
    blockNumber: receipt.blockNumber.toString(),
    gasUsed: receipt.gasUsed.toString(),
    status: "included" as const,
  };
}
