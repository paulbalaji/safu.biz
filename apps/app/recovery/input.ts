import { validateOwnerSignatures } from "@safu/core";
import { recoverTransactionInput } from "../src/transaction-input.js";
import { createOperationYield } from "../src/operation-yield.js";

export const MAX_RECOVERY_BYTES = 1024 * 1024;

export async function readRecoveryFile(file: File, signal: AbortSignal) {
  signal.throwIfAborted();
  if (file.size > MAX_RECOVERY_BYTES) throw new Error("File exceeds 1 MiB.");
  const bytes = await file.arrayBuffer();
  signal.throwIfAborted();
  if (bytes.byteLength > MAX_RECOVERY_BYTES) throw new Error("File exceeds 1 MiB.");
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("File is not valid UTF-8.");
  }
}

export async function recoverOffline(text: string, signal: AbortSignal) {
  const input = await recoverTransactionInput(text, { signal });
  const turns = createOperationYield(signal);
  try {
    const approvals = input.recovery?.signatures ?? input.approvals ?? [];
    async function verifyNext(index: number): Promise<void> {
      signal.throwIfAborted();
      const approval = approvals[index];
      if (!approval) return;
      await validateOwnerSignatures(input.proposal, [approval], [approval.owner]);
      await turns.next();
      return verifyNext(index + 1);
    }
    // Combined evidence already recovers each signer in Core.
    if (!input.recovery) await verifyNext(0);
    signal.throwIfAborted();
    return { ...input, approvals };
  } finally {
    turns.close();
  }
}

export type OfflineRecovery = Awaited<ReturnType<typeof recoverOffline>>;
