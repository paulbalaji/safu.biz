import { recoverSafeImportApprovals } from "@safu/core/safe-import";
import { createOperationYield } from "./operation-yield.js";

/** Local canonical/EOA recovery only; callers must separately inspect current Safe authority. */
export async function recoverActivityInput(input: unknown, signal: AbortSignal) {
  signal.throwIfAborted();
  const turns = createOperationYield(signal);
  try {
    const recovered = await recoverSafeImportApprovals(input, { signal, yield: turns.next });
    signal.throwIfAborted();
    return recovered;
  } finally {
    turns.close();
  }
}
