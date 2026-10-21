import {
  inspectProposal,
  serializeProposalInspection,
  type SafeProposal,
  type SafeRpcClient,
} from "@safu/core";

/** Own every started RPC promise until settlement, including a failed wave's siblings. */
export async function inspectNativeProposal(
  proposal: SafeProposal,
  client: SafeRpcClient,
  signal: AbortSignal,
) {
  const started: Promise<unknown>[] = [];
  function track<T>(start: () => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    const pending = start();
    started.push(pending);
    return pending;
  }
  const owned: SafeRpcClient = {
    getChainId: () => track(() => client.getChainId()),
    getBlockNumber: (parameters) => track(() => client.getBlockNumber(parameters)),
    readContract: (parameters) => track(() => client.readContract(parameters)),
  };
  try {
    signal.throwIfAborted();
    const state = await inspectProposal(proposal, owned);
    signal.throwIfAborted();
    return serializeProposalInspection(state);
  } finally {
    // Promise.all inside shared Safe inspection can reject before sibling methods.
    // Keep the native store's raw slot until all physical method promises settle.
    await Promise.allSettled(started);
  }
}
