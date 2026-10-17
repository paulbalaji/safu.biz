import { zeroAddress } from "viem";
import { createProposal, parseProposal, type SafeProposal } from "./index.js";

/** Classify only the canonical signed fields of an exact Safe nonce-replacement transaction. */
export function isSafeCancellationProposal(input: unknown): boolean {
  try {
    const proposal = parseProposal(input);
    const transaction = proposal.transaction;
    return (
      transaction.to === proposal.safe &&
      transaction.value === "0" &&
      transaction.data === "0x" &&
      transaction.operation === 0 &&
      transaction.safeTxGas === "0" &&
      transaction.baseGas === "0" &&
      transaction.gasPrice === "0" &&
      transaction.gasToken === zeroAddress &&
      transaction.refundReceiver === zeroAddress
    );
  } catch {
    return false;
  }
}

/** Create a distinct zero-value Safe self-call at the target proposal's exact nonce. */
export function createSafeCancellationProposal(target: unknown): SafeProposal {
  const canonical = parseProposal(target);
  if (isSafeCancellationProposal(canonical)) {
    throw new Error("The target is already an exact Safe cancellation proposal");
  }
  return createProposal({
    chainId: canonical.chainId,
    safe: canonical.safe,
    transaction: {
      to: canonical.safe,
      value: "0",
      data: "0x",
      operation: 0,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce: canonical.transaction.nonce,
    },
  });
}
